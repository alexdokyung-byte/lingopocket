/**
 * ============================================================================
 * LingoPocket AI — 📘 정규 코스 (curriculum.json) + 보호 모드 (Grammar Guardrail)
 *
 * Gemini 2단계 보완 요청서를 앱 구조에 맞춰 통합한 버전입니다.
 * - 데이터: curriculum.json (이탈리아어·독일어 입문, 영어 중급 B1~B2 각 10유닛, 유닛마다 핵심 문장 3개)
 *           최상위 "courses": { lang: { label, title, levelRange } } 로 코스 이름을 정함 (없으면 '입문')
 *           앱의 fetchDataFile()로 불러오므로 ./data/ 폴더와 폴더 없는 배포 모두 동작
 * - 학습: AI 튜터 › 🎓 문장 조립 화면 맨 위 "📘 입문/중급 코스" 카드
 *         유닛을 끝내면 핵심 문장이 FSRS 복습(state.srs)에 바로 들어가고 스마트 세션에 출제됨
 *         (개인 단어장 state.customPhrases에는 섞지 않음)
 * - 보호 모드: 언어별로 따로 켬(state.curriculum.enabledByLang). 켜면 🎓 강의 만들기·✍️ 롤플레이 등
 *              AI 지시문에 그 언어 현재 유닛의 단어 수·허용/금지 문법 제한이 붙음. 기본값은 꺼짐.
 *              예전 공통 스위치(enabled: true) 사용자는 it·de만 켜진 상태로 옮기고 en은 꺼 둠
 *
 * index.html에서 academy-tutor.js 다음 줄에 불러옵니다.
 * ============================================================================
 */
