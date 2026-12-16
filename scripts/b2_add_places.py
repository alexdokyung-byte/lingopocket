#!/usr/bin/env python3
"""B2 팩 보강: 주요 국가·대륙·도시 이름 카드 (Gemini 'B2 마무리 보강 요청서' 화이트리스트).

b2_build_cards.py는 고유명사를 일부러 빼므로, 학습 가치가 큰 지명만 이 스크립트로 따로 넣습니다.
  - 기본 시드나 B2 팩에 같은 표제어가 이미 있으면 건너뜀 (여러 번 실행해도 결과 같음)
  - 기본 시드의 오염된 지명 카드(en japan='옻칠', china='도자기', canada='포르투갈 용량 단위',
    india='NATO 음성 문자', berlin='마차', turkey='칠면조' + 나라 예문, it roma='쌀 품종')는
    ID를 유지한 채 지명 카드로 제자리 교정
  - 예문은 Tatoeba에서 지명이 그대로 나오는 문장 (it·de는 영어 번역 있는 문장, 한국어 번역 우선)

사용법 (b2_build_cards.py 다음, build_seed_graph.py 전에):
    python3 scripts/b2_add_places.py --tatoeba <tatoeba 폴더>
"""
import argparse
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import b2_build_cards as B  # noqa: E402

import wordfreq  # noqa: E402

# (한국어, 영어, 이탈리아어, 독일어, 종류) — 해당 언어 목록에 없는 지명은 None
PLACES = [
    ("독일", "Germany", "Germania", "Deutschland", "country"),
    ("오스트리아", "Austria", "Austria", "Österreich", "country"),
    ("스위스", "Switzerland", "Svizzera", "Schweiz", "country"),
    ("이탈리아", "Italy", "Italia", "Italien", "country"),
    ("프랑스", "France", "Francia", "Frankreich", "country"),
    ("스페인", "Spain", "Spagna", "Spanien", "country"),
    ("잉글랜드, 영국", "England", "Inghilterra", "England", "country"),
    ("영국", "Britain", None, "Großbritannien", "country"),
    ("네덜란드", "Netherlands", "Olanda", "Niederlande", "country"),
    ("벨기에", None, "Belgio", "Belgien", "country"),
    ("포르투갈", "Portugal", "Portogallo", "Portugal", "country"),
    ("그리스", "Greece", "Grecia", "Griechenland", "country"),
    ("폴란드", None, "Polonia", "Polen", "country"),
    ("러시아", "Russia", "Russia", "Russland", "country"),
    ("튀르키예, 터키", "Turkey", "Turchia", "Türkei", "country"),
    ("스웨덴", "Sweden", "Svezia", "Schweden", "country"),
    ("한국", "Korea", "Corea", "Korea", "country"),
    ("대한민국, 한국", None, None, "Südkorea", "country"),
    ("일본", "Japan", "Giappone", "Japan", "country"),
    ("중국", "China", "Cina", "China", "country"),
    ("미국", None, None, "USA", "country"),
    ("아메리카, 미국", "America", "America", "Amerika", "country"),
    ("캐나다", "Canada", "Canada", "Kanada", "country"),
    ("호주, 오스트레일리아", "Australia", "Australia", "Australien", "country"),
    ("인도", "India", "India", "Indien", "country"),
    ("브라질", "Brazil", "Brasile", "Brasilien", "country"),
    ("유럽", "Europe", "Europa", "Europa", "continent"),
    ("아시아", "Asia", "Asia", "Asien", "continent"),
    ("아프리카", "Africa", "Africa", "Afrika", "continent"),
    ("서울", "Seoul", "Seul", "Seoul", "city"),
    ("도쿄", "Tokyo", "Tokyo", "Tokio", "city"),
    ("로마", "Rome", "Roma", "Rom", "city"),
    ("밀라노", "Milan", "Milano", "Mailand", "city"),
    ("피렌체", "Florence", "Firenze", "Florenz", "city"),
    ("베네치아", "Venice", "Venezia", "Venedig", "city"),
    ("나폴리", "Naples", "Napoli", "Neapel", "city"),
    ("뮌헨", "Munich", "Monaco", "München", "city"),
    ("베를린", "Berlin", "Berlino", "Berlin", "city"),
    ("빈, 비엔나", "Vienna", "Vienna", "Wien", "city"),
    ("취리히", "Zurich", "Zurigo", "Zürich", "city"),
    ("제네바", None, "Ginevra", "Genf", "city"),
    ("파리", "Paris", "Parigi", "Paris", "city"),
    ("런던", "London", "Londra", "London", "city"),
    ("프라하", None, "Praga", "Prag", "city"),
    ("토리노", None, "Torino", None, "city"),
    ("볼로냐", None, "Bologna", None, "city"),
    ("피사", None, "Pisa", None, "city"),
    ("마드리드", None, "Madrid", None, "city"),
    ("바르셀로나", None, "Barcellona", None, "city"),
    ("함부르크", None, None, "Hamburg", "city"),
    ("프랑크푸르트", None, None, "Frankfurt", "city"),
    ("쾰른", None, None, "Köln", "city"),
    ("잘츠부르크", None, None, "Salzburg", "city"),
    ("뉴욕", "New York", None, None, "city"),
]
EN_GLOSS = {"Britain": ["Britain", "United Kingdom"], "America": ["America", "United States"],
            "Netherlands": ["Netherlands"], "Korea": ["Korea"]}
