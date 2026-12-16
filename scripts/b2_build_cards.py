#!/usr/bin/env python3
"""B2 어휘 확장 2단계: 후보 목록 → 카드 (seed-{lang}-b2.json).

입력
  data/b2/candidates-{lang}.tsv           (b2_candidates.py)
  --kaikki: kaikki-{lang}.json, kaikki-xlate.json  (b2_extract_kaikki.py)
  --tatoeba: {eng,ita,deu,kor}_sentences.tsv, deu-eng/ita-eng/eng-kor/deu-kor/ita-kor_links.tsv
             (https://downloads.tatoeba.org/exports/per_language/, CC BY 2.0 FR)
  seed-{lang}.json                        (기본 시드: 이미 있는 단어·활용형 제외, ID 이어 붙이기)

출력
  seed-{lang}-b2.json  {meta{pack:'b2', ...}, cards, inflectionMap}
  data/b2/report-{lang}.tsv  후보별 채택/제외 사유
  manifest.json        languages[lang].extraFiles.b2 등

품질 기준 (docs/B2_DATA_PLAN.md 3절)
  - 위키낱말사전에서 활용형(form-of)·이형(alt-of)·오기 항목만 있는 단어는 버림 (fermato, bewacht)
  - 고유명사: Kaikki 품사 name만 있거나, Tatoeba 문장 중간에서 대문자로 쓰이는 비율이 높으면 버림
  - 비속어·모욕 뜻(vulgar, offensive, derogatory, slur)이 하나라도 있으면 버림 (전 연령 앱)
  - 예문이 없으면 버림. koGloss는 위키낱말사전 번역에 한국어가 없으면 비워 둠(앱 AI 보강)
"""
import argparse
import json
import os
import re
import sys
import time
import unicodedata
from collections import Counter, defaultdict

import wordfreq

LANGS = ("en", "it", "de")
TATO = {"en": "eng", "it": "ita", "de": "deu"}
TARGET_TOTAL = 5800
CONTENT_POS = {"noun", "verb", "adj", "adv", "pron", "prep", "conj", "det", "num", "particle"}
POS_MAP = {"noun": "noun", "verb": "verb", "adj": "adj", "adv": "adv", "pron": "pron", "prep": "prep",
           "conj": "conj", "det": "det", "article": "det", "num": "num", "particle": "adv", "postp": "adv"}
# 뜻 순서를 뒤로 미룰 표지 (버리지는 않음: 위키낱말사전 이탈리아어는 흔한 뜻에도 obsolete가 붙은 경우가 있음)
WEAK_SENSE = {"misspelling", "obsolete", "archaic", "nonstandard", "dated", "rare", "historical", "uncommon",
              "dialectal", "literary", "regional", "Tuscany", "poetic"}
# 활용형 표지지만 뜻이 함께 적힌 경우 ('agent noun of spielen; player')
DERIV_RE = re.compile(r"^(?:agent noun|female equivalent|feminine equivalent|diminutive|nominalization|verbal noun|"
                      r"gerund|superlative|augmentative)\b[^;:]*[;:]\s*(.+)$", re.I)
UNSAFE = {"vulgar", "offensive", "derogatory", "slur", "ethnic", "pejorative"}
FORM_SKIP_TAGS = {"table-tags", "inflection-template", "class", "auxiliary", "canonical", "romanization",
                  "obsolete", "archaic", "nonstandard", "dated", "rare", "alternative", "misspelling", "Switzerland",
                  "Liechtenstein", "dialectal", "multiword-construction"}
TOKEN_RE = re.compile(r"[^\W\d_]+(?:['’][^\W\d_]+)*", re.UNICODE)

# 보류였던 항목: 기본 시드의 활용형 매핑(würde→werden, weiß→wissen)이나 대문자 명사 카드(Arm) 때문에
# 후보 추출에서 빠졌던 단어. 표제어 표기를 그대로 지정해 카드로 만든다.
FORCE = {"de": [("Würde", "noun")], "it": [], "en": []}
# 기존 카드에 합친 단어 (카드를 새로 만들지 않음). merge_existing() 참고
MERGED = {"de": {"schwarz", "weiß", "arm"},
          "it": {"divertire", "piantare", "assicurare", "concentrare", "occupare", "accomodare"},
          "en": set()}
# 자동 규칙이 놓치는 잡음 (자막 말뭉치 특유 표기·인명)
SKIP = {
    "en": {"walter", "phoebe", "london", "euro", "the", "fag", "faggot", "nigga", "homo", "tranny", "retard", "dyke",
           "spic", "chink", "wop", "kike", "gook", "jap", "paki", "redneck", "hooker", "pimp", "boner", "horny"},
    "it": {"romano", "pressi"},
    "de": {"the", "garnicht", "jedesmal", "Yorker", "vorm", "scheißegal", "andenken"},
}


