#!/usr/bin/env python3
"""B2 어휘 확장 1단계: 후보 단어 추출.

입력
  - FrequencyWords 2018 50k 목록 (OpenSubtitles, CC BY-SA 4.0)
    https://github.com/hermitdave/FrequencyWords  -> --fw-dir/fw_{lang}.txt
  - wordfreq (일반 텍스트 빈도, Zipf)  pip install wordfreq
  - simplemma (표제어 복원)            pip install simplemma
  - 현재 시드 seed-{lang}.json (이미 있는 단어 제외)

출력
  data/b2/candidates-{lang}.tsv  (rank, lemma, score, subtitleCount, zipf, forms)

규칙
  - 활용형을 simplemma로 표제어로 모은 뒤 빈도를 합산
  - 시드에 이미 있는 표제어/활용형, idAliases 대상은 제외
  - simplemma가 모르는 단어, 숫자·기호, 2글자 이하, 고유명사(영어 사전에서 대문자 표제어) 제외
  - 점수 = 자막 빈도 순위와 wordfreq Zipf(일반 텍스트)를 섞어 구어 편향을 줄임
"""
import argparse
import json
import math
import os
import re
import sys

import simplemma
import wordfreq

LANGS = ("en", "it", "de")
TARGET_TOTAL = 5800  # 언어별 목표 카드 수 (5,500~6,000)
WORD_RE = re.compile(r"^[a-zàâäèéêëìîïòóôöùûüßç'-]+$")

# 자막 말뭉치 특유의 잡음 (감탄사, 축약, 비속어 철자 등)
NOISE = {
    "en": {"gonna", "wanna", "gotta", "yeah", "hey", "okay", "ok", "uh", "um", "huh", "oh", "ah",
           "hmm", "whoa", "ain", "ya", "yo", "mr", "mrs", "ms", "dr", "sir", "ma'am", "blah"},
    "it": {"ok", "okay", "ehi", "ah", "oh", "eh", "uh", "beh", "mah", "boh", "ciao", "sig", "dott"},
    "de": {"ok", "okay", "hey", "ja", "nee", "na", "äh", "ähm", "oh", "ah", "hm", "tja", "hallo"},
}


# 전치사+관사 축약형 등 닫힌 품사 (카드가 아니라 문법 항목)
CLOSED = {
    "en": set(),
    "it": {"del", "della", "dello", "dei", "degli", "delle", "nel", "nella", "nello", "nei", "negli",
           "nelle", "dal", "dalla", "dallo", "dai", "dagli", "dalle", "sul", "sulla", "sullo", "sui",
           "sugli", "sulle", "col", "coi", "all", "dell", "nell", "dall", "sull"},
    "de": {"zum", "zur", "vom", "beim", "ins", "ans", "aufs", "fürs", "ums", "durchs", "übers",
           "unters", "vors", "hinters", "daß", "am", "im"},
}

# 학습 카드에서 제외할 비속어 (B2 어휘 목표와 무관, 앱 전 연령 사용)
VULGAR = {
    "en": {"fuck", "fucking", "shit", "damn", "ass", "bitch", "dick", "crap", "bullshit", "asshole",
           "screw", "bastard", "piss", "pussy", "cock", "slut", "whore", "motherfucker", "goddamn",
           "jerk", "suck", "dumbass", "prick", "twat", "wanker", "bollocks", "tits", "boob"},
    "it": {"cazzo", "merda", "puttana", "stronzo", "casino", "fottere", "fottuto", "cazzata",
           "troia", "culo", "minchia", "vaffanculo", "porco", "coglione", "palle", "sfigato", "bastardo"},
    "de": {"arsch", "ficken", "scheiße", "scheiß", "verdammt", "mist", "hure", "schlampe",
           "arschloch", "wichser", "fotze", "schwanz", "kacke", "titten", "verfickt", "bastard"},
}

OTHER = {"en": ("it", "de"), "it": ("en", "de"), "de": ("en", "it")}


def looks_foreign_or_name(word, lang):
    """다른 언어에서도 비슷하게 흔한 단어 = 사람 이름·영어 차용·잡음 (Martin, Jack, the, and ...).
    고유 어휘는 언어마다 빈도가 크게 다르다는 점을 이용한다."""
    z = wordfreq.zipf_frequency(word, lang)
    if lang != "en" and wordfreq.zipf_frequency(word, "en") >= z + 0.3 and z < 5.5:
        return True  # 영어 단어가 섞인 것 (the, you, new ...)
    hits = sum(1 for o in OTHER[lang] if wordfreq.zipf_frequency(word, o) >= 3.0
               and abs(wordfreq.zipf_frequency(word, o) - z) < 1.0)
    return hits == 2 and lang != "en" or (lang == "en" and hits == 2 and z < 4.5)


