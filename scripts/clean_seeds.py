#!/usr/bin/env python3
"""
LingoPocket AI - seed-en.json / seed-de.json 정제 스크립트

Gemini 초안(노트북 '시드 데이터 정제 스크립트 및 검토 요청서')을 실제 시드 스키마에 맞춰 Claude가 고친 버전.
초안과 달라진 점:
  - 실제 스키마에 맞춤: koGloss는 문자열, enGloss는 리스트, grammar는 dict,
    examples는 {"short": {...}, "long": {...}} 형태. 카드 ID는 en-0001 형식.
  - 활용형 카드 병합 기준을 앱의 영어 Lemmatizer(index.html lookupEnglishWord)와 똑같이 맞춤.
    초안처럼 모든 카드에 -s/-er 어미 규칙을 적용하면 number→numb, corner→corn,
    letter→let 같은 잘못된 병합이 생겨서, 불규칙형 사전 + (-ed/-ing → 원형 동사)
    + (비교급 동사 카드 → 원형 형용사)만 병합함.
  - 파일은 원래처럼 한 줄(compact)로 저장하고 카드 순서는 유지함.
  - 병합된 카드의 학습 기록이 사라지지 않게 meta.idAliases(구 ID → 원형 ID)를 남기고,
    앱(index.html)이 시드를 불러올 때 state.srs / state.mistakes를 옮김.
  - 독일어는 실제로 있는 대문자 대명사 카드(Ich, Du, Es, Er)만 제자리에서 소문자 대명사로 고침
    (소문자 sie, wir, ihr, man 카드는 이미 정상). ID가 그대로라 학습 기록 이관이 필요 없음.
  - 정제 후 manifest.json의 buildId·카드 수를 갱신해 이미 시드를 받은 기기도 새 파일을 다시 받게 함.

사용법:
  python3 scripts/clean_seeds.py --dry-run   # 리포트만 출력
  python3 scripts/clean_seeds.py             # seed-en.json, seed-de.json, manifest.json 갱신
"""

import argparse
import copy
import json
import re
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# ── 영어: 불규칙 변화 (앱 EN_IRREGULAR과 같은 목록 + Gemini 초안 보강분) ──────────
EN_IRREGULAR = {}
def _add(lemma, forms):
    for f in forms.split():
        EN_IRREGULAR[f] = lemma
_add('be', 'am is are was were been being')
_add('have', 'has had having')
_add('do', 'does did done doing')
_add('go', 'goes went gone going')
_add('take', 'took taken'); _add('make', 'made'); _add('say', 'said says')
_add('get', 'got gotten'); _add('see', 'saw seen'); _add('come', 'came')
_add('know', 'knew known'); _add('think', 'thought'); _add('give', 'gave given')
_add('find', 'found'); _add('tell', 'told'); _add('become', 'became'); _add('feel', 'felt')
_add('bring', 'brought'); _add('buy', 'bought'); _add('begin', 'began begun'); _add('keep', 'kept')
_add('hold', 'held'); _add('write', 'wrote written'); _add('stand', 'stood'); _add('hear', 'heard')
_add('mean', 'meant'); _add('meet', 'met'); _add('run', 'ran'); _add('pay', 'paid'); _add('sit', 'sat')
_add('speak', 'spoke spoken'); _add('lead', 'led'); _add('grow', 'grew grown'); _add('fall', 'fell fallen')
_add('send', 'sent'); _add('build', 'built'); _add('understand', 'understood'); _add('draw', 'drew drawn')
_add('break', 'broke'); _add('spend', 'spent'); _add('drive', 'drove driven'); _add('wear', 'wore worn')
_add('choose', 'chose chosen'); _add('sleep', 'slept'); _add('eat', 'ate eaten'); _add('drink', 'drank')
_add('sing', 'sang sung'); _add('swim', 'swam swum'); _add('fly', 'flew flown flies')
_add('forget', 'forgot forgotten'); _add('forgive', 'forgave forgiven'); _add('sell', 'sold'); _add('catch', 'caught')
_add('teach', 'taught'); _add('fight', 'fought'); _add('win', 'won'); _add('throw', 'threw thrown')
_add('wake', 'woke woken'); _add('ride', 'rode ridden'); _add('hide', 'hid hidden'); _add('shake', 'shook shaken')
_add('steal', 'stole stolen'); _add('feed', 'fed'); _add('hang', 'hung'); _add('lend', 'lent')
_add('rise', 'risen'); _add('show', 'shown'); _add('lie', 'lain lying'); _add('die', 'dying')
_add('child', 'children'); _add('man', 'men'); _add('woman', 'women'); _add('foot', 'feet')
_add('tooth', 'teeth'); _add('mouse', 'mice'); _add('goose', 'geese'); _add('wife', 'wives')
_add('knife', 'knives'); _add('wolf', 'wolves'); _add('shelf', 'shelves'); _add('thief', 'thieves')
_add('half', 'halves'); _add('crisis', 'crises'); _add('analysis', 'analyses'); _add('criterion', 'criteria')
_add('phenomenon', 'phenomena')

