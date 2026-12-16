#!/usr/bin/env python3
"""기본 시드(seed-{lang}.json) 미번역 카드에 한국어 뜻을 채우고 Gemini 교정표(DROP·FIX)를 반영한다.

교정표 형식은 b2_apply_ko.py와 같다 (data/base/ko-tables/{lang}.txt).
    #DROP   한 줄에 카드 id 하나. 시드에서 뺀다 (인명·축약 발음 표기 등).
    #FIX    id<TAB>pos<TAB>koGloss<TAB>enGloss(; 구분). 품사·뜻을 바로잡는다.
    #TABLE  id<TAB>koGloss. 빈 koGloss를 채운다.

B2 팩과 다른 점
  - 복수형·여성형·비교급처럼 시드에 원형 카드가 이미 있는 활용형 카드(MERGE)는 원형 카드로 합친다.
    meta.idAliases[옛 id] = 원형 id 로 남겨 앱이 학습 기록(state.srs)을 옮기게 하고,
    inflectionMap[활용형] = 원형 으로 넣어 본문에서 그 형태를 눌러도 원형 카드가 열리게 한다.
  - 대소문자만 다른 중복 카드(august ↔ August)도 같은 방식으로 합친다.
  - DROP·MERGE로 사라진 카드를 가리키던 idAliases는 새 대상으로 고치거나 지운다.
  - curriculum.json(it·de)의 seedLemmas가 시드에 모두 남아 있는지 확인한다 (누락이면 중단).

사용법:
    python3 scripts/base_apply_ko.py --langs en,it
"""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
from b2_apply_ko import read_table, kaikki_entry, regrammar, new_forms, cross_of  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TABLES = os.path.join(ROOT, "data", "base", "ko-tables")

# 활용형 카드 → 합칠 원형 표제어. 뜻이 따로 굳은 형태(tears 눈물, lies, changes, runs, ones, nuts,
# longer, remaining, bambina, fa, feci, sulla, alla…)는 합치지 않고 FIX로 고친 카드를 그대로 둔다.
MERGE = {
    "en": {"legs": "leg", "dogs": "dog", "keys": "key", "lights": "light", "bones": "bone", "wings": "wing",
           "boots": "boot", "messages": "message", "phones": "phone", "stones": "stone", "cookies": "cookie",
           "bugs": "bug", "sheets": "sheet", "biggest": "big", "oldest": "old", "higher": "high",
           "faster": "fast", "revealed": "reveal", "august": "August", "november": "November"},
    "it": {"mani": "mano", "piccola": "piccolo", "brutta": "brutto", "bianca": "bianco", "grossa": "grosso",
           "persa": "perso", "pulita": "pulito", "cari": "caro", "ricca": "ricco", "topi": "topo",
           "leggera": "leggero", "chiama": "chiamare", "sto": "stare", "questi": "questo"},
    "de": {"passiert": "passieren", "gewesen": "sein", "Lag": "liegen", "Steig": "steigen", "Brüder": "Bruder",
           "spuren": "Spur", "dingen": "Ding", "brach": "brechen", "grünen": "grün", "haaren": "Haar",
           "arten": "Art", "Blau": "blau", "allem": "alles", "allen": "alle", "Frische": "frisch"},
}
# 합치면서 원형 카드 뜻이 좁거나 틀린 것 바로잡기
BASE_KO = {
    "it": {"topo": "쥐, (컴퓨터) 마우스", "perso": "잃어버린, 길 잃은", "grosso": "큰, 굵은, 중대한",
           "caro": "친애하는, 소중한, 비싼", "questo": "이, 이것, 이 사람", "stare": "있다, 지내다, 머무르다"},
    "de": {"rot": "빨간, 붉은", "Russe": "러시아인 (남성)", "liegen": "누워 있다, 놓여 있다, 위치하다",
           "grün": "초록색의, 녹색의", "Fremde": "낯선 사람, 이방인, 타국"},
}
BASE_EN = {
    "de": {"rot": ["red"], "Russe": ["Russian (man)"], "grün": ["green"]},
}
# 표제어 표기 바로잡기 (경칭·고유명사)
LEMMA_FIX = {"en": {"mr": "Mr", "dr": "Dr", "santa": "Santa"},
             # de: 형용사·부사·전치사·대명사가 명사처럼 대문자로 들어간 카드, 활용형 표제어
             "de": {"Prima": "prima", "Schick": "schick", "Treu": "treu", "Positiv": "positiv", "Negativ": "negativ",
                    "Rund": "rund", "Trotz": "trotz", "Niemand": "niemand", "Nix": "nix", "Au": "au",
                    "Brillant": "brillant", "Leisten": "leisten", "Füllen": "füllen", "KM": "km", "Rote": "rot",
                    "russen": "Russe"}}
