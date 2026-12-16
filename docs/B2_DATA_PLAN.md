# 언어별 5,500~6,000단어 B2 확장 — 데이터 수급 방안

현재: en 3,579 · it 3,044 · de 3,010장 (A1~B1, track travel/daily/fluent).
목표: 언어별 5,500~6,000장, 새로 넣는 2,000~2,900장은 `level: "B2"`, `track: "fluent"`.

## 1. 단어 목록(어떤 단어를 넣을지)

| 용도 | 출처 | 라이선스 | 메모 |
|---|---|---|---|
| 빈도 순위 (3개 언어) | [FrequencyWords](https://github.com/hermitdave/FrequencyWords) (OpenSubtitles 2016/2018) | 목록 CC BY-SA 4.0, 코드 MIT | 지금 시드의 `freqRank` 출처. 50k 목록에서 현재 시드에 없는 순위 3,000~9,000 구간을 후보로 씀 |
| 빈도 보정 | [wordfreq](https://pypi.python.org/pypi/wordfreq) | 데이터 CC BY-SA 4.0 | 자막 편향(욕설·인명) 보정용으로 Zipf 값을 함께 봄 |
| CEFR 등급 (en) | [EFLLex](https://cental.uclouvain.be/cefrlex/efllex/) (CEFRLex) | 다운로드 페이지의 조건 확인 필요 | 교재 코퍼스 기반 A1~C1 빈도 분포 → B2 판정 근거 |
| CEFR 등급 (de) | DAFlex (CEFRLex) | 위와 같음 | |
| CEFR 등급 (it) | 공개 CEFR 어휘표 없음 | — | 빈도 순위 + 아래 '등급 추정 규칙'으로 판정 |

쓰지 않는 것: Oxford 3000/5000, English Vocabulary Profile, Goethe·telc 단어 목록, Profilo della lingua italiana 등 출판사·기관 목록은 저작권이 있어 앱 데이터에 그대로 넣지 않습니다(참고만).

등급 추정 규칙(CEFR 표가 없거나 단어가 표에 없을 때):
- 빈도 순위 3,000~6,000 → B2 후보, 6,000~9,000 → B2(학술·뉴스 어휘만) 
- en/de는 EFLLex·DAFlex에서 B2 이하로 처음 나오는 단어 우선
- 인명·지명·욕설·감탄사·자막 잡음(uh, hmm)은 제외 (clean_seeds.py의 규칙 재사용)

## 2. 카드 내용(뜻·예문·문법)

| 필드 | 출처 | 라이선스 |
|---|---|---|
| 품사·IPA·활용형(inflectionMap)·영어 뜻·동의어 | [Kaikki.org / wiktextract](https://github.com/tatuylonen/wiktextract) | CC BY-SA (위키낱말사전) |
| 예문 (short/long) | Tatoeba | CC BY 2.0 FR |
| 한국어 뜻(koGloss)·예문 번역 | 위키낱말사전 번역 항목 → 없으면 앱의 AI 보강(enrichSeedCardsBatch) | CC BY-SA / 사용자 키 |
| crossLang | 위키낱말사전 번역 항목 | CC BY-SA |

지금 시드와 같은 파이프라인이라 스키마 변경이 없습니다. CC BY-SA 데이터가 들어가므로 앱 정보 화면의 출처 표기(meta.sources)를 유지해야 합니다.

## 3. 품질 기준 (이번 PR까지 정제에서 나온 문제 재발 방지)
- 같은 소문자 표제어가 이미 있으면 새 카드를 만들지 않음 (May/may처럼 뜻이 다른 경우만 예외)
- 활용형을 표제어로 만들지 않음: 위키낱말사전에서 'form-of'만 있는 항목은 기본형으로 합침
- 독일어: 대문자 표제어는 명사일 때만, 형용사 어미형(schönen, Blaue)·동사 1인칭(Hasse, Lese)은 제외
- 희귀 뜻 우선 금지: 뜻이 여러 개면 Tatoeba 예문에서 실제로 쓰인 뜻을 첫 번째로 (예: Tage ≠ '생리', jungen ≠ '낳다')
- 예문 없는 카드는 B2에 넣지 않음 (스마트 세션·연결 카드에 못 씀)
- 넣은 뒤 `scripts/build_seed_graph.py`를 다시 돌려 어족·연어 연결을 갱신

## 4. 용량
카드 1장 ≈ 1KB → 언어당 +2.5MB 안팎 (seed 3MB → 5.5~6MB). IndexedDB·서비스 워커 캐시는 문제없지만
첫 다운로드가 커지므로, B2 카드는 `seed-{lang}-b2.json`으로 분리해 '플루언트 트랙'을 처음 고를 때 받는 방식을 권장.
(SeedDBManager가 언어별 1파일 구조라 분리하려면 indexSeed에 병합 로직 추가가 필요 — 다음 단계 작업)

## 5. 진행 순서 제안
1. (Gemini) 후보 추출: FrequencyWords 50k에서 시드에 없는 순위 3,000~9,000 단어 → EFLLex/DAFlex 등급 붙여 언어별 3,500개 후보 목록
2. (Claude) 후보를 위 품질 기준으로 걸러 2,000~2,900개로 확정, Kaikki·Tatoeba로 카드 생성 스크립트 작성
3. (Claude) seed-*-b2.json 분리 로딩 + 테스트 → PR
4. 학습 데이터(state.srs) 영향 없음: 새 카드 ID는 현재 최대 번호 뒤에 이어 붙임

## 6. 진행 결과 (2026-12-16)
- 후보: `scripts/b2_candidates.py` → `data/b2/candidates-{lang}.tsv` (en 3,038 · it 4,010 · de 3,835)
- 사전 추출: `scripts/b2_extract_kaikki.py --kaikki-dir <kaikki 덤프> --out <작업 폴더>` (후보 단어 항목과 영어 번역표 역색인만 작게 저장)
- 카드 생성: `scripts/b2_build_cards.py --kaikki <작업 폴더> --tatoeba <tatoeba 폴더>` → `seed-{lang}-b2.json`, `data/b2/report-{lang}.tsv`(후보별 채택·제외 사유), manifest `extraFiles.b2`
- 그래프: `scripts/build_seed_graph.py`가 기본 시드와 B2 팩을 합쳐 어족·연어를 만들고 두 파일에 나눠 씀
- 결과: en 3,549 + 2,251 · it 2,829 + 2,971 · de 2,958 + 2,842 = 언어별 5,800장. 모든 B2 카드에 Tatoeba 예문(it·de는 영어 번역 있는 문장만). koGloss는 위키낱말사전 번역표에 한국어가 있을 때만(약 74%), 나머지는 앱 AI 보강
- 이관 항목: de Würde(B2 새 카드), Weißer→weiß·Armer→arm·Schwarz→schwarz 제자리 교정(ID 유지)과 Schwarzer→schwarz 병합(idAliases), it 결합형 6장(divertiti 등)을 원형 동사(divertire 등)로 제자리 교정. `meta.preferInflection`으로 ich weiß/ich würde는 계속 wissen/werden으로 조회
- 지명 보강(2026-12-16, Gemini 'B2 마무리 보강 요청서'): `scripts/b2_add_places.py --tatoeba <폴더>`를 b2_build_cards.py 다음, build_seed_graph.py 전에 실행. 주요 국가·대륙·도시 en 32 · it 45 · de 47장을 B2 팩에 추가(관사·성 힌트, crossLang, Tatoeba 예문). 기본 시드의 오염 지명 카드(en japan·china·canada·india·berlin·turkey, it roma)는 ID 유지한 채 지명 카드로 교정
- koGloss 채움·품질 교정(2026-12-16, Gemini 'B2 미번역 교정표' en·it·de): `scripts/b2_apply_ko.py --tables data/b2/ko-tables`를 b2_add_places.py 다음, build_seed_graph.py 전에 실행. 교정표는 언어별 텍스트 파일(`#DROP` id 목록 · `#FIX` id/품사/koGloss/enGloss · `#TABLE` id/koGloss). 결과: 빈 koGloss en 783 · it 768 · de 762 → 0. 오염 카드 제거(DROP) en 8 · it 3 · de 6, 품사·영어 뜻 교정(FIX) en 56 · it 15 · de 6. 품사가 바뀐 카드는 Kaikki 새 품사 항목으로 문법 정보·활용형·crossLang을 다시 만들고, 옛 뜻으로 고른 예문 19장은 새 뜻에 맞는 Tatoeba 문장으로 교체. 팩 카드 수 en 2,275 · it 3,013 · de 2,883

## 7. 기본 시드 미번역 채움 (PR #14, 2026-12-16)

- 교정표: `data/base/ko-tables/{en,it,de}.txt` (Gemini 작성, 형식은 B2 표와 같음).
- 적용: `python3 scripts/base_apply_ko.py` → `python3 scripts/build_seed_graph.py` → manifest 크기·개수, sw.js VERSION 갱신.
- 결과: en 3549→3384장 (DROP 145 · 합침 20), it 2829→2802장 (DROP 13 · 합침 14), de 2958→2927장 (DROP 16 · 합침 15). 세 언어 모두 빈 뜻 0.
- 합침(MERGE): 원형 카드가 이미 있는 복수형·여성형·비교급·과거형 카드(legs→leg, mani→mano, piccola→piccolo,
  biggest→big, passiert→passieren, Lag→liegen, Brüder→Bruder…)와 대소문자 중복(august→August, Blau→blau)은
  원형 카드로 합치고 `meta.idAliases`로 학습 기록을 옮긴다. 뜻이 따로 굳은 형태(tears 눈물, lies, ones, nuts, longer,
  remaining, bambina, fa, feci, sulla, alla, Fremde, gekocht)는 따로 둔다.
- de 표기 교정: 명사처럼 대문자로 들어간 형용사·부사·전치사 카드(Prima, Positiv, Trotz, Niemand…)를 소문자로,
  russen→Russe, Rote→rot(Rot 명사 카드와 공존: 소문자 토큰은 rot, 대문자 토큰은 Rot).
- 품사를 잘못 읽어 생긴 엉터리 활용형(dingt, gehaart, artet…)은 지우고, Kaikki 발췌에 없어 새 활용형을 못 만든 카드는
  기존 활용형(positive, gekochte…)을 그대로 둔다.
- curriculum.json의 it·de seedLemmas 누락 0건 확인 (스크립트가 누락이 있으면 멈춤).