# 독립 어휘로 굳은 단어: 병합하지 않음 (앱 EN_KEEP_DIRECT + Gemini 초안 화이트리스트)
EN_KEEP = set((
    'morning evening nothing something anything everything during building ceiling wedding '
    'interesting interested boring bored exciting excited tired worried worrying surprised surprising '
    'married closed lost broken drunk left right used amazing amazed confused confusing disappointed '
    'disappointing satisfied satisfying pleased crowded open supposed allowed should willing meaning '
    'warning meeting setting drawing including provided granted determined advanced blessing '
    'feeling training parking shopping cooking painting writing reading living working beginning ending '
    'better best worse worst more most less least further furthest elder eldest people data media news '
    'clothes glasses scissors thanks goods customs following according concerning regarding '
    'wing king ring thing sing bring spring string swing red bed need seed speed feed weed bleed breed hundred'
).split())

# 토큰화 잔재(don't → don, we're → re …) 카드
EN_REMOVE = {'don', 'll', 've', 're', 'ain', 'didn', 'doesn', 'isn', 'wasn', 'couldn', 'wouldn', 'shouldn', 'hasn', 'aren', 'weren'}

# 기능어 품사·뜻 교정 (기존 카드는 ID 유지, 없으면 추가)
EN_FUNCTION_FIXES = {
    'the': dict(pos='det', koGloss='그 (정관사)', enGloss=['the (definite article): used before a noun already known or specific'],
                ex=('The station is near here.', '그 역은 여기 근처에 있어요.')),
    'to': dict(pos='prep', koGloss='~로, ~에게, ~하기 위해 (to부정사)', enGloss=['to (preposition of direction; infinitive marker)'],
               ex=('I want to go to Rome.', '저는 로마에 가고 싶어요.')),
    'my': dict(pos='det', koGloss='나의', enGloss=['my (possessive determiner)'],
               ex=('This is my ticket.', '이것은 제 표입니다.')),
    'your': dict(pos='det', koGloss='너의, 당신의', enGloss=['your (possessive determiner)'],
                 ex=('Is this your bag?', '이거 당신 가방인가요?')),
    'an': dict(pos='det', koGloss='하나의, 어떤 (모음 소리 앞 부정관사)', enGloss=['an (indefinite article before a vowel sound)'],
               ex=('Do you have an umbrella?', '우산 있어요?')),
    'a': dict(pos='det', koGloss='하나의, 어떤 (부정관사)', enGloss=['a (indefinite article)'],
              ex=('I would like a coffee.', '커피 한 잔 주세요.'), freqRank=6, ipa='/ə/'),
    'i': dict(pos='pron', koGloss='나는, 내가', enGloss=['I (first-person singular subject pronoun; always written as capital I)'],
              ex=('I am from Korea.', '저는 한국에서 왔어요.'), freqRank=3, ipa='/aɪ/', lemma='I'),
}