# ───────────────────────── 기본 시드 정리 (보류 항목) ─────────────────────────
# 이탈리아어: 대명사가 붙은 명령형·부정사(divertiti, piantala...)로 들어간 카드를 동사 원형 카드로 바꿈.
# ID는 그대로 두어 학습 기록이 유지되고, 원래 표기는 활용형(inflectionMap)으로 남김.
IT_MERGE = {
    "it-1781": ("divertiti", "divertire", "divertirsi"),
    "it-2077": ("piantala", "piantare", None),
    "it-2128": ("assicurarmi", "assicurare", "assicurarsi"),
    "it-2263": ("concentrati", "concentrare", "concentrarsi"),
    "it-2510": ("occuparmi", "occupare", "occuparsi"),
    "it-2951": ("accomodati", "accomodare", "accomodarsi"),
}
IT_MERGE_GLOSS = {
    "divertire": (["to amuse, to entertain", "(divertirsi) to have fun, enjoy oneself"], "즐겁게 하다, (divertirsi) 즐기다"),
    "piantare": (["to plant", "to drive in, to stick (a nail, a stake)", "to leave, to dump (someone); piantala! = stop it!"], "심다, 박다, 버리다"),
    "assicurare": (["to assure, to ensure", "to insure", "(assicurarsi) to make sure"], "보장하다, 보험에 들다, (assicurarsi) 확인하다"),
    "concentrare": (["to concentrate", "(concentrarsi) to concentrate, to focus"], "집중시키다, (concentrarsi) 집중하다"),
    "occupare": (["to occupy, to take up (space, time)", "(occuparsi di) to take care of, to deal with"], "차지하다, (occuparsi di) 맡다, 돌보다"),
    "accomodare": (["to arrange, to fix", "(accomodarsi) to make oneself comfortable, to take a seat"], "정리하다, (accomodarsi) 편히 앉다"),
}


def merge_existing(lang, seed, kaikki):
    """기본 시드 카드를 고침. 바뀐 카드 ID 목록을 돌려줌."""
    changed = []
    cards = {c["id"]: c for c in seed["cards"]}
    infl = seed.setdefault("inflectionMap", {})
    if lang == "it":
        for cid, (old, new, refl) in IT_MERGE.items():
            c = cards.get(cid)
            if not c or c["lemma"] not in (old, new):
                continue
            ent = next((e for e in kaikki.get(new, []) if e["pos"] == "verb"), None)
            gl, ko = IT_MERGE_GLOSS[new]
            c["lemma"] = new
            c["pos"] = "verb"
            if new == "divertire":
                c["level"] = "A2"  # Gemini 이관표 기준
            c["enGloss"] = gl
            c["koGloss"] = ko
            if ent:
                c["ipa"] = c.get("ipa") or ent["ipa"]
                c["grammar"] = verb_grammar_it(ent)
                for f in forms_of(ent, new):
                    if f not in infl and f != new:
                        infl[f] = new
            if refl:
                c["grammar"]["reflexive"] = refl
                infl.setdefault(refl, new)
            infl[old] = new
            for ex in (c.get("examples") or {}).values():
                if isinstance(ex, dict) and not ex.get("blankTarget"):
                    ex["blankTarget"] = old
            changed.append(cid)
    if lang == "de":
        # 명사화 형용사·색 이름 카드를 원형 형용사로 (ID 유지 → 학습 기록 유지)
        #   Schwarz(das, 검정색) → schwarz, Weißer(백인) → weiß, Armer(빈자) → arm, Schwarzer → schwarz에 병합
        fix = {
            "Schwarz": ("schwarz", ["black", "dark"], "검은, 까만", {"en": "black", "it": "nero"}, "A1"),
            "Weißer": ("weiß", ["white"], "흰, 하얀", {"en": "white", "it": "bianco"}, "A1"),
            "Armer": ("arm", ["poor", "poor, pitiable (arouses pity)"], "가난한, 불쌍한", {"en": "poor", "it": "povero"}, "A2"),
        }
        rename = {}
        for c in seed["cards"]:
            if c["lemma"] in fix and c["pos"] == "noun":
                new, gl, ko, cross, level = fix[c["lemma"]]
                rename[c["lemma"]] = new
                # 등급은 Gemini 이관표(PRIORITY_CARRYOVER) 기준: weiß·schwarz A1, arm A2
                c.update(lemma=new, pos="adj", enGloss=gl, koGloss=ko, grammar={}, crossLang=cross,
                         synonyms=[], confusables=[], level=level,
                         track="travel" if level == "A1" else "daily")
                ent = next((e for e in kaikki.get(new, []) if e["pos"] == "adj"), None)
                if ent:
                    c["ipa"] = ent["ipa"] or c.get("ipa", "")
                    c["pronFlags"] = pron_flags("de", new, {}, c["ipa"])
                    for f in forms_of(ent, new, "de"):
                        if f.lower() not in infl and f != new:
                            infl[f.lower()] = new
                changed.append(c["id"])
        target = next((c for c in seed["cards"] if c["lemma"] == "schwarz"), None)
        drop = [c for c in seed["cards"] if c["lemma"] == "Schwarzer" and c["pos"] == "noun"]
        if target and drop:
            aliases = seed["meta"].setdefault("idAliases", {})
            for c in drop:
                aliases[c["id"]] = target["id"]
                seed["cards"].remove(c)
                rename["Schwarzer"] = "schwarz"
                changed.append(c["id"] + "→" + target["id"])
        for k, v in list(infl.items()):
            if v in rename:
                infl[k] = rename[v]
        for k in ("schwarzer", "weißer", "armer"):
            infl[k] = rename.get(k.capitalize(), infl.get(k, k[:-2]))
        # 소문자 형용사 어미형은 형용사로 (armen Leuten). 대문자 명사 Arm은 표제어 조회로 찾음
        for k in ("arme", "armen", "armem", "armes"):
            infl[k] = "arm"
        # 아주 흔한 동사형(ich weiß, ich würde)은 같은 철자의 형용사·명사 카드보다 동사로 찾게 함 (앱 lookupToken)
        seed["meta"]["preferInflection"] = {"weiß": "wissen", "weiss": "wissen", "würde": "werden"}
    return changed


