// =========================================================================
// PAPALÉGUAS - MÓDULO MODULAR DE ROTAS: MÚSICA & DJ PAPALÉGUAS
// =========================================================================
// Responsável pelas rotas da Central de Música, DJ de IA, Playlists
// e recomendações musicais personalizadas por cliente e país.

const os = require('os');
const zlib = require('zlib');
const { swallowed } = require('../logger');
const { createLruCache } = require('../lru-cache');
let pplRuntime = null;
try { pplRuntime = require('../../papaleguas-lang/runtime'); } catch (e) {}
let niaraI18n = null;
try { niaraI18n = require('../../niara/core/niara-i18n'); } catch (e) {}

const REC_FRESH_TTL_MS = 5 * 60 * 1000;
const REC_STALE_TTL_MS = 30 * 60 * 1000;
const recFastCache = createLruCache({ maxEntries: 120, ttlMs: REC_STALE_TTL_MS });
const recRefreshing = new Set();

function recordPlayedTracks(clientSession, tracks) {
  if (!clientSession || !clientSession.playedTrackTitles || !Array.isArray(tracks)) return;
  for (const tr of tracks) {
    if (tr && tr.title) clientSession.playedTrackTitles.add(String(tr.title).trim().toLowerCase());
  }
  while (clientSession.playedTrackTitles.size > 500) {
    const oldest = clientSession.playedTrackTitles.values().next().value;
    clientSession.playedTrackTitles.delete(oldest);
  }
}

function filterUnplayedResults(results, excludeSet) {
  if (!Array.isArray(results) || !excludeSet || excludeSet.size === 0) return results;
  return results.filter((tr) => {
    const title = tr && tr.title ? String(tr.title).trim().toLowerCase() : '';
    return !title || !excludeSet.has(title);
  });
}

function sendCompressedJson(req, res, data, maxAgeSec = 0) {
  const jsonBuf = Buffer.isBuffer(data) ? data : Buffer.from(JSON.stringify(data), 'utf8');
  const ae = String((req && req.headers && req.headers['accept-encoding']) || '').toLowerCase();
  const baseHeaders = {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Vary': 'Accept-Encoding'
  };
  if (maxAgeSec > 0) baseHeaders['Cache-Control'] = `public, max-age=${maxAgeSec}`;
  if (jsonBuf.length >= 1024 && ae.includes('br')) {
    try {
      const br = zlib.brotliCompressSync(jsonBuf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } });
      res.writeHead(200, Object.assign(baseHeaders, { 'Content-Encoding': 'br', 'Content-Length': br.length }));
      res.end(br);
      return;
    } catch (e) {}
  }
  if (jsonBuf.length >= 1024 && ae.includes('gzip')) {
    try {
      const gz = zlib.gzipSync(jsonBuf, { level: 6 });
      res.writeHead(200, Object.assign(baseHeaders, { 'Content-Encoding': 'gzip', 'Content-Length': gz.length }));
      res.end(gz);
      return;
    } catch (e) {}
  }
  res.writeHead(200, Object.assign(baseHeaders, { 'Content-Length': jsonBuf.length }));
  res.end(jsonBuf);
}

const COUNTRY_DEFAULT_PLAYLIST_QUERY = {
  BR: 'top playlists brasil',
  PT: 'top hits portugal',
  US: 'top hits usa billboard',
  GB: 'uk top 40 hits',
  CA: 'top hits canada',
  AU: 'top hits australia',
  ES: 'top exitos espana',
  MX: 'top exitos mexico',
  AR: 'top exitos argentina',
  CO: 'top exitos colombia',
  CL: 'top exitos chile',
  DE: 'top hits deutschland',
  AT: 'top hits osterreich',
  CH: 'top hits schweiz',
  FR: 'top hits france',
  IT: 'top hits italia',
  NL: 'top hits nederland',
  SE: 'top hits sweden',
  PL: 'top hits polska',
  JP: 'top j-pop japan hits',
  KR: 'top k-pop korea hits'
};

