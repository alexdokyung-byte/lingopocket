/**
 * ============================================================================
 * LingoPocket AI — 🎓 학원식 문장 조립 강의 + ✍️ 직접 만드는 미션 롤플레이
 *
 * Gemini가 제안한 academy-tutor.js의 아이디어를 앱 구조에 맞게 다시 만든 버전입니다.
 * - AI 연결: 앱 ⚙️에 넣은 Gemini/OpenAI 키를 그대로 사용 (키를 다시 묻지 않음)
 *            앱의 자동 모델 선택·한도 초과 시 다른 모델 전환·속도 학습을 그대로 사용
 * - 화면: AI 튜터 탭 › 🎓 문장 조립 / 🎭 롤플레잉 › ✍️ 직접 상황 만들기
 * - 저장: 강의·첨삭 결과는 기기에 남고, 💾 버튼으로 단어장에 넣으면 복습 퀴즈에 자동 출제
 * - 발음: 모든 문장·블록을 🔊로 원어민 발음 재생
 *
 * index.html에서 adaptive-it.js 다음 줄에 불러옵니다:
 *   <script src="adaptive-it.js"></script>
 *   <script src="academy-tutor.js"></script>
 * ============================================================================
 */
(function initLingoPocketAcademy() {
  if (window.__LP_ACADEMY_LOADED__) return;
  window.__LP_ACADEMY_LOADED__ = true;

  // 앱 본체(index.html)가 먼저 실행돼 있어야 함
  if (typeof state === 'undefined' || typeof ui === 'undefined' || typeof render !== 'function' || typeof callAI !== 'function') {
    console.warn('[academy-tutor] 링고포켓 앱 본체를 찾지 못해 실행하지 않습니다. index.html 맨 아래에서 불러와 주세요.');
    return;
  }

  const MAX_LESSONS = 12; // 📌 보관하지 않은 강의는 언어별 최근 12개만 남김
  const MAX_PINNED = 20; // 📌 보관은 언어별 최대 20개 (자동 정리 대상 아님)
  const MAX_CUSTOM_RP = 6;

  const LESSON_PRESETS = {
    en: ['안부 묻고 컨디션별로 대답하기', '카페에서 음료 주문하고 옵션 바꾸기', '호텔 체크인하며 조식 시간 묻기', '길 잃었을 때 가장 가까운 역 묻기'],
    it: ['안부 묻고 컨디션별로 대답하기', '식당에서 2명 자리 있는지 묻고 주문하기', '기차역에서 다음 열차 시간과 플랫폼 묻기', '약국에서 증상 설명하고 약 사기'],
    de: ['안부 묻고 컨디션별로 대답하기', '빵집에서 빵 고르고 계산하기', '기차역에서 다음 열차 시간과 플랫폼 묻기', '호텔에서 방 문제 정중하게 말하기']
  };
  const RP_PRESETS = {
    en: ['뉴욕 델리에서 샌드위치 주문하고 빵·소스 고르기', '공항 체크인 카운터에서 창가 좌석과 수하물 문의하기', '호텔 프런트에 에어컨 고장 알리고 방 바꿔 달라고 하기'],
    it: ['나폴리 식당에서 2명 자리 요청하고 추천 파스타와 물 주문하기', '로마 테르미니역 매표소에서 피렌체행 기차표 사기', '젤라테리아에서 맛 2가지 고르고 콘·컵 정하기'],
    de: ['뮌헨 중앙역에서 다음 열차 시간과 플랫폼 번호 확인하기', '베를린 빵집에서 브레첼과 커피 주문하기', '호텔 체크인하며 조식 시간 묻고 조용한 방 요청하기']
  };

  // ── 상태 ────────────────────────────────────────────────────────────────
  function ensureAcademyState() {
    if (!state.academy || typeof state.academy !== 'object') state.academy = { lessons: [] };
    if (!Array.isArray(state.academy.lessons)) state.academy.lessons = [];
    if (!state.customRoleplays || typeof state.customRoleplays !== 'object') state.customRoleplays = {};
    if (!ui.academy) ui.academy = { lessonId: null, drillIdx: 0, loading: false, grading: false, showAnswer: {} };
    if (ui.rpCreator === undefined) ui.rpCreator = { open: false, loading: false };
  }

  function currentLesson() {
    const id = ui.academy?.lessonId;
    const L = id ? state.academy.lessons.find(l => l.id === id) : null;
    return L && L.lang === state.activeLang ? L : null;
  }

  const s = (v, n = 300) => cleanStr(v, n);

  // ── AI 응답 형식 (Gemini 구조화 출력) ─────────────────────────────────────
  const LESSON_SCHEMA = {
    type: 'OBJECT',
    properties: {
      coreSentence: { type: 'STRING', description: '목표 언어 핵심 문장 (자연스러운 일상 표현, 12단어 이내)' },
      literalKorean: { type: 'STRING', description: '어순 그대로 직역한 한국어' },
      naturalKorean: { type: 'STRING', description: '자연스러운 한국어 뜻' },
      blocks: {
        type: 'ARRAY',
        description: '핵심 문장을 앞에서부터 순서대로 나눈 조각 (2~7개)',
        items: {
          type: 'OBJECT',
          properties: {
            token: { type: 'STRING', description: '문장에 나온 그대로의 단어/구' },
            meaning: { type: 'STRING', description: '조각의 한국어 뜻' },
            role: { type: 'STRING', description: '문법 역할과 원형·활용 설명 (한국어, 짧게)' }
          },
          required: ['token', 'meaning', 'role']
        }
      },
      coachTip: { type: 'STRING', description: '발음 강세·연음 또는 어순 주의점 (한국어 2문장 이내)' },
      expansions: {
        type: 'ARRAY',
        description: '뼈대는 그대로 두고 한 자리(슬롯)만 바꾼 변형 문장 3개',
        items: {
          type: 'OBJECT',
          properties: {
            label: { type: 'STRING', description: '변형 이름 (예: 부정문 / 정중하게 / 과거로)' },
            sentence: { type: 'STRING', description: '변형된 목표 언어 문장' },
            highlight: { type: 'STRING', description: '바뀐 조각 (문장에 나온 그대로)' },
            korean: { type: 'STRING', description: '한국어 뜻' }
          },
          required: ['label', 'sentence', 'highlight', 'korean']
        }
      },
      drills: {
        type: 'ARRAY',
        description: '점점 어려워지는 조립 훈련 정확히 3개',
        items: {
          type: 'OBJECT',
          properties: {
            stepTitle: { type: 'STRING', description: '단계 이름 (예: 1단계: 뼈대 그대로 조립)' },
            promptKorean: { type: 'STRING', description: '학습자가 목표 언어로 바꿔 말할 한국어 문장' },
            hintBlocks: { type: 'ARRAY', items: { type: 'STRING' }, description: '정답에 쓰이는 조각 힌트 (3단계는 빈 배열)' },
            expected: { type: 'STRING', description: '모범 정답 (목표 언어)' }
          },
          required: ['stepTitle', 'promptKorean', 'hintBlocks', 'expected']
        }
      }
    },
    required: ['coreSentence', 'literalKorean', 'naturalKorean', 'blocks', 'coachTip', 'expansions', 'drills']
  };

  const GRADE_SCHEMA = {
    type: 'OBJECT',
    properties: {
      isCorrect: { type: 'BOOLEAN', description: '뜻과 문법이 맞으면 true (모범 답안과 표현이 달라도 자연스러우면 정답)' },
      score: { type: 'INTEGER', description: '0~100 점수' },
      corrected: { type: 'STRING', description: '학습자 문장을 최소한으로 고친 자연스러운 문장 (맞았으면 그대로 또는 더 자연스럽게)' },
      errorTag: { type: 'STRING', description: '핵심 오류 1개 (예: 동사 인칭 어미, 관사 성·수, 전치사 축약, 어순) / 맞았으면 "완벽함"' },
      feedback: { type: 'STRING', description: '무엇이 맞고 무엇을 고쳐야 하는지 한국어 2~3문장' }
    },
    required: ['isCorrect', 'score', 'corrected', 'errorTag', 'feedback']
  };

  const ROLEPLAY_SCHEMA = {
    type: 'OBJECT',
    properties: {
      title: { type: 'STRING', description: '상황 제목 (한국어 14자 이내)' },
      role: { type: 'STRING', description: '상대방 역할 (한국어, 예: 나폴리 트라토리아 웨이터)' },
      summary: { type: 'STRING', description: '상황 요약 (한국어 1문장)' },
      firstMsg: { type: 'STRING', description: '상대방의 첫 대사 (목표 언어)' },
      firstKo: { type: 'STRING', description: '첫 대사의 한국어 해석' },
      missions: { type: 'ARRAY', items: { type: 'STRING' }, description: '학습자가 대화 중 완수할 구체적인 미션 정확히 3개 (한국어, 확인 가능한 행동)' }
    },
    required: ['title', 'role', 'summary', 'firstMsg', 'firstKo', 'missions']
  };

  function ragBlock(langId, text) {
    try {
      const rag = seedDB.buildRagContext(langId, text);
      return rag && rag.promptBlock ? rag.promptBlock : '';
    } catch (e) {
      return '';
    }
  }

  function sanitizeLesson(raw, langId, topic) {
    const blocks = (Array.isArray(raw?.blocks) ? raw.blocks : [])
      .map(b => ({ token: s(b?.token, 60), meaning: s(b?.meaning, 80), role: s(b?.role, 140) }))
      .filter(b => b.token)
      .slice(0, 8);
    const expansions = (Array.isArray(raw?.expansions) ? raw.expansions : [])
      .map(e => ({ label: s(e?.label, 30), sentence: s(e?.sentence, 200), highlight: s(e?.highlight, 60), korean: s(e?.korean, 200) }))
      .filter(e => e.sentence)
      .slice(0, 4);
    const drills = (Array.isArray(raw?.drills) ? raw.drills : [])
      .map((d, i) => ({
        stepTitle: s(d?.stepTitle, 40) || `${i + 1}단계`,
        promptKorean: s(d?.promptKorean, 200),
        hintBlocks: (Array.isArray(d?.hintBlocks) ? d.hintBlocks : []).map(h => s(h, 40)).filter(Boolean).slice(0, 8),
        expected: s(d?.expected, 200)
      }))
      .filter(d => d.promptKorean && d.expected)
      .slice(0, 3);
    const coreSentence = s(raw?.coreSentence, 200);
    if (!coreSentence || !drills.length) {
      throw new Error('AI가 강의를 끝까지 만들지 못했어요. 한 번 더 눌러 주세요.');
    }
    return {
      id: makeId(`academy-${langId}`),
      lang: langId,
      topic: s(topic, 80),
      createdAt: Date.now(),
      coreSentence,
      literalKorean: s(raw?.literalKorean, 200),
      naturalKorean: s(raw?.naturalKorean, 200),
      blocks,
      coachTip: typeof trimRepetition === 'function' ? trimRepetition(s(raw?.coachTip, 400), 3, 300) : s(raw?.coachTip, 300),
      expansions,
      drills,
      attempts: {} // { [drillIdx]: { answer, fb } }
    };
  }

  function needKey() {
    if (hasAiKey()) return false;
    showToast('먼저 ⚙️ AI 연결에서 Gemini(또는 OpenAI) 키를 넣어 주세요.', 'error');
    ui.aiModal = true;
    render();
    return true;
  }

  // 📘 입문 코스의 초급자 보호 모드가 켜져 있으면 현재 유닛 수준 제한을 지시문에 붙임 (curriculum-guardrail.js)
  const guardrailBlock = (langId) => window.LP_Curriculum?.buildGuardrailPromptSync?.(langId) || '';

  // ── 🎓 강의 만들기 ─────────────────────────────────────────────────────────
  async function generateAcademyLesson(topicInput) {
    ensureAcademyState();
    const topic = s(topicInput, 120);
    if (!topic) { showToast('배우고 싶은 문장이나 상황을 적어 주세요.'); return; }
    if (ui.academy.loading || needKey()) return;
    const langId = state.activeLang;
    const lang = getLangData(langId);
    ui.academy.loading = true;
    sound.playTap();
    render();
    try {
      const raw = await callAI({
        prompt: `학습 언어: ${lang.name} (${lang.nativeName})\n학습 주제 또는 문장: "${topic}"\n\n학원 강의처럼 1) 핵심 문장 블록 분해 2) 강사 노트 3) 뼈대 유지 + 슬롯 확장 3개 4) 3단계 조립 드릴(1단계 뼈대 그대로 → 2단계 한 자리 바꾸기 → 3단계 힌트 없이 실전)을 JSON으로 만들어 주세요.`,
        systemInstruction: `당신은 한국인 학습자를 가르치는 ${lang.name} 일타 어학원 강사입니다. 정답만 던지지 말고 문장이 어떻게 조립되는지 뼈대부터 확장까지 강의하듯 설명합니다.
규칙:
- 핵심 문장은 실제로 원어민이 쓰는 자연스러운 A1~B1 수준 문장 1개 (12단어 이내).
- blocks는 핵심 문장을 앞에서부터 빠짐없이 순서대로 나눈 조각이며 token은 문장에 나온 그대로 씁니다.
- role에는 동사 원형·인칭, 명사 성·수, 관사·전치사 축약 같은 문법 정보를 한국어로 짧게 씁니다.
- ${langId === 'en' ? '영어는 미국식 일상 표현을 기본으로 합니다.' : langId === 'it' ? '이탈리아어는 여행자가 처음 만난 사람에게 쓰는 존칭(Lei)과 친구 사이 반말(tu) 중 상황에 맞는 쪽을 쓰고, 어느 쪽인지 role에 적습니다.' : '독일어는 처음 만난 사람에게는 존칭(Sie)을 쓰고, 명사는 대문자·관사의 격을 role에 적습니다.'}
- 2단계 hintBlocks는 정답에 쓰이는 조각을 섞어서, 3단계 hintBlocks는 빈 배열로 둡니다.
- 한국어 필드는 모두 한국어로, 목표 언어 필드에는 한글 발음 표기를 넣지 않습니다.${ragBlock(langId, topic)}${guardrailBlock(langId)}`,
        responseSchema: LESSON_SCHEMA,
        taskType: 'chat',
        forceTier: 'standard',
        maxOutputTokens: 3000,
        timeoutMs: 60000
      });
      const lesson = sanitizeLesson(raw, langId, topic);
      state.academy.lessons.unshift(lesson);
      pruneLessons();
      saveState();
      ui.academy.lessonId = lesson.id;
      ui.academy.drillIdx = 0;
      ui.academy.showAnswer = {};
      setDraft('academy-topic', '');
      sound.playCorrect();
      window.scrollTo(0, 0);
      playPhraseAudio(lesson.coreSentence, lang.locale, 0.95);
    } catch (err) {
      showToast(typeof formatFriendlyApiError === 'function' ? formatFriendlyApiError(err) : `강의를 만들지 못했어요: ${err.message}`, 'error');
    } finally {
      ui.academy.loading = false;
      render();
    }
  }

  // 언어별로 최근 강의만 남기기 (📌 보관한 강의는 그대로)
  function pruneLessons() {
    const keep = [];
    const count = {};
    for (const l of state.academy.lessons) {
      if (l.pinned) { keep.push(l); continue; }
      count[l.lang] = (count[l.lang] || 0) + 1;
      if (count[l.lang] <= MAX_LESSONS) keep.push(l);
    }
    state.academy.lessons = keep;
  }

  function pinnedCount(langId) {
    return state.academy.lessons.filter(l => l.lang === langId && l.pinned).length;
  }

  // 📌 보관: 오프라인(비행기·기차)에서도 계속 볼 강의를 자동 정리에서 빼 둠
  function togglePinLesson(id) {
    ensureAcademyState();
    const L = state.academy.lessons.find(l => l.id === id);
    if (!L) return;
    if (!L.pinned && pinnedCount(L.lang) >= MAX_PINNED) {
      showToast(`📌 보관은 언어별 ${MAX_PINNED}개까지예요. 다 본 강의의 보관을 풀어 주세요.`);
      return;
    }
    L.pinned = !L.pinned;
    if (!L.pinned) pruneLessons();
    saveState();
    sound.playTap();
    showToast(L.pinned ? '📌 보관했어요. 자동 정리되지 않고 오프라인에서도 볼 수 있어요.' : '보관을 풀었어요. 최근 12개를 넘으면 오래된 것부터 정리돼요.');
  }

  function pinBtn(L) {
    return `<button onclick="${on(() => togglePinLesson(L.id))}" class="text-xs px-1.5 py-1 rounded-lg ${L.pinned ? 'bg-[#FEF3C7] text-[#B45309]' : 'text-[#94A3B8]'}" aria-label="${L.pinned ? '보관 풀기' : '보관하기'}" title="${L.pinned ? '보관 풀기' : '📌 보관 (자동 정리 안 됨)'}">📌</button>`;
  }

  function isOfflineNow() {
    return !!window.LP_Offline?.isOffline?.();
  }

  // 오프라인 셀프 체크: AI 첨삭 대신 모범 답안과 직접 비교하고 스스로 채점
  function selfCheckKey(L, idx) { return `${L.id}-${idx}`; }
  function startSelfCheck(idx) {
    ensureAcademyState();
    const L = currentLesson();
    if (!L) return;
    const answer = s(getDraft(answerDraftId(L, idx), ''), 300);
    if (!answer) { showToast('조립한 문장을 먼저 입력해 주세요.'); return; }
    if (!ui.academy.selfCheck) ui.academy.selfCheck = {};
    ui.academy.selfCheck[selfCheckKey(L, idx)] = true;
    sound.playTap();
    playPhraseAudio(L.drills[idx].expected, getLangData(L.lang).locale, 0.95);
    render();
  }
  function finishSelfCheck(idx, ok) {
    ensureAcademyState();
    const L = currentLesson();
    if (!L) return;
    const drill = L.drills[idx];
    const answer = s(getDraft(answerDraftId(L, idx), ''), 300);
    L.attempts[idx] = {
      answer,
      fb: {
        isCorrect: !!ok,
        score: ok ? 100 : 0,
        corrected: drill.expected,
        errorTag: '셀프 체크',
        feedback: ok ? '모범 답안과 비교해 맞게 썼다고 표시했어요. 소리 내어 두 번 따라 읽어 보세요.' : '모범 답안을 보고 한 번 더 조립해 보세요. 인터넷이 연결되면 ✍️ 첨삭받기로 자세한 교정을 받을 수 있어요.',
        local: true,
        self: true
      }
    };
    if (ui.academy.selfCheck) delete ui.academy.selfCheck[selfCheckKey(L, idx)];
    if (!ok) setDraft(answerDraftId(L, idx), '');
    saveState();
    if (ok) sound.playCorrect(); else sound.playTap();
    render();
  }

  // ── 🎓 조립 첨삭 ──────────────────────────────────────────────────────────
  function answerDraftId(L, idx) { return `academy-answer-${L.id}-${idx}`; }

  async function gradeAcademyDrill(idx) {
    ensureAcademyState();
    const L = currentLesson();
    if (!L || ui.academy.grading) return;
    const drill = L.drills[idx];
    const answer = s(getDraft(answerDraftId(L, idx), ''), 300);
    if (!answer) { showToast('조립한 문장을 입력해 주세요.'); return; }
    const lang = getLangData(L.lang);

    // 모범 답안과 같으면 AI를 부르지 않고 바로 정답 처리 (빠르고 무료)
    const fold = t => (typeof foldLatin === 'function' ? foldLatin(normalizeAnswer(t)) : normalizeAnswer(t));
    if (fold(answer) === fold(drill.expected)) {
      L.attempts[idx] = {
        answer,
        fb: { isCorrect: true, score: 100, corrected: drill.expected, errorTag: '완벽함', feedback: '모범 답안과 똑같아요! 소리 내어 두 번 따라 읽고 다음 단계로 넘어가세요.', local: true }
      };
      saveState();
      sound.playCorrect();
      playPhraseAudio(drill.expected, lang.locale, 0.95);
      render();
      return;
    }
    if (isOfflineNow()) { startSelfCheck(idx); return; }
    if (needKey()) return;

    ui.academy.grading = true;
    render();
    try {
      const fb = await callAI({
        prompt: `제시된 한국어: ${drill.promptKorean}\n모범 답안: ${drill.expected}\n학생 답안: ${answer}`,
        systemInstruction: `당신은 ${lang.name} 일타 강사입니다. 학생이 조립한 문장을 채점하고 학원 강사처럼 명확하게 교정하세요. 모범 답안과 표현이 달라도 뜻과 문법이 맞고 자연스러우면 정답(isCorrect: true)입니다. 대소문자·문장부호 차이는 감점하지 않습니다. 설명은 한국어로 합니다.${ragBlock(L.lang, `${drill.expected} ${answer}`)}`,
        responseSchema: GRADE_SCHEMA,
        taskType: 'chat',
        forceTier: 'standard',
        speed: 'fast',
        maxOutputTokens: 900,
        timeoutMs: 40000
      });
      const clean = {
        isCorrect: !!fb?.isCorrect,
        score: Math.max(0, Math.min(100, Math.round(Number(fb?.score) || 0))),
        corrected: s(fb?.corrected, 300) || drill.expected,
        errorTag: s(fb?.errorTag, 40) || (fb?.isCorrect ? '완벽함' : '확인 필요'),
        feedback: s(fb?.feedback, 500)
      };
      L.attempts[idx] = { answer, fb: clean };
      saveState();
      if (clean.isCorrect) sound.playCorrect(); else sound.playWrong();
      playPhraseAudio(clean.corrected, lang.locale, 0.95);
    } catch (err) {
      showToast(typeof formatFriendlyApiError === 'function' ? formatFriendlyApiError(err) : `첨삭하지 못했어요: ${err.message}`, 'error');
    } finally {
      ui.academy.grading = false;
      render();
    }
  }

  function savedInVocab(langId, target) {
    const n = normalizeAnswer(target);
    return (state.customPhrases || []).some(p => p.lang === langId && normalizeAnswer(p.target) === n);
  }

  // ── 🎓 화면 ──────────────────────────────────────────────────────────────
  function speakBtn(text, locale, size = 'sm') {
    const cls = size === 'lg' ? 'w-11 h-11 text-lg rounded-2xl' : 'w-8 h-8 text-xs rounded-xl';
    return `<button onclick="${on(() => playPhraseAudio(text, locale, 0.95))}" class="btn-3d btn-sm-touch btn-white ${cls} shrink-0" aria-label="발음 듣기">🔊</button>`;
  }

  function saveBtn(langId, target, ko, tip) {
    if (savedInVocab(langId, target)) {
      return `<span class="text-[10px] font-black text-[#16A34A] shrink-0">⭐ 저장됨</span>`;
    }
    return `<button onclick="${on(() => { savePhraseToVocab({ lang: langId, target, ko, tip, tag: 'custom' }); render(); })}" class="text-[10px] font-black text-[#7E22CE] bg-[#FAF5FF] border border-[#E9D5FF] px-2 py-1 rounded-lg shrink-0">💾 단어장</button>`;
  }

  function highlightIn(sentence, part) {
    const esc = escapeHtml(sentence);
    const p = String(part || '').trim();
    if (!p) return esc;
    const escPart = escapeHtml(p);
    const i = esc.toLowerCase().indexOf(escPart.toLowerCase());
    if (i < 0) return esc;
    return `${esc.slice(0, i)}<mark class="bg-[#FEF3C7] text-[#92400E] rounded px-0.5">${esc.slice(i, i + escPart.length)}</mark>${esc.slice(i + escPart.length)}`;
  }

  function renderAcademyHome() {
    const lang = getLangData();
    const langId = state.activeLang;
    const mine = state.academy.lessons.filter(l => l.lang === langId);
    const loading = ui.academy.loading;
    return `
      <div class="bg-white border-2 border-[#E5E5E5] rounded-3xl p-4 space-y-3">
        <div>
          <div class="text-sm font-black text-[#3C3C3C]">🎓 학원식 문장 조립 강의</div>
          <p class="text-[11px] text-[#64748B] mt-0.5">배우고 싶은 문장이나 상황을 적으면, 강사처럼 <b>블록 분해 → 변형 확장 → 3단계 조립 훈련 → 1:1 첨삭</b>까지 진행해요.</p>
        </div>
        <textarea id="academy-topic" rows="2" ${loading ? 'disabled' : ''}
          oninput="setDraft('academy-topic', this.value)"
          class="w-full border-2 border-[#E5E5E5] focus:border-[#CE82FF] rounded-2xl px-3 py-2.5 text-sm font-bold text-[#3C3C3C] outline-none resize-none"
          placeholder="예: 식당에서 2명 자리 있는지 묻기 / 'How have you been?' 같은 문장">${escapeHtml(getDraft('academy-topic', ''))}</textarea>
        <div class="flex flex-wrap gap-1.5">
          ${(LESSON_PRESETS[langId] || []).map(p => `
            <button onclick="${on(() => { setDraft('academy-topic', p); render(); })}" class="text-[11px] font-bold px-2.5 py-1 rounded-full bg-[#F5F3FF] text-[#6D28D9] border border-[#DDD6FE]">${escapeHtml(p)}</button>
          `).join('')}
        </div>
        <button onclick="${on(() => generateAcademyLesson(getDraft('academy-topic', '')))}" ${loading ? 'disabled' : ''}
          class="btn-3d btn-purple w-full py-3 rounded-2xl text-sm font-black">
          ${loading ? '⏳ 강사가 강의를 준비하는 중… (10~20초)' : `${lang.flag} 강의 시작`}
        </button>
        ${!hasAiKey() ? `<p class="text-[11px] font-bold text-[#DC2626]">⚙️ AI 연결에서 키를 넣어야 강의를 만들 수 있어요. (이미 만든 강의 복습은 키 없이도 됩니다)</p>` : ''}
      </div>

      ${mine.length ? `
        <div class="space-y-2">
          <div class="flex items-baseline justify-between px-1">
            <h3 class="text-sm font-black text-[#3C3C3C]">📚 내 강의 (${mine.length})</h3>
            <span class="text-[10px] font-bold text-[#94A3B8]">📌 보관 ${pinnedCount(langId)}/${MAX_PINNED} · 나머지는 최근 ${MAX_LESSONS}개만</span>
          </div>
          ${mine.map(l => {
            const done = Object.values(l.attempts || {}).filter(a => a.fb?.isCorrect).length;
            return `
              <div class="flex items-center gap-2 bg-white border-2 border-[#E5E5E5] rounded-2xl p-3">
                <button onclick="${on(() => { ui.academy.lessonId = l.id; ui.academy.drillIdx = 0; ui.academy.showAnswer = {}; sound.playTap(); window.scrollTo(0, 0); render(); })}" class="flex-1 text-left min-w-0">
                  <div class="text-sm font-black text-[#3C3C3C] truncate">${escapeHtml(l.coreSentence)}</div>
                  <div class="text-[11px] font-bold text-[#64748B] truncate">${l.pinned ? '📌 ' : ''}${escapeHtml(l.topic)} · 훈련 ${done}/${l.drills.length}</div>
                </button>
                ${pinBtn(l)}
                <button onclick="${on(() => { state.academy.lessons = state.academy.lessons.filter(x => x.id !== l.id); saveState(); render(); })}" class="text-xs text-[#94A3B8] px-1.5" aria-label="강의 삭제">🗑</button>
              </div>`;
          }).join('')}
        </div>` : ''}
    `;
  }

  function renderAcademyLesson(L) {
    const lang = getLangData(L.lang);
    const loc = lang.locale;
    const idx = Math.min(ui.academy.drillIdx || 0, L.drills.length - 1);
    const drill = L.drills[idx];
    const att = L.attempts[idx];
    const did = answerDraftId(L, idx);
    const grading = ui.academy.grading;
    const offline = isOfflineNow();
    const selfOpen = !!ui.academy.selfCheck?.[selfCheckKey(L, idx)];

    return `
      <div class="flex items-center justify-between">
        <button onclick="${on(() => { ui.academy.lessonId = null; sound.playTap(); render(); })}" class="text-xs font-black text-[#64748B]">← 내 강의 목록</button>
        <div class="flex items-center gap-1 min-w-0 max-w-[65%]">
          <span class="text-[11px] font-bold text-[#94A3B8] truncate">${escapeHtml(L.topic)}</span>
          ${pinBtn(L)}
        </div>
      </div>

      <div class="bg-white border-2 border-[#E5E5E5] rounded-3xl p-4 space-y-3">
        <span class="inline-block text-[10px] font-black bg-[#F3E8FF] text-[#7E22CE] px-2 py-0.5 rounded-full">STEP 1 · 문장 뼈대 분해</span>
        <div class="flex items-start gap-2">
          <h3 class="flex-1 text-xl font-black text-[#3C3C3C] leading-snug">${escapeHtml(L.coreSentence)}</h3>
          ${speakBtn(L.coreSentence, loc, 'lg')}
        </div>
        <p class="text-xs text-[#64748B]">직역: ${escapeHtml(L.literalKorean)}<br>뜻: <b class="text-[#3C3C3C]">${escapeHtml(L.naturalKorean)}</b></p>
        <div class="grid grid-cols-2 gap-2">
          ${L.blocks.map(b => `
            <button onclick="${on(() => playPhraseAudio(b.token, loc, 0.9))}" class="text-left bg-[#FAF5FF] border border-[#E9D5FF] rounded-2xl p-2.5">
              <div class="text-sm font-black text-[#6D28D9]">${escapeHtml(b.token)} <span class="text-[10px]">🔊</span></div>
              <div class="text-xs font-bold text-[#3C3C3C]">${escapeHtml(b.meaning)}</div>
              <div class="text-[10px] text-[#7C3AED] leading-snug mt-0.5">${escapeHtml(b.role)}</div>
            </button>
          `).join('')}
        </div>
        ${L.coachTip ? `<div class="bg-[#FFFBEB] border border-[#FDE68A] rounded-2xl p-3 text-xs text-[#92400E]">💡 <b>강사 노트</b> ${escapeHtml(L.coachTip)}</div>` : ''}
        <div class="flex justify-end">${saveBtn(L.lang, L.coreSentence, L.naturalKorean, L.coachTip)}</div>
      </div>

      ${L.expansions.length ? `
        <div class="bg-white border-2 border-[#E5E5E5] rounded-3xl p-4 space-y-2">
          <span class="inline-block text-[10px] font-black bg-[#DCFCE7] text-[#15803D] px-2 py-0.5 rounded-full">STEP 2 · 뼈대 유지 + 슬롯 바꾸기</span>
          ${L.expansions.map(ex => `
            <div class="border border-[#E2E8F0] rounded-2xl p-3 space-y-1">
              <div class="flex items-center gap-2">
                <span class="text-[10px] font-black text-[#15803D] bg-[#F0FDF4] px-1.5 py-0.5 rounded">${escapeHtml(ex.label)}</span>
                <span class="flex-1"></span>
                ${saveBtn(L.lang, ex.sentence, ex.korean, `${L.coreSentence} 변형: ${ex.label}`)}
                ${speakBtn(ex.sentence, loc)}
              </div>
              <div class="text-sm font-black text-[#3C3C3C]">${highlightIn(ex.sentence, ex.highlight)}</div>
              <div class="text-xs text-[#64748B]">${escapeHtml(ex.korean)}</div>
            </div>
          `).join('')}
        </div>` : ''}

      <div class="bg-white border-2 border-[#CE82FF] rounded-3xl p-4 space-y-3">
        <div class="flex items-center justify-between gap-2">
          <span class="text-[10px] font-black bg-[#F3E8FF] text-[#7E22CE] px-2 py-0.5 rounded-full">STEP 3 · 조립 훈련</span>
          <div class="flex gap-1">
            ${L.drills.map((d, i) => {
              const ok = L.attempts[i]?.fb?.isCorrect;
              return `<button onclick="${on(() => { ui.academy.drillIdx = i; sound.playTap(); render(); })}" class="w-8 h-8 rounded-xl text-xs font-black border-2 ${i === idx ? 'border-[#CE82FF] bg-[#FAF5FF] text-[#7E22CE]' : 'border-[#E5E5E5] text-[#94A3B8]'}">${ok ? '✅' : i + 1}</button>`;
            }).join('')}
          </div>
        </div>
        <div class="text-xs font-black text-[#7E22CE]">${escapeHtml(drill.stepTitle)}</div>
        <div class="text-lg font-black text-[#3C3C3C]">"${escapeHtml(drill.promptKorean)}"</div>
        ${drill.hintBlocks.length ? `
          <div class="flex flex-wrap gap-1.5">
            ${drill.hintBlocks.map(h => `<button onclick="${on(() => { const cur = String(getDraft(did, '')).trimEnd(); setDraft(did, cur ? `${cur} ${h}` : h); render(); })}" class="text-xs font-black px-2.5 py-1.5 rounded-xl bg-white border-2 border-b-4 border-[#E5E5E5] text-[#3C3C3C]">${escapeHtml(h)}</button>`).join('')}
          </div>
          <p class="text-[10px] text-[#94A3B8]">조각을 누르면 아래 칸에 차례로 들어가요.</p>
        ` : `<p class="text-[11px] font-bold text-[#64748B]">🔥 힌트 없는 실전 단계예요.</p>`}
        <textarea id="${did}" rows="2" ${grading ? 'disabled' : ''} autocapitalize="off" autocorrect="off" spellcheck="false" lang="${escapeHtml(L.lang)}"
          oninput="setDraft('${did}', this.value)"
          class="w-full border-2 border-[#E5E5E5] focus:border-[#CE82FF] rounded-2xl px-3 py-2.5 text-base font-bold text-[#3C3C3C] outline-none resize-none"
          placeholder="${escapeHtml(lang.name)}로 문장을 조립해 보세요">${escapeHtml(getDraft(did, ''))}</textarea>
        <div class="grid grid-cols-3 gap-2">
          <button onclick="${on(() => { setDraft(did, ''); render(); })}" class="btn-3d btn-white py-2.5 rounded-2xl text-xs font-black">지우기</button>
          <button onclick="${on(() => gradeAcademyDrill(idx))}" ${grading ? 'disabled' : ''} class="btn-3d btn-purple col-span-2 py-2.5 rounded-2xl text-sm font-black">${grading ? '⏳ 첨삭 중…' : (offline ? '👀 정답과 비교하기' : '✍️ 첨삭받기')}</button>
        </div>
        ${offline && !selfOpen ? `<p class="text-[10px] font-bold text-[#0369A1]">✈️ 오프라인이라 AI 첨삭 대신 모범 답안과 직접 비교해요.</p>` : ''}
        ${selfOpen ? `
          <div class="rounded-2xl p-3 space-y-2 border-2 bg-[#F0F9FF] border-[#7DD3FC]">
            <div class="text-[11px] font-black text-[#0369A1]">👀 셀프 체크 · 모범 답안과 비교해 보세요</div>
            <div class="text-[11px] text-[#64748B]">내 답: ${escapeHtml(getDraft(did, ''))}</div>
            <div class="flex items-start gap-2">
              <div class="flex-1 text-sm font-black text-[#3C3C3C]">${escapeHtml(drill.expected)}</div>
              ${speakBtn(drill.expected, loc)}
            </div>
            <div class="grid grid-cols-2 gap-2">
              <button onclick="${on(() => finishSelfCheck(idx, false))}" class="btn-3d btn-white py-2 rounded-xl text-xs font-black">🔁 다시 해 볼게요</button>
              <button onclick="${on(() => finishSelfCheck(idx, true))}" class="btn-3d btn-green py-2 rounded-xl text-xs font-black">⭕ 맞게 썼어요</button>
            </div>
          </div>` : ''}

        ${att ? `
          <div class="rounded-2xl p-3 space-y-1.5 border-2 ${att.fb.isCorrect ? 'bg-[#F0FFE5] border-[#58CC02]' : 'bg-[#FFF7ED] border-[#FDBA74]'}">
            <div class="flex items-center justify-between gap-2">
              <div class="text-sm font-black ${att.fb.isCorrect ? 'text-[#46A302]' : 'text-[#C2410C]'}">${att.fb.isCorrect ? '✅ 정답이에요!' : '🔧 교정 포인트'} <span class="text-xs">${att.fb.score}점 · ${escapeHtml(att.fb.errorTag)}</span></div>
            </div>
            <div class="text-[11px] text-[#64748B]">내 답: ${escapeHtml(att.answer)}</div>
            <div class="flex items-start gap-2">
              <div class="flex-1 text-sm font-black text-[#3C3C3C]">${escapeHtml(att.fb.corrected)}</div>
              ${speakBtn(att.fb.corrected, loc)}
            </div>
            ${att.fb.feedback ? `<p class="text-xs text-[#475569] leading-relaxed">${escapeHtml(att.fb.feedback)}</p>` : ''}
            <div class="flex items-center justify-between pt-1">
              ${saveBtn(L.lang, att.fb.corrected, drill.promptKorean, att.fb.isCorrect ? `${L.topic} 조립 훈련` : `교정: ${att.fb.errorTag} — ${att.fb.feedback}`)}
              ${idx < L.drills.length - 1 && att.fb.isCorrect ? `<button onclick="${on(() => { ui.academy.drillIdx = idx + 1; sound.playTap(); render(); })}" class="text-xs font-black text-[#7E22CE]">다음 단계 →</button>` : ''}
            </div>
          </div>
        ` : ''}

        <button onclick="${on(() => { ui.academy.showAnswer[`${L.id}-${idx}`] = !ui.academy.showAnswer[`${L.id}-${idx}`]; render(); })}" class="text-[11px] font-black text-[#94A3B8]">${ui.academy.showAnswer[`${L.id}-${idx}`] ? '모범 답안 숨기기' : '👀 모범 답안 보기'}</button>
        ${ui.academy.showAnswer[`${L.id}-${idx}`] ? `<div class="flex items-center gap-2 bg-[#F8FAFC] rounded-xl px-3 py-2"><span class="flex-1 text-sm font-black text-[#334155]">${escapeHtml(drill.expected)}</span>${speakBtn(drill.expected, loc)}</div>` : ''}
      </div>
    `;
  }

  function renderAcademyView() {
    ensureAcademyState();
    const L = currentLesson();
    return L ? renderAcademyLesson(L) : renderAcademyHome();
  }

  // ── ✍️ 직접 만드는 미션 롤플레이 (기존 롤플레잉 엔진에 연결) ─────────────
  function customScenarios(langId) {
    const list = state.customRoleplays?.[langId];
    return Array.isArray(list) ? list : [];
  }

  const origGetScenarios = window.getRoleplayScenariosForLang;
  window.getRoleplayScenariosForLang = function getRoleplayScenariosWithCustom(langId = state.activeLang) {
    ensureAcademyState();
    const base = origGetScenarios(langId);
    const custom = customScenarios(langId).map(sc => ({ ...sc, title: `✍️ ${sc.title}`, isTravel: false, custom: true }));
    return [...custom, ...base];
  };

  const origInitRoleplayScenario = window.initRoleplayScenario;
  window.initRoleplayScenario = function initRoleplayScenarioWithCustom(scenarioId = ui.roleplayScenarioId) {
    origInitRoleplayScenario(scenarioId);
    const sc = customScenarios(state.activeLang).find(x => x.id === ui.roleplayScenarioId);
    if (sc && Array.isArray(sc.missions) && sc.missions.length) {
      ui.roleplayMissions = sc.missions.map(text => ({ text, done: false }));
    }
  };

  async function createCustomRoleplay(input) {
    ensureAcademyState();
    const scenarioText = s(input, 150);
    if (!scenarioText) { showToast('연습하고 싶은 상황을 적어 주세요.'); return; }
    if (ui.rpCreator.loading || needKey()) return;
    const langId = state.activeLang;
    const lang = getLangData(langId);
    ui.rpCreator.loading = true;
    sound.playTap();
    render();
    try {
      const raw = await callAI({
        prompt: `학습 언어: ${lang.name} (${lang.nativeName})\n사용자가 원하는 상황: "${scenarioText}"`,
        systemInstruction: `당신은 실전 ${lang.name} 롤플레이 시나리오 설계자입니다. 사용자가 원하는 상황에 맞춰 1) 현실적인 현지인 상대 역할을 정하고 2) 학습자가 대화 중 반드시 해내야 할 구체적이고 확인 가능한 미션 3개(쉬운 것 → 어려운 것 순, 한국어)를 만들고 3) 상대방의 자연스러운 첫 대사를 ${lang.nativeName}로 씁니다. 첫 대사는 짧고(15단어 이내) 학습자가 바로 대답할 수 있어야 합니다.${guardrailBlock(langId)}`,
        responseSchema: ROLEPLAY_SCHEMA,
        taskType: 'chat',
        forceTier: 'standard',
        speed: 'fast',
        maxOutputTokens: 900,
        timeoutMs: 40000
      });
      const missions = (Array.isArray(raw?.missions) ? raw.missions : []).map(m => s(m, 80)).filter(Boolean).slice(0, 3);
      const sc = {
        id: makeId(`customrp-${langId}`).replace(/[^\w-]/g, ''),
        title: s(raw?.title, 18) || scenarioText.slice(0, 14),
        role: s(raw?.role, 60) || '현지인',
        summary: s(raw?.summary, 160) || scenarioText,
        firstMsg: s(raw?.firstMsg, 200),
        firstKo: s(raw?.firstKo, 200),
        missions: missions.length ? missions : ['상황에 맞게 첫 요청 말하기', '추가 질문 1가지 하기', '정중하게 마무리 인사하기'],
        createdAt: Date.now()
      };
      if (!sc.firstMsg) throw new Error('AI가 첫 대사를 만들지 못했어요. 다시 눌러 주세요.');
      state.customRoleplays[langId] = [sc, ...customScenarios(langId)].slice(0, MAX_CUSTOM_RP);
      saveState();
      setDraft('rp-custom-input', '');
      ui.rpCreator.open = false;
      sound.playCorrect();
      showToast('🎯 새 롤플레이와 미션 3개가 준비됐어요!');
      window.selectRoleplayScenario(sc.id);
      if (ui.roleplayAutoSpeak !== false) playPhraseAudio(sc.firstMsg, lang.locale, ui.roleplayRate || 1.0);
    } catch (err) {
      showToast(typeof formatFriendlyApiError === 'function' ? formatFriendlyApiError(err) : `롤플레이를 만들지 못했어요: ${err.message}`, 'error');
    } finally {
      ui.rpCreator.loading = false;
      render();
    }
  }

  function deleteCustomRoleplay(id) {
    const langId = state.activeLang;
    state.customRoleplays[langId] = customScenarios(langId).filter(x => x.id !== id);
    saveState();
    const first = window.getRoleplayScenariosForLang(langId)[0];
    window.selectRoleplayScenario(first.id);
  }

  function renderRoleplayCreator() {
    ensureAcademyState();
    const langId = state.activeLang;
    const curCustom = customScenarios(langId).find(x => x.id === ui.roleplayScenarioId);
    const loading = ui.rpCreator.loading;
    if (!ui.rpCreator.open) {
      return `
        <div class="flex items-center gap-2">
          <button onclick="${on(() => { ui.rpCreator.open = true; sound.playTap(); render(); })}" class="flex-1 text-left text-xs font-black text-[#7E22CE] bg-[#FAF5FF] border-2 border-dashed border-[#D8B4FE] rounded-2xl px-3 py-2.5">✍️ 원하는 상황으로 새 롤플레이 만들기 <span class="text-[10px] text-[#A78BFA]">(AI가 미션 3개 설정)</span></button>
          ${curCustom ? `<button onclick="${on(() => deleteCustomRoleplay(curCustom.id))}" class="text-[11px] font-black text-[#94A3B8] px-2" aria-label="이 상황 삭제">🗑 삭제</button>` : ''}
        </div>`;
    }
    return `
      <div class="bg-[#FAF5FF] border-2 border-[#D8B4FE] rounded-2xl p-3 space-y-2">
        <div class="flex items-center justify-between">
          <span class="text-xs font-black text-[#6D28D9]">✍️ 어떤 상황을 연습할까요?</span>
          <button onclick="${on(() => { ui.rpCreator.open = false; render(); })}" class="text-xs font-black text-[#94A3B8]">닫기</button>
        </div>
        <textarea id="rp-custom-input" rows="2" ${loading ? 'disabled' : ''} oninput="setDraft('rp-custom-input', this.value)"
          class="w-full border-2 border-[#E9D5FF] focus:border-[#CE82FF] rounded-xl px-3 py-2 text-sm font-bold text-[#3C3C3C] outline-none resize-none bg-white"
          placeholder="예: 나폴리 식당에서 2명 자리 잡고 봉골레 파스타 주문하기">${escapeHtml(getDraft('rp-custom-input', ''))}</textarea>
        <div class="flex flex-wrap gap-1.5">
          ${(RP_PRESETS[langId] || []).map(p => `<button onclick="${on(() => { setDraft('rp-custom-input', p); render(); })}" class="text-[11px] font-bold px-2.5 py-1 rounded-full bg-white text-[#6D28D9] border border-[#DDD6FE]">${escapeHtml(p)}</button>`).join('')}
        </div>
        <button onclick="${on(() => createCustomRoleplay(getDraft('rp-custom-input', '')))}" ${loading ? 'disabled' : ''} class="btn-3d btn-purple w-full py-2.5 rounded-xl text-sm font-black">${loading ? '⏳ 상대 역할과 미션 만드는 중…' : '🎯 미션 만들고 시작하기'}</button>
      </div>`;
  }

  // ── AI 튜터 탭에 메뉴 붙이기 ──────────────────────────────────────────────
  // (Tailwind가 찾을 수 있게 클래스 이름을 그대로 적어 둠: grid-cols-4 grid-cols-5)
  function renderSubModeBar() {
    const items = [
      { id: 'chat', icon: '💬', label: '질문방' },
      { id: 'generator', icon: '✨', label: '퀴즈' },
      ...(typeof window.generateAiPatternDrillSet === 'function' ? [{ id: 'drill', icon: '⚡', label: '7초 드릴' }] : []),
      { id: 'roleplay', icon: '🎭', label: '롤플레잉' },
      { id: 'academy', icon: '🎓', label: '문장 조립' }
    ];
    return `
      <div class="grid grid-cols-${items.length} gap-1 bg-[#F1F5F9] p-1.5 rounded-2xl">
        ${items.map(sm => `
          <button onclick="switchAiSubMode('${sm.id}')" class="py-1.5 px-0.5 rounded-xl text-[10px] leading-tight font-black ${ui.aiSubMode === sm.id ? 'bg-white text-[#7E22CE] shadow-sm' : 'text-[#64748B]'}"><span class="block text-base leading-none mb-0.5">${sm.icon}</span>${sm.label}</button>
        `).join('')}
      </div>`;
  }

  const SUBMODE_BAR_RE = /<div class="grid grid-cols-[345] gap-1(?:\.5)? bg-\[#F1F5F9\] p-1\.5 rounded-2xl">[\s\S]*?<\/div>/;
  const RP_ANCHOR = '<!-- 상단 바: 역할 + 자동 음성 응답 + 속도 토글 -->';

  const prevRenderAiTutorTab = window.renderAiTutorTab;
  window.renderAiTutorTab = function renderAiTutorTabWithAcademy() {
    ensureAcademyState();
    if (ui.aiSubMode === 'academy') {
      return `<div class="px-4 pt-4 pb-28 space-y-4">${renderSubModeBar()}${window.LP_Curriculum?.renderCourseCard?.() || ''}${renderAcademyView()}</div>`;
    }
    let html = prevRenderAiTutorTab();
    html = html.replace(SUBMODE_BAR_RE, renderSubModeBar());
    if (ui.aiSubMode === 'roleplay' && html.includes(RP_ANCHOR)) {
      html = html.replace(RP_ANCHOR, `${renderRoleplayCreator()}\n${RP_ANCHOR}`);
    }
    return html;
  };

  // 다른 언어로 바꾸면 그 언어의 강의 목록으로
  const prevChangeLanguage = window.changeLanguage;
  window.changeLanguage = function changeLanguageWithAcademy(langId) {
    if (ui.academy) { ui.academy.lessonId = null; ui.academy.drillIdx = 0; }
    if (ui.rpCreator) ui.rpCreator.open = false;
    return prevChangeLanguage(langId);
  };

  // 백업 파일에 강의·직접 만든 롤플레이도 함께 저장
  const prevBuildBackupJson = window.buildBackupJson;
  if (typeof prevBuildBackupJson === 'function') {
    window.buildBackupJson = function buildBackupJsonWithAcademy() {
      const obj = JSON.parse(prevBuildBackupJson());
      obj.academy = state.academy;
      obj.customRoleplays = state.customRoleplays;
      return JSON.stringify(obj);
    };
  }

  // 외부(콘솔·테스트)에서 쓸 수 있게
  window.LingoAcademy = { generateAcademyLesson, gradeAcademyDrill, createCustomRoleplay, sanitizeLesson };

  ensureAcademyState();
  if (state.activeTab === 'ai') render();
})();
