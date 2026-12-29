// Polyfill de fetch para ambiente local Electron (file://) rotear requisições /api/ para http://localhost:8080
function swallowed(err, where) {
  if (typeof window !== 'undefined' && typeof window.__papaSwallowed === 'function') {
    window.__papaSwallowed(err, where);
  }
}
if (typeof window !== 'undefined' && window.location && window.location.protocol === 'file:') {
  const _origFetch = window.fetch;
  window.fetch = function(input, init) {
    if (typeof input === 'string' && (input.startsWith('/api/') || input.startsWith('/youtube') || input.startsWith('/search') || input.startsWith('/filmes') || input.startsWith('/ipcam-live'))) {
      input = 'http://localhost:8080' + input;
    } else if (input instanceof URL && input.protocol === 'file:' && input.pathname.startsWith('/api/')) {
      input = new URL('http://localhost:8080' + input.pathname + input.search);
    }
    return _origFetch.call(this, input, init);
  };
}

function resolveMediaUrl(url) {
  if (!url || typeof url !== 'string') return '';
  let trimmed = url.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/')) {
    if (typeof window !== 'undefined' && window.location && window.location.protocol === 'file:') {
      trimmed = 'http://localhost:8080' + trimmed;
    }
  }
  // Garante bypass do aviso do ngrok no streaming direto de áudio nativo
  if (trimmed.includes('/api/stream-') || trimmed.includes('/api/audio-')) {
    if (!trimmed.includes('ngrok-skip-browser-warning')) {
      const sep = trimmed.includes('?') ? '&' : '?';
      trimmed = trimmed + sep + 'ngrok-skip-browser-warning=1';
    }
    if (typeof window !== 'undefined' && typeof window.__pplEncryptUrl === 'function') {
      trimmed = window.__pplEncryptUrl(trimmed);
    }
  }
  return trimmed;
}

// Identificador desta instância (celular ou Electron). Global: usado pelo polyfill,
// pelo pré-aquecimento de playlist, isolamento de playlists por dispositivo e histórico do DJ.
const CLIENT_ID = (() => {
  try {
    if (typeof window !== 'undefined' && window.torBrowserAPI && window.torBrowserAPI.isElectron) {
      return 'desktop_host';
    }
    if (typeof navigator !== 'undefined' && /electron/i.test(navigator.userAgent || '')) {
      return 'desktop_host';
    }
    // Outros navegadores (mesmo em localhost) recebem ID próprio: playlists exclusivas por dispositivo/navegador.
  } catch(e) { swallowed(e, 'musica:top@49'); }
  let id = null;
  try { id = localStorage.getItem('papaleguas_client_id'); } catch(e) { swallowed(e, 'musica:top@51'); }
  if (!id) {
    id = 'cli_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 9);
    try { localStorage.setItem('papaleguas_client_id', id); } catch(e) { swallowed(e, 'musica:top@54'); }
  }
  return id;
})();

function getMusicLocaleRequestParams() {
  let rawCountry = 'AUTO';
  try {
    rawCountry = localStorage.getItem('papaleguas_music_country') || localStorage.getItem('papaleguas_selected_country') || 'AUTO';
  } catch (e) { swallowed(e, 'musica:locale'); }
  const country = (rawCountry && /^[A-Z]{2}$/i.test(rawCountry) && rawCountry.toUpperCase() !== 'AUTO')
    ? rawCountry.toUpperCase()
    : 'AUTO';
  const lang = (window.__pplUiLang && window.__pplUiLang !== 'pt')
    ? window.__pplUiLang
    : ((typeof navigator !== 'undefined' && (navigator.language || (navigator.languages && navigator.languages[0]))) || 'pt-BR');
  const forceLang = (window.__pplUiLangForced && window.__pplUiLang) ? window.__pplUiLang : '';
  return { country, lang, forceLang };
}

async function fetchMusicJson(url, options = {}, timeoutMs = 15000, buildFallback = null) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let timer = null;
  if (controller && timeoutMs > 0) {
    timer = setTimeout(() => {
      try { controller.abort(); } catch (e) {}
    }, timeoutMs);
  }
  try {
    const mergedHeaders = Object.assign({ 'X-Client-Id': CLIENT_ID }, (options && options.headers) || {});
    const fetchOpts = Object.assign({}, options, { headers: mergedHeaders });
    if (controller) fetchOpts.signal = controller.signal;
    const res = await fetch(url, fetchOpts);
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok) {
      if (data && typeof data === 'object' && data.success === false) return data;
      return typeof buildFallback === 'function'
        ? buildFallback(false, new Error('http_' + res.status))
        : { success: false };
    }
    return (data && typeof data === 'object')
      ? data
      : (typeof buildFallback === 'function' ? buildFallback(false, new Error('invalid_json')) : { success: false });
  } catch (e) {
    const isTimeout = Boolean(e && (e.name === 'AbortError' || /abort/i.test(String(e.message || ''))));
    return typeof buildFallback === 'function' ? buildFallback(isTimeout, e) : { success: false };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function getDjErrorReply(langCode, isTimeout) {
  const l = String(langCode || 'pt').toLowerCase().slice(0, 2);
  if (isTimeout) {
    if (l === 'es') return 'El DJ tardó demasiado en responder. Inténtalo de nuevo.';
    if (l === 'en') return 'DJ request timed out. Please try again.';
    return 'O DJ demorou para responder. Tente novamente.';
  }
  if (l === 'es') return 'Error de conexión con el DJ.';
  if (l === 'en') return 'Connection error.';
  return 'Erro de conexão com o DJ. Tente novamente.';
}

// Polyfill de torBrowserAPI para funcionamento pleno no celular (mobile web / iframe)
if (!window.torBrowserAPI) {
  window.torBrowserAPI = {
    isElectron: false,
    searchMusic: (query, limit = 30, index = 0) => fetchMusicJson(
      `/api/search?q=${encodeURIComponent(query)}&limit=${limit}&index=${index}&clientId=${encodeURIComponent(CLIENT_ID)}`,
      {},
      15000,
      () => ({ success: false, results: [] })
    ),
    searchPlaylists: (query) => {
      const { country, forceLang } = getMusicLocaleRequestParams();
      const forced = forceLang ? ('&ui_lang=' + encodeURIComponent(forceLang)) : '';
      return fetchMusicJson(
        `/api/playlists?q=${encodeURIComponent(query || '')}&country=${encodeURIComponent(country)}${forced}&clientId=${encodeURIComponent(CLIENT_ID)}`,
        {},
        15000,
        () => ({ success: false, results: [] })
      );
    },
    searchAll: (query) => fetchMusicJson(
      `/api/all?q=${encodeURIComponent(query)}&clientId=${encodeURIComponent(CLIENT_ID)}`,
      {},
      15000,
      () => ({ success: false, results: [] })
    ),
    getPlaylistTracks: (playlistId) => fetchMusicJson(
      `/api/playlist-tracks?id=${encodeURIComponent(playlistId)}&clientId=${encodeURIComponent(CLIENT_ID)}`,
      {},
      15000,
      () => ({ success: false, tracks: [] })
    ),
    getAiMusicRecommendations: (query, category, excludeTitles) => {
      const { country, lang, forceLang } = getMusicLocaleRequestParams();
      return fetchMusicJson(
        '/api/recommendations',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query, category, excludeTitles, clientId: CLIENT_ID, country, lang, forceLang })
        },
        25000,
        () => ({ success: false, results: [] })
      );
    },
    chatDjPapaleguas: (userMessage, history, excludeTitles, trackCount, mixGenres) => {
      const { country, lang, forceLang } = getMusicLocaleRequestParams();
      return fetchMusicJson(
        '/api/dj-chat',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            userMessage,
            history,
            excludeTitles,
            trackCount,
            mixGenres: Array.isArray(mixGenres) ? mixGenres : [],
            clientId: CLIENT_ID,
            country,
            lang,
            forceLang
          })
        },
        25000,
        (isTimeout) => ({ success: false, reply: getDjErrorReply(lang, isTimeout), results: [] })
      );
    },
    getFullAudioStream: ({ title, artist }) => fetchMusicJson(
      '/api/audio-stream',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, artist, clientId: CLIENT_ID })
      },
      30000,
      () => ({ success: false })
    )
  };
}

const btnSpotify = document.getElementById('btn-spotify');
const spotifyModal = document.getElementById('spotify-modal');
const closeSpotifyModalBtn = document.getElementById('close-spotify-modal-btn');
const btnSpotifyOpenTab = document.getElementById('btn-spotify-open-tab');
const spotifySearchInput = document.getElementById('spotify-search-input');
const btnSpClear = document.getElementById('btn-sp-clear');
const spFilterChips = document.querySelectorAll('.sp-chip');
const spHeroCard = document.getElementById('sp-hero-card');
const spHeroImg = document.getElementById('sp-hero-img');
const spHeroTitle = document.getElementById('sp-hero-title');
const spHeroSub = document.getElementById('sp-hero-sub');
const spHeroPlayBtn = document.getElementById('sp-hero-play-btn');
const spTrackList = document.getElementById('sp-track-list');
const spScrollBody = document.getElementById('sp-scroll-body');
const spInfiniteLoader = document.getElementById('sp-infinite-loader');
const spInfiniteText = document.getElementById('sp-infinite-text');

// Barra inferior de reprodução
const spBottomPlayer = document.getElementById('sp-bottom-player');
const spMiniThumb = document.getElementById('sp-mini-thumb');
const spMiniTitle = document.getElementById('sp-mini-title');
const spMiniArtist = document.getElementById('sp-mini-artist');
const btnSpPlayPause = document.getElementById('btn-sp-play-pause');
const spMainPlayIcon = document.getElementById('sp-main-play-icon');
const btnSpPrev = document.getElementById('btn-sp-prev');
const btnSpNext = document.getElementById('btn-sp-next');
const btnSpShuffle = document.getElementById('btn-sp-shuffle');
const btnSpRepeat = document.getElementById('btn-sp-repeat');
const musicDeckA = document.getElementById('spotify-preview-audio');
const musicDeckB = document.getElementById('spotify-crossfade-audio');
const musicDecks = [musicDeckA, musicDeckB].filter(Boolean);
let spotifyPreviewAudio = musicDeckA;

function getStandbyMusicDeck() {
  if (!musicDeckB) return musicDeckA;
  return spotifyPreviewAudio === musicDeckA ? musicDeckB : musicDeckA;
}

// Player Expandido (Tela Cheia / Tocando Agora)
const spExpandedPlayer = document.getElementById('sp-expanded-player');
const btnSpExpandedClose = document.getElementById('btn-sp-expanded-close');
const spExpandedBg = document.getElementById('sp-expanded-bg');
const spExpandedArt = document.getElementById('sp-expanded-art');
const spExpandedTitle = document.getElementById('sp-expanded-title');
const spExpandedArtist = document.getElementById('sp-expanded-artist');
const spExpandedFill = document.getElementById('sp-expanded-progress-fill');
const spExpandedThumb = document.getElementById('sp-expanded-progress-thumb');
const spExpandedTimeCur = document.getElementById('sp-expanded-time-cur');
const spExpandedTimeDur = document.getElementById('sp-expanded-time-dur');
const spExpandedProgressContainer = document.getElementById('sp-expanded-progress-bar-container');
const btnSpExpandedPlay = document.getElementById('btn-sp-expanded-play');
const spExpandedPlayIcon = document.getElementById('sp-expanded-play-icon');
const btnSpExpandedNext = document.getElementById('btn-sp-expanded-next');
const btnSpExpandedPrev = document.getElementById('btn-sp-expanded-prev');
const btnSpExpandedShuffle = document.getElementById('btn-sp-expanded-shuffle');
const btnSpExpandedRepeat = document.getElementById('btn-sp-expanded-repeat');

// ==========================================================================
// EQUALIZADOR PROFISSIONAL (4 bandas + curva de resposta ao vivo)
// ==========================================================================
const MUSIC_EQ_BANDS = [
  { key: 'bass', type: 'lowshelf', freq: 80, q: 0.9 },
  { key: 'mid', type: 'peaking', freq: 1000, q: 0.8 },
  { key: 'presence', type: 'peaking', freq: 3200, q: 1.0 },
  { key: 'treble', type: 'highshelf', freq: 9000, q: 0.9 }
];
const MUSIC_EQ_PRESETS = {
  flat: { label: 'Flat', bass: 0, mid: 0, presence: 0, treble: 0 },
  bass: { label: 'Grave', bass: 8, mid: -1, presence: 0, treble: -1 },
  deep: { label: 'Grave Profundo', bass: 11, mid: -2, presence: -1, treble: 1 },
  treble: { label: 'Agudo', bass: -2, mid: 0, presence: 3, treble: 7 },
  pop: { label: 'Pop', bass: 4, mid: 1, presence: 2, treble: 3 },
  rock: { label: 'Rock', bass: 5, mid: -2, presence: 3, treble: 4 },
  vocal: { label: 'Voz', bass: -3, mid: 3, presence: 4, treble: 1 },
  club: { label: 'Clube', bass: 9, mid: -1, presence: 1, treble: 3 }
};
let musicEqCtx = null;
let musicEqFilters = {};
let musicEqReady = false;
let musicEqState = { enabled: true, bass: 0, mid: 0, presence: 0, treble: 0 };

// ==========================================================================
// MASTERIZAÇÃO PROFISSIONAL: VOLUME ALTO + PADRÃO UNIFORME (AGC RMS) + CROSSFADE
// ==========================================================================
const MUSIC_BOOST_PRESETS = {
  normal: { label: 'Normal', gain: 1.26 }, // +2.0 dB
  high:   { label: 'Alto',   gain: 1.78 }, // +5.0 dB (padrão)
  max:    { label: 'Máximo', gain: 2.45 }  // +7.8 dB (protegido pelo limiter)
};
const MUSIC_TARGET_RMS = 0.23; // ~ -12.8 dBFS RMS constante em todas as músicas
let musicMasterState = { boost: 'high', normalize: true, crossfadeSec: 5 };
const musicDeckGainMap = new Map();
let musicMixBus = null;
let musicPreAnalyser = null;
let musicAutoLevelGain = null;
let musicLoudnessBoostGain = null;
let musicMasterCompressor = null;
let musicBrickwallLimiter = null;
let musicAgcTimer = null;
let musicRmsBuffer = null;
let currentAutoLevelGain = 1.0;

function readSavedMusicMaster() {
  try {
    const raw = JSON.parse(localStorage.getItem('papaleguas_music_master_v1') || '{}');
    const boost = MUSIC_BOOST_PRESETS[raw.boost] ? raw.boost : 'high';
    const normalize = raw.normalize !== false;
    const cf = Number(raw.crossfadeSec);
    const crossfadeSec = Number.isFinite(cf) ? Math.max(0, Math.min(8, Math.round(cf))) : 5;
    return { boost, normalize, crossfadeSec };
  } catch (e) {
    return { boost: 'high', normalize: true, crossfadeSec: 5 };
  }
}

function saveMusicMasterState() {
  try { localStorage.setItem('papaleguas_music_master_v1', JSON.stringify(musicMasterState)); } catch (e) {}
}

function setDeckOutputLevel(deck, level) {
  if (!deck) return;
  const clamped = Math.max(0, Math.min(1, Number(level) || 0));
  if (musicEqReady && musicEqCtx && musicDeckGainMap.has(deck)) {
    const gNode = musicDeckGainMap.get(deck);
    try {
      gNode.gain.cancelScheduledValues(musicEqCtx.currentTime);
      gNode.gain.setValueAtTime(clamped, musicEqCtx.currentTime);
      deck.volume = 1.0;
      return;
    } catch (e) {}
  }
  try { deck.volume = clamped; } catch (e) {}
}

function stopStandbyDeckImmediately() {
  if (musicFadeInterval) {
    clearInterval(musicFadeInterval);
    musicFadeInterval = null;
  }
  if (musicPreFadeInterval) {
    clearInterval(musicPreFadeInterval);
    musicPreFadeInterval = null;
  }
  isCrossfading = false;
  crossfadePending = false;
  const standby = getStandbyMusicDeck();
  if (standby && standby !== spotifyPreviewAudio) {
    try { standby.pause(); } catch (e) {}
    setDeckOutputLevel(standby, 0);
  }
  if (spotifyPreviewAudio) {
    setDeckOutputLevel(spotifyPreviewAudio, 1.0);
  }
}

function resetAutoLevelForNewTrack() {
  currentAutoLevelGain = 1.0;
  if (musicEqReady && musicEqCtx && musicAutoLevelGain) {
    try {
      musicAutoLevelGain.gain.setTargetAtTime(1.0, musicEqCtx.currentTime, 0.14);
    } catch (e) {
      musicAutoLevelGain.gain.value = 1.0;
    }
  }
}

function applyMusicMasterSettings(patch, persist) {
  if (patch) {
    if (patch.boost && MUSIC_BOOST_PRESETS[patch.boost]) musicMasterState.boost = patch.boost;
    if (typeof patch.normalize === 'boolean') musicMasterState.normalize = patch.normalize;
    if (patch.crossfadeSec !== undefined) {
      const cf = Number(patch.crossfadeSec);
      if (Number.isFinite(cf)) musicMasterState.crossfadeSec = Math.max(0, Math.min(8, Math.round(cf)));
    }
  }
  if (musicEqReady && musicEqCtx && musicLoudnessBoostGain) {
    const targetBoost = (MUSIC_BOOST_PRESETS[musicMasterState.boost] || MUSIC_BOOST_PRESETS.high).gain;
    try {
      musicLoudnessBoostGain.gain.setTargetAtTime(targetBoost, musicEqCtx.currentTime, 0.04);
    } catch (e) {
      musicLoudnessBoostGain.gain.value = targetBoost;
    }
    if (!musicMasterState.normalize && musicAutoLevelGain) {
      currentAutoLevelGain = 1.0;
      try { musicAutoLevelGain.gain.setTargetAtTime(1.0, musicEqCtx.currentTime, 0.08); } catch (e) {}
    }
  }
  renderMusicMasterUi();
  if (persist) saveMusicMasterState();
}

function renderMusicMasterUi() {
  document.querySelectorAll('#sp-loudness-pills button').forEach((btn) => {
    btn.classList.toggle('is-on', btn.getAttribute('data-boost') === musicMasterState.boost);
  });
  const normToggle = document.getElementById('sp-norm-toggle');
  if (normToggle) normToggle.checked = Boolean(musicMasterState.normalize);
  const cfRange = document.getElementById('sp-crossfade-range');
  const cfLabel = document.getElementById('sp-crossfade-label');
  if (cfRange && cfRange.value !== String(musicMasterState.crossfadeSec)) cfRange.value = String(musicMasterState.crossfadeSec);
  if (cfLabel) cfLabel.textContent = musicMasterState.crossfadeSec > 0 ? `${musicMasterState.crossfadeSec}s` : 'OFF';
  const liveEl = document.getElementById('sp-norm-live');
  if (liveEl) {
    const db = 20 * Math.log10(Math.max(0.1, currentAutoLevelGain));
    liveEl.textContent = musicMasterState.normalize
      ? `Auto-Nível: ${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`
      : 'Auto-Nível: Desligado';
  }
}

function startMusicAutoLevelLoop() {
  if (musicAgcTimer) return;
  musicAgcTimer = setInterval(() => {
    if (!musicEqReady || !musicEqCtx || !musicPreAnalyser || !musicAutoLevelGain) return;
    if (musicEqCtx.state !== 'running') return;
    if (!musicMasterState.normalize) return;
    if (!spotifyPreviewAudio || spotifyPreviewAudio.paused || isCrossfading || crossfadePending) return;
    if (!musicRmsBuffer) musicRmsBuffer = new Float32Array(musicPreAnalyser.fftSize);
    musicPreAnalyser.getFloatTimeDomainData(musicRmsBuffer);
    let sumSq = 0;
    for (let i = 0; i < musicRmsBuffer.length; i++) {
      const s = musicRmsBuffer[i];
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / musicRmsBuffer.length);
    // Ignora silêncios/pausas (< -36 dBFS) para não subir chiado de fundo
    if (!isFinite(rms) || rms < 0.015) return;
    const desired = Math.max(0.48, Math.min(2.6, MUSIC_TARGET_RMS / rms));
    // Desce rápido para segurar músicas estouradas; sobe suave para não dar "pumping"
    const alpha = desired < currentAutoLevelGain ? 0.28 : 0.09;
    currentAutoLevelGain = currentAutoLevelGain + (desired - currentAutoLevelGain) * alpha;
    const tau = desired < currentAutoLevelGain ? 0.14 : 0.55;
    try {
      musicAutoLevelGain.gain.setTargetAtTime(currentAutoLevelGain, musicEqCtx.currentTime, tau);
    } catch (e) {
      musicAutoLevelGain.gain.value = currentAutoLevelGain;
    }
    if (!document.hidden) {
      const liveEl = document.getElementById('sp-norm-live');
      if (liveEl) {
        const db = 20 * Math.log10(Math.max(0.1, currentAutoLevelGain));
        liveEl.textContent = `Auto-Nível: ${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`;
      }
    }
  }, 120);
}

function getDeckOutputLevel(deck) {
  if (!deck) return 1.0;
  if (musicEqReady && musicEqCtx && musicDeckGainMap.has(deck)) {
    const val = Number(musicDeckGainMap.get(deck).gain.value);
    if (Number.isFinite(val)) return Math.max(0, Math.min(1, val));
  }
  const v = Number(deck.volume);
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 1.0;
}

function getDeckRemainingSeconds(deck) {
  if (!deck) return Infinity;
  const d = Number(deck.duration);
  const c = Number(deck.currentTime) || 0;
  if (Number.isFinite(d) && d > 0) return Math.max(0, d - c);
  return Infinity;
}

function runEqualPowerCrossfade(outgoingDeck, incomingDeck, durationSec, onComplete, startOutLevel = null) {
  if (musicFadeInterval) {
    clearInterval(musicFadeInterval);
    musicFadeInterval = null;
  }
  if (musicPreFadeInterval) {
    clearInterval(musicPreFadeInterval);
    musicPreFadeInterval = null;
  }
  const durMs = Math.max(200, Math.round((Number(durationSec) || 0) * 1000));
  if (!outgoingDeck || outgoingDeck === incomingDeck || durMs <= 200) {
    isCrossfading = false;
    crossfadePending = false;
    setDeckOutputLevel(incomingDeck, 1.0);
    if (outgoingDeck && outgoingDeck !== incomingDeck) {
      try { outgoingDeck.pause(); } catch (e) {}
      setDeckOutputLevel(outgoingDeck, 0);
    }
    if (typeof onComplete === 'function') onComplete();
    return;
  }

  isCrossfading = true;
  crossfadePending = false;
  const outStart = (startOutLevel !== null && Number.isFinite(Number(startOutLevel)))
    ? Math.max(0.05, Math.min(1.0, Number(startOutLevel)))
    : Math.max(0.05, getDeckOutputLevel(outgoingDeck));
  const startMs = Date.now();
  const outNode = musicEqReady && musicEqCtx && musicEqCtx.state === 'running' ? musicDeckGainMap.get(outgoingDeck) : null;
  const inNode = musicEqReady && musicEqCtx && musicEqCtx.state === 'running' ? musicDeckGainMap.get(incomingDeck) : null;
  let usingAudioCurve = false;

  // Curva perceptiva nítida: a música atual baixa gradualmente nos últimos 5s enquanto a próxima sobe suavemente
  const fadeOutCurveAt = (t) => outStart * Math.pow(Math.max(0, 1 - t), 1.35);
  const fadeInCurveAt = (t) => Math.pow(Math.max(0, t), 1.15);

  if (outNode && inNode) {
    try {
      const steps = 64;
      const outCurve = new Float32Array(steps);
      const inCurve = new Float32Array(steps);
      for (let i = 0; i < steps; i++) {
        const t = i / (steps - 1);
        outCurve[i] = fadeOutCurveAt(t);
        inCurve[i] = fadeInCurveAt(t);
      }
      const now = musicEqCtx.currentTime;
      const durSec = durMs / 1000;
      outgoingDeck.volume = 1.0;
      incomingDeck.volume = 1.0;
      outNode.gain.cancelScheduledValues(now);
      inNode.gain.cancelScheduledValues(now);
      outNode.gain.setValueCurveAtTime(outCurve, now, durSec);
      inNode.gain.setValueCurveAtTime(inCurve, now, durSec);
      usingAudioCurve = true;
    } catch (e) {
      usingAudioCurve = false;
    }
  }

  if (!usingAudioCurve) {
    setDeckOutputLevel(incomingDeck, 0.01);
    setDeckOutputLevel(outgoingDeck, outStart);
  }

  musicFadeInterval = setInterval(() => {
    const elapsed = Date.now() - startMs;
    const p = Math.min(1, Math.max(0, elapsed / durMs));
    if (!usingAudioCurve) {
      setDeckOutputLevel(outgoingDeck, fadeOutCurveAt(p));
      setDeckOutputLevel(incomingDeck, fadeInCurveAt(p));
    }
    if (p >= 1) {
      clearInterval(musicFadeInterval);
      musicFadeInterval = null;
      isCrossfading = false;
      crossfadePending = false;
      setDeckOutputLevel(incomingDeck, 1.0);
      setDeckOutputLevel(outgoingDeck, 0);
      try {
        outgoingDeck.pause();
        outgoingDeck.removeAttribute('src');
        outgoingDeck.dataset.preloadedKey = '';
        outgoingDeck.load();
      } catch (e) {}
      if (typeof onComplete === 'function') onComplete();
    }
  }, usingAudioCurve ? 120 : 40);
}

function clampEqGain(v) {
  const n = Number(v);
  if (!isFinite(n)) return 0;
  return Math.max(-12, Math.min(12, Math.round(n * 2) / 2));
}

function formatEqDb(value) {
  const n = clampEqGain(value);
  const text = (n > 0 ? '+' : '') + String(n).replace(/\.0$/, '');
  return text + ' dB';
}

function readSavedMusicEq() {
  try {
    const raw = JSON.parse(localStorage.getItem('papaleguas_music_eq') || '{}');
    const st = { enabled: raw.enabled !== false };
    MUSIC_EQ_BANDS.forEach((b) => { st[b.key] = clampEqGain(raw[b.key]); });
    return st;
  } catch (e) {
    return { enabled: true, bass: 0, mid: 0, presence: 0, treble: 0 };
  }
}

function buildEqChain(ctx) {
  const filters = {};
  let prev = null;
  MUSIC_EQ_BANDS.forEach((band) => {
    const f = ctx.createBiquadFilter();
    f.type = band.type;
    f.frequency.value = band.freq;
    f.Q.value = band.q;
    f.gain.value = 0;
    if (prev) prev.connect(f);
    prev = f;
    filters[band.key] = f;
  });
  return filters;
}

function ensureMusicEq() {
  if (musicEqReady || !spotifyPreviewAudio) return musicEqReady;
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return false;
  try {
    musicEqCtx = new AudioCtx();
    musicMixBus = musicEqCtx.createGain();
    musicMixBus.gain.value = 1.0;

    musicDecks.forEach((deck) => {
      try {
        deck.crossOrigin = 'anonymous';
        const src = musicEqCtx.createMediaElementSource(deck);
        const dg = musicEqCtx.createGain();
        dg.gain.value = (deck === spotifyPreviewAudio) ? 1.0 : 0.0;
        src.connect(dg);
        dg.connect(musicMixBus);
        musicDeckGainMap.set(deck, dg);
      } catch (deckErr) {}
    });

    if (musicDeckGainMap.size === 0) return false;

    // Medidor RMS pré-boost para normalização padrão uniforme entre todas as faixas
    musicPreAnalyser = musicEqCtx.createAnalyser();
    musicPreAnalyser.fftSize = 1024;
    musicPreAnalyser.smoothingTimeConstant = 0.75;

    // Ganho automático do Normalizador (AGC)
    musicAutoLevelGain = musicEqCtx.createGain();
    musicAutoLevelGain.gain.value = 1.0;

    // Equalizador 4 bandas
    musicEqFilters = buildEqChain(musicEqCtx);

    // Ganho Master de Loudness (músicas mais altas e encorpadas)
    musicLoudnessBoostGain = musicEqCtx.createGain();
    musicLoudnessBoostGain.gain.value = (MUSIC_BOOST_PRESETS[musicMasterState.boost] || MUSIC_BOOST_PRESETS.high).gain;

    // Compressor Musical (encorpa volume percebido sem achatar a música)
    musicMasterCompressor = musicEqCtx.createDynamicsCompressor();
    musicMasterCompressor.threshold.value = -15;
    musicMasterCompressor.knee.value = 14;
    musicMasterCompressor.ratio.value = 3.5;
    musicMasterCompressor.attack.value = 0.006;
    musicMasterCompressor.release.value = 0.15;

    // Brickwall Limiter final (garante ZERO distorção/clipping mesmo no volume máximo)
    musicBrickwallLimiter = musicEqCtx.createDynamicsCompressor();
    musicBrickwallLimiter.threshold.value = -1.0;
    musicBrickwallLimiter.knee.value = 0;
    musicBrickwallLimiter.ratio.value = 20;
    musicBrickwallLimiter.attack.value = 0.001;
    musicBrickwallLimiter.release.value = 0.045;

    musicMixBus.connect(musicPreAnalyser);
    musicPreAnalyser.connect(musicAutoLevelGain);
    musicAutoLevelGain.connect(musicEqFilters[MUSIC_EQ_BANDS[0].key]);
    musicEqFilters[MUSIC_EQ_BANDS[MUSIC_EQ_BANDS.length - 1].key].connect(musicLoudnessBoostGain);
    musicLoudnessBoostGain.connect(musicMasterCompressor);
    musicMasterCompressor.connect(musicBrickwallLimiter);
    musicBrickwallLimiter.connect(musicEqCtx.destination);

    musicEqReady = true;
    startMusicAutoLevelLoop();
    return true;
  } catch (e) {
    return false;
  }
}

function resumeMusicEqContext() {
  if (!musicEqReady) ensureMusicEq();
  if (musicEqCtx && musicEqCtx.state === 'suspended') {
    musicEqCtx.resume().catch(() => {});
  }
}

function currentEqPresetKey() {
  const keys = Object.keys(MUSIC_EQ_PRESETS);
  for (let i = 0; i < keys.length; i++) {
    const p = MUSIC_EQ_PRESETS[keys[i]];
    if (MUSIC_EQ_BANDS.every((b) => clampEqGain(p[b.key]) === clampEqGain(musicEqState[b.key]))) return keys[i];
  }
  return '';
}

let eqCurveOffline = null;
let eqCurveFilters = null;
function drawMusicEqCurve() {
  const canvas = document.getElementById('sp-eq-curve');
  if (!canvas) return;
  const ctx2d = canvas.getContext('2d');
  if (!ctx2d) return;
  const W = canvas.width;
  const H = canvas.height;
  ctx2d.clearRect(0, 0, W, H);

  // Grade
  ctx2d.strokeStyle = 'rgba(255,255,255,0.05)';
  ctx2d.lineWidth = 1;
  [0.25, 0.5, 0.75].forEach((f) => {
    ctx2d.beginPath();
    ctx2d.moveTo(0, Math.round(H * f) + 0.5);
    ctx2d.lineTo(W, Math.round(H * f) + 0.5);
    ctx2d.stroke();
  });
  ctx2d.strokeStyle = 'rgba(255,255,255,0.12)';
  ctx2d.beginPath();
  ctx2d.moveTo(0, Math.round(H / 2) + 0.5);
  ctx2d.lineTo(W, Math.round(H / 2) + 0.5);
  ctx2d.stroke();

  const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!OfflineCtx) return;
  try {
    if (!eqCurveOffline) {
      eqCurveOffline = new OfflineCtx(1, 128, 44100);
      eqCurveFilters = buildEqChain(eqCurveOffline);
    }
  } catch (e) {
    return;
  }
  const on = musicEqState.enabled;
  MUSIC_EQ_BANDS.forEach((b) => { eqCurveFilters[b.key].gain.value = on ? musicEqState[b.key] : 0; });

  const N = 160;
  const freqs = new Float32Array(N);
  const fMin = Math.log10(30);
  const fMax = Math.log10(20000);
  for (let i = 0; i < N; i++) freqs[i] = Math.pow(10, fMin + (fMax - fMin) * (i / (N - 1)));
  const total = new Float32Array(N);
  const mag = new Float32Array(N);
  const ph = new Float32Array(N);
  MUSIC_EQ_BANDS.forEach((b) => {
    eqCurveFilters[b.key].getFrequencyResponse(freqs, mag, ph);
    for (let i = 0; i < N; i++) total[i] += 20 * Math.log10(Math.max(mag[i], 1e-6));
  });

  const yOf = (db) => H / 2 - (Math.max(-14, Math.min(14, db)) / 14) * (H / 2 - 6);
  const pts = [];
  for (let i = 0; i < N; i++) pts.push([(i / (N - 1)) * W, yOf(total[i])]);

  const grad = ctx2d.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, 'rgba(30,215,96,0.45)');
  grad.addColorStop(0.5, 'rgba(30,215,96,0.08)');
  grad.addColorStop(1, 'rgba(56,189,248,0.35)');
  ctx2d.beginPath();
  ctx2d.moveTo(0, H / 2);
  pts.forEach((p) => ctx2d.lineTo(p[0], p[1]));
  ctx2d.lineTo(W, H / 2);
  ctx2d.closePath();
  ctx2d.fillStyle = grad;
  ctx2d.fill();

  ctx2d.beginPath();
  pts.forEach((p, i) => (i ? ctx2d.lineTo(p[0], p[1]) : ctx2d.moveTo(p[0], p[1])));
  ctx2d.lineWidth = 3;
  ctx2d.strokeStyle = on ? '#1ed760' : '#64748b';
  ctx2d.shadowColor = on ? 'rgba(30,215,96,0.7)' : 'transparent';
  ctx2d.shadowBlur = 10;
  ctx2d.stroke();
  ctx2d.shadowBlur = 0;

  // Marcadores das bandas
  MUSIC_EQ_BANDS.forEach((b) => {
    const x = ((Math.log10(b.freq) - fMin) / (fMax - fMin)) * W;
    const y = yOf(on ? musicEqState[b.key] : 0);
    ctx2d.beginPath();
    ctx2d.arc(x, y, 5, 0, Math.PI * 2);
    ctx2d.fillStyle = '#fff';
    ctx2d.fill();
    ctx2d.lineWidth = 2;
    ctx2d.strokeStyle = on ? '#1ed760' : '#94a3b8';
    ctx2d.stroke();
  });
}

function paintEqSlider(input, value) {
  const v = clampEqGain(value);
  const pct = ((v + 12) / 24) * 100;
  const a = Math.min(50, pct);
  const b = Math.max(50, pct);
  input.style.setProperty('--sp-fill-a', a + '%');
  input.style.setProperty('--sp-fill-b', b + '%');
}

function renderMusicEqUi() {
  const panel = document.getElementById('sp-eq-panel');
  const eqBtn = document.getElementById('btn-sp-eq');
  const power = document.getElementById('sp-eq-power');
  const status = document.getElementById('sp-eq-status');
  const on = musicEqState.enabled;
  MUSIC_EQ_BANDS.forEach((b) => {
    const input = document.getElementById('sp-eq-' + b.key);
    const label = document.getElementById('sp-eq-' + b.key + '-db');
    const v = musicEqState[b.key];
    if (input) {
      if (input.value !== String(v)) input.value = String(v);
      paintEqSlider(input, v);
    }
    if (label) {
      label.textContent = formatEqDb(v);
      label.classList.toggle('is-neg', v < 0);
      label.classList.toggle('is-zero', v === 0);
    }
  });
  const presetKey = currentEqPresetKey();
  document.querySelectorAll('#sp-eq-presets button').forEach((btn) => {
    btn.classList.toggle('is-on', on && btn.getAttribute('data-preset') === presetKey);
  });
  const anyGain = MUSIC_EQ_BANDS.some((b) => Math.abs(musicEqState[b.key]) > 0.01);
  if (status) {
    status.textContent = !on ? 'Desligado' : (presetKey ? MUSIC_EQ_PRESETS[presetKey].label : 'Personalizado');
  }
  if (power) {
    power.classList.toggle('is-on', on);
    power.innerHTML = '<span class="sp-eq-dot"></span>' + (on ? 'ON' : 'OFF');
  }
  if (panel) {
    panel.classList.toggle('is-off', !on);
    panel.dataset.ready = musicEqReady ? '1' : '0';
  }
  if (eqBtn) eqBtn.classList.toggle('is-active', on && anyGain);
  drawMusicEqCurve();
}

function applyMusicEq(next, persist) {
  if (next) {
    if (typeof next.enabled === 'boolean') musicEqState.enabled = next.enabled;
    MUSIC_EQ_BANDS.forEach((b) => {
      if (next[b.key] !== undefined) musicEqState[b.key] = clampEqGain(next[b.key]);
    });
  }
  const hasActiveEq = musicEqState.enabled && MUSIC_EQ_BANDS.some((b) => Math.abs(musicEqState[b.key]) > 0.1);
  if (hasActiveEq) {
    ensureMusicEq();
    resumeMusicEqContext();
  }
  if (musicEqReady && musicEqCtx) {
    const now = musicEqCtx.currentTime;
    MUSIC_EQ_BANDS.forEach((b) => {
      const f = musicEqFilters[b.key];
      if (!f) return;
      const target = musicEqState.enabled ? musicEqState[b.key] : 0;
      try { f.gain.setTargetAtTime(target, now, 0.03); } catch (e) { f.gain.value = target; }
    });
  }
  renderMusicEqUi();
  if (persist) {
    try { localStorage.setItem('papaleguas_music_eq', JSON.stringify(musicEqState)); } catch (e) { swallowed(e, 'musica:applyMusicEq@453'); }
  }
}

function placeMusicEqPanel() {
  const panel = document.getElementById('sp-eq-panel');
  const player = document.getElementById('sp-bottom-player');
  if (!panel || !player) return;
  const pr = player.getBoundingClientRect();
  const width = Math.min(360, window.innerWidth - 16);
  let left = pr.right - width;
  if (left < 8) left = 8;
  if (left + width > window.innerWidth - 8) left = Math.max(8, window.innerWidth - 8 - width);
  const height = panel.offsetHeight || 330;
  const above = pr.top - 8 - height;
  panel.style.position = 'fixed';
  panel.style.width = width + 'px';
  panel.style.left = left + 'px';
  panel.style.right = 'auto';
  panel.style.bottom = 'auto';
  if (above >= 8) panel.style.top = above + 'px';
  else panel.style.top = Math.min(pr.bottom + 8, Math.max(8, window.innerHeight - height - 8)) + 'px';
}

function setMusicEqPanelOpen(open) {
  const btn = document.getElementById('btn-sp-eq');
  const player = document.getElementById('sp-bottom-player');
  const panel = document.getElementById('sp-eq-panel');
  if (!player || !panel) return;
  if (panel.parentElement !== document.body) document.body.appendChild(panel);
  player.classList.toggle('eq-open', open);
  panel.classList.toggle('is-open', open);
  if (btn) btn.classList.toggle('is-open', open);
  if (open) {
    placeMusicEqPanel();
    applyMusicEq(null, false);
    requestAnimationFrame(drawMusicEqCurve);
  }
}

function setupMusicEqualizer() {
  const btn = document.getElementById('btn-sp-eq');
  const player = document.getElementById('sp-bottom-player');
  const panel = document.getElementById('sp-eq-panel');
  if (!btn || !player || !panel) return;
  musicEqState = readSavedMusicEq();
  renderMusicEqUi();

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    setMusicEqPanelOpen(!panel.classList.contains('is-open'));
  });
  window.addEventListener('resize', () => {
    if (panel.classList.contains('is-open')) placeMusicEqPanel();
  });
  document.addEventListener('pointerdown', (e) => {
    if (!panel.classList.contains('is-open')) return;
    if (e.target.closest('#sp-eq-panel') || e.target.closest('#btn-sp-eq')) return;
    setMusicEqPanelOpen(false);
  });

  MUSIC_EQ_BANDS.forEach((b) => {
    const input = document.getElementById('sp-eq-' + b.key);
    if (!input) return;
    input.addEventListener('input', () => {
      const patch = {};
      patch[b.key] = input.value;
      if (!musicEqState.enabled) patch.enabled = true;
      applyMusicEq(patch, true);
    });
    input.addEventListener('dblclick', () => {
      const patch = {};
      patch[b.key] = 0;
      applyMusicEq(patch, true);
    });
  });

  const power = document.getElementById('sp-eq-power');
  if (power) {
    power.addEventListener('click', (e) => {
      e.stopPropagation();
      applyMusicEq({ enabled: !musicEqState.enabled }, true);
    });
  }
  const reset = document.getElementById('sp-eq-reset');
  if (reset) {
    reset.addEventListener('click', (e) => {
      e.stopPropagation();
      applyMusicEq({ enabled: true, bass: 0, mid: 0, presence: 0, treble: 0 }, true);
    });
  }
  document.querySelectorAll('#sp-eq-presets button').forEach((preset) => {
    preset.addEventListener('click', (e) => {
      e.stopPropagation();
      const p = MUSIC_EQ_PRESETS[preset.getAttribute('data-preset')];
      if (!p) return;
      applyMusicEq({ enabled: true, bass: p.bass, mid: p.mid, presence: p.presence, treble: p.treble }, true);
    });
  });

  musicMasterState = readSavedMusicMaster();
  renderMusicMasterUi();

  document.querySelectorAll('#sp-loudness-pills button').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      ensureMusicEq();
      resumeMusicEqContext();
      applyMusicMasterSettings({ boost: btn.getAttribute('data-boost') }, true);
    });
  });
  const normToggle = document.getElementById('sp-norm-toggle');
  if (normToggle) {
    normToggle.addEventListener('change', (e) => {
      e.stopPropagation();
      ensureMusicEq();
      resumeMusicEqContext();
      applyMusicMasterSettings({ normalize: Boolean(normToggle.checked) }, true);
    });
  }
  const cfRange = document.getElementById('sp-crossfade-range');
  if (cfRange) {
    cfRange.addEventListener('input', (e) => {
      e.stopPropagation();
      applyMusicMasterSettings({ crossfadeSec: Number(cfRange.value) }, true);
    });
  }

  ['pointerdown', 'touchstart', 'keydown'].forEach((ev) => {
    document.addEventListener(ev, resumeMusicEqContext, { passive: true });
  });
}

setupMusicEqualizer();

const spPlayerProgressBar = document.getElementById('sp-player-progress-bar');
const spPlayerProgressContainer = document.getElementById('sp-player-progress-container');
const spPlayerProgressThumb = document.getElementById('sp-player-progress-thumb');
const spPlayerProgressTooltip = document.getElementById('sp-player-progress-tooltip');
const spMiniCurTime = document.getElementById('sp-mini-cur-time');
const spMiniDurTime = document.getElementById('sp-mini-dur-time');
const spMiniProgressPill = document.getElementById('sp-mini-progress-pill');
const spMiniBubbleBadge = document.getElementById('sp-mini-bubble-badge');

function formatTime(seconds) {
  if (isNaN(seconds) || seconds === Infinity || seconds < 0) return '0:00';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

let currentTracksList = [];
window.playingTracksList = null;
window.playingPlaylistName = "";
let currentTrackIndex = 0;
let isShuffle = false;
let isRepeat = false;
let isCrossfading = false;
let crossfadePending = false;
let musicFadeInterval = null;
let musicPreFadeInterval = null;
let plannedAutoNextIndex = -1;
let plannedAutoNextSessionId = -1;
let currentPlaybackSessionId = 0;

// Estado de Paginação e Rolagem Infinita por Gênero
const COUNTRY_HOME_MUSIC_QUERY = {
  BR: 'top hits brasil', PT: 'top hits portugal', US: 'billboard top hits usa',
  GB: 'uk top 40 hits', CA: 'top hits canada', AU: 'top hits australia',
  ES: 'top exitos espana', MX: 'top exitos mexico', AR: 'top exitos argentina',
  CO: 'top exitos colombia', CL: 'top exitos chile', DE: 'top hits deutschland',
  AT: 'top hits osterreich', CH: 'top hits schweiz', FR: 'top hits france',
  IT: 'top hits italia', NL: 'top hits nederland', SE: 'top hits sweden',
  PL: 'top hits polska', JP: 'top j-pop japan', KR: 'top k-pop korea'
};
function getDetectedMusicCountryCode() {
  const manual = localStorage.getItem('papaleguas_music_country') || localStorage.getItem('papaleguas_selected_country') || '';
  if (manual && /^[A-Z]{2}$/i.test(manual) && manual.toUpperCase() !== 'AUTO') return manual.toUpperCase();
  if (window.__pplClientLocale && window.__pplClientLocale.country) return String(window.__pplClientLocale.country).toUpperCase();
  return 'AUTO';
}
function getDefaultCountryMusicQuery() {
  const c = getDetectedMusicCountryCode();
  if (c && c !== 'AUTO') return COUNTRY_HOME_MUSIC_QUERY[c] || `top hits ${c}`;
  return '';
}
function getLocalizedHomeBannerTitle(countryCode, langCode) {
  const c = String(countryCode || '').toUpperCase();
  const l = String(langCode || window.__pplUiLang || 'pt').toLowerCase().slice(0, 2);
  const flags = { BR:'🇧🇷', PT:'🇵🇹', US:'🇺🇸', GB:'🇬🇧', CA:'🇨🇦', AU:'🇦🇺', ES:'🇪🇸', MX:'🇲🇽', AR:'🇦🇷', CO:'🇨🇴', CL:'🇨🇱', DE:'🇩🇪', AT:'🇦🇹', CH:'🇨🇭', FR:'🇫🇷', IT:'🇮🇹', NL:'🇳🇱', SE:'🇸🇪', PL:'🇵🇱', JP:'🇯🇵', KR:'🇰🇷' };
  const suffix = (c && c !== 'AUTO') ? ` • ${flags[c] || '🌍'} ${c}` : '';
  const titles = {
    pt: `Playlists Online & Maiores Sucessos${suffix}`,
    en: `Online Playlists & Top Hits${suffix}`,
    es: `Playlists Online y Grandes Éxitos${suffix}`,
    de: `Online-Playlists & Top-Hits${suffix}`,
    fr: `Playlists en Ligne & Top Hits${suffix}`,
    it: `Playlist Online e Grandi Successi${suffix}`
  };
  return titles[l] || titles.en;
}
let currentInfiniteQuery = '';
let lastRenderedHomeCountry = '';
let currentInfiniteCategory = 'all';
let currentInfiniteOffset = 30;
let isInfiniteLoading = false;
let hasInfiniteMore = true;

// Histórico de músicas já tocadas ou listadas nesta sessão para evitar repetições
const allSessionPlayedTrackTitles = new Set();

function registerSessionTracks(tracks) {
  if (!tracks || !Array.isArray(tracks)) return;
  tracks.forEach(t => {
    if (t && t.title) {
      allSessionPlayedTrackTitles.add(t.title.trim().toLowerCase());
    }
  });
}

function getSessionExcludeTitles() {
  const actList = window.playingTracksList || currentTracksList || [];
  const currentTitles = actList.map(t => t.title).filter(Boolean);
  const historicTitles = Array.from(allSessionPlayedTrackTitles);
  const combined = Array.from(new Set([...historicTitles, ...currentTitles]));
  return combined.slice(-35);
}

let mediaSessionHandlersBound = false;
let lastMediaSessionTrackKey = '';

function bindMediaSessionHandlers() {
  if (mediaSessionHandlersBound || !('mediaSession' in navigator)) return;
  mediaSessionHandlersBound = true;
  const safeSet = (action, handler) => {
    try { navigator.mediaSession.setActionHandler(action, handler); } catch (e) { swallowed(e, 'musica:safeSet@622'); }
  };
  safeSet('play', () => {
    window.isUserIntentionallyPaused = false;
    stopMediaKeepAlive();
    stopStandbyDeckImmediately();
    if (typeof resumeMusicEqContext === 'function') resumeMusicEqContext();
    if (typeof restoreFullMusicVolume === 'function') restoreFullMusicVolume();
    if (spotifyPreviewAudio) {
      setDeckOutputLevel(spotifyPreviewAudio, 1.0);
      spotifyPreviewAudio.play().catch(() => {});
    }
  });
  safeSet('pause', () => {
    window.isUserIntentionallyPaused = true;
    stopMediaKeepAlive();
    stopStandbyDeckImmediately();
    if (spotifyPreviewAudio) spotifyPreviewAudio.pause();
  });
  safeSet('stop', () => {
    window.isUserIntentionallyPaused = true;
    stopMediaKeepAlive();
    stopStandbyDeckImmediately();
    if (spotifyPreviewAudio) spotifyPreviewAudio.pause();
    if (typeof updateBottomPlayerState === 'function') updateBottomPlayerState(false);
    clearMediaSession();
  });
  safeSet('previoustrack', () => playPrevTrack());
  safeSet('nexttrack', () => playNextTrack());
  safeSet('seekto', (details) => {
    if (spotifyPreviewAudio && details && typeof details.seekTime === 'number' && isFinite(details.seekTime)) {
      spotifyPreviewAudio.currentTime = details.seekTime;
      syncMediaSessionPosition(true);
    }
  });
  safeSet('seekforward', (details) => {
    if (spotifyPreviewAudio) {
      const effDur = getEffectiveDuration() || Infinity;
      spotifyPreviewAudio.currentTime = Math.min(effDur, spotifyPreviewAudio.currentTime + ((details && details.seekOffset) || 10));
      syncMediaSessionPosition(true);
    }
  });
  safeSet('seekbackward', (details) => {
    if (spotifyPreviewAudio) {
      spotifyPreviewAudio.currentTime = Math.max(0, spotifyPreviewAudio.currentTime - ((details && details.seekOffset) || 10));
      syncMediaSessionPosition(true);
    }
  });
}

try { bindMediaSessionHandlers(); } catch (e) { swallowed(e, 'musica:top@662'); }

function parseDurationSeconds(raw) {
  if (typeof raw === 'number' && isFinite(raw) && raw > 0) {
    return raw > 100000 ? raw / 1000 : raw;
  }
  if (typeof raw === 'string' && raw.trim()) {
    const clean = raw.trim();
    if (clean.includes(':')) {
      const parts = clean.split(':').map(Number);
      if (parts.every(n => !isNaN(n))) {
        return parts.reduce((acc, p) => acc * 60 + p, 0);
      }
    }
    const num = Number(clean);
    if (!isNaN(num) && num > 0) {
      return num > 100000 ? num / 1000 : num;
    }
  }
  return 0;
}

// Duração utilizável: a do <audio> quando válida; senão a da faixa (streams do
// YouTube costumam reportar NaN/Infinity, o que escondia a barra de progresso).
function getEffectiveDuration() {
  const d = spotifyPreviewAudio ? spotifyPreviewAudio.duration : 0;
  if (d && isFinite(d) && d > 0) return d;
  const list = window.playingTracksList || currentTracksList;
  const t = list && list[currentTrackIndex];
  if (t) {
    const parsed = parseDurationSeconds(t.duration || t.duration_string || t.length);
    if (parsed > 0) return parsed;
  }
  return 0;
}

const isMobileDevice = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);

function syncMediaSessionPosition() {
  if (!('mediaSession' in navigator) || typeof navigator.mediaSession.setPositionState !== 'function' || !spotifyPreviewAudio) return;
  const dur = getEffectiveDuration();
  if (!dur || dur <= 0) return;
  const rate = spotifyPreviewAudio.playbackRate || 1;
  const pos = Math.min(dur, Math.max(0, spotifyPreviewAudio.currentTime || 0));
  try {
    navigator.mediaSession.setPositionState({
      duration: dur,
      playbackRate: rate,
      position: pos
    });
  } catch (e) { swallowed(e, 'musica:syncMediaSessionPosition@712'); }
}

// Remove os controles da central de notificações (usado ao sair do app ou fechar o player)
function clearMediaSession() {
  if (!('mediaSession' in navigator)) return;
  try {
    navigator.mediaSession.playbackState = 'none';
    navigator.mediaSession.metadata = null;
    lastMediaSessionTrackKey = '';
  } catch (e) { swallowed(e, 'musica:clearMediaSession@722'); }
}

// Mantém a sessão de mídia viva na troca de faixas delegando ao helper compartilhado (hybrid-bridge.js)
const _musicKeepAlive = (typeof window !== 'undefined' && typeof window.__papaCreateKeepAlive === 'function')
  ? window.__papaCreateKeepAlive(10)
  : null;
let mediaKeepAliveActive = false;

function startMediaKeepAlive() {
  if (window.isUserIntentionallyPaused || !_musicKeepAlive) return;
  mediaKeepAliveActive = true;
  _musicKeepAlive.start(60000);
}

function stopMediaKeepAlive() {
  mediaKeepAliveActive = false;
  if (_musicKeepAlive) _musicKeepAlive.stop();
}

function isPlayableMusicTrack(t) {
  return Boolean(t && t.title && t.itemType !== 'playlist' && t.type !== 'playlist');
}

function findNextPlayableTrackIndex(list, startIndex, direction = 1) {
  if (!Array.isArray(list) || list.length === 0) return -1;
  const step = direction < 0 ? -1 : 1;
  let idx = startIndex;
  for (let count = 0; count < list.length; count++) {
    if (idx >= 0 && idx < list.length && isPlayableMusicTrack(list[idx])) {
      return idx;
    }
    idx += step;
    if (idx >= list.length) idx = 0;
    if (idx < 0) idx = list.length - 1;
  }
  return -1;
}

function buildFreshTrackStreamUrl(track, isRetry) {
  if (!track) return '';
  const raw = `/api/stream-audio?title=${encodeURIComponent(track.title || '')}&artist=${encodeURIComponent(track.artist || '')}`
    + (isRetry ? `&retry=1&_t=${Date.now()}` : '');
  return resolveMediaUrl(raw);
}

/**
 * Indica se a abertura do stream de áudio está travada (readyState < 2),
 * respeitando pausa intencional, espera por gesto de autoplay e troca de sessão.
 */
function shouldTriggerStreamOpenWatchdog(audioEl, awaitingUserGesture, isIntentionallyPaused, sessionId, activeSessionId) {
  if (!audioEl || sessionId !== activeSessionId) return false;
  if (isIntentionallyPaused || awaitingUserGesture) return false;
  if (audioEl.ended) return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  return Number(audioEl.readyState || 0) < 2;
}

let consecutiveTrackErrorCount = 0;

function resolveMediaSessionArtwork(rawCover) {
  const origin = (window.location && window.location.origin && window.location.origin.indexOf('http') === 0)
    ? window.location.origin
    : 'https://papaleguas.app';
  const fallback = origin + '/icon-512.png';
  let abs = fallback;
  if (rawCover && typeof rawCover === 'string' && rawCover.trim()) {
    try {
      abs = new URL(rawCover.trim(), origin).href;
    } catch (e) {
      abs = fallback;
    }
  }
  const cleanUrl = abs.split('?')[0].toLowerCase();
  const mime = cleanUrl.endsWith('.png')
    ? 'image/png'
    : (cleanUrl.endsWith('.webp') ? 'image/webp' : 'image/jpeg');
  return [
    { src: abs, sizes: '96x96', type: mime },
    { src: abs, sizes: '192x192', type: mime },
    { src: abs, sizes: '256x256', type: mime },
    { src: abs, sizes: '512x512', type: mime }
  ];
}

function isNativeAndroidAppHost() {
  try {
    const bridge = (window.PapaleguasAndroid && typeof window.PapaleguasAndroid.updateMediaState === 'function')
      ? window.PapaleguasAndroid
      : (window.parent && window.parent !== window && window.parent.PapaleguasAndroid && typeof window.parent.PapaleguasAndroid.updateMediaState === 'function'
        ? window.parent.PapaleguasAndroid
        : null);
    if (!bridge) return false;
    if (typeof bridge.getAppVersion === 'function' && String(bridge.getAppVersion() || '').trim() === '1.0.0') {
      return false;
    }
    return true;
  } catch (e) {}
  return false;
}

function updateMediaSession(track, isPlaying) {
  if (isNativeAndroidAppHost()) return;
  if (!('mediaSession' in navigator) || !track) return;
  try {
    bindMediaSessionHandlers();
    // Só recria os metadados quando a faixa muda; recriar a cada tick faz a
    // notificação do Android piscar/travar.
    const key = [track.id || '', track.title || '', track.artist || '', track.cover || ''].join('|');
    if (key !== lastMediaSessionTrackKey) {
      lastMediaSessionTrackKey = key;
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title || 'Papaléguas Music',
        artist: track.artist || 'Papaléguas',
        album: 'Papaléguas Player',
        artwork: resolveMediaSessionArtwork(track.cover)
      });
    }
    // Durante a troca de faixa (keep-alive ativo) não marca como pausado,
    // senão o Android pode recolher o cartão da notificação.
    const desiredState = (isPlaying || mediaKeepAliveActive) ? 'playing' : 'paused';
    if (navigator.mediaSession.playbackState !== desiredState) {
      navigator.mediaSession.playbackState = desiredState;
    }
    syncMediaSessionPosition(true);
  } catch (e) {
    console.warn('MediaSession error:', e);
  }
}

function setHeroArtistStatus(prefix, artist) {
  if (!spHeroSub) return;
  const text = artist ? `${prefix} • ${artist}` : prefix;
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const span = document.createElement('span');
    span.textContent = text;
    if (typeof spHeroSub.replaceChildren === 'function') spHeroSub.replaceChildren(span);
    else {
      spHeroSub.textContent = '';
      spHeroSub.appendChild(span);
    }
  } else {
    spHeroSub.textContent = text;
  }
}

function updateBottomPlayerState(isPlaying) {
  const actList = window.playingTracksList || currentTracksList;
    const track = actList && actList[currentTrackIndex];
  if (spMainPlayIcon) {
    if (isPlaying) {
      spMainPlayIcon.innerHTML = '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>';
      if (spExpandedPlayIcon) spExpandedPlayIcon.innerHTML = '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>';
    } else {
      spMainPlayIcon.innerHTML = '<path d="M8 5v14l11-7z"/>';
      if (spExpandedPlayIcon) spExpandedPlayIcon.innerHTML = '<path d="M8 5v14l11-7z"/>';
    }
  }
  if (spHeroPlayBtn) {
    if (isPlaying) {
      spHeroPlayBtn.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>';
    } else {
      spHeroPlayBtn.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>';
    }
  }
  if (spHeroSub && track) {
    setHeroArtistStatus(isPlaying ? '▶ Tocando agora' : '⏸ Pausado', track.artist || '');
  }
  if (spBottomPlayer) {
    if (isPlaying) {
      spBottomPlayer.classList.remove('is-paused');
    } else {
      spBottomPlayer.classList.add('is-paused');
    }
  }
  if (isPlaying) {
    setMusicLoading(false);
    document.querySelectorAll('.sp-track-row.is-loading').forEach(r => r.classList.remove('is-loading'));
  }
  updateMediaSession(track, isPlaying);
  syncDjPictureInPicture();
  if (typeof broadcastMusicState === 'function') {
    broadcastMusicState();
  }
}

async function playTrackAtIndex(index, fromUserClick = true, transitionOpts = null) {
  const opts = transitionOpts || {};
  window.isUserIntentionallyPaused = false;
  if (typeof stopModalPreview === 'function') { stopModalPreview(); }
  document.body.classList.remove('is-editing-playlist');
  
  if (fromUserClick) {
    window.playingTracksList = [...(currentTracksList || [])];
    const spInput = document.getElementById('spotify-search-input');
    window.playingPlaylistName = selectedPlaylistName || (spInput && spInput.value ? spInput.value : 'Sua Busca');
    consecutiveTrackErrorCount = 0;
  }

  let actList = window.playingTracksList || currentTracksList;
  if (!actList || actList.length === 0) return;
  if (index < 0) index = 0;
  if (index >= actList.length) {
    if (isRepeat || isCurrentPlaylistFavorite) {
      index = 0;
    } else {
      const preFetchSession = currentPlaybackSessionId;
      const moreTracks = await fetchMoreAiRecommendations(window.playingPlaylistName || currentInfiniteQuery);
      if (preFetchSession !== currentPlaybackSessionId || window.isUserIntentionallyPaused) return;
      actList = window.playingTracksList || currentTracksList;
      if (!moreTracks || moreTracks.length === 0 || index >= actList.length) {
        index = 0;
      }
    }
  }

  const playableIdx = findNextPlayableTrackIndex(actList, index, 1);
  if (playableIdx < 0) return;
  index = playableIdx;

  currentTrackIndex = index;
  const track = actList[currentTrackIndex];
  if (!track) return;
  const key = offlineTrackKey(track);
  const sessionId = ++currentPlaybackSessionId;

  // Ativa cadeia de Masterização (Volume Alto + Normalizador Padrão + Limiter) já na 1ª faixa
  ensureMusicEq();
  resumeMusicEqContext();

  // Decide transição suave Dual-Deck (Crossfade real de 5s no fim da música, ou 1.1s suave em troca manual)
  const cfSettingSec = Math.max(0, Number(musicMasterState.crossfadeSec) || 0);
  const prevDeck = spotifyPreviewAudio;
  const canDualDeckFade = Boolean(
    cfSettingSec > 0
    && musicDeckB
    && prevDeck
    && prevDeck.src
    && !prevDeck.paused
    && !prevDeck.ended
    && (prevDeck.currentTime || 0) > 0.6
  );
  let outgoingDeck = null;
  let fadeDurSec = 0;
  let preFadeOutLevel = 1.0;
  if (canDualDeckFade) {
    // Se já havia um crossfade anterior rodando (ex: cliques rápidos em "Próxima"), encerra os timers anteriores antes de reutilizar o deck standby
    if (musicFadeInterval) {
      clearInterval(musicFadeInterval);
      musicFadeInterval = null;
    }
    if (musicPreFadeInterval) {
      clearInterval(musicPreFadeInterval);
      musicPreFadeInterval = null;
    }
    isCrossfading = false;
    crossfadePending = true;
    const nextDeck = getStandbyMusicDeck();
    if (nextDeck && nextDeck !== prevDeck && !nextDeck.paused) {
      try { nextDeck.pause(); } catch (e) {}
      setDeckOutputLevel(nextDeck, 0);
    }
    outgoingDeck = prevDeck;
    preFadeOutLevel = Math.max(0.1, getDeckOutputLevel(outgoingDeck));
    setDeckOutputLevel(outgoingDeck, preFadeOutLevel);
    spotifyPreviewAudio = nextDeck;
    fadeDurSec = opts.fromAutoCrossfade
      ? Math.max(1.2, Math.min(cfSettingSec, Number(opts.fadeDurationSec) || cfSettingSec))
      : Math.min(1.15, Math.max(0.55, cfSettingSec * 0.28));
  } else {
    // Mesmo sem crossfade (faixa terminou em ended, pausada ou crossfade=0), promove o deck standby já pré-carregado para a faixa alvo
    const standby = getStandbyMusicDeck();
    const canPromoteStandby = Boolean(
      standby
      && standby !== prevDeck
      && key
      && standby.dataset.preloadedKey === key
      && standby.src
      && !standby.error
      && (standby.readyState >= 2 || standby.networkState === 2)
    );
    if (canPromoteStandby) {
      if (musicFadeInterval) { clearInterval(musicFadeInterval); musicFadeInterval = null; }
      if (musicPreFadeInterval) { clearInterval(musicPreFadeInterval); musicPreFadeInterval = null; }
      isCrossfading = false;
      crossfadePending = false;
      if (prevDeck) {
        try { prevDeck.pause(); } catch (e) {}
        setDeckOutputLevel(prevDeck, 0);
      }
      spotifyPreviewAudio = standby;
      setDeckOutputLevel(spotifyPreviewAudio, 1.0);
    } else {
      stopStandbyDeckImmediately();
    }
    resetAutoLevelForNewTrack();
  }

  if (spMiniThumb) {
    const thumbFallback = spMiniThumb.getAttribute('data-fallback') || '';
    spMiniThumb.onerror = () => {
      if (!thumbFallback || String(spMiniThumb.src).indexOf('data:image/svg') === 0) return;
      spMiniThumb.src = thumbFallback;
    };
    spMiniThumb.src = track.cover || thumbFallback;
    if (spExpandedArt) spExpandedArt.src = track.cover || thumbFallback;
    if (spExpandedBg) spExpandedBg.style.backgroundImage = `url("${track.cover || thumbFallback}")`;
  }
  if (spMiniTitle) spMiniTitle.textContent = track.title;
  if (spExpandedTitle) spExpandedTitle.textContent = track.title;
  if (spMiniArtist) spMiniArtist.textContent = window.playingPlaylistName ? track.artist + " • " + window.playingPlaylistName : track.artist;
  if (spExpandedArtist) spExpandedArtist.textContent = window.playingPlaylistName ? track.artist + " • " + window.playingPlaylistName : track.artist;

  // Reseta barra de progresso e indicadores de tempo para a nova faixa
  const initTrackSec = parseDurationSeconds(track.duration || track.duration_string || track.length);
  const durFormatted = initTrackSec > 0 ? formatTime(initTrackSec) : '--:--';
  if (spPlayerProgressBar) spPlayerProgressBar.style.width = '0%';
  if (spBottomPlayer) spBottomPlayer.style.setProperty('--sp-progress-pct', '0%');
  if (spMiniCurTime) spMiniCurTime.textContent = '0:00';
  if (spMiniDurTime) spMiniDurTime.textContent = durFormatted;
  if (spMiniBubbleBadge) spMiniBubbleBadge.textContent = '0:00';
  if (spExpandedFill) spExpandedFill.style.width = '0%';
  if (spExpandedThumb) spExpandedThumb.style.left = '0%';
  if (spExpandedTimeCur) spExpandedTimeCur.textContent = '0:00';
  if (spExpandedTimeDur) spExpandedTimeDur.textContent = durFormatted;

  // Ao iniciar uma música, abre automaticamente o Player Estendido (sem reabrir à força se o usuário minimizou durante troca automática)
  if (fromUserClick && spExpandedPlayer) {
    if (typeof togglePlayerMinimize === 'function' && spBottomPlayer && spBottomPlayer.classList.contains('is-minimized')) {
      togglePlayerMinimize(false);
    }
    if (typeof toggleDjChat === 'function' && spDjChatContainer && !spDjChatContainer.classList.contains('collapsed')) {
      toggleDjChat(false);
    }
    spExpandedPlayer.classList.remove('hidden');
  }

  // Sincroniza o Mini Player de Destaque no topo da tela
  if (spHeroImg && track.cover) spHeroImg.src = track.cover;
  if (spHeroTitle && track.title) spHeroTitle.textContent = track.title;
  if (spHeroSub && track.artist) setHeroArtistStatus('▶ Tocando agora', track.artist);
  if (spHeroPlayBtn) {
    spHeroPlayBtn.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>';
  }

  // Destaque visual na lista com loading imediato
  document.querySelectorAll('.sp-track-row').forEach(row => {
    if (row.getAttribute('data-id') == track.id) {
      row.classList.add('playing');
      row.classList.add('is-loading');
    } else {
      row.classList.remove('playing');
      row.classList.remove('is-loading');
    }
  });

  // Sincroniza automaticamente a nova música com a Smart TV se estiver conectada
  if (typeof syncPlaybackWithConnectedTv === 'function') {
    syncPlaybackWithConnectedTv(`${track.title} ${track.artist}`);
  }

  if (!spotifyPreviewAudio) return;

  // Garante áudio desmutado; se houver crossfade, começa baixo para fade-in Equal-Power suave
  spotifyPreviewAudio.muted = false;
  if (outgoingDeck && fadeDurSec > 0) {
    setDeckOutputLevel(spotifyPreviewAudio, 0.01);
  } else {
    setDeckOutputLevel(spotifyPreviewAudio, 1.0);
  }
  if (typeof resumeMusicEqContext === 'function') resumeMusicEqContext();

  // Garante que a barra do Mini Player apareça imediatamente
  if (spBottomPlayer) spBottomPlayer.classList.add('visible');

  // Garante a URL da stream de áudio completa via servidor
  const fullUrl = resolveMediaUrl(track.fullStreamUrl || `/api/stream-audio?title=${encodeURIComponent(track.title)}&artist=${encodeURIComponent(track.artist)}`);
  track.fullStreamUrl = fullUrl;

  if (spMiniBubbleBadge) spMiniBubbleBadge.textContent = 'Carregando música...';
  setMusicLoading(!outgoingDeck);

  // Atualiza a notificação já com a nova faixa enquanto ela carrega
  updateMediaSession(track, !window.isUserIntentionallyPaused);

  const stopLoadingIfCurrent = () => {
    if (sessionId !== currentPlaybackSessionId) return;
    setMusicLoading(false);
  };

  // 1. Tenta carregar URL de áudio offline do cache síncrono imediatamente (ou reaproveita deck já pré-bufferizado!)
  const syncOffline = key && offlineUrlCache.get(key);
  const initialSrc = resolveMediaUrl(syncOffline || fullUrl);
  const deckAlreadyPreloaded = Boolean(
    key
    && spotifyPreviewAudio.dataset.preloadedKey === key
    && spotifyPreviewAudio.src
    && !spotifyPreviewAudio.error
    && (spotifyPreviewAudio.readyState >= 2 || spotifyPreviewAudio.networkState === 2)
    && (!syncOffline || spotifyPreviewAudio.src.startsWith('blob:'))
  );

  if (!deckAlreadyPreloaded) {
    spotifyPreviewAudio.dataset.preloadedKey = key || '';
    spotifyPreviewAudio.dataset.preloadSession = String(sessionId);
    spotifyPreviewAudio.src = initialSrc;
  } else if ((spotifyPreviewAudio.currentTime || 0) > 0.05) {
    try { spotifyPreviewAudio.currentTime = 0; } catch (e) {}
  }

  let crossfadeStartedForSession = false;
  let transitionWaiting = false;
  const startOutgoingPreFade = () => {
    if (!opts.fromAutoCrossfade || !outgoingDeck || musicPreFadeInterval || musicFadeInterval) return;
    const startRemaining = getDeckRemainingSeconds(outgoingDeck);
    const preWindow = Math.min(cfSettingSec, Math.max(1.2, Number.isFinite(startRemaining) ? startRemaining : fadeDurSec));
    const t0 = Date.now();
    const startLvl = Math.max(0.1, preFadeOutLevel);
    musicPreFadeInterval = setInterval(() => {
      if (sessionId !== currentPlaybackSessionId || crossfadeStartedForSession || outgoingDeck.paused || outgoingDeck.ended) {
        clearInterval(musicPreFadeInterval);
        musicPreFadeInterval = null;
        return;
      }
      const p = Math.min(1, Math.max(0, (Date.now() - t0) / (preWindow * 1000)));
      preFadeOutLevel = Math.max(0.05, startLvl * Math.pow(Math.max(0, 1 - p), 1.35));
      setDeckOutputLevel(outgoingDeck, preFadeOutLevel);
      if (p >= 1) {
        clearInterval(musicPreFadeInterval);
        musicPreFadeInterval = null;
      }
    }, 60);
  };
  const startTransitionFadeIfNeeded = (force) => {
    if (crossfadeStartedForSession || sessionId !== currentPlaybackSessionId) return;
    // Só inicia o fade-in da nova faixa quando ela realmente está tocando com buffer;
    // enquanto isso, em crossfade automático a música antiga já começa a baixar suavemente!
    if (outgoingDeck && fadeDurSec > 0) {
      const inc = spotifyPreviewAudio;
      const ready = !inc.paused && inc.readyState >= 2 && (inc.currentTime || 0) > 0.01;
      if (!ready) {
        startOutgoingPreFade();
        const waitStart = Date.now();
        if (!transitionWaiting) {
          transitionWaiting = true;
          const iv = setInterval(() => {
            const stale = sessionId !== currentPlaybackSessionId;
            const ok = !inc.paused && inc.readyState >= 2 && (inc.currentTime || 0) > 0.01;
            if (stale || ok || Date.now() - waitStart > 6000) {
              clearInterval(iv);
              transitionWaiting = false;
              if (!stale) startTransitionFadeIfNeeded(true);
            }
          }, 50);
        }
        if (force !== true) return;
      }
    }
    crossfadeStartedForSession = true;
    if (outgoingDeck && fadeDurSec > 0) {
      let effectiveFadeSec = fadeDurSec;
      if (opts.fromAutoCrossfade) {
        const remOut = getDeckRemainingSeconds(outgoingDeck);
        if (Number.isFinite(remOut) && remOut > 0.2) {
          effectiveFadeSec = Math.max(0.8, Math.min(fadeDurSec, remOut - 0.08));
        }
      }
      runEqualPowerCrossfade(outgoingDeck, spotifyPreviewAudio, effectiveFadeSec, () => {
        if (sessionId === currentPlaybackSessionId) {
          resetAutoLevelForNewTrack();
          preloadNextTrackStream(pickNextTrackIndexForAutoTransition(true));
        }
      }, preFadeOutLevel);
    } else if (cfSettingSec > 0) {
      crossfadePending = false;
      // Micro fade-in de 320ms na 1ª faixa para entrada macia sem estalo
      const targetDeck = spotifyPreviewAudio;
      const t0 = Date.now();
      setDeckOutputLevel(targetDeck, 0.05);
      const introIv = setInterval(() => {
        if (sessionId !== currentPlaybackSessionId || targetDeck.paused) {
          clearInterval(introIv);
          return;
        }
        const p = Math.min(1, (Date.now() - t0) / 320);
        setDeckOutputLevel(targetDeck, 0.05 + 0.95 * Math.sin(p * Math.PI * 0.5));
        if (p >= 1) clearInterval(introIv);
      }, 30);
    } else {
      crossfadePending = false;
      setDeckOutputLevel(spotifyPreviewAudio, 1.0);
    }
  };

  let awaitingUserGesture = false;
  const scheduleAutoplayRetryOnGesture = () => {
    awaitingUserGesture = true;
    const resumeOnNextGesture = () => {
      if (sessionId !== currentPlaybackSessionId || window.isUserIntentionallyPaused) return;
      if (typeof resumeMusicEqContext === 'function') resumeMusicEqContext();
      spotifyPreviewAudio.muted = false;
      spotifyPreviewAudio.play().then(() => {
        if (sessionId !== currentPlaybackSessionId) return;
        awaitingUserGesture = false;
        startTransitionFadeIfNeeded();
        stopLoadingIfCurrent();
        updateBottomPlayerState(true);
      }).catch(() => {});
    };
    window.addEventListener('pointerdown', resumeOnNextGesture, { once: true, passive: true });
    window.addEventListener('keydown', resumeOnNextGesture, { once: true, passive: true });
  };

  // Inicia reprodução síncrona dentro do evento de toque/clique do usuário (essencial no celular)
  const p = spotifyPreviewAudio.play();
  if (p !== undefined) {
    p.then(() => {
      if (sessionId !== currentPlaybackSessionId) return;
      awaitingUserGesture = false;
      startTransitionFadeIfNeeded();
      stopLoadingIfCurrent();
      updateBottomPlayerState(true);
    }).catch((err) => {
      console.warn('Início de reprodução aguardando buffer:', err);
      if (sessionId !== currentPlaybackSessionId) return;
      if (err && (err.name === 'NotAllowedError' || /notallowed|gesture|autoplay/i.test(String(err.message || '')))) {
        stopLoadingIfCurrent();
        updateBottomPlayerState(false);
        if (spMiniBubbleBadge) spMiniBubbleBadge.textContent = 'Toque ▶ para ouvir';
        scheduleAutoplayRetryOnGesture();
      }
    });
  }

  const onReady = () => {
    if (sessionId !== currentPlaybackSessionId) return;
    if (typeof resumeMusicEqContext === 'function') resumeMusicEqContext();
    // Em segundo plano o primeiro play() pode ter sido rejeitado; tenta de novo quando houver buffer
    if (spotifyPreviewAudio.paused && !window.isUserIntentionallyPaused) {
      spotifyPreviewAudio.play().then(() => {
        if (sessionId === currentPlaybackSessionId) {
          awaitingUserGesture = false;
          startTransitionFadeIfNeeded();
        }
      }).catch((err) => {
        if (err && err.name === 'NotAllowedError') {
          updateBottomPlayerState(false);
          if (spMiniBubbleBadge) spMiniBubbleBadge.textContent = 'Toque ▶ para ouvir';
          scheduleAutoplayRetryOnGesture();
        }
      });
    } else {
      awaitingUserGesture = false;
      startTransitionFadeIfNeeded();
    }
    stopLoadingIfCurrent();
    updateBottomPlayerState(!spotifyPreviewAudio.paused);
    if (!isCrossfading && !crossfadePending) preloadNextTrackStream(pickNextTrackIndexForAutoTransition(true));
  };

  if (spotifyPreviewAudio.readyState >= 2) onReady();
  else spotifyPreviewAudio.addEventListener('canplay', onReady, { once: true });

  // Watchdog de reprodução contínua (SEM prévia de 30s): se o stream completo demorar,
  // força nova resolução limpa e, se a faixa estiver indisponível, avança automaticamente para a próxima!
  if (!syncOffline) {
    setTimeout(() => {
      if (!shouldTriggerStreamOpenWatchdog(spotifyPreviewAudio, awaitingUserGesture, window.isUserIntentionallyPaused, sessionId, currentPlaybackSessionId)) {
        return;
      }
      if (spotifyPreviewAudio._retriedForSession !== sessionId) {
        console.warn('[DJ AUDIO] Stream demorou na abertura; renovando stream completo sem prévia:', track.title);
        startMediaKeepAlive();
        spotifyPreviewAudio._retriedForSession = sessionId;
        spotifyPreviewAudio.src = buildFreshTrackStreamUrl(track, true);
        spotifyPreviewAudio.currentTime = 0;
        spotifyPreviewAudio.play().catch(() => {});
      }
      setTimeout(() => {
        if (!shouldTriggerStreamOpenWatchdog(spotifyPreviewAudio, awaitingUserGesture, window.isUserIntentionallyPaused, sessionId, currentPlaybackSessionId)) {
          return;
        }
        consecutiveTrackErrorCount += 1;
        const maxSkips = Math.max(3, Math.min(8, actList.length || 3));
        if (actList.length > 1 && consecutiveTrackErrorCount <= maxSkips) {
          console.warn('[DJ AUDIO] Faixa indisponível após renovação; avançando direto para a próxima música.');
          startMediaKeepAlive();
          playNextTrack();
        } else {
          stopMediaKeepAlive();
          setMusicLoading(false);
        }
      }, 18000);
    }, 20000);
  }

  // 2. Em paralelo, se não estava no cache síncrono, checa se tem no disco ou indexedDB
  if (!syncOffline) {
    getOfflineTrackUrl(track).then((asyncOffline) => {
      if (sessionId !== currentPlaybackSessionId) return;
      if (asyncOffline && asyncOffline !== spotifyPreviewAudio.src) {
        // Só substitui a URL do player se for um Blob local (offline puro) ou se a URL atual falhou
        if (asyncOffline.startsWith('blob:') || !spotifyPreviewAudio.src || spotifyPreviewAudio.error) {
          const curTime = spotifyPreviewAudio.currentTime || 0;
          const targetDeck = spotifyPreviewAudio;
          targetDeck.src = asyncOffline;
          if (curTime > 0.5) {
            const restoreSeek = () => {
              if (sessionId !== currentPlaybackSessionId || targetDeck !== spotifyPreviewAudio) return;
              try { targetDeck.currentTime = curTime; } catch (e) {}
            };
            targetDeck.addEventListener('loadedmetadata', restoreSeek, { once: true });
          }
          targetDeck.play().catch(() => {});
        }
      }
    }).catch(() => {});
    prewarmPlaylistOnServer(actList.slice(currentTrackIndex + 1, currentTrackIndex + 6), 5);
  }
}

// ----------------------------------------------------
// PLAYLIST BAIXADA NO APARELHO (ouvir sem esperar a busca)
// ----------------------------------------------------
const OFFLINE_DB_NAME = 'papaleguas_music_offline';
const OFFLINE_STORE = 'tracks';
const FAVORITE_STORE = 'playlists';

function offlineTrackKey(track) {
  if (!track) return '';
  const title = String(track.title || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const artist = String(track.artist || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return `${title} - ${artist}`;
}

function openOfflineDb() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) return reject(new Error('sem IndexedDB'));
    const req = indexedDB.open(OFFLINE_DB_NAME, 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(OFFLINE_STORE)) db.createObjectStore(OFFLINE_STORE);
      if (!db.objectStoreNames.contains(FAVORITE_STORE)) db.createObjectStore(FAVORITE_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('falha ao abrir base local'));
  });
}

async function readOfflineTrack(track) {
  try {
    const db = await openOfflineDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(OFFLINE_STORE, 'readonly');
      const get = tx.objectStore(OFFLINE_STORE).get(offlineTrackKey(track));
      get.onsuccess = () => resolve(get.result || null);
      get.onerror = () => resolve(null);
    });
  } catch (e) {
    return null;
  }
}

async function blobToDataUrl(blob) {
  if (!blob) return '';
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result || '');
    reader.onerror = () => resolve('');
    reader.readAsDataURL(blob);
  });
}

function withPromiseTimeout(promise, timeoutMs, errorMessage = 'tempo esgotado') {
  if (!timeoutMs || timeoutMs <= 0) return promise;
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(errorMessage)), timeoutMs);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function fetchBlobWithTimeout(url, timeoutMs = 45000, fetchOptions = {}) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let timer = null;
  if (controller && timeoutMs > 0) {
    timer = setTimeout(() => {
      try { controller.abort(); } catch (e) {}
    }, timeoutMs);
  }
  try {
    const opts = controller ? { ...fetchOptions, signal: controller.signal } : fetchOptions;
    const res = await fetch(url, opts);
    if (!res || !res.ok) {
      throw new Error('http_' + (res ? res.status : 0));
    }
    const blob = await res.blob();
    return blob;
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error('timeout_' + timeoutMs);
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function fetchCoverAsBlobAndDataUrl(coverUrl, timeoutMs = 10000) {
  if (!coverUrl || coverUrl.includes('papaleguas_logo')) return null;
  try {
    const fetchUrl = (coverUrl.startsWith('http://') || coverUrl.startsWith('https://'))
      ? (coverUrl.includes('dzcdn.net') ? `/api/cover?u=${encodeURIComponent(coverUrl)}` : coverUrl)
      : coverUrl;
    let blob = await fetchBlobWithTimeout(fetchUrl, timeoutMs).catch(() => null);
    if (!blob && fetchUrl !== coverUrl) {
      blob = await fetchBlobWithTimeout(coverUrl, Math.min(timeoutMs, 8000)).catch(() => null);
    }
    if (!blob || blob.size < 80) return null;
    const dataUrl = await withPromiseTimeout(blobToDataUrl(blob), 5000, 'cover_dataurl_timeout').catch(() => '');
    const data = new Uint8Array(await withPromiseTimeout(blob.arrayBuffer(), 5000, 'cover_buf_timeout'));
    return { blob, dataUrl, data, mime: blob.type || 'image/jpeg' };
  } catch (e) {
    return null;
  }
}

async function saveOfflineTrack(track, blob) {
  try {
    const db = await openOfflineDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(OFFLINE_STORE, 'readwrite');
      tx.objectStore(OFFLINE_STORE).put({
        title: track.title,
        artist: track.artist,
        playlistName: track.playlistName || '',
        cover: track.coverDataUrl || track.cover || '',
        blob,
        savedAt: Date.now()
      }, offlineTrackKey(track));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return true;
  } catch (e) {
    return false;
  }
}

async function deleteOfflineTrack(track) {
  try {
    const db = await openOfflineDb();
    const key = offlineTrackKey(track);
    const title = String((track && track.title) || '').trim().toLowerCase();
    const artist = String((track && track.artist) || '').trim().toLowerCase();
    await new Promise((resolve) => {
      const tx = db.transaction(OFFLINE_STORE, 'readwrite');
      const store = tx.objectStore(OFFLINE_STORE);
      if (key) store.delete(key);
      const req = store.openCursor();
      req.onsuccess = (e) => {
        const cursor = e.target.result;
        if (cursor) {
          const val = cursor.value;
          const k = String(cursor.key || '').toLowerCase();
          const t = String((val && val.title) || '').trim().toLowerCase();
          const a = String((val && val.artist) || '').trim().toLowerCase();
          if ((title && t === title && (!artist || a === artist)) || (key && k === key.toLowerCase())) {
            cursor.delete();
          }
          cursor.continue();
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    if (key) offlineUrlCache.delete(key);
    return true;
  } catch (e) {
    return false;
  }
}

const offlineUrlCache = new Map();
const inFlightTrackBlobs = new Map();

async function fetchOrReuseTrackBlob(track, minSize = 20000, timeoutMs = 45000, opts = {}) {
  if (!track) return null;
  const forceFresh = !!(opts && opts.forceFresh);
  if (!forceFresh && track.blob instanceof Blob && track.blob.size >= minSize) {
    return track.blob;
  }
  if (!forceFresh) {
    const existingOffline = await withPromiseTimeout(readOfflineTrack(track), 6000, 'idb_read_timeout').catch(() => null);
    if (existingOffline && existingOffline.blob instanceof Blob && existingOffline.blob.size >= minSize) {
      return existingOffline.blob;
    }
  }
  const key = offlineTrackKey(track) || `${String(track.title || '').toLowerCase()}|${String(track.artist || '').toLowerCase()}`;
  if (!forceFresh && inFlightTrackBlobs.has(key)) {
    const sharedBlob = await withPromiseTimeout(inFlightTrackBlobs.get(key), timeoutMs, 'shared_blob_timeout').catch(() => null);
    if (sharedBlob instanceof Blob && sharedBlob.size >= minSize) {
      return sharedBlob;
    }
  }
  const fallbackStreamUrl = `/api/stream-audio?title=${encodeURIComponent(track.title || '')}&artist=${encodeURIComponent(track.artist || '')}`;
  const rawStreamUrl = (!forceFresh && track.fullStreamUrl) ? track.fullStreamUrl : fallbackStreamUrl;
  const streamUrl = (rawStreamUrl && !rawStreamUrl.startsWith('blob:')) ? resolveMediaUrl(rawStreamUrl) : rawStreamUrl;
  const promise = (async () => {
    const b = await fetchBlobWithTimeout(streamUrl, timeoutMs);
    if (!b || b.size < minSize) throw new Error('audio curto');
    return b;
  })();
  if (!forceFresh) inFlightTrackBlobs.set(key, promise);
  try {
    return await promise;
  } finally {
    if (!forceFresh && inFlightTrackBlobs.get(key) === promise) {
      inFlightTrackBlobs.delete(key);
    }
  }
}

async function getOfflineTrackUrl(track) {
  if (!track) return '';
  const key = offlineTrackKey(track);
  if (key && offlineUrlCache.has(key)) return offlineUrlCache.get(key);
  if (track.blob instanceof Blob) {
    const url = URL.createObjectURL(track.blob);
    if (key) offlineUrlCache.set(key, url);
    return url;
  }
  const saved = await readOfflineTrack(track);
  if (saved && saved.blob) {
    const url = URL.createObjectURL(saved.blob);
    if (key) offlineUrlCache.set(key, url);
    return url;
  }
  const playlistName = track && (track.playlistName || track.playlistFolder);
  const fileName = track && track.file;
  if (playlistName && fileName && window.torBrowserAPI && typeof window.torBrowserAPI.readFavoriteTrack === 'function') {
    try {
      const res = await window.torBrowserAPI.readFavoriteTrack(playlistName, fileName);
      let bytes = res && res.data;
      if (bytes && bytes.type === 'Buffer' && Array.isArray(bytes.data)) bytes = new Uint8Array(bytes.data);
      if (res && res.success && bytes) {
        const blob = new Blob([bytes], { type: res.mime || 'audio/mpeg' });
        const url = URL.createObjectURL(blob);
        if (key) offlineUrlCache.set(key, url);
        return url;
      }
    } catch (e) { swallowed(e, 'musica:getOfflineTrackUrl@1218'); }
  }

  // Suporte a streaming local de músicas baixadas via servidor HTTP
  if (track && track.fullStreamUrl && track.fullStreamUrl.includes('/api/downloaded-track-file')) {
    return resolveMediaUrl(track.fullStreamUrl);
  }
  if (playlistName && fileName) {
    return resolveMediaUrl(`/api/downloaded-track-file?folder=${encodeURIComponent(playlistName)}&file=${encodeURIComponent(fileName)}&clientId=${encodeURIComponent(CLIENT_ID)}`);
  }

  return '';
}

function favoritePlaylistKey(name) {
  return CLIENT_ID + '::' + String(name || '').trim().toLowerCase();
}

async function saveFavoritePlaylistRecord(name, tracks, cover = '') {
  try {
    const db = await openOfflineDb();
    const resolvedCover = cover || (tracks && tracks[0] && (tracks[0].coverDataUrl || tracks[0].cover)) || '';
    await new Promise((resolve, reject) => {
      const tx = db.transaction(FAVORITE_STORE, 'readwrite');
      tx.objectStore(FAVORITE_STORE).put({
        name: String(name || 'Playlist').trim(),
        cover: resolvedCover,
        savedAt: Date.now(),
        clientId: CLIENT_ID,
        tracks: (tracks || []).map((track) => ({
          title: track.title,
          artist: track.artist,
          cover: track.coverDataUrl || track.cover || '',
          file: track.file || '',
          blob: track.blob || null
        }))
      }, favoritePlaylistKey(name));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return true;
  } catch (e) {
    return false;
  }
}

async function listFavoritePlaylistRecords() {
  try {
    const db = await openOfflineDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(FAVORITE_STORE, 'readonly');
      const get = tx.objectStore(FAVORITE_STORE).getAll();
      get.onsuccess = () => {
        const all = get.result || [];
        const filtered = all.filter(item => {
          if (!item) return false;
          return item.clientId === CLIENT_ID || (!item.clientId && CLIENT_ID === 'desktop_host');
        });
        resolve(filtered);
      };
      get.onerror = () => resolve([]);
    });
  } catch (e) {
    return [];
  }
}

async function readFavoritePlaylistRecord(name) {
  try {
    const db = await openOfflineDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(FAVORITE_STORE, 'readonly');
      const get = tx.objectStore(FAVORITE_STORE).get(favoritePlaylistKey(name));
      get.onsuccess = () => resolve(get.result || null);
      get.onerror = () => resolve(null);
    });
  } catch (e) {
    return null;
  }
}

async function deleteFavoritePlaylistRecord(name) {
  try {
    const db = await openOfflineDb();
    const targetName = String(name || '').trim().toLowerCase();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(FAVORITE_STORE, 'readwrite');
      const store = tx.objectStore(FAVORITE_STORE);
      // Deleta pela chave direta
      store.delete(favoritePlaylistKey(name));
      store.delete(name);
      // Percorre o store para garantir remoção de qualquer chave antiga/legada
      const req = store.openCursor();
      req.onsuccess = (e) => {
        const cursor = e.target.result;
        if (cursor) {
          const val = cursor.value;
          const k = String(cursor.key || '').toLowerCase();
          const n = String((val && val.name) || '').trim().toLowerCase();
          if (n === targetName || k.endsWith('::' + targetName) || k === targetName) {
            cursor.delete();
          }
          cursor.continue();
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return true;
  } catch (e) {
    return false;
  }
}

async function removeOfflineTracksForPlaylist(name) {
  try {
    const db = await openOfflineDb();
    const tracks = await listAllOfflineTracks();
    if (!tracks || !tracks.length) return true;
    const targetName = String(name || '').trim().toLowerCase();
    const toDelete = tracks.filter(t => {
      const pl = String((t && (t.playlistName || t.playlistFolder)) || '').trim().toLowerCase();
      return pl === targetName || targetName === 'músicas baixadas' || targetName === 'musicas baixadas';
    });
    if (!toDelete.length) return true;
    await new Promise((resolve, reject) => {
      const tx = db.transaction(OFFLINE_STORE, 'readwrite');
      const store = tx.objectStore(OFFLINE_STORE);
      toDelete.forEach(t => {
        try { store.delete(offlineTrackKey(t)); } catch (e) { swallowed(e, 'musica:removeOfflineTracksForPlaylist@1347'); }
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return true;
  } catch (e) {
    return false;
  }
}

async function restoreAndSyncPlaylistsOnStartup() {
  try {
    // Remove eventual playlist fantasma "Músicas Baixadas" gerada automaticamente em versões anteriores
    await deleteFavoritePlaylistRecord('Músicas Baixadas').catch(() => {});
    await deleteFavoritePlaylistRecord('Musicas Baixadas').catch(() => {});

    // 1. Reconcilia e carrega todas as playlists e músicas salvas no disco/Downloads e no IndexedDB
    const data = await collectFavoritePlaylists();
    const btnFav = document.getElementById('btn-sp-favorites');
    const count = (data && data.playlists) ? data.playlists.length : 0;
    if (btnFav) {
      btnFav.textContent = count > 0 ? `📁 Playlists (${count}) ▾` : '📁 Playlists ▾';
    }

    // 2. Se o disco/servidor retornou playlists com tracks e ainda não estão no IndexedDB,
    // sincroniza os manifestos para que continuem disponíveis e prontas para tocar
    if (data && Array.isArray(data.playlists)) {
      for (const pl of data.playlists) {
        if (!pl || !pl.name) continue;
        const lowerName = pl.name.trim().toLowerCase();
        if (lowerName === 'músicas baixadas' || lowerName === 'musicas baixadas') continue;
        const localRec = await readFavoritePlaylistRecord(pl.name);
        if (!localRec) {
          await saveFavoritePlaylistRecord(pl.name, [], pl.cover || '');
        }
      }
    }
  } catch (err) {
    console.warn('Erro ao restaurar playlists e downloads na inicialização:', err);
  }
}

async function deleteFavoriteTrackFromRecord(playlistName, trackTitle, trackArtist, trackFile) {
  try {
    const pName = String(playlistName || '').trim();
    // 1. Deleta do OFFLINE_STORE caso esteja salva avulsa ou no aparelho
    await deleteOfflineTrack({ title: trackTitle, artist: trackArtist, file: trackFile });

    // 2. Se for 'Músicas Baixadas' ou qualquer playlist nomeada, remove do registro FAVORITE_STORE
    const rec = await readFavoritePlaylistRecord(pName);
    if (rec && Array.isArray(rec.tracks)) {
      rec.tracks = rec.tracks.filter(t => {
        if (trackFile && t.file && (t.file === trackFile || t.file.endsWith('/' + trackFile) || trackFile.endsWith('/' + t.file))) return false;
        if (trackTitle && t.title && t.title.trim().toLowerCase() === String(trackTitle).trim().toLowerCase()) {
          if (!trackArtist || !t.artist || t.artist.trim().toLowerCase() === String(trackArtist).trim().toLowerCase()) return false;
        }
        return true;
      });
      rec.savedAt = Date.now();
      const db = await openOfflineDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(FAVORITE_STORE, 'readwrite');
        tx.objectStore(FAVORITE_STORE).put(rec, favoritePlaylistKey(pName));
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }
    return true;
  } catch (e) {
    return false;
  }
}

let selectedPlaylistName = '';
let isCurrentPlaylistFavorite = false;
let selectedPlaylistSource = 'device';

function countPlayableTracks(list) {
  if (!Array.isArray(list)) return 0;
  return list.filter((t) => t && t.title && t.itemType !== 'playlist' && t.type !== 'playlist').length;
}

function refreshSelectedPlaylistCountBadge(explicitCount = null) {
  if (!selectedPlaylistName) return;
  const nameEl = document.getElementById('sp-selected-playlist-name');
  if (!nameEl) return;
  const countBadge = explicitCount === 'loading'
    ? '<span class="sp-pl-badge-count">Carregando...</span>'
    : (() => {
        const num = (explicitCount !== null && explicitCount !== undefined)
          ? Number(explicitCount) || 0
          : countPlayableTracks(currentTracksList);
        return `<span class="sp-pl-badge-count">${num} ${num === 1 ? 'música' : 'músicas'}</span>`;
      })();
  nameEl.innerHTML = `📁 <b>${escapeFavoriteText(selectedPlaylistName)}</b> ${countBadge}`;
}

function showSelectedPlaylist(name, isFavorite = false, source = 'device', trackCount = null) {
  selectedPlaylistName = String(name || '').trim();
  isCurrentPlaylistFavorite = !!isFavorite;
  selectedPlaylistSource = source || 'device';
  const bar = document.getElementById('sp-offline-bar');
  const plBar = document.getElementById('sp-selected-playlist-bar');
  const nameEl = document.getElementById('sp-selected-playlist-name');
  const btn = document.getElementById('btn-sp-download-playlist');
  const btnAddRelated = document.getElementById('btn-sp-add-related');
  const btnDeletePl = document.getElementById('btn-sp-delete-current-pl');
  const btnRenamePl = document.getElementById('btn-sp-rename-current-pl');
  const btnCoverPl = document.getElementById('btn-sp-cover-current-pl');
  if (bar) bar.hidden = true;
  if (!selectedPlaylistName) {
    if (plBar) plBar.hidden = true;
    if (nameEl) {
      nameEl.hidden = true;
      nameEl.textContent = '';
    }
    if (btn) btn.hidden = true;
    if (btnAddRelated) btnAddRelated.hidden = true;
    if (btnDeletePl) btnDeletePl.hidden = true;
    if (btnRenamePl) btnRenamePl.hidden = true;
    if (btnCoverPl) btnCoverPl.hidden = true;
    return;
  }
  if (plBar) plBar.hidden = false;
  if (nameEl) {
    nameEl.hidden = false;
    refreshSelectedPlaylistCountBadge(trackCount);
  }
  if (btn) {
    btn.hidden = false;
    if (!downloadBusy) {
      btn.disabled = (trackCount === 'loading');
      btn.textContent = trackCount === 'loading' ? '⏳ Carregando playlist...' : downloadButtonLabel();
    }
    btn.title = selectedPlaylistName ? `Baixar todas as músicas da playlist "${selectedPlaylistName}" no aparelho com o álbum` : 'Baixar todas as músicas desta playlist no aparelho';
  }
  if (btnAddRelated) {
    btnAddRelated.hidden = !isFavorite;
  }
  if (btnDeletePl) {
    btnDeletePl.hidden = !isFavorite;
  }
  if (btnRenamePl) {
    btnRenamePl.hidden = !isFavorite;
  }
  if (btnCoverPl) {
    btnCoverPl.hidden = !isFavorite;
  }
}

let musicLoadingSpinToken = 0;

function setMusicLoading(active) {
  const runner = document.getElementById('sp-runner');
  musicLoadingSpinToken++;
  const token = musicLoadingSpinToken;
  if (runner) {
    if (active) runner.classList.add('is-loading');
    else runner.classList.remove('is-loading');
  }
  if (spMiniBubbleBadge && active) spMiniBubbleBadge.textContent = 'Carregando música...';

  if (btnSpPlayPause) {
    if (active) btnSpPlayPause.classList.add('is-loading');
    else btnSpPlayPause.classList.remove('is-loading');
  }
  if (spHeroPlayBtn) {
    if (active) spHeroPlayBtn.classList.add('is-loading');
    else spHeroPlayBtn.classList.remove('is-loading');
  }

  if (!active) {
    document.querySelectorAll('.sp-track-row.is-loading').forEach(r => r.classList.remove('is-loading'));
  }
}

let downloadNoticeTimer = null;
function showDownloadNotice(text) {
  const el = document.getElementById('sp-download-notice');
  if (!el) return;
  if (downloadNoticeTimer) {
    clearTimeout(downloadNoticeTimer);
    downloadNoticeTimer = null;
  }
  if (!text) {
    el.hidden = true;
    el.textContent = '';
    return;
  }
  el.hidden = false;
  el.textContent = text;
  downloadNoticeTimer = setTimeout(() => {
    el.hidden = true;
    el.textContent = '';
  }, 3200);
}

const downloadQueue = [];
let downloadBusy = false;
let activeDownloadJobName = '';

function queuePlaylistDownload() {
  const source = djPlaylistCap > 0 ? (currentTracksList || []).slice(0, djPlaylistCap) : (currentTracksList || []);
  const list = source.filter((t) => t && t.title && t.itemType !== 'playlist' && t.type !== 'playlist');
  if (list.length === 0) return;
  const name = selectedPlaylistName || 'Playlist';
  const normName = String(name || '').trim().toLowerCase();
  // Impede duplicação: se já está baixando agora ou já está na fila com o mesmo nome, ignora
  const isCurrentlyDownloading = activeDownloadJobName && activeDownloadJobName.toLowerCase() === normName;
  const alreadyQueued = isCurrentlyDownloading || downloadQueue.some((j) => String(j.name || '').trim().toLowerCase() === normName);
  if (alreadyQueued) {
    showDownloadNotice('A playlist "' + name + '" já está sendo baixada.');
    return;
  }
  downloadQueue.push({ name, list });
  if (downloadBusy) {
    showDownloadNotice('Já tem uma playlist sendo baixada. "' + name + '" entrou na fila, posição ' + downloadQueue.length + '.');
    return;
  }
  downloadBusy = true; // Trava ANTES de chamar runDownloadQueue para evitar corrida com double-click
  runDownloadQueue();
}

async function runDownloadQueue() {
  downloadBusy = true;
  try {
    while (downloadQueue.length) {
      const job = downloadQueue.shift();
      if (!job || !Array.isArray(job.list) || !job.list.length) continue;
      activeDownloadJobName = String(job.name || '').trim();
      const waiting = downloadQueue.map((item) => item.name);
      showDownloadNotice(waiting.length
        ? 'Baixando "' + job.name + '". Na fila: ' + waiting.join(', ') + '.'
        : '');
      try {
        await downloadOnePlaylist(job.name, job.list);
      } catch (err) {
        console.error('Erro ao baixar playlist "' + job.name + '":', err);
        showDownloadNotice('Erro ao concluir download da playlist "' + job.name + '". Tente novamente.');
      } finally {
        activeDownloadJobName = '';
      }
    }
  } finally {
    activeDownloadJobName = '';
    downloadBusy = false;
    const btn = document.getElementById('btn-sp-download-playlist');
    if (btn) btn.disabled = false;
  }
}

function safeDownloadName(value, fallback) {
  const clean = String(value || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();
  return (clean || fallback).slice(0, 80);
}

function audioExtension(blob) {
  const type = String(blob && blob.type || '').toLowerCase();
  if (type.indexOf('mpeg') !== -1 || type.indexOf('mp3') !== -1) return 'mp3';
  if (type.indexOf('mp4') !== -1 || type.indexOf('m4a') !== -1) return 'm4a';
  if (type.indexOf('ogg') !== -1) return 'ogg';
  if (type.indexOf('wav') !== -1) return 'wav';
  return 'webm';
}

const ZIP_CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function zipCrc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = ZIP_CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function buildStoredZip(files) {
  const encoder = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  files.forEach((file) => {
    const nameBytes = encoder.encode(file.name);
    const data = file.data;
    const crc = zipCrc32(data);
    const local = new Uint8Array(30 + nameBytes.length);
    const view = new DataView(local.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(8, 0, true);
    view.setUint32(14, crc, true);
    view.setUint32(18, data.length, true);
    view.setUint32(22, data.length, true);
    view.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    parts.push(local, data);
    const head = new Uint8Array(46 + nameBytes.length);
    const headView = new DataView(head.buffer);
    headView.setUint32(0, 0x02014b50, true);
    headView.setUint16(4, 20, true);
    headView.setUint16(6, 20, true);
    headView.setUint32(16, crc, true);
    headView.setUint32(20, data.length, true);
    headView.setUint32(24, data.length, true);
    headView.setUint16(28, nameBytes.length, true);
    headView.setUint32(42, offset, true);
    head.set(nameBytes, 46);
    central.push(head);
    offset += local.length + data.length;
  });
  const centralSize = central.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(8, files.length, true);
  endView.setUint16(10, files.length, true);
  endView.setUint32(12, centralSize, true);
  endView.setUint32(16, offset, true);
  const blobParts = parts.concat(central, [end]);
  return new Blob(blobParts, { type: 'application/zip' });
}

async function buildStoredZipAsync(files, onProgress) {
  const encoder = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  const total = Array.isArray(files) ? files.length : 0;
  for (let idx = 0; idx < total; idx++) {
    const file = files[idx];
    const nameBytes = encoder.encode(file.name);
    const data = file.data;
    const crc = zipCrc32(data);
    const local = new Uint8Array(30 + nameBytes.length);
    const view = new DataView(local.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(8, 0, true);
    view.setUint32(14, crc, true);
    view.setUint32(18, data.length, true);
    view.setUint32(22, data.length, true);
    view.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    parts.push(local, data);
    const head = new Uint8Array(46 + nameBytes.length);
    const headView = new DataView(head.buffer);
    headView.setUint32(0, 0x02014b50, true);
    headView.setUint16(4, 20, true);
    headView.setUint16(6, 20, true);
    headView.setUint32(16, crc, true);
    headView.setUint32(20, data.length, true);
    headView.setUint32(24, data.length, true);
    headView.setUint16(28, nameBytes.length, true);
    headView.setUint32(42, offset, true);
    head.set(nameBytes, 46);
    central.push(head);
    offset += local.length + data.length;
    if (typeof onProgress === 'function' && (idx % 4 === 0 || idx === total - 1)) {
      onProgress(idx + 1, total);
    }
    if (idx % 3 === 2) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }
  const centralSize = central.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(8, total, true);
  endView.setUint16(10, total, true);
  endView.setUint32(12, centralSize, true);
  endView.setUint32(16, offset, true);
  const blobParts = parts.concat(central, [end]);
  return new Blob(blobParts, { type: 'application/zip' });
}

function saveFileForUser(blob, filename) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
    link.remove();
  }, 60000);
}

function canSaveFavoriteOnDisk() {
  return !!(window.torBrowserAPI && typeof window.torBrowserAPI.saveFavoriteTrack === 'function');
}

let lastDownloadedPlaylistName = '';
let vibrateClearTimer = null;

async function triggerPlaylistDownloadedVibration(name) {
  lastDownloadedPlaylistName = name || '';

  // 1. Vibração física háptica no dispositivo móvel
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate([70, 50, 90, 50, 140]);
    } catch (e) { swallowed(e, 'musica:triggerPlaylistDownloadedVibration@1674'); }
  }

  // 2. Atualiza imediatamente o botão de Playlists no topo e faz vibrar com pulso verde
  try {
    const data = await collectFavoritePlaylists().catch(() => ({ playlists: [] }));
    const btnFav = document.getElementById('btn-sp-favorites');
    if (btnFav) {
      const count = (data && data.playlists) ? data.playlists.length : 0;
      btnFav.textContent = count > 0 ? `📁 Playlists (${count}) ▾` : '📁 Playlists ▾';
      btnFav.classList.remove('sp-vibrate-pulse');
      void btnFav.offsetWidth;
      btnFav.classList.add('sp-vibrate-pulse');
      setTimeout(() => {
        btnFav.classList.remove('sp-vibrate-pulse');
      }, 2500);
    }
  } catch (e) { swallowed(e, 'musica:triggerPlaylistDownloadedVibration@1691'); }

  // 3. Atualiza o painel de favoritos
  await refreshFavoritesPanel(false);

  // 4. Faz o card da playlist tremer/vibrar na tela em destaque
  const favItems = document.querySelectorAll('.sp-fav-item');
  favItems.forEach((item) => {
    const itemName = item.getAttribute('data-fav-item-name');
    if (itemName && itemName.toLowerCase() === String(name || '').toLowerCase()) {
      item.classList.remove('just-downloaded');
      void item.offsetWidth;
      item.classList.add('just-downloaded');
      setTimeout(() => {
        item.classList.remove('just-downloaded');
      }, 3200);
    }
  });

  if (vibrateClearTimer) clearTimeout(vibrateClearTimer);
  vibrateClearTimer = setTimeout(() => {
    lastDownloadedPlaylistName = '';
  }, 6000);
}

let downloadProgressHideTimer = null;

async function downloadOnePlaylist(name, list) {
  const btn = document.getElementById('btn-sp-download-playlist');
  const setLabel = (text) => { if (btn) btn.textContent = text; };
  if (downloadProgressHideTimer) {
    clearTimeout(downloadProgressHideTimer);
    downloadProgressHideTimer = null;
  }
  if (btn) btn.disabled = true;

  const total = list.length;
  const files = [];
  const savedTracks = [];
  const failedTracks = [];
  const usedNames = new Set();
  const saveOnDisk = canSaveFavoriteOnDisk();
  let diskFolder = '';
  let plCoverBytes = null;
  let plCoverUrl = '';

  const persistProgressSnapshot = async (isFinal = false) => {
    if (!savedTracks.length) return;
    const plCover = plCoverUrl || (savedTracks[0] && (savedTracks[0].coverDataUrl || savedTracks[0].cover)) || '';
    try {
      await withPromiseTimeout(saveFavoritePlaylistRecord(name, savedTracks, plCover), 15000, 'idb_playlist_timeout');
    } catch (e) {
      swallowed(e, 'musica:downloadOnePlaylist:saveRecord');
    }
    if (saveOnDisk && typeof window.torBrowserAPI.saveFavoritePlaylistIndex === 'function') {
      try {
        const indexed = await withPromiseTimeout(window.torBrowserAPI.saveFavoritePlaylistIndex({
          name,
          cover: plCover,
          coverData: isFinal ? plCoverBytes : null,
          tracks: savedTracks.map((track) => ({
            title: track.title,
            artist: track.artist,
            album: name,
            cover: track.cover,
            coverFile: track.file.replace(/\.[^.]+$/, '.jpg'),
            file: track.file
          }))
        }), 15000, 'disk_index_timeout');
        if (indexed && indexed.folder) diskFolder = indexed.folder;
      } catch (e) {
        swallowed(e, 'musica:downloadOnePlaylist:saveIndex');
      }
    } else if (isFinal) {
      try {
        await withPromiseTimeout(fetch('/api/create-favorite-playlist', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Client-Id': CLIENT_ID },
          body: JSON.stringify({
            name,
            cover: plCover,
            clientId: CLIENT_ID,
            tracks: savedTracks.map((track) => ({
              title: track.title,
              artist: track.artist,
              album: name,
              cover: track.cover || plCover,
              file: track.file
            }))
          })
        }), 12000, 'server_index_timeout').catch(() => null);
      } catch (e) { swallowed(e, 'musica:downloadOnePlaylist@1847'); }
    }
  };

  setDownloadProgress(0, total, {
    name,
    savedCount: 0,
    failedCount: 0,
    stage: `Preparando download de ${total} ${total === 1 ? 'música' : 'músicas'}...`,
    state: 'active'
  });

  try {
    for (let i = 0; i < total; i++) {
      const track = list[i];
      const trackDesc = [track.artist, track.title].filter(Boolean).join(' — ') || `Faixa ${i + 1}`;
      setLabel(`Baixando "${name}" ${i + 1}/${total}`);
      setDownloadProgress(i, total, {
        name,
        savedCount: savedTracks.length,
        failedCount: failedTracks.length,
        stage: `Baixando faixa ${i + 1}/${total}: ${trackDesc}`,
        state: 'active'
      });

      try {
        const apkProfile = (window.PplClientOffload && typeof window.PplClientOffload.getApkProfile === 'function')
          ? window.PplClientOffload.getApkProfile()
          : null;
        const primaryTimeoutMs = (apkProfile && Number.isFinite(apkProfile.downloadTimeoutMs)) ? apkProfile.downloadTimeoutMs : 45000;
        const retryTimeoutMs = (apkProfile && Number.isFinite(apkProfile.downloadRetryTimeoutMs)) ? apkProfile.downloadRetryTimeoutMs : 30000;
        let blob = null;
        try {
          blob = await fetchOrReuseTrackBlob(track, 40000, primaryTimeoutMs);
        } catch (firstErr) {
          // 1 tentativa extra com stream fresco se a primeira falhou ou travou por timeout
          setDownloadProgress(i, total, {
            name,
            savedCount: savedTracks.length,
            failedCount: failedTracks.length,
            stage: `Tentando novamente faixa ${i + 1}/${total}: ${trackDesc}`,
            state: 'active'
          });
          blob = await fetchOrReuseTrackBlob(track, 40000, retryTimeoutMs, { forceFresh: true });
        }
        if (!blob || blob.size < 40000) throw new Error('audio curto');
        const ext = audioExtension(blob);
        let fileName = String(i + 1).padStart(2, '0') + ' - ' + safeDownloadName(track.artist, 'Artista') + ' - ' + safeDownloadName(track.title, 'Faixa') + '.' + ext;
        while (usedNames.has(fileName.toLowerCase())) fileName = String(i + 1) + '-' + fileName;
        usedNames.add(fileName.toLowerCase());
        const data = new Uint8Array(await withPromiseTimeout(blob.arrayBuffer(), 15000, 'blob_buf_timeout'));

        // Baixa também a capa da música com timeout curto (nunca trava o download)
        const coverObj = await fetchCoverAsBlobAndDataUrl(track.cover, 10000);
        const coverData = coverObj ? coverObj.data : null;
        const coverDataUrl = coverObj ? coverObj.dataUrl : '';
        const coverMime = coverObj ? coverObj.mime : 'image/jpeg';

        if (!plCoverBytes && coverData && coverData.length > 50) {
          plCoverBytes = coverData;
        }
        if (!plCoverUrl && (coverDataUrl || track.cover)) {
          plCoverUrl = coverDataUrl || track.cover || '';
        }

        const saved = {
          title: track.title,
          artist: track.artist,
          playlistName: name,
          cover: coverDataUrl || track.cover || '',
          coverDataUrl,
          file: fileName,
          blob: null // Áudio já fica armazenado individualmente em OFFLINE_STORE (evita estourar RAM/IndexedDB)
        };
        await withPromiseTimeout(saveOfflineTrack(saved, blob), 15000, 'idb_track_timeout').catch(() => false);
        if (saveOnDisk) {
          try {
            const written = await withPromiseTimeout(window.torBrowserAPI.saveFavoriteTrack({
              playlist: name,
              fileName,
              title: track.title,
              artist: track.artist,
              cover: track.cover || '',
              coverData,
              coverMime,
              isPlaylistCover: (savedTracks.length === 0),
              data
            }), 20000, 'disk_track_timeout');
            if (written && written.success) {
              diskFolder = written.folder || diskFolder;
              saved.file = written.file || fileName;
            }
          } catch (diskErr) {
            swallowed(diskErr, 'musica:downloadOnePlaylist:saveFavoriteTrack');
          }
        }
        savedTracks.push(saved);
        files.push({ name: saved.file, data });
        if (coverData && coverData.length > 50) {
          files.push({ name: saved.file.replace(/\.[^.]+$/, '.jpg'), data: coverData });
        }
        // Sincroniza playlist.json incrementalmente a cada 10 músicas para manter a pasta sempre coerente
        if (savedTracks.length % 10 === 0) {
          await persistProgressSnapshot(false);
        }
      } catch (e) {
        failedTracks.push(trackDesc);
        swallowed(e, 'musica:downloadOnePlaylist@1778');
      }

      setDownloadProgress(i + 1, total, {
        name,
        savedCount: savedTracks.length,
        failedCount: failedTracks.length,
        stage: failedTracks.length
          ? `${savedTracks.length} baixadas • ${failedTracks.length} indisponível(is) até agora`
          : `${savedTracks.length}/${total} músicas baixadas`,
        state: 'active'
      });
    }

    if (!savedTracks.length) {
      setLabel('Não consegui preparar o download');
      setDownloadProgress(total, total, {
        name,
        savedCount: 0,
        failedCount: failedTracks.length || total,
        stage: 'Nenhuma música pôde ser baixada. Verifique sua conexão e tente novamente.',
        state: 'error'
      });
      showDownloadNotice('Nenhuma música ficou pronta para baixar.');
    } else {
      setLabel(`Finalizando "${name}"...`);
      setDownloadProgress(total, total, {
        name,
        savedCount: savedTracks.length,
        failedCount: failedTracks.length,
        stage: `Salvando playlist (${savedTracks.length} músicas) e preparando arquivo ZIP...`,
        state: 'finalizing'
      });
      await new Promise((r) => setTimeout(r, 30));

      // Adiciona a capa do álbum na raiz do ZIP
      if (plCoverBytes && plCoverBytes.length > 50) {
        files.push({ name: 'cover.jpg', data: plCoverBytes });
        files.push({ name: 'album.jpg', data: plCoverBytes });
      }

      // Adiciona manifesto completo do álbum e playlist dentro do ZIP
      const manifestJson = {
        name,
        album: name,
        cover: 'cover.jpg',
        downloadedAt: new Date().toISOString(),
        tracks: savedTracks.map((track, idx) => ({
          trackNumber: idx + 1,
          title: track.title,
          artist: track.artist,
          album: name,
          file: track.file
        }))
      };
      const manifestBytes = new TextEncoder().encode(JSON.stringify(manifestJson, null, 2));
      files.push({ name: 'playlist.json', data: manifestBytes });
      files.push({ name: 'album.json', data: manifestBytes });

      await persistProgressSnapshot(true);

      // Gera e baixa o ZIP com o álbum completo de forma assíncrona (sem congelar a tela)
      const zipName = safeDownloadName(name, 'Playlist') + '.zip';
      let zipExported = false;
      try {
        const zipBlob = await buildStoredZipAsync(files, (zDone, zTotal) => {
          setDownloadProgress(total, total, {
            name,
            savedCount: savedTracks.length,
            failedCount: failedTracks.length,
            stage: `Compactando arquivo ZIP (${zDone}/${zTotal} arquivos)...`,
            state: 'finalizing'
          });
        });
        saveFileForUser(zipBlob, zipName);
        zipExported = true;
      } catch (zipErr) {
        console.warn('Erro ao gerar ZIP da playlist:', zipErr);
      }

      const failSuffix = failedTracks.length
        ? ` (${failedTracks.length} ${failedTracks.length === 1 ? 'indisponível' : 'indisponíveis'})`
        : '';
      const doneState = failedTracks.length ? 'partial' : 'done';
      const doneStage = zipExported
        ? `✓ ${savedTracks.length} de ${total} músicas salvas${failSuffix} • ${zipName} enviado para Downloads`
        : `✓ ${savedTracks.length} de ${total} músicas salvas offline na pasta${failSuffix}`;

      setDownloadProgress(total, total, {
        name,
        savedCount: savedTracks.length,
        failedCount: failedTracks.length,
        stage: doneStage,
        state: doneState
      });

      if (diskFolder) {
        setLabel(`✓ Salva (${savedTracks.length}/${total})`);
        showDownloadNotice(`Playlist "${name}" baixada: ${savedTracks.length}/${total} músicas salvas${failSuffix}!` + (zipExported ? ` O arquivo ${zipName} foi para Downloads.` : ''));
      } else {
        setLabel(`✓ Baixada (${savedTracks.length}/${total})`);
        showDownloadNotice(`Playlist "${name}": ${savedTracks.length}/${total} músicas baixadas${failSuffix}` + (zipExported ? ` (${zipName} em Downloads) e disponíveis offline!` : ' e disponíveis offline!'));
      }
      triggerPlaylistDownloadedVibration(name);
    }
  } catch (fatalErr) {
    console.error('Erro inesperado no download da playlist:', fatalErr);
    setLabel('Erro ao baixar playlist');
    setDownloadProgress(total || 1, total || 1, {
      name,
      savedCount: savedTracks.length,
      failedCount: failedTracks.length,
      stage: 'Ocorreu um erro ao finalizar o download. Tente novamente.',
      state: 'error'
    });
    showDownloadNotice(`Erro ao concluir download de "${name}".`);
  } finally {
    if (btn && downloadQueue.length === 0) btn.disabled = false;
    if (downloadQueue.length === 0) {
      downloadProgressHideTimer = setTimeout(() => {
        downloadProgressHideTimer = null;
        if (!downloadBusy) {
          setLabel(downloadButtonLabel());
          setDownloadProgress(0, 0);
        }
      }, 10000);
    }
  }
}

function setDownloadProgress(done, total, opts = {}) {
  const wrap = document.getElementById('sp-download-progress');
  const bar = document.getElementById('sp-download-progress-bar');
  const titleEl = document.getElementById('sp-download-progress-title');
  const metaEl = document.getElementById('sp-download-progress-meta');
  const subEl = document.getElementById('sp-download-progress-sub');
  if (!wrap || !bar) return;

  if (!total) {
    wrap.hidden = true;
    wrap.classList.remove('is-done', 'is-partial', 'is-error');
    bar.style.width = '0%';
    if (subEl) {
      subEl.hidden = true;
      subEl.textContent = '';
    }
    return;
  }

  const safeTotal = Math.max(1, Number(total) || 1);
  const safeDone = Math.max(0, Math.min(safeTotal, Number(done) || 0));
  const pct = Math.round((safeDone / safeTotal) * 100);
  const plName = String(opts.name || activeDownloadJobName || selectedPlaylistName || 'Playlist').trim();
  const state = opts.state || 'active';
  const savedCount = typeof opts.savedCount === 'number' ? opts.savedCount : null;
  const failedCount = typeof opts.failedCount === 'number' ? opts.failedCount : 0;

  wrap.hidden = false;
  wrap.classList.toggle('is-done', state === 'done');
  wrap.classList.toggle('is-partial', state === 'partial');
  wrap.classList.toggle('is-error', state === 'error');
  bar.style.width = pct + '%';

  if (titleEl) {
    if (state === 'done') {
      titleEl.textContent = `✓ Download da playlist "${plName}" concluído`;
    } else if (state === 'partial') {
      titleEl.textContent = `✓ Download da playlist "${plName}" finalizado`;
    } else if (state === 'error') {
      titleEl.textContent = `⚠️ Falha no download da playlist "${plName}"`;
    } else if (state === 'finalizing') {
      titleEl.textContent = `📦 Finalizando download da playlist "${plName}"`;
    } else {
      titleEl.textContent = `⬇ Progresso do download da playlist "${plName}"`;
    }
  }

  if (metaEl) {
    if (state === 'done' || state === 'partial') {
      const okNum = savedCount !== null ? savedCount : safeDone;
      metaEl.textContent = failedCount > 0
        ? `${okNum}/${safeTotal} salvas (${failedCount} falha${failedCount > 1 ? 's' : ''}) • 100%`
        : `${okNum}/${safeTotal} músicas • 100%`;
    } else if (state === 'error') {
      metaEl.textContent = `0/${safeTotal} músicas`;
    } else {
      metaEl.textContent = `${safeDone}/${safeTotal} músicas • ${pct}%`;
    }
  }

  if (subEl) {
    const stageText = String(opts.stage || '').trim();
    if (stageText) {
      subEl.hidden = false;
      subEl.textContent = stageText;
    } else {
      subEl.hidden = true;
      subEl.textContent = '';
    }
  }
}

function downloadButtonLabel() {
  return selectedPlaylistName ? '⬇ Baixar "' + selectedPlaylistName + '"' : '⬇ Baixar playlist';
}

async function downloadPlaylistToDevice() {
  queuePlaylistDownload();
}

// Pré-carrega em segundo plano a URL e o buffer da próxima música no Deck Standby (para crossfade 0ms!)
function pickNextTrackIndexForAutoTransition(reusePlanned = false) {
  const actList = window.playingTracksList || currentTracksList;
  if (!actList || actList.length === 0) return -1;
  if (reusePlanned && plannedAutoNextSessionId === currentPlaybackSessionId
      && plannedAutoNextIndex >= 0 && plannedAutoNextIndex < actList.length
      && isPlayableMusicTrack(actList[plannedAutoNextIndex])
      && (actList.length <= 1 || plannedAutoNextIndex !== currentTrackIndex)) {
    return plannedAutoNextIndex;
  }
  let chosen = -1;
  if (isShuffle) {
    const playable = [];
    for (let i = 0; i < actList.length; i++) {
      if (isPlayableMusicTrack(actList[i]) && (actList.length <= 1 || i !== currentTrackIndex)) playable.push(i);
    }
    if (playable.length > 0) chosen = playable[Math.floor(Math.random() * playable.length)];
  }
  if (chosen < 0) {
    const nextIdx = findNextPlayableTrackIndex(actList, currentTrackIndex + 1, 1);
    if (nextIdx >= 0 && nextIdx < actList.length) chosen = nextIdx;
    else if (isRepeat || isCurrentPlaylistFavorite) chosen = findNextPlayableTrackIndex(actList, 0, 1);
  }
  plannedAutoNextIndex = chosen;
  plannedAutoNextSessionId = currentPlaybackSessionId;
  return chosen;
}

let lastStandbyPreloadToken = '';

function preloadNextTrackStream(nextIndex) {
  if (isCrossfading) return;
  const standby = getStandbyMusicDeck();
  if (!standby || standby === spotifyPreviewAudio) return;
  const actList = window.playingTracksList || currentTracksList;
  if (!actList || actList.length === 0) return;
  const realIdx = findNextPlayableTrackIndex(actList, nextIndex, 1);
  if (realIdx < 0 || realIdx >= actList.length) return;
  const nextTrack = actList[realIdx];
  if (!nextTrack) return;
  const nextKey = offlineTrackKey(nextTrack);
  const sessionSnap = currentPlaybackSessionId;
  const preloadToken = `${sessionSnap}:${nextKey}`;

  if (
    nextKey
    && standby.dataset.preloadedKey === nextKey
    && standby.src
    && (
      (!standby.error && (standby.readyState >= 2 || standby.networkState === 2))
      || standby.dataset.preloadSession === String(sessionSnap)
    )
  ) {
    return;
  }
  if (lastStandbyPreloadToken === preloadToken) return;
  lastStandbyPreloadToken = preloadToken;

  prewarmPlaylistOnServer(actList.slice(realIdx, realIdx + 4), 4);
  const stageInStandbyDeck = (srcUrl) => {
    if (!srcUrl || isCrossfading || sessionSnap !== currentPlaybackSessionId) return;
    const curStandby = getStandbyMusicDeck();
    if (!curStandby || curStandby === spotifyPreviewAudio) return;
    const resolvedSrc = resolveMediaUrl(srcUrl);
    if (
      curStandby.dataset.preloadedKey === nextKey
      && curStandby.src === resolvedSrc
      && !curStandby.error
      && (curStandby.readyState >= 1 || curStandby.networkState === 2)
    ) {
      return;
    }
    try {
      curStandby.pause();
      setDeckOutputLevel(curStandby, 0);
      curStandby.dataset.preloadedKey = nextKey || '';
      curStandby.dataset.preloadSession = String(sessionSnap);
      curStandby.src = resolvedSrc;
      curStandby.preload = 'auto';
      curStandby.load();
    } catch (e) {}
  };
  getOfflineTrackUrl(nextTrack).then((offline) => {
    if (sessionSnap !== currentPlaybackSessionId || isCrossfading) return;
    if (offline) {
      stageInStandbyDeck(offline);
      return;
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      if (lastStandbyPreloadToken === preloadToken) lastStandbyPreloadToken = '';
      return;
    }
    const resolved = resolveMediaUrl(
      nextTrack.fullStreamUrl || `/api/stream-audio?title=${encodeURIComponent(nextTrack.title)}&artist=${encodeURIComponent(nextTrack.artist || '')}`
    );
    nextTrack.fullStreamUrl = resolved;
    stageInStandbyDeck(resolved);
  }).catch(() => {
    if (lastStandbyPreloadToken === preloadToken) lastStandbyPreloadToken = '';
  });
}

// Manda o servidor resolver a lista inteira em lote, antes do usuário clicar.
// Uma chamada do yt-dlp para várias músicas corta quase metade do tempo.
const prewarmedTracks = new Set();
function prewarmPlaylistOnServer(tracks, maxItems = 12) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  const cap = Math.max(1, Math.min(16, Number(maxItems) || 12));
  const fresh = (tracks || [])
    .filter((t) => {
      if (!isPlayableMusicTrack(t) || t.isDownloaded) return false;
      const u = String(t.fullStreamUrl || '');
      if (u.startsWith('blob:') || u.includes('/api/stream-file') || u.includes('/api/downloaded-track-file')) return false;
      const offKey = offlineTrackKey(t);
      if (offKey && offlineUrlCache.has(offKey)) return false;
      return true;
    })
    .map((t) => ({ title: t.title, artist: t.artist || '' }))
    .filter((t) => {
      const key = `${t.title}|${t.artist}`.toLowerCase();
      if (prewarmedTracks.has(key)) return false;
      prewarmedTracks.add(key);
      return true;
    })
    .slice(0, cap);
  if (fresh.length === 0) return;

  try {
    fetch('/api/prewarm-playlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Client-Id': CLIENT_ID },
      body: JSON.stringify({ clientId: CLIENT_ID, tracks: fresh })
    }).catch(() => {});
  } catch (e) { /* pré-aquecimento é opcional; nunca deve travar a lista */ }
}

if (btnSpPlayPause && spotifyPreviewAudio) {
  btnSpPlayPause.addEventListener('click', () => {
    if (!spotifyPreviewAudio.src && currentTracksList.length > 0) {
      window.isUserIntentionallyPaused = false;
      playTrackAtIndex(currentTrackIndex);
      return;
    }
    if (spotifyPreviewAudio.paused) {
      window.isUserIntentionallyPaused = false;
      resumeMusicEqContext();
      spotifyPreviewAudio.play().catch(() => {});
      updateBottomPlayerState(true);
    } else {
      window.isUserIntentionallyPaused = true;
      stopStandbyDeckImmediately();
      spotifyPreviewAudio.pause();
      updateBottomPlayerState(false);
    }
  });

  function restoreFullMusicVolume() {
    if (isCrossfading || crossfadePending) return;
    if (spotifyPreviewAudio) {
      setDeckOutputLevel(spotifyPreviewAudio, 1.0);
    }
  }

  let lastBgPositionSync = 0;
  let stallRecoveryTimer = null;
  const clearStallRecovery = () => {
    if (stallRecoveryTimer) {
      clearTimeout(stallRecoveryTimer);
      stallRecoveryTimer = null;
    }
  };

  musicDecks.forEach((deck) => {
    // Sincronização dos metadados de áudio (Duração total)
    deck.addEventListener('loadedmetadata', () => {
      if (deck !== spotifyPreviewAudio) return;
      const dur = getEffectiveDuration();
      if (dur && dur > 0) {
        const durStr = formatTime(dur);
        if (spMiniDurTime) spMiniDurTime.textContent = durStr;
        if (spExpandedTimeDur) spExpandedTimeDur.textContent = durStr;
      }
    });

    // Atualização em tempo real + Crossfade Dual-Deck automático (inclusive com tela bloqueada!)
    deck.addEventListener('timeupdate', () => {
      if (deck !== spotifyPreviewAudio) return;
      clearStallRecovery();

      const cur = deck.currentTime || 0;
      // Usa a duração do metadado da faixa quando o stream não informa duração finita
      const realDur = getEffectiveDuration();
      const timeLeft = (realDur && isFinite(realDur) && realDur > 8) ? (realDur - cur) : Infinity;

      // Garante pré-buffer da próxima faixa exata (inclusive no Shuffle) quando faltar <= 60s
      if (timeLeft <= 60 && timeLeft > 0 && !isCrossfading && !crossfadePending && !isRepeat) {
        const plannedIdx = pickNextTrackIndexForAutoTransition(true);
        if (plannedIdx >= 0) preloadNextTrackStream(plannedIdx);
      }

      // Dispara transição suave (Crossfade Dual-Deck) nos últimos N segundos (com folga de 0.4s para compensar intervalo do timeupdate!)
      const cfSec = Math.max(0, Number(musicMasterState.crossfadeSec) || 0);
      if (cfSec > 0 && realDur > cfSec + 4 && timeLeft <= (cfSec + 0.4) && timeLeft > 0.35 && !isCrossfading && !crossfadePending && !isRepeat && !window.isUserIntentionallyPaused) {
        const nextIdx = pickNextTrackIndexForAutoTransition(true);
        if (nextIdx >= 0) {
          startMediaKeepAlive();
          playTrackAtIndex(nextIdx, false, {
            fromAutoCrossfade: true,
            fadeDurationSec: Math.min(cfSec, Math.max(1.2, timeLeft))
          });
          return;
        }
      }

      // Se a aba estiver oculta / minimizada, não toca no DOM, mas mantém o scrubber da notificação do celular sincronizado
      if (document.hidden || window.__papaIsHidden) {
        const now = Date.now();
        if (now - lastBgPositionSync >= 5000) {
          lastBgPositionSync = now;
          syncMediaSessionPosition();
        }
        return;
      }

      const dur = getEffectiveDuration();
      const curStr = formatTime(cur);

      if (spMiniCurTime) spMiniCurTime.textContent = curStr;
      if (spExpandedTimeCur) spExpandedTimeCur.textContent = curStr;
      if (spMiniBubbleBadge) spMiniBubbleBadge.textContent = curStr;

      if (dur && dur > 0) {
        const pct = Math.min(100, Math.max(0, (cur / dur) * 100));
        if (spPlayerProgressBar) spPlayerProgressBar.style.width = `${pct}%`;
        if (spBottomPlayer) spBottomPlayer.style.setProperty('--sp-progress-pct', `${pct.toFixed(1)}%`);
        if (spExpandedFill) spExpandedFill.style.width = `${pct}%`;
        if (spExpandedThumb) spExpandedThumb.style.left = `${pct}%`;

        const durStr = formatTime(dur);
        if (spMiniDurTime) spMiniDurTime.textContent = durStr;
        if (spExpandedTimeDur) spExpandedTimeDur.textContent = durStr;

        syncDjPictureInPicture(curStr + ' / ' + durStr);
      }
    });

    // Transição ao término da música (fallback caso crossfade esteja em 0s ou repeat ligado)
    deck.addEventListener('ended', () => {
      if (deck !== spotifyPreviewAudio) {
        setDeckOutputLevel(deck, 0);
        return;
      }
      stopStandbyDeckImmediately();
      if (isRepeat) {
        deck.currentTime = 0;
        deck.play().catch(() => {});
      } else {
        startMediaKeepAlive();
        playNextTrack();
      }
    });

    deck.addEventListener('playing', () => {
      if (deck !== spotifyPreviewAudio) return;
      clearStallRecovery();
      consecutiveTrackErrorCount = 0;
      stopMediaKeepAlive();
      resumeMusicEqContext();
      restoreFullMusicVolume();
      setMusicLoading(false);
      updateBottomPlayerState(true);
    });

    deck.addEventListener('stalled', () => {
      if (deck !== spotifyPreviewAudio) return;
      clearStallRecovery();
      if (window.isUserIntentionallyPaused) return;
      const stalledSession = currentPlaybackSessionId;
      const stalledPos = deck.currentTime || 0;
      const src = String(deck.src || '');
      if (src.startsWith('blob:')) return;
      stallRecoveryTimer = setTimeout(() => {
        stallRecoveryTimer = null;
        if (deck !== spotifyPreviewAudio || stalledSession !== currentPlaybackSessionId || window.isUserIntentionallyPaused) return;
        if (Math.abs((deck.currentTime || 0) - stalledPos) > 0.5 && !deck.paused) return;
        const actList = window.playingTracksList || currentTracksList || [];
        const track = actList[currentTrackIndex];
        if (!track) return;
        console.warn('[DJ AUDIO] Stream estagnou no meio da faixa; reconectando fluxo contínuo em', stalledPos);
        startMediaKeepAlive();
        deck.src = buildFreshTrackStreamUrl(track, true);
        const restoreSeek = () => {
          if (stalledSession !== currentPlaybackSessionId) return;
          if (stalledPos > 1) {
            try { deck.currentTime = stalledPos; } catch (e) {}
          }
          deck.play().catch(() => {});
        };
        deck.addEventListener('loadedmetadata', restoreSeek, { once: true });
        deck.play().catch(() => {});
      }, 16000);
    });

    deck.addEventListener('error', (e) => {
      if (deck !== spotifyPreviewAudio) return;
      console.warn('Alerta no elemento de áudio:', e);
      clearStallRecovery();
      if (window.isUserIntentionallyPaused) {
        stopMediaKeepAlive();
        setMusicLoading(false);
        return;
      }
      const actList = window.playingTracksList || currentTracksList || [];
      const track = actList[currentTrackIndex];
      const src = String(deck.src || '');
      const isOnline = typeof navigator === 'undefined' || navigator.onLine;
      const failedSession = currentPlaybackSessionId;

      if (isOnline && !src.startsWith('blob:') && track && deck._retriedForSession !== failedSession) {
        deck._retriedForSession = failedSession;
        startMediaKeepAlive();
        setTimeout(() => {
          if (deck !== spotifyPreviewAudio || failedSession !== currentPlaybackSessionId || window.isUserIntentionallyPaused) return;
          deck.src = buildFreshTrackStreamUrl(track, true);
          deck.currentTime = 0;
          deck.play().catch(() => {});
        }, 500);
        return;
      }

      consecutiveTrackErrorCount += 1;
      const maxSkips = Math.max(3, Math.min(8, actList.length || 3));
      if (actList.length > 1 && consecutiveTrackErrorCount <= maxSkips) {
        console.warn('[DJ AUDIO] Pulando faixa indisponível para manter reprodução direta:', track && track.title);
        startMediaKeepAlive();
        setTimeout(() => {
          if (failedSession !== currentPlaybackSessionId || window.isUserIntentionallyPaused) return;
          playNextTrack();
        }, 450);
        return;
      }

      stopMediaKeepAlive();
      setMusicLoading(false);
    });
  });
}

// Interação com a barra de progresso (Clique, Arrasto/Seek e Tooltip de Tempo)
if (spPlayerProgressContainer && spotifyPreviewAudio) {
  let isSeekingProgress = false;

  const seekToClientX = (clientX) => {
    const rect = spPlayerProgressContainer.getBoundingClientRect();
    const clickX = Math.max(0, Math.min(clientX - rect.left, rect.width));
    const dur = getEffectiveDuration();
    if (dur && rect.width > 0) {
      const targetTime = (clickX / rect.width) * dur;
      stopStandbyDeckImmediately();
      spotifyPreviewAudio.currentTime = targetTime;

      const pct = (targetTime / dur) * 100;
      if (spPlayerProgressBar) spPlayerProgressBar.style.width = `${pct}%`;
      if (spBottomPlayer) spBottomPlayer.style.setProperty('--sp-progress-pct', `${pct.toFixed(1)}%`);
      if (spMiniCurTime) spMiniCurTime.textContent = formatTime(targetTime);
      if (spMiniBubbleBadge) spMiniBubbleBadge.textContent = formatTime(targetTime);
    }
  };

  const updateProgressTooltip = (clientX) => {
    if (!spPlayerProgressTooltip) return;
    const rect = spPlayerProgressContainer.getBoundingClientRect();
    const hoverX = Math.max(0, Math.min(clientX - rect.left, rect.width));
    const dur = getEffectiveDuration();
    if (dur && rect.width > 0) {
      const hoverTime = (hoverX / rect.width) * dur;
      spPlayerProgressTooltip.style.display = 'block';
      spPlayerProgressTooltip.style.left = `${hoverX}px`;
      spPlayerProgressTooltip.textContent = formatTime(hoverTime);
    }
  };

  spPlayerProgressContainer.addEventListener('mousedown', (e) => {
    isSeekingProgress = true;
    seekToClientX(e.clientX);
    updateProgressTooltip(e.clientX);
  });

  spPlayerProgressContainer.addEventListener('mousemove', (e) => {
    updateProgressTooltip(e.clientX);
  });

  window.addEventListener('mousemove', (e) => {
    if (isSeekingProgress) {
      seekToClientX(e.clientX);
      updateProgressTooltip(e.clientX);
    }
  });

  window.addEventListener('mouseup', () => {
    if (isSeekingProgress) {
      isSeekingProgress = false;
      if (spPlayerProgressTooltip) spPlayerProgressTooltip.style.display = 'none';
    }
  });

  spPlayerProgressContainer.addEventListener('mouseleave', () => {
    if (!isSeekingProgress && spPlayerProgressTooltip) {
      spPlayerProgressTooltip.style.display = 'none';
    }
  });

  // Suporte a toque para celulares e tablets
  spPlayerProgressContainer.addEventListener('touchstart', (e) => {
    if (e.touches && e.touches[0]) {
      isSeekingProgress = true;
      seekToClientX(e.touches[0].clientX);
    }
  }, { passive: true });

  spPlayerProgressContainer.addEventListener('touchmove', (e) => {
    if (e.touches && e.touches[0]) {
      seekToClientX(e.touches[0].clientX);
    }
  }, { passive: true });

  spPlayerProgressContainer.addEventListener('touchend', () => {
    isSeekingProgress = false;
  });
}

let isFetchingMoreRecommendations = false;

// Adiciona novas faixas ao final da lista existente sem interromper a reprodução atual
function appendNewTracksToList(newTracks) {
  if (!newTracks || newTracks.length === 0) return;
  const playableTracks = newTracks.filter(isPlayableMusicTrack);
  if (playableTracks.length === 0) return;

  if (Array.isArray(window.playingTracksList) && window.playingTracksList !== currentTracksList) {
    const playingExisting = new Set(
      window.playingTracksList.map((t) => `${(t && t.title || '').toLowerCase().trim()}|${(t && t.artist || '').toLowerCase().trim()}`)
    );
    const toAppendPlaying = playableTracks.filter((t) => {
      const k = `${(t.title || '').toLowerCase().trim()}|${(t.artist || '').toLowerCase().trim()}`;
      if (playingExisting.has(k)) return false;
      playingExisting.add(k);
      return true;
    });
    if (toAppendPlaying.length > 0) {
      window.playingTracksList = window.playingTracksList.concat(toAppendPlaying);
    }
  }

  prewarmPlaylistOnServer(playableTracks.slice(0, 4), 4);

  if (!spTrackList) return;
  const startIndex = currentTracksList.length;
  currentTracksList = currentTracksList.concat(playableTracks);
  refreshSelectedPlaylistCountBadge();

  newTracks = playableTracks;
  newTracks.forEach((track, offset) => {
    const idx = startIndex + offset;
    const row = document.createElement('div');
    row.className = 'sp-track-row';
    row.setAttribute('data-id', track.id);
    const titleText = track.title || 'Sem título';
    const isAlreadyInTarget = targetPlaylistTitlesSet.has(titleText.trim().toLowerCase());

    row.innerHTML = `
      <img class="sp-track-thumb" loading="lazy" decoding="async" src="${track.cover || 'papaleguas_logo.png'}" onerror="if(!this.dataset.retried){this.dataset.retried='1';this.src='papaleguas_logo.png';}" alt="" />
      <div class="sp-track-meta">
        <span class="sp-track-name" title="${titleText}">${titleText}</span>
        <span class="sp-track-artist" title="${[track.artist, track.album].filter(Boolean).join(' • ')}">${[track.artist, track.album].filter(Boolean).join(' • ')}</span>
        ${track.aiReason ? `<span class="sp-track-ai-reason" title="${track.aiReason}">✨ ${track.aiReason}</span>` : ''}
      </div>
      <div class="sp-track-actions">
        <button class="sp-quick-add-btn${isAlreadyInTarget ? ' is-added' : ''}" type="button" title="${isAlreadyInTarget ? '✓ Já na playlist' : 'Adicionar à playlist favorita'}">
          ${isAlreadyInTarget
            ? '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#1ed760" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>'
            : '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>'
          }
        </button>
      </div>
    `;

    const quickAddBtn = row.querySelector('.sp-quick-add-btn');
    if (quickAddBtn) {
      quickAddBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        handleQuickAddTrackToPlaylist(track, quickAddBtn);
      });
    }

    row.addEventListener('click', () => {
      playTrackAtIndex(idx);
    });

    spTrackList.appendChild(row);
  });
}

// Busca mais recomendações com a IA excluindo as que já foram tocadas/listadas
async function fetchMoreAiRecommendations(seedQuery) {
  if (isFetchingMoreRecommendations) return [];
  isFetchingMoreRecommendations = true;

  const actList = window.playingTracksList || currentTracksList || [];
  const lastPlayed = actList[currentTrackIndex] || actList[actList.length - 1] || null;
  const fallbackSeed = lastPlayed && lastPlayed.artist ? lastPlayed.artist : getDefaultCountryMusicQuery();
  const rawSeed = String(seedQuery || (spotifySearchInput ? spotifySearchInput.value.trim() : '') || window.playingPlaylistName || fallbackSeed).trim();
  const q = (!rawSeed || /^sua busca$/i.test(rawSeed)) ? fallbackSeed : rawSeed;
  const cat = getActiveCategory();
  const excludeTitles = getSessionExcludeTitles();

  if (spAiBannerStatus) spAiBannerStatus.textContent = 'Buscando novas faixas inéditas...';

  try {
    const res = await window.torBrowserAPI.getAiMusicRecommendations(q, cat === 'playlist' ? 'all' : cat, excludeTitles);
    if (res && res.success && res.results && res.results.length > 0) {
      registerSessionTracks(res.results);
      appendNewTracksToList(res.results);
      if (spAiBannerStatus) spAiBannerStatus.textContent = '✨ Novas Músicas Adicionadas';
      return res.results;
    }
  } catch (err) {
    console.warn('Erro ao expandir recomendações:', err);
  } finally {
    isFetchingMoreRecommendations = false;
  }
  return [];
}

let isCurrentListFromDj = false;
let djPlaylistCap = 0;

// Carrega o próximo lote de músicas para o gênero/busca atual ao rolar a página (Rolagem Infinita)
async function loadMoreGenreTracks() {
  if (isInfiniteLoading || !hasInfiniteMore) return;

  // Playlist aberta (online, salva ou do DJ) mantém exatamente suas faixas — rolagem não acrescenta músicas de busca.
  if (isCurrentListFromDj || isCurrentPlaylistFavorite || selectedPlaylistName) {
    hasInfiniteMore = false;
    if (spInfiniteLoader) spInfiniteLoader.style.display = 'none';
    return;
  }

  // Identifica a consulta ou gênero musical ativo
  let effectiveQuery = currentInfiniteQuery && currentInfiniteQuery.trim() ? currentInfiniteQuery.trim() : '';
  if (!effectiveQuery) {
    const activeGenreBtn = document.querySelector('.sp-genre-btn.active');
    if (activeGenreBtn) {
      effectiveQuery = activeGenreBtn.getAttribute('data-query') || activeGenreBtn.getAttribute('data-genre') || getDefaultCountryMusicQuery();
    } else {
      effectiveQuery = getDefaultCountryMusicQuery();
    }
    currentInfiniteQuery = effectiveQuery;
  }

  isInfiniteLoading = true;
  if (spInfiniteLoader) spInfiniteLoader.style.display = 'flex';
  if (spInfiniteText) spInfiniteText.textContent = 'Carregando mais faixas...';

  try {
    const limit = 30;
    const cat = getActiveCategory();
    let searchParam = effectiveQuery;
    if (cat && cat !== 'all') {
      if (cat === 'artist') searchParam += ' dj';
      else if (cat === 'album') searchParam += ' album';
    }

    const res = await window.torBrowserAPI.searchMusic(searchParam, limit, currentInfiniteOffset);
    let addedCount = 0;
    if (res && res.success && res.results && res.results.length > 0) {
      const existingIds = new Set(currentTracksList.map(t => String(t.id)));
      const newUniqueTracks = res.results.filter(t => !existingIds.has(String(t.id)));
      currentInfiniteOffset += res.results.length;
      if (newUniqueTracks.length > 0) {
        appendNewTracksToList(newUniqueTracks);
        addedCount = newUniqueTracks.length;
      }
    }
    if (addedCount === 0) {
      // Rolagem verdadeiramente infinita: quando o catálogo principal esgota o offset,
      // expande com recomendações inéditas da IA relacionadas ao estilo atual!
      const aiMore = await fetchMoreAiRecommendations(effectiveQuery);
      if (aiMore && aiMore.length > 0) {
        hasInfiniteMore = true;
      } else {
        currentInfiniteOffset = 0;
        hasInfiniteMore = true;
      }
    }
  } catch (err) {
    console.warn('Erro na rolagem infinita por gênero:', err);
  } finally {
    isInfiniteLoading = false;
    if (hasInfiniteMore && spInfiniteLoader) {
      spInfiniteLoader.style.display = 'none';
    }
  }
}

// Configura o ouvinte de rolagem infinita no container de músicas
function setupInfiniteScroll() {
  const container = spScrollBody || document.getElementById('sp-scroll-body');
  if (!container) return;

  container.addEventListener('scroll', () => {
    // Dispara quando estiver a 350px de atingir o final da rolagem
    const scrollBottom = container.scrollHeight - (container.scrollTop + container.clientHeight);
    if (scrollBottom < 350 && !isInfiniteLoading && hasInfiniteMore) {
      loadMoreGenreTracks();
    }
  }, { passive: true });
}

async function playNextTrack() {
  let actList = window.playingTracksList || currentTracksList;
  if (!actList || actList.length === 0) return;
  if (isShuffle) {
    if (typeof pickNextTrackIndexForAutoTransition === 'function') {
      const plannedIdx = pickNextTrackIndexForAutoTransition(true);
      if (plannedIdx >= 0 && plannedIdx < actList.length) {
        playTrackAtIndex(plannedIdx, false);
        return;
      }
    }
    const playableIndices = [];
    for (let i = 0; i < actList.length; i++) {
      if (isPlayableMusicTrack(actList[i]) && (actList.length <= 1 || i !== currentTrackIndex)) {
        playableIndices.push(i);
      }
    }
    if (playableIndices.length > 0) {
      const randIndex = playableIndices[Math.floor(Math.random() * playableIndices.length)];
      playTrackAtIndex(randIndex, false);
      return;
    }
  }
  let nextIdx = currentTrackIndex + 1;
  while (nextIdx < actList.length && !isPlayableMusicTrack(actList[nextIdx])) {
    nextIdx++;
  }
  if (nextIdx >= actList.length) {
    if (isRepeat || isCurrentPlaylistFavorite) {
      const firstIdx = findNextPlayableTrackIndex(actList, 0, 1);
      if (firstIdx >= 0) playTrackAtIndex(firstIdx, false);
      return;
    }
    const prevLen = actList.length;
    const preFetchSession = currentPlaybackSessionId;
    const moreTracks = await fetchMoreAiRecommendations(window.playingPlaylistName || currentInfiniteQuery);
    if (preFetchSession !== currentPlaybackSessionId || window.isUserIntentionallyPaused) return;
    actList = window.playingTracksList || currentTracksList;
    if (moreTracks && moreTracks.length > 0 && actList && actList.length > prevLen) {
      const resumedIdx = findNextPlayableTrackIndex(actList, prevLen, 1);
      playTrackAtIndex(resumedIdx >= 0 ? resumedIdx : 0, false);
    } else {
      const firstIdx = findNextPlayableTrackIndex(actList, 0, 1);
      if (firstIdx >= 0) playTrackAtIndex(firstIdx, false);
    }
    return;
  }
  playTrackAtIndex(nextIdx, false);
}

function playPrevTrack() {
  if (spotifyPreviewAudio && spotifyPreviewAudio.currentTime > 3) {
    spotifyPreviewAudio.currentTime = 0;
    syncMediaSessionPosition(true);
    syncDjPictureInPicture();
    return;
  }
  const actList = window.playingTracksList || currentTracksList;
  if (!actList || actList.length === 0) return;
  const startPrev = currentTrackIndex <= 0 ? (actList.length - 1) : (currentTrackIndex - 1);
  const prevIdx = findNextPlayableTrackIndex(actList, startPrev, -1);
  if (prevIdx >= 0) playTrackAtIndex(prevIdx, false);
}

function playPreviousTrack() {
  playPrevTrack();
}

if (btnSpNext) btnSpNext.addEventListener('click', playNextTrack);
if (btnSpPrev) btnSpPrev.addEventListener('click', playPrevTrack);

function openMusicCastHub() {
  const actList = window.playingTracksList || currentTracksList;
  const track = (actList && actList[currentTrackIndex]) || null;
  const query = track ? `${track.title || ''} ${track.artist || ''}`.trim() : 'Papaléguas Music';
  if (window.PapaleguasCastHub && typeof window.PapaleguasCastHub.open === 'function') {
    window.PapaleguasCastHub.open({
      getMedia: () => ({
        videoId: '',
        title: query,
        url: query,
        streamUrl: (spotifyPreviewAudio && spotifyPreviewAudio.src) || ''
      })
    });
    return;
  }
  try {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'open-cast-hub', title: query }, '*');
    }
  } catch (e) { swallowed(e, 'musica:openMusicCastHub@2318'); }
}

['btn-sp-cast', 'btn-sp-chip-cast', 'btn-sp-expanded-cast'].forEach((id) => {
  const el = document.getElementById(id);
  if (el) el.addEventListener('click', (e) => { e.stopPropagation(); openMusicCastHub(); });
});

// Picture-in-Picture do player: janela flutuante com capa e controles interativos de troca de música.
// No Chromium abre a janela de documento; nos outros navegadores, desenha a capa e controles num vídeo com MediaStream.
const btnSpPip = document.getElementById('btn-sp-pip');
const btnSpExpandedPip = document.getElementById('btn-sp-expanded-pip');
let djPipCanvas = null;
let djPipVideo = null;
let djPipCoverImg = null;
let djPipCoverSrc = '';
let djPipSyncing = false;
let djPipLastDraw = 0;
let djPipLoopTimer = null;

function setDjPipButton(on) {
  if (btnSpPip) btnSpPip.classList.toggle('active', !!on);
  if (btnSpExpandedPip) btnSpExpandedPip.classList.toggle('active', !!on);
}

function djPipTrack() {
  const actList = window.playingTracksList || currentTracksList;
  return (actList && actList[currentTrackIndex]) || null;
}

function djPipNextTrack() {
  const actList = window.playingTracksList || currentTracksList;
  if (!actList || actList.length === 0) return null;
  if (isShuffle) return null;
  const nextIdx = currentTrackIndex + 1;
  if (nextIdx >= actList.length) {
    return isRepeat ? actList[0] : null;
  }
  return actList[nextIdx] || null;
}

function djPipTimeLabel(explicit) {
  if (explicit) return explicit;
  const dur = getEffectiveDuration();
  const cur = spotifyPreviewAudio ? (spotifyPreviewAudio.currentTime || 0) : 0;
  return formatTime(cur) + (dur > 0 ? (' / ' + formatTime(dur)) : '');
}

function fillDjPipDocument(pipWin, timeLabel) {
  if (!pipWin || pipWin.closed) return;
  const doc = pipWin.document;
  if (!doc) return;
  const track = djPipTrack();
  const nextTrack = djPipNextTrack();
  const titleEl = doc.getElementById('pip-title');
  const artistEl = doc.getElementById('pip-artist');
  const timeEl = doc.getElementById('pip-time');
  const coverEl = doc.getElementById('pip-cover');
  const playEl = doc.getElementById('pip-play');
  const nextEl = doc.getElementById('pip-next-title');
  const progBar = doc.getElementById('pip-progress-bar');

  if (titleEl) titleEl.textContent = (track && track.title) || '--';
  if (artistEl) artistEl.textContent = (track && track.artist) || 'Escolha uma música';
  if (timeEl) timeEl.textContent = timeLabel || djPipTimeLabel();
  if (nextEl) {
    nextEl.textContent = (nextTrack && nextTrack.title) ? ('A seguir: ' + nextTrack.title) : '';
  }
  if (coverEl) {
    const src = (track && track.cover) || (spMiniThumb && spMiniThumb.src) || 'papaleguas_logo.png';
    if (src && coverEl.src !== src) {
      try { coverEl.src = new URL(src, location.href).href; } catch (e) { coverEl.src = src; }
    }
  }
  if (playEl) {
    const playing = spotifyPreviewAudio && spotifyPreviewAudio.src && !spotifyPreviewAudio.paused;
    playEl.textContent = playing ? '❚❚' : '▶';
  }
  if (progBar) {
    const dur = getEffectiveDuration();
    const cur = spotifyPreviewAudio ? (spotifyPreviewAudio.currentTime || 0) : 0;
    if (dur > 0) {
      const pct = Math.min(100, Math.max(0, (cur / dur) * 100));
      progBar.style.width = pct.toFixed(1) + '%';
    } else {
      progBar.style.width = '0%';
    }
  }
}

function openDjPipDocument(pipWin) {
  const doc = pipWin.document;
  doc.documentElement.lang = 'pt-BR';
  doc.head.innerHTML = '<meta charset="utf-8"><title>Player</title><style>'
    + 'html,body{margin:0;height:100%;background:#070b14;color:#f8fafc;font-family:Outfit,system-ui,sans-serif;-webkit-user-select:none;user-select:none;}'
    + 'body{display:flex;align-items:center;gap:14px;padding:12px 16px;box-sizing:border-box;overflow:hidden;}'
    + 'img{width:92px;height:92px;border-radius:12px;object-fit:cover;background:#111827;flex-shrink:0;box-shadow:0 6px 18px rgba(0,0,0,.6);}'
    + '.meta{min-width:0;flex:1;overflow:hidden;display:flex;flex-direction:column;justify-content:center;}'
    + '.title{font-size:15px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#fff;}'
    + '.artist{margin-top:2px;font-size:12px;color:#94a3b8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}'
    + '.time-row{display:flex;align-items:center;justify-content:space-between;margin-top:4px;font-size:11px;color:#1ed760;font-family:monospace;font-weight:600;}'
    + '.progress-wrap{width:100%;height:5px;background:rgba(255,255,255,0.1);border-radius:3px;margin-top:5px;cursor:pointer;position:relative;overflow:hidden;}'
    + '.progress-bar{height:100%;background:#1ed760;border-radius:3px;width:0%;transition:width 0.15s linear;}'
    + '.progress-wrap:hover{height:7px;}'
    + '.ctrls{display:flex;align-items:center;gap:10px;margin-top:8px;}'
    + 'button{width:36px;height:36px;border:none;border-radius:50%;background:rgba(255,255,255,.08);color:#e2e8f0;cursor:pointer;font-size:15px;display:flex;align-items:center;justify-content:center;transition:all 0.15s;}'
    + 'button:hover{background:rgba(255,255,255,.2);transform:scale(1.06);}'
    + 'button:active{transform:scale(0.92);}'
    + '#pip-play{width:40px;height:40px;background:#1ed760;color:#04140c;font-weight:700;font-size:17px;box-shadow:0 3px 10px rgba(30,215,96,0.3);}'
    + '#pip-play:hover{background:#22e366;}'
    + '.next-info{margin-top:4px;font-size:10px;color:#64748b;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}'
    + '</style>';
  doc.body.innerHTML = '<img id="pip-cover" alt="Capa" src="papaleguas_logo.png">'
    + '<div class="meta">'
    + '<div class="title" id="pip-title">--</div>'
    + '<div class="artist" id="pip-artist">Escolha uma música</div>'
    + '<div class="time-row"><span id="pip-time">0:00</span></div>'
    + '<div class="progress-wrap" id="pip-progress-wrap" title="Clique para avançar/retroceder"><div class="progress-bar" id="pip-progress-bar"></div></div>'
    + '<div class="ctrls">'
    + '<button id="pip-prev" type="button" title="Música Anterior (⏮ ou P / Seta Esquerda)">⏮</button>'
    + '<button id="pip-play" type="button" title="Reproduzir / Pausar (Espaço)">▶</button>'
    + '<button id="pip-next" type="button" title="Próxima Música (⏭ ou N / Seta Direita)">⏭</button>'
    + '</div>'
    + '<div class="next-info" id="pip-next-title"></div>'
    + '</div>';

  const click = (id, fn) => {
    const el = doc.getElementById(id);
    if (el && typeof fn === 'function') el.addEventListener('click', fn);
  };
  click('pip-prev', (e) => {
    e.stopPropagation();
    playPrevTrack();
  });
  click('pip-play', (e) => {
    e.stopPropagation();
    if (btnSpPlayPause) btnSpPlayPause.click();
  });
  click('pip-next', (e) => {
    e.stopPropagation();
    playNextTrack();
  });

  const progWrap = doc.getElementById('pip-progress-wrap');
  if (progWrap) {
    progWrap.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const rect = progWrap.getBoundingClientRect();
      const clickX = ev.clientX - rect.left;
      const ratio = Math.max(0, Math.min(1, clickX / rect.width));
      const dur = getEffectiveDuration();
      if (dur > 0 && spotifyPreviewAudio) {
        spotifyPreviewAudio.currentTime = dur * ratio;
        syncMediaSessionPosition(true);
      }
    });
  }

  // Atalhos de teclado quando a janela PiP flutuante estiver em foco
  pipWin.addEventListener('keydown', (e) => {
    if (e.key === ' ' || e.code === 'Space') {
      e.preventDefault();
      if (btnSpPlayPause) btnSpPlayPause.click();
    } else if (e.key === 'ArrowRight' || e.key === 'n' || e.key === 'N') {
      e.preventDefault();
      playNextTrack();
    } else if (e.key === 'ArrowLeft' || e.key === 'p' || e.key === 'P') {
      e.preventDefault();
      playPrevTrack();
    }
  });

  fillDjPipDocument(pipWin);
  pipWin.addEventListener('pagehide', () => setDjPipButton(false));
}

function drawCoverPlaceholder(ctx, x, y, size) {
  ctx.save();
  const grad = ctx.createLinearGradient(x, y, x + size, y + size);
  grad.addColorStop(0, '#1e293b');
  grad.addColorStop(1, '#0f172a');
  ctx.fillStyle = grad;
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, size, size, 16);
  else ctx.rect(x, y, size, size);
  ctx.fill();
  ctx.fillStyle = '#1ed760';
  ctx.font = '700 56px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('🎵', x + size / 2, y + size / 2);
  ctx.restore();
}

function drawDjPipCanvas() {
  if (!djPipCanvas) return;
  const ctx = djPipCanvas.getContext('2d');
  const w = djPipCanvas.width;
  const h = djPipCanvas.height;

  // Fundo moderno com gradiente sutil
  const bgGrad = ctx.createLinearGradient(0, 0, w, h);
  bgGrad.addColorStop(0, '#070b14');
  bgGrad.addColorStop(1, '#0f172a');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, w, h);

  const track = djPipTrack();
  const nextTrack = djPipNextTrack();
  const isPlaying = spotifyPreviewAudio && spotifyPreviewAudio.src && !spotifyPreviewAudio.paused;

  // Capa do álbum
  const size = 168;
  const x = 28;
  const y = 36;
  let drewImg = false;
  if (djPipCoverImg && djPipCoverImg.complete && djPipCoverImg.naturalWidth) {
    try {
      ctx.save();
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x, y, size, size, 16);
      else ctx.rect(x, y, size, size);
      ctx.clip();
      ctx.drawImage(djPipCoverImg, x, y, size, size);
      ctx.restore();
      drewImg = true;
    } catch (e) {
      drewImg = false;
    }
  }
  if (!drewImg) {
    drawCoverPlaceholder(ctx, x, y, size);
  }

  // Título e Artista
  const textX = 224;
  ctx.fillStyle = '#f8fafc';
  ctx.font = '700 26px sans-serif';
  const title = (track && track.title) || '--';
  ctx.fillText(title.slice(0, 26), textX, 70);

  ctx.fillStyle = '#94a3b8';
  ctx.font = '18px sans-serif';
  const artist = ((track && track.artist) || 'Selecione uma faixa').slice(0, 32);
  ctx.fillText(artist, textX, 104);

  // Tempo decorrido / total
  ctx.fillStyle = '#1ed760';
  ctx.font = '700 16px monospace';
  ctx.fillText(djPipTimeLabel(), textX, 134);

  // Barra de progresso visual no PiP
  const dur = getEffectiveDuration();
  const cur = spotifyPreviewAudio ? (spotifyPreviewAudio.currentTime || 0) : 0;
  const barW = 386;
  const barY = 152;

  ctx.fillStyle = '#1e293b';
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(textX, barY, barW, 6, 3);
  else ctx.rect(textX, barY, barW, 6);
  ctx.fill();

  if (dur > 0) {
    const p = Math.min(1, Math.max(0, cur / dur));
    ctx.fillStyle = '#1ed760';
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(textX, barY, Math.max(10, barW * p), 6, 3);
    else ctx.rect(textX, barY, Math.max(0, barW * p), 6);
    ctx.fill();
  }

  // Botões e Badges Visuais de Controle no PiP
  // [ ⏮ Anterior ]   [ ❚❚ Pausar / ▶ Tocar ]   [ Próxima ⏭ ]
  const drawButtonPill = (bx, by, bw, bh, text, icon, isMain) => {
    ctx.save();
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(bx, by, bw, bh, bh / 2);
    else ctx.rect(bx, by, bw, bh);
    ctx.fillStyle = isMain ? '#1ed760' : 'rgba(255, 255, 255, 0.08)';
    ctx.fill();
    ctx.strokeStyle = isMain ? '#1ed760' : 'rgba(255, 255, 255, 0.15)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = isMain ? '#04140c' : '#f1f5f9';
    ctx.font = isMain ? '700 15px sans-serif' : '600 14px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText((icon ? icon + ' ' : '') + text, bx + bw / 2, by + bh / 2);
    ctx.restore();
  };

  const btnY = 178;
  drawButtonPill(textX, btnY, 115, 36, 'Anterior', '⏮', false);
  drawButtonPill(textX + 125, btnY, 125, 36, isPlaying ? 'Pausar' : 'Tocar', isPlaying ? '❚❚' : '▶', true);
  drawButtonPill(textX + 260, btnY, 115, 36, 'Próxima', '⏭', false);

  // A seguir: Próxima música
  ctx.save();
  ctx.fillStyle = '#64748b';
  ctx.font = '500 14px sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  if (nextTrack && nextTrack.title) {
    const nextLabel = '⏭ A seguir: ' + nextTrack.title.slice(0, 32) + (nextTrack.artist ? ' • ' + nextTrack.artist.slice(0, 18) : '');
    ctx.fillText(nextLabel, textX, 238);
  } else if (isShuffle) {
    ctx.fillText('🔀 Modo Aleatório ativado', textX, 238);
  } else {
    ctx.fillText('Player Ativo', textX, 238);
  }
  ctx.restore();

  // Rodapé decorativo
  ctx.save();
  ctx.fillStyle = '#334155';
  ctx.font = '500 12px sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('⏮ Anterior | ❚❚ Pausar | ⏭ Próxima', 28, 336);
  ctx.restore();
}

function ensureDjPipCanvas() {
  try { bindMediaSessionHandlers(); } catch (e) { swallowed(e, 'musica:ensureDjPipCanvas@2662'); }

  if (!djPipCanvas) {
    djPipCanvas = document.createElement('canvas');
    djPipCanvas.width = 640;
    djPipCanvas.height = 360;
    drawDjPipCanvas();
  }
  if (!djPipVideo) {
    djPipVideo = document.createElement('video');
    djPipVideo.muted = true;
    djPipVideo.playsInline = true;
    djPipVideo.setAttribute('playsinline', 'true');
    djPipVideo.setAttribute('webkit-playsinline', 'true');
    djPipVideo.setAttribute('disableRemotePlayback', 'false');
    djPipVideo.width = 320;
    djPipVideo.height = 180;
    djPipVideo.style.cssText = 'position:fixed;width:320px;height:180px;opacity:0.0001;pointer-events:none;bottom:0;right:0;z-index:-10;';
    document.body.appendChild(djPipVideo);

    const stream = (djPipCanvas.captureStream && djPipCanvas.captureStream(15)) ||
                   (djPipCanvas.mozCaptureStream && djPipCanvas.mozCaptureStream(15)) ||
                   null;
    if (stream) {
      // Adiciona uma trilha de áudio silenciosa para que o Chromium habilite os botões nativos ⏮ e ⏭ no overlay de PiP
      try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (AudioCtx) {
          if (!window._djPipAudioCtx) {
            window._djPipAudioCtx = new AudioCtx();
          }
          if (window._djPipAudioCtx.state === 'suspended') {
            window._djPipAudioCtx.resume().catch(() => {});
          }
          const dest = window._djPipAudioCtx.createMediaStreamDestination();
          const audioTrack = dest && dest.stream && dest.stream.getAudioTracks()[0];
          if (audioTrack && typeof stream.addTrack === 'function') {
            stream.addTrack(audioTrack);
          }
        }
      } catch (e) { swallowed(e, 'musica:ensureDjPipCanvas@2702'); }

      djPipVideo.srcObject = stream;
      const playPromise = djPipVideo.play();
      if (playPromise && typeof playPromise.catch === 'function') playPromise.catch(() => {});
    }

    djPipVideo.addEventListener('enterpictureinpicture', () => {
      setDjPipButton(true);
      try { bindMediaSessionHandlers(); } catch (e) { swallowed(e, 'musica:ensureDjPipCanvas@2711'); }
      if (djPipLoopTimer) clearInterval(djPipLoopTimer);
      djPipLoopTimer = setInterval(() => {
        if (document.pictureInPictureElement === djPipVideo) drawDjPipCanvas();
        else clearInterval(djPipLoopTimer);
      }, 500);
    });
    djPipVideo.addEventListener('leavepictureinpicture', () => {
      setDjPipButton(false);
      if (djPipLoopTimer) clearInterval(djPipLoopTimer);
    });
    djPipVideo.addEventListener('pause', () => {
      if (djPipSyncing || document.pictureInPictureElement !== djPipVideo) return;
      if (spotifyPreviewAudio && !spotifyPreviewAudio.paused) {
        window.isUserIntentionallyPaused = true;
        spotifyPreviewAudio.pause();
        updateBottomPlayerState(false);
      }
    });
    djPipVideo.addEventListener('play', () => {
      if (djPipSyncing || document.pictureInPictureElement !== djPipVideo) return;
      if (spotifyPreviewAudio && spotifyPreviewAudio.paused && spotifyPreviewAudio.src) {
        spotifyPreviewAudio.play().catch(() => {});
        updateBottomPlayerState(true);
      }
    });
  }
  const track = djPipTrack();
  const src = (track && track.cover) || '';
  if (src && src !== djPipCoverSrc) {
    djPipCoverSrc = src;
    djPipCoverImg = new Image();
    djPipCoverImg.crossOrigin = 'anonymous';
    djPipCoverImg.onload = () => drawDjPipCanvas();
    djPipCoverImg.onerror = () => drawDjPipCanvas();
    try { djPipCoverImg.src = new URL(src, location.href).href; } catch (e) { djPipCoverImg.src = src; }
  }
  drawDjPipCanvas();
}

function syncDjPictureInPicture(timeLabel) {
  const pipWin = (window.documentPictureInPicture && window.documentPictureInPicture.window);
  if (pipWin && !pipWin.closed) {
    fillDjPipDocument(pipWin, timeLabel);
    return;
  }
  if (djPipVideo && document.pictureInPictureElement === djPipVideo) {
    const now = Date.now();
    if (timeLabel && now - djPipLastDraw < 450) return;
    djPipLastDraw = now;
    const track = djPipTrack();
    const src = (track && track.cover) || '';
    if (src && src !== djPipCoverSrc) {
      djPipCoverSrc = src;
      djPipCoverImg = new Image();
      djPipCoverImg.crossOrigin = 'anonymous';
      djPipCoverImg.onload = () => drawDjPipCanvas();
      djPipCoverImg.onerror = () => drawDjPipCanvas();
      try { djPipCoverImg.src = new URL(src, location.href).href; } catch (e) { djPipCoverImg.src = src; }
    }
    drawDjPipCanvas();
  }
}

async function toggleDjPictureInPicture() {
  // 1. Tenta Document Picture-in-Picture SOMENTE se for top-level (não em iframe)
  // No Chromium, iframes não têm permissão para chamar documentPictureInPicture diretamente.
  const isTopLevel = window.self === window.top;
  const docPip = isTopLevel && window.documentPictureInPicture;
  if (docPip && typeof docPip.requestWindow === 'function') {
    if (docPip.window && !docPip.window.closed) {
      docPip.window.close();
      setDjPipButton(false);
      return;
    }
    try {
      const pipWin = await docPip.requestWindow({ width: 420, height: 160 });
      openDjPipDocument(pipWin);
      setDjPipButton(true);
      if (spExpandedPlayer) spExpandedPlayer.classList.add('hidden');
      return;
    } catch (e) {
      // Se a janela de documento foi recusada, avança diretamente para vídeo PiP
    }
  }

  // 2. Se já estiver com Video PiP ativo, fecha
  if (document.pictureInPictureElement && djPipVideo && document.pictureInPictureElement === djPipVideo) {
    try { await document.exitPictureInPicture(); } catch (e) { swallowed(e, 'musica:toggleDjPictureInPicture@2799'); }
    setDjPipButton(false);
    return;
  }

  // 3. Tenta Video Picture-in-Picture nativo via canvas
  // Funciona perfeitamente tanto no top-level quanto dentro de iframes com allow="picture-in-picture"
  ensureDjPipCanvas();
  if (djPipVideo && (document.pictureInPictureEnabled || typeof djPipVideo.requestPictureInPicture === 'function')) {
    try {
      djPipSyncing = true;
      drawDjPipCanvas();
      const started = djPipVideo.play();
      if (started && typeof started.catch === 'function') started.catch(() => {});
      await djPipVideo.requestPictureInPicture();
      setDjPipButton(true);
      if (spExpandedPlayer) spExpandedPlayer.classList.add('hidden');
      return;
    } catch (e) {
      console.warn('Video PiP recusado pelo sistema ou navegador:', e);
    } finally {
      djPipSyncing = false;
    }
  }

  // 4. Fallback universal (quando PiP nativo por canvas é rejeitado pelo OS, ex: mobile):
  // Ativa o Mini Player flutuante interativo e esconde o player expandido
  if (spExpandedPlayer) spExpandedPlayer.classList.add('hidden');
  if (typeof togglePlayerMinimize === 'function') {
    togglePlayerMinimize(true);
  }
  try {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'toggle-music-mini-player' }, '*');
    }
  } catch (e) { swallowed(e, 'musica:toggleDjPictureInPicture@2834'); }
  setDjPipButton(true);
}

// Inicializa o canvas/vídeo do PiP antecipadamente para que já esteja pronto quando o usuário clicar
try { ensureDjPipCanvas(); } catch (e) { swallowed(e, 'musica:top@2839'); }

if (btnSpPip) btnSpPip.addEventListener('click', (e) => {
  e.preventDefault();
  e.stopPropagation();
  toggleDjPictureInPicture();
});
if (btnSpExpandedPip) btnSpExpandedPip.addEventListener('click', (e) => {
  e.preventDefault();
  e.stopPropagation();
  toggleDjPictureInPicture();
});


if (btnSpShuffle) {
  btnSpShuffle.addEventListener('click', () => {
    isShuffle = !isShuffle;
    btnSpShuffle.classList.toggle('active', isShuffle);
    if (btnSpExpandedShuffle) btnSpExpandedShuffle.style.color = isShuffle ? "#1ed760" : "currentColor";
  });
}

if (btnSpRepeat) {
  btnSpRepeat.addEventListener('click', () => {
    isRepeat = !isRepeat;
    btnSpRepeat.classList.toggle('active', isRepeat);
    if (btnSpExpandedRepeat) btnSpExpandedRepeat.style.color = isRepeat ? "#1ed760" : "currentColor";
  });
}

const spAiBanner = document.getElementById('sp-ai-banner');
const spAiBannerStatus = document.getElementById('sp-ai-banner-status');
const spAiBannerDesc = document.getElementById('sp-ai-banner-desc');

// Renderiza a lista de resultados e o Hero Card de acordo com o design
function renderSpotifySearchResults(tracks, query, aiSummary = null, playlistName, isFavorite = null, favSource = null) {
  currentTracksList = tracks || [];
  isCurrentListFromDj = !!aiSummary;
  djPlaylistCap = isCurrentListFromDj ? currentTracksList.length : 0;
  const isFav = isFavorite !== null ? isFavorite : isCurrentPlaylistFavorite;
  const songsOnly = isFav || (currentTracksList.length > 0 && currentTracksList.every((item) => item && item.title && item.itemType !== 'playlist' && item.type !== 'playlist'));
  const playableCount = countPlayableTracks(currentTracksList);
  const src = favSource !== null ? favSource : selectedPlaylistSource;
  if (playlistName !== undefined) {
    showSelectedPlaylist(songsOnly ? playlistName : '', isFav, src, playableCount);
  } else if (selectedPlaylistName && selectedPlaylistName !== String(query || '').trim()) {
    showSelectedPlaylist('');
  } else if (selectedPlaylistName) {
    showSelectedPlaylist(selectedPlaylistName, isFav, src, playableCount);
  }
  if (!spTrackList) return;

  // Atualiza estado do Infinite Scroll para a nova consulta/gênero (desativado dentro de playlists)
  const isViewingPlaylist = Boolean(selectedPlaylistName) || isFav;
  currentInfiniteQuery = query || '';
  currentInfiniteOffset = currentTracksList.length;
  isInfiniteLoading = false;
  hasInfiniteMore = !isCurrentListFromDj && !isViewingPlaylist && currentTracksList.length >= 8;
  if (spInfiniteLoader) spInfiniteLoader.style.display = 'none';

  if (aiSummary && spAiBanner && spAiBannerDesc) {
    spAiBanner.classList.remove('hidden');
    spAiBannerDesc.textContent = aiSummary;
    if (spAiBannerStatus) spAiBannerStatus.textContent = '🔥 Top Hits Mais Ouvidos';
  } else if (!aiSummary && spAiBanner) {
    spAiBanner.classList.add('hidden');
  }

  if (currentTracksList.length === 0) {
    if (isFav && playlistName) {
      spTrackList.innerHTML = `<div class="sp-search-placeholder" style="padding:40px 20px;text-align:center;">A playlist "${escapeFavoriteText(playlistName)}" está vazia.<br><span style="font-size:13px;color:#94a3b8;margin-top:8px;display:inline-block;">Toque em "➕ Add Músicas" no topo para adicionar músicas.</span></div>`;
    } else {
      spTrackList.innerHTML = `<div class="sp-search-placeholder">Nenhum resultado encontrado para "${query}".</div>`;
    }
    if (spHeroCard) spHeroCard.style.display = isFav ? 'flex' : 'none';
    if (isFav && spHeroCard) {
      if (spHeroTitle) spHeroTitle.textContent = `${(playlistName || 'PLAYLIST').toUpperCase()} 📁`;
      if (spHeroSub) spHeroSub.innerHTML = `<span>📁 Playlist Salva • <b>0 músicas</b> no aparelho • Toque em Add Músicas</span>`;
    }
    return;
  }

  // Define o Hero Card com o primeiro resultado / destaque
  const hero = currentTracksList[0];
  const isHeroPl = (hero.itemType === 'playlist' || hero.type === 'playlist');
  prewarmPlaylistOnServer(currentTracksList.filter(isPlayableMusicTrack).slice(0, 2), 2);
  if (spHeroCard) {
    spHeroCard.style.display = 'flex';
    if (spHeroImg) {
      spHeroImg.onerror = () => { spHeroImg.src = 'papaleguas_logo.png'; };
      spHeroImg.src = hero.cover || 'papaleguas_logo.png';
    }
    if (isFav && playlistName) {
      if (spHeroTitle) spHeroTitle.textContent = `${playlistName.toUpperCase()} 📁`;
      if (spHeroSub) spHeroSub.innerHTML = `<span>📁 Playlist Salva • <b>${currentTracksList.length} ${currentTracksList.length === 1 ? 'música' : 'músicas'}</b> no aparelho • 100% Offline</span>`;
    } else {
      if (spHeroTitle) spHeroTitle.textContent = isHeroPl ? `${hero.title.toUpperCase()} 💿` : `${hero.title.toUpperCase()} 🔥`;
      if (spHeroSub) spHeroSub.textContent = isHeroPl
        ? `Playlist Online • ${hero.nb_tracks || 0} músicas • ${hero.creator || 'Papaléguas Music'}`
        : (hero.aiReason ? `Mais Tocada • ${hero.artist}` : `Música • ${hero.artist}`);
    }
    
    if (spHeroPlayBtn) {
      spHeroPlayBtn.onclick = (e) => {
        e.stopPropagation();
        if (isHeroPl) {
          openAndPlayPlaylist(hero.id, hero.title);
        } else if (spotifyPreviewAudio && spotifyPreviewAudio.src && !spotifyPreviewAudio.paused) {
          spotifyPreviewAudio.pause();
          updateBottomPlayerState(false);
        } else if (spotifyPreviewAudio && spotifyPreviewAudio.src) {
          spotifyPreviewAudio.play().catch(() => {});
          updateBottomPlayerState(true);
        } else {
          playTrackAtIndex(0);
        }
      };
    }
    spHeroCard.onclick = () => {
      if (isHeroPl) {
        openAndPlayPlaylist(hero.id, hero.title);
      } else if (spotifyPreviewAudio && spotifyPreviewAudio.src && !spotifyPreviewAudio.paused) {
        spotifyPreviewAudio.pause();
        updateBottomPlayerState(false);
      } else if (spotifyPreviewAudio && spotifyPreviewAudio.src) {
        spotifyPreviewAudio.play().catch(() => {});
        updateBottomPlayerState(true);
      } else {
        playTrackAtIndex(0);
      }
    };
  }

  // Preenche a lista com os demais resultados
  spTrackList.innerHTML = '';
  currentTracksList.forEach((item, idx) => {
    const isPl = (item.itemType === 'playlist' || item.type === 'playlist');
    const row = document.createElement('div');
    row.className = 'sp-track-row' + (!isPl && idx === currentTrackIndex && !spotifyPreviewAudio.paused ? ' playing' : '');
    if (isPl) {
      row.classList.add('sp-playlist-row');
      row.setAttribute('data-pl-id', item.id);
    } else {
      row.setAttribute('data-id', item.id);
    }

    const titleText = item.title || 'Sem título';
    const subtitleText = isPl
      ? `Playlist • ${item.nb_tracks || 0} músicas • ${item.creator || 'Papaléguas Music'}`
      : [item.artist, item.album].filter(Boolean).join(' • ');

    const isAlreadyInTarget = !isPl && targetPlaylistTitlesSet.has(titleText.trim().toLowerCase());

    row.innerHTML = `
      <img class="sp-track-thumb" loading="lazy" decoding="async" src="${item.cover || 'papaleguas_logo.png'}" onerror="if(!this.dataset.retried){this.dataset.retried='1';this.src='papaleguas_logo.png';}" alt="" />
      <div class="sp-track-meta">
        <span class="sp-track-name" title="${titleText}">${titleText}</span>
        <span class="sp-track-artist" title="${subtitleText}">${subtitleText}</span>
        ${item.isDownloaded ? `<span class="sp-track-ai-reason" style="background: rgba(30,215,96,0.18); border-color: rgba(30,215,96,0.4); color: #1ed760;" title="Arquivo de áudio no aparelho">📥 Baixada no aparelho</span>` : ''}
        ${item.aiReason ? `<span class="sp-track-ai-reason" title="${item.aiReason}">✨ ${item.aiReason}</span>` : ''}
      </div>
      <div class="sp-track-actions">
        ${!isPl ? `
        <button class="sp-quick-add-btn${isAlreadyInTarget ? ' is-added' : ''}" type="button" title="${isAlreadyInTarget ? '✓ Já na playlist' : 'Adicionar à playlist favorita'}">
          ${isAlreadyInTarget
            ? '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#1ed760" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>'
            : '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>'
          }
        </button>
        ` : `
        <button class="sp-add-btn" title="Abrir playlist" type="button">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="5 3 19 12 5 21 5 3"/></svg>
        </button>
        `}
        ${isCurrentPlaylistFavorite && !isPl ? `
        <button class="sp-track-edit-btn" title="Editar informações da música" type="button">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
          </svg>
        </button>
        <button class="sp-track-del-btn" title="Excluir música desta playlist" type="button">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="3 6 5 6 21 6"></polyline>
            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
          </svg>
        </button>
        ` : ''}
      </div>
    `;

    const quickAddBtn = row.querySelector('.sp-quick-add-btn');
    if (quickAddBtn) {
      quickAddBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        handleQuickAddTrackToPlaylist(item, quickAddBtn);
      });
    }

    const openPlBtn = row.querySelector('.sp-add-btn');
    if (openPlBtn && isPl) {
      openPlBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openAndPlayPlaylist(item.id, titleText);
      });
    }

    const editBtn = row.querySelector('.sp-track-edit-btn');
    if (editBtn) {
      editBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openEditTrackModal(item, row, selectedPlaylistName, selectedPlaylistSource);
      });
    }

    const delBtn = row.querySelector('.sp-track-del-btn');
    if (delBtn) {
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        deleteTrackFromFavoritePlaylist(selectedPlaylistName, item, row, selectedPlaylistSource);
      });
    }

    row.addEventListener('click', () => {
      if (isPl) {
        openAndPlayPlaylist(item.id, titleText);
      } else {
        playTrackAtIndex(idx);
      }
    });

    spTrackList.appendChild(row);
  });
}

// Renderiza a lista de Playlists quando a categoria Playlists estiver ativa
function renderSpotifyPlaylists(playlists, query) {
  showSelectedPlaylist('');
  if (!spTrackList) return;
  if (!playlists || playlists.length === 0) {
    spTrackList.innerHTML = `<div class="sp-search-placeholder">Nenhuma playlist encontrada para "${query}".</div>`;
    if (spHeroCard) spHeroCard.style.display = 'none';
    return;
  }

  // Hero Card como a primeira Playlist
  const heroPl = playlists[0];
  if (spHeroCard) {
    spHeroCard.style.display = 'flex';
    if (spHeroImg) {
      spHeroImg.onerror = () => { spHeroImg.src = 'papaleguas_logo.png'; };
      spHeroImg.src = heroPl.cover || 'papaleguas_logo.png';
    }
    if (spHeroTitle) spHeroTitle.textContent = `${heroPl.title.toUpperCase()} 💿`;
    if (spHeroSub) spHeroSub.textContent = `Playlist • ${heroPl.nb_tracks} músicas • ${heroPl.creator}`;

    if (spHeroPlayBtn) {
      spHeroPlayBtn.onclick = (e) => {
        e.stopPropagation();
        openAndPlayPlaylist(heroPl.id, heroPl.title);
      };
    }
    spHeroCard.onclick = () => openAndPlayPlaylist(heroPl.id, heroPl.title);
  }

  spTrackList.innerHTML = '';
  playlists.forEach((pl) => {
    const row = document.createElement('div');
    row.className = 'sp-track-row sp-playlist-row';
    row.setAttribute('data-pl-id', pl.id);
    row.innerHTML = `
      <img class="sp-track-thumb" loading="lazy" decoding="async" src="${pl.cover || 'papaleguas_logo.png'}" onerror="if(!this.dataset.retried){this.dataset.retried='1';this.src='papaleguas_logo.png';}" alt="" />
      <div class="sp-track-meta">
        <span class="sp-track-name" title="${pl.title}">${pl.title}</span>
        <span class="sp-track-artist">Playlist • ${pl.nb_tracks} músicas • ${pl.creator}</span>
      </div>
      <div class="sp-track-actions">
        <button class="sp-add-btn" title="Reproduzir Playlist">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg>
        </button>
      </div>
    `;

    const addBtn = row.querySelector('.sp-add-btn');
    addBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openAndPlayPlaylist(pl.id, pl.title);
    });

    row.addEventListener('click', () => {
      openAndPlayPlaylist(pl.id, pl.title);
    });

    spTrackList.appendChild(row);
  });
}

let musicBrowseRequestSeq = 0;

// Carrega as músicas da playlist e inicia a reprodução
async function openAndPlayPlaylist(playlistId, playlistTitle) {
  const reqSeq = ++musicBrowseRequestSeq;
  const name = String(playlistTitle || playlistId || 'Playlist').trim();
  const isAlreadyPlayingThisPlaylist = (window.playingPlaylistName && window.playingPlaylistName.toLowerCase() === name.toLowerCase());

  // Verifica se é uma playlist salva/baixada localmente
  const allFavs = await collectFavoritePlaylists().catch(() => ({ playlists: [] }));
  if (reqSeq !== musicBrowseRequestSeq) return;
  const matchingLocal = (allFavs.playlists || []).find(p => p.name.toLowerCase() === name.toLowerCase() || p.name === playlistId);
  if (matchingLocal) {
    await loadSavedFavorite(matchingLocal.name, matchingLocal.source || 'disk', !isAlreadyPlayingThisPlaylist);
    return;
  }

  showSelectedPlaylist(name, false, 'online', 'loading');
  if (spTrackList) {
    spTrackList.innerHTML = `<div class="sp-search-placeholder">Carregando playlist "${name}"...</div>`;
  }
  try {
    const res = await window.torBrowserAPI.getPlaylistTracks(playlistId);
    if (reqSeq !== musicBrowseRequestSeq) return;
    if (res && res.success && res.tracks && res.tracks.length > 0) {
      renderSpotifySearchResults(res.tracks, name, null, name, false, 'online');
      if (spHeroTitle) spHeroTitle.textContent = name;
      if (spHeroSub) spHeroSub.textContent = `Playlist • ${res.tracks.length} ${res.tracks.length === 1 ? 'música' : 'músicas'}`;
      if (!isAlreadyPlayingThisPlaylist) playTrackAtIndex(0);
      return;
    }
    const fallback = await window.torBrowserAPI.searchMusic(name);
    if (reqSeq !== musicBrowseRequestSeq) return;
    if (fallback && fallback.success && fallback.results && fallback.results.length > 0) {
      renderSpotifySearchResults(fallback.results, name, null, name, false, 'online');
      if (spHeroTitle) spHeroTitle.textContent = name;
      if (spHeroSub) spHeroSub.textContent = `Playlist • ${fallback.results.length} ${fallback.results.length === 1 ? 'música' : 'músicas'}`;
      if (!isAlreadyPlayingThisPlaylist) playTrackAtIndex(0);
      return;
    }
    showSelectedPlaylist(name, false, 'online', 0);
    if (spTrackList) {
      spTrackList.innerHTML = `<div class="sp-search-placeholder">Não achei músicas em "${name}".</div>`;
    }
  } catch (err) {
    if (reqSeq !== musicBrowseRequestSeq) return;
    console.error('Erro ao abrir playlist:', err);
    showSelectedPlaylist(name, false, 'online', 0);
  }
}

// Executa a busca comum direta (sem IA, definida pelo que o usuário quer ouvir)
let searchDebounce = null;
async function fetchMusicTracks(query, category = 'all') {
  const reqSeq = ++musicBrowseRequestSeq;
  const q = (query || '').trim();
  if (spAiBanner && q) spAiBanner.classList.add('hidden');

  try {
    // 0. Se a categoria for 'downloaded' ou 'playlist', abre diretamente o menu de playlists organizadas
    if (category === 'downloaded' || category === 'playlist') {
      openPlaylistsMenuModal();
      return;
    }
    // Se o filtro for 'all' (Tudo), busca e exibe Playlists Online + Maiores Sucessos do PAÍS DO VISITANTE
    if (category === 'all') {
      const knownCountry = getDetectedMusicCountryCode();
      const cacheKeyHome = knownCountry && knownCountry !== 'AUTO' ? (`papaleguas_fast_music_home_v2_${knownCountry}`) : '';

      // Renderização instantânea (0ms) via cache local SEPARADO POR PAÍS enquanto atualiza em segundo plano
      let renderedCachedHome = false;
      if (!q && cacheKeyHome) {
        try {
          const cachedRaw = localStorage.getItem(cacheKeyHome);
          if (cachedRaw) {
            const cachedParsed = JSON.parse(cachedRaw);
            if (cachedParsed && Array.isArray(cachedParsed.items) && cachedParsed.items.length > 0 && cachedParsed.country === knownCountry) {
              renderSpotifySearchResults(cachedParsed.items, '', cachedParsed.banner || getLocalizedHomeBannerTitle(knownCountry));
              renderedCachedHome = true;
              lastRenderedHomeCountry = knownCountry;
              if (Date.now() - (cachedParsed.ts || 0) < 180000) {
                return;
              }
            }
          }
        } catch (e) { swallowed(e, 'musica:fetchMusicTracks@3207'); }
      }

      // Sem busca digitada: envia query vazia para o servidor resolver automaticamente pelo país (Cloudflare / Tor T1 Geo-IP)!
      const [plRes, trRes] = await Promise.all([
        window.torBrowserAPI.searchPlaylists ? window.torBrowserAPI.searchPlaylists(q || '') : Promise.resolve({ success: false, results: [] }),
        !q && window.torBrowserAPI.getAiMusicRecommendations
          ? window.torBrowserAPI.getAiMusicRecommendations('', 'all', [])
          : (window.torBrowserAPI.searchMusic ? window.torBrowserAPI.searchMusic(q || getDefaultCountryMusicQuery(), 24) : Promise.resolve({ success: false, results: [] }))
      ]);

      const detectedCountry = (trRes && trRes.detectedCountry) || (plRes && plRes.detectedCountry) || (knownCountry !== 'AUTO' ? knownCountry : 'BR');
      const detectedLang = (trRes && trRes.locale && trRes.locale.lang) || (window.__pplClientLocale && window.__pplClientLocale.lang) || window.__pplUiLang || 'pt';
      const bannerTitle = q ? `Resultados em Tudo para "${q}"` : getLocalizedHomeBannerTitle(detectedCountry, detectedLang);

      const onlinePlaylists = (plRes && plRes.success && Array.isArray(plRes.results))
        ? plRes.results.map(p => ({ ...p, itemType: 'playlist' }))
        : [];
      const tracks = (trRes && trRes.success && Array.isArray(trRes.results))
        ? trRes.results.map(t => ({ ...t, itemType: 'track' }))
        : [];

      const combined = [...onlinePlaylists, ...tracks];
      if (combined.length > 0) {
        if (!q) {
          try {
            localStorage.setItem(`papaleguas_fast_music_home_v2_${detectedCountry}`, JSON.stringify({
              ts: Date.now(),
              country: detectedCountry,
              banner: bannerTitle,
              items: combined.slice(0, 48)
            }));
          } catch (e) { swallowed(e, 'musica:fetchMusicTracks@3230'); }
        }
        if (reqSeq !== musicBrowseRequestSeq) return;
        if (!q) lastRenderedHomeCountry = detectedCountry;
        if (!renderedCachedHome || q || detectedCountry !== knownCountry) {
          renderSpotifySearchResults(combined, q, bannerTitle);
        }
        return;
      }
      if (reqSeq !== musicBrowseRequestSeq) return;
    }

    if (!q) {
      if (category === 'playlist') {
        const allFavs = await collectFavoritePlaylists().catch(() => ({ playlists: [] }));
        if (reqSeq !== musicBrowseRequestSeq) return;
        const localPls = (allFavs.playlists || []).map(p => ({
          id: p.name,
          title: p.name,
          creator: p.source === 'downloads' ? 'Pasta Downloads' : 'Minhas Playlists',
          nb_tracks: p.count,
          cover: p.cover || 'papaleguas_logo.png',
          isDownloaded: true,
          source: p.source,
          itemType: 'playlist',
          type: 'playlist'
        }));

        let onlinePls = [];
        try {
          const plRes = await window.torBrowserAPI.searchPlaylists('');
          if (plRes && plRes.success && plRes.results) onlinePls = plRes.results;
        } catch (e) { swallowed(e, 'musica:fetchMusicTracks@3258'); }
        if (reqSeq !== musicBrowseRequestSeq) return;

        const combined = [...localPls, ...onlinePls];
        if (combined.length > 0) {
          renderSpotifyPlaylists(combined, 'playlists');
          return;
        }
      }
      const excludeTitles = typeof getSessionExcludeTitles === 'function' ? getSessionExcludeTitles() : [];
      const res = await window.torBrowserAPI.getAiMusicRecommendations('', category, excludeTitles);
      if (reqSeq !== musicBrowseRequestSeq) return;
      if (res && res.success && res.results && res.results.length > 0) {
        if (typeof registerSessionTracks === 'function') registerSessionTracks(res.results);
        renderSpotifySearchResults(res.results, '', res.summary || 'Hits bombando agora');
      }
      return;
    }

    // Se o filtro for 'playlist', busca playlists reais em vez de faixas soltas!
    if (category === 'playlist') {
      const allFavs = await collectFavoritePlaylists().catch(() => ({ playlists: [] }));
      if (reqSeq !== musicBrowseRequestSeq) return;
      const matchingLocal = (allFavs.playlists || []).filter(p => p.name.toLowerCase().includes(q.toLowerCase())).map(p => ({
        id: p.name,
        title: p.name,
        creator: p.source === 'downloads' ? 'Pasta Downloads' : 'Minhas Playlists',
        nb_tracks: p.count,
        cover: p.cover || 'papaleguas_logo.png',
        isDownloaded: true,
        source: p.source,
        itemType: 'playlist',
        type: 'playlist'
      }));

      let onlinePls = [];
      try {
        const plRes = await window.torBrowserAPI.searchPlaylists(q);
        if (plRes && plRes.success && plRes.results) onlinePls = plRes.results;
      } catch (e) { swallowed(e, 'musica:fetchMusicTracks@3294'); }
      if (reqSeq !== musicBrowseRequestSeq) return;

      const combined = [...matchingLocal, ...onlinePls];
      if (combined.length > 0) {
        renderSpotifyPlaylists(combined, q);
        return;
      }
    }

    let searchParam = q;
    if (category && category !== 'all') {
      if (category === 'artist') searchParam += ' dj';
      else if (category === 'album') searchParam += ' album';
    }
    const res = await window.torBrowserAPI.searchMusic(searchParam);
    if (reqSeq !== musicBrowseRequestSeq) return;
    if (res && res.success && res.results) {
      renderSpotifySearchResults(res.results, query);
    }
  } catch (e) {
    console.error('Erro na busca de músicas:', e);
  }
}

function getActiveCategory() {
  const activeChip = document.querySelector('.sp-chip.active');
  const type = activeChip ? activeChip.getAttribute('data-type') : 'all';
  return type === 'ai' ? 'all' : type;
}

function isAiDjEnabled() {
  return false;
}

// Executa a busca de músicas (modo direto pelo catálogo para menus e barra de busca)
function performMusicSearch(query, category = null) {
  const cat = category || getActiveCategory();
  fetchMusicTracks(query, cat);
}

// Executa o Agente de IA para Recomendações e Busca Inteligente conforme Pesquisa e Categoria
async function fetchAiRecommendations(query, category = null) {
  const reqSeq = ++musicBrowseRequestSeq;
  const q = (query && query.trim()) ? query.trim() : (spotifySearchInput && spotifySearchInput.value.trim() ? spotifySearchInput.value.trim() : '');
  const cat = (category === 'ai' || !category) ? 'all' : category;
  const catLabels = {
    'all': 'Geral',
    'downloaded': 'Músicas Baixadas',
    'playlist': 'Playlists',
    'track': 'Músicas',
    'artist': 'Artistas',
    'album': 'Álbuns',
    'podcast': 'Podcasts'
  };
  const catName = catLabels[cat] || cat;

  if (spAiBanner && spAiBannerStatus && spAiBannerDesc) {
    spAiBanner.classList.remove('hidden');
    spAiBannerStatus.textContent = `DJ IA • Recomendações em ${catName}`;
    spAiBannerDesc.textContent = q ? `Buscando os maiores sucessos de "${q}" em ${catName}...` : `Selecionando os maiores hits em ${catName}...`;
  }
  if (spTrackList) {
    spTrackList.innerHTML = `<div class="sp-search-placeholder">🔥 DJ IA selecionando as melhores recomendações de ${catName}...</div>`;
  }

  try {
    const excludeTitles = typeof getSessionExcludeTitles === 'function' ? getSessionExcludeTitles() : [];
    let res = null;
    if (window.torBrowserAPI && typeof window.torBrowserAPI.getAiMusicRecommendations === 'function') {
      res = await window.torBrowserAPI.getAiMusicRecommendations(q, cat, excludeTitles);
    } else {
      const rawCountry = localStorage.getItem('papaleguas_music_country') || localStorage.getItem('papaleguas_selected_country') || 'AUTO';
      const country = (rawCountry && /^[A-Z]{2}$/i.test(rawCountry) && rawCountry.toUpperCase() !== 'AUTO') ? rawCountry.toUpperCase() : 'AUTO';
      const lang = (navigator && (navigator.language || (navigator.languages && navigator.languages[0]))) || 'pt-BR';
      const apiRes = await fetch('/api/recommendations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Client-Id': CLIENT_ID },
        body: JSON.stringify({ query: q, category: cat, excludeTitles, country, lang })
      });
      res = await apiRes.json();
    }
    if (reqSeq !== musicBrowseRequestSeq) return;
    if (res && res.success && res.results && res.results.length > 0) {
      if (typeof registerSessionTracks === 'function') registerSessionTracks(res.results);
      renderSpotifySearchResults(res.results, q, res.summary || 'Hits recomendados pela IA', q || 'Recomendações IA');
    } else {
      fetchMusicTracks(q, cat);
    }
  } catch (err) {
    if (reqSeq !== musicBrowseRequestSeq) return;
    console.error('Erro no agente IA de música:', err);
    fetchMusicTracks(q, cat);
  }
}

if (spotifySearchInput) {
  spotifySearchInput.addEventListener('input', () => {
    // Desmarca chips de gênero ao digitar busca livre
    document.querySelectorAll('.sp-genre-btn').forEach(b => b.classList.remove('active'));
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => {
      performMusicSearch(spotifySearchInput.value);
    }, 450);
  });

  spotifySearchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      document.querySelectorAll('.sp-genre-btn').forEach(b => b.classList.remove('active'));
      clearTimeout(searchDebounce);
      performMusicSearch(spotifySearchInput.value);
    }
  });
}

if (btnSpClear && spotifySearchInput) {
  btnSpClear.addEventListener('click', () => {
    document.querySelectorAll('.sp-genre-btn').forEach(b => b.classList.remove('active'));
    spotifySearchInput.value = '';
    spotifySearchInput.placeholder = 'O que você quer ouvir?';
    spotifySearchInput.focus();
    performMusicSearch('');
  });
}

// Menu de Estilos Musicais (Gospel, Pop Hit, Eletrônica, Sertanejo, Funk, etc.)
const spGenreBtns = document.querySelectorAll('.sp-genre-btn');
spGenreBtns.forEach(btn => {
  btn.addEventListener('click', () => {
    const genre = btn.getAttribute('data-genre');
    const query = btn.getAttribute('data-query') || genre;
    const genreName = btn.querySelector('.sp-genre-text')?.textContent || genre;

    // Alterna o botão ativo
    const wasActive = btn.classList.contains('active');
    spGenreBtns.forEach(b => b.classList.remove('active'));

    if (wasActive) {
      currentInfiniteQuery = '';
      currentInfiniteOffset = 0;
      hasInfiniteMore = true;
      if (spotifySearchInput) {
        spotifySearchInput.value = '';
        spotifySearchInput.placeholder = 'O que você quer ouvir?';
      }
      performMusicSearch('', getActiveCategory());
      return;
    }

    btn.classList.add('active');
    currentInfiniteQuery = query;
    currentInfiniteOffset = 0;
    hasInfiniteMore = true;

    if (spotifySearchInput) {
      spotifySearchInput.value = '';
      spotifySearchInput.placeholder = `Tocando estilo: ${genreName}...`;
    }

    if (spHeroTitle && spHeroSub) {
      spHeroTitle.textContent = `${genreName.toUpperCase()} • MAIS OUVIDAS 🔥`;
      spHeroSub.textContent = `Seleção com os maiores sucessos e hits de ${genreName}`;
    }

    // Se o usuário estiver no modo de adicionar músicas, ou se a categoria for 'playlist', ajusta para 'track'
    let cat = getActiveCategory();
    if (getActiveTargetPlaylist() && cat === 'playlist') {
      cat = 'track';
      setMusicCategory('track');
    }

    // Realiza a busca no Deezer / IA com o estilo selecionado
    performMusicSearch(query, cat);
  });
});

// Controles e comportamento do Carrossel de Gêneros Musicais
const genresChipsContainer = document.getElementById('sp-genres-chips');
const btnGenresPrev = document.getElementById('btn-sp-genres-prev');
const btnGenresNext = document.getElementById('btn-sp-genres-next');

if (genresChipsContainer) {
  if (btnGenresPrev) {
    btnGenresPrev.addEventListener('click', () => {
      genresChipsContainer.scrollBy({ left: -240, behavior: 'smooth' });
    });
  }
  if (btnGenresNext) {
    btnGenresNext.addEventListener('click', () => {
      genresChipsContainer.scrollBy({ left: 240, behavior: 'smooth' });
    });
  }

  // Suporte a arrastar com o mouse (Drag to Scroll) no Carrossel no PC e Laptop
  let isDown = false;
  let startX = 0;
  let scrollLeft = 0;
  let hasMoved = false;

  genresChipsContainer.addEventListener('mousedown', (e) => {
    isDown = true;
    hasMoved = false;
    startX = e.pageX - genresChipsContainer.offsetLeft;
    scrollLeft = genresChipsContainer.scrollLeft;
    genresChipsContainer.classList.add('is-dragging');
  });

  window.addEventListener('mouseup', () => {
    if (isDown) {
      isDown = false;
      genresChipsContainer.classList.remove('is-dragging');
    }
  });

  genresChipsContainer.addEventListener('mousemove', (e) => {
    if (!isDown) return;
    e.preventDefault();
    const x = e.pageX - genresChipsContainer.offsetLeft;
    const walk = (x - startX) * 1.5;
    if (Math.abs(walk) > 4) hasMoved = true;
    genresChipsContainer.scrollLeft = scrollLeft - walk;
  });

  // Previne clique acidental quando o usuário estiver arrastando o carrossel
  genresChipsContainer.addEventListener('click', (e) => {
    if (hasMoved) {
      e.stopPropagation();
      e.preventDefault();
      hasMoved = false;
    }
  }, true);
}

function escapeFavoriteText(value) {
  return String(value || '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[ch]));
}

async function listAllOfflineTracks() {
  try {
    const db = await openOfflineDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(OFFLINE_STORE, 'readonly');
      const get = tx.objectStore(OFFLINE_STORE).getAll();
      get.onsuccess = () => resolve(get.result || []);
      get.onerror = () => resolve([]);
    });
  } catch (e) {
    return [];
  }
}

async function searchDownloadedAndOfflineMusic(query = '') {
  const q = String(query || '').trim().toLowerCase();
  const mergedMap = new Map();

  // 1. Busca via IPC Electron se disponível
  if (window.torBrowserAPI && typeof window.torBrowserAPI.scanDownloadedMusic === 'function') {
    try {
      const res = await window.torBrowserAPI.scanDownloadedMusic(q);
      if (res && res.success && Array.isArray(res.results)) {
        res.results.forEach(tr => {
          const k = `${String(tr.title).toLowerCase().trim()}-${String(tr.artist).toLowerCase().trim()}`;
          mergedMap.set(k, tr);
        });
      }
    } catch (e) { swallowed(e, 'musica:searchDownloadedAndOfflineMusic@3558'); }
  } else {
    // 2. Fallback via rota HTTP /api/downloaded-music isolada por dispositivo
    try {
      const res = await fetch(`/api/downloaded-music?q=${encodeURIComponent(q)}&clientId=${encodeURIComponent(CLIENT_ID)}`, {
        headers: { 'X-Client-Id': CLIENT_ID }
      }).then(r => r.json()).catch(() => null);
      if (res && res.success && Array.isArray(res.results)) {
        res.results.forEach(tr => {
          const k = `${String(tr.title).toLowerCase().trim()}-${String(tr.artist).toLowerCase().trim()}`;
          mergedMap.set(k, tr);
        });
      }
    } catch (e) { swallowed(e, 'musica:searchDownloadedAndOfflineMusic@3571'); }
  }

  // 3. Mescla com IndexedDB offline (faixas baixadas localmente no navegador)
  try {
    const offTracks = await listAllOfflineTracks();
    offTracks.forEach(tr => {
      const title = tr.title || 'Faixa salva';
      const artist = tr.artist || 'Papaléguas';
      const searchStr = `${title} ${artist}`.toLowerCase();
      if (!q || searchStr.includes(q)) {
        const k = `${title.toLowerCase().trim()}-${artist.toLowerCase().trim()}`;
        if (!mergedMap.has(k)) {
          if (tr.blob) {
            offlineUrlCache.set(offlineTrackKey(tr), URL.createObjectURL(tr.blob));
          }
          mergedMap.set(k, {
            id: 'idb-' + k,
            title,
            artist,
            album: 'Músicas Salvas',
            cover: tr.cover || '',
            blob: tr.blob || null,
            playlistName: '__offline__',
            source: 'device',
            isDownloaded: true,
            type: 'track',
            itemType: 'track'
          });
        }
      }
    });
  } catch (e) { swallowed(e, 'musica:searchDownloadedAndOfflineMusic@3603'); }

  return Array.from(mergedMap.values());
}

async function collectFavoritePlaylists() {
  const merged = new Map();
  let diskFolder = '';

  // 1. PRIMEIRO: Lê todas as playlists salvas NO PRÓPRIO DISPOSITIVO (IndexedDB local do aparelho)
  const local = await listFavoritePlaylistRecords();
  local.forEach((item) => {
    if (!item || !item.name) return;
    const lowerName = String(item.name).trim().toLowerCase();
    // Ignora a playlist fantasma "Músicas Baixadas" para não duplicar as playlists reais (ex: Gospel)
    if (lowerName === 'músicas baixadas' || lowerName === 'musicas baixadas') return;
    const key = favoritePlaylistKey(item.name);
    if (!key) return;
    const defaultCover = item.cover || (item.tracks && item.tracks[0] && (item.tracks[0].coverDataUrl || item.tracks[0].cover)) || '';
    merged.set(key, {
      name: item.name,
      count: Array.isArray(item.tracks) ? item.tracks.length : 0,
      cover: defaultCover,
      folder: '',
      source: 'device',
      savedAt: item.savedAt || 0
    });
  });

  // 3. Se for Desktop Host nativo (Electron com acesso ao disco local), lista as pastas do computador
  if (canSaveFavoriteOnDisk() && typeof window.torBrowserAPI.listFavoritePlaylists === 'function') {
    try {
      const disk = await window.torBrowserAPI.listFavoritePlaylists();
      if (disk && disk.folder) diskFolder = disk.folder;
      (disk && disk.playlists || []).forEach((item) => {
        if (!item || !item.name) return;
        const lowerName = String(item.name).trim().toLowerCase();
        if (lowerName === 'músicas baixadas' || lowerName === 'musicas baixadas' || lowerName === 'downloads') return;
        const key = favoritePlaylistKey(item.name);
        if (!key) return;
        if (!merged.has(key)) {
          merged.set(key, {
            name: item.name,
            count: item.count || 0,
            cover: item.cover || '',
            folder: item.folder || disk.folder || '',
            source: item.source || 'disk',
            savedAt: item.savedAt || 0
          });
        } else {
          const existing = merged.get(key);
          if ((item.count || 0) > existing.count) {
            existing.count = item.count;
          }
          if (!existing.cover && item.cover) {
            existing.cover = item.cover;
          }
        }
      });
    } catch (e) { swallowed(e, 'musica:collectFavoritePlaylists@3662'); }
  }

  // 4. Sincroniza via rota HTTP /api/favorite-playlists para garantir playlists do servidor / rede
  try {
    const res = await fetch(`/api/favorite-playlists?clientId=${encodeURIComponent(CLIENT_ID)}`, {
      headers: { 'X-Client-Id': CLIENT_ID }
    }).then(r => r.json()).catch(() => null);
    if (res && res.success && Array.isArray(res.playlists)) {
      res.playlists.forEach((item) => {
        if (!item || !item.name) return;
        const lowerName = String(item.name).trim().toLowerCase();
        if (lowerName === 'músicas baixadas' || lowerName === 'musicas baixadas' || lowerName === 'downloads') return;
        const key = favoritePlaylistKey(item.name);
        if (!key) return;
        if (!merged.has(key)) {
          merged.set(key, {
            name: item.name,
            count: item.count || 0,
            cover: item.cover || '',
            folder: item.folder || '',
            source: item.source || 'server',
            savedAt: item.savedAt || 0
          });
        } else {
          const existing = merged.get(key);
          if ((item.count || 0) > existing.count) {
            existing.count = item.count;
          }
          if (!existing.cover && item.cover) {
            existing.cover = item.cover;
          }
        }
      });
    }
  } catch (e) { swallowed(e, 'musica:collectFavoritePlaylists@3697'); }

  return { folder: diskFolder, playlists: Array.from(merged.values()) };
}

// ============================================================================
// GERENCIAMENTO DA PLAYLIST ATIVA PARA ADIÇÃO RÁPIDA DE MÚSICAS
// ============================================================================
let activeTargetPlaylist = '';
try {
  activeTargetPlaylist = localStorage.getItem('papaleguas_target_add_playlist') || '';
} catch (e) { swallowed(e, 'musica:top@3708'); }
const targetPlaylistTitlesSet = new Set();

function getActiveTargetPlaylist() {
  if (!activeTargetPlaylist) {
    try { activeTargetPlaylist = localStorage.getItem('papaleguas_target_add_playlist') || ''; } catch (e) { swallowed(e, 'musica:getActiveTargetPlaylist@3713'); }
  }
  return activeTargetPlaylist;
}

async function updateTargetPlaylistTitlesSet() {
  const target = getActiveTargetPlaylist();
  targetPlaylistTitlesSet.clear();
  if (!target) return;
  try {
    const isBaixadas = target.toLowerCase() === 'músicas baixadas' || target.toLowerCase() === 'musicas baixadas';
    if (isBaixadas) {
      const allOffline = await listAllOfflineTracks();
      if (allOffline) {
        allOffline.forEach(t => {
          if (t && t.title) targetPlaylistTitlesSet.add(t.title.trim().toLowerCase());
        });
      }
    }
    const rec = await readFavoritePlaylistRecord(target);
    if (rec && rec.tracks) {
      rec.tracks.forEach(t => {
        if (t && t.title) targetPlaylistTitlesSet.add(t.title.trim().toLowerCase());
      });
    }
  } catch (e) { swallowed(e, 'musica:updateTargetPlaylistTitlesSet@3738'); }
}

async function updateActiveTargetPlaylistBanner() {
  const banner = document.getElementById('sp-target-pl-banner');
  if (!banner) return;
  const target = getActiveTargetPlaylist();
  if (!target) {
    banner.hidden = true;
    return;
  }
  await updateTargetPlaylistTitlesSet();
  const count = targetPlaylistTitlesSet.size;
  const titleEl = document.getElementById('sp-target-pl-title');
  if (titleEl) {
    titleEl.innerHTML = `Adicionando músicas em: <b>${escapeFavoriteText(target)}</b> (${count} música${count === 1 ? '' : 's'})`;
  }
  const dlBtn = document.getElementById('btn-sp-target-download');
  if (dlBtn) {
    dlBtn.textContent = target ? `⬇ Baixar "${target}"` : '⬇ Baixar';
    dlBtn.title = target ? `Baixar todas as músicas da playlist "${target}" no aparelho` : 'Baixar todas as músicas desta playlist no aparelho';
  }
  banner.hidden = false;
}

function setActiveTargetPlaylist(name) {
  activeTargetPlaylist = String(name || '').trim();
  try {
    if (activeTargetPlaylist) {
      localStorage.setItem('papaleguas_target_add_playlist', activeTargetPlaylist);
    } else {
      localStorage.removeItem('papaleguas_target_add_playlist');
    }
  } catch (e) { swallowed(e, 'musica:setActiveTargetPlaylist@3771'); }
  updateActiveTargetPlaylistBanner();
}

function setMusicCategory(type) {
  const chips = document.querySelectorAll('.sp-chip');
  chips.forEach(c => {
    c.classList.toggle('active', c.getAttribute('data-type') === type);
  });
}

let pendingTrackToQuickAdd = null;
let pendingBtnElToQuickAdd = null;

function openAddToPlaylistModal(track, btnEl) {
  pendingTrackToQuickAdd = track;
  pendingBtnElToQuickAdd = btnEl;

  const overlay = document.getElementById('sp-add-to-playlist-modal-overlay');
  if (!overlay) return;

  const thumbEl = document.getElementById('sp-add-modal-track-thumb');
  const titleEl = document.getElementById('sp-add-modal-track-title');
  const artistEl = document.getElementById('sp-add-modal-track-artist');
  const inputEl = document.getElementById('sp-add-modal-new-input');

  if (thumbEl) thumbEl.src = track.cover || 'papaleguas_logo.png';
  if (titleEl) titleEl.textContent = track.title || 'Música';
  if (artistEl) artistEl.textContent = track.artist || 'Artista';
  if (inputEl) inputEl.value = '';

  overlay.hidden = false;
  renderAddToPlaylistModalList();
  if (inputEl) setTimeout(() => inputEl.focus(), 150);
}

function closeAddToPlaylistModal() {
  const overlay = document.getElementById('sp-add-to-playlist-modal-overlay');
  if (overlay) overlay.hidden = true;
  pendingTrackToQuickAdd = null;
  pendingBtnElToQuickAdd = null;
}

async function renderAddToPlaylistModalList() {
  const listEl = document.getElementById('sp-add-modal-pl-list');
  if (!listEl) return;
  listEl.innerHTML = '<div style="color:#94a3b8;font-size:13px;padding:12px;text-align:center;">Verificando suas pastas...</div>';

  const track = pendingTrackToQuickAdd;
  if (!track) return;
  const trackKey = (track.title || '').trim().toLowerCase();

  const data = await collectFavoritePlaylists();
  const playlists = (data && data.playlists) || [];

  if (playlists.length === 0) {
    listEl.innerHTML = `
      <div style="color:#94a3b8;font-size:13px;padding:16px 12px;text-align:center;background:rgba(255,255,255,0.02);border-radius:10px;line-height:1.5;">
        Nenhuma pasta encontrada ainda.<br>Digite um nome acima para criar sua primeira pasta e salvar a música!
      </div>
    `;
    return;
  }

  // Para cada pasta salva, verifica se a música já existe nela
  const plWithStatus = await Promise.all(playlists.map(async (pl) => {
    let alreadyHas = false;
    try {
      const isBaixadas = pl.name.toLowerCase() === 'músicas baixadas' || pl.name.toLowerCase() === 'musicas baixadas';
      if (isBaixadas) {
        const allOffline = await listAllOfflineTracks();
        if (allOffline && allOffline.some(t => t && t.title && t.title.trim().toLowerCase() === trackKey)) {
          alreadyHas = true;
        }
      }
      const rec = await readFavoritePlaylistRecord(pl.name);
      if (!alreadyHas && rec && rec.tracks && Array.isArray(rec.tracks)) {
        alreadyHas = rec.tracks.some(t => {
          if (!t) return false;
          if (track.id && t.id && String(t.id) === String(track.id)) return true;
          if (t.title && t.title.trim().toLowerCase() === trackKey) return true;
          return false;
        });
      }
    } catch(e) { swallowed(e, 'musica:renderAddToPlaylistModalList@3855'); }
    return { ...pl, alreadyHas };
  }));

  listEl.innerHTML = plWithStatus.map(pl => `
    <div class="sp-add-pl-item ${pl.alreadyHas ? 'is-already-in' : ''}" data-pl-name="${escapeFavoriteText(pl.name)}" title="${pl.alreadyHas ? 'Esta música já está nesta pasta' : 'Clique para salvar nesta pasta'}">
      <div style="display:flex;align-items:center;gap:10px;min-width:0;">
        <img src="${pl.cover || 'papaleguas_logo.png'}" onerror="this.src='papaleguas_logo.png';" style="width:38px;height:38px;border-radius:6px;object-fit:cover;flex-shrink:0;" alt="" />
        <div style="display:flex;flex-direction:column;min-width:0;">
          <span style="font-size:13.5px;font-weight:600;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeFavoriteText(pl.name)}</span>
          <span style="font-size:11.5px;color:#94a3b8;">${pl.count || 0} músicas</span>
        </div>
      </div>
      <div>
        ${pl.alreadyHas
          ? '<span class="sp-add-pl-badge-added">✓ Já nesta pasta</span>'
          : `<button type="button" class="sp-add-pl-save-btn" data-pl-save="${escapeFavoriteText(pl.name)}">Salvar Aqui ➔</button>`
        }
      </div>
    </div>
  `).join('');
}

async function executeAddTrackToSpecificPlaylist(targetPlName) {
  const track = pendingTrackToQuickAdd;
  const btnEl = pendingBtnElToQuickAdd;
  if (!track || !targetPlName) return;

  const target = targetPlName.trim();
  setActiveTargetPlaylist(target);

  const trackKey = (track.title || '').trim().toLowerCase();
  await updateTargetPlaylistTitlesSet();

  // Verifica se já existe na playlist
  if (targetPlaylistTitlesSet.has(trackKey)) {
    showDownloadNotice(`A música "${track.title}" já está na pasta "${target}".`);
    closeAddToPlaylistModal();
    if (btnEl) {
      btnEl.classList.add('is-added');
      btnEl.title = `✓ Já está na playlist "${target}"`;
      btnEl.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#1ed760" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;
    }
    return;
  }

  showDownloadNotice(`Salvando "${track.title}" na pasta "${target}"...`);
  closeAddToPlaylistModal();

  if (btnEl) {
    btnEl.disabled = true;
    btnEl.classList.add('is-loading');
    btnEl.innerHTML = `<span style="font-size:14px;display:inline-block;animation:spSpin 1s infinite linear;">⏳</span>`;
    btnEl.title = `Salvando "${track.title}" em "${target}"...`;
  }

  const success = await addTrackToFavoritePlaylist(target, track, 'disk');
  if (success) {
    targetPlaylistTitlesSet.add(trackKey);
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.classList.remove('is-loading');
      btnEl.classList.add('is-added');
      btnEl.title = `✓ Adicionada à pasta "${target}"`;
      btnEl.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#1ed760" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;
    }
    showDownloadNotice(`✓ "${track.title}" adicionada em "${target}" com sucesso!`);
    await updateActiveTargetPlaylistBanner();
    updateFavoritesBtnCount();
  } else {
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.classList.remove('is-loading');
      btnEl.title = `Tentar adicionar novamente à "${target}"`;
      btnEl.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`;
    }
    showDownloadNotice(`Erro ao salvar "${track.title}". Verifique a conexão.`);
  }
}

async function executeCreateNewPlaylistAndAddTrack(newPlName) {
  const name = (newPlName || '').trim();
  if (!name) {
    showDownloadNotice('Por favor, digite o nome da nova pasta.');
    return;
  }
  const track = pendingTrackToQuickAdd;
  if (!track) return;

  try {
    if (window.torBrowserAPI && typeof window.torBrowserAPI.createFavoritePlaylist === 'function') {
      await window.torBrowserAPI.createFavoritePlaylist({ name });
    } else {
      try {
        await fetch('/api/create-favorite-playlist', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Client-Id': CLIENT_ID },
          body: JSON.stringify({ name, clientId: CLIENT_ID })
        });
      } catch(e) { swallowed(e, 'musica:executeCreateNewPlaylistAndAddTrack@3954'); }
    }
    await saveFavoritePlaylistRecord(name, [], '');
    try { localStorage.setItem('papaleguas_last_fav_playlist', name); } catch(e) { swallowed(e, 'musica:executeCreateNewPlaylistAndAddTrack@3957'); }
    await refreshFavoritesPanel(false);
  } catch(e) { swallowed(e, 'musica:executeCreateNewPlaylistAndAddTrack@3959'); }

  await executeAddTrackToSpecificPlaylist(name);
}

async function handleQuickAddTrackToPlaylist(track, btnEl) {
  if (!track || !track.title) return;
  const target = getActiveTargetPlaylist() || (isCurrentPlaylistFavorite ? selectedPlaylistName : '');
  if (target) {
    pendingTrackToQuickAdd = track;
    pendingBtnElToQuickAdd = btnEl;
    await executeAddTrackToSpecificPlaylist(target);
    return;
  }
  openAddToPlaylistModal(track, btnEl);
}

async function refreshFavoritesPanel(forceOpen) {
  const panel = document.getElementById('sp-favorites-panel');
  if (!panel) return;
  if (forceOpen) panel.hidden = false;
  if (panel.hidden) return;
  panel.innerHTML = '<div class="sp-fav-path">Lendo as playlists salvas no navegador...</div>';
  const data = await collectFavoritePlaylists();

  if (!data.playlists.length) {
    panel.innerHTML = '<div class="sp-fav-count" style="padding:24px 12px;text-align:center;color:#94a3b8;font-size:14px;">Nenhuma playlist salva no aparelho.<br><span style="font-size:12px;color:#64748b;margin-top:6px;display:inline-block;">Clique em "➕ Nova Playlist" no topo para criar sua primeira pasta.</span></div>';
    return;
  }
  panel.innerHTML = data.playlists.map((item) => {
    const isJustDl = lastDownloadedPlaylistName && (item.name.toLowerCase() === lastDownloadedPlaylistName.toLowerCase());
    return `
    <div class="sp-fav-item ${isJustDl ? 'just-downloaded' : ''}" data-fav-item-name="${escapeFavoriteText(item.name)}" data-fav-source="${item.source}">
      <div class="sp-fav-main-row">
        <div class="sp-fav-thumb-wrap" title="Clique para alterar a capa desta playlist" data-fav-cover-edit="${escapeFavoriteText(item.name)}" data-fav-source="${item.source}">
          <img class="sp-fav-thumb" src="${item.cover || 'papaleguas_logo.png'}" onerror="this.src='papaleguas_logo.png';" alt="" />
          <span class="sp-fav-thumb-overlay">📷</span>
        </div>
        <div class="sp-fav-meta">
          <span class="sp-fav-name" title="${escapeFavoriteText(item.name)}">${escapeFavoriteText(item.name)}</span>
          <span class="sp-fav-count">${item.count} ${item.count === 1 ? 'música' : 'músicas'}</span>
        </div>
        <button class="sp-fav-play" type="button" data-fav-play="${escapeFavoriteText(item.name)}" data-fav-source="${item.source}" title="Tocar playlist agora">
          ▶ Ouvir
        </button>
      </div>
      <div class="sp-fav-actions">
        <button class="sp-fav-add" type="button" data-fav-add="${escapeFavoriteText(item.name)}" title="Adicionar músicas nesta playlist">➕ Add Músicas</button>
        <button class="sp-fav-download" type="button" data-fav-download="${escapeFavoriteText(item.name)}" title="Baixar todas as músicas desta playlist no aparelho com o álbum">⬇ Baixar</button>
        <button class="sp-fav-edit" type="button" data-fav-edit="${escapeFavoriteText(item.name)}" data-fav-source="${item.source}" title="Ver faixas desta playlist">👁️ Ver</button>
        <button class="sp-fav-rename-btn" type="button" data-fav-rename-btn="${escapeFavoriteText(item.name)}" data-fav-source="${item.source}" title="Renomear playlist">✏️ Renomear</button>
        <button class="sp-fav-cover-btn" type="button" data-fav-cover-btn="${escapeFavoriteText(item.name)}" data-fav-source="${item.source}" title="Alterar foto de capa / álbum">🖼️ Capa</button>
        ${item.source === 'disk' ? '<button class="sp-fav-open" type="button" data-fav-open="' + escapeFavoriteText(item.name) + '" title="Abrir pasta no computador">📁</button>' : ''}
        <button class="sp-fav-del" type="button" data-fav-del="${escapeFavoriteText(item.name)}" data-fav-source="${item.source}" title="Excluir playlist do aparelho">🗑️</button>
      </div>
    </div>
  `; }).join('');
}

async function loadSavedFavorite(name, source, autoPlay = true) {
  const panel = document.getElementById('sp-favorites-panel');
  let tracks = [];
  let playlistCover = '';
  const cleanName = String(name || '').trim();

  // 1. TENTA PRIMEIRO NO DISPOSITIVO LOCAL (IndexedDB do próprio aparelho que baixou)
  const isBaixadas = cleanName.toLowerCase() === 'músicas baixadas' || cleanName.toLowerCase() === 'musicas baixadas';
  const rec = await readFavoritePlaylistRecord(cleanName);

  if (isBaixadas) {
    // Para "Músicas Baixadas": SEMPRE carrega TODAS as músicas baixadas no aparelho (listAllOfflineTracks),
    // e mescla com quaisquer faixas adicionadas ao registro (rec.tracks)
    const allOffline = await listAllOfflineTracks();
    const mapByTitle = new Map();

    if (allOffline && allOffline.length > 0) {
      playlistCover = allOffline[0].cover || 'papaleguas_logo.png';
      allOffline.forEach((track, index) => {
        const k = (track.title || '').trim().toLowerCase();
        let blobUrl = '';
        if (track.blob instanceof Blob) {
          blobUrl = URL.createObjectURL(track.blob);
          offlineUrlCache.set(offlineTrackKey(track), blobUrl);
        }
        mapByTitle.set(k, {
          id: 'fav-offline-' + index,
          title: track.title || 'Faixa ' + (index + 1),
          artist: track.artist || 'Artista',
          cover: track.cover || playlistCover || '',
          file: track.file || '',
          playlistName: 'Músicas Baixadas',
          isDownloaded: true,
          fullStreamUrl: blobUrl || '',
          blob: track.blob || null,
          preview: ''
        });
      });
    }

    if (rec && Array.isArray(rec.tracks) && rec.tracks.length > 0) {
      if (!playlistCover) playlistCover = rec.cover || '';
      for (let i = 0; i < rec.tracks.length; i++) {
        const track = rec.tracks[i];
        if (!track || !track.title) continue;
        const k = track.title.trim().toLowerCase();
        if (!mapByTitle.has(k)) {
          let blobUrl = '';
          if (track.blob instanceof Blob) {
            blobUrl = URL.createObjectURL(track.blob);
          } else {
            const off = await readOfflineTrack(track);
            if (off && off.blob instanceof Blob) {
              blobUrl = URL.createObjectURL(off.blob);
            }
          }
          if (blobUrl) {
            offlineUrlCache.set(offlineTrackKey(track), blobUrl);
          }
          mapByTitle.set(k, {
            id: 'fav-device-' + i,
            title: track.title,
            artist: track.artist || 'Artista',
            cover: track.cover || playlistCover || '',
            file: track.file || '',
            playlistName: cleanName,
            isDownloaded: true,
            fullStreamUrl: blobUrl || track.fullStreamUrl || '',
            blob: track.blob || null,
            preview: ''
          });
        }
      }
    }

    tracks = Array.from(mapByTitle.values());
  } else if (rec && Array.isArray(rec.tracks) && rec.tracks.length > 0) {
    playlistCover = rec.cover || '';
    tracks = await Promise.all(rec.tracks.map(async (track, index) => {
      let blobUrl = '';
      if (track.blob instanceof Blob) {
        blobUrl = URL.createObjectURL(track.blob);
      } else {
        const off = await readOfflineTrack(track);
        if (off && off.blob instanceof Blob) {
          blobUrl = URL.createObjectURL(off.blob);
        }
      }
      if (blobUrl) {
        offlineUrlCache.set(offlineTrackKey(track), blobUrl);
      }
      return {
        id: 'fav-device-' + index,
        title: track.title,
        artist: track.artist,
        cover: track.cover || playlistCover || '',
        file: track.file || '',
        playlistName: cleanName,
        isDownloaded: true,
        fullStreamUrl: blobUrl || track.fullStreamUrl || '',
        blob: track.blob || null,
        preview: ''
      };
    }));
  }

  // 2. Se for Desktop Host (Electron) e não encontrou no IndexedDB, lê do disco local do PC
  if (!tracks.length && window.torBrowserAPI && typeof window.torBrowserAPI.getFavoritePlaylist === 'function') {
    const res = await window.torBrowserAPI.getFavoritePlaylist(cleanName);
    playlistCover = (res && res.cover) || '';
    tracks = (res && res.tracks || []).map((track, index) => ({
      id: 'fav-' + index + '-' + track.file,
      title: track.title,
      artist: track.artist,
      cover: track.cover || playlistCover || '',
      file: track.file,
      playlistName: track.playlistName || (res && res.name) || cleanName,
      isDownloaded: true,
      fullStreamUrl: track.fullStreamUrl || '',
      preview: ''
    }));
  }

  // 3. Fallback para API do servidor (/api/favorite-playlist) se ainda não encontrou
  if (!tracks.length) {
    try {
      const resp = await fetch(`/api/favorite-playlist?name=${encodeURIComponent(cleanName)}&clientId=${CLIENT_ID}`);
      if (resp.ok) {
        const json = await resp.json();
        if (json && Array.isArray(json.tracks) && json.tracks.length > 0) {
          playlistCover = json.cover || '';
          tracks = json.tracks.map((track, index) => ({
            id: 'fav-srv-' + index + '-' + (track.file || index),
            title: track.title,
            artist: track.artist,
            cover: track.cover || playlistCover || '',
            file: track.file,
            playlistName: track.playlistName || json.name || cleanName,
            isDownloaded: true,
            fullStreamUrl: track.fullStreamUrl || (track.file ? `/api/stream-file?path=${encodeURIComponent(track.file)}` : ''),
            preview: ''
          }));
        }
      }
    } catch (e) { swallowed(e, 'musica:loadSavedFavorite@4162'); }
  }

  try { localStorage.setItem('papaleguas_last_fav_playlist', cleanName); } catch(e) { swallowed(e, 'musica:loadSavedFavorite@4165'); }
  if (panel) panel.hidden = true;
  closePlaylistsMenuModal();
  showSelectedPlaylist(cleanName, true, source, tracks.length);
  renderSpotifySearchResults(tracks, cleanName, null, cleanName, true, source);
  if (spHeroTitle) spHeroTitle.textContent = `${cleanName.toUpperCase()} 📁`;
  if (spHeroSub) {
    spHeroSub.innerHTML = `<span>📁 Playlist Salva • <b>${tracks.length} ${tracks.length === 1 ? 'música' : 'músicas'}</b> no aparelho • 100% Offline</span>`;
  }
  if (spHeroImg) {
    spHeroImg.src = playlistCover || (tracks[0] && tracks[0].cover) || 'papaleguas_logo.png';
  }
  
  if (tracks.length > 0) {
    if (autoPlay) {
      document.body.classList.remove('is-editing-playlist');
      playTrackAtIndex(0);
    } else {
      document.body.classList.add('is-editing-playlist');
      currentTrackIndex = 0;
      const first = tracks[0];
      if (first) {
        if (spMiniThumb) {
          const thumbFallback = spMiniThumb.getAttribute('data-fallback') || '';
          spMiniThumb.src = first.cover || thumbFallback;
        }
        if (spMiniTitle) spMiniTitle.textContent = first.title;
        if (spMiniArtist) spMiniArtist.textContent = first.artist;
        if (spBottomPlayer) spBottomPlayer.classList.add('visible');
      }
    }
  } else {
    document.body.classList.add('is-editing-playlist');
    currentTrackIndex = -1;
    if (autoPlay) {
      showDownloadNotice(`A playlist "${cleanName}" está vazia. Adicione músicas clicando no botão "+" das faixas.`);
    }
  }
  return true;
}

async function playSavedFavorite(name, source) {
  const isAlreadyPlayingThisPlaylist = (window.playingPlaylistName && window.playingPlaylistName.toLowerCase() === String(name || '').trim().toLowerCase());
  return loadSavedFavorite(name, source, !isAlreadyPlayingThisPlaylist);
}

async function checkAndLoadDownloadedOnStartup() {
  try {
    const data = await collectFavoritePlaylists();
    const btnFav = document.getElementById('btn-sp-favorites');
    if (data && data.playlists && data.playlists.length > 0) {
      if (btnFav) {
        btnFav.textContent = `📁 Playlists (${data.playlists.length}) ▾`;
      }
      return;
    }

    const allOffline = await listAllOfflineTracks();
    if (allOffline && allOffline.length > 0 && btnFav) {
      btnFav.textContent = `📁 Playlists (${allOffline.length}) ▾`;
    }
  } catch (e) { swallowed(e, 'musica:checkAndLoadDownloadedOnStartup@4226'); }
}

async function updateFavoritesBtnCount() {
  try {
    const data = await collectFavoritePlaylists();
    const btnFav = document.getElementById('btn-sp-favorites');
    if (btnFav) {
      const count = (data && data.playlists) ? data.playlists.length : 0;
      btnFav.textContent = count > 0 ? `📁 Playlists (${count}) ▾` : '📁 Playlists ▾';
    }
  } catch(e) { swallowed(e, 'musica:updateFavoritesBtnCount@4237'); }
}

let isCreatingPlaylist = false;
async function createNewFavoritePlaylist() {
  if (isCreatingPlaylist) return;
  isCreatingPlaylist = true;
  try {
    const name = prompt('Digite o nome da nova playlist / pasta:');
    if (!name) return;
    const cleanName = name.trim();
    if (!cleanName) return;

    if (window.torBrowserAPI && typeof window.torBrowserAPI.createFavoritePlaylist === 'function') {
      const res = await window.torBrowserAPI.createFavoritePlaylist({ name: cleanName });
      if (res && res.error) {
        showDownloadNotice('Aviso: ' + res.error);
      }
    } else {
      try {
        await fetch('/api/create-favorite-playlist', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Client-Id': CLIENT_ID },
          body: JSON.stringify({ name: cleanName, clientId: CLIENT_ID })
        });
      } catch (e) { swallowed(e, 'musica:createNewFavoritePlaylist@4262'); }
    }

    await saveFavoritePlaylistRecord(cleanName, [], '');
    try { localStorage.setItem('papaleguas_last_fav_playlist', cleanName); } catch(e) { swallowed(e, 'musica:createNewFavoritePlaylist@4266'); }

    // Define a nova playlist como alvo ativo para adicionar músicas
    setActiveTargetPlaylist(cleanName);

    // Fecha o modal de menu de playlists e o painel de favoritos
    closePlaylistsMenuModal();
    const favPanel = document.getElementById('sp-favorites-panel');
    if (favPanel) favPanel.hidden = true;

    // Fecha modal de relacionadas se estiver aberto e sai do modo de edição
    stopModalPreview();
    const relModal = document.getElementById('sp-related-modal-overlay');
    if (relModal) relModal.hidden = true;
    document.body.classList.remove('is-editing-playlist');

    // Volta para a tela inicial do Papaléguas Music com todos os gêneros e músicas
    showSelectedPlaylist('');
    isCurrentPlaylistFavorite = false;
    selectedPlaylistName = '';
    selectedPlaylistSource = '';

    // Ativa a categoria 'track' (Músicas) para exibir faixas soltas com o botão [+]
    setMusicCategory('track');

    await refreshFavoritesPanel(false);
    updateFavoritesBtnCount();
    await updateActiveTargetPlaylistBanner();

    showDownloadNotice(`Playlist "${cleanName}" criada com sucesso! Toque no [+] para adicionar músicas.`);

    // Carrega músicas da tela principal imediatamente
    performMusicSearch('', 'track');

    // Rola suavemente para a barra de gêneros musicais para facilitar a navegação por estilos
    const genresBar = document.getElementById('sp-genres-bar');
    if (genresBar) {
      genresBar.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  } catch (err) {
    console.error('Erro ao criar nova playlist:', err);
    showDownloadNotice('Erro ao criar playlist: ' + (err.message || 'desconhecido'));
  } finally {
    setTimeout(() => { isCreatingPlaylist = false; }, 400);
  }
}

async function deleteEntireFavoritePlaylist(name, source) {
  if (!name) return;
  const ok = confirm(`Tem certeza que deseja excluir a playlist "${name}" e todas as suas músicas salvas no aparelho?`);
  if (!ok) return;

  try {
    // 1. Notifica o servidor para apagar pastas no disco, Minhas playlists favoritas, Downloads e zips
    try {
      await fetch('/api/delete-favorite-playlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Client-Id': CLIENT_ID },
        body: JSON.stringify({ name, clientId: CLIENT_ID, source })
      });
    } catch (e) { swallowed(e, 'musica:deleteEntireFavoritePlaylist@4326'); }

    // 2. Se rodando no Electron, executa também a API IPC nativa
    if (window.torBrowserAPI && typeof window.torBrowserAPI.deleteFavoritePlaylist === 'function') {
      try {
        await window.torBrowserAPI.deleteFavoritePlaylist(name);
      } catch (errDisk) {
        console.warn('Erro ao deletar playlist do disco via Electron:', errDisk);
      }
    }

    // 3. Deleta registros do banco local IndexedDB
    await deleteFavoritePlaylistRecord(name);
    try {
      await removeOfflineTracksForPlaylist(name);
    } catch (e) { swallowed(e, 'musica:deleteEntireFavoritePlaylist@4341'); }
    
    // 4. Remove imediatamente do DOM do painel Minhas Playlists se ele estiver aberto
    const panel = document.getElementById('sp-favorites-panel');
    if (panel) {
      const itemEl = panel.querySelector(`[data-fav-item-name="${escapeFavoriteText(name)}"]`);
      if (itemEl) itemEl.remove();
    }

    // 5. Se a playlist excluída era a atualmente exibida na tela
    if (selectedPlaylistName && selectedPlaylistName.toLowerCase() === name.toLowerCase()) {
      showSelectedPlaylist('');
      if (spTrackList) spTrackList.innerHTML = '<div class="sp-search-placeholder">Playlist excluída com sucesso. Escolha outra playlist ou crie uma nova.</div>';
      if (spHeroCard) spHeroCard.style.display = 'none';
      currentTracksList = [];
      selectedPlaylistName = '';
      selectedPlaylistSource = '';
      document.body.classList.remove('is-editing-playlist');
    }

    await refreshFavoritesPanel(false);
    updateFavoritesBtnCount();
    showDownloadNotice(`Playlist "${name}" excluída com sucesso.`);
  } catch (e) {
    console.error('Erro ao excluir playlist:', e);
    showDownloadNotice('Erro ao excluir playlist: ' + (e.message || 'desconhecido'));
  }
}

async function deleteTrackFromFavoritePlaylist(playlistName, track, rowEl, source) {
  if (!playlistName || !track) return;
  const trackTitle = track.title || 'esta música';
  const ok = confirm(`Deseja remover "${trackTitle}" desta playlist favorita?`);
  if (!ok) return;

  try {
    const cleanPl = playlistName.trim();
    const trackFile = track.file || '';
    const trackTitleClean = track.title || '';
    const trackArtistClean = track.artist || '';

    // 1. Remove imediatamente do array local em memória
    currentTracksList = currentTracksList.filter(t => {
      if (t === track) return false;
      if (trackFile && t.file && t.file === trackFile) return false;
      if (trackTitleClean && t.title && t.title.trim().toLowerCase() === trackTitleClean.trim().toLowerCase()) return false;
      return true;
    });

    // 2. Animação imediata e remoção no DOM em tempo real
    if (rowEl) {
      rowEl.style.transition = 'all 0.25s ease';
      rowEl.style.opacity = '0';
      rowEl.style.transform = 'translateX(20px)';
      setTimeout(() => {
        if (rowEl && rowEl.parentNode) rowEl.remove();
        if (currentTracksList.length === 0 && spTrackList) {
          spTrackList.innerHTML = `<div class="sp-search-placeholder" style="padding:40px 20px;text-align:center;">A playlist "${escapeFavoriteText(cleanPl)}" está vazia.<br><span style="font-size:13px;color:#94a3b8;margin-top:8px;display:inline-block;">Toque em "➕ Add Músicas" no topo para adicionar músicas.</span></div>`;
        }
      }, 250);
    }

    // 3. Atualiza barra superior e subtítulo do Hero em tempo real
    if (selectedPlaylistName && selectedPlaylistName.toLowerCase() === cleanPl.toLowerCase()) {
      showSelectedPlaylist(selectedPlaylistName, true, source, currentTracksList.length);
      if (spHeroSub) {
        spHeroSub.innerHTML = `<span>📁 Playlist Salva • <b>${currentTracksList.length} ${currentTracksList.length === 1 ? 'música' : 'músicas'}</b> no aparelho • 100% Offline</span>`;
      }
    }

    // 4. Exclui do disco (Electron), servidor e IndexedDB
    if (window.torBrowserAPI && typeof window.torBrowserAPI.deleteFavoriteTrack === 'function') {
      try {
        await window.torBrowserAPI.deleteFavoriteTrack(cleanPl, trackFile, trackTitleClean, trackArtistClean);
      } catch (errIpc) {
        console.warn('Erro ao deletar faixa via IPC:', errIpc);
      }
    }

    try {
      await fetch('/api/delete-favorite-track', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Client-Id': CLIENT_ID },
        body: JSON.stringify({
          playlist: cleanPl,
          file: trackFile,
          title: trackTitleClean,
          artist: trackArtistClean,
          clientId: CLIENT_ID
        })
      });
    } catch (e) { swallowed(e, 'musica:deleteTrackFromFavoritePlaylist@4432'); }

    await deleteFavoriteTrackFromRecord(cleanPl, trackTitleClean, trackArtistClean, trackFile);
    await deleteOfflineTrack(track);

    showDownloadNotice(`"${trackTitle}" removida com sucesso.`);
    updateFavoritesBtnCount();
    refreshFavoritesPanel(false);
    updateActiveTargetPlaylistBanner();
  } catch (e) {
    console.error('Erro ao excluir faixa:', e);
    showDownloadNotice('Erro ao remover faixa: ' + (e.message || 'desconhecido'));
  }
}

async function renameFavoritePlaylist(oldName, source) {
  if (!oldName) return;
  const modal = document.getElementById('sp-rename-modal-overlay');
  const input = document.getElementById('sp-rename-input');
  const form = document.getElementById('sp-rename-form');
  const btnClose = document.getElementById('btn-sp-rename-modal-close');
  const btnCancel = document.getElementById('btn-sp-rename-cancel');

  const doRename = async (newName) => {
    const trimmed = String(newName || '').trim();
    if (!trimmed || trimmed === oldName) return;

    try {
      if (window.torBrowserAPI && typeof window.torBrowserAPI.renameFavoritePlaylist === 'function') {
        const res = await window.torBrowserAPI.renameFavoritePlaylist({ oldName, newName: trimmed });
        if (res && !res.success && res.error) {
          showDownloadNotice('Aviso: ' + res.error);
          return;
        }
      } else {
        await fetch('/api/rename-favorite-playlist', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Client-Id': CLIENT_ID },
          body: JSON.stringify({ oldName, newName: trimmed, clientId: CLIENT_ID })
        }).catch(() => null);
      }

      // Atualiza no IndexedDB
      const rec = await readFavoritePlaylistRecord(oldName);
      if (rec) {
        await deleteFavoritePlaylistRecord(oldName);
        await saveFavoritePlaylistRecord(trimmed, rec.tracks || [], rec.cover || '');
      }

      // Se a playlist ativa for a que foi renomeada, atualiza interface
      if (selectedPlaylistName && selectedPlaylistName.toLowerCase() === oldName.toLowerCase()) {
        selectedPlaylistName = trimmed;
        const nameEl = document.getElementById('sp-selected-playlist-name');
        if (nameEl) nameEl.textContent = trimmed + (isCurrentPlaylistFavorite ? ' (Favorita)' : '');
        if (spHeroTitle) spHeroTitle.textContent = trimmed;
      }

      await refreshFavoritesPanel(false);
      showDownloadNotice(`Playlist renomeada para "${trimmed}" com sucesso!`);
    } catch (err) {
      console.error('Erro ao renomear playlist:', err);
      showDownloadNotice('Erro ao renomear playlist: ' + (err.message || 'desconhecido'));
    }
  };

  if (modal && input) {
    input.value = oldName;
    modal.hidden = false;
    input.focus();
    input.select();

    const closeModal = () => { modal.hidden = true; };
    if (btnClose) btnClose.onclick = closeModal;
    if (btnCancel) btnCancel.onclick = closeModal;
    if (form) {
      form.onsubmit = async (e) => {
        e.preventDefault();
        const val = input.value;
        closeModal();
        await doRename(val);
      };
    }
  } else {
    const newName = prompt(`Digite o novo nome para "${oldName}":`, oldName);
    if (newName) await doRename(newName);
  }
}

async function openEditTrackModal(track, rowEl, playlistName, source) {
  if (!track) return;
  const modal = document.getElementById('sp-edit-track-modal-overlay');
  const titleInput = document.getElementById('sp-edit-track-title-input');
  const artistInput = document.getElementById('sp-edit-track-artist-input');
  const form = document.getElementById('sp-edit-track-form');
  const btnClose = document.getElementById('btn-sp-edit-track-close');
  const btnCancel = document.getElementById('btn-sp-edit-track-cancel');

  const currentTitle = track.title || '';
  const currentArtist = track.artist || '';

  const doSave = async (newTitle, newArtist) => {
    const t = String(newTitle || '').trim();
    const a = String(newArtist || '').trim();
    if (!t) {
      showDownloadNotice('O título da música não pode ficar vazio.');
      return;
    }

    try {
      track.title = t;
      track.artist = a || 'Artista';

      if (window.torBrowserAPI && typeof window.torBrowserAPI.editFavoriteTrack === 'function') {
        await window.torBrowserAPI.editFavoriteTrack({
          playlist: playlistName,
          file: track.file,
          newTitle: t,
          newArtist: a
        });
      } else {
        await fetch('/api/edit-favorite-track', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Client-Id': CLIENT_ID },
          body: JSON.stringify({ playlist: playlistName, file: track.file, newTitle: t, newArtist: a, clientId: CLIENT_ID })
        }).catch(() => null);
      }

      // Atualiza no IndexedDB
      const rec = await readFavoritePlaylistRecord(playlistName);
      if (rec && Array.isArray(rec.tracks)) {
        const item = rec.tracks.find(x => x.file === track.file || (x.title === currentTitle && x.artist === currentArtist));
        if (item) {
          item.title = t;
          item.artist = a;
          await saveFavoritePlaylistRecord(playlistName, rec.tracks, rec.cover);
        }
      }

      // Atualiza no DOM da linha
      if (rowEl) {
        const nameEl = rowEl.querySelector('.sp-track-name');
        const artistEl = rowEl.querySelector('.sp-track-artist');
        if (nameEl) nameEl.textContent = t;
        if (artistEl) artistEl.textContent = a;
      }

      // Se estiver tocando essa música no player ativo agora
      if (currentTracksList[currentTrackIndex] === track || (currentTracksList[currentTrackIndex] && currentTracksList[currentTrackIndex].file === track.file)) {
        if (spMiniTitle) spMiniTitle.textContent = t;
        if (spMiniArtist) spMiniArtist.textContent = a;
        if (spHeroTitle) spHeroTitle.textContent = t;
        if (spHeroSub) spHeroSub.textContent = a;
      }

      showDownloadNotice(`Música atualizada para "${t}" - ${a}!`);
    } catch (err) {
      console.error('Erro ao editar música:', err);
      showDownloadNotice('Erro ao salvar edição: ' + (err.message || 'desconhecido'));
    }
  };

  if (modal && titleInput && artistInput) {
    titleInput.value = currentTitle;
    artistInput.value = currentArtist;
    modal.hidden = false;
    titleInput.focus();

    const closeModal = () => { modal.hidden = true; };
    if (btnClose) btnClose.onclick = closeModal;
    if (btnCancel) btnCancel.onclick = closeModal;
    if (form) {
      form.onsubmit = async (e) => {
        e.preventDefault();
        const tVal = titleInput.value;
        const aVal = artistInput.value;
        closeModal();
        await doSave(tVal, aVal);
      };
    }
  } else {
    const newT = prompt('Título da música:', currentTitle);
    if (newT !== null) {
      const newA = prompt('Artista:', currentArtist);
      await doSave(newT, newA);
    }
  }
}

let modalPreviewAudio = null;
let currentPreviewBtn = null;
let previewTimeoutTimer = null;

function stopModalPreview() {
  if (modalPreviewAudio) {
    try {
      modalPreviewAudio.pause();
      modalPreviewAudio.currentTime = 0;
      modalPreviewAudio.src = '';
    } catch (e) { swallowed(e, 'musica:stopModalPreview@4630'); }
  }
  if (previewTimeoutTimer) {
    clearTimeout(previewTimeoutTimer);
    previewTimeoutTimer = null;
  }
  if (currentPreviewBtn) {
    currentPreviewBtn.classList.remove('playing');
    currentPreviewBtn.classList.remove('is-loading');
    currentPreviewBtn.innerHTML = '▶ Ouvir';
    currentPreviewBtn = null;
  }
  document.querySelectorAll('.sp-related-item.is-previewing, .sp-related-item.is-loading').forEach(el => {
    el.classList.remove('is-previewing', 'is-loading');
  });
}

function playTrackPreview30s(track, btnEl) {
  if (!track || !btnEl) return;

  if (currentPreviewBtn === btnEl && modalPreviewAudio && !modalPreviewAudio.paused) {
    stopModalPreview();
    return;
  }

  stopModalPreview();

  stopStandbyDeckImmediately();
  if (spotifyPreviewAudio && !spotifyPreviewAudio.paused) {
    try { spotifyPreviewAudio.pause(); } catch(e) { swallowed(e, 'musica:playTrackPreview30s@4658'); }
    updateBottomPlayerState(false);
  }

  if (!modalPreviewAudio) {
    modalPreviewAudio = new Audio();
  }

  currentPreviewBtn = btnEl;
  btnEl.classList.remove('playing');
  btnEl.classList.add('is-loading');
  btnEl.innerHTML = '<span class="sp-preview-spinner"></span> Carregando...';

  const parentItem = btnEl.closest('.sp-related-item');
  if (parentItem) {
    parentItem.classList.remove('is-previewing');
    parentItem.classList.add('is-loading');
  }

  const fullStream = track.fullStreamUrl || `/api/stream-audio?title=${encodeURIComponent(track.title)}&artist=${encodeURIComponent(track.artist || '')}`;
  const fullSrc = resolveMediaUrl(fullStream);
  let retriedFull = false;

  modalPreviewAudio.src = fullSrc;

  modalPreviewAudio.onplaying = () => {
    if (currentPreviewBtn !== btnEl) return;
    btnEl.classList.remove('is-loading');
    btnEl.classList.add('playing');
    btnEl.innerHTML = '⏸ Pausar';
    if (parentItem) {
      parentItem.classList.remove('is-loading');
      parentItem.classList.add('is-previewing');
    }
  };

  modalPreviewAudio.ontimeupdate = null;

  modalPreviewAudio.onended = () => {
    stopModalPreview();
  };

  const handlePreviewError = () => {
    if (!retriedFull) {
      retriedFull = true;
      modalPreviewAudio.src = buildFreshTrackStreamUrl(track, true);
      modalPreviewAudio.play().catch(() => {
        stopModalPreview();
        showDownloadNotice('Áudio não disponível para esta música no momento.');
      });
      return;
    }
    stopModalPreview();
    showDownloadNotice('Áudio não disponível para esta música no momento.');
  };

  modalPreviewAudio.onerror = handlePreviewError;

  modalPreviewAudio.play().catch(err => {
    console.warn('[AUDIO] Falha ou atraso no início do áudio:', err);
    if (!retriedFull) {
      handlePreviewError();
    } else {
      stopModalPreview();
    }
  });
}

function openAddRelatedModal() {
  document.body.classList.add('is-editing-playlist');
  stopModalPreview();
  const modal = document.getElementById('sp-related-modal-overlay');
  const titleEl = document.getElementById('sp-related-modal-title');
  const subtitleEl = document.getElementById('sp-related-modal-subtitle');
  const inputEl = document.getElementById('sp-related-search-input');
  if (!modal) return;
  modal.hidden = false;

  const plName = selectedPlaylistName || 'Playlist';
  if (titleEl) {
    titleEl.textContent = `✨ Músicas para "${plName}"`;
  }
  if (subtitleEl) {
    subtitleEl.textContent = 'Ouça a música completa e adicione novas faixas ao seu aparelho';
  }

  // Define um termo de busca inteligente baseado no estilo da playlist ou artistas
  let queryTerm = plName;
  const artists = currentTracksList
    .map(t => (t.artist || '').trim())
    .filter(a => a && a !== 'Artista' && a !== 'Desconhecido' && a !== 'Deezer' && a !== 'Spotify');
  
  if (artists.length > 0) {
    const sampleArtist = artists[Math.floor(Math.random() * Math.min(artists.length, 4))];
    if (queryTerm.toLowerCase().includes('playlist') || queryTerm.length < 3) {
      queryTerm = sampleArtist;
    } else if (!queryTerm.toLowerCase().includes(sampleArtist.toLowerCase())) {
      queryTerm = `${queryTerm} ${sampleArtist}`;
    }
  }

  if (inputEl) {
    inputEl.value = queryTerm;
  }
  searchAndRenderRelatedTracks(queryTerm);
}

async function searchAndRenderRelatedTracks(query) {
  const listEl = document.getElementById('sp-related-tracks-list');
  if (!listEl) return;
  const cleanQ = String(query || '').trim();
  if (!cleanQ) {
    listEl.innerHTML = '<div class="sp-related-loading">Digite o nome de uma música, cantor ou estilo para buscar...</div>';
    return;
  }

  listEl.innerHTML = `<div class="sp-related-loading">Buscando músicas para "${escapeFavoriteText(cleanQ)}"...</div>`;

  try {
    let tracks = [];
    if (window.torBrowserAPI && typeof window.torBrowserAPI.getAiMusicRecommendations === 'function') {
      const res = await window.torBrowserAPI.getAiMusicRecommendations(cleanQ, 'all', []);
      tracks = (res && res.results) || [];
    } else {
      const res = await fetch(`/api/recommendations?q=${encodeURIComponent(cleanQ)}&cat=all&clientId=${encodeURIComponent(CLIENT_ID)}`);
      const data = await res.json();
      tracks = (data && data.results) || [];
    }

    const existingTitles = new Set(
      currentTracksList.map(t => (t.title || '').toLowerCase().trim())
    );

    if (!tracks || tracks.length === 0) {
      listEl.innerHTML = `<div class="sp-related-loading">Nenhuma música encontrada para "${escapeFavoriteText(cleanQ)}". Tente outros termos.</div>`;
      return;
    }

    listEl.innerHTML = tracks.map((track, i) => {
      const alreadyIn = existingTitles.has((track.title || '').toLowerCase().trim());
      return `
        <div class="sp-related-item" data-index="${i}">
          <img class="sp-related-thumb" src="${track.cover || 'papaleguas_logo.png'}" onerror="this.src='papaleguas_logo.png';" alt="" />
          <div class="sp-related-meta">
            <span class="sp-related-name" title="${escapeFavoriteText(track.title)}">${escapeFavoriteText(track.title)}</span>
            <span class="sp-related-artist" title="${escapeFavoriteText(track.artist)}">${escapeFavoriteText(track.artist)}</span>
          </div>
          <div class="sp-related-actions">
            <button class="sp-related-preview-btn" type="button" title="Ouvir a música completa antes de adicionar">
              ▶ Ouvir
            </button>
            <button class="sp-related-add-btn" type="button" ${alreadyIn ? 'disabled' : ''}>
              ${alreadyIn ? '✓ Já na playlist' : '+ Adicionar'}
            </button>
          </div>
        </div>
      `;
    }).join('');

    const items = listEl.querySelectorAll('.sp-related-item');
    items.forEach((itemEl) => {
      const idx = parseInt(itemEl.getAttribute('data-index'), 10);
      const track = tracks[idx];
      const previewBtn = itemEl.querySelector('.sp-related-preview-btn');
      const addBtn = itemEl.querySelector('.sp-related-add-btn');

      if (previewBtn && track) {
        previewBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          playTrackPreview30s(track, previewBtn);
        });
      }

      itemEl.addEventListener('click', (e) => {
        if (e.target.closest('.sp-related-add-btn') || e.target.closest('.sp-related-preview-btn')) return;
        if (previewBtn && track) {
          playTrackPreview30s(track, previewBtn);
        }
      });

      if (addBtn && track && !addBtn.disabled) {
        addBtn.addEventListener('click', async (e) => {
          e.stopPropagation();
          stopModalPreview();
          addBtn.disabled = true;
          addBtn.textContent = '⏳ Baixando...';
          const success = await addTrackToFavoritePlaylist(selectedPlaylistName, track, selectedPlaylistSource);
          if (success) {
            addBtn.textContent = '✓ Adicionada!';
            addBtn.style.background = 'rgba(30, 215, 96, 0.2)';
            addBtn.style.color = '#1ed760';
          } else {
            addBtn.disabled = false;
            addBtn.textContent = 'Erro ao baixar';
          }
        });
      }
    });
  } catch (err) {
    console.error('Erro ao buscar músicas relacionadas:', err);
    listEl.innerHTML = `<div class="sp-related-loading">Erro na busca: ${escapeFavoriteText(err.message || 'Falha de conexão')}</div>`;
  }
}

async function addTrackToFavoritePlaylist(playlistName, track, source) {
  if (!playlistName || !track) return false;
  try {
    const cleanPlName = String(playlistName).trim();
    const trackTitle = String(track.title || '').trim();
    const trackArtist = String(track.artist || 'Artista').trim();
    const ext = (track.blob ? audioExtension(track.blob) : 'mp3');
    const isBaixadas = cleanPlName.toLowerCase() === 'músicas baixadas' || cleanPlName.toLowerCase() === 'musicas baixadas';

    // 1. Obtém registro da playlist no IndexedDB
    const existingRec = (await readFavoritePlaylistRecord(cleanPlName)) || { name: cleanPlName, tracks: [] };
    if (!Array.isArray(existingRec.tracks)) existingRec.tracks = [];

    // Se for Músicas Baixadas, garante que todas as faixas já baixadas no aparelho estejam presentes em existingRec.tracks
    if (isBaixadas) {
      try {
        const allOffline = await listAllOfflineTracks();
        if (allOffline && allOffline.length > 0) {
          allOffline.forEach(offT => {
            if (!offT || !offT.title) return;
            const offNorm = offT.title.trim().toLowerCase();
            if (!existingRec.tracks.some(t => t && t.title && t.title.trim().toLowerCase() === offNorm)) {
              existingRec.tracks.push({
                title: offT.title,
                artist: offT.artist || 'Artista',
                cover: offT.cover || 'papaleguas_logo.png',
                file: offT.file || '',
                playlistName: 'Músicas Baixadas',
                fullStreamUrl: '',
                blob: offT.blob || null,
                addedAt: offT.savedAt || Date.now()
              });
            }
          });
        }
      } catch (e) { swallowed(e, 'musica:addTrackToFavoritePlaylist@4907'); }
    }

    const normTitle = trackTitle.toLowerCase();
    const alreadyIndex = existingRec.tracks.findIndex(t => t && t.title && t.title.trim().toLowerCase() === normTitle);

    const fileName = track.file || (
      String(existingRec.tracks.length + 1).padStart(2, '0') + ' - ' +
      safeDownloadName(trackArtist, 'Artista') + ' - ' +
      safeDownloadName(trackTitle, 'Faixa') + '.' + ext
    );

    const coverUrl = track.cover || (existingRec.cover || 'papaleguas_logo.png');

    const newTrackRecord = {
      title: trackTitle,
      artist: trackArtist,
      cover: coverUrl,
      file: fileName,
      playlistName: cleanPlName,
      fullStreamUrl: track.fullStreamUrl || '',
      blob: track.blob || null,
      addedAt: Date.now()
    };

    if (alreadyIndex === -1) {
      existingRec.tracks.push(newTrackRecord);
    } else {
      existingRec.tracks[alreadyIndex] = { ...existingRec.tracks[alreadyIndex], ...newTrackRecord };
    }

    if (!existingRec.cover || existingRec.cover.includes('papaleguas_logo')) {
      existingRec.cover = coverUrl;
    }
    existingRec.savedAt = Date.now();
    await saveFavoritePlaylistRecord(cleanPlName, existingRec.tracks, existingRec.cover);

    // 2. Se a faixa já tiver Blob, salva imediatamente no IndexedDB offline
    if (track.blob instanceof Blob) {
      await saveOfflineTrack(newTrackRecord, track.blob);
      offlineUrlCache.set(offlineTrackKey(newTrackRecord), URL.createObjectURL(track.blob));
    }

    // 3. Atualiza índice no disco (Electron) ou no servidor sem travar
    const saveOnDisk = canSaveFavoriteOnDisk() && (source === 'disk' || window.torBrowserAPI);
    if (saveOnDisk && window.torBrowserAPI && typeof window.torBrowserAPI.saveFavoritePlaylistIndex === 'function') {
      window.torBrowserAPI.saveFavoritePlaylistIndex({
        name: cleanPlName,
        cover: existingRec.cover,
        tracks: existingRec.tracks.map(t => ({
          title: t.title,
          artist: t.artist,
          cover: t.cover,
          coverFile: (t.file || '').replace(/\.[^.]+$/, '.jpg'),
          file: t.file
        }))
      }).catch(err => console.warn('Aviso ao sincronizar índice no disco:', err));
    } else {
      fetch('/api/create-favorite-playlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Client-Id': CLIENT_ID },
        body: JSON.stringify({
          name: cleanPlName,
          cover: existingRec.cover,
          clientId: CLIENT_ID,
          tracks: existingRec.tracks.map(t => ({
            title: t.title,
            artist: t.artist,
            album: cleanPlName,
            cover: t.cover || existingRec.cover,
            file: t.file
          }))
        })
      }).catch(() => null);
    }

    // 4. Cria objeto da faixa em memória para reprodução instantânea
    const memTrack = {
      id: 'fav-added-' + Date.now(),
      title: trackTitle,
      artist: trackArtist,
      cover: coverUrl,
      file: fileName,
      playlistName: cleanPlName,
      fullStreamUrl: track.fullStreamUrl || '',
      blob: track.blob || null,
      isDownloaded: true,
      preview: ''
    };

    // 5. Atualização em TEMPO REAL do DOM se a tela estiver exibindo esta playlist
    const isShowingThisPl = (selectedPlaylistName && selectedPlaylistName.toLowerCase() === cleanPlName.toLowerCase());
    if (isShowingThisPl) {
      await loadSavedFavorite(cleanPlName, source, false);
    }

    // 6. Cache progressivo do áudio em segundo plano SEM bloquear o clique do usuário
    (async () => {
      try {
        let currentBlob = track.blob;
        if (!(currentBlob instanceof Blob)) {
          const b = await fetchOrReuseTrackBlob(newTrackRecord, 20000).catch(() => null);
          if (b && b.size > 20000) {
            currentBlob = b;
            newTrackRecord.blob = b;
            await saveOfflineTrack(newTrackRecord, b);
            offlineUrlCache.set(offlineTrackKey(newTrackRecord), URL.createObjectURL(b));
          }
        }

        if (currentBlob instanceof Blob && saveOnDisk && window.torBrowserAPI && typeof window.torBrowserAPI.saveFavoriteTrack === 'function') {
          const coverObj = await fetchCoverAsBlobAndDataUrl(track.cover, 10000);
          const data = new Uint8Array(await currentBlob.arrayBuffer());
          const written = await window.torBrowserAPI.saveFavoriteTrack({
            playlist: cleanPlName,
            fileName,
            title: trackTitle,
            artist: trackArtist,
            cover: track.cover || '',
            coverData: coverObj ? coverObj.data : null,
            coverMime: coverObj ? coverObj.mime : 'image/jpeg',
            data
          });
          if (written && written.success && written.file) {
            newTrackRecord.file = written.file;
          }
          if (typeof window.torBrowserAPI.saveFavoritePlaylistIndex === 'function') {
            window.torBrowserAPI.saveFavoritePlaylistIndex({
              name: cleanPlName,
              cover: existingRec.cover,
              tracks: existingRec.tracks.map(t => ({
                title: t.title,
                artist: t.artist,
                cover: t.cover,
                coverFile: (t.file || '').replace(/\.[^.]+$/, '.jpg'),
                file: t.file
              }))
            }).catch(() => {});
          }
        }
      } catch (bgErr) {
        console.warn('Cache de áudio em segundo plano completado com aviso:', bgErr);
      }
    })();

    showDownloadNotice(`✓ "${trackTitle}" adicionada em "${cleanPlName}"!`);
    updateFavoritesBtnCount();
    refreshFavoritesPanel(false);
    updateActiveTargetPlaylistBanner();
    triggerPlaylistDownloadedVibration(cleanPlName);
    return true;
  } catch (err) {
    console.error('Erro ao adicionar música à playlist favorita:', err);
    return false;
  }
}

// Filtros de Categoria (Tudo, Playlists, Músicas, Artistas, Álbuns, Podcasts) e Botão IA Recomenda
const btnDownloadPlaylist = document.getElementById('btn-sp-download-playlist');
if (btnDownloadPlaylist) {
  let lastDownloadClickTime = 0;
  btnDownloadPlaylist.addEventListener('click', () => {
    // Proteção anti double-click/double-tap: ignora cliques dentro de 1.5s
    const now = Date.now();
    if (now - lastDownloadClickTime < 1500) return;
    lastDownloadClickTime = now;
    downloadPlaylistToDevice();
  });
}

function openPlaylistsMenuModal() {
  const overlay = document.getElementById('sp-playlists-modal-overlay');
  if (overlay) {
    overlay.hidden = false;
    refreshFavoritesPanel(true);
  }
}

function closePlaylistsMenuModal() {
  const overlay = document.getElementById('sp-playlists-modal-overlay');
  if (overlay) overlay.hidden = true;
}

const btnPlaylistsModalClose = document.getElementById('btn-sp-playlists-modal-close');
if (btnPlaylistsModalClose) {
  btnPlaylistsModalClose.addEventListener('click', closePlaylistsMenuModal);
}

const playlistsModalOverlay = document.getElementById('sp-playlists-modal-overlay');
if (playlistsModalOverlay) {
  playlistsModalOverlay.addEventListener('click', (e) => {
    if (e.target === playlistsModalOverlay) closePlaylistsMenuModal();
  });
}

const btnMenuExplorePl = document.getElementById('btn-sp-menu-explore-pl');
if (btnMenuExplorePl) {
  btnMenuExplorePl.addEventListener('click', () => {
    closePlaylistsMenuModal();
    setMusicCategory('playlist');
    const q = (spotifySearchInput && spotifySearchInput.value.trim()) || '';
    performMusicSearch(q, 'playlist');
  });
}

const btnBackFromPlaylist = document.getElementById('btn-sp-back-from-playlist');
if (btnBackFromPlaylist) {
  btnBackFromPlaylist.addEventListener('click', () => {
    showSelectedPlaylist('');
    document.body.classList.remove('is-editing-playlist');
    setMusicCategory('all');
    performMusicSearch('', 'all');
  });
}

const btnHeaderAddMore = document.getElementById('btn-sp-header-add-more');
if (btnHeaderAddMore) {
  btnHeaderAddMore.addEventListener('click', () => {
    if (selectedPlaylistName) {
      setActiveTargetPlaylist(selectedPlaylistName);
      setMusicCategory('track');
      showDownloadNotice(`Adicionando músicas em "${selectedPlaylistName}". Toque no [+] abaixo.`);
      performMusicSearch('', 'track');
      const genresBar = document.getElementById('sp-genres-bar');
      if (genresBar) genresBar.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  });
}

const btnFavorites = document.getElementById('btn-sp-favorites');
const favoritesPanel = document.getElementById('sp-favorites-panel');
if (btnFavorites) {
  btnFavorites.addEventListener('click', () => {
    const overlay = document.getElementById('sp-playlists-modal-overlay');
    if (overlay && !overlay.hidden) {
      closePlaylistsMenuModal();
    } else {
      openPlaylistsMenuModal();
    }
  });
}

const allCreatePlBtns = document.querySelectorAll('.sp-create-pl-btn, #btn-sp-create-playlist');
allCreatePlBtns.forEach(btn => {
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    createNewFavoritePlaylist();
  });
});

async function downloadTargetPlaylist(name) {
  const plName = name || getActiveTargetPlaylist() || selectedPlaylistName;
  if (!plName) {
    showDownloadNotice('Nenhuma playlist selecionada para baixar.');
    return;
  }
  let tracks = [];
  const rec = await readFavoritePlaylistRecord(plName);
  if (rec && rec.tracks && rec.tracks.length > 0) {
    tracks = rec.tracks;
  } else if (selectedPlaylistName === plName && currentTracksList && currentTracksList.length > 0) {
    tracks = currentTracksList.filter((t) => t && t.title && t.itemType !== 'playlist' && t.type !== 'playlist');
  }
  if (!tracks.length && window.torBrowserAPI && typeof window.torBrowserAPI.getFavoritePlaylist === 'function') {
    const diskRes = await window.torBrowserAPI.getFavoritePlaylist(plName).catch(() => null);
    if (diskRes && Array.isArray(diskRes.tracks) && diskRes.tracks.length > 0) {
      tracks = diskRes.tracks;
    }
  }
  if (!tracks.length) {
    try {
      const resp = await fetch(`/api/favorite-playlist?name=${encodeURIComponent(plName)}&clientId=${encodeURIComponent(CLIENT_ID)}`);
      if (resp.ok) {
        const srvJson = await resp.json();
        if (srvJson && Array.isArray(srvJson.tracks) && srvJson.tracks.length > 0) {
          tracks = srvJson.tracks;
        }
      }
    } catch (e) { swallowed(e, 'musica:downloadTargetPlaylist'); }
  }
  if (!tracks.length) {
    showDownloadNotice(`A playlist "${plName}" ainda não possui músicas. Adicione músicas pelo [+] antes de baixar.`);
    return;
  }
  // Impede duplicação: se já está em execução ou na fila com o mesmo nome, ignora
  const normPlName = String(plName || '').trim().toLowerCase();
  const isCurrentlyDownloading = activeDownloadJobName && activeDownloadJobName.toLowerCase() === normPlName;
  const alreadyQueued = isCurrentlyDownloading || downloadQueue.some((j) => String(j.name || '').trim().toLowerCase() === normPlName);
  if (alreadyQueued) {
    showDownloadNotice(`A playlist "${plName}" já está sendo baixada.`);
    return;
  }
  showDownloadNotice(`Iniciando download da playlist "${plName}" (${tracks.length} músicas)...`);
  downloadQueue.push({ name: plName, list: tracks });
  if (!downloadBusy) {
    downloadBusy = true; // Trava ANTES de chamar runDownloadQueue para evitar corrida com double-click
    runDownloadQueue();
  }
}

const btnTargetDownload = document.getElementById('btn-sp-target-download');
if (btnTargetDownload) {
  let lastTargetDownloadClickTime = 0;
  btnTargetDownload.addEventListener('click', (e) => {
    e.stopPropagation();
    // Proteção anti double-click/double-tap
    const now = Date.now();
    if (now - lastTargetDownloadClickTime < 1500) return;
    lastTargetDownloadClickTime = now;
    downloadTargetPlaylist();
  });
}

if (favoritesPanel) {
  favoritesPanel.addEventListener('click', (event) => {
    const createBtn = event.target.closest('[data-action="create-new-pl"]');
    if (createBtn) {
      createNewFavoritePlaylist();
      return;
    }
    const dlBtn = event.target.closest('[data-fav-download]');
    if (dlBtn) {
      const plName = dlBtn.getAttribute('data-fav-download');
      if (plName) {
        closePlaylistsMenuModal();
        downloadTargetPlaylist(plName);
      }
      return;
    }
    const addBtn = event.target.closest('[data-fav-add]');
    if (addBtn) {
      const plName = addBtn.getAttribute('data-fav-add');
      if (plName) {
        setActiveTargetPlaylist(plName);
        closePlaylistsMenuModal();
        setMusicCategory('track');
        showDownloadNotice(`Adicionando músicas em "${plName}". Toque no [+] em qualquer música ou gênero.`);
        performMusicSearch('', 'track');
        const genresBar = document.getElementById('sp-genres-bar');
        if (genresBar) genresBar.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
      return;
    }
    const renameBtn = event.target.closest('[data-fav-rename-btn]');
    if (renameBtn) {
      const plName = renameBtn.getAttribute('data-fav-rename-btn');
      const plSrc = renameBtn.getAttribute('data-fav-source');
      renameFavoritePlaylist(plName, plSrc);
      return;
    }
    const playBtn = event.target.closest('[data-fav-play]');
    const editBtn = event.target.closest('[data-fav-edit]');
    const coverBtn = event.target.closest('[data-fav-cover-btn]') || event.target.closest('[data-fav-cover-edit]');
    const openBtn = event.target.closest('[data-fav-open]');
    const delBtn = event.target.closest('[data-fav-del]');
    if (playBtn) {
      closePlaylistsMenuModal();
      playSavedFavorite(playBtn.getAttribute('data-fav-play'), playBtn.getAttribute('data-fav-source'));
      return;
    }
    if (editBtn) {
      closePlaylistsMenuModal();
      loadSavedFavorite(editBtn.getAttribute('data-fav-edit'), editBtn.getAttribute('data-fav-source'), false);
      return;
    }
    if (coverBtn) {
      const plName = coverBtn.getAttribute('data-fav-cover-btn') || coverBtn.getAttribute('data-fav-cover-edit');
      const plSrc = coverBtn.getAttribute('data-fav-source');
      openSetPlaylistCoverModal(plName, plSrc);
      return;
    }
    if (delBtn) {
      deleteEntireFavoritePlaylist(delBtn.getAttribute('data-fav-del'), delBtn.getAttribute('data-fav-source'));
      return;
    }
    if (openBtn && window.torBrowserAPI && typeof window.torBrowserAPI.openFavoriteFolder === 'function') {
      window.torBrowserAPI.openFavoriteFolder(openBtn.getAttribute('data-fav-open'));
      return;
    }
    const itemEl = event.target.closest('[data-fav-item-name]');
    if (itemEl && !event.target.closest('button') && !event.target.closest('.sp-fav-thumb-wrap')) {
      const plName = itemEl.getAttribute('data-fav-item-name');
      const plSrc = itemEl.getAttribute('data-fav-source') || 'device';
      closePlaylistsMenuModal();
      loadSavedFavorite(plName, plSrc, false);
      return;
    }
  });
}

let coverModalTargetPlaylist = '';
let coverModalTargetSource = 'device';

async function setFavoritePlaylistCover(playlistName, blob, dataUrl, source) {
  if (!playlistName) return false;
  try {
    let resolvedDataUrl = dataUrl || '';
    if (!resolvedDataUrl && blob) {
      resolvedDataUrl = await blobToDataUrl(blob);
    }

    // Atualiza IndexedDB
    const existingRec = (await readFavoritePlaylistRecord(playlistName)) || { name: playlistName, tracks: [] };
    existingRec.cover = resolvedDataUrl;
    existingRec.savedAt = Date.now();
    await saveFavoritePlaylistRecord(playlistName, existingRec.tracks, existingRec.cover);

    // Atualiza no disco se Electron
    if (canSaveFavoriteOnDisk() && (source === 'disk' || window.torBrowserAPI) && window.torBrowserAPI && typeof window.torBrowserAPI.setFavoritePlaylistCover === 'function') {
      let coverData = null;
      if (blob) {
        coverData = new Uint8Array(await blob.arrayBuffer());
      } else if (resolvedDataUrl && resolvedDataUrl.startsWith('data:')) {
        const parts = resolvedDataUrl.split(',');
        const b64 = parts[1];
        const binary = atob(b64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        coverData = bytes;
      }
      if (coverData) {
        await window.torBrowserAPI.setFavoritePlaylistCover({
          name: playlistName,
          coverData,
          coverMime: (blob && blob.type) || 'image/jpeg'
        });
      }
    }

    // Se a playlist for a que está aberta no player, atualiza a imagem no Hero
    if (selectedPlaylistName && selectedPlaylistName.toLowerCase() === playlistName.toLowerCase()) {
      if (spHeroImg) spHeroImg.src = resolvedDataUrl || 'papaleguas_logo.png';
    }

    const previewEl = document.getElementById('sp-cover-modal-preview');
    if (previewEl) previewEl.src = resolvedDataUrl || 'papaleguas_logo.png';

    await refreshFavoritesPanel(false);
    showDownloadNotice(`Capa da playlist "${playlistName}" atualizada com sucesso!`);
    return true;
  } catch (err) {
    console.error('Erro ao definir capa:', err);
    showDownloadNotice('Erro ao definir capa: ' + (err.message || 'desconhecido'));
    return false;
  }
}

async function openSetPlaylistCoverModal(playlistName, source) {
  document.body.classList.add('is-editing-playlist');
  coverModalTargetPlaylist = playlistName;
  coverModalTargetSource = source || 'device';

  const modal = document.getElementById('sp-cover-modal-overlay');
  const titleEl = document.getElementById('sp-cover-modal-title');
  const previewEl = document.getElementById('sp-cover-modal-preview');
  const gridEl = document.getElementById('sp-cover-tracks-grid');
  if (!modal) return;
  modal.hidden = false;

  if (titleEl) titleEl.textContent = `🖼️ Capa de "${playlistName}"`;

  let currentCover = '';
  let tracks = [];
  if (source === 'disk' && window.torBrowserAPI && typeof window.torBrowserAPI.getFavoritePlaylist === 'function') {
    const res = await window.torBrowserAPI.getFavoritePlaylist(playlistName);
    currentCover = (res && res.cover) || '';
    tracks = (res && res.tracks) || [];
  } else {
    const rec = await readFavoritePlaylistRecord(playlistName);
    currentCover = (rec && rec.cover) || '';
    tracks = (rec && rec.tracks) || [];
  }

  if (previewEl) {
    previewEl.src = currentCover || (tracks[0] && tracks[0].cover) || 'papaleguas_logo.png';
  }

  if (gridEl) {
    if (!tracks || tracks.length === 0) {
      gridEl.innerHTML = '<div style="color:#7a8698;font-size:12px;grid-column:1/-1;">Nenhuma música salva nesta playlist. Escolha uma imagem acima.</div>';
    } else {
      gridEl.innerHTML = tracks.map((t, idx) => {
        const coverSrc = t.cover || 'papaleguas_logo.png';
        return `
          <div class="sp-cover-track-card" data-idx="${idx}" title="Definir a capa de '${escapeFavoriteText(t.title)}' como capa da playlist">
            <img src="${coverSrc}" onerror="this.src='papaleguas_logo.png';" alt="" />
            <span>${escapeFavoriteText(t.title)}</span>
          </div>
        `;
      }).join('');

      const cards = gridEl.querySelectorAll('.sp-cover-track-card');
      cards.forEach((card) => {
        card.addEventListener('click', async () => {
          const idx = parseInt(card.getAttribute('data-idx'), 10);
          const trk = tracks[idx];
          if (trk && trk.cover) {
            const res = await setFavoritePlaylistCover(coverModalTargetPlaylist, null, trk.cover, coverModalTargetSource);
            if (res) {
              modal.hidden = true;
            }
          }
        });
      });
    }
  }
}

const btnChooseCoverFile = document.getElementById('btn-sp-cover-choose-file');
const coverFileInput = document.getElementById('sp-cover-file-input');
const coverModalClose = document.getElementById('btn-sp-cover-modal-close');
const coverModalOverlay = document.getElementById('sp-cover-modal-overlay');

if (btnChooseCoverFile && coverFileInput) {
  btnChooseCoverFile.addEventListener('click', () => {
    coverFileInput.click();
  });
  coverFileInput.addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      const dataUrl = await blobToDataUrl(file);
      await setFavoritePlaylistCover(coverModalTargetPlaylist, file, dataUrl, coverModalTargetSource);
      coverFileInput.value = '';
      if (coverModalOverlay) coverModalOverlay.hidden = true;
    } catch(err) {
      console.error('Erro ao ler imagem selecionada:', err);
    }
  });
}

if (coverModalClose) {
  coverModalClose.addEventListener('click', () => {
    if (coverModalOverlay) coverModalOverlay.hidden = true;
  });
}

if (coverModalOverlay) {
  coverModalOverlay.addEventListener('click', (e) => {
    if (e.target === coverModalOverlay) coverModalOverlay.hidden = true;
  });
}

const addModalOverlay = document.getElementById('sp-add-to-playlist-modal-overlay');
const addModalClose = document.getElementById('btn-sp-add-modal-close');
const addModalCreateForm = document.getElementById('sp-add-modal-create-form');
const addModalNewInput = document.getElementById('sp-add-modal-new-input');
const addModalPlList = document.getElementById('sp-add-modal-pl-list');

if (addModalClose) {
  addModalClose.addEventListener('click', () => {
    closeAddToPlaylistModal();
  });
}

if (addModalOverlay) {
  addModalOverlay.addEventListener('click', (e) => {
    if (e.target === addModalOverlay) closeAddToPlaylistModal();
  });
}

if (addModalCreateForm) {
  addModalCreateForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (addModalNewInput) {
      executeCreateNewPlaylistAndAddTrack(addModalNewInput.value);
    }
  });
}

if (addModalPlList) {
  addModalPlList.addEventListener('click', (e) => {
    const saveBtn = e.target.closest('[data-pl-save]');
    if (saveBtn) {
      const plName = saveBtn.getAttribute('data-pl-save');
      if (plName) executeAddTrackToSpecificPlaylist(plName);
      return;
    }
    const item = e.target.closest('.sp-add-pl-item');
    if (item && !item.classList.contains('is-already-in')) {
      const plName = item.getAttribute('data-pl-name');
      if (plName) executeAddTrackToSpecificPlaylist(plName);
    }
  });
}


const btnAddRelated = document.getElementById('btn-sp-add-related');
const btnDeleteCurrentPl = document.getElementById('btn-sp-delete-current-pl');
const relatedModal = document.getElementById('sp-related-modal-overlay');
const relatedModalClose = document.getElementById('btn-sp-related-modal-close');
const relatedSearchInput = document.getElementById('sp-related-search-input');
const btnRelatedSearch = document.getElementById('btn-sp-related-search');

if (btnAddRelated) {
  btnAddRelated.addEventListener('click', () => {
    openAddRelatedModal();
  });
}

const btnRenameCurrentPl = document.getElementById('btn-sp-rename-current-pl');
const btnCoverCurrentPl = document.getElementById('btn-sp-cover-current-pl');

if (btnRenameCurrentPl) {
  btnRenameCurrentPl.addEventListener('click', () => {
    if (selectedPlaylistName) {
      renameFavoritePlaylist(selectedPlaylistName, selectedPlaylistSource);
    }
  });
}

if (btnCoverCurrentPl) {
  btnCoverCurrentPl.addEventListener('click', () => {
    if (selectedPlaylistName) {
      openSetPlaylistCoverModal(selectedPlaylistName, selectedPlaylistSource);
    }
  });
}

if (btnDeleteCurrentPl) {
  btnDeleteCurrentPl.addEventListener('click', () => {
    if (selectedPlaylistName) {
      deleteEntireFavoritePlaylist(selectedPlaylistName, selectedPlaylistSource);
    }
  });
}

if (relatedModalClose) {
  relatedModalClose.addEventListener('click', () => {
    stopModalPreview();
    if (relatedModal) relatedModal.hidden = true;
  });
}

if (relatedModal) {
  relatedModal.addEventListener('click', (e) => {
    if (e.target === relatedModal) {
      stopModalPreview();
      relatedModal.hidden = true;
    }
  });
}

if (btnRelatedSearch) {
  btnRelatedSearch.addEventListener('click', () => {
    if (relatedSearchInput) searchAndRenderRelatedTracks(relatedSearchInput.value);
  });
}

if (relatedSearchInput) {
  relatedSearchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      searchAndRenderRelatedTracks(relatedSearchInput.value);
    }
  });
}

spFilterChips.forEach(chip => {
  chip.addEventListener('click', () => {
    const type = chip.getAttribute('data-type');

    if (type === 'ai') {
      setMusicCategory('ai');
      toggleDjChat(true); // Abre o chat do DJ IA
      const q = spotifySearchInput && spotifySearchInput.value.trim() ? spotifySearchInput.value.trim() : '';
      fetchAiRecommendations(q, 'all');
      return;
    }

    if (type === 'playlist') {
      openPlaylistsMenuModal();
      return;
    }

    const q = spotifySearchInput && spotifySearchInput.value.trim() ? spotifySearchInput.value.trim() : '';

    setMusicCategory(type);

    // Executa a busca direta de catálogo
    performMusicSearch(q, type);
  });
});

// Abertura e Fechamento do Modal
if (btnSpotify) {
  btnSpotify.addEventListener('click', () => {
    if (spotifyModal) {
      spotifyModal.classList.toggle('hidden');
      if (!spotifyModal.classList.contains('hidden')) {
        if (castModal) castModal.classList.add('hidden');
        if (circuitModal) circuitModal.classList.add('hidden');
        if (currentTracksList.length === 0 && spotifySearchInput) {
          performMusicSearch(spotifySearchInput.value || '', 'playlist');
        }
      }
    }
  });
}

if (closeSpotifyModalBtn) {
  closeSpotifyModalBtn.addEventListener('click', () => {
    if (spotifyModal) spotifyModal.classList.add('hidden');
  });
}

const allSpotifyOpenTabBtns = document.querySelectorAll('#btn-spotify-open-tab, .btn-spotify-open-tab');
allSpotifyOpenTabBtns.forEach(btn => {
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    // Em vez de abrir o Spotify Web externamente, expande / maximiza o Mini Player Seguro
    if (spotifyModal) {
      spotifyModal.classList.remove('minimized');
      const isExpanded = spotifyModal.classList.toggle('expanded');
      btn.title = isExpanded ? 'Restaurar Tamanho Padrão' : 'Expandir Mini Player';
    }
  });
});

// Gerenciador de Tamanhos Pré-definidos do Mini Player (P, M, G)
const spSizeBtns = document.querySelectorAll('.sp-size-btn');
const SIZE_PRESETS = {
  small: { width: '340px', height: '480px' },
  medium: { width: '430px', height: '620px' },
  large: { width: '560px', height: '740px' }
};

function applySpotifyModalSize(sizeKey) {
  if (!spotifyModal) return;
  const config = SIZE_PRESETS[sizeKey] || SIZE_PRESETS.medium;

  spotifyModal.classList.remove('expanded');
  spotifyModal.style.width = config.width;
  spotifyModal.style.height = config.height;

  // Atualiza botões visuais
  spSizeBtns.forEach(b => {
    b.classList.toggle('active', b.getAttribute('data-size') === sizeKey);
  });

  // Salva a preferência do usuário
  try {
    localStorage.setItem('sp_player_size', sizeKey);
  } catch (e) { swallowed(e, 'musica:applySpotifyModalSize@5617'); }
}

spSizeBtns.forEach(btn => {
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const size = btn.getAttribute('data-size');
    applySpotifyModalSize(size);
  });
});

// Restaura o tamanho salvo ao iniciar
try {
  const savedSize = localStorage.getItem('sp_player_size');
  if (savedSize && SIZE_PRESETS[savedSize]) {
    applySpotifyModalSize(savedSize);
  }
} catch (e) { swallowed(e, 'musica:top@5634'); }

// Minimizar Mini Player para o Modo Barra Flutuante (apenas o player)
const btnSpotifyMinimize = document.getElementById('btn-spotify-minimize');
const btnSpRestoreFromMini = document.getElementById('btn-sp-restore-from-mini');

if (btnSpotifyMinimize && spotifyModal) {
  btnSpotifyMinimize.addEventListener('click', () => {
    spotifyModal.classList.remove('expanded');
    spotifyModal.classList.add('minimized');
  });
}

if (btnSpRestoreFromMini && spotifyModal) {
  btnSpRestoreFromMini.addEventListener('click', (e) => {
    e.stopPropagation();
    spotifyModal.classList.remove('minimized');
    const savedSize = localStorage.getItem('sp_player_size') || 'medium';
    applySpotifyModalSize(savedSize);
  });
}

// Expandir / Restaurar Mini Player
const btnSpotifyExpand = document.getElementById('btn-spotify-expand');
if (btnSpotifyExpand && spotifyModal) {
  btnSpotifyExpand.addEventListener('click', () => {
    spotifyModal.classList.remove('minimized');
    const isExpanded = spotifyModal.classList.toggle('expanded');
    btnSpotifyExpand.title = isExpanded ? 'Restaurar Tamanho Original' : 'Expandir';
    btnSpotifyExpand.innerHTML = isExpanded 
      ? '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/></svg>'
      : '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>';
  });
}

// Arrastar da janela/página removido conforme solicitação: a página permanece fixa em tela cheia/estática




// ----------------------------------------------------
// Chat com DJ Papaléguas IA (Ocultado/Removido da interface principal)
// ----------------------------------------------------
const spDjChatContainer = document.getElementById('sp-dj-chat-container');
const spDjChatToggle = document.getElementById('sp-dj-chat-toggle');
const spDjToggleBtn = document.getElementById('btn-sp-dj-toggle');
const btnSpDjFab = document.getElementById('btn-sp-dj-fab');
const spDjChatBody = document.getElementById('sp-dj-chat-body');
const spDjChatMessages = document.getElementById('sp-dj-chat-messages');
const spDjChatForm = document.getElementById('sp-dj-chat-form');
const spDjChatInput = document.getElementById('sp-dj-chat-input');
const btnSpDjSend = document.getElementById('btn-sp-dj-send');
const btnSpDjMic = document.getElementById('btn-sp-dj-mic');
const btnSpSearchMic = document.getElementById('btn-sp-search-mic');

// Histórico de chat do DJ isolado para este cliente
const djChatHistory = (() => {
  try {
    const raw = localStorage.getItem('papaleguas_dj_history_' + CLIENT_ID);
    return raw ? JSON.parse(raw) : [];
  } catch (e) {
    return [];
  }
})();

function saveClientDjHistory() {
  try {
    localStorage.setItem('papaleguas_dj_history_' + CLIENT_ID, JSON.stringify(djChatHistory.slice(-40)));
  } catch (e) { swallowed(e, 'musica:saveClientDjHistory@5702'); }
}

function setIaRecomendaVisualState(isOpen) {
  const fab = document.getElementById('btn-sp-dj-fab');
  const chip = document.getElementById('btn-sp-ai-dj');

  [fab, chip].forEach(btn => {
    if (!btn) return;
    if (isOpen) {
      btn.classList.add('active');
      btn.classList.remove('closed');
      btn.title = 'Fechar Chat do IA Recomenda (Clique para fechar)';
    } else {
      btn.classList.remove('active');
      btn.classList.add('closed');
      btn.title = 'Ativar Chat do IA Recomenda (Clique para abrir)';
    }
  });
}

const toggleDjChat = (forceOpen, shouldFocus = true) => {
  if (!spDjChatContainer) return;
  const isCurrentlyClosed = spDjChatContainer.classList.contains('collapsed');
  const shouldOpen = forceOpen !== undefined ? forceOpen : isCurrentlyClosed;

  if (shouldOpen) {
    spDjChatContainer.classList.remove('collapsed');
    setIaRecomendaVisualState(true); // Muda para AZUL NEON!
    if (typeof ensureDjWelcomeMessage === 'function') ensureDjWelcomeMessage();

    // No celular ou quando especificado shouldFocus === false, não foca para não subir o teclado virtual
    const isMobile = window.innerWidth <= 768 || ('ontouchstart' in window);
    if (shouldFocus && !isMobile && spDjChatInput) {
      setTimeout(() => spDjChatInput.focus(), 150);
    }
  } else {
    spDjChatContainer.classList.add('collapsed');
    setIaRecomendaVisualState(false); // Muda para BORDA VERMELHA!
    if (spDjChatInput) spDjChatInput.blur();
  }
};

if (btnSpDjFab) {
  btnSpDjFab.addEventListener('click', (e) => {
    e.preventDefault();
    toggleDjChat(); // Alterna: abre e fica azul neon / fecha e fica com borda vermelha!
  });
}

if (spDjChatToggle) {
  spDjChatToggle.addEventListener('click', (e) => {
    if (e.target.closest('#btn-sp-dj-toggle') || e.target === spDjChatToggle || e.target.closest('.sp-dj-chat-title')) {
      toggleDjChat(false); // Fecha e fica com borda vermelha!
    }
  });
}

// Inicializa com borda vermelha (chat fechado)
setIaRecomendaVisualState(false);

// =========================================================================
// DETECÇÃO DE PAÍS/IDIOMA + MISTURADOR DE GÊNEROS DO DJ PAPALÉGUAS
// =========================================================================
const DJ_COUNTRY_FLAGS = {
  BR: '🇧🇷', PT: '🇵🇹', US: '🇺🇸', GB: '🇬🇧', CA: '🇨🇦', AU: '🇦🇺',
  ES: '🇪🇸', MX: '🇲🇽', AR: '🇦🇷', CO: '🇨🇴', CL: '🇨🇱', DE: '🇩🇪',
  AT: '🇦🇹', CH: '🇨🇭', FR: '🇫🇷', IT: '🇮🇹', NL: '🇳🇱', SE: '🇸🇪',
  PL: '🇵🇱', JP: '🇯🇵', KR: '🇰🇷', IN: '🇮🇳'
};

const DJ_UI_LOCALES = {
  pt: {
    status: 'Online • Motor PPL',
    preview: 'Antes de tocar, escolha seu gênero ou misture vários estilos! O DJ conhece a música primeiro e só toca o que você pedir.',
    mixerLabel: '🎛️ Qual gênero você quer ouvir? Escolha 1 ou misture vários:',
    playSingle: (g) => `▶ Tocar ${g}`,
    playMix: (list) => `🎛️ Misturar e Tocar (${list.length}): ${list.join(' + ')}`,
    clear: 'Limpar',
    editMsg: 'Editar',
    editMsgTitle: 'Editar e reenviar mensagem',
    qtyPrefix: 'Quantidade',
    qtySuffix: 'músicas',
    placeholder: 'Diga o gênero, artista ou misture (ex: Rock + Pop)...',
    welcome: '🎧 Olá! Aceito vários gêneros musicais e também posso misturar estilos para você! Antes de tocar, marque 1 ou mais gêneros abaixo (ou digite o gênero, artista ou mix, ex.: Rock + Eletrônica):',
    loading: '🎧 DJ Papaléguas conhecendo e verificando a música antes de tocar...',
    errConn: 'Opa, não consegui conectar ao mixer agora! Tente de novo em instantes.',
    errRetry: 'Opa, deu uma interferência na sintonia! Tente mandar o pedido novamente.',
    genres: ['Sertanejo', 'Funk', 'Pagode', 'Samba', 'MPB', 'Rap', 'Trap', 'Hip-Hop', 'Flashback', 'Rock', 'Pop', 'Eletrônica', 'Dance', 'Forró', 'Reggae', 'Gospel', 'Bossa Nova', 'Jazz', 'R&B', 'Lo-Fi', 'Metal', 'Clássica']
  },
  en: {
    status: 'Online • PPL Engine',
    preview: 'Before playing, pick your genre or mix multiple styles! The DJ checks the track first and only plays what you ask for.',
    mixerLabel: '🎛️ Which genre do you want? Pick 1 or mix multiple:',
    playSingle: (g) => `▶ Play ${g}`,
    playMix: (list) => `🎛️ Mix & Play (${list.length}): ${list.join(' + ')}`,
    clear: 'Clear',
    editMsg: 'Edit',
    editMsgTitle: 'Edit and resend message',
    qtyPrefix: 'Tracks',
    qtySuffix: 'songs',
    placeholder: 'Type a genre, artist, or mix (e.g. Pop + Hip-Hop)...',
    welcome: '🎧 Hey! I support multiple music genres and can mix styles together for you! Before I hit play, tap 1 or more genres below (or type any genre, artist, or mix like Pop + Hip-Hop):',
    loading: '🎧 DJ Papaléguas checking & verifying the track before playing...',
    errConn: 'Oops, could not connect to the mixer right now! Please try again.',
    errRetry: 'Signal glitch! Please send your request again.',
    genres: ['Pop', 'Rap', 'Hip-Hop', 'Rock', 'Flashback 80s/90s', 'R&B', 'Soul', 'Electronic', 'House', 'Techno', 'Dance', 'Indie', 'Country', 'Jazz', 'Blues', 'Reggae', 'Metal', 'Lo-Fi', 'Latin', 'MPB', 'Afrobeat', 'K-Pop', 'Classical']
  },
  es: {
    status: 'En línea • Motor PPL',
    preview: 'Antes de reproducir, elige tu género o mezcla varios estilos. El DJ conoce la canción primero y solo pone lo que pides.',
    mixerLabel: '🎛️ ¿Qué género quieres escuchar? Elige 1 o mezcla varios:',
    playSingle: (g) => `▶ Tocar ${g}`,
    playMix: (list) => `🎛️ Mezclar y Tocar (${list.length}): ${list.join(' + ')}`,
    clear: 'Limpiar',
    editMsg: 'Editar',
    editMsgTitle: 'Editar y reenviar mensaje',
    qtyPrefix: 'Cantidad',
    qtySuffix: 'canciones',
    placeholder: 'Di el género, artista o mezcla (ej.: Reggaeton + Pop)...',
    welcome: '🎧 ¡Hola! Acepto varios géneros musicales y puedo mezclar estilos para ti. Antes de empezar, elige 1 o más géneros abajo (o escribe tu artista o mezcla):',
    loading: '🎧 DJ Papaléguas conociendo y verificando la canción antes de reproducir...',
    errConn: '¡Uy, no pude conectar con la consola ahora! Intenta de nuevo en un momento.',
    errRetry: '¡Hubo interferencia! Intenta enviar tu pedido otra vez.',
    genres: ['Reggaeton', 'Pop Latino', 'Rap', 'Trap', 'Hip-Hop', 'Flashback', 'Rock en Español', 'Salsa', 'Cumbia', 'Bachata', 'Electrónica', 'Dance', 'Reggae', 'MPB', 'Jazz', 'Indie', 'R&B', 'Lo-Fi', 'Metal', 'Clásica']
  },
  de: {
    status: 'Online • PPL-Engine',
    preview: 'Wähle vor dem Abspielen dein Genre oder mische mehrere Stile! Der DJ prüft den Song zuerst und spielt nur deinen Wunsch.',
    mixerLabel: '🎛️ Welches Genre möchtest du hören? Wähle 1 oder mische mehrere:',
    playSingle: (g) => `▶ ${g} spielen`,
    playMix: (list) => `🎛️ Mischen & Spielen (${list.length}): ${list.join(' + ')}`,
    clear: 'Leeren',
    editMsg: 'Bearbeiten',
    editMsgTitle: 'Nachricht bearbeiten und erneut senden',
    qtyPrefix: 'Anzahl',
    qtySuffix: 'Songs',
    placeholder: 'Genre, Künstler oder Mix eingeben (z. B. Deutschrap + Techno)...',
    welcome: '🎧 Hallo! Ich akzeptiere viele Musik-Genres und kann mehrere Stile für dich mischen! Wähle unten 1 oder mehrere Genres aus (oder tippe einen Künstler / Mix):',
    loading: '🎧 DJ Papaléguas prüft den Song vor dem Abspielen...',
    errConn: 'Verbindung zum Mixer gerade fehlgeschlagen! Bitte kurz erneut versuchen.',
    errRetry: 'Kurze Störung! Bitte sende deinen Wunsch noch einmal.',
    genres: ['Deutschrap', 'Rap', 'Hip-Hop', 'Pop', 'Rock', 'Flashback 80s/90s', 'Techno', 'House', 'Electronic', 'Dance', 'Schlager', 'Indie', 'R&B', 'Reggae', 'Jazz', 'Metal', 'MPB', 'Lo-Fi', 'Klassik']
  },
  fr: {
    status: 'En ligne • Moteur PPL',
    preview: 'Avant de jouer, choisis ton genre ou mixe plusieurs styles ! Le DJ vérifie le titre d’abord et ne joue que ta demande.',
    mixerLabel: '🎛️ Quel genre veux-tu écouter ? Choisis-en 1 ou mixe plusieurs :',
    playSingle: (g) => `▶ Jouer ${g}`,
    playMix: (list) => `🎛️ Mixer & Jouer (${list.length}) : ${list.join(' + ')}`,
    clear: 'Effacer',
    editMsg: 'Modifier',
    editMsgTitle: 'Modifier et renvoyer le message',
    qtyPrefix: 'Nombre',
    qtySuffix: 'titres',
    placeholder: 'Genre, artiste ou mix (ex. : Rap Français + Électro)...',
    welcome: '🎧 Salut ! J’accepte plusieurs genres musicaux et je peux mixer tes styles préférés ! Choisis 1 ou plusieurs genres ci-dessous (ou tape un artiste / mix) :',
    loading: '🎧 DJ Papaléguas vérifie le titre avant de le lancer...',
    errConn: 'Impossible de se connecter à la table de mixage pour le moment.',
    errRetry: 'Petite interférence ! Renvoie ta demande.',
    genres: ['Rap Français', 'Rap', 'Hip-Hop', 'Pop Française', 'Pop', 'Flashback', 'Électro', 'House', 'Techno', 'Dance', 'Rock', 'R&B', 'Chanson', 'Reggae', 'Jazz', 'MPB', 'Indie', 'Lo-Fi', 'Classique']
  },
  it: {
    status: 'Online • Motore PPL',
    preview: 'Prima di riprodurre, scegli il genere o mescola più stili! Il DJ verifica il brano prima e suona solo ciò che chiedi.',
    mixerLabel: '🎛️ Quale genere vuoi ascoltare? Scegline 1 o mescolane diversi:',
    playSingle: (g) => `▶ Riproduci ${g}`,
    playMix: (list) => `🎛️ Mescola e Suona (${list.length}): ${list.join(' + ')}`,
    clear: 'Pulisci',
    editMsg: 'Modifica',
    editMsgTitle: 'Modifica e reinvia messaggio',
    qtyPrefix: 'Quantità',
    qtySuffix: 'brani',
    placeholder: 'Scrivi genere, artista o mix (es.: Pop Italiano + Dance)...',
    welcome: '🎧 Ciao! Accetto tanti generi musicali e posso mescolare più stili insieme! Scegli 1 o più generi qui sotto (o scrivi un artista / mix):',
    loading: '🎧 DJ Papaléguas verifica il brano prima di riprodurlo...',
    errConn: 'Impossibile connettersi al mixer ora! Riprova tra poco.',
    errRetry: 'Piccola interferenza! Invia di nuovo la tua richiesta.',
    genres: ['Pop Italiano', 'Rap Italiano', 'Rap', 'Hip-Hop', 'Flashback', 'Rock', 'Dance', 'Elettronica', 'House', 'Techno', 'Indie', 'R&B', 'Reggae', 'Jazz', 'MPB', 'Metal', 'Lo-Fi', 'Classica']
  }
};

let djActiveLocale = { lang: (window.__pplUiLang || 'pt'), country: 'BR' };
let djSelectedMixGenres = [];

function getDjUiPack() {
  const l = String((djActiveLocale && djActiveLocale.lang) || window.__pplUiLang || 'pt').toLowerCase().slice(0, 2);
  return DJ_UI_LOCALES[l] || DJ_UI_LOCALES.en;
}

function updateDjMixerActionButtons() {
  const actionsEl = document.getElementById('sp-dj-mixer-actions');
  const playBtn = document.getElementById('btn-sp-dj-play-mix');
  const clearBtn = document.getElementById('btn-sp-dj-clear-mix');
  const pack = getDjUiPack();
  if (clearBtn) clearBtn.textContent = pack.clear;
  if (!actionsEl || !playBtn) return;
  if (djSelectedMixGenres.length > 0) {
    actionsEl.classList.add('has-selection');
    playBtn.textContent = djSelectedMixGenres.length === 1
      ? pack.playSingle(djSelectedMixGenres[0])
      : pack.playMix(djSelectedMixGenres);
  } else {
    actionsEl.classList.remove('has-selection');
  }
}

function toggleDjMixGenre(label) {
  const clean = String(label || '').trim();
  if (!clean) return;
  const idx = djSelectedMixGenres.findIndex((g) => g.toLowerCase() === clean.toLowerCase());
  if (idx >= 0) {
    djSelectedMixGenres.splice(idx, 1);
  } else {
    if (djSelectedMixGenres.length >= 4) djSelectedMixGenres.shift();
    djSelectedMixGenres.push(clean);
  }
  const chipsWrap = document.getElementById('sp-dj-mixer-chips');
  if (chipsWrap) {
    chipsWrap.querySelectorAll('.sp-dj-mixer-chip').forEach((el) => {
      const val = String(el.getAttribute('data-genre') || '').toLowerCase();
      el.classList.toggle('is-selected', djSelectedMixGenres.some((g) => g.toLowerCase() === val));
    });
  }
  updateDjMixerActionButtons();
}

function renderDjGenreMixer(customGenres) {
  const chipsWrap = document.getElementById('sp-dj-mixer-chips');
  if (!chipsWrap) return;
  const pack = getDjUiPack();
  const list = (Array.isArray(customGenres) && customGenres.length > 0) ? customGenres : pack.genres;
  chipsWrap.innerHTML = '';
  list.forEach((g) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sp-dj-mixer-chip';
    btn.setAttribute('data-genre', g);
    btn.textContent = g;
    if (djSelectedMixGenres.some((sel) => sel.toLowerCase() === String(g).toLowerCase())) {
      btn.classList.add('is-selected');
    }
    btn.addEventListener('click', () => toggleDjMixGenre(g));
    chipsWrap.appendChild(btn);
  });
  updateDjMixerActionButtons();
}

function ensureDjWelcomeMessage() {
  if (!spDjChatMessages) return;
  if (spDjChatMessages.children.length === 0) {
    const pack = getDjUiPack();
    appendDjChatMessage('dj', pack.welcome, pack.genres, true);
  }
}

function applyDjChatLocale(loc) {
  if (loc && loc.lang) {
    djActiveLocale = {
      lang: String(loc.lang).toLowerCase().slice(0, 2),
      country: String(loc.country || 'BR').toUpperCase()
    };
  }
  const pack = getDjUiPack();
  const cCode = djActiveLocale.country || 'BR';
  const flag = DJ_COUNTRY_FLAGS[cCode] || '🌍';
  const pill = document.getElementById('sp-dj-country-pill');
  if (pill) pill.textContent = `${flag} ${cCode}`;
  const statusEl = document.getElementById('sp-dj-status-text');
  if (statusEl) statusEl.textContent = pack.status;
  const qtyPre = document.getElementById('sp-dj-count-lbl-prefix');
  if (qtyPre) qtyPre.textContent = pack.qtyPrefix;
  const qtySuf = document.getElementById('sp-dj-count-lbl-suffix');
  if (qtySuf) qtySuf.textContent = pack.qtySuffix;
  if (spDjChatInput) spDjChatInput.placeholder = pack.placeholder;
  // Se só existe a mensagem inicial de boas-vindas no chat, atualiza ela para o idioma/gêneros do país detectado
  if (spDjChatMessages && spDjChatMessages.children.length === 1 && spDjChatMessages.firstElementChild && spDjChatMessages.firstElementChild.getAttribute('data-dj-welcome') === '1') {
    spDjChatMessages.innerHTML = '';
    djSelectedMixGenres = [];
    appendDjChatMessage('dj', pack.welcome, pack.genres, true);
  }
  // Se o país detectado mudou (ex.: acesso via Tor/VPN) e o usuário não digitou busca, atualiza as recomendações da home para o país!
  if (cCode && cCode !== 'AUTO' && lastRenderedHomeCountry && lastRenderedHomeCountry !== cCode && (!spotifySearchInput || !spotifySearchInput.value.trim()) && !selectedPlaylistName) {
    lastRenderedHomeCountry = cCode;
    fetchMusicTracks('', 'all');
  }
}

(function initDjLocaleDetection() {
  applyDjChatLocale(window.__pplClientLocale || { lang: window.__pplUiLang || 'pt', country: 'BR' });
  window.addEventListener('ppl-locale-ready', (ev) => {
    if (ev && ev.detail) applyDjChatLocale(ev.detail);
  });
  if (typeof fetch === 'function') {
    const forced = (window.__pplUiLangForced && window.__pplUiLang) ? ('?ui_lang=' + encodeURIComponent(window.__pplUiLang)) : '';
    fetch('/api/client-locale' + forced, { cache: 'no-store' })
      .then((r) => r.ok ? r.json() : null)
      .then((loc) => { if (loc && loc.ok) applyDjChatLocale(loc); })
      .catch(() => {});
  }
})();

function appendDjChatMessage(role, text, options, isWelcome = false) {
  if (!spDjChatMessages) return;
  const msgEl = document.createElement('div');
  msgEl.className = `sp-dj-msg ${role}`;
  if (isWelcome) msgEl.setAttribute('data-dj-welcome', '1');

  const avatarEl = document.createElement('span');
  avatarEl.className = 'sp-dj-msg-avatar';
  avatarEl.textContent = role === 'dj' ? '🎧' : '👤';

  const bubbleEl = document.createElement('div');
  bubbleEl.className = 'sp-dj-msg-bubble';
  const textNode = document.createElement('div');
  textNode.textContent = text;
  bubbleEl.appendChild(textNode);

  if (role === 'dj' && Array.isArray(options) && options.length) {
    const localSelected = [];
    const row = document.createElement('div');
    row.className = 'sp-dj-options';

    const actionsRow = document.createElement('div');
    actionsRow.className = 'sp-dj-mixer-actions';
    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'sp-dj-mixer-play-btn';
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'sp-dj-mixer-clear-btn';

    const refreshInlineMixActions = () => {
      const pack = getDjUiPack();
      clearBtn.textContent = pack.clear;
      if (localSelected.length > 0) {
        actionsRow.classList.add('has-selection');
        playBtn.textContent = localSelected.length === 1
          ? pack.playSingle(localSelected[0])
          : pack.playMix(localSelected);
      } else {
        actionsRow.classList.remove('has-selection');
      }
    };

    options.forEach((label) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sp-dj-option';
      btn.textContent = label;
      btn.addEventListener('click', () => {
        const idx = localSelected.findIndex((g) => g.toLowerCase() === String(label).toLowerCase());
        if (idx >= 0) {
          localSelected.splice(idx, 1);
          btn.style.borderColor = '';
          btn.style.background = '';
        } else {
          if (localSelected.length >= 4) localSelected.shift();
          localSelected.push(label);
          btn.style.borderColor = '#22c55e';
          btn.style.background = 'rgba(34, 197, 94, 0.28)';
        }
        refreshInlineMixActions();
        spDjChatMessages.scrollTop = spDjChatMessages.scrollHeight;
      });
      row.appendChild(btn);
    });

    clearBtn.addEventListener('click', () => {
      localSelected.length = 0;
      row.querySelectorAll('.sp-dj-option').forEach((b) => {
        b.style.borderColor = '';
        b.style.background = '';
      });
      refreshInlineMixActions();
    });

    playBtn.addEventListener('click', () => {
      if (!localSelected.length || !spDjChatForm || !spDjChatInput) return;
      const chosen = localSelected.slice();
      spDjChatForm._pendingMixGenres = chosen;
      spDjChatInput.value = chosen.length > 1 ? `Mix: ${chosen.join(' + ')}` : chosen[0];
      if (typeof spDjChatForm.requestSubmit === 'function') spDjChatForm.requestSubmit();
    });

    actionsRow.appendChild(playBtn);
    actionsRow.appendChild(clearBtn);
    bubbleEl.appendChild(row);
    bubbleEl.appendChild(actionsRow);
  }

  msgEl.appendChild(avatarEl);
  if (role === 'user') {
    const contentWrap = document.createElement('div');
    contentWrap.className = 'sp-dj-msg-content';
    contentWrap.appendChild(bubbleEl);

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'sp-dj-msg-edit-btn';
    const pack = getDjUiPack();
    editBtn.textContent = `✎ ${pack.editMsg || 'Editar'}`;
    editBtn.title = pack.editMsgTitle || 'Editar e reenviar mensagem';
    editBtn.setAttribute('aria-label', editBtn.title);
    editBtn.addEventListener('click', () => {
      if (!spDjChatInput || spDjChatInput.disabled) return;
      const wasEditing = msgEl.classList.contains('is-editing');
      if (spDjChatMessages) {
        spDjChatMessages.querySelectorAll('.sp-dj-msg.is-editing').forEach((el) => el.classList.remove('is-editing'));
      }
      if (wasEditing) {
        spDjChatInput.value = '';
        return;
      }
      msgEl.classList.add('is-editing');
      spDjChatInput.value = String(text || '');
      spDjChatInput.focus();
      try {
        const len = spDjChatInput.value.length;
        spDjChatInput.setSelectionRange(len, len);
      } catch (e) {}
    });
    contentWrap.appendChild(editBtn);
    msgEl.appendChild(contentWrap);
  } else {
    msgEl.appendChild(bubbleEl);
  }
  spDjChatMessages.appendChild(msgEl);

  // Auto scroll para a última mensagem
  spDjChatMessages.scrollTop = spDjChatMessages.scrollHeight;
}

function djPlaylistCount() {
  const input = document.getElementById('sp-dj-track-count');
  const n = parseInt(input && input.value, 10);
  if (!Number.isFinite(n)) return 10;
  return Math.max(1, Math.min(200, n));
}

// Desbloqueia o elemento <audio> sincronamente dentro de um gesto do usuário (clique/submit/voz)
// para que playTrackAtIndex(0) após o await de /api/dj-chat não seja bloqueado pela política de autoplay.
const SILENT_WAV_DATA_URI = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
function unlockAudioForAutoplay() {
  try {
    if (typeof resumeMusicEqContext === 'function') resumeMusicEqContext();
    if (!spotifyPreviewAudio) return;
    if (!spotifyPreviewAudio.paused && !spotifyPreviewAudio.ended) return;
    const hadSrc = Boolean(spotifyPreviewAudio.getAttribute('src'));
    const prevMuted = spotifyPreviewAudio.muted;
    if (!hadSrc) {
      spotifyPreviewAudio.muted = true;
      spotifyPreviewAudio.src = SILENT_WAV_DATA_URI;
      const up = spotifyPreviewAudio.play();
      if (up && typeof up.then === 'function') {
        up.then(() => {
          if (spotifyPreviewAudio.src === SILENT_WAV_DATA_URI) {
            spotifyPreviewAudio.pause();
            spotifyPreviewAudio.removeAttribute('src');
            spotifyPreviewAudio.muted = prevMuted;
          }
        }).catch(() => {
          if (spotifyPreviewAudio.src === SILENT_WAV_DATA_URI) {
            spotifyPreviewAudio.removeAttribute('src');
            spotifyPreviewAudio.muted = prevMuted;
          }
        });
      }
    }
  } catch (e) { swallowed(e, 'musica:unlockAudioForAutoplay'); }
}

if (spDjChatForm && spDjChatInput) {
  spDjChatForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const message = spDjChatInput.value.trim();
    if (!message) return;

    // Desbloqueia o player de áudio sincronamente durante o gesto de envio do usuário
    unlockAudioForAutoplay();

    // Limpa eventual marcação de edição antes de enviar o texto atualizado
    if (spDjChatMessages) {
      spDjChatMessages.querySelectorAll('.sp-dj-msg.is-editing').forEach((el) => el.classList.remove('is-editing'));
    }

    // Adiciona a mensagem do usuário no chat
    appendDjChatMessage('user', message);
    djChatHistory.push({ role: 'user', content: message });
    saveClientDjHistory();
    spDjChatInput.value = '';
    spDjChatInput.disabled = true;
    if (btnSpDjSend) btnSpDjSend.disabled = true;

    // Placeholder de carregamento do DJ no idioma do país detectado
    const uiPackNow = getDjUiPack();
    const loadingMsgEl = document.createElement('div');
    loadingMsgEl.className = 'sp-dj-msg dj loading';
    loadingMsgEl.innerHTML = `
      <span class="sp-dj-msg-avatar">🎧</span>
      <div class="sp-dj-msg-bubble" style="opacity: 0.8; font-style: italic;">
        ${uiPackNow.loading}
      </div>
    `;
    spDjChatMessages.appendChild(loadingMsgEl);
    spDjChatMessages.scrollTop = spDjChatMessages.scrollHeight;

    try {
      const excludeTitles = getSessionExcludeTitles();
      const requestedCount = djPlaylistCount();
      const mixGenresToSend = Array.isArray(spDjChatForm._pendingMixGenres) ? spDjChatForm._pendingMixGenres.slice() : [];
      spDjChatForm._pendingMixGenres = [];
      const response = await window.torBrowserAPI.chatDjPapaleguas(message, djChatHistory, excludeTitles, requestedCount, mixGenresToSend);
      if (loadingMsgEl.parentNode) {
        loadingMsgEl.remove();
      }
      if (response && response.locale) {
        applyDjChatLocale(response.locale);
      }

      if (response && response.success) {
        const reply = response.reply || uiPackNow.welcome;
        appendDjChatMessage('dj', reply, response.suggestions);
        djChatHistory.push({ role: 'dj', content: reply });
        saveClientDjHistory();
        if (response.playMusic !== false && mixGenresToSend.length > 0) {
          djSelectedMixGenres = [];
          renderDjGenreMixer();
        }

        const targetCount = (Number.isFinite(Number(response.requestedCount)) && Number(response.requestedCount) > 0)
          ? Math.max(1, Math.min(200, Number(response.requestedCount)))
          : requestedCount;
        const allowPlayback = response.playMusic !== false;
        let tracksToPlay = (allowPlayback && response.results && response.results.length > 0) ? response.results.slice(0, targetCount) : [];
        let finalPlaylistName = response.playlistName || 'Playlist do DJ';

        // Só busca fallback se o DJ confirmou que entendeu o pedido de música (nunca toca às cegas sem conhecer a música!)
        if (allowPlayback && !tracksToPlay.length && response.understood) {
          try {
            const cleanQuery = message
              .replace(/^(dj papaleguas|dj papaléguas|papaleguas|dj)\s+/i, '')
              .replace(/^(toca|tocar|toque|play|põe|poe|coloca|solta|reproduz|quero ouvir|quero escutar|quero|me toca|bota)\s+/i, '')
              .replace(/^\s*(pra|para)\s+(mim|gente|nós|nos)\s+/i, '')
              .replace(/^\s*(uma|um|umas|uns)\s+(música|musica|som|playlist)\s+(de|do|da)?\s*/i, '')
              .trim();
            if (cleanQuery && cleanQuery.length >= 2) {
              const [plRes, trRes] = await Promise.all([
                window.torBrowserAPI.searchPlaylists ? window.torBrowserAPI.searchPlaylists(cleanQuery) : Promise.resolve({ results: [] }),
                window.torBrowserAPI.searchMusic ? window.torBrowserAPI.searchMusic(cleanQuery, Math.min(100, Math.max(24, targetCount))) : Promise.resolve({ results: [] })
              ]);
              const collected = [];
              const seenKeys = new Set();
              const addUnique = (items, reason) => {
                (items || []).forEach(t => {
                  if (!t || !t.title || collected.length >= targetCount) return;
                  const k = (String(t.title || '').toLowerCase().trim()) + '|' + (String(t.artist || '').toLowerCase().trim());
                  if (seenKeys.has(k)) return;
                  seenKeys.add(k);
                  collected.push({ ...t, aiReason: t.aiReason || reason });
                });
              };
              if (plRes && plRes.results && plRes.results.length > 0) {
                const maxPls = targetCount > 50 ? 4 : 2;
                const chosenPls = plRes.results.slice(0, maxPls);
                const plPacks = await Promise.all(
                  chosenPls.map(pl => window.torBrowserAPI.getPlaylistTracks(pl.id).catch(() => ({ tracks: [] })))
                );
                plPacks.forEach((plData, idx) => {
                  const plTitle = (chosenPls[idx] && chosenPls[idx].title) || cleanQuery;
                  addUnique(plData && plData.tracks, '🎧 Playlist: ' + plTitle);
                });
                if (collected.length > 0) {
                  finalPlaylistName = chosenPls[0].title || cleanQuery;
                }
              }
              if (collected.length < targetCount && trRes && trRes.results && trRes.results.length > 0) {
                addUnique(trRes.results, '🎯 Pedido: ' + cleanQuery);
              }
              tracksToPlay = collected.slice(0, targetCount);
            }
          } catch (eFallback) {
            console.warn('Fallback no buscador do DJ:', eFallback);
          }
        }

        const shouldPlay = tracksToPlay.length > 0;
        if (shouldPlay) {
          musicPausedForVoice = false;
          registerSessionTracks(tracksToPlay);
          renderSpotifySearchResults(tracksToPlay, message, `🎧 DJ Papaléguas: ${reply}`, finalPlaylistName);
          playTrackAtIndex(0);
          if (spTrackList) {
            spTrackList.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          }
        } else {
          resumeMusicAfterVoice();
        }
      } else {
        appendDjChatMessage('dj', (response && response.reply) || uiPackNow.errRetry);
        resumeMusicAfterVoice();
      }
    } catch (err) {
      console.error('Erro ao enviar pedido para o DJ Papaléguas:', err);
      if (loadingMsgEl.parentNode) {
        loadingMsgEl.remove();
      }
      appendDjChatMessage('dj', uiPackNow.errConn);
      resumeMusicAfterVoice();
    } finally {
      spDjChatInput.disabled = false;
      if (btnSpDjSend) btnSpDjSend.disabled = false;
      const isMobile = window.innerWidth <= 768 || ('ontouchstart' in window);
      if (!isMobile) {
        spDjChatInput.focus();
      } else {
        spDjChatInput.blur();
      }
    }
  });
}

// ============================================================================
// RECONHECIMENTO DE VOZ (MICROFONE) PARA PEDIR MÚSICAS AO DJ E BUSCA
// ============================================================================
// ============================================================================
// RECONHECIMENTO DE VOZ (MICROFONE) COM OPENAI WHISPER & DETECÇÃO DE SILÊNCIO
// ============================================================================
let activeVoiceSession = null;
let musicPausedForVoice = false;

function pauseMusicForVoice() {
  musicPausedForVoice = false;
  try {
    if (spotifyPreviewAudio && !spotifyPreviewAudio.paused && !spotifyPreviewAudio.ended) {
      spotifyPreviewAudio.pause();
      if (typeof updateBottomPlayerState === 'function') updateBottomPlayerState(false);
      musicPausedForVoice = true;
    }
  } catch (e) { swallowed(e, 'musica:pauseMusicForVoice@5933'); }
}

function resumeMusicAfterVoice() {
  if (!musicPausedForVoice) return;
  musicPausedForVoice = false;
  try {
    if (spotifyPreviewAudio && spotifyPreviewAudio.src && spotifyPreviewAudio.paused) {
      const playp = spotifyPreviewAudio.play();
      if (playp && typeof playp.catch === 'function') playp.catch(() => {});
      if (typeof updateBottomPlayerState === 'function') updateBottomPlayerState(true);
    }
  } catch (e) { swallowed(e, 'musica:resumeMusicAfterVoice@5945'); }
}

async function startVoiceInput({ buttonEl, inputEl, onResultSubmit, placeholderMsg }) {
  // Reconhecimento de Voz Próprio do Papaléguas Música & IA DJ (independente: APK Nativo + Whisper Local /api/whisper?context=musica + Web Speech)
  if (activeVoiceSession) {
    if (activeVoiceSession.buttonEl === buttonEl) {
      activeVoiceSession.stop();
      return;
    } else {
      activeVoiceSession.cancel();
    }
  }

  pauseMusicForVoice();

  // Desfoca qualquer campo ativo para garantir que o teclado do celular NÃO apareça durante a fala
  if (document.activeElement && typeof document.activeElement.blur === 'function') {
    document.activeElement.blur();
  }
  if (inputEl && typeof inputEl.blur === 'function') {
    inputEl.blur();
  }

  const prevPlaceholder = inputEl ? inputEl.placeholder : '';
  const originalTitle = buttonEl ? buttonEl.title : '';

  // 0. APK Android Nativo (RecognizerIntent direto via ponte do app pai)
  try {
    const androidBridge = (window.PapaleguasAndroid && typeof window.PapaleguasAndroid.startVoiceRecognition === 'function')
      ? window.PapaleguasAndroid
      : (window.parent && window.parent !== window && window.parent.PapaleguasAndroid
          && typeof window.parent.PapaleguasAndroid.startVoiceRecognition === 'function'
          ? window.parent.PapaleguasAndroid : null);
    if (androidBridge && (typeof androidBridge.supportsNativeVoice !== 'function' || androidBridge.supportsNativeVoice())) {
      if (buttonEl) buttonEl.classList.add('listening');
      if (inputEl) inputEl.placeholder = placeholderMsg || '🎙️ Ouvindo... Fale a música ou pedido para o DJ!';
      const nativeResult = await new Promise((resolve) => {
        const reqId = 'mus_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
        const timer = setTimeout(() => {
          window.removeEventListener('message', onMsg);
          resolve({ unavailable: true });
        }, 25000);
        const onMsg = (ev) => {
          const d = ev && ev.data;
          if (!d || d.type !== 'ppl-native-voice-response' || d.reqId !== reqId) return;
          clearTimeout(timer);
          window.removeEventListener('message', onMsg);
          resolve({ text: String(d.transcript || '').trim(), err: String(d.errorCode || '') });
        };
        window.addEventListener('message', onMsg);
        window.parent.postMessage({
          type: 'ppl-native-voice-request',
          reqId,
          lang: 'pt-BR',
          prompt: (placeholderMsg || 'Fale a música, cantor ou pedido para o DJ...').replace(/^🎙️\s*/, '')
        }, '*');
      });
      if (!nativeResult.unavailable) {
        if (buttonEl) buttonEl.classList.remove('listening');
        if (inputEl) inputEl.placeholder = prevPlaceholder;
        if (nativeResult.text) {
          if (inputEl) inputEl.value = nativeResult.text;
          if (typeof onResultSubmit === 'function') onResultSubmit(nativeResult.text);
          else resumeMusicAfterVoice();
        } else {
          resumeMusicAfterVoice();
        }
        return;
      }
      if (buttonEl) buttonEl.classList.remove('listening');
    }
  } catch (e) {}

  // 1. Captura própria de áudio de alta fidelidade com MediaRecorder + /api/whisper?context=musica (Whisper Local 100% gratuito)
  if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia && typeof MediaRecorder !== 'undefined') {
    try {
      const mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: false, // evita cortar voz mansa ou inicial
          autoGainControl: true
        },
        video: false
      });

      let mimeType = '';
      if (typeof MediaRecorder.isTypeSupported === 'function') {
        const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];
        for (let i = 0; i < candidates.length; i++) {
          if (MediaRecorder.isTypeSupported(candidates[i])) { mimeType = candidates[i]; break; }
        }
      }

      const mediaRecorder = mimeType ? new MediaRecorder(mediaStream, { mimeType }) : new MediaRecorder(mediaStream);
      const audioChunks = [];

      mediaRecorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) audioChunks.push(e.data);
      };

      let audioCtx = null;
      let analyser = null;
      let animFrameId = null;
      let silenceTimer = null;
      let maxTimer = null;
      let isStopping = false;
      let hasSpoken = false;

      // Medidor de áudio para detecção automática de silêncio
      try {
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (AudioContextClass) {
          audioCtx = new AudioContextClass();
          if (audioCtx.state === 'suspended') {
            await audioCtx.resume().catch(() => {});
          }
          const source = audioCtx.createMediaStreamSource(mediaStream);
          analyser = audioCtx.createAnalyser();
          analyser.fftSize = 512;
          source.connect(analyser);
        }
      } catch (e) {
        console.warn('[VOICE] AudioContext não inicializado:', e);
      }

      const cleanup = () => {
        if (animFrameId) cancelAnimationFrame(animFrameId);
        if (silenceTimer) clearTimeout(silenceTimer);
        if (maxTimer) clearTimeout(maxTimer);
        if (mediaStream) {
          mediaStream.getTracks().forEach(track => track.stop());
        }
        if (audioCtx && audioCtx.state !== 'closed') {
          try { audioCtx.close(); } catch(e) { swallowed(e, 'musica:cleanup@6032'); }
        }
        if (buttonEl) {
          buttonEl.classList.remove('listening');
          buttonEl.title = originalTitle;
        }
        activeVoiceSession = null;
      };

      const finishAndTranscribe = () => {
        if (isStopping) return;
        isStopping = true;

        if (inputEl) {
          inputEl.placeholder = '⏳ Transcrevendo sua voz com IA...';
        }

        mediaRecorder.onstop = async () => {
          cleanup();

          if (audioChunks.length === 0) {
            if (inputEl) inputEl.placeholder = prevPlaceholder;
            resumeMusicAfterVoice();
            return;
          }

          const audioBlob = new Blob(audioChunks, { type: mimeType || 'audio/webm' });
          console.log(`[VOICE] Enviando áudio para Whisper: ${audioBlob.size} bytes`);

          if (audioBlob.size < 900) {
            if (inputEl) {
              inputEl.placeholder = '⚠️ Áudio muito curto. Fale novamente.';
              setTimeout(() => { if (inputEl.placeholder.includes('muito curto')) inputEl.placeholder = prevPlaceholder; }, 2500);
            }
            resumeMusicAfterVoice();
            return;
          }

          try {
            const isElectron = !!(window.torBrowserAPI && window.torBrowserAPI.isElectron);
            const baseUrl = (isElectron && window.location.protocol === 'file:') ? 'http://localhost:8080' : '';
            const res = await fetch(baseUrl + '/api/whisper?context=musica', {
              method: 'POST',
              headers: { 'Content-Type': mimeType || mediaRecorder.mimeType || 'audio/webm', 'X-Voice-Context': 'musica' },
              body: audioBlob
            });

            const data = await res.json();
            console.log('[VOICE] Transcrição recebida:', data);

            if (data && data.text && data.text.trim().length > 0) {
              const spokenText = data.text.trim();
              if (inputEl) {
                inputEl.value = spokenText;
                inputEl.placeholder = prevPlaceholder;
              }
              if (typeof onResultSubmit === 'function') {
                onResultSubmit(spokenText);
              } else {
                resumeMusicAfterVoice();
              }
            } else {
              if (inputEl) {
                inputEl.placeholder = '⚠️ Não consegui entender. Tente falar mais perto.';
                setTimeout(() => { if (inputEl.placeholder.includes('Não consegui')) inputEl.placeholder = prevPlaceholder; }, 3000);
              }
              resumeMusicAfterVoice();
            }
          } catch (err) {
            console.error('[VOICE] Erro na transcrição Whisper:', err);
            if (inputEl) {
              inputEl.placeholder = '⚠️ Falha ao conectar ao serviço de voz.';
              setTimeout(() => { if (inputEl.placeholder.includes('Falha ao')) inputEl.placeholder = prevPlaceholder; }, 3000);
            }
            resumeMusicAfterVoice();
          }
        };

        try {
          mediaRecorder.stop();
        } catch (e) {
          console.warn('[VOICE] Erro ao parar mediaRecorder:', e);
          cleanup();
          if (inputEl) inputEl.placeholder = prevPlaceholder;
        }
      };

      activeVoiceSession = {
        buttonEl,
        inputEl,
        stop: () => finishAndTranscribe(),
        cancel: () => {
          isStopping = true;
          try { mediaRecorder.stop(); } catch(e) { swallowed(e, 'musica:cancel@6124'); }
          cleanup();
          if (inputEl) inputEl.placeholder = prevPlaceholder;
          resumeMusicAfterVoice();
        }
      };

      if (buttonEl) {
        buttonEl.classList.add('listening');
        buttonEl.title = '🎙️ Gravando voz... Clique para parar e enviar!';
      }
      if (inputEl) {
        inputEl.placeholder = placeholderMsg || '🎙️ Ouvindo... Fale agora! (Clique no mic para parar)';
      }

      mediaRecorder.start(100);

      // Detecção de atividade de voz e parada por silêncio após a fala
      if (analyser) {
        const dataArray = new Uint8Array(analyser.fftSize);
        const checkVolume = () => {
          if (isStopping) return;
          analyser.getByteTimeDomainData(dataArray);

          let sum = 0;
          for (let i = 0; i < dataArray.length; i++) {
            sum += Math.abs(dataArray[i] - 128);
          }
          const volume = sum / dataArray.length;

          if (volume > 1.8) {
            hasSpoken = true;
            if (silenceTimer) {
              clearTimeout(silenceTimer);
              silenceTimer = null;
            }
          } else if (hasSpoken) {
            if (!silenceTimer) {
              silenceTimer = setTimeout(() => {
                finishAndTranscribe();
              }, 1400); // 1.4s de silêncio após ter começado a falar conclui automaticamente
            }
          }

          animFrameId = requestAnimationFrame(checkVolume);
        };
        animFrameId = requestAnimationFrame(checkVolume);
      }

      // Timeout máximo de gravação (8 segundos)
      maxTimer = setTimeout(() => {
        if (!isStopping) {
          console.log('[VOICE] Tempo limite de gravação atingido.');
          finishAndTranscribe();
        }
      }, 8000);

      return;

    } catch (micErr) {
      console.warn('[VOICE] getUserMedia falhou, tentando fallback nativo:', micErr);
    }
  }

  // 2. Fallback: Web Speech API nativo (caso getUserMedia não esteja acessível)
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (SpeechRec) {
    try {
      const rec = new SpeechRec();
      rec.lang = 'pt-BR';
      rec.continuous = false;
      rec.interimResults = false;

      if (buttonEl) buttonEl.classList.add('listening');
      if (inputEl) inputEl.placeholder = '🎙️ Ouvindo... Fale agora!';

      rec.onresult = (e) => {
        if (!e.results || e.results.length === 0) return;
        const transcript = e.results[0][0].transcript;
        if (inputEl) {
          inputEl.value = transcript;
          inputEl.placeholder = prevPlaceholder;
        }
        if (typeof onResultSubmit === 'function' && transcript.trim()) {
          rec._djSubmitted = true;
          onResultSubmit(transcript.trim());
        } else {
          resumeMusicAfterVoice();
        }
      };

      rec.onerror = (e) => {
        console.warn('[VOICE] Erro no SpeechRecognition fallback:', e.error);
        if (buttonEl) buttonEl.classList.remove('listening');
        if (inputEl) inputEl.placeholder = prevPlaceholder;
        activeVoiceSession = null;
        if (!rec._djSubmitted) resumeMusicAfterVoice();
      };

      rec.onend = () => {
        if (buttonEl) buttonEl.classList.remove('listening');
        if (inputEl) inputEl.placeholder = prevPlaceholder;
        activeVoiceSession = null;
        if (!rec._djSubmitted) resumeMusicAfterVoice();
      };

      activeVoiceSession = {
        buttonEl,
        inputEl,
        stop: () => { try { rec.stop(); } catch(e) { swallowed(e, 'musica:stop@6233'); } },
        cancel: () => {
          try { rec.abort(); } catch(e) { swallowed(e, 'musica:cancel@6235'); }
          resumeMusicAfterVoice();
        }
      };

      rec.start();
      return;
    } catch(err) {
      console.warn('[VOICE] Erro ao iniciar SpeechRec:', err);
    }
  }

  resumeMusicAfterVoice();
  alert("Não foi possível acessar o microfone. Verifique as permissões de áudio no sistema ou navegador.");
  if (buttonEl) buttonEl.classList.remove('listening');
  if (inputEl) inputEl.placeholder = prevPlaceholder;
}

// Microfone do Chat do DJ Papaléguas
if (btnSpDjMic) {
  btnSpDjMic.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    // Garante que o input perca o foco imediatamente para o teclado do celular não subir
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
    if (spDjChatInput) spDjChatInput.blur();

    // Garante que o painel de chat do DJ esteja visível ao pedir por voz SEM focar o input para não abrir o teclado
    toggleDjChat(true, false);
    startVoiceInput({
      buttonEl: btnSpDjMic,
      inputEl: spDjChatInput,
      placeholderMsg: '🎙️ Ouvindo... Diga os ritmos ou artistas para misturar!',
      onResultSubmit: (spokenText) => {
        if (spDjChatInput) spDjChatInput.blur();
        if (spDjChatForm) {
          spDjChatForm.dispatchEvent(new Event('submit', { cancelable: true }));
        }
      }
    });
  });
}

// Microfone da Barra de Busca Superior
if (btnSpSearchMic) {
  btnSpSearchMic.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
    if (spotifySearchInput) spotifySearchInput.blur();
    startVoiceInput({
      buttonEl: btnSpSearchMic,
      inputEl: spotifySearchInput,
      placeholderMsg: '🎙️ Ouvindo... Fale a música, cantor ou gênero!',
      onResultSubmit: (spokenText) => {
        if (spotifySearchInput) spotifySearchInput.blur();
        if (typeof performMusicSearch === 'function') {
          performMusicSearch(spokenText);
        }
      }
    });
  });
}

// Microfone do Modal de Adicionar Músicas à Playlist
const btnSpRelatedMic = document.getElementById('btn-sp-related-mic');
const spRelatedSearchInputEl = document.getElementById('sp-related-search-input');
if (btnSpRelatedMic && spRelatedSearchInputEl) {
  btnSpRelatedMic.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    spRelatedSearchInputEl.blur();
    startVoiceInput({
      buttonEl: btnSpRelatedMic,
      inputEl: spRelatedSearchInputEl,
      placeholderMsg: '🎙️ Ouvindo... Fale a música ou cantor para adicionar!',
      onResultSubmit: (spokenText) => {
        spRelatedSearchInputEl.blur();
        searchAndRenderRelatedTracks(spokenText);
        resumeMusicAfterVoice();
      }
    });
  });
}


// Restaura mensagens do histórico isolado deste cliente no chat do DJ
if (Array.isArray(djChatHistory) && djChatHistory.length > 0) {
  djChatHistory.forEach(msg => {
    if (msg.role && msg.content) {
      appendDjChatMessage(msg.role, msg.content);
    }
  });
}


// ============================================================================
// EXECUÇÃO DE COMANDOS DE MÚSICA / DJ PAPALÉGUAS
// ============================================================================
async function executeMusicQuery(query, autoplay = true) {
  if (!query || !query.trim()) {
    performMusicSearch('', 'all');
    return;
  }

  let cleanQuery = query.trim();
  // Normaliza termos comuns de pedidos gospel
  if (cleanQuery.toLowerCase() === 'gospel' || cleanQuery.toLowerCase() === 'louvor') {
    cleanQuery = 'musica gospel';
  }

  console.log("[DJ PAPALÉGUAS] Executando som:", cleanQuery, "Autoplay:", autoplay);

  if (spotifySearchInput) {
    spotifySearchInput.value = cleanQuery;
    spotifySearchInput.placeholder = `Tocando no DJ Papaléguas: ${cleanQuery}...`;
  }

  // Notificação no chat do DJ Papaléguas
  appendDjChatMessage('dj', `🎧 DJ Papaléguas na área! Soltando os melhores sucessos de "${cleanQuery}" para você agora! 🔥`);

  if (spAiBanner && spAiBannerStatus && spAiBannerDesc) {
    spAiBanner.classList.remove('hidden');
    spAiBannerStatus.textContent = `DJ Papaléguas • Ao Vivo`;
    spAiBannerDesc.textContent = `Tocando agora os melhores sucessos de "${cleanQuery}"...`;
  }

  if (spTrackList) {
    spTrackList.innerHTML = `<div class="sp-search-placeholder">🎧 DJ Papaléguas mixando "${cleanQuery}"...</div>`;
  }

  try {
    let tracks = [];
    
    // 1. Recomendações inteligentes da IA
    if (window.torBrowserAPI && window.torBrowserAPI.getAiMusicRecommendations) {
      const excludeTitles = typeof getSessionExcludeTitles === 'function' ? getSessionExcludeTitles() : [];
      const res = await window.torBrowserAPI.getAiMusicRecommendations(cleanQuery, 'all', excludeTitles);
      if (res && res.success && res.results && res.results.length > 0) {
        tracks = res.results;
      }
    }

    // 2. Busca abrangente (SearchAll)
    if (tracks.length === 0 && window.torBrowserAPI && window.torBrowserAPI.searchAll) {
      const allRes = await window.torBrowserAPI.searchAll(cleanQuery);
      if (allRes && allRes.success && allRes.results && allRes.results.length > 0) {
        tracks = allRes.results;
      }
    }

    // 3. Busca de músicas (SearchMusic Electron)
    if (tracks.length === 0 && window.torBrowserAPI && window.torBrowserAPI.searchMusic) {
      const musicRes = await window.torBrowserAPI.searchMusic(cleanQuery);
      if (musicRes && musicRes.success && musicRes.results && musicRes.results.length > 0) {
        tracks = musicRes.results;
      }
    }

    // 4. Busca HTTP nativa (Web / Celular / PWA via /api/search)
    if (tracks.length === 0) {
      try {
        const resp = await fetch(`/api/search?q=${encodeURIComponent(cleanQuery)}`);
        if (resp.ok) {
          const data = await resp.json();
          if (data && data.success && Array.isArray(data.results) && data.results.length > 0) {
            tracks = data.results;
          }
        }
      } catch (e) {}
    }

    if (tracks.length > 0) {
      if (typeof registerSessionTracks === 'function') registerSessionTracks(tracks);
      const isPlaylistMode = new URLSearchParams(window.location.search).get('mode') === 'playlist';
      const headerTitle = isPlaylistMode
        ? `🎧 Playlist ${cleanQuery} • DJ Papaléguas IA`
        : `🎧 DJ Papaléguas: Tocando ${cleanQuery}`;
      renderSpotifySearchResults(tracks, cleanQuery, headerTitle, cleanQuery);

      if (autoplay) {
        setTimeout(() => {
          playTrackAtIndex(0);
        }, 200);
      }
    } else {
      performMusicSearch(cleanQuery, 'all');
    }
  } catch (err) {
    console.error("Erro ao executar busca no DJ Papaléguas:", err);
    performMusicSearch(cleanQuery, 'all');
  }
}

// Escuta mensagens recebidas do navegador
window.addEventListener('message', (ev) => {
  if (ev.data && ev.data.type === 'play-dj-music') {
    executeMusicQuery(ev.data.query, ev.data.autoplay !== false);
  }
});

// ============================================================================
// INICIALIZAÇÃO - PAPALÉGUAS MUSIC
// ============================================================================
window.addEventListener('DOMContentLoaded', async () => {
  // Reconcilia e restaura playlists e músicas salvas no aparelho / downloads
  await restoreAndSyncPlaylistsOnStartup();

  // Em telas menores (smartphones/celulares), recolhe o chat do DJ por padrão
  // para que o mini player e a lista de músicas fiquem imediatamente visíveis
  if (window.innerWidth <= 768 && spDjChatContainer) {
    spDjChatContainer.classList.add('collapsed');
  }

  // Verifica se a URL trouxe um comando de música (?q=gospel&autoplay=1)
  const params = new URLSearchParams(window.location.search);
  const q = params.get('q') || params.get('play') || params.get('dj') || params.get('search') || '';
  const autoplay = params.get('autoplay') !== '0';
  try {
    if (window.location.pathname.includes('musica.html')) {
      window.history.replaceState({}, '', '/musica');
    }
  } catch (e) { swallowed(e, 'musica:top@6423'); }

  if (q && q.trim()) {
    executeMusicQuery(q.trim(), autoplay);
  } else {
    // Atualiza contadores das playlists salvas no botão sem desviar da tela principal
    checkAndLoadDownloadedOnStartup();
    // Sempre abre o Papaléguas Music com a aba 'Tudo' selecionada e com playlists online + sucessos
    setMusicCategory('all');
    if (typeof performMusicSearch === 'function') {
      performMusicSearch('', 'all');
    }
  }

  // Ativa a rolagem infinita por gênero musical / busca
  if (typeof setupInfiniteScroll === 'function') {
    setupInfiniteScroll();
  }

  // Inicializa botões do banner de playlist ativa
  const btnTargetView = document.getElementById('btn-sp-target-view');
  const btnTargetDone = document.getElementById('btn-sp-target-done');
  if (btnTargetView) {
    btnTargetView.addEventListener('click', () => {
      const target = getActiveTargetPlaylist();
      if (target) loadSavedFavorite(target, 'disk');
    });
  }
  if (btnTargetDone) {
    btnTargetDone.addEventListener('click', () => {
      const target = getActiveTargetPlaylist();
      setActiveTargetPlaylist('');
      showDownloadNotice(target ? `Playlist "${target}" concluída!` : 'Modo de adição concluído.');
    });
  }
  updateActiveTargetPlaylistBanner();

  // ==========================================================================
  // MINI PLAYER FLUTUANTE, ARRASTÁVEL E MINIMIZÁVEL
  // ==========================================================================
  const dragHandle = document.getElementById('sp-drag-handle');
  const btnMiniToggle = document.getElementById('btn-sp-mini-toggle');
  const miniTrackInfo = document.getElementById('sp-mini-track-info');

  let isDragging = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let initialLeft = 0;
  let initialTop = 0;

  function togglePlayerMinimize(forceState) {
    if (!spBottomPlayer) return;
    const shouldMinimize = forceState !== undefined ? forceState : !spBottomPlayer.classList.contains('is-minimized');
    if (shouldMinimize) {
      if (typeof setMusicEqPanelOpen === 'function') setMusicEqPanelOpen(false);
      spBottomPlayer.classList.add('is-minimized');
      if (btnMiniToggle) {
        btnMiniToggle.title = 'Restaurar tamanho normal';
        btnMiniToggle.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>';
      }
    } else {
      // Restaura o tamanho normal original no cabeçalho
      spBottomPlayer.classList.remove('is-minimized', 'is-floating');
      spBottomPlayer.style.removeProperty('position');
      spBottomPlayer.style.removeProperty('left');
      spBottomPlayer.style.removeProperty('top');
      spBottomPlayer.style.removeProperty('bottom');
      spBottomPlayer.style.removeProperty('right');
      spBottomPlayer.style.removeProperty('width');
      spBottomPlayer.style.removeProperty('height');
      spBottomPlayer.style.removeProperty('transition');
      if (btnMiniToggle) {
        btnMiniToggle.title = 'Minimizar';
        btnMiniToggle.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/></svg>';
      }
    }
  }

  window.togglePlayerMinimize = togglePlayerMinimize;

  if (btnMiniToggle) {
    btnMiniToggle.addEventListener('click', (e) => {
      e.stopPropagation();
      togglePlayerMinimize();
    });
  }

  // Mini player fixo no cabeçalho - Oculta alça de arraste
  if (dragHandle) {
    dragHandle.style.display = 'none';
  }

  // Clique no player: se estiver minimizado restaura para o tamanho normal; senão abre tela cheia
  if (spBottomPlayer) {
    spBottomPlayer.addEventListener('click', (e) => {
      // Não age se clicou nos botões de controle, play, seekbar ou equalizador
      if (e.target.closest('button') || e.target.closest('.sp-ctrl-btn') || e.target.closest('.sp-play-main-btn') || e.target.closest('#sp-player-progress-container') || e.target.closest('.sp-eq-panel')) {
        return;
      }

      // Se estiver minimizado (em bolha), restaura o tamanho normal imediatamente!
      if (spBottomPlayer.classList.contains('is-minimized')) {
        e.stopPropagation();
        togglePlayerMinimize(false);
        return;
      }

      // Se já está normal e clicou na barra livre, expande o player
      const spExpandedPlayer = document.getElementById('sp-expanded-player');
      if (spExpandedPlayer) spExpandedPlayer.classList.remove('hidden');
    });
  }

  // ============================================================================
  // SINCRONIZAÇÃO COM O MINI PLAYER GLOBAL ARRASTÁVEL DO NAVEGADOR
  // ============================================================================
  let lastBroadcastTime = 0;

  window.broadcastMusicState = function() {
    const bcList = window.playingTracksList || currentTracksList;
    const track = bcList && bcList[currentTrackIndex];
    const cur = spotifyPreviewAudio ? (spotifyPreviewAudio.currentTime || 0) : 0;
    const dur = spotifyPreviewAudio ? (spotifyPreviewAudio.duration || 0) : 0;
    const isPlaying = spotifyPreviewAudio ? (!spotifyPreviewAudio.paused && !spotifyPreviewAudio.ended) : false;

    const state = {
      type: 'music-state-update',
      isPlaying: isPlaying,
      track: track ? {
        id: track.id,
        title: track.title || 'Música Desconhecida',
        artist: track.artist || 'Papaléguas Music',
        cover: track.cover || 'papaleguas_logo.png',
        duration: dur || parseDurationSeconds(track.duration) || 0
      } : null,
      currentTime: cur,
      duration: dur || (track ? parseDurationSeconds(track.duration) : 0) || 0
    };

    try {
      localStorage.setItem('papaleguas_last_music_state', JSON.stringify(state));
    } catch(e) { swallowed(e, 'musica:top@6564'); }
    if (window.torBrowserAPI && window.torBrowserAPI.sendToHost) {
      window.torBrowserAPI.sendToHost('music-state-update', state);
    }
    try {
      window.postMessage(state, '*');
      if (window.parent && window.parent !== window) {
        window.parent.postMessage(state, '*');
      } else if (isNativeAndroidAppHost() && window.PapaleguasAndroid && state.track) {
        const origin = (window.location && window.location.origin && window.location.origin.indexOf('http') === 0)
          ? window.location.origin
          : 'https://papaleguas.app';
        let coverAbs = origin + '/icon-512.png';
        if (state.track.cover) {
          try { coverAbs = new URL(state.track.cover, origin).href; } catch (err) {}
        }
        window.PapaleguasAndroid.updateMediaState(JSON.stringify({
          title: state.track.title || 'Papaléguas Music',
          artist: state.track.artist || 'Papaléguas',
          album: 'Papaléguas Music',
          artworkUrl: coverAbs,
          isPlaying: !!state.isPlaying,
          positionSec: state.currentTime || 0,
          durationSec: state.duration || 0
        }));
      }
    } catch(e) { swallowed(e, 'musica:top@6573'); }
  };

  if (spotifyPreviewAudio) {
    const currentTrackForSession = () => {
      const list = window.playingTracksList || currentTracksList;
      return list && list[currentTrackIndex];
    };

    musicDecks.forEach((deck) => {
      deck.addEventListener('timeupdate', () => {
        if (deck !== spotifyPreviewAudio) return;
        if (document.hidden || window.__papaIsHidden) return;
        const now = Date.now();
        if (now - lastBroadcastTime > 500) {
          lastBroadcastTime = now;
          window.broadcastMusicState();
        }
      });

      deck.addEventListener('play', () => {
        if (deck !== spotifyPreviewAudio) return;
        stopMediaKeepAlive();
        resumeMusicEqContext();
        if (!isCrossfading) setDeckOutputLevel(deck, 1.0);
        const t = currentTrackForSession();
        if (t) updateMediaSession(t, true);
        window.broadcastMusicState();
        try {
          if (!isMobileDevice) {
            ensureDjPipCanvas();
            if (djPipVideo && djPipVideo.paused) djPipVideo.play().catch(() => {});
          }
        } catch (e) { swallowed(e, 'musica:top@6601'); }
      });

      deck.addEventListener('pause', () => {
        if (deck !== spotifyPreviewAudio) return;
        if (window.__papaLeavingPage) return;
        if (deck.ended || mediaKeepAliveActive) return;
        const t = currentTrackForSession();
        if (t) {
          updateMediaSession(t, false);
        }
        window.broadcastMusicState();
      });

      deck.addEventListener('ended', () => {
        if (deck !== spotifyPreviewAudio) return;
        window.broadcastMusicState();
      });

      deck.addEventListener('ratechange', () => { if (deck === spotifyPreviewAudio) syncMediaSessionPosition(); });
      deck.addEventListener('seeked', () => { if (deck === spotifyPreviewAudio) syncMediaSessionPosition(); });
      deck.addEventListener('loadedmetadata', () => { if (deck === spotifyPreviewAudio) syncMediaSessionPosition(); });
      deck.addEventListener('durationchange', () => { if (deck === spotifyPreviewAudio) syncMediaSessionPosition(); });
    });
  }

  function refreshVisualProgressInstant() {
    if (!spotifyPreviewAudio) return;
    const dur = getEffectiveDuration();
    const cur = spotifyPreviewAudio.currentTime || 0;
    const curStr = formatTime(cur);
    if (spMiniCurTime) spMiniCurTime.textContent = curStr;
    if (spExpandedTimeCur) spExpandedTimeCur.textContent = curStr;
    if (spMiniBubbleBadge) spMiniBubbleBadge.textContent = curStr;
    if (dur > 0) {
      const pct = Math.min(100, Math.max(0, (cur / dur) * 100));
      if (spPlayerProgressBar) spPlayerProgressBar.style.width = `${pct}%`;
      if (spBottomPlayer) spBottomPlayer.style.setProperty('--sp-progress-pct', `${pct.toFixed(1)}%`);
      if (spExpandedFill) spExpandedFill.style.width = `${pct}%`;
      if (spExpandedThumb) spExpandedThumb.style.left = `${pct}%`;
      const durStr = formatTime(dur);
      if (spMiniDurTime) spMiniDurTime.textContent = durStr;
      if (spExpandedTimeDur) spExpandedTimeDur.textContent = durStr;
    }
  }

  // Ao voltar para o app (ou minimizar), mantém o estado consistente sem cortar crossfade ativo em segundo plano
  document.addEventListener('visibilitychange', () => {
    if (!spotifyPreviewAudio) return;
    if (!isCrossfading) {
      setDeckOutputLevel(spotifyPreviewAudio, 1.0);
    }
    if (!document.hidden && !spotifyPreviewAudio.paused && typeof resumeMusicEqContext === 'function') {
      resumeMusicEqContext();
    }
    const hasLoadedTrack = Boolean(spotifyPreviewAudio.src && (window.playingTracksList || currentTracksList) && (window.playingTracksList || currentTracksList)[currentTrackIndex]);
    const isPlaying = (!spotifyPreviewAudio.paused && !spotifyPreviewAudio.ended) || mediaKeepAliveActive;
    if ('mediaSession' in navigator && (hasLoadedTrack || isPlaying)) {
      navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
      if (document.hidden && isPlaying) {
        syncMediaSessionPosition();
      }
    }
    if (!document.hidden) {
      refreshVisualProgressInstant();
      window.broadcastMusicState();
    }
  });

  window.addEventListener('message', (ev) => {
    if (ev.data && ev.data.type === 'parent-visibility-change') {
      window.__papaIsHidden = !!ev.data.hidden;
      if (!window.__papaIsHidden && spotifyPreviewAudio) {
        refreshVisualProgressInstant();
        window.broadcastMusicState();
      }
    }
  });

  // Saindo de verdade do app: remove o cartão de mídia para não ficar travado na notificação.
  window.addEventListener('beforeunload', () => {
    window.__papaLeavingPage = true;
    stopStandbyDeckImmediately();
    try { if (spotifyPreviewAudio) spotifyPreviewAudio.pause(); } catch (e) { swallowed(e, 'musica:top@6671'); }
    clearMediaSession();
    try {
      localStorage.removeItem('papaleguas_last_music_state');
    } catch (e) { swallowed(e, 'musica:top@6675'); }
  });

  // Escuta comandos enviados pelo Mini Player Global do navegador
  window.addEventListener('message', (ev) => {
    if (!ev.data || ev.data.type !== 'music-player-control') return;
    const { action, value } = ev.data;

    if (action === 'toggle' || action === 'play-pause') {
      if (btnSpPlayPause) btnSpPlayPause.click();
    } else if (action === 'play') {
      window.isUserIntentionallyPaused = false;
      stopMediaKeepAlive();
      stopStandbyDeckImmediately();
      if (typeof resumeMusicEqContext === 'function') resumeMusicEqContext();
      if (spotifyPreviewAudio) {
        setDeckOutputLevel(spotifyPreviewAudio, 1.0);
        if (spotifyPreviewAudio.paused) {
          spotifyPreviewAudio.play().catch(() => {});
          updateBottomPlayerState(true);
        }
      }
    } else if (action === 'pause') {
      window.isUserIntentionallyPaused = true;
      stopMediaKeepAlive();
      stopStandbyDeckImmediately();
      if (spotifyPreviewAudio && !spotifyPreviewAudio.paused) {
        spotifyPreviewAudio.pause();
        updateBottomPlayerState(false);
      }
    } else if (action === 'stop') {
      window.isUserIntentionallyPaused = true;
      stopMediaKeepAlive();
      stopStandbyDeckImmediately();
      if (spotifyPreviewAudio && !spotifyPreviewAudio.paused) {
        spotifyPreviewAudio.pause();
      }
      updateBottomPlayerState(false);
      clearMediaSession();
    } else if (action === 'next') {
      playNextTrack();
    } else if (action === 'prev') {
      playPreviousTrack();
    } else if (action === 'seek' && typeof value === 'number') {
      if (spotifyPreviewAudio && isFinite(value)) {
        spotifyPreviewAudio.currentTime = value;
        window.broadcastMusicState();
      }
    }
  });

  // Botão Mini Player no cabeçalho ao lado do título
  const btnSpMiniPip = document.getElementById('btn-sp-mini-pip');
  if (btnSpMiniPip) {
    btnSpMiniPip.addEventListener('click', () => {
      const isElectron = !!(window.torBrowserAPI && window.torBrowserAPI.isElectron);
      if (isElectron && window.torBrowserAPI.sendToHost) {
        window.torBrowserAPI.sendToHost('toggle-music-mini-player');
      }
      try {
        window.postMessage({ type: 'toggle-music-mini-player' }, '*');
      } catch(e) { swallowed(e, 'musica:top@6717'); }

      btnSpMiniPip.classList.toggle('active');
    });
  }
});



if (spExpandedProgressContainer) {
  let isDraggingExpanded = false;
  const updateExpandedSeek = (e) => {
    const expDur = getEffectiveDuration();
    if (!spotifyPreviewAudio || !expDur) return;
    const rect = spExpandedProgressContainer.getBoundingClientRect();
    const x = Math.max(0, Math.min(e.clientX - rect.left, rect.width));
    const p = x / rect.width;
    const seekTime = p * expDur;
    spotifyPreviewAudio.currentTime = seekTime;
  };
  spExpandedProgressContainer.addEventListener('mousedown', (e) => { isDraggingExpanded = true; updateExpandedSeek(e); });
  spExpandedProgressContainer.addEventListener('touchstart', (e) => { isDraggingExpanded = true; updateExpandedSeek(e.touches[0]); }, {passive:true});
  document.addEventListener('mousemove', (e) => { if (isDraggingExpanded) updateExpandedSeek(e); });
  document.addEventListener('touchmove', (e) => { if (isDraggingExpanded) updateExpandedSeek(e.touches[0]); }, {passive:true});
  document.addEventListener('mouseup', () => { isDraggingExpanded = false; });
  document.addEventListener('touchend', () => { isDraggingExpanded = false; });
}

if (btnSpExpandedClose) {
  btnSpExpandedClose.addEventListener('click', (e) => {
    e.stopPropagation();
    if (spExpandedPlayer) spExpandedPlayer.classList.add('hidden');
    // Garante que o mini player esteja visível e desminimizado caso estivesse minimizado
    if (typeof togglePlayerMinimize === 'function') {
      togglePlayerMinimize(false);
    }
  });
}


const btnSpExpandedBubble = document.getElementById('btn-sp-expanded-bubble');
if (btnSpExpandedBubble) {
  btnSpExpandedBubble.addEventListener('click', (e) => {
    e.stopPropagation();
    if (spExpandedPlayer) spExpandedPlayer.classList.add('hidden');
    if (typeof togglePlayerMinimize === 'function') {
      togglePlayerMinimize(true);
    }
  });
}



if (btnSpExpandedPlay) {
  btnSpExpandedPlay.addEventListener('click', () => {
    if (btnSpPlayPause) btnSpPlayPause.click();
  });
}
if (btnSpExpandedNext) btnSpExpandedNext.addEventListener('click', playNextTrack);
if (btnSpExpandedPrev) btnSpExpandedPrev.addEventListener('click', playPrevTrack);
if (btnSpExpandedShuffle) {
  btnSpExpandedShuffle.addEventListener('click', () => {
    if (btnSpShuffle) btnSpShuffle.click();
  });
}
if (btnSpExpandedRepeat) {
  btnSpExpandedRepeat.addEventListener('click', () => {
    if (btnSpRepeat) btnSpRepeat.click();
  });
}
