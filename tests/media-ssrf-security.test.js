'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const EventEmitter = require('node:events');

const nativeCore = require('../main/native-core');
const youtubeRoutes = require('../main/routes/youtube');

function mockReq({ method = 'GET', url = '/', headers = {} } = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = headers;
  req.socket = { remoteAddress: '127.0.0.1' };
  return req;
}

function mockRes() {
  const res = new EventEmitter();
  res.statusCode = 200;
  res.headers = {};
  res.headersSent = false;
  res.writableEnded = false;
  res.bodyChunks = [];
  res.writeHead = (code, hdrs = {}) => {
    res.statusCode = code;
    res.headers = { ...res.headers, ...hdrs };
    res.headersSent = true;
  };
  res.write = (chunk) => {
    res.bodyChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk || '')));
    return true;
  };
  res.end = (chunk) => {
    if (chunk !== undefined && chunk !== null) res.write(chunk);
    res.writableEnded = true;
    res.emit('finish');
  };
  res.getJson = () => JSON.parse(Buffer.concat(res.bodyChunks).toString('utf8'));
  return res;
}

async function testValidateSafePublicMediaUrl(rawUrl) {
  let target;
  try {
    target = new URL(String(rawUrl || ''));
  } catch (e) {
    return null;
  }
  if (!/^https?:$/i.test(target.protocol)) return null;
  if (!nativeCore.isSafeProxyHost(target.hostname)) return null;
  const dnsCheck = await nativeCore.resolveAndValidateProxyHost(target.hostname, {
    failClosedOnDnsError: true,
    lookup: (host, _opts, cb) => {
      if (host === 'rebind-local.example.com') {
        return cb(null, [{ address: '127.0.0.1', family: 4 }]);
      }
      return cb(null, [{ address: '93.184.216.34', family: 4 }]);
    }
  });
  return dnsCheck && dnsCheck.ok ? target : null;
}

test('routes/youtube.js bloqueia URLs internas, DNS rebinding e protocolos perigosos em todas rotas /api/media/*', async () => {
  const dangerousUrls = [
    'http://127.0.0.1:8080/api/ping',
    'http://localhost:8080/api/papaleguas/system-resources',
    'http://127.0.0.1.nip.io:8080/api/ping',
    'http://localtest.me:8080/api/ping',
    'http://169.254.169.254.sslip.io/latest/meta-data/',
    'http://192.168.1.1/admin',
    'http://[::1]:8080/',
    'http://rebind-local.example.com/video.mp4',
    'file:///etc/passwd',
    'ftp://127.0.0.1/secret'
  ];

  const endpoints = [
    '/api/media/download',
    '/api/media/download-job',
    '/api/media/download-stream',
    '/api/media/play-url'
  ];

  let invokedDownstream = false;
  const ctxBase = {
    validateSafePublicMediaUrl: testValidateSafePublicMediaUrl,
    downloadMediaFile: async () => {
      invokedDownstream = true;
      return { url: '/api/media/file/ok.mp4' };
    },
    startMediaDownloadJob: () => {
      invokedDownstream = true;
      return { jobId: 'job_test' };
    },
    resolvePlayableMediaUrl: async () => {
      invokedDownstream = true;
      return { success: true, streamUrl: 'https://example.com/v.mp4' };
    }
  };

  for (const endpoint of endpoints) {
    for (const badUrl of dangerousUrls) {
      const reqUrl = new URL(`http://localhost:8080${endpoint}?url=${encodeURIComponent(badUrl)}`);
      const req = mockReq({ method: 'GET', url: reqUrl.pathname + reqUrl.search });
      const res = mockRes();
      const handled = await youtubeRoutes.handle(req, res, {
        ...ctxBase,
        pathname: endpoint,
        reqUrl,
        body: {}
      });
      assert.equal(handled, true, `${endpoint} deve tratar ${badUrl}`);
      assert.equal(res.statusCode, 403, `${endpoint} deve retornar 403 para ${badUrl}`);
      const payload = res.getJson();
      assert.equal(payload.success, false);
    }
  }
  assert.equal(invokedDownstream, false, 'Nenhum motor yt-dlp/download deve ser acionado para URL bloqueada');
});

