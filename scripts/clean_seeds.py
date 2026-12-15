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


# ── 독일어 2차: 문장 첫머리 대문자 때문에 명사로 들어간 기능어·동사 (Gemini 2차 교정표 37건) ──
DE_CAPITALIZED_FIXES_V2 = {
    "Ja":     {"action": "normalize", "lemma": "ja",     "pos": "intj", "koGloss": "예, 네; 정말, ~잖아", "enGloss": ["yes", "indeed"]},
    "Aber":   {"action": "normalize", "lemma": "aber",   "pos": "conj", "koGloss": "그러나, 하지만", "enGloss": ["but", "however"]},
    "SO":     {"action": "normalize", "lemma": "so",     "pos": "adv",  "koGloss": "그렇게, 이렇게, 그래서", "enGloss": ["so", "thus", "like this"]},
    "Hier":   {"action": "normalize", "lemma": "hier",   "pos": "adv",  "koGloss": "여기, 이곳에", "enGloss": ["here"]},
    "Haben":  {"action": "normalize", "lemma": "haben",  "pos": "verb", "koGloss": "가지다, 소유하다; (완료 조동사)", "enGloss": ["to have"]},
    "Wenn":   {"action": "normalize", "lemma": "wenn",   "pos": "conj", "koGloss": "만약 ~라면, ~할 때", "enGloss": ["if", "when", "whenever"]},
    "Nein":   {"action": "normalize", "lemma": "nein",   "pos": "intj", "koGloss": "아니요", "enGloss": ["no"]},
    "AN":     {"action": "normalize", "lemma": "an",     "pos": "prep", "koGloss": "~에 (접촉), ~옆에, (시간) ~에", "enGloss": ["at", "on", "to"]},
    "Gut":    {"action": "normalize", "lemma": "gut",    "pos": "adj",  "koGloss": "좋은, 잘", "enGloss": ["good", "well"]},
    "Als":    {"action": "normalize", "lemma": "als",    "pos": "conj", "koGloss": "~할 때 (과거), ~보다, ~로서", "enGloss": ["when", "than", "as"]},
    "Sein":   {"action": "normalize", "lemma": "sein",   "pos": "verb", "koGloss": "~이다, 있다 (be동사)", "enGloss": ["to be"]},
    "Mal":    {"action": "normalize", "lemma": "mal",    "pos": "adv",  "koGloss": "한 번, 좀 (~해 봐)", "enGloss": ["once", "just", "times"]},
    "Jetzt":  {"action": "normalize", "lemma": "jetzt",  "pos": "adv",  "koGloss": "지금, 이제", "enGloss": ["now"]},
    "Aus":    {"action": "normalize", "lemma": "aus",    "pos": "prep", "koGloss": "~로부터 (출신), ~밖으로, ~로 만든", "enGloss": ["from", "out of", "off"]},
    "Nichts": {"action": "normalize", "lemma": "nichts", "pos": "pron", "koGloss": "아무것도 (~않다)", "enGloss": ["nothing"]},
    "Etwas":  {"action": "normalize", "lemma": "etwas",  "pos": "pron", "koGloss": "무언가, 약간, 조금", "enGloss": ["something", "somewhat", "a little"]},
    "Mehr":   {"action": "normalize", "lemma": "mehr",   "pos": "adv",  "koGloss": "더, 더 많은", "enGloss": ["more"]},
    "Bitte":  {"action": "normalize", "lemma": "bitte",  "pos": "intj", "koGloss": "부탁합니다, 제발, 천만에요", "enGloss": ["please", "you're welcome"]},
    "Bis":    {"action": "normalize", "lemma": "bis",    "pos": "prep", "koGloss": "~까지", "enGloss": ["until", "by", "to"]},
    "Zurück": {"action": "normalize", "lemma": "zurück", "pos": "adv",  "koGloss": "뒤로, 다시, 돌아서", "enGloss": ["back", "backwards"]},
    "Hallo":  {"action": "normalize", "lemma": "hallo",  "pos": "intj", "koGloss": "안녕, 여보세요", "enGloss": ["hello", "hi"]},
    "Zwei":   {"action": "normalize", "lemma": "zwei",   "pos": "num",  "koGloss": "둘, 2", "enGloss": ["two"]},
    "AB":     {"action": "normalize", "lemma": "ab",     "pos": "prep", "koGloss": "~부터 (시간·장소 출발점)", "enGloss": ["from", "starting from", "off"]},
    "Gerade": {"action": "normalize", "lemma": "gerade", "pos": "adv",  "koGloss": "방금, 마침, 똑바른", "enGloss": ["just", "right now", "straight"]},
    "OB":     {"action": "normalize", "lemma": "ob",     "pos": "conj", "koGloss": "~인지 아닌지", "enGloss": ["whether", "if"]},
    "Ach":    {"action": "normalize", "lemma": "ach",    "pos": "intj", "koGloss": "아, 어머, 저런", "enGloss": ["oh", "ah"]},
    "Hin":    {"action": "normalize", "lemma": "hin",    "pos": "adv",  "koGloss": "저쪽으로, ~를 향해", "enGloss": ["there", "towards", "away"]},
    "Unter":  {"action": "normalize", "lemma": "unter",  "pos": "prep", "koGloss": "~아래에, ~사이에, ~미만", "enGloss": ["under", "below", "among"]},
    "Habe":   {"action": "merge", "target": "haben",  "inflections": ["habe"]},
    "Hast":   {"action": "merge", "target": "haben",  "inflections": ["hast"]},
    "Muss":   {"action": "merge", "target": "müssen", "inflections": ["muss"]},
    "Soll":   {"action": "merge", "target": "sollen", "inflections": ["soll"]},
    "Denke":  {"action": "merge", "target": "denken", "inflections": ["denke"]},
    "Warte":  {"action": "merge_or_promote", "target": "warten", "pos": "verb", "koGloss": "기다리다", "enGloss": ["to wait"], "inflections": ["warte"]},
    "IM":     {"action": "contraction", "lemma": "im",  "fallback_target": "in",  "pos": "prep", "koGloss": "~안에 (in dem 축약형)", "enGloss": ["in the"], "if_any": ["zum", "zur"]},
    "AM":     {"action": "contraction", "lemma": "am",  "fallback_target": "an",  "pos": "prep", "koGloss": "~에, ~옆에 (an dem 축약형)", "enGloss": ["at the", "on the"], "if_any": ["zum", "zur"]},
    "Des":    {"action": "contraction", "lemma": "des", "fallback_target": "der", "pos": "det",  "koGloss": "그 ~의 (남성·중성 2격 정관사)", "enGloss": ["of the"], "if_any": ["dem", "den"]},
}
# 교정표 밖에서 dry-run 스캔으로 찾은 전체 대문자 잡음 카드 (뜻이 비어 있고 독일어 단어가 아님)
DE_REMOVE_NOISE = {"IS", "ME", "NO", "WE", "EL", "OP", "MM"}