# 품사를 잘못 읽어 만든 엉터리 활용형 (Ding을 dingen 동사로 읽어 dingt·dingte…)을 가진 카드
JUNK_FORMS = {"de": {"spuren", "dingen", "grünen", "haaren", "arten", "russen", "brach"}}
# Kaikki 발췌에 없는 기본 시드 단어의 품사 변경: 문법·활용형을 직접 넣음
GRAMMAR_FIX = {
    "de": {"leisten": ({"aux": "haben", "forms3": ["leistet", "", "geleistet"]},
                       ["leiste", "leistest", "leistet", "leistete", "leisteten", "geleistet"]),
           "füllen": ({"aux": "haben", "forms3": ["füllt", "", "gefüllt"]},
                      ["fülle", "füllst", "füllt", "füllte", "füllten", "gefüllt"]),
           "Russe": ({"article": "der", "plural": "Russen"}, ["russen"]),
           "Englisch": ({"article": "das"}, []), "Spanisch": ({"article": "das"}, [])},
}


def curriculum_lemmas(lang):
    path = os.path.join(ROOT, "curriculum.json")
    if not os.path.exists(path):
        return set()
    cur = json.load(open(path, encoding="utf-8")).get(lang)
    out = set()

    def walk(x):
        if isinstance(x, dict):
            for k, v in x.items():
                if k == "seedLemmas" and isinstance(v, list):
                    out.update(str(w) for w in v)
                else:
                    walk(v)
        elif isinstance(x, list):
            for v in x:
                walk(v)
    walk(cur)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--tables", default=TABLES)
    ap.add_argument("--kaikki", default="/home/user/work")
    ap.add_argument("--langs", default="en,it,de")
    args = ap.parse_args()
    for lang in args.langs.split(","):
        path = os.path.join(ROOT, f"seed-{lang}.json")
        seed = json.load(open(path, encoding="utf-8"))
        kai = json.load(open(os.path.join(args.kaikki, f"kaikki-{lang}.json"), encoding="utf-8"))
        drop, fix, table = read_table(os.path.join(args.tables, f"{lang}.txt"))
        cards = seed["cards"]
        by_id = {c["id"]: c for c in cards}
        by_lemma = {c["lemma"]: c for c in cards}
        empty = {c["id"] for c in cards if not c.get("koGloss")}
        miss = [i for i in list(table) + drop + list(fix) if i not in by_id]
        if miss:
            sys.exit(f"{lang}: 시드에 없는 id {miss[:5]}")
        left = empty - set(table) - set(drop) - set(fix)
        if left:
            sys.exit(f"{lang}: 교정표에 없는 빈 카드 {sorted(left)[:5]}")
        im = seed.setdefault("inflectionMap", {})
        aliases = seed["meta"].setdefault("idAliases", {})
        stats = {"filled": 0, "dropped": 0, "fixed": 0, "posChanged": 0, "merged": 0}

        for k in [k for k, v in im.items() if v in JUNK_FORMS.get(lang, set())]:
            del im[k]
        # 0) 표제어 표기 교정 (Kaikki 조회·활용형이 고친 표제어를 쓰도록 먼저)
        for old, new in LEMMA_FIX.get(lang, {}).items():
            c = by_lemma.pop(old, None)
            if c:
                c["lemma"] = new
                by_lemma[new] = c
                for k, v in im.items():
                    if v == old:
                        im[k] = new

        # 1) DROP
        drop_set = set(drop)
        dropped_lemmas = {by_id[i]["lemma"] for i in drop}
        stats["dropped"] = len(drop)

        # 2) koGloss 채우기 + FIX
        for c in cards:
            ko = table.get(c["id"])
            if ko and ko != "DROP" and not c.get("koGloss") and c["id"] not in drop_set:
                c["koGloss"] = ko
                stats["filled"] += 1
        for i, fx in fix.items():
            if i in drop_set:
                continue
            c = by_id[i]
            old_pos = c["pos"]
            ent = kaikki_entry(kai, c["lemma"], fx["pos"])
            c["koGloss"] = fx["ko"]
            c["enGloss"] = fx["en"]
            if fx["pos"] != old_pos:
                stats["posChanged"] += 1
                c["grammar"] = regrammar(lang, c, fx["pos"], ent)
                c["pos"] = fx["pos"]
                # 옛 품사의 활용형은 Kaikki에서 새 품사 항목을 찾았을 때만 바꿈
                # (못 찾으면 형용사 변화형 positive·gekochte 같은 쓸모 있는 형태를 그대로 둠)
                if ent:
                    for k in [k for k, v in im.items() if v == c["lemma"]]:
                        del im[k]
                for form in new_forms(lang, c["lemma"], ent):
                    im.setdefault(form, c["lemma"])
                cross = cross_of(lang, ent)
                if cross:
                    c["crossLang"] = cross
            if lang != "en":
                c["crossLang"] = {"en": fx["en"][0].split(";")[0].replace("to ", "", 1).split(" (")[0]}
            stats["fixed"] += 1

        # 3) MERGE: 활용형 카드를 원형 카드로 합침
        merged = {}
        for form, base in MERGE.get(lang, {}).items():
            src, dst = by_lemma.get(form), by_lemma.get(base)
            if not src or not dst or src["id"] in drop_set:
                sys.exit(f"{lang}: 합칠 카드 없음 {form}→{base}")
            merged[src["id"]] = dst["id"]
            aliases[src["id"]] = dst["id"]
            if form.lower() != base.lower():
                im[form.lower()] = dst["lemma"]
            for k, v in list(im.items()):
                if v == form:
                    im[k] = dst["lemma"]
            stats["merged"] += 1
        for lem, ko in BASE_KO.get(lang, {}).items():
            by_lemma[lem]["koGloss"] = ko
        for lem, en in BASE_EN.get(lang, {}).items():
            by_lemma[lem]["enGloss"] = en
        for lem, (gram, forms) in GRAMMAR_FIX.get(lang, {}).items():
            c = by_lemma[lem]
            c["grammar"] = gram
            for form in forms:
                im[form] = lem

        gone = drop_set | set(merged)
        seed["cards"] = cards = [c for c in cards if c["id"] not in gone]
        removed_lemmas = dropped_lemmas | {by_id[i]["lemma"] for i in merged}
        live_lemmas = {c["lemma"] for c in cards}
        for k in [k for k, v in im.items() if v in removed_lemmas and v not in live_lemmas]:
            del im[k]
        # 사라진 카드를 가리키는 별칭 정리
        for old, new in list(aliases.items()):
            new = merged.get(new, new)
            if new in drop_set:
                del aliases[old]
            else:
                aliases[old] = new

        # 4) curriculum 확인
        need = curriculum_lemmas(lang)
        have = {c["lemma"].lower() for c in cards} | {k.lower() for k in im}
        lost = sorted(w for w in need if w.lower() not in have)
        if lost:
            sys.exit(f"{lang}: curriculum seedLemmas 누락 {lost[:10]}")

        still = [c["id"] for c in cards if not c.get("koGloss")]
        seed["meta"]["cardCount"] = len(cards)
        seed["meta"]["inflectionCount"] = len(im)
        seed["meta"]["koFilledAt"] = "2026-12-16"
        with open(path, "w", encoding="utf-8") as f:
            json.dump(seed, f, ensure_ascii=False, separators=(",", ":"))
        stats.update(cards=len(cards), inflections=len(im), emptyKo=len(still),
                     curriculumChecked=len(need), aliases=len(aliases))
        print(lang, json.dumps(stats, ensure_ascii=False))


if __name__ == "__main__":
    main()
