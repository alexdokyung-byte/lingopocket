#!/usr/bin/env python3
"""B2 팩 미번역 카드에 한국어 뜻(koGloss)을 채우고 교정표(DROP·FIX)를 반영한다.

교정표 형식 (언어별 텍스트 파일 하나, 예: tables/en.txt)
    #DROP            → 한 줄에 카드 id 하나. 팩에서 뺀다.
    #FIX             → id<TAB>pos<TAB>koGloss<TAB>enGloss(; 로 구분). 품사와 영어 뜻을 바꾼다.
    #TABLE           → id<TAB>koGloss. 빈 koGloss를 채운다.

FIX로 품사가 바뀐 카드는 옛 품사에서 온 문법 정보·활용형·crossLang이 틀리므로
Kaikki(/home/user/work/kaikki-{lang}.json)의 새 품사 항목에서 다시 만든다.
옛 품사로 고른 예문이 새 뜻과 맞지 않는 카드는 EXAMPLE_FIX의 정규식에 맞는
Tatoeba 문장으로 다시 고른다.

사용법:
    python3 scripts/b2_apply_ko.py --tables /home/user/work/b2fix \
        --kaikki /home/user/work --tatoeba /home/user/dl/tatoeba
"""
import argparse
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(__file__))
from b2_build_cards import Tatoeba, chunk, TOKEN_RE, it_article  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KAIKKI_POS = {"noun": "noun", "verb": "verb", "adj": "adj", "adv": "adv", "prep": "prep", "conj": "conj",
              "num": "num", "intj": "intj", "pron": "pron"}

# 새 뜻에 맞는 예문을 찾는 정규식 (대소문자 무시). 맞는 문장이 없으면 원래 예문을 둔다.
EXAMPLE_FIX = {
    "en-4540": r"\b(?:the|a|its|our|their|his|her|company's)\s+founders?\b",
    "en-4556": r"\b(?:my|his|her|your|the|a|their|our)\s+thumbs?\b",
    "en-5023": r"\b(?:the|a)\s+butcher(?:'s)?\b",
    "en-5112": r"\b(?:the|a|thick|dense|heavy)\s+fog\b",
    "en-5137": r"\b(?:the|a)\s+ferry\b",
    "en-5245": r"\b(?:a|the)\s+herds?\b",
    "en-5470": r"\b(?:a|the|this|that|his|her)\s+pranks?\b",
    "en-5663": r"\b(?:the|my|his|her|your|of)\s+laces?\b",
    "en-5704": r"\b(?:the|a|garden)\s+hose\b",
    "en-5848": r"\b(?:an|the)\s+interns?\b",
    "en-5905": r"\b(?:the|a)\s+microwave\b",
    "en-6025": r"\b(?:the|in|by)\s+moonlight\b",
    "en-5801": r"\b(?:the|of|with)\s+grease\b",
    "en-4561": r"\b(?:looks?|looked|so|very|turned|is|was|you're|you\s+look)\s+pale\b",
    "en-4651": r"\b(?:to|will|we|they)\s+elect\b",
    "en-5657": r"\b(?:a|the|her|his)\s+wig\b",
    "it-3108": r"\bnon\s+(?:\w+\s+){1,2}manco\b|\bmanco\s+(?:morto|morta)\b",
    "it-5794": r"\btriangolar[ei]\b",
    "it-5908": r"\b(?:il|un|del|al|col|nel)\s+collare\b|\bcollari\b",
}
# 예문으로 쓰지 않을 말 (비속어·정치인 이름 등)
EXAMPLE_AVOID = re.compile(r"\b(?:shit\w*|fuck\w*|damn|putin|trump|hitler|mussolini|fascis\w*|nazi\w*)\b", re.I)