# ── 영어 2차: 사람 이름 카드 ─────────────────────────────────────────────────
# Gemini 기준(enGloss에 'given name'·'surname' 표지)으로는 0장이 걸림: 이 시드의 인명 카드는
# 'radiotelephony code word', 'The drug LSD'처럼 엉뚱한 부차 의미로 들어가 있어서, 대문자 카드 80장을
# 직접 보고 고른 목록으로 지움. 요일·월·국가·국적·언어·도시·종교·기관 약어는 남김.
EN_REMOVE_NAMES = {
    "George", "David", "Eddie", "Thomas", "Scott", "William", "Tim", "Lisa", "EMILY", "ALICE", "Arthur",
    "Lucy", "Gary", "Fred", "Susan", "Jackson", "Gordon", "Jesse", "Abby", "ROY", "Oliver", "Edward",
    "Nathan", "Rebecca", "Lucas", "Hannah", "Martha", "Ann", "Virginia", "Jacob", "Julian", "HAROLD",
    "Diana", "FELIX", "Noah", "Adrian", "Donald", "Eli", "Mario", "Allen", "Walt", "Hercules", "Lincoln",
    # 이름은 아니지만 같은 이유로 걸러낸 대문자 잡음: Met(→ met는 meet로), Rules, LE, II, AII
    "Met", "Rules", "LE", "II", "AII",
}
EN_NAME_MARKERS = re.compile(r"given name|surname|family name|male name|female name", re.I)
EN_PROTECT_CAPS = set((
    "Monday Tuesday Wednesday Thursday Friday Saturday Sunday January February March April May June July "
    "August September October November December Christmas Easter God Jesus I Herr "
    "American British Chinese Japanese Korean Italian Russian Jewish Latin Irish European Mexican "
    "Russia Vietnam Chicago Boston Miami Hollywood Mars FBI CIA"
).split())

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

    # 2-b) 사람 이름 카드 제거 (학습 기록 이관 없음: 대신할 단어가 없음)
    report['removed_names'] = []
    report['caps_kept'] = []
    for c in cards:
        lem = c['lemma']
        if lem == lem.lower() or c['id'] in removed_ids:
            continue
        gloss = ' '.join(c.get('enGloss') or [])
        if lem in EN_REMOVE_NAMES or (lem not in EN_PROTECT_CAPS and EN_NAME_MARKERS.search(gloss)):
            removed_ids.add(c['id'])
            report['removed_names'].append(f"{lem} ({c['id']})")
        else:
            report['caps_kept'].append(lem)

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
    clean_de_v2(out, report)
    out['meta']['cardCount'] = len(out['cards'])
    out['meta']['inflectionCount'] = len(out.get('inflectionMap') or {})
    report.update(cards_before=len(data['cards']), cards=len(out['cards']),
                  inflections_before=len(data.get('inflectionMap') or {}), inflections=len(out.get('inflectionMap') or {}))
    return out, report