EN_NAME = {"USA": "USA", "Südkorea": "South Korea", "Belgien": "Belgium", "Belgio": "Belgium", "Polen": "Poland",
           "Polonia": "Poland", "Genf": "Geneva", "Ginevra": "Geneva", "Prag": "Prague", "Praga": "Prague",
           "Torino": "Turin", "Bologna": "Bologna", "Pisa": "Pisa", "Madrid": "Madrid", "Barcellona": "Barcelona",
           "Hamburg": "Hamburg", "Frankfurt": "Frankfurt", "Köln": "Cologne", "Salzburg": "Salzburg",
           "Großbritannien": "Great Britain", "Olanda": "Netherlands"}

# 독일어: 정관사를 늘 붙이는 나라 이름
DE_ARTICLE = {"Schweiz": ("f", "die", "항상 정관사 (die Schweiz, in der Schweiz)"),
              "Türkei": ("f", "die", "항상 정관사 (die Türkei, in der Türkei)"),
              "Niederlande": ("pl", "die", "항상 복수 정관사 (die Niederlande, in den Niederlanden)"),
              "USA": ("pl", "die", "항상 복수 정관사 (die USA, in den USA)")}
# 이탈리아어 나라·대륙 성 (도시 이름은 관사 없이 씀)
IT_GENDER = {"Portogallo": "m", "Belgio": "m", "Giappone": "m", "Canada": "m", "Brasile": "m"}
IT_NOTE = {"Monaco": "독일 뮌헨 = Monaco (di Baviera); 나라 모나코도 Monaco"}
EN_FIX_BASE = {"japan": "Japan", "china": "China", "canada": "Canada", "india": "India", "berlin": "Berlin",
               "turkey": "Turkey"}
IT_FIX_BASE = {"roma": "Roma"}


def it_grammar(name, kind):
    if kind == "city":
        return {"note": IT_NOTE[name]} if name in IT_NOTE else {}
    g = IT_GENDER.get(name, "f")
    return {"gender": g, "article": B.it_article(name, g)}


