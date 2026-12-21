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