def clean_de_v2(out, report):
    cards = out['cards']
    infl = out.setdefault('inflectionMap', {})
    aliases = out['meta'].setdefault('idAliases', {})
    report.update(normalized=[], merged=[], removed_noise=[], skipped=[])
    by_exact = {c['lemma']: c for c in cards}
    removed = set()

    def fix_in_place(c, lemma, pos, ko, en):
        c['lemma'] = lemma
        c['pos'] = pos
        c['koGloss'] = ko
        c['enGloss'] = list(en)
        c['grammar'] = {}
        c['synonyms'] = []
        if LEVEL_ORDER.get(c.get('level'), 9) > 0 and (c.get('freqRank') or 9999) <= 300:
            c['level'] = 'A1'
        by_exact[lemma] = c

    def merge_into(c, target):
        promote(target, c)
        aliases[c['id']] = target['id']
        removed.add(c['id'])

    # normalize 먼저 (haben, an이 생겨야 Habe·Hast·AM이 합쳐질 수 있음)
    order = sorted(DE_CAPITALIZED_FIXES_V2.items(), key=lambda kv: 0 if kv[1]['action'] == 'normalize' else 1)
    for src, spec in order:
        c = by_exact.get(src)
        if c is None or c['id'] in removed:
            report['skipped'].append(src)
            continue
        act = spec['action']
        if act == 'normalize':
            tgt = by_exact.get(spec['lemma'])
            if tgt is not None and tgt is not c:
                merge_into(c, tgt)
                report['merged'].append(f"{src} → {spec['lemma']} (기존 카드에 병합)")
            else:
                old = f"{src}({c.get('pos')}, {c.get('koGloss', '')})"
                fix_in_place(c, spec['lemma'], spec['pos'], spec['koGloss'], spec['enGloss'])
                report['normalized'].append(f"{old} → {spec['lemma']}({spec['pos']})")
        elif act in ('merge', 'merge_or_promote'):
            tgt = by_exact.get(spec['target'])
            if tgt is not None:
                merge_into(c, tgt)
                report['merged'].append(f"{src} → {spec['target']}")
            elif act == 'merge_or_promote':
                fix_in_place(c, spec['target'], spec['pos'], spec['koGloss'], spec['enGloss'])
                report['normalized'].append(f"{src} → {spec['target']}({spec['pos']}, 원형으로 승격)")
            else:
                report['skipped'].append(f"{src} (원형 {spec['target']} 없음)")
                continue
            for f in spec.get('inflections', []):
                infl[f] = spec['target']
        elif act == 'contraction':
            own_card = any(by_exact.get(x) for x in spec['if_any'])
            fb = by_exact.get(spec['fallback_target'])
            if own_card or fb is None:
                fix_in_place(c, spec['lemma'], spec['pos'], spec['koGloss'], spec['enGloss'])
                report['normalized'].append(f"{src} → {spec['lemma']}({spec['pos']})")
            else:
                merge_into(c, fb)
                infl[spec['lemma']] = spec['fallback_target']
                report['merged'].append(f"{src} → {spec['fallback_target']} ({spec['lemma']}는 활용형으로)")

    for c in cards:
        if c['lemma'] in DE_REMOVE_NOISE:
            removed.add(c['id'])
            report['removed_noise'].append(f"{c['lemma']} ({c['id']})")
    out['cards'] = [c for c in cards if c['id'] not in removed]
    keys = {c['lemma'].lower() for c in out['cards']}
    # 카드 표제어와 같은 활용형 키는 앱이 무시하므로 정리
    out['inflectionMap'] = {k: v for k, v in infl.items() if k.lower() not in keys or k != k.lower()}
    if not aliases:
        out['meta'].pop('idAliases', None)
    # 남은 의심 카드: 전체 대문자 표제어
    report['remaining_all_caps'] = [c['lemma'] for c in out['cards'] if re.fullmatch(r'[A-ZÄÖÜ]{2,}', c['lemma'])]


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
        en_rep['merged_samples'] = en_rep.pop('merged')[:20]
        en_rep['caps_kept'] = en_rep['caps_kept']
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
