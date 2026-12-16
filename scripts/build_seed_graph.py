#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
링고포켓 단어 그래프 만들기 (1안: 통합 그래프)

seed-{en,it,de}.json 카드마다 두 가지 연결을 붙입니다. B2 확장 팩(seed-{lang}-b2.json)이 있으면
기본 시드와 합친 전체 카드로 그래프를 만들고 각 파일에 나눠 씁니다 (A1~B2 사이 어족·연어 연결).
  - family : 같은 어족(파생어) 묶음 키. 예) en create·creation·creative·creator → "fam:en:create"
  - colloc : 예문에서 자주 함께 나오는 내용어 카드 ID (최대 4개)

원칙 (Gemini 초안에서 바꾼 점)
  - 어족은 '접미사를 떼고 고친 기본형이 실제로 시드에 있는 단어일 때만' 잇습니다.
    (초안의 '앞 5글자 자르기'는 inter·national·nation 같은 무관한 단어를 한 묶음으로 만들었음)
  - 예문 필드는 실제 스키마(examples.short/long.text)를 씁니다. (초안은 target 필드를 읽어 0건)
  - 영역(domain) 키워드 분류는 넣지 않습니다. 카드에 이미 track(travel/daily/fluent)이 있고,
    영어 키워드 몇 개로 it·de 단어를 분류하면 대부분 daily로 떨어져 정보가 없습니다.

사용법 (저장소 맨 위 폴더에서):
    python3 scripts/build_seed_graph.py --dry-run   # 통계·예시만 출력
    python3 scripts/build_seed_graph.py             # seed-*.json, manifest.json 갱신