# ── 독일어: 철학·심리학 명사로 들어간 대문자 인칭대명사 ──────────────────────────
DE_PRONOUN_FIXES = {
    'Ich': dict(lemma='ich', koGloss='나는, 내가', enGloss=['I (first-person singular subject pronoun)'],
                ex=('Ich komme aus Korea.', '저는 한국에서 왔어요.', 'I come from Korea.')),
    'Du': dict(lemma='du', koGloss='너는, 네가', enGloss=['you (informal singular)'],
               ex=('Woher kommst du?', '너는 어디에서 왔니?', 'Where are you from?')),
    'Es': dict(lemma='es', koGloss='그것은 (비인칭 주어)', enGloss=['it (neuter pronoun; impersonal subject)'],
               ex=('Es geht mir gut.', '저는 잘 지내요.', "I'm doing well.")),
    'Er': dict(lemma='er', koGloss='그는, 그가', enGloss=['he (masculine singular pronoun)'],
               ex=('Er arbeitet in München.', '그는 뮌헨에서 일해요.', 'He works in Munich.')),
}

TRACK_ORDER = {'travel': 0, 'daily': 1, 'fluent': 2}
LEVEL_ORDER = {'A1': 0, 'A2': 1, 'B1': 2, 'B2': 3, 'C1': 4, 'C2': 5}
VOWELS = set('aeiou')


def make_example(text, ko, en, blank):
    words = text.split()
    return {'text': text, 'en': en, 'ko': ko, 'blankTarget': blank, 'chunks': words}


# 앱 enRuleCandidates와 같은 규칙
def en_rule_candidates(w):
    out = []
    def push(s):
        if s and len(s) >= 2 and s != w and s not in out:
            out.append(s)
    def cvc(s):
        return re.search(r'[^aeiou][aeiou][^aeiouwxy]$', s) is not None
    def stem_variants(stem):
        if re.search(r'([bdgklmnprt])\1$', stem):
            push(stem[:-1])
        if cvc(stem):
            push(stem + 'e'); push(stem)
        else:
            push(stem); push(stem + 'e')
    if w.endswith('ies') and len(w) > 4: push(w[:-3] + 'y')
    if w.endswith('ied') and len(w) > 4: push(w[:-3] + 'y')
    if w.endswith('ier') and len(w) > 4: push(w[:-3] + 'y')
    if w.endswith('iest') and len(w) > 5: push(w[:-4] + 'y')
    if w.endswith('ing') and len(w) > 4: stem_variants(w[:-3])
    if w.endswith('ed') and len(w) > 3: stem_variants(w[:-2]); push(w[:-1])
    if w.endswith('est') and len(w) > 4: stem_variants(w[:-3]); push(w[:-2])
    if w.endswith('er') and len(w) > 3: stem_variants(w[:-2]); push(w[:-1])
    if re.search(r'(s|x|z|ch|sh|o)es$', w): push(w[:-2])
    if w.endswith('s') and not w.endswith('ss') and len(w) > 3: push(w[:-1])
    return out


def en_merge_target(card, by_lemma):
    """이 카드가 다른 원형 카드의 활용형이면 그 원형 lemma(소문자)를, 아니면 None"""
    w = card['lemma'].lower()
    if w in EN_KEEP or w in EN_FUNCTION_FIXES or card['lemma'] != w:
        return None
    irr = EN_IRREGULAR.get(w)
    if irr and irr in by_lemma and irr != w:
        return irr
    inflected = re.search(r'(ing|ed)$', w) is not None
    if card.get('pos') == 'verb' and not re.search(r'(er|est)$', w):
        return None
    for cand in en_rule_candidates(w):
        base = by_lemma.get(cand)
        if not base:
            continue
        if inflected and base.get('pos') == 'verb' and len(cand) >= 3:
            return cand
        if re.search(r'(er|est)$', w) and card.get('pos') == 'verb' and base.get('pos') == 'adj':
            return cand
    return None