# ───────────────────────── Kaikki 항목 해석 ─────────────────────────
def strip_stress(w):
    """위키낱말사전 이탈리아어 표제 형태의 강세 표시(conclùdere)를 일반 표기로 (끝 글자 강세는 유지)."""
    if not w:
        return w
    out = []
    for i, ch in enumerate(w):
        if i < len(w) - 1:
            d = unicodedata.normalize("NFD", ch)
            # 강세 표시(grave U+0300, acute U+0301)만 지움. 독일어 움라우트(U+0308)는 그대로
            if len(d) == 2 and d[0] in "aeiouAEIOU" and d[1] in "\u0300\u0301":
                ch = d[0]
        out.append(ch)
    return "".join(out)


def real_senses(ent):
    """뜻풀이 목록: 활용형·이형 항목은 빼고, 옛말·희귀 표지 뜻은 뒤로."""
    good, weak = [], []
    for s in ent["senses"]:
        g = s["g"].strip()
        if s["formOf"] or s["altOf"] or "form-of" in s["tags"] or "alt-of" in s["tags"]:
            m = DERIV_RE.match(g)
            if m:
                s = dict(s, g=m.group(1))
            elif s["altOf"] and "US" in s["tags"] and re.match(r"^alternative spelling of", g, re.I):
                s = dict(s, g=f"US spelling of {s['altOf'][0]}")
            else:
                continue
        if not g or g.lower().startswith(("alternative", "plural of", "past participle", "misspelling", "obsolete form",
                                           "archaic form", "inflection of")):
            continue
        (weak if WEAK_SENSE & set(s["tags"]) else good).append(s)
    return good + weak, len(good)


def unsafe_sense(s):
    return bool(UNSAFE & set(s["tags"])) or any(
        k in c.lower() for c in s.get("cats", []) for k in ("vulgar", "offensive", "derogatory", "ethnic slurs"))


def is_unsafe(ent):
    """첫 뜻이 비속어·모욕이거나 뜻의 절반을 넘는 단어."""
    ss = ent["senses"]
    if not ss:
        return False
    bad = [unsafe_sense(s) for s in ss]
    return bad[0] or sum(bad) * 2 > len(bad)


def is_name_entry(e):
    return any("given names" in c or "surnames" in c for s in e["senses"] for c in s.get("cats", []))


DE_ARTICLES = {"der", "die", "das", "des", "dem", "den", "ein", "eine", "einer", "eines", "einem", "einen", "kein",
               "keine", "keiner", "keines", "keinem", "keinen"}


def forms_of(ent, lemma, lang=None):
    out = []
    for form, tags in ent["forms"]:
        if not form or FORM_SKIP_TAGS & set(tags):
            continue
        f = strip_stress(form).strip()
        if lang == "de" and " " in f:
            parts = f.split()
            if parts[0] in DE_ARTICLES:
                f = parts[-1]  # der schwarze → schwarze (형용사 변화표)
            elif parts[0] == "am" or parts[0] in ("zu", "haben", "sein", "werden"):
                continue
            elif len(parts) == 2 and lemma.startswith(parts[1]):
                f = parts[1] + parts[0]  # setzt durch → durchsetzt (기본 시드·앱 분리동사 조회와 같은 형식)
            else:
                continue
        if " " in f or f.startswith("am ") or len(f) < 2:
            continue
        if f == lemma or f in out:
            continue
        out.append(f)
    return out


def form_with(ent, *need, avoid=()):
    for form, tags in ent["forms"]:
        t = set(tags)
        if all(n in t for n in need) and not (t & set(avoid)) and not (t & FORM_SKIP_TAGS):
            return strip_stress(form)
    return ""


