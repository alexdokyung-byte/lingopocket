#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
링고포켓 시드 최종 마감 (3차 정제 경계 카드 확정분, Gemini 회신서 '안 A')

clean_seeds_v3.py 결과(PR #9 병합본) 위에서 한 번 실행합니다.
- de: 동사 leben·gefallen·treffen 새 카드 추가(명사 Leben·Gefallen·Treffen은 유지),
      Grüne→grün·Irre→irre 제자리 교정, lauter→laut 승격 + Laute 병합,
      명사화 형용사는 원형이 시드에 있을 때만 병합(Süßer→süß, Verrückter→verrückt), Don 제거
- it: stivali → stivale(장화) 제자리 교정
- en: 변경 없음

사용법:
    python3 scripts/clean_seeds_v4.py --dry-run
    python3 scripts/clean_seeds_v4.py
    python3 scripts/build_seed_graph.py
"""
import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from clean_seeds_v3 import Cleaner  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent

DE_NEW_VERBS = {
    # 명사 카드(빈도 출처)를 기준으로 freqRank를 이어받음: 자막 토큰 leben/gefallen/treffen은 대부분 동사
    'leben': dict(noun='Leben', level='A1', ko='살다, 생활하다', en=['to live'],
                  forms=['lebe', 'lebst', 'lebt', 'lebte', 'lebten', 'gelebt'],
                  grammar={'forms3': ['lebt', 'lebte', 'gelebt']},
                  short=('Ich lebe in Berlin.', '저는 베를린에 살아요.'),
                  long=('Sie lebt schon seit drei Jahren in Deutschland.', '그녀는 벌써 3년째 독일에서 살고 있어요.'),
                  cross={'en': 'live', 'it': 'vivere'}),
    'gefallen': dict(noun='Gefallen', level='A2', ko='마음에 들다', en=['to please', 'to be liked by'],
                     forms=['gefalle', 'gefällst', 'gefällt', 'gefiel', 'gefielen'],
                     grammar={'forms3': ['gefällt', 'gefiel', 'gefallen']},
                     short=('Das gefällt mir sehr.', '그것이 제 마음에 아주 들어요.'),
                     long=('Wie hat dir der Film gestern gefallen?', '어제 본 영화가 마음에 들었니?'),
                     cross={'en': 'please', 'it': 'piacere'}),
    'treffen': dict(noun='Treffen', level='A1', ko='만나다, 마주치다', en=['to meet', 'to hit'],
                    forms=['treffe', 'triffst', 'trifft', 'traf', 'trafen', 'getroffen'],
                    grammar={'forms3': ['trifft', 'traf', 'getroffen']},
                    short=('Wir treffen uns morgen.', '우리는 내일 만나요.'),
                    long=('Ich treffe meine Freunde nach der Arbeit im Café.', '퇴근 후에 카페에서 친구들을 만나요.'),
                    cross={'en': 'meet', 'it': 'incontrare'}),
}
DE_NORMALIZE = {
    'Grüne': ('grün', 'adj', '초록색의, 녹색의', ['green'], ['grüne', 'grünen', 'grüner', 'grünes', 'grünem']),
    'Irre': ('irre', 'adj', '미친, 어처구니없는', ['crazy', 'insane', 'mad'], ['irrer', 'irres', 'irrem']),
    # laut 형용사 카드가 없어 lauter 카드를 승격 (명사 Laut '소리'는 유지, 조회는 소문자 형용사 우선)
    'lauter': ('laut', 'adj', '시끄러운, 큰 소리의', ['loud'], ['lauter', 'laute', 'lauten', 'lautes', 'lautem']),
}
DE_MERGE_IF_EXISTS = {'Laute': 'laut', 'Süßer': 'süß', 'Weißer': 'weiß', 'Schwarzer': 'schwarz',
                      'Verrückter': 'verrückt', 'Armer': 'arm'}
DE_ADJ_FORMS = ['e', 'en', 'er', 'es', 'em']
DE_REMOVE = {'Don'}

IT_NORMALIZE = {
    'stivali': ('stivale', 'noun', '장화, 부츠', ['boot'], ['stivali']),
}
IT_GRAMMAR = {'stivale': {'gender': 'm', 'article': 'lo', 'plural': 'stivali'}}


def ex(text, ko):
    return {'text': text, 'en': '', 'ko': ko, 'blankTarget': None, 'chunks': None}


def add_new_verbs(cl):
    cards = cl.cards
    nums = [int(c['id'].split('-')[1]) for c in cards if c['id'].split('-')[1].isdigit()]
    nxt = max(nums) + 1
    for lemma, spec in DE_NEW_VERBS.items():
        if cl.live(lemma) is not None:
            cl.report['skipped'].append(f'{lemma} (이미 있음)')
            continue
        noun = cl.live(spec['noun'])
        cid = f'de-{nxt:04d}'
        nxt += 1
        s_text, s_ko = spec['short']
        l_text, l_ko = spec['long']
        short = ex(s_text, s_ko)
        long = ex(l_text, l_ko)
        # 빈칸 정답: 예문 속 실제 형태
        for e in (short, long):
            toks = [t.strip('.,?!') for t in e['text'].split()]
            hit = next((t for t in toks if t.lower() in {lemma, *spec['forms']}), lemma)
            e['blankTarget'] = hit
        card = {
            'id': cid, 'lemma': lemma, 'pos': 'verb', 'level': spec['level'],
            'track': 'daily', 'freqRank': (noun or {}).get('freqRank', 9999),
            'ipa': '', 'pronFlags': [], 'enGloss': list(spec['en']), 'grammar': dict(spec['grammar']),
            'register': 'neutral', 'region': [], 'synonyms': [], 'antonyms': [], 'confusables': [],
            'crossLang': dict(spec['cross']), 'examples': {'short': short, 'long': long}, 'koGloss': spec['ko'],
        }
        # 기존 카드 순서 유지: 짝 명사 카드 바로 뒤에 넣음
        pos = cards.index(noun) + 1 if noun in cards else len(cards)
        cards.insert(pos, card)
        cl.by_exact[lemma] = card
        for f in spec['forms']:
            cl.infl[f] = lemma
        cl.report.setdefault('added', []).append(f"{cid} {lemma} ({spec['ko']}, freqRank {card['freqRank']} ← {spec['noun']})")


def clean_de(data):
    cl = Cleaner(data, 'de')
    for src, (lemma, pos, ko, en, forms) in DE_NORMALIZE.items():
        cl.normalize(src, lemma, pos, ko, en, forms)
    for src, target in DE_MERGE_IF_EXISTS.items():
        c = cl.live(src)
        if c is None:
            continue
        if cl.live(target) is None:
            cl.report.setdefault('kept', []).append(f'{src} (원형 {target} 카드 없음 → 유지)')
            continue
        cl.merge(c, target, [target + e for e in DE_ADJ_FORMS])
    for lemma in DE_REMOVE:
        cl.remove(lemma)
    add_new_verbs(cl)
    return cl.finish(), cl.report


def clean_it(data):
    cl = Cleaner(data, 'it')
    for src, (lemma, pos, ko, en, forms) in IT_NORMALIZE.items():
        cl.normalize(src, lemma, pos, ko, en, forms)
        c = cl.live(lemma)
        if c is not None and lemma in IT_GRAMMAR:
            c['grammar'] = dict(IT_GRAMMAR[lemma])
    return cl.finish(), cl.report


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()
    build_id = datetime.now(timezone.utc).strftime('%Y%m%d%H%M%S')
    now_iso = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    results = {}
    for lang, fn in (('de', clean_de), ('it', clean_it)):
        path = ROOT / f'seed-{lang}.json'
        data = json.loads(path.read_text(encoding='utf-8'))
        n0 = len(data['cards'])
        out, rep = fn(data)
        print(f"\n=== {lang}: {n0} → {len(out['cards'])}장 ===")
        for k, v in rep.items():
            if v:
                print(f'[{k}] {len(v)}')
                for line in v:
                    print('   ', line)
        results[lang] = out
    if args.dry_run:
        print('\n[dry-run] 파일은 바꾸지 않았습니다.')
        return
    mf_path = ROOT / 'manifest.json'
    mf = json.loads(mf_path.read_text(encoding='utf-8'))
    for lang, out in results.items():
        out['meta']['buildId'] = build_id
        out['meta']['cleanedAt'] = now_iso
        txt = json.dumps(out, ensure_ascii=False, separators=(',', ':'))
        (ROOT / f'seed-{lang}.json').write_text(txt, encoding='utf-8')
        info = mf.setdefault('languages', {}).setdefault(lang, {})
        info['cardCount'] = out['meta']['cardCount']
        info['inflectionCount'] = out['meta']['inflectionCount']
        info['sizeKB'] = round(len(txt.encode('utf-8')) / 1024, 1)
    mf['buildId'] = build_id
    mf['generatedAt'] = now_iso
    mf_path.write_text(json.dumps(mf, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(f'\n[OK] seed-de/it.json, manifest.json 갱신 (buildId {build_id})')


if __name__ == '__main__':
    main()