def generate_en_forms(lemma, pos):
    w = lemma
    if not re.fullmatch(r'[a-z]{3,}', w):
        return []
    forms = set()
    def cvc_double(s):
        return 3 <= len(s) <= 6 and s[-1] not in VOWELS and s[-1] not in 'wxy' and s[-2] in VOWELS and s[-3] not in VOWELS
    if pos == 'verb':
        if w.endswith(('s', 'sh', 'ch', 'x', 'z', 'o')): forms.add(w + 'es')
        elif w.endswith('y') and w[-2] not in VOWELS: forms.add(w[:-1] + 'ies')
        else: forms.add(w + 's')
        if w.endswith('ie'): forms.update([w + 'd', w[:-2] + 'ying'])
        elif w.endswith('e') and not w.endswith(('ee', 'oe', 'ye')): forms.update([w + 'd', w[:-1] + 'ing'])
        elif w.endswith('y') and w[-2] not in VOWELS: forms.update([w[:-1] + 'ied', w + 'ing'])
        elif cvc_double(w): forms.update([w + w[-1] + 'ed', w + w[-1] + 'ing'])
        else: forms.update([w + 'ed', w + 'ing'])
    elif pos == 'noun':
        if w.endswith(('s', 'sh', 'ch', 'x', 'z')): forms.add(w + 'es')
        elif w.endswith('y') and w[-2] not in VOWELS: forms.add(w[:-1] + 'ies')
        else: forms.add(w + 's')
    elif pos == 'adj' and len(w) <= 6:
        if w.endswith('e'): forms.update([w + 'r', w + 'st'])
        elif w.endswith('y') and w[-2] not in VOWELS: forms.update([w[:-1] + 'ier', w[:-1] + 'iest'])
        elif cvc_double(w): forms.update([w + w[-1] + 'er', w + w[-1] + 'est'])
        else: forms.update([w + 'er', w + 'est'])
    forms.discard(w)
    return sorted(forms)


def promote(base, other):
    """병합되는 카드가 더 기초 수준이면 원형 카드의 빈도·등급·트랙을 끌어올림"""
    if other.get('freqRank') and (not base.get('freqRank') or other['freqRank'] < base['freqRank']):
        base['freqRank'] = other['freqRank']
    if LEVEL_ORDER.get(other.get('level'), 9) < LEVEL_ORDER.get(base.get('level'), 9):
        base['level'] = other['level']
    if TRACK_ORDER.get(other.get('track'), 9) < TRACK_ORDER.get(base.get('track'), 9):
        base['track'] = other['track']
    ex = base.get('examples') if isinstance(base.get('examples'), dict) else {}
    oex = other.get('examples') if isinstance(other.get('examples'), dict) else {}
    for k in ('short', 'long'):
        if not ex.get(k) and oex.get(k):
            ex[k] = oex[k]
    base['examples'] = ex


def new_card_template(lang, cid, lemma):
    return {'id': cid, 'lemma': lemma, 'pos': '', 'level': 'A1', 'track': 'travel', 'freqRank': 9999,
            'ipa': '', 'pronFlags': [], 'enGloss': [], 'grammar': {}, 'register': 'neutral', 'region': [],
            'synonyms': [], 'antonyms': [], 'confusables': [], 'crossLang': {}, 'examples': {}, 'koGloss': ''}