def gender_of(ent):
    m = re.match(r"^\S+\s+([mfn])\b", ent["head"]) or re.match(r"^\S+\s+([mfn])(?:\s|,|$)", ent["head"])
    if m:
        return m.group(1)
    tags = set(t for s in ent["senses"] for t in s["tags"])
    for t, g in (("masculine", "m"), ("feminine", "f"), ("neuter", "n")):
        if t in tags:
            return g
    return ""


def it_article(word, g):
    w = word.lower()
    if g == "f":
        return "l'" if w[:1] in "aeiouàèéìòù" else "la"
    if w[:1] in "aeiouàèéìòù":
        return "l'"
    if re.match(r"^(s[^aeiou]|z|gn|ps|pn|x|y)", w):
        return "lo"
    return "il"


def verb_grammar_it(ent):
    g = {}
    pp = form_with(ent, "participle", "past")
    p1 = form_with(ent, "first-person", "present", "singular", avoid=("subjunctive", "historic"))
    if pp:
        g["pastParticiple"] = pp
    if p1:
        g["pres1"] = p1
    aux = form_with(ent, "auxiliary") or next((f for f, t in ent["forms"] if "auxiliary" in t), "")
    if strip_stress(aux) == "essere":
        g["aux"] = "essere"
    return g


DE_SEP_PREFIX = ("zurück", "zusammen", "weiter", "wieder", "vorbei", "voran", "heraus", "herein", "hinaus", "hinein",
                 "herum", "her", "hin", "ab", "an", "auf", "aus", "bei", "dar", "durch", "ein", "fest", "fort", "los",
                 "mit", "nach", "um", "vor", "weg", "zu", "über", "unter")


def grammar_for(lang, pos, ent, lemma):
    if pos == "noun":
        g = {}
        if lang == "de":
            gen = gender_of(ent)
            if gen:
                g["article"] = {"m": "der", "f": "die", "n": "das"}[gen]
            pl = form_with(ent, "nominative", "plural", avoid=("definite",)) or form_with(ent, "plural")
            if pl and pl != "-":
                g["plural"] = pl
        elif lang == "it":
            gen = gender_of(ent)
            if gen in ("m", "f"):
                g["gender"] = gen
                g["article"] = it_article(lemma, gen)
            pl = form_with(ent, "plural", avoid=("feminine",))
            if pl:
                g["plural"] = pl
        else:
            pl = form_with(ent, "plural")
            if pl:
                g["plural"] = pl
        return g
    if pos == "verb":
        if lang == "en":
            past = form_with(ent, "past", avoid=("participle",))
            pp = form_with(ent, "participle", "past")
            return {"forms3": [lemma, past, pp]} if past or pp else {}
        if lang == "it":
            return verb_grammar_it(ent)
        third = ""
        for form, tags in ent["forms"]:
            t = set(tags)
            if {"third-person", "singular", "present"} <= t and "subjunctive" not in t and not (t & FORM_SKIP_TAGS):
                third = form
                break
        pp = form_with(ent, "participle", "past")
        g = {}
        if " " in third:
            pre = third.split()[-1]
            if lemma.startswith(pre):
                g["separable"] = True
                g["prefix"] = pre
        aux = [f for f, t in ent["forms"] if "auxiliary" in t]
        if aux and "sein" in aux and "haben" not in aux:
            g["aux"] = "sein"
        g["forms3"] = [third, "", pp]
        return g
    return {}


# ───────────────────────── 발음 표시 (앱 pronFlags 규칙) ─────────────────────────
def pron_flags(lang, lemma, grammar, ipa):
    w = lemma.lower()
    f = []
    if lang == "de":
        if re.search(r"(ei|ai|eu|äu|au)", w):
            f.append("diphthong")
        if re.search(r"(?<!s)ch", w):
            f.append("ch_sound")
        if re.search(r"[äöü]", w):
            f.append("umlaut")
        if "sch" in w or re.match(r"^s[pt]", w):
            f.append("sch_cluster")
        if grammar.get("separable"):
            f.append("separable_stress")
        if "ß" in w:
            f.append("eszett_sharp_s")
    elif lang == "it":
        if "r" in w:
            f.append("rolled_r")
        if re.search(r"([bcdfglmnprstvz])\1", w):
            f.append("double_consonant")
        if re.search(r"(c[ei]|g[ei]|ch|gh)", w):
            f.append("c_g_hard_soft")
        if re.search(r"(gli|gn)", w):
            f.append("palatal_gli_gn")
        if re.search(r"sc[ei]", w):
            f.append("sc_sh_sound")
    else:
        if len(re.findall(r"[aeiouy]+", re.sub(r"e$", "", w))) >= 3:
            f.append("multi_syllable_stress")
        if "r" in w and "l" in w:
            f.append("r_l_contrast")
        if "th" in w:
            f.append("th_sound")
        if re.search(r"(^kn|^wr|mb$|igh|^ps|stle$|mn$)", w):
            f.append("silent_letter")
    return f