def load_seed(path):
    with open(path, encoding="utf-8") as f:
        d = json.load(f)
    known = set()
    for c in d["cards"]:
        known.add(c["lemma"].lower())
    for form in d.get("inflectionMap", {}):
        known.add(form.lower())
    return d, known


def is_name(word):
    # 영어 사전 기준 대문자 표제어 = 사람·지명 (John, Berlin, Michael ...)
    lem = simplemma.lemmatize(word, lang="en")
    return simplemma.is_known(word, lang="en") and lem[:1].isupper() and lem.lower() == word


def build(lang, fw_path, seed_path, extra_needed):
    seed, known = load_seed(seed_path)
    lemmas = {}
    with open(fw_path, encoding="utf-8") as f:
        for rank, line in enumerate(f, 1):
            parts = line.split()
            if len(parts) != 2:
                continue
            word, cnt = parts[0].lower(), int(parts[1])
            if len(word) <= 2 or not WORD_RE.match(word) or word in NOISE[lang]:
                continue
            if word in known or word in CLOSED[lang] or word in VULGAR[lang]:
                continue  # 이미 시드가 처리하는 형태 / 축약 관사 / 비속어
            if "-" in word or word.startswith("'") or word.endswith("'"):
                continue
            if looks_foreign_or_name(word, lang):
                continue
            if not simplemma.is_known(word, lang=lang):
                continue
            if lang != "en" and is_name(word):
                continue
            lem = simplemma.lemmatize(word, lang=lang)
            if lang == "en" and lem[:1].isupper():
                continue  # 고유명사
            key = lem.lower()
            if len(key) <= 2 or key in NOISE[lang] or not WORD_RE.match(key):
                continue
            if key in known or key in CLOSED[lang] or key in VULGAR[lang]:
                continue
            e = lemmas.setdefault(key, {"lemma": lem, "count": 0, "forms": [], "bestRank": rank})
            e["count"] += cnt
            if len(e["forms"]) < 6:
                e["forms"].append(word)
    # 시드에 있는 단어 제외
    cands = []
    for key, e in lemmas.items():
        if not simplemma.is_known(key, lang=lang) and key not in e["forms"]:
            continue
        z = wordfreq.zipf_frequency(key, lang)
        if z < 2.5:  # 일반 텍스트에서 너무 드문 단어 (자막 전용 잡음)
            continue
        sub = math.log10(e["count"] + 1)
        e["zipf"] = round(z, 2)
        e["score"] = round(0.5 * z + 0.5 * (sub + 1.0), 3)
        cands.append(e)
    cands.sort(key=lambda e: -e["score"])
    return seed, cands[: int(extra_needed * 1.35)]  # 품질 필터에서 빠질 몫 35% 여유


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--fw-dir", required=True)
    ap.add_argument("--repo", default=os.path.join(os.path.dirname(__file__), ".."))
    ap.add_argument("--out", default=None)
    args = ap.parse_args()
    out_dir = args.out or os.path.join(args.repo, "data", "b2")
    os.makedirs(out_dir, exist_ok=True)
    for lang in LANGS:
        seed_path = os.path.join(args.repo, f"seed-{lang}.json")
        with open(seed_path, encoding="utf-8") as f:
            n_cards = len(json.load(f)["cards"])
        need = max(0, TARGET_TOTAL - n_cards)
        seed, cands = build(lang, os.path.join(args.fw_dir, f"fw_{lang}.txt"), seed_path, need)
        path = os.path.join(out_dir, f"candidates-{lang}.tsv")
        with open(path, "w", encoding="utf-8") as f:
            f.write("rank\tlemma\tscore\tsubtitleCount\tzipf\tforms\n")
            for i, e in enumerate(cands, 1):
                f.write(f"{i}\t{e['lemma']}\t{e['score']}\t{e['count']}\t{e['zipf']}\t{','.join(e['forms'])}\n")
        print(f"[{lang}] 시드 {n_cards}장 → 필요 {need}장, 후보 {len(cands)}개 → {path}", file=sys.stderr)


if __name__ == "__main__":
    main()
