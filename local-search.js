/**
 * ============================================================================
 * LingoPocket AI — 🔍 로컬 통합 검색 (PR #16)
 *
 * 네트워크 없이 기기에 있는 데이터만으로 찾습니다.
 * - 📚 사전: seedDB에 올라온 기본 시드 + B2 팩 (트랙과 무관하게 전체)
 * - 📘 코스·강의: curriculum.json 핵심 문장 + 내가 만든 🎓 문장 조립 강의(state.academy.lessons)
 *   (PR #18의 offline-lessons.json은 LP_LocalSearch.addCourseProvider()로 붙임)
 * - 📒 단어장: 내 단어장(state.customPhrases) + 앱 기본 문장
 *
 * 화면은 따로 만들지 않고 단어장 탭의 기존 검색창(#vocab-search)을 씁니다.
 * 필터가 '전체'일 때 검색어를 넣으면 위 3섹션으로 보여 주고, '📚 시드 사전' 필터에서는
 * 사전 결과만 같은 순위로 보여 줍니다.
 *
 * 정규화: 악센트·움라우트 무시(NFD), ß→ss, 소문자. 예) citta→città, munchen→München, strasse→Straße
 * 순위(라틴 문자): seedDB.lookupToken() 원형(활용형·축약형·불규칙) → 표제어 일치 → 표제어 앞부분
 *                  → 영어 뜻 일치 → 표제어 부분 → 예문 포함, 같은 점수는 빈도순
 * 순위(한글): 한국어 뜻 조각 일치 → 앞부분 → 부분 포함 → 예문 번역 포함
 * index.html에서 graph-linker.js 다음 줄에 불러옵니다.
 * ============================================================================
 */