async function resolveMusicLocaleAsync(req, body, reqUrl, ctx) {
  const forcedLang = String((body && body.forceLang) || (reqUrl && reqUrl.searchParams.get('ui_lang')) || '').trim();
  const rawCountry = String((body && body.country) || (reqUrl && reqUrl.searchParams.get('country')) || '').trim().toUpperCase();
  let resolvedCountry = (rawCountry && /^[A-Z]{2}$/.test(rawCountry) && rawCountry !== 'AUTO' && rawCountry !== 'XX') ? rawCountry : '';

  if (!resolvedCountry) {
    const cfCountry = String((req && req.headers && (req.headers['cf-ipcountry'] || req.headers['x-country'])) || '').trim().toUpperCase();
    if (cfCountry && /^[A-Z]{2}$/.test(cfCountry) && cfCountry !== 'XX' && cfCountry !== 'T1') {
      resolvedCountry = cfCountry;
    } else if (ctx && typeof ctx.getClientCountryCode === 'function' && typeof ctx.extractRequestDeviceIp === 'function') {
      // Quando acessando via Tor (Cloudflare envia cf-ipcountry: T1) ou sem cf-ipcountry,
      // resolve o país real do IP do nó de saída Tor via Geo-IP!
      const ipParam = (body && body.deviceIp) || (req && req.headers && (req.headers['x-device-ip'] || req.headers['x-client-ip'])) || '';
      const deviceIp = ctx.extractRequestDeviceIp(req, ipParam);
      if (deviceIp && (typeof ctx.isPrivateIpAddress !== 'function' || !ctx.isPrivateIpAddress(deviceIp))) {
        resolvedCountry = await ctx.getClientCountryCode(req, deviceIp, false).catch(() => '');
      }
    }
  }

  let locale = { lang: 'pt', country: resolvedCountry || 'BR', hl: 'pt-BR', gl: resolvedCountry || 'BR' };
  if (niaraI18n && typeof niaraI18n.resolveClientLocale === 'function') {
    const mergedBody = Object.assign({}, body || {}, resolvedCountry ? { country: resolvedCountry } : {});
    locale = niaraI18n.resolveClientLocale(req, mergedBody, forcedLang);
  }
  if (resolvedCountry && (!locale.country || locale.country === 'BR') && resolvedCountry !== 'BR' && !forcedLang) {
    locale = Object.assign({}, locale, { country: resolvedCountry, gl: resolvedCountry });
  }
  return locale;
}

const deezerFastCache = createLruCache({ maxEntries: 350, ttlMs: 10 * 60 * 1000 });

const AUDIO_PREWARM_MAX_QUEUE = 12;
const audioPrewarmQueue = [];
const audioPrewarmQueuedKeys = new Set();
let audioPrewarmActiveWorkers = 0;
let audioPrewarmDeferTimer = null;

function drainAudioPrewarmQueue(ctx, maxWorkers = 1) {
  if (!ctx || typeof ctx.getFullAudioStream !== 'function' || audioPrewarmQueue.length === 0) return;
  const load1m = (os.loadavg && os.loadavg()[0]) || 0;
  const busyInteractive = typeof ctx.isInteractiveMediaBusy === 'function' && ctx.isInteractiveMediaBusy();
  if (busyInteractive || load1m > 2.8) {
    if (!audioPrewarmDeferTimer) {
      audioPrewarmDeferTimer = setTimeout(() => {
        audioPrewarmDeferTimer = null;
        drainAudioPrewarmQueue(ctx, maxWorkers);
      }, 1500);
      if (audioPrewarmDeferTimer.unref) audioPrewarmDeferTimer.unref();
    }
    return;
  }
  const effectiveCap = load1m > 2.0 ? 1 : Math.max(1, Math.min(2, Number(maxWorkers) || 1));
  while (audioPrewarmActiveWorkers < effectiveCap && audioPrewarmQueue.length > 0) {
    const item = audioPrewarmQueue.shift();
    if (!item) continue;
    audioPrewarmQueuedKeys.delete(item.key);
    if (typeof ctx.hasCachedAudioStream === 'function' && ctx.hasCachedAudioStream({ title: item.title, artist: item.artist })) {
      continue;
    }
    audioPrewarmActiveWorkers += 1;
    ctx.getFullAudioStream({ title: item.title, artist: item.artist, isPrewarm: true })
      .catch(() => null)
      .finally(() => {
        audioPrewarmActiveWorkers = Math.max(0, audioPrewarmActiveWorkers - 1);
        if (audioPrewarmQueue.length > 0) {
          const nextTimer = setTimeout(() => drainAudioPrewarmQueue(ctx, effectiveCap), 350);
          if (nextTimer.unref) nextTimer.unref();
        }
      });
  }
}