"""
import argparse
import json
import math
import re
import time
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LANGS = ("en", "it", "de")
FUNCTION_POS = {"pron", "prep", "conj", "det", "art", "num", "intj"}
MAX_FAMILY = 12
MAX_COLLOC = 4
WINDOW = 3
# 빈도 상위 단어(say, can, this, nicht…)는 아무 단어와나 붙어 나와 연어 정보가 없음
COLLOC_MIN_RANK = 120
COLLOC_STOP = {
    "en": {"must", "may", "might", "their", "also", "each", "own", "such", "every", "mary", "york", "their",
           "whose", "shall", "cannot", "ought", "anyone", "everyone", "someone", "nobody"},
    "it": {"far", "aver", "maggior", "via", "pure", "dio"},
    "de": {"dafür", "Weiß", "Würde", "Wissen"},
}

# (떼어낼 접미사, 붙여 볼 기본형 어미들) — 결과가 시드에 실제로 있어야만 연결
SUFFIX_RULES = {
    "en": [
        ("ization", ["ize", "ise"]), ("isation", ["ise", "ize"]),
        ("ation", ["ate", "e", ""]), ("ition", ["ite", "e", ""]), ("ion", ["e", ""]),
        ("ment", [""]), ("ness", ["", "y"]), ("ity", ["", "e"]), ("ful", ["", "y"]),
        ("less", ["", "y"]), ("ous", ["", "e", "y"]), ("ive", ["e", ""]), ("ical", ["ic", "y", ""]),
        ("ally", ["al", ""]), ("ily", ["y"]), ("ly", ["", "le", "e"]), ("al", ["", "e"]),
        ("ist", ["", "y", "ism"]), ("ism", ["", "e"]), ("able", ["", "e"]), ("ible", ["", "e"]),
        ("ize", ["", "y"]), ("ence", ["ent", ""]), ("ance", ["ant", "", "e"]),
        ("ship", [""]), ("hood", [""]), ("er", ["", "e"]), ("or", ["", "e"]), ("y", ["", "e"]),
        ("ing", ["", "e"]),
    ],
    "it": [
        ("azione", ["are"]), ("izione", ["ire"]), ("zione", ["re"]), ("mente", ["", "o", "e"]),
        ("trice", ["re"]), ("tore", ["re"]), ("mento", ["re"]), ("ità", ["o", "e", "ico"]),
        ("ezza", ["o", "e"]), ("ista", ["o", "a", "e"]), ("ismo", ["o", "a", "e"]),
        ("abile", ["are"]), ("ibile", ["ere", "ire"]), ("oso", ["o", "a", "e"]),
        ("ale", ["o", "a", "e"]), ("ante", ["are"]), ("ente", ["ere", "ire"]),
        ("ata", ["are"]), ("ito", ["ire"]), ("are", ["o", "a"]),
    ],
    "de": [
        ("ungen", ["en", "n"]), ("ung", ["en", "n"]), ("heit", [""]), ("keit", [""]),
        ("lich", ["", "en", "e"]), ("ig", ["", "e"]), ("isch", ["", "e"]), ("schaft", [""]),
        ("erin", ["er", "en"]), ("in", [""]), ("er", ["en", "n", ""]), ("bar", ["en", "n"]),
        ("los", ["", "e"]), ("chen", ["", "e"]), ("nis", ["en", ""]), ("e", ["en"]),
    ],
}
MIN_STEM = {"en": 3, "it": 3, "de": 3}
# 접미사 규칙으로는 맞지만 뜻이 다른 짝 (사람이 확인해 막음)
FALSE_LINKS = {
    "en": {("career", "care"), ("offer", "off"), ("offering", "offer"), ("homer", "home"), ("better", "bet"),
           ("betty", "bet"), ("station", "state"), ("final", "fine"), ("highness", "high"), ("butter", "butt"),
           ("corner", "corn"), ("hardly", "hard"), ("lately", "late"), ("mister", "mist"), ("rally", "rall"),
           ("doctor", "doct"), ("mustard", "must"), ("sorry", "sore"), ("bully", "bull"), ("pretty", "pret"),
           ("hearty", "heart"), ("partial", "part"), ("party", "part"), ("matter", "mat"), ("letter", "let"),
           ("dinner", "din"), ("summer", "sum"), ("hammer", "ham"), ("manner", "man"), ("banner", "ban"),
           ("winner", "win"), ("liver", "live"), ("lover", "love"), ("lovely", "love"), ("country", "count"),
           ("county", "count"), ("finger", "fing"), ("ginger", "gin"), ("ready", "read"), ("body", "bod"),
           ("business", "busy"), ("business", "bus"), ("busy", "bus"), ("shoulder", "should"), ("mayor", "may"),
           ("shower", "show"), ("sonny", "son"), ("baby", "babe"), ("mission", "miss"), ("policy", "police"),
           ("story", "store"), ("lady", "lad"), ("early", "earl"), ("signal", "sign"), ("passion", "pass"),
           ("joey", "joe"), ("johnny", "john"), ("rocky", "rock"), ("buddy", "bud"), ("army", "arm"),
           ("barry", "bar"), ("tommy", "tom"), ("apartment", "apart"), ("holy", "hole"), ("belly", "bell"),
           ("tony", "tone"), ("legal", "leg"), ("bitter", "bite"), ("victory", "victor"), ("capable", "cap"),
           ("teddy", "ted"), ("penny", "pen"), ("massive", "mass"), ("petty", "pet"), ("ruby", "rub"),
           ("kitty", "kit"), ("instant", "instance"), ("instance", "instant"), ("counter", "count"),
           ("willing", "will"), ("mighty", "might"), ("tradition", "trade"), ("billy", "bill"), ("evening", "even"),
           ("parker", "park"), ("matter", "matt"), ("former", "form"), ("several", "severe"), ("pity", "pit"),
           ("gravity", "grave"), ("flower", "flow"), ("loser", "los"), ("responsible", "response"),},
    "it": {("mentire", "mente"), ("mentito", "mentire"), ("speciale", "specie"), ("specialmente", "speciale"),
           ("volante", "volare"), ("finale", "fine"), ("finalmente", "finale"), ("stazione", "stare"),
           ("solare", "solo"), ("canale", "cane"), ("natale", "nato"), ("famoso", "fame"), ("mostrare", "mostro"),
           ("legale", "lega"), ("principale", "principe"), ("università", "universo"), ("cancellare", "cancello"),
           ("notare", "noto"), ("fidare", "fido"), ("parente", "parere"), ("barista", "bara"),
           ("tenente", "tenere"), ("aspettare", "aspetto"), ("animale", "anima"), ("partire", "partito"),
           ("partito", "partire"), ("generale", "genere")},
    "de": {("wirklich", "wirken"), ("wirklichkeit", "wirklich"), ("leider", "leiden"), ("lieber", "lieben"),
           ("lade", "laden"), ("ladung", "laden"), ("möglich", "mögen"), ("möglichkeit", "möglich"),
           ("kaiser", "kais"), ("bitter", "bitten"), ("ehrlich", "ehren"), ("wetter", "wetten"),
           ("krieger", "kriegen"), ("papier", "papi"), ("lecker", "leck"), ("trauer", "trauen"),
           ("laster", "last"), ("herrlich", "herr"), ("lager", "lag"), ("daten", "date"), ("feier", "fein"),
           ("allein", "alle"), ("nachtisch", "nacht"), ("gewöhnlich", "gewöhnen"), ("heimlich", "heim"),
           ("bauer", "bauen"), ("wissenschaft", "wissen"), ("mannschaft", "mann"), ("erden", "erde"),
           ("leidenschaft", "leiden"), ("stunden", "stunde"), ("tagen", "tage"), ("neulich", "neu"),
           ("schade", "schaden"), ("gründlich", "gründen"), ("armer", "arm")},
}
# 이 접미사로 잇는 경우는 새 단어가 명사·형용사일 때만 (동사·부사끼리 우연히 겹치는 것 방지)
WORD_POS = {
    "en": {"er": {"noun", "adj"}, "or": {"noun", "adj"}, "y": {"noun", "adj"}, "ing": {"noun", "adj"},
           "ly": {"adv"}, "al": {"noun", "adj"}},
    # 독일어 -e·-er는 형용사 어미 변화(schöner, blauen)와 겹쳐 '명사 ← 동사'일 때만 잇습니다 (Fahrer ← fahren)
    "de": {"er": {"noun"}, "e": {"noun"}},
}
# 활용형이 엉뚱한 희귀 뜻 카드로 들어간 것(schönen='마사지하다', jungen='낳다', Tage='생리' 등)은
# 그래프에서 뺍니다. 카드 자체 교정은 3차 시드 정제 과제로 작업 로그에 남김.
GRAPH_SKIP = {
    "de": {"Süße", "Süßer", "süßen", "Freie", "Freier", "freien", "Einer", "einen", "Schöner", "schönen",
           "Tolle", "tollen", "Weißer", "weißen", "Blaue", "blauen", "Linke", "linken", "Grüne", "grünen",
           "Heiliger", "heiligen", "Gleiche", "gleichen", "Hasse", "Lese", "Liege", "Passe", "Gehöre", "Melde",
           "Bete", "Bleibe", "Schließe", "Klinge", "erden", "stunden", "tagen", "jungen", "Tage", "Trage",
           "Falle", "Fliege", "Rate", "Irre", "Leere", "Leisten", "Sage", "Esse", "Wolle", "Lade"},
}
# 접미사별로 기본형이 가져야 하는 품사 (player←play(verb), legal←leg(noun) 같은 우연 일치 방지)
BASE_POS = {"en": {"er": {"verb"}, "or": {"verb"}, "y": {"noun"}, "al": {"noun"}, "ity": {"adj"},
                   "ive": {"verb", "noun"}, "ing": {"verb"}},
            "de": {"er": {"verb"}, "e": {"verb"}, "in": {"noun"}}}
TOKEN_RE = re.compile(r"[^\W\d_]+(?:['’][^\W\d_]+)?", re.UNICODE)


def load(lang):
    return json.loads((ROOT / f"seed-{lang}.json").read_text(encoding="utf-8"))


def load_pack(lang):
    """B2 확장 팩(seed-{lang}-b2.json)이 있으면 함께 읽음. 그래프는 기본+팩 전체로 만들고 파일은 따로 씀."""
    path = ROOT / f"seed-{lang}-b2.json"
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None


def is_content(card):
    lemma = str(card.get("lemma") or "")
    return card.get("pos") not in FUNCTION_POS and len(lemma) >= 3 and card.get("pos") != "phrase"


def base_candidates(lang, word, pos=None):
    out = []
    for suf, ends in SUFFIX_RULES[lang]:
        need_pos = WORD_POS.get(lang, {}).get(suf)
        if need_pos and pos not in need_pos:
            continue
        if not word.endswith(suf):
            continue
        stem = word[: -len(suf)]
        if len(stem) < MIN_STEM[lang]:
            continue
        stems = [stem]
        if lang == "en":
            if len(stem) >= 2 and stem[-1] == stem[-2] and stem[-1] not in "aeiouls":
                stems.append(stem[:-1])          # running → run
            if stem.endswith("i"):
                stems.append(stem[:-1] + "y")    # happiness → happy
        if lang == "de":
            # Umlaut 되돌리기는 하지 않음(오연결이 더 많음)
            pass
        for s in stems:
            for e in ends:
                cand = s + e
                if cand != word:
                    out.append((cand, suf))
    return out


def build_families(lang, cards):
    by_lemma = {}
    for c in cards:
        if c.get("lemma") in GRAPH_SKIP.get(lang, ()):
            continue
        if is_content(c) and not (lang != "de" and str(c["lemma"])[:1].isupper()):
            by_lemma.setdefault(str(c["lemma"]).lower(), c)
    parent = {}

    def find(x):
        while parent.get(x, x) != x:
            parent[x] = parent.get(parent[x], parent[x])
            x = parent[x]
        return x

    def union(a, b):
        ra, rb = find(a), find(b)
        if ra != rb:
            # 더 짧은(기본형에 가까운) 단어를 대표로
            if (len(ra), ra) <= (len(rb), rb):
                parent[rb] = ra
            else:
                parent[ra] = rb

    links = []
    for low in by_lemma:
        for cand, suf in base_candidates(lang, low, by_lemma[low].get("pos")):
            if (low, cand) in FALSE_LINKS.get(lang, ()):
                continue
            if cand in by_lemma:
                need = BASE_POS.get(lang, {}).get(suf)
                if need and by_lemma[cand].get("pos") not in need:
                    continue
                union(low, cand)
                links.append((low, cand))
                break
    groups = defaultdict(list)
    for low in by_lemma:
        groups[find(low)].append(low)
    fam_of = {}
    fam_sizes = Counter()
    for root, members in groups.items():
        if 2 <= len(members) <= MAX_FAMILY:
            key = f"fam:{lang}:{root}"
            for m in members:
                fam_of[by_lemma[m]["id"]] = key
            fam_sizes[key] = len(members)
    return fam_of, fam_sizes, links


def build_collocations(lang, payload):
    cards = payload["cards"]
    by_lemma = {}
    for c in cards:
        low = str(c["lemma"]).lower()
        prev = by_lemma.get(low)
        if not prev or (c["lemma"] == low and prev["lemma"] != low):
            by_lemma[low] = c
    infl = {k.lower(): str(v).lower() for k, v in (payload.get("inflectionMap") or {}).items()}

    def to_card(tok):
        low = tok.lower().replace("’", "'")
        c = by_lemma.get(low)
        if not c and low in infl:
            c = by_lemma.get(infl[low])
        if not c or not is_content(c) or (c.get("freqRank") or 9999) < COLLOC_MIN_RANK \
                or c.get("lemma") in GRAPH_SKIP.get(lang, ()) or c.get("lemma") in COLLOC_STOP.get(lang, ()):
            return None
        if lang != "de" and str(c["lemma"])[:1].isupper():
            return None  # 인명·고유명사(Mary, Holmes) 제외
        return c

    sentences = set()
    for c in cards:
        for kind in ("short", "long"):
            ex = (c.get("examples") or {}).get(kind) or {}
            text = ex.get("text") if isinstance(ex, dict) else None
            if text:
                sentences.add(text.strip())
    df = Counter()
    pair = Counter()
    for s in sentences:
        seq = [to_card(t) for t in TOKEN_RE.findall(s)]
        for i in {cc["id"] for cc in seq if cc}:
            df[i] += 1
        # 문장 전체가 아니라 앞뒤 3단어 안에서 함께 나온 짝만 셉니다 (look forward, heute Abend)
        seen = set()
        for i, a in enumerate(seq):
            if not a:
                continue
            for b in seq[i + 1: i + 1 + WINDOW]:
                if b and b["id"] != a["id"]:
                    seen.add(tuple(sorted((a["id"], b["id"]))))
        for pr in seen:
            pair[pr] += 1
    n = max(1, len(sentences))
    scored = defaultdict(list)
    for (a, b), k in pair.items():
        if k < 2:
            continue
        # PMI × 횟수: 아무 데나 나오는 흔한 단어(get, make…)끼리의 짝은 점수가 낮음
        pmi = math.log((k * n) / (df[a] * df[b]))
        if pmi <= 1.0:
            continue
        score = pmi * math.log1p(k)
        scored[a].append((score, b))
        scored[b].append((score, a))
    colloc = {}
    for cid, lst in scored.items():
        lst.sort(reverse=True)
        colloc[cid] = [x for _, x in lst[:MAX_COLLOC]]
    return colloc, len(sentences)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--samples", type=int, default=12)
    args = ap.parse_args()
    build_id = time.strftime("%Y%m%d%H%M%S", time.gmtime())
    manifest_path = ROOT / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.exists() else {}

    for lang in LANGS:
        base = load(lang)
        pack = load_pack(lang)
        payload = {"meta": base.get("meta", {}), "cards": base["cards"] + (pack["cards"] if pack else []),
                   "inflectionMap": {**((pack or {}).get("inflectionMap") or {}), **(base.get("inflectionMap") or {})}}
        cards = payload["cards"]
        id2 = {c["id"]: c for c in cards}
        fam_of, fam_sizes, links = build_families(lang, cards)
        colloc, n_sent = build_collocations(lang, payload)
        print(f"[{lang}] 카드 {len(cards)} · 어족 {len(fam_sizes)}묶음/{len(fam_of)}장 · "
              f"연어 보유 {len(colloc)}장 (예문 {n_sent}개)")
        if args.dry_run:
            fams = defaultdict(list)
            for cid, key in fam_of.items():
                fams[key].append(id2[cid]["lemma"])
            for key, members in sorted(fams.items(), key=lambda kv: -len(kv[1]))[: args.samples]:
                print("   ", key, "→", ", ".join(sorted(members)))
            shown = 0
            for cid, lst in colloc.items():
                if id2[cid].get("freqRank", 9999) < 300:
                    print("    colloc", id2[cid]["lemma"], "→", ", ".join(id2[x]["lemma"] for x in lst))
                    shown += 1
                if shown >= args.samples:
                    break
            continue
        for c in cards:
            c.pop("family", None)
            c.pop("colloc", None)
            if c["id"] in fam_of:
                c["family"] = fam_of[c["id"]]
            if c["id"] in colloc:
                c["colloc"] = colloc[c["id"]]
        graph = {"builtAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                 "families": len(fam_sizes), "familyCards": len(fam_of), "collocCards": len(colloc),
                 "withPacks": ["b2"] if pack else []}
        for doc, name in ((base, f"seed-{lang}.json"), (pack, f"seed-{lang}-b2.json")):
            if not doc:
                continue
            meta = doc.setdefault("meta", {})
            meta["graph"] = graph
            meta["buildId"] = build_id
            (ROOT / name).write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    if not args.dry_run and manifest:
        manifest["buildId"] = build_id
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print("manifest buildId →", build_id)


if __name__ == "__main__":
    main()