(function initLingoPocketLocalSearch() {
  if (window.LP_LocalSearch) return;
  if (typeof state === 'undefined' || typeof ui === 'undefined' || typeof seedDB === 'undefined') {
    console.warn('[local-search] 앱 본체를 찾지 못해 검색 고도화를 건너뜁니다.');
    return;
  }

  const MAX_DICT = 40;
  const MAX_OTHER = 30;
  const HANGUL = /[가-힣ㄱ-ㅎㅏ-ㅣ]/;

  function norm(v) {
    return String(v ?? '')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/ß/g, 'ss')
      .replace(/[’‘`´]/g, "'")
      .replace(/\s+/g, ' ')
      .trim();
  }

  // ── 사전 색인: 시드가 바뀔 때(기본 시드 교체·B2 팩 합침)만 다시 만듦 ──────
  const indexCache = {};
  function getIndex(lang) {
    const cards = seedDB.seeds?.[lang]?.cards || [];
    const hit = indexCache[lang];
    if (hit && hit.src === cards) return hit;
    const entries = cards.map(card => ({
      card,
      l: norm(card.lemma),
      en: (Array.isArray(card.enGloss) ? card.enGloss : []).map(g => norm(g).replace(/^to /, '')),
      ex: norm(card.examples?.short?.text),
      exKo: String(card.examples?.short?.ko || '')
    }));
    indexCache[lang] = { src: cards, entries };
    return indexCache[lang];
  }

  function koGlossOf(card) {
    const enr = typeof seedDB.getEnrichment === 'function' ? seedDB.getEnrichment(card.id) : null;
    return String(enr?.koGloss || card.koGloss || '');
  }

  function searchDict(query, lang = state.activeLang, limit = MAX_DICT) {
    const raw = String(query || '').trim();
    const nq = norm(raw);
    if (!nq) return [];
    const best = new Map();
    const bump = (card, score) => {
      if (!card || !card.id) return;
      const prev = best.get(card.id);
      if (!prev || prev.score < score) best.set(card.id, { card, score });
    };
    const { entries } = getIndex(lang);

    if (HANGUL.test(raw)) {
      const q = raw.replace(/\s+/g, ' ');
      for (const e of entries) {
        const ko = koGlossOf(e.card);
        if (ko) {
          const parts = ko.split(/[,;/·]/).map(x => x.trim()).filter(Boolean);
          if (parts.some(x => x === q)) { bump(e.card, 900); continue; }
          if (parts.some(x => x.startsWith(q))) { bump(e.card, 700); continue; }
          if (ko.includes(q)) { bump(e.card, 500); continue; }
        }
        if (e.exKo && e.exKo.includes(q)) bump(e.card, 150);
      }
    } else {
      // 활용형·축약형·불규칙 원형 (went→go, divertiti→divertire, ich weiß→wissen, die Würde→Würde)
      const tokens = raw.split(/\s+/).slice(0, 4);
      tokens.forEach((t, i) => {
        try { bump(seedDB.lookupToken(lang, t), 1000 - i); } catch (e) {}
      });
      const wordRe = /[^a-z0-9']+/;
      for (const e of entries) {
        if (e.l === nq) { bump(e.card, 900); continue; }
        if (e.l.startsWith(nq)) { bump(e.card, 700 - Math.min(e.l.length - nq.length, 60)); continue; }
        if (e.en.some(g => g === nq)) { bump(e.card, 560); continue; }
        if (nq.length >= 2 && e.en.some(g => g.split(wordRe).includes(nq))) { bump(e.card, 450); continue; }
        if (nq.length >= 3 && e.l.includes(nq)) { bump(e.card, 350); continue; }
        if (nq.length >= 3 && e.ex.includes(nq)) bump(e.card, 150);
      }
    }
    return [...best.values()]
      .sort((a, b) => b.score - a.score || (a.card.freqRank || 99999) - (b.card.freqRank || 99999))
      .slice(0, limit)
      .map(x => x.card);
  }

  // ── 📘 코스·강의 ──────────────────────────────────────────────────────────
  const courseProviders = [];
  // PR #18 offline-lessons.json 등 추가 출처: fn(query, lang, norm) → [{ kind: 'phrase', phrase } | { kind: 'lesson', lesson }]
  function addCourseProvider(fn) { if (typeof fn === 'function') courseProviders.push(fn); }

  function matchText(nq, rawQ, ...fields) {
    return fields.some(f => {
      if (!f) return false;
      return HANGUL.test(rawQ) ? String(f).includes(rawQ.trim()) : norm(f).includes(nq);
    });
  }

  function searchCourse(query, lang = state.activeLang) {
    const raw = String(query || '').trim();
    const nq = norm(raw);
    if (!nq) return [];
    const out = [];
    const units = window.LP_Curriculum?.getUnits?.(lang) || [];
    for (const unit of units) {
      for (const p of unit.corePhrases || []) {
        if (!p?.id || !p.target) continue;
        if (matchText(nq, raw, p.target, p.ko, p.note) || matchText(nq, raw, unit.title)) {
          out.push({
            kind: 'phrase',
            phrase: { id: p.id, lang, target: p.target, ko: p.ko || '', pron: '', tip: p.note || '', tag: 'curriculum', unitTitle: `📘 Unit ${unit.unit} · ${unit.title}` }
          });
        }
      }
    }
    const lessons = (state.academy?.lessons || []).filter(l => l && l.lang === lang);
    for (const l of lessons) {
      const exp = (l.expansions || []).flatMap(x => [x.sentence, x.korean]);
      const blocks = (l.blocks || []).map(b => b.token);
      if (matchText(nq, raw, l.coreSentence, l.topic, l.naturalKorean, ...exp, ...blocks)) out.push({ kind: 'lesson', lesson: l });
    }
    courseProviders.forEach(fn => {
      try { (fn(raw, lang, norm) || []).forEach(x => x && out.push(x)); } catch (e) {}
    });
    return out.slice(0, MAX_OTHER);
  }

  // ── 📒 단어장 ────────────────────────────────────────────────────────────
  function searchMine(query, lang = state.activeLang) {
    const raw = String(query || '').trim();
    const nq = norm(raw);
    if (!nq) return [];
    const custom = (state.customPhrases || []).filter(p => p.lang === lang)
      .map(p => (typeof decorateCustom === 'function' ? decorateCustom(p) : { ...p, isCustom: true }));
    let builtin = [];
    try { builtin = typeof getBuiltinPhrases === 'function' ? getBuiltinPhrases(lang) : []; } catch (e) {}
    const scored = [];
    [...custom, ...builtin].forEach((p, i) => {
      if (!p?.target) return;
      const t = norm(p.target);
      let score = 0;
      if (HANGUL.test(raw)) {
        if (String(p.ko || '').includes(raw)) score = String(p.ko).startsWith(raw) ? 3 : 2;
        else if (String(p.tip || '').includes(raw)) score = 1;
      } else if (t.startsWith(nq)) score = 3;
      else if (t.includes(nq)) score = 2;
      else if (norm(p.pron).includes(nq) || norm(p.tip).includes(nq)) score = 1;
      if (score) scored.push({ p, score: score + (p.isCustom ? 0.5 : 0), i });
    });
    return scored.sort((a, b) => b.score - a.score || a.i - b.i).slice(0, MAX_OTHER).map(x => x.p);
  }

  // ── 결과 묶음 (짧은 시간 안 같은 검색어는 다시 계산하지 않음) ─────────────
  let memo = null;
  function searchAll(query, lang = state.activeLang) {
    const key = `${lang}|${query}|${seedDB.getCardCount(lang)}|${(state.customPhrases || []).length}|${(state.academy?.lessons || []).length}`;
    if (memo && memo.key === key && Date.now() - memo.at < 1500) return memo.res;
    const dictCards = searchDict(query, lang);
    const dict = dictCards.map(c => (typeof seedCardToPhrase === 'function' ? seedCardToPhrase(c, lang, false) : null)).filter(Boolean);
    const res = { dictCards, dict, course: searchCourse(query, lang), mine: searchMine(query, lang) };
    memo = { key, at: Date.now(), res };
    return res;
  }

  function isUnified() {
    return ui.vocabFilter === 'all' && !!String(ui.vocabSearch || '').trim();
  }

  // 플래시카드·퀴즈 버튼이 쓰는 평평한 목록
  function flatPhrases(query, lang = state.activeLang) {
    const r = searchAll(query, lang);
    return [...r.dict, ...r.course.filter(x => x.kind === 'phrase').map(x => x.phrase), ...r.mine];
  }

  function countText(query, lang = state.activeLang) {
    const r = searchAll(query, lang);
    return `검색 결과 · 사전 ${r.dict.length} · 코스·강의 ${r.course.length} · 단어장 ${r.mine.length}`;
  }

  const esc = v => (typeof escapeHtml === 'function' ? escapeHtml(String(v ?? '')) : String(v ?? ''));

  // 검색창 값 바꾸고 목록만 다시 그림 (꼬리물기 칩)
  function setQuery(q) {
    ui.vocabSearch = q;
    ui.vocabLimit = 50;
    const input = document.getElementById('vocab-search');
    if (input) input.value = q;
    if (typeof onVocabSearchInput === 'function') onVocabSearchInput({ target: { value: q }, isComposing: false });
    if (typeof sound !== 'undefined') sound.playTap?.();
  }

  function openLesson(id) {
    if (typeof sound !== 'undefined') sound.playTap?.();
    state.activeTab = 'ai';
    ui.aiSubMode = 'academy';
    if (ui.academy) { ui.academy.lessonId = id; ui.academy.drillIdx = 0; ui.academy.showAnswer = {}; }
    if (typeof saveState === 'function') saveState();
    render();
    window.scrollTo(0, 0);
  }

  function section(title, count, body) {
    return `
      <div class="space-y-2" data-search-section>
        <div class="text-xs font-black text-[#475569] px-1">${title} <span class="text-[#94A3B8]">${count}</span></div>
        ${body}
      </div>`;
  }

  function renderFollowChips(lang, card) {
    if (!card || !window.LP_GraphLinker?.getWordNetwork) return '';
    let net = null;
    try { net = window.LP_GraphLinker.getWordNetwork(lang, card.id); } catch (e) { return ''; }
    const words = [...(net?.family || []), ...(net?.colloc || [])].slice(0, 6);
    if (!words.length) return '';
    return `
      <div class="flex items-center gap-1 flex-wrap text-[10px] font-bold text-[#475569] px-1">
        <span class="text-[#94A3B8]">🔎 '${esc(card.lemma)}'에서 이어서 찾기:</span>
        ${words.map(w => `<button onclick="${on(() => setQuery(w.lemma))}" class="px-1.5 py-0.5 rounded-md border bg-white border-[#BAE6FD] text-[#0369A1]">${esc(w.lemma)}</button>`).join('')}
      </div>`;
  }

  function renderLessonItem(l) {
    const lang = typeof getLangData === 'function' ? getLangData(l.lang) : { flag: '' };
    return `
      <button onclick="${on(() => openLesson(l.id))}" class="w-full text-left bg-white border-2 border-[#E9D5FF] rounded-2xl p-3 space-y-0.5">
        <div class="text-[10px] font-extrabold text-[#7E22CE]">${lang.flag || ''} 🎓 내 강의${l.pinned ? ' · 📌 보관' : ''}</div>
        <div class="text-sm font-black text-[#3C3C3C]">${esc(l.coreSentence)}</div>
        <div class="text-[11px] font-bold text-[#64748B]">${esc(l.naturalKorean || l.topic)} · 열어서 복습 →</div>
      </button>`;
  }

  function renderSections(query, lang = state.activeLang) {
    const r = searchAll(query, lang);
    if (!r.dict.length && !r.course.length && !r.mine.length) {
      const noSeed = !seedDB.getCardCount(lang);
      return `<div class="text-center py-10 bg-[#FAFAFA] border-2 border-dashed border-[#E5E5E5] rounded-3xl text-xs font-bold text-[#94A3B8]">검색 결과가 없습니다.${noSeed ? '<br>단어 데이터가 아직 이 기기에 없어요. 인터넷이 될 때 ✈️ 오프라인 학습 준비를 눌러 주세요.' : ''}</div>`;
    }
    const render = typeof renderVocabListItems === 'function' ? renderVocabListItems : () => '';
    const parts = [];
    if (r.dict.length) {
      parts.push(section('📚 사전', r.dict.length, `${renderFollowChips(lang, r.dictCards[0])}${render(r.dict)}`));
    }
    if (r.course.length) {
      const phrases = r.course.filter(x => x.kind === 'phrase').map(x => x.phrase);
      const lessons = r.course.filter(x => x.kind === 'lesson').map(x => x.lesson);
      parts.push(section('📘 코스·강의', r.course.length, `${lessons.map(renderLessonItem).join('')}${phrases.length ? render(phrases) : ''}`));
    }
    if (r.mine.length) parts.push(section('📒 단어장', r.mine.length, render(r.mine)));
    return `<div class="space-y-4">${parts.join('')}</div>`;
  }

  // 홈·상단 🔍: 단어장 탭으로 가서 검색창에 바로 포커스 (사용자 터치 안에서 포커스해야 iOS 키보드가 뜸)
  function focusSearch() {
    if (typeof sound !== 'undefined') sound.playTap?.();
    ui.vocabFilter = 'all';
    ui.vocabFlashcardMode = false;
    if (typeof window.switchTab === 'function') window.switchTab('vocab');
    else { state.activeTab = 'vocab'; render(); }
    const el = document.getElementById('vocab-search');
    if (el) {
      try { el.focus({ preventScroll: true }); } catch (e) { el.focus(); }
      el.scrollIntoView({ block: 'center' });
    }
  }

  window.LP_LocalSearch = {
    norm,
    searchDict,
    searchCourse,
    searchMine,
    searchAll,
    flatPhrases,
    countText,
    renderSections,
    isUnified,
    focusSearch,
    setQuery,
    addCourseProvider
  };
})();