def read_table(path):
    drop, fix, table = [], {}, {}
    sec = None
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.rstrip("\n")
            if not line.strip():
                continue
            if line.startswith("#"):
                sec = line.strip()
                continue
            p = line.split("\t")
            if sec == "#DROP":
                drop.append(p[0].strip())
            elif sec == "#FIX":
                fix[p[0]] = {"pos": p[1], "ko": p[2], "en": [g.strip() for g in p[3].split(";") if g.strip()]}
            elif sec == "#TABLE":
                table[p[0]] = p[1].strip()
    return drop, fix, table


def kaikki_entry(kai, lemma, pos):
    for e in kai.get(lemma, []) + kai.get(lemma.lower(), []):
        if e.get("pos") == KAIKKI_POS.get(pos):
            return e
    return None


def en_plural(lemma, ent):
    for form, tags in (ent or {}).get("forms", []):
        if "plural" in tags and form != lemma and " " not in form:
            return form
    return None


def regrammar(lang, card, pos, ent):
    lemma = card["lemma"]
    if lang == "en":
        if pos == "noun":
            pl = en_plural(lemma, ent)
            return {"plural": pl} if pl else {}
        if pos == "verb":
            past = None
            for form, tags in (ent or {}).get("forms", []):
                if "past" in tags and " " not in form:
                    past = form
                    break
            past = past or (lemma + "d" if lemma.endswith("e") else lemma + "ed")
            return {"forms3": [lemma, past, past]}
        return {}
    if lang == "it" and pos == "noun":
        g = "m"
        pl = None
        for form, tags in (ent or {}).get("forms", []):
            if "plural" in tags and " " not in form:
                pl = form
                break
        if ent and "feminine" in (ent.get("head") or ""):
            g = "f"
        out = {"gender": g, "article": it_article(lemma, g)}
        if pl:
            out["plural"] = pl
        return out
    if pos == card.get("pos"):
        return card.get("grammar") or {}
    return {}


def new_forms(lang, lemma, ent):
    out = set()
    for form, tags in (ent or {}).get("forms", []):
        if " " in form or set(tags) & {"canonical", "romanization", "obsolete", "archaic", "alternative",
                                         "dialectal", "rare", "misspelling", "nonstandard"}:
            continue
        form = form.replace("̀", "").replace("́", "")
        if form and form != lemma:
            out.add(form)
    return out


def cross_of(lang, ent):
    if lang != "en" or not ent:
        return None
    cross = {}
    for _sense, grp in ent.get("tr", []):
        for l2 in ("it", "de"):
            if l2 not in cross and grp.get(l2):
                cross[l2] = grp[l2][0]
    return cross


