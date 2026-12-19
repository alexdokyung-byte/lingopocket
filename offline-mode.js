/**
 * ============================================================================
 * LingoPocket AI — ✈️ 오프라인 학습 준비 & 자동 오프라인 전환 (PR #16)
 *
 * - ✈️ 오프라인 학습 준비(prepareOfflinePack): 인터넷이 될 때 한 번 눌러 두면
 *   curriculum.json(서비스 워커 캐시) + 지금 언어의 기본 시드 + B2 팩(트랙과 무관, SeedDBManager IndexedDB)을
 *   받아 두고 navigator.storage.persist()로 저장 공간 보존을 요청합니다.
 * - 오프라인 감지: navigator.onLine === false 이면 오프라인 모드.
 *   추가로 다른 주소(AI·무료 웹 음성 등)로 보낸 요청이 최근 90초 안에 네트워크 오류로 실패하고
 *   그 뒤 성공이 없으면 '연결 불안정'으로 보고 발음만 기기 음성으로 바꿉니다
 *   (기내 와이파이 로그인 전처럼 onLine은 true인데 인터넷이 안 되는 경우).
 * - 발음: 오프라인·불안정이면 무료 웹·AI 음성을 건너뛰고 바로 기기 내장 음성(speechSynthesis).
 * - AI 기능: 오프라인이면 callAI가 요청을 보내지 않고 안내 문구로 실패 → 각 화면의 기존 오류 토스트에 그대로 표시.
 *
 * index.html에서 local-search.js 다음 줄에 불러옵니다.
 * ============================================================================
 */
