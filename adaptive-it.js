/**
 * ============================================================================
 * LingoPocket AI — 클린 통합 확장 모듈 v2.1
 * - 2중 발음 엔진(기기 TTS iOS 우회 + Gemini AI 원어민 음성 HTML5 Audio/WebAudio 백업 + 3종 진단)
 * - 3개국어(EN·IT·DE) 단계별 문법 게이트 + 오답 브랜칭 + 4단계 스캐폴딩
 * - 선청해 백체이닝 섀도잉 + 7초 타임어택 드릴(AI 무한 생성) + 리캐스팅 롤플레잉
 * ============================================================================
 */
(function initLingoPocketAdaptiveEngine() {
  if (window.__LP_ADAPTIVE_LOADED__) return;
  window.__LP_ADAPTIVE_LOADED__ = true;

  const DRILL_SECONDS = 7;

  // ==========================================================================
  // 0. 2중 발음 엔진 (기기 TTS 수정 + Gemini AI 원어민 음성 백업 + 3종 진단)
  // ==========================================================================
  const DEFAULT_TTS_MODELS = [
    'gemini-2.5-flash-preview-tts',
    'gemini-2.5-pro-preview-tts'
  ];
  const ttsBlobCache = new Map(); // "locale|text" -> { url, bytes, mimeType, model }
  // 한도 초과(429)·없는 모델(404)은 정해진 시간까지 다시 부르지 않음 (새로고침해도 유지)
  const TTS_BLOCK_KEY = 'lingopocket_tts_blocked_v1';
  const ttsBlockedModels = (() => {
    try {
      const raw = JSON.parse(localStorage.getItem(TTS_BLOCK_KEY) || '{}');
      const now = Date.now();
      const out = {};
      Object.entries(raw).forEach(([m, until]) => { if (Number(until) > now) out[m] = Number(until); });
      return out;
    } catch (e) { return {}; }
  })();
  function blockTtsModel(model, ms) {
    ttsBlockedModels[model] = Date.now() + ms;
    try { localStorage.setItem(TTS_BLOCK_KEY, JSON.stringify(ttsBlockedModels)); } catch (e) {}
  }
  function msUntilQuotaReset() {
    try { if (typeof msUntilPacificMidnight === 'function') return Math.max(60000, msUntilPacificMidnight()); } catch (e) {}
    return 6 * 3600000;
  }
  let discoveredTtsModels = null;
  let activeAiBufSource = null;

  const sharedTtsAudio = new Audio();
  sharedTtsAudio.playsInline = true;

  function isIOSDevice() {
    return /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  function setAudioDiag(msg, ok = null) {
    ui.audioDiag = { msg: String(msg || ''), ok, at: Date.now() };
    if (ui.aiModal) render();
  }

  function stopAiTtsPlayback() {
    try { sharedTtsAudio.pause(); } catch (e) {}
    if (activeAiBufSource) {
      try { activeAiBufSource.stop(); } catch (e) {}
      try { activeAiBufSource.disconnect(); } catch (e) {}
      activeAiBufSource = null;
    }
  }

  // 사용자 터치 안에서 동기적으로 AudioContext 잠금 해제 (iOS 비동기 재생 보장)
  function primeAudioSync() {
    try { sound.setAudioSession('playback'); } catch (e) {}
    if (!sound.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) {
        try { sound.ctx = new AC(); } catch (e) {}
      }
    }
    if (sound.ctx) {
      if (sound.ctx.state === 'suspended' || sound.ctx.state === 'interrupted') {
        sound.ctx.resume().catch(() => {});
      }
      try {
        const silent = sound.ctx.createBuffer(1, 1, 22050);
        const src = sound.ctx.createBufferSource();
        src.buffer = silent;
        src.connect(sound.ctx.destination);
        src.start(0);
      } catch (e) {}
    }
    sound.speechUnlocked = true;
  }

  function base64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function buildWavBlobFromBytes(bytes, mimeType) {
    const isRiff = bytes.length > 44 &&
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
    if (isRiff) {
      return new Blob([bytes], { type: 'audio/wav' });
    }
    const rateMatch = /rate=(\d+)/i.exec(String(mimeType || ''));
    const sampleRate = rateMatch ? Math.max(8000, Math.min(48000, Number(rateMatch[1]))) : 24000;
    const dataLen = bytes.byteLength;
    const header = new ArrayBuffer(44);
    const v = new DataView(header);
    const ws = (pos, s) => { for (let i = 0; i < s.length; i++) v.setUint8(pos + i, s.charCodeAt(i)); };
    ws(0, 'RIFF');
    v.setUint32(4, 36 + dataLen, true);
    ws(8, 'WAVE');
    ws(12, 'fmt ');
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true);
    v.setUint16(22, 1, true);
    v.setUint32(24, sampleRate, true);
    v.setUint32(28, sampleRate * 2, true);
    v.setUint16(32, 2, true);
    v.setUint16(34, 16, true);
    ws(36, 'data');
    v.setUint32(40, dataLen, true);
    return new Blob([header, bytes], { type: 'audio/wav' });
  }

  async function discoverTtsModels(apiKey) {
    if (Array.isArray(discoveredTtsModels)) return discoveredTtsModels;
    try {
      const res = await fetchWithTimeout('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', {
        headers: { 'x-goog-api-key': apiKey }
      }, 8000);
      if (res.ok) {
        const data = await res.json();
        const found = (data.models || [])
          .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
          .map(m => String(m.name || '').replace(/^models\//, ''))
          .filter(id => /tts/i.test(id) && !/live|embedding/i.test(id));
        discoveredTtsModels = [...new Set([...found, ...DEFAULT_TTS_MODELS])];
        return discoveredTtsModels;
      }
    } catch (e) {}
    return DEFAULT_TTS_MODELS;
  }

  async function requestGeminiTtsEntry(text, locale) {
    const apiKey = String(state.geminiApiKey || '').trim();
    if (!apiKey) throw new Error('Gemini API 키가 없습니다');

    const allModels = await discoverTtsModels(apiKey);
    const now = Date.now();
    const candidates = allModels.filter(m => !(ttsBlockedModels[m] && ttsBlockedModels[m] > now));
    if (!candidates.length) throw new Error('사용 가능한 AI 음성 모델이 없습니다 (오디오 초기화를 눌러 주세요)');

    let lastErr = null;
    for (const model of candidates) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const payload = {
        contents: [{ role: 'user', parts: [{ text: String(text) }] }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } }
          }
        }
      };

      try {
        const res = await fetchWithTimeout(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify(payload)
        }, 18000);

        if (!res.ok) {
          const body = await res.text().catch(() => '');
          let msg = `HTTP ${res.status}`;
          try { msg = `HTTP ${res.status}: ${JSON.parse(body)?.error?.message || ''}`.slice(0, 140); } catch (e) {}
          if (res.status === 404 || res.status === 403) blockTtsModel(model, 24 * 3600000);
          if (res.status === 429) {
            // 하루 한도(PerDay) 초과면 다음 날 초기화까지, 분당 한도면 1분만 쉼
            const perDay = /per ?day|perday|daily|RequestsPerDay/i.test(body) || !/per ?minute|perminute/i.test(body);
            blockTtsModel(model, perDay ? msUntilQuotaReset() : 60000);
          }
          lastErr = new Error(`${model} 실패 (${msg})`);
          continue;
        }

        const json = await res.json();
        const parts = json?.candidates?.[0]?.content?.parts || [];
        const audioPart = parts.find(p => p?.inlineData?.data);
        if (!audioPart) {
          lastErr = new Error(`${model} 응답에 오디오 없음`);
          continue;
        }

        const mimeType = audioPart.inlineData.mimeType || 'audio/l16;rate=24000';
        const bytes = base64ToBytes(audioPart.inlineData.data);
        const wavBlob = buildWavBlobFromBytes(bytes, mimeType);
        return { url: URL.createObjectURL(wavBlob), bytes, mimeType, model };
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr || new Error('AI 음성 생성 실패');
  }

  async function playViaWebAudioFallback(entry, rate) {
    if (!sound.ctx) throw new Error('AudioContext 미지원');
    if (sound.ctx.state !== 'running') {
      try { await sound.ctx.resume(); } catch (e) {}
    }
    const bytes = entry.bytes;
    const isRiff = bytes.length > 44 &&
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
    const rateMatch = /rate=(\d+)/i.exec(String(entry.mimeType || ''));
    const sampleRate = rateMatch ? Math.max(8000, Math.min(48000, Number(rateMatch[1]))) : 24000;
    const offset = isRiff ? 44 : 0;
    const count = Math.floor((bytes.byteLength - offset) / 2);
    const view = new DataView(bytes.buffer, bytes.byteOffset + offset, count * 2);
    const buf = sound.ctx.createBuffer(1, count, sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < count; i++) ch[i] = view.getInt16(i * 2, true) / 32768;

    const src = sound.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = Math.max(0.55, Math.min(1.4, Number(rate) || 1.0));
    src.connect(sound.ctx.destination);
    activeAiBufSource = src;
    src.onended = () => { if (activeAiBufSource === src) activeAiBufSource = null; };
    src.start(0);
  }

  const TTS_CACHE_NAME = 'lingopocket-ai-tts-v1';
  function ttsCacheUrl(key) { return `${location.origin}/__lp_ai_tts__/${encodeURIComponent(key)}`; }
  async function loadPersistedTts(key) {
    try {
      if (!('caches' in window)) return null;
      const cache = await caches.open(TTS_CACHE_NAME);
      const res = await cache.match(ttsCacheUrl(key));
      if (!res) return null;
      const blob = await res.blob();
      const bytes = new Uint8Array(await blob.arrayBuffer());
      return { url: URL.createObjectURL(blob), bytes, mimeType: res.headers.get('x-lp-mime') || 'audio/wav', model: res.headers.get('x-lp-model') || '저장본' };
    } catch (e) { return null; }
  }
  async function persistTts(key, entry) {
    try {
      if (!('caches' in window)) return;
      const blob = await (await fetch(entry.url)).blob();
      const cache = await caches.open(TTS_CACHE_NAME);
      await cache.put(ttsCacheUrl(key), new Response(blob, { headers: { 'content-type': 'audio/wav', 'x-lp-mime': entry.mimeType || 'audio/wav', 'x-lp-model': entry.model || '' } }));
    } catch (e) {}
  }

  async function playViaAiAudio(text, locale, rate, token) {
    primeAudioSync();
    const key = `${locale}|${String(text).trim()}`;
    let entry = ttsBlobCache.get(key);
    let labelModel = '캐시';

    if (!entry) {
      entry = await loadPersistedTts(key);
      if (entry) labelModel = '저장본';
    }
    if (!entry) {
      entry = await requestGeminiTtsEntry(text, locale);
      labelModel = entry.model;
      persistTts(key, entry);
      if (ttsBlobCache.size >= 50) {
        const firstKey = ttsBlobCache.keys().next().value;
        const old = ttsBlobCache.get(firstKey);
        if (old?.url) { try { URL.revokeObjectURL(old.url); } catch (e) {} }
        ttsBlobCache.delete(firstKey);
      }
      ttsBlobCache.set(key, entry);
    }

    if (token !== null && token !== sound.speakToken) return false;
    stopAiTtsPlayback();

    const safeRate = Math.max(0.55, Math.min(1.4, Number(rate) || 1.0));
    let playedBy = 'Audio';
    try {
      sharedTtsAudio.src = entry.url;
      sharedTtsAudio.playbackRate = safeRate;
      sharedTtsAudio.currentTime = 0;
      await sharedTtsAudio.play();
    } catch (e) {
      playedBy = 'WebAudio';
      await playViaWebAudioFallback(entry, safeRate);
    }

    sound.lastStatus = { ok: true, locale, voice: `AI (${labelModel})`, at: Date.now() };
    setAudioDiag(`✅ AI 음성 재생됨 (${labelModel} · ${playedBy})`, true);
    return true;
  }

  function playViaDeviceTts(text, locale, rate, token, allowAiFallback) {
    if (!('speechSynthesis' in window)) {
      if (allowAiFallback) {
        playViaAiAudio(text, locale, rate, token).catch(e => setAudioDiag(`⚠️ 기기 미지원 + ${e.message}`, false));
      } else {
        setAudioDiag('⚠️ 이 브라우저는 내장 음성(speechSynthesis)을 지원하지 않습니다.', false);
      }
      return;
    }

    const synth = window.speechSynthesis;
    const ios = isIOSDevice();

    const launch = (useVoiceObj) => {
      if (token !== sound.speakToken) return;
      const u = new SpeechSynthesisUtterance(String(text));
      u.lang = locale;
      u.rate = Math.max(0.5, Math.min(1.5, Number(rate) || 1.0));
      u.volume = 1.0;

      let chosenName = '(OS 기본 음성)';
      if (useVoiceObj) {
        const list = sound.voicesFor(locale);
        const v = list.find(x => x.localService) || list[0];
        if (v) { u.voice = v; chosenName = v.name; }
      }

      let started = false;
      let done = false;
      clearTimeout(sound.watchdog);

      const onFail = (why) => {
        if (token !== sound.speakToken || done) return;
        done = true;
        if (allowAiFallback && String(state.geminiApiKey || '').trim()) {
          setAudioDiag(`기기 발음 응답 없음(${why}) → AI 원어민 음성으로 전환 중...`, null);
          playViaAiAudio(text, locale, rate, token).catch(e => setAudioDiag(`⚠️ 기기(${why}) + AI(${e.message}) 모두 실패`, false));
        } else {
          sound.lastStatus = { ok: false, locale, error: why, at: Date.now() };
          setAudioDiag(`⚠️ 기기 발음 실패 (${why}) · ${chosenName}`, false);
        }
      };

      u.onstart = () => {
        started = true;
        clearTimeout(sound.watchdog);
        sound.lastStatus = { ok: true, locale, voice: chosenName, at: Date.now() };
        setAudioDiag(`✅ 기기 발음 재생됨 (${chosenName})`, true);
      };
      u.onend = () => { done = true; clearTimeout(sound.watchdog); };
      u.onerror = (e) => {
        const err = e?.error || 'error';
        if (err === 'interrupted' || err === 'canceled') return;
        onFail(err);
      };

      sound.currentUtter = u;
      try { if (synth.paused) synth.resume(); } catch (e) {}
      try { synth.speak(u); } catch (e) { onFail('exception'); return; }

      sound.watchdog = setTimeout(() => {
        if (token !== sound.speakToken || started || done) return;
        try { synth.cancel(); } catch (e) {}
        onFail('timeout');
      }, 2000);
    };

    if (synth.speaking || synth.pending) {
      try { synth.cancel(); } catch (e) {}
      setTimeout(() => launch(!ios), 80);
    } else {
      launch(!ios);
    }
  }

  function patchAudioEngine() {
    if (typeof sound === 'undefined' || !sound) return;

    sound.unlock = primeAudioSync;

    const origStop = sound.stop.bind(sound);
    sound.stop = function patchedStop() {
      stopAiTtsPlayback();
      origStop();
    };

    sound.voicesFor = function patchedVoicesFor(locale) {
      if ('speechSynthesis' in window) {
        const fresh = window.speechSynthesis.getVoices() || [];
        if (fresh.length) this.voices = fresh;
      }
      const norm = v => String(v.lang || '').replace('_', '-').toLowerCase();
      const lc = String(locale || '').toLowerCase();
      const base = lc.split('-')[0];
      const exact = this.voices.filter(v => norm(v) === lc);
      const pool = exact.length ? exact : this.voices.filter(v => norm(v).startsWith(base));
      const good = GOOD_VOICE_NAMES[base];
      const ios = isIOSDevice();

      const score = v => {
        const name = `${v.name} ${v.voiceURI || ''}`;
        let sc = 0;
        if (NOVELTY_VOICE_RE.test(name)) sc -= 15;
        if (ELOQUENCE_VOICE_RE.test(name)) sc -= 3;
        if (v.localService) sc += 5;
        if (v.default) sc += 1.5;
        if (good && good.test(name)) sc += 2.5;
        if (!ios && /google/i.test(name)) sc += 1.5;
        if (ios && /siri/i.test(name) && !v.localService) sc -= 4;
        if (norm(v) === lc) sc += 1;
        return sc;
      };

      return pool
        .filter(v => !NOVELTY_VOICE_RE.test(`${v.name} ${v.voiceURI || ''}`))
        .map(v => ({ v, sc: score(v) }))
        .sort((a, b) => b.sc - a.sc)
        .map(x => x.v);
    };

    sound.speak = function patchedSpeak(text, locale, rate = 1.0) {
      if (!text) return;
      ensureAdaptiveState();
      primeAudioSync();
      stopAiTtsPlayback();
      clearTimeout(sound.watchdog);

      const token = ++sound.speakToken;
      const mode = state.ttsMode || 'auto';
      const hasGemini = !!String(state.geminiApiKey || '').trim();
      // 문장 조립 퀴즈의 1단어 칩 터치는 AI 한도를 쓰지 않고 기기 발음으로 즉시 처리
      const isSingleWordTap = !!ui.lesson && String(text).trim().split(/\s+/).length <= 1;

      if (mode === 'ai' && hasGemini && !isSingleWordTap) {
        if ('speechSynthesis' in window) {
          try { window.speechSynthesis.cancel(); } catch (e) {}
        }
        setAudioDiag('🎙️ AI 원어민 음성 불러오는 중...', null);
        playViaAiAudio(text, locale, rate, token).catch(err => {
          // 퀴즈 화면을 가리는 빨간 토스트 제거 → 설정 진단 칸에만 기록하고 기기 발음으로 자동 전환
          setAudioDiag(`⚠️ AI 음성 오류: ${err.message}`, false);
          if (token === sound.speakToken) {
            playViaDeviceTts(text, locale, rate, token, false);
          }
        });
        return;
      }

      const noDeviceVoice = !(sound.voicesFor(locale) || []).length;
      playViaDeviceTts(text, locale, rate, token, mode === 'auto' && hasGemini && !isSingleWordTap && noDeviceVoice);
    };

    if (typeof voiceRec !== 'undefined' && voiceRec && typeof voiceRec.cleanupHardware === 'function') {
      const origCleanup = voiceRec.cleanupHardware.bind(voiceRec);
      voiceRec.cleanupHardware = function patchedCleanup() {
        origCleanup();
        setTimeout(() => {
          try { sound.setAudioSession('playback'); } catch (e) {}
          try {
            if ('speechSynthesis' in window && window.speechSynthesis.paused) {
              window.speechSynthesis.resume();
            }
          } catch (e) {}
        }, 180);
      };
    }

    window.setTtsMode = (mode) => {
      if (!['auto', 'ai', 'device'].includes(mode)) return;
      if (mode === 'ai' && !String(state.geminiApiKey || '').trim()) {
        showToast('AI 원어민 음성은 무료 Gemini API 키를 먼저 저장해 주세요.', 'error');
        return;
      }
      state.ttsMode = mode;
      saveState();
      sound.playTap();
      render();
    };

    window.resetAudioEngine = () => {
      try {
        sound.stop();
        sound.failedVoices.clear();
        sound.warnedLocales.clear();
        Object.keys(ttsBlockedModels).forEach(k => { if (ttsBlockedModels[k] - Date.now() < 600000) delete ttsBlockedModels[k]; }); // 하루 한도 초과 기록은 초기화해도 유지 (버튼으로 한도가 다시 생기지 않음)
        discoveredTtsModels = null;
        if (sound.ctx) {
          try { sound.ctx.close(); } catch (e) {}
          sound.ctx = null;
        }
        primeAudioSync();
        if ('speechSynthesis' in window) {
          window.speechSynthesis.cancel();
          if (window.speechSynthesis.paused) window.speechSynthesis.resume();
          sound.voices = window.speechSynthesis.getVoices() || [];
        }
        const ld = getLangData(state.activeLang);
        sound.speak(TTS_TEST_SENTENCES[state.activeLang] || 'Hello!', ld.locale, 1.0);
        showToast('🔄 오디오·발음 엔진을 초기화했습니다!');
      } catch (e) {
        showToast('오디오 초기화 중 오류가 발생했습니다.', 'error');
      }
    };

    window.testBeepSound = () => {
      primeAudioSync();
      if (!sound.ctx) {
        setAudioDiag('⚠️ 이 브라우저는 Web Audio를 지원하지 않습니다.', false);
        return;
      }
      const prevMuted = sound.muted;
      sound.muted = false;
      sound.playTone([523.25, 783.99], [0.14, 0.25], 'sine', 0.28);
      sound.muted = prevMuted;
      setAudioDiag(`🔔 삐 소리 전송됨 (AudioContext: ${sound.ctx.state} · 음소거: ${prevMuted ? '켜짐' : '꺼짐'}). 안 들리면 측면 무음 스위치·볼륨·블루투스를 확인하세요.`, sound.ctx.state === 'running');
    };

    window.testDeviceTtsDirect = () => {
      primeAudioSync();
      const ld = getLangData(state.activeLang);
      const token = ++sound.speakToken;
      setAudioDiag(`📱 기기 내장 발음 테스트 중 (${ld.locale})...`, null);
      playViaDeviceTts(TTS_TEST_SENTENCES[state.activeLang] || 'Hello!', ld.locale, 1.0, token, false);
    };

    window.testAiTtsDirect = () => {
      primeAudioSync();
      Object.keys(ttsBlockedModels).forEach(k => { if (ttsBlockedModels[k] - Date.now() < 600000) delete ttsBlockedModels[k]; }); // 하루 한도 초과 기록은 초기화해도 유지 (버튼으로 한도가 다시 생기지 않음)
      discoveredTtsModels = null;
      const ld = getLangData(state.activeLang);
      const token = ++sound.speakToken;
      setAudioDiag(`🎙️ AI 원어민 발음 요청 중 (${ld.locale})...`, null);
      playViaAiAudio(TTS_TEST_SENTENCES[state.activeLang] || 'Hello!', ld.locale, 1.0, token)
        .catch(err => setAudioDiag(`⚠️ AI 발음 실패: ${err.message}`, false));
    };
  }
  patchAudioEngine();

  const origRenderAiSettingsModal = window.renderAiSettingsModal || renderAiSettingsModal;
  window.renderAiSettingsModal = function enhancedRenderAiSettingsModal() {
    ensureAdaptiveState();
    let html = origRenderAiSettingsModal();
    if (!html) return html;
    const anchor = '<div class="font-black">🔊 원어민 발음 테스트</div>';
    if (html.includes(anchor)) {
      const m = state.ttsMode || 'auto';
      const hasGem = !!String(state.geminiApiKey || '').trim();
      const d = ui.audioDiag;
      const panel = `
        <div class="bg-white border-2 border-[#7DD3FC] rounded-2xl p-2.5 space-y-2 mb-2">
          <div class="text-[11px] font-black text-[#0C4A6E]">🩺 1초 소리 원인 진단 (순서대로 눌러보세요)</div>
          <div class="grid grid-cols-3 gap-1.5">
            <button onclick="testBeepSound()" class="btn-3d btn-sm-touch btn-gold py-1.5 rounded-xl text-[10px] font-black">🔔 1. 삐 소리</button>
            <button onclick="testDeviceTtsDirect()" class="btn-3d btn-sm-touch btn-white py-1.5 rounded-xl text-[10px] font-black">📱 2. 기기 발음</button>
            <button onclick="testAiTtsDirect()" class="btn-3d btn-sm-touch btn-purple py-1.5 rounded-xl text-[10px] font-black">🎙️ 3. AI 발음</button>
          </div>
          ${d ? `<div class="text-[11px] font-bold leading-snug ${d.ok === true ? 'text-[#15803D]' : d.ok === false ? 'text-[#DC2626]' : 'text-[#0369A1]'}">${escapeHtml(d.msg)}</div>` : '<div class="text-[10px] text-[#64748B]">1번부터 누르면 기기 문제인지, 브라우저/API 문제인지 바로 표시됩니다.</div>'}
        </div>
        <div class="flex items-center justify-between gap-2">
          <div class="font-black">🔊 원어민 발음 엔진 & 테스트</div>
          <button onclick="resetAudioEngine()" class="btn-3d btn-sm-touch btn-blue px-2.5 py-1 rounded-xl text-[10px] font-black">🔄 오디오 초기화</button>
        </div>
        <div class="grid grid-cols-3 gap-1 bg-white/80 p-1 rounded-xl border border-[#BAE6FD]">
          <button onclick="setTtsMode('auto')" class="py-1.5 px-1 rounded-lg text-[10px] font-black ${m === 'auto' ? 'bg-[#1CB0F6] text-white' : 'text-[#0369A1]'}">🔄 자동(추천)</button>
          <button onclick="setTtsMode('ai')" class="py-1.5 px-1 rounded-lg text-[10px] font-black ${m === 'ai' ? 'bg-[#7E22CE] text-white' : 'text-[#6B21A8]'}">🎙️ AI 원어민</button>
          <button onclick="setTtsMode('device')" class="py-1.5 px-1 rounded-lg text-[10px] font-black ${m === 'device' ? 'bg-[#334155] text-white' : 'text-[#64748B]'}">📱 기기 내장</button>
        </div>
        <p class="text-[10px] text-[#0369A1] leading-snug">
          ${m === 'ai'
            ? '🎙️ 기기 TTS를 우회해 Gemini 원어민 음성을 직접 재생합니다.'
            : m === 'auto'
              ? (hasGem ? '🔄 기기 발음이 2초 안에 안 나오면 자동으로 AI 원어민 음성으로 전환됩니다.' : '💡 Gemini API 키를 연결하면 기기 발음이 안 날 때 AI 원어민 음성으로 자동 복구됩니다.')
              : '📱 기기 내장 speechSynthesis만 사용합니다.'}
        </p>
      `;
      html = html.replace(anchor, panel);
    }
    return html;
  };

  // ==========================================================================
  // 1. 3개국어(EN / IT / DE) 문법 의존성 그래프 & 상태 초기화
  // ==========================================================================
  const GRAMMAR_GRAPHS = {
    en: {
      EN_BASIC_REQUEST:  { prereqs: [], threshold: 0.75, stage: 1, label: '기본 어순·정중 요청', icon: '☕', desc: 'Can I / Could I / Would like 기본 주문·문의' },
      EN_PREP_PHRASE:    { prereqs: ['EN_BASIC_REQUEST'], threshold: 0.75, stage: 2, label: '핵심 전치사·수량', icon: '🧭', desc: 'in/on/at/under/instead of/due to 정확한 결합' },
      EN_PAST_TENSE:     { prereqs: ['EN_BASIC_REQUEST'], threshold: 0.75, stage: 2, label: '과거·진행 시제', icon: '⏪', desc: 'did/was/were 및 불규칙 과거 사건 서술' },
      EN_PERFECT:        { prereqs: ['EN_PAST_TENSE'], threshold: 0.80, stage: 3, label: '현재완료·완료진행', icon: '⏳', desc: 'have p.p. / have been -ing + since/for' },
      EN_MODALS_NUANCE:  { prereqs: ['EN_PERFECT', 'EN_PREP_PHRASE'], threshold: 0.80, stage: 4, label: '조동사 뉘앙스', icon: '🎯', desc: 'would/could/should have p.p., Would you mind' },
      EN_COMPLEX_CLAUSE: { prereqs: ['EN_MODALS_NUANCE'], threshold: 0.85, stage: 5, label: '가정법·관계절 복문', icon: '🧠', desc: 'If I were / whether / 관계대명사 복문 전개' }
    },
    it: {
      IT_ART_GENDER:    { prereqs: [], threshold: 0.75, stage: 1, label: '관사·성수 일치', icon: '🏷️', desc: 'il/lo/la/un/una + 명사·형용사 어미 일치' },
      IT_PRESENT:       { prereqs: ['IT_ART_GENDER'], threshold: 0.75, stage: 2, label: '현재형·정중요청', icon: '☕', desc: '핵심 동사 현재형 + Vorrei/Scusi/Può' },
      IT_PREP_CONTRACT: { prereqs: ['IT_ART_GENDER'], threshold: 0.75, stage: 2, label: '전치사 축약', icon: '🧭', desc: 'al/alla/del/nella/sul/dal 장소·소유 결합' },
      IT_PASSATO:       { prereqs: ['IT_PRESENT'], threshold: 0.80, stage: 3, label: '근과거(avere/essere)', icon: '⏪', desc: '완료된 과거 사건 + 이동·재귀동사 essere 일치' },
      IT_IMPERFETTO:    { prereqs: ['IT_PASSATO'], threshold: 0.80, stage: 3, label: '반과거(배경·습관)', icon: '🎞️', desc: 'ero/avevo/andavo 과거 상태·습관 묘사' },
      IT_CLITICS:       { prereqs: ['IT_PREP_CONTRACT', 'IT_PASSATO'], threshold: 0.80, stage: 4, label: '목적격·장소 대명사', icon: '🔗', desc: 'lo/la/gli/ci/ne 문장 축약 구사' },
      IT_COMPLEX:       { prereqs: ['IT_IMPERFETTO', 'IT_CLITICS'], threshold: 0.85, stage: 5, label: '조건법·접속법 복문', icon: '🧠', desc: '가정·불확실성·복합 대명사(glielo, me ne)' }
    },
    de: {
      DE_GENDER_CASE:   { prereqs: [], threshold: 0.75, stage: 1, label: '성별·1/4격 관사', icon: '🏷️', desc: 'der/die/das/den/einen 명사 성별과 4격 변화' },
      DE_PRESENT_MODAL: { prereqs: ['DE_GENDER_CASE'], threshold: 0.75, stage: 2, label: '현재형·화법조동사', icon: '🥨', desc: 'können/möchten/müssen 2위 + 동사원형 문미' },
      DE_DATIVE_PREP:   { prereqs: ['DE_GENDER_CASE'], threshold: 0.75, stage: 2, label: '3격·전치사 축약', icon: '🧭', desc: 'mit/zu/bei/seit + 3격, zum/zur/im/am 축약' },
      DE_SEPARABLE:     { prereqs: ['DE_PRESENT_MODAL'], threshold: 0.80, stage: 3, label: '분리동사 어순', icon: '✂️', desc: 'abfahren/umsteigen/ankommen 전철 문장 끝 분리' },
      DE_PERFEKT:       { prereqs: ['DE_PRESENT_MODAL', 'DE_DATIVE_PREP'], threshold: 0.80, stage: 3, label: '현재완료(haben/sein)', icon: '⏪', desc: '이동·변화 동사 sein 결합 + 과거분사 문미' },
      DE_SUBORDINATE:   { prereqs: ['DE_SEPARABLE', 'DE_PERFEKT'], threshold: 0.80, stage: 4, label: '부문장 동사 후치', icon: '🔗', desc: 'weil/dass/wenn/ob 종속절 정동사 맨 끝 배치' },
      DE_KONJUNKTIV:    { prereqs: ['DE_SUBORDINATE'], threshold: 0.85, stage: 5, label: '접속법 II·정중 가정', icon: '🧠', desc: 'hätte/wäre/würde/könnten 정중 요청과 가정' }
    }
  };

  function buildDefaultMastery(langId) {
    const graph = GRAMMAR_GRAPHS[langId] || {};
    const out = {};
    Object.entries(graph).forEach(([id, cfg]) => {
      out[id] = cfg.stage === 1 ? 0.25 : cfg.stage === 2 ? 0.15 : 0.0;
    });
    return out;
  }

  function ensureAdaptiveState() {
    if (!['auto', 'ai', 'device', 'web'].includes(state.ttsMode)) state.ttsMode = 'auto';
    if (!state.grammarMastery || typeof state.grammarMastery !== 'object') state.grammarMastery = {};
    if (!state.remediationQueue || typeof state.remediationQueue !== 'object') state.remediationQueue = {};
    if (!state.customDrills || typeof state.customDrills !== 'object') state.customDrills = {};

    LANG_IDS.forEach(l => {
      const def = buildDefaultMastery(l);
      if (!state.grammarMastery[l] || typeof state.grammarMastery[l] !== 'object') {
        state.grammarMastery[l] = { ...def };
      } else {
        Object.keys(def).forEach(k => {
          if (typeof state.grammarMastery[l][k] !== 'number' || Number.isNaN(state.grammarMastery[l][k])) {
            state.grammarMastery[l][k] = def[k];
          }
        });
      }
      if (!Array.isArray(state.remediationQueue[l])) state.remediationQueue[l] = [];
      if (!Array.isArray(state.customDrills[l])) state.customDrills[l] = [];
    });

    if (ui.roleplayImmersionMode === undefined) ui.roleplayImmersionMode = false;
    if (ui.roleplayReportOpen === undefined) ui.roleplayReportOpen = false;
    if (ui.speakRecallRecording === undefined) ui.speakRecallRecording = false;
    if (ui.speakRecallLoading === undefined) ui.speakRecallLoading = false;
    if (ui.speakRecallElapsed === undefined) ui.speakRecallElapsed = 0;
    if (!Array.isArray(ui.speakRecallBars)) ui.speakRecallBars = [8, 12, 16, 12, 18, 10, 8];
    if (ui.drillGenerating === undefined) ui.drillGenerating = false;
    if (ui.drillFocusNode === undefined) ui.drillFocusNode = 'auto';
    if (!ui.drill) ui.drill = null;
  }
  ensureAdaptiveState();

  // ==========================================================================
  // 2. 3개국어 시드 노이즈 필터 & 문법·복잡도 분석기
  // ==========================================================================
  function isCleanSeedCard(langId, card) {
    if (!card || !card.lemma) return false;
    if (/^[A-Z]{2,4}$/.test(card.lemma)) return false;
    const gloss = (card.enGloss || []).join(' ').toLowerCase();
    if (/misspelling of|alternative form of|apocopic form of|abbreviation of|initialism of/.test(gloss)) return false;

    const ex = card.examples?.short || card.examples?.long;
    if (!ex || !ex.text) return false;

    if (langId === 'de' && card.pos === 'verb') {
      const lowLemma = card.lemma.toLowerCase();
      const bt = String(ex.blankTarget || '').toLowerCase();
      if (lowLemma !== 'haben' && lowLemma !== 'sein' && (bt === 'haben' || bt === 'sein')) return false;
    }
    return true;
  }

  function analyzeGrammarNodes(langId, text, seedCard = null) {
    const raw = String(text || '').trim();
    const t = ` ${raw.toLowerCase()} `;
    const words = tokenizePhrase(raw);
    const graph = GRAMMAR_GRAPHS[langId] || GRAMMAR_GRAPHS.en;
    const nodes = [];

    if (langId === 'it') {
      if (/\b(il|lo|la|i|gli|le|un|uno|una)\b|\bl'|\bun'/.test(t) || seedCard?.grammar?.article) nodes.push('IT_ART_GENDER');
      if (/\b(al|allo|alla|ai|agli|alle|del|dello|della|dei|degli|delle|nel|nello|nella|nei|negli|nelle|sul|sullo|sulla|sui|sugli|sulle|dal|dallo|dalla|dai|dagli|dalle)\b|\b(all'|dell'|nell'|sull'|dall')/.test(t)) nodes.push('IT_PREP_CONTRACT');
      if (/\b(sono|sei|è|siamo|siete|ho|hai|ha|abbiamo|avete|hanno)\s+\w+(ato|uto|ito|ati|uti|iti|ata|uta|ita|ate|ute|ite|fatto|detto|preso|visto|perso|stato|stati|stata|state|venuto|andato|andati|andata)\b/.test(t)) nodes.push('IT_PASSATO');
      if (/\b(ero|eri|era|eravamo|avevo|aveva|andavo|andava|facevo|stava|volevo|potevo)\b/.test(t)) nodes.push('IT_IMPERFETTO');
      if (words.length >= 4 && /\b(lo|la|li|le|gli|ne|ci|mi|ti|vi)\s+(ho|hai|ha|abbiamo|voglio|posso|devo|può|vedo|prendo|porto|dico|faccio|sono|siamo|consiglia|scusi)\b|\b(me lo|te lo|glielo|ce l'|me ne|se ne)\b/.test(t)) nodes.push('IT_CLITICS');
      if (/\b(se\s+\w*(ssi|sse|ssero)|vorrei|avrei|potrei|dovrei|sarei|sarebbe|viaggerei|che\s+sia|che\s+abbia|benché|nonostante)\b/.test(t)) nodes.push('IT_COMPLEX');
      if (!nodes.length || /\b(vorrei|posso|voglio|devo|vado|scusi|avete|può|sono|siamo|studio|costa|parte)\b/.test(t)) nodes.push('IT_PRESENT');
    } else if (langId === 'de') {
      if (/\b(der|die|das|den|ein|eine|einen|dieser|diese|dieses|mein|meinen)\b/.test(t) || seedCard?.grammar?.article) nodes.push('DE_GENDER_CASE');
      if (/\b(kann|kannst|können|muss|musst|müssen|möchte|möchten|darf|dürfen|will|wollen|soll|sollen)\b/.test(t)) nodes.push('DE_PRESENT_MODAL');
      if (/\b(mit|zu|bei|seit|von|nach|aus|zum|zur|im|am|beim|vom|dem|einem|einer|ihnen|mir|dir)\b/.test(t)) nodes.push('DE_DATIVE_PREP');
      if (seedCard?.grammar?.separable || /\b(umsteigen|abfahren|ankommen|anfangen|einsteigen|aussteigen|anprobieren|umtauschen)\b|\s(ab|an|auf|aus|ein|mit|um|vor|zu)[.!?]?$/.test(t)) nodes.push('DE_SEPARABLE');
      if (/\b(habe|hast|hat|haben|bin|bist|ist|sind)\b[\s\S]{1,45}\b(ge\w+(t|en)|verloren|reserviert|bekommen|bestellt|verspätet|passiert|gegangen|gefahren|gekommen|geblieben)\b/.test(t)) nodes.push('DE_PERFEKT');
      if (/\b(weil|dass|wenn|ob|obwohl|bevor|nachdem|während|als)\b/.test(t)) nodes.push('DE_SUBORDINATE');
      if (/\b(hätte|hätten|wäre|wären|würde|würden|könnte|könnten|sollte|sollten)\b/.test(t)) nodes.push('DE_KONJUNKTIV');
      if (!nodes.length) nodes.push('DE_GENDER_CASE');
    } else {
      if (/\b(can i|could i|could we|could you|please|do you have|what do you|how do i|where is|a table for)\b/.test(t)) nodes.push('EN_BASIC_REQUEST');
      if (/\b(instead of|within|due to|until|under|by the|near the|in a|for two|to go|on the|at the)\b/.test(t)) nodes.push('EN_PREP_PHRASE');
      if (/\b(did|didn't|was|were|missed|lost|went|left|told|saw|found|came|took|had)\b/.test(t)) nodes.push('EN_PAST_TENSE');
      if (/\b(have|has|'ve)\s+(been|had|lost|seen|done|made|gone|taken|found|learned|finished|worked)\b|\bsince\b/.test(t)) nodes.push('EN_PERFECT');
      if (/\b(would you mind|should have|would have|could have|might|would rather|look forward to)\b/.test(t)) nodes.push('EN_MODALS_NUANCE');
      if (/\b(if i were|if available|even though|whether|in case|no matter|which|whose)\b/.test(t) || words.length >= 11) nodes.push('EN_COMPLEX_CLAUSE');
      if (!nodes.length) nodes.push('EN_BASIC_REQUEST');
    }

    const unique = [...new Set(nodes)].filter(n => n in graph);
    const maxStage = Math.max(...unique.map(n => graph[n]?.stage || 1));
    const complexityScore = +(words.length * 0.45 + maxStage * 2.1 + (unique.length - 1) * 1.1).toFixed(1);
    return { nodes: unique, stage: maxStage, complexityScore };
  }

  function isNodeUnlocked(langId, nodeId) {
    const graph = GRAMMAR_GRAPHS[langId] || {};
    const cfg = graph[nodeId];
    if (!cfg) return false;
    const m = state.grammarMastery?.[langId] || {};
    return cfg.prereqs.every(p => (m[p] || 0) >= graph[p].threshold);
  }

  function getUnlockedNodes(langId) {
    const graph = GRAMMAR_GRAPHS[langId] || {};
    const m = state.grammarMastery?.[langId] || {};
    return Object.keys(graph).filter(node => isNodeUnlocked(langId, node) && (m[node] || 0) < graph[node].threshold);
  }

  function getEffectiveNodeMastery(phrase) {
    const langId = LANG_IDS.includes(phrase.lang) ? phrase.lang : state.activeLang;
    const { nodes } = analyzeGrammarNodes(langId, phrase.target, phrase.seedCard);
    const m = state.grammarMastery?.[langId] || {};
    const vals = nodes.map(n => m[n] ?? 0.2);
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0.2;
  }

  function diagnoseErrorTag(langId, q, userAnswer) {
    const expected = normalizeAnswer(q.type === 'cloze' || q.type === 'morph_cloze' ? q.answerWord : q.phrase.target);
    const actual = normalizeAnswer(userAnswer || '');
    const analysis = analyzeGrammarNodes(langId, q.phrase.target, q.phrase.seedCard);

    if (langId === 'it') {
      if (/\b(il|lo|la|i|gli|le|un|uno|una)\b/.test(expected) && expected !== actual) return 'IT_ART_GENDER';
      if (/\b(al|allo|alla|del|della|nel|nella|sul|sulla|dal|dalla)\b/.test(expected)) return 'IT_PREP_CONTRACT';
      if (analysis.nodes.includes('IT_PASSATO') && /\b(ho|hai|ha|abbiamo|sono|sei|è|siamo)\b/.test(`${expected} ${actual}`)) return 'IT_PASSATO';
      if (analysis.nodes.includes('IT_CLITICS') && /\b(lo|la|li|le|gli|ci|ne)\b/.test(expected)) return 'IT_CLITICS';
    } else if (langId === 'de') {
      if (/\b(der|die|das|den|ein|eine|einen)\b/.test(expected) && expected !== actual) return 'DE_GENDER_CASE';
      if (/\b(dem|einem|einer|zum|zur|im|am|mit|seit|bei|zu)\b/.test(expected)) return 'DE_DATIVE_PREP';
      if (/\b(ab|an|auf|aus|ein|um|vor)\b/.test(expected) || analysis.nodes.includes('DE_SEPARABLE')) return 'DE_SEPARABLE';
      if (/\b(weil|dass|wenn|ob)\b/.test(expected)) return 'DE_SUBORDINATE';
      if (/\b(hätte|hätten|wäre|würde|könnten)\b/.test(expected)) return 'DE_KONJUNKTIV';
    } else {
      if (/\b(in|on|at|under|until|since|instead|within|due)\b/.test(expected)) return 'EN_PREP_PHRASE';
      if (/\b(have|has|had|been)\b/.test(expected) && analysis.nodes.includes('EN_PERFECT')) return 'EN_PERFECT';
      if (/\b(would|could|should|might)\b/.test(expected)) return 'EN_MODALS_NUANCE';
    }
    return analysis.nodes[analysis.nodes.length - 1] || Object.keys(GRAMMAR_GRAPHS[langId])[0];
  }

  function updateNodeMastery(langId, nodes, isCorrect, errorTag = null, excludeId = null) {
    ensureAdaptiveState();
    const graph = GRAMMAR_GRAPHS[langId] || {};
    const map = state.grammarMastery[langId];
    const alpha = 0.22;

    (nodes || []).forEach(node => {
      if (!(node in graph)) return;
      const prev = map[node] ?? 0.2;
      map[node] = isCorrect
        ? +(Math.min(1, prev + alpha * (1 - prev))).toFixed(3)
        : +(Math.max(0, prev - alpha * prev)).toFixed(3);
    });

    if (!isCorrect && errorTag && graph[errorTag]) {
      const rq = state.remediationQueue[langId];
      rq.push({ errorTag, excludeId }, { errorTag, excludeId });
      state.remediationQueue[langId] = rq.slice(-6);
    }
    saveState();
  }

  function getCandidatePool(langId) {
    const builtin = getAllPhrasesForLang(langId);
    const seeds = seedDB.getCards(langId, 'all')
      .filter(c => isCleanSeedCard(langId, c))
      .slice(0, 600)
      .map(c => seedCardToPhrase(c, langId, false))
      .filter(p => p && !p.isWordCard && tokenizePhrase(p.target).length >= 3);
    return [...builtin, ...seeds];
  }

  function findVariantPhraseForNode(langId, nodeId, excludeIds = []) {
    const excluded = new Set(excludeIds.filter(Boolean));
    const pool = shuffle(getCandidatePool(langId));
    for (const p of pool) {
      if (excluded.has(p.id)) continue;
      const info = analyzeGrammarNodes(langId, p.target, p.seedCard);
      if (info.nodes.includes(nodeId)) return p;
    }
    return null;
  }

  // ==========================================================================
  // 3. 3개국어 4단계 스캐폴딩 문제 생성기 (morph_cloze + speak_recall)
  // ==========================================================================
  const MORPH_REGEX_BY_LANG = {
    en: /^(could|would|should|might|have|has|had|been|instead|within|until|since|under|were|did|does|mind|taking|meeting)$/i,
    it: /^(il|lo|la|i|gli|le|un|uno|una|al|allo|alla|ai|agli|alle|del|dello|della|dei|degli|delle|nel|nello|nella|nei|negli|nelle|sul|sulla|dal|dalla|sono|sei|siamo|abbiamo|avete|hanno|vorrei|posso|può|devo|vado|ero|era|andato|andati|andata|fatto|preso|perso|ci|ne|gli)$/i,
    de: /^(der|die|das|den|dem|des|ein|eine|einen|einem|einer|zum|zur|im|am|ins|mit|seit|bei|nach|ab|an|auf|aus|um|weil|dass|wenn|ob|hätte|hätten|wäre|würde|könnten|möchten|sind|habe|haben|muss|kann|gegangen|geklappt|verloren)$/i
  };

  function makeMorphClozeQuestion(langId, phrase, idx, locale) {
    const rawTokens = tokenizePhrase(phrase.target);
    const rx = MORPH_REGEX_BY_LANG[langId] || MORPH_REGEX_BY_LANG.en;
    let targetIdx = rawTokens.findIndex(t => rx.test(cleanToken(t)));
    if (targetIdx === -1 && phrase.blankTarget) {
      targetIdx = rawTokens.findIndex(t => cleanToken(t).toLowerCase() === cleanToken(phrase.blankTarget).toLowerCase());
    }
    if (targetIdx === -1) {
      const longIdx = rawTokens.findIndex(t => cleanToken(t).length >= 3);
      targetIdx = longIdx >= 0 ? longIdx : Math.max(0, rawTokens.length - 1);
    }
    const answerWord = cleanToken(rawTokens[targetIdx]);
    const blankedSentence = rawTokens.map((t, i) => (i === targetIdx ? t.replace(answerWord, '______') : t)).join(' ');
    const graph = GRAMMAR_GRAPHS[langId] || {};
    const analysis = analyzeGrammarNodes(langId, phrase.target, phrase.seedCard);

    return {
      qid: `q-${idx}-morph-${Math.random().toString(36).slice(2, 5)}`,
      type: 'morph_cloze',
      phrase,
      locale,
      blankedSentence,
      answerWord,
      grammarHint: analysis.nodes.map(n => graph[n]?.label).filter(Boolean).slice(0, 2).join(' · '),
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

  const origBuildLessonSession = window.buildLessonSession || buildLessonSession;
  function enhancedBuildLessonSession(opts) {
    ensureAdaptiveState();
    const langId = LANG_IDS.includes(opts.langId) ? opts.langId : state.activeLang;
    const isAdaptiveMode = ['smart_srs', 'unit', 'quick', 'mistakes', 'grammar_node'].includes(opts.mode);

    if (!isAdaptiveMode) return origBuildLessonSession(opts);

    const usable = (opts.phrases || []).filter(p => p && cleanStr(p.target) && cleanStr(p.ko));
    if (!usable.length) {
      showToast('퀴즈를 만들 문장이 부족합니다.', 'error');
      return;
    }

    const sorted = [...usable]
      .map(p => ({ p, info: analyzeGrammarNodes(langId, p.target, p.seedCard) }))
      .sort((a, b) => a.info.complexityScore - b.info.complexityScore)
      .slice(0, 6);

    const pool = getAllPhrasesForLang(langId);
    const questions = [];
    let speakRecallInserted = false;

    sorted.forEach(({ p: phrase, info }, idx) => {
      const pLang = LANG_IDS.includes(phrase.lang) ? phrase.lang : langId;
      const locale = getLocaleForLang(pLang);
      const rawTokens = tokenizePhrase(phrase.target);
      const tokens = rawTokens.map(cleanToken).filter(Boolean);
      const mastery = getEffectiveNodeMastery({ ...phrase, lang: pLang });
      const qPhrase = { ...phrase, lang: pLang, scaffoldStage: info.stage, grammarNodes: info.nodes };

      const chunkList = (Array.isArray(phrase.chunks) && phrase.chunks.length >= 3 && phrase.chunks.length <= 6)
        ? phrase.chunks
        : (rawTokens.length >= 10
          ? (() => {
              const step = Math.ceil(rawTokens.length / 4);
              const auto = [];
              for (let i = 0; i < rawTokens.length; i += step) auto.push(rawTokens.slice(i, i + step).join(' '));
              return auto.length >= 3 ? auto : null;
            })()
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
        const mq = makeMorphClozeQuestion(pLang, qPhrase, idx, locale);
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

      if (mastery >= 0.72 && !speakRecallInserted && idx >= 3 && (state.geminiApiKey || '').trim()) {
        speakRecallInserted = true;
        questions.push(makeSpeakRecallQuestion(qPhrase, idx, locale));
      } else if (mastery >= 0.55 && tokens.length >= 3) {
        if (chunkList && rawTokens.length >= 10 && idx % 2 === 1) {
          const bank = shuffle(chunkList).map((chunk, cIdx) => ({ uid: `chk-${idx}-${cIdx}-${Math.random().toString(36).slice(2, 6)}`, word: chunk }));
          questions.push({ qid: `q-${idx}-chunk`, type: 'chunk_build', phrase: qPhrase, locale, bank, selectedUids: [] });
        } else {
          questions.push(makeMorphClozeQuestion(pLang, qPhrase, idx, locale));
        }
      } else if (mastery >= 0.32 && tokens.length >= 3) {
        questions.push(idx % 2 === 0 ? makeClozeQ() : makeMorphClozeQuestion(pLang, qPhrase, idx, locale));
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
      langId,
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
  // 4. 3개국어 통합 스마트 SRS 세션
  // ==========================================================================
  async function enhancedStartSmartSrsSession(focusNodeId = null) {
    ensureAdaptiveState();
    if (ui.smartSessionLoading) return;
    const langId = state.activeLang;
    const lang = getLangData(langId);
    const graph = GRAMMAR_GRAPHS[langId] || {};

    ui.smartSessionLoading = true;
    render();

    try {
      const now = Date.now();
      const picked = [];
      const usedIds = new Set();
      const pushUnique = (phrase, stage = 1) => {
        if (!phrase || !phrase.id || usedIds.has(phrase.id)) return false;
        usedIds.add(phrase.id);
        picked.push({ ...phrase, lang: langId, scaffoldStage: stage });
        return true;
      };

      const seedCards = seedDB.getCards(langId, state.seedTrack).filter(c => isCleanSeedCard(langId, c));
      const builtinAll = getAllPhrasesForLang(langId);

      if (focusNodeId && graph[focusNodeId]) {
        const pool = shuffle(getCandidatePool(langId));
        for (const p of pool) {
          if (picked.length >= 6) break;
          const info = analyzeGrammarNodes(langId, p.target, p.seedCard);
          if (info.nodes.includes(focusNodeId)) pushUnique(p, info.stage);
        }
        if (picked.length) {
          const cfg = graph[focusNodeId];
          enhancedBuildLessonSession({
            mode: 'grammar_node',
            title: `${cfg.icon} ${lang.name} 집중: ${cfg.label}`,
            phrases: picked,
            langId
          });
          return;
        }
      }

      const rq = state.remediationQueue[langId] || [];
      let remTaken = 0;
      while (rq.length > 0 && remTaken < 2) {
        const item = rq.shift();
        const variant = findVariantPhraseForNode(langId, item.errorTag, [item.excludeId, ...usedIds]);
        if (variant && pushUnique(variant, graph[item.errorTag]?.stage || 2)) remTaken++;
      }
      saveState();

      const dueEntries = Object.entries(state.srs || {})
        .filter(([, rec]) => rec && rec.due <= now)
        .sort((a, b) => a[1].due - b[1].due);

      for (const [id, rec] of dueEntries) {
        if (picked.length >= 4) break;
        const sCard = seedDB.byId[langId]?.get(id);
        if (sCard && isCleanSeedCard(langId, sCard)) {
          const p = seedCardToPhrase(sCard, langId, (rec.stage || 1) >= 3);
          if (p && !p.isWordCard) pushUnique(p, rec.stage || 1);
        } else {
          const bPhrase = builtinAll.find(x => x.id === id);
          if (bPhrase) pushUnique(bPhrase, rec.stage || 1);
        }
      }

      // 🕸️ 연결 단어 1개 (graph-linker.js): 복습 중인 단어의 어족·연어 중 아직 안 배운 카드
      //    초급자 보호 모드가 켜져 있으면 pickBridgeCards가 빈 목록을 돌려줌
      if (picked.length < 6 && window.LP_GraphLinker) {
        try {
          for (const b of window.LP_GraphLinker.pickBridgeCards(langId, { count: 3, excludeIds: [...usedIds] })) {
            const p = seedCardToPhrase(b.card, langId, false);
            if (p && !p.isWordCard && pushUnique({ ...p, bridgeReason: b.reason }, 1)) break;
          }
        } catch (e) {}
      }

      const unlocked = getUnlockedNodes(langId);
      const allKeys = Object.keys(graph);
      const targetNodes = unlocked.length ? unlocked : [allKeys[allKeys.length - 1]];
      const needSeedEnrich = [];

      for (const nodeId of targetNodes) {
        for (const p of shuffle(builtinAll)) {
          if (picked.length >= 6) break;
          if (analyzeGrammarNodes(langId, p.target).nodes.includes(nodeId)) {
            pushUnique(p, graph[nodeId]?.stage || 1);
          }
        }
      }

      for (const sc of seedCards) {
        if (picked.length >= 6) break;
        const exText = sc.examples?.short?.text || sc.examples?.long?.text || '';
        const info = analyzeGrammarNodes(langId, exText, sc);
        if (info.nodes.some(n => targetNodes.includes(n)) && !state.srs[sc.id]) {
          needSeedEnrich.push(sc);
          const p = seedCardToPhrase(sc, langId, false);
          if (p && !p.isWordCard) pushUnique(p, info.stage);
        }
      }

      if (needSeedEnrich.length) await enrichSeedCardsBatch(langId, needSeedEnrich.slice(0, 4));

      for (const bp of shuffle(builtinAll)) {
        if (picked.length >= 6) break;
        pushUnique(bp, 1);
      }

      const focusLabel = graph[targetNodes[0]]?.label || '종합';
      enhancedBuildLessonSession({
        mode: 'smart_srs',
        title: `🧠 ${lang.name} 적응형 (${focusLabel})`,
        phrases: picked,
        langId
      });
    } finally {
      ui.smartSessionLoading = false;
      render();
    }
  }
  window.startSmartSrsSession = enhancedStartSmartSrsSession;
  window.startGrammarNodeDrill = (nodeId) => enhancedStartSmartSrsSession(nodeId);

  // ==========================================================================
  // 5. 채점 엔진 확장 (morph_cloze + speak_recall + 3개국어 오답 브랜칭)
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

  function handleAdaptivePostGrade(q, isCorrect, userAnswerText) {
    const pLang = LANG_IDS.includes(q.phrase.lang) ? q.phrase.lang : ui.lesson.langId;
    const graph = GRAMMAR_GRAPHS[pLang] || {};
    const info = analyzeGrammarNodes(pLang, q.phrase.target, q.phrase.seedCard);
    const errorTag = isCorrect ? null : diagnoseErrorTag(pLang, q, userAnswerText);
    updateNodeMastery(pLang, info.nodes, isCorrect, errorTag, q.phrase.id);

    if (!isCorrect && errorTag && (ui.lesson.remediationInserted || 0) < 2) {
      const existingIds = ui.lesson.queue.map(item => item.phrase?.id);
      const variant = findVariantPhraseForNode(pLang, errorTag, existingIds);
      if (variant) {
        const variantQ = makeMorphClozeQuestion(
          pLang,
          { ...variant, lang: pLang, isRemediation: true, remediationLabel: graph[errorTag]?.label || errorTag },
          Date.now(),
          getLocaleForLang(pLang)
        );
        variantQ.isRemediation = true;
        variantQ.remediationLabel = graph[errorTag]?.label || errorTag;
        ui.lesson.queue.splice(1, 0, variantQ);
        ui.lesson.remediationInserted = (ui.lesson.remediationInserted || 0) + 1;
        return graph[errorTag]?.label || null;
      }
    }
    return null;
  }

  const origCheckCurrentAnswer = window.checkCurrentAnswer || checkCurrentAnswer;
  function enhancedCheckCurrentAnswer() {
    if (!ui.lesson || ui.lesson.feedback || !enhancedCanCheckCurrentAnswer()) return;
    const q = ui.lesson.queue[0];
    const pLang = LANG_IDS.includes(q.phrase.lang) ? q.phrase.lang : ui.lesson.langId;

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

      const remLabel = handleAdaptivePostGrade(q, isCorrect, typed);
      playPhraseAudio(q.phrase.target, q.locale, 1.0);
      const extraTip = !exact && accentRelaxed
        ? `악센트·움라우트까지 쓰면 완벽해요: "${q.answerWord}"`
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

    let userAns = '';
    if (q.type === 'build' || q.type === 'chunk_build') {
      userAns = q.selectedUids.map(uid => q.bank.find(b => b.uid === uid)?.word || '').join(' ');
    } else if (q.type === 'listen' || q.type === 'cloze') {
      userAns = q.selectedOption || '';
    }

    origCheckCurrentAnswer();
    if (ui.lesson?.feedback) {
      const remLabel = handleAdaptivePostGrade(q, ui.lesson.feedback.isCorrect, userAns);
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

  window.toggleSpeakRecallRecord = async () => {
    if (!ui.lesson || ui.lesson.feedback || ui.speakRecallLoading) return;
    const q = ui.lesson.queue[0];
    if (!q || q.type !== 'speak_recall') return;
    const pLang = LANG_IDS.includes(q.phrase.lang) ? q.phrase.lang : ui.lesson.langId;

    if (ui.speakRecallRecording) {
      ui.speakRecallRecording = false;
      ui.speakRecallLoading = true;
      render();
      try {
        const audio = await voiceRec.stop();
        if (!audio) throw new Error('녹음이 비어 있습니다.');
        const lang = getLangData(pLang);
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
          prompt: `목표 언어: ${lang.name}\n한국어 제시문: "${q.phrase.ko}"\n모범 답안: "${q.phrase.target}"\n첨부 음성을 듣고 의미·문법·발음을 평가해 JSON으로 답하세요.`,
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
          recordCardReview(q.phrase.id, pLang, q.score >= 88 ? 4 : 3, q.phrase);
        } else {
          sound.playWrong();
          recordCardReview(q.phrase.id, pLang, 1, q.phrase);
          recordMistake(q.phrase, pLang);
        }
        const remLabel = handleAdaptivePostGrade(q, isCorrect, q.transcript);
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
  // 6. 레슨 화면 확장 (morph_cloze + speak_recall)
  // ==========================================================================
  const origRenderLessonView = window.renderLessonView || renderLessonView;
  function enhancedRenderLessonView() {
    const lesson = ui.lesson;
    if (!lesson || !lesson.queue.length) return origRenderLessonView();
    const q = lesson.queue[0];

    if (q.type !== 'morph_cloze' && q.type !== 'speak_recall') return origRenderLessonView();

    const pLang = LANG_IDS.includes(q.phrase.lang) ? q.phrase.lang : lesson.langId;
    const lang = getLangData(pLang);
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
              ${q.isRemediation ? `⚡ 약점 보강 · ${escapeHtml(q.remediationLabel || '')}` : `✍️ Lv.3 핵심 형태 직접 입력`}
            </span>
            <button onclick="openQuizAiDrawer()" class="bg-[#F3E8FF] text-[#7E22CE] border border-[#D8B4FE] px-3 py-1 rounded-xl text-xs font-black">🦉 AI 튜터 힌트</button>
          </div>
          <h2 class="text-lg font-black text-[#3C3C3C]">빈칸에 들어갈 정확한 ${lang.name} 형태를 입력하세요</h2>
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
            lang="${escapeHtml(pLang)}"
            value="${escapeHtml(draftVal)}"
            ${fb ? 'disabled' : ''}
            oninput="onMorphClozeInput(this.value)"
            onkeydown="if(event.key==='Enter' && !event.isComposing){event.preventDefault(); checkCurrentAnswer();}"
            placeholder="정확한 관사·전치사·동사 형태 입력..."
            class="w-full bg-white border-2 ${fb ? (fb.isCorrect ? 'border-[#58CC02] bg-[#F0FFE5]' : 'border-[#FF4B4B] bg-[#FFF1F1]') : 'border-[#1CB0F6]'} rounded-2xl px-4 py-3.5 text-lg font-black text-[#3C3C3C] outline-none"
          />
          <p class="text-[11px] text-[#94A3B8]">💡 악센트·움라우트(à, ä, ö, ü)를 생략해 써도 정답으로 인정됩니다.</p>
        </div>
      `;
    } else if (q.type === 'speak_recall') {
      bodyHtml = `
        <div class="space-y-4 animate-pop">
          <div class="flex items-center justify-between">
            <span class="text-xs font-black px-2.5 py-1 rounded-xl bg-[#FAF5FF] text-[#7E22CE]">🎙️ Lv.4 무힌트 말하기 회상</span>
            <button onclick="openQuizAiDrawer()" class="bg-[#F3E8FF] text-[#7E22CE] border border-[#D8B4FE] px-3 py-1 rounded-xl text-xs font-black">🦉 AI 튜터</button>
          </div>
          <h2 class="text-lg font-black text-[#3C3C3C]">아래 뜻을 ${lang.name}로 직접 말해 보세요</h2>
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
                <span>${lang.name}로 말씀하세요</span>
                <span id="sr-rec-timer" class="font-mono text-[#64748B]">${formatRecTimer(ui.speakRecallElapsed)} / 0:20</span>
              </div>
              <div id="sr-rec-waves" class="h-10 flex items-center justify-center gap-1.5">
                ${ui.speakRecallBars.map(h => `<span class="wave-bar bg-[#FF4B4B]" style="height:${h}px"></span>`).join('')}
              </div>
              <button onclick="toggleSpeakRecallRecord()" class="btn-3d btn-red animate-voice-pulse w-full py-3.5 rounded-2xl text-sm font-black voice-touch">⏹️ 말하기 완료 · 채점</button>
            </div>
          ` : !fb ? `
            <div class="space-y-2">
              <button onclick="toggleSpeakRecallRecord()" class="btn-3d btn-purple w-full py-4 rounded-3xl text-base font-black voice-touch">🎙️ 눌러서 ${lang.name}로 말하기</button>
              <button onclick="${on(() => {
                ui.lesson.queue[0] = makeMorphClozeQuestion(pLang, q.phrase, Date.now(), q.locale);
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
        <div class="flex-1 px-4 pt-4 pb-48 overflow-y-auto">${q?.phrase?.bridgeReason ? `<div class="mb-3 inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-[#EEF2FF] border border-[#C7D2FE] text-[11px] font-black text-[#4338CA]" data-bridge-badge>${escapeHtml(q.phrase.bridgeReason)} · 새 연결 단어</div>` : ''}${bodyHtml}</div>
        ${fb ? `
          <div class="fixed bottom-0 left-1/2 -translate-x-1/2 w-full max-w-[520px] p-4 safe-bottom z-40 border-t-2 animate-pop ${fb.isCorrect ? 'bg-[#D7FFB8] border-[#58CC02]' : 'bg-[#FFDFE0] border-[#FF4B4B]'}">
            <div class="flex items-start gap-3 mb-3">
              <div class="w-9 h-9 rounded-full flex items-center justify-center text-white font-black shrink-0 ${fb.isCorrect ? 'bg-[#58CC02]' : 'bg-[#FF4B4B]'}">${fb.isCorrect ? '✓' : '!'}</div>
              <div class="flex-1">
                <div class="flex items-center justify-between gap-2">
                  <span class="font-black text-base ${fb.isCorrect ? 'text-[#46A302]' : 'text-[#EA2B2B]'}">${fb.isCorrect ? '정답입니다!' : '정답을 확인해 보세요'}</span>
                  <div class="flex items-center gap-1">
                    <button onclick="${on(() => openShadowingModal({ id: q.phrase.id, lang: pLang, target: q.phrase.target, ko: q.phrase.ko, pron: q.phrase.pron, tip: q.phrase.tip, chunks: q.phrase.chunks }))}" class="bg-white/90 text-[#0284C7] border border-[#7DD3FC] px-2 py-1 rounded-xl text-[11px] font-black voice-touch">🎤 발음</button>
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
  // 7. 학습 탭에 3개국어 문법 의존성 게이트 로드맵 카드 주입
  // ==========================================================================
  const origRenderLearnTab = window.renderLearnTab || renderLearnTab;
  function renderGrammarRoadmapCard(langId) {
    ensureAdaptiveState();
    const lang = getLangData(langId);
    const graph = GRAMMAR_GRAPHS[langId] || {};
    const map = state.grammarMastery[langId] || {};
    const remCount = (state.remediationQueue[langId] || []).length;

    const rows = Object.entries(graph).map(([nodeId, cfg]) => {
      const val = map[nodeId] || 0;
      const pct = Math.round(val * 100);
      const unlocked = isNodeUnlocked(langId, nodeId);
      const mastered = val >= cfg.threshold;
      const badgeCls = mastered
        ? 'bg-[#DCFCE7] text-[#15803D]'
        : unlocked
          ? 'bg-[#DDF4FF] text-[#1899D6]'
          : 'bg-[#F1F5F9] text-[#94A3B8]';
      return `
        <button
          onclick="${on(() => startGrammarNodeDrill(nodeId))}"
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
            <div class="h-full rounded-full transition-all" style="width:${pct}%; background-color:${mastered ? '#58CC02' : lang.color}"></div>
          </div>
        </button>
      `;
    }).join('');

    return `
      <div class="bg-[#F0F9FF] border-2 border-[#BAE6FD] rounded-3xl p-4 space-y-3">
        <div class="flex items-start justify-between gap-2">
          <div>
            <span class="text-[10px] font-black px-2 py-0.5 rounded-full bg-[#1CB0F6] text-white">${lang.flag} ${lang.name} 단계별 문법 게이트</span>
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
    const marker = '<div class="space-y-3.5">';
    if (html.includes(marker)) {
      return html.replace(marker, renderGrammarRoadmapCard(state.activeLang) + marker);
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
          for (let i = 0; i < words.length; i += groupSize) out.push(words.slice(i, i + groupSize).join(' '));
          return out;
        })();

    const steps = [];
    for (let i = chunks.length - 1; i >= 0; i--) steps.push(chunks.slice(i).join(' '));
    return steps.length ? steps : [phraseObj.target];
  }

  const origOpenShadowingModal = window.openShadowingModal || openShadowingModal;
  function enhancedOpenShadowingModal(phraseObj) {
    origOpenShadowingModal(phraseObj);
    if (!ui.shadowingModal) return;
    const steps = buildBackChainSteps(phraseObj);
    ui.shadowingModal.backChainSteps = steps;
    ui.shadowingModal.stepIdx = 0;
    ui.shadowingModal.blindText = true;
    render();
    playPhraseAudio(steps[0], ui.shadowingModal.locale, 0.9);
  }
  window.openShadowingModal = enhancedOpenShadowingModal;

  const origRenderShadowingModal = window.renderShadowingModal || renderShadowingModal;
  function enhancedRenderShadowingModal() {
    const m = ui.shadowingModal;
    if (!m) return '';
    if (!Array.isArray(m.backChainSteps) || !m.backChainSteps.length) return origRenderShadowingModal();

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
  // 9. ⚡ 3개국어 7초 타임어택 패턴 변형 드릴 + 시드 DB 기반 AI 무한 생성
  // ==========================================================================
  const BUILTIN_DRILLS_BY_LANG = {
    en: [
      {
        id: 'en-drill-cafe',
        title: '☕ 정중 요청 & 옵션 변경',
        base: 'I want an iced latte.',
        baseKo: '아이스 라떼 한 잔 원해요.',
        steps: [
          { cue: '① 더 정중한 Could I have로 바꾸기', expected: 'Could I have an iced latte?', ko: '아이스 라떼 한 잔 주시겠어요?', tag: 'EN_BASIC_REQUEST' },
          { cue: '② 일반 우유 대신 오트 밀크로 추가하기', expected: 'Could I have an iced latte with oat milk instead of regular milk?', ko: '일반 우유 대신 오트 밀크로 아이스 라떼 주시겠어요?', tag: 'EN_PREP_PHRASE' },
          { cue: '③ 포장(to go) 요청까지 덧붙이기', expected: 'Could I get an iced latte with oat milk to go?', ko: '오트 밀크 아이스 라떼 테이크아웃으로 주시겠어요?', tag: 'EN_PREP_PHRASE' }
        ]
      },
      {
        id: 'en-drill-perfect',
        title: '⏳ 단순과거 → 현재완료 → 후회 조동사',
        base: 'I missed the express train.',
        baseKo: '나는 급행열차를 놓쳤다.',
        steps: [
          { cue: '① 지연 때문에(due to a delay) 이유 덧붙이기', expected: 'I missed the express train due to a delay.', ko: '지연 때문에 급행열차를 놓쳤어요.', tag: 'EN_PREP_PHRASE' },
          { cue: '② 어제부터 열이 난다(have had ~ since yesterday) 패턴 말하기', expected: 'I have had a fever since yesterday.', ko: '어제부터 열이 나고 있어요.', tag: 'EN_PERFECT' },
          { cue: '③ 10분 일찍 나왔어야 했는데(should have left) 후회로 바꾸기', expected: 'I should have left ten minutes earlier.', ko: '10분 일찍 나왔어야 했는데.', tag: 'EN_MODALS_NUANCE' }
        ]
      },
      {
        id: 'en-drill-cond',
        title: '🧠 조언·가정법(If I were you) 변형',
        base: 'Book the museum tickets early.',
        baseKo: '미술관 표를 일찍 예매하세요.',
        steps: [
          { cue: '① 내가 너라면 ~할 텐데(If I were you, I would)로 바꾸기', expected: 'If I were you, I would book the museum tickets early.', ko: '내가 너라면 미술관 표를 일찍 예매할 텐데.', tag: 'EN_COMPLEX_CLAUSE' },
          { cue: '② 창문을 열어도 괜찮을까요(Would you mind if I opened)로 묻기', expected: 'Would you mind if I opened the window?', ko: '제가 창문을 좀 열어도 괜찮을까요?', tag: 'EN_MODALS_NUANCE' },
          { cue: '③ 직접 만나기를 기대한다(looking forward to -ing)로 말하기', expected: 'I am looking forward to meeting you in person.', ko: '직접 만나 뵙기를 기대하고 있습니다.', tag: 'EN_COMPLEX_CLAUSE' }
        ]
      }
    ],
    it: [
      {
        id: 'it-drill-andare',
        title: '🚆 이동 동사(andare) & 전치사 축약',
        base: 'Vado alla stazione.',
        baseKo: '나는 역에 간다.',
        steps: [
          { cue: '① 주어를 Noi(우리)로 바꾸기', expected: 'Andiamo alla stazione.', ko: '우리는 역에 간다.', tag: 'IT_PRESENT' },
          { cue: '② 어제(근과거, essere 조동사)로 바꾸기', expected: 'Ieri sono andato alla stazione.', ko: '어제 나는 역에 갔다.', tag: 'IT_PASSATO' },
          { cue: '③ 장소 대명사 ci(거기에)로 축약하기', expected: 'Ci sono andato ieri.', ko: '어제 거기에 갔다.', tag: 'IT_CLITICS' }
        ]
      },
      {
        id: 'it-drill-cafe',
        title: '☕ 카페 정중 요청(Vorrei) 변형',
        base: 'Prendo un caffè macchiato.',
        baseKo: '카페 마키아토 한 잔 마실게요.',
        steps: [
          { cue: '① 더 정중한 Vorrei(~하고 싶습니다)로 바꾸기', expected: 'Vorrei un caffè macchiato.', ko: '카페 마키아토 한 잔 부탁합니다.', tag: 'IT_PRESENT' },
          { cue: '② 복수(두 잔)로 성수 일치 바꾸기', expected: 'Vorrei due caffè macchiati.', ko: '카페 마키아토 두 잔 부탁합니다.', tag: 'IT_ART_GENDER' },
          { cue: '③ 바에서(al banco) 전치사 축약 덧붙이기', expected: 'Vorrei un caffè macchiato al banco.', ko: '바에서 카페 마키아토 한 잔 주세요.', tag: 'IT_PREP_CONTRACT' }
        ]
      },
      {
        id: 'it-drill-past',
        title: '🍝 식사·예약 근과거(avere) 변형',
        base: 'Prenoto un tavolo per due.',
        baseKo: '두 명 테이블을 예약한다.',
        steps: [
          { cue: '① 우리가(Noi) 예약한다로 바꾸기', expected: 'Prenotiamo un tavolo per due.', ko: '우리는 2인 테이블을 예약한다.', tag: 'IT_PRESENT' },
          { cue: '② 미리 예약했다(근과거, Noi)로 바꾸기', expected: 'Abbiamo prenotato un tavolo per due.', ko: '우리는 2인 테이블을 예약했다.', tag: 'IT_PASSATO' },
          { cue: '③ 부정문(예약하지 않았다)으로 바꾸기', expected: 'Non abbiamo prenotato un tavolo.', ko: '우리는 테이블을 예약하지 않았다.', tag: 'IT_PASSATO' }
        ]
      },
      {
        id: 'it-drill-imperfetto',
        title: '🎞️ 근과거 vs 반과거 vs 가정법',
        base: 'Vado spesso al mare.',
        baseKo: '나는 자주 바다에 간다.',
        steps: [
          { cue: '① 어렸을 때 습관(반과거)으로 바꾸기', expected: 'Andavo spesso al mare.', ko: '나는 자주 바다에 가곤 했다.', tag: 'IT_IMPERFETTO' },
          { cue: '② 어제 한 번 갔다(근과거)로 바꾸기', expected: 'Ieri sono andato al mare.', ko: '어제 나는 바다에 갔다.', tag: 'IT_PASSATO' },
          { cue: '③ 시간이 더 있다면 갈 텐데(조건법·가정법)로 바꾸기', expected: 'Se avessi più tempo, andrei al mare.', ko: '시간이 더 있다면 바다에 갈 텐데.', tag: 'IT_COMPLEX' }
        ]
      }
    ],
    de: [
      {
        id: 'de-drill-cafe',
        title: '🥨 4격 관사 & 정중 주문(Ich hätte gern)',
        base: 'Ich nehme einen Kaffee.',
        baseKo: '커피 한 잔 할게요.',
        steps: [
          { cue: '① 정중한 Ich hätte gern(~주세요)으로 바꾸기', expected: 'Ich hätte gern einen Kaffee.', ko: '커피 한 잔 주시겠어요?', tag: 'DE_KONJUNKTIV' },
          { cue: '② 여성 명사 프레첼(eine Brezel) 추가하기', expected: 'Ich hätte gern einen Kaffee und eine Brezel.', ko: '커피 한 잔과 프레첼 하나 주세요.', tag: 'DE_GENDER_CASE' },
          { cue: '③ 카드로 결제할 수 있나요(화법조동사 문장틀)로 묻기', expected: 'Kann ich hier mit Karte bezahlen?', ko: '여기서 카드로 결제할 수 있나요?', tag: 'DE_PRESENT_MODAL' }
        ]
      },
      {
        id: 'de-drill-train',
        title: '🚆 분리동사 & 현재완료(sein) 변형',
        base: 'Der Zug fährt um neun ab.',
        baseKo: '기차가 9시에 출발한다.',
        steps: [
          { cue: '① 몇 번 플랫폼에서 출발하나요(Auf welchem Gleis) 의문문으로 바꾸기', expected: 'Auf welchem Gleis fährt der Zug ab?', ko: '기차가 몇 번 승강장에서 출발하나요?', tag: 'DE_SEPARABLE' },
          { cue: '② 프랑크푸르트에서 환승해야 하나요(muss ~ umsteigen)로 바꾸기', expected: 'Muss ich in Frankfurt umsteigen?', ko: '프랑크푸르트에서 환승해야 하나요?', tag: 'DE_PRESENT_MODAL' },
          { cue: '③ 어제 함께 영화관에 갔다(현재완료, sein)로 바꾸기', expected: 'Gestern sind wir ins Kino gegangen.', ko: '어제 우리는 영화관에 갔다.', tag: 'DE_PERFEKT' }
        ]
      },
      {
        id: 'de-drill-sub',
        title: '🔗 부문장(weil/dass) & 접속법 II',
        base: 'Alles hat gut geklappt.',
        baseKo: '모든 일이 잘 풀렸다.',
        steps: [
          { cue: '① ~해서 기쁘다(Ich bin froh, dass...)로 동사 맨 뒤로 보내기', expected: 'Ich bin froh, dass alles gut geklappt hat.', ko: '모든 일이 잘 풀려서 기뻐요.', tag: 'DE_SUBORDINATE' },
          { cue: '② 비가 와서 택시를 탔다(weil es regnete) 이유절 붙이기', expected: 'Ich habe ein Taxi genommen, weil es regnete.', ko: '비가 와서 택시를 탔어요.', tag: 'DE_SUBORDINATE' },
          { cue: '③ 시간이 더 있다면 더 읽을 텐데(Wenn ~ hätte, würde ~) 가정법으로 바꾸기', expected: 'Wenn ich mehr Zeit hätte, würde ich mehr lesen.', ko: '시간이 더 있다면 더 많이 읽을 텐데.', tag: 'DE_KONJUNKTIV' }
        ]
      }
    ]
  };

  function getDrillsForLang(langId = state.activeLang) {
    ensureAdaptiveState();
    const custom = state.customDrills[langId] || [];
    const builtin = BUILTIN_DRILLS_BY_LANG[langId] || BUILTIN_DRILLS_BY_LANG.en;
    return [...custom, ...builtin];
  }

  let drillTimerHandle = null;
  function clearDrillTimer() {
    if (drillTimerHandle) { clearInterval(drillTimerHandle); drillTimerHandle = null; }
  }

  function initPatternDrillState(drillId = null, langId = state.activeLang) {
    clearDrillTimer();
    const list = getDrillsForLang(langId);
    const set = (drillId ? list.find(d => d.id === drillId) : null) || list[0];
    ui.drill = {
      lang: langId,
      setId: set.id,
      stepIdx: 0,
      remainSec: DRILL_SECONDS,
      running: false,
      recording: false,
      loading: false,
      results: []
    };
    setDraft('drill-text-input', '');
    return set;
  }

  function startPatternDrill(drillId = null, langId = state.activeLang) {
    const set = initPatternDrillState(drillId, langId);
    render();
    playPhraseAudio(set.base, getLocaleForLang(langId), 0.95);
  }

  window.generateAiPatternDrillSet = async () => {
    if (ui.drillGenerating) return;
    if (!hasAiKey()) {
      showToast('AI 7초 드릴 무한 생성은 API 키 연결이 필요합니다.', 'error');
      ui.aiModal = true;
      render();
      return;
    }

    ensureAdaptiveState();
    const langId = state.activeLang;
    const lang = getLangData(langId);
    const graph = GRAMMAR_GRAPHS[langId] || {};
    const validTags = Object.keys(graph);

    let targetNode = ui.drillFocusNode && graph[ui.drillFocusNode] ? ui.drillFocusNode : null;
    if (!targetNode && state.remediationQueue[langId]?.length) targetNode = state.remediationQueue[langId][0].errorTag;
    if (!targetNode) targetNode = getUnlockedNodes(langId)[0] || validTags[0];
    const nodeCfg = graph[targetNode] || { label: '핵심 회화', desc: '실전 문장 변형' };

    const cleanSeeds = shuffle(seedDB.getCards(langId, state.seedTrack).filter(c => isCleanSeedCard(langId, c))).slice(0, 5);
    const seedHints = cleanSeeds.map(c => {
      const g = c.grammar || {};
      const meta = [g.article, g.separable ? `분리전철:${g.prefix}` : '', g.aux ? `조동사:${g.aux}` : ''].filter(Boolean).join(',');
      return `${c.lemma}(${c.pos}${meta ? ', ' + meta : ''}, 뜻:${wordMeaning(c) || (c.enGloss || [])[0] || ''})`;
    });
    const customTopic = String(getDraft('drill-custom-topic', '')).trim();
    const profBlock = getLearnerProfilePrompt(langId);

    ui.drillGenerating = true;
    render();

    const schema = {
      type: 'OBJECT',
      properties: {
        title: { type: 'STRING', description: '이모지 1개 포함 짧은 드릴 제목 (20자 이내)' },
        base: { type: 'STRING', description: `4~7단어 길이의 단순하고 실용적인 ${lang.nativeName} 기준 문장 1개` },
        baseKo: { type: 'STRING', description: '기준 문장의 한국어 뜻' },
        steps: {
          type: 'ARRAY',
          description: '기준 문장을 단계적으로 변형하는 3단계 미션',
          items: {
            type: 'OBJECT',
            properties: {
              cue: { type: 'STRING', description: '예: ① 주어를 Noi(우리)로 바꾸기 (25자 이내)' },
              expected: { type: 'STRING', description: `변환된 정확한 ${lang.nativeName} 모범 문장` },
              ko: { type: 'STRING', description: '변환된 문장의 한국어 뜻' },
              tag: { type: 'STRING', enum: validTags }
            },
            required: ['cue', 'expected', 'ko', 'tag']
          }
        }
      },
      required: ['title', 'base', 'baseKo', 'steps']
    };

    try {
      const res = await callAI({
        prompt: `대상 언어: ${lang.name} (${lang.nativeName})
집중 문법 목표: ${nodeCfg.label} (${nodeCfg.desc})
허용 문법 태그(tag): ${validTags.join(', ')}
${customTopic ? `사용자 요청 상황/주제: ${customTopic}` : ''}
${seedHints.length ? `시드 DB 추천 어휘(이 중 1~2개를 자연스럽게 활용): ${seedHints.join(' / ')}` : ''}

7초 안에 입으로 즉시 변형 연습할 수 있는 실전 3단계 패턴 변형 드릴 세트 1개를 JSON으로 생성해 주세요.
- 기준 문장(base)은 짧고 명확하게 시작해 1→2→3단계로 갈수록 난이도가 자연스럽게 올라가야 합니다.
- 기존 드릴과 겹치지 않는 새로운 상황으로 만드세요.`,
        systemInstruction: `당신은 ${lang.name} 고속 발화 자동화(7초 패턴 변형 드릴) 전문 코치입니다. 문법이 100% 정확한 원어민 문장만 생성하세요.${profBlock}${typeof lpGuardrail === 'function' ? lpGuardrail(lang.id) : ''}`,
        responseSchema: schema,
        taskType: 'lesson_gen',
        textForRouting: `${lang.name} ${nodeCfg.label} ${customTopic}`
      });

      const steps = (Array.isArray(res.steps) ? res.steps : []).slice(0, 3).map((st, idx) => ({
        cue: cleanStr(st?.cue, 90) || `${idx + 1}단계 변형`,
        expected: cleanTargetSentence(st?.expected, 200) || cleanStr(st?.expected, 200),
        ko: cleanStr(st?.ko, 180),
        tag: validTags.includes(st?.tag) ? st.tag : targetNode
      })).filter(st => st.expected && st.ko);

      if (!res.base || steps.length < 3) {
        throw new Error('드릴 3단계가 완전하게 생성되지 않았습니다. 다시 시도해 주세요.');
      }

      const newDrill = {
        id: makeId(`${langId}-aidrill`),
        title: cleanStr(res.title, 40) || `✨ ${nodeCfg.label} 드릴`,
        base: cleanTargetSentence(res.base, 180) || cleanStr(res.base, 180),
        baseKo: cleanStr(res.baseKo, 160),
        steps,
        isAiGenerated: true
      };

      state.customDrills[langId].unshift(newDrill);
      state.customDrills[langId] = state.customDrills[langId].slice(0, 12);
      saveState();
      setDraft('drill-custom-topic', '');
      sound.playComplete();
      showToast(`새 ${lang.name} 7초 드릴 세트를 생성했습니다! ⚡`);
      initPatternDrillState(newDrill.id, langId);
    } catch (err) {
      showToast(formatFriendlyApiError(err), 'error');
    } finally {
      ui.drillGenerating = false;
      render();
    }
  };

  window.deleteCustomDrillSet = (drillId) => {
    const langId = state.activeLang;
    state.customDrills[langId] = (state.customDrills[langId] || []).filter(d => d.id !== drillId);
    saveState();
    startPatternDrill(null, langId);
    showToast('AI 생성 드릴을 삭제했습니다.');
  };

  window.cancelDrillRecord = () => {
    clearDrillTimer();
    voiceRec.cancel();
    if (ui.drill) {
      ui.drill.recording = false;
      ui.drill.remainSec = DRILL_SECONDS;
    }
    sound.playTap();
    render();
  };

  window.startDrillCountdownAndRecord = async () => {
    if (!ui.drill || ui.drill.loading) return;
    const langId = ui.drill.lang || state.activeLang;
    const list = getDrillsForLang(langId);
    const set = list.find(d => d.id === ui.drill.setId) || list[0];
    const step = set.steps[ui.drill.stepIdx];
    if (!step) return;

    if (ui.drill.recording) {
      await finishDrillVoiceTurn();
      return;
    }

    if (!(state.geminiApiKey || '').trim()) {
      showToast('음성 채점은 무료 Gemini 키가 필요합니다. 아래 텍스트 입력으로 바로 연습할 수 있어요!');
      return;
    }

    try {
      sound.playTap();
      await voiceRec.start({});
      ui.drill.recording = true;
      ui.drill.running = true;
      ui.drill.remainSec = DRILL_SECONDS;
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

    const langId = ui.drill.lang || state.activeLang;
    const lang = getLangData(langId);
    const list = getDrillsForLang(langId);
    const set = list.find(d => d.id === ui.drill.setId) || list[0];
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
        prompt: `대상 언어: ${lang.name}\n기준 문장: "${set.base}"\n변환 지시: "${step.cue}"\n모범 답안: "${step.expected}"\n첨부된 학습자 음성을 듣고 변환이 문법적으로 맞았는지 판정하세요.`,
        systemInstruction: `당신은 ${lang.name} ${DRILL_SECONDS}초 패턴 변형 드릴 코치입니다. 모범 답안과 어순·성별·유의어가 약간 달라도 문법적으로 자연스럽고 지시 조건을 충족하면 isCorrect: true로 채점하세요.`,
        responseSchema: schema,
        inlineData: { mimeType: audio.mimeType, data: audio.base64 },
        taskType: 'shadowing',
        forceGeminiAudio: true
      });
      recordDrillStepResult(langId, step, cleanStr(res.heardText, 220), !!res.isCorrect, cleanStr(res.noteKo, 180));
    } catch (err) {
      showToast(formatFriendlyApiError(err), 'error');
    } finally {
      if (ui.drill) ui.drill.loading = false;
      render();
    }
  }

  window.submitDrillTextTurn = () => {
    if (!ui.drill || ui.drill.loading) return;
    const langId = ui.drill.lang || state.activeLang;
    const list = getDrillsForLang(langId);
    const set = list.find(d => d.id === ui.drill.setId) || list[0];
    const step = set.steps[ui.drill.stepIdx];
    const typed = String(getDraft('drill-text-input', '')).trim();
    if (!typed) return;
    const ok = foldLatin(normalizeAnswer(typed)) === foldLatin(normalizeAnswer(step.expected));
    setDraft('drill-text-input', '');
    recordDrillStepResult(langId, step, typed, ok, ok ? '정확하게 변환했어요!' : `모범 답안: ${step.expected}`);
    render();
  };

  function recordDrillStepResult(langId, step, userText, ok, note) {
    if (!ui.drill) return;
    if (ok) sound.playCorrect(); else sound.playWrong();
    updateNodeMastery(langId, [step.tag], ok, ok ? null : step.tag, null);
    ui.drill.results.push({ cue: step.cue, expected: step.expected, userText, ok, note, tag: step.tag });
    ui.drill.stepIdx += 1;
    playPhraseAudio(step.expected, getLocaleForLang(langId), 0.95);
  }

  function renderPatternDrillSubView() {
    const langId = state.activeLang;
    const lang = getLangData(langId);
    const locale = lang.locale;
    const graph = GRAMMAR_GRAPHS[langId] || {};
    const list = getDrillsForLang(langId);

    if (!ui.drill || ui.drill.lang !== langId || !list.some(d => d.id === ui.drill.setId)) {
      initPatternDrillState(list[0].id, langId);
    }
    const d = ui.drill;
    const set = list.find(x => x.id === d.setId) || list[0];
    const done = d.stepIdx >= set.steps.length;
    const step = set.steps[d.stepIdx];

    return `
      <div class="space-y-3">
        <div class="bg-[#F0F9FF] border-2 border-[#BAE6FD] rounded-3xl p-3.5 space-y-2.5">
          <div class="flex items-center justify-between gap-2">
            <span class="text-[11px] font-black text-[#0C4A6E]">🤖 시드 DB 기반 ${lang.name} ${DRILL_SECONDS}초 드릴 무한 생성</span>
            <span class="text-[10px] font-bold text-[#0369A1]">${seedDB.getCardCount(langId) ? `📚 ${seedDB.getCardCount(langId).toLocaleString()}단어 연동` : '기본 커리큘럼'}</span>
          </div>
          <div class="grid grid-cols-2 gap-1.5">
            <select onchange="ui.drillFocusNode = this.value; render();" class="bg-white border border-[#BAE6FD] rounded-xl px-2.5 py-2 text-[11px] font-bold text-[#334155]">
              <option value="auto" ${ui.drillFocusNode === 'auto' ? 'selected' : ''}>🎯 약점·해금 노드 자동</option>
              ${Object.entries(graph).map(([id, cfg]) => `<option value="${id}" ${ui.drillFocusNode === id ? 'selected' : ''}>Stage ${cfg.stage} · ${escapeHtml(cfg.label)}</option>`).join('')}
            </select>
            <input id="drill-custom-topic" type="text" autocomplete="off" value="${escapeHtml(getDraft('drill-custom-topic', ''))}" oninput="setDraft('drill-custom-topic', this.value)" placeholder="상황(선택: 식당, 기차...)" class="bg-white border border-[#BAE6FD] rounded-xl px-2.5 py-2 text-[11px] font-bold" />
          </div>
          <button onclick="generateAiPatternDrillSet()" ${ui.drillGenerating ? 'disabled' : ''} class="btn-3d btn-sm-touch btn-blue w-full py-2.5 rounded-2xl text-xs font-black">
            ${ui.drillGenerating ? `⏳ 시드 단어로 새 ${DRILL_SECONDS}초 드릴 생성 중...` : `✨ 시드 DB로 새 ${DRILL_SECONDS}초 드릴 무한 생성`}
          </button>
        </div>

        <div class="flex gap-1.5 overflow-x-auto no-scrollbar pb-1">
          ${list.map(item => `
            <button onclick="${on(() => startPatternDrill(item.id, langId))}" class="px-3 py-2 rounded-2xl text-xs font-extrabold whitespace-nowrap border-2 ${item.id === set.id ? 'bg-[#F3E8FF] border-[#CE82FF] text-[#7E22CE]' : 'bg-white border-[#E5E5E5] text-[#64748B]'}">
              ${item.isAiGenerated ? '✨ ' : ''}${escapeHtml(item.title)}
            </button>
          `).join('')}
        </div>

        <div class="bg-[#FAF5FF] border-2 border-[#E9D5FF] rounded-3xl p-4 space-y-2">
          <div class="flex items-center justify-between gap-2">
            <span class="text-[10px] font-black px-2 py-0.5 rounded-full bg-[#CE82FF] text-white">⚡ ${DRILL_SECONDS}초 타임어택 패턴 변형</span>
            <div class="flex items-center gap-1.5">
              ${set.isAiGenerated ? `<button onclick="${on(() => deleteCustomDrillSet(set.id))}" class="text-[11px] font-black text-[#EF4444] px-1">🗑️</button>` : ''}
              <button onclick="${on(() => playPhraseAudio(set.base, locale, 0.95))}" class="btn-3d btn-sm-touch btn-white px-2.5 py-1 rounded-xl text-xs font-black">🔊 기준 문장</button>
            </div>
          </div>
          <p class="text-base font-black text-[#3C3C3C] select-text">${escapeHtml(set.base)}</p>
          <p class="text-xs font-bold text-[#64748B]">${escapeHtml(set.baseKo)}</p>
        </div>

        ${!done ? `
          <div class="bg-white border-2 border-[#1CB0F6] rounded-3xl p-4 space-y-3 animate-pop">
            <div class="flex items-center justify-between">
              <span class="text-xs font-black text-[#1899D6]">미션 ${d.stepIdx + 1} / ${set.steps.length} · ${escapeHtml(graph[step.tag]?.label || '')}</span>
              <span id="drill-countdown-sec" class="text-sm font-black ${d.recording ? 'text-[#FF4B4B]' : 'text-[#64748B]'}">${d.recording ? `${d.remainSec}초` : `제한 ${DRILL_SECONDS}초`}</span>
            </div>
            <p class="text-base font-black text-[#3C3C3C]">${escapeHtml(step.cue)}</p>
            <p class="text-xs text-[#64748B]">목표 뜻: ${escapeHtml(step.ko)}</p>

            ${d.loading ? `
              <div class="py-4 text-center text-xs font-black text-[#7E22CE]">⏳ AI가 ${DRILL_SECONDS}초 변형 발화를 채점 중...</div>
            ` : d.recording ? `
              <div class="grid grid-cols-3 gap-2">
                <button onclick="cancelDrillRecord()" class="btn-3d btn-white py-3.5 rounded-2xl text-xs font-black voice-touch">취소</button>
                <button onclick="startDrillCountdownAndRecord()" class="col-span-2 btn-3d btn-red animate-voice-pulse py-3.5 rounded-2xl text-sm font-black voice-touch">⏹️ 말하기 완료 · 채점</button>
              </div>
            ` : `
              <button onclick="startDrillCountdownAndRecord()" class="btn-3d btn-purple w-full py-3.5 rounded-2xl text-sm font-black voice-touch">🎙️ ${DRILL_SECONDS}초 카운트다운 시작 & 말하기</button>
              <form onsubmit="event.preventDefault(); submitDrillTextTurn();" class="flex gap-2 pt-1">
                <input id="drill-text-input" type="text" autocomplete="off" value="${escapeHtml(getDraft('drill-text-input', ''))}" oninput="setDraft('drill-text-input', this.value)" placeholder="마이크가 어려우면 직접 입력..." class="flex-1 bg-[#F8FAFC] border-2 border-[#E2E8F0] rounded-xl px-3 py-2 text-xs font-bold" />
                <button type="submit" class="btn-3d btn-sm-touch btn-blue px-3.5 rounded-xl text-xs font-black">확인</button>
              </form>
            `}
          </div>
        ` : `
          <div class="bg-[#F0FDF4] border-2 border-[#58CC02] rounded-3xl p-4 space-y-2.5 text-center animate-pop">
            <div class="text-2xl">🎉</div>
            <div class="text-sm font-black text-[#15803D]">3단계 ${DRILL_SECONDS}초 패턴 변형 완료! (${d.results.filter(r => r.ok).length}/${d.results.length} 성공)</div>
            <p class="text-[11px] text-[#166534]">틀린 문법 노드는 스마트 세션 보강 큐에 자동 반영되었습니다.</p>
            <div class="grid grid-cols-2 gap-2">
              <button onclick="${on(() => startPatternDrill(set.id, langId))}" class="btn-3d btn-white py-2.5 rounded-2xl text-xs font-black">🔁 다시 도전</button>
              <button onclick="generateAiPatternDrillSet()" ${ui.drillGenerating ? 'disabled' : ''} class="btn-3d btn-green py-2.5 rounded-2xl text-xs font-black">✨ 새 드릴 생성</button>
            </div>
          </div>
        `}

        ${d.results.length ? `
          <div class="space-y-2">
            ${d.results.map(r => `
              <div class="bg-white border-2 ${r.ok ? 'border-[#86EFAC]' : 'border-[#FCA5A5]'} rounded-2xl p-3 text-xs space-y-1">
                <div class="flex items-center justify-between gap-2">
                  <span class="font-black ${r.ok ? 'text-[#15803D]' : 'text-[#DC2626]'}">${r.ok ? '✅' : '❌'} ${escapeHtml(r.cue)}</span>
                  <button onclick="${on(() => playPhraseAudio(r.expected, locale, 0.95))}" class="btn-3d btn-sm-touch btn-white w-7 h-7 rounded-lg text-xs shrink-0">🔊</button>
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
      ? '🎭 몰입 리캐스팅 ON: 대화 중 교정을 숨기고 세션 종료 후 리포트로 모아 봅니다.'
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
    const graph = GRAMMAR_GRAPHS[langId] || {};
    let added = 0;
    (ui.roleplayHistory || []).forEach(m => {
      if (m.role !== 'ai') return;
      if (Array.isArray(m.errorTags) && m.errorTags.length) {
        m.errorTags.forEach(tag => {
          if (graph[tag]) {
            state.remediationQueue[langId].push({ errorTag: tag, excludeId: null });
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
    state.remediationQueue[langId] = (state.remediationQueue[langId] || []).slice(-6);
    saveState();
    ui.roleplayReportOpen = false;
    showToast(added > 0 ? `약점 문법 ${added}개와 추천 표현을 복습 큐에 반영했습니다! 🧠` : '추천 표현을 단어장에 저장했습니다! ⭐');
  };

  const origSendVoiceRoleplayAudio = window.sendVoiceRoleplayAudio || sendVoiceRoleplayAudio;
  async function enhancedSendVoiceRoleplayAudio(audio) {
    const beforeLen = ui.roleplayHistory.length;
    await origSendVoiceRoleplayAudio(audio);

    const langId = state.activeLang;
    const aiMsg = ui.roleplayHistory[ui.roleplayHistory.length - 1];
    const userMsg = ui.roleplayHistory[beforeLen];
    if (aiMsg && aiMsg.role === 'ai' && !aiMsg.isError) {
      const refText = aiMsg.betterExpression || userMsg?.target || '';
      const info = analyzeGrammarNodes(langId, refText);
      const hasIssue = !aiMsg.alreadyNatural && ((aiMsg.pronScore > 0 && aiMsg.pronScore < 82) || !!aiMsg.betterExpression);
      aiMsg.errorTags = hasIssue ? info.nodes.slice(0, 2) : [];
      if (hasIssue && aiMsg.errorTags.length) {
        updateNodeMastery(langId, aiMsg.errorTags, false, aiMsg.errorTags[0], null);
      } else if (aiMsg.pronScore >= 85) {
        updateNodeMastery(langId, info.nodes, true);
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
    const langId = state.activeLang;
    const lang = getLangData(langId);
    const graph = GRAMMAR_GRAPHS[langId] || {};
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
                ${allTags.map(tag => `<span class="px-2 py-0.5 rounded-lg bg-white border border-[#FECDD3] text-[10px] font-black text-[#BE123C]">${escapeHtml(graph[tag]?.label || tag)}</span>`).join('')}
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

  const origRenderAiTutorTab = window.renderAiTutorTab || renderAiTutorTab;
  function enhancedRenderAiTutorTab() {
    ensureAdaptiveState();
    const subModes = [
      { id: 'chat', label: '💬 질문방' },
      { id: 'generator', label: '✨ 퀴즈' },
      { id: 'drill', label: `⚡ ${DRILL_SECONDS}초 드릴` },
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
          ${renderPatternDrillSubView()}
        </div>
      `;
    }

    let html = origRenderAiTutorTab();
    html = html.replace(
      /<div class="grid grid-cols-3 gap-1\.5 bg-\[#F1F5F9\] p-1\.5 rounded-2xl">[\s\S]*?<\/div>/,
      `<div class="grid grid-cols-4 gap-1 bg-[#F1F5F9] p-1.5 rounded-2xl">
        ${subModes.map(sm => `
          <button onclick="switchAiSubMode('${sm.id}')" class="py-2 px-1 rounded-xl text-[11px] font-black ${ui.aiSubMode === sm.id ? 'bg-white text-[#7E22CE] shadow-sm' : 'text-[#64748B]'}">${sm.label}</button>
        `).join('')}
      </div>`
    );

    if (ui.aiSubMode === 'roleplay') {
      const rateBtnText = `>${ui.roleplayRate === 1.0 ? '⚡ 속도 1.0x (보통)' : '🐢 속도 0.8x (천천히)'}</button>`;
      const rpExtraBtns = `
        <button onclick="toggleRoleplayImmersionMode()" class="px-2.5 py-1 rounded-xl border text-[11px] font-black ${ui.roleplayImmersionMode ? 'bg-[#FAF5FF] border-[#CE82FF] text-[#7E22CE]' : 'bg-white border-[#E2E8F0] text-[#64748B]'}">
          ${ui.roleplayImmersionMode ? '🎭 몰입 모드 ON (교정 숨김)' : '🎭 몰입 모드 OFF'}
        </button>
        <button onclick="openRoleplayReportModal()" class="px-2.5 py-1 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] text-[#92400E] text-[11px] font-black">
          📊 세션 리포트
        </button>
      `;
      html = html.replace(rateBtnText, rateBtnText + rpExtraBtns);

      if (ui.roleplayImmersionMode) {
        html = html.replace(/<div class="bg-\[#F0FDF4\] border border-\[#BBF7D0\] rounded-2xl px-3 py-2[\s\S]*?<\/div>\s*<\/div>/g, '');
        html = html.replace(/<div class="bg-\[#FFFBEB\] border border-\[#FDE68A\] rounded-2xl px-3 py-2\.5[\s\S]*?<\/div>(?=\s*<div class="flex items-start gap-2">)/g, '');
      }
      html += renderRoleplayReportModal();
    }
    return html;
  }
  window.renderAiTutorTab = enhancedRenderAiTutorTab;

  // ==========================================================================
  // 11. 탭·언어 전환 정리 & 백업 확장
  // ==========================================================================
  const origSwitchTab = window.switchTab;
  window.switchTab = (tabId) => {
    clearDrillTimer();
    stopAiTtsPlayback();
    if (ui.drill?.recording) { voiceRec.cancel(); ui.drill.recording = false; }
    if (ui.speakRecallRecording) { voiceRec.cancel(); ui.speakRecallRecording = false; }
    origSwitchTab(tabId);
  };

  const origSwitchAiSubMode = window.switchAiSubMode;
  window.switchAiSubMode = (subMode) => {
    clearDrillTimer();
    stopAiTtsPlayback();
    if (ui.drill?.recording) { voiceRec.cancel(); ui.drill.recording = false; }
    origSwitchAiSubMode(subMode);
  };

  const origChangeLanguage = window.changeLanguage;
  window.changeLanguage = (langId) => {
    clearDrillTimer();
    stopAiTtsPlayback();
    if (ui.drill?.recording) { voiceRec.cancel(); ui.drill.recording = false; }
    ui.drill = null;
    ui.drillFocusNode = 'auto';
    origChangeLanguage(langId);
  };

  const origBuildBackupJson = window.buildBackupJson || buildBackupJson;
  window.buildBackupJson = function enhancedBuildBackupJson() {
    const obj = JSON.parse(origBuildBackupJson());
    obj.grammarMastery = state.grammarMastery;
    obj.remediationQueue = state.remediationQueue;
    obj.customDrills = state.customDrills;
    obj.ttsMode = state.ttsMode;
    return JSON.stringify(obj, null, 2);
  };

  render();
})();
/**
 * ============================================================================
 * LingoPocket AI — 무료 웹 원어민 TTS + Gemini 키 TTS 모델 자동 탐색 패치 v3
 * (adaptive-it.js 맨 끝 })(); 바로 아래에 이어 붙여 사용)
 * ============================================================================
 */
(function initWebAndGeminiTtsPatchV3() {
  if (window.__LP_TTS_PATCH_V3__) return;
  window.__LP_TTS_PATCH_V3__ = true;

  const webAudioEl = new Audio();
  webAudioEl.playsInline = true;
  webAudioEl.preload = 'none';

  let webTtsToken = 0;
  let keyTtsModelsCache = null;

  function setDiagV3(msg, ok = null) {
    ui.audioDiag = { msg: String(msg || ''), ok, at: Date.now() };
    if (ui.aiModal) render();
  }

  function stopWebAudio() {
    webTtsToken++;
    try { webAudioEl.pause(); } catch (e) {}
    try { webAudioEl.removeAttribute('src'); webAudioEl.load(); } catch (e) {}
  }

  // 긴 문장을 160자 이하 청크로 분할 (무료 웹 TTS 길이 제한 대응)
  function splitTtsChunks(text, maxLen = 160) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return [];
    if (clean.length <= maxLen) return [clean];
    const parts = clean.match(/[^.!?,;]+[.!?,;]?/g) || [clean];
    const chunks = [];
    let cur = '';
    for (const p of parts) {
      const s = p.trim();
      if (!s) continue;
      if ((cur + ' ' + s).trim().length <= maxLen) {
        cur = (cur + ' ' + s).trim();
      } else {
        if (cur) chunks.push(cur);
        cur = s.slice(0, maxLen);
      }
    }
    if (cur) chunks.push(cur);
    return chunks;
  }

  function localeToTl(locale) {
    const base = String(locale || 'en').toLowerCase().split('-')[0];
    return ['en', 'it', 'de'].includes(base) ? base : 'en';
  }

  // 무료 웹 원어민 음성 재생 (HTML5 <audio> — CORS 제약 없이 GitHub Pages에서 동작)
  async function playFreeWebTts(text, locale, rate = 1.0, token = null) {
    const myToken = ++webTtsToken;
    const tl = localeToTl(locale);
    const chunks = splitTtsChunks(text, 160);
    if (!chunks.length) throw new Error('빈 텍스트');

    const safeRate = Math.max(0.55, Math.min(1.4, Number(rate) || 1.0));

    for (const chunk of chunks) {
      if (myToken !== webTtsToken || (token !== null && token !== sound.speakToken)) return false;
      const url = `https://translate.googleapis.com/translate_tts?ie=UTF-8&client=gtx&tl=${encodeURIComponent(tl)}&q=${encodeURIComponent(chunk)}`;

      await new Promise((resolve, reject) => {
        let settled = false;
        const done = (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          webAudioEl.onended = null;
          webAudioEl.onerror = null;
          if (err) reject(err);
          else resolve();
        };
        const timer = setTimeout(() => done(new Error('웹 음성 응답 시간 초과')), 7000);
        webAudioEl.onended = () => done(null);
        webAudioEl.onerror = () => done(new Error('웹 음성 로드 실패'));
        webAudioEl.src = url;
        webAudioEl.playbackRate = safeRate;
        const p = webAudioEl.play();
        if (p && typeof p.catch === 'function') {
          p.catch(err => done(err || new Error('재생 차단됨')));
        }
      });
    }

    sound.lastStatus = { ok: true, locale, voice: `🌐 무료 웹 원어민 (${tl})`, at: Date.now() };
    setDiagV3(`✅ 무료 웹 원어민 음성 재생됨 (${tl})`, true);
    return true;
  }

  // 내 Gemini API 키에서 실제 지원하는 TTS 모델 목록 조회
  window.checkMyGeminiTtsModels = async () => {
    const apiKey = String(state.geminiApiKey || '').trim();
    if (!apiKey) {
      setDiagV3('⚠️ 먼저 위쪽에서 Gemini API 키를 입력하고 저장해 주세요.', false);
      return;
    }
    setDiagV3('🔍 내 Gemini 키의 TTS 지원 모델 목록을 조회하는 중...', null);
    try {
      const res = await fetchWithTimeout('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', {
        headers: { 'x-goog-api-key': apiKey }
      }, 10000);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const ttsModels = (data.models || [])
        .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
        .map(m => String(m.name || '').replace(/^models\//, ''))
        .filter(id => /tts/i.test(id) && !/live|embedding/i.test(id));
      keyTtsModelsCache = ttsModels;
      if (ttsModels.length) {
        setDiagV3(`✅ 내 키 지원 TTS 모델 (${ttsModels.length}개): ${ttsModels.join(', ')}`, true);
      } else {
        setDiagV3('ℹ️ 현재 키에서 전용 TTS 모델이 검색되지 않았습니다. [🌐 무료 웹 음성] 모드를 추천합니다.', false);
      }
    } catch (err) {
      setDiagV3(`⚠️ 모델 목록 조회 실패: ${err.message}`, false);
    }
  };

  window.testWebTtsDirect = () => {
    const ld = getLangData(state.activeLang);
    const token = ++sound.speakToken;
    setDiagV3(`🌐 무료 웹 원어민 발음 테스트 중 (${ld.locale})...`, null);
    playFreeWebTts(TTS_TEST_SENTENCES[state.activeLang] || 'Hello!', ld.locale, 1.0, token)
      .catch(err => setDiagV3(`⚠️ 무료 웹 음성 실패: ${err.message}`, false));
  };

  // 기본 발음 모드를 무료 웹 음성 우선('web')으로 설정
  if (!['web', 'ai', 'device'].includes(state.ttsMode)) {
    state.ttsMode = 'web';
    saveState();
  }

  window.setTtsMode = (mode) => {
    if (!['web', 'ai', 'device'].includes(mode)) return;
    if (mode === 'ai' && !String(state.geminiApiKey || '').trim()) {
      showToast('Gemini AI 음성은 API 키를 먼저 저장해 주세요.', 'error');
      return;
    }
    state.ttsMode = mode;
    saveState();
    sound.playTap();
    render();
  };

  const prevStop = sound.stop.bind(sound);
  const prevSpeak = sound.speak.bind(sound);

  sound.stop = function patchedStopV3() {
    stopWebAudio();
    prevStop();
  };

  sound.speak = function patchedSpeakV3(text, locale, rate = 1.0) {
    if (!text) return;
    stopWebAudio();
    const mode = state.ttsMode || 'web';
    const isSingleWordTap = !!ui.lesson && String(text).trim().split(/\s+/).length <= 1;

    // 1) 무료 웹 원어민 모드 (또는 퀴즈 중 1단어 칩 터치)
    if (mode === 'web' || (mode === 'ai' && isSingleWordTap)) {
      if ('speechSynthesis' in window) {
        try { window.speechSynthesis.cancel(); } catch (e) {}
      }
      const token = ++sound.speakToken;
      playFreeWebTts(text, locale, rate, token).catch(() => {
        // 무료 웹 음성이 실패하면 빨간 팝업 없이 기존 엔진(Gemini AI → 기기 내장)으로 조용히 폴백
        if (token === sound.speakToken) {
          prevSpeak(text, locale, rate);
        }
      });
      return;
    }

    // 2) AI 원어민 모드 또는 기기 내장 모드
    prevSpeak(text, locale, rate);
  };

  // 설정 모달 버튼 3개를 [🌐 무료 웹(추천) / 🎙️ AI 원어민 / 📱 기기 내장] + [🔍 내 키 TTS 모델 확인]으로 교체
  const prevRenderSettings = window.renderAiSettingsModal;
  window.renderAiSettingsModal = function patchedSettingsV3() {
    let html = prevRenderSettings();
    if (!html) return html;
    const m = state.ttsMode || 'web';

    html = html.replace(
      /<div class="grid grid-cols-3 gap-1 bg-white\/80 p-1 rounded-xl border border-\[#BAE6FD\]">[\s\S]*?<\/div>/,
      `<div class="grid grid-cols-3 gap-1 bg-white/80 p-1 rounded-xl border border-[#BAE6FD]">
        <button onclick="setTtsMode('web')" class="py-1.5 px-1 rounded-lg text-[10px] font-black ${m === 'web' ? 'bg-[#1CB0F6] text-white' : 'text-[#0369A1]'}">🌐 무료 웹(추천)</button>
        <button onclick="setTtsMode('ai')" class="py-1.5 px-1 rounded-lg text-[10px] font-black ${m === 'ai' ? 'bg-[#7E22CE] text-white' : 'text-[#6B21A8]'}">🎙️ AI 원어민</button>
        <button onclick="setTtsMode('device')" class="py-1.5 px-1 rounded-lg text-[10px] font-black ${m === 'device' ? 'bg-[#334155] text-white' : 'text-[#64748B]'}">📱 기기 내장</button>
      </div>`
    );

    html = html.replace(
      '<button onclick="testDeviceTtsDirect()" class="btn-3d btn-sm-touch btn-white py-1.5 rounded-xl text-[10px] font-black">📱 2. 기기 발음</button>',
      '<button onclick="testWebTtsDirect()" class="btn-3d btn-sm-touch btn-blue py-1.5 rounded-xl text-[10px] font-black">🌐 2. 무료 웹</button>'
    );

    const modelCheckBtn = `<button onclick="checkMyGeminiTtsModels()" class="w-full py-1.5 rounded-xl bg-[#FAF5FF] border border-[#D8B4FE] text-[10px] font-black text-[#7E22CE]">🔍 내 Gemini 키 지원 TTS 모델 확인</button>`;
    const anchor = '<div class="font-black">🔊 원어민 발음 엔진 & 테스트</div>';
    if (html.includes(anchor) && !html.includes('checkMyGeminiTtsModels')) {
      html = html.replace(anchor, modelCheckBtn + anchor);
    }
    return html;
  };

  render();
})();