def clean_en(data):
    out = copy.deepcopy(data)
    cards = out['cards']
    infl = dict(out.get('inflectionMap') or {})
    before_cards, before_infl = len(cards), len(infl)

    # 소문자 표제어 인덱스 (같은 소문자 키가 여러 개면 소문자 그대로인 카드 우선: may 동사 > May 5월)
    by_lemma = {}
    for c in cards:
        k = c['lemma'].lower()
        if k not in by_lemma or (c['lemma'] == k and by_lemma[k]['lemma'] != k):
            by_lemma[k] = c

    report = {'file': 'seed-en.json', 'fixed_function_words': [], 'added_cards': [], 'removed_noise': [], 'merged': []}

    # 1) 기능어 교정 / 기초 카드 추가
    next_num = max(int(c['id'].split('-')[1]) for c in cards) + 1
    for lem, spec in EN_FUNCTION_FIXES.items():
        card = by_lemma.get(lem)
        if card is None:
            card = new_card_template('en', f'en-{next_num:04d}', spec.get('lemma', lem))
            next_num += 1
            cards.append(card)
            by_lemma[lem] = card
            report['added_cards'].append(f"{card['lemma']} ({card['id']})")
        else:
            report['fixed_function_words'].append(f"{card['lemma']}: {card.get('pos')} → {spec['pos']}")
        card['lemma'] = spec.get('lemma', lem)
        card['pos'] = spec['pos']
        card['level'] = 'A1'
        card['track'] = 'travel'
        card['koGloss'] = spec['koGloss']
        card['enGloss'] = spec['enGloss']
        card['grammar'] = {}
        if 'freqRank' in spec:
            card['freqRank'] = min(card.get('freqRank') or 9999, spec['freqRank'])
        if spec.get('ipa') and not card.get('ipa'):
            card['ipa'] = spec['ipa']
        text, ko = spec['ex']
        blank = next((w for w in text.split() if w.strip('.,?!').lower() == lem), text.split()[0])
        ex = card.get('examples') if isinstance(card.get('examples'), dict) else {}
        ex['short'] = make_example(text, ko, '', blank)
        card['examples'] = ex

    # 2) 노이즈 카드 제거
    removed_ids = set()
    for c in cards:
        if c['lemma'] in EN_REMOVE:
            removed_ids.add(c['id'])
            report['removed_noise'].append(f"{c['lemma']} ({c['id']})")

    # 3) 활용형 카드 병합
    id_aliases = dict((out.get('meta') or {}).get('idAliases') or {})
    merged_lemma_to_base = {}
    for c in cards:
        if c['id'] in removed_ids:
            continue
        base = en_merge_target(c, by_lemma)
        if not base:
            continue
        bcard = by_lemma[base]
        promote(bcard, c)
        id_aliases[c['id']] = bcard['id']
        merged_lemma_to_base[c['lemma'].lower()] = base
        removed_ids.add(c['id'])
        report['merged'].append(f"{c['lemma']}({c.get('pos')}) → {base}")

    kept = [c for c in cards if c['id'] not in removed_ids]
    card_keys = {c['lemma'].lower() for c in kept}

    # 4) inflectionMap 정리·확장 (카드 표제어는 키로 쓰지 않음, 기존 값은 덮어쓰지 않음)
    new_infl = {}
    for k, v in infl.items():
        v2 = merged_lemma_to_base.get(str(v).lower(), str(v).lower())
        if k not in card_keys and v2 in card_keys:
            new_infl[k] = v2
    for form, base in merged_lemma_to_base.items():
        if form not in card_keys:
            new_infl[form] = base
    for form, base in EN_IRREGULAR.items():
        if base in card_keys and form not in card_keys and form not in new_infl:
            new_infl[form] = base
    skip_gen = {'det', 'pron', 'prep', 'conj', 'num', 'intj'}
    for c in kept:
        lem = c['lemma']
        if c.get('pos') in skip_gen or lem != lem.lower():
            continue
        for f in generate_en_forms(lem, c.get('pos')):
            if f not in card_keys and f not in new_infl:
                new_infl[f] = lem
    out['cards'] = kept
    out['inflectionMap'] = new_infl
    meta = out.setdefault('meta', {})
    meta['cardCount'] = len(kept)
    meta['inflectionCount'] = len(new_infl)
    if id_aliases:
        meta['idAliases'] = id_aliases
    report.update(cards_before=before_cards, cards_after=len(kept), merged_count=len(report['merged']),
                  inflections_before=before_infl, inflections_after=len(new_infl))
    return out, report