function getMusicEnginePpl() {
  try { return pplRuntime ? pplRuntime.loadNativeModule('music_engine') : null; } catch (e) { return null; }
}

function getHwProbePpl() {
  try { return pplRuntime ? pplRuntime.loadNativeModule('hw_probe') : null; } catch (e) { return null; }
}

/**
 * Manipulador principal do módulo de Música.
 * Retorna true se a requisição foi tratada, ou false caso pertença a outro módulo.
 */
async function handle(req, res, ctx) {
  const { reqUrl, pathname, body = {} } = ctx;

  // -----------------------------------------------------------------------
  // 1. RECOMENDAÇÕES MUSICAIS POR IA (/api/recommendations)
  // -----------------------------------------------------------------------
  if (pathname === '/api/recommendations') {
    const q = body.query || reqUrl.searchParams.get('q') || '';
    const cat = body.category || reqUrl.searchParams.get('cat') || 'all';
    const clientId = req.headers['x-client-id'] || reqUrl.searchParams.get('clientId') || body.clientId || 'client_default';
    const clientSession = ctx.getOrCreateClientSession(clientId);

    const clientExclude = clientSession && clientSession.playedTrackTitles ? Array.from(clientSession.playedTrackTitles) : [];
    const inputExclude = Array.isArray(body.excludeTitles) ? body.excludeTitles : [];
    const exclude = Array.from(new Set([...clientExclude, ...inputExclude]));

    const musicLocale = await resolveMusicLocaleAsync(req, body, reqUrl, ctx);
    const countryParam = musicLocale.country || 'BR';
    const canUseRecCache = !String(q || '').trim() && inputExclude.length === 0;
    const recKey = `rec:${countryParam}:${String(cat || 'all').toLowerCase()}`;
    if (canUseRecCache) {
      const cachedRec = recFastCache.get(recKey);
      if (cachedRec) {
        const ageMs = Date.now() - cachedRec.ts;
        if (ageMs < REC_STALE_TTL_MS) {
          if (ageMs >= REC_FRESH_TTL_MS && !recRefreshing.has(recKey)) {
            recRefreshing.add(recKey);
            Promise.resolve()
              .then(() => ctx.getAiMusicRecommendations(q, cat, [], countryParam, musicLocale))
              .then((fresh) => {
                if (fresh && fresh.success && Array.isArray(fresh.results) && fresh.results.length > 0) {
                  fresh.detectedCountry = countryParam;
                  fresh.locale = musicLocale;
                  recFastCache.set(recKey, { ts: Date.now(), data: fresh });
                }
              })
              .catch(() => {})
              .finally(() => { recRefreshing.delete(recKey); });
          }
          if (clientExclude.length > 0) {
            const clientExcludeSet = new Set(clientExclude);
            const filtered = filterUnplayedResults(cachedRec.data && cachedRec.data.results, clientExcludeSet);
            if (Array.isArray(filtered) && filtered.length >= 6) {
              const personalized = Object.assign({}, cachedRec.data, { results: filtered });
              recordPlayedTracks(clientSession, personalized.results);
              sendCompressedJson(req, res, personalized, 0);
              return true;
            }
          } else {
            recordPlayedTracks(clientSession, cachedRec.data && cachedRec.data.results);
            sendCompressedJson(req, res, cachedRec.data, 60);
            return true;
          }
        }
      }
    }
    const result = await ctx.getAiMusicRecommendations(q, cat, exclude, countryParam, musicLocale);
    if (result && typeof result === 'object') {
      result.detectedCountry = countryParam;
      result.locale = musicLocale;
    }
    if (canUseRecCache && exclude.length === 0 && result && result.success && Array.isArray(result.results) && result.results.length > 0) {
      recFastCache.set(recKey, { ts: Date.now(), data: result });
    }

    if (result && result.success) {
      recordPlayedTracks(clientSession, result.results);
    }

    sendCompressedJson(req, res, result, (canUseRecCache && exclude.length === 0) ? 60 : 0);
    return true;
  }

  // -----------------------------------------------------------------------
  // 2. CHAT COM O DJ PAPALÉGUAS (/api/dj-chat)
  // -----------------------------------------------------------------------
  if (pathname === '/api/dj-chat') {
    const message = body.userMessage || '';
    const clientId = req.headers['x-client-id'] || reqUrl.searchParams.get('clientId') || body.clientId || 'client_default';
    const clientSession = ctx.getOrCreateClientSession(clientId);

    const history = (body.history && body.history.length > 0) ? body.history : (clientSession ? clientSession.djChatHistory : []);
    const clientExclude = clientSession && clientSession.playedTrackTitles ? Array.from(clientSession.playedTrackTitles) : [];
    const inputExclude = body.excludeTitles || [];
    const exclude = Array.from(new Set([...clientExclude, ...inputExclude]));

    const musicLocale = await resolveMusicLocaleAsync(req, body, reqUrl, ctx);
    const countryParam = musicLocale.country || 'BR';
    const mixGenres = Array.isArray(body.mixGenres) ? body.mixGenres.slice(0, 5) : [];
    const result = await ctx.chatDjPapaleguas(message, history, exclude, body.trackCount, countryParam, musicLocale, mixGenres);
    if (result && typeof result === 'object') {
      result.detectedCountry = countryParam;
      result.locale = musicLocale;
    }

    if (result && result.success && clientSession) {
      if (Array.isArray(clientSession.djChatHistory)) {
        clientSession.djChatHistory.push({ role: 'user', content: message });
        if (result.reply) clientSession.djChatHistory.push({ role: 'dj', content: result.reply });
        if (clientSession.djChatHistory.length > 40) {
          clientSession.djChatHistory.splice(0, clientSession.djChatHistory.length - 40);
        }
      }
      recordPlayedTracks(clientSession, result.results);
    }

    sendCompressedJson(req, res, result, 0);
    return true;
  }

  // -----------------------------------------------------------------------
  // 3. PRÉ-AQUECIMENTO DE PLAYLIST (/api/prewarm-playlist) — Motor PPL
  // -----------------------------------------------------------------------
  if (pathname === '/api/prewarm-playlist' && req.method === 'POST') {
    const list = Array.isArray(body.tracks) ? body.tracks.slice(0, 20) : [];
    const musicMod = getMusicEnginePpl();
    const hwMod = getHwProbePpl();
    const seenHashes = new Set();
    let skippedPlaylists = 0;
    let skippedCached = 0;
    let addedCount = 0;
    for (const t of list) {
      if (!t || !t.title) continue;
      if (t.itemType === 'playlist' || t.type === 'playlist' || t.isDownloaded) {
        skippedPlaylists += 1;
        continue;
      }
      const streamHint = String(t.fullStreamUrl || '');
      if (streamHint.startsWith('blob:') || streamHint.includes('/api/stream-file') || streamHint.includes('/api/downloaded-track-file')) {
        continue;
      }
      const titleStr = String(t.title).trim();
      const artistStr = String(t.artist || '').trim();
      if (!titleStr) continue;
      if (musicMod && typeof musicMod.is_music_noise_title === 'function') {
        try { if (musicMod.is_music_noise_title(titleStr)) continue; } catch (e) {}
      }
      let dedupKey = `${titleStr.toLowerCase()}|${artistStr.toLowerCase()}`;
      if (musicMod && typeof musicMod.track_dedup_hash === 'function') {
        try {
          dedupKey = String(musicMod.track_dedup_hash(titleStr, artistStr));
        } catch (e) {}
      }
      if (seenHashes.has(dedupKey) || audioPrewarmQueuedKeys.has(dedupKey)) continue;
      seenHashes.add(dedupKey);
      if (typeof ctx.hasCachedAudioStream === 'function' && ctx.hasCachedAudioStream({ title: titleStr, artist: artistStr })) {
        skippedCached += 1;
        continue;
      }
      if (audioPrewarmQueue.length >= AUDIO_PREWARM_MAX_QUEUE) break;
      audioPrewarmQueuedKeys.add(dedupKey);
      audioPrewarmQueue.push({ key: dedupKey, title: titleStr, artist: artistStr });
      addedCount += 1;
    }

    let concurrency = 1;
    if (musicMod && typeof musicMod.compute_prewarm_batch_size === 'function') {
      try {
        const pressure = (hwMod && typeof hwMod.memory_pressure_pct === 'function')
          ? require('../mem-pressure').getMemPressurePct(Number(hwMod.memory_pressure_pct()) || 50)
          : 50;
        const ua = String((req && req.headers && req.headers['user-agent']) || '').toLowerCase();
        const isMobile = /android|iphone|ipad|mobile/.test(ua);
        const pplBatch = Number(musicMod.compute_prewarm_batch_size(audioPrewarmQueue.length, pressure, isMobile)) || 1;
        concurrency = Math.max(1, Math.min(2, pplBatch));
      } catch (e) {}
    }

    drainAudioPrewarmQueue(ctx, concurrency);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      success: true,
      queued: addedCount,
      pending: audioPrewarmQueue.length,
      skippedPlaylists,
      skippedCached,
      concurrency,
      pplEngine: Boolean(musicMod)
    }));
    return true;
  }

  // -----------------------------------------------------------------------
  // 4. FAIXAS DE PLAYLIST, PESQUISA DE PLAYLISTS E BUSCA GERAL DEEZER
  // -----------------------------------------------------------------------

  if (pathname === '/api/playlist-tracks') {
    const id = reqUrl.searchParams.get('id');
    if (!id) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: false, error: 'id param required' }));
      return true;
    }
    if (typeof ctx.getDeezerPlaylistTracks === 'function') {
      try {
        const cacheKey = `pltracks:${id}`;
        const cached = deezerFastCache.get(cacheKey);
        if (cached && Date.now() - cached.ts < 600000) {
          sendCompressedJson(req, res, cached.data, 120);
          return true;
        }
        const result = await ctx.getDeezerPlaylistTracks(id, 200);
        if (result && result.success && Array.isArray(result.tracks) && result.tracks.length > 0) {
          deezerFastCache.set(cacheKey, { ts: Date.now(), data: result });
        }
        sendCompressedJson(req, res, result, 120);
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: false, error: e.message }));
      }
      return true;
    }
  }

  if (pathname === '/api/playlists') {
    const rawQ = reqUrl.searchParams.get('q') || body.q || '';
    const musicLocale = await resolveMusicLocaleAsync(req, body, reqUrl, ctx);
    const detectedCountry = musicLocale.country || 'BR';
    const q = String(rawQ || '').trim() || COUNTRY_DEFAULT_PLAYLIST_QUERY[detectedCountry] || `top hits ${detectedCountry}`;
    if (typeof ctx.searchDeezerPlaylists === 'function') {
      const cacheKey = `pls:${detectedCountry}:${q.toLowerCase()}`;
      const cached = deezerFastCache.get(cacheKey);
      if (cached && Date.now() - cached.ts < 600000) {
        sendCompressedJson(req, res, cached.data, 120);
        return true;
      }
      const result = await ctx.searchDeezerPlaylists(q);
      if (result && result.success && Array.isArray(result.results) && result.results.length > 0) {
        result.detectedCountry = detectedCountry;
        deezerFastCache.set(cacheKey, { ts: Date.now(), data: result });
      }
      sendCompressedJson(req, res, result, 120);
      return true;
    }
  }

  if (pathname === '/api/all') {
    const rawQ = reqUrl.searchParams.get('q') || body.q || '';
    const trimmedQ = String(rawQ || '').trim();
    if (typeof ctx.searchDeezerAll === 'function') {
      const musicLocale = trimmedQ ? null : await resolveMusicLocaleAsync(req, body, reqUrl, ctx);
      const detectedCountry = (musicLocale && musicLocale.country) || 'BR';
      const effectiveQ = trimmedQ || (detectedCountry !== 'BR' ? (COUNTRY_DEFAULT_PLAYLIST_QUERY[detectedCountry] || `top hits ${detectedCountry}`) : '');
      const cacheKey = trimmedQ ? `all:${trimmedQ.toLowerCase()}` : `all:${detectedCountry}:__default__`;
      const cached = deezerFastCache.get(cacheKey);
      if (cached && Date.now() - cached.ts < 600000) {
        sendCompressedJson(req, res, cached.data, 120);
        return true;
      }
      const result = await ctx.searchDeezerAll(effectiveQ);
      if (result && result.success && Array.isArray(result.results) && result.results.length > 0) {
        if (!trimmedQ) result.detectedCountry = detectedCountry;
        deezerFastCache.set(cacheKey, { ts: Date.now(), data: result });
      }
      sendCompressedJson(req, res, result, 120);
      return true;
    }
  }

  return false;
}

module.exports = {
  handle
};
