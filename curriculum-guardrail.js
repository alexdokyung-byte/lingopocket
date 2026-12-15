/**
 * ============================================================================
 * LingoPocket AI — 📘 입문 정규 코스 (curriculum.json) + 초급자 보호 모드 (Grammar Guardrail)
 *
 * Gemini 2단계 보완 요청서를 앱 구조에 맞춰 통합한 버전입니다.
 * - 데이터: curriculum.json (이탈리아어·독일어 각 10유닛, 유닛마다 핵심 문장 3개)
 *           앱의 fetchDataFile()로 불러오므로 ./data/ 폴더와 폴더 없는 배포 모두 동작
 * - 학습: AI 튜터 › 🎓 문장 조립 화면 맨 위 "📘 입문 코스" 카드
 *         유닛을 끝내면 핵심 문장이 FSRS 복습(state.srs)에 바로 들어가고 스마트 세션에 출제됨
 *         (개인 단어장 state.customPhrases에는 섞지 않음)
 * - 보호 모드: 켜면 🎓 강의 만들기·✍️ 롤플레이 만들기 AI 지시문에 현재 유닛의
 *              단어 수·허용/금지 문법 제한이 붙음. 기본값은 꺼짐 (기존 사용자 동작 유지)
 * - 영어(en)는 코스가 없어 아무것도 바뀌지 않음
 *
 * index.html에서 academy-tutor.js 다음 줄에 불러옵니다.
 * ============================================================================
 */
(function initLingoPocketCurriculum() {
  if (window.LP_Curriculum) return;

  const SUPPORTED = ['it', 'de'];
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
        cache = { version: data?.version || 1, it: Array.isArray(data?.it) ? data.it : [], de: Array.isArray(data?.de) ? data.de : [] };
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
    if (typeof c.enabled !== 'boolean') c.enabled = false;
    SUPPORTED.forEach(l => {
      if (!c[l] || typeof c[l] !== 'object') c[l] = {};
      if (!Number.isInteger(c[l].currentUnit) || c[l].currentUnit < 1) c[l].currentUnit = 1;
      if (!Array.isArray(c[l].completedIds)) c[l].completedIds = [];
    });
    state.curriculum = c;
    return c;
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
          unitTitle: `📘 입문 Unit ${unit.unit}`,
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
    const c = ensureCurriculumState();
    if (!c || !c.enabled) return '';
    const unit = getActiveUnitSync(lang);
    if (!unit) return '';
    return [
      '',
      '',
      `[학습자 수준 보호 규칙 — 입문 Unit ${unit.unit}: ${unit.title}]`,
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

  // ── 📘 입문 코스 카드 (🎓 문장 조립 화면 맨 위) ───────────────────────────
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
      return `<button onclick="${on(() => { ensureCurriculumState()[lang].currentUnit = u.unit; saveState(); render(); })}" class="w-7 h-7 rounded-lg text-[11px] font-black ${isCur ? 'bg-[#0284C7] text-white' : isDone ? 'bg-[#DCFCE7] text-[#16A34A]' : 'bg-white text-[#64748B] border border-[#E2E8F0]'}">${u.unit}</button>`;
    }).join('');

    return `
      <div class="bg-[#F0F9FF] border-2 border-[#BAE6FD] rounded-2xl p-3.5 space-y-2.5">
        <div class="flex items-center justify-between gap-2">
          <div class="min-w-0">
            <div class="text-[11px] font-black text-[#0284C7]">📘 입문 코스 · ${esc(unit.phaseTitle || '')} ${allDone ? '· 🎉 전체 완료' : ''}</div>
            <div class="text-sm font-black text-[#0C4A6E]">Unit ${unit.unit}. ${esc(unit.title)}</div>
          </div>
          <button onclick="${on(() => { const cc = ensureCurriculumState(); cc.enabled = !cc.enabled; saveState(); showToast(cc.enabled ? '초급자 보호 모드 켬: AI가 현재 유닛 수준으로만 문장을 만듭니다.' : '초급자 보호 모드 끔'); render(); })}"
            class="text-[10px] font-black px-2 py-1 rounded-lg shrink-0 ${c.enabled ? 'bg-[#0284C7] text-white' : 'bg-white text-[#0284C7] border border-[#BAE6FD]'}">🛡️ 보호 모드 ${c.enabled ? 'ON' : 'OFF'}</button>
        </div>
        <div class="flex flex-wrap gap-1">${unitButtons}</div>
        <div class="text-[11px] text-[#475569]"><b>배울 문법</b>: ${esc((unit.allowedGrammar || []).join(' · '))}</div>
        <div class="flex flex-wrap gap-1">${lemmaChips}</div>
        <div class="space-y-1.5">${phrases}</div>
        <button onclick="${on(() => {
          const added = completeUnitAndEnrollFSRS(lang, unit.id);
          if (typeof sound !== 'undefined') sound.playCorrect();
          showToast(added ? `Unit ${unit.unit} 완료! 핵심 문장 ${added}개가 복습 퀴즈에 들어갔어요.` : `Unit ${unit.unit} 완료!`);
          render();
        })}" class="btn-3d ${unitDone ? 'btn-white' : 'btn-blue'} w-full py-2.5 rounded-xl text-sm font-black">${unitDone ? '✅ 완료한 유닛 · 다시 완료 처리' : '✅ 이 유닛 완료 → 복습에 넣기'}</button>
      </div>`;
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
    ensureCurriculumState,
    getActiveUnit,
    getActiveUnitSync,
    getEnrolledPhrasesSync,
    buildGuardrailPrompt,
    buildGuardrailPromptSync,
    completeUnitAndEnrollFSRS,
    renderCourseCard,
    findSeedCard
  };

  ensureCurriculumState();
  loadCurriculum();
})();