def de_grammar(name, kind):
    if name in DE_ARTICLE:
        g, art, note = DE_ARTICLE[name]
        return {"gender": g, "article": art, "articleNote": note}
    return {"gender": "n", "articleNote": "관사 없이 씀 (in/nach " + name + ")"} if kind != "continent" \
        else {"gender": "n"}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", default=os.path.join(os.path.dirname(__file__), ".."))
    ap.add_argument("--tatoeba", required=True)
    args = ap.parse_args()
    tato = B.Tatoeba(args.tatoeba)
    now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    col = {"en": 1, "it": 2, "de": 3}
    for lang in ("en", "it", "de"):
        base_path = os.path.join(args.repo, f"seed-{lang}.json")
        pack_path = os.path.join(args.repo, f"seed-{lang}-b2.json")
        base = json.load(open(base_path, encoding="utf-8"))
        pack = json.load(open(pack_path, encoding="utf-8"))
        cross_of = {}
        for row in PLACES:
            if row[col[lang]]:
                cross_of[row[col[lang]]] = {l2: row[col[l2]] for l2 in ("en", "it", "de")
                                            if l2 != lang and row[col[l2]]}
                if lang != "en" and "en" not in cross_of[row[col[lang]]] and row[col[lang]] in EN_NAME:
                    cross_of[row[col[lang]]]["en"] = EN_NAME[row[col[lang]]]

        # 1) 기본 시드의 오염된 지명 카드 제자리 교정
        fixed = []
        fixes = EN_FIX_BASE if lang == "en" else IT_FIX_BASE if lang == "it" else {}
        ko_of = {row[col[lang]]: row[0] for row in PLACES if row[col[lang]]}
        for c in base["cards"]:
            if c["lemma"] in fixes:
                name = fixes[c["lemma"]]
                kind = next(r[4] for r in PLACES if r[col[lang]] == name)
                c.update(lemma=name, pos="noun", koGloss=ko_of[name],
                         enGloss=EN_GLOSS.get(name, [EN_NAME.get(name, name if lang == "en" else
                                                                 cross_of[name].get("en", name))]),
                         grammar=it_grammar(name, kind) if lang == "it" else {},
                         crossLang=cross_of.get(name, {}), synonyms=[], antonyms=[], confusables=[])
                fixed.append(f"{c['id']}:{name}")

        # 2) 빠진 지명을 B2 팩에 추가
        have = {c["lemma"].lower() for c in base["cards"] + pack["cards"]}
        ids = [int(c["id"].split("-")[1]) for c in base["cards"] + pack["cards"]]
        ids += [int(k.split("-")[1]) for k in (base["meta"].get("idAliases") or {})]
        next_id = max(ids)
        sents, to_en, to_ko = tato.lang(lang)
        need = {row[col[lang]]: row for row in PLACES if row[col[lang]] and row[col[lang]].lower() not in have}
        hits = {name: [] for name in need}
        for sid, text in sents.items():
            if len(text) > 120:
                continue
            toks = set(B.TOKEN_RE.findall(text))
            for name in need:
                if (" " in name and name in text) or name in toks:
                    hits[name].append(sid)
        top = {w: i + 1 for i, w in enumerate(wordfreq.top_n_list(lang, 60000))}
        added, no_ex = [], []
        infl = pack.setdefault("inflectionMap", {})
        for name, row in need.items():
            exs = []
            for sid in hits[name]:
                text = sents[sid]
                en = "" if lang == "en" else tato.en_for(sid, to_en)
                if lang != "en" and not en:
                    continue
                ko = tato.ko_for(lang, sid, to_en, to_ko)
                exs.append((sid, text, en, ko, len(text.split())))
            kind = row[4]
            grammar = it_grammar(name, kind) if lang == "it" else de_grammar(name, kind) if lang == "de" else {}
            next_id += 1
            card = {
                "id": f"{lang}-{next_id:04d}", "lemma": name, "pos": "noun",
                "level": "A2" if kind != "city" else "B1", "track": "fluent",
                "freqRank": top.get(name.lower(), 99999), "ipa": "",
                "pronFlags": B.pron_flags(lang, name, grammar, ""),
                "enGloss": EN_GLOSS.get(name, [name]) if lang == "en" else
                [EN_NAME.get(name, cross_of[name].get("en", name))],
                "grammar": grammar, "register": "neutral", "region": [], "synonyms": [], "antonyms": [],
                "confusables": [], "crossLang": cross_of.get(name, {}), "examples": {},
                "koGloss": row[0], "meta": {"pack": "b2", "kind": "place"},
            }
            if exs:
                def rank(e, lo, hi):
                    sid, text, en, ko, n = e
                    return (0 if ko else 1, 0 if lo <= n <= hi else min(abs(n - lo), abs(n - hi)), n, sid)
                s = min(exs, key=lambda e: rank(e, 4, 9))
                rest = [e for e in exs if e[0] != s[0] and e[4] >= 9]
                mk = lambda e: {"text": e[1], "en": e[2], "ko": e[3], "blankTarget": name, "chunks": B.chunk(e[1])}
                card["examples"]["short"] = mk(s)
                if rest:
                    card["examples"]["long"] = mk(min(rest, key=lambda e: rank(e, 10, 18)))
            else:
                no_ex.append(name)  # 지명은 예문이 없어도 넣음 (요청서: 예문은 있으면 매칭)
                card["examples"]["short"] = None
            pack["cards"].append(card)
            added.append(name)
            if lang == "de" and name not in DE_ARTICLE and not name.endswith(("s", "z", "ß")):
                infl.setdefault((name + "s").lower(), name)  # 2격: Deutschlands, Berlins
            if lang == "it" and name == "Monaco":
                card["enGloss"] = ["Munich", "Monaco"]
        pack["meta"]["cardCount"] = len(pack["cards"])
        pack["meta"]["inflectionCount"] = len(infl)
        pack["meta"]["placesAddedAt"] = now
        print(f"[{lang}] 기본 시드 교정 {len(fixed)} {fixed}", file=sys.stderr)
        print(f"[{lang}] B2 팩 추가 {len(added)}장 (예문 없음 {len(no_ex)}: {no_ex})", file=sys.stderr)
        with open(pack_path, "w", encoding="utf-8") as f:
            json.dump(pack, f, ensure_ascii=False, separators=(",", ":"))
        if fixed:
            with open(base_path, "w", encoding="utf-8") as f:
                json.dump(base, f, ensure_ascii=False, separators=(",", ":"))
        mpath = os.path.join(args.repo, "manifest.json")
        m = json.load(open(mpath, encoding="utf-8"))
        L = m["languages"][lang]
        L["extraCounts"] = {"b2": len(pack["cards"])}
        L["extraSizeKB"] = {"b2": round(os.path.getsize(pack_path) / 1024, 1)}
        L["sizeKB"] = round(os.path.getsize(base_path) / 1024, 1)
        with open(mpath, "w", encoding="utf-8") as f:
            f.write(json.dumps(m, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