def repick_examples(lang, card, pattern, tato, cache):
    if lang not in cache:
        cache[lang] = tato.lang(lang)
    sents, to_en, to_ko = cache[lang]
    rx = re.compile(pattern, re.I)
    cands = []
    for sid, text in sents.items():
        if not rx.search(text) or EXAMPLE_AVOID.search(text):
            continue
        en = "" if lang == "en" else tato.en_for(sid, to_en)
        ko = tato.ko_for(lang, sid, to_en, to_ko)
        cands.append((sid, text, en, ko, len(text.split())))
    if lang != "en" and any(e[2] for e in cands):
        cands = [e for e in cands if e[2]]   # 영어 번역이 있는 문장을 먼저 씀
    if not cands:
        return False

    def rank(e, lo, hi):
        sid, text, en, ko, n = e
        dist = 0 if lo <= n <= hi else min(abs(n - lo), abs(n - hi))
        return (dist, 0 if ko else 1, n, sid)

    def mk(e):
        sid, text, en, ko, n = e
        m = rx.search(text)
        toks = TOKEN_RE.findall(m.group(0))
        return {"text": text, "en": en, "ko": ko, "blankTarget": toks[-1] if toks else card["lemma"],
                "chunks": chunk(text)}

    short = min(cands, key=lambda e: rank(e, 4, 9))
    rest = [e for e in cands if e[0] != short[0] and e[4] >= 9]
    ex = {"short": mk(short)}
    if rest:
        ex["long"] = mk(min(rest, key=lambda e: rank(e, 10, 18)))
    card["examples"] = ex
    return True


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--tables", required=True)
    ap.add_argument("--kaikki", default="/home/user/work")
    ap.add_argument("--tatoeba", default="/home/user/dl/tatoeba")
    ap.add_argument("--langs", default="en,it,de")
    args = ap.parse_args()
    tato = Tatoeba(args.tatoeba)
    cache = {}
    for lang in args.langs.split(","):
        path = os.path.join(ROOT, f"seed-{lang}-b2.json")
        seed = json.load(open(path, encoding="utf-8"))
        kai = json.load(open(os.path.join(args.kaikki, f"kaikki-{lang}.json"), encoding="utf-8"))
        drop, fix, table = read_table(os.path.join(args.tables, f"{lang}.txt"))
        cards = seed["cards"]
        by_id = {c["id"]: c for c in cards}
        empty = {c["id"] for c in cards if not c.get("koGloss")}
        miss = [i for i in list(table) + drop + list(fix) if i not in by_id]
        if miss:
            sys.exit(f"{lang}: 팩에 없는 id {miss[:5]}")
        left = empty - set(table) - set(drop)
        stats = {"filled": 0, "dropped": 0, "fixed": 0, "posChanged": 0, "examples": [], "leftEmpty": len(left)}

        # 1) DROP
        dropped_lemmas = {by_id[i]["lemma"] for i in drop}
        seed["cards"] = cards = [c for c in cards if c["id"] not in set(drop)]
        im = seed.get("inflectionMap", {})
        for k in [k for k, v in im.items() if v in dropped_lemmas]:
            del im[k]
        stats["dropped"] = len(drop)

        # 2) koGloss
        for c in cards:
            ko = table.get(c["id"])
            if ko and ko != "DROP" and not c.get("koGloss"):
                c["koGloss"] = ko
                stats["filled"] += 1

        # 3) FIX
        for i, fx in fix.items():
            c = by_id[i]
            old_pos = c["pos"]
            ent = kaikki_entry(kai, c["lemma"], fx["pos"])
            c["koGloss"] = fx["ko"]
            c["enGloss"] = fx["en"]
            if fx["pos"] != old_pos:
                stats["posChanged"] += 1
                c["grammar"] = regrammar(lang, c, fx["pos"], ent)
                c["pos"] = fx["pos"]
                # 옛 품사에서 온 활용형을 지우고 새 품사의 활용형만 넣는다
                for k in [k for k, v in im.items() if v == c["lemma"]]:
                    del im[k]
                for form in new_forms(lang, c["lemma"], ent):
                    im.setdefault(form, c["lemma"])
                cross = cross_of(lang, ent)
                if cross is not None:
                    c["crossLang"] = cross
            if lang != "en":
                c["crossLang"] = {"en": fx["en"][0].split(";")[0].replace("to ", "", 1).split(" (")[0]}
            stats["fixed"] += 1
        for i, pat in EXAMPLE_FIX.items():
            if i.startswith(lang + "-") and i in by_id:
                ok = repick_examples(lang, by_id[i], pat, tato, cache)
                stats["examples"].append((i, by_id[i]["examples"]["short"]["text"] if ok else "(유지)"))

        seed["meta"]["cardCount"] = len(cards)
        seed["meta"]["inflectionCount"] = len(im)
        seed["meta"]["koFilledAt"] = "2026-12-16"
        with open(path, "w", encoding="utf-8") as f:
            json.dump(seed, f, ensure_ascii=False, separators=(",", ":"))
        print(lang, json.dumps({k: v for k, v in stats.items() if k != "examples"}, ensure_ascii=False))
        for i, t in stats["examples"]:
            print("   ", i, by_id[i]["lemma"], "→", t)


if __name__ == "__main__":
    main()