def clean_de(data):
    out = copy.deepcopy(data)
    report = {'file': 'seed-de.json', 'fixed_pronouns': []}
    lemmas = {c['lemma'] for c in out['cards']}
    for c in out['cards']:
        spec = DE_PRONOUN_FIXES.get(c['lemma'])
        if not spec or spec['lemma'] in lemmas:
            continue
        old = f"{c['lemma']}({c.get('pos')}, {c.get('koGloss', '')})"
        c['lemma'] = spec['lemma']
        c['pos'] = 'pron'
        c['level'] = 'A1'
        c['track'] = 'travel'
        c['koGloss'] = spec['koGloss']
        c['enGloss'] = spec['enGloss']
        c['grammar'] = {}
        c['synonyms'] = []
        text, ko, en = spec['ex']
        blank = next((w for w in text.split() if w.strip('.,?!').lower() == spec['lemma']), text.split()[0])
        c['examples'] = {'short': make_example(text, ko, en, blank)}
        report['fixed_pronouns'].append(f"{old} → {spec['lemma']}(pron)")
    out['meta']['cardCount'] = len(out['cards'])
    out['meta']['inflectionCount'] = len(out.get('inflectionMap') or {})
    report.update(cards=len(out['cards']), inflections=len(out.get('inflectionMap') or {}))
    return out, report


def dump(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(',', ':'))


def main():
    ap = argparse.ArgumentParser(description='Clean seed-en.json and seed-de.json')
    ap.add_argument('--dry-run', action='store_true', help='리포트만 출력하고 파일은 바꾸지 않음')
    ap.add_argument('--full', action='store_true', help='병합 목록 전체 출력')
    args = ap.parse_args()

    build_id = datetime.now(timezone.utc).strftime('%Y%m%d%H%M%S')
    now_iso = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')

    en_path, de_path, mf_path = ROOT / 'seed-en.json', ROOT / 'seed-de.json', ROOT / 'manifest.json'
    en, en_rep = clean_en(json.loads(en_path.read_text(encoding='utf-8')))
    de, de_rep = clean_de(json.loads(de_path.read_text(encoding='utf-8')))
    if not args.full:
        en_rep['merged_samples'] = en_rep.pop('merged')[:60]
    print(json.dumps(en_rep, ensure_ascii=False, indent=2))
    print(json.dumps(de_rep, ensure_ascii=False, indent=2))
    if args.dry_run:
        print('[dry-run] 파일은 바꾸지 않았습니다.')
        return

    for obj in (en, de):
        obj['meta']['buildId'] = build_id
        obj['meta']['cleanedAt'] = now_iso
    en_txt, de_txt = dump(en), dump(de)
    en_path.write_text(en_txt, encoding='utf-8')
    de_path.write_text(de_txt, encoding='utf-8')

    mf = json.loads(mf_path.read_text(encoding='utf-8'))
    for lang, obj, txt in (('en', en, en_txt), ('de', de, de_txt)):
        info = mf.setdefault('languages', {}).setdefault(lang, {})
        info['cardCount'] = obj['meta']['cardCount']
        info['inflectionCount'] = obj['meta']['inflectionCount']
        info['sizeKB'] = round(len(txt.encode('utf-8')) / 1024, 1)
    mf['buildId'] = build_id
    mf['generatedAt'] = now_iso
    mf_path.write_text(json.dumps(mf, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(f'[OK] seed-en.json, seed-de.json, manifest.json 갱신 (buildId {build_id})')


if __name__ == '__main__':
    main()
