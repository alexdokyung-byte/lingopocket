/**
 * ============================================================================
 * LingoPocket AI — 🕸️ 단어 그래프 연결 (1안: 통합 그래프)
 *
 * Gemini 초안(graph-linker.js)을 앱 구조에 맞춰 통합한 버전입니다.
 * - 데이터: scripts/build_seed_graph.py가 seed-{lang}.json 카드에 넣은 두 필드
 *     family : 같은 어족(파생어) 묶음 키  예) create·creation·creative
 *     colloc : 예문에서 가까이 함께 나온 내용어 카드 ID (최대 4개)
 *   시드는 기존 SeedDBManager가 IndexedDB에 캐시하므로 별도 저장소(seed-idb.js)는 쓰지 않습니다.
 * - 스마트 세션: 이미 복습 중인 단어와 이어지는 '연결 단어' 1개를 신규 카드 자리에 섞음
 *   (초급자 보호 모드가 켜져 있으면 넣지 않음)
 * - 단어장(시드 카드): '🕸️ 연결 단어' 줄에 어족·연어를 칩으로 보여 주고 ＋로 바로 복습에 추가
 *
 * index.html에서 curriculum-guardrail.js 다음 줄에 불러옵니다.
 * ============================================================================
 */
(function initLingoPocketGraph() {
  if (window.LP_GraphLinker) return;

  const indexCache = { en: null, it: null, de: null };

  function getSeed(lang) {
    return (typeof seedDB !== 'undefined' && seedDB.seeds) ? seedDB.seeds[lang] : null;
  }

  // 시드 객체가 바뀌면(새 buildId로 다시 받음) 인덱스를 새로 만듭니다
  function ensureGraphIndex(lang) {
    const seed = getSeed(lang);
    if (!seed || !Array.isArray(seed.cards)) return null;
    const cached = indexCache[lang];
    if (cached && cached.seed === seed) return cached;
    const byFamily = new Map();
    const collocBack = new Map(); // 역방향 연어 (B가 A를 가리키면 A에서도 B를 볼 수 있게)
    seed.cards.forEach(c => {
      if (!c || !c.id) return;
      if (c.family) {
        if (!byFamily.has(c.family)) byFamily.set(c.family, []);
        byFamily.get(c.family).push(c.id);
      }
      (Array.isArray(c.colloc) ? c.colloc : []).forEach(t => {
        if (!collocBack.has(t)) collocBack.set(t, new Set());
        collocBack.get(t).add(c.id);
      });
    });
    const idx = { seed, byFamily, collocBack, hasGraph: byFamily.size > 0 || collocBack.size > 0 };
    indexCache[lang] = idx;
    return idx;
  }

  function cardById(lang, id) {
    return (typeof seedDB !== 'undefined') ? seedDB.byId[lang]?.get(id) || null : null;
  }

  function getWordNetwork(lang, cardId) {
    const idx = ensureGraphIndex(lang);
    const card = cardById(lang, cardId);
    if (!idx || !card) return { family: [], colloc: [] };
    const family = card.family
      ? (idx.byFamily.get(card.family) || []).filter(id => id !== cardId).map(id => cardById(lang, id)).filter(Boolean)
      : [];
    const collocIds = new Set([...(Array.isArray(card.colloc) ? card.colloc : []), ...(idx.collocBack.get(cardId) || [])]);
    family.forEach(f => collocIds.delete(f.id));
    collocIds.delete(cardId);
    const colloc = [...collocIds].map(id => cardById(lang, id)).filter(Boolean).slice(0, 6);
    return { family, colloc };
  }

  function curriculumGuardOn(lang) {
    if (window.LP_Curriculum?.isGuardOn) return window.LP_Curriculum.isGuardOn(lang);
    return typeof state !== 'undefined' && !!state.curriculum?.enabledByLang?.[lang];
  }

  /**
   * 스마트 세션용 연결 카드 고르기.
   * 이미 복습 기록이 있는 같은 언어 시드 카드(앵커)에서 출발해, 아직 SRS에 없는 어족·연어 카드를 점수로 고릅니다.
   *   어족 +5 (앵커를 2번 이상 복습했으면) / +3, 연어 +3, 앵커와 같은 레벨 이하 +1
   * 반환: [{ card, anchor, reason }] (reason은 화면 배지에 그대로 씀)
   */
  function pickBridgeCards(lang, { count = 1, excludeIds = [] } = {}) {
    if (curriculumGuardOn(lang)) return [];
    const idx = ensureGraphIndex(lang);
    if (!idx || !idx.hasGraph || typeof state === 'undefined') return [];
    const srs = state.srs || {};
    const exclude = new Set(excludeIds);
    const levelRank = { A1: 1, A2: 2, B1: 3, B2: 4 };
    const scores = new Map();
    const note = (cand, anchor, pts, kind) => {
      if (!cand || srs[cand.id] || exclude.has(cand.id)) return;
      if (!(cand.examples?.short || cand.examples?.long || cand.koGloss)) return; // 학습 문장을 만들 수 없는 카드 제외
      const prev = scores.get(cand.id) || { card: cand, score: 0, anchor, kind };
      prev.score += pts + ((levelRank[cand.level] || 9) <= (levelRank[anchor.level] || 0) ? 1 : 0);
      if (pts >= (prev.best || 0)) { prev.best = pts; prev.anchor = anchor; prev.kind = kind; }
      scores.set(cand.id, prev);
    };
    Object.entries(srs).forEach(([id, rec]) => {
      if (!id.startsWith(`${lang}-`) || !rec) return;
      const anchor = cardById(lang, id);
      if (!anchor) return;
      const net = getWordNetwork(lang, id);
      const famPts = (rec.reps || 0) >= 2 ? 5 : 3;
      net.family.forEach(c => note(c, anchor, famPts, 'family'));
      net.colloc.forEach(c => note(c, anchor, 3, 'colloc'));
    });
    const ranked = [...scores.values()].sort((a, b) => b.score - a.score || (a.card.freqRank || 9999) - (b.card.freqRank || 9999));
    return ranked.slice(0, count).map(x => ({
      card: x.card,
      anchor: x.anchor,
      reason: x.kind === 'family' ? `🌉 '${x.anchor.lemma}'와 같은 어족` : `🌉 '${x.anchor.lemma}'와 함께 쓰는 말`
    }));
  }

  function enrollGraphNodeToSRS(lang, cardId) {
    const card = cardById(lang, cardId);
    if (!card || typeof encounterSeedWords !== 'function') return false;
    const added = encounterSeedWords(lang, [card]) > 0;
    if (typeof showToast === 'function') {
      showToast(added ? `'${card.lemma}'를 복습 목록에 추가했어요 (다음 스마트 세션에 나옵니다)` : `'${card.lemma}'는 이미 복습 중이에요`);
    }
    if (typeof render === 'function') render();
    return added;
  }

  const esc = (s) => (typeof escapeHtml === 'function' ? escapeHtml(String(s ?? '')) : String(s ?? ''));

  // 단어장 시드 카드 안에 넣는 '🕸️ 연결 단어' 줄 (앱의 밝은 카드 스타일·on() 핸들러 사용)
  function renderNetworkSectionHtml(lang, card) {
    if (!card || typeof on !== 'function') return '';
    const { family, colloc } = getWordNetwork(lang, card.id);
    if (!family.length && !colloc.length) return '';
    const srs = (typeof state !== 'undefined' && state.srs) || {};
    const chip = (c) => {
      const inSrs = !!srs[c.id];
      const gloss = c.koGloss ? ` · ${esc(String(c.koGloss).split(/[,;]/)[0])}` : '';
      return `<button ${inSrs ? 'disabled' : `onclick="${on(() => enrollGraphNodeToSRS(lang, c.id))}"`}
        class="px-1.5 py-0.5 rounded-md border text-[10px] font-bold ${inSrs ? 'bg-[#ECFDF5] border-[#A7F3D0] text-[#047857]' : 'bg-white border-[#C7D2FE] text-[#4338CA]'}"
        title="${inSrs ? '이미 복습 중' : '눌러서 복습 목록에 추가'}">${inSrs ? '✓' : '＋'} ${esc(c.lemma)}${gloss}</button>`;
    };
    return `
      <div class="space-y-1 text-[10px] font-bold text-[#475569]" data-graph-network="${esc(card.id)}">
        ${family.length ? `<div class="flex items-center gap-1 flex-wrap"><span class="text-[#94A3B8]">🌳 같은 어족:</span>${family.map(chip).join('')}</div>` : ''}
        ${colloc.length ? `<div class="flex items-center gap-1 flex-wrap"><span class="text-[#94A3B8]">🤝 함께 쓰는 말:</span>${colloc.map(chip).join('')}</div>` : ''}
      </div>`;
  }

  window.LP_GraphLinker = {
    ensureGraphIndex,
    getWordNetwork,
    pickBridgeCards,
    enrollGraphNodeToSRS,
    renderNetworkSectionHtml
  };
})();