# ───────────────────────── Tatoeba ─────────────────────────
def load_sentences(path):
    out = {}
    with open(path, encoding="utf-8") as f:
        for line in f:
            p = line.rstrip("\n").split("\t")
            if len(p) == 3:
                out[int(p[0])] = p[2]
    return out


def load_links(path):
    out = defaultdict(list)
    if not os.path.exists(path):
        return out
    with open(path, encoding="utf-8") as f:
        for line in f:
            a, b = line.split()
            out[int(a)].append(int(b))
    return out


class Tatoeba:
    def __init__(self, d):
        self.d = d
        self.kor = load_sentences(os.path.join(d, "kor_sentences.tsv"))
        self.eng = load_sentences(os.path.join(d, "eng_sentences.tsv"))
        self.eng_kor = load_links(os.path.join(d, "eng-kor_links.tsv"))

    def lang(self, lang):
        code = TATO[lang]
        sents = self.eng if lang == "en" else load_sentences(os.path.join(self.d, f"{code}_sentences.tsv"))
        to_en = {} if lang == "en" else load_links(os.path.join(self.d, f"{code}-eng_links.tsv"))
        to_ko = self.eng_kor if lang == "en" else load_links(os.path.join(self.d, f"{code}-kor_links.tsv"))
        return sents, to_en, to_ko

    def ko_for(self, lang, sid, to_en, to_ko):
        for k in to_ko.get(sid, []):
            if k in self.kor:
                return self.kor[k]
        if lang != "en":
            for e in to_en.get(sid, []):
                for k in self.eng_kor.get(e, []):
                    if k in self.kor:
                        return self.kor[k]
        return ""

    def en_for(self, sid, to_en):
        for e in to_en.get(sid, []):
            if e in self.eng:
                return self.eng[e]
        return ""


def chunk(text):
    words = text.split()
    if len(words) <= 6:
        return [text]
    parts, cur = [], []
    for w in words:
        cur.append(w)
        if w[-1:] in ",;:" or len(cur) >= 6:
            parts.append(" ".join(cur))
            cur = []
    if cur:
        if len(cur) <= 2 and parts:
            parts[-1] += " " + " ".join(cur)
        else:
            parts.append(" ".join(cur))
    return parts


# ───────────────────────── 카드 만들기 ─────────────────────────
def pick_entry(lang, lemma, ents, want_pos=None):
    """쓸 품사 항목 고르기: 활용형만 있는 항목·인명 항목은 건너뜀."""
    good = []
    for i, e in enumerate(ents):
        pos = POS_MAP.get(e["pos"])
        if not pos or is_name_entry(e):
            continue
        rs, n_good = real_senses(e)
        if not rs:
            continue
        if want_pos and pos != want_pos:
            continue
        score = n_good + 0.3 * (len(rs) - n_good) - i * 0.5
        if lang == "de":
            if lemma[:1].isupper() != (pos == "noun"):
                continue  # 독일어: 대문자 표제어는 명사만, 소문자는 명사 아님
        if lang == "it" and re.search(r"(are|ere|ire|rre)$", lemma) and pos == "verb":
            score += 3
        if lang == "de" and lemma.endswith(("en", "ern", "eln")) and pos == "verb":
            score += 3
        good.append((score, -i, e, pos, rs))
    if not good:
        return None
    good.sort(key=lambda x: (x[0], x[1]), reverse=True)
    _, _, e, pos, rs = good[0]
    return e, pos, rs


def clean_gloss(g):
    g = re.sub(r"\s+", " ", g).strip().rstrip(".")
    if len(g) > 1 and g[0].isupper() and not g[1].isupper() and not g.startswith("I "):
        g = g[0].lower() + g[1:]
    if len(g) > 110:
        # 긴 정의는 첫 마디까지만 (쉼표·세미콜론·괄호 앞)
        cut = max(g.rfind(sep, 0, 110) for sep in (", ", "; ", " ("))
        g = g[:cut] if cut > 30 else g[:110].rsplit(" ", 1)[0]
    return g


# 품사에 맞는 예문을 고르는 단서: 바로 앞 단어
NOUN_PREV = {
    "en": {"a", "an", "the", "my", "your", "his", "her", "our", "their", "this", "that", "these", "those", "its", "no",
           "some", "any", "every", "each"},
    "it": {"il", "lo", "la", "l", "i", "gli", "le", "un", "uno", "una", "del", "della", "dello", "dei", "degli", "delle",
           "nel", "nella", "al", "alla", "sul", "sulla", "mio", "mia", "suo", "sua", "questo", "questa", "quel", "quella"},
    "de": set(),
}
VERB_PREV = {
    "en": {"to", "i", "you", "we", "they", "he", "she", "it", "will", "would", "can", "could", "should", "must",
           "don't", "didn't", "doesn't", "not", "never"},
    "it": {"io", "tu", "lui", "lei", "noi", "voi", "loro", "non", "mi", "ti", "si", "ci", "vi", "lo", "li"},
    "de": set(),
}


