#!/usr/bin/env python3
"""B2 어휘 확장 2단계(준비): Kaikki.org 덤프에서 후보 단어 항목만 뽑아 작은 JSON으로 저장.

입력  --kaikki-dir: kaikki.org-dictionary-{English,Italian,German}.jsonl.gz
      (https://kaikki.org/dictionary/<Lang>/kaikki.org-dictionary-<Lang>.jsonl.gz, CC BY-SA)
      data/b2/candidates-{lang}.tsv
출력  --out/kaikki-{lang}.json  {word: [entry, ...]}
      --out/kaikki-xlate.json  영어 표제어의 번역 항목 역색인 {lang: {word: [[enWord, enPos, sense, [ko...]], ...]}}

entry = {pos, senses:[{g, tags, formOf, altOf}], ipa, forms:[[form, tags]], head, syn, ant, tr}
  tr(영어만) = [[sense, {de:[], it:[], ko:[]}], ...]
"""
import argparse
import gzip
import os
import sys

import orjson

LANGS = {"en": "English", "it": "Italian", "de": "German"}
EXTRA = {"de": ["Würde", "weiß", "schwarz", "arm", "würde"],
         "it": ["divertire", "piantare", "assicurare", "concentrare", "occupare", "accomodare"]}


def wanted_words(repo, lang):
    out = set(EXTRA.get(lang, []))
    path = os.path.join(repo, "data", "b2", f"candidates-{lang}.tsv")
    with open(path, encoding="utf-8") as f:
        next(f)
        for line in f:
            p = line.rstrip("\n").split("\t")
            lem = p[1]
            out.update({lem, lem.lower(), lem[:1].upper() + lem[1:]})
    return out


def all_translations(e):
    """최상위 translations와 뜻별(senses[].translations) 항목을 모두 모음 (덤프 버전에 따라 위치가 다름)."""
    out = list(e.get("translations") or [])
    for s in e.get("senses") or []:
        gl = (s.get("glosses") or [""])[-1]
        for t in s.get("translations") or []:
            if not t.get("sense"):
                t = dict(t, sense=gl)
            out.append(t)
    return out


def compact(e, with_tr):
    senses = []
    for s in e.get("senses") or []:
        gl = s.get("glosses") or s.get("raw_glosses") or []
        if not gl:
            continue
        senses.append({
            "g": gl[-1],
            "tags": s.get("tags") or [],
            "formOf": [x.get("word") for x in s.get("form_of") or [] if x.get("word")],
            "altOf": [x.get("word") for x in s.get("alt_of") or [] if x.get("word")],
            "syn": [x["word"] for x in s.get("synonyms") or [] if x.get("word")][:4],
            "cats": [c["name"] if isinstance(c, dict) else c for c in s.get("categories") or []
                     if "vulgar" in str(c).lower() or "offensive" in str(c).lower()
                     or "derogatory" in str(c).lower() or "given names" in str(c).lower()
                     or "surnames" in str(c).lower()],
        })
    ipa = next((x["ipa"] for x in e.get("sounds") or [] if x.get("ipa")), "")
    ent = {
        "pos": e.get("pos"),
        "senses": senses,
        "ipa": ipa,
        "forms": [[f.get("form"), f.get("tags") or []] for f in (e.get("forms") or [])[:80] if f.get("form")],
        "head": ((e.get("head_templates") or [{}])[0] or {}).get("expansion", ""),
        "syn": [x["word"] for x in e.get("synonyms") or [] if x.get("word")][:6],
        "ant": [x["word"] for x in e.get("antonyms") or [] if x.get("word")][:4],
    }
    if with_tr:
        groups = {}
        for t in all_translations(e):
            lc = t.get("lang_code") or t.get("code")
            if lc not in ("de", "it", "ko") or not t.get("word"):
                continue
            g = groups.setdefault(t.get("sense") or "", {"de": [], "it": [], "ko": []})
            if t["word"] not in g[lc]:
                g[lc].append(t["word"])
        ent["tr"] = [[k, v] for k, v in groups.items()]
    return ent


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--kaikki-dir", required=True)
    ap.add_argument("--repo", default=os.path.join(os.path.dirname(__file__), ".."))
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)
    wanted = {l: wanted_words(args.repo, l) for l in LANGS}
    xlate = {"it": {}, "de": {}}
    for lang, name in LANGS.items():
        path = os.path.join(args.kaikki_dir, f"kaikki.org-dictionary-{name}.jsonl.gz")
        out = {}
        n = 0
        with gzip.open(path, "rb") as f:
            for line in f:
                n += 1
                e = orjson.loads(line)
                w = e.get("word")
                if not w:
                    continue
                trs = all_translations(e) if lang == "en" else []
                if trs:
                    for t in trs:
                        lc = t.get("lang_code") or t.get("code")
                        tw = t.get("word")
                        if lc in xlate and tw and (tw in wanted[lc]):
                            kos = [x["word"] for x in trs
                                   if (x.get("lang_code") or x.get("code")) == "ko" and x.get("sense") == t.get("sense") and x.get("word")]
                            xlate[lc].setdefault(tw, []).append([w, e.get("pos"), t.get("sense") or "", kos[:4]])
                if w in wanted[lang]:
                    out.setdefault(w, []).append(compact(e, lang == "en"))
        with open(os.path.join(args.out, f"kaikki-{lang}.json"), "wb") as f:
            f.write(orjson.dumps(out))
        print(f"[{lang}] {n} lines, {len(out)} words kept", file=sys.stderr)
    with open(os.path.join(args.out, "kaikki-xlate.json"), "wb") as f:
        f.write(orjson.dumps(xlate))
    print("xlate", {k: len(v) for k, v in xlate.items()}, file=sys.stderr)


if __name__ == "__main__":
    main()
