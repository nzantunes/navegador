// =========================================================================
// PAPALÉGUAS - MÓDULO MODULAR DE ROTAS: YOUTUBE & BAIXATUBE
// =========================================================================
// Responsável pelas rotas de streaming direto de áudio e vídeo do YouTube,
// downloads (MP4/MP3), thumbnails em cache e jobs de conversão em tempo real.

const fs = require('fs');
const path = require('path');
const https = require('https');
const { swallowed } = require('../logger');
const { createLruCache } = require('../lru-cache');
let pplRuntime = null;
try { pplRuntime = require('../../papaleguas-lang/runtime'); } catch (e) {}

const ytOembedCache = createLruCache({ maxEntries: 400, ttlMs: 15 * 60 * 1000 });

function isValidYoutubeIdPpl(videoId) {
  const clean = String(videoId || '').trim();
  if (!clean) return false;
  try {
    const mod = pplRuntime ? pplRuntime.loadNativeModule('media_guard') : null;
    if (mod && typeof mod.is_valid_youtube_id === 'function') {
      return Boolean(mod.is_valid_youtube_id(clean));
    }
  } catch (e) {}
  return /^[a-zA-Z0-9_-]{11}$/.test(clean);
}

function isValidCountryCodePpl(code) {
  const clean = String(code || '').trim().toUpperCase();
  if (!clean || clean === 'AUTO') return false;
  try {
    const mod = pplRuntime ? pplRuntime.loadNativeModule('privacy_shield') : null;
    if (mod && typeof mod.is_valid_country_code === 'function') {
      return Boolean(mod.is_valid_country_code(clean));
    }
  } catch (e) {}
  return /^[A-Z]{2}$/.test(clean);
}

/**
 * Manipulador principal do módulo YouTube / BaixaTube.
 * Retorna true se a requisição foi tratada, ou false caso pertença a outro módulo.
 */
