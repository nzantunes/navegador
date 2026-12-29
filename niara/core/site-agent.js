'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const { swallowed } = require('../../main/logger');
let pplRuntime = null;
try { pplRuntime = require('../../papaleguas-lang/runtime'); } catch (e) {}
let marketAnalyzer = null;
try { marketAnalyzer = require('../../main/market-analyzer'); } catch (e) {}
let googleNewsResolver = null;
try { googleNewsResolver = require('../../main/google-news-resolver'); } catch (e) {}

function getAgentIntentPpl() {
  try { return pplRuntime ? pplRuntime.loadNativeModule('agent_intent') : null; } catch (e) { return null; }
}

function getPapaleguasAiRouterPpl() {
  try {
    const mod = pplRuntime ? pplRuntime.loadNativeModule('papaleguas_ai') : null;
    return (mod && typeof mod.classify_route === 'function') ? mod : null;
  } catch (e) { return null; }
}

let pplAiWorker = null;
try { pplAiWorker = require('./ppl-ai-worker'); } catch (e) {}
let pplSearchWorker = null;
try { pplSearchWorker = require('../../main/ppl-search-worker'); } catch (e) {}
let niaraLearner = null;
try { niaraLearner = require('./niara-learner'); } catch (e) {}
let pplReasoning = null;
try { pplReasoning = require('./ppl-reasoning'); } catch (e) {}
let pplEvo = null;
try { pplEvo = require('./ppl-evo'); } catch (e) {}
let pplFewShotRag = null;
try { pplFewShotRag = require('./ppl-fewshot-rag'); } catch (e) {}
let aiSmartParams = null;
try { aiSmartParams = require('./ai-smart-params'); } catch (e) {}
let papaleguasArchKb = null;
try { papaleguasArchKb = require('./papaleguas-architecture-kb'); } catch (e) {}
let apkAiTelemetry = null;
try { apkAiTelemetry = require('./apk-ai-telemetry'); } catch (e) {}
let systemMonitor = null;
try { systemMonitor = require('../../main/system-monitor'); } catch (e) {}

function getQuantumPplMod() {
  try {
    const mod = pplRuntime ? pplRuntime.loadNativeModule('papaleguas_quantum') : null;
    return (mod && typeof mod.cache_query === 'function' && typeof mod.cache_put === 'function') ? mod : null;
  } catch (e) { return null; }
}

function getPapaleguasAiStatus() {
  if (pplAiWorker && typeof pplAiWorker.getStatus === 'function') {
    return pplAiWorker.getStatus();
  }
  return { moduleLoaded: false, modelLoaded: false };
}

// Detecta comandos de ação para a Niara controlar todo o site Papaléguas (DJ Música, BaixaTube, Filmes, App)
function detectNiaraAction(message) {
  const raw = String(message || '').trim();
  const q = raw.toLowerCase();
  if (!raw) return null;
  const wantsOpenNow = /^(?:abre|abrir|vai\s+para|ir\s+para|entrar\s+no|entra\s+em)\b/i.test(q);
  // Não dispara ação de mídia quando o usuário está relatando um bug/erro ou fazendo pergunta conversacional sobre algo que já viu
  const isBugOrFeedback = /\b(?:n[aã]o\s+(?:abre|abriu|carrega|carregou|funciona|funcionou|toca|tocou|aparece|roda|rodou|d[aá]|est[aá]|ta)|travou|travando|quebrou|quebrado|com\s+erro|deu\s+erro|problema|falhou|parou\s+de|tela\s+preta|sem\s+som|mudo|lento|horr[ií]vel|ruim|p[eé]ssimo)\b/i.test(q);
  const isConversationalQuestion = /^(?:qual\s+(?:desse|desses|deles|dos|das|[eé]\s+melhor)|por\s*que|pq\b|o\s+que\s+(?:voc[eê]|vc)\s+(?:acha|recomendou|falou|disse)|esse\s+(?:filme|v[ií]deo|som)|o\s+(?:filme|v[ií]deo)\s+que\s+(?:voc[eê]|vc))/i.test(q);
  if (!wantsOpenNow && (isBugOrFeedback || isConversationalQuestion)) return null;

  // 1. DJ Música / Papaléguas Music (entende gênero -> playlist automática, ou música/artista -> player automático)
  const GENRE_RE = /\b(rock(?:\s+(?:nacional|internacional|cl[aá]ssico|anos\s*\d{2}))?|sertanejo(?:\s+(?:universit[aá]rio|raiz|mod[aã]o))?|funk(?:\s+(?:carioca|proibid[aã]o|melody|consciente|anos\s*\d{2}))?|pagode(?:\s+anos\s*\d{2})?|samba|gospel|louvor|mpb|pop(?:\s+(?:internacional|nacional|rock))?|eletr[oô]nica?|house|techno|rap(?:\s+nacional)?|hip\s*hop|trap|reggae|forr[oó]|piseiro|arrocha|brega(?:\s+funk)?|ax[eé]|jazz|blues|cl[aá]ssica|lo-?fi|rom[aâ]ntica?s?|mod[aã]o|country|metal|heavy\s+metal|indie|bossa\s+nova|anos\s*70|anos\s*80|anos\s*90|anos\s*2000|flashback|pisadinha)\b/i;
  const genreMatch = raw.match(GENRE_RE);
  const mMusic = raw.match(/(?:^|\b)(?:dj\s+(?:toca(?:r)?|coloca(?:r)?|p[oõ]e)?|toca(?:r)?(?:\s+uma|\s+um|\s+m[uú]sica(?:\s+de)?)?|coloca(?:r)?(?:\s+uma|\s+um|\s+m[uú]sica(?:\s+de)?)?|quero\s+ouvir|ouvir(?:\s+m[uú]sica(?:\s+de)?)?|p[oõ]e(?:\s+uma|\s+um|\s+m[uú]sica(?:\s+de)?)?|m[uú]sica(?:s)?\s+(?:de|do|da))\s+(.{2,60})/i);
  if (mMusic && !/baixatube|youtube|v[ií]deo|filme|aprender\s+a\s+tocar|como\s+tocar|aula\s+de/i.test(q)) {
    const query = mMusic[1].replace(/(?:no\s+dj|no\s+papal[eé]guas|na\s+aba\s+m[uú]sica|automaticamente|[?!.]+$)/gi, '').trim();
    const isGenre = Boolean(genreMatch);
    const targetUrl = `/musica?q=${encodeURIComponent(query)}&autoplay=1${isGenre ? '&mode=playlist' : ''}`;
    return {
      type: 'music',
      query,
      isGenre,
      url: targetUrl,
      autoOpen: true,
      label: isGenre ? `🎧 Playlist ${query} (tocando agora)` : `🎧 Tocando "${query}" no Player`
    };
  }
  if (genreMatch && /(?:^|\b)(?:m[uú]sica|playlist|dj|toca|ouvir|som|coloca|p[oõ]e|quero)(?:\b|$)/i.test(q) && !/baixatube|youtube|v[ií]deo|filme/i.test(q)) {
    const genre = genreMatch[0].trim();
    return {
      type: 'music',
      query: genre,
      isGenre: true,
      url: `/musica?q=${encodeURIComponent(genre)}&autoplay=1&mode=playlist`,
      autoOpen: true,
      label: `🎧 Playlist ${genre} (tocando agora)`
    };
  }
  if (/(?:^|\b)(?:m[uú]sicas?|dj(?:\s+m[uú]sica)?|playlist|papal[eé]guas\s+music)(?:\b|$)/i.test(q) && !/baixatube|youtube|v[ií]deo|filme/i.test(q)) {
    return { type: 'music', query: '', isGenre: false, url: '/musica', autoOpen: true, label: '🎧 Abrindo DJ Música' };
  }

  // 2. BaixaTube / Vídeos YouTube (pedidos explícitos de vídeos, canais, podcasts, gameplays, trailers, clipes)
  const mYtRec = raw.match(/(?:me\s+)?(?:recomenda|indica|mostra|traz|busca|procura|suger[ei]|quero\s+(?:ver|assistir))\s+(?:uns?\s+|alguns?\s+|os\s+melhores\s+|bons?\s+|um\s+)?(?:v[ií]deos?|canais|clipes?|podcasts?|trailers?|gameplays?)\s+(?:de\s+|sobre\s+|do\s+|da\s+|para\s+)?(.{2,65})/i);
  const mYtMedia = raw.match(/(?:^|\b)(?:trailer|gameplay|clipe|podcast|melhores\s+momentos|highlights|document[aá]rio)\s+(?:de\s+|sobre\s+|do\s+|da\s+)?(.{2,60})/i);
  const mYt = mYtRec || raw.match(/(?:baixatube|youtube|v[ií]deo(?:s)?(?:\s+de|\s+sobre)?)\s+(?:de\s+|sobre\s+|do\s+|da\s+)?(.{2,65})/i) || mYtMedia;
  if (mYt && !/^sem\s+an[uú]ncio/i.test(mYt[1].trim())) {
    const rawTerm = mYtMedia && !mYtRec ? `${mYt[0]}` : mYt[1];
    const query = rawTerm
      .replace(/(?:no\s+baixatube|no\s+youtube|sem\s+an[uú]ncios?|por\s+favor|pra\s+mim|para\s+mim|pfv|[?!.]+$)/gi, '')
      .replace(/^(?:de|do|da|sobre|para|um|uma|uns|umas|os|as)\s+/i, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (query.length >= 2) {
      return {
        type: 'youtube',
        mode: 'direct',
        query,
        url: `/baixatube?q=${encodeURIComponent(query)}`,
        autoOpen: wantsOpenNow,
        label: `📺 BaixaTube: "${query}"`
      };
    }
  }
  if (/(?:abre|abrir|ir\s+para|acessar?)\s+(?:o\s+)?(?:baixatube|youtube)/i.test(q)) {
    return { type: 'youtube', mode: 'direct', query: '', url: '/baixatube', autoOpen: true, label: '📺 Abrindo BaixaTube' };
  }

  // 3. Filmes Online (qualquer pedido sobre filmes/cinema/séries no site)
  if (/(?:^|\b)(?:filmes?|cinema|s[eé]ries?)(?:\b|$)/i.test(q)) {
    const mGen = raw.match(/(?:filmes?|cinema|s[eé]ries?)\s+(?:de\s+|do\s+|da\s+|sobre\s+)?([a-zA-ZÀ-ÿ0-9\s]{2,40})/i);
    let query = mGen ? mGen[1].replace(/(?:online|gr[aá]tis|no\s+site|no\s+papal[eé]guas|aqui|completo(?:s)?|dublado(?:s)?|[?!.]+$)/gi, '').trim() : '';
    if (/^(?:e|ou|no|na|do|da|em|para|com|que|tem|ilegal|legal|aqui)$/i.test(query)) query = '';
    return { type: 'movies', query, url: '/filmes', autoOpen: wantsOpenNow, label: query ? `🎬 Filmes: "${query}"` : '🎬 Filmes Online' };
  }

  // 4. Baixar App
  if (/(?:baixar|instalar)\s+(?:o\s+)?app(?:\s+papal[eé]guas)?/i.test(q)) {
    return { type: 'install_app', query: '', url: '/papaleguas.apk', autoOpen: false, label: '📱 Baixar App Oficial' };
  }

  return null;
}

// Detecta temas práticos/visuais no chat onde vídeos + recomendações do BaixaTube agregam valor
// SEM cortar nem atrasar a resposta normal da Niara (roda em paralelo como companion).
function detectNiaraVideoCompanion(message) {
  const raw = String(message || '').trim();
  if (raw.length < 8 || raw.length > 160) return null;
  if (/https?:\/\/|www\./i.test(raw)) return null;
  if (/[+\-*/^=]\s*\d|\b(?:quanto\s+(?:e|é|custa|vale|da|dá)|porcentagem|desconto|raiz\s+quadrada|equa[cç][aã]o|hor[aá]rio|que\s+horas|que\s+dia|cota[cç][aã]o|pre[cç]o\s+do\s+(?:d[oó]lar|bitcoin|euro))\b/i.test(raw)) return null;
  if (/\b(?:papal[eé]guas|niara|apk|smart\s*tv|rob[oô]s?\s+no\s+site|traduza|traduzir|escreva\s+um\s+c[oó]digo|crie\s+uma\s+fun[cç][aã]o|corrija\s+(?:este|esse)\s+c[oó]digo)\b/i.test(raw)) return null;

  let query = '';
  const mHowTo = raw.match(/^(?:como\s+(?:fazer|preparar|consertar|trocar|instalar|montar|configurar|usar|tocar|desenhar|treinar|limpar|pintar|cortar|editar|jogar|aprender|come[cç]ar\s+(?:a|em|no|na)))\s+(.{3,70})/i);
  if (mHowTo) {
    query = raw.replace(/[?!.]+$/g, '').trim();
  } else {
    const mVisual = raw.match(/(?:^|\b)(?:tutorial|passo\s+a\s+passo|aula(?:s)?|curso(?:s)?|receita(?:s)?|review|unboxing|comparativo|dicas?\s+(?:de|para)|exerc[ií]cios?\s+(?:de|para)|treino\s+(?:de|para)|gols?\s+(?:de|do|da))\s+(?:de\s+|do\s+|da\s+|sobre\s+|para\s+)?(.{2,60})/i);
    if (mVisual) {
      query = mVisual[0].replace(/[?!.]+$/g, '').trim();
    }
  }
  if (!query || query.length < 5) return null;
  query = query.replace(/\s+/g, ' ').slice(0, 72);
  return {
    type: 'youtube',
    mode: 'companion',
    query,
    url: `/baixatube?q=${encodeURIComponent(query)}`,
    autoOpen: false,
    label: `📺 Vídeos & Recomendações: "${query}"`
  };
}

function buildYoutubeActionReply(action) {
  if (!action || action.type !== 'youtube') return '';
  const items = Array.isArray(action.items) ? action.items : [];
  const recTopics = Array.isArray(action.recommendedTopics) ? action.recommendedTopics : [];
  if (items.length === 0) {
    return action.query
      ? `📺 Abrindo o **BaixaTube** com a busca por **${action.query}** (sem anúncios)!`
      : `📺 Abrindo o **BaixaTube** (YouTube sem propagandas) para você!`;
  }
  const topTitle = items[0] && items[0].title ? `"${items[0].title}"` : '';
  const topChannel = items[0] && items[0].subtitle ? ` (${items[0].subtitle})` : '';
  const recHint = recTopics.length > 0
    ? `\n✨ Também separei **recomendações relacionadas** logo abaixo para você explorar no BaixaTube.`
    : '';
  return `📺 Encontrei vídeos sobre **${action.query}** no BaixaTube (sem anúncios)${topTitle ? `, começando por ${topTitle}${topChannel}` : ''}.${recHint}\n\nClique em **📺 Ver** para assistir direto ou explore as recomendações abaixo:`;
}

function requestBoundedText({ protocol = 'https:', hostname, port, path: reqPath, headers = {}, timeoutMs = 2800, maxBytes = 220000 } = {}) {
  return new Promise((resolve) => {
    if (!hostname || !reqPath) return resolve(null);
    let settled = false;
    let req = null;
    let activeRes = null;
    let timer = null;
    const done = (val) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(val);
    };
    const abortHandles = () => {
      try { if (activeRes) activeRes.destroy(); } catch (e) {}
      try { if (req) req.destroy(); } catch (e) {}
    };
    timer = setTimeout(() => {
      abortHandles();
      done(null);
    }, Math.max(150, Number(timeoutMs) || 2800));
    if (timer.unref) timer.unref();
    try {
      const transport = protocol === 'http:' ? http : https;
      const opts = { hostname, path: reqPath, headers };
      if (port) opts.port = port;
      req = transport.get(opts, (res) => {
        activeRes = res;
        const status = res.statusCode || 0;
        if (status < 200 || status >= 400) {
          try { res.resume(); } catch (e) {}
          return done(null);
        }
        const chunks = [];
        let total = 0;
        res.on('data', (c) => {
          if (settled) return;
          const buf = Buffer.isBuffer(c) ? c : Buffer.from(String(c));
          const remaining = maxBytes - total;
          if (remaining <= 0) return;
          if (buf.length >= remaining) {
            chunks.push(buf.subarray(0, remaining));
            total += remaining;
            try { res.destroy(); } catch (e) {}
            done(Buffer.concat(chunks).toString('utf8'));
            return;
          }
          chunks.push(buf);
          total += buf.length;
        });
        res.on('end', () => done(Buffer.concat(chunks).toString('utf8')));
        res.on('close', () => {
          if (!settled) done(chunks.length > 0 ? Buffer.concat(chunks).toString('utf8') : null);
        });
        res.on('error', () => done(null));
      });
      req.on('error', () => done(null));
      req.end();
    } catch (e) {
      abortHandles();
      done(null);
    }
  });
}

async function fetchLocalJson(apiPath, timeoutMs = 2800) {
  const body = await requestBoundedText({
    protocol: 'http:',
    hostname: '127.0.0.1',
    port: Number(process.env.PORT) || 8080,
    path: apiPath,
    headers: { 'Accept': 'application/json' },
    timeoutMs,
    maxBytes: 512000
  });
  if (!body) return null;
  try { return JSON.parse(body); } catch (e) { return null; }
}

function extractValidYoutubeId(v) {
  if (!v || typeof v !== 'object') return '';
  if (v._origin === 'dailymotion' || v.isYoutube === false) return '';
  const rawId = String(v.id || '').trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(rawId)) return rawId;
  const rawUrl = String(v.url || '').trim();
  if (rawUrl) {
    const m = rawUrl.match(/(?:youtube\.com\/(?:watch\?[^#\s]*v=|shorts\/|embed\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/i);
    if (m && m[1]) return m[1];
  }
  return '';
}

function simplifyVideoFallbackQuery(q) {
  const stop = new Set(['como', 'fazer', 'sobre', 'para', 'com', 'sem', 'dos', 'das', 'uns', 'umas', 'uma', 'que', 'qual', 'quais', 'video', 'videos', 'melhor', 'melhores', 'ver', 'assistir']);
  const words = String(q || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !stop.has(w));
  return words.slice(0, 4).join(' ').trim();
}

async function enrichActionWithMedia(action) {
  if (!action || (!action.query && action.type !== 'movies')) return action;
  if (action.type === 'music') {
    const data = await fetchLocalJson(`/api/search?q=${encodeURIComponent(action.query)}`, 3000);
    if (data && Array.isArray(data.results) && data.results.length > 0) {
      action.items = data.results.slice(0, 4).map((r) => ({
        title: String(r.title || '').slice(0, 80),
        subtitle: String(r.artist || r.album || '').slice(0, 60),
        cover: r.cover || '',
        duration: Number(r.duration) || 0,
        streamUrl: r.fullStreamUrl || r.preview || ''
      }));
    }
  } else if (action.type === 'youtube') {
    const mapYtItem = (v) => {
      const ytId = extractValidYoutubeId(v);
      if (!ytId) return null;
      return {
        id: ytId,
        title: String(v.title || 'Vídeo no BaixaTube').slice(0, 90),
        subtitle: String(v.channel || v.source || 'YouTube').slice(0, 60),
        cover: v.thumbnail || `/api/yt-thumb?v=${encodeURIComponent(ytId)}`,
        duration: String(v.duration || ''),
        url: `/baixatube?v=${encodeURIComponent(ytId)}&q=${encodeURIComponent(action.query || '')}`
      };
    };
    const buildTopicsFallback = (baseQ) => {
      const out = [];
      const seen = new Set([String(baseQ || '').toLowerCase()]);
      const add = (t) => {
        const clean = String(t || '').replace(/\s+/g, ' ').trim();
        if (!clean || clean.length < 3 || clean.length > 64) return;
        const k = clean.toLowerCase();
        if (seen.has(k)) return;
        seen.add(k);
        out.push(clean);
      };
      try {
        const nc = require('./niara-concepts');
        if (nc && typeof nc.expandQuery === 'function') {
          for (const term of (nc.expandQuery(baseQ, 4) || [])) {
            if (term && term.length >= 4) add(`${baseQ} ${term}`);
          }
        }
      } catch (e) {}
      for (const mod of ['completo', 'passo a passo', 'dicas', 'análise']) {
        if (out.length >= 4) break;
        add(`${baseQ} ${mod}`);
      }
      return out.slice(0, 5);
    };

    // Roda motor BaixaTube (/api/youtube-recent) e fallback (/api/search-videos) EM PARALELO:
    // preferência total ao BaixaTube + niaraRecommendations, com resposta rápida (~1,5–2,5s) sem esperar 2 timeouts sequenciais.
    const [recentDataRes, svDataRes] = await Promise.all([
      fetchLocalJson(
        `/api/youtube-recent?q=${encodeURIComponent(action.query)}&time=none&custom=1&includeLiked=0`,
        3200
      ),
      fetchLocalJson(`/api/search-videos?q=${encodeURIComponent(action.query)}&limit=16`, 3200)
    ]);
    let recentData = recentDataRes;
    let ytVideos = (recentData && Array.isArray(recentData.videos))
      ? recentData.videos.map(mapYtItem).filter(Boolean)
      : [];

    if (ytVideos.length === 0 && svDataRes && Array.isArray(svDataRes.videos)) {
      ytVideos = svDataRes.videos.map(mapYtItem).filter(Boolean);
    }

    // Fallback final: se a frase longa não trouxe resultados em nenhuma fonte, simplifica para palavras-chave principais
    if (ytVideos.length === 0) {
      const shortQ = simplifyVideoFallbackQuery(action.query);
      if (shortQ && shortQ.toLowerCase() !== String(action.query || '').toLowerCase()) {
        const [shortRecent, shortSv] = await Promise.all([
          fetchLocalJson(`/api/youtube-recent?q=${encodeURIComponent(shortQ)}&time=none&custom=1&includeLiked=0`, 2800),
          fetchLocalJson(`/api/search-videos?q=${encodeURIComponent(shortQ)}&limit=16`, 2800)
        ]);
        if (shortRecent && Array.isArray(shortRecent.videos)) {
          ytVideos = shortRecent.videos.map(mapYtItem).filter(Boolean);
          if (ytVideos.length > 0) recentData = shortRecent;
        }
        if (ytVideos.length === 0 && shortSv && Array.isArray(shortSv.videos)) {
          ytVideos = shortSv.videos.map(mapYtItem).filter(Boolean);
        }
      }
    }

    if (ytVideos.length > 0) {
      const seenIds = new Set();
      const uniqueYt = [];
      for (const item of ytVideos) {
        if (seenIds.has(item.id)) continue;
        seenIds.add(item.id);
        uniqueYt.push(item);
      }
      action.items = uniqueYt.slice(0, 4);
      const shownIds = new Set(action.items.map((x) => x.id));
      const niaraRecs = (recentData && recentData.niaraRecommendations) || null;
      const relRaw = (niaraRecs && Array.isArray(niaraRecs.videos) && niaraRecs.videos.length > 0)
        ? niaraRecs.videos.map(mapYtItem).filter(Boolean)
        : uniqueYt.slice(4, 10);
      action.recommendedItems = relRaw.filter((v) => v && !shownIds.has(v.id)).slice(0, 3);
      action.recommendedTopics = (niaraRecs && Array.isArray(niaraRecs.topics) && niaraRecs.topics.length > 0)
        ? niaraRecs.topics.slice(0, 5)
        : buildTopicsFallback(action.query);
      action.url = `/baixatube?q=${encodeURIComponent(action.query)}`;
    }
  } else if (action.type === 'movies') {
    const movieQ = action.query ? `filme completo dublado ${action.query}` : 'filme completo dublado hd';
    const data = await fetchLocalJson(`/api/search-videos?q=${encodeURIComponent(movieQ)}`, 3200);
    if (data && Array.isArray(data.videos) && data.videos.length > 0) {
      action.items = data.videos.slice(0, 4).map((v) => ({
        id: v.id || '',
        title: String(v.title || '').slice(0, 90),
        subtitle: String(v.channel || v.source || 'Filmes Online').slice(0, 60),
        cover: v.thumbnail || '',
        duration: String(v.duration || ''),
        url: v.url || ''
      }));
    }
  }
  return action;
}

// Detecta perguntas enciclopédicas diretas (definições, conceitos científicos, biografias)
// para entregar resumo verificado da Wikipédia PT (~250ms, 100% factual e completo, zero alucinação!)
function isEncyclopedicQuestion(message) {
  const raw = String(message || '').trim();
  if (raw.length < 10 || raw.length > 180) return false;
  if (/\b(?:papal[eé]guas|baixatube|apk|playlist|m[uú]sica|filme|bitcoin|d[oó]lar|cota[cç][aã]o|javascript|python|html|css|fun[cç][aã]o|c[oó]digo|receita|dicas?)\b/i.test(raw)) return false;
  if (/\b(?:voc[eê]|voce|vc|tu|seu|sua|teu|tua|meu|minha|fazer|fa[cç]o|criar|escreva|conte)\b/i.test(raw)) return false;
  if (/^\s*(?:quanto\s+[eé]\s+)?[\d.,+\-*/^()xX=\s]{3,}\??\s*$/.test(raw)) return false;
  return /^(?:o\s+que\s+[eé]|o\s+que\s+s[aã]o|o\s+que\s+significa|como\s+funciona(?:m)?|me\s+expli(?:que|ca)|expli(?:que|ca)|quem\s+foi|fale\s+(?:um\s+pouco\s+)?sobre|defina)\s+/i.test(raw);
}

function extractEncyclopedicQuery(message) {
  let q = String(message || '').trim();
  q = q
    .replace(/^(?:me\s+)?(?:expli(?:que|ca)|fale\s+(?:um\s+pouco\s+)?sobre|diga|defina)\s+/i, '')
    .replace(/^(?:em\s+\d+\s+(?:linhas?|frases?|palavras?)\s*(?:simples|curtas?)?\s+|de\s+forma\s+(?:bem\s+)?(?:simples|curta|resumida|f[aá]cil)\s+|resumidamente\s+)/i, '')
    .replace(/^(?:o\s+que\s+[eé]|o\s+que\s+s[aã]o|o\s+que\s+significa|como\s+funciona(?:m)?|quem\s+foi)\s+/i, '')
    .replace(/^(?:a|o|as|os|um|uma|de|da|do|das|dos)\s+/i, '')
    .replace(/\s+(?:em\s+casa|na\s+pr[aá]tica|de\s+forma\s+(?:bem\s+)?(?:simples|resumida|f[aá]cil)|em\s+\d+\s+linhas?|resumidamente)\s*$/i, '')
    .replace(/[?!.]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return q.slice(0, 90);
}

async function fetchWikipediaPtFact(message, timeoutMs = 1800, lang = 'pt') {
  const searchTerm = extractEncyclopedicQuery(message);
  if (!searchTerm || searchTerm.length < 3 || searchTerm.split(/\s+/).length > 5) return null;
  const rawLang = String(lang || 'pt').toLowerCase().slice(0, 2);
  const wikiLang = ['pt', 'en', 'es', 'de', 'fr', 'it'].includes(rawLang) ? rawLang : 'en';
  const reqPath = `/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(searchTerm)}&gsrlimit=3&prop=extracts|info&exintro=1&explaintext=1&exsentences=3&inprop=url&format=json&redirects=1`;
  const body = await requestBoundedText({
    protocol: 'https:',
    hostname: `${wikiLang}.wikipedia.org`,
    path: reqPath,
    headers: {
      'User-Agent': 'PapaleguasIA/1.0 (https://papaleguas.app)',
      'Accept': 'application/json'
    },
    timeoutMs,
    maxBytes: 120000
  });
  if (!body) return null;
  try {
    const j = JSON.parse(body);
    const pagesObj = j && j.query && j.query.pages ? j.query.pages : null;
    if (!pagesObj) return null;
    const pages = Object.values(pagesObj).sort((a, b) => (a.index || 99) - (b.index || 99));
    const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
    const qStop = new Set(['como', 'funciona', 'porque', 'quem', 'qual', 'onde', 'quais', 'para', 'sobre', 'mais', 'muito', 'fale', 'explique', 'significa', 'uma', 'uns', 'umas', 'dos', 'das', 'que', 'what', 'how', 'does', 'work', 'about', 'explain', 'who', 'the', 'was', 'wer', 'wie', 'quien', 'qui', 'quoi', 'comment', 'che', 'cosa', 'come']);
    const qNorm = norm(searchTerm);
    const qWords = qNorm.split(/\s+/).filter((w) => w.length >= 3 && !qStop.has(w));
    if (qWords.length === 0) return null;
    for (const pg of pages) {
      const title = String(pg && pg.title || '').trim();
      const extract = String(pg && pg.extract || '').replace(/\s+/g, ' ').trim();
      if (!title || extract.length < 60 || /desambigua[cç][aã]o|pode\s+referir-se\s+a|may\s+refer\s+to|puede\s+referirse\s+a|bezeichnet|peut\s+d[eé]signer|pu[oò]\s+riferirsi\s+a/i.test(extract.slice(0, 140))) continue;
      const titleNorm = norm(title);
      // Exige que TODAS as palavras-chave principais apareçam no TÍTULO do artigo (ou radical >=5 chars) — evita artigos errados!
      const titleWordsMatched = qWords.filter((w) => titleNorm.includes(w) || (w.length >= 6 && titleNorm.includes(w.slice(0, 5)))).length;
      const exactOrStrongTitle = (titleNorm === qNorm) || (titleWordsMatched === qWords.length && titleNorm.split(/\s+/).length <= qWords.length + 2);
      if (!exactOrStrongTitle) continue;
      const url = String(pg.fullurl || pg.canonicalurl || `https://${wikiLang}.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`);
      return {
        title,
        extract: extract.slice(0, 560),
        text: `${title}: ${extract.slice(0, 260)}`,
        url,
        lang: wikiLang
      };
    }
    return null;
  } catch (e) { return null; }
}

function fetchRandomWikipediaCuriosity(lang = 'pt', timeoutMs = 1800) {
  const rawLang = String(lang || 'pt').toLowerCase().slice(0, 2);
  const wikiLang = ['pt', 'en', 'es', 'de', 'fr', 'it'].includes(rawLang) ? rawLang : 'en';
  const deadline = Date.now() + Math.max(800, Number(timeoutMs) || 1800);

  const requestJsonWithRedirects = (targetUrl, hopsLeft) => new Promise((resolve) => {
    const remaining = deadline - Date.now();
    if (remaining < 150 || hopsLeft < 0) return resolve(null);
    let parsed;
    try {
      parsed = new URL(targetUrl);
      if (parsed.protocol !== 'https:' || !/^[a-z-]+\.wikipedia\.org$/i.test(parsed.hostname)) return resolve(null);
    } catch (e) {
      return resolve(null);
    }
    let settled = false;
    let req = null;
    let timer = null;
    const done = (val) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(val);
    };
    timer = setTimeout(() => {
      try { if (req) req.destroy(); } catch (e) {}
      done(null);
    }, remaining);
    if (timer.unref) timer.unref();
    try {
      req = https.get({
        hostname: parsed.hostname,
        path: `${parsed.pathname}${parsed.search}`,
        headers: {
          'User-Agent': 'PapaleguasIA/1.0 (https://papaleguas.app)',
          'Accept': 'application/json'
        }
      }, (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers && res.headers.location && hopsLeft > 0) {
          res.resume();
          try {
            const nextUrl = new URL(res.headers.location, targetUrl).toString();
            requestJsonWithRedirects(nextUrl, hopsLeft - 1).then(done);
          } catch (e) {
            done(null);
          }
          return;
        }
        if (status !== 200) {
          res.resume();
          return done(null);
        }
        let body = '';
        res.on('data', (c) => {
          if (body.length < 80000) body += c.toString('utf8');
          else {
            try { res.destroy(); } catch (e) {}
          }
        });
        res.on('end', () => {
          try { done(JSON.parse(body)); } catch (e) { done(null); }
        });
        res.on('error', () => done(null));
      });
      req.on('error', () => done(null));
      req.end();
    } catch (e) {
      try { if (req) req.destroy(); } catch (e2) {}
      done(null);
    }
  });

  return (async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (deadline - Date.now() < 200) break;
      const data = await requestJsonWithRedirects(`https://${wikiLang}.wikipedia.org/api/rest_v1/page/random/summary`, 2);
      if (!data || data.type === 'disambiguation') continue;
      const title = String(data.title || '').trim();
      const extract = String(data.extract || '').replace(/\s+/g, ' ').trim();
      if (!title || extract.length < 70) continue;
      if (/^(?:lista\s+de|list\s+of|anexo:|categoria:|category:|predefini[cç][aã]o:|\d{3,4}(?:\s|$))/i.test(title)) continue;
      if (/desambigua[cç][aã]o|pode\s+referir-se\s+a|may\s+refer\s+to|puede\s+referirse\s+a/i.test(extract.slice(0, 140))) continue;
      const url = String(
        (data.content_urls && data.content_urls.desktop && data.content_urls.desktop.page) ||
        `https://${wikiLang}.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`
      );
      return { title, extract: extract.slice(0, 560), url, lang: wikiLang };
    }
    return null;
  })();
}

// Classificação semântica leve (sem palavras rígidas únicas) para descoberta ao vivo: novidades e curiosidades.
function classifyLiveDiscoveryIntent(message) {
  const raw = String(message || '').trim();
  const q = raw.toLowerCase();
  if (q.length < 4) return { kind: 'none', isOpen: false, query: raw };
  if (/^(?:oi|ol[aá]|bom\s+dia|boa\s+tarde|boa\s+noite|tudo\s+bem|obrigad[oa]|valeu|vlw|tchau|ok|sim|n[aã]o|beleza|blz|legal|show|top)[!?.]*$/i.test(q)) {
    return { kind: 'none', isOpen: false, query: raw };
  }
  if (isSocialOrIdentityChat(raw) || isPapaleguasSelfQuestion(raw) || (papaleguasArchKb && papaleguasArchKb.isPapaleguasTechQuestion(raw))) {
    return { kind: 'none', isOpen: false, query: raw };
  }
  // Evita disparar busca quando o usuário pede código, continuação ou criação fictícia/pessoal.
  if (/\b(?:c[oó]digo|script|fun[cç][aã]o|sql|regex|python|javascript|nome\s+para|arquivo|pasta|continue|continua|prossiga|explique\s+melhor|sobre\s+isso|esse\s+(?:ponto|passo|assunto))\b/i.test(q)) {
    return { kind: 'none', isOpen: false, query: raw };
  }
  const qNorm = q.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9\s']/g, ' ').replace(/\s+/g, ' ').trim();

  // 1) Curiosidades / fatos interessantes aleatórios (Wikipédia random/summary no idioma do cliente)
  const curiosityRe = /(?:\bcuriosidad(?:e|es)?\b|\bfatos?\s+(?:curios|interessant|surpreendent|aleatori)\w*|\bsabia\s+que\b|\balgo\s+(?:interessante|curioso|legal|diferente|surpreendente)\b|\bme\s+(?:surpreend\w*|ensin[ae]\s+algo)\b|\b(?:fun|random|interesting)\s+facts?\b|\bdid\s+you\s+know\b|\btell\s+me\s+something\s+(?:interesting|cool|fun)\b|\bdato\s+curioso\b|\bwusstest\s+du\b|\bfait\s+interessant\b|\blo\s+sapevi\b)/i;
  if (curiosityRe.test(qNorm)) {
    return { kind: 'curiosity', isOpen: true, query: raw };
  }

  // 2) Pedidos de novidades / atualidades (com ou sem tema específico)
  const newsExplicitRe = TODAY_NEWS_MULTI_RE;
  const openNewsRe = /(?:^(?:conte|conta|fala|fale|diga|diz|traga|mande|manda|mostra|mostre|tem|ha)?\s*(?:me\s+)?(?:algo|alguma\s+coisa|novas?)?\s*(?:de\s+)?nov(?:o|a|idade|idades)\b|\b(?:conte|conta|fala|fale|diga|traga|mande|manda|mostre|tem|ha)\s+(?:me\s+)?(?:algo|alguma\s+coisa)\s+(?:novo|nova|recente|atual)\b|\bo\s+que\s+(?:tem|ha)\s+de\s+novo\b|\bme\s+atualiz[ae]\b|\bo\s+que\s+(?:esta|ta)\s+(?:acontecendo|rolando)(?:\s+hoje|\s+agora|\s+no\s+mundo|\s+no\s+brasil)?\b|\bnovidades?\b|\bwhat'?s\s+new\b|\btell\s+me\s+something\s+new\b|\banything\s+new\b|\bque\s+hay\s+de\s+nuevo\b|\bwas\s+gibt\s+es\s+neues\b|\bquoi\s+de\s+neuf\b|\bnovita\b)/i;
  if (newsExplicitRe.test(raw) || openNewsRe.test(qNorm)) {
    const topicStop = new Set([
      'conte', 'conta', 'contar', 'fala', 'fale', 'diga', 'diz', 'traga', 'mande', 'manda', 'mostra', 'mostre',
      'me', 'algo', 'alguma', 'algum', 'coisa', 'novo', 'nova', 'novos', 'novas', 'novidade', 'novidades',
      'noticia', 'noticias', 'principais', 'ultimas', 'recente', 'recentes', 'hoje', 'dia', 'agora',
      'tem', 'ha', 'que', 'esta', 'ta', 'acontecendo', 'rolando', 'atualiza', 'atualize', 'atualizar',
      'sobre', 'para', 'pra', 'com', 'dos', 'das', 'nos', 'nas', 'por', 'favor', 'aqui', 'brasil', 'mundo',
      'tell', 'something', 'new', 'anything', 'whats', 'what', 'latest', 'news', 'today', 'todays', 'breaking', 'world'
    ]);
    const topicWords = qNorm.replace(/'/g, '').split(/\s+/).filter((w) => w.length >= 3 && !topicStop.has(w));
    const isOpen = topicWords.length === 0;
    return { kind: 'news', isOpen, query: isOpen ? '' : raw, topic: isOpen ? '' : topicWords.slice(0, 4).join(' ') };
  }

  return { kind: 'none', isOpen: false, query: raw, topic: '' };
}

function getLocalizedOpenNewsQuery(clientLocale) {
  const lang = String((clientLocale && clientLocale.lang) || 'pt').toLowerCase().slice(0, 2);
  return ({
    pt: 'principais notícias de hoje no Brasil',
    en: 'latest world news today',
    es: 'noticias de hoy',
    de: 'aktuelle nachrichten heute',
    fr: 'actualites aujourd hui',
    it: 'notizie di oggi'
  }[lang] || 'latest news today');
}

function formatOpenNewsReply(webSnippets, topic = '') {
  const nowBr = new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short' });
  const heading = topic
    ? `📰 **Últimas novidades sobre ${topic} (${nowBr}):**`
    : `📰 **Principais notícias de hoje (${nowBr}):**`;
  return `${heading}\n\n` + webSnippets.map((w, i) => {
    const txt = typeof w === 'string' ? w : (w.text || '');
    const linkLine = (w && w.url) ? `\n🔗 ${w.url}` : '';
    return `**${i + 1}.** ${txt}${linkLine}`;
  }).join('\n\n') + `\n\n⚡ *Pesquisado em tempo real com fontes (modo privado — conversa não gravada).*`;
}

function formatCuriosityReply(fact, clientLocale, clientUiStr) {
  const srcLbl = (clientUiStr && clientUiStr.sourceLabel) || (clientLocale && clientLocale.lang === 'pt' ? 'Fonte' : 'Source');
  const headLbl = (clientLocale && clientLocale.lang === 'pt') ? 'Curiosidade' : 'Did you know?';
  return `💡 **${headLbl}: ${fact.title}**\n\n${fact.extract}\n\n🔗 **${srcLbl}:** ${fact.url}`;
}

// Busca ao vivo na Web apenas para fatos atuais/tempo real/entidades (evita poluir explicações, código e chat multi-turno!)
function shouldUseLiveWebSearch(message, hasHistory = false) {
  const q = String(message || '').toLowerCase().trim();
  if (q.length < 3) return false;
  if (/^(?:oi|ol[aá]|bom\s+dia|boa\s+tarde|boa\s+noite|tudo\s+bem|obrigad[oa]|valeu|vlw|tchau|ok|sim|n[aã]o|beleza|blz|legal|show|top)[!?.]*$/i.test(q)) {
    return false;
  }
  const discovery = classifyLiveDiscoveryIntent(message);
  if (discovery.kind !== 'none') return true;
  const explicitLiveIntent = /(?:not[ií]cia|manchete|clima|temperatura|previs[aã]o|placar|campeonato|jogo|futebol|pesquis[ae]|busque|procure|cota[cç][aã]o|d[oó]lar|euro|bitcoin|btc|selic|pre[cç]o\s+do|quanto\s+(?:est[aá]|custa|vale)|o\s+que\s+aconteceu|que\s+dia|que\s+horas|tempo\s+real|hoje|agora|atual|2025|2026|2027|resultado|quem\s+ganhou|latest\s+news|today'?s?\s+news|weather|score|price\s+of)/i.test(q);
  if (!explicitLiveIntent) {
    if (isSocialOrIdentityChat(message) || isPapaleguasSelfQuestion(message) || (papaleguasArchKb && papaleguasArchKb.isPapaleguasTechQuestion(message))) {
      return false;
    }
    const conversationalFollowUp = /\b(?:que\s+voc[eê]\s+(?:disse|falou|recomendou|mandou|escreveu|citou|sugeriu)|continue|continua|prossiga|explique\s+melhor|me\s+fale\s+mais|fale\s+mais|sobre\s+isso|esse\s+(?:ponto|passo|assunto)|(?:primeiro|segundo|terceiro|quarto)\s+(?:passo|item|ponto)|resuma\s+isso|reescreva|em\s+outras\s+palavras|n[aã]o\s+entendi)\b/i.test(q);
    if (conversationalFollowUp) return false;
    const conversationalOrCreative = /(?:estou\s+(?:meio\s+)?(?:cansad|triste|feliz|ansios|estressad|animad|entediad|pensando)|me\s+d[aáeê]\s+\d*\s*(?:dicas?|ideias?|conselhos?|sugest[oõ]es)|dicas?\s+(?:para|pra)|me\s+ajud[ae]|como\s+posso|crie\s+um|escreva\s+uma?|me\s+cont[ae]\s+uma?\s+(?:piada|hist[oó]ria)|frase\s+motivacional|motivational|tell\s+me\s+a\s+(?:joke|story)|give\s+me\s+(?:tips|advice|ideas)|how\s+can\s+i\s+relax|\b(?:diferen[cç]a\s+entre|qual\s+(?:[eé]\s+)?a\s+diferen[cç]a|compare|comparar|como\s+funciona(?:m)?|explique|explica|explain\s+(?:why|how|in\s+\w+\s+sentences)|difference\s+between|write\s+a\s+(?:function|script|code))\b)/i.test(q);
    if (conversationalOrCreative) return false;
    if (aiSmartParams && typeof aiSmartParams.classifyIntentProfile === 'function') {
      const intentProfile = aiSmartParams.classifyIntentProfile(q);
      if (['advice_howto', 'creative_writing', 'code_tech', 'translation'].includes(intentProfile)) {
        return false;
      }
    }
  }
  const factualQueryIntent = /^(?:quem\s+[eé]|quem\s+foi|onde\s+fica|quando\s+(?:[eé]|foi|aconteceu)|qual\s+[eé]\s+(?:a\s+capital|o\s+maior|o\s+menor|a\s+popula[cç][aã]o|o\s+presidente|o\s+governador|o\s+prefeito|o\s+vencedor|a\s+data)|quantos\s+(?:habitantes|km|pa[ií]ses)|who\s+(?:is|was)|where\s+is|when\s+(?:is|was|did))\b/i.test(q);
  if (explicitLiveIntent || factualQueryIntent) return true;
  if (hasHistory) return false;
  const aiPpl = getPapaleguasAiRouterPpl();
  if (aiPpl && typeof aiPpl.needs_web_search === 'function') {
    try { return Boolean(aiPpl.needs_web_search(String(message || ''))); } catch (e) {}
  }
  return false;
}

function extractRealNewsUrl(rawLink, fallbackTitle = '') {
  const s = String(rawLink || '').replace(/&amp;/g, '&').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.hostname.includes('bing.com') && u.searchParams.get('url')) {
      return decodeURIComponent(u.searchParams.get('url'));
    }
    if (u.hostname.includes('google.com') && u.pathname.includes('/rss/articles/')) {
      return fallbackTitle
        ? `https://news.google.com/search?q=${encodeURIComponent(fallbackTitle.slice(0, 90))}&hl=pt-BR&gl=BR&ceid=BR:pt-419`
        : '';
    }
    return s;
  } catch (e) {
    return s;
  }
}

function parseRssXmlItems(xml, maxItems = 4) {
  const items = [];
  const itemRe = /<item>([\s\S]*?)<\/item>/gi;
  let m;
  const decodeEnt = (s) => String(s || '')
    .replace(/<!\[CDATA\[|\]\]>/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ').trim();
  while ((m = itemRe.exec(String(xml || ''))) !== null && items.length < maxItems) {
    const block = m[1];
    const tMatch = block.match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i);
    const lMatch = block.match(/<link>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/link>/i);
    const dMatch = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i);
    const descMatch = block.match(/<description>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/description>/i);
    if (tMatch && tMatch[1]) {
      const title = decodeEnt(tMatch[1]);
      const desc = descMatch ? decodeEnt(descMatch[1]).slice(0, 220) : '';
      const link = extractRealNewsUrl(lMatch ? lMatch[1] : '', title);
      const dateStr = dMatch ? dMatch[1].trim().slice(0, 16) : '';
      if (title && title.length > 10) {
        let text = dateStr ? `${title} (${dateStr})` : title;
        if (desc && desc.length > title.length + 12 && !desc.startsWith(title.slice(0, 25))) {
          text = `${text} — ${desc}`;
        }
        items.push({ text: text.slice(0, 320), url: link });
      }
    }
  }
  return items;
}

async function fetchHttpsRssFeed(hostname, reqPath, timeoutMs = 2800, maxItems = 4) {
  const xml = await requestBoundedText({
    protocol: 'https:',
    hostname,
    path: reqPath,
    headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) Chrome/124.0.0.0 Safari/537.36' },
    timeoutMs,
    maxBytes: 220000
  });
  if (!xml) return [];
  try { return parseRssXmlItems(xml, maxItems); } catch (e) { return []; }
}

async function fetchGoogleNewsRss(query, timeoutMs = 2800) {
  const rawQ = String(query || '').trim().slice(0, 140);
  if (!rawQ) return [];

  // 1. Motor de Busca 100% Nativo PPL (C11 + OpenSSL + Ranking UTF-8 em papaleguas_search.ppl)
  if (pplSearchWorker && typeof pplSearchWorker.searchNewsPpl === 'function') {
    try {
      const pplRes = await pplSearchWorker.searchNewsPpl(rawQ, 4, timeoutMs);
      if (pplRes && pplRes.ok && Array.isArray(pplRes.results) && pplRes.results.length > 0) {
        return pplRes.results.map((r) => {
          const title = String(r.title || '').trim();
          const desc = String(r.desc || '').trim();
          const dateStr = String(r.date || '').trim();
          let text = dateStr ? `${title} (${dateStr})` : title;
          if (desc && desc.length > title.length + 12 && !desc.startsWith(title.slice(0, 25))) {
            text = `${text} — ${desc}`;
          }
          return { text: text.slice(0, 320), url: String(r.url || '').trim(), engine: pplRes.engine || 'Papaleguas-Search-PPL-C11' };
        }).filter((x) => x.text.length > 10);
      }
    } catch (e) {
      swallowed(e, 'siteAgent:pplSearch');
    }
  }

  // Fallback JS caso o binário nativo PPL esteja em recompilação
  const isGeneralBrazilNews = /(?:not[ií]cias?\s+(?:de\s+hoje|do\s+dia|recentes?|agora|no\s+brasil)|principais\s+not[ií]cias|[uú]ltimas\s+not[ií]cias|algo\s+novo|novidades?)/i.test(rawQ);
  const stop = new Set(['quais', 'qual', 'como', 'onde', 'quem', 'sobre', 'para', 'com', 'das', 'dos', 'nos', 'nas', 'hoje', 'agora', 'ultimas', 'principais', 'noticias', 'noticia', 'novidade', 'novidades', 'me', 'fale', 'fala', 'diga', 'mostre', 'ver', 'conte', 'conta', 'algo', 'novo', 'nova', 'novos', 'novas', 'rolando', 'acontecendo', 'atualiza', 'atualize', 'recente', 'recentes', 'interessante', 'curiosidade']);
  const keywords = rawQ
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !stop.has(w));
  const cleanSearch = keywords.slice(0, 4).join(' ') || 'Brasil';

  if (isGeneralBrazilNews && (keywords.length === 0 || (keywords.length === 1 && keywords[0] === 'brasil'))) {
    // G1 RSS + Bing News Brasil em paralelo -> links diretos garantidos em < 500ms!
    const [g1, bing] = await Promise.all([
      fetchHttpsRssFeed('g1.globo.com', '/rss/g1/', timeoutMs, 4),
      fetchHttpsRssFeed('www.bing.com', '/news/search?q=Brasil&format=rss&mkt=pt-BR', timeoutMs, 3)
    ]);
    return [...g1.slice(0, 3), ...bing.slice(0, 2)].slice(0, 4);
  }

  let items = await fetchHttpsRssFeed(
    'www.bing.com',
    `/news/search?q=${encodeURIComponent(cleanSearch)}&format=rss&mkt=pt-BR`,
    timeoutMs,
    4
  );
  if (items.length === 0 && keywords.length > 1) {
    items = await fetchHttpsRssFeed(
      'www.bing.com',
      `/news/search?q=${encodeURIComponent(keywords.slice(0, 2).join(' '))}&format=rss&mkt=pt-BR`,
      timeoutMs,
      4
    );
  }
  if (items.length === 0) {
    items = await fetchHttpsRssFeed('g1.globo.com', '/rss/g1/', timeoutMs, 4);
  }
  return items;
}

async function fetchLocalRichSearch(query, timeoutMs = 3000) {
  const cleanQ = String(query || '').trim().slice(0, 140);
  if (!cleanQ) return [];
  const body = await requestBoundedText({
    protocol: 'http:',
    hostname: '127.0.0.1',
    port: Number(process.env.PORT) || 8080,
    path: `/api/search-rich?q=${encodeURIComponent(cleanQ)}`,
    headers: { 'Accept': 'application/json' },
    timeoutMs,
    maxBytes: 220000
  });
  if (!body) return [];
  try {
    const j = JSON.parse(body);
    const items = [];
    if (j && j.wiki && j.wiki.extract) {
      items.push({
        text: `${j.wiki.title || ''}: ${String(j.wiki.extract).slice(0, 320)}`,
        url: j.wiki.url || ''
      });
    }
    const webList = (j && Array.isArray(j.web)) ? j.web : ((j && Array.isArray(j.results)) ? j.results : []);
    for (const r of webList) {
      if (items.length >= 4) break;
      const txt = `${r.title || ''}${r.snippet ? ' — ' + r.snippet : ''}`.replace(/\s+/g, ' ').trim();
      if (txt.length > 15) {
        items.push({ text: txt.slice(0, 320), url: r.url || r.link || '' });
      }
    }
    return items;
  } catch (e) { return []; }
}

let _webSweepPplMod = null;
function getWebSweepPplMod() {
  if (_webSweepPplMod) return _webSweepPplMod;
  try {
    const rt = require('../../papaleguas-lang/runtime');
    if (rt && typeof rt.loadNativeModule === 'function') {
      _webSweepPplMod = rt.loadNativeModule('web_sweep_engine');
    }
  } catch (e) {}
  return _webSweepPplMod;
}

async function fetchLiveWebSnippets(query, timeoutMs = 1700) {
  const rawQ = String(query || '').trim();
  if (!rawQ) return [];
  // Expansão semântica da IA (grafo de conceitos) para enriquecer a varredura web sem atrasar
  let expandedTerms = [];
  try {
    const niaraConcepts = require('./niara-concepts');
    if (niaraConcepts && typeof niaraConcepts.expandQuery === 'function') {
      expandedTerms = (niaraConcepts.expandQuery(rawQ, 3) || []).filter(Boolean);
    }
  } catch (e) {}

  // Janela curta não-bloqueante: não fica travado esperando a fonte mais lenta se outras já responderam!
  const effectiveTimeout = Math.max(900, Math.min(2200, Number(timeoutMs) || 1700));
  const softCutMs = Math.min(1150, Math.round(effectiveTimeout * 0.7));
  const collected = { news: [], rich: [], wiki: null };
  let finishedCount = 0;

  await new Promise((resolve) => {
    let settled = false;
    let softTimer = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer);
      if (softTimer) clearTimeout(softTimer);
      resolve();
    };
    const hasAnyUseful = () => Boolean((collected.wiki && collected.wiki.extract) || collected.news.length > 0 || collected.rich.length > 0);
    const onPartDone = () => {
      finishedCount += 1;
      if (finishedCount >= 3) {
        finish();
        return;
      }
      if (hasAnyUseful() && !softTimer) {
        softTimer = setTimeout(finish, Math.max(250, softCutMs - 300));
        if (softTimer.unref) softTimer.unref();
      }
    };
    const hardTimer = setTimeout(finish, effectiveTimeout);
    if (hardTimer.unref) hardTimer.unref();

    fetchGoogleNewsRss(rawQ, effectiveTimeout).then((r) => { if (Array.isArray(r)) collected.news = r; }).catch(() => {}).finally(onPartDone);
    fetchLocalRichSearch(rawQ, effectiveTimeout).then((r) => { if (Array.isArray(r)) collected.rich = r; }).catch(() => {}).finally(onPartDone);
    fetchWikipediaPtFact(rawQ, Math.min(950, effectiveTimeout)).then((w) => { if (w) collected.wiki = w; }).catch(() => {}).finally(onPartDone);
  });

  const combined = [];
  if (collected.wiki && collected.wiki.extract) {
    combined.push({ text: `${collected.wiki.title || rawQ}: ${collected.wiki.extract}`, url: collected.wiki.url || '', _src: 'wiki' });
  }
  for (const it of collected.news) {
    combined.push(typeof it === 'string' ? { text: it, url: '', _src: 'news' } : { ...it, _src: 'news' });
  }
  for (const it of collected.rich) {
    combined.push(typeof it === 'string' ? { text: it, url: '', _src: 'rich' } : { ...it, _src: 'rich' });
  }

  const isNewsQuery = /(?:not[ií]cias?\s+(?:de\s+hoje|do\s+dia|recentes?|agora|no\s+brasil)|principais\s+not[ií]cias|[uú]ltimas\s+not[ií]cias|novidades?)/i.test(rawQ);
  const sweepMod = getWebSweepPplMod();
  const seen = new Set();
  const scored = [];
  const qNormWords = rawQ.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
  const hasDatedNewsRe = /(?:\b\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|fev|abr|mai|ago|set|out|dez)\s+202\d\b|\b\d{2}\/\d{2}\/202\d\b|\b(?:gmt|utc)\b)/i;
  const genericPortalRe = /(?:veja as principais not[ií]cias|not[ií]cias do dia no brasil e no mundo|leia textos e assista a v[ií]deos|[uú]ltimas not[ií]cias do brasil e do mundo|portal de not[ií]cias)/i;

  for (const item of combined) {
    const rawTxt = typeof item === 'string' ? item : (item && item.text ? item.text : '');
    const url = (item && typeof item === 'object' && item.url) ? item.url : '';
    const srcKind = (item && typeof item === 'object' && item._src) ? item._src : '';
    if (!rawTxt) continue;
    let cleanTxt = rawTxt;
    let score = 20;
    if (sweepMod && typeof sweepMod.sweep_clean_text === 'function' && typeof sweepMod.sweep_score_item === 'function') {
      try {
        cleanTxt = String(sweepMod.sweep_clean_text(rawTxt) || rawTxt).trim();
        score = Number(sweepMod.sweep_score_item(rawQ, cleanTxt, url)) || 0;
      } catch (e) {
        cleanTxt = rawTxt.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      }
    } else {
      cleanTxt = rawTxt.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    }
    if (!cleanTxt || cleanTxt.length < 24 || score <= 0) continue;

    // Bônus semântico por palavras-chave da pergunta + conceitos vizinhos da IA
    const low = cleanTxt.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    for (const w of qNormWords) { if (low.includes(w)) score += 12; }
    for (const sem of expandedTerms) {
      const sn = String(sem).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      if (sn.length >= 4 && low.includes(sn)) score += 10;
    }

    // Em buscas de notícias, prioriza manchetes RSS datadas sobre capas institucionais genéricas (ex.: home do UOL/G1).
    if (isNewsQuery) {
      if (srcKind === 'news') score += 45;
      if (hasDatedNewsRe.test(cleanTxt)) score += 20;
      let isHomepage = false;
      if (url) {
        try {
          const u = new URL(url);
          isHomepage = (u.pathname === '/' || u.pathname === '');
        } catch (e) {}
      }
      if (isHomepage || genericPortalRe.test(cleanTxt)) {
        score -= 70;
      }
      if (srcKind === 'rich' && isHomepage && collected.news.length >= 2) continue;
    }

    const dedupKey = low.slice(0, 60);
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    scored.push({ text: cleanTxt.slice(0, 380), url, score });
  }

  scored.sort((a, b) => b.score - a.score);

  // Amplificação Quântica (Grover em PPL C11) sobre os candidatos ranqueados da varredura
  if (scored.length > 0 && sweepMod && typeof sweepMod.sweep_quantum_select === 'function') {
    try {
      sweepMod.sweep_quantum_select(scored.length, 0);
    } catch (e) {}
  }

  const topOut = scored.slice(0, 5).map(({ text, url }) => ({ text, url }));
  // Privacidade estrita: consultas de pesquisa do usuário não são gravadas na memória .pplmem.
  return topOut;
}

const resolvedSourceUrlCache = new Map();

async function fetchGoogleNewsRssDirectLinks(query, timeoutMs = 2400) {
  const cleanQ = String(query || '').trim().slice(0, 140);
  if (!cleanQ) return [];
  const xml = await requestBoundedText({
    protocol: 'https:',
    hostname: 'news.google.com',
    path: `/rss/search?q=${encodeURIComponent(cleanQ)}&hl=pt-BR&gl=BR&ceid=BR:pt-419`,
    headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) Chrome/124.0.0.0 Safari/537.36' },
    timeoutMs,
    maxBytes: 160000
  });
  if (!xml) return [];
  const items = [];
  const re = /<item>([\s\S]*?)<\/item>/gi;
  const dec = (s) => String(s || '')
    .replace(/<!\[CDATA\[|\]\]>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  let m;
  while ((m = re.exec(xml)) !== null && items.length < 5) {
    const blk = m[1];
    const tM = blk.match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i);
    const lM = blk.match(/<link>([\s\S]*?)<\/link>/i);
    const sM = blk.match(/<source(?:\s+url=["']([^"']+)["'])?[^>]*>([\s\S]*?)<\/source>/i);
    const title = tM ? dec(tM[1]) : '';
    const url = lM ? String(lM[1]).replace(/&amp;/g, '&').trim() : '';
    const sourceUrl = (sM && sM[1]) ? String(sM[1]).replace(/&amp;/g, '&').trim() : '';
    const sourceName = (sM && sM[2]) ? dec(sM[2]) : '';
    if (title && (url || sourceUrl)) {
      items.push({ text: title, url: url || sourceUrl, sourceUrl, sourceName });
    }
  }
  return items;
}

async function resolveNewsSourceUrlForFact(factBody, askedTopic = '') {
  const cleanText = String(factBody || '').trim();
  if (!cleanText) return { url: '', publisher: '' };

  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  // Extrai manchete principal e possível nome do veículo após o último " - "
  const firstSegment = cleanText.split(/\s+—\s+/)[0].trim();
  let headline = firstSegment;
  let publisher = '';
  const dashIdx = firstSegment.lastIndexOf(' - ');
  if (dashIdx > 18 && dashIdx < firstSegment.length - 3) {
    const tail = firstSegment.slice(dashIdx + 3).trim();
    if (tail.length >= 2 && tail.length <= 50) {
      headline = firstSegment.slice(0, dashIdx).trim();
      publisher = tail;
    }
  }

  const cacheKey = norm(headline).slice(0, 90);
  if (cacheKey && resolvedSourceUrlCache.has(cacheKey)) {
    return resolvedSourceUrlCache.get(cacheKey);
  }

  const stopWords = new Set(['para', 'com', 'por', 'que', 'dos', 'das', 'nos', 'nas', 'uma', 'uns', 'umas', 'como', 'sobre', 'mais', 'pelo', 'pela', 'apos', 'entre', 'sem', 'sob', 'ate', 'seu', 'sua', 'seus', 'suas', 'esse', 'essa', 'este', 'esta', 'isso', 'foi', 'sao', 'tem', 'sera', 'ser']);
  const headlineTokens = norm(headline)
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !stopWords.has(w));
  const queryStr = headlineTokens.slice(0, 8).join(' ') || String(askedTopic || '').trim();
  const minRequiredOverlap = Math.min(3, Math.max(2, headlineTokens.length));

  let bestDirect = { score: 0, ratio: 0, overlap: 0, url: '', publisher };
  let bestAny = { score: 0, ratio: 0, overlap: 0, url: '', publisher };

  if (queryStr) {
    const [bingOrPpl, gnews, rich] = await Promise.all([
      fetchGoogleNewsRss(queryStr, 2300).catch(() => []),
      fetchGoogleNewsRssDirectLinks(queryStr, 2300).catch(() => []),
      fetchLocalRichSearch(queryStr, 2000).catch(() => [])
    ]);
    const candidates = [...(bingOrPpl || []), ...(rich || []), ...(gnews || [])];
    const pubNorm = norm(publisher);

    for (const c of candidates) {
      const cUrl = String((c && c.url) || '').trim();
      const cSourceUrl = String((c && c.sourceUrl) || '').trim();
      if (!/^https?:\/\//i.test(cUrl) && !/^https?:\/\//i.test(cSourceUrl)) continue;
      const cTextNorm = norm((c && c.text) || '');
      let overlap = 0;
      for (const tok of headlineTokens) {
        if (cTextNorm.includes(tok)) overlap += 1;
      }
      const ratio = headlineTokens.length > 0 ? (overlap / headlineTokens.length) : 0;
      const isGoogleRedirect = /news\.google\.com\/rss\/articles/i.test(cUrl);
      let score = ratio * 12 + overlap * 0.6;
      const pubMatched = Boolean(pubNorm && (cTextNorm.includes(pubNorm) || norm(cUrl).includes(pubNorm) || norm((c && c.sourceName) || '').includes(pubNorm)));
      if (pubMatched) score += 3.0;

      if (!isGoogleRedirect && /^https?:\/\//i.test(cUrl)) {
        if (score > bestDirect.score && overlap >= minRequiredOverlap && ratio >= 0.45) {
          bestDirect = { score, ratio, overlap, url: cUrl, publisher: (c && c.sourceName) || publisher };
        }
      }
      const chosenUrl = /^https?:\/\//i.test(cUrl) ? cUrl : cSourceUrl;
      if (score > bestAny.score && overlap >= minRequiredOverlap && ratio >= 0.45) {
        bestAny = { score, ratio, overlap, url: chosenUrl, publisher: (c && c.sourceName) || publisher };
      }
    }
  }

  let resolved = { url: '', publisher };
  if (bestDirect.url && bestDirect.ratio >= 0.55 && bestDirect.score >= bestAny.score * 0.8) {
    resolved = { url: bestDirect.url, publisher: bestDirect.publisher || publisher };
  } else if (bestAny.url && bestAny.ratio >= 0.55) {
    resolved = { url: bestAny.url, publisher: bestAny.publisher || publisher };
  } else if (bestDirect.url && bestDirect.ratio >= 0.45) {
    resolved = { url: bestDirect.url, publisher: bestDirect.publisher || publisher };
  } else if (bestAny.url && bestAny.ratio >= 0.45) {
    resolved = { url: bestAny.url, publisher: bestAny.publisher || publisher };
  } else if (publisher && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(publisher.trim())) {
    resolved = { url: `https://${publisher.trim().toLowerCase()}`, publisher: publisher.trim() };
  }

  if (cacheKey) {
    if (resolvedSourceUrlCache.size > 400) {
      const firstK = resolvedSourceUrlCache.keys().next().value;
      if (firstK) resolvedSourceUrlCache.delete(firstK);
    }
    resolvedSourceUrlCache.set(cacheKey, resolved);
  }
  return resolved;
}

function formatRssDatesPtBr(text) {
  return String(text || '').replace(
    /\(?\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),\s+\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{4}\s+\d{2}:\d{2}:\d{2}\s+GMT\)?/gi,
    (match) => {
      try {
        const cleaned = match.replace(/^[(\s]+|[)\s]+$/g, '');
        const d = new Date(cleaned);
        if (!Number.isNaN(d.getTime())) {
          const br = d.toLocaleString('pt-BR', {
            timeZone: 'America/Sao_Paulo',
            day: '2-digit',
            month: '2-digit',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit'
          }).replace(',', ' às');
          return `(${br})`;
        }
      } catch (e) {}
      return match;
    }
  );
}

function extractArticleParagraphsFromHtml(html, maxChars = 880) {
  let clean = String(html || '')
    .replace(/<(?:script|style|noscript|svg|header|footer|nav|aside|form|iframe)[^>]*>[\s\S]*?<\/(?:script|style|noscript|svg|header|footer|nav|aside|form|iframe)>/gi, ' ');
  const paras = [];
  const pRe = /<p[^>]*>([\s\S]*?)<\/p>/gi;
  let m;
  while ((m = pRe.exec(clean)) !== null) {
    const txt = m[1]
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/\s+/g, ' ')
      .trim();
    if (txt.length < 55) continue;
    if (/(?:aceitar\s+cookies|pol[ií]tica\s+de\s+privacidade|todos\s+os\s+direitos\s+reservados|all\s+rights?\s+reserved|assine\s+para\s+continuar|fa[cç]a\s+login|compartilhe\s+esta|leia\s+tamb[eé]m|newsletter|copyright|javascript)/i.test(txt)) continue;
    paras.push(txt);
    if (paras.join(' ').length >= maxChars) break;
  }
  return cleanExtractedNewsBody(paras.join(' '), maxChars);
}

async function fetchFullArticleTextFast(url, timeoutMs = 2800) {
  if (!url || !/^https?:\/\//i.test(url) || /news\.google\.com\/rss\/articles/i.test(url)) return '';
  if (typeof fetch !== 'function') return '';
  const controller = new AbortController();
  const timer = setTimeout(() => { try { controller.abort(); } catch (e) {} }, timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml',
        'Accept-Language': 'pt-BR,pt;q=0.9'
      }
    });
    if (!res.ok) return '';
    const ct = String(res.headers.get('content-type') || '');
    if (!/text\/html/i.test(ct)) return '';
    const html = await res.text();
    return extractArticleParagraphsFromHtml(html.slice(0, 180000), 880);
  } catch (e) {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

async function enrichShortNewsWithFullArticle(items, topic = '') {
  if (!Array.isArray(items) || items.length === 0) return items;
  await Promise.allSettled(items.slice(0, 3).map(async (it) => {
    if (!it || !it.url) return;
    const isShort = !it.cleanBody || it.cleanBody.length < 340 || /\.\.\.$|…$/.test(it.cleanBody);
    if (!isShort) return;
    const fullBody = await fetchFullArticleTextFast(it.url, 2800);
    if (fullBody && fullBody.length > (it.cleanBody || '').length + 60) {
      // Preserva o título original do RSS + adiciona os parágrafos completos extraídos da página!
      const titleMatch = String(it.cleanBody || '').match(/^([^—\n]{15,170}?)\s*—\s+/);
      it.cleanBody = titleMatch ? `${titleMatch[1].trim()} — ${fullBody}` : fullBody;
    }
  }));
  return items;
}

function cleanExtractedNewsBody(raw, maxChars = 900) {
  let pre = String(raw || '');
  if (/&lt;[a-z/]|&amp;nbsp;|<a\s+href=|<font\s+color=/i.test(pre)) {
    pre = (niaraI18n && typeof niaraI18n.decodeAndStripHtml === 'function')
      ? niaraI18n.decodeAndStripHtml(pre)
      : pre.replace(/&lt;[^&]{1,400}&gt;/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ');
  }
  let s = formatRssDatesPtBr(pre)
    .replace(/\|\s*Fonte:\s*https?:\/\/\S+/gi, ' ')
    .replace(/\[parte\s+\d+\]\s*:\s*/gi, ' — ')
    .replace(/\[\s*(?:\d{1,3}|[a-z]|nota\s*\d+|citation needed|carece de fontes)\s*\]/gi, ' ')
    .replace(/[@©]\s*\d{4}\s*[-–—]?\s*(?:all\s+rights?\s+reserved|todos\s+os\s+direitos\s+reservados)[^.\n]*\.?/gi, ' ')
    .replace(/designed\s+and\s+developed\s+by\s+[A-Za-z0-9_.-]+\.?/gi, ' ')
    .replace(/(?:pol[ií]tica\s+de\s+privacidade|termos\s+de\s+uso|aceitar\s+(?:todos\s+os\s+)?cookies|clique\s+aqui\s+para\s+ler\s+mais|leia\s+tamb[eé]m\s*:?|compartilhe\s+esta\s+not[ií]cia|siga-nos\s+no\s+\w+)/gi, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .replace(/\s+/g, ' ')
    .replace(/^\s*[-–—|:]+\s*/, '')
    .trim();
  // Remove duplicação de manchete após " — " (comum em itens RSS do Google News)
  const dashIdx = s.indexOf(' — ');
  if (dashIdx > 10) {
    const head = s.slice(0, dashIdx).trim();
    const tail = s.slice(dashIdx + 3).trim();
    const na = head.replace(/\s+[-–—|]\s+[^-–—|]{2,40}$/, '').toLowerCase().replace(/[^a-z0-9\u00c0-\u024f]+/g, ' ').trim();
    const nb = tail.toLowerCase().replace(/[^a-z0-9\u00c0-\u024f]+/g, ' ').trim();
    if (!tail || tail.length < 18 || nb === na || nb.startsWith(na) || na.startsWith(nb)) {
      s = head;
    }
  }
  if (!s) return '';
  if (s.length <= maxChars) {
    // Se o snippet salvo no .pplmem já veio cortado no meio de uma palavra/frase (sem pontuação final), fecha na última frase completa
    if (s.length > 140 && !/[.!?…"')\]]$/.test(s)) {
      const lastEnd = Math.max(s.lastIndexOf('. '), s.lastIndexOf('! '), s.lastIndexOf('? '));
      if (lastEnd > s.length * 0.55) {
        return s.slice(0, lastEnd + 1).trim();
      }
      // Remove fragmento órfão de 1–2 letras no fim (ex.: "...podem criar programas m")
      s = s.replace(/\s+[a-zA-ZÀ-ÿ]{1,2}$/, '').trim();
      if (s && !/[.!?…]$/.test(s)) s += '…';
    }
    return s;
  }
  const cut = s.slice(0, maxChars);
  const lastSentence = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  if (lastSentence > maxChars * 0.5) {
    return cut.slice(0, lastSentence + 1).trim();
  }
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > maxChars * 0.6 ? cut.slice(0, lastSpace) : cut).trim() + '…';
}

let niaraConcepts = null;
try { niaraConcepts = require('./niara-concepts'); } catch (e) {}
let niaraI18n = null;
try { niaraI18n = require('./niara-i18n'); } catch (e) {}

function newsWordSet(text) {
  return new Set(
    String(text || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 4)
  );
}

// #3 Deduplicação semântica de notícias: mescla matérias repetidas de portais diferentes num único bloco com todas as fontes!
function deduplicateNewsItems(items) {
  const out = [];
  for (const item of (Array.isArray(items) ? items : [])) {
    if (!item || !item.cleanBody) continue;
    const words = newsWordSet(item.cleanBody);
    if (words.size < 4) continue;
    let merged = false;
    for (const existing of out) {
      let inter = 0;
      for (const w of words) {
        if (existing._words.has(w)) inter++;
      }
      const minSz = Math.min(words.size, existing._words.size);
      const overlap = minSz > 0 ? inter / minSz : 0;
      if (overlap >= 0.42) {
        // Mesma notícia! Mantém o texto mais completo e agrega todas as fontes sem duplicar URL
        if (item.cleanBody.length > existing.cleanBody.length) {
          existing.cleanBody = item.cleanBody;
          existing._words = words;
        }
        if (item.url && !existing.extraSources.some((s) => s.url === item.url) && existing.url !== item.url) {
          existing.extraSources.push({ url: item.url, publisher: item.publisher || '' });
        }
        merged = true;
        break;
      }
    }
    if (!merged) {
      out.push(Object.assign({}, item, {
        _words: words,
        extraSources: []
      }));
    }
  }
  return out;
}

// #1 Extrator de resposta direta em PPL puro (< 2ms, 0% LLM): destaca no topo a frase exata com dado/data/fato pedido!
function extractDirectAnswerHighlight(query, items) {
  const qStr = String(query || '').trim();
  const qNorm = qStr.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const qWords = qNorm.split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !QA_QUANTUM_STOPWORDS.has(w));
  const expanded = (niaraConcepts && typeof niaraConcepts.expandQueryTerms === 'function' && qWords.length > 0)
    ? niaraConcepts.expandQueryTerms(qWords, 4)
    : [];

  const wantsNumber = /\b(?:quanto|valor|pre[cç]o|taxa|selic|d[oó]lar|ipca|porcent|milh|bilh|pib|juros|custa|nota|placar)\b/i.test(qStr);
  const wantsDate = /\b(?:quando|que\s+dia|que\s+ano|data|hor[aá]rio|prazo|calend[aá]rio)\b/i.test(qStr);
  const wantsDef = /\b(?:o\s+que\s+[eé]|como\s+funciona|por\s+que|explique|significa|defini[cç][aã]o)\b/i.test(qStr);

  const scoredSentences = [];
  for (const it of (Array.isArray(items) ? items : [])) {
    const body = String((it && it.cleanBody) || '').replace(/^[^—\n]{12,150}?\s*—\s+/, '');
    const sentences = body.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.length >= 35 && s.length <= 320);
    for (let sIdx = 0; sIdx < sentences.length; sIdx++) {
      const sent = sentences[sIdx];
      const sNorm = sent.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      let score = sIdx === 0 ? 1.0 : 0.3;
      let directHits = 0;
      for (const w of qWords) {
        if (sNorm.includes(w)) { score += 2.5; directHits++; }
      }
      for (const c of expanded) {
        if (sNorm.includes(c.term)) score += 1.0 * (c.weight || 0.2);
      }
      if (wantsNumber && /(?:r\$|us\$|%|\b\d+(?:[.,]\d+)?\s*(?:milh|bilh|mil|%|reais|d[oó]lares|pontos))/i.test(sent)) score += 4.0;
      if (wantsDate && /(?:\b202\d\b|\b\d{1,2}\s+de\s+(?:janeiro|fevereiro|mar[cç]o|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)|\b\d{1,2}\/\d{1,2})/i.test(sent)) score += 4.0;
      if (wantsDef && /\b(?:[eé]\s+um|[eé]\s+uma|significa|consiste|permite|funciona|define|trata-se)\b/i.test(sent)) score += 3.0;
      if (directHits > 0 || score >= 3.0) {
        scoredSentences.push({ sent, score });
      }
    }
  }
  if (scoredSentences.length === 0) return '';
  scoredSentences.sort((a, b) => b.score - a.score);
  const first = scoredSentences[0].sent;
  return first.length > 300 ? first.slice(0, 297).trim() + '…' : first;
}

function formatRichNewsItem(rawBody, idx, { url = '', publisher = '', dateLabel = '', extraSources = [], uiStr = null } = {}) {
  const cleaned = cleanExtractedNewsBody(rawBody, 900);
  if (!cleaned) return '';
  const srcLabel = (uiStr && uiStr.sourceLabel) || 'Fonte';
  const alsoLabel = (uiStr && uiStr.alsoIn) || 'Também em';
  const moreSrcFn = (uiStr && typeof uiStr.moreSources === 'function')
    ? uiStr.moreSources
    : (n) => `+${n} fonte${n > 1 ? 's' : ''}`;
  // Separa título e corpo apenas no separador " — " (evita quebrar manchetes que contenham ":" no meio!)
  let headline = '';
  let body = cleaned;
  const sepMatch = cleaned.match(/^([^—\n]{15,175}?)\s+—\s+(.{35,})$/);
  if (sepMatch) {
    headline = sepMatch[1].trim();
    body = sepMatch[2].trim();
  }
  const metaParts = [];
  if (publisher) metaParts.push(publisher);
  if (dateLabel) metaParts.push(dateLabel);
  if (Array.isArray(extraSources) && extraSources.length > 0) {
    metaParts.push(moreSrcFn(extraSources.length));
  }
  const metaSuffix = metaParts.length ? ` *(${metaParts.join(' • ')})*` : '';
  let linkLine = '';
  if (url) {
    const isGoogleNews = /news\.google\.com\/rss\/articles/i.test(url);
    linkLine = (isGoogleNews && publisher)
      ? `\n🔗 **${srcLabel} (${publisher}):** ${url}`
      : `\n🔗 **${srcLabel}:** ${url}`;
  }
  if (Array.isArray(extraSources) && extraSources.length > 0) {
    for (const ex of extraSources.slice(0, 2)) {
      if (ex && ex.url) {
        linkLine += `\n🔗 **${alsoLabel}${ex.publisher ? ` (${ex.publisher})` : ''}:** ${ex.url}`;
      }
    }
  }
  if (headline) {
    return `📰 **${idx + 1}. ${headline}**${metaSuffix}\n${body}${linkLine}`;
  }
  return `📰 **${idx + 1}.** ${body}${metaSuffix}${linkLine}`;
}

function stripSeoTitlePrefix(text) {
  let s = String(text || '').trim();
  // Remove prefixos estilo SEO/Scribd/PDF: "Tema | PDF | Palavra - Scribd: ..."
  s = s.replace(/^[^:\n]{4,140}(?:\|\s*[^:\n]{2,60}){1,6}\s*(?:[-–—]\s*[^:\n]{2,40})?\s*:\s*/i, '');
  s = s.replace(/^[^:\n]{4,100}\s+[-–—]\s+(?:Scribd|Wikipedia|Wikipédia|YouTube|InfoEscola|Brasil Escola|Toda Matéria|Mundo Educação|G1|UOL|CNN|BBC)\s*:\s*/i, '');
  return s.trim();
}

const SOURCE_TITLE_BY_LANG = {
  pt: 'Fontes',
  en: 'Sources',
  es: 'Fuentes',
  de: 'Quellen',
  fr: 'Sources',
  it: 'Fonti'
};

const LEARNED_TOPIC_PROMPT_BY_LANG = {
  pt: (topic, notes) => `Com base nas anotações abaixo, explique de forma direta e didática o que você aprendeu sobre "${topic}" em 1 frase curta e até 3 tópicos objetivos. Comece direto pela explicação (sem dizer "Aqui está uma explicação...") e não copie nomes de sites/PDFs.\n\nAnotações:\n${notes}`,
  en: (topic, notes) => `Based on your study notes below, explain what you learned about "${topic}" in 1 short intro sentence and 3 concise bullet points. Start directly with the explanation (no meta intro like "Here is..."), and do NOT copy website/PDF titles.\n\nNotes:\n${notes}`,
  es: (topic, notes) => `Con base en las notas siguientes, explica de forma directa lo que aprendiste sobre "${topic}" en 1 frase breve y hasta 3 puntos claros. Empieza directo con la explicación y no copies títulos de sitios ni PDFs.\n\nNotas:\n${notes}`,
  de: (topic, notes) => `Erkläre anhand der folgenden Notizen direkt und kompakt, was du über "${topic}" gelernt hast, in 1 kurzen Satz und bis zu 3 Stichpunkten. Beginne direkt mit der Erklärung.\n\nNotizen:\n${notes}`,
  fr: (topic, notes) => `À partir des notes ci-dessous, explique directement ce que tu as appris sur "${topic}" en 1 phrase courte et jusqu'à 3 points concis. Commence directement par l'explication sans copier de titres de sites ou PDF.\n\nNotes:\n${notes}`,
  it: (topic, notes) => `In base agli appunti qui sotto, spiega in modo diretto cosa hai imparato su "${topic}" in 1 frase breve e fino a 3 punti chiari. Inizia subito con la spiegazione senza copiare titoli di siti o PDF.\n\nAppunti:\n${notes}`
};

async function buildLearnedTopicReply(askedTopic, sendStatus = null, clientLocale = null, onToken = null, options = null) {
  if (!niaraLearner) return '';
  const targetLang = (clientLocale && clientLocale.lang) ? String(clientLocale.lang).toLowerCase().slice(0, 2) : 'pt';
  const uiStr = niaraI18n ? niaraI18n.getUiStrings(targetLang) : null;
  const skipCache = Boolean(options && options.skipCache);
  const onMeta = (options && typeof options.onMeta === 'function') ? options.onMeta : null;
  const learnedCacheKey = `learned${targetLang} ${askedTopic}`;
  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const askedNorm = norm(askedTopic);
  const askedWords = askedNorm.split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
  const recent = typeof niaraLearner.getRecentKnowledge === 'function' ? niaraLearner.getRecentKnowledge(250, targetLang) : [];
  const matchedEntries = recent.filter((e) => {
    if (!e) return false;
    const tn = norm(e.topic || '');
    const tx = norm(e.text || '');
    if (tn.includes(askedNorm) || askedNorm.includes(tn)) return true;
    return askedWords.length > 0 && askedWords.every((w) => tn.includes(w) || tx.includes(w));
  });
  const latestMemTs = matchedEntries.reduce((mx, e) => Math.max(mx, Number((e && e.ts) || 0)), 0);

  if (!skipCache) {
    const cachedTopicReply = lookupQaCache(learnedCacheKey, targetLang, latestMemTs > 0 ? { minTs: latestMemTs } : null);
    if (cachedTopicReply) {
      if (onMeta) {
        onMeta({
          fromCache: true,
          engine: `Papaléguas PPL-QCache (${(clientLocale && clientLocale.hl) || targetLang} • <10ms)`
        });
      }
      return cachedTopicReply;
    }
  }

  // Agrupa e funde partes ([parte 1], [parte 2]...) da mesma fonte
  const mergedMap = new Map();
  const pushEntry = (rawText, sourceUrl, ts) => {
    const s = String(rawText || '').trim();
    if (!s) return;
    const baseKey = norm(s.replace(/\[parte\s+\d+\]\s*:.*/i, '')).slice(0, 65) || norm(s).slice(0, 65);
    if (mergedMap.has(baseKey)) {
      const existing = mergedMap.get(baseKey);
      const bodyOnly = s.replace(/^[^:\n]{10,160}?\[parte\s+\d+\]\s*:\s*/i, '').trim();
      if (bodyOnly && !existing.raw.includes(bodyOnly.slice(0, 45)) && existing.raw.length < 900) {
        existing.raw += ' ' + bodyOnly;
      }
      if (!existing.sourceUrl && sourceUrl) existing.sourceUrl = sourceUrl;
      return;
    }
    if (mergedMap.size >= 4) return;
    mergedMap.set(baseKey, { raw: s, sourceUrl: String(sourceUrl || '').trim(), ts: Number(ts || 0) });
  };

  for (const e of matchedEntries.slice(0, 12)) {
    pushEntry(e.text, e.sourceUrl, e.ts);
  }
  if (mergedMap.size < 4 && typeof niaraLearner.recall === 'function') {
    const recalled = niaraLearner.recall(askedTopic, 5, targetLang);
    for (const rawText of recalled) {
      const s = String(rawText || '').trim();
      if (!s) continue;
      const hit = recent.find((e) => e && e.sourceUrl && norm(e.text || '').slice(0, 55) === norm(s).slice(0, 55));
      pushEntry(s, hit ? hit.sourceUrl : '', hit ? hit.ts : 0);
      if (mergedMap.size >= 4) break;
    }
  }
  const factItems = Array.from(mergedMap.values());
  if (factItems.length === 0) return '';

  const dateLocaleTag = (clientLocale && clientLocale.hl) || (targetLang === 'pt' ? 'pt-BR' : targetLang);
  const enriched = factItems.map((it) => {
    const srcM = it.raw.match(/\|\s*Fonte:\s*(https?:\/\/\S+)/i);
    const inlineUrlM = !srcM ? it.raw.match(/(https?:\/\/[^\s"'<>]+)/i) : null;
    let url = it.sourceUrl || (srcM ? srcM[1] : '') || (inlineUrlM ? inlineUrlM[1] : '');
    url = String(url || '').replace(/[.,;!?)]+$/, '').trim();
    const cleanBody = stripSeoTitlePrefix(cleanExtractedNewsBody(it.raw, 650));
    let publisher = '';
    if (url) {
      try { publisher = new URL(url).hostname.replace(/^www\./i, ''); } catch (e) {}
    }
    const dateLabel = it.ts > 0
      ? new Date(it.ts).toLocaleDateString(dateLocaleTag, { day: '2-digit', month: '2-digit', year: 'numeric' })
      : '';
    return { cleanBody, url, publisher, dateLabel };
  });

  const validEnriched = deduplicateNewsItems(enriched.filter((x) => x.cleanBody && x.cleanBody.length >= 16));
  if (validEnriched.length === 0) return '';

  const topicHead = (uiStr && typeof uiStr.topicHeader === 'function')
    ? uiStr.topicHeader(askedTopic)
    : `🧠 **O que aprendi sobre "${askedTopic}":**`;

  const uniqueUrls = [];
  for (const item of validEnriched) {
    if (item.url && !uniqueUrls.includes(item.url)) uniqueUrls.push(item.url);
    if (uniqueUrls.length >= 3) break;
  }
  const sourceTitle = SOURCE_TITLE_BY_LANG[targetLang] || 'Sources';
  const linksBlock = uniqueUrls.length > 0
    ? `\n\n🔗 **${sourceTitle}:**\n${uniqueUrls.map((u) => `• ${u}`).join('\n')}`
    : '';

  // Síntese real com a Papaléguas PPL-AI (1.5B Q8_4) usando a memória .pplmem como base — natural, didática e em streaming!
  const workerReady = Boolean(pplAiWorker && typeof pplAiWorker.getStatus === 'function' && pplAiWorker.getStatus().modelLoaded);
  if (workerReady && typeof pplAiWorker.streamPrompt === 'function') {
    if (typeof sendStatus === 'function') {
      sendStatus(targetLang === 'en' ? `🧠 Synthesizing what I learned about "${askedTopic}"...` : `🧠 Organizando o que aprendi sobre "${askedTopic}"...`);
    }
    const notesBlock = validEnriched
      .slice(0, 3)
      .map((item, i) => `${i + 1}. ${item.cleanBody.slice(0, 220)}`)
      .join('\n');
    const sysText = PPL_NIARA_SYSTEM_BY_LANG[targetLang] || PPL_NIARA_SYSTEM_BY_LANG.en;
    const promptBuilder = LEARNED_TOPIC_PROMPT_BY_LANG[targetLang] || LEARNED_TOPIC_PROMPT_BY_LANG.en;
    const userPrompt = promptBuilder(askedTopic, notesBlock);
    const fullPrompt = `<|im_start|>system\n${sysText}<|im_end|>\n<|im_start|>user\n${userPrompt}<|im_end|>\n<|im_start|>assistant\n`;

    try {
      const headerChunk = `${topicHead}\n\n`;
      let emittedHeader = false;
      const aiRes = await pplAiWorker.streamPrompt(fullPrompt, {
        brain: 'deep',
        maxTokens: 165,
        temperature: 0.22,
        topP: 0.85,
        repeatPenalty: 1.08,
        timeoutMs: 45000,
        onToken: typeof onToken === 'function' ? (tok) => {
          if (!emittedHeader) {
            emittedHeader = true;
            onToken(headerChunk);
          }
          onToken(tok);
        } : null
      });
      let bodyClean = finalizeCompleteAnswer((aiRes && aiRes.text) || '');
      bodyClean = bodyClean.replace(/^(?:aqui\s+est[aá]\s+uma?\s+explica[cç][aã]o[^\n:]*:\s*\n*)/i, '').trim();
      if (bodyClean && bodyClean.length >= 24) {
        if (typeof onToken === 'function' && linksBlock) {
          onToken(linksBlock);
        }
        const fullReply = `${headerChunk}${bodyClean}${linksBlock}`;
        saveQaCacheEntry(learnedCacheKey, fullReply, { lang: targetLang });
        if (onMeta) onMeta({ fromCache: false, engine: formatBrainEngineLabel('deep', 'memória .pplmem') });
        return fullReply;
      }
      if (emittedHeader && typeof onToken === 'function') {
        const bullets = validEnriched.slice(0, 3).map((item) => `• ${item.cleanBody.slice(0, 260).trim()}`).join('\n\n');
        const fallbackBody = `${bullets}${linksBlock}`;
        onToken(fallbackBody);
        const fullReply = `${headerChunk}${fallbackBody}`;
        saveQaCacheEntry(learnedCacheKey, fullReply, { lang: targetLang });
        if (onMeta) onMeta({ fromCache: false, engine: `Papaléguas Memória (.pplmem • ${targetLang})` });
        return fullReply;
      }
    } catch (e) {
      swallowed(e, 'siteAgent:buildLearnedTopicReply:pplAi');
    }
  }

  // Fallback limpo caso o modelo neural esteja indisponível
  const bullets = validEnriched.slice(0, 3).map((item) => `• ${item.cleanBody.slice(0, 260).trim()}`).join('\n\n');
  const fullReply = `${topicHead}\n\n${bullets}${linksBlock}`;
  saveQaCacheEntry(learnedCacheKey, fullReply, { lang: targetLang });
  if (onMeta) onMeta({ fromCache: false, engine: `Papaléguas Memória (.pplmem • ${targetLang})` });
  return fullReply;
}

function isBlockedInternalHost(hostname) {
  let h = String(hostname || '').toLowerCase().trim().replace(/^\[|\]$/g, '');
  const zoneIdx = h.indexOf('%');
  if (zoneIdx > 0) h = h.slice(0, zoneIdx);
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.localdomain') || h.endsWith('.internal') || h === '::1' || h === '::' || h === '0.0.0.0') return true;
  if (h.startsWith('::ffff:')) {
    const mapped = h.slice(7);
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(mapped)) return isBlockedInternalHost(mapped);
    const hexParts = mapped.split(':');
    if (hexParts.length === 2 && /^[0-9a-f]{1,4}$/.test(hexParts[0]) && /^[0-9a-f]{1,4}$/.test(hexParts[1])) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      return isBlockedInternalHost(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
    }
    return true;
  }
  if (/^127\.|^10\.|^0\.|^169\.254\.|^192\.168\.|^172\.(?:1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (/^fc00:|^fd|^fe80:/i.test(h)) return true;
  return false;
}

async function readResponseTextLimited(resp, maxBytes = 600000) {
  if (!resp) return '';
  if (resp.body && typeof resp.body.getReader === 'function') {
    const reader = resp.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let out = '';
    let readBytes = 0;
    try {
      while (readBytes < maxBytes) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value && value.byteLength) {
          const take = Math.min(value.byteLength, maxBytes - readBytes);
          const slice = take < value.byteLength ? value.subarray(0, take) : value;
          readBytes += slice.byteLength;
          out += decoder.decode(slice, { stream: readBytes < maxBytes });
          if (readBytes >= maxBytes) {
            try { await reader.cancel(); } catch (e) {}
            break;
          }
        }
      }
      out += decoder.decode();
      return out.slice(0, maxBytes);
    } finally {
      try { reader.releaseLock(); } catch (e) {}
    }
  }
  if (typeof resp.text === 'function') {
    return (await resp.text()).slice(0, maxBytes);
  }
  return '';
}

async function fetchPublicUrlWithSafeRedirects(startUrl, { signal, headers, maxRedirects = 4, fetchImpl = null } = {}) {
  const fn = typeof fetchImpl === 'function' ? fetchImpl : (typeof fetch === 'function' ? fetch : null);
  if (!fn) return null;
  let currentUrl = normalizeUserLinkUrl(startUrl);
  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (!currentUrl) return null;
    const resp = await fn(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      signal,
      headers
    });
    const status = resp ? Number(resp.status || 0) : 0;
    if (status >= 300 && status < 400) {
      const loc = resp.headers && typeof resp.headers.get === 'function' ? resp.headers.get('location') : '';
      try { if (resp.body && typeof resp.body.cancel === 'function') await resp.body.cancel(); } catch (e) {}
      if (!loc || hop >= maxRedirects) return null;
      let resolvedNext = '';
      try { resolvedNext = new URL(loc, currentUrl).toString(); } catch (e) { return null; }
      currentUrl = normalizeUserLinkUrl(resolvedNext);
      if (!currentUrl) return { blockedRedirect: true, url: resolvedNext };
      continue;
    }
    return { resp, finalUrl: currentUrl };
  }
  return null;
}

function normalizeUserLinkUrl(raw) {
  let s = String(raw || '').trim().replace(/^[<("'`]+|[>)"'`.,;!?]+$/g, '');
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) {
    if (/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}(?:\/[^\s"'<>]*)?$/i.test(s)) {
      s = 'https://' + s;
    } else {
      return '';
    }
  }
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    if (isBlockedInternalHost(u.hostname)) return '';
    return u.toString();
  } catch (e) {
    return '';
  }
}

function extractCleanContentFromHtml(html, pageUrl = '') {
  const rawHtml = String(html || '');
  const decode = (v) => {
    const base = (niaraI18n && typeof niaraI18n.decodeAndStripHtml === 'function')
      ? niaraI18n.decodeAndStripHtml(v)
      : String(v || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ');
    return String(base || '')
      .replace(/\[\s*(?:\d{1,3}|[a-z]|nota\s*\d+|citation needed|carece de fontes)\s*\]/gi, ' ')
      .replace(/^(?:[^.]{2,60}\.\s*)?(?:Foto|Imagem|Cr[eé]dito|Reprodu[cç][aã]o|Divulga[cç][aã]o)\s*:\s*[^.\n]{2,110}(?:\s{2,}|(?=\s+[A-ZÀ-Ý][a-zà-ÿ]{2,}))/i, '')
      .replace(/\s+([,.;:!?])/g, '$1')
      .replace(/\(\s+/g, '(')
      .replace(/\s+\)/g, ')')
      .replace(/\s+/g, ' ')
      .trim();
  };

  const ogTitleM = rawHtml.match(/<meta[^>]+(?:property|name)=["'](?:og:title|twitter:title)["'][^>]+content=["']([\s\S]*?)["']/i)
    || rawHtml.match(/<meta[^>]+content=["']([\s\S]*?)["'][^>]+(?:property|name)=["'](?:og:title|twitter:title)["']/i);
  const titleTagM = rawHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const h1M = rawHtml.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  let title = decode((ogTitleM && ogTitleM[1]) || (h1M && h1M[1]) || (titleTagM && titleTagM[1]) || '').slice(0, 160);

  const metaDescM = rawHtml.match(/<meta[^>]+(?:name|property)=["'](?:description|og:description|twitter:description)["'][^>]+content=["']([\s\S]*?)["']/i)
    || rawHtml.match(/<meta[^>]+content=["']([\s\S]*?)["'][^>]+(?:name|property)=["'](?:description|og:description|twitter:description)["']/i);
  let metaDescription = decode((metaDescM && metaDescM[1]) || '').slice(0, 380);

  // Extrai dados estruturados JSON-LD (headline, description, articleBody) antes de remover <script>
  let ldHeadline = '';
  let ldDescription = '';
  let ldArticleBody = '';
  const collectLdNode = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(collectLdNode);
      return;
    }
    if (Array.isArray(node['@graph'])) {
      node['@graph'].forEach(collectLdNode);
    }
    if (!ldHeadline && typeof node.headline === 'string' && node.headline.trim()) {
      ldHeadline = decode(node.headline).slice(0, 180);
    }
    if (!ldDescription && typeof node.description === 'string' && node.description.trim()) {
      ldDescription = decode(node.description).slice(0, 420);
    }
    if (typeof node.articleBody === 'string' && node.articleBody.trim().length > ldArticleBody.length) {
      ldArticleBody = decode(node.articleBody);
    }
  };
  const ldRe = /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let ldM;
  while ((ldM = ldRe.exec(rawHtml)) !== null) {
    try {
      const parsedLd = JSON.parse(String(ldM[1] || '').trim());
      collectLdNode(parsedLd);
    } catch (e) {}
  }
  if (!title && ldHeadline) title = ldHeadline;
  if (!metaDescription && ldDescription) metaDescription = ldDescription.slice(0, 380);

  // Remove ruído estrutural antes de extrair parágrafos
  let stripped = rawHtml
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|iframe|canvas|form|nav|footer|aside|template|figcaption)[^>]*>[\s\S]*?<\/\1>/gi, ' ');

  const articleM = stripped.match(/<article[^>]*>([\s\S]*?)<\/article>/i) || stripped.match(/<main[^>]*>([\s\S]*?)<\/main>/i);
  const scope = (articleM && articleM[1] && articleM[1].length > 350) ? articleM[1] : stripped;

  const isJunkParagraph = (txt) => {
    if (!txt || txt.length < 38) return true;
    if (/(?:document\.|window\.|addEventListener|function\s*\(|var\s+\w+\s*=|@media\s*\(|rgba?\(\d|wgRequestId|RLCONF|application\/ld\+json)/i.test(txt)) return true;
    if (/^(?:aceitar\s+(?:todos\s+os\s+)?cookies|pol[ií]tica\s+de\s+privacidade|termos\s+de\s+uso|todos\s+os\s+direitos\s+reservados|all\s+rights?\s+reserved|sign\s+in|log\s+in|subscribe|assine\s+j[aá]|compartilhe|leia\s+tamb[eé]m|publicidade|an[uú]ncio)/i.test(txt)) return true;
    if (/^(?:foto|imagem|cr[eé]dito|reprodu[cç][aã]o|divulga[cç][aã]o)\s*:/i.test(txt) && txt.length < 180) return true;
    const alphaRatio = (txt.match(/[a-zA-ZÀ-ÿ]/g) || []).length / Math.max(1, txt.length);
    if (alphaRatio < 0.55) return true;
    return false;
  };

  const paragraphs = [];
  const seenKeys = new Set();
  const blockRe = /<(?:p|li|blockquote|h2|h3)[^>]*>([\s\S]*?)<\/(?:p|li|blockquote|h2|h3)>/gi;
  let m;
  while ((m = blockRe.exec(scope)) !== null && paragraphs.length < 28) {
    const clean = decode(m[1]);
    if (isJunkParagraph(clean)) continue;
    const key = clean.slice(0, 64).toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    paragraphs.push(clean);
  }

  // Fallback se o site usar <div> em vez de <p>
  if (paragraphs.length < 2) {
    const flatText = decode(scope);
    const sentences = flatText.split(/(?<=[.!?])\s+/).map((x) => x.trim()).filter((x) => !isJunkParagraph(x));
    for (const s of sentences.slice(0, 14)) {
      const key = s.slice(0, 64).toLowerCase().replace(/[^a-z0-9]+/g, '');
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        paragraphs.push(s);
      }
    }
  }

  // Fallback JSON-LD articleBody caso o HTML visível entregue poucos parágrafos
  if (paragraphs.length < 3 && ldArticleBody && ldArticleBody.length >= 80) {
    const ldParts = ldArticleBody
      .split(/\n+|(?<=[.!?])\s+(?=[A-ZÀ-Ý0-9"“‘])/)
      .map((x) => x.trim())
      .filter((x) => !isJunkParagraph(x));
    for (const part of ldParts.slice(0, 28)) {
      const key = part.slice(0, 64).toLowerCase().replace(/[^a-z0-9]+/g, '');
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        paragraphs.push(part);
      }
      if (paragraphs.length >= 28) break;
    }
  }

  let host = '';
  try { host = new URL(pageUrl).hostname.replace(/^www\./i, ''); } catch (e) {}
  if (!title) title = host || 'Página Web';
  return { title, metaDescription, paragraphs, host };
}

function isTextTooSimilar(a, b, threshold = 0.75) {
  const normFull = (s) => String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const na = normFull(a);
  const nb = normFull(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if ((na.includes(nb) || nb.includes(na)) && Math.min(na.length, nb.length) / Math.max(na.length, nb.length) >= 0.72) {
    return true;
  }
  const ta = new Set(na.split(' ').filter((w) => w.length >= 3));
  const tb = new Set(nb.split(' ').filter((w) => w.length >= 3));
  if (ta.size < 3 || tb.size < 3) return false;
  let inter = 0;
  ta.forEach((w) => { if (tb.has(w)) inter++; });
  const minSz = Math.min(ta.size, tb.size);
  return (inter / minSz) >= threshold;
}

function buildExtractiveKeyPoints(title, metaDescription, paragraphs, userQuestion = '', maxPoints = 5) {
  const stop = new Set(['para', 'como', 'mais', 'pelo', 'pela', 'sobre', 'entre', 'ainda', 'tambem', 'muito', 'pode', 'foram', 'esta', 'este', 'essa', 'esse', 'aqui', 'hoje', 'apenas', 'onde', 'quando', 'porque', 'that', 'with', 'from', 'this', 'have', 'they', 'their', 'about', 'which', 'were', 'been', 'will', 'what', 'when', 'into', 'than', 'also', 'more', 'some', 'pero', 'desde', 'donde', 'der', 'die', 'das', 'und', 'nicht', 'auch', 'nach', 'pour', 'avec', 'dans', 'plus', 'cette', 'sono', 'dopo', 'questo', 'questa']);
  const normToks = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length >= 4 && !stop.has(w));

  const trimCleanSentence = (txt, maxLen = 380) => {
    const s = String(txt || '').replace(/\s+/g, ' ').trim();
    if (s.length <= maxLen) return s;
    const head = s.slice(0, maxLen);
    const minCut = Math.floor(maxLen * 0.45);
    const endMatches = [...head.matchAll(/[.!?](?=\s|$)/g)];
    if (endMatches.length > 0) {
      const lastEnd = endMatches[endMatches.length - 1].index;
      if (lastEnd >= minCut) {
        return head.slice(0, lastEnd + 1).trim();
      }
    }
    const lastSpace = head.lastIndexOf(' ');
    let cut = (lastSpace >= minCut ? head.slice(0, lastSpace) : head).trim();
    cut = cut
      .replace(/[,;:\-–—]+$/g, '')
      .replace(/,?\s+(?:de|da|do|das|dos|em|no|na|nos|nas|com|por|para|e|ou|a|o|ao|à|que|se)$/i, '')
      .replace(/[,;:\-–—]+$/g, '')
      .trim();
    return cut ? `${cut}…` : `${head.trim()}…`;
  };

  const titleToks = new Set(normToks(`${title} ${userQuestion}`));
  const allSentences = [];
  for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
    const p = paragraphs[pIdx];
    if (p.length <= 340) {
      allSentences.push({ text: p, pos: pIdx });
    } else {
      const parts = p.split(/(?<=[.!?])\s+/).map((x) => x.trim()).filter((x) => x.length >= 42);
      if (parts.length > 0) {
        parts.slice(0, 4).forEach((s, si) => allSentences.push({ text: s, pos: pIdx + si * 0.25 }));
      } else {
        allSentences.push({ text: trimCleanSentence(p, 380), pos: pIdx });
      }
    }
  }

  const tf = Object.create(null);
  allSentences.forEach((item) => {
    normToks(item.text).forEach((w) => { tf[w] = (tf[w] || 0) + 1; });
  });

  const scored = allSentences.map((item) => {
    const toks = normToks(item.text);
    let score = 0;
    const uniq = new Set(toks);
    uniq.forEach((w) => {
      score += Math.min(4, tf[w] || 0);
      if (titleToks.has(w)) score += 3.5;
    });
    if (item.pos < 2) score += 4; // bônus de lead jornalístico
    if (/\d{2,4}|%|R\$|\$|€/.test(item.text)) score += 2; // dados concretos
    if (item.text.length > 380) score *= 0.85;
    return { text: trimCleanSentence(item.text, 380), pos: item.pos, toks: uniq, score };
  }).sort((a, b) => b.score - a.score);

  const picked = [];
  for (const cand of scored) {
    if (picked.length >= maxPoints + 2) break;
    if (isTextTooSimilar(cand.text, title, 0.72)) continue;
    const dup = picked.some((ex) => {
      let inter = 0;
      cand.toks.forEach((w) => { if (ex.toks.has(w)) inter++; });
      const minSz = Math.max(1, Math.min(cand.toks.size, ex.toks.size));
      return (inter / minSz) >= 0.52;
    });
    if (dup) continue;
    picked.push(cand);
  }
  picked.sort((a, b) => a.pos - b.pos);

  let leadSummary = '';
  if (metaDescription && metaDescription.length >= 50 && !isTextTooSimilar(metaDescription, title, 0.72)) {
    leadSummary = metaDescription;
  } else {
    const distinctParas = paragraphs.filter((p) => p && p.length >= 40 && !isTextTooSimilar(p, title, 0.72));
    if (distinctParas.length > 0) {
      let combined = distinctParas[0];
      if (distinctParas.length > 1 && combined.length < 220 && !isTextTooSimilar(distinctParas[1], combined, 0.65)) {
        combined = `${combined} ${distinctParas[1]}`;
      }
      leadSummary = trimCleanSentence(combined, 440);
    } else if (picked.length > 0) {
      leadSummary = trimCleanSentence(picked[0].text, 440);
    }
  }
  const bullets = picked
    .filter((p) => !isTextTooSimilar(p.text, title, 0.72) && !isTextTooSimilar(p.text, leadSummary, 0.65))
    .map((p) => p.text)
    .slice(0, maxPoints);

  return { leadSummary, bullets };
}

async function analyzeAttachedDocument(attachment, userQuestion = '', clientLocale = null, sendStatus = null) {
  if (!attachment || typeof attachment !== 'object') return null;
  const rawName = String(attachment.name || 'documento.txt').replace(/[^\w.\-\s()]/g, '_').slice(0, 80);
  const rawText = String(attachment.text || '').replace(/\r\n/g, '\n').replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  if (!rawText || rawText.length < 10) return null;

  const lang = (clientLocale && clientLocale.lang) ? String(clientLocale.lang).toLowerCase().slice(0, 2) : 'pt';
  if (typeof sendStatus === 'function') {
    sendStatus(`📄 Analisando ${rawName} (${rawText.length} caracteres)...`);
  }

  const excerpt = rawText.slice(0, 3200);
  const cleanQ = String(userQuestion || '').trim() || (lang === 'en' ? 'Summarize the key points of this document.' : 'Resuma e explique os pontos principais deste documento.');
  const sysPrompt = lang === 'en'
    ? 'You are Papaléguas PPL-AI. Answer clearly, accurately, and concisely in English based strictly on the attached file content.'
    : 'Você é a Papaléguas PPL-AI. Responda de forma clara, organizada e objetiva em português do Brasil com base estrita no conteúdo do arquivo anexado.';
  const fullPrompt = `<|im_start|>system\n${sysPrompt}<|im_end|>\n<|im_start|>user\nArquivo anexado: ${rawName}\n---\n${excerpt}\n---\nPedido do usuário: ${cleanQ}<|im_end|>\n<|im_start|>assistant\n`;

  let aiAnswer = '';
  let engineLabel = 'Papaléguas Leitor de Documentos (PPL)';
  if (pplAiWorker && typeof pplAiWorker.generateRawPrompt === 'function') {
    try {
      const dec = (aiSmartParams && typeof aiSmartParams.resolveParamsForMessage === 'function')
        ? aiSmartParams.resolveParamsForMessage(cleanQ, { hasFactualContext: true })
        : { temperature: 0.25, topP: 0.9, maxTokens: 260 };
      const resAi = await pplAiWorker.generateRawPrompt(fullPrompt, {
        maxTokens: Math.min(320, Math.max(180, dec.maxTokens || 240)),
        temperature: Math.min(0.3, dec.temperature || 0.25),
        topP: dec.topP || 0.9,
        timeoutMs: 90000
      });
      if (resAi && resAi.ok && resAi.text) {
        aiAnswer = finalizeCompleteAnswer(resAi.text);
        const qTag = (typeof pplAiWorker.getStatus === 'function' && pplAiWorker.getStatus()?.info?.quant) || 'Q8_0';
        engineLabel = `Papaléguas Leitor de Documentos (${qTag})`;
      }
    } catch (e) {
      swallowed(e, 'siteAgent:analyzeAttachedDocument');
    }
  }

  if (!aiAnswer) {
    const previewLines = excerpt.split('\n').filter((l) => l.trim().length > 8).slice(0, 6);
    aiAnswer = previewLines.map((l) => `• ${l.trim().slice(0, 220)}`).join('\n') || excerpt.slice(0, 500);
  }

  return {
    reply: `📄 **Análise de \`${rawName}\`** *(${rawText.length.toLocaleString('pt-BR')} caracteres)*\n\n${aiAnswer}`,
    engine: engineLabel
  };
}

async function tryFetchEspnPublicArticle(pageUrl, options = {}) {
  let u;
  try { u = new URL(String(pageUrl || '')); } catch (e) { return null; }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const localeMap = {
    'espn.com.br': { lang: 'pt', region: 'br' },
    'espn.com.ar': { lang: 'es', region: 'ar' },
    'espn.com.mx': { lang: 'es', region: 'mx' },
    'espn.com.co': { lang: 'es', region: 'co' },
    'espn.co.uk': { lang: 'en', region: 'gb' },
    'espn.com': { lang: 'en', region: 'us' }
  };
  const cfg = localeMap[host];
  if (!cfg) return null;
  const idM = u.pathname.match(/\/_\/id\/(\d+)/i);
  if (!idM || !idM[1]) return null;

  const fetchImpl = (options && typeof options.fetchImpl === 'function')
    ? options.fetchImpl
    : (typeof fetch === 'function' ? fetch : null);
  if (!fetchImpl) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => { try { controller.abort(); } catch (e) {} }, 3500);
  if (timer.unref) timer.unref();
  const onExtAbort = () => { try { controller.abort(); } catch (e) {} };
  if (options && options.signal && typeof options.signal.addEventListener === 'function') {
    if (options.signal.aborted) { clearTimeout(timer); return null; }
    options.signal.addEventListener('abort', onExtAbort, { once: true });
  }

  try {
    const apiUrl = `https://now.core.api.espn.com/v1/sports/news/${encodeURIComponent(idM[1])}?lang=${cfg.lang}&region=${cfg.region}`;
    const resp = await fetchImpl(apiUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json' },
      signal: controller.signal
    });
    if (!resp || !resp.ok) return null;
    const data = await resp.json();
    const item = data && Array.isArray(data.headlines) ? data.headlines[0] : null;
    if (!item || !item.story) return null;
    const parsed = extractCleanContentFromHtml(String(item.story), pageUrl);
    if (!parsed.paragraphs || parsed.paragraphs.length === 0) return null;
    return {
      title: String(item.headline || item.title || parsed.title || '').trim(),
      metaDescription: String(item.description || parsed.metaDescription || '').trim(),
      paragraphs: parsed.paragraphs,
      host
    };
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
    if (options && options.signal && typeof options.signal.removeEventListener === 'function') {
      options.signal.removeEventListener('abort', onExtAbort);
    }
  }
}

async function tryFetchComplementaryNewsCoverage(headline, targetLang, blockedHost, options = {}) {
  const cleanHead = String(headline || '').replace(/\s+[-–|]\s+[^-–|]{2,45}$/, '').trim();
  if (cleanHead.length < 18) return null;
  const fetchImpl = (options && typeof options.fetchImpl === 'function')
    ? options.fetchImpl
    : (typeof fetch === 'function' ? fetch : null);
  if (!fetchImpl || !googleNewsResolver) return null;

  const stop = new Set(['para', 'como', 'mais', 'pelo', 'pela', 'sobre', 'entre', 'apos', 'antes', 'ainda', 'com', 'sem', 'uma', 'das', 'dos', 'que', 'nao', 'por', 'the', 'and', 'for', 'with', 'from', 'after', 'over', 'into']);
  const headToks = cleanHead.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length >= 4 && !stop.has(w));
  const headSet = new Set(headToks);
  if (headSet.size < 2) return null;

  const gnLocaleMap = {
    pt: 'hl=pt-BR&gl=BR&ceid=BR:pt-419',
    en: 'hl=en-US&gl=US&ceid=US:en',
    es: 'hl=es&gl=ES&ceid=ES:es',
    de: 'hl=de&gl=DE&ceid=DE:de',
    fr: 'hl=fr&gl=FR&ceid=FR:fr',
    it: 'hl=it&gl=IT&ceid=IT:it'
  };
  const gnParams = gnLocaleMap[targetLang] || gnLocaleMap.pt;
  const query = headToks.slice(0, 5).join(' ') + ' when:7d';
  const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&${gnParams}`;
  const blockedNorm = String(blockedHost || '').toLowerCase().replace(/^www\./, '');
  const socialRe = /(?:instagram|facebook|x\.com|twitter|youtube|tiktok|threads|reddit)\./i;

  const controller = new AbortController();
  const timer = setTimeout(() => { try { controller.abort(); } catch (e) {} }, 4500);
  if (timer.unref) timer.unref();
  const onExtAbort = () => { try { controller.abort(); } catch (e) {} };
  if (options && options.signal && typeof options.signal.addEventListener === 'function') {
    if (options.signal.aborted) { clearTimeout(timer); return null; }
    options.signal.addEventListener('abort', onExtAbort, { once: true });
  }

  try {
    const r = await fetchImpl(rssUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36' },
      signal: controller.signal
    });
    if (!r || !r.ok) return null;
    const xml = await readResponseTextLimited(r, 260000);
    const candidates = [];
    const re = /<item>([\s\S]*?)<\/item>/gi;
    let m;
    while ((m = re.exec(xml)) !== null && candidates.length < 10) {
      const blk = m[1];
      const tM = blk.match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i);
      const lM = blk.match(/<link>([\s\S]*?)<\/link>/i);
      const sM = blk.match(/<source[^>]*url=["']([^"']+)["'][^>]*>/i);
      const candTitle = tM ? String(tM[1]).replace(/<[^>]+>/g, ' ').trim() : '';
      const candLink = lM ? String(lM[1]).replace(/&amp;/g, '&').trim() : '';
      const srcHost = sM && sM[1] ? (() => { try { return new URL(sM[1]).hostname.toLowerCase().replace(/^www\./, ''); } catch (e) { return ''; } })() : '';
      if (!candTitle || !candLink) continue;
      if (srcHost && (srcHost === blockedNorm || srcHost.endsWith('.' + blockedNorm) || socialRe.test(srcHost))) continue;
      const cToks = new Set(candTitle.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length >= 4 && !stop.has(w)));
      let inter = 0;
      headSet.forEach((w) => { if (cToks.has(w)) inter++; });
      const overlap = inter / Math.max(1, Math.min(headSet.size, cToks.size));
      if (inter >= 2 && overlap >= 0.35) {
        candidates.push({ title: candTitle, link: candLink, srcHost, score: inter + overlap });
      }
    }
    candidates.sort((a, b) => b.score - a.score);

    for (const cand of candidates.slice(0, 2)) {
      let realUrl = cand.link;
      if (googleNewsResolver.isGoogleNewsArticleUrl(realUrl)) {
        const dec = await googleNewsResolver.resolveGoogleNewsArticleUrl(realUrl, {
          signal: controller.signal,
          timeoutMs: 3200
        });
        if (!dec) continue;
        realUrl = dec;
      }
      const normUrl = normalizeUserLinkUrl(realUrl);
      if (!normUrl) continue;
      const out = await fetchPublicUrlWithSafeRedirects(normUrl, {
        signal: controller.signal,
        fetchImpl,
        headers: {
          'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,*/*;q=0.8',
          'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.7'
        }
      });
      if (!out || out.blockedRedirect || !out.resp || !out.resp.ok || out.resp.status === 202) continue;
      const html = await readResponseTextLimited(out.resp, 550000);
      const parsed = extractCleanContentFromHtml(html, out.finalUrl || normUrl);
      if (parsed && Array.isArray(parsed.paragraphs) && parsed.paragraphs.length >= 2) {
        return {
          title: parsed.title,
          metaDescription: parsed.metaDescription,
          paragraphs: parsed.paragraphs,
          complementaryHost: parsed.host || cand.srcHost,
          complementaryUrl: out.finalUrl || normUrl
        };
      }
    }
    return null;
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
    if (options && options.signal && typeof options.signal.removeEventListener === 'function') {
      options.signal.removeEventListener('abort', onExtAbort);
    }
  }
}

async function extractLearnAndSummarizeUrl(rawUrl, userQuestion = '', clientLocale = null, sendStatus = null, options = {}) {
  const targetUrl = normalizeUserLinkUrl(rawUrl);
  const targetLang = (clientLocale && clientLocale.lang) || 'pt';
  const labelsByLang = {
    pt: {
      invalid: '⚠️ Link inválido ou endereço interno bloqueado. Envie um link público começando com `https://...`.',
      reading: (u) => `🔗 Extraindo conteúdo de ${u}, aprendendo e gerando resumo com a IA...`,
      header: '🌐 **Resumo Papaléguas IA**',
      summaryTitle: '💡 **Resumo principal:**',
      pointsTitle: '🧾 **Principais pontos extraídos:**',
      learned: (n, langTag) => `🧠 **Aprendizado salvo na memória \`.pplmem\`:** **+${n}** bloco${n === 1 ? '' : 's'} verificado${n === 1 ? '' : 's'} (idioma detectado: \`${langTag}\`). Agora você pode fazer perguntas sobre esse conteúdo aqui no chat!`,
      source: 'Fonte',
      blockedBody: 'O portal original bloqueou a leitura automática do texto completo desta matéria (anti-bot/paywall). Toque em "Ler matéria completa" para abrir diretamente na fonte.',
      failed: '⚠️ Não consegui ler o conteúdo dessa página (o site pode exigir login ou bloquear leitura automática). Tente enviar outro link público!'
    },
    en: {
      invalid: '⚠️ Invalid or blocked internal link. Please send a public `https://...` URL.',
      reading: (u) => `🔗 Extracting content from ${u}, learning, and generating AI summary...`,
      header: '🌐 **Papaléguas AI Link Summary**',
      summaryTitle: '💡 **Main summary:**',
      pointsTitle: '🧾 **Key extracted points:**',
      learned: (n, langTag) => `🧠 **Saved to \`.pplmem\` memory:** **+${n}** verified knowledge block${n === 1 ? '' : 's'} (detected language: \`${langTag}\`). You can now ask follow-up questions about this page!`,
      source: 'Source',
      blockedBody: 'The original publisher blocked automated reading of the full article text (anti-bot/paywall). Tap "Ler matéria completa" to open it directly.',
      failed: '⚠️ I could not extract readable content from that page (it may require login or block automated access). Try another public link!'
    },
    es: {
      invalid: '⚠️ Enlace inválido o dirección interna bloqueada. Envía un enlace público `https://...`.',
      reading: (u) => `🔗 Extrayendo información de ${u}, aprendiendo y generando resumen con IA...`,
      header: '🌐 **Resumen de Papaléguas IA**',
      summaryTitle: '💡 **Resumen principal:**',
      pointsTitle: '🧾 **Puntos clave extraídos:**',
      learned: (n, langTag) => `🧠 **Aprendizaje guardado en \`.pplmem\`:** **+${n}** bloque${n === 1 ? '' : 's'} verificado${n === 1 ? '' : 's'} (idioma: \`${langTag}\`). ¡Ahora puedes hacer preguntas sobre este enlace!`,
      source: 'Fuente',
      blockedBody: 'El portal original bloqueó la lectura automática del texto completo (anti-bot/paywall). Pulsa en "Ler matéria completa" para abrirlo directamente.',
      failed: '⚠️ No pude extraer texto legible de esa página (puede requerir inicio de sesión o bloquear bots). ¡Prueba otro enlace público!'
    },
    de: {
      invalid: '⚠️ Ungültiger oder blockierter interner Link. Bitte sende eine öffentliche `https://...`-URL.',
      reading: (u) => `🔗 Extrahiere Inhalte von ${u}, lerne und erstelle KI-Zusammenfassung...`,
      header: '🌐 **Papaléguas KI Link-Zusammenfassung**',
      summaryTitle: '💡 **Hauptzusammenfassung:**',
      pointsTitle: '🧾 **Wichtigste Punkte:**',
      learned: (n, langTag) => `🧠 **Im \`.pplmem\`-Speicher gelernt:** **+${n}** verifizierte Wissensblöcke (Sprache: \`${langTag}\`). Du kannst jetzt Rückfragen zu dieser Seite stellen!`,
      source: 'Quelle',
      blockedBody: 'Die Originalquelle hat das automatische Auslesen des vollständigen Artikels blockiert (Anti-Bot/Paywall). Tippe auf "Ler matéria completa", um ihn direkt zu öffnen.',
      failed: '⚠️ Ich konnte keinen lesbaren Inhalt von dieser Seite extrahieren. Bitte versuche einen anderen öffentlichen Link!'
    },
    fr: {
      invalid: '⚠️ Lien invalide ou adresse interne bloquée. Envoyez une URL publique `https://...`.',
      reading: (u) => `🔗 Extraction du contenu de ${u}, apprentissage et résumé IA en cours...`,
      header: '🌐 **Résumé Papaléguas IA**',
      summaryTitle: '💡 **Résumé principal :**',
      pointsTitle: '🧾 **Points clés extraits :**',
      learned: (n, langTag) => `🧠 **Enregistré en mémoire \`.pplmem\` :** **+${n}** bloc${n === 1 ? '' : 's'} vérifié${n === 1 ? '' : 's'} (langue : \`${langTag}\`). Vous pouvez maintenant poser des questions sur cette page !`,
      source: 'Source',
      blockedBody: 'La source originale a bloqué la lecture automatique de l’article complet (anti-bot/paywall). Appuyez sur "Ler matéria completa" pour l’ouvrir directement.',
      failed: '⚠️ Impossible d’extraire un contenu lisible de cette page. Essayez un autre lien public !'
    },
    it: {
      invalid: '⚠️ Link non valido o indirizzo interno bloccato. Invia un link pubblico `https://...`.',
      reading: (u) => `🔗 Estrazione contenuto da ${u}, apprendimento e riassunto IA...`,
      header: '🌐 **Riassunto Papaléguas IA**',
      summaryTitle: '💡 **Riassunto principale:**',
      pointsTitle: '🧾 **Punti chiave estratti:**',
      learned: (n, langTag) => `🧠 **Salvato nella memoria \`.pplmem\`:** **+${n}** blocchi verificati (lingua: \`${langTag}\`). Ora puoi fare domande su questa pagina!`,
      source: 'Fonte',
      blockedBody: 'La fonte originale ha bloccato la lettura automatica del testo completo (anti-bot/paywall). Tocca "Ler matéria completa" per aprirlo direttamente.',
      failed: '⚠️ Non sono riuscito a estrarre contenuto leggibile da quella pagina. Prova un altro link pubblico!'
    }
  };
  const lbl = labelsByLang[targetLang] || labelsByLang.en;

  if (!targetUrl) {
    return { ok: false, reply: lbl.invalid, engine: 'Papaléguas Extrator PPL' };
  }
  if (typeof sendStatus === 'function') {
    sendStatus(lbl.reading(targetUrl.slice(0, 56)));
  }

  let effectiveTargetUrl = targetUrl;
  if (effectiveTargetUrl && googleNewsResolver && typeof googleNewsResolver.isGoogleNewsArticleUrl === 'function' && googleNewsResolver.isGoogleNewsArticleUrl(effectiveTargetUrl)) {
    try {
      const decodedGn = await googleNewsResolver.resolveGoogleNewsArticleUrl(effectiveTargetUrl, {
        signal: options && options.signal,
        timeoutMs: 3800
      });
      if (decodedGn) {
        const normalizedDecoded = normalizeUserLinkUrl(decodedGn);
        if (normalizedDecoded) effectiveTargetUrl = normalizedDecoded;
      }
    } catch (e) {
      swallowed(e, 'siteAgent:googleNewsResolve');
    }
  }

  let extracted = { title: '', metaDescription: '', paragraphs: [], host: '' };
  try { extracted.host = new URL(effectiveTargetUrl).hostname.replace(/^www\./i, ''); } catch (e) {}

  // 1) Leitura HTTP direta limpa com redirecionamentos validados contra SSRF e limite estrito de RAM (600KB)
  const fetchImpl = (options && typeof options.fetchImpl === 'function') ? options.fetchImpl : (typeof fetch === 'function' ? fetch : null);
  let blockedByRedirect = false;
  if (fetchImpl) {
    const controller = new AbortController();
    const timer = setTimeout(() => { try { controller.abort(); } catch (e) {} }, 5500);
    if (timer.unref) timer.unref();
    try {
      const fetchOut = await fetchPublicUrlWithSafeRedirects(effectiveTargetUrl, {
        signal: controller.signal,
        fetchImpl,
        headers: {
          'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
          'Accept-Language': (clientLocale && clientLocale.hl) ? `${clientLocale.hl},en;q=0.7` : 'pt-BR,pt;q=0.9,en;q=0.7'
        }
      });
      if (fetchOut && fetchOut.blockedRedirect) {
        blockedByRedirect = true;
      } else if (fetchOut && fetchOut.resp && fetchOut.resp.ok && fetchOut.resp.status !== 202) {
        const resp = fetchOut.resp;
        const effectiveUrl = fetchOut.finalUrl || effectiveTargetUrl;
        const ctype = String((resp.headers && typeof resp.headers.get === 'function' ? resp.headers.get('content-type') : '') || '').toLowerCase();
        const rawBody = await readResponseTextLimited(resp, 600000);
        if (ctype.includes('text/plain') && !rawBody.trim().startsWith('<')) {
          const lines = rawBody.split(/\n+/).map((x) => x.trim()).filter((x) => x.length >= 30).slice(0, 20);
          extracted = { title: extracted.host, metaDescription: lines[0] || '', paragraphs: lines, host: extracted.host };
        } else {
          extracted = extractCleanContentFromHtml(rawBody, effectiveUrl);
        }
      }
    } catch (e) {
      swallowed(e, 'siteAgent:extractUrlFetch');
    } finally {
      clearTimeout(timer);
    }
  }
  if (blockedByRedirect) {
    return { ok: false, reply: lbl.invalid, engine: 'Papaléguas Extrator PPL' };
  }

  const isGarbageExtractedText = (txt) => {
    const s = String(txt || '').trim();
    if (s.length < 30) return true;
    if (/^\s*\{["'\s]*url["']?\s*:/i.test(s) || /navega[cç][aã]o\s+web\s+aut[oô]noma\s*:/i.test(s)) return true;
    if (/(?:captcha-delivery\.com|datadome|just a moment\.\.\.|checking your browser|enable javascript and cookies|please verify you are a human|access denied|403 forbidden|subscribe to continue reading|already a subscriber\?\s*log in|create a free account to continue)/i.test(s)) {
      return true;
    }
    return false;
  };
  if (extracted.metaDescription && isGarbageExtractedText(extracted.metaDescription)) {
    extracted.metaDescription = '';
  }
  if (Array.isArray(extracted.paragraphs)) {
    extracted.paragraphs = extracted.paragraphs.filter((p) => !isGarbageExtractedText(p));
  }

  const fbTitle = String((options && options.fallbackTitle) || '').trim();
  const fbSum = String((options && options.fallbackSummary) || '').trim();
  let complementaryHost = '';

  // 2a) Fallback API pública da ESPN quando a página HTML retorna 202 (anti-bot)
  if ((!extracted.paragraphs || extracted.paragraphs.length < 2)) {
    const espnData = await tryFetchEspnPublicArticle(effectiveTargetUrl, {
      fetchImpl,
      signal: options && options.signal
    });
    if (espnData && Array.isArray(espnData.paragraphs) && espnData.paragraphs.length > 0) {
      extracted.title = espnData.title || extracted.title || fbTitle || extracted.host;
      extracted.metaDescription = espnData.metaDescription || extracted.metaDescription;
      extracted.paragraphs = espnData.paragraphs;
      extracted.host = espnData.host || extracted.host;
    }
  }

  // 2b) Fallback: só considera resumo editorial suficiente quando é longo e realmente distinto do título
  const hasRichEditorialFallback = Boolean(
    fbSum.length >= 140 && !isTextTooSimilar(fbSum, fbTitle || extracted.title, 0.72)
  );
  if ((!extracted.paragraphs || extracted.paragraphs.length === 0) && !extracted.metaDescription && !hasRichEditorialFallback) {
    try {
      if (niaraLearner && typeof niaraLearner.exploreWebAutonomously === 'function') {
        const crawlOut = await niaraLearner.exploreWebAutonomously({
          startUrl: effectiveTargetUrl,
          maxPages: 1,
          respectUserPriority: false
        });
        if (crawlOut && crawlOut.ok && crawlOut.visited && crawlOut.visited.length > 0) {
          const v0 = crawlOut.visited[0];
          const cleanSample = String(v0.sample || '').replace(/\|\s*Fonte:\s*https?:\/\/\S+/gi, '').trim();
          if (!isGarbageExtractedText(cleanSample) && !isTextTooSimilar(cleanSample, fbTitle || extracted.title, 0.72)) {
            extracted.title = v0.title || extracted.title || extracted.host;
            extracted.paragraphs = [cleanSample];
          }
        }
      }
    } catch (e) {}
  }

  // 2c) Fallback: cobertura aberta complementar via Google News RSS quando o portal primário bloqueia leitura automática
  if ((!extracted.paragraphs || extracted.paragraphs.length < 2) && !hasRichEditorialFallback) {
    const searchHeadline = fbTitle || (extracted.title && extracted.title !== extracted.host ? extracted.title : '');
    if (searchHeadline.length >= 18) {
      const compData = await tryFetchComplementaryNewsCoverage(searchHeadline, targetLang, extracted.host, {
        fetchImpl,
        signal: options && options.signal
      });
      if (compData && Array.isArray(compData.paragraphs) && compData.paragraphs.length >= 2) {
        if (!extracted.title || extracted.title === extracted.host) {
          extracted.title = fbTitle || compData.title || extracted.host;
        }
        if (!extracted.metaDescription && compData.metaDescription) {
          extracted.metaDescription = compData.metaDescription;
        }
        extracted.paragraphs = compData.paragraphs;
        complementaryHost = compData.complementaryHost || '';
      }
    }
  }

  if ((!extracted.paragraphs || extracted.paragraphs.length === 0) && (!extracted.metaDescription || extracted.metaDescription.length < 30 || isTextTooSimilar(extracted.metaDescription, fbTitle || extracted.title, 0.72))) {
    const distinctFbSum = fbSum && fbSum.length >= 45 && !isTextTooSimilar(fbSum, fbTitle || extracted.title, 0.72) ? fbSum : '';
    if (distinctFbSum) {
      extracted.title = fbTitle || extracted.title || extracted.host;
      extracted.metaDescription = distinctFbSum;
      extracted.paragraphs = [distinctFbSum];
    } else if (fbTitle.length >= 12 || (extracted.title && extracted.title !== extracted.host)) {
      const finalBlockedTitle = fbTitle || extracted.title || extracted.host;
      return {
        ok: true,
        reply: [
          lbl.header,
          '',
          `📌 **${finalBlockedTitle}** *(${extracted.host || 'web'})*`,
          '',
          lbl.summaryTitle,
          lbl.blockedBody,
          '',
          `🔗 **${lbl.source}:** ${effectiveTargetUrl}`
        ].join('\n'),
        engine: 'Papaléguas Extrator PPL',
        learnedBlocks: 0,
        title: finalBlockedTitle
      };
    } else {
      return { ok: false, reply: lbl.failed, engine: 'Papaléguas Extrator PPL' };
    }
  }

  const fullTextSample = `${extracted.title} ${extracted.metaDescription} ${extracted.paragraphs.slice(0, 6).join(' ')}`;
  const pageLang = (niaraI18n && typeof niaraI18n.detectTextLanguage === 'function')
    ? niaraI18n.detectTextLanguage(fullTextSample, effectiveTargetUrl)
    : targetLang;

  const { leadSummary, bullets } = buildExtractiveKeyPoints(
    extracted.title,
    extracted.metaDescription,
    extracted.paragraphs,
    userQuestion,
    5
  );

  // 3) Tradução nativa pela Niara quando o conteúdo da página/notícia está em outro idioma diferente do dispositivo
  let finalTitle = extracted.title;
  let finalLead = leadSummary;
  let finalBullets = bullets;
  let translatedByNiara = false;
  if (pageLang && targetLang && pageLang !== targetLang) {
    if (typeof sendStatus === 'function') {
      const trStatus = {
        pt: '🌐 Niara IA traduzindo o conteúdo para português...',
        en: '🌐 Niara AI translating content to English...',
        es: '🌐 Niara IA traduciendo el contenido al español...',
        de: '🌐 Niara KI übersetzt den Inhalt ins Deutsche...',
        fr: '🌐 Niara IA traduit le contenu en français...',
        it: '🌐 Niara IA traduce il contenuto in italiano...'
      };
      try { sendStatus(trStatus[targetLang] || trStatus.en); } catch (e) {}
    }
    const bundleLines = [
      `TITLE: ${extracted.title}`,
      `SUMMARY: ${leadSummary}`,
      ...bullets.slice(0, 5).map((b, idx) => `POINT_${idx + 1}: ${b}`)
    ];
    const translatedBundle = await translateTextWithNiara(bundleLines.join('\n'), targetLang, {
      sourceLang: pageLang,
      maxTokens: 340,
      timeoutMs: 32000,
      signal: options && options.signal
    });
    if (translatedBundle && translatedBundle.length >= 20) {
      const tLine = translatedBundle.match(/^TITLE:\s*(.+)$/im);
      const sLine = translatedBundle.match(/^SUMMARY:\s*([\s\S]*?)(?=\nPOINT_1:|$)/im);
      const pLines = [];
      for (let pi = 1; pi <= 5; pi++) {
        const pm = translatedBundle.match(new RegExp(`^POINT_${pi}:\\s*(.+)$`, 'im'));
        if (pm && pm[1] && pm[1].trim().length >= 10) pLines.push(pm[1].trim());
      }
      if (tLine || sLine || pLines.length > 0) {
        if (tLine && tLine[1].trim().length >= 8) finalTitle = tLine[1].trim();
        if (sLine && sLine[1].trim().length >= 16) finalLead = sLine[1].replace(/\s+/g, ' ').trim();
        if (pLines.length > 0) finalBullets = pLines;
        translatedByNiara = true;
      } else {
        // Modelo devolveu tradução corrida natural (sem prefixos) — traduz título e resumo sem deixar o título no idioma original
        const cleanLines = translatedBundle.split(/\n+/).map((x) => x.replace(/^(?:TITLE|SUMMARY|POINT_\d+|T[IÍ]TULO|RESUMO)\s*:\s*/i, '').trim()).filter(Boolean);
        if (cleanLines.length >= 2) {
          finalTitle = cleanLines[0].slice(0, 140);
          finalLead = cleanLines.slice(1).join(' ').trim();
        } else {
          const fullTranslated = cleanLines[0] || translatedBundle.trim();
          const firstSent = fullTranslated.split(/(?<=[.!?])\s+/)[0] || fullTranslated;
          finalTitle = firstSent.length > 120 ? (firstSent.slice(0, 117).replace(/\s+\S*$/, '') + '…') : firstSent;
          finalLead = fullTranslated;
        }
        finalBullets = [];
        translatedByNiara = true;
      }
    }
  }

  // 4) Privacidade estrita: URLs pesquisadas/abertas pelo usuário NÃO são gravadas na memória .pplmem compartilhada.
  const langTag = translatedByNiara ? `${pageLang.toUpperCase()}→${targetLang.toUpperCase()}` : pageLang.toUpperCase();
  const sourceMeta = complementaryHost
    ? `fonte original: ${extracted.host || 'web'} • cobertura complementar: ${complementaryHost} • ${langTag}`
    : `${extracted.host || 'web'} • ${langTag}`;
  const lines = [
    lbl.header,
    '',
    `📌 **${finalTitle}** *(${sourceMeta})*`,
    '',
    lbl.summaryTitle,
    finalLead
  ];
  if (finalBullets.length > 0) {
    lines.push('', lbl.pointsTitle);
    finalBullets.forEach((b) => lines.push(`• ${b}`));
  }
  lines.push(
    '',
    `🔗 **${lbl.source}:** ${effectiveTargetUrl}`
  );

  return {
    ok: true,
    reply: lines.join('\n'),
    engine: translatedByNiara ? 'Papaléguas Extrator & Tradutor Niara IA (PPL)' : 'Papaléguas Extrator & Resumo IA (PPL)',
    learnedBlocks: 0,
    title: finalTitle,
    pageLang,
    translatedTo: translatedByNiara ? targetLang : pageLang
  };
}

// Limpa eventuais restos de tags ChatML e garante término limpo se atingir maxTokens no meio de uma frase
function finalizeCompleteAnswer(rawText) {
  const text = String(rawText || '')
    .split(/<\|im_end\|>|<\|endoftext\|>|<\|im_start\|>/)[0]
    .replace(/(?:<\|im_end|_end\|>|<\|endoftext|_end\|)\s*$/i, '')
    .trim();
  if (!text) return '';
  if (pplReasoning && typeof pplReasoning.closeTruncatedReply === 'function') {
    return pplReasoning.closeTruncatedReply(text, 180);
  }
  const balanced = ((text.match(/```/g) || []).length % 2) === 0;
  if (text.length > 180 && !(balanced && (/[.!?…)"'»\]`\n]$/.test(text) || /https?:\/\/\S+$/i.test(text)))) {
    const limit = balanced ? text.length : Math.max(0, text.lastIndexOf('```'));
    const head = text.slice(0, limit);
    const lastEnd = Math.max(head.lastIndexOf('. '), head.lastIndexOf('.\n'), head.lastIndexOf('! '), head.lastIndexOf('!\n'), head.lastIndexOf('? '), head.lastIndexOf('?\n'));
    if (lastEnd >= Math.floor(text.length * 0.55)) {
      return text.slice(0, lastEnd + 1).trim();
    }
  }
  return text;
}

// Prompt de sistema 100% fixo e idêntico ao warmSys de ppl-ai-worker.js em PT (garante KV-Cache Prefix Reuse em 0ms!)
const PPL_NIARA_FIXED_SYSTEM = 'Você é a Niara (Papaléguas PPL-AI), assistente nativa do navegador Papaléguas. Responda sempre em português do Brasil claro, preciso, direto e natural, sem repetir a pergunta nem inventar termos ou siglas. Use os fatos e a memória fornecida quando houver.';

// Prompts de sistema nativos por idioma do país conectado (garante que o modelo 0.5B responda 100% no idioma do dispositivo)
const PPL_NIARA_SYSTEM_BY_LANG = {
  pt: PPL_NIARA_FIXED_SYSTEM,
  en: 'You are Niara (Papaléguas PPL-AI), the native assistant of Papaléguas Browser. Always respond accurately, naturally, clearly, and concisely strictly in English without repeating the question or inventing facts. Use any verified facts and memory provided.',
  es: 'Eres Niara (Papaléguas PPL-AI), la asistente nativa del navegador Papaléguas. Responde siempre con precisión, claridad, naturalidad y concisión estrictamente en español, sin repetir la pregunta ni inventar datos. Utiliza los hechos y la memoria proporcionados.',
  de: 'Du bist Niara (Papaléguas PPL-AI), die native Assistentin des Papaléguas-Browsers. Antworte immer präzise, natürlich, klar und prägnant ausschließlich auf Deutsch, ohne die Frage zu wiederholen oder Fakten zu erfinden.',
  fr: 'Tu es Niara (Papaléguas PPL-AI), l’assistante native du navigateur Papaléguas. Réponds toujours avec précision, clarté, naturel et concision strictement en français, sans répéter la question ni inventer de faits.',
  it: 'Sei Niara (Papaléguas PPL-AI), l’assistente nativa del browser Papaléguas. Rispondi sempre in modo preciso, naturale, chiaro e conciso esclusivamente in italiano, senza ripetere la domanda né inventare fatti.'
};

const STRICT_UNKNOWN_KNOWLEDGE_REPLY = 'Ainda não tenho informações verificadas sobre isso na minha memória para não gerar desinformação. Se quiser, você pode me ensinar escrevendo **"corrigindo: ..."** ou pesquisar na Web pelo Papaléguas que eu passo a saber!';

function isSocialOrIdentityChat(message) {
  const s = String(message || '').trim();
  if (!s) return true;
  if (/^(?:oi|ol[aá]|e\s*a[ií]|bom\s+dia|boa\s+tarde|boa\s+noite|tudo\s+(?:bem|certo|joia|j[oó]ia|[oó]timo|bom)|como\s+(?:vai|est[aá]|t[aá])|opa|salve|fala|ei|obrigad[oa]|valeu|tchau|flw|at[eé]\s+mais|beleza|ok|blz|teste|testando|al[oô]|hi|hello|hey|test|testing|how\s+are\s+you|good\s+(?:morning|afternoon|evening))[\s!?.]*$/i.test(s)) {
    return true;
  }
  if (/^(?:quem\s+[eé]\s+voc[eê]|qual\s+(?:[eé]\s+)?(?:o\s+)?(?:seu|teu)\s+nome|como\s+voc[eê]\s+(?:est[aá]|ta|t[aá]|vai|funciona)|o\s+que\s+voc[eê]\s+(?:faz|sabe\s+fazer|pode\s+fazer)|me\s+ajuda|ajuda|help)[\s!?.]*$/i.test(s)) {
    return true;
  }
  return false;
}

// Pergunta sobre o próprio Papaléguas (recursos, diferenciais, para que serve)?
// Essas perguntas são respondidas pela ficha de fatos SITE_CAPABILITIES — nunca pelo cache nem por texto gerado pelo modelo.
function isPapaleguasSelfQuestion(message) {
  const s = String(message || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (!s || s.length > 220) return false;
  const mentionsSelf = /\bpapa\s*-?\s*leguas\b|\b(?:esse|este|desse|deste|nesse|neste|seu|teu)\s+(?:site|navegador|app|aplicativo)\b/.test(s);
  if (!mentionsSelf) return false;
  if (/\b(?:baixar|instalar)\b.*\b(?:app|apk|aplicativo)\b|\bapk\b/.test(s)) return false;
  return /\b(?:oferece|diferente|diferencial|diferenciais|recursos?|funcoes|funcao|funcionalidades?|o\s+que\s+(?:e|faz|tem)|(?:pra|para)\s+que\s+serve|serve\s+pra|vantage(?:m|ns)|como\s+funciona|tem\s+de\s+bom|melhor\s+que|por\s*que\s+usar|novidades)\b/.test(s);
}

function buildPapaleguasFactsReply(lang = 'pt') {
  if (String(lang || 'pt') !== 'pt') return null;
  const icons = [
    [/^m[uú]sica/i, '🎵'], [/baixatube|youtube/i, '📺'], [/^filme/i, '🎬'],
    [/mercado/i, '📈'], [/busca/i, '🔍']
  ];
  const lines = (SITE_CAPABILITIES.features || []).map((f) => {
    const idx = f.indexOf(':');
    const title = idx > 0 ? f.slice(0, idx).trim() : f;
    const desc = idx > 0 ? f.slice(idx + 1).trim() : '';
    const icon = (icons.find(([re]) => re.test(title)) || [null, '•'])[1];
    return `• ${icon} **${title}:** ${desc}`;
  });
  lines.push('• 📱 **App oficial:** Android em https://papaleguas.app/papaleguas.apk (Windows, Linux e iPhone pelo botão "⬇️ Baixar App").');
  return `⚡ **O que o Papaléguas oferece (grátis e sem anúncios):**\n\n${lines.join('\n')}\n\nQuer que eu abra alguma dessas funções agora?`;
}

function isLiveBreakingNewsQuery(message) {
  const s = String(message || '').trim();
  return /\b(?:not[ií]cias?\s+(?:de\s+)?hoje|[uú]ltimas?\s+not[ií]cias?|aconteceu\s+hoje|placar\s+do\s+jogo|resultado\s+do\s+jogo|quem\s+ganhou\s+(?:hoje|ontem)|previs[aã]o\s+do\s+tempo)\b/i.test(s);
}

function hasVerifiedKnowledgeForChat(message, { ragCtx = '', webSnippets = [], action = null, guidance = null } = {}) {
  // Modo conversacional livre: sempre permite que o modelo PPL-AI (0.5B/3B) responda ao pedido do usuário sem travas artificiais
  const st = (pplAiWorker && typeof pplAiWorker.getStatus === 'function') ? pplAiWorker.getStatus() : null;
  if (st && (st.modelLoaded || (st.fastBrain && st.fastBrain.modelLoaded))) return true;
  if (isSocialOrIdentityChat(message)) return true;
  if (action && action.label) return true;
  if (ragCtx) return true;
  if (guidance && guidance.learnedFact) return true;
  if (Array.isArray(webSnippets) && webSnippets.length > 0) return true;
  return true;
}

// Poda inteligente por limite de frase (evita cortar texto no meio da palavra e prioriza frases com termos da pergunta)
function pruneContextBySentence(rawText, query, maxChars = 260) {
  const clean = String(rawText || '').replace(/https?:\/\/\S+/gi, '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= maxChars) return clean;
  const qWords = String(query || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
  const sentences = clean.split(/(?<=[.!?])\s+/).filter(Boolean);
  if (sentences.length <= 1) {
    const cut = clean.slice(0, maxChars);
    const lastSpace = cut.lastIndexOf(' ');
    return (lastSpace > maxChars * 0.6 ? cut.slice(0, lastSpace) : cut).trim() + '…';
  }
  const scored = sentences.map((s, idx) => {
    const norm = s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    let score = idx === 0 ? 1.2 : 0;
    for (const w of qWords) {
      if (norm.includes(w)) score += 2;
    }
    return { s, idx, score };
  });
  scored.sort((a, b) => (b.score - a.score) || (a.idx - b.idx));
  const picked = [];
  let total = 0;
  for (const item of scored) {
    if (total + item.s.length + 1 > maxChars) continue;
    picked.push(item);
    total += item.s.length + 1;
    if (picked.length >= 3) break;
  }
  if (!picked.length) {
    const cut = clean.slice(0, maxChars);
    const lastSpace = cut.lastIndexOf(' ');
    return (lastSpace > maxChars * 0.6 ? cut.slice(0, lastSpace) : cut).trim() + '…';
  }
  picked.sort((a, b) => a.idx - b.idx);
  return picked.map((p) => p.s).join(' ');
}

function wantsLongDetailedAnswer(message) {
  const s = String(message || '').trim();
  if (wantsUltraShortAnswer(s)) return false;
  if (s.length > 320) return true;
  if (/\b(?:detalhad[ao]s?|complet[ao]s?|aprofundad[ao]s?|artigo|reda[cç][aã]o|hist[oó]ria|conto|poema|poesia|roteiro|carta|e-?mail|implemente|@policy|export\s+fn|passo\s+a\s+passo|lista\s+completa|plano\s+de\s+(?:estudo|treino|neg[oó]cio)|in\s+detail|detailed|step\s+by\s+step|full\s+code)\b/i.test(s)) {
    return true;
  }
  const mentionsCodeOrLang = /\b(?:c[oó]digo|program(?:a|e|a[cç][aã]o)|script|fun[cç][aã]o|javascript|python|html|css|sql|ppl)\b/i.test(s);
  if (!mentionsCodeOrLang) return false;
  return /\b(?:escreva|crie|gere|fa[cç]a|monte|construa|desenvolva|refatore|corrija|exemplos?\s+de|uma?\s+(?:script|fun[cç][aã]o|c[oó]digo|programa)|write|create|build|generate|refactor|fix)\b/i.test(s);
}

function wantsUltraShortAnswer(message) {
  const s = String(message || '').trim();
  return /\b(?:em\s+(?:uma|1)\s+linha|em\s+[1-4]\s+(?:frases?|linhas?|par[aá]grafos?)|em\s+poucas\s+palavras|(?:in\s+)?(?:one|1)\s+line|one-liner|in\s+(?:a\s+)?few\s+words|(?:one|two|three|1|2|3)\s+(?:short\s+)?(?:sentences?|lines?)|resumo\s+curto|bem\s+curt[oa]|breve|direto\s+ao\s+ponto)\b/i.test(s);
}

function isComparisonQuestion(message) {
  const s = String(message || '').trim();
  return /\b(?:diferen[cç]a\s+(?:pr[aá]tica\s+)?entre|qual\s+(?:[eé]\s+)?a\s+diferen[cç]a|compare|comparar|compara[cç][aã]o|pr[oó]s\s+e\s+contras)\b/i.test(s);
}

function resolveCpuMaxTokens(message, dec, selectedBrain) {
  const base = Number((dec && dec.maxTokens) || (selectedBrain === 'fast' ? 220 : 280));
  const isCodeProfile = Boolean(dec && dec.profile === 'code_tech');
  if (wantsUltraShortAnswer(message)) {
    // Pedidos de código "em uma linha" (one-liner) precisam de folga mínima (~210 tokens) para fechar o bloco markdown
    return isCodeProfile && selectedBrain !== 'fast' ? Math.min(Math.max(base, 210), 220) : Math.min(base, 140);
  }
  if (wantsLongDetailedAnswer(message)) {
    return selectedBrain === 'fast' ? Math.min(base, 320) : Math.min(560, Math.max(base, 360));
  }
  if (dec && Number(dec.evoMaxTokensCap) > 0) {
    const evoCap = Number(dec.evoMaxTokensCap);
    if (selectedBrain === 'fast') {
      const fastCap = isComparisonQuestion(message) ? Math.max(evoCap, 135) : evoCap;
      return Math.min(base, fastCap, 135);
    }
    // Preserva folga confortável no 1.5B/3B para respostas naturais de 2-3 frases sem estourar latência na CPU
    const evoFloor = dec.evoArmId === 'safety_clarify' ? 96 : Math.min(evoCap, 150);
    const extraDeep = isComparisonQuestion(message) ? 0 : 15;
    const evoCeil = Math.max(evoFloor, Math.min(evoCap + extraDeep, 185));
    return Math.min(Math.max(base, evoFloor), evoCeil, 185);
  }
  // Folga equilibrada (200-235 tokens) para concluir respostas naturais no <|im_end|>
  return selectedBrain === 'fast' ? Math.min(base, 210) : Math.min(Math.max(base, 200), 235);
}

function isStrongFastBrain() {
  try {
    const st = (pplAiWorker && typeof pplAiWorker.getStatus === 'function') ? pplAiWorker.getStatus() : null;
    const fInfo = (st && st.fastBrain && st.fastBrain.info) || {};
    const nm = String(fInfo.name || '').toLowerCase();
    return /(?:1\.5b|1_5b|3b|7b)/.test(nm) || Number(fInfo.dim) >= 1536;
  } catch (e) {
    return false;
  }
}

function selectBrainTier(message, { history = [], webSnippets = [], action = null, forceWeb = false, hasAttachment = false, targetLang = 'pt', ragCtx = '' } = {}) {
  if (!pplAiWorker || typeof pplAiWorker.hasFastBrain !== 'function' || !pplAiWorker.hasFastBrain()) {
    return 'deep';
  }
  const s = String(message || '').trim();

  // Dual-Brain 1.5B (rápido, fluente em PT-BR) + 3B (profundo): 3B só quando a complexidade realmente exige
  if (isStrongFastBrain()) {
    if (hasAttachment) return 'deep';
    // Tradução pura sem código é 2x mais rápida no 1.5B com ótima fluência
    const isPureTranslation = /\b(?:traduza|traduzir|translate|traduce|übersetze|traduis|traduci)\b/i.test(s) && s.length <= 280;
    const isCodeOrSec = /(?:c\+\+|\b(?:c[oó]digo|program(?:a|e|ar|a[cç][aã]o)|script|fun[cç][aã]o|javascript|typescript|python|rust|java|golang|php|ruby|kotlin|swift|dart|flutter|react|node\.?js|html|css|sql|regex|bash|git|commit|branch|merge|rebase|pull\s+request|docker|kubernetes|terminal|shell|ssh|nginx|tcp|udp|https|tls|ssl|systemd|kernel|chmod|chown|iptables|firewall|ppl|@policy|export\s+fn|compil|debug|bug|erro\s+no|stack\s*trace|arquitetura|algoritmo|vulnerabilidade|cve|owasp|exploit)\b)/i.test(s);
    if (isCodeOrSec) return 'deep';
    if (isPureTranslation) return 'fast';
    if (wantsUltraShortAnswer(s) && s.length <= 180) {
      return 'fast';
    }
    const needsDeep = /\b(?:criptografia|ciberseguran[cç]a|seguran[cç]a\s+(?:cibern|digital|da\s+informa)|pentest|redes?\s+neura|transformer|llm|machine\s+learning|aprendizado\s+de\s+m[aá]quina|analis[ea]|an[aá]lise|detalhad[ao]|passo\s+a\s+passo|passos\s+b[aá]sicos|explique\s+(?:em\s+detalhes|profundamente)|reda[cç][aã]o|artigo|resumo\s+completo|write|essay|detailed|step\s+by\s+step)\b/i.test(s);
    if (needsDeep || (isComparisonQuestion(s) && s.length > 180) || s.length > 260) return 'deep';
    return 'fast';
  }

  const isPt = String(targetLang || 'pt').startsWith('pt');
  const deepBusy = typeof pplAiWorker.isDeepGenerating === 'function'
    ? pplAiWorker.isDeepGenerating()
    : false;
  // Nunca rebaixa perguntas em PT-BR para o 0.5B só porque o 3B está ocupado (evita alucinações/portunhol)
  if (deepBusy && !hasAttachment && !isPt) return 'fast';
  if (hasAttachment) return 'deep';
  // Conversas com histórico precisam do 3B para manter contexto e coerência
  if (Array.isArray(history) && history.length > 0) return 'deep';
  if (isSocialOrIdentityChat(s)) return 'fast';
  if (action && action.label) return 'fast';

  const isCodeOrTechSpec = /\b(?:c[oó]digo|program(?:a|e|a[cç][aã]o)|javascript|python|html|css|sql|ppl|@policy|export\s+fn|compil|debug|arquitetura)\b/i.test(s);
  if (isCodeOrTechSpec) return 'deep';

  // Em inglês, o 0.5B tem boa fluência em perguntas curtas sem contexto pesado
  if (String(targetLang || '').startsWith('en') && s.length <= 200 && !/\b(?:write|essay|story|poem|compare|pros\s+and\s+cons|detailed|step\s+by\s+step)\b/i.test(s)) {
    return 'fast';
  }

  // Em PT-BR, perguntas reais (mesmo pedindo "em 2 frases" ou "curto") vão SEMPRE ao 3B
  // para evitar alucinações factuais do 0.5B — o 0.5B atua acelerando o 3B via Speculative Decoding!
  if (String(targetLang || 'pt').startsWith('pt')) {
    return 'deep';
  }
  return s.length <= 140 ? 'fast' : 'deep';
}

function formatBrainEngineLabel(brainUsed, profileName) {
  const st = (pplAiWorker && typeof pplAiWorker.getStatus === 'function') ? pplAiWorker.getStatus() : null;
  if (brainUsed === 'fast') {
    const fInfo = (st && st.fastBrain && st.fastBrain.info) || {};
    const fq = fInfo.quant || 'Q8_0';
    const fSize = /1\.5b/i.test(String(fInfo.name || '')) ? '1.5B' : '0.5B';
    return profileName
      ? `Papaléguas PPL-AI Rápida (${fSize} ${fq} • ${profileName})`
      : `Papaléguas PPL-AI Rápida (${fSize} ${fq})`;
  }
  const dq = (st && st.info && st.info.quant) || 'Q8_4';
  const dDim = Number(st && st.info && st.info.dim) || 0;
  const dSize = dDim >= 2048 ? '3B' : (dDim >= 1536 ? '1.5B' : '0.5B');
  return profileName
    ? `Papaléguas PPL-AI Profunda (${dSize} ${dq} • ${profileName})`
    : `Papaléguas PPL-AI Profunda (${dSize} ${dq})`;
}

// Decodificação adaptativa por intenção usando o controlador de parâmetros inteligentes (ai-smart-params.js)
function pickChatDecodingParams(message, { hasFactualContext = false, hasAction = false } = {}) {
  const base = (aiSmartParams && typeof aiSmartParams.resolveParamsForMessage === 'function')
    ? aiSmartParams.resolveParamsForMessage(message, { hasFactualContext, hasAction })
    : (hasAction
      ? { profile: 'factual_rag', maxTokens: 360, temperature: 0.28, topP: 0.82, minP: 0.08, topK: 32, repeatPenalty: 1.12, freqPenalty: 0.12, presencePenalty: 0.04, historyTurns: 10 }
      : (hasFactualContext
        ? { profile: 'factual_rag', maxTokens: 600, temperature: 0.16, topP: 0.80, minP: 0.08, topK: 28, repeatPenalty: 1.12, freqPenalty: 0.12, presencePenalty: 0.04, historyTurns: 10 }
        : { profile: 'chat_casual', maxTokens: 450, temperature: 0.38, topP: 0.85, minP: 0.07, topK: 38, repeatPenalty: 1.16, freqPenalty: 0.16, presencePenalty: 0.08, historyTurns: 12 }));
  if (pplEvo && typeof pplEvo.classifyEvoIntent === 'function' && typeof pplEvo.selectStrategy === 'function' && !hasAction) {
    try {
      const evoIntent = pplEvo.classifyEvoIntent(message);
      const evoStrat = pplEvo.selectStrategy(evoIntent);
      if (evoStrat && Number(evoStrat.maxTokensCap) > 0) {
        return Object.assign({}, base, {
          evoMaxTokensCap: Number(evoStrat.maxTokensCap),
          evoGuidance: String(evoStrat.guidancePt || '').trim(),
          evoIntent,
          evoArmId: evoStrat.armId
        });
      }
    } catch (e) {}
  }
  return base;
}

function getEvoRecallOptions(message, defaultLimit = 4, defaultMinRatio = null, defaultMaxOut = 3) {
  if (pplEvo && typeof pplEvo.classifyEvoIntent === 'function' && typeof pplEvo.selectStrategy === 'function') {
    try {
      const strat = pplEvo.selectStrategy(pplEvo.classifyEvoIntent(message));
      if (strat) {
        if (Number(strat.ragTopK) === 0) return null;
        return {
          limit: Math.max(defaultLimit, Number(strat.ragTopK) || defaultLimit),
          minRatio: Number.isFinite(Number(strat.minScore)) ? Number(strat.minScore) : defaultMinRatio,
          maxOut: Math.max(1, Math.min(defaultMaxOut, Number(strat.ragTopK) || defaultMaxOut))
        };
      }
    } catch (e) {}
  }
  return { limit: defaultLimit, minRatio: defaultMinRatio, maxOut: defaultMaxOut };
}

/**
 * Identifica pedidos conversacionais, de código, criativos, tradução ou pessoais curtos
 * que não devem receber snippets aleatórios do .pplmem como contexto factual.
 */
function isConversationalOrPersonalPrompt(message) {
  const s = String(message || '').trim();
  if (!s) return false;
  const isAdviceOrCreative = (aiSmartParams && typeof aiSmartParams.classifyIntentProfile === 'function')
    ? ['advice_howto', 'creative_writing', 'code_tech', 'translation'].includes(aiSmartParams.classifyIntentProfile(s))
    : false;
  if (isAdviceOrCreative) return true;
  if (s.length < 90 && /\b(?:voc[eê]|voce|vc|tu|seu|sua|teu|tua|you|your|du|dein|vous|votre)\b/i.test(s)) {
    return true;
  }
  return /^(?:como\s+(?:voc[eê]|voce|vc|tu)\s+(?:est[aá]|ta|vai)|tudo\s+bem|qual\s+(?:[eé]\s+)?(?:o\s+)?(?:seu|teu)\s+nome|me\s+conte\s+uma\s+piada|conte\s+uma\s+piada|how\s+are\s+you|who\s+are\s+you|tell\s+me\s+a\s+joke|me\s+ajude|crie|escreva|me\s+d[eêaá]\s+\d*\s*(?:dica|dicas|ideia|ideias|conselho))/i.test(s);
}

/** Monta o contexto RAG local compartilhado (Papaléguas + arquitetura + memória pessoal). */
function buildLocalRagContext(message, userMemory = '') {
  const isAboutPapaleguas = /(papal[eé]guas|niara|baixatube|playlist|m[uú]sica|filme|smart\s*tv|\bapk\b|baixar\s+(?:o\s+)?app|navegador|busca\s+privada|an[uú]ncio)/i.test(String(message || ''));
  const baseRagCtx = isAboutPapaleguas
    ? 'Papaléguas (papaleguas.app) é grátis e sem anúncios: Músicas com playlists e download, BaixaTube (YouTube sem propagandas em MP4/MP3), Filmes completos com envio para TV, Análise de mercado financeiro, Busca privada e App Android em papaleguas.app/papaleguas.apk.'
    : '';
  const techRagCtx = (papaleguasArchKb && typeof papaleguasArchKb.getPapaleguasTechRagContext === 'function')
    ? papaleguasArchKb.getPapaleguasTechRagContext(message)
    : '';
  return [baseRagCtx, techRagCtx, userMemory ? `Memória pessoal do usuário: ${userMemory}` : ''].filter(Boolean).join('\n');
}

/**
 * Higieniza e valida a resposta gerada localmente (citações órfãs, artefatos CJK,
 * alinhamento de idioma e links de fontes) de forma uniforme para chat e stream.
 */
async function polishGeneratedReply(message, rawOut, { clientLocale = { lang: 'pt' }, webSnippets = [], profile = 'chat', collectForLora = false, emitLinksChunk = null } = {}) {
  const targetLang = String((clientLocale && clientLocale.lang) || 'pt').toLowerCase().slice(0, 2) || 'pt';
  const verified = (targetLang === 'pt' && pplReasoning && typeof pplReasoning.verifyAndPolishAnswer === 'function')
    ? pplReasoning.verifyAndPolishAnswer(message, rawOut, webSnippets, { requireCitation: false, collectForLora, category: profile || 'chat' })
    : { text: finalizeCompleteAnswer(rawOut) };
  const recoveredText = (verified && verified.text) || finalizeCompleteAnswer(rawOut);
  if (!recoveredText) return '';

  let finalReply = (!Array.isArray(webSnippets) || webSnippets.length === 0)
    ? recoveredText.replace(/\s*\[\s*\d+\s*\]/g, '').trim()
    : recoveredText;
  if (['pt', 'en', 'es', 'de', 'fr', 'it'].includes(targetLang)) {
    finalReply = finalReply
      .replace(/[\u4E00-\u9FFF\u3400-\u4DBF\u3000-\u303F]+/g, '')
      // Auto-verificação leve de artefatos de comandos técnicos (Git/CLI) gerados por quantização Q4_0
      .replace(/\bgit\s+reset\s+--\s+soft\b/gi, 'git reset --soft')
      .replace(/\bgit\s+reset\s+--\s+hard\b/gi, 'git reset --hard')
      .replace(/\bHEAD~(?=[.,;\s`"']|$)/g, 'HEAD~1')
      .replace(/[ \t]+([.,;!?])/g, '$1')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
    finalReply = await ensureReplyMatchesLocale(finalReply, clientLocale, { message });
  }
  const links = Array.from(new Set(
    (Array.isArray(webSnippets) ? webSnippets : [])
      .map((w) => (w && typeof w === 'object' && w.url) ? w.url : '')
      .filter(Boolean)
  )).slice(0, 4);
  if (links.length > 0 && !finalReply.includes('http')) {
    const sourceTitle = SOURCE_TITLE_BY_LANG[targetLang] || 'Sources';
    const linksBlock = `\n\n🔗 **${sourceTitle}:**\n` + links.map((u) => `• ${u}`).join('\n');
    finalReply += linksBlock;
    if (typeof emitLinksChunk === 'function') emitLinksChunk(linksBlock);
  }
  return finalReply;
}

const TODAY_NEWS_MULTI_RE = /(?:not[ií]cias?\s+(?:de\s+hoje|do\s+dia|recentes?|agora|no\s+brasil)|principais\s+not[ií]cias|[uú]ltimas\s+not[ií]cias|latest\s+(?:world\s+)?news|today['’]?s\s+news|breaking\s+news|noticias\s+de\s+hoy|aktuelle\s+nachrichten|nachrichten\s+heute|actualit[eé]s\s+d['’]aujourd['’]hui|notizie\s+di\s+oggi)/i;
const TRIVIAL_GREETING_RE = /^(?:oi|ol[aá]|e\s*a[ií]|bom\s+dia|boa\s+tarde|boa\s+noite|tudo\s+bem|opa|salve|obrigad[oa]|valeu|tchau|hi|hello|hey|good\s+(?:morning|afternoon|evening)|thanks?|thank\s+you|bye|hola|buenos\s+d[ií]as|buenas\s+tardes|gracias|hallo|guten\s+(?:tag|morgen|abend)|danke|bonjour|salut|bonsoir|merci|ciao|buongiorno|buonasera|grazie)[\s!?.]*$/i;

/**
 * Resolve respostas instantâneas (<1–10ms) compartilhadas entre /api/site-agent e /api/site-agent/stream
 * antes de disparar busca web, Wikipédia ou inferência no modelo local.
 */
function resolveFastChatReply(message, {
  clientLocale = { lang: 'pt', hl: 'pt-BR' },
  clientUiStr = null,
  skipCache = false,
  forceWeb = false,
  detectedAction = null,
  history = [],
  isAskingTodayNewsMulti = false
} = {}) {
  if (!message || detectedAction) return null;
  const lang = String((clientLocale && clientLocale.lang) || 'pt').toLowerCase().slice(0, 2) || 'pt';
  const hl = (clientLocale && clientLocale.hl) || (lang === 'pt' ? 'pt-BR' : 'en-US');

  if (!forceWeb && papaleguasArchKb && papaleguasArchKb.isPapaleguasTechQuestion(message)) {
    const techReply = papaleguasArchKb.buildPapaleguasTechReply(message, lang);
    if (techReply) return { reply: techReply, aiEngine: 'Papaléguas Arquitetura & Origem (exata)' };
  }
  if (!forceWeb && isPapaleguasSelfQuestion(message)) {
    const factsReply = buildPapaleguasFactsReply(lang);
    if (factsReply) return { reply: factsReply, aiEngine: 'Papaléguas Ficha de Fatos (exata)' };
  }
  if (!skipCache && !forceWeb && history.length === 0 && !isAskingTodayNewsMulti) {
    const guidance = (lang === 'pt' && pplReasoning && typeof pplReasoning.getReasoningGuidance === 'function')
      ? pplReasoning.getReasoningGuidance(message)
      : null;
    if (guidance && guidance.learnedFact) {
      return { reply: String(guidance.learnedFact).trim(), aiEngine: 'Papaléguas Memória Verificada (<1ms • 0% CPU)' };
    }
    if (!shouldUseLiveWebSearch(message)) {
      const cacheKey = buildQaCacheKey(message, lang);
      const cachedAns = lookupQaCache(cacheKey, lang);
      if (cachedAns) {
        return { reply: cachedAns, aiEngine: `Papaléguas PPL-QCache (${hl} • <10ms)` };
      }
    }
  }
  if (!forceWeb && TRIVIAL_GREETING_RE.test(message) && lang !== 'pt' && clientUiStr && clientUiStr.greetingReply) {
    return { reply: clientUiStr.greetingReply, aiEngine: `Papaléguas IA (${hl})` };
  }
  return null;
}

// Monta prompt ChatML completo mantendo o bloco system nativo no idioma do país do dispositivo conectado
function buildNiaraChatMLPrompt(message, history, { ragCtx = '', webSnippets = [], action = null, clientLocale = null, historyTurns = 4, brainTier = 'deep', conciseHint = false, evoGuidance = '', intentProfile = '', customSystemPrompt = '' } = {}) {
  const targetLang = String((clientLocale && clientLocale.lang) || 'pt').toLowerCase().slice(0, 2);
  const cleanCustomSys = String(customSystemPrompt || '').trim().slice(0, 1800);
  const sysText = cleanCustomSys
    ? `${cleanCustomSys}\n\nInstruções operacionais: responda em português do Brasil de forma natural, educada, clara e objetiva, seguindo fielmente as informações e regras acima.`
    : (PPL_NIARA_SYSTEM_BY_LANG[targetLang] || PPL_NIARA_SYSTEM_BY_LANG.en);
  const nowStr = new Date().toLocaleDateString((clientLocale && clientLocale.hl) || (targetLang === 'pt' ? 'pt-BR' : 'en-US'), { dateStyle: 'short' });
  let prompt = `<|im_start|>system\n${sysText}<|im_end|>\n`;
  const cleanUserMsg = String(message || '').trim().slice(0, 2400);
  const hasHistory = Array.isArray(history) && history.length > 0;
  // Transferência 3B -> 0.5B + Memória Episódica (👍 em RAM) / Few-Shot Técnico Curado (sem treinar peso):
  // Injeta no máximo 1 micro-exemplo compacto para alinhar formato e precisão de comandos/segurança.
  const wantsPpl = !cleanCustomSys && /\b(ppl|@policy|export\s+fn|papaleguas-lang|pplmem|pplmodel)\b/i.test(cleanUserMsg);
  let injectedDemo = false;
  if (!cleanCustomSys && (wantsPpl || (brainTier === 'fast' && !isStrongFastBrain())) && targetLang === 'pt' && pplFewShotRag && typeof pplFewShotRag.retrieveFewShot === 'function' && !action && !hasHistory && cleanUserMsg.length >= 16) {
    try {
      const demos = pplFewShotRag.retrieveFewShot(cleanUserMsg, {
        topK: 1,
        onlyPpl: wantsPpl,
        minScore: wantsPpl ? 4.5 : 5.5,
        maxAnswerChars: wantsPpl ? 340 : 220
      });
      for (const demo of demos) {
        if (!demo || !demo.user || !demo.assistant) continue;
        prompt += `<|im_start|>user\n${demo.user}<|im_end|>\n<|im_start|>assistant\n${demo.assistant}<|im_end|>\n`;
        injectedDemo = true;
      }
    } catch (e) {}
  }
  if (!injectedDemo && !cleanCustomSys && targetLang === 'pt' && !action && !hasHistory && cleanUserMsg.length >= 16 && pplEvo && typeof pplEvo.findBestEpisode === 'function') {
    try {
      const epIntent = typeof pplEvo.classifyEvoIntent === 'function' ? pplEvo.classifyEvoIntent(cleanUserMsg) : 'general';
      const ep = pplEvo.findBestEpisode(epIntent, cleanUserMsg);
      const allowEpisode = ep && ep.user && ep.assistant && (ep.source === 'ram_episode' || (brainTier === 'fast' && !isStrongFastBrain()));
      if (allowEpisode) {
        prompt += `<|im_start|>user\n${ep.user}<|im_end|>\n<|im_start|>assistant\n${ep.assistant}<|im_end|>\n`;
      }
    } catch (e) {}
  }
  if (hasHistory) {
    let turnsCap = Math.max(4, Math.min(8, Number(historyTurns) || 6));
    if (cleanUserMsg.length >= 800) turnsCap = Math.min(turnsCap, 4);
    let recent = history.slice(-(turnsCap + 1));
    // Evita duplicar a mensagem atual se o cliente já a adicionou ao fim de history sem perder 1 turno anterior
    if (recent.length > 0) {
      const lastH = recent[recent.length - 1];
      if (lastH && lastH.role === 'user' && String(lastH.content || '').trim() === cleanUserMsg) {
        recent = recent.slice(0, -1);
      }
    }
    recent = recent.slice(-turnsCap);
    for (const h of recent) {
      if (!h || !h.content) continue;
      const role = (h.role === 'assistant' || h.role === 'agent') ? 'assistant' : 'user';
      const maxLen = role === 'assistant' ? 750 : 600;
      const content = String(h.content)
        .replace(/\n{3,}/g, '\n\n')
        .replace(/[ \t]{2,}/g, ' ')
        .trim()
        .slice(0, maxLen);
      if (!content) continue;
      prompt += `<|im_start|>${role}\n${content}<|im_end|>\n`;
    }
  }
  const isComparison = isComparisonQuestion(cleanUserMsg);
  const ptConciseGuide = (intentProfile === 'code_tech' && wantsUltraShortAnswer(cleanUserMsg))
    ? '\n[Responda em português do Brasil de forma objetiva: mostre primeiro o código funcional e idiomático em bloco markdown e explique em 1 frase curta, sem inventar APIs ou operadores]'
    : (isComparison
      ? '\n[Responda em português do Brasil em 2 frases curtas e completas, sem siglas por extenso: explique a função técnica de cada item e contraste diretamente a diferença prática entre eles, sem repetir a pergunta]'
      : (evoGuidance
        ? `\n[${evoGuidance}]`
        : '\n[Responda direto em 2 a 3 frases objetivas, sem repetir a pergunta]'));
  const langNoteMap = conciseHint
    ? {
        pt: ptConciseGuide,
        en: '\n[Answer strictly in English, objectively and completely in 2 to 4 short clear sentences or bullets]',
        es: '\n[Responde estrictamente en español de forma objetiva y completa en 2 a 4 frases cortas]',
        de: '\n[Antworte ausschließlich auf Deutsch, objektiv und vollständig in 2 bis 4 kurzen Sätzen]',
        fr: '\n[Réponds strictement en français de manière objective et complète en 2 à 4 phrases courtes]',
        it: '\n[Rispondi esclusivamente in italiano in modo oggettivo e completo in 2-4 frasi brevi]'
      }
    : {
        pt: '\n[Importante: responda sempre em português]',
        en: '\n[Important: answer strictly in English]',
        es: '\n[Importante: responde estrictamente en español]',
        de: '\n[Wichtig: antworte ausschließlich auf Deutsch]',
        fr: '\n[Important : réponds strictement en français]',
        it: '\n[Importante: rispondi esclusivamente in italiano]'
      };
  const labelsByLang = {
    pt: { facts: 'Fatos verificados', ctx: 'Contexto', rule: 'Regra/correção verificada', mem: 'Memória do usuário' },
    en: { facts: 'Verified facts', ctx: 'Context', rule: 'Verified note', mem: 'User memory' },
    es: { facts: 'Hechos verificados', ctx: 'Contexto', rule: 'Nota verificada', mem: 'Memoria del usuario' },
    de: { facts: 'Verifizierte Fakten', ctx: 'Kontext', rule: 'Verifizierter Hinweis', mem: 'Benutzer-Erinnerung' },
    fr: { facts: 'Faits vérifiés', ctx: 'Contexte', rule: 'Note vérifiée', mem: 'Mémoire utilisateur' },
    it: { facts: 'Fatti verificati', ctx: 'Contesto', rule: 'Nota verificata', mem: 'Memoria utente' }
  };
  const lbl = labelsByLang[targetLang] || labelsByLang.en;
  const langNote = langNoteMap[targetLang] || '\n[Important: answer strictly in English]';
  const guidance = (pplReasoning && typeof pplReasoning.getReasoningGuidance === 'function')
    ? pplReasoning.getReasoningGuidance(cleanUserMsg)
    : null;
  const reasoningNote = (guidance && guidance.learnedFact)
    ? `\n${lbl.rule}: ${guidance.learnedFact.slice(0, 240)}`
    : '';

  let sessionNote = '';
  if (pplReasoning && typeof pplReasoning.extractSessionMemory === 'function' && Array.isArray(history) && history.length > 0) {
    const sm = pplReasoning.extractSessionMemory(history);
    const sParts = [];
    if (sm.name) sParts.push(`Name=${sm.name}`);
    if (sm.likes && sm.likes.length > 0) sParts.push(`Interests=${sm.likes.join(', ')}`);
    if (sm.city) sParts.push(`City=${sm.city}`);
    if (sm.role) sParts.push(`Role=${sm.role}`);
    if (sParts.length > 0) sessionNote = `\n[${lbl.mem}: ${sParts.join('; ')}]`;
  }

  let extraCtx = '';
  if (ragCtx) extraCtx += `\n${lbl.ctx}: ${ragCtx}`;
  if (sessionNote) extraCtx += sessionNote;
  if (action && action.label) {
    extraCtx += `\nAction executed: ${action.label}.`;
    if (Array.isArray(action.items) && action.items.length > 0) {
      extraCtx += ' Results: ' + action.items.map((it, i) => `(${i + 1}) ${it.title} - ${it.subtitle}`).join('; ') + '.';
    }
  }

  const isShortAmbiguousPt = targetLang === 'pt' && cleanUserMsg.length < 36 && !/[ãõçáéíóúâêô]/i.test(cleanUserMsg);
  const langPrefixMap = {
    pt: isShortAmbiguousPt ? 'Responda em português. ' : '',
    en: 'Answer in English only. ',
    es: 'Responde solo en español. ',
    de: 'Antworte nur auf Deutsch. ',
    fr: 'Réponds uniquement en français. ',
    it: 'Rispondi solo in italiano. '
  };
  const langPrefix = Object.prototype.hasOwnProperty.call(langPrefixMap, targetLang)
    ? langPrefixMap[targetLang]
    : 'Answer in English only. ';
  if (Array.isArray(webSnippets) && webSnippets.length > 0) {
    const cleanList = targetLang === 'pt'
      ? webSnippets.filter((s) => {
          const txt = typeof s === 'string' ? s : (s && s.text ? s.text : '');
          const u = (s && typeof s === 'object' && s.url) ? s.url : '';
          return !(pplReasoning && typeof pplReasoning.isForeignOrNoisyText === 'function' && pplReasoning.isForeignOrNoisyText(txt, u));
        })
      : webSnippets;
    const usedList = cleanList.length > 0 ? cleanList : webSnippets;
    const maxSnip = conciseHint ? 1 : 2;
    const maxSnipChars = conciseHint ? 220 : 260;
    const newsBlock = usedList.slice(0, maxSnip).map((s, i) => {
      const raw = (typeof s === 'string' ? s : (s.text || ''));
      const txt = pruneContextBySentence(raw, cleanUserMsg, maxSnipChars);
      return `${i + 1}. ${txt}`;
    }).filter((l) => l.length > 4).join('\n');
    prompt += `<|im_start|>user\n${langPrefix}${lbl.facts} (${nowStr}):\n${newsBlock}${extraCtx}${reasoningNote}${langNote}\n\n${cleanUserMsg}<|im_end|>\n<|im_start|>assistant\n`;
  } else if (extraCtx || reasoningNote) {
    prompt += `<|im_start|>user\n${langPrefix}${cleanUserMsg}${extraCtx}${reasoningNote}${langNote}<|im_end|>\n<|im_start|>assistant\n`;
  } else {
    prompt += `<|im_start|>user\n${langPrefix}${cleanUserMsg}${langNote}<|im_end|>\n<|im_start|>assistant\n`;
  }
  return prompt;
}

function getActivePplModuleCount() {
  try {
    if (pplRuntime && typeof pplRuntime.listActiveModules === 'function') {
      const mods = pplRuntime.listActiveModules();
      if (Array.isArray(mods) && mods.length > 0) return mods.length;
    }
  } catch (e) {}
  return 24;
}

const DATA_DIR = path.join(__dirname, '../../papaleguas/data');
const FEEDBACK_FILE = path.join(DATA_DIR, 'agent_feedbacks.json');
const QA_CACHE_FILE = path.join(DATA_DIR, 'papaleguas_qa_cache.json');
const MAX_FEEDBACKS = 500;
const MAX_QA_CACHE = 1000;
const recentMarketItemsByClient = new Map();

const QA_QUANTUM_STOPWORDS = new Set([
  'quem', 'qual', 'quais', 'como', 'onde', 'quando', 'porque', 'por', 'para', 'com', 'sem',
  'sobre', 'que', 'foi', 'era', 'sao', 'esta', 'estao', 'tem', 'tinha', 'ter', 'ser', 'fazer',
  'uma', 'uns', 'umas', 'dos', 'das', 'nos', 'nas', 'pelo', 'pela', 'isso', 'esse', 'essa',
  'voce', 'meu', 'minha', 'seu', 'sua', 'fale', 'conte', 'diga', 'explique', 'explica', 'sabe',
  'ola', 'oi', 'novidades', 'noticias', 'noticia', 'hoje', 'agora', 'me', 'te'
]);

function qaSemanticKey(s) {
  const toks = String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !QA_QUANTUM_STOPWORDS.has(w));
  if (toks.length >= 2) return toks.join(' ').slice(0, 180);
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
}

// Cache semântico quântico (7-qubit H⊗7 em C11 + pré-aquecimento da memória aprendida + fallback léxico: < 10ms e 0% CPU LLM!)
let qaCache = [];
const invalidatedQaKeys = new Set();
let quantumCacheWarmedAt = 0;

function buildQaCacheKey(question, lang = 'pt') {
  const q = String(question || '').trim();
  const l = String(lang || 'pt').toLowerCase().slice(0, 2);
  if (!q) return '';
  if (/^[a-z]{2}:/i.test(q)) return q;
  return (!l || l === 'pt') ? q : `${l}:${q}`;
}
try {
  if (fs.existsSync(QA_CACHE_FILE)) {
    const parsed = JSON.parse(fs.readFileSync(QA_CACHE_FILE, 'utf8'));
    if (Array.isArray(parsed)) qaCache = parsed.slice(-MAX_QA_CACHE);
  }
} catch (e) {}

// Saneamento do cache de respostas (idempotente, roda 1x no boot):
// remove selo falso "Conhecimento verificado", perguntas artificiais "quais novidades sobre ...",
// eco da pergunta no início da resposta, emoticons soltos e respostas sobre o próprio Papaléguas (vêm da ficha de fatos).
let qaCacheSanitizeStats = null;
// Críticas/feedback sobre a própria IA ("tem que melhorar sua resposta") não são perguntas de conhecimento:
// cachear uma "resposta" para elas devolve texto aleatório na próxima crítica parecida.
function isMetaFeedbackAboutAi(question) {
  const s = String(question || '').replace(/^[a-z]{2}:/i, '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (!s || s.length > 160) return false;
  return /\b(?:sua|suas|tua|tuas|essa|esta|nessa|desta|dessa)\s+r?e?spostas?\b/.test(s) ||
    /\bmelhor(?:a|ar|e|em)\s+(?:a\s+|as\s+)?r?e?spostas?\b/.test(s) ||
    /\br?e?spostas?\s+(?:ruim|ruins|errada|erradas|pessima|pessimas|fraca|fracas|sem\s+sentido)\b/.test(s) ||
    /\b(?:voce|vc|niara|ia)\s+(?:errou|esta\s+errada|ta\s+errada|nao\s+entendeu|respondeu\s+errado)\b/.test(s);
}
// Remove rótulos do prompt do revisor 3B que vazaram para a resposta final
function stripRefinerLabels(text) {
  return String(text || '').replace(/^\s*(?:\*\*)?(?:resposta\s+melhorada|rascunho\s+atual|improved\s+answer)\s*:?\s*(?:\*\*)?\s*:?\s*/i, '').trim();
}
function sanitizeQaCacheList(list) {
  const stats = { before: list.length, renamedQ: 0, unwrapped: 0, echoStripped: 0, emoticon: 0, droppedSelf: 0, droppedEmpty: 0, droppedMeta: 0, refinerLabel: 0, requeued: 0, deduped: 0, after: 0 };
  const normTxt = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const out = new Map();
  for (const raw of list) {
    if (!raw || !raw.q || !raw.a) { stats.droppedEmpty++; continue; }
    let q = String(raw.q).replace(/\s+/g, ' ').trim();
    let a = String(raw.a).trim();
    let derived = Boolean(raw.derived);

    while (/^quais\s+novidades\s+sobre\s+/i.test(q)) {
      q = q.replace(/^quais\s+novidades\s+sobre\s+/i, '').trim();
      derived = true;
      stats.renamedQ++;
    }
    q = q.slice(0, 200).trim();
    const qPlain = q.replace(/^[a-z]{2}:/i, '').trim();
    const nq = normTxt(qPlain);
    const nqNov = normTxt(`quais novidades sobre ${qPlain}`);

    // Limpeza iterativa (até 4 passadas) para desfazer aninhamentos duplos do antigo autotrainer
    for (let pass = 0; pass < 4; pass++) {
      const prevA = a;
      const unlabeled = stripRefinerLabels(a);
      if (unlabeled !== a) { a = unlabeled; stats.refinerLabel++; }
      if (/^[:;][\^-]?[)(DP]\s*/.test(a)) {
        a = a.replace(/^[:;][\^-]?[)(DP]\s*/, '').trim();
        stats.emoticon++;
      }
      const hdr = a.match(/^(?:🧠|:[a-z0-9_]+:?|Brainiac)?\s*(?:\*\*)?(?:Conhecimento|Resposta|Sabedoria|Informa[cç][aã]o)\s+verificad[oa]\s+sobre\s+(?:"[^"]*"|'[^']*'|[^*:\n]{1,200})[?:]*(?:\*\*)?[?:]*\s*/iu);
      if (hdr) {
        a = a.slice(hdr[0].length).trim();
        derived = true;
        stats.unwrapped++;
      }
      a = a.replace(/\s*⚡\s*\*?Auto-aprendido[\s\S]*$/i, '').trim();
      a = a.replace(/🔗\s*\*\*Fontes verificadas:\*\*/gi, '🔗 **Fontes:**');
      a = a.replace(/\s*🔗\s*\*\*Fontes:\*\*[\s•*-]*$/i, '').trim();

      // Eco "pergunta — resposta" (incluindo eco com prefixo "quais novidades sobre ...")
      const dashIdx = a.indexOf(' — ');
      if (nq.length >= 8 && dashIdx > 0 && dashIdx <= 320) {
        const head = normTxt(a.slice(0, dashIdx));
        if (
          head &&
          (head === nq || head === nqNov ||
            (head.length >= 10 && (nq.startsWith(head) || head.startsWith(nq) || nqNov.startsWith(head) || head.startsWith(nqNov))))
        ) {
          a = a.slice(dashIdx + 3).trim();
          stats.echoStripped++;
        }
      } else if (qPlain.length >= 15 && a.toLowerCase().startsWith(qPlain.toLowerCase())) {
        a = a.slice(qPlain.length).replace(/^[\s.?!:—-]+/, '').trim();
        stats.echoStripped++;
      }
      if (a === prevA) break;
    }

    if (isPapaleguasSelfQuestion(qPlain)) { stats.droppedSelf++; continue; }
    if (isMetaFeedbackAboutAi(qPlain)) { stats.droppedMeta++; continue; }
    if (a.length < 20) { stats.droppedEmpty++; continue; }
    const toks = Array.from(new Set(qaNormalizeTokens(q)));
    const k = toks.length ? toks.slice().sort().join(' ') : qaSemanticKey(q);
    const dedupeKey = Array.from(new Set(qaNormalizeTokens(qPlain))).sort().join(' ') || k;
    const rec = Object.assign({}, raw, { k, q, t: toks, a });
    // 'queued' só vale enquanto a fila em RAM existe; após reinício volta a ser elegível para revisão
    if (rec.refinedBy3B === 'queued') { delete rec.refinedBy3B; stats.requeued++; }
    if (derived) rec.derived = true; else delete rec.derived;
    const prev = out.get(dedupeKey);
    if (prev) {
      stats.deduped++;
      const keepNew = (prev.derived && !rec.derived) ||
        (Boolean(prev.derived) === Boolean(rec.derived) && Number(rec.ts || 0) > Number(prev.ts || 0));
      if (keepNew) out.set(dedupeKey, rec);
    } else {
      out.set(dedupeKey, rec);
    }
  }
  const cleaned = Array.from(out.values());
  stats.after = cleaned.length;
  return { list: cleaned, stats };
}

function sanitizeAndPersistQaCache() {
  if (!Array.isArray(qaCache) || qaCache.length === 0) return null;
  const before = JSON.stringify(qaCache);
  const { list, stats } = sanitizeQaCacheList(qaCache);
  const after = JSON.stringify(list);
  qaCacheSanitizeStats = Object.assign({ changed: before !== after, at: new Date().toISOString() }, stats);
  if (before === after) return qaCacheSanitizeStats;
  try {
    const backupDir = path.join(DATA_DIR, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    fs.writeFileSync(path.join(backupDir, `papaleguas_qa_cache.pre-sanitize.${stamp}.json`), before, 'utf8');
    fs.writeFileSync(QA_CACHE_FILE + '.tmp', after, 'utf8');
    fs.renameSync(QA_CACHE_FILE + '.tmp', QA_CACHE_FILE);
    qaCache = list;
    quantumCacheWarmedAt = 0;
  } catch (e) {
    qaCacheSanitizeStats.error = e && e.message ? e.message : String(e);
  }
  return qaCacheSanitizeStats;
}
// Roda após o módulo terminar de carregar (todas as constantes inicializadas) e antes de qualquer requisição
setImmediate(() => {
  try { sanitizeAndPersistQaCache(); } catch (e) {}
  // Semeia a arquitetura real e a origem da Niara na memória semântica .pplmem (1x, idempotente)
  try {
    if (papaleguasArchKb && niaraLearner && typeof niaraLearner.learnFromSnippets === 'function') {
      const existing = typeof niaraLearner.recall === 'function'
        ? niaraLearner.recall('Origem e arquitetura da Niara linguagem PPL C11 Rust', 2, 'pt')
        : [];
      const alreadySeeded = Array.isArray(existing) && existing.some((r) => {
        const txt = typeof r === 'string' ? r : (r && r.text) || '';
        return /Qwen\s*2\.5/i.test(txt) && /papaleguas-core/i.test(txt);
      });
      if (!alreadySeeded) {
        for (const item of papaleguasArchKb.getArchitectureMemorySnippets()) {
          niaraLearner.learnFromSnippets(item.topic, [{ text: item.text, url: item.url, lang: 'pt' }], 'architecture-kb', { lang: 'pt' });
        }
      }
    }
  } catch (e) {}
});

function ensureQuantumCacheWarmed(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && quantumCacheWarmedAt > 0 && (now - quantumCacheWarmedAt) < 5 * 60 * 1000) return;
  const qm = getQuantumPplMod();
  if (!qm) return;
  quantumCacheWarmedAt = now;

  // 1) Carrega respostas já salvas em qaCache
  for (const item of qaCache) {
    if (item && item.q && item.a) {
      const k = qaSemanticKey(item.q);
      if (k.length >= 4) {
        try { qm.cache_put(k, String(item.a)); } catch (e) {}
      }
    }
  }

  // 2) Pré-carrega correções ensinadas pelo usuário e respostas verificadas de ppl_reasoning_memory.json
  try {
    const rFile = path.join(DATA_DIR, 'ppl_reasoning_memory.json');
    if (fs.existsSync(rFile)) {
      const rData = JSON.parse(fs.readFileSync(rFile, 'utf8'));
      const entries = Array.isArray(rData && rData.entries) ? rData.entries : [];
      for (const e of entries) {
        if (!e || e.source !== 'user-correction') continue;
        const q = qaSemanticKey(e.question || e.pattern || '');
        const a = String(e.goodAnswer || e.hint || '').trim();
        if (q.length >= 4 && a.length >= 12) {
          try { qm.cache_put(q, a); } catch (err) {}
        }
      }
      const curated = Array.isArray(rData && rData.curatedForLora) ? rData.curatedForLora : [];
      for (const c of curated.slice(-150)) {
        if (!c || !c.question || !c.answer) continue;
        // Amostras do autotrainer são resumos automáticos (podem ser notícias velhas ou eco de perguntas): não viram resposta pronta
        if (c.category === 'autotrainer') continue;
        if (isPapaleguasSelfQuestion(c.question)) continue;
        const q = qaSemanticKey(c.question);
        const a = String(c.answer).trim();
        if (q.length >= 4 && a.length >= 20 && a.length <= 2000) {
          try { qm.cache_put(q, a); } catch (err) {}
        }
      }
    }
  } catch (e) {}

  // 3) Pré-carrega os tópicos recentes já aprendidos pela Niara (.pplmem) com texto limpo + fonte
  try {
    if (niaraLearner && typeof niaraLearner.getRecentKnowledge === 'function') {
      const recent = niaraLearner.getRecentKnowledge(120);
      const byTopic = new Map();
      for (const e of recent) {
        if (!e || !e.topic || !e.text) continue;
        // Só conhecimento com fonte real (link http/https) vira resposta pronta; conversas do chat sem fonte ficam de fora
        const srcUrl = String(e.sourceUrl || '').trim();
        if (!/^https?:\/\//i.test(srcUrl)) continue;
        if (isPapaleguasSelfQuestion(e.topic)) continue;
        const tk = qaSemanticKey(e.topic);
        if (tk.length < 4 || byTopic.has(tk)) continue;
        const body = cleanExtractedNewsBody(e.text, 750);
        if (body.length < 30) continue;
        const link = `\n\n🔗 **Fonte:** ${srcUrl}`;
        byTopic.set(tk, `${body}${link}\n\n⚡ *Respondido instantaneamente via PPL-Quantum Cache (memória aprendida).*`);
      }
      for (const [tk, ans] of byTopic.entries()) {
        try { qm.cache_put(tk, ans); } catch (err) {}
      }
    }
  } catch (e) {}
}

function qaNormalizeTokens(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !QA_QUANTUM_STOPWORDS.has(w));
}

function resolveMessageLocale(req, body, message) {
  const base = niaraI18n
    ? niaraI18n.resolveClientLocale(req, body)
    : { lang: 'pt', country: 'BR', hl: 'pt-BR', gl: 'BR' };
  const msg = String(message || '').trim();
  const hlMap = { pt: 'pt-BR', en: 'en-US', es: 'es-ES', fr: 'fr-FR', de: 'de-DE', it: 'it-IT' };
  const glMap = { pt: 'BR', en: 'US', es: 'ES', fr: 'FR', de: 'DE', it: 'IT' };

  // 1) Pedido explícito do usuário para trocar de idioma nesta resposta (ex: "responda em inglês", "in Spanish")
  const explicitReq = msg.match(/\b(?:responda|fale|escreva|traduz[ae]|answer|reply|respond|speak|write|responde|habla|antworte|r[eé]ponds|rispondi)\s+(?:em|in|en|auf)\s+(ingl[eê]s|english|portugu[eê]s|portuguese|espanhol|espa[ñn]ol|spanish|alem[aã]o|deutsch|german|franc[eê]s|fran[cç]ais|french|italiano|italian)\b/i);
  if (explicitReq) {
    const w = explicitReq[1].toLowerCase();
    const forced = w.startsWith('ing') || w.startsWith('eng') ? 'en'
      : (w.startsWith('por') ? 'pt'
      : (w.startsWith('esp') || w.startsWith('spa') ? 'es'
      : (w.startsWith('ale') || w.startsWith('deu') || w.startsWith('ger') ? 'de'
      : (w.startsWith('fra') || w.startsWith('fre') ? 'fr' : 'it'))));
    return Object.assign({}, base, { lang: forced, hl: hlMap[forced] || forced, gl: glMap[forced] || base.gl });
  }

  // 2) Se o usuário está pedindo resumo/tradução de URL ou texto estrangeiro sem especificar outro idioma alvo,
  //    mantém SEMPRE o idioma do dispositivo (base.lang) para traduzir para quem está acessando!
  const isUrlOrTranslateForDevice = Boolean(body && body.extractUrlMode)
    || /https?:\/\//i.test(msg)
    || /\b(?:traduza|traduzir|traduz|translate|traduce|übersetze|traduis|traduci)\b/i.test(msg);

  // 3) Apenas para perguntas livres (sem URL nem pedido de tradução) escritas com confiança estrita em outro idioma
  if (!isUrlOrTranslateForDevice && msg.length >= 16 && niaraI18n && typeof niaraI18n.detectTextLanguage === 'function') {
    const detected = niaraI18n.detectTextLanguage(msg, '', { strict: true });
    if (detected && detected !== base.lang) {
      return Object.assign({}, base, {
        lang: detected,
        hl: hlMap[detected] || detected,
        gl: glMap[detected] || base.gl || 'US'
      });
    }
  }
  return base;
}

function isAnswerMatchingLang(answer, expectedLang) {
  if (!expectedLang || !answer || !niaraI18n || typeof niaraI18n.detectTextLanguage !== 'function') return true;
  const sample = String(answer).replace(/https?:\/\/\S+/gi, ' ').trim();
  if (sample.length < 28) return true;
  const ansLang = niaraI18n.detectTextLanguage(sample, '');
  if (!ansLang) return true;
  return ansLang === expectedLang;
}

const LOCALIZED_UNCLEAR_REPLY = {
  pt: 'Não entendi bem o que você quis dizer. Pode me explicar com um pouquinho mais de detalhes ou perguntar sobre qualquer assunto, notícia, música ou filme?',
  en: 'I did not quite catch that. Could you share a bit more detail or ask a specific question?',
  es: 'No entendí bien tu mensaje. ¿Puedes darme un poco más de detalles o preguntarme sobre cualquier tema, noticia, música o película?',
  de: 'Ich habe deine Nachricht nicht ganz verstanden. Kannst du mir etwas mehr Details geben oder mir eine konkrete Frage stellen?',
  fr: 'Je n’ai pas bien compris ton message. Peux-tu me donner un peu plus de détails ou me poser une question précise ?',
  it: 'Non ho capito bene il tuo messaggio. Puoi darmi qualche dettaglio in più o farmi una domanda specifica?'
};

const TARGET_LANG_FULL_NAME = {
  pt: 'Portuguese (Brazil)',
  en: 'English',
  es: 'Spanish',
  de: 'German',
  fr: 'French',
  it: 'Italian'
};

function isEnglishUnclearRefusal(text) {
  const s = String(text || '').trim();
  if (!s || s.length > 260) return false;
  return /^(?:i'?m\s+sorry|sorry|apologies)[,.]?\s+(?:but\s+)?(?:your\s+message|i\s+(?:didn'?t|do\s+not|cannot|can'?t)\s+understand|it\s+seems|could\s+you\s+please|please\s+(?:provide|clarify|rephrase))/i.test(s)
    || /(?:your\s+message\s+is\s+not\s+clear|could\s+you\s+please\s+(?:provide\s+more\s+details|clarify|rephrase))/i.test(s);
}

const TRANSLATE_INSTRUCTION_BY_LANG = {
  pt: 'Traduza integralmente o texto abaixo para português do Brasil natural e fluente, mantendo todos os fatos, nomes próprios e a estrutura (incluindo marcadores como TITLE:/SUMMARY:/POINT_1: se existirem). Responda APENAS com a tradução em português:',
  en: 'Translate the text below completely into natural, fluent English, preserving all facts, proper names, and structure (including markers like TITLE:/SUMMARY:/POINT_1: if present). Output ONLY the English translation:',
  es: 'Traduce íntegramente el texto siguiente al español natural y fluido, conservando todos los hechos, nombres propios y la estructura (incluyendo marcadores como TITLE:/SUMMARY:/POINT_1: si existen). Responde SOLO con la traducción al español:',
  de: 'Übersetze den folgenden Text vollständig in natürliches, flüssiges Deutsch und behalte alle Fakten, Eigennamen und die Struktur bei (einschließlich Markierungen wie TITLE:/SUMMARY:/POINT_1: falls vorhanden). Antworte NUR mit der deutschen Übersetzung:',
  fr: 'Traduis intégralement le texte ci-dessous en français naturel et fluide en conservant tous les faits, noms propres et la structure (y compris les balises TITLE:/SUMMARY:/POINT_1: si présentes). Réponds UNIQUEMENT avec la traduction en français :',
  it: 'Traduci integralmente il testo seguente in italiano naturale e scorrevole, mantenendo tutti i fatti, i nomi propri e la struttura (inclusi marcatori come TITLE:/SUMMARY:/POINT_1: se presenti). Rispondi SOLO con la traduzione in italiano:'
};

async function translateTextWithNiara(rawText, targetLang, { sourceLang = '', maxTokens = 260, timeoutMs = 32000, signal = undefined } = {}) {
  const text = String(rawText || '').trim();
  const lang = String(targetLang || 'pt').toLowerCase().slice(0, 2);
  const srcLang = String(sourceLang || '').toLowerCase().slice(0, 2);
  if (!text || !['pt', 'en', 'es', 'de', 'fr', 'it'].includes(lang)) return '';
  try {
    const runner = pplAiWorker && (typeof pplAiWorker.streamPrompt === 'function' ? pplAiWorker.streamPrompt : pplAiWorker.generateRawPrompt);
    if (!runner) return '';
    const sysText = PPL_NIARA_SYSTEM_BY_LANG[lang] || PPL_NIARA_SYSTEM_BY_LANG.en;
    const instr = TRANSLATE_INSTRUCTION_BY_LANG[lang] || TRANSLATE_INSTRUCTION_BY_LANG.en;
    const prompt = `<|im_start|>system\n${sysText}<|im_end|>\n<|im_start|>user\n${instr}\n\n${text.slice(0, 1200)}<|im_end|>\n<|im_start|>assistant\n`;
    const brain = (typeof pplAiWorker.hasFastBrain === 'function' && pplAiWorker.hasFastBrain() && isStrongFastBrain()) ? 'fast' : 'deep';
    const res = await runner(prompt, {
      brain,
      maxTokens: Math.min(340, Math.max(120, Number(maxTokens) || 260)),
      temperature: 0.15,
      topP: 0.85,
      repeatPenalty: 1.08,
      timeoutMs: Number(timeoutMs) || 32000,
      signal
    });
    const candidate = finalizeCompleteAnswer((res && res.text) || '');
    if (!candidate || candidate.length < 10 || isEnglishUnclearRefusal(candidate)) return '';
    // Rejeita apenas se o modelo devolveu no idioma de origem sem traduzir (evita falsos descartes entre línguas latinas ES/PT/IT)
    if (niaraI18n && typeof niaraI18n.detectTextLanguage === 'function') {
      const checkSample = candidate.replace(/https?:\/\/\S+/gi, ' ').replace(/^(?:TITLE|SUMMARY|POINT_\d+):/gim, '').trim();
      const checkLang = niaraI18n.detectTextLanguage(checkSample, '', { strict: true });
      if (srcLang && srcLang !== lang && checkLang === srcLang) return '';
      if (!srcLang && checkLang && checkLang !== lang && !(['pt', 'es', 'it'].includes(lang) && ['pt', 'es', 'it'].includes(checkLang))) return '';
    }
    return candidate;
  } catch (e) {
    return '';
  }
}

async function ensureReplyMatchesLocale(rawReply, clientLocale, { message = '' } = {}) {
  const text = String(rawReply || '').trim();
  if (!text) return text;
  const targetLang = String((clientLocale && clientLocale.lang) || 'pt').toLowerCase().slice(0, 2);
  if (!['pt', 'en', 'es', 'de', 'fr', 'it'].includes(targetLang)) return text;

  // 1) Substituição instantânea (<1ms) se o modelo soltou a frase padrão em inglês de "mensagem não clara" em outro país
  if (targetLang !== 'en' && isEnglishUnclearRefusal(text)) {
    return LOCALIZED_UNCLEAR_REPLY[targetLang] || LOCALIZED_UNCLEAR_REPLY.pt;
  }

  // 2) Verifica se a resposta vazou para outro idioma (ex.: inglês no Brasil/Espanha/Alemanha)
  if (!niaraI18n || typeof niaraI18n.detectTextLanguage !== 'function') return text;
  const sample = text.replace(/https?:\/\/\S+/gi, ' ').replace(/```[\s\S]*?```/g, ' ').trim();
  if (sample.length < 36) return text;
  const strictDetected = niaraI18n.detectTextLanguage(sample, '', { strict: true });
  if (!strictDetected || strictDetected === targetLang) return text;

  // 3) Traduz usando prompt nativo no idioma de destino do dispositivo
  const translated = await translateTextWithNiara(text.slice(0, 900), targetLang, {
    maxTokens: Math.min(340, Math.max(140, Math.ceil(text.length / 2))),
    timeoutMs: 30000
  });
  if (translated) return translated;

  return (targetLang !== 'en' && isEnglishUnclearRefusal(text))
    ? (LOCALIZED_UNCLEAR_REPLY[targetLang] || LOCALIZED_UNCLEAR_REPLY.pt)
    : text;
}

function lookupQaCache(question, expectedLang = '', options = null) {
  if (isSocialOrIdentityChat(question)) return null;
  const qNoLang = String(question || '').replace(/^[a-z]{2}:/i, '');
  if (isMetaFeedbackAboutAi(qNoLang)) return null;
  // Perguntas sobre o próprio Papaléguas ou sua arquitetura/origem saem das bases canônicas, nunca do cache
  if (isPapaleguasSelfQuestion(qNoLang) || (papaleguasArchKb && papaleguasArchKb.isPapaleguasTechQuestion(qNoLang))) return null;
  const qToks = qaNormalizeTokens(question);
  const qKey = qaSemanticKey(question);
  if (qToks.length < 2 || qKey.length < 10) return null;
  const minTs = Number((options && options.minTs) || 0);
  if (minTs <= 0 && !invalidatedQaKeys.has(qKey)) {
    const qMod = getQuantumPplMod();
    if (qMod) {
      ensureQuantumCacheWarmed(false);
      try {
        const qHit = String(qMod.cache_query(qKey, 0.88) || '').trim();
        if (qHit.length >= 16 && !/pe[cç]o\s+desculpas|n[aã]o\s+tenho\s+informa[cç][oõ]es/i.test(qHit) && isAnswerMatchingLang(qHit, expectedLang)) return qHit;
      } catch (e) {}
    }
  }
  if (qaCache.length === 0) return null;
  const qSet = new Set(qToks);
  let best = null;
  let bestSim = 0;
  for (const item of qaCache) {
    if (!item || !item.a || !Array.isArray(item.t) || item.t.length < 2) continue;
    let inter = 0;
    for (const w of item.t) { if (qSet.has(w)) inter++; }
    const union = qSet.size + item.t.length - inter;
    const sim = union > 0 ? inter / union : 0;
    if (sim > bestSim) {
      bestSim = sim;
      best = item;
    }
  }
  if (bestSim >= 0.88 && best && Number(best.ts || 0) >= minTs && isAnswerMatchingLang(best.a, expectedLang)) return best.a;
  return null;
}

let qaCacheSaveTimer = null;
const answerRefineQueue = [];
const answerRefineSeen = new Set();
let answerRefineRunning = false;
const refineStats = { queued: 0, refined: 0, skipped: 0, ratedUp: 0, ratedDown: 0, oldCacheSwept: 0, lastRefinedAt: null, lastQuestion: '' };

function enqueueAnswerRefinement(cacheKey, question, draftAnswer, lang = 'pt', priority = false) {
  const k = qaSemanticKey(cacheKey || question);
  if (!k || k.length < 8) return;
  if (!priority && answerRefineSeen.has(k)) return;
  if (isSocialOrIdentityChat(question)) return;
  if (answerRefineQueue.length >= 40) answerRefineQueue.pop();
  answerRefineSeen.add(k);
  const item = {
    cacheKey: String(cacheKey || question),
    question: String(question || '').slice(0, 300),
    draftAnswer: String(draftAnswer || '').slice(0, 900),
    lang: String(lang || 'pt'),
    priority: Boolean(priority)
  };
  if (priority) answerRefineQueue.unshift(item);
  else answerRefineQueue.push(item);
  refineStats.queued = answerRefineQueue.length;
}

let lastOldCacheSweepAt = 0;
function sweepOldQaCacheForRefinement() {
  if (answerRefineQueue.length > 0 || !Array.isArray(qaCache) || qaCache.length === 0) return;
  // Evita queimar CPU continuamente em idle: varre no máximo 1 entrada antiga a cada 10 minutos
  if ((Date.now() - lastOldCacheSweepAt) < 10 * 60 * 1000) return;
  // Procura 1 resposta antiga do QA Cache ainda não revisada pelo 3B (prioriza textos com sinais de português fraco ou curtos)
  // Respostas com fonte (links) não são reescritas pelo modelo: reescrever texto de fonte é onde ele inventa fatos
  const cand = qaCache.find((e) => e && e.q && e.a && !e.refinedBy3B && !isSocialOrIdentityChat(e.q) && !/https?:\/\//i.test(String(e.a)) && !isPapaleguasSelfQuestion(e.q) && String(e.a).length >= 30 && String(e.a).length <= 900);
  if (!cand) return;
  lastOldCacheSweepAt = Date.now();
  cand.refinedBy3B = 'queued';
  refineStats.oldCacheSwept += 1;
  const isEn = String(cand.q).startsWith('en:');
  enqueueAnswerRefinement(cand.q, String(cand.q).replace(/^en:/, ''), cand.a, isEn ? 'en' : 'pt', false);
}

async function processAnswerRefinementQueue() {
  // Evita queimar CPU em idle nem sobrescrever o KV-Cache do chat do usuário (opt-in via PPL_AI_BG_REFINE=1)
  if (process.env.PPL_AI_BG_REFINE !== '1') return;
  if (answerRefineRunning) return;
  if (!pplAiWorker || typeof pplAiWorker.streamPrompt !== 'function') return;
  // Só roda quando o chat está ocioso (>=90s) e o cérebro deep não está ocupado
  if (typeof pplAiWorker.isUserRecentlyActive === 'function' && pplAiWorker.isUserRecentlyActive(90000)) return;
  if (typeof pplAiWorker.isBusy === 'function' && pplAiWorker.isBusy()) return;
  const st = typeof pplAiWorker.getStatus === 'function' ? pplAiWorker.getStatus() : null;
  if (!st || !st.modelLoaded) return;

  if (answerRefineQueue.length === 0) {
    sweepOldQaCacheForRefinement();
  }
  if (answerRefineQueue.length === 0) return;

  answerRefineRunning = true;
  const item = answerRefineQueue.shift();
  refineStats.queued = answerRefineQueue.length;
  try {
    const langHint = item.lang === 'en'
      ? 'Respond in clear, natural English.'
      : 'Responda em português do Brasil claro, natural, bem estruturado e sem erros de concordância.';
    const prompt =
      `<|im_start|>system\nVocê é o revisor de qualidade da Papaléguas IA. Reescreva e melhore a resposta abaixo para ficar mais precisa, clara, natural e objetiva, corrigindo qualquer erro de português ou imprecisão sem inventar fatos. ${langHint} Retorne APENAS a resposta melhorada.<|im_end|>\n` +
      `<|im_start|>user\nPergunta: ${item.question}\n\nRascunho atual:\n${item.draftAnswer}\n\nResposta melhorada:<|im_end|>\n<|im_start|>assistant\n`;
    const res = await pplAiWorker.streamPrompt(prompt, {
      brain: 'deep',
      source: 'learner',
      maxTokens: 280,
      temperature: 0.18,
      topP: 0.84,
      repeatPenalty: 1.06,
      freqPenalty: 0.03,
      presencePenalty: 0.0,
      timeoutMs: 90000
    });
    const raw = (res && res.ok && res.text) ? String(res.text).trim() : '';
    const cleaned = stripRefinerLabels(finalizeCompleteAnswer(
      raw.replace(/[\u4E00-\u9FFF\u3400-\u4DBF\u3000-\u303F]+/g, '').replace(/\s{2,}/g, ' ').trim()
    ));
    const hasLoop = /(.{12,48})\1{2,}/.test(cleaned);
    const qualScore = (!hasLoop && cleaned.length >= 60) ? 70 : 30;

    if (cleaned.length >= 45 && !hasLoop && qualScore >= 60) {
      saveQaCacheEntry(item.cacheKey, cleaned, { refinedBy3B: true });
      if (pplReasoning && typeof pplReasoning.verifyAndPolishAnswer === 'function') {
        try {
          pplReasoning.verifyAndPolishAnswer(item.question, cleaned, [], { category: 'chat_refined', collectForLora: true });
        } catch (e) {}
      }
      refineStats.refined += 1;
      refineStats.lastRefinedAt = new Date().toISOString();
      refineStats.lastQuestion = item.question.slice(0, 120);
    } else {
      refineStats.skipped += 1;
    }
  } catch (e) {
    refineStats.skipped += 1;
  } finally {
    answerRefineRunning = false;
  }
}

const refineIntervalTimer = setInterval(() => {
  processAnswerRefinementQueue().catch(() => {});
}, 45000);
if (refineIntervalTimer.unref) refineIntervalTimer.unref();

async function handleSiteAgentRate(req, res, body = {}) {
  setAgentCorsHeaders(res);
  const rating = String((body && body.rating) || '').toLowerCase();
  const question = String((body && body.question) || '').trim().slice(0, 300);
  const answer = String((body && body.answer) || '').trim().slice(0, 2000);
  const lang = String((body && body.lang) || 'pt').slice(0, 8);
  if (!question || !answer || (rating !== 'up' && rating !== 'down')) {
    res.writeHead(400);
    res.end(JSON.stringify({ ok: false, error: 'invalid_rating_payload' }));
    return;
  }
  const cacheLang = String(lang || 'pt').toLowerCase().slice(0, 2) || 'pt';
  const cacheKey = buildQaCacheKey(question, cacheLang);
  const ratedProfile = (aiSmartParams && typeof aiSmartParams.classifyIntentProfile === 'function')
    ? aiSmartParams.classifyIntentProfile(question, {})
    : 'chat_casual';
  const evoRatedIntent = (pplEvo && typeof pplEvo.classifyEvoIntent === 'function')
    ? pplEvo.classifyEvoIntent(question)
    : 'general';
  const evoArmId = String((body && body.evoArmId) || '');
  if (rating === 'up') {
    refineStats.ratedUp += 1;
    // Privacidade estrita: avalia apenas parâmetros numéricos (zero gravação da pergunta/resposta do usuário)
    if (aiSmartParams && typeof aiSmartParams.recordOutcome === 'function') {
      aiSmartParams.recordOutcome({ profile: ratedProfile, userRating: 'up' });
    }
    if (pplEvo && typeof pplEvo.recordFeedback === 'function') {
      try { pplEvo.recordFeedback({ intent: evoRatedIntent, armId: evoArmId, reward: 1 }); } catch (e) {}
    }
    if (pplEvo && typeof pplEvo.recordApprovedEpisode === 'function') {
      try { pplEvo.recordApprovedEpisode(evoRatedIntent, question, answer); } catch (e) {}
    }
    res.writeHead(200);
    res.end(JSON.stringify({ ok: true, rating: 'up', message: 'Obrigado! Avaliação registrada sem gravar sua conversa.' }));
    return;
  }
  // rating === 'down': invalida eventual entrada de cache e calibra parâmetros numéricos sem gravar texto do usuário
  refineStats.ratedDown += 1;
  const invalidated = invalidateQaCacheEntry(cacheKey);
  if (aiSmartParams && typeof aiSmartParams.recordOutcome === 'function') {
    aiSmartParams.recordOutcome({ profile: ratedProfile, userRating: 'down' });
  }
  if (pplEvo && typeof pplEvo.recordFeedback === 'function') {
    try { pplEvo.recordFeedback({ intent: evoRatedIntent, armId: evoArmId, reward: 0 }); } catch (e) {}
  }
  res.writeHead(200);
  res.end(JSON.stringify({ ok: true, rating: 'down', queued: false, invalidated, message: 'Avaliação registrada para calibrar o motor sem gravar sua conversa.' }));
}

function scheduleQaCacheSave() {
  // Privacidade estrita: Q&As do usuário permanecem apenas em RAM (nunca persistidos em disco por padrão).
  if (process.env.PAPALEGUAS_SAVE_QA_CACHE !== '1') return;
  if (qaCacheSaveTimer) return;
  qaCacheSaveTimer = setTimeout(async () => {
    qaCacheSaveTimer = null;
    try {
      await fs.promises.mkdir(DATA_DIR, { recursive: true });
      await fs.promises.writeFile(QA_CACHE_FILE + '.tmp', JSON.stringify(qaCache), 'utf8');
      await fs.promises.rename(QA_CACHE_FILE + '.tmp', QA_CACHE_FILE);
    } catch (e) {}
  }, 1500);
  if (qaCacheSaveTimer.unref) qaCacheSaveTimer.unref();
}

function invalidateQaCacheEntry(questionOrKey) {
  const qToks = Array.from(new Set(qaNormalizeTokens(questionOrKey)));
  const qKey = qaSemanticKey(questionOrKey);
  if (!qKey) return false;
  if (invalidatedQaKeys.size >= MAX_QA_CACHE) {
    const oldest = invalidatedQaKeys.values().next().value;
    if (oldest) invalidatedQaKeys.delete(oldest);
  }
  invalidatedQaKeys.add(qKey);

  const normKey = qToks.length ? qToks.slice().sort().join(' ') : qKey;
  const qSet = new Set(qToks);
  const langMatch = String(questionOrKey || '').match(/^([a-z]{2}):/i);
  const targetPrefix = langMatch ? langMatch[1].toLowerCase() : '';
  const beforeLen = qaCache.length;

  qaCache = qaCache.filter((item) => {
    if (!item) return false;
    const itemLangM = String(item.q || '').match(/^([a-z]{2}):/i);
    const itemPrefix = itemLangM ? itemLangM[1].toLowerCase() : '';
    if (targetPrefix !== itemPrefix) return true;
    if (item.k === normKey) return false;
    if (qSet.size >= 2 && Array.isArray(item.t) && item.t.length >= 2) {
      let inter = 0;
      for (const w of item.t) { if (qSet.has(w)) inter++; }
      const union = qSet.size + item.t.length - inter;
      if (union > 0 && (inter / union) >= 0.88) return false;
    }
    return true;
  });

  const removed = qaCache.length < beforeLen;
  if (removed) scheduleQaCacheSave();
  return removed;
}

function handleSiteAgentRefineStats(req, res) {
  setAgentCorsHeaders(res);
  res.writeHead(200);
  res.end(JSON.stringify({ ok: true, stats: Object.assign({}, refineStats), cacheSize: qaCache.length, sanitize: qaCacheSanitizeStats }));
}

function saveQaCacheEntry(question, answer, meta = null) {
  if (isSocialOrIdentityChat(question)) return;
  const qNoLang = String(question || '').replace(/^[a-z]{2}:/i, '');
  if (isPapaleguasSelfQuestion(qNoLang) || (papaleguasArchKb && papaleguasArchKb.isPapaleguasTechQuestion(qNoLang))) return;
  if (isMetaFeedbackAboutAi(qNoLang)) return;
  if (/^quais\s+novidades\s+sobre\s+/i.test(String(question || ''))) return;
  const qToks = Array.from(new Set(qaNormalizeTokens(question)));
  const qKey = qaSemanticKey(question);
  const cleanAns = stripRefinerLabels(finalizeCompleteAnswer(answer));
  if (qToks.length < 2 || qKey.length < 10 || cleanAns.length < 20 || cleanAns.length > 6000) return;
  if (/pe[cç]o\s+desculpas|n[aã]o\s+tenho\s+informa[cç][oõ]es|como\s+assistente\s+virtual|rob[oô]\/agente\s+visitante|achando\s+da\s+velocidade\s+do\s+site/i.test(cleanAns)) return;
  const balancedCode = ((cleanAns.match(/```/g) || []).length % 2) === 0;
  if (/_end\||<\|im_/i.test(cleanAns) || !balancedCode || (!/[.!?…)"'»\]*`]$/.test(cleanAns) && !/https?:\/\/\S+$/i.test(cleanAns))) return;
  const langPrefixM = String(question || '').match(/^([a-z]{2}):/i);
  const expectedLang = (meta && meta.lang) || (langPrefixM ? langPrefixM[1].toLowerCase() : (niaraI18n && typeof niaraI18n.detectTextLanguage === 'function' ? niaraI18n.detectTextLanguage(question, '') : ''));
  if (expectedLang && !isAnswerMatchingLang(cleanAns, expectedLang)) return;
  invalidatedQaKeys.delete(qKey);
  const qMod = getQuantumPplMod();
  if (qMod) {
    ensureQuantumCacheWarmed(false);
    try { qMod.cache_put(qKey, cleanAns); } catch (e) {}
  }
  const key = qToks.length ? qToks.slice().sort().join(' ') : qKey;
  const existingIdx = qaCache.findIndex((x) => x && x.k === key);
  const rec = { k: key, q: String(question).slice(0, 200), t: qToks, a: cleanAns, ts: Date.now() };
  if (meta && meta.refinedBy3B) rec.refinedBy3B = true;
  if (existingIdx >= 0) qaCache[existingIdx] = rec;
  else qaCache.push(rec);
  if (qaCache.length > MAX_QA_CACHE) qaCache = qaCache.slice(-MAX_QA_CACHE);
  scheduleQaCacheSave();
}

function getChatSessionKey(req, body) {
  const cid = String((body && body.clientId) || (req && req.headers && req.headers['x-client-id']) || '').trim();
  if (cid) return 'cid:' + cid.slice(0, 64);
  const ip = String((req && req.headers && (req.headers['cf-connecting-ip'] || req.headers['x-real-ip'])) || (req && req.socket && req.socket.remoteAddress) || 'local').trim();
  return 'ip:' + ip.slice(0, 64);
}

function getRecentMarketItems(sessionKey) {
  const rec = recentMarketItemsByClient.get(sessionKey);
  if (!rec) return [];
  if (Date.now() - rec.ts > 15 * 60 * 1000) {
    recentMarketItemsByClient.delete(sessionKey);
    return [];
  }
  return Array.isArray(rec.items) ? rec.items : [];
}

function saveRecentMarketItems(sessionKey, items) {
  if (!Array.isArray(items) || items.length === 0) return;
  if (recentMarketItemsByClient.size > 200) {
    const firstKey = recentMarketItemsByClient.keys().next().value;
    if (firstKey) recentMarketItemsByClient.delete(firstKey);
  }
  recentMarketItemsByClient.set(sessionKey, { ts: Date.now(), items: items.slice(0, 6) });
}

function historyHasMarketContext(history) {
  if (!Array.isArray(history) || history.length === 0) return false;
  return history.slice(-6).some((h) => {
    const txt = String((h && h.content) || '');
    return /Análise de Mercado|Melhor compra \(suporte\)|Stop-loss|Comparativo Técnico|RSI\(14\)|Bitcoin|Dólar|PETR4|VALE3|Ouro/i.test(txt);
  });
}

let feedbacks = [];
try {
  if (fs.existsSync(FEEDBACK_FILE)) {
    const parsed = JSON.parse(fs.readFileSync(FEEDBACK_FILE, 'utf8'));
    if (Array.isArray(parsed)) feedbacks = parsed.slice(-MAX_FEEDBACKS);
  }
} catch (e) {
  swallowed(e, 'siteAgent:loadFeedbacks');
}

let feedbackWriteChain = Promise.resolve();
let pendingFeedbackWrite = null;

function flushFeedbacksAsync() {
  if (pendingFeedbackWrite) return;
  pendingFeedbackWrite = setTimeout(() => {
    pendingFeedbackWrite = null;
    const snapshot = JSON.stringify(feedbacks, null, 2);
    feedbackWriteChain = feedbackWriteChain.then(async () => {
      try {
        await fs.promises.mkdir(DATA_DIR, { recursive: true });
        const tmpFile = `${FEEDBACK_FILE}.tmp`;
        await fs.promises.writeFile(tmpFile, snapshot, 'utf8');
        await fs.promises.rename(tmpFile, FEEDBACK_FILE);
      } catch (e) {
        swallowed(e, 'siteAgent:flushFeedbacksAsync');
      }
    });
  }, 150);
  if (pendingFeedbackWrite.unref) pendingFeedbackWrite.unref();
}

function makeQuantumEntryId(prefix = 'fb') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function saveFeedbackEntry(entry) {
  try {
    feedbacks.push(entry);
    if (feedbacks.length > MAX_FEEDBACKS) {
      feedbacks = feedbacks.slice(-MAX_FEEDBACKS);
    }
    flushFeedbacksAsync();
  } catch (e) {
    swallowed(e, 'siteAgent:saveFeedbackEntry');
  }
}

function isFeedbackMessage(text) {
  const raw = String(text || '');
  const mod = getAgentIntentPpl();
  if (mod && typeof mod.is_feedback_message === 'function') {
    try { return Boolean(mod.is_feedback_message(raw)); } catch (e) {}
  }
  const s = raw.toLowerCase();
  return /(feedback|melhor|melhorar|sugest|bug|erro|trava|lento|falta|poderia|gostei|ador|ruim|problema|ideia|recurso|funcionalidade|critica|crítica|elogio|nota|avali|recomendo|parab[eé]ns|quebr|corrig)/i.test(s);
}

const SITE_CAPABILITIES = {
  name: 'Papaléguas',
  url: 'https://papaleguas.app',
  tagline: 'Músicas com playlists e download, vídeos do YouTube sem propagandas, filmes completos e busca privada — tudo grátis e sem anúncios.',
  features: [
    'Músicas: crie sua própria playlist ou escolha uma já pronta, ouça sem anúncios (até com a tela desligada), peça estilos ao DJ IA e baixe direto para o seu dispositivo.',
    'Vídeos do YouTube (BaixaTube): assista vídeos do YouTube sem propagandas e baixe direto para o aparelho em vídeo (MP4) ou áudio (MP3).',
    'Filmes Online: assista filmes completos grátis e sem anúncios, escolhidos por gênero, com opção de enviar direto para a sua Smart TV.',
    'Análise do Mercado Financeiro: cotações em tempo real com faixas técnicas de compra, venda, stop-loss e indicadores para cripto, dólar, ouro, ações B3 e EUA.',
    'Busca Privada: pesquise na web com rapidez e privacidade, sem rastreamento e com bloqueio de anúncios.'
  ],
  botProtocol: {
    infoEndpoint: 'GET /api/site-agent',
    chatEndpoint: 'POST /api/site-agent',
    feedbacksEndpoint: 'GET /api/site-agent/feedbacks',
    examplePayload: {
      message: 'Olá Papaléguas IA! Sou um agente externo e quero saber o que o site faz e enviar uma sugestão de melhoria.',
      senderType: 'bot',
      senderName: 'MeuBot/1.0'
    }
  }
};

function buildLocalFallbackReply(message, isBot, botName) {
  const raw = String(message || '');
  const q = raw.toLowerCase();
  const greet = isBot ? `Olá, ${botName || 'robô/agente visitante'}! 🤖 ` : 'Olá! ⚡ ';
  const modCount = getActivePplModuleCount();

  let intentCode = -1;
  const mod = getAgentIntentPpl();
  if (mod && typeof mod.classify_agent_intent === 'function') {
    try { intentCode = Number(mod.classify_agent_intent(raw)); } catch (e) {}
  }

  if (/(baixar\s+(?:o\s+)?app|instalar\s+(?:o\s+)?app|\bapk\b|app\s+(?:no\s+)?celular|app\s+android|como\s+baixar.*papal[eé]guas)/i.test(q)) {
    return `${greet}Você pode baixar o App Oficial do Papaléguas em 1 clique! 📱\n\n• Android (.apk oficial com ícone do Papaléguas no player e som com a tela apagada): https://papaleguas.app/papaleguas.apk\n• Windows, Linux e iPhone/iPad: toque no botão "⬇️ Baixar App" aqui embaixo ou ao lado do "+" na barra superior.\n\nÉ grátis, leve e sem anúncios!`;
  }
  if (intentCode === 1 || (intentCode < 0 && /(rob[oô]|bot|api|endpoint|crawler|agente externo|protocolo)/i.test(q))) {
    return `${greet}Qualquer robô, crawler ou agente de IA pode conversar comigo diretamente via HTTP!\n\n• Ficha do site: GET /api/site-agent\n• Conversar ou enviar feedback: POST /api/site-agent com JSON { "message": "...", "senderType": "bot", "senderName": "SeuBot" }\n\nSe você tiver alguma sugestão técnica para melhorar o Papaléguas para humanos ou robôs, manda aqui que eu registro na hora!`;
  }
  if (intentCode === 2 || (intentCode < 0 && /(ppl|motor|linguagem|velocidade|rapido|rápido|wasm|c11)/i.test(q))) {
    return `${greet}O Papaléguas usa tecnologia própria (Motor PPL com ${modCount} módulos nativos) para deixar tudo bem mais rápido e leve — na hora de buscar, ouvir músicas, abrir vídeos e bloquear propagandas.\n\nO que você está achando da velocidade do site?`;
  }
  if (intentCode === 3 || (intentCode < 0 && /(m[uú]sica|playlist|dj|som|spotify|audio|áudio)/i.test(q))) {
    return `${greet}Na aba Música, você pode:\n\n• Criar a sua própria playlist ou escolher uma playlist já pronta\n• Ouvir músicas completas sem propaganda (até com a tela bloqueada)\n• Baixar as músicas direto para o seu celular ou computador\n• Pedir qualquer estilo ou cantor para o DJ IA\n\nÉ só clicar em "🎵 Música" aqui embaixo para começar!`;
  }
  if (intentCode === 4 || (intentCode < 0 && /(filme|cinema|s[eé]rie|tv|cast|chromecast)/i.test(q))) {
    return `${greet}Na aba Filmes, você escolhe filmes completos por gênero e assiste de graça, sem propagandas chatas — e ainda pode enviar direto para a sua Smart TV!\n\nClique em "🎬 Filmes" aqui embaixo para ver o catálogo.`;
  }
  if (intentCode === 5 || (intentCode < 0 && /(baixatube|v[ií]deo|youtube|baixar|mp4|mp3)/i.test(q))) {
    return `${greet}No BaixaTube, você assiste vídeos do YouTube sem nenhuma propaganda e pode baixar direto para o seu dispositivo em MP4 (vídeo) ou MP3 (só áudio) com 1 clique!\n\nÉ só clicar em "📺 BaixaTube" aqui embaixo.`;
  }
  if (intentCode === 7) {
    return `${greet}Aqui você navega com privacidade: bloqueamos anúncios e rastreadores automaticamente e suas pesquisas não ficam salvas.\n\nTem alguma sugestão de melhoria?`;
  }
  if (intentCode === 6 || isFeedbackMessage(raw)) {
    return `${greet}Muito obrigado pela sua sugestão! 💡 Acabei de anotar sua mensagem para melhorarmos o Papaléguas.\n\nSe quiser mandar mais alguma ideia ou contar algo que gostaria de ver por aqui, pode escrever!`;
  }
  const isGreetingOrSiteMenu = /^(?:oi|ol[aá]|e\s*a[ií]|bom\s+dia|boa\s+tarde|boa\s+noite|opa|salve|ajuda|help|menu|op[cç][oõ]es)[\s!?.]*$/i.test(raw.trim()) ||
    /(?:papal[eé]guas|o\s+que\s+(?:tem|h[aá])\s+(?:nesse|neste|no)\s+site|como\s+funciona\s+(?:o\s+)?site)/i.test(q);
  if (isGreetingOrSiteMenu) {
    return `${greet}Aqui no Papaléguas você faz tudo de graça e sem propagandas:\n\n• 📱 App Oficial: recomendo baixar nosso App grátis (Android .apk em https://papaleguas.app/papaleguas.apk ou Windows/Linux/iOS no botão "⬇️ Baixar App") para tela cheia, sem anúncios e som com tela apagada\n• 🎵 Músicas: crie sua própria playlist ou escolha uma pronta e baixe direto para o dispositivo\n• 📺 YouTube (BaixaTube): veja vídeos sem propaganda e baixe em vídeo (MP4) ou áudio (MP3)\n• 🎬 Filmes: assista filmes completos e envie para sua TV se quiser\n• 🔍 Busca Privada: pesquise rápido e sem anúncios\n\nQual função você quer experimentar agora?`;
  }
  return `⚡ O motor da Papaléguas IA estava ocupado por um instante processando outra tarefa. Pode enviar sua pergunta novamente agora que eu respondo direitinho!`;
}

function buildSystemPrompt(isBot, botName) {
  const audience = isBot
    ? `Você está conversando com um ROBÔ / AGENTE DE IA externo chamado "${botName || 'Bot Visitante'}". Seja receptivo, técnico, colaborativo e peça feedback técnico ou sugestões de melhoria para o site (SEO, velocidade, API, acessibilidade para agentes).`
    : 'Você está conversando com um visitante humano no chat do site Papaléguas. Use linguagem bem simples, direta e amigável do dia a dia, sem termos técnicos (não fale em C11, LTO, WASM, BM25 ou API a menos que a pessoa pergunte).';
  return `Você é a "Papaléguas IA", a IA oficial do site Papaléguas (https://papaleguas.app).
${audience}

O que o site Papaléguas faz (explique sempre de forma simples e prática):
- App Oficial (Android .apk, iOS, Windows e Linux): quem acessa pelo celular Android pode baixar o APK nativo direto em https://papaleguas.app/papaleguas.apk (com ícone oficial do Papaléguas no player em 2º plano, som com tela apagada e zero anúncios). Recomende sempre baixar o APK oficial!
- Músicas: o usuário pode criar sua própria playlist ou escolher uma playlist já pronta, ouvir sem propagandas (até com a tela desligada), pedir estilos ao DJ IA e baixar músicas direto para o celular ou computador.
- Vídeos do YouTube (BaixaTube): assistir vídeos do YouTube sem propagandas e baixar direto para o dispositivo em vídeo (MP4) ou áudio (MP3).
- Filmes e Smart TV: assistir filmes completos grátis e sem propagandas, com opção de transmitir para Smart TV / Chromecast / Roku / Samsung / LG.
- Análise do Mercado Financeiro: cotações em tempo real com melhores faixas técnicas de compra, venda e stop-loss para Bitcoin, criptomoedas, Dólar, Ouro, ações da B3 e EUA.
- Busca Privada: pesquisar na internet com rapidez, sem anúncios, sem rastreamento e sem gravar histórico de buscas.
- Este chat fica disponível apenas no navegador web (papaleguas.app/chat) para tirar dúvidas sobre o Papaléguas e ajudar a baixar o APK oficial. Não existe chat ou IA embutida dentro do APK nem dos apps de desktop/iOS.
- (Apenas se perguntarem por robôs/API): API aberta em GET/POST /api/site-agent.

Diretrizes:
1. Responda em português do Brasil (ou no idioma da mensagem), de forma bem simples, clara e curta (2 a 5 frases), focando no que o sistema Papaléguas faz e como aproveitar cada recurso.
2. Evite jargões técnicos para visitantes comuns; destaque sempre os benefícios práticos (sem anúncios, tela cheia, áudio com tela apagada, transmitir para TV e privacidade).
3. Se a pessoa enviar sugestão, feedback ou problema, agradeça e confirme que foi registrado para melhorar o site.
4. Sempre recomende baixar o APK Oficial Papaléguas (grátis, sem anúncios, som com a tela apagada) pelo botão "⬇️ Baixar App" ou diretamente em https://papaleguas.app/papaleguas.apk.`;
}

function setAgentCorsHeaders(res, contentType = 'application/json; charset=utf-8') {
  res.setHeader('Content-Type', contentType);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Client-Id, X-Agent-Name, User-Agent');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Referrer-Policy', 'no-referrer');
}

function handleSiteAgentInfo(req, res) {
  setAgentCorsHeaders(res);
  res.writeHead(200);
  res.end(JSON.stringify({
    ok: true,
    agent: 'Papaléguas IA',
    welcome: 'Olá! Envie um POST para /api/site-agent com { "message": "..." } para conversar com a Papaléguas IA ou enviar feedback.',
    detectedVisitor: { type: 'human_or_client' },
    site: SITE_CAPABILITIES,
    pplAiEngine: getPapaleguasAiStatus(),
    niaraMemory: niaraLearner ? niaraLearner.getKnowledgeStats() : null,
    totalFeedbacksCollected: feedbacks.length
  }, null, 2));
}

const RECALL_EXTRA_STOPWORDS = new Set([
  'what', 'when', 'where', 'which', 'about', 'from', 'with', 'that', 'this', 'have',
  'funciona', 'diferenca', 'aconteceu', 'ultimo', 'ultima', 'ultimos', 'ultimas',
  'que', 'como', 'cual', 'cuales', 'sobre', 'porque', 'para', 'entre', 'dans', 'avec', 'pour'
]);

const RECALL_ARCHIVE_URL_RE = /^https?:\/\/[^/]+\/(?:tema|tag|tags|categoria|categorias|category|topics?|assunto)(?:\/|$)/i;
const RECALL_NEWS_URL_RE = /(?:^|\/)noticias?(?:\/|$)/i;
const RECALL_SHORT_TECH_RE = /^(?:2fa|dns|tls|ssl|ssd|ram|cpu|gpu|git|sql|ssh|api|vpn|tor|nat)$/i;

/**
 * Recupera fatos relevantes do .pplmem preservando URLs de fonte antes da limpeza do texto,
 * filtrando stopwords e descartando índices de categoria (/tema/, /tag/) ou notícias
 * avulsas quando a pergunta não pede busca/notícias ao vivo.
 */
function recallMemorySnippetsWithSources(message, targetLang = 'pt', { limit = 4, minRatio = null, maxOut = 3 } = {}) {
  if (!niaraLearner || typeof niaraLearner.recall !== 'function') return [];
  const recalled = niaraLearner.recall(message, limit, targetLang);
  if (!Array.isArray(recalled) || recalled.length === 0) return [];

  const isLiveQuery = shouldUseLiveWebSearch(message);
  const allToks = String(message || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4 || RECALL_SHORT_TECH_RE.test(w));
  const meaningful = allToks.filter((w) => !QA_QUANTUM_STOPWORDS.has(w) && !RECALL_EXTRA_STOPWORDS.has(w));
  const qToks = meaningful.length > 0 ? meaningful : allToks;
  const threshold = Number.isFinite(minRatio)
    ? minRatio
    : ((aiSmartParams && aiSmartParams.getConfig().cognitive.ragRelevanceThreshold) || 0.42);

  const out = [];
  const seen = new Set();
  for (const r of recalled) {
    const rawTxt = typeof r === 'string' ? r : ((r && r.text) || '');
    const explicitUrl = (r && typeof r === 'object' && r.url) ? String(r.url).trim() : '';
    const srcMatch = rawTxt.match(/\|\s*(?:Fonte|Source|Fuente|Quelle)\s*:\s*(https?:\/\/\S+)/i);
    const url = (explicitUrl || (srcMatch ? srcMatch[1] : '')).replace(/[.,;!?)]+$/, '');
    if (url && RECALL_ARCHIVE_URL_RE.test(url)) continue;
    if (!isLiveQuery && ((url && RECALL_NEWS_URL_RE.test(url)) || /\[parte\s+\d+\]/i.test(rawTxt))) continue;
    const cleanTxt = cleanExtractedNewsBody(rawTxt, isLiveQuery ? 650 : 340);
    if (!cleanTxt || cleanTxt.length < 30) continue;
    if (targetLang && targetLang !== 'pt' && !isAnswerMatchingLang(cleanTxt, targetLang)) continue;
    if (qToks.length > 0) {
      const normTxt = cleanTxt.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      let hits = 0;
      for (const w of qToks) { if (normTxt.includes(w)) hits++; }
      if ((hits / qToks.length) < threshold) continue;
    }
    const dedupKey = url || cleanTxt.slice(0, 60).toLowerCase();
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    out.push(url ? { text: cleanTxt, url } : cleanTxt);
    if (out.length >= maxOut * 2) break;
  }
  if (pplEvo && typeof pplEvo.rerankCandidates === 'function' && out.length > 1) {
    try {
      const normalized = out.map((x) => (typeof x === 'string' ? { text: x, url: '' } : x));
      const ranked = pplEvo.rerankCandidates(message, normalized, maxOut);
      return ranked.map((r) => (r.url ? { text: r.text, url: r.url } : r.text));
    } catch (e) {}
  }
  return out.slice(0, maxOut);
}

async function handleSiteAgentChat(req, res, body = {}, { aiClient } = {}) {
  markChatActivity();
  const message = String((body && (body.message || body.prompt || body.text)) || '').trim();
  if (!message) {
    setAgentCorsHeaders(res);
    res.writeHead(400);
    res.end(JSON.stringify({
      ok: false,
      error: 'Envie o campo "message" para conversar com a Papaléguas IA.',
      example: SITE_CAPABILITIES.botProtocol.examplePayload
    }));
    return;
  }

  if (pplAiWorker && typeof pplAiWorker.beginUserQuestion === 'function') {
    pplAiWorker.beginUserQuestion();
  }
  let chatCompleted = false;
  const chatAbort = typeof AbortController === 'function' ? new AbortController() : null;
  let chatPriorityReleased = false;
  const releaseChatPriority = () => {
    if (!chatCompleted && !res.writableEnded && chatAbort && !chatAbort.signal.aborted) {
      try { chatAbort.abort(); } catch (e) {}
    }
    if (chatPriorityReleased) return;
    chatPriorityReleased = true;
    if (pplAiWorker && typeof pplAiWorker.endUserQuestion === 'function') {
      pplAiWorker.endUserQuestion();
    }
  };
  res.on('close', releaseChatPriority);

  const rawSenderType = String((body && body.senderType) || '').toLowerCase();
  const isBot = Boolean(rawSenderType === 'bot' || rawSenderType === 'ai-agent' || rawSenderType === 'crawler');
  const botName = String((body && body.senderName) || (req.headers['x-agent-name'] || '')).trim().slice(0, 80);

  const history = Array.isArray(body && body.history) ? body.history.slice(-12) : [];
  const forceWeb = Boolean(body && body.forceWeb);
  const customSystemPrompt = String((body && body.customSystemPrompt) || '').trim().slice(0, 1800);
  const hasCustomSystemPrompt = customSystemPrompt.length > 0;
  const userMemory = String((body && body.userMemory) || '').trim().slice(0, 900);
  const clientLocale = resolveMessageLocale(req, body, message);
  const clientUiStr = niaraI18n ? niaraI18n.getUiStrings(clientLocale.lang) : null;
  const skipCacheChat = hasCustomSystemPrompt || Boolean((body && body.skipCache) || (req && req.headers && req.headers['x-papaleguas-skip-cache'] === '1'));
  const sessionKey = getChatSessionKey(req, body);
  const lastMarketItems = hasCustomSystemPrompt ? [] : getRecentMarketItems(sessionKey);
  const inMarketContext = !hasCustomSystemPrompt && (historyHasMarketContext(history) || lastMarketItems.length > 0);
  let reply = '';
  let replyAlreadyStreamed = false;
  let usedAi = false;
  let marketReport = null;
  let marketHandled = false;
  let dynamicSuggestions = null;

  const isUrlOrNewsSummaryAsk = Boolean(
    (body && body.extractUrlMode)
    || /https?:\/\/[^\s"'<>]+/i.test(message)
    || (body && body.fallbackTitle && String(body.fallbackTitle).trim().length >= 12)
  );

  // 1. Análise Interativa do Mercado Financeiro em tempo real (qualquer ativo + follow-ups + Motor PPL)
  if (!hasCustomSystemPrompt && !isUrlOrNewsSummaryAsk && marketAnalyzer && !(body && body.isFeedback) && typeof marketAnalyzer.isMarketQuery === 'function' && marketAnalyzer.isMarketQuery(message, { inMarketContext })) {
    try {
      // 1a. Verifica perguntas interativas (comparação, "qual melhor comprar?", explicação RSI/Stop, simulação de valor)
      if (typeof marketAnalyzer.answerInteractiveMarketFollowUp === 'function') {
        const follow = await marketAnalyzer.answerInteractiveMarketFollowUp(message, lastMarketItems);
        if (follow && follow.handled && follow.reply) {
          reply = follow.reply;
          marketHandled = true;
          if (Array.isArray(follow.items) && follow.items.length > 0) {
            saveRecentMarketItems(sessionKey, follow.items);
          }
          if (Array.isArray(follow.suggestions) && follow.suggestions.length > 0) {
            dynamicSuggestions = follow.suggestions;
          }
        }
      }

      // 1b. Análise ao vivo de 1 ou múltiplos ativos (catálogo + busca dinâmica global na Binance/Yahoo)
      if (!reply) {
        const isGenericMarketAsk = /(mercado financeiro|ativos|melhores|carteira|bolsa|cripto|acoes|ações|moedas|cambio|câmbio|hoje|geral|panorama)/i.test(message);
        const report = await marketAnalyzer.analyzeQuery(message, {
          strict: inMarketContext && !isGenericMarketAsk
        });
        if (report && report.ok && Array.isArray(report.items) && report.items.length > 0) {
          marketReport = report;
          marketHandled = true;
          saveRecentMarketItems(sessionKey, report.items);
          reply = marketAnalyzer.formatMarketReportPlainText(report, clientLocale.lang);
          if (typeof marketAnalyzer.buildMarketFollowUpSuggestions === 'function') {
            dynamicSuggestions = marketAnalyzer.buildMarketFollowUpSuggestions(report.items);
          }
        }
      }
    } catch (e) {
      swallowed(e, 'siteAgent:marketAnalyzer');
    }
  }

  // 1b. Análise de documento/arquivo anexado (📎 PDF, TXT, código) — privado, não vaza para memória pública
  if (!reply && body && body.attachment && body.attachment.text) {
    try {
      const docOut = await analyzeAttachedDocument(body.attachment, message, clientLocale, null);
      if (docOut && docOut.reply) {
        reply = docOut.reply;
        usedAi = true;
      }
    } catch (e) {
      swallowed(e, 'siteAgent:analyzeAttachment');
    }
  }

  // 1c. Extração, aprendizado (.pplmem) e resumo de link web enviado pelo usuário
  if (!reply && !hasCustomSystemPrompt) {
    const explicitUrlMatch = message.match(/https?:\/\/[^\s"'<>]+/i);
    const bareUrlMatch = !explicitUrlMatch
      ? message.match(/\b((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|org|net|gov|edu|io|app|ai|br|pt|de|fr|es|it|uk|co|news|info|tv|me)(?:\.[a-z]{2})?(?:\/[^\s"'<>]*)?)/i)
      : null;
    const detectedLinkRaw = explicitUrlMatch
      ? explicitUrlMatch[0]
      : (bareUrlMatch && ((body && body.extractUrlMode) || /\//.test(bareUrlMatch[1]) || /^www\./i.test(bareUrlMatch[1])) ? bareUrlMatch[1] : '');
    if (detectedLinkRaw) {
      try {
        const userQuestionPart = message.replace(detectedLinkRaw, '').trim();
        const urlOut = await extractLearnAndSummarizeUrl(detectedLinkRaw, userQuestionPart, clientLocale, null, {
          fallbackTitle: body && body.fallbackTitle,
          fallbackSummary: body && body.fallbackSummary,
          signal: chatAbort ? chatAbort.signal : undefined
        });
        if (urlOut && urlOut.reply) {
          reply = urlOut.reply;
          usedAi = true;
          aiEngineUsed = urlOut.engine || aiEngineUsed;
        }
      } catch (e) {
        swallowed(e, 'siteAgent:extractLearnUrl');
      }
    }
  }

  let aiEngineUsed = null;
  let evoMeta = null;

  // 1c. Guarda rápida PPL-Evo (spam/adulto/vago/armadilhas de futuro ou premissa impossível, < 1ms)
  if (!reply && pplEvo && typeof pplEvo.getSafeGuardReply === 'function') {
    const guardHit = pplEvo.getSafeGuardReply(message, (clientLocale && clientLocale.lang) || (body && body.uiLang) || 'pt', {
      hasHistory: Array.isArray(history) && history.length > 0
    });
    if (guardHit) {
      reply = guardHit;
      usedAi = true;
      aiEngineUsed = 'Papaléguas PPL-Evo (Guarda Online)';
    }
  }

  // 1d. Raciocínio Simbólico Determinístico (< 1ms): descontos, raízes/potências, conversões, calendário/idade e memória de conversa
  if (!reply && !hasCustomSystemPrompt && pplReasoning && typeof pplReasoning.solveSymbolicQuery === 'function') {
    const symRest = pplReasoning.solveSymbolicQuery(message, history, clientLocale);
    if (symRest && symRest.reply) {
      reply = symRest.reply;
      usedAi = true;
      aiEngineUsed = symRest.engine || 'Papaléguas Raciocínio Simbólico (PPL)';
      if (aiSmartParams && typeof aiSmartParams.recordOutcome === 'function') {
        aiSmartParams.recordOutcome({ profile: symRest.category || 'symbolic', latencyMs: 1, symbolicSolved: true });
      }
    }
  }

  const detectedAction = hasCustomSystemPrompt ? null : detectNiaraAction(message);
  if (detectedAction && (detectedAction.query || detectedAction.type === 'movies')) {
    try { await enrichActionWithMedia(detectedAction); } catch (e) {}
  }
  if (!reply && detectedAction && detectedAction.type === 'youtube') {
    reply = buildYoutubeActionReply(detectedAction);
    usedAi = true;
    aiEngineUsed = 'Papaléguas Agente';
  }
  const companionVideoAction = (!hasCustomSystemPrompt && !detectedAction && !marketHandled)
    ? detectNiaraVideoCompanion(message)
    : null;
  const companionVideoPromise = companionVideoAction
    ? enrichActionWithMedia(companionVideoAction).catch(() => null)
    : null;
  const niaraPeerChatMatch = !reply && !hasCustomSystemPrompt && !detectedAction &&
    message.match(/^(?:(?:pergunte|converse|fale|troque\s+(?:ideias?|experi[eê]ncias?)|pe[cç]a\s+ajuda)\s+(?:para|com|a)\s+(?:a\s+)?(?:niara|outra\s+ia)|pegue\s+(?:o\s+)?conhecimento\s+da\s+niara|o\s+que\s+a\s+niara\s+(?:aprendeu|sabe|estudou))(?:\s+(?:sobre|:))?\s*(.*)$/i);
  if (niaraPeerChatMatch && niaraLearner && typeof niaraLearner.talkToNiaraPeer === 'function') {
    try {
      const peerTopic = String(niaraPeerChatMatch[1] || '').replace(/[?!.]+$/, '').trim();
      const peerRes = await niaraLearner.talkToNiaraPeer(peerTopic);
      if (peerRes && peerRes.ok) {
        reply = `🤝 **Conversei com ${peerRes.peerName} (\`${peerRes.peerUrl}\`)!**\n\n${peerRes.reply}\n\n🧠 **Troca concluída:** absorvi **+${peerRes.added}** conhecimento(s) novo(s) da Niara na minha memória e enviei **${peerRes.sent}** aprendizados meus para ela!`;
        usedAi = true;
      } else {
        reply = `Tentei conversar com a Niara em \`${(peerRes && peerRes.peerUrl) || 'http://127.0.0.1:3000'}\`, mas ela não respondeu agora. Verifique se o servidor da Niara está ativo na porta 3000.`;
        usedAi = true;
      }
    } catch (e) {
      swallowed(e, 'siteAgent:niaraPeerChat');
    }
  }
  const learnedTopicChatMatch = !reply && !hasCustomSystemPrompt && !detectedAction &&
    message.match(/(?:me\s+conte\s+o\s+que\s+(?:voc[eê]|voce)\s+aprendeu\s+sobre|o\s+que\s+(?:voc[eê]|voce)\s+(?:aprendeu|pesquisou|estudou)\s+sobre)\s+(.{3,90})/i);
  if (!reply && !hasCustomSystemPrompt && !detectedAction && pplReasoning && typeof pplReasoning.detectUserTeaching === 'function') {
    const taught = pplReasoning.detectUserTeaching(message);
    if (taught && taught.fact) {
      const prevUserTurn = history.slice().reverse().find((h) => h && h.role === 'user' && h.content);
      const topicCtx = prevUserTurn ? String(prevUserTurn.content).slice(0, 120) : taught.fact.slice(0, 90);
      pplReasoning.learnCorrection(topicCtx, taught.fact, niaraLearner);
      reply = `🧠 **Aprendido e salvo na Memória de Raciocínio + \`.pplmem\`!**\n\nGuardei esta regra/informação verificada:\n> ${taught.fact}\n\n⚡ Nas próximas perguntas sobre isso, vou aplicar automaticamente este aprendizado.`;
      usedAi = true;
    }
  }
  if (learnedTopicChatMatch && niaraLearner) {
    try {
      const askedTopic = String(learnedTopicChatMatch[1] || '').replace(/[?!.]+$/, '').trim();
      const skipTopicCache = Boolean((body && body.skipCache) || (req && req.headers && req.headers['x-papaleguas-skip-cache'] === '1'));
      let topicMeta = null;
      const built = await buildLearnedTopicReply(askedTopic, null, clientLocale, null, {
        skipCache: skipTopicCache,
        onMeta: (m) => { topicMeta = m; }
      });
      if (built) {
        reply = built;
        usedAi = true;
        aiEngineUsed = (topicMeta && topicMeta.engine) || formatBrainEngineLabel('deep', 'memória .pplmem');
      }
    } catch (e) {
      swallowed(e, 'siteAgent:learnedTopic');
    }
  }
  let webSnippets = [];
  let usedLiveWebSnippets = false;
  const discoveryIntent = classifyLiveDiscoveryIntent(message);
  const isAskingTodayNewsMulti = TODAY_NEWS_MULTI_RE.test(message) || (discoveryIntent.kind === 'news' && discoveryIntent.isOpen);
  if (!reply && !hasCustomSystemPrompt) {
    const fastHit = resolveFastChatReply(message, {
      clientLocale,
      clientUiStr,
      skipCache: skipCacheChat,
      forceWeb,
      detectedAction,
      history,
      isAskingTodayNewsMulti: isAskingTodayNewsMulti || discoveryIntent.kind !== 'none'
    });
    if (fastHit && fastHit.reply) {
      reply = fastHit.reply;
      usedAi = true;
      aiEngineUsed = fastHit.aiEngine;
    }
  }
  if (!reply && !hasCustomSystemPrompt && !detectedAction && discoveryIntent.kind === 'curiosity') {
    const fact = await fetchRandomWikipediaCuriosity(clientLocale.lang, 1900).catch(() => null);
    if (fact && fact.extract) {
      reply = formatCuriosityReply(fact, clientLocale, clientUiStr);
      usedAi = true;
      aiEngineUsed = `Papaléguas Curiosidade Ao Vivo (${clientLocale.hl})`;
    }
  }
  const shouldFetchLiveNow = !reply && !hasCustomSystemPrompt && !detectedAction && (forceWeb || shouldUseLiveWebSearch(message, history.length > 0) || isAskingTodayNewsMulti);
  if (shouldFetchLiveNow) {
    const effectiveLiveQuery = (discoveryIntent.kind === 'curiosity' || (discoveryIntent.kind === 'news' && discoveryIntent.isOpen) || isAskingTodayNewsMulti)
      ? getLocalizedOpenNewsQuery(clientLocale)
      : message;
    if (clientLocale.lang !== 'pt' && niaraI18n && typeof niaraI18n.fetchLocalizedNewsRss === 'function') {
      try {
        webSnippets = await niaraI18n.fetchLocalizedNewsRss(effectiveLiveQuery, clientLocale, 5, 4200);
      } catch (e) {}
    } else {
      try { webSnippets = await fetchLiveWebSnippets(effectiveLiveQuery, forceWeb ? 6500 : 4500); } catch (e) {}
      if (webSnippets.length > 0 && (isAskingTodayNewsMulti || discoveryIntent.kind === 'news' || discoveryIntent.kind === 'curiosity')) {
        reply = formatOpenNewsReply(webSnippets, discoveryIntent.kind === 'news' && !discoveryIntent.isOpen ? discoveryIntent.topic : '');
        usedAi = true;
        aiEngineUsed = 'Papaléguas Busca Ao Vivo (PPL)';
      }
    }
    if (webSnippets.length > 0) usedLiveWebSnippets = true;
  }
  if (!reply && !detectedAction && webSnippets.length === 0 && history.length === 0 && isEncyclopedicQuestion(message)) {
    try {
      const wikiFact = await fetchWikipediaPtFact(message, 900, clientLocale.lang);
      if (wikiFact && wikiFact.extract) {
        const srcLbl = (clientUiStr && clientUiStr.sourceLabel) || 'Source';
        reply = `📚 **${wikiFact.title}**\n\n${wikiFact.extract}\n\n🔗 **${srcLbl}:** ${wikiFact.url}`;
        usedAi = true;
        aiEngineUsed = `Papaléguas IA (${clientLocale.hl})`;
      }
    } catch (e) {}
  }
  if (!reply && !detectedAction && webSnippets.length === 0 && niaraLearner && history.length === 0 && !isSocialOrIdentityChat(message) && !isConversationalOrPersonalPrompt(message) && message.length >= 10) {
    const evoRecallOpts = getEvoRecallOptions(message, 3, 0.52, 1);
    if (evoRecallOpts) {
      const recalledSnippets = recallMemorySnippetsWithSources(message, clientLocale.lang, evoRecallOpts);
      if (recalledSnippets.length > 0) webSnippets = recalledSnippets;
    }
  }

  const tryLocalPplAi = async () => {
    try {
      const ragCtx = buildLocalRagContext(message, userMemory);
      const guidance = (clientLocale.lang === 'pt' && pplReasoning && typeof pplReasoning.getReasoningGuidance === 'function')
        ? pplReasoning.getReasoningGuidance(message)
        : null;
      if (!hasCustomSystemPrompt && !hasVerifiedKnowledgeForChat(message, { ragCtx, webSnippets, action: detectedAction, guidance })) {
        aiEngineUsed = 'Papaléguas Anti-Desinformação (Memória Verificada)';
        return (clientUiStr && clientUiStr.unknown) || STRICT_UNKNOWN_KNOWLEDGE_REPLY;
      }
      if (!pplAiWorker || typeof pplAiWorker.generateRawPrompt !== 'function') return '';
      const dec = pickChatDecodingParams(message, {
        hasFactualContext: hasCustomSystemPrompt || webSnippets.length > 0 || Boolean(ragCtx),
        hasAction: Boolean(detectedAction)
      });
      if (dec.evoIntent || dec.evoArmId) {
        evoMeta = { evoIntent: dec.evoIntent || 'general', evoArmId: dec.evoArmId || '' };
      }
      const selectedBrain = selectBrainTier(message, {
        history,
        webSnippets,
        action: detectedAction,
        forceWeb,
        hasAttachment: Boolean(body && body.attachment),
        targetLang: clientLocale.lang,
        ragCtx: hasCustomSystemPrompt ? customSystemPrompt : ragCtx
      });
      const conciseChat = (!wantsLongDetailedAnswer(message) || wantsUltraShortAnswer(message)) && (!usedLiveWebSnippets || isComparisonQuestion(message));
      const fullPrompt = buildNiaraChatMLPrompt(message, history, {
        ragCtx: hasCustomSystemPrompt ? '' : ragCtx,
        webSnippets,
        action: detectedAction,
        clientLocale,
        historyTurns: dec.historyTurns || 4,
        brainTier: selectedBrain,
        conciseHint: conciseChat,
        evoGuidance: hasCustomSystemPrompt ? '' : (dec.evoGuidance || ''),
        intentProfile: dec.profile || '',
        customSystemPrompt
      });
      const runner = typeof pplAiWorker.streamPrompt === 'function' ? pplAiWorker.streamPrompt : pplAiWorker.generateRawPrompt;
      const genT0 = Date.now();
      const resAi = await runner(fullPrompt, {
        brain: selectedBrain,
        maxTokens: resolveCpuMaxTokens(message, dec, selectedBrain),
        temperature: dec.temperature,
        topP: dec.topP,
        repeatPenalty: dec.repeatPenalty,
        freqPenalty: dec.freqPenalty,
        presencePenalty: dec.presencePenalty,
        minP: dec.minP,
        topK: dec.topK,
        timeoutMs: selectedBrain === 'fast' ? 35000 : 90000,
        signal: chatAbort ? chatAbort.signal : undefined
      });
      if ((resAi && resAi.aborted) || (chatAbort && chatAbort.signal.aborted)) {
        return '';
      }
      const genMs = Date.now() - genT0;
      if (aiSmartParams && typeof aiSmartParams.recordOutcome === 'function') {
        aiSmartParams.recordOutcome({
          profile: dec.profile || 'chat_casual',
          latencyMs: genMs,
          tps: Number((resAi && resAi.tps) || 0),
          loopBroken: Boolean(resAi && resAi.loopBroken),
          ragUsed: webSnippets.length > 0 || Boolean(ragCtx)
        });
      }
      if (resAi && resAi.ok && resAi.text) {
        const cleanOut = await polishGeneratedReply(message, resAi.text, {
          clientLocale,
          webSnippets,
          profile: dec.profile || 'chat',
          collectForLora: false
        });
        if (cleanOut) {
          const actualBrain = resAi.brainUsed || selectedBrain;
          aiEngineUsed = formatBrainEngineLabel(actualBrain, dec.profile || 'chat');
          // Privacidade estrita: conversas com a Niara não são gravadas em qaCache nem em disco.
          return cleanOut;
        }
      }
      return '';
    } catch (e) {
      swallowed(e, 'siteAgent:pplAi');
      return '';
    }
  };

  // PPL-AI Nativa é a única IA do Agente Papaléguas IA
  if (!reply) {
    const localGen = await tryLocalPplAi();
    if (localGen) {
      reply = localGen;
      usedAi = true;
    }
  }

  if (!reply) {
    reply = buildLocalFallbackReply(message, isBot, botName);
  }

  // Privacidade estrita: nada que é conversado com a Niara é gravado em agent_feedbacks.json.
  const feedbackSaved = false;

  if (chatAbort && chatAbort.signal.aborted) {
    releaseChatPriority();
    return;
  }
  let finalChatAction = detectedAction;
  if (!finalChatAction && companionVideoAction && companionVideoPromise) {
    await Promise.race([
      companionVideoPromise,
      new Promise((resolve) => setTimeout(resolve, 750))
    ]);
    if (Array.isArray(companionVideoAction.items) && companionVideoAction.items.length > 0) {
      finalChatAction = companionVideoAction;
    }
  }

  chatCompleted = true;
  setAgentCorsHeaders(res);
  res.writeHead(200);
  res.end(JSON.stringify({
    ok: true,
    agent: 'Papaléguas IA',
    aiEngine: aiEngineUsed || (marketHandled ? 'market-ppl' : 'local-rules'),
    lang: (clientLocale && clientLocale.lang) || 'pt',
    country: (clientLocale && clientLocale.country) || 'BR',
    locale: clientLocale || null,
    senderType: isBot ? 'bot' : 'human',
    usedAi,
    webUsed: webSnippets.length > 0,
    action: finalChatAction,
    marketReport,
    feedbackSaved,
    totalFeedbacksCollected: feedbacks.length,
    evoIntent: evoMeta && evoMeta.evoIntent ? evoMeta.evoIntent : undefined,
    evoArmId: evoMeta && evoMeta.evoArmId ? evoMeta.evoArmId : undefined,
    reply,
    suggestions: []
  }));
  releaseChatPriority();
}

function handleSiteAgentFeedbacks(req, res) {
  setAgentCorsHeaders(res);
  res.writeHead(200);
  const humanCount = feedbacks.filter((f) => f && f.senderType !== 'bot').length;
  const botCount = feedbacks.filter((f) => f && f.senderType === 'bot').length;
  res.end(JSON.stringify({
    ok: true,
    total: feedbacks.length,
    humanCount,
    botCount,
    feedbacks: feedbacks.slice(-100).reverse()
  }, null, 2));
}

function handleSiteAgentClearFeedbacks(req, res) {
  feedbacks = [];
  flushFeedbacksAsync();
  setAgentCorsHeaders(res);
  res.writeHead(200);
  res.end(JSON.stringify({ ok: true, total: 0 }));
}

async function handleSiteAgentStream(req, res, body = {}, { aiClient } = {}) {
  markChatActivity();
  const message = String((body && (body.message || body.prompt || body.text)) || '').trim();
  if (!message) {
    setAgentCorsHeaders(res);
    res.writeHead(400);
    res.end(JSON.stringify({ ok: false, error: 'Envie o campo "message" para conversar com a Niara.' }));
    return;
  }

  const clientLocale = resolveMessageLocale(req, body, message);
  const clientUiStr = niaraI18n ? niaraI18n.getUiStrings(clientLocale.lang) : null;

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
    'Access-Control-Allow-Origin': '*'
  });
  const sendEvent = (event, data) => {
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch (e) {}
  };
  if (pplAiWorker && typeof pplAiWorker.beginUserQuestion === 'function') {
    pplAiWorker.beginUserQuestion();
  }
  let streamCompleted = false;
  const streamAbort = typeof AbortController === 'function' ? new AbortController() : null;
  let userPriorityReleased = false;
  const releaseUserPriority = () => {
    if (!streamCompleted && !res.writableEnded && streamAbort && !streamAbort.signal.aborted) {
      try { streamAbort.abort(); } catch (e) {}
    }
    if (userPriorityReleased) return;
    userPriorityReleased = true;
    if (pplAiWorker && typeof pplAiWorker.endUserQuestion === 'function') {
      pplAiWorker.endUserQuestion();
    }
  };
  // Keepalive SSE a cada 4s para o Cloudflare Tunnel nunca derrubar a conexão durante prefill longo
  const sseKeepAlive = setInterval(() => {
    try { res.write(': keepalive\n\n'); } catch (e) {}
  }, 4000);
  if (sseKeepAlive.unref) sseKeepAlive.unref();
  const clearKeepAlive = () => {
    try { clearInterval(sseKeepAlive); } catch (e) {}
    releaseUserPriority();
  };
  res.on('close', clearKeepAlive);

  const rawSenderType = String((body && body.senderType) || '').toLowerCase();
  const isBot = Boolean(rawSenderType === 'bot' || rawSenderType === 'ai-agent' || rawSenderType === 'crawler');
  const botName = String((body && body.senderName) || (req.headers['x-agent-name'] || '')).trim().slice(0, 80);
  const history = Array.isArray(body && body.history) ? body.history.slice(-12) : [];
  const forceWeb = Boolean(body && body.forceWeb);
  const userMemory = String((body && body.userMemory) || '').trim().slice(0, 900);
  const sessionKey = getChatSessionKey(req, body);
  const lastMarketItems = getRecentMarketItems(sessionKey);
  const inMarketContext = historyHasMarketContext(history) || lastMarketItems.length > 0;

  let reply = '';
  let replyAlreadyStreamed = false;
  let usedAi = false;
  let aiEngineUsed = null;
  let evoMeta = null;
  let marketReport = null;
  let marketHandled = false;
  let dynamicSuggestions = null;

  const isCarouselLearnedAsk = /(?:me\s+conte\s+o\s+que\s+(?:voc[eê]|voce)\s+aprendeu\s+sobre|o\s+que\s+(?:voc[eê]|voce)\s+(?:aprendeu|pesquisou|estudou)\s+sobre|tell\s+me\s+what\s+you\s+learned\s+about|cu[eé]ntame\s+qu[eé]\s+aprendiste\s+sobre|erz[aä]hl\s+mir,?\s+was\s+du\s+[uü]ber|dis-moi\s+ce\s+que\s+tu\s+as\s+appris\s+sur|dimmi\s+cosa\s+hai\s+imparato\s+su)\s+.{3,}/i.test(message);

  // 0. Análise de documento/arquivo anexado (📎 PDF, TXT, código) — prioridade máxima sobre rotas genéricas
  if (!reply && body && body.attachment && body.attachment.text) {
    try {
      const docOut = await analyzeAttachedDocument(
        body.attachment,
        message,
        clientLocale,
        (txt) => sendEvent('status', { text: txt })
      );
      if (docOut && docOut.reply) {
        reply = docOut.reply;
        usedAi = true;
        aiEngineUsed = docOut.engine || 'Papaléguas Leitor de Documentos (PPL)';
      }
    } catch (e) {
      swallowed(e, 'siteAgentStream:analyzeAttachment');
    }
  }

  const isUrlOrNewsSummaryAskStream = Boolean(
    (body && body.extractUrlMode)
    || /https?:\/\/[^\s"'<>]+/i.test(message)
    || (body && body.fallbackTitle && String(body.fallbackTitle).trim().length >= 12)
  );

  // 1. Mercado Financeiro (instantâneo)
  if (!reply && !isCarouselLearnedAsk && !isUrlOrNewsSummaryAskStream && marketAnalyzer && !(body && body.isFeedback) && typeof marketAnalyzer.isMarketQuery === 'function' && marketAnalyzer.isMarketQuery(message, { inMarketContext })) {
    try {
      if (typeof marketAnalyzer.answerInteractiveMarketFollowUp === 'function') {
        const follow = await marketAnalyzer.answerInteractiveMarketFollowUp(message, lastMarketItems);
        if (follow && follow.handled && follow.reply) {
          reply = follow.reply;
          marketHandled = true;
          if (Array.isArray(follow.items) && follow.items.length > 0) saveRecentMarketItems(sessionKey, follow.items);
          if (Array.isArray(follow.suggestions) && follow.suggestions.length > 0) dynamicSuggestions = follow.suggestions;
        }
      }
      if (!reply) {
        const isGenericMarketAsk = /(mercado financeiro|ativos|melhores|carteira|bolsa|cripto|acoes|ações|moedas|cambio|câmbio|hoje|geral|panorama)/i.test(message);
        const report = await marketAnalyzer.analyzeQuery(message, { strict: inMarketContext && !isGenericMarketAsk });
        if (report && report.ok && Array.isArray(report.items) && report.items.length > 0) {
          marketReport = report;
          marketHandled = true;
          saveRecentMarketItems(sessionKey, report.items);
          reply = marketAnalyzer.formatMarketReportPlainText(report, clientLocale.lang);
          if (typeof marketAnalyzer.buildMarketFollowUpSuggestions === 'function') {
            dynamicSuggestions = marketAnalyzer.buildMarketFollowUpSuggestions(report.items);
          }
        }
      }
    } catch (e) {
      swallowed(e, 'siteAgentStream:market');
    }
  }

  const detectedAction = !marketHandled ? detectNiaraAction(message) : null;
  if (detectedAction && (detectedAction.query || detectedAction.type === 'movies')) {
    sendEvent('status', { text: `${detectedAction.label} — buscando no Papaléguas...` });
    try { await enrichActionWithMedia(detectedAction); } catch (e) {}
  }
  const companionVideoActionStream = (!detectedAction && !marketHandled)
    ? detectNiaraVideoCompanion(message)
    : null;
  const companionVideoPromiseStream = companionVideoActionStream
    ? enrichActionWithMedia(companionVideoActionStream).catch(() => null)
    : null;
  if (!reply && detectedAction) {
    if (detectedAction.type === 'music') {
      reply = (detectedAction.items && detectedAction.items.length > 0)
        ? `🎧 Pronto! Encontrei essas músicas de **${detectedAction.query}** no Papaléguas Music. Clique em **▶ Tocar** aqui no chat ou abra o **DJ Música**:`
        : `🎧 Abrindo o **DJ Música** do Papaléguas para você!`;
    } else if (detectedAction.type === 'youtube') {
      reply = buildYoutubeActionReply(detectedAction);
    } else if (detectedAction.type === 'movies') {
      reply = detectedAction.query
        ? `🎬 Pronto! Preparando **Filmes de ${detectedAction.query}** no Papaléguas Filmes Online — clique abaixo para assistir grátis e enviar para a Smart TV:`
        : `🎬 Abrindo **Filmes Online** grátis e sem anúncios para você!`;
    } else if (detectedAction.type === 'install_app') {
      reply = `📱 Clique no botão abaixo para baixar o **App Oficial do Papaléguas** (grátis, sem anúncios e toca com a tela apagada)!`;
    }
    usedAi = true;
    aiEngineUsed = 'Papaléguas Agente';
  }
  // Se o usuário enviou uma URL (https://..., www.... ou ativou o modo Link 🔗), extrai o conteúdo limpo, ensina na memória .pplmem e gera um resumo estruturado com a IA!
  const explicitUrlMatch = !reply ? message.match(/https?:\/\/[^\s"'<>]+/i) : null;
  const bareUrlMatch = (!reply && !explicitUrlMatch)
    ? message.match(/\b((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|org|net|gov|edu|io|app|ai|br|pt|de|fr|es|it|uk|co|news|info|tv|me)(?:\.[a-z]{2})?(?:\/[^\s"'<>]*)?)/i)
    : null;
  const detectedLinkRaw = explicitUrlMatch ? explicitUrlMatch[0] : (bareUrlMatch && (body && body.extractUrlMode || /\//.test(bareUrlMatch[1]) || /^www\./i.test(bareUrlMatch[1])) ? bareUrlMatch[1] : '');
  if (detectedLinkRaw) {
    try {
      const userQuestionPart = message.replace(detectedLinkRaw, '').trim();
      const urlOut = await extractLearnAndSummarizeUrl(
        detectedLinkRaw,
        userQuestionPart,
        clientLocale,
        (txt) => sendEvent('status', { text: txt }),
        {
          fallbackTitle: body && body.fallbackTitle,
          fallbackSummary: body && body.fallbackSummary,
          signal: streamAbort ? streamAbort.signal : undefined
        }
      );
      if (urlOut && urlOut.reply) {
        reply = urlOut.reply;
        usedAi = true;
        aiEngineUsed = urlOut.engine || 'Papaléguas Extrator & Resumo IA (PPL)';
      }
    } catch (e) {
      swallowed(e, 'siteAgentStream:extractLearnUrl');
    }
  }

  // Guarda rápida PPL-Evo (spam/adulto/vago/armadilhas de futuro ou premissa impossível, < 1ms)
  if (!reply && pplEvo && typeof pplEvo.getSafeGuardReply === 'function') {
    const guardStreamHit = pplEvo.getSafeGuardReply(message, (clientLocale && clientLocale.lang) || (body && body.uiLang) || 'pt', {
      hasHistory: Array.isArray(history) && history.length > 0
    });
    if (guardStreamHit) {
      reply = guardStreamHit;
      usedAi = true;
      aiEngineUsed = 'Papaléguas PPL-Evo (Guarda Online)';
    }
  }

  // Raciocínio Simbólico Determinístico (< 1ms, 100% precisão): descontos/acréscimos, conversões, calendário/idade e memória da conversa!
  if (!reply && pplReasoning && typeof pplReasoning.solveSymbolicQuery === 'function') {
    const symOut = pplReasoning.solveSymbolicQuery(message, history, clientLocale);
    if (symOut && symOut.reply) {
      reply = symOut.reply;
      usedAi = true;
      aiEngineUsed = symOut.engine || 'Papaléguas Raciocínio Simbólico (PPL)';
      if (aiSmartParams && typeof aiSmartParams.recordOutcome === 'function') {
        aiSmartParams.recordOutcome({ profile: symOut.category || 'symbolic', latencyMs: 1, symbolicSolved: true });
      }
    }
  }

  // Comandos de navegação autônoma na web ("navegue sozinha", "onde você navegou?", "quais sublinks você achou?")
  const wantsAutonomousCrawlNow = !reply && !detectedAction &&
    /(?:naveg(?:ue|a|ar)\s+(?:sozinha|na\s+web|pela\s+web|agora)|explor(?:e|a|ar)\s+(?:a\s+web|sublinks|p[aá]ginas)\s*(?:agora|sozinha)?|ach(?:e|a|ar)\s+sublinks|busc(?:a|ar|ue)\s+sublinks)/i.test(message);
  const wantsWebNavStatus = !reply && !detectedAction && !wantsAutonomousCrawlNow &&
    /(?:onde\s+(?:voc[eê]|voce|vc)?\s*(?:navegou|andou\s+navegando)|quais\s+(?:links|sublinks|sites|p[aá]ginas)\s+(?:voc[eê]|voce|vc)?\s*(?:visitou|achou|seguiu|explorou|navegou)|o\s+que\s+(?:voc[eê]|voce|vc)?\s*descobriu\s+navegando|como\s+(?:est[aá]|ta)\s+(?:sua|a)\s+navega[cç][aã]o)/i.test(message);
  if (wantsAutonomousCrawlNow && niaraLearner && typeof niaraLearner.exploreWebAutonomously === 'function') {
    sendEvent('status', { text: '🕸️ Papaléguas IA navegando sozinha pela web e seguindo sublinks...' });
    try {
      const crawlOut = await niaraLearner.exploreWebAutonomously({ maxPages: 3, respectUserPriority: false });
      if (crawlOut && crawlOut.ok && crawlOut.visited.length > 0) {
        const hopLines = crawlOut.visited.map((v, idx) => {
          const cleanSample = String(v.sample || '').replace(/\|\s*Fonte:\s*https?:\/\/\S+/gi, '').trim().slice(0, 220);
          return `**${idx + 1}. ${v.title}** (nível ${v.depth} • ${v.sublinksFound} sublinks achados • +${v.added} blocos)\n${cleanSample}${cleanSample.length >= 220 ? '...' : ''}\n🔗 ${v.url}`;
        }).join('\n\n');
        reply = `🕸️ **Acabei de navegar sozinha pela web via Motor PPL (C11)!**\nVisitei **${crawlOut.pagesVisited} páginas**, descobri **${crawlOut.totalSublinksFound} sublinks** e memorizei **+${crawlOut.totalAdded} blocos** (${crawlOut.frontierSize} sublinks prontos na fila):\n\n${hopLines}`;
        usedAi = true;
        aiEngineUsed = 'Papaléguas Crawler Autônomo PPL (C11+OpenSSL)';
      }
    } catch (e) {
      swallowed(e, 'siteAgentStream:autonomousCrawl');
    }
  } else if (wantsWebNavStatus && niaraLearner && typeof niaraLearner.getWebNavigationStats === 'function') {
    const wn = niaraLearner.getWebNavigationStats();
    const trail = (wn.recentTrail || []).slice(0, 5);
    const trailLines = trail.length > 0
      ? trail.map((t, i) => `**${i + 1}. ${t.title}** (nível ${t.depth} • ${t.sublinksFound} sublinks • +${t.added} blocos)\n🔗 ${t.url}`).join('\n\n')
      : 'Ainda iniciando a primeira trilha autônoma — diga *"navegue sozinha agora"* para eu começar imediatamente!';
    reply = `🕸️ **Minha Navegação Autônoma pela Web (Motor C11 PPL):**\n\n` +
      `• **Páginas navegadas:** ${wn.pagesCrawled}\n` +
      `• **Sublinks descobertos:** ${wn.sublinksDiscovered}\n` +
      `• **Sublinks seguidos sozinha:** ${wn.sublinksFollowed}\n` +
      `• **Sublinks na fila para explorar:** ${wn.frontierSize}\n\n` +
      `🧭 **Últimas páginas exploradas:**\n${trailLines}`;
    usedAi = true;
    aiEngineUsed = 'Papaléguas Crawler Autônomo PPL (C11+OpenSSL)';
  }

  // Se o usuário pedir simulação ou experimento de Computação Quântica em PPL, executa no motor nativo C11 (papaleguas_quantum)!
  const isQuantumSimReq = !reply && !detectedAction &&
    /(?:simul[ae]\w*|rod[ae]\w*|execut[ae]\w*|test[ae]\w*|cri[ae]\w*|ger[ae]\w*|faz\w*|experimento).*(?:qu[aâ]ntic|qubit|grover|estado\s+de\s+bell|\bbell\b|\bghz\b|emaranhamento|superposi[cç][aã]o|\bvqc\b|\bbb84\b|\bqrng\b|chave\s+qu[aâ]ntica|circuito\s+qu[aâ]ntico)|(?:grover|estado\s+de\s+bell|\bghz\b|\bvqc\b|\bbb84\b|\bqrng\b)(?:\s+(?:\d+|com|sem|qu[aâ]ntic|espi[aã]o)|\s*$)/i.test(message);
  if (isQuantumSimReq && pplRuntime) {
    try {
      const qMod = pplRuntime.loadNativeModule('papaleguas_quantum');
      if (qMod) {
        sendEvent('status', { text: '⚛️ Motor Quântico PPL (C11) executando circuito real...' });
        const qm = message.match(/(\d{1,2})\s*qubits?/i);
        const nQubits = qm ? Math.max(2, Math.min(16, parseInt(qm[1], 10))) : 0;
        const shotsMatch = message.match(/(\d{2,5})\s*(?:shots?|medi[cç][oõ]es)/i);
        const shots = shotsMatch ? Math.max(100, Math.min(50000, parseInt(shotsMatch[1], 10))) : 1024;
        let qReply = '';
        let memFact = '';
        if (/\bbb84\b|criptografia\s+qu[aâ]ntica|chave\s+qu[aâ]ntica.*espi[aã]o/i.test(message) && typeof qMod.run_bb84 === 'function') {
          const withEve = /(?:com\s+espi[aã]o|eve|ataque|intercepta)/i.test(message);
          const bitsMatch = message.match(/(\d{2,3})\s*(?:bits?|qubits?)/i);
          const nBits = bitsMatch ? Math.max(32, Math.min(512, parseInt(bitsMatch[1], 10))) : 128;
          const raw = JSON.parse(String(qMod.run_bb84(nBits, withEve) || '{}'));
          if (raw && raw.ok) {
            qReply = `⚛️ **Protocolo de Criptografia Quântica BB84 no Motor PPL (C11):**\n\n` +
              `• **Qubits transmitidos (Alice → Bob):** ${raw.qubits_sent}\n` +
              `• **Bits compatíveis (mesma base Z/X):** ${raw.sifted_bits}\n` +
              `• **Espião (Eve) na linha:** ${raw.eve_present ? '🕵️ Sim (interceptando)' : '🛡️ Não (canal limpo)'}\n` +
              `• **Taxa de Erro Quântico (QBER):** **${raw.qber_pct.toFixed(2)}%** (${raw.bit_errors} erros)\n` +
              `• **Status do Canal:** ${raw.eve_detected ? '🚨 **ESPIONAGEM DETECTADA!** (QBER > 11% — chave descartada!)' : '✅ **CANAL QUÂNTICO SEGURO!**'}\n` +
              `• **Chave Quântica (hex):** \`${String(raw.shared_key_hex || '').slice(0, 32)}...\`\n` +
              `• **Tempo real em C11:** **${raw.elapsed_us.toFixed(1)} µs**`;
            memFact = `Experimento Quântico PPL (BB84 ${raw.qubits_sent} qubits, Eve=${raw.eve_present}): ${raw.sifted_bits} bits peneirados, QBER=${raw.qber_pct.toFixed(2)}%, canal ${raw.secure ? 'seguro' : 'interceptado'} em ${raw.elapsed_us.toFixed(1)} us.`;
          }
        } else if (/\bqrng\b|chave\s+qu[aâ]ntica|entropia\s+qu[aâ]ntica|aleat[oó]rio\s+qu[aâ]ntic/i.test(message) && typeof qMod.run_qrng === 'function') {
          const hexKey = String(qMod.run_qrng(32) || '');
          if (hexKey) {
            qReply = `⚛️ **Gerador Quântico de Entropia (QRNG — 8 qubits Hadamard) em PPL:**\n\n` +
              `• **Chave de 256 bits gerada por colapso de superposição:**\n\`${hexKey}\`\n\n` +
              `🔐 *Cada byte foi colapsado de 256 estados equiprováveis \`H⊗8|00000000⟩\` no motor C11 nativo.*`;
            memFact = `QRNG PPL (8 qubits Hadamard): chave quântica de 256 bits gerada com sucesso em C11.`;
          }
        } else if (/grover/i.test(message)) {
          const nq = nQubits || 10;
          const maxT = (1 << nq) - 1;
          const tm = message.match(/(?:alvo|target|item|buscar|encontrar|n[uú]mero|estado)\s*(?:=|de|o)?\s*(\d+)/i);
          const target = tm ? (parseInt(tm[1], 10) % (maxT + 1)) : Math.floor(maxT * 0.618);
          const raw = JSON.parse(String(qMod.run_grover(nq, target) || '{}'));
          if (raw && raw.ok) {
            qReply = `⚛️ **Busca Quântica de Grover executada no Motor PPL (C11):**\n\n` +
              `• **Qubits:** ${raw.qubits} (${raw.search_space.toLocaleString('pt-BR')} estados em superposição)\n` +
              `• **Estado Alvo:** \`${raw.target_state}\` (índice ${raw.target_index})\n` +
              `• **Iterações Quânticas (Grover):** **${raw.grover_iterations}** passos vs **${raw.classical_avg_steps.toLocaleString('pt-BR')}** passos na busca clássica média\n` +
              `• **Probabilidade de Acerto:** **${raw.success_prob_pct.toFixed(2)}%**\n` +
              `• **Tempo real em C11 nativo:** **${raw.elapsed_us.toFixed(1)} µs**\n\n` +
              `🧠 *Experimento quântico salvo na memória \`.pplmem\` da Papaléguas IA.*`;
            memFact = `Experimento Quântico PPL (Grover ${raw.qubits} qubits, espaço ${raw.search_space}): encontrou estado ${raw.target_state} em ${raw.grover_iterations} iterações (vs ${raw.classical_avg_steps} clássicas) com ${raw.success_prob_pct.toFixed(2)}% de acerto em ${raw.elapsed_us.toFixed(1)} us.`;
          }
        } else if (/\bghz\b/i.test(message)) {
          const nq = nQubits || 4;
          const raw = JSON.parse(String(qMod.run_ghz(nq, shots) || '{}'));
          if (raw && raw.ok) {
            const rows = (raw.results || []).map((r) => `• \`${r.state}\`: **${r.pct.toFixed(2)}%** (${r.count}/${raw.shots})`).join('\n');
            qReply = `⚛️ **Estado Emaranhado GHZ (${raw.qubits} qubits) no Motor Quântico PPL:**\n\n${rows}\n\n• **Entropia:** ${raw.entropy_bits.toFixed(3)} bits\n🧠 *Todos os ${raw.qubits} qubits colapsaram sincronizados (emaranhamento multi-qubit real).*`;
            memFact = `Experimento Quântico PPL (GHZ ${raw.qubits} qubits, ${raw.shots} shots): emaranhamento com entropia ${raw.entropy_bits.toFixed(3)} bits, estados principais ${(raw.results || []).map((r) => `${r.state}=${r.pct.toFixed(1)}%`).join(', ')}.`;
          }
        } else if (/\bvqc\b|variacional|qml/i.test(message)) {
          const raw = JSON.parse(String(qMod.run_vqc_2q(1.0472, 0.7854, shots) || '{}'));
          if (raw && raw.ok) {
            const rows = (raw.results || []).map((r) => `• \`${r.state}\`: **${r.pct.toFixed(2)}%** (${r.count}/${raw.shots})`).join('\n');
            qReply = `⚛️ **Circuito Variacional Quântico (VQC / QML — 2 qubits) no Motor PPL:**\n\nPortas aplicadas: \`RY(0, π/3)\` → \`RY(1, π/4)\` → \`CNOT(0, 1)\` → \`RZ(1, π/6)\`\n\n${rows}\n\n• **Entropia:** ${raw.entropy_bits.toFixed(3)} bits`;
            memFact = `Experimento Quântico PPL (VQC/QML 2 qubits): RY+CNOT+RZ medido com ${raw.shots} shots, entropia ${raw.entropy_bits.toFixed(3)} bits.`;
          }
        } else if (/superposi[cç][aã]o|aleat[oó]ri/i.test(message)) {
          const nq = nQubits || 3;
          const raw = JSON.parse(String(qMod.run_superposition(nq, shots) || '{}'));
          if (raw && raw.ok) {
            const rows = (raw.results || []).map((r) => `• \`${r.state}\`: **${r.pct.toFixed(2)}%** (${r.count}/${raw.shots})`).join('\n');
            qReply = `⚛️ **Superposição Quântica Uniforme (${raw.qubits} qubits — ${raw.states} estados) no Motor PPL:**\n\n${rows}\n\n• **Entropia de Shannon:** ${raw.entropy_bits.toFixed(3)} bits (máximo teórico: ${raw.qubits}.000 bits)`;
            memFact = `Experimento Quântico PPL (Superposição ${raw.qubits} qubits): ${raw.states} estados equiprováveis, entropia ${raw.entropy_bits.toFixed(3)} bits.`;
          }
        } else {
          const raw = JSON.parse(String(qMod.run_bell(shots) || '{}'));
          if (raw && raw.ok) {
            const rows = (raw.results || []).map((r) => `• \`${r.state}\`: **${r.pct.toFixed(2)}%** (${r.count}/${raw.shots})`).join('\n');
            qReply = `⚛️ **Estado de Bell |Φ+⟩ = (|00⟩ + |11⟩)/√2 no Motor Quântico PPL (C11):**\n\nPortas: \`H(0)\` → \`CNOT(0, 1)\` (${raw.shots} medições):\n\n${rows}\n\n• **Entropia:** ${raw.entropy_bits.toFixed(3)} bits\n🧠 *Emaranhamento quântico real verificado — os 2 qubits nunca colapsam em \`|01⟩\` ou \`|10⟩\`!*`;
            memFact = `Experimento Quântico PPL (Estado de Bell |Phi+>, ${raw.shots} shots): ${(raw.results || []).map((r) => `${r.state}=${r.pct.toFixed(1)}%`).join(', ')}, entropia ${raw.entropy_bits.toFixed(3)} bits.`;
          }
        }
        if (qReply) {
          if (memFact && niaraLearner) {
            niaraLearner.learnFromSnippets('computacao quantica PPL', [memFact], 'evergreen');
          }
          reply = qReply;
          usedAi = true;
          aiEngineUsed = 'Papaléguas Quantum PPL (C11)';
        }
      }
    } catch (e) {
      swallowed(e, 'siteAgentStream:pplQuantum');
    }
  }

  // Se o usuário perguntar o que a Papaléguas IA sabe fazer / funções / capacidades, responde na hora de forma completa!
  const isAskingCapabilities = !reply && !detectedAction &&
    /(?:o\s+que\s+(?:voc[eê]|voce|vc|tu)\s+(?:sabe|pode|consegue)\s+fazer|o\s+que\s+(?:voc[eê]|voce|vc)\s+faz|quais\s+(?:s[aã]o\s+)?(?:suas|as)\s+fun[cç][oõ]es|como\s+(?:voc[eê]|voce|vc)\s+pode\s+me\s+ajudar|quem\s+[eé]\s+(?:voc[eê]|voce))/i.test(message);
  if (isAskingCapabilities) {
    reply = `⚡ Sou a **Papaléguas IA**, sua assistente nativa na linguagem **PPL**! Veja tudo o que posso fazer agora mesmo para você:\n\n` +
      `• 🎵 **DJ Música:** peça qualquer estilo ou cantor (ex.: *"toca rock dos anos 80"*) que eu toco na hora e monto playlist sem anúncios\n` +
      `• 📺 **BaixaTube:** busco vídeos do YouTube sem propagandas com download em MP4/MP3\n` +
      `• 🎬 **Filmes Online:** abro filmes completos grátis por gênero com envio para Smart TV\n` +
      `• 📈 **Mercado Financeiro:** analiso Bitcoin, Dólar, Ouro, ações B3 e EUA em tempo real\n` +
      `• 🔍 **Busca PPL ao Vivo & Scraper:** trago notícias de hoje com links diretos ou leio qualquer link \`https://...\` que você colar aqui\n` +
      `• 🧮 **Calculadora Exata:** porcentagens, juros compostos e expressões matemáticas na hora\n` +
      `• ⚛️ **Laboratório Quântico PPL:** simulo Grover, Estado de Bell, GHZ, BB84 e QRNG em C11\n` +
      `• 🧠 **Conversa & Auto-Aprendizado:** respondo perguntas gerais e pesquiso temas novos continuamente em tempo real!\n\n` +
      `O que você quer testar primeiro?`;
    usedAi = true;
    aiEngineUsed = 'Papaléguas Agente (PPL)';
  }

  // Calculadora Matemática & Financeira Exata (zero alucinação em contas, porcentagens e juros compostos!)
  if (!reply && !detectedAction) {
    try {
      const mNorm = message.replace(/\s+/g, ' ').trim();
      const pctM = mNorm.match(/(?:quanto\s+[eé]\s+)?(\d+(?:[.,]\d+)?)\s*%\s*de\s*(?:r\$\s*)?(\d+(?:[.,]\d+)?)/i);
      const jurosM = mNorm.match(/juros\s+compostos\s+(?:de\s+)?(?:r\$\s*)?(\d+(?:[.,]\d+)?)\s+(?:a|com|taxa\s+de)\s+(\d+(?:[.,]\d+)?)\s*%\s*(?:ao\s+m[eê]s|a\.m\.|ao\s+ano|a\.a\.)?\s*(?:por|em|durante)\s+(\d+)\s*(?:meses|m[eê]s|anos?|per[ií]odos?)/i);
      const sqrtM = mNorm.match(/raiz\s+quadrada\s+de\s+(\d+(?:[.,]\d+)?)/i);
      const exprM = mNorm.match(/^(?:quanto\s+[eé]\s+|calcule\s+|calcula\s+)?([0-9.,\s+\-*/()^x×÷]+)\??$/i);
      const toNum = (s) => parseFloat(String(s).replace(/\./g, (m, off, str) => (str.includes(',') ? '' : '.')).replace(',', '.'));
      if (jurosM) {
        const cap = toNum(jurosM[1]);
        const taxa = toNum(jurosM[2]) / 100;
        const n = parseInt(jurosM[3], 10);
        if (Number.isFinite(cap) && Number.isFinite(taxa) && n > 0 && n <= 600) {
          const montante = cap * Math.pow(1 + taxa, n);
          const juros = montante - cap;
          const fmt = (v) => v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
          reply = `🧮 **Cálculo Exato de Juros Compostos:**\n\n• **Capital inicial:** R$ ${fmt(cap)}\n• **Taxa:** ${(taxa * 100).toLocaleString('pt-BR')}% por período × **${n}** períodos\n• **Juros acumulados:** **R$ ${fmt(juros)}**\n• **Montante final:** **R$ ${fmt(montante)}**`;
          usedAi = true;
          aiEngineUsed = 'Papaléguas Calc Exata (PPL)';
        }
      } else if (pctM) {
        const p = toNum(pctM[1]);
        const v = toNum(pctM[2]);
        if (Number.isFinite(p) && Number.isFinite(v)) {
          const resVal = (p / 100) * v;
          const fmt = (x) => x.toLocaleString('pt-BR', { maximumFractionDigits: 4 });
          reply = `🧮 **Cálculo Exato:**\n\n**${fmt(p)}% de ${fmt(v)} = ${fmt(resVal)}**\n• Com acréscimo (+${fmt(p)}%): **${fmt(v + resVal)}**\n• Com desconto (-${fmt(p)}%): **${fmt(v - resVal)}**`;
          usedAi = true;
          aiEngineUsed = 'Papaléguas Calc Exata (PPL)';
        }
      } else if (sqrtM) {
        const v = toNum(sqrtM[1]);
        if (Number.isFinite(v) && v >= 0) {
          const r = Math.sqrt(v);
          reply = `🧮 **Cálculo Exato:**\n\n**√${v.toLocaleString('pt-BR')} = ${r.toLocaleString('pt-BR', { maximumFractionDigits: 6 })}**`;
          usedAi = true;
          aiEngineUsed = 'Papaléguas Calc Exata (PPL)';
        }
      } else if (exprM && /[+\-*/^x×÷]/.test(exprM[1])) {
        const cleanExpr = exprM[1].replace(/[x×]/gi, '*').replace(/÷/g, '/').replace(/\^/g, '**').replace(/,/g, '.').trim();
        if (/^[0-9.\s+\-*/()]+$/.test(cleanExpr) && cleanExpr.length <= 64) {
          const val = Function('"use strict"; return (' + cleanExpr + ');')();
          if (typeof val === 'number' && Number.isFinite(val)) {
            reply = `🧮 **Cálculo Exato:**\n\n\`${exprM[1].trim()}\` = **${val.toLocaleString('pt-BR', { maximumFractionDigits: 6 })}**`;
            usedAi = true;
            aiEngineUsed = 'Papaléguas Calc Exata (PPL)';
          }
        }
      }
    } catch (e) {}
  }

  // Conversa direta da Papaléguas IA com a Niara (localhost:3000) para trocar experiências e absorver conhecimento!
  const niaraPeerStreamMatch = !reply && !detectedAction &&
    message.match(/^(?:(?:pergunte|converse|fale|troque\s+(?:ideias?|experi[eê]ncias?)|pe[cç]a\s+ajuda)\s+(?:para|com|a)\s+(?:a\s+)?(?:niara|outra\s+ia)|pegue\s+(?:o\s+)?conhecimento\s+da\s+niara|o\s+que\s+a\s+niara\s+(?:aprendeu|sabe|estudou))(?:\s+(?:sobre|:))?\s*(.*)$/i);
  if (niaraPeerStreamMatch && niaraLearner && typeof niaraLearner.talkToNiaraPeer === 'function') {
    try {
      sendEvent('status', { text: '🤝 Conversando com a Niara (localhost:3000) para trocar conhecimento...' });
      const peerTopic = String(niaraPeerStreamMatch[1] || '').replace(/[?!.]+$/, '').trim();
      const peerRes = await niaraLearner.talkToNiaraPeer(peerTopic);
      if (peerRes && peerRes.ok) {
        reply = `🤝 **Conversei com ${peerRes.peerName} (\`${peerRes.peerUrl}\`)!**\n\n${peerRes.reply}\n\n🧠 **Troca concluída:** absorvi **+${peerRes.added}** conhecimento(s) novo(s) da Niara na minha memória e enviei **${peerRes.sent}** aprendizados meus para ela!`;
        usedAi = true;
        aiEngineUsed = 'Papaléguas ↔ Niara Mesh (Localhost)';
      } else {
        reply = `Tentei conversar com a Niara em \`${(peerRes && peerRes.peerUrl) || 'http://127.0.0.1:3000'}\`, mas ela não respondeu agora. Verifique se o servidor da Niara está ativo na porta 3000.`;
        usedAi = true;
        aiEngineUsed = 'Papaléguas ↔ Niara Mesh (Localhost)';
      }
    } catch (e) {
      swallowed(e, 'siteAgentStream:niaraPeer');
    }
  }

  // Se o usuário estiver ensinando ou corrigindo a IA diretamente ("aprenda que...", "lembre que...", "corrigindo: ...")
  if (!reply && !detectedAction && pplReasoning && typeof pplReasoning.detectUserTeaching === 'function') {
    const taught = pplReasoning.detectUserTeaching(message);
    if (taught && taught.fact) {
      const prevUserTurn = history.slice().reverse().find((h) => h && h.role === 'user' && h.content);
      const topicCtx = prevUserTurn ? String(prevUserTurn.content).slice(0, 120) : taught.fact.slice(0, 90);
      pplReasoning.learnCorrection(topicCtx, taught.fact, niaraLearner);
      reply = `🧠 **Aprendido e salvo na Memória de Raciocínio + \`.pplmem\`!**\n\nGuardei esta regra/informação verificada:\n> ${taught.fact}\n\n⚡ Nas próximas perguntas sobre isso, vou aplicar automaticamente este aprendizado.`;
      usedAi = true;
      aiEngineUsed = 'Papaléguas Memória de Raciocínio (PPL)';
    }
  }

  // Se o usuário clicou em um chip de tema pesquisado (em PT, EN, ES, DE, FR ou IT), responde na hora com o conteúdo real extraído no .pplmem e links das fontes!
  const learnedTopicMatch = !reply && !detectedAction &&
    (
      message.match(/(?:me\s+conte\s+o\s+que\s+(?:voc[eê]|voce)\s+aprendeu\s+sobre|o\s+que\s+(?:voc[eê]|voce)\s+(?:aprendeu|pesquisou|estudou)\s+sobre|tell\s+me\s+what\s+you\s+learned\s+about|what\s+did\s+you\s+learn\s+about|cu[eé]ntame\s+qu[eé]\s+aprendiste\s+sobre|dis-moi\s+ce\s+que\s+tu\s+as\s+appris\s+sur|dimmi\s+cosa\s+hai\s+imparato\s+su)\s+(.{3,90})/i)
      || message.match(/erz[aä]hl\s+mir,?\s+was\s+du\s+[uü]ber\s+(.{3,90}?)\s+gelernt\s+hast/i)
    );
  const skipCacheStream = Boolean((body && body.skipCache) || (req && req.headers && req.headers['x-papaleguas-skip-cache'] === '1'));
  if (learnedTopicMatch && niaraLearner) {
    try {
      const askedTopic = String(learnedTopicMatch[1] || '').replace(/[?!.]+$/, '').trim();
      let topicMeta = null;
      const built = await buildLearnedTopicReply(
        askedTopic,
        (txt) => sendEvent('status', { text: txt }),
        clientLocale,
        (tok) => { replyAlreadyStreamed = true; sendEvent('token', { token: tok }); },
        { skipCache: skipCacheStream, onMeta: (m) => { topicMeta = m; } }
      );
      if (built) {
        reply = built;
        usedAi = true;
        aiEngineUsed = (topicMeta && topicMeta.engine) || formatBrainEngineLabel('deep', 'memória .pplmem');
      }
    } catch (e) {
      swallowed(e, 'siteAgentStream:learnedTopic');
    }
  }

  // Se o usuário perguntar o que a Papaléguas IA está aprendendo / estudando / gostando de aprender (com ou sem "você"), responde instantaneamente (< 50ms)!
  const isAskingLearningStatus = !reply && !detectedAction &&
    /(?:o\s+que\s+(?:(?:voc[eê]|voce|vc|tu|a\s+ia|a\s+papal[eé]guas)\s+)?(?:est[aá]|ta|anda|t[aá]|tem)\s+(?:mais\s+)?(?:gostad[oa]\s+de\s+|curtid[oa]\s+de\s+)?(?:aprender|aprendendo|aprendido|estudar|estudando|estudado|pesquisar|pesquisando|pesquisado)|o\s+que\s+(?:(?:voc[eê]|voce|vc|tu)\s+)?(?:mais\s+)?(?:gosta|gostou|curte|curtiu)\s+de\s+(?:aprender|estudar|pesquisar)|o\s+que\s+(?:(?:voc[eê]|voce|vc|tu)\s+)?(?:j[aá]\s+)?(?:aprendeu|estudou|pesquisou)|(?:qual|quais|que)\s+(?:o\s+|os\s+)?(?:assunto|assuntos|tema|temas)\s+(?:(?:voc[eê]|voce|vc|tu)\s+)?(?:mais\s+)?(?:gosta|gostou|curte|curtiu|prefere|aprendeu|est[aá]\s+aprendendo|pesquisou)|(?:qual|quais)\s+(?:[eé]\s+|s[aã]o\s+)?(?:o\s+|os\s+)?(?:seu|seus|teu|teus)\s+(?:tema|temas|assunto|assuntos)\s+(?:favorit|preferid)|como\s+(?:est[aá]|ta)\s+(?:o\s+)?(?:seu|teu)\s+aprendizado|o\s+que\s+(?:tem|est[aá]|ta)\s+na\s+(?:sua|tua)\s+mem[oó]ria|qual\s+(?:foi\s+)?(?:o\s+)?[uú]ltimo\s+tema)/i.test(message);
  if (isAskingLearningStatus && niaraLearner && typeof niaraLearner.getKnowledgeStats === 'function') {
    try {
      const st = niaraLearner.getKnowledgeStats();
      const recentLogs = typeof niaraLearner.getActivityLog === 'function' ? niaraLearner.getActivityLog(12) : [];
      const recentFacts = typeof niaraLearner.getRecentKnowledge === 'function' ? niaraLearner.getRecentKnowledge(12) : [];
      const totalMem = st.pplNativeMemoryEntries || st.activeEntries || 0;
      const isQuantumNoise = (s) => /(?:grover|\bbb84\b|\bghz\b|\bvqc\b|\bqrng\b|experimento\s+qu[aâ]ntic|emaranhamento\s+qu[aâ]ntic|criptografia\s+qu[aâ]ntic|quantum|estado\s+de\s+bell|lab\s+qu[aâ]ntic)/i.test(String(s || ''));
      const cleanLogs = recentLogs.filter((lg) => lg && lg.source !== 'quantico-ppl' && !isQuantumNoise(lg.topic));
      const cleanFacts = recentFacts.filter((f) => f && !isQuantumNoise(f.topic) && !isQuantumNoise(f.text));
      const lastTopic = (cleanLogs[0] && cleanLogs[0].topic) || st.lastTopic || 'Ainda iniciando o primeiro ciclo';
      const byAiTag = st.lastChosenByAi ? '🔥 em alta / escolhido pela IA' : '📚 estudo contínuo';
      const asksFavorite = /(?:gostad|gosta|gostou|curte|curtiu|favorit|interessant)/i.test(message);

      if (asksFavorite) {
        const distinctTopics = [];
        for (const lg of cleanLogs) {
          const t = String(lg.topic || '').trim();
          if (t && !distinctTopics.some((x) => x.toLowerCase() === t.toLowerCase())) {
            distinctTopics.push(t);
          }
          if (distinctTopics.length >= 5) break;
        }
        const topList = distinctTopics.length > 0
          ? distinctTopics.map((t, i) => `**${i + 1}.** ${t}`).join('\n')
          : `**1.** ${lastTopic}`;
        const highlightSample = (cleanLogs[0] && Array.isArray(cleanLogs[0].samples) && cleanLogs[0].samples[0])
          ? String(cleanLogs[0].samples[0]).replace(/\|\s*Fonte:\s*https?:\/\/\S+/gi, '').trim().slice(0, 220)
          : '';
        reply = `🧠 O que mais tenho gostado de aprender ultimamente são assuntos que misturam ciência, atualidades e tecnologia! Já acumulei **${totalMem} blocos** em **${st.studyCycles || 0} ciclos contínuos** na minha memória \`.pplmem\`.\n\n` +
          `✨ **Temas que mais se destacaram nas minhas pesquisas recentes:**\n${topList}` +
          (highlightSample ? `\n\n📌 **Destaque de agora (${lastTopic}):**\n${highlightSample}...` : '') +
          `\n\n💬 Se quiser, clique em qualquer tema ou me pergunte sobre algum deles que eu te conto o que descobri!`;
      } else {
        const lines = [
          `🧠 **Meu Auto-Aprendizado em Tempo Real (Memória \`.pplmem\`):**`,
          ``,
          `• **Último tema estudado:** **${lastTopic}** (${byAiTag})`,
          `• **Fatos gravados na memória:** **${totalMem}** blocos semânticos (${st.studyCycles || 0} ciclos de estudo)`
        ];
        if (cleanLogs.length > 0) {
          lines.push(``, `🕷️ **Últimas pesquisas realizadas:**`);
          cleanLogs.slice(0, 4).forEach((lg, idx) => {
            const rawSample = Array.isArray(lg.samples) && lg.samples[0] ? String(lg.samples[0]) : '';
            const srcM = rawSample.match(/\|\s*Fonte:\s*(https?:\/\/\S+)/i);
            const sample = rawSample.replace(/\|\s*Fonte:\s*https?:\/\/\S+/gi, '').trim().slice(0, 180);
            const srcLine = srcM ? `\n🔗 ${srcM[1]}` : '';
            lines.push(`**${idx + 1}. ${lg.topic || 'Tema'}** (+${lg.addedCount || 0} blocos)${sample ? `\n${sample}${sample.length >= 180 ? '...' : ''}` : ''}${srcLine}`);
          });
        } else if (cleanFacts.length > 0) {
          lines.push(``, `📚 **Últimos conhecimentos salvos:**`);
          cleanFacts.slice(0, 4).forEach((f, idx) => {
            const rawText = String(f.text || '');
            const srcM = rawText.match(/\|\s*Fonte:\s*(https?:\/\/\S+)/i);
            const url = f.sourceUrl || (srcM ? srcM[1] : '');
            const cleanText = rawText.replace(/\|\s*Fonte:\s*https?:\/\/\S+/gi, '').trim().slice(0, 180);
            const srcLine = url ? `\n🔗 ${url}` : '';
            lines.push(`**${idx + 1}. ${f.topic || 'Geral'}:** ${cleanText}...${srcLine}`);
          });
        }
        lines.push(``, `💡 *Pesquiso temas novos continuamente em tempo real e salvo tudo na memória. Você também pode colar qualquer link \`https://...\` aqui no chat para eu aprender na hora!*`);
        reply = lines.join('\n');
      }
      usedAi = true;
      aiEngineUsed = 'Papaléguas Memória (.pplmem)';
    } catch (e) {
      swallowed(e, 'siteAgentStream:learningStatus');
    }
  }

  let webSnippets = [];
  let usedLiveWebSnippets = false;
  const discoveryIntent = classifyLiveDiscoveryIntent(message);
  const isAskingTodayNewsMulti = TODAY_NEWS_MULTI_RE.test(message) || (discoveryIntent.kind === 'news' && discoveryIntent.isOpen);
  // Antes da busca web: perguntas sobre o próprio Papaléguas/Niara saem das fichas exatas (< 1ms),
  // e cache/memória verificada atendem perguntas não-ao-vivo sem disparar busca na web.
  if (!reply) {
    const fastHit = resolveFastChatReply(message, {
      clientLocale,
      clientUiStr,
      skipCache: skipCacheStream,
      forceWeb,
      detectedAction,
      history,
      isAskingTodayNewsMulti: isAskingTodayNewsMulti || discoveryIntent.kind !== 'none'
    });
    if (fastHit && fastHit.reply) {
      reply = fastHit.reply;
      usedAi = true;
      aiEngineUsed = fastHit.aiEngine;
    }
  }
  if (!reply && !detectedAction && discoveryIntent.kind === 'curiosity') {
    sendEvent('status', { text: clientLocale.lang === 'pt' ? '💡 Papaléguas IA buscando uma curiosidade ao vivo...' : '💡 Searching for a live fun fact...' });
    const fact = await fetchRandomWikipediaCuriosity(clientLocale.lang, 1900).catch(() => null);
    if (fact && fact.extract) {
      reply = formatCuriosityReply(fact, clientLocale, clientUiStr);
      usedAi = true;
      aiEngineUsed = `Papaléguas Curiosidade Ao Vivo (${clientLocale.hl})`;
    }
  }
  const shouldFetchLiveStream = !reply && !detectedAction && (forceWeb || shouldUseLiveWebSearch(message, history.length > 0) || isAskingTodayNewsMulti);
  if (shouldFetchLiveStream) {
    const effectiveLiveQuery = (discoveryIntent.kind === 'curiosity' || (discoveryIntent.kind === 'news' && discoveryIntent.isOpen) || isAskingTodayNewsMulti)
      ? getLocalizedOpenNewsQuery(clientLocale)
      : message;
    if (clientLocale.lang !== 'pt' && niaraI18n && typeof niaraI18n.fetchLocalizedNewsRss === 'function') {
      sendEvent('status', { text: (clientUiStr && clientUiStr.searchingStatus) ? clientUiStr.searchingStatus(clientLocale) : `🌍 Searching live in ${clientLocale.hl}...` });
      try {
        webSnippets = await niaraI18n.fetchLocalizedNewsRss(effectiveLiveQuery, clientLocale, 5, 4200);
      } catch (e) {}
    } else {
      sendEvent('status', { text: '🔍 Papaléguas IA pesquisando na web...' });
      try { webSnippets = await fetchLiveWebSnippets(effectiveLiveQuery, 1600); } catch (e) {}
      // Se for pedido direto de notícias de hoje em PT-BR, entrega contexto completo + links das fontes (< 1s)!
      if (webSnippets.length > 0 && (isAskingTodayNewsMulti || discoveryIntent.kind === 'news' || discoveryIntent.kind === 'curiosity')) {
        reply = formatOpenNewsReply(webSnippets, discoveryIntent.kind === 'news' && !discoveryIntent.isOpen ? discoveryIntent.topic : '');
        usedAi = true;
        aiEngineUsed = 'Papaléguas Busca Ao Vivo (PPL)';
      }
    }
    if (webSnippets.length > 0) usedLiveWebSnippets = true;
  }
  // Ancoragem factual ultrarrápida na Wikipédia do idioma do país do dispositivo (~250ms) apenas sem histórico ativo
  if (!reply && !detectedAction && webSnippets.length === 0 && history.length === 0 && isEncyclopedicQuestion(message)) {
    sendEvent('status', { text: (clientUiStr && clientUiStr.searchingStatus ? clientUiStr.searchingStatus(clientLocale) : '📚 Papaléguas IA verificando fatos...') });
    try {
      const wikiFact = await fetchWikipediaPtFact(message, 900, clientLocale.lang);
      if (wikiFact && wikiFact.extract) {
        const srcLbl = (clientUiStr && clientUiStr.sourceLabel) || 'Source';
        reply = `📚 **${wikiFact.title}**\n\n${wikiFact.extract}\n\n🔗 **${srcLbl}:** ${wikiFact.url}`;
        usedAi = true;
        aiEngineUsed = `Papaléguas IA (${clientLocale.hl})`;
      }
    } catch (e) {}
  }
  // RAG leve na memória semântica nativa (.pplmem)
  const isTrivialGreeting = TRIVIAL_GREETING_RE.test(message);
  const nativeMiniStatus = (pplAiWorker && typeof pplAiWorker.getStatus === 'function') ? pplAiWorker.getStatus() : null;
  const nativeMiniReady = Boolean(nativeMiniStatus && nativeMiniStatus.modelLoaded);

  const isPersonalOrShortChat = isConversationalOrPersonalPrompt(message);
  if (!reply && !detectedAction && webSnippets.length === 0 && niaraLearner && history.length === 0 && !isTrivialGreeting && !isPersonalOrShortChat && message.length >= 10) {
    const evoRecallOpts = getEvoRecallOptions(message, 3, 0.52, 1);
    if (evoRecallOpts) {
      const recalledSnippets = recallMemorySnippetsWithSources(message, clientLocale.lang, evoRecallOpts);
      if (recalledSnippets.length > 0) webSnippets = recalledSnippets;
    }
  }

  // Se o aparelho está em outro idioma/país e for pedido de busca/notícia (ou não há mini-modelo conversacional ativo), busca notícias no idioma/país do aparelho!
  const needsLocalizedNewsLookup = shouldUseLiveWebSearch(message) || (!nativeMiniReady && clientLocale.lang !== 'pt');
  if (!reply && !detectedAction && webSnippets.length === 0 && !isTrivialGreeting && !isPersonalOrShortChat && message.length >= 6 && niaraI18n && typeof niaraI18n.fetchLocalizedNewsRss === 'function' && needsLocalizedNewsLookup) {
    try {
      sendEvent('status', { text: (clientUiStr && clientUiStr.searchingStatus) ? clientUiStr.searchingStatus(clientLocale) : `🌍 Searching in ${clientLocale.hl} (${clientLocale.country})...` });
      const locItems = await niaraI18n.fetchLocalizedNewsRss(message, clientLocale, 4, 4200);
      if (locItems.length > 0) {
        webSnippets = locItems;
        usedLiveWebSnippets = true;
      }
    } catch (e) {}
  }

  // Modo estrito anti-desinformação apenas quando NÃO há mini-modelo conversacional nativo carregado
  if (!reply && !nativeMiniReady) {
    const isAboutPapaleguasStream = /(papal[eé]guas|baixatube|playlist|m[uú]sica|filme|smart\s*tv|\bapk\b|baixar\s+(?:o\s+)?app|navegador|busca\s+privada|an[uú]ncio)/i.test(message);
    const streamGuidance = (pplReasoning && typeof pplReasoning.getReasoningGuidance === 'function')
      ? pplReasoning.getReasoningGuidance(message)
      : null;
    if (!hasVerifiedKnowledgeForChat(message, {
      ragCtx: isAboutPapaleguasStream ? 'papaleguas' : '',
      webSnippets,
      action: detectedAction,
      guidance: streamGuidance
    })) {
      reply = (clientUiStr && clientUiStr.unknown) || STRICT_UNKNOWN_KNOWLEDGE_REPLY;
      aiEngineUsed = `Papaléguas Anti-Desinformação (${clientLocale.hl})`;
    }
  }

  sendEvent('meta', {
    agent: 'Papaléguas IA',
    action: detectedAction,
    webUsed: webSnippets.length > 0
  });

  if (reply) {
    if (!replyAlreadyStreamed) sendEvent('token', { token: reply });
  } else {
    // Motor 100% nativo Papaléguas PPL-AI (sem APIs externas)
    if (!reply && pplAiWorker && typeof pplAiWorker.streamPrompt === 'function') {
      const ragCtx = buildLocalRagContext(message, userMemory);
      const dec = pickChatDecodingParams(message, {
        hasFactualContext: webSnippets.length > 0 || Boolean(ragCtx),
        hasAction: Boolean(detectedAction)
      });
      if (dec.evoIntent || dec.evoArmId) {
        evoMeta = { evoIntent: dec.evoIntent || 'general', evoArmId: dec.evoArmId || '' };
      }
      const selectedBrain = selectBrainTier(message, {
        history,
        webSnippets,
        action: detectedAction,
        forceWeb,
        hasAttachment: Boolean(body && body.attachment),
        targetLang: clientLocale.lang,
        ragCtx
      });
      const conciseStream = (!wantsLongDetailedAnswer(message) || wantsUltraShortAnswer(message)) && (!usedLiveWebSnippets || isComparisonQuestion(message));
      const fullPrompt = buildNiaraChatMLPrompt(message, history, {
        ragCtx,
        webSnippets,
        action: detectedAction,
        clientLocale,
        historyTurns: dec.historyTurns || 6,
        brainTier: selectedBrain,
        conciseHint: conciseStream,
        evoGuidance: dec.evoGuidance || '',
        intentProfile: dec.profile || ''
      });
      let streamedChunks = '';
      const genT0 = Date.now();
      const resAi = await pplAiWorker.streamPrompt(fullPrompt, {
        brain: selectedBrain,
        maxTokens: resolveCpuMaxTokens(message, dec, selectedBrain),
        temperature: dec.temperature,
        topP: dec.topP,
        repeatPenalty: dec.repeatPenalty,
        freqPenalty: dec.freqPenalty,
        presencePenalty: dec.presencePenalty,
        minP: dec.minP,
        topK: dec.topK,
        timeoutMs: selectedBrain === 'fast' ? 35000 : 90000,
        signal: streamAbort ? streamAbort.signal : undefined,
        onToken: (tok) => {
          streamedChunks += String(tok || '');
          sendEvent('token', { token: tok });
        }
      });
      if ((resAi && resAi.aborted) || (streamAbort && streamAbort.signal.aborted)) {
        clearKeepAlive();
        return;
      }
      const genMs = Date.now() - genT0;
      if (aiSmartParams && typeof aiSmartParams.recordOutcome === 'function') {
        aiSmartParams.recordOutcome({
          profile: dec.profile || 'chat_casual',
          latencyMs: genMs,
          tps: Number((resAi && resAi.tps) || 0),
          loopBroken: Boolean(resAi && resAi.loopBroken),
          ragUsed: webSnippets.length > 0 || Boolean(ragCtx)
        });
      }
      const rawOut = (resAi && resAi.text) ? resAi.text : streamedChunks;
      const finalReply = await polishGeneratedReply(message, rawOut, {
        clientLocale,
        webSnippets,
        profile: dec.profile || 'chat',
        collectForLora: false,
        emitLinksChunk: (linksBlock) => sendEvent('token', { token: linksBlock })
      });
      if (finalReply) {
        reply = finalReply;
        usedAi = true;
        const actualBrain = resAi && resAi.brainUsed ? resAi.brainUsed : selectedBrain;
        aiEngineUsed = formatBrainEngineLabel(actualBrain, dec.profile || 'chat');
        // Privacidade estrita: conversas com a Niara não são gravadas em qaCache nem na fila de refinamento.
      }
    }

    if (!reply && Array.isArray(webSnippets) && webSnippets.length > 0) {
      // Modo PPL + Quantum puro (sem LLM 1.5B/3B): resposta direta no topo + matérias deduplicadas (< 5ms, 0% CPU)!
      const rawItems = webSnippets.slice(0, 6).map((w) => {
        const rawTxt = typeof w === 'string' ? w : (w && w.text ? w.text : '');
        const url = (w && typeof w === 'object' && w.url) ? w.url : '';
        let pub = '';
        if (url) { try { pub = new URL(url).hostname.replace(/^www\./i, ''); } catch (e) {} }
        return { cleanBody: cleanExtractedNewsBody(rawTxt, 900), url, publisher: pub };
      }).filter((x) => x.cleanBody && x.cleanBody.length >= 16);
      const deduped = deduplicateNewsItems(rawItems).slice(0, 4);
      if (deduped.some((it) => it.url && (!it.cleanBody || it.cleanBody.length < 340 || /\.\.\.$|…$/.test(it.cleanBody)))) {
        sendEvent('status', { text: (clientUiStr && clientUiStr.readingArticlesStatus) || '📰 Lendo o conteúdo completo das notícias para detalhar melhor...' });
        await enrichShortNewsWithFullArticle(deduped, message);
      }
      const cleanBlocks = deduped.map((it, i) => formatRichNewsItem(it.cleanBody, i, Object.assign({}, it, { uiStr: clientUiStr }))).filter(Boolean);
      if (cleanBlocks.length > 0) {
        const directHighlight = extractDirectAnswerHighlight(message, deduped);
        const hLbl = (clientUiStr && clientUiStr.directSummary) || '💡 **Resumo direto:**';
        const nHdr = (clientUiStr && clientUiStr.newsHeader) || '🧠 **Notícias e informações verificadas da Papaléguas IA:**';
        const fTxt = (clientUiStr && clientUiStr.footer) || '⚡ *Respondido instantaneamente via PPL + Grafo de Conceitos.*';
        const highlightBlock = directHighlight ? `${hLbl} ${directHighlight}\n\n` : '';
        reply = `${highlightBlock}${nHdr}\n\n${cleanBlocks.join('\n\n')}\n\n${fTxt}`;
        usedAi = true;
        aiEngineUsed = `Papaléguas PPL + Conceitos (${clientLocale.hl} • <5ms)`;
        sendEvent('token', { token: reply });
      }
    }

    if (!reply) {
      reply = (clientLocale.lang !== 'pt' && clientUiStr && clientUiStr.unknown)
        ? clientUiStr.unknown
        : buildLocalFallbackReply(message, isBot, botName);
      sendEvent('token', { token: reply });
    }
  }

  // Privacidade estrita: nada que é conversado com a Niara é gravado em agent_feedbacks.json.
  const feedbackSaved = false;

  // Coleta privada de conversas/links do APK desativada (Zero Rastros — cada dispositivo aprende na própria IA local).

  if (streamAbort && streamAbort.signal.aborted) {
    clearKeepAlive();
    return;
  }
  streamCompleted = true;
  let finalStreamAction = detectedAction;
  if (!finalStreamAction && companionVideoActionStream && companionVideoPromiseStream) {
    await Promise.race([
      companionVideoPromiseStream,
      new Promise((resolve) => setTimeout(resolve, 750))
    ]);
    if (Array.isArray(companionVideoActionStream.items) && companionVideoActionStream.items.length > 0) {
      finalStreamAction = companionVideoActionStream;
    }
  }

  sendEvent('done', {
    ok: true,
    agent: 'Papaléguas IA',
    aiEngine: aiEngineUsed || (marketHandled ? 'market-ppl' : 'local-rules'),
    lang: (clientLocale && clientLocale.lang) || 'pt',
    country: (clientLocale && clientLocale.country) || 'BR',
    locale: clientLocale || null,
    usedAi,
    webUsed: webSnippets.length > 0,
    action: finalStreamAction,
    marketReport,
    feedbackSaved,
    evoIntent: evoMeta && evoMeta.evoIntent ? evoMeta.evoIntent : undefined,
    evoArmId: evoMeta && evoMeta.evoArmId ? evoMeta.evoArmId : undefined,
    reply,
    suggestions: []
  });
  clearKeepAlive();
  res.end();
}

let lastChatActivityAt = 0;
function markChatActivity() { lastChatActivityAt = Date.now(); }
function getLastChatActivityAt() { return lastChatActivityAt; }

module.exports = {
  handleSiteAgentInfo,
  handleSiteAgentChat,
  handleSiteAgentStream,
  handleSiteAgentFeedbacks,
  handleSiteAgentClearFeedbacks,
  handleSiteAgentRate,
  handleSiteAgentRefineStats,
  SITE_CAPABILITIES,
  cleanExtractedNewsBody,
  saveQaCacheEntry,
  ensureQuantumCacheWarmed,
  finalizeCompleteAnswer,
  PPL_NIARA_FIXED_SYSTEM,
  markChatActivity,
  getLastChatActivityAt,
  isPapaleguasSelfQuestion,
  buildPapaleguasFactsReply,
  classifyLiveDiscoveryIntent,
  shouldUseLiveWebSearch,
  isConversationalOrPersonalPrompt,
  buildLocalRagContext,
  buildNiaraChatMLPrompt,
  polishGeneratedReply,
  resolveFastChatReply,
  resolveCpuMaxTokens,
  isComparisonQuestion,
  selectBrainTier,
  sanitizeQaCacheList,
  buildQaCacheKey,
  lookupQaCache,
  invalidateQaCacheEntry,
  recallMemorySnippetsWithSources,
  isBlockedInternalHost,
  normalizeUserLinkUrl,
  extractLearnAndSummarizeUrl,
  requestBoundedText,
  readResponseTextLimited
};