test('routes/youtube.js libera IDs do YouTube, buscas e URLs públicas legítimas', async () => {
  let lastJobArg = null;
  let lastPlayArg = null;
  const ctx = {
    validateSafePublicMediaUrl: testValidateSafePublicMediaUrl,
    startMediaDownloadJob: (url) => {
      lastJobArg = url;
      return { jobId: 'job_ok_1' };
    },
    resolvePlayableMediaUrl: async (url) => {
      lastPlayArg = url;
      return { success: true, streamUrl: 'https://cdn.example.com/video.mp4', streamType: 'mp4' };
    }
  };

  const jobUrl = new URL('http://localhost:8080/api/media/download-job?url=dQw4w9WgXcQ&format=mp4');
  const jobRes = mockRes();
  await youtubeRoutes.handle(mockReq({ url: jobUrl.pathname + jobUrl.search }), jobRes, {
    ...ctx,
    pathname: '/api/media/download-job',
    reqUrl: jobUrl,
    body: {}
  });
  assert.equal(jobRes.statusCode, 200);
  assert.equal(jobRes.getJson().jobId, 'job_ok_1');
  assert.equal(lastJobArg, 'dQw4w9WgXcQ');

  const pubUrl = new URL('http://localhost:8080/api/media/play-url?url=https%3A%2F%2Fexample.com%2Fwatch');
  const pubRes = mockRes();
  await youtubeRoutes.handle(mockReq({ url: pubUrl.pathname + pubUrl.search }), pubRes, {
    ...ctx,
    pathname: '/api/media/play-url',
    reqUrl: pubUrl,
    body: {}
  });
  assert.equal(pubRes.statusCode, 200);
  assert.equal(pubRes.getJson().success, true);
  assert.equal(lastPlayArg, 'https://example.com/watch');
});

test('main/server.js aplica validação DNS/socket anti-SSRF em /api/external-video-stream, resolvePlayableMediaUrl e downloadMediaFile', () => {
  const serverCode = fs.readFileSync(path.join(__dirname, '../main/server.js'), 'utf8');
  assert.ok(serverCode.includes('async function inspectSafePublicMediaUrl('), 'inspectSafePublicMediaUrl deve existir em server.js');
  assert.ok(serverCode.includes('async function validateSafePublicMediaUrl('), 'validateSafePublicMediaUrl deve existir em server.js');
  assert.ok(serverCode.includes('const urlCheck = await inspectSafePublicMediaUrl(rawTargetUrl);'), '/api/external-video-stream deve validar DNS antes de conectar');
  assert.ok(serverCode.includes('nativeCore.createSafeSocketLookup()'), '/api/external-video-stream e fetchJsonDirectFast devem usar createSafeSocketLookup');
  assert.ok(serverCode.includes('if (m3u8Overflow) return failStream(413'), '/api/external-video-stream deve abortar manifesto HLS acima do limite sem retornar 200 truncado');
  assert.ok(serverCode.includes('clearConnectTimeout();') && serverCode.includes('detachAbortListeners();'), '/api/external-video-stream deve limpar timeout TTFB e listeners close entre redirects e streaming');
  assert.ok(serverCode.includes("if (req.method === 'HEAD')") && serverCode.includes('Buffer.concat(m3u8Chunks).toString(\'utf8\')'), '/api/external-video-stream deve responder HEAD sem corpo e decodificar M3U8 com Buffer.concat');
  assert.ok(serverCode.includes("args.push('--', targetUrl);"), 'downloadMediaFile deve separar opções de yt-dlp com --');
  assert.ok(serverCode.includes('const openUpstreamStream = async (targetUrl, redirectHop = 0) =>'), 'handleAudioStreamingProxy deve usar openUpstreamStream para seguir redirecionamentos');
  assert.ok(serverCode.includes('if (statusCode >= 300 && statusCode < 400 && proxyRes.headers.location && redirectHop < 4)'), 'handleAudioStreamingProxy deve seguir redirects 30x do CDN com limite de hops');
  assert.ok(serverCode.includes('if (redirectHop > 0) {\n          const urlCheck = await inspectSafePublicMediaUrl(targetUrl);'), 'handleAudioStreamingProxy deve validar redirects contra SSRF com inspectSafePublicMediaUrl');
});
