#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
링고포켓 시드 3차 정제 (기존 시드 최종 마감)

이미 1·2차 정제를 거친 현재 seed-*.json 위에 덧붙여 실행하는 스크립트입니다. (clean_seeds.py는 다시 돌리지 않음)

- de: 활용형이 엉뚱한 희귀 뜻 카드로 들어간 것(schönen='마사지하다', Tage='생리', Hasse='소시지' …)을 원형에 병합,
      명사로 굳어 동사 카드가 없던 고빈도 동사(wissen·essen·hören·treffen·trinken·schreiben …) 복원,
      문장 첫머리 대문자로 들어간 부사·형용사·수사(Heute, Los, Wohl, Drei …) 소문자 교정, 틀린 한국어 뜻 교정
- it: 대명사 결합형(farlo, dimmi, scusami …)·어미 탈락형(aver, vuol …)·인칭 변화형(possiamo …) 카드를
      위키낱말사전 뜻풀이("compound of the infinitive fare …")로 원형을 찾아 병합, 오역 카드(sono='소리' 등) 교정, 인명 제거
- en: OCR 잡음(lt·ls·lf·ln = It·Is·If·In)·외국어 음절 카드 제거, 남은 복수·3인칭 카드(things, knows …) 병합

병합된 카드는 meta.idAliases에 남겨 앱이 학습 기록(state.srs, 오답)을 새 ID로 옮깁니다.
절대 보존: Leute, Eltern, Junge, Liebe, Frage, Hilfe 등 실제 고빈도 독립 명사 (DE_PROTECT)

사용법 (저장소 맨 위 폴더에서):
    python3 scripts/clean_seeds_v3.py --dry-run
    python3 scripts/clean_seeds_v3.py
    python3 scripts/build_seed_graph.py      # 그래프 다시 쌓기
