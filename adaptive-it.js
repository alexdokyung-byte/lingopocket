/**
 * ============================================================================
 * LingoPocket AI — 이탈리아어 적응형 학습·스캐폴딩·실전 말하기 확장 모듈
 * - 기존 index.html의 state / ui / seedDB / sound / voiceRec / callAI를 그대로 확장
 * - 영어(en)·독일어(de) 기존 동작은 유지하면서 이탈리아어(it) 적응형 엔진 + 3개국어 말하기 훈련 강화
 * ============================================================================
 */
(function initLingoPocketAdaptiveEngine() {
  if (window.__LP_ADAPTIVE_LOADED__) return;
  window.__LP_ADAPTIVE_LOADED__ = true;

  // ==========================================================================
  // 1. 이탈리아어 7단계 문법 의존성 그래프 & 상태 초기화
  // ==========================================================================
  const IT_GRAMMAR_GRAPH = {
    IT_ART_GENDER:    { prereqs: [], threshold: 0.75, stage: 1, label: '관사·성수 일치', icon: '🏷️', desc: 'il/lo/la/un/una + 명사·형용사 어미 일치' },
    IT_PRESENT:       { prereqs: ['IT_ART_GENDER'], threshold: 0.75, stage: 2, label: '현재형·정중요청', icon: '☕', desc: '핵심 동사 현재형 + Vorrei/Scusi/Può' },
    IT_PREP_CONTRACT: { prereqs: ['IT_ART_GENDER'], threshold: 0.75, stage: 2, label: '전치사 축약', icon: '🧭', desc: 'al/alla/del/nella/sul/dal 장소·소유 결합' },
    IT_PASSATO:       { prereqs: ['IT_PRESENT'], threshold: 0.80, stage: 3, label: '근과거(avere/essere)', icon: '⏪', desc: '완료된 과거 사건 + 이동·재귀동사 essere 일치' },
    IT_IMPERFETTO:    { prereqs: ['IT_PASSATO'], threshold: 0.80, stage: 3, label: '반과거(배경·습관)', icon: '🎞️', desc: 'ero/avevo/andavo 과거 상태·습관 묘사' },
    IT_CLITICS:       { prereqs: ['IT_PREP_CONTRACT', 'IT_PASSATO'], threshold: 0.80, stage: 4, label: '목적격·장소 대명사', icon: '🔗', desc: 'lo/la/gli/ci/ne 문장 축약 구사' },
    IT_COMPLEX:       { prereqs: ['IT_IMPERFETTO', 'IT_CLITICS'], threshold: 0.85, stage: 5, label: '조건법·접속법 복문', icon: '🧠', desc: '가정·불확실성·복합 대명사(glielo, me ne)' }
  };

  const DEFAULT_IT_MASTERY = {
    IT_ART_GENDER: 0.25,
    IT_PRESENT: 0.20,
    IT_PREP_CONTRACT: 0.0,
    IT_PASSATO: 0.0,
    IT_IMPERFETTO: 0.0,
    IT_CLITICS: 0.0,
    IT_COMPLEX: 0.0
  };

  function ensureAdaptiveState() {
    if (!state.grammarMastery || typeof state.grammarMastery !== 'object') {
      state.grammarMastery = { it: { ...DEFAULT_IT_MASTERY } };
    }
    if (!state.grammarMastery.it || typeof state.grammarMastery.it !== 'object') {
      state.grammarMastery.it = { ...DEFAULT_IT_MASTERY };
    }
    Object.keys(DEFAULT_IT_MASTERY).forEach(k => {
      if (typeof state.grammarMastery.it[k] !== 'number' || Number.isNaN(state.grammarMastery.it[k])) {
        state.grammarMastery.it[k] = DEFAULT_IT_MASTERY[k];
      }
    });
    if (!state.remediationQueue || typeof state.remediationQueue !== 'object') {
      state.remediationQueue = { en: [], it: [], de: [] };
    }
    LANG_IDS.forEach(l => {
      if (!Array.isArray(state.remediationQueue[l])) state.remediationQueue[l] = [];
    });

    if (ui.roleplayImmersionMode === undefined) ui.roleplayImmersionMode = false;
    if (ui.roleplayReportOpen === undefined) ui.roleplayReportOpen = false;
    if (ui.speakRecallRecording === undefined) ui.speakRecallRecording = false;
    if (ui.speakRecallLoading === undefined) ui.speakRecallLoading = false;
    if (ui.speakRecallElapsed === undefined) ui.speakRecallElapsed = 0;
    if (!Array.isArray(ui.speakRecallBars)) ui.speakRecallBars = [8, 12, 16, 12, 18, 10, 8];
    if (!ui.drill) ui.drill = null;
  }
  ensureAdaptiveState();

  // ==========================================================================
  // 2. 시드 노이즈 필터 & 이탈리아어 문법/복잡도 분석기
  // ==========================================================================
  function isCleanItalianSeedCard(card) {
    if (!card || !card.lemma) return false;
    if (/^[A-Z]{2,4}$/.test(card.lemma)) return false; // SO, AI 같은 약어 제거
    const gloss = (card.enGloss || []).join(' ').toLowerCase();
    if (/misspelling of|alternative form of|apocopic form of|abbreviation of/.test(gloss)) return false;
    return !!(card.examples?.short?.text || card.examples?.long?.text);
  }

  function analyzeItalianGrammarNodes(text, seedCard = null) {
    const raw = String(text || '').trim();
    const t = ` ${raw.toLowerCase()} `;
    const words = tokenizePhrase(raw);
    const nodes = [];

    if (/\b(il|lo|la|i|gli|le|un|uno|una)\b|\bl'|\bun'/.test(t) || seedCard?.grammar?.article) {
      nodes.push('IT_ART_GENDER');
    }
    if (/\b(al|allo|alla|ai|agli|alle|del|dello|della|dei|degli|delle|nel|nello|nella|nei|negli|nelle|sul|sullo|sulla|sui|sugli|sulle|dal|dallo|dalla|dai|dagli|dalle)\b|\b(all'|dell'|nell'|sull'|dall')/.test(t)) {
      nodes.push('IT_PREP_CONTRACT');
    }
    if (/\b(sono|sei|è|siamo|siete|ho|hai|ha|abbiamo|avete|hanno)\s+\w+(ato|uto|ito|ati|uti|iti|ata|uta|ita|ate|ute|ite|fatto|detto|preso|visto|perso|stato|stati|stata|state|venuto|venuti|andato|andati|andata|andate)\b/.test(t)) {
      nodes.push('IT_PASSATO');
    }
    if (/\b(ero|eri|era|eravamo|erano|avevo|avevi|aveva|avevamo|andavo|andava|facevo|faceva|stava|stavo|volevo|potevo)\b/.test(t)) {
      nodes.push('IT_IMPERFETTO');
    }
    if (words.length >= 4 && /\b(lo|la|li|le|gli|ne|ci|mi|ti|vi)\s+(ho|hai|ha|abbiamo|voglio|posso|devo|può|vedo|prendo|porto|dico|faccio|sono|siamo|consiglia|scusi|chiamarmi)\b|\b(me lo|te lo|glielo|ce l'|me ne|te ne|se ne)\b/.test(t)) {
      nodes.push('IT_CLITICS');
    }
    if (/\b(se\s+\w*(ssi|sse|ssero)|vorrei|avrei|potrei|dovrei|sarei|sarebbe|viaggerei|che\s+sia|che\s+abbia|benché|nonostante|a meno che)\b/.test(t)) {
      nodes.push('IT_COMPLEX');
    }
    if (!nodes.length || /\b(vorrei|posso|voglio|devo|vado|scusi|avete|può|sono|siamo|studio|costa|parte|passa)\b/.test(t)) {
      nodes.push('IT_PRESENT');
    }

    const unique = [...new Set(nodes)];
    const maxStage = Math.max(...unique.map(n => IT_GRAMMAR_GRAPH[n]?.stage || 1));
    const complexityScore = +(words.length * 0.45 + maxStage * 2.1 + (unique.length - 1) * 1.1).toFixed(1);
    return { nodes: unique, stage: maxStage, complexityScore };
  }

  function isItalianNodeUnlocked(nodeId) {
    const cfg = IT_GRAMMAR_GRAPH[nodeId];
    if (!cfg) return false;
    const m = state.grammarMastery.it || {};
    return cfg.prereqs.every(p => (m[p] || 0) >= IT_GRAMMAR_GRAPH[p].threshold);
  }

  function getUnlockedItalianNodes() {
    const m = state.grammarMastery.it || {};
    return Object.keys(IT_GRAMMAR_GRAPH).filter(node => {
      const cfg = IT_GRAMMAR_GRAPH[node];
      return isItalianNodeUnlocked(node) && (m[node] || 0) < cfg.threshold;
    });
  }

  function getEffectiveNodeMastery(phrase) {
    if ((phrase.lang || state.activeLang) !== 'it') {
      const srsStage = state.srs?.[phrase.id]?.stage || 1;
      return srsStage >= 4 ? 0.85 : srsStage === 3 ? 0.65 : srsStage === 2 ? 0.42 : 0.2;
    }
    const { nodes } = analyzeItalianGrammarNodes(phrase.target, phrase.seedCard);
    const m = state.grammarMastery.it || {};
    const vals = nodes.map(n => m[n] ?? 0.2);
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0.2;
  }

  function diagnoseItalianErrorTag(q, userAnswer) {
    const expected = normalizeAnswer(q.type === 'cloze' || q.type === 'morph_cloze' ? q.answerWord : q.phrase.target);
    const actual = normalizeAnswer(userAnswer || '');
    const analysis = analyzeItalianGrammarNodes(q.phrase.target, q.phrase.seedCard);

    if (/\b(il|lo|la|i|gli|le|un|uno|una)\b/.test(expected) && expected !== actual) return 'IT_ART_GENDER';
    if (/\b(al|allo|alla|del|della|nel|nella|sul|sulla|dal|dalla)\b/.test(expected)) return 'IT_PREP_CONTRACT';
    if (analysis.nodes.includes('IT_PASSATO') && /\b(ho|hai|ha|abbiamo|sono|sei|è|siamo)\b/.test(`${expected} ${actual}`)) {
      return 'IT_PASSATO';
    }
    if (analysis.nodes.includes('IT_CLITICS') && /\b(lo|la|li|le|gli|ci|ne)\b/.test(expected)) return 'IT_CLITICS';
    return analysis.nodes[analysis.nodes.length - 1] || 'IT_PRESENT';
  }

  function updateItalianNodeMastery(nodes, isCorrect, errorTag = null, excludeId = null) {
    ensureAdaptiveState();
    const map = state.grammarMastery.it;
    const alpha = 0.22;

    (nodes || ['IT_PRESENT']).forEach(node => {
      if (!(node in IT_GRAMMAR_GRAPH)) return;
      const prev = map[node] ?? 0.2;
      map[node] = isCorrect
        ? +(Math.min(1, prev + alpha * (1 - prev))).toFixed(3)
        : +(Math.max(0, prev - alpha * prev)).toFixed(3);
    });

    if (!isCorrect && errorTag && IT_GRAMMAR_GRAPH[errorTag]) {
      const rq = state.remediationQueue.it;
      rq.push({ errorTag, excludeId }, { errorTag, excludeId });
      state.remediationQueue.it = rq.slice(-6);
    }
    saveState();
  }

  function getItalianCandidatePool() {
    const builtin = getAllPhrasesForLang('it');
    const seeds = seedDB.getCards('it', 'all')
      .filter(isCleanItalianSeedCard)
      .slice(0, 600)
      .map(c => seedCardToPhrase(c, 'it', false))
      .filter(p => p && !p.isWordCard && tokenizePhrase(p.target).length >= 3);
    return [...builtin, ...seeds];
  }

  function findVariantPhraseForNode(nodeId, excludeIds = []) {
    const excluded = new Set(excludeIds.filter(Boolean));
    const pool = shuffle(getItalianCandidatePool());
    for (const p of pool) {
      if (excluded.has(p.id)) continue;
      const info = analyzeItalianGrammarNodes(p.target, p.seedCard);
      if (info.nodes.includes(nodeId)) return p;
    }
    return null;
  }

  // ==========================================================================
  // 3. 4단계 스캐폴딩 문제 생성기 (morph_cloze + speak_recall 추가)
  // ==========================================================================
  const IT_MORPH_REGEX = /^(il|lo|la|i|gli|le|un|uno|una|al|allo|alla|ai|agli|alle|del|dello|della|dei|degli|delle|nel|nello|nella|nei|negli|nelle|sul|sulla|dal|dalla|sono|sei|siamo|abbiamo|avete|hanno|vorrei|posso|può|devo|vado|ero|era|andato|andati|andata|fatto|preso|perso|ci|ne|gli)$/i;

  function makeMorphClozeQuestion(phrase, idx, locale) {
    const rawTokens = tokenizePhrase(phrase.target);
    let targetIdx = rawTokens.findIndex(t => IT_MORPH_REGEX.test(cleanToken(t)));
    if (targetIdx === -1 && phrase.blankTarget) {
      targetIdx = rawTokens.findIndex(t => cleanToken(t).toLowerCase() === cleanToken(phrase.blankTarget).toLowerCase());
    }
    if (targetIdx === -1) {
      const longIdx = rawTokens.findIndex(t => cleanToken(t).length >= 3);
      targetIdx = longIdx >= 0 ? longIdx : Math.max(0, rawTokens.length - 1);
    }
    const answerWord = cleanToken(rawTokens[targetIdx]);
    const blankedSentence = rawTokens.map((t, i) => (i === targetIdx ? t.replace(answerWord, '______') : t)).join(' ');
    const analysis = (phrase.lang || state.activeLang) === 'it'
      ? analyzeItalianGrammarNodes(phrase.target, phrase.seedCard)
      : { nodes: [], stage: 2 };

    return {
      qid: `q-${idx}-morph-${Math.random().toString(36).slice(2, 5)}`,
      type: 'morph_cloze',
      phrase,
      locale,
      blankedSentence,
      answerWord,
      grammarHint: analysis.nodes.map(n => IT_GRAMMAR_GRAPH[n]?.label).filter(Boolean).slice(0, 2).join(' · '),
      lemmaHint: phrase.seedCard?.lemma || ''
    };
  }

  function makeSpeakRecallQuestion(phrase, idx, locale) {
    const tokens = tokenizePhrase(phrase.target).map(cleanToken).filter(Boolean);
    const keyHints = tokens.filter(t => t.length >= 4).slice(0, 2);
    return {
      qid: `q-${idx}-speak-${Math.random().toString(36).slice(2, 5)}`,
      type: 'speak_recall',
      phrase,
      locale,
      keyHints,
      showHints: false,
      transcript: '',
      score: null,
      evalNote: ''
    };
  }

  // 기존 buildLessonSession 래핑: 이탈리아어일 때 complexityScore 오름차순 + 4단계 스캐폴딩 적용
  const origBuildLessonSession = window.buildLessonSession || buildLessonSession;
  function enhancedBuildLessonSession(opts) {
    ensureAdaptiveState();
    const langId = opts.langId || state.activeLang;
    const isAdaptiveIt = langId === 'it' && ['smart_srs', 'unit', 'quick', 'mistakes', 'grammar_node'].includes(opts.mode);

    if (!isAdaptiveIt) {
      return origBuildLessonSession(opts);
    }

    const usable = (opts.phrases || []).filter(p => p && cleanStr(p.target) && cleanStr(p.ko));
    if (!usable.length) {
      showToast('퀴즈를 만들 문장이 부족합니다.', 'error');
      return;
    }

    // 쉬운 문장 → 어려운 문장 순으로 정렬해 작업 기억 워밍업
    const sorted = [...usable]
      .map(p => ({ p, info: analyzeItalianGrammarNodes(p.target, p.seedCard) }))
      .sort((a, b) => a.info.complexityScore - b.info.complexityScore)
      .slice(0, 6);

    const pool = getAllPhrasesForLang('it');
    const questions = [];
    let speakRecallInserted = false;

    sorted.forEach(({ p: phrase, info }, idx) => {
      const locale = getLocaleForLang('it');
      const rawTokens = tokenizePhrase(phrase.target);
      const tokens = rawTokens.map(cleanToken).filter(Boolean);
      const mastery = getEffectiveNodeMastery(phrase);
      const qPhrase = { ...phrase, lang: 'it', scaffoldStage: info.stage, grammarNodes: info.nodes };

      const chunkList = (Array.isArray(phrase.chunks) && phrase.chunks.length >= 3 && phrase.chunks.length <= 6)
        ? phrase.chunks
        : (rawTokens.length >= 10
          ? Array.from({ length: Math.ceil(rawTokens.length / Math.ceil(rawTokens.length / 4)) }, (_, g) => {
              const step = Math.ceil(rawTokens.length / 4);
              return rawTokens.slice(g * step, (g + 1) * step).join(' ');
            }).filter(Boolean)
          : null);

      const makeListenQ = () => {
        const hasHangul = s => /[가-힣]/.test(String(s || ''));
        const samePool = pool.map(x => x.ko).filter(k => hasHangul(k) === hasHangul(phrase.ko));
        const wrongs = pickDistinct(samePool.length >= 3 ? samePool : pool.map(x => x.ko), 3, [phrase.ko]);
        return { qid: `q-${idx}-listen`, type: 'listen', phrase: qPhrase, locale, options: shuffle([phrase.ko, ...wrongs]), selectedOption: null };
      };

      const makeBuildQ = () => {
        const distractors = pickDistinct(
          [...(phrase.confusables || []), ...pool.flatMap(x => tokenizePhrase(x.target).map(cleanToken)).filter(t => t.length > 1)],
          2,
          tokens
        );
        const bank = shuffle([...tokens, ...distractors]).map((word, wIdx) => ({
          uid: `tok-${idx}-${wIdx}-${Math.random().toString(36).slice(2, 6)}`,
          word
        }));
        return { qid: `q-${idx}-build`, type: 'build', phrase: qPhrase, locale, bank, selectedUids: [] };
      };

      const makeClozeQ = () => {
        const mq = makeMorphClozeQuestion(qPhrase, idx, locale);
        const smartWrongs = pickDistinct(phrase.confusables || [], 3, [mq.answerWord]);
        const extraWrongs = smartWrongs.length < 3
          ? pickDistinct(pool.flatMap(x => tokenizePhrase(x.target).map(cleanToken)).filter(w => w.length >= 2), 3 - smartWrongs.length, [mq.answerWord, ...smartWrongs])
          : [];
        return {
          qid: `q-${idx}-cloze`,
          type: 'cloze',
          phrase: qPhrase,
          locale,
          blankedSentence: mq.blankedSentence,
          answerWord: mq.answerWord,
          options: shuffle([mq.answerWord, ...smartWrongs, ...extraWrongs]),
          selectedOption: null
        };
      };

      // 숙달도 기반 4단계 스캐폴딩 분기
      if (mastery >= 0.72 && !speakRecallInserted && idx >= 3 && (state.geminiApiKey || '').trim()) {
        speakRecallInserted = true;
        questions.push(makeSpeakRecallQuestion(qPhrase, idx, locale));
      } else if (mastery >= 0.55 && tokens.length >= 3) {
        if (chunkList && rawTokens.length >= 10 && idx % 2 === 1) {
          const bank = shuffle(chunkList).map((chunk, cIdx) => ({ uid: `chk-${idx}-${cIdx}-${Math.random().toString(36).slice(2, 6)}`, word: chunk }));
          questions.push({ qid: `q-${idx}-chunk`, type: 'chunk_build', phrase: qPhrase, locale, bank, selectedUids: [] });
        } else {
          questions.push(makeMorphClozeQuestion(qPhrase, idx, locale));
        }
      } else if (mastery >= 0.32 && tokens.length >= 3) {
        questions.push(idx % 2 === 0 ? makeClozeQ() : makeMorphClozeQuestion(qPhrase, idx, locale));
      } else {
        if (chunkList && rawTokens.length >= 10) {
          const bank = shuffle(chunkList).map((chunk, cIdx) => ({ uid: `chk-${idx}-${cIdx}-${Math.random().toString(36).slice(2, 6)}`, word: chunk }));
          questions.push({ qid: `q-${idx}-chunk`, type: 'chunk_build', phrase: qPhrase, locale, bank, selectedUids: [] });
        } else {
          questions.push(idx % 2 === 0 && tokens.length >= 2 ? makeBuildQ() : makeListenQ());
        }
      }
    });

    ui.lesson = {
      mode: opts.mode,
      title: opts.title,
      unitId: opts.unitId || null,
      langId: 'it',
      queue: questions,
      totalInitial: questions.length,
      completedCount: 0,
      correctFirstTry: 0,
      feedback: null,
      remediationInserted: 0
    };
    ui.unitModal = null;
    ui.summary = null;
    ui.quizAiDrawerOpen = false;
    ui.quizAiMessages = [];
    ui.quizAiQuestionId = null;
    setDraft('morph-cloze-input', '');
    window.scrollTo(0, 0);
    render();
    triggerAutoAudioForCurrentQuestion();
  }
  window.buildLessonSession = enhancedBuildLessonSession;

  // ==========================================================================
  // 4. 스마트 SRS 세션 업그레이드 (보강 큐 → FSRS 복습 → 해금 문법 노드 → 난이도순)
  // ==========================================================================
  const origStartSmartSrsSession = window.startSmartSrsSession || startSmartSrsSession;
  async function enhancedStartSmartSrsSession(focusNodeId = null) {
    ensureAdaptiveState();
    if (state.activeLang !== 'it') {
      return origStartSmartSrsSession();
    }
    if (ui.smartSessionLoading) return;
    ui.smartSessionLoading = true;
    render();

    try {
      const now = Date.now();
      const picked = [];
      const usedIds = new Set();
      const pushUnique = (phrase, stage = 1) => {
        if (!phrase || !phrase.id || usedIds.has(phrase.id)) return false;
        usedIds.add(phrase.id);
        picked.push({ ...phrase, lang: 'it', scaffoldStage: stage });
        return true;
      };

      const seedCards = seedDB.getCards('it', state.seedTrack).filter(isCleanItalianSeedCard);
      const builtinAll = getAllPhrasesForLang('it');

      // 0) 특정 문법 노드 집중 훈련 요청 시
      if (focusNodeId && IT_GRAMMAR_GRAPH[focusNodeId]) {
        const pool = shuffle(getItalianCandidatePool());
        for (const p of pool) {
          if (picked.length >= 6) break;
          const info = analyzeItalianGrammarNodes(p.target, p.seedCard);
          if (info.nodes.includes(focusNodeId)) pushUnique(p, info.stage);
        }
        if (picked.length) {
          const cfg = IT_GRAMMAR_GRAPH[focusNodeId];
          enhancedBuildLessonSession({
            mode: 'grammar_node',
            title: `${cfg.icon} 이탈리아어 집중: ${cfg.label}`,
            phrases: picked,
            langId: 'it'
          });
          return;
        }
      }

      // 1순위: 진단형 오류 보강 큐(remediationQueue.it)에서 최대 2개
      const rq = state.remediationQueue.it || [];
      let remTaken = 0;
      while (rq.length > 0 && remTaken < 2) {
        const item = rq.shift();
        const variant = findVariantPhraseForNode(item.errorTag, [item.excludeId, ...usedIds]);
        if (variant && pushUnique(variant, IT_GRAMMAR_GRAPH[item.errorTag]?.stage || 2)) {
          remTaken++;
        }
      }
      saveState();

      // 2순위: FSRS 복습 시급 카드 최대 2개
      const dueEntries = Object.entries(state.srs || {})
        .filter(([, rec]) => rec && rec.due <= now)
        .sort((a, b) => a[1].due - b[1].due);

      for (const [id, rec] of dueEntries) {
        if (picked.length >= 4) break;
        const sCard = seedDB.byId.it?.get(id);
        if (sCard && isCleanItalianSeedCard(sCard)) {
          const p = seedCardToPhrase(sCard, 'it', (rec.stage || 1) >= 3);
          if (p && !p.isWordCard) pushUnique(p, rec.stage || 1);
        } else {
          const bPhrase = builtinAll.find(x => x.id === id);
          if (bPhrase) pushUnique(bPhrase, rec.stage || 1);
        }
      }

      // 3순위: 현재 해금된 문법 노드(Prerequisite Gating)에 해당하는 문장 채우기
      const unlocked = getUnlockedItalianNodes();
      const targetNodes = unlocked.length ? unlocked : ['IT_COMPLEX'];
      const needSeedEnrich = [];

      for (const nodeId of targetNodes) {
        for (const p of shuffle(builtinAll)) {
          if (picked.length >= 6) break;
          if (analyzeItalianGrammarNodes(p.target).nodes.includes(nodeId)) {
            pushUnique(p, IT_GRAMMAR_GRAPH[nodeId]?.stage || 1);
          }
        }
      }

      for (const sc of seedCards) {
        if (picked.length >= 6) break;
        const exText = sc.examples?.short?.text || sc.examples?.long?.text || '';
        const info = analyzeItalianGrammarNodes(exText, sc);
        if (info.nodes.some(n => targetNodes.includes(n)) && !state.srs[sc.id]) {
          needSeedEnrich.push(sc);
          const p = seedCardToPhrase(sc, 'it', false);
          if (p && !p.isWordCard) pushUnique(p, info.stage);
        }
      }

      if (needSeedEnrich.length) {
        await enrichSeedCardsBatch('it', needSeedEnrich.slice(0, 4));
      }

      // 부족분 보충
      for (const bp of shuffle(builtinAll)) {
        if (picked.length >= 6) break;
        pushUnique(bp, 1);
      }

      const focusLabel = IT_GRAMMAR_GRAPH[targetNodes[0]]?.label || '종합';
      enhancedBuildLessonSession({
        mode: 'smart_srs',
        title: `🧠 이탈리아어 적응형 (${focusLabel})`,
        phrases: picked,
        langId: 'it'
      });
    } finally {
      ui.smartSessionLoading = false;
      render();
    }
  }
  window.startSmartSrsSession = enhancedStartSmartSrsSession;
  window.startItalianGrammarDrill = (nodeId) => enhancedStartSmartSrsSession(nodeId);

  // ==========================================================================
  // 5. 채점 엔진 확장 (morph_cloze + speak_recall + 오답 원인별 변형 드릴 즉시 삽입)
  // ==========================================================================
  const origCanCheckCurrentAnswer = window.canCheckCurrentAnswer || canCheckCurrentAnswer;
  function enhancedCanCheckCurrentAnswer() {
    if (!ui.lesson || !ui.lesson.queue.length) return false;
    const q = ui.lesson.queue[0];
    if (q.type === 'morph_cloze') return String(getDraft('morph-cloze-input', '')).trim().length > 0;
    if (q.type === 'speak_recall') return q.score !== null;
    return origCanCheckCurrentAnswer();
  }
  window.canCheckCurrentAnswer = enhancedCanCheckCurrentAnswer;

  window.onMorphClozeInput = (val) => {
    setDraft('morph-cloze-input', val);
    const btn = document.getElementById('lesson-check-btn');
    if (btn) btn.disabled = !String(val || '').trim();
  };

  function handleItalianPostGrade(q, isCorrect, userAnswerText) {
    const pLang = q.phrase.lang || ui.lesson.langId;
    if (pLang !== 'it') return null;

    const info = analyzeItalianGrammarNodes(q.phrase.target, q.phrase.seedCard);
    const errorTag = isCorrect ? null : diagnoseItalianErrorTag(q, userAnswerText);
    updateItalianNodeMastery(info.nodes, isCorrect, errorTag, q.phrase.id);

    // 오답이고 세션 내 보강 드릴을 아직 2회 미만 삽입했다면, 같은 문법 규칙의 다른 문장을 바로 다음 턴에 삽입
    if (!isCorrect && errorTag && (ui.lesson.remediationInserted || 0) < 2) {
      const existingIds = ui.lesson.queue.map(item => item.phrase?.id);
      const variant = findVariantPhraseForNode(errorTag, existingIds);
      if (variant) {
        const variantQ = makeMorphClozeQuestion(
          { ...variant, lang: 'it', isRemediation: true, remediationLabel: IT_GRAMMAR_GRAPH[errorTag]?.label || errorTag },
          Date.now(),
          getLocaleForLang('it')
        );
        variantQ.isRemediation = true;
        variantQ.remediationLabel = IT_GRAMMAR_GRAPH[errorTag]?.label || errorTag;
        ui.lesson.queue.splice(1, 0, variantQ);
        ui.lesson.remediationInserted = (ui.lesson.remediationInserted || 0) + 1;
        return IT_GRAMMAR_GRAPH[errorTag]?.label || null;
      }
    }
    return null;
  }

  const origCheckCurrentAnswer = window.checkCurrentAnswer || checkCurrentAnswer;
  function enhancedCheckCurrentAnswer() {
    if (!ui.lesson || ui.lesson.feedback || !enhancedCanCheckCurrentAnswer()) return;
    const q = ui.lesson.queue[0];
    const pLang = q.phrase.lang || ui.lesson.langId;

    if (q.type === 'morph_cloze') {
      const typed = String(getDraft('morph-cloze-input', '')).trim();
      const exact = normalizeAnswer(typed) === normalizeAnswer(q.answerWord);
      const accentRelaxed = foldLatin(normalizeAnswer(typed)) === foldLatin(normalizeAnswer(q.answerWord));
      const isCorrect = exact || accentRelaxed;

      if (isCorrect) {
        sound.playCorrect();
        if (!q.isRetry && !q.isRemediation) ui.lesson.correctFirstTry += 1;
        recordCardReview(q.phrase.id, pLang, q.isRetry ? 2 : 3, q.isRetry ? null : q.phrase);
        if (ui.lesson.mode === 'mistakes' && !q.isRetry) clearMistake(q.phrase.id, pLang);
      } else {
        sound.playWrong();
        recordCardReview(q.phrase.id, pLang, 1, q.phrase);
        recordMistake(q.phrase, pLang);
      }

      const remLabel = handleItalianPostGrade(q, isCorrect, typed);
      playPhraseAudio(q.phrase.target, q.locale, 1.0);
      const extraTip = !exact && accentRelaxed
        ? `악센트까지 쓰면 완벽해요: "${q.answerWord}"`
        : (remLabel ? `⚡ [${remLabel}] 보강 문제가 바로 다음에 추가되었습니다.` : '');
      ui.lesson.feedback = {
        isCorrect,
        correctText: q.phrase.target,
        pron: q.phrase.pron || '',
        tip: [extraTip, q.phrase.tip].filter(Boolean).join(' · ')
      };
      render();
      return;
    }

    // 기존 문제 타입(build, chunk_build, listen, cloze)은 원본 실행 후 이탈리아어 진단 연동
    let userAns = '';
    if (q.type === 'build' || q.type === 'chunk_build') {
      userAns = q.selectedUids.map(uid => q.bank.find(b => b.uid === uid)?.word || '').join(' ');
    } else if (q.type === 'listen' || q.type === 'cloze') {
      userAns = q.selectedOption || '';
    }

    origCheckCurrentAnswer();
    if (ui.lesson?.feedback && pLang === 'it') {
      const remLabel = handleItalianPostGrade(q, ui.lesson.feedback.isCorrect, userAns);
      if (remLabel) {
        ui.lesson.feedback.tip = `⚡ [${remLabel}] 유사 변형 보강 문제가 바로 다음에 추가됩니다. ${ui.lesson.feedback.tip ? '· ' + ui.lesson.feedback.tip : ''}`;
        render();
      }
    }
  }
  window.checkCurrentAnswer = enhancedCheckCurrentAnswer;

  const origContinueLesson = window.continueLesson || continueLesson;
  function enhancedContinueLesson() {
    setDraft('morph-cloze-input', '');
    ui.speakRecallRecording = false;
    ui.speakRecallLoading = false;
    return origContinueLesson();
  }
  window.continueLesson = enhancedContinueLesson;

  // speak_recall 음성 녹음 & 채점
  window.toggleSpeakRecallRecord = async () => {
    if (!ui.lesson || ui.lesson.feedback || ui.speakRecallLoading) return;
    const q = ui.lesson.queue[0];
    if (!q || q.type !== 'speak_recall') return;

    if (ui.speakRecallRecording) {
      ui.speakRecallRecording = false;
      ui.speakRecallLoading = true;
      render();
      try {
        const audio = await voiceRec.stop();
        if (!audio) throw new Error('녹음이 비어 있습니다.');
        const lang = getLangData(q.phrase.lang || 'it');
        const schema = {
          type: 'OBJECT',
          properties: {
            heardText: { type: 'STRING' },
            score: { type: 'INTEGER', description: '0~100 종합 정확도(의미+문법+발음)' },
            isPass: { type: 'BOOLEAN', description: '70점 이상이고 핵심 문법이 맞으면 true' },
            feedbackKo: { type: 'STRING', description: '핵심 피드백 1~2문장(100자 이내)' }
          },
          required: ['heardText', 'score', 'isPass', 'feedbackKo']
        };
        const res = await callAI({
          prompt: `목표 언어: ${lang.name}\n한국어 제시문: "${q.phrase.ko}"\n모범 답안: "${q.phrase.target}"\n첨부 음성을 듣고 의미·문법(관사·전치사·시제)·발음을 평가해 JSON으로 답하세요.`,
          systemInstruction: `당신은 ${lang.name} 말하기 회상 채점관입니다. 모범 답안과 완전히 같지 않아도 자연스럽고 문법적으로 맞으면 통과(isPass: true)로 채점하세요.`,
          responseSchema: schema,
          inlineData: { mimeType: audio.mimeType, data: audio.base64 },
          taskType: 'shadowing',
          forceGeminiAudio: true
        });
        const isCorrect = !!res.isPass || Number(res.score) >= 70;
        q.transcript = cleanStr(res.heardText, 240);
        q.score = Math.max(0, Math.min(100, Math.round(Number(res.score) || 0)));
        q.evalNote = cleanStr(res.feedbackKo, 240);

        if (isCorrect) {
          sound.playCorrect();
          if (!q.isRetry) ui.lesson.correctFirstTry += 1;
          recordCardReview(q.phrase.id, 'it', q.score >= 88 ? 4 : 3, q.phrase);
        } else {
          sound.playWrong();
          recordCardReview(q.phrase.id, 'it', 1, q.phrase);
          recordMistake(q.phrase, 'it');
        }
        const remLabel = handleItalianPostGrade(q, isCorrect, q.transcript);
        playPhraseAudio(q.phrase.target, q.locale, 1.0);
        ui.lesson.feedback = {
          isCorrect,
          correctText: q.phrase.target,
          pron: q.phrase.pron || '',
          tip: `🎙️ 내 발화("${q.transcript}", ${q.score}점): ${q.evalNote}${remLabel ? ` · ⚡ [${remLabel}] 보강 문제 추가` : ''}`
        };
      } catch (err) {
        showToast(formatFriendlyApiError(err), 'error');
      } finally {
        ui.speakRecallLoading = false;
        render();
      }
      return;
    }

    try {
      sound.playTap();
      await voiceRec.start({
        onTick: (elapsed, bars) => {
          ui.speakRecallElapsed = elapsed;
          ui.speakRecallBars = bars;
          updateLiveWaveDom('sr', elapsed, bars);
        },
        onAutoStop: () => window.toggleSpeakRecallRecord()
      });
      ui.speakRecallRecording = true;
      ui.speakRecallElapsed = 0;
      render();
    } catch (err) {
      ui.speakRecallRecording = false;
      showToast(err.message || '마이크를 시작할 수 없습니다.', 'error');
      render();
    }
  };

  // ==========================================================================
  // 6. 레슨 화면 확장 (morph_cloze + speak_recall 렌더링)
  // ==========================================================================
  const origRenderLessonView = window.renderLessonView || renderLessonView;
  function enhancedRenderLessonView() {
    const lesson = ui.lesson;
    if (!lesson || !lesson.queue.length) return origRenderLessonView();
    const q = lesson.queue[0];

    if (q.type !== 'morph_cloze' && q.type !== 'speak_recall') {
      return origRenderLessonView();
    }

    const totalSteps = lesson.completedCount + lesson.queue.length;
    const progressPct = Math.round((lesson.completedCount / Math.max(1, totalSteps)) * 100);
    const fb = lesson.feedback;
    let bodyHtml = '';

    if (q.type === 'morph_cloze') {
      const draftVal = getDraft('morph-cloze-input', '');
      bodyHtml = `
        <div class="space-y-4 animate-pop">
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <span class="text-xs font-black px-2.5 py-1 rounded-xl ${q.isRemediation ? 'bg-[#FFF1F2] text-[#BE123C]' : 'bg-[#FEF3C7] text-[#B45309]'}">
              ${q.isRemediation ? `⚡ 약점 보강 · ${escapeHtml(q.remediationLabel || '')}` : `✍️ Lv.3 핵심 굴절 직접 입력`}
            </span>
            <button onclick="openQuizAiDrawer()" class="bg-[#F3E8FF] text-[#7E22CE] border border-[#D8B4FE] px-3 py-1 rounded-xl text-xs font-black">🦉 AI 튜터 힌트</button>
          </div>
          <h2 class="text-lg font-black text-[#3C3C3C]">빈칸에 들어갈 정확한 형태를 직접 입력하세요</h2>
          <div class="bg-[#F8FAFC] border-2 border-[#E2E8F0] rounded-3xl p-4 space-y-2">
            <div class="flex items-center justify-between gap-2">
              <p class="text-xs font-bold text-[#64748B]">뜻: ${escapeHtml(q.phrase.ko)}</p>
              <button onclick="${on(() => playPhraseAudio(q.phrase.target, q.locale, 0.9))}" class="btn-3d btn-sm-touch btn-white px-2.5 py-1 rounded-xl text-xs font-black">🔊 듣기</button>
            </div>
            <p class="text-lg font-black text-[#3C3C3C] leading-snug">${escapeHtml(q.blankedSentence)}</p>
            ${q.grammarHint ? `<p class="text-[11px] font-bold text-[#7E22CE]">📌 핵심 포인트: ${escapeHtml(q.grammarHint)}</p>` : ''}
          </div>
          <input
            id="morph-cloze-input"
            type="text"
            autocomplete="off"
            autocorrect="off"
            autocapitalize="off"
            spellcheck="false"
            lang="it"
            value="${escapeHtml(draftVal)}"
            ${fb ? 'disabled' : ''}
            oninput="onMorphClozeInput(this.value)"
            onkeydown="if(event.key==='Enter' && !event.isComposing){event.preventDefault(); checkCurrentAnswer();}"
            placeholder="정확한 관사·전치사·동사 형태 입력..."
            class="w-full bg-white border-2 ${fb ? (fb.isCorrect ? 'border-[#58CC02] bg-[#F0FFE5]' : 'border-[#FF4B4B] bg-[#FFF1F1]') : 'border-[#1CB0F6]'} rounded-2xl px-4 py-3.5 text-lg font-black text-[#3C3C3C] outline-none"
          />
          <p class="text-[11px] text-[#94A3B8]">💡 악센트 기호(à, è, ò)는 생략해서 입력해도 정답으로 인정됩니다.</p>
        </div>
      `;
    } else if (q.type === 'speak_recall') {
      bodyHtml = `
        <div class="space-y-4 animate-pop">
          <div class="flex items-center justify-between">
            <span class="text-xs font-black px-2.5 py-1 rounded-xl bg-[#FAF5FF] text-[#7E22CE]">🎙️ Lv.4 무힌트 말하기 회상</span>
            <button onclick="openQuizAiDrawer()" class="bg-[#F3E8FF] text-[#7E22CE] border border-[#D8B4FE] px-3 py-1 rounded-xl text-xs font-black">🦉 AI 튜터</button>
          </div>
          <h2 class="text-lg font-black text-[#3C3C3C]">아래 뜻을 이탈리아어로 직접 말해 보세요</h2>
          <div class="bg-[#FAF5FF] border-2 border-[#E9D5FF] rounded-3xl p-5 text-center space-y-2">
            <p class="text-lg font-black text-[#3C3C3C]">${escapeHtml(q.phrase.ko)}</p>
            ${q.showHints && q.keyHints.length ? `<p class="text-xs font-bold text-[#7E22CE]">💡 키워드 힌트: ${escapeHtml(q.keyHints.join(' · '))}</p>` : `
              <button onclick="${on(() => { q.showHints = true; render(); })}" class="text-xs font-black text-[#1CB0F6] underline">키워드 힌트 보기</button>
            `}
          </div>
          ${ui.speakRecallLoading ? `
            <div class="bg-[#FAF5FF] border-2 border-[#E9D5FF] rounded-3xl p-5 text-center space-y-2">
              <div class="flex items-center justify-center gap-1.5"><span class="typing-dot"></span><span class="typing-dot"></span><span class="typing-dot"></span></div>
              <p class="text-xs font-black text-[#7E22CE]">AI가 말하기 문법·발음을 채점하는 중...</p>
            </div>
          ` : ui.speakRecallRecording ? `
            <div class="bg-[#FFF5F5] border-2 border-[#FECACA] rounded-3xl p-4 flex flex-col items-center gap-3">
              <div class="flex items-center gap-2 text-xs font-black text-[#EA2B2B]">
                <span class="w-2.5 h-2.5 rounded-full bg-[#FF4B4B] animate-ping"></span>
                <span>이탈리아어로 말씀하세요</span>
                <span id="sr-rec-timer" class="font-mono text-[#64748B]">${formatRecTimer(ui.speakRecallElapsed)} / 0:20</span>
              </div>
              <div id="sr-rec-waves" class="h-10 flex items-center justify-center gap-1.5">
                ${ui.speakRecallBars.map(h => `<span class="wave-bar bg-[#FF4B4B]" style="height:${h}px"></span>`).join('')}
              </div>
              <button onclick="toggleSpeakRecallRecord()" class="btn-3d btn-red animate-voice-pulse w-full py-3.5 rounded-2xl text-sm font-black voice-touch">⏹️ 말하기 완료 · 채점</button>
            </div>
          ` : !fb ? `
            <div class="space-y-2">
              <button onclick="toggleSpeakRecallRecord()" class="btn-3d btn-purple w-full py-4 rounded-3xl text-base font-black voice-touch">🎙️ 눌러서 이탈리아어로 말하기</button>
              <button onclick="${on(() => {
                // 마이크 사용이 어려운 상황에서는 즉시 morph_cloze로 전환
                ui.lesson.queue[0] = makeMorphClozeQuestion(q.phrase, Date.now(), q.locale);
                render();
              })}" class="w-full py-2 text-xs font-black text-[#94A3B8]">지금은 말하기 어려워요 → 타이핑 문제로 전환</button>
            </div>
          ` : ''}
        </div>
      `;
    }

    return `
      <div class="flex flex-col min-h-dvh bg-white">
        <div class="safe-top px-4 pb-3 flex items-center gap-3 border-b border-[#F0F0F0]">
          <button onclick="quitLesson()" aria-label="레슨 종료" class="w-9 h-9 rounded-xl text-[#777777] font-black text-lg">✕</button>
          <div class="flex-1 h-3.5 bg-[#E5E5E5] rounded-full overflow-hidden">
            <div class="h-full bg-[#58CC02] rounded-full transition-all duration-300" style="width: ${progressPct}%"></div>
          </div>
          <div class="text-[#FF4B4B] font-black text-sm">❤️ ∞</div>
        </div>
        <div class="flex-1 px-4 pt-4 pb-48 overflow-y-auto">${bodyHtml}</div>
        ${fb ? `
          <div class="fixed bottom-0 left-1/2 -translate-x-1/2 w-full max-w-[520px] p-4 safe-bottom z-40 border-t-2 animate-pop ${fb.isCorrect ? 'bg-[#D7FFB8] border-[#58CC02]' : 'bg-[#FFDFE0] border-[#FF4B4B]'}">
            <div class="flex items-start gap-3 mb-3">
              <div class="w-9 h-9 rounded-full flex items-center justify-center text-white font-black shrink-0 ${fb.isCorrect ? 'bg-[#58CC02]' : 'bg-[#FF4B4B]'}">${fb.isCorrect ? '✓' : '!'}</div>
              <div class="flex-1">
                <div class="flex items-center justify-between gap-2">
                  <span class="font-black text-base ${fb.isCorrect ? 'text-[#46A302]' : 'text-[#EA2B2B]'}">${fb.isCorrect ? '정답입니다!' : '정답을 확인해 보세요'}</span>
                  <div class="flex items-center gap-1">
                    <button onclick="${on(() => openShadowingModal({ id: q.phrase.id, lang: q.phrase.lang || lesson.langId, target: q.phrase.target, ko: q.phrase.ko, pron: q.phrase.pron, tip: q.phrase.tip, chunks: q.phrase.chunks }))}" class="bg-white/90 text-[#0284C7] border border-[#7DD3FC] px-2 py-1 rounded-xl text-[11px] font-black voice-touch">🎤 발음</button>
                    <button onclick="openQuizAiDrawer()" class="bg-white/90 text-[#7E22CE] border border-[#D8B4FE] px-2.5 py-1 rounded-xl text-[11px] font-black">🦉 AI 질문</button>
                  </div>
                </div>
                <p class="text-sm font-black text-[#3C3C3C] mt-0.5">${escapeHtml(fb.correctText)}</p>
                ${fb.pron ? `<p class="text-xs font-bold text-[#555555]">발음: ${escapeHtml(fb.pron)}</p>` : ''}
                ${fb.tip ? `<p class="text-xs text-[#4B5563] mt-1">💡 ${escapeHtml(fb.tip)}</p>` : ''}
              </div>
            </div>
            <button onclick="continueLesson()" class="btn-3d w-full py-3.5 rounded-2xl font-black text-base ${fb.isCorrect ? 'btn-green' : 'btn-red'}">계속하기</button>
          </div>
        ` : (q.type === 'morph_cloze' ? `
          <div class="fixed bottom-0 left-1/2 -translate-x-1/2 w-full max-w-[520px] bg-white border-t-2 border-[#E5E5E5] p-4 safe-bottom z-30">
            <button id="lesson-check-btn" onclick="checkCurrentAnswer()" ${enhancedCanCheckCurrentAnswer() ? '' : 'disabled'} class="btn-3d btn-green w-full py-3.5 rounded-2xl font-black text-base">정답 확인하기</button>
          </div>
        ` : '')}
        ${renderQuizAiDrawer()}
        ${renderShadowingModal()}
      </div>
    `;
  }
  window.renderLessonView = enhancedRenderLessonView;

  // ==========================================================================
  // 7. 학습 탭에 이탈리아어 문법 의존성 로드맵 카드 주입
  // ==========================================================================
  const origRenderLearnTab = window.renderLearnTab || renderLearnTab;
  function renderItalianGrammarRoadmapCard() {
    ensureAdaptiveState();
    const map = state.grammarMastery.it;
    const remCount = (state.remediationQueue.it || []).length;
    const rows = Object.entries(IT_GRAMMAR_GRAPH).map(([nodeId, cfg]) => {
      const val = map[nodeId] || 0;
      const pct = Math.round(val * 100);
      const unlocked = isItalianNodeUnlocked(nodeId);
      const mastered = val >= cfg.threshold;
      const badgeCls = mastered
        ? 'bg-[#DCFCE7] text-[#15803D]'
        : unlocked
          ? 'bg-[#DDF4FF] text-[#1899D6]'
          : 'bg-[#F1F5F9] text-[#94A3B8]';
      return `
        <button
          onclick="${on(() => startItalianGrammarDrill(nodeId))}"
          class="w-full text-left bg-white border-2 ${mastered ? 'border-[#58CC02]' : unlocked ? 'border-[#BAE6FD]' : 'border-[#E5E5E5] opacity-75'} rounded-2xl p-2.5 space-y-1.5"
        >
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-1.5 min-w-0">
              <span>${unlocked ? cfg.icon : '🔒'}</span>
              <span class="text-xs font-black text-[#3C3C3C] truncate">Stage ${cfg.stage} · ${escapeHtml(cfg.label)}</span>
            </div>
            <span class="text-[10px] font-black px-2 py-0.5 rounded-full shrink-0 ${badgeCls}">${mastered ? '마스터' : unlocked ? `${pct}%` : '선수 필요'}</span>
          </div>
          <p class="text-[10px] text-[#64748B]">${escapeHtml(cfg.desc)}</p>
          <div class="h-1.5 bg-[#E5E5E5] rounded-full overflow-hidden">
            <div class="h-full rounded-full transition-all" style="width:${pct}%; background-color:${mastered ? '#58CC02' : '#1CB0F6'}"></div>
          </div>
        </button>
      `;
    }).join('');

    return `
      <div class="bg-[#F0F9FF] border-2 border-[#BAE6FD] rounded-3xl p-4 space-y-3">
        <div class="flex items-start justify-between gap-2">
          <div>
            <span class="text-[10px] font-black px-2 py-0.5 rounded-full bg-[#1CB0F6] text-white">🇮🇹 이탈리아어 단계별 문법 게이트</span>
            <h2 class="text-sm font-black text-[#0C4A6E] mt-1">의존성 순서대로 자동 해금 (쉬운 문장 → 복문)</h2>
            <p class="text-[11px] text-[#0369A1] mt-0.5">${remCount > 0 ? `⚡ 약점 보강 드릴 ${remCount}개 대기 중 · ` : ''}원하는 단계를 눌러 집중 훈련할 수 있어요.</p>
          </div>
        </div>
        <div class="grid grid-cols-1 gap-2">${rows}</div>
      </div>
    `;
  }

  function enhancedRenderLearnTab() {
    const html = origRenderLearnTab();
    if (state.activeLang !== 'it') return html;
    const marker = '<div class="space-y-3.5">';
    if (html.includes(marker)) {
      return html.replace(marker, renderItalianGrammarRoadmapCard() + marker);
    }
    return html;
  }
  window.renderLearnTab = enhancedRenderLearnTab;

  // ==========================================================================
  // 8. 텍스트 차단 선청해 + 백체이닝(Back-Chaining) 섀도잉 업그레이드
  // ==========================================================================
  function buildBackChainSteps(phraseObj) {
    const chunks = (Array.isArray(phraseObj.chunks) && phraseObj.chunks.length >= 2)
      ? phraseObj.chunks
      : (() => {
          const words = tokenizePhrase(phraseObj.target);
          if (words.length <= 3) return [phraseObj.target];
          const groupSize = words.length >= 9 ? 3 : 2;
          const out = [];
          for (let i = 0; i < words.length; i += groupSize) {
            out.push(words.slice(i, i + groupSize).join(' '));
          }
          return out;
        })();

    const steps = [];
    for (let i = chunks.length - 1; i >= 0; i--) {
      steps.push(chunks.slice(i).join(' '));
    }
    return steps.length ? steps : [phraseObj.target];
  }

  const origOpenShadowingModal = window.openShadowingModal || openShadowingModal;
  function enhancedOpenShadowingModal(phraseObj) {
    origOpenShadowingModal(phraseObj);
    if (!ui.shadowingModal) return;
    const steps = buildBackChainSteps(phraseObj);
    ui.shadowingModal.backChainSteps = steps;
    ui.shadowingModal.stepIdx = 0;
    ui.shadowingModal.blindText = true; // 선청해: 처음엔 원문 가림
    render();
    // 모달 열릴 때 첫 백체이닝 청크를 자연스럽게 들려줌
    playPhraseAudio(steps[0], ui.shadowingModal.locale, 0.9);
  }
  window.openShadowingModal = enhancedOpenShadowingModal;

  const origRenderShadowingModal = window.renderShadowingModal || renderShadowingModal;
  function enhancedRenderShadowingModal() {
    const m = ui.shadowingModal;
    if (!m) return '';
    if (!Array.isArray(m.backChainSteps) || !m.backChainSteps.length) {
      return origRenderShadowingModal();
    }

    const steps = m.backChainSteps;
    const curIdx = Math.min(m.stepIdx || 0, steps.length - 1);
    const curText = steps[curIdx];
    const isFinalStep = curIdx === steps.length - 1;
    const baseHtml = origRenderShadowingModal();

    const backChainBox = `
      <div class="bg-[#FAF5FF] border-2 border-[#E9D5FF] rounded-2xl p-3 space-y-2">
        <div class="flex items-center justify-between gap-2">
          <span class="text-[11px] font-black text-[#7E22CE]">🎧 백체이닝 섀도잉 (${curIdx + 1}/${steps.length}단계 · 뒤에서 앞으로)</span>
          <button onclick="${on(() => { m.blindText = !m.blindText; render(); })}" class="text-[11px] font-black text-[#1CB0F6]">
            ${m.blindText ? '👁️ 원문 보기' : '🙈 텍스트 가리기'}
          </button>
        </div>
        <div class="bg-white border border-[#E9D5FF] rounded-xl p-2.5 text-center">
          <p class="text-sm font-black text-[#3C3C3C] select-text" style="${m.blindText ? 'filter: blur(6px);' : ''}">${escapeHtml(curText)}</p>
        </div>
        <div class="grid grid-cols-3 gap-1.5">
          <button onclick="${on(() => playPhraseAudio(curText, m.locale, 0.88))}" class="btn-3d btn-sm-touch btn-blue py-1.5 rounded-xl text-[11px] font-black">🔊 이 단계 듣기</button>
          <button onclick="${on(() => { m.stepIdx = Math.max(0, curIdx - 1); render(); playPhraseAudio(steps[m.stepIdx], m.locale, 0.88); })}" ${curIdx === 0 ? 'disabled' : ''} class="btn-3d btn-sm-touch btn-white py-1.5 rounded-xl text-[11px] font-black">← 이전</button>
          <button onclick="${on(() => { m.stepIdx = Math.min(steps.length - 1, curIdx + 1); render(); playPhraseAudio(steps[m.stepIdx], m.locale, 0.92); })}" ${isFinalStep ? 'disabled' : ''} class="btn-3d btn-sm-touch btn-green py-1.5 rounded-xl text-[11px] font-black">${isFinalStep ? '전체 완료' : '다음 확장 →'}</button>
        </div>
      </div>
    `;

    // 원문 영역이 블러 상태면 기본 카드의 원문 텍스트에도 블러 스타일을 입히고 백체이닝 박스 삽입
    let patched = baseHtml.replace('<!-- 목표 문장 카드 -->', backChainBox + '<!-- 목표 문장 카드 -->');
    if (m.blindText) {
      patched = patched.replace(
        '<p class="text-base font-black text-[#3C3C3C] select-text leading-snug">',
        '<p class="text-base font-black text-[#3C3C3C] select-text leading-snug" style="filter: blur(6px);">'
      );
    }
    return patched;
  }
  window.renderShadowingModal = enhancedRenderShadowingModal;

  // ==========================================================================
  // 9. ⚡ 4초 타임어택 패턴 변형 드릴 (AI 튜터 탭 서브모드 추가)
  // ==========================================================================
  const IT_PATTERN_DRILLS = [
    {
      id: 'drill-andare',
      title: '🚆 이동 동사(andare) & 전치사 축약',
      base: 'Vado alla stazione.',
      baseKo: '나는 역에 간다.',
      steps: [
        { cue: '① 주어를 Noi(우리)로 바꾸기', expected: 'Andiamo alla stazione.', ko: '우리는 역에 간다.', tag: 'IT_PRESENT' },
        { cue: '② 어제(근과거, 남성/기본)로 바꾸기', expected: 'Ieri sono andato alla stazione.', ko: '어제 나는 역에 갔다.', tag: 'IT_PASSATO' },
        { cue: '③ 장소 대명사 ci(거기에)로 축약하기', expected: 'Ci sono andato ieri.', ko: '어제 거기에 갔다.', tag: 'IT_CLITICS' }
      ]
    },
    {
      id: 'drill-cafe',
      title: '☕ 카페 정중 요청(Vorrei) 변형',
      base: 'Prendo un caffè macchiato.',
      baseKo: '카페 마키아토 한 잔 마실게요.',
      steps: [
        { cue: '① 더 정중한 Vorrei(~하고 싶습니다)로 바꾸기', expected: 'Vorrei un caffè macchiato.', ko: '카페 마키아토 한 잔 부탁합니다.', tag: 'IT_PRESENT' },
        { cue: '② 복수(두 잔)로 바꾸기', expected: 'Vorrei due caffè macchiati.', ko: '카페 마키아토 두 잔 부탁합니다.', tag: 'IT_ART_GENDER' },
        { cue: '③ 바에서(al banco)를 덧붙여 말하기', expected: 'Vorrei un caffè macchiato al banco.', ko: '바에서 카페 마키아토 한 잔 주세요.', tag: 'IT_PREP_CONTRACT' }
      ]
    },
    {
      id: 'drill-past',
      title: '🍝 식사·예약 근과거(avere) 변형',
      base: 'Prenoto un tavolo per due.',
      baseKo: '두 명 테이블을 예약한다.',
      steps: [
        { cue: '① 우리가(Noi) 예약한다로 바꾸기', expected: 'Prenotiamo un tavolo per due.', ko: '우리는 2인 테이블을 예약한다.', tag: 'IT_PRESENT' },
        { cue: '② 어제 미리 예약했다(근과거, Noi)로 바꾸기', expected: 'Abbiamo prenotato un tavolo per due.', ko: '우리는 2인 테이블을 예약했다.', tag: 'IT_PASSATO' },
        { cue: '③ 부정문(예약하지 않았다)으로 바꾸기', expected: 'Non abbiamo prenotato un tavolo.', ko: '우리는 테이블을 예약하지 않았다.', tag: 'IT_PASSATO' }
      ]
    },
    {
      id: 'drill-imperfetto',
      title: '🎞️ 근과거 vs 반과거(Imperfetto) 대비',
      base: 'Vado spesso al mare.',
      baseKo: '나는 자주 바다에 간다.',
      steps: [
        { cue: '① 어렸을 때 습관(반과거)으로 바꾸기', expected: 'Andavo spesso al mare.', ko: '나는 자주 바다에 가곤 했다.', tag: 'IT_IMPERFETTO' },
        { cue: '② 어제 한 번 갔다(근과거)로 바꾸기', expected: 'Ieri sono andato al mare.', ko: '어제 나는 바다에 갔다.', tag: 'IT_PASSATO' },
        { cue: '③ 시간이 더 있다면 갈 텐데(조건법)로 말하기', expected: 'Se avessi più tempo, andrei al mare.', ko: '시간이 더 있다면 바다에 갈 텐데.', tag: 'IT_COMPLEX' }
      ]
    }
  ];

  let drillTimerHandle = null;
  function clearDrillTimer() {
    if (drillTimerHandle) { clearInterval(drillTimerHandle); drillTimerHandle = null; }
  }

  function startPatternDrill(drillId = IT_PATTERN_DRILLS[0].id) {
    clearDrillTimer();
    const set = IT_PATTERN_DRILLS.find(d => d.id === drillId) || IT_PATTERN_DRILLS[0];
    ui.drill = {
      setId: set.id,
      stepIdx: 0,
      remainSec: 4,
      running: false,
      recording: false,
      loading: false,
      results: [] // [{ cue, expected, userText, ok, note }]
    };
    setDraft('drill-text-input', '');
    render();
    playPhraseAudio(set.base, 'it-IT', 0.95);
  }

  window.startDrillCountdownAndRecord = async () => {
    if (!ui.drill || ui.drill.loading) return;
    const set = IT_PATTERN_DRILLS.find(d => d.id === ui.drill.setId) || IT_PATTERN_DRILLS[0];
    const step = set.steps[ui.drill.stepIdx];
    if (!step) return;

    if (ui.drill.recording) {
      await finishDrillVoiceTurn();
      return;
    }

    if (!(state.geminiApiKey || '').trim()) {
      showToast('음성 채점은 Gemini 키가 필요합니다. 아래 텍스트 입력으로 바로 연습할 수 있어요!');
      return;
    }

    try {
      sound.playTap();
      await voiceRec.start({});
      ui.drill.recording = true;
      ui.drill.running = true;
      ui.drill.remainSec = 4;
      render();

      clearDrillTimer();
      drillTimerHandle = setInterval(() => {
        if (!ui.drill || !ui.drill.recording) { clearDrillTimer(); return; }
        ui.drill.remainSec -= 1;
        const tEl = document.getElementById('drill-countdown-sec');
        if (tEl) tEl.textContent = `${Math.max(0, ui.drill.remainSec)}초`;
        if (ui.drill.remainSec <= 0) {
          clearDrillTimer();
          finishDrillVoiceTurn();
        }
      }, 1000);
    } catch (err) {
      ui.drill.recording = false;
      showToast(err.message || '마이크를 시작할 수 없습니다.', 'error');
      render();
    }
  };

  async function finishDrillVoiceTurn() {
    clearDrillTimer();
    if (!ui.drill || !ui.drill.recording) return;
    ui.drill.recording = false;
    ui.drill.loading = true;
    render();

    const set = IT_PATTERN_DRILLS.find(d => d.id === ui.drill.setId) || IT_PATTERN_DRILLS[0];
    const step = set.steps[ui.drill.stepIdx];

    try {
      const audio = await voiceRec.stop();
      if (!audio) throw new Error('음성이 녹음되지 않았습니다.');
      const schema = {
        type: 'OBJECT',
        properties: {
          heardText: { type: 'STRING' },
          isCorrect: { type: 'BOOLEAN' },
          noteKo: { type: 'STRING', description: '핵심 교정 또는 칭찬 1문장' }
        },
        required: ['heardText', 'isCorrect', 'noteKo']
      };
      const res = await callAI({
        prompt: `기준 문장: "${set.base}"\n변환 지시: "${step.cue}"\n모범 답안: "${step.expected}"\n첨부된 학습자 음성을 듣고 변환이 문법적으로 맞았는지 판정하세요.`,
        systemInstruction: '당신은 이탈리아어 4초 패턴 변형 드릴 코치입니다. 모범 답안과 어순이 약간 달라도(예: 부사 위치, 성별 일치 andata/andato) 문법적으로 맞으면 isCorrect: true로 채점하세요.',
        responseSchema: schema,
        inlineData: { mimeType: audio.mimeType, data: audio.base64 },
        taskType: 'shadowing',
        forceGeminiAudio: true
      });
      recordDrillStepResult(step, cleanStr(res.heardText, 200), !!res.isCorrect, cleanStr(res.noteKo, 180));
    } catch (err) {
      showToast(formatFriendlyApiError(err), 'error');
    } finally {
      if (ui.drill) ui.drill.loading = false;
      render();
    }
  }

  window.submitDrillTextTurn = () => {
    if (!ui.drill || ui.drill.loading) return;
    const set = IT_PATTERN_DRILLS.find(d => d.id === ui.drill.setId) || IT_PATTERN_DRILLS[0];
    const step = set.steps[ui.drill.stepIdx];
    const typed = String(getDraft('drill-text-input', '')).trim();
    if (!typed) return;
    const ok = foldLatin(normalizeAnswer(typed)) === foldLatin(normalizeAnswer(step.expected));
    setDraft('drill-text-input', '');
    recordDrillStepResult(step, typed, ok, ok ? '정확하게 변환했어요!' : `모범 답안: ${step.expected}`);
    render();
  };

  function recordDrillStepResult(step, userText, ok, note) {
    if (!ui.drill) return;
    if (ok) sound.playCorrect(); else sound.playWrong();
    updateItalianNodeMastery([step.tag], ok, ok ? null : step.tag, null);
    ui.drill.results.push({ cue: step.cue, expected: step.expected, userText, ok, note, tag: step.tag });
    ui.drill.stepIdx += 1;
    playPhraseAudio(step.expected, 'it-IT', 0.95);
  }

  function renderPatternDrillSubView() {
    if (!ui.drill) startPatternDrill(IT_PATTERN_DRILLS[0].id);
    const d = ui.drill;
    const set = IT_PATTERN_DRILLS.find(x => x.id === d.setId) || IT_PATTERN_DRILLS[0];
    const done = d.stepIdx >= set.steps.length;
    const step = set.steps[d.stepIdx];

    return `
      <div class="space-y-3">
        <div class="flex gap-1.5 overflow-x-auto no-scrollbar pb-1">
          ${IT_PATTERN_DRILLS.map(item => `
            <button onclick="${on(() => startPatternDrill(item.id))}" class="px-3 py-2 rounded-2xl text-xs font-extrabold whitespace-nowrap border-2 ${item.id === set.id ? 'bg-[#F3E8FF] border-[#CE82FF] text-[#7E22CE]' : 'bg-white border-[#E5E5E5] text-[#64748B]'}">
              ${escapeHtml(item.title)}
            </button>
          `).join('')}
        </div>

        <div class="bg-[#FAF5FF] border-2 border-[#E9D5FF] rounded-3xl p-4 space-y-2.5">
          <div class="flex items-center justify-between gap-2">
            <span class="text-[10px] font-black px-2 py-0.5 rounded-full bg-[#CE82FF] text-white">⚡ 4초 타임어택 패턴 변형</span>
            <button onclick="${on(() => playPhraseAudio(set.base, 'it-IT', 0.95))}" class="btn-3d btn-sm-touch btn-white px-2.5 py-1 rounded-xl text-xs font-black">🔊 기준 문장</button>
          </div>
          <p class="text-base font-black text-[#3C3C3C]">${escapeHtml(set.base)}</p>
          <p class="text-xs font-bold text-[#64748B]">${escapeHtml(set.baseKo)}</p>
        </div>

        ${!done ? `
          <div class="bg-white border-2 border-[#1CB0F6] rounded-3xl p-4 space-y-3 animate-pop">
            <div class="flex items-center justify-between">
              <span class="text-xs font-black text-[#1899D6]">미션 ${d.stepIdx + 1} / ${set.steps.length}</span>
              <span id="drill-countdown-sec" class="text-sm font-black ${d.recording ? 'text-[#FF4B4B]' : 'text-[#64748B]'}">${d.recording ? `${d.remainSec}초` : '제한 4초'}</span>
            </div>
            <p class="text-base font-black text-[#3C3C3C]">${escapeHtml(step.cue)}</p>
            <p class="text-xs text-[#64748B]">목표 뜻: ${escapeHtml(step.ko)}</p>

            ${d.loading ? `
              <div class="py-4 text-center text-xs font-black text-[#7E22CE]">⏳ AI가 4초 변형 발화를 채점 중...</div>
            ` : d.recording ? `
              <button onclick="startDrillCountdownAndRecord()" class="btn-3d btn-red animate-voice-pulse w-full py-3.5 rounded-2xl text-sm font-black voice-touch">⏹️ 지금 말하세요! (누르면 즉시 채점)</button>
            ` : `
              <button onclick="startDrillCountdownAndRecord()" class="btn-3d btn-purple w-full py-3.5 rounded-2xl text-sm font-black voice-touch">🎙️ 4초 카운트다운 시작 & 말하기</button>
              <form onsubmit="event.preventDefault(); submitDrillTextTurn();" class="flex gap-2 pt-1">
                <input id="drill-text-input" type="text" autocomplete="off" value="${escapeHtml(getDraft('drill-text-input', ''))}" oninput="setDraft('drill-text-input', this.value)" placeholder="마이크가 어려우면 직접 입력..." class="flex-1 bg-[#F8FAFC] border-2 border-[#E2E8F0] rounded-xl px-3 py-2 text-xs font-bold" />
                <button type="submit" class="btn-3d btn-sm-touch btn-blue px-3.5 rounded-xl text-xs font-black">확인</button>
              </form>
            `}
          </div>
        ` : `
          <div class="bg-[#F0FDF4] border-2 border-[#58CC02] rounded-3xl p-4 space-y-2 text-center animate-pop">
            <div class="text-2xl">🎉</div>
            <div class="text-sm font-black text-[#15803D]">3단계 패턴 변형 완료! (${d.results.filter(r => r.ok).length}/${d.results.length} 성공)</div>
            <p class="text-[11px] text-[#166534]">틀린 문법 노드는 스마트 세션 보강 큐에 자동 반영되었습니다.</p>
            <button onclick="${on(() => startPatternDrill(set.id))}" class="btn-3d btn-green w-full py-2.5 rounded-2xl text-xs font-black">🔁 다시 도전하기</button>
          </div>
        `}

        ${d.results.length ? `
          <div class="space-y-2">
            ${d.results.map(r => `
              <div class="bg-white border-2 ${r.ok ? 'border-[#86EFAC]' : 'border-[#FCA5A5]'} rounded-2xl p-3 text-xs space-y-1">
                <div class="flex items-center justify-between gap-2">
                  <span class="font-black ${r.ok ? 'text-[#15803D]' : 'text-[#DC2626]'}">${r.ok ? '✅' : '❌'} ${escapeHtml(r.cue)}</span>
                  <button onclick="${on(() => playPhraseAudio(r.expected, 'it-IT', 0.95))}" class="btn-3d btn-sm-touch btn-white w-7 h-7 rounded-lg text-xs">🔊</button>
                </div>
                <p class="text-[#475569]">내 답: <strong>${escapeHtml(r.userText)}</strong></p>
                <p class="text-[#1899D6] font-bold">모범: ${escapeHtml(r.expected)}</p>
                <p class="text-[11px] text-[#64748B]">💡 ${escapeHtml(r.note)}</p>
              </div>
            `).join('')}
          </div>
        ` : ''}
      </div>
    `;
  }

  // ==========================================================================
  // 10. 롤플레잉 리캐스팅(Recasting) 몰입 모드 + 종료 후 지연 교정 리포트
  // ==========================================================================
  window.toggleRoleplayImmersionMode = () => {
    ui.roleplayImmersionMode = !ui.roleplayImmersionMode;
    sound.playTap();
    showToast(ui.roleplayImmersionMode
      ? '🎭 몰입 리캐스팅 ON: 대화 중 교정을 숨기고 세션 종료 후 한꺼번에 리포트를 제공합니다.'
      : '💡 즉시 코칭 모드: 매 턴마다 발음·문법 피드백을 바로 표시합니다.');
  };

  window.openRoleplayReportModal = () => {
    sound.playTap();
    ui.roleplayReportOpen = true;
    render();
  };

  window.pushRoleplayErrorsToQueue = () => {
    ensureAdaptiveState();
    const langId = state.activeLang;
    let added = 0;
    (ui.roleplayHistory || []).forEach(m => {
      if (m.role !== 'ai') return;
      if (langId === 'it' && Array.isArray(m.errorTags) && m.errorTags.length) {
        m.errorTags.forEach(tag => {
          if (IT_GRAMMAR_GRAPH[tag]) {
            state.remediationQueue.it.push({ errorTag: tag, excludeId: null });
            added++;
          }
        });
      }
      if (m.betterExpression) {
        savePhraseToVocab({
          lang: langId,
          target: m.betterExpression,
          ko: m.betterExpressionKo || '롤플레잉 추천 표현',
          tip: m.betterReason || m.correction || ''
        });
      }
    });
    state.remediationQueue.it = (state.remediationQueue.it || []).slice(-6);
    saveState();
    ui.roleplayReportOpen = false;
    showToast(added > 0 ? `약점 문법 ${added}개와 추천 표현을 복습 큐에 반영했습니다! 🧠` : '추천 표현을 단어장에 저장했습니다! ⭐');
  };

  // 기존 sendVoiceRoleplayAudio 확장: 리캐스팅(Recasting) 오류 태그 자동 분석 & 몰입 모드 연동
  const origSendVoiceRoleplayAudio = window.sendVoiceRoleplayAudio || sendVoiceRoleplayAudio;
  async function enhancedSendVoiceRoleplayAudio(audio) {
    const beforeLen = ui.roleplayHistory.length;
    await origSendVoiceRoleplayAudio(audio);

    // 방금 추가된 AI 턴에 대해 이탈리아어 오류 태그를 로컬 진단해 리포트용 메타 부착
    const aiMsg = ui.roleplayHistory[ui.roleplayHistory.length - 1];
    const userMsg = ui.roleplayHistory[beforeLen];
    if (aiMsg && aiMsg.role === 'ai' && !aiMsg.isError && state.activeLang === 'it') {
      const refText = aiMsg.betterExpression || userMsg?.target || '';
      const info = analyzeItalianGrammarNodes(refText);
      const hasIssue = !aiMsg.alreadyNatural && ((aiMsg.pronScore > 0 && aiMsg.pronScore < 82) || !!aiMsg.betterExpression);
      aiMsg.errorTags = hasIssue ? info.nodes.slice(0, 2) : [];
      if (hasIssue && aiMsg.errorTags.length) {
        updateItalianNodeMastery(aiMsg.errorTags, false, aiMsg.errorTags[0], null);
      } else if (aiMsg.pronScore >= 85) {
        updateItalianNodeMastery(info.nodes, true);
      }
      if (ui.roleplayMissions?.length && ui.roleplayMissions.every(ms => ms.done) && ui.roleplayImmersionMode) {
        showToast('🎉 모든 미션 완료! 상단 [📊 세션 리포트]에서 종합 교정을 확인하세요.');
      }
      render();
    }
  }
  window.sendVoiceRoleplayAudio = enhancedSendVoiceRoleplayAudio;

  function renderRoleplayReportModal() {
    if (!ui.roleplayReportOpen) return '';
    const lang = getLangData();
    const turns = [];
    for (let i = 0; i < (ui.roleplayHistory || []).length; i++) {
      const m = ui.roleplayHistory[i];
      if (m.role === 'user' && ui.roleplayHistory[i + 1]?.role === 'ai') {
        turns.push({ user: m, ai: ui.roleplayHistory[i + 1] });
      }
    }
    const scores = turns.map(t => t.ai.pronScore).filter(s => typeof s === 'number' && s > 0);
    const avgScore = scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null;
    const allTags = [...new Set(turns.flatMap(t => t.ai.errorTags || []))];

    return `
      <div class="fixed inset-0 z-50 bg-black/55 flex items-end sm:items-center justify-center p-0 sm:p-4" onclick="if(event.target===this){ui.roleplayReportOpen=false;render();}">
        <div class="bg-white w-full max-w-[520px] rounded-t-3xl sm:rounded-3xl p-5 max-h-[88dvh] overflow-y-auto space-y-4 animate-pop safe-bottom" onclick="event.stopPropagation()">
          <div class="flex items-center justify-between pb-2 border-b border-[#F0F0F0]">
            <div>
              <h3 class="text-base font-black text-[#3C3C3C]">📊 롤플레잉 지연 교정 리포트</h3>
              <p class="text-[11px] text-[#64748B]">${lang.flag} ${lang.name} · 총 ${turns.length}턴 발화 분석${avgScore !== null ? ` · 평균 발음 ${avgScore}점` : ''}</p>
            </div>
            <button onclick="ui.roleplayReportOpen = false; render();" class="w-8 h-8 rounded-xl bg-[#F5F5F5] font-black text-sm">✕</button>
          </div>

          ${allTags.length ? `
            <div class="bg-[#FFF1F2] border border-[#FECDD3] rounded-2xl p-3 space-y-1.5">
              <div class="text-[11px] font-black text-[#BE123C]">🎯 이번 대화에서 발견된 집중 보강 문법</div>
              <div class="flex flex-wrap gap-1.5">
                ${allTags.map(tag => `<span class="px-2 py-0.5 rounded-lg bg-white border border-[#FECDD3] text-[10px] font-black text-[#BE123C]">${escapeHtml(IT_GRAMMAR_GRAPH[tag]?.label || tag)}</span>`).join('')}
              </div>
            </div>
          ` : ''}

          ${turns.length === 0 ? `
            <div class="text-center py-8 text-xs font-bold text-[#94A3B8]">아직 분석할 대화 턴이 없습니다. 먼저 롤플레잉으로 1턴 이상 말해 보세요!</div>
          ` : `
            <div class="space-y-2.5">
              ${turns.map((t, idx) => `
                <div class="bg-[#F8FAFC] border border-[#E2E8F0] rounded-2xl p-3 space-y-1.5 text-xs">
                  <div class="flex items-center justify-between gap-2">
                    <span class="font-black text-[#334155]">Turn ${idx + 1}</span>
                    ${t.ai.pronScore > 0 ? `<span class="px-2 py-0.5 rounded-lg text-[10px] font-black bg-[#DCFCE7] text-[#15803D]">발음 ${t.ai.pronScore}점</span>` : ''}
                  </div>
                  <p class="text-[#475569]">내 발화: <strong>${escapeHtml(t.user.target)}</strong></p>
                  ${t.ai.pronFeedback ? `<p class="text-[11px] text-[#166534]">🎙️ ${escapeHtml(t.ai.pronFeedback)}</p>` : ''}
                  ${t.ai.correction ? `<p class="text-[11px] text-[#92400E]">💡 ${escapeHtml(t.ai.correction)}</p>` : ''}
                  ${t.ai.betterExpression ? `
                    <div class="bg-white border border-[#FDE68A] rounded-xl p-2 flex items-center justify-between gap-2">
                      <div>
                        <p class="font-black text-[#3C3C3C]">✨ ${escapeHtml(t.ai.betterExpression)}</p>
                        ${t.ai.betterExpressionKo ? `<p class="text-[10px] text-[#64748B]">${escapeHtml(t.ai.betterExpressionKo)}</p>` : ''}
                      </div>
                      <button onclick="${on(() => playPhraseAudio(t.ai.betterExpression, lang.locale, 0.95))}" class="btn-3d btn-sm-touch btn-white w-8 h-8 rounded-lg text-xs shrink-0">🔊</button>
                    </div>
                  ` : ''}
                </div>
              `).join('')}
            </div>
          `}

          ${turns.length ? `
            <button onclick="pushRoleplayErrorsToQueue()" class="btn-3d btn-purple w-full py-3 rounded-2xl text-xs font-black">🧠 약점 문법 & 추천 표현을 복습 큐에 반영</button>
          ` : ''}
        </div>
      </div>
    `;
  }

  // AI 튜터 탭 확장 (4개 서브모드 + 몰입 리캐스팅 토글/리포트 버튼)
  const origRenderAiTutorTab = window.renderAiTutorTab || renderAiTutorTab;
  function enhancedRenderAiTutorTab() {
    ensureAdaptiveState();
    const subModes = [
      { id: 'chat', label: '💬 질문방' },
      { id: 'generator', label: '✨ 퀴즈' },
      { id: 'drill', label: '⚡ 4초 드릴' },
      { id: 'roleplay', label: '🎭 롤플레잉' }
    ];

    if (ui.aiSubMode === 'drill') {
      return `
        <div class="px-4 pt-4 pb-28 space-y-4">
          <div class="grid grid-cols-4 gap-1 bg-[#F1F5F9] p-1.5 rounded-2xl">
            ${subModes.map(sm => `
              <button onclick="switchAiSubMode('${sm.id}')" class="py-2 px-1 rounded-xl text-[11px] font-black ${ui.aiSubMode === sm.id ? 'bg-white text-[#7E22CE] shadow-sm' : 'text-[#64748B]'}">${sm.label}</button>
            `).join('')}
          </div>
          ${state.activeLang === 'it' ? renderPatternDrillSubView() : `
            <div class="bg-[#F8FAFC] border-2 border-[#E2E8F0] rounded-3xl p-5 text-center space-y-2">
              <div class="text-2xl">🇮🇹</div>
              <p class="text-sm font-black text-[#3C3C3C]">4초 패턴 변형 드릴은 현재 이탈리아어 전용입니다.</p>
              <button onclick="changeLanguage('it')" class="btn-3d btn-blue px-4 py-2 rounded-2xl text-xs font-black">🇮🇹 이탈리아어로 전환하기</button>
            </div>
          `}
        </div>
      `;
    }

    let html = origRenderAiTutorTab();
    // 상단 3열 서브탭을 4열로 교체
    html = html.replace(
      /<div class="grid grid-cols-3 gap-1\.5 bg-\[#F1F5F9\] p-1\.5 rounded-2xl">[\s\S]*?<\/div>/,
      `<div class="grid grid-cols-4 gap-1 bg-[#F1F5F9] p-1.5 rounded-2xl">
        ${subModes.map(sm => `
          <button onclick="switchAiSubMode('${sm.id}')" class="py-2 px-1 rounded-xl text-[11px] font-black ${ui.aiSubMode === sm.id ? 'bg-white text-[#7E22CE] shadow-sm' : 'text-[#64748B]'}">${sm.label}</button>
        `).join('')}
      </div>`
    );

    // 롤플레잉 모드일 때 몰입 리캐스팅 토글 + 세션 리포트 버튼 주입
    if (ui.aiSubMode === 'roleplay') {
      const rpExtraBtns = `
        <button onclick="toggleRoleplayImmersionMode()" class="px-2.5 py-1 rounded-xl border text-[11px] font-black ${ui.roleplayImmersionMode ? 'bg-[#FAF5FF] border-[#CE82FF] text-[#7E22CE]' : 'bg-white border-[#E2E8F0] text-[#64748B]'}">
          ${ui.roleplayImmersionMode ? '🎭 몰입 모드 ON (교정 숨김)' : '🎭 몰입 모드 OFF'}
        </button>
        <button onclick="openRoleplayReportModal()" class="px-2.5 py-1 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] text-[#92400E] text-[11px] font-black">
          📊 세션 리포트
        </button>
      `;
      html = html.replace(
        ">${ui.roleplayRate === 1.0 ? '⚡ 속도 1.0x (보통)' : '🐢 속도 0.8x (천천히)'}</button>",
        ">${ui.roleplayRate === 1.0 ? '⚡ 속도 1.0x (보통)' : '🐢 속도 0.8x (천천히)'}</button>" + rpExtraBtns
      );

      // 몰입 모드가 ON이면 대화 흐름 유지를 위해 중간 피드백/코칭 박스 숨김 (리포트 모달에서 일괄 확인)
      if (ui.roleplayImmersionMode) {
        html = html.replace(/<div class="bg-\[#F0FDF4\] border border-\[#BBF7D0\] rounded-2xl px-3 py-2[\s\S]*?<\/div>\s*<\/div>/g, '');
        html = html.replace(/<div class="bg-\[#FFFBEB\] border border-\[#FDE68A\] rounded-2xl px-3 py-2\.5[\s\S]*?<\/div>(?=\s*<div class="flex items-start gap-2">)/g, '');
      }
      html += renderRoleplayReportModal();
    }
    return html;
  }
  window.renderAiTutorTab = enhancedRenderAiTutorTab;

  // 백업/복원 JSON에 문법 숙달도와 보강 큐 포함
  const origBuildBackupJson = window.buildBackupJson || buildBackupJson;
  window.buildBackupJson = function enhancedBuildBackupJson() {
    const obj = JSON.parse(origBuildBackupJson());
    obj.grammarMastery = state.grammarMastery;
    obj.remediationQueue = state.remediationQueue;
    return JSON.stringify(obj, null, 2);
  };

  // 초기 렌더링 갱신
  render();
})();