(function initLingoPocketCurriculum() {
  if (window.LP_Curriculum) return;

  const SUPPORTED = ['it', 'de', 'en'];
  let cache = null;
  let loading = null;

  async function loadCurriculum() {
    if (cache) return cache;
    if (loading) return loading;
    loading = (async () => {
      try {
        const res = typeof fetchDataFile === 'function'
          ? await fetchDataFile('curriculum.json')
          : await fetch('./curriculum.json', { cache: 'no-cache' });
        if (!res || !res.ok) throw new Error(`HTTP ${res ? res.status : '?'}`);
        const data = await res.json();
        cache = { version: data?.version || 1, courses: (data?.courses && typeof data.courses === 'object') ? data.courses : {} };
        SUPPORTED.forEach(l => { cache[l] = Array.isArray(data?.[l]) ? data[l] : []; });
      } catch (e) {
        console.warn('[curriculum] curriculum.json을 불러오지 못했습니다:', e?.message || e);
        cache = null;
      }
      loading = null;
      if (cache && typeof render === 'function') render();
      return cache;
    })();
    return loading;
  }

  function ensureCurriculumState() {
    if (typeof state === 'undefined') return null;
    const c = state.curriculum && typeof state.curriculum === 'object' ? state.curriculum : {};
    // 보호 모드: 언어별 스위치. 예전 공통 스위치(enabled)는 입문 코스(it·de)에만 이어 줌
    if (!c.enabledByLang || typeof c.enabledByLang !== 'object' || Array.isArray(c.enabledByLang)) {
      const legacy = c.enabled === true;
      c.enabledByLang = { it: legacy, de: legacy, en: false };
    }
    SUPPORTED.forEach(l => { if (typeof c.enabledByLang[l] !== 'boolean') c.enabledByLang[l] = false; });
    delete c.enabled;
    SUPPORTED.forEach(l => {
      if (!c[l] || typeof c[l] !== 'object') c[l] = {};
      if (!Number.isInteger(c[l].currentUnit) || c[l].currentUnit < 1) c[l].currentUnit = 1;
      if (!Array.isArray(c[l].completedIds)) c[l].completedIds = [];
    });
    state.curriculum = c;
    return c;
  }

  function isGuardOn(lang) {
    const c = ensureCurriculumState();
    return !!(c && c.enabledByLang && c.enabledByLang[lang]);
  }

  // 코스 이름: curriculum.json "courses"의 label (영어 '중급', 없으면 '입문')
  function courseLabel(lang) {
    const lb = cache?.courses?.[lang]?.label;
    return typeof lb === 'string' && lb.trim() ? lb.trim() : '입문';
  }

  function getUnits(lang) {
    return (cache && SUPPORTED.includes(lang) && cache[lang]) || [];
  }

  function getActiveUnitSync(lang) {
    const list = getUnits(lang);
    if (!list.length) return null;
    const c = ensureCurriculumState();
    const n = c?.[lang]?.currentUnit || 1;
    return list.find(u => u.unit === n) || list[list.length - 1];
  }

  async function getActiveUnit(lang) {
    await loadCurriculum();
    return getActiveUnitSync(lang);
  }

  // 스마트 세션·퀴즈가 쓰는 문장 형식으로 (index.html getAllPhrasesForLang에서 호출)
  // 끝낸 유닛, 또는 이미 복습 기록이 있는 문장만 돌려줌
  function getEnrolledPhrasesSync(lang) {
    const list = getUnits(lang);
    if (!list.length) return [];
    const c = ensureCurriculumState();
    const done = new Set(c?.[lang]?.completedIds || []);
    const srs = (typeof state !== 'undefined' && state.srs) || {};
    const out = [];
    for (const unit of list) {
      for (const p of unit.corePhrases || []) {
        if (!p?.id || !p.target || !p.ko) continue;
        if (!done.has(unit.id) && !srs[p.id]) continue;
        out.push({
          id: p.id,
          lang,
          target: p.target,
          ko: p.ko,
          pron: '발음 듣기 지원',
          tip: p.note || '',
          tag: 'curriculum',
          unitTitle: `📘 ${courseLabel(lang)} Unit ${unit.unit}`,
          isCurriculum: true
        });
      }
    }
    return out;
  }

  // 시드 DB에서 표제어 찾기 (없으면 null, 오류 없음)
  function findSeedCard(lang, lemma) {
    try {
      const map = typeof seedDB !== 'undefined' ? seedDB?.byLemma?.[lang] : null;
      return (map && typeof map.get === 'function' && map.get(String(lemma).toLowerCase())) || null;
    } catch (e) { return null; }
  }

  // AI 지시문에 붙일 난이도 제한 (보호 모드가 꺼져 있거나 코스가 없는 언어면 빈 문자열)
  function buildGuardrailPromptSync(lang) {
    if (!isGuardOn(lang)) return '';
    const unit = getActiveUnitSync(lang);
    if (!unit) return '';
    return [
      '',
      '',
      `[학습자 수준 보호 규칙 — ${courseLabel(lang)} Unit ${unit.unit}${unit.level ? ` (${unit.level})` : ''}: ${unit.title}]`,
      `- 목표 언어 문장은 한 문장 ${unit.maxWords}단어 이내로 엄격히 제한할 것.`,
      `- 허용 문법 범위: ${(unit.allowedGrammar || []).join(', ')}.`,
      `- 절대 사용 금지 문법: ${(unit.forbiddenGrammar || []).join(', ')}.`,
      `- 우선 활용 어휘: ${(unit.seedLemmas || []).join(', ')}.`,
      '- 위 규칙이 다른 지시(예: 문장 길이·수준)와 부딪치면 이 규칙을 우선할 것.'
    ].join('\n');
  }

  async function buildGuardrailPrompt(lang) {
    await loadCurriculum();
    return buildGuardrailPromptSync(lang);
  }

  // 유닛 완료 → 핵심 문장을 FSRS 복습 큐에 바로 편입 (앱의 state.srs 카드 형식 그대로)
  function completeUnitAndEnrollFSRS(lang, unitId) {
    const list = getUnits(lang);
    const unit = list.find(u => u.id === unitId);
    if (!unit) return 0;
    const c = ensureCurriculumState();
    if (!c[lang].completedIds.includes(unitId)) c[lang].completedIds.push(unitId);
    if (unit.unit === c[lang].currentUnit && unit.unit < list.length) c[lang].currentUnit = unit.unit + 1;

    state.srs = state.srs || {};
    const now = Date.now();
    let added = 0;
    for (const p of unit.corePhrases || []) {
      if (!p?.id || state.srs[p.id]) continue;
      state.srs[p.id] = { s: 0.4, d: 5.0, reps: 0, lapses: 0, last: now, due: now, stage: 1, encountered: true };
      added++;
    }
    if (typeof saveState === 'function') saveState();
    return added;
  }

  // ── 📘 입문/중급 코스 카드 (🎓 문장 조립 화면 맨 위) ──────────────────────
  function renderCourseCard() {
    const lang = typeof state !== 'undefined' ? state.activeLang : null;
    if (!SUPPORTED.includes(lang)) return '';
    if (!cache) {
      loadCurriculum();
      return '';
    }
    const list = getUnits(lang);
    if (!list.length) return '';
    const c = ensureCurriculumState();
    const unit = getActiveUnitSync(lang);
    const done = new Set(c[lang].completedIds);
    const allDone = list.every(u => done.has(u.id));
    const locale = typeof getLangData === 'function' ? getLangData(lang)?.locale : undefined;
    const esc = typeof escapeHtml === 'function' ? escapeHtml : (v => String(v));
    const unitDone = done.has(unit.id);

    const lemmaChips = (unit.seedLemmas || []).map(l => {
      const card = findSeedCard(lang, l);
      return `<span class="text-[10px] font-bold px-2 py-0.5 rounded-full ${card ? 'bg-white text-[#0369A1] border border-[#BAE6FD]' : 'bg-[#F1F5F9] text-[#94A3B8]'}">${esc(l)}</span>`;
    }).join('');

    const phrases = (unit.corePhrases || []).map(p => `
      <div class="flex items-start gap-2 bg-white rounded-xl p-2.5 border border-[#E0F2FE]">
        <button onclick="${on(() => playPhraseAudio(p.target, locale, 0.9))}" class="btn-3d btn-sm-touch btn-white w-8 h-8 text-xs rounded-xl shrink-0" aria-label="발음 듣기">🔊</button>
        <div class="min-w-0">
          <div class="text-sm font-black text-[#0C4A6E]">${esc(p.target)}</div>
          <div class="text-xs font-bold text-[#475569]">${esc(p.ko)}</div>
          ${p.note ? `<div class="text-[11px] text-[#64748B] mt-0.5">💡 ${esc(p.note)}</div>` : ''}
        </div>
      </div>`).join('');

    const unitButtons = list.map(u => {
      const isCur = u.id === unit.id;
      const isDone = done.has(u.id);
      return `<button onclick="${on(() => { ensureCurriculumState()[lang].currentUnit = u.unit; quiz = null; saveState(); render(); })}" class="w-7 h-7 rounded-lg text-[11px] font-black ${isCur ? 'bg-[#0284C7] text-white' : isDone ? 'bg-[#DCFCE7] text-[#16A34A]' : 'bg-white text-[#64748B] border border-[#E2E8F0]'}">${u.unit}</button>`;
    }).join('');

    return `
      <div id="lp-course-card" class="bg-[#F0F9FF] border-2 border-[#BAE6FD] rounded-2xl p-3.5 space-y-2.5">
        <div class="flex items-center justify-between gap-2">
          <div class="min-w-0">
            <div class="text-[11px] font-black text-[#0284C7]">📘 ${esc(courseLabel(lang))} 코스 · ${esc(unit.phaseTitle || '')} ${allDone ? '· 🎉 전체 완료' : ''}</div>
            <div class="text-sm font-black text-[#0C4A6E]">Unit ${unit.unit}. ${esc(unit.title)}${unit.level ? ` <span class="text-[10px] font-black px-1.5 py-0.5 rounded-md bg-white text-[#0369A1] border border-[#BAE6FD] align-middle">${esc(unit.level)}</span>` : ''}</div>
          </div>
          <button onclick="${on(() => { const cc = ensureCurriculumState(); cc.enabledByLang[lang] = !cc.enabledByLang[lang]; saveState(); const nm = typeof getLangData === 'function' ? getLangData(lang).name : lang; showToast(cc.enabledByLang[lang] ? `${nm} 보호 모드 켬: AI가 현재 유닛 수준으로만 문장을 만듭니다.` : `${nm} 보호 모드 끔`); render(); })}"
            class="text-[10px] font-black px-2 py-1 rounded-lg shrink-0 ${isGuardOn(lang) ? 'bg-[#0284C7] text-white' : 'bg-white text-[#0284C7] border border-[#BAE6FD]'}">🛡️ 보호 모드 ${isGuardOn(lang) ? 'ON' : 'OFF'}</button>
        </div>
        <div class="flex flex-wrap gap-1">${unitButtons}</div>
        <div class="text-[11px] text-[#475569]"><b>배울 문법</b>: ${esc((unit.allowedGrammar || []).join(' · '))}</div>
        <div class="flex flex-wrap gap-1">${lemmaChips}</div>
        <div class="space-y-1.5">${phrases}</div>
        ${quizActiveFor(lang, unit.id) ? renderQuizPanel(lang, unit) : `<button onclick="${on(() => {
          if (unitDone) { finishUnit(lang, unit); return; }
          startQuiz(lang, unit);
        })}" class="btn-3d ${unitDone ? 'btn-white' : 'btn-blue'} w-full py-2.5 rounded-xl text-sm font-black">${unitDone ? '✅ 완료한 유닛 · 다시 완료 처리' : '📝 확인 퀴즈 3문제 풀고 완료하기'}</button>`}
      </div>`;
  }

  // ── 📝 유닛 완료 전 3문항 미니 확인 퀴즈 (AI 호출 없이 로컬 채점) ─────────
  let quiz = null; // { lang, unitId, idx, tokens:[{w,k}], picked:[k], wrong:false }

  function stripPunct(w) {
    return String(w || '').replace(/^[.,!?¿¡;:"“”„«»()…]+|[.,!?¿¡;:"“”„«»()…]+$/g, '');
  }
  function norm(str) {
    if (typeof normalizeAnswer === 'function') return normalizeAnswer(str);
    return String(str || '').toLowerCase().replace(/[.,!?¿¡;:'"’‘“”„«»()…]/g, '').replace(/\s+/g, ' ').trim();
  }
  function shuffleArr(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }
  function quizActiveFor(lang, unitId) {
    return !!quiz && quiz.lang === lang && quiz.unitId === unitId;
  }
  function buildQuestionTokens(lang, unit, phrase) {
    const words = String(phrase.target || '').split(/\s+/).map(stripPunct).filter(Boolean);
    const lower = new Set(words.map(w => w.toLowerCase()));
    // 오답 함정 단어 2개: 같은 언어의 다른 유닛 문장에서 (정답에 없는 단어만)
    const pool = [];
    getUnits(lang).forEach(u => (u.corePhrases || []).forEach(p => {
      if (p.id === phrase.id) return;
      String(p.target || '').split(/\s+/).map(stripPunct).filter(Boolean).forEach(w => {
        if (!lower.has(w.toLowerCase()) && !pool.some(x => x.toLowerCase() === w.toLowerCase())) pool.push(w);
      });
    }));
    const distractors = shuffleArr(pool).slice(0, 2);
    return shuffleArr([...words, ...distractors]).map((w, k) => ({ w, k }));
  }
  function startQuiz(lang, unit) {
    const phrases = (unit.corePhrases || []).slice(0, 3);
    if (!phrases.length) { finishUnit(lang, unit); return; }
    quiz = { lang, unitId: unit.id, idx: 0, tokens: buildQuestionTokens(lang, unit, phrases[0]), picked: [], wrong: false };
    if (typeof sound !== 'undefined') sound.playTap?.();
    render();
  }
  function nextQuestion(lang, unit) {
    const phrases = (unit.corePhrases || []).slice(0, 3);
    quiz.idx += 1;
    if (quiz.idx >= phrases.length) { quiz = null; finishUnit(lang, unit, true); return; }
    quiz.tokens = buildQuestionTokens(lang, unit, phrases[quiz.idx]);
    quiz.picked = [];
    quiz.wrong = false;
    render();
  }
  function checkAnswer(lang, unit) {
    const phrase = (unit.corePhrases || [])[quiz.idx];
    const answer = quiz.picked.map(k => quiz.tokens.find(t => t.k === k)?.w || '').join(' ');
    if (norm(answer) === norm(phrase.target)) {
      if (typeof sound !== 'undefined') sound.playCorrect?.();
      nextQuestion(lang, unit);
    } else {
      if (typeof sound !== 'undefined') sound.playWrong?.();
      quiz.wrong = true;
      quiz.picked = [];
      render();
    }
  }
  function finishUnit(lang, unit, viaQuiz = false) {
    const added = completeUnitAndEnrollFSRS(lang, unit.id);
    if (typeof sound !== 'undefined') sound.playCorrect?.();
    const head = viaQuiz ? `🎉 확인 퀴즈 통과! Unit ${unit.unit} 완료` : `Unit ${unit.unit} 완료`;
    showToast(added ? `${head}. 핵심 문장 ${added}개가 복습 퀴즈에 들어갔어요.` : `${head}!`);
    render();
  }
  function renderQuizPanel(lang, unit) {
    const esc = typeof escapeHtml === 'function' ? escapeHtml : (v => String(v));
    const phrases = (unit.corePhrases || []).slice(0, 3);
    const phrase = phrases[quiz.idx];
    const pickedSet = new Set(quiz.picked);
    const chip = (t, picked) => `<button data-qtok="${t.k}" onclick="${on(() => {
        if (picked) quiz.picked = quiz.picked.filter(k => k !== t.k); else quiz.picked.push(t.k);
        render();
      })}" class="px-2.5 py-1.5 rounded-xl text-sm font-black border-2 ${picked ? 'bg-[#0284C7] text-white border-[#0284C7]' : 'bg-white text-[#0C4A6E] border-[#BAE6FD]'}">${esc(t.w)}</button>`;
    const answerChips = quiz.picked.map(k => quiz.tokens.find(t => t.k === k)).filter(Boolean).map(t => chip(t, true)).join('');
    const poolChips = quiz.tokens.filter(t => !pickedSet.has(t.k)).map(t => chip(t, false)).join('');
    return `
      <div class="lp-curr-quiz bg-white border-2 border-[#0284C7] rounded-2xl p-3 space-y-2">
        <div class="flex items-center justify-between">
          <div class="text-[11px] font-black text-[#0284C7]">📝 확인 퀴즈 ${quiz.idx + 1} / ${phrases.length}</div>
          <button onclick="${on(() => { quiz = null; render(); })}" class="text-[11px] font-bold text-[#64748B]">그만두기</button>
        </div>
        <div class="text-sm font-black text-[#0C4A6E]">"${esc(phrase.ko)}"</div>
        ${phrase.note ? `<div class="text-[11px] text-[#64748B]">💡 ${esc(phrase.note)}</div>` : ''}
        <div class="text-[11px] text-[#475569]">단어를 순서대로 눌러 문장을 만드세요.</div>
        <div class="lp-curr-quiz-answer min-h-[44px] flex flex-wrap gap-1.5 p-2 rounded-xl bg-[#F0F9FF] border border-dashed border-[#7DD3FC]">${answerChips}</div>
        <div class="flex flex-wrap gap-1.5">${poolChips}</div>
        ${quiz.wrong ? `<div class="lp-curr-quiz-wrong text-xs font-bold text-[#DC2626] bg-[#FEF2F2] rounded-xl p-2">아쉬워요! 정답: <b>${esc(phrase.target)}</b> · 다시 맞혀 보세요.</div>` : ''}
        <div class="grid grid-cols-2 gap-2">
          <button onclick="${on(() => { quiz.picked = []; render(); })}" class="btn-3d btn-white py-2 rounded-xl text-xs font-black">↺ 초기화</button>
          <button onclick="${on(() => checkAnswer(lang, unit))}" class="lp-curr-quiz-check btn-3d btn-blue py-2 rounded-xl text-xs font-black" ${quiz.picked.length ? '' : 'disabled'}>확인</button>
        </div>
      </div>`;
  }

  // ── 🏠 홈 화면 '오늘의 정규 레슨' 배너 ─────────────────────────────────
  function renderHomeBanner() {
    const lang = typeof state !== 'undefined' ? state.activeLang : null;
    if (!SUPPORTED.includes(lang)) return '';
    if (!cache) { loadCurriculum(); return ''; }
    const list = getUnits(lang);
    if (!list.length) return '';
    const c = ensureCurriculumState();
    const unit = getActiveUnitSync(lang);
    const doneCount = list.filter(u => c[lang].completedIds.includes(u.id)).length;
    const pct = Math.round((doneCount / list.length) * 100);
    const esc = typeof escapeHtml === 'function' ? escapeHtml : (v => String(v));
    return `
      <button id="lp-home-lesson-banner" onclick="${on(openCourseFromHome)}" class="btn-3d w-full text-left bg-[#F0F9FF] border-2 border-[#BAE6FD] rounded-2xl p-3.5 shadow-[0_3px_0_#BAE6FD]">
        <div class="flex items-center justify-between gap-2">
          <div class="text-[11px] font-black text-[#0284C7]">📘 오늘의 정규 레슨 · Unit ${unit.unit}/${list.length}</div>
          <span class="text-[10px] font-black px-2 py-0.5 rounded-lg ${isGuardOn(lang) ? 'bg-[#0284C7] text-white' : 'bg-white text-[#0284C7] border border-[#BAE6FD]'}">🛡️ 보호 모드 ${isGuardOn(lang) ? 'ON' : 'OFF'}</span>
        </div>
        <div class="text-sm font-black text-[#0C4A6E] mt-1">${esc(unit.title)}</div>
        <div class="text-[11px] text-[#64748B]">${esc(unit.phaseTitle || '')}</div>
        <div class="mt-2 flex items-center gap-2">
          <div class="flex-1 h-2 rounded-full bg-white overflow-hidden border border-[#E0F2FE]"><div class="h-full bg-[#0284C7]" style="width:${pct}%"></div></div>
          <div class="text-[10px] font-black text-[#0369A1] shrink-0">${doneCount}/${list.length} 완료</div>
        </div>
      </button>`;
  }
  function openCourseFromHome() {
    if (typeof sound !== 'undefined') sound.playTap?.();
    state.activeTab = 'ai';
    ui.aiSubMode = 'academy';
    if (typeof saveState === 'function') saveState();
    render();
    setTimeout(() => {
      const el = document.getElementById('lp-course-card');
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); else window.scrollTo(0, 0);
    }, 30);
  }

  // 백업 파일에 코스 진도도 함께 저장
  const prevBuildBackupJson = window.buildBackupJson;
  if (typeof prevBuildBackupJson === 'function') {
    window.buildBackupJson = function buildBackupJsonWithCurriculum() {
      const obj = JSON.parse(prevBuildBackupJson());
      if (typeof state !== 'undefined' && state.curriculum) obj.curriculum = state.curriculum;
      return JSON.stringify(obj);
    };
  }

  window.LP_Curriculum = {
    loadCurriculum,
    getUnits,
    isGuardOn,
    courseLabel,
    ensureCurriculumState,
    getActiveUnit,
    getActiveUnitSync,
    getEnrolledPhrasesSync,
    buildGuardrailPrompt,
    buildGuardrailPromptSync,
    completeUnitAndEnrollFSRS,
    renderCourseCard,
    renderHomeBanner,
    findSeedCard
  };

  ensureCurriculumState();
  loadCurriculum();
})();
