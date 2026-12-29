'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const EventEmitter = require('node:events');

const manager = require('../main/media-download-manager');
const youtubeRoutes = require('../main/routes/youtube');

test('buildDownloadCacheKey unifica ID, watch, youtu.be e shorts para a mesma mídia', () => {
  const k1 = manager.buildDownloadCacheKey('dQw4w9WgXcQ', 'mp4', '720p', 'pt-BR');
  const k2 = manager.buildDownloadCacheKey('https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'MP4', '720', 'pt');
  const k3 = manager.buildDownloadCacheKey('https://youtu.be/dQw4w9WgXcQ?t=10', 'mp4', 720, 'pt');
  const k4 = manager.buildDownloadCacheKey('https://www.youtube.com/shorts/dQw4w9WgXcQ', 'mp4', '720', 'pt');
  assert.equal(k1, 'yt:dQw4w9WgXcQ|mp4|720|pt');
  assert.equal(k2, k1);
  assert.equal(k3, k1);
  assert.equal(k4, k1);

  const kMp3 = manager.buildDownloadCacheKey('dQw4w9WgXcQ', 'mp3', '1080', 'en-US');
  assert.equal(kMp3, 'yt:dQw4w9WgXcQ|mp3|mp3|en');
});

test('createMediaDownloadCoordinator deduplica in-flight e reaproveita cache enquanto arquivo existe', async () => {
  let fileExists = true;
  let execCalls = 0;
  const coord = manager.createMediaDownloadCoordinator({
    maxConcurrent: 2,
    existsSync: () => fileExists
  });

  const executor = async (emitProgress) => {
    execCalls++;
    emitProgress({ stage: 'downloading', progress: 50, text: '50%' });
    await new Promise((r) => setTimeout(r, 30));
    return { id: 'media_1', filename: 'media_1.mp4', filePath: '/tmp/media_1.mp4', url: '/api/media/file/media_1.mp4' };
  };

  const progA = [];
  const progB = [];
  const [resA, resB] = await Promise.all([
    coord.run('yt:abc|mp4|720|pt', executor, { onProgress: (p) => progA.push(p.progress) }),
    coord.run('yt:abc|mp4|720|pt', executor, { onProgress: (p) => progB.push(p.progress) })
  ]);

  assert.equal(execCalls, 1, 'Chamadas paralelas da mesma mídia devem executar apenas 1 vez');
  assert.equal(resA.filename, 'media_1.mp4');
  assert.equal(resB.filename, 'media_1.mp4');
  assert.ok(progA.includes(50) && progB.includes(50), 'Ambos os assinantes devem receber progresso');

  const cachedRes = await coord.run('yt:abc|mp4|720|pt', executor);
  assert.equal(execCalls, 1, 'Cache hit válido não deve reexecutar download');
  assert.equal(cachedRes.cached, true);

  fileExists = false;
  await coord.run('yt:abc|mp4|720|pt', executor);
  assert.equal(execCalls, 2, 'Se o arquivo sumiu do disco, deve baixar novamente');
});

test('createMediaDownloadCoordinator limita concorrência e enfileira excedentes', async () => {
  const coord = manager.createMediaDownloadCoordinator({
    maxConcurrent: 2,
    existsSync: () => true
  });

  let currentActive = 0;
  let maxObservedActive = 0;
  const queuedStages = [];

  const makeExec = (id) => async () => {
    currentActive++;
    maxObservedActive = Math.max(maxObservedActive, currentActive);
    await new Promise((r) => setTimeout(r, 40));
    currentActive--;
    return { id, filePath: `/tmp/${id}.mp4` };
  };

  const jobs = ['k1', 'k2', 'k3', 'k4'].map((k) =>
    coord.run(k, makeExec(k), {
      onProgress: (p) => {
        if (p.stage === 'queued') queuedStages.push({ k, pos: p.queuePosition });
      }
    })
  );

  const results = await Promise.all(jobs);
  assert.equal(results.length, 4);
  assert.equal(maxObservedActive, 2, 'Concorrência máxima deve respeitar maxConcurrent=2');
  assert.ok(queuedStages.length >= 2, 'Excedentes devem emitir status queued');
});

test('cancelamento só aborta processo quando todos assinantes cancelam', async () => {
  const coord = manager.createMediaDownloadCoordinator({
    maxConcurrent: 1,
    existsSync: () => true
  });

  let executorAborted = false;
  const slowExec = (_emit, signal) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => {
      executorAborted = true;
      reject(new Error('aborted'));
    }, { once: true });
    setTimeout(() => resolve({ id: 'm1', filePath: '/tmp/m1.mp4' }), 60);
  });

  const ac1 = new AbortController();
  const ac2 = new AbortController();
  const p1 = coord.run('shared|mp4|720|pt', slowExec, { signal: ac1.signal });
  const p2 = coord.run('shared|mp4|720|pt', slowExec, { signal: ac2.signal });

  ac1.abort();
  await assert.rejects(p1, /cancelado/i);
  const r2 = await p2;
  assert.equal(r2.id, 'm1');
  assert.equal(executorAborted, false, 'Cancelamento de 1 de 2 assinantes não deve matar o processo');

  // Agora cancela download em execução com assinante único
  const acSolo = new AbortController();
  let soloAborted = false;
  const soloExec = (_emit, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => {
      soloAborted = true;
      reject(new Error('aborted'));
    }, { once: true });
  });
  const pSolo = coord.run('solo|mp4|720|pt', soloExec, { signal: acSolo.signal });

  // Também enfileira um item e cancela enquanto ainda aguarda na fila (não deve nem iniciar)
  const acQueued = new AbortController();
  let queuedExecuted = false;
  const pQueued = coord.run('queued|mp4|720|pt', async () => {
    queuedExecuted = true;
    return { id: 'q1', filePath: '/tmp/q1.mp4' };
  }, { signal: acQueued.signal });
  acQueued.abort();
  await assert.rejects(pQueued, /cancelado/i);
  assert.equal(queuedExecuted, false, 'Download cancelado na fila não deve iniciar processo');

  acSolo.abort();
  await assert.rejects(pSolo, /cancelado/i);
  assert.equal(soloAborted, true, 'Assinante único cancelado deve abortar o processo em execução');
});