"""
import argparse
import json
import re
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LEVEL_ORDER = {'A1': 0, 'A2': 1, 'B1': 2, 'B2': 3}
TRACK_ORDER = {'travel': 0, 'daily': 1, 'fluent': 2}

# ── 독일어 ──────────────────────────────────────────────────────────────────
DE_PROTECT = {'Leute', 'Eltern', 'Junge', 'Liebe', 'Frage', 'Hilfe', 'Reise', 'Sorge', 'Stunde', 'Seite',
              'Stelle', 'Stimme', 'Ruhe', 'Rede', 'Suche', 'Folge', 'Fliege', 'Falle', 'Klinge', 'Leben',
              'Linke', 'Grüne', 'Dicke', 'Stille', 'Leere', 'Schwere', 'Tiefe', 'Frische', 'Schnelle'}

# 제자리 교정: 카드 ID는 그대로, 표제어·품사·뜻을 바꿈 (같은 표제어 카드가 이미 있으면 그 카드로 병합)
DE_NORMALIZE = {
    # 명사로만 들어가 동사 카드가 없던 고빈도 동사 (명사 뜻은 괄호로 남김)
    'Wissen':     ('wissen', 'verb', '알다 (das Wissen: 지식)', ['to know (a fact)', 'knowledge (das Wissen)'],
                   ['weiß', 'weißt', 'wisst', 'wusste', 'wussten', 'wusstest', 'gewusst', 'weiss']),
    'Essen':      ('essen', 'verb', '먹다 (das Essen: 음식, 식사)', ['to eat', 'food, meal (das Essen)'],
                   ['isst', 'esse', 'esst', 'aß', 'aßen', 'gegessen']),
    'Hören':      ('hören', 'verb', '듣다', ['to hear', 'to listen'], ['höre', 'hörst', 'hört', 'hörte', 'hörten', 'gehört']),
    'Treffen':    ('treffen', 'verb', '만나다; 맞히다 (das Treffen: 모임)', ['to meet', 'to hit', 'meeting (das Treffen)'],
                   ['treffe', 'triffst', 'trifft', 'traf', 'trafen', 'getroffen']),
    'Trinken':    ('trinken', 'verb', '마시다', ['to drink'], ['trinke', 'trinkst', 'trinkt', 'trank', 'tranken', 'getrunken']),
    'Schreiben':  ('schreiben', 'verb', '쓰다, 적다 (das Schreiben: 편지, 문서)', ['to write', 'letter (das Schreiben)'],
                   ['schreibe', 'schreibst', 'schreibt', 'schrieb', 'schrieben', 'geschrieben']),
    'Geschehen':  ('geschehen', 'verb', '일어나다, 발생하다', ['to happen, to occur'], ['geschieht', 'geschah']),
    'Verschwinden': ('verschwinden', 'verb', '사라지다', ['to disappear', 'to vanish'],
                     ['verschwinde', 'verschwindest', 'verschwindet', 'verschwand', 'verschwunden']),
    'Aussehen':   ('aussehen', 'verb', '~처럼 보이다 (das Aussehen: 외모)', ['to look, to appear', 'appearance (das Aussehen)'], []),
    'wollen':     ('wollen', 'verb', '원하다, ~하고 싶다', ['to want', 'to wish'], []),
    # 문장 첫머리 대문자로 들어간 부사·형용사·불변화사
    'Heute':      ('heute', 'adv', '오늘', ['today'], []),
    'Gestern':    ('gestern', 'adv', '어제', ['yesterday'], []),
    'Leider':     ('leider', 'adv', '유감스럽게도, 아쉽게도', ['unfortunately'], []),
    'Lecker':     ('lecker', 'adj', '맛있는', ['tasty, delicious'], []),
    'Los':        ('los', 'adv', '무슨 일 (Was ist los?); 출발!, 자!', ['going on (Was ist los?)', 'off, loose', 'go!'], []),
    'Wohl':       ('wohl', 'adv', '아마; 잘, 건강히', ['probably', 'well'], []),
    'Selbst':     ('selbst', 'pron', '스스로, 자신; ~조차', ['oneself, myself, yourself…', 'even'], []),
    'Halt':       ('halt', 'adv', '그냥, 그저 (어조사); 멈춰!', ['just, simply (modal particle)', 'stop!'], []),
    'Ernst':      ('ernst', 'adj', '진지한, 심각한', ['serious, earnest'], []),
    'Super':      ('super', 'adj', '최고의, 멋진', ['super, great'], []),
    'Perfekt':    ('perfekt', 'adj', '완벽한', ['perfect'], []),
    'Normal':     ('normal', 'adj', '보통의, 정상적인', ['normal'], []),
    'Fort':       ('fort', 'adv', '떠나서, 가 버린; 계속', ['away, gone', 'on, continuing'], []),
    'Hm':         ('hm', 'intj', '음, 흠', ['hm, hmm'], []),
    'Dir':        ('dir', 'pron', '너에게, 너를 (du의 3격)', ['(to) you (dative of du)'], []),
    'Dein':       ('dein', 'det', '너의', ['your (informal singular)'], ['deine', 'deinen', 'deinem', 'deiner', 'deines']),
    'Jung':       ('jung', 'adj', '젊은, 어린', ['young'], ['junge', 'junger', 'junges', 'jüngere', 'jünger']),
    'Blaue':      ('blau', 'adj', '파란, 푸른', ['blue'], ['blaue', 'blauer', 'blaues']),
    'Beste':      ('beste', 'adj', '최고의, 가장 좋은', ['best'], ['besten', 'bester', 'bestes']),
    'Drei':   ('drei', 'num', '셋, 3', ['three'], []),
    'Vier':   ('vier', 'num', '넷, 4', ['four'], []),
    'Fünf':   ('fünf', 'num', '다섯, 5', ['five'], []),
    'Sechs':  ('sechs', 'num', '여섯, 6', ['six'], []),
    'Sieben': ('sieben', 'num', '일곱, 7', ['seven'], []),
    'Acht':   ('acht', 'num', '여덟, 8', ['eight'], []),
    'Neun':   ('neun', 'num', '아홉, 9', ['nine'], []),
    'Zehn':   ('zehn', 'num', '열, 10', ['ten'], []),
}

# 원형에 병합: (원형, 추가 활용형). 병합되는 카드 표제어의 소문자도 활용형으로 들어감
DE_MERGE = {
    # 형용사 어미 변화형·명사화
    'schönen': ('schön', []), 'Schöner': ('schön', ['schöner', 'schönes', 'schöne']),
    'einen': ('ein', ['einem', 'eines', 'eine']), 'Einer': ('ein', []),
    'Kleiner': ('klein', ['kleine', 'kleines', 'kleinen']), 'Großer': ('groß', ['große', 'großes', 'großen']),
    'Lieber': ('lieb', ['liebe', 'liebes']), 'Erster': ('erste', ['ersten', 'erstes']),
    'Ganzes': ('ganz', ['ganze', 'ganzen']), 'Freier': ('frei', ['freie', 'freies']), 'freien': ('frei', []),
    'Freie': ('frei', []), 'tollen': ('toll', ['tolle', 'toller', 'tolles']), 'Tolle': ('toll', []),
    'Gleiche': ('gleich', ['gleichen', 'gleicher', 'gleiches']), 'Leichter': ('leicht', ['leichte', 'leichten']),
    'Dummer': ('dumm', ['dumme', 'dummen']), 'Toter': ('tot', ['tote', 'toten']), 'Halbe': ('halb', ['halben', 'halber']),
    'langen': ('lang', []), 'wahren': ('wahr', ['wahre', 'wahres']), 'Letzter': ('letzte', ['letzten', 'letztes']),
    'jungen': ('jung', []), 'blauen': ('blau', []),
    # 명사 복수형 (뜻이 엉뚱한 동사·게임 이름으로 들어감)
    'Tage': ('Tag', ['tagen']), 'tagen': ('Tag', []), 'stunden': ('Stunde', []), 'erden': ('Erde', []),
    'zeugen': ('Zeuge', []), 'herzen': ('Herz', []), 'Informationen': ('Information', []),
    'Papiere': ('Papier', []), 'Lügen': ('Lüge', []), 'Hexen': ('Hexe', []),
    # 동사 1인칭·명령형이 대문자 명사로 들어간 것
    'Hasse': ('hassen', []), 'Lese': ('lesen', []), 'Liege': ('liegen', []), 'Passe': ('passen', []),
    'Gehöre': ('gehören', []), 'Melde': ('melden', []), 'Bete': ('beten', []), 'Schließe': ('schließen', []),
    'Bleibe': ('bleiben', []), 'Trage': ('tragen', []), 'Sage': ('sagen', ['sagst', 'sagt', 'sagte']),
    'Schau': ('schauen', []), 'Esse': ('essen', []),
    'Würde': ('werden', ['würdest', 'würden', 'würdet']), 'Macht': ('machen', ['machst', 'machte']),
    'Weiß': ('wissen', []), 'Weiss': ('wissen', []),
}

DE_KO_FIX = {
    'Ende': '끝, 결말', 'Ehre': '명예, 영광', 'Kumpel': '친구, 동료; 광부', 'Kerl': '녀석, 남자',
    'Stand': '상태, 위치; 가판대', 'Fall': '경우; 사건; 추락', 'Angst': '두려움, 불안', 'Lust': '의욕, ~하고 싶은 마음',
    'Überraschung': '놀람; 깜짝 선물', 'Kampf': '싸움, 투쟁', 'Schluss': '끝, 결말', 'Laut': '소리',
    'aussagen': '진술하다, 증언하다', 'steuern': '조종하다, 운전하다', 'feuern': '발사하다; 해고하다',
    'decken': '덮다; (식탁을) 차리다', 'Grund': '이유; 땅, 바닥', 'Dank': '감사', 'Recht': '권리; 옳음, 정당함',
    'Ordnung': '질서, 정리 (in Ordnung: 괜찮아)', 'Klappe': '뚜껑, 덮개; 입 (Klappe!: 닥쳐)', 'Tod': '죽음',
    'Bild': '그림, 사진', 'Stück': '조각, 한 개', 'Punkt': '점; 마침표; 정각', 'Kontakt': '연락, 접촉',
    'Seele': '영혼', 'Kontrolle': '통제; 검사', 'Moment': '순간, 잠깐', 'Bescheid': '알림 (Bescheid sagen: 알려 주다)',
    'Ahnung': '짐작, 예감 (keine Ahnung: 몰라)', 'Frieden': '평화', 'Anruf': '전화 (통화)', 'Eins': '1 (숫자), 하나',
    'Macht': '힘, 권력', 'Wahl': '선택; 선거', 'Bild': '그림, 사진', 'Schatz': '보물; 자기 (애칭)',
    'Gefallen': '호의, 부탁 (einen Gefallen tun: 부탁을 들어주다)', 'Hoch': '고기압; 만세', 'zahlen': '지불하다, 내다',
}
DE_REMOVE = {'Henry'}

# ── 이탈리아어 ─────────────────────────────────────────────────────────────
IT_FORM_PATTERNS = [
    re.compile(r'compound of the infinitive (\w+)'),
    re.compile(r'imperative form of (\w+)'),
    re.compile(r'imperative \(\w+ form\) of (\w+)'),
    re.compile(r'imperative of (\w+)'),
    re.compile(r'^(?:first|second|third)-person \w+ [\w/ ]*?of (\w+)$'),
]
IT_FORM_PREFIX = re.compile(r'(compound of|combined form of|^(first|second|third)-person|apocopic form of)', re.I)
IT_APOCOPE_VERB = {'avere': 'avere', 'fare': 'fare', 'potere': 'potere', 'dovere': 'dovere', 'volere': 'volere',
                   'lasciare': 'lasciare', 'andare': 'andare', 'essere': 'essere', 'vuole': 'volere',
                   'danno': 'dare', 'sono': 'essere', 'stanno': 'stare', 'hanno': 'avere'}
IT_MERGE = {  # 오역 카드: (원형, 추가 활용형)
    'sono': ('essere', ['sei', 'è', 'siamo', 'siete']), 'state': ('essere', []), 'SO': ('sapere', ['so']),
    'sapete': ('sapere', []), 'ascolta': ('ascoltare', []), 'guardo': ('guardare', []), 'bei': ('bello', ['begli']),
    'trovero': ('trovare', ['troverò']),
}
IT_NORMALIZE = {
    'sì': ('sì', 'intj', '네, 예', ['yes'], []),
    'AI': ('ai', 'prep', '~에게, ~에 (a + i)', ['to the, at the (a + i)'], []),
    'notare': ('notare', 'verb', '알아차리다, 깨닫다', ['to notice', 'to note'], []),
}
IT_PROMOTE = {'scusare': ('verb', '용서하다; (scusa/scusi) 실례합니다, 죄송합니다', ['to excuse, to forgive'])}
IT_REMOVE = {'Tommy', 'Maria', 'Adam'}

# ── 영어 ───────────────────────────────────────────────────────────────────
EN_REMOVE = {'lt', 'ls', 'lf', 'ln', 'mi', 'si', 'li', 'bo', 'fu', 'di', 'en', 'et', 'lo', 'ay', 'st', 'na',
             'de', 'la', 'da', 'el', 'al', 'ed', 'jo'}
EN_MERGE = {'things': ('thing', []), 'years': ('year', []), 'guys': ('guy', []), 'knows': ('know', []),
            'comes': ('come', []), 'others': ('other', []), 'looks': ('look', [])}


def promote(base, other):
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


class Cleaner:
    def __init__(self, data, lang):
        self.data, self.lang = data, lang
        self.cards = data['cards']
        self.infl = dict(data.get('inflectionMap') or {})
        self.aliases = data['meta'].setdefault('idAliases', {})
        self.by_exact = {}
        for c in self.cards:
            self.by_exact.setdefault(c['lemma'], c)
        self.removed = set()
        self.report = {'normalized': [], 'merged': [], 'removed': [], 'ko_fixed': [], 'skipped': []}

    def live(self, lemma):
        c = self.by_exact.get(lemma)
        return c if c is not None and c['id'] not in self.removed else None

    def merge(self, src_card, target_lemma, extra=()):
        tgt = self.live(target_lemma)
        if tgt is None or tgt is src_card:
            self.report['skipped'].append(f"{src_card['lemma']} → {target_lemma} (원형 카드 없음)")
            return False
        promote(tgt, src_card)
        self.aliases[src_card['id']] = tgt['id']
        # 이 카드로 병합됐던 옛 ID도 새 원형으로 이어 줌
        for old, new in list(self.aliases.items()):
            if new == src_card['id']:
                self.aliases[old] = tgt['id']
        self.removed.add(src_card['id'])
        for f in {src_card['lemma'].lower(), *extra}:
            if f != target_lemma.lower():
                self.infl[f] = target_lemma
        for k, v in list(self.infl.items()):
            if v == src_card['lemma']:
                self.infl[k] = target_lemma
        self.report['merged'].append(f"{src_card['lemma']}({src_card.get('koGloss') or '-'}) → {target_lemma}")
        return True

    def normalize(self, src, lemma, pos, ko, en, forms=()):
        c = self.live(src)
        if c is None:
            self.report['skipped'].append(f"{src} (카드 없음)")
            return
        existing = self.live(lemma)
        if existing is not None and existing is not c:
            self.merge(c, lemma, forms)
            return
        old = f"{src}({c.get('pos')}, {c.get('koGloss') or '-'})"
        c.update(lemma=lemma, pos=pos, koGloss=ko, enGloss=list(en), grammar={}, synonyms=[])
        self.by_exact[lemma] = c
        for f in forms:
            if f != lemma.lower():
                self.infl[f] = lemma
        self.report['normalized'].append(f"{old} → {lemma}({pos}, {ko})")

    def remove(self, lemma):
        c = self.live(lemma)
        if c is None:
            return
        self.removed.add(c['id'])
        self.report['removed'].append(f"{lemma} ({c.get('koGloss') or '; '.join(c.get('enGloss', [])[:1])[:40]})")

    def fix_ko(self, lemma, ko):
        c = self.live(lemma)
        if c is None:
            return
        if c.get('koGloss') != ko:
            self.report['ko_fixed'].append(f"{lemma}: {c.get('koGloss') or '-'} → {ko}")
            c['koGloss'] = ko

    def finish(self):
        out = self.data
        out['cards'] = [c for c in self.cards if c['id'] not in self.removed]
        lemmas = {c['lemma'] for c in out['cards']}
        keys = {l.lower() for l in lemmas}
        lower_to_lemma = {}
        for l in lemmas:
            lower_to_lemma.setdefault(l.lower(), l)
        clean = {}
        for k, v in self.infl.items():
            if k.lower() in keys:          # 표제어와 같은 키는 앱이 무시함
                continue
            if v not in lemmas:
                v2 = lower_to_lemma.get(str(v).lower())
                if not v2:
                    continue
                v = v2
            clean[k] = v
        out['inflectionMap'] = clean
        # 사라진 카드를 가리키는 별칭 정리
        ids = {c['id'] for c in out['cards']}
        out['meta']['idAliases'] = {o: n for o, n in self.aliases.items() if n in ids and o not in ids}
        if not out['meta']['idAliases']:
            out['meta'].pop('idAliases', None)
        out['meta']['cardCount'] = len(out['cards'])
        out['meta']['inflectionCount'] = len(clean)
        return out


def clean_de(data):
    cl = Cleaner(data, 'de')
    for src, (lemma, pos, ko, en, forms) in DE_NORMALIZE.items():
        cl.normalize(src, lemma, pos, ko, en, forms)
    for src, (target, extra) in DE_MERGE.items():
        if src in DE_PROTECT:
            continue
        c = cl.live(src)
        if c is not None:
            cl.merge(c, target, extra)
    for lemma, ko in DE_KO_FIX.items():
        cl.fix_ko(lemma, ko)
    for lemma in DE_REMOVE:
        cl.remove(lemma)
    return cl.finish(), cl.report


def it_form_target(card):
    gl = (card.get('enGloss') or [''])[0]
    if not IT_FORM_PREFIX.search(gl):
        return None
    m = re.search(r'apocopic form of (\w+)', gl)
    if m:
        return IT_APOCOPE_VERB.get(m.group(1)) if card.get('pos') == 'verb' else None
    for pat in IT_FORM_PATTERNS:
        m = pat.search(gl)
        if m:
            return m.group(1)
    if gl.startswith("compound of da'") or gl.startswith('compound of da '):
        return 'dare'
    return None


def clean_it(data):
    cl = Cleaner(data, 'it')
    for src, (lemma, pos, ko, en, forms) in IT_NORMALIZE.items():
        cl.normalize(src, lemma, pos, ko, en, forms)
    for src, (target, extra) in IT_MERGE.items():
        c = cl.live(src)
        if c is not None:
            cl.merge(c, target, extra)
    # 위키낱말사전 '형태' 뜻풀이로 원형 찾기
    for c in list(cl.cards):
        if c['id'] in cl.removed or c['pos'] != 'verb':
            continue
        target = it_form_target(c)
        if not target or target == c['lemma']:
            continue
        if cl.live(target) is None and target in IT_PROMOTE:
            pos, ko, en = IT_PROMOTE[target]
            cl.normalize(c['lemma'], target, pos, ko, en, [c['lemma'].lower()])
            continue
        cl.merge(c, target)
    for lemma in IT_REMOVE:
        cl.remove(lemma)
    return cl.finish(), cl.report


def clean_en(data):
    cl = Cleaner(data, 'en')
    for lemma in EN_REMOVE:
        cl.remove(lemma)
    for src, (target, extra) in EN_MERGE.items():
        c = cl.live(src)
        if c is not None:
            cl.merge(c, target, extra)
    out, rep = cl.finish(), cl.report
    rep['remaining_no_koGloss'] = sum(1 for c in out['cards'] if not c.get('koGloss'))
    rep['remaining_no_example'] = [c['lemma'] for c in out['cards']
                                   if not (c.get('examples') or {}).get('short') and not (c.get('examples') or {}).get('long')]
    return out, rep


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()
    build_id = datetime.now(timezone.utc).strftime('%Y%m%d%H%M%S')
    now_iso = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    mf_path = ROOT / 'manifest.json'
    results = {}
    for lang, fn in (('de', clean_de), ('it', clean_it), ('en', clean_en)):
        path = ROOT / f'seed-{lang}.json'
        before = json.loads(path.read_text(encoding='utf-8'))
        n0 = len(before['cards'])
        out, rep = fn(before)
        print(f"\n=== {lang}: {n0} → {len(out['cards'])}장 ===")
        for k, v in rep.items():
            if isinstance(v, list):
                print(f"[{k}] {len(v)}")
                for line in v:
                    print('   ', line)
            else:
                print(f"[{k}] {v}")
        results[lang] = out
    if args.dry_run:
        print('\n[dry-run] 파일은 바꾸지 않았습니다.')
        return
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
    print(f'\n[OK] seed-de/it/en.json, manifest.json 갱신 (buildId {build_id})')


if __name__ == '__main__':
    main()