(function initLingoPocketOffline() {
  if (window.LP_Offline) return;
  if (typeof state === 'undefined' || typeof ui === 'undefined' || typeof render !== 'function') {
    console.warn('[offline] 앱 본체를 찾지 못해 오프라인 모드를 건너뜁니다.');
    return;
  }

  const UNSTABLE_MS = 90 * 1000;
  const OFFLINE_MSG = '오프라인에서는 정규 코스·저장된 강의·로컬 검색·FSRS 복습을 이용할 수 있어요. AI 기능은 인터넷이 연결되면 다시 쓸 수 있어요.';
  let lastFailAt = 0;
  let lastOkAt = 0;
  let busy = false;
  let progress = '';

  function isOffline() {
    return typeof navigator !== 'undefined' && navigator.onLine === false;
  }
  function isUnstable() {
    return !isOffline() && lastFailAt > lastOkAt && Date.now() - lastFailAt < UNSTABLE_MS;
  }
  function useDeviceVoice() {
    return isOffline() || isUnstable();
  }

  // ── 네트워크 실패 기록 (다른 주소로 가는 요청만: 같은 주소는 서비스 워커가 저장본으로 답해 성공처럼 보임) ──
  if (typeof window.fetch === 'function') {
    const origFetch = window.fetch.bind(window);
    window.fetch = async function lpOfflineAwareFetch(input, init) {
      let cross = false;
      try {
        const url = typeof input === 'string' ? input : (input && input.url) || String(input);
        cross = new URL(url, location.href).origin !== location.origin;
      } catch (e) {}
      try {
        const res = await origFetch(input, init);
        if (cross) lastOkAt = Date.now();
        return res;
      } catch (err) {
        // 시간 초과로 직접 끊은 요청(AbortError)은 느린 응답일 수도 있어 세지 않음
        if (cross && err?.name !== 'AbortError') lastFailAt = Date.now();
        throw err;
      }
    };
  }

  window.addEventListener('offline', () => {
    if (typeof showToast === 'function') showToast('✈️ 오프라인 모드예요. 코스·저장된 강의·검색·복습은 그대로 쓸 수 있어요.');
    else render();
  });
  window.addEventListener('online', () => {
    lastFailAt = 0;
    if (typeof showToast === 'function') showToast('🌐 인터넷에 다시 연결됐어요.');
    else render();
  });

  // ── AI 요청: 오프라인이면 보내지 않고 안내 ───────────────────────────────
  const prevCallAI = window.callAI;
  if (typeof prevCallAI === 'function') {
    window.callAI = function callAIOfflineAware() {
      if (isOffline()) {
        const err = new Error(OFFLINE_MSG);
        err.code = 'OFFLINE';
        return Promise.reject(err);
      }
      return prevCallAI.apply(this, arguments);
    };
  }

  // ── 발음: 오프라인·불안정이면 바로 기기 음성 ─────────────────────────────
  // adaptive-it.js의 sound.speak 연결(무료 웹 → AI → 기기)은 시작할 때 state.ttsMode를 한 번 읽으므로,
  // 그 순간만 'device'로 보고 끝나면 사용자의 설정을 그대로 되돌림 (저장하지 않음)
  if (typeof sound !== 'undefined' && typeof sound.speak === 'function') {
    const prevSpeak = sound.speak.bind(sound);
    sound.speak = function speakOfflineAware(text, locale, rate = 1.0) {
      if (useDeviceVoice() && state.ttsMode !== 'device') {
        const saved = state.ttsMode;
        state.ttsMode = 'device';
        try { return prevSpeak(text, locale, rate); } finally { state.ttsMode = saved; }
      }
      return prevSpeak(text, locale, rate);
    };
  }

  // ── ✈️ 오프라인 학습 준비 ────────────────────────────────────────────────
  function langName(lang) {
    try { return getLangData(lang).name; } catch (e) { return lang; }
  }

  async function prepareOfflinePack(lang = state.activeLang) {
    if (busy) return;
    if (isOffline()) {
      if (typeof showToast === 'function') showToast('인터넷이 연결된 상태에서 준비해 주세요.', 'error');
      return;
    }
    if (typeof sound !== 'undefined') sound.playTap?.();
    busy = true;
    const step = (msg) => { progress = msg; render(); };
    try {
      step('📘 정규 코스 받는 중…');
      try {
        if (typeof fetchDataFile === 'function') { const r = await fetchDataFile('curriculum.json'); if (r?.ok) await r.text(); }
        await window.LP_Curriculum?.loadCurriculum?.();
      } catch (e) {}

      step(`📚 ${langName(lang)} 단어 받는 중…`);
      if (!seedDB.getCardCount(lang)) await seedDB.fetchSeedFromServer(lang, { silent: true });
      if (!seedDB.getCardCount(lang)) throw new Error('단어 데이터를 받지 못했어요');

      step('📚 B2 확장 단어 받는 중…');
      let b2 = null;
      try { b2 = await seedDB.ensureExtraSeed(lang, { force: true }); } catch (e) {}

      let persisted = false;
      try { persisted = !!(await navigator.storage?.persist?.()); } catch (e) {}

      const units = window.LP_Curriculum?.getUnits?.(lang)?.length || 0;
      const lessons = (state.academy?.lessons || []).filter(l => l.lang === lang).length;
      if (!state.offlinePrep || typeof state.offlinePrep !== 'object') state.offlinePrep = {};
      state.offlinePrep[lang] = {
        at: Date.now(),
        cards: seedDB.getCardCount(lang),
        b2: !!(b2 || seedDB.extraSeeds?.[lang]),
        units,
        lessons,
        persisted
      };
      if (typeof saveState === 'function') saveState();
      if (typeof sound !== 'undefined') sound.playCorrect?.();
      if (typeof showToast === 'function') showToast(`✈️ 오프라인 준비 완료 · ${langName(lang)} ${state.offlinePrep[lang].cards.toLocaleString()}단어`);
    } catch (err) {
      if (typeof showToast === 'function') showToast(`오프라인 준비를 끝내지 못했어요: ${err?.message || err}`, 'error');
    } finally {
      busy = false;
      progress = '';
      render();
    }
  }

  function formatWhen(ts) {
    const d = new Date(ts);
    const pad = n => String(n).padStart(2, '0');
    return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function prepSummary(lang = state.activeLang) {
    const p = state.offlinePrep?.[lang];
    if (!p) return '';
    const lessons = (state.academy?.lessons || []).filter(l => l.lang === lang).length;
    const bits = [`${langName(lang)} ${Number(p.cards || 0).toLocaleString()}단어`];
    if (p.units) bits.push(`코스 ${p.units}유닛`);
    bits.push(`저장된 강의 ${lessons}개`);
    return `✅ ${formatWhen(p.at)} 준비 · ${bits.join(' · ')}`;
  }

  // ── 화면 조각 ────────────────────────────────────────────────────────────
  function renderStatusBar() {
    if (!isOffline()) return '';
    return `
      <div class="mb-2 flex items-center gap-1.5 bg-[#F0F9FF] border border-[#BAE6FD] rounded-xl px-2.5 py-1 text-[10px] font-black text-[#0369A1]" role="status">
        <span>✈️ 오프라인 모드</span><span class="font-bold text-[#64748B] truncate">코스·저장된 강의·검색·복습 가능</span>
      </div>`;
  }

  function renderHomeTools() {
    const lang = state.activeLang;
    const summary = prepSummary(lang);
    const searchBtn = window.LP_LocalSearch ? `
      <button onclick="${on(() => window.LP_LocalSearch.focusSearch())}" class="btn-3d text-left bg-white border-2 border-[#E5E5E5] rounded-2xl p-3 shadow-[0_3px_0_#E5E5E5]">
        <div class="text-xs font-black text-[#3C3C3C]">🔍 단어·뜻 통합 검색</div>
        <div class="text-[10px] font-bold text-[#64748B] mt-0.5">활용형·악센트 없이도, 인터넷 없이도</div>
      </button>` : '';
    return `
      <div class="space-y-1.5">
        <div class="grid ${searchBtn ? 'grid-cols-2' : 'grid-cols-1'} gap-2">
          ${searchBtn}
          <button onclick="${on(() => prepareOfflinePack(lang))}" ${busy ? 'disabled' : ''} class="btn-3d text-left bg-white border-2 border-[#BAE6FD] rounded-2xl p-3 shadow-[0_3px_0_#BAE6FD]">
            <div class="text-xs font-black text-[#0369A1]">${busy ? '⏳ 준비 중…' : '✈️ 오프라인 학습 준비'}</div>
            <div class="text-[10px] font-bold text-[#64748B] mt-0.5">${busy ? esc(progress) : (summary ? '다시 누르면 최신으로 갱신' : '비행기·기차 타기 전에 한 번')}</div>
          </button>
        </div>
        ${summary && !busy ? `<div class="text-[10px] font-bold text-[#047857] px-1">${esc(summary)}</div>` : ''}
      </div>`;
  }

  const esc = v => (typeof escapeHtml === 'function' ? escapeHtml(String(v ?? '')) : String(v ?? ''));

  window.LP_Offline = {
    isOffline,
    isUnstable,
    useDeviceVoice,
    prepareOfflinePack,
    prepSummary,
    renderStatusBar,
    renderHomeTools,
    OFFLINE_MSG
  };
})();