test('pruneExpiredMediaDownloads e cleanupPartialDownloadFiles preservam prefs e arquivos ativos', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ppl-media-test-'));
  try {
    const oldMedia = path.join(tmpDir, 'media_1000_abc.mp4');
    const oldPartial = path.join(tmpDir, 'media_1001_def.mp4.part');
    const activeMedia = path.join(tmpDir, 'media_1002_act.mp4');
    const freshMedia = path.join(tmpDir, 'media_1003_new.mp3');
    const prefsFile = path.join(tmpDir, 'device_video_prefs.json');

    for (const f of [oldMedia, oldPartial, activeMedia, freshMedia, prefsFile]) {
      fs.writeFileSync(f, 'test-data', 'utf8');
    }

    const now = Date.now();
    const threeHoursAgo = new Date(now - 3 * 60 * 60 * 1000);
    const fortyMinAgo = new Date(now - 40 * 60 * 1000);
    fs.utimesSync(oldMedia, threeHoursAgo, threeHoursAgo);
    fs.utimesSync(oldPartial, fortyMinAgo, fortyMinAgo);
    fs.utimesSync(activeMedia, threeHoursAgo, threeHoursAgo);
    fs.utimesSync(prefsFile, threeHoursAgo, threeHoursAgo);

    const res = manager.pruneExpiredMediaDownloads([tmpDir], {
      now,
      activeFileIds: new Set(['media_1002_act'])
    });

    assert.equal(res.removedFiles, 2);
    assert.equal(fs.existsSync(oldMedia), false, 'Mídia expirada deve ser removida');
    assert.equal(fs.existsSync(oldPartial), false, 'Arquivo .part órfão deve ser removido');
    assert.equal(fs.existsSync(activeMedia), true, 'Mídia ativa não deve ser removida');
    assert.equal(fs.existsSync(freshMedia), true, 'Mídia recente deve ser preservada');
    assert.equal(fs.existsSync(prefsFile), true, 'device_video_prefs.json nunca deve ser tocado');

    const partA = path.join(tmpDir, 'media_2000_xyz.info.json');
    const partB = path.join(tmpDir, 'media_2000_xyz.f137.mp4');
    fs.writeFileSync(partA, '{}');
    fs.writeFileSync(partB, '123');
    const cleaned = manager.cleanupPartialDownloadFiles(tmpDir, 'media_2000_xyz');
    assert.equal(cleaned, 2);
    assert.equal(fs.existsSync(partA), false);
    assert.equal(fs.existsSync(partB), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('routes/youtube.js /api/media/download-stream repassa quality, lang e aborta signal ao fechar socket', async () => {
  const req = new EventEmitter();
  req.method = 'GET';
  req.url = '/api/media/download-stream?url=dQw4w9WgXcQ&format=mp4&quality=1080&lang=en';
  req.headers = {};
  req.socket = { remoteAddress: '127.0.0.1' };

  const res = new EventEmitter();
  res.statusCode = 200;
  res.headers = {};
  res.writableEnded = false;
  res.destroyed = false;
  res.writeHead = (c, h) => { res.statusCode = c; res.headers = h; };
  res.write = () => true;
  res.end = () => { res.writableEnded = true; };

  let captured = null;
  let aborted = false;

  const p = youtubeRoutes.handle(req, res, {
    pathname: '/api/media/download-stream',
    reqUrl: new URL('http://localhost:8080' + req.url),
    body: {},
    downloadMediaFile: (_url, format, _onProg, quality, lang, opts) => {
      captured = { format, quality, lang, hasSignal: Boolean(opts && opts.signal) };
      return new Promise((_resolve, reject) => {
        opts.signal.addEventListener('abort', () => {
          aborted = true;
          reject(new Error('Download cancelado pelo usuário'));
        }, { once: true });
      });
    }
  });

  await p;
  assert.deepEqual(captured, { format: 'mp4', quality: '1080', lang: 'en', hasSignal: true });
  res.emit('close');
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(aborted, true, 'Fechar conexão SSE antes de finalizar deve abortar o download');
});

test('server.js handleAudioStreamingProxy limpa cache e faz retry em erro transitório de socket antes dos headers', () => {
  const fs = require('fs');
  const serverCode = fs.readFileSync(path.join(__dirname, '../main/server.js'), 'utf8');
  assert.ok(serverCode.includes('const retryWithFreshStream = () =>'), 'handleAudioStreamingProxy deve centralizar retryWithFreshStream');
  assert.ok(serverCode.includes('if (!clientAborted && isTransientSocketErr && retryWithFreshStream())'), 'proxyReq error transitório (socket hang up / ECONNRESET / ETIMEDOUT) deve acionar retry único');
  const retryIdx = serverCode.indexOf('if (shouldRetry) {');
  assert.ok(retryIdx !== -1, 'bloco shouldRetry deve existir em handleAudioStreamingProxy');
  const retryBlock = serverCode.slice(retryIdx, retryIdx + 900);
  assert.ok(retryBlock.includes('proxyRes.destroy()') && retryBlock.includes("res.writeHead(502") && retryBlock.includes("'Cache-Control': 'no-store'"), 'shouldRetry após _attempt > 0 deve encerrar proxyRes e responder 502 no-store sem cair no pipe');
  assert.ok(serverCode.includes("(statusCode >= 200 && statusCode < 300) ? 'public, max-age=86400' : 'no-store'"), 'erros upstream >= 400 não devem ser cacheados por 24h');
});

test('novo pedido para a mesma mídia durante teardown de download abortado inicia nova execução sem erro de cancelamento', async () => {
  const coord = manager.createMediaDownloadCoordinator({
    maxConcurrent: 1,
    existsSync: () => true
  });

  let execCount = 0;
  let releaseFirstTeardown = null;
  const ac1 = new AbortController();

  const p1 = coord.run('yt:requeue123|mp4|720|pt', (_emit, signal) => {
    execCount++;
    const runId = execCount;
    if (runId === 1) {
      return new Promise((_resolve, reject) => {
        releaseFirstTeardown = () => reject(new Error('teardown done'));
        signal.addEventListener('abort', () => {
          // Simula subprocesso yt-dlp demorando alguns ms após SIGTERM antes de finalizar
        }, { once: true });
      });
    }
    return Promise.resolve({ id: 'fresh_2', filePath: '/tmp/fresh_2.mp4' });
  }, { signal: ac1.signal });

  // Cancela o primeiro assinante enquanto o primeiro executor ainda está finalizando
  ac1.abort();
  await assert.rejects(p1, /cancelado/i);

  // Novo pedido com a mesma chave chega antes do teardown terminar
  const p2 = coord.run('yt:requeue123|mp4|720|pt', () => {
    execCount++;
    return Promise.resolve({ id: 'fresh_2', filePath: '/tmp/fresh_2.mp4' });
  });

  releaseFirstTeardown();
  const res2 = await p2;
  assert.equal(execCount, 2, 'Novo pedido não deve reutilizar entrada abortada em teardown');
  assert.equal(res2.id, 'fresh_2');
});

test('resultCache respeita maxCacheEntries e routes/youtube.js /api/media/download repassa quality', async () => {
  const coord = manager.createMediaDownloadCoordinator({
    maxConcurrent: 2,
    maxCacheEntries: 8,
    existsSync: () => true
  });
  for (let i = 0; i < 12; i++) {
    await coord.run(`k_${i}`, async () => ({ id: `id_${i}`, filePath: `/tmp/id_${i}.mp4` }));
  }
  assert.ok(coord.getStats().cachedCount <= 8, 'resultCache deve permanecer limitado por maxCacheEntries');

  const req = new EventEmitter();
  req.method = 'GET';
  req.url = '/api/media/download?url=dQw4w9WgXcQ&format=mp4&quality=1080&lang=pt';
  req.headers = {};
  req.socket = { remoteAddress: '127.0.0.1' };

  const res = new EventEmitter();
  res.statusCode = 200;
  res.headers = {};
  res.writableEnded = false;
  res.destroyed = false;
  res.writeHead = (c, h) => { res.statusCode = c; res.headers = h; };
  res.end = () => { res.writableEnded = true; };

  let gotQuality = null;
  await youtubeRoutes.handle(req, res, {
    pathname: '/api/media/download',
    reqUrl: new URL('http://localhost:8080' + req.url),
    body: {},
    downloadMediaFile: async (_u, _f, _p, quality) => {
      gotQuality = quality;
      return { id: 'm1', url: '/api/media/file/m1.mp4' };
    }
  });
  assert.equal(gotQuality, '1080');

  const serverCode = fs.readFileSync(path.join(__dirname, '../main/server.js'), 'utf8');
  assert.ok(serverCode.includes('cleanupTimersAndState(true)'), 'onAbort deve manter forceKillTimer ativo até proc fechar');
  assert.ok(serverCode.includes('playUrlPending.has(safeHref)'), 'resolvePlayableMediaUrl deve deduplicar resoluções concorrentes');
});

test('routes/youtube.js /api/media/download-status evita complete sem url e HEAD /api/media/file não abre stream', async () => {
  const jobs = new Map();
  jobs.set('job_premature', {
    jobId: 'job_premature',
    stage: 'complete',
    progress: 100,
    text: 'Finalizando...',
    result: null
  });
  jobs.set('job_url_only', {
    jobId: 'job_url_only',
    stage: 'complete',
    progress: 100,
    id: 'm2',
    filename: 'm2.mp4',
    title: 'Teste',
    format: 'mp4',
    url: '/api/media/file/m2.mp4',
    result: null
  });

  const callStatus = async (jobId) => {
    const req = new EventEmitter();
    req.method = 'GET';
    req.url = `/api/media/download-status?jobId=${jobId}`;
    req.headers = {};
    let body = '';
    const res = new EventEmitter();
    res.writableEnded = false;
    res.writeHead = () => {};
    res.end = (chunk) => { body += String(chunk || ''); res.writableEnded = true; };
    await youtubeRoutes.handle(req, res, {
      pathname: '/api/media/download-status',
      reqUrl: new URL('http://localhost:8080' + req.url),
      body: {},
      mediaJobs: jobs
    });
    return JSON.parse(body);
  };

  const s1 = await callStatus('job_premature');
  assert.equal(s1.stage, 'finalizing', 'Sem result ou url, download-status não deve expor stage=complete vazio');
  const s2 = await callStatus('job_url_only');
  assert.equal(s2.stage, 'complete');
  assert.equal(s2.url, '/api/media/file/m2.mp4');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ppl-media-head-'));
  try {
    const mp4Path = path.join(tmpDir, 'sample.mp4');
    fs.writeFileSync(mp4Path, Buffer.alloc(64, 1));
    const reqHead = new EventEmitter();
    reqHead.method = 'HEAD';
    reqHead.url = '/api/media/file/sample.mp4?title=MeuVideo';
    reqHead.headers = {};
    const resHead = new EventEmitter();
    resHead.statusCode = 0;
    resHead.headers = {};
    resHead.writableEnded = false;
    let bodyChunks = 0;
    resHead.writeHead = (c, h) => { resHead.statusCode = c; resHead.headers = h; };
    resHead.write = () => { bodyChunks++; return true; };
    resHead.end = (chunk) => { if (chunk) bodyChunks++; resHead.writableEnded = true; };

    await youtubeRoutes.handle(reqHead, resHead, {
      pathname: '/api/media/file/sample.mp4',
      reqUrl: new URL('http://localhost:8080' + reqHead.url),
      body: {},
      MEDIA_DOWNLOADS_DIR: tmpDir
    });
    assert.equal(resHead.statusCode, 200);
    assert.equal(resHead.headers['Content-Length'], 64);
    assert.equal(resHead.headers['Content-Type'], 'video/mp4');
    assert.equal(bodyChunks, 0, 'HEAD /api/media/file não deve transmitir corpo');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('resolveCompletedMediaFile ignora parciais/vazios, aceita fallback de extensão e /api/media/file serve opus/m4v', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ppl-media-resolve-'));
  try {
    const fileId = 'media_3000_ab12c';
    fs.writeFileSync(path.join(tmpDir, `${fileId}.info.json`), '{"title":"ok"}');
    fs.writeFileSync(path.join(tmpDir, `${fileId}.mp4`), Buffer.alloc(0));
    fs.writeFileSync(path.join(tmpDir, `${fileId}.temp.mp4`), Buffer.alloc(512, 1));
    fs.writeFileSync(path.join(tmpDir, `${fileId}.f137.mp4`), Buffer.alloc(512, 2));
    fs.writeFileSync(path.join(tmpDir, `${fileId}.mp4.part`), Buffer.alloc(512, 3));

    assert.equal(
      manager.resolveCompletedMediaFile(tmpDir, fileId, 'mp4'),
      null,
      'Arquivo 0-byte, .temp.mp4, .f137.mp4 e .part não devem ser resolvidos como mídia pronta'
    );

    const webmPath = path.join(tmpDir, `${fileId}.webm`);
    fs.writeFileSync(webmPath, Buffer.alloc(256, 7));
    const fallbackRes = manager.resolveCompletedMediaFile(tmpDir, fileId, 'mp4');
    assert.ok(fallbackRes, 'Deve resolver fallback .webm não-vazio quando .mp4 falhou');
    assert.equal(fallbackRes.filename, `${fileId}.webm`);
    assert.equal(fallbackRes.ext, 'webm');
    assert.equal(fallbackRes.size, 256);

    const mp4Path = path.join(tmpDir, `${fileId}.mp4`);
    fs.writeFileSync(mp4Path, Buffer.alloc(128, 9));
    const preferredRes = manager.resolveCompletedMediaFile(tmpDir, fileId, 'mp4');
    assert.equal(preferredRes.filename, `${fileId}.mp4`, 'Deve priorizar a extensão preferida quando não-vazia');

    // Testa /api/media/file com .opus e .m4v
    fs.writeFileSync(path.join(tmpDir, 'track.opus'), Buffer.alloc(32, 4));
    const reqOpus = new EventEmitter();
    reqOpus.method = 'HEAD';
    reqOpus.url = '/api/media/file/track.opus?title=Faixa';
    reqOpus.headers = {};
    const resOpus = new EventEmitter();
    resOpus.statusCode = 0;
    resOpus.headers = {};
    resOpus.writeHead = (c, h) => { resOpus.statusCode = c; resOpus.headers = h; };
    resOpus.end = () => { resOpus.writableEnded = true; };
    await youtubeRoutes.handle(reqOpus, resOpus, {
      pathname: '/api/media/file/track.opus',
      reqUrl: new URL('http://localhost:8080' + reqOpus.url),
      body: {},
      MEDIA_DOWNLOADS_DIR: tmpDir
    });
    assert.equal(resOpus.statusCode, 200);
    assert.equal(resOpus.headers['Content-Type'], 'audio/opus');

    const serverCode = fs.readFileSync(path.join(__dirname, '../main/server.js'), 'utf8');
    assert.ok(serverCode.includes('mediaDownloadManager.resolveCompletedMediaFile('), 'downloadMediaFile deve validar arquivo concluído no disco antes de emitir complete');
    assert.ok(serverCode.includes("detached: process.platform !== 'win32'") && serverCode.includes('killMediaProcessTree('), 'downloadMediaFile deve isolar grupo de processo para encerrar yt-dlp+ffmpeg ao abortar');
    assert.ok(serverCode.includes('runAudioExtract(') && serverCode.includes("'ios,tv,mweb,web'"), 'getFullAudioStreamByVideoId deve ter fallback de clientes yt-dlp');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('routes/youtube.js /api/youtube-oembed sanitiza HTML/erro upstream e evita Cache-Control 24h em não-200', async () => {
  const req = new EventEmitter();
  req.method = 'GET';
  req.url = '/api/youtube-oembed?v=aBcDeFg1234';
  req.headers = {};
  let status = 0;
  let headers = {};
  let body = '';
  const res = new EventEmitter();
  res.writableEnded = false;
  res.destroyed = false;
  res.writeHead = (c, h) => { status = c; headers = h; };
  res.end = (chunk) => { body += String(chunk || ''); res.writableEnded = true; };

  await youtubeRoutes.handle(req, res, {
    pathname: '/api/youtube-oembed',
    reqUrl: new URL('http://localhost:8080' + req.url),
    body: {},
    httpsGet: (_url, _opts, cb) => {
      const upReq = new EventEmitter();
      upReq.setTimeout = () => {};
      upReq.destroy = () => {};
      process.nextTick(() => {
        const upRes = new EventEmitter();
        upRes.statusCode = 429;
        cb(upRes);
        upRes.emit('data', '<html><body>Too Many Requests</body></html>');
        upRes.emit('end');
      });
      return upReq;
    }
  });

  assert.equal(status, 429);
  assert.equal(headers['Cache-Control'], 'no-store');
  assert.deepEqual(JSON.parse(body), {});
});

test('server.js getFullAudioStream valida URL e usa fallback de clientes yt-dlp; handleAudioStreamingProxy silencia aborto intencional do cliente', () => {
  const fs = require('fs');
  const serverCode = fs.readFileSync(path.join(__dirname, '../main/server.js'), 'utf8');
  const fnIdx = serverCode.indexOf('function getFullAudioStream(');
  const fnEnd = serverCode.indexOf('function hasCachedAudioStream(', fnIdx);
  assert.ok(fnIdx !== -1 && fnEnd > fnIdx, 'getFullAudioStream deve existir em server.js');
  const fnSlice = serverCode.slice(fnIdx, fnEnd);
  assert.ok(fnSlice.includes('is_valid_stream_url'), 'getFullAudioStream deve validar streamUrl via is_valid_stream_url');
  assert.ok(fnSlice.includes("'youtube:player_client=ios,tv,mweb,web'"), 'getFullAudioStream deve ter fallback de clientes yt-dlp na 2a tentativa');

  const abortIdx = serverCode.indexOf('const abortUpstream = () => {');
  assert.ok(abortIdx !== -1, 'abortUpstream deve existir em handleAudioStreamingProxy');
  const abortSlice = serverCode.slice(abortIdx, abortIdx + 420);
  assert.ok(abortSlice.includes('if (res.writableEnded && !res.destroyed) return;'), 'abortUpstream não deve marcar clientAborted após resposta finalizada');

  const errIdx = serverCode.indexOf("proxyReq.on('error', (err) => {");
  assert.ok(errIdx !== -1);
  const errSlice = serverCode.slice(errIdx, errIdx + 260);
  assert.ok(errSlice.includes('if (clientAborted) return;'), 'proxyReq error após clientAborted deve retornar sem logar [STREAM PROXY WARN]');

  const hlsIdx = serverCode.indexOf('if (isHlsPayload && statusCode >= 200 && statusCode < 300)');
  assert.ok(hlsIdx !== -1, 'Bloco HLS de handleAudioStreamingProxy deve existir');
  const hlsSlice = serverCode.slice(hlsIdx, hlsIdx + 4200);
  assert.ok(hlsSlice.includes('try { proxyReq.destroy(); } catch (e) {}'), 'HEAD em HLS deve destruir proxyReq');
  assert.ok(hlsSlice.includes('hlsOverflow') && hlsSlice.includes('res.writeHead(413'), 'Playlist HLS acima de 2MB deve retornar 413 e encerrar upstream');
  assert.ok(hlsSlice.includes("proxyRes.on('close'"), 'Playlist HLS interrompida antes de end deve liquidar resposta sem travar');
});

test('routes/youtube.js /api/youtube-oembed e /api/yt-thumb liquidam e limpam in-flight em close prematuro', async () => {
  const invokePrematureClose = async (pathname, query) => {
    let calls = 0;
    const runOnce = async () => {
      const req = new EventEmitter();
      req.method = 'GET';
      req.url = `${pathname}?${query}`;
      req.headers = {};
      let status = 0;
      let body = '';
      const res = new EventEmitter();
      res.writableEnded = false;
      res.destroyed = false;
      res.writeHead = (c) => { status = c; };
      res.end = (chunk) => { body += String(chunk || ''); res.writableEnded = true; };
      await youtubeRoutes.handle(req, res, {
        pathname,
        reqUrl: new URL('http://localhost:8080' + req.url),
        body: {},
        httpsGet: (_url, _opts, cb) => {
          calls++;
          const upReq = new EventEmitter();
          upReq.setTimeout = () => {};
          upReq.destroy = () => {};
          process.nextTick(() => {
            const upRes = new EventEmitter();
            upRes.statusCode = 200;
            upRes.headers = { 'content-type': 'image/jpeg' };
            cb(upRes);
            upRes.emit('close');
          });
          return upReq;
        }
      });
      return { status, body };
    };
    const first = await runOnce();
    const second = await runOnce();
    return { first, second, calls };
  };

  const oembedRes = await invokePrematureClose('/api/youtube-oembed', 'v=CloseTst001');
  assert.equal(oembedRes.first.status, 502);
  assert.equal(oembedRes.second.status, 502);
  assert.equal(oembedRes.calls, 2, 'ytOembedInFlight deve ser limpo após close prematuro');

  const thumbRes = await invokePrematureClose('/api/yt-thumb', 'v=CloseTst002');
  assert.equal(thumbRes.first.status, 502);
  assert.equal(thumbRes.second.status, 502);
  assert.equal(thumbRes.calls, 2, 'ytThumbInFlight deve ser limpo após close prematuro');
});

test('server.js fetchJsonDirectFast, runYtdlpDirectStream e /api/external-video-stream tratam overflow, proxy e close HLS', () => {
  const serverCode = fs.readFileSync(path.join(__dirname, '../main/server.js'), 'utf8');

  const jsonIdx = serverCode.indexOf('function fetchJsonDirectFast(');
  const jsonEnd = serverCode.indexOf('function runYtdlpDirectStream(', jsonIdx);
  assert.ok(jsonIdx !== -1 && jsonEnd > jsonIdx);
  const jsonSlice = serverCode.slice(jsonIdx, jsonEnd);
  assert.ok(jsonSlice.includes('hardTimer'), 'fetchJsonDirectFast deve ter hardTimer contra slowloris');
  assert.ok(jsonSlice.includes("res.on('close'") && jsonSlice.includes("res.on('error'"), 'fetchJsonDirectFast deve liquidar em close/error');
  assert.ok(jsonSlice.includes('req.destroy()') && jsonSlice.includes('overflow = true'), 'fetchJsonDirectFast deve abortar e liquidar em overflow >512KB');

  const directIdx = serverCode.indexOf('function runYtdlpDirectStream(');
  const directEnd = serverCode.indexOf('async function resolveExternalVideoInfo(', directIdx);
  assert.ok(directIdx !== -1 && directEnd > directIdx);
  const directSlice = serverCode.slice(directIdx, directEnd);
  assert.ok(directSlice.includes('...ytdlpProxyArgs()'), 'runYtdlpDirectStream deve respeitar ytdlpProxyArgs');
  assert.ok(directSlice.includes("'--js-runtimes', 'node'"), 'runYtdlpDirectStream deve usar runtime node');

  const extIdx = serverCode.indexOf("if (pathname === '/api/external-video-stream')");
  assert.ok(extIdx !== -1);
  const extSlice = serverCode.slice(extIdx, extIdx + 12000);
  assert.ok(extSlice.includes("failStream(502, 'Playlist HLS interrompida')"), '/api/external-video-stream deve encerrar HLS truncada sem travar');
  assert.ok(extSlice.includes('hardTimer = setTimeout(onConnectTimeout, 18000)'), '/api/external-video-stream deve usar hardTimer contra slowloris/TTFB');
  assert.ok(extSlice.includes('try { upRes.destroy(); } catch (e) {}') && extSlice.includes('upReq = lib.get('), '/api/external-video-stream deve destruir socket de redirect e proteger lib.get');
});

test('routes/youtube.js /api/youtube-oembed e /api/yt-thumb liquidam por hardTimer e exceção síncrona sem travar in-flight', async () => {
  const invoke = async (pathname, query, httpsGet) => {
    const req = new EventEmitter();
    req.method = 'GET';
    req.url = `${pathname}?${query}`;
    req.headers = {};
    let status = 0;
    let body = '';
    const res = new EventEmitter();
    res.writableEnded = false;
    res.destroyed = false;
    res.writeHead = (c) => { status = c; };
    res.end = (chunk) => { body += String(chunk || ''); res.writableEnded = true; };
    await youtubeRoutes.handle(req, res, {
      pathname,
      reqUrl: new URL('http://localhost:8080' + req.url),
      body: {},
      ytMetaTimeoutMs: 30,
      httpsGet
    });
    return { status, body };
  };

  let hangCalls = 0;
  const hangGet = () => {
    hangCalls++;
    const req = new EventEmitter();
    req.setTimeout = () => {};
    req.destroy = () => { req.destroyed = true; };
    return req;
  };
  const keepAlive = setTimeout(() => {}, 500);
  try {
    const oe1 = await invoke('/api/youtube-oembed', 'v=HardTst0001', hangGet);
    const oe2 = await invoke('/api/youtube-oembed', 'v=HardTst0001', hangGet);
    assert.equal(oe1.status, 504);
    assert.equal(oe2.status, 504);
    assert.equal(hangCalls, 2, 'ytOembedInFlight deve ser limpo após hardTimer');
  } finally {
    clearTimeout(keepAlive);
  }

  let throwCalls = 0;
  const throwGet = () => {
    throwCalls++;
    throw new Error('sync network failure');
  };
  const th1 = await invoke('/api/yt-thumb', 'v=SyncErr0001', throwGet);
  const th2 = await invoke('/api/yt-thumb', 'v=SyncErr0001', throwGet);
  assert.equal(th1.status, 502);
  assert.equal(th2.status, 502);
  assert.equal(throwCalls, 2, 'ytThumbInFlight deve ser limpo após exceção síncrona');
});