def register_of(rs):
    tags = set(rs[0]["tags"])
    if "slang" in tags:
        return "slang"
    if tags & {"colloquial", "informal"}:
        return "informal"
    if "formal" in tags:
        return "formal"
    return "neutral"


def ko_gloss_en(ent, pos_entries):
    kos = []
    for e in pos_entries:
        for sense, grp in e.get("tr", []):
            for k in grp.get("ko", [])[:2]:
                if k not in kos:
                    kos.append(k)
            if len(kos) >= 3:
                break
        if len(kos) >= 3:
            break
    return ", ".join(kos[:3])


def ko_gloss_x(xl, pos):
    kos, ens = [], []
    rows = sorted(xl, key=lambda r: 0 if POS_MAP.get(r[1]) == pos else 1)
    for en, epos, sense, ko in rows:
        if POS_MAP.get(epos) != pos and kos:
            break
        if en not in ens:
            ens.append(en)
        for k in ko[:2]:
            if k not in kos:
                kos.append(k)
        if len(kos) >= 3:
            break
    return ", ".join(kos[:3]), ens


def build_lang(lang, args, tato, kaikki, xlate, report):
    seed_path = os.path.join(args.repo, f"seed-{lang}.json")
    seed = json.load(open(seed_path, encoding="utf-8"))
    merged = merge_existing(lang, seed, kaikki)
    base_cards = seed["cards"]
    base_infl = seed.get("inflectionMap", {})
    known = {c["lemma"] for c in base_cards} | {c["lemma"].lower() for c in base_cards}
    known_low = {c["lemma"].lower() for c in base_cards} | {k.lower() for k in base_infl}
    max_id = max(int(c["id"].split("-")[1]) for c in base_cards)
    for k in (seed.get("meta", {}).get("idAliases") or {}):
        max_id = max(max_id, int(k.split("-")[1]))
    need = max(0, TARGET_TOTAL - len(base_cards))

    cands = []
    with open(os.path.join(args.repo, "data", "b2", f"candidates-{lang}.tsv"), encoding="utf-8") as f:
        next(f)
        for line in f:
            p = line.rstrip("\n").split("\t")
            cands.append((p[1], None, p[5].split(",")))
    forced = [(w, pos, []) for w, pos in FORCE.get(lang, [])]

    sents, to_en, to_ko = tato.lang(lang)
    # 문장 토큰 색인 (소문자 토큰 → 문장 ID), 문장 중간 대문자 비율 계산용 표기 카운트
    tok_index = defaultdict(list)
    cap_mid = Counter()
    low_mid = Counter()
    for sid, text in sents.items():
        if len(text) > 160:
            continue
        toks = TOKEN_RE.findall(text)
        if not 3 <= len(toks) <= 22:
            continue
        seen = set()
        for i, t in enumerate(toks):
            lt = t.lower().replace("’", "'")
            if i > 0:
                if t[:1].isupper():
                    cap_mid[lt] += 1
                else:
                    low_mid[lt] += 1
            if lang == "de":
                # 독일어는 대소문자 구분 (Würde ≠ würde). 문장 첫 단어는 대문자가 품사를 말해 주지 않으므로 소문자로만 색인
                key = t.replace("’", "'") if i > 0 else lt
            else:
                key = lt
            if key not in seen:
                seen.add(key)
                tok_index[key].append(sid)

    top = {w: i + 1 for i, w in enumerate(wordfreq.top_n_list(lang, 60000))}
    ambiguous = {c["lemma"].lower() for c in base_cards} | {c[0].lower() for c in cands}
    base_lemmas_exact = {c["lemma"] for c in base_cards}
    used_low = set(known_low)
    cards, infl_out = [], {}
    next_id = max_id
    for lemma, want_pos, cforms in forced + cands:
        if len([c for c in cards if c["id"]]) >= need and want_pos is None:
            break
        low = lemma.lower()
        is_forced = want_pos is not None

        def skip(reason):
            report.append((lang, lemma, reason))

        if lemma in SKIP.get(lang, ()) or low in SKIP.get(lang, ()):
            skip("skip-list")
            continue
        if low in MERGED.get(lang, ()):
            skip("merged-into-existing")
            continue
        if not is_forced and (lemma in known or low in used_low):
            skip("already-in-seed")
            continue
        ents = kaikki.get(lemma, [])
        if lang != "de" and not ents:
            ents = kaikki.get(low, [])
        if not ents:
            skip("no-kaikki")
            continue
        picked = pick_entry(lang, lemma, ents, want_pos)
        if not picked:
            # 활용형만 있는 후보(fermato, erfreut)는 카드 대신 기본 시드 원형으로 가는 활용형으로 남김
            targets = [t for e in ents for sn in e["senses"] for t in sn["formOf"]]
            base_t = next((t for t in targets if t in base_lemmas_exact), None)
            if base_t and low not in known_low and low not in used_low:
                infl_out.setdefault(low, base_t)
                for cf in cforms:
                    if cf and cf.lower() not in known_low:
                        infl_out.setdefault(cf.lower(), base_t)
                skip(f"form-of→{base_t}")
            else:
                skip("form-of/name-only")
            continue
        ent, pos, rs = picked
        if is_unsafe(ent):
            skip("vulgar/offensive")
            continue
        rs = [s for s in rs if not unsafe_sense(s)]
        if not rs:
            skip("vulgar/offensive")
            continue
        if lang != "de":
            cm, lm = cap_mid[low], low_mid[low]
            if cm >= 3 and cm > lm:
                skip("proper-noun(corpus)")
                continue
        else:
            if lemma[:1].islower() and cap_mid[low] > 3 * max(1, low_mid[low]) and pos != "adj":
                skip("proper-noun(corpus)")
                continue

        grammar = grammar_for(lang, pos, ent, lemma)
        forms = forms_of(ent, lemma, lang)
        for cf in cforms:
            if cf and cf != low and cf not in forms and cf != lemma:
                forms.append(cf)
        # 같은 품사의 다른 어원 항목(durchsetzen 1·2) 활용형도 포함
        entry_forms = forms_of(ent, lemma, lang)
        # 예문 찾기에는 이 항목의 활용형만, 다른 표제어와 철자가 같은 형태(ritratto, gripped)는 제외
        match_forms = {lemma} | {f for f in entry_forms if f.lower() not in ambiguous}
        if lang == "de" and pos == "noun":
            match_keys = {f for f in match_forms if f[:1].isupper()} | {f[:1].upper() + f[1:] for f in match_forms}
        elif lang == "de":
            match_keys = {f for f in match_forms if f[:1].islower()}
        else:
            match_keys = {f.lower() for f in match_forms}
        if grammar.get("separable"):
            # 분리동사 현재·과거형(setzt ... durch)은 한 토큰으로 못 찾으므로 부정사·분사만
            match_keys = {k for k in match_keys if k.startswith(grammar["prefix"])}

        sids = set()
        for k in match_keys:
            sids.update(tok_index.get(k, ()))
        if not sids:
            skip("no-example")
            continue
        exs = []
        # 아주 흔한 단어는 문장이 수천 개라 짧은 문장 위주로 600개까지만 봄
        sids = sorted(sids, key=lambda i: (len(sents[i]), i))[:600]
        for sid in sids:
            text = sents[sid]
            en = "" if lang == "en" else tato.en_for(sid, to_en)
            ko = tato.ko_for(lang, sid, to_en, to_ko)
            n = len(text.split())
            exs.append((sid, text, en, ko, n))
        if lang != "en":
            with_en = [e for e in exs if e[2]]
            if not with_en:
                skip("no-example-with-translation")
                continue
            exs = with_en

        def blank_of(text):
            low_keys = {k.lower() for k in match_keys}
            for t in TOKEN_RE.findall(text):
                if t.lower() in low_keys:
                    return t
            return lemma

        hint = NOUN_PREV[lang] if pos == "noun" else VERB_PREV[lang] if pos == "verb" else set()
        anti = VERB_PREV[lang] if pos == "noun" else NOUN_PREV[lang] if pos == "verb" else set()

        keys_low = {k.lower() for k in match_keys}

        def pos_fit(text):
            toks = [t.lower() for t in TOKEN_RE.findall(text)]
            for i, t in enumerate(toks):
                if t in keys_low:
                    prev = toks[i - 1] if i else ""
                    return 0 if prev in hint else 2 if prev in anti else 1
            return 1

        def rank(e, lo, hi):
            sid, text, en, ko, n = e
            dist = 0 if lo <= n <= hi else min(abs(n - lo), abs(n - hi))
            return (pos_fit(text), 0 if ko else 1, dist, n, sid)

        short = min(exs, key=lambda e: rank(e, 4, 9))
        rest = [e for e in exs if e[0] != short[0] and e[4] >= 9]
        long_ = min(rest, key=lambda e: rank(e, 10, 18)) if rest else None

        def mk(e):
            sid, text, en, ko, n = e
            return {"text": text, "en": en, "ko": ko, "blankTarget": blank_of(text), "chunks": chunk(text)}

        examples = {"short": mk(short)}
        if long_:
            examples["long"] = mk(long_)

        gl = []
        for s in rs:
            g = clean_gloss(s["g"])
            if g and g not in gl:
                gl.append(g)
            if len(gl) >= 3:
                break
        same_pos = [e for e in ents if POS_MAP.get(e["pos"]) == pos]
        if lang == "en":
            ko = ko_gloss_en(ent, [ent] + [e for e in same_pos if e is not ent])
            cross = {}
            for sense, grp in ent.get("tr", []):
                for l2 in ("it", "de"):
                    if l2 not in cross and grp.get(l2):
                        cross[l2] = grp[l2][0]
        else:
            ko, ens = ko_gloss_x(xlate[lang].get(lemma, []), pos)
            cross = {"en": ens[0]} if ens else {}
        syn = [w for w in (ent.get("syn") or [x for s in rs for x in s.get("syn", [])]) if " " not in w and w != lemma][:4]
        ant = [w for w in ent.get("ant", []) if " " not in w][:3]
        next_id += 1
        cid = f"{lang}-{next_id:04d}"
        card = {
            "id": cid, "lemma": lemma, "pos": pos, "level": "B2", "track": "fluent",
            "freqRank": top.get(low, 99999), "ipa": ent.get("ipa", ""),
            "pronFlags": pron_flags(lang, lemma, grammar, ent.get("ipa", "")),
            "enGloss": gl, "grammar": grammar, "register": register_of(rs), "region": [],
            "synonyms": syn, "antonyms": ant, "confusables": [], "crossLang": cross,
            "examples": examples, "koGloss": ko, "meta": {"pack": "b2"},
        }
        if lang == "de" and lemma == "Würde":
            card["enGloss"] = ["dignity", "honor"]  # Gemini 이관표 기준
            card["koGloss"] = "존엄, 품위"
        cards.append(card)
        used_low.add(low)
        for f in forms:
            fl = f.lower()
            if fl in known_low or fl in used_low or fl == low:
                continue
            infl_out.setdefault(fl, lemma)
        report.append((lang, lemma, f"ok {cid} {pos}"))

    # 활용형이 다른 B2 표제어와 겹치면 표제어 우선
    b2_lemmas = {c["lemma"].lower() for c in cards}
    infl_out = {k: v for k, v in infl_out.items() if k not in b2_lemmas}
    return seed, merged, cards, infl_out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", default=os.path.join(os.path.dirname(__file__), ".."))
    ap.add_argument("--kaikki", required=True, help="b2_extract_kaikki.py 출력 폴더")
    ap.add_argument("--tatoeba", required=True)
    ap.add_argument("--langs", default=",".join(LANGS))
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()
    tato = Tatoeba(args.tatoeba)
    xlate = json.load(open(os.path.join(args.kaikki, "kaikki-xlate.json"), encoding="utf-8"))
    mpath = os.path.join(args.repo, "manifest.json")
    manifest = json.load(open(mpath, encoding="utf-8"))
    now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    for lang in args.langs.split(","):
        kaikki = json.load(open(os.path.join(args.kaikki, f"kaikki-{lang}.json"), encoding="utf-8"))
        report = []
        seed, merged, cards, infl = build_lang(lang, args, tato, kaikki, xlate, report)
        reasons = Counter(r[2].split()[0] for r in report)
        noko = sum(1 for c in cards if not c["koGloss"])
        print(f"[{lang}] B2 카드 {len(cards)}장 (기본 {len(seed['cards'])}장 → 합계 {len(seed['cards']) + len(cards)}), "
              f"활용형 {len(infl)}, koGloss 빈 카드 {noko}, 기존 카드 고침 {merged}", file=sys.stderr)
        print("   ", dict(reasons), file=sys.stderr)
        with open(os.path.join(args.repo, "data", "b2", f"report-{lang}.tsv"), "w", encoding="utf-8") as f:
            f.write("lang\tlemma\tresult\n")
            for r in report:
                f.write("\t".join(r) + "\n")
        if args.dry_run:
            continue
        meta = {
            "lang": lang, "pack": "b2", "name": seed["meta"].get("name"), "schemaVersion": 1,
            "cardCount": len(cards), "inflectionCount": len(infl), "level": "B2", "track": "fluent",
            "sources": ["FrequencyWords (OpenSubtitles)", "wordfreq (CC-BY-SA)", "Kaikki.org (Wiktionary CC-BY-SA)",
                        "Tatoeba (CC-BY)"],
            "builtAt": now,
        }
        payload = {"meta": meta, "cards": cards, "inflectionMap": infl}
        out = os.path.join(args.repo, f"seed-{lang}-b2.json")
        with open(out, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
        if merged:
            seed["meta"]["mergedAt"] = now
            with open(os.path.join(args.repo, f"seed-{lang}.json"), "w", encoding="utf-8") as f:
                json.dump(seed, f, ensure_ascii=False, separators=(",", ":"))
        manifest = json.load(open(mpath, encoding="utf-8"))  # 언어별 병렬 실행 대비: 쓰기 직전에 다시 읽음
        L = manifest["languages"][lang]
        L["cardCount"] = len(seed["cards"])
        L["inflectionCount"] = len(seed.get("inflectionMap", {}))
        L["sizeKB"] = round(os.path.getsize(os.path.join(args.repo, f"seed-{lang}.json")) / 1024, 1)
        L["extraFiles"] = {"b2": f"seed-{lang}-b2.json"}
        L["extraCounts"] = {"b2": len(cards)}
        L["extraSizeKB"] = {"b2": round(os.path.getsize(out) / 1024, 1)}
        manifest["generatedAt"] = now
        with open(mpath, "w", encoding="utf-8") as f:
            f.write(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