async function handle(req, res, ctx) {
  const { reqUrl, pathname, body = {} } = ctx;

  async function rejectIfUnsafeMediaUrl(rawTarget) {
    const trimmed = String(rawTarget || '').trim();
    if (!trimmed) return false;
    if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^https?:\/\//i.test(trimmed)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: false, error: 'Protocolo de mídia bloqueado por segurança' }));
      return true;
    }
    if (/^https?:\/\//i.test(trimmed) && typeof ctx.validateSafePublicMediaUrl === 'function') {
      const safe = await ctx.validateSafePublicMediaUrl(trimmed);
      if (!safe) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: false, error: 'URL interna ou privada bloqueada por segurança' }));
        return true;
      }
    }
    return false;
  }

  async function resolveRequestAudioLang() {
    const rawLang = reqUrl.searchParams.get('lang') || body.lang || '';
    if (rawLang && /^[a-zA-Z]{2}(?:-[a-zA-Z0-9]+)?$/.test(rawLang)) {
      return rawLang.split('-')[0].toLowerCase();
    }
    const rawCountry = reqUrl.searchParams.get('country') || body.country || '';
    let country = isValidCountryCodePpl(rawCountry) ? rawCountry.trim().toUpperCase() : '';
    if (!country && typeof ctx.getClientCountryCode === 'function') {
      const clientIpParam = reqUrl.searchParams.get('deviceIp') || req.headers['x-device-ip'] || req.headers['x-client-ip'] || '';
      const clientIp = typeof ctx.extractRequestDeviceIp === 'function' ? ctx.extractRequestDeviceIp(req, clientIpParam) : clientIpParam;
      country = await ctx.getClientCountryCode(req, clientIp, false).catch(() => 'BR');
    }
    const hl = typeof ctx.getHlForCountry === 'function' ? ctx.getHlForCountry(country || 'BR') : 'pt-BR';
    return String(hl || 'pt').split('-')[0].toLowerCase();
  }

  // -----------------------------------------------------------------------
  // 1. STREAMING DE ÁUDIO DO YOUTUBE (/api/stream-audio)
  // -----------------------------------------------------------------------
  if (pathname === '/api/stream-audio') {
    const title = reqUrl.searchParams.get('title') || body.title || '';
    const artist = reqUrl.searchParams.get('artist') || body.artist || '';
    const videoId = reqUrl.searchParams.get('v') || reqUrl.searchParams.get('id') || body.id || '';
    const forceRefresh = reqUrl.searchParams.get('retry') === '1' || body.retry === true;
    const lang = await resolveRequestAudioLang();
    ctx.handleAudioStreamingProxy(req, res, { title, artist, videoId, lang, forceRefresh });
    return true;
  }

  // -----------------------------------------------------------------------
  // 2. STREAMING DE VÍDEO DO YOUTUBE (/api/stream-video)
  // -----------------------------------------------------------------------
  if (pathname === '/api/stream-video') {
    const videoId = reqUrl.searchParams.get('v') || reqUrl.searchParams.get('id') || body.id || body.v || '';
    const forceRefresh = reqUrl.searchParams.get('retry') === '1' || body.retry === true;
    const lang = await resolveRequestAudioLang();
    ctx.handleAudioStreamingProxy(req, res, { videoId, preferVideo: true, lang, forceRefresh });
    return true;
  }

  // -----------------------------------------------------------------------
  // 3. RESOLUÇÃO DE STREAM COMPLETO (/api/audio-stream, /api/audio-stream-id)
  // -----------------------------------------------------------------------
  if (pathname === '/api/audio-stream') {
    const title = body.title || reqUrl.searchParams.get('title') || '';
    const artist = body.artist || reqUrl.searchParams.get('artist') || '';
    const forceRefresh = reqUrl.searchParams.get('retry') === '1' || body.retry === true;
    const result = await ctx.getFullAudioStream({ title, artist, forceRefresh });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(result));
    return true;
  }

  if (pathname === '/api/audio-stream-id') {
    const videoId = body.id || reqUrl.searchParams.get('id') || body.v || reqUrl.searchParams.get('v') || '';
    const lang = await resolveRequestAudioLang();
    const result = await ctx.getFullAudioStreamByVideoId(videoId, lang);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(result));
    return true;
  }

  if (pathname === '/api/youtube-oembed') {
    const videoId = String(reqUrl.searchParams.get('v') || reqUrl.searchParams.get('id') || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!isValidYoutubeIdPpl(videoId)) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'v ausente ou invalido' }));
      return true;
    }
    const cachedRaw = ytOembedCache.get(videoId);
    if (cachedRaw) {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=86400',
        'Access-Control-Allow-Origin': '*'
      });
      res.end(cachedRaw);
      return true;
    }
    const agent = typeof ctx.getOutboundAgent === 'function' ? ctx.getOutboundAgent(false) : undefined;
    const oembedUrl = 'https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=' + encodeURIComponent(videoId) + '&format=json';
    const oReq = https.get(oembedUrl, {
      agent: agent,
      headers: { 'User-Agent': 'Mozilla/5.0' }
    }, (oRes) => {
      let raw = '';
      oRes.on('data', (c) => {
        if (raw.length < 262144) raw += c;
      });
      oRes.on('end', () => {
        if (res.headersSent || res.writableEnded) return;
        const status = oRes.statusCode || 200;
        if (status === 200 && raw) ytOembedCache.set(videoId, raw);
        res.writeHead(status, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, max-age=86400',
          'Access-Control-Allow-Origin': '*'
        });
        res.end(raw || '{}');
      });
    });
    oReq.setTimeout(6000, () => {
      try { oReq.destroy(); } catch (e) {}
      if (!res.headersSent && !res.writableEnded) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end('{}');
      }
    });
    oReq.on('error', () => {
      if (!res.headersSent && !res.writableEnded) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end('{}');
      }
    });
    req.on('close', () => { try { oReq.destroy(); } catch (e) {} });
    return true;
  }

  // -----------------------------------------------------------------------
  // 4. THUMBNAIL DO YOUTUBE (/api/yt-thumb)
  // -----------------------------------------------------------------------
  if (pathname === '/api/yt-thumb') {
    const videoId = String(reqUrl.searchParams.get('v') || reqUrl.searchParams.get('id') || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!isValidYoutubeIdPpl(videoId)) {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('v ausente ou invalido');
      return true;
    }
    const agent = typeof ctx.getOutboundAgent === 'function' ? ctx.getOutboundAgent(false) : undefined;
    const tReq = https.get('https://i.ytimg.com/vi/' + encodeURIComponent(videoId) + '/hqdefault.jpg', {
      agent: agent,
      headers: { 'User-Agent': 'Mozilla/5.0' }
    }, (imgRes) => {
      if (res.headersSent || res.writableEnded) {
        imgRes.resume();
        return;
      }
      res.writeHead(imgRes.statusCode || 200, {
        'Content-Type': imgRes.headers['content-type'] || 'image/jpeg',
        'Cache-Control': 'public, max-age=86400',
        'Access-Control-Allow-Origin': '*'
      });
      imgRes.on('error', () => { try { res.end(); } catch (e) {} });
      res.on('close', () => { try { imgRes.destroy(); } catch (e) {} });
      imgRes.pipe(res);
    });
    tReq.setTimeout(8000, () => {
      try { tReq.destroy(); } catch (e) {}
      if (!res.headersSent && !res.writableEnded) {
        res.writeHead(504, { 'Content-Type': 'text/plain' });
        res.end('thumb timeout');
      }
    });
    tReq.on('error', () => {
      if (!res.headersSent && !res.writableEnded) {
        res.writeHead(502, { 'Content-Type': 'text/plain' });
        res.end('thumb');
      }
    });
    req.on('close', () => { try { tReq.destroy(); } catch (e) {} });
    return true;
  }

  // -----------------------------------------------------------------------
  // 5. DOWNLOAD DIRETO DE MÍDIA (/api/media/download)
  // -----------------------------------------------------------------------
  if (pathname === '/api/media/download') {
    const url = body.url || reqUrl.searchParams.get('url') || '';
    const format = (body.format || reqUrl.searchParams.get('format') || 'mp4').toLowerCase();
    const isDirectDownload = reqUrl.searchParams.get('download') === '1';

    if (!url) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: 'URL ou ID do vídeo não fornecido' }));
      return true;
    }
    if (await rejectIfUnsafeMediaUrl(url)) return true;

    try {
      const lang = await resolveRequestAudioLang();
      const ac = typeof AbortController === 'function' ? new AbortController() : null;
      let settled = false;
      if (ac) {
        res.on('close', () => {
          if (!settled && !res.writableEnded) {
            try { ac.abort(); } catch (e) {}
          }
        });
      }
      const media = await ctx.downloadMediaFile(url, format, null, '720', lang, ac ? { signal: ac.signal } : {});
      settled = true;
      try {
        const clientIp = ctx.papaleguasTracker ? ctx.papaleguasTracker.extractClientIp(req) : '';
        if (ctx.papaleguasTracker && clientIp) {
          ctx.papaleguasTracker.logConversion(clientIp, 'download', { url, format });
        }
      } catch (eConv) { swallowed(eConv, 'youtube:handle@162'); }
      if (isDirectDownload) {
        res.writeHead(302, { 'Location': media.url });
        res.end();
        return true;
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: true, ...media }));
    } catch (err) {
      if (!res.writableEnded && !res.destroyed) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
    }
    return true;
  }

  // -----------------------------------------------------------------------
  // 6. MOTOR ASSÍNCRONO DE DOWNLOAD JOBS (/api/media/download-job, status, stream)
  // -----------------------------------------------------------------------
  if (pathname === '/api/media/download-job') {
    const url = reqUrl.searchParams.get('url') || reqUrl.searchParams.get('videoId') || body.url || body.videoId || '';
    const format = (reqUrl.searchParams.get('format') || body.format || 'mp4').toLowerCase();
    const quality = reqUrl.searchParams.get('quality') || reqUrl.searchParams.get('resolution') || body.quality || body.resolution || '720';

    if (!url) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: 'URL ou ID do vídeo não fornecido' }));
      return true;
    }
    if (await rejectIfUnsafeMediaUrl(url)) return true;

    const lang = await resolveRequestAudioLang();
    const job = ctx.startMediaDownloadJob(url, format, quality, lang);
    try {
      const clientIp = ctx.papaleguasTracker ? ctx.papaleguasTracker.extractClientIp(req) : '';
      if (ctx.papaleguasTracker && clientIp) {
        ctx.papaleguasTracker.logConversion(clientIp, 'download', { url, format, quality });
      }
    } catch (e) { swallowed(e, 'youtube:handle@198'); }
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Access-Control-Allow-Origin': '*'
    });
    res.end(JSON.stringify({ success: true, jobId: job.jobId }));
    return true;
  }

  if (pathname === '/api/media/download-status') {
    const jobId = reqUrl.searchParams.get('jobId') || '';
    const job = ctx.mediaJobs ? ctx.mediaJobs.get(jobId) : null;

    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Access-Control-Allow-Origin': '*'
    });

    if (!job) {
      res.end(JSON.stringify({ success: false, stage: 'not_found', error: 'Job de download não encontrado ou expirado' }));
      return true;
    }

    if (job.stage === 'complete' && job.result) {
      res.end(JSON.stringify({
        success: true,
        stage: 'complete',
        progress: 100,
        text: 'Conversão e download concluídos!',
        ...job.result
      }));
    } else {
      res.end(JSON.stringify({
        success: job.stage !== 'error',
        stage: job.stage,
        progress: job.progress,
        speed: job.speed,
        eta: job.eta,
        total: job.total,
        frag: job.frag,
        text: job.text,
        error: job.error
      }));
    }
    return true;
  }

  if (pathname === '/api/media/download-stream') {
    const url = reqUrl.searchParams.get('url') || '';
    const format = (reqUrl.searchParams.get('format') || 'mp4').toLowerCase();
    const quality = reqUrl.searchParams.get('quality') || reqUrl.searchParams.get('resolution') || '720';

    if (!url) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: 'URL ou ID do vídeo não fornecido' }));
      return true;
    }
    if (await rejectIfUnsafeMediaUrl(url)) return true;

    const lang = await resolveRequestAudioLang();

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
      'Access-Control-Allow-Origin': '*'
    });

    res.write(':\n' + ' '.repeat(4096) + '\n\n');

    let closed = false;
    let finished = false;
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    res.on('close', () => {
      closed = true;
      if (!finished && !res.writableEnded && ac) {
        try { ac.abort(); } catch (e) {}
      }
    });
    function sendSSE(data) {
      if (closed || res.writableEnded || res.destroyed) return;
      try { res.write(`data: ${JSON.stringify(data)}\n\n`); } catch (e) { swallowed(e, 'youtube:sendSSE@268'); }
    }

    sendSSE({ stage: 'init', progress: 3, text: 'Iniciando motor de download do Papaléguas...' });

    ctx.downloadMediaFile(url, format, (p) => {
      sendSSE(p);
    }, quality, lang, ac ? { signal: ac.signal } : {}).then((result) => {
      finished = true;
      sendSSE({ stage: 'complete', progress: 100, success: true, ...result });
      if (!res.writableEnded) res.end();
    }).catch((err) => {
      finished = true;
      sendSSE({ stage: 'error', progress: 0, success: false, error: err.message });
      if (!res.writableEnded) res.end();
    });

    return true;
  }

  // -----------------------------------------------------------------------
  // 7. DETECÇÃO E RESOLUÇÃO DE MÍDIA (/api/media/detect, play-url)
  // -----------------------------------------------------------------------
  if (pathname === '/api/media/detect') {
    const url = body.url || reqUrl.searchParams.get('url') || '';
    if (!url) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: 'URL não fornecida' }));
      return true;
    }
    const isYt = url.includes('youtube.com') || url.includes('youtu.be');
    const isDirectVideo = /\.(mp4|webm|m4v|mov|mkv)(\?|$)/i.test(url);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      success: true,
      detected: isYt || isDirectVideo,
      type: isYt ? 'youtube' : (isDirectVideo ? 'direct_video' : 'generic_media'),
      formats: ['mp4', 'mp3']
    }));
    return true;
  }

  if (pathname === '/api/media/play-url') {
    const url = (reqUrl.searchParams.get('url') || body.url || '').trim();
    if (!url) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: false, error: 'URL não fornecida' }));
      return true;
    }
    if (await rejectIfUnsafeMediaUrl(url)) return true;
    try {
      const data = await ctx.resolvePlayableMediaUrl(url);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(data));
    } catch (err) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: false, error: String(err && err.message || err).slice(0, 200) }));
    }
    return true;
  }

  // -----------------------------------------------------------------------
  // 8. SERVIR ARQUIVOS BAIXADOS (/api/media/file/*)
  // -----------------------------------------------------------------------
  if (pathname.startsWith('/api/media/file/')) {
    let rawName = pathname.replace('/api/media/file/', '');
    try { rawName = decodeURIComponent(rawName); } catch (e) {}
    const filename = path.basename(rawName);
    const candidateDirs = (ctx.externalStorage && typeof ctx.externalStorage.getAllDownloadsDirs === 'function')
      ? ctx.externalStorage.getAllDownloadsDirs()
      : [path.resolve(ctx.MEDIA_DOWNLOADS_DIR)];

    if (!filename) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: 'Acesso negado ao caminho solicitado' }));
      return true;
    }

    let filePath = '';
    let stat = null;
    for (const dir of candidateDirs) {
      const resolvedDir = path.resolve(dir);
      const candPath = path.resolve(resolvedDir, filename);
      if (!candPath.startsWith(resolvedDir + path.sep)) continue;
      try {
        const st = await fs.promises.stat(candPath);
        if (st && st.isFile()) {
          filePath = candPath;
          stat = st;
          break;
        }
      } catch (e) {}
    }

    if (!filePath || !stat) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: 'Arquivo de download não encontrado' }));
      return true;
    }

    const isMp3 = filename.endsWith('.mp3');
    const contentType = isMp3 ? 'audio/mpeg' : 'video/mp4';
    const customTitle = reqUrl.searchParams.get('title') || filename;
    const ext = isMp3 ? '.mp3' : '.mp4';
    let cleanTitle = customTitle.replace(/[\r\n\u0000-\u001f\/\\?%*:|"<>]/g, '_').trim();
    if (cleanTitle.toLowerCase().endsWith(ext)) {
      cleanTitle = cleanTitle.slice(0, -ext.length).trim();
    }
    const asciiTitle = (cleanTitle.replace(/[^\x20-\x7E]/g, '_') || 'download').trim();
    const encodedTitle = encodeURIComponent(cleanTitle || 'download') + ext;

    const rangeHeader = String((req.headers && req.headers.range) || '');
    const rangeMatch = rangeHeader.match(/^bytes=(\d*)-(\d*)$/);
    let start = 0;
    let end = stat.size > 0 ? stat.size - 1 : 0;
    let statusCode = 200;
    const baseHeaders = {
      'Content-Type': contentType,
      'Content-Disposition': `attachment; filename="${asciiTitle}${ext}"; filename*=UTF-8''${encodedTitle}`,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-cache'
    };

    if (rangeMatch && stat.size > 0) {
      const sRaw = rangeMatch[1];
      const eRaw = rangeMatch[2];
      if (sRaw === '' && eRaw !== '') {
        const suffix = parseInt(eRaw, 10);
        start = Math.max(0, stat.size - suffix);
        end = stat.size - 1;
      } else {
        start = sRaw ? parseInt(sRaw, 10) : 0;
        end = eRaw ? Math.min(stat.size - 1, parseInt(eRaw, 10)) : stat.size - 1;
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= stat.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
        res.end();
        return true;
      }
      statusCode = 206;
      baseHeaders['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
      baseHeaders['Content-Length'] = (end - start) + 1;
    } else {
      baseHeaders['Content-Length'] = stat.size;
    }

    res.writeHead(statusCode, baseHeaders);
    const stream = stat.size > 0 ? fs.createReadStream(filePath, { start, end }) : fs.createReadStream(filePath);
    stream.on('error', (err) => {
      swallowed(err, 'youtube:mediaFileStream');
      if (!res.writableEnded) {
        try { res.destroy(); } catch (e) {}
      }
    });
    res.on('close', () => { try { stream.destroy(); } catch (e) {} });
    stream.pipe(res);
    return true;
  }

  return false;
}

module.exports = {
  handle
};
