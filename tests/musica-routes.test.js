const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('zlib');
const musicaRouter = require('../main/routes/musica');

function createMockRes() {
  let statusCode = 0;
  let headers = {};
  const chunks = [];
  return {
    writeHead(code, hdrs) {
      statusCode = code;
      headers = Object.assign({}, hdrs);
    },
    end(buf) {
      if (buf !== undefined && buf !== null) {
        chunks.push(Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf), 'utf8'));
      }
    },
    get statusCode() { return statusCode; },
    get headers() { return headers; },
    get bodyBuffer() { return Buffer.concat(chunks); }
  };
}

function makeTracks(count, prefix = 'Track') {
  return Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    title: `${prefix} ${i + 1}`,
    artist: `Artist ${i + 1}`,
    album: 'Album Teste Long Name For Compression Ratio Validation',
    cover: '/api/cover?u=https%3A%2F%2Fcdn-images.dzcdn.net%2Fimages%2Fcover%2Fabc%2F250x250.jpg',
    fullStreamUrl: `/api/stream-audio?ppl=token_${i + 1}_abcdefghijklmnopqrstuvwxyz`
  }));
}

test('routes/musica comprime JSON com Brotli em /api/playlist-tracks, /api/dj-chat e /api/all', async () => {
  const bigTracks = makeTracks(25);
  const ctxBase = {
    getOrCreateClientSession: () => ({ djChatHistory: [], playedTrackTitles: new Set() }),
    getDeezerPlaylistTracks: async () => ({ success: true, title: 'Mix Rock', tracks: bigTracks }),
    chatDjPapaleguas: async () => ({ success: true, playMusic: true, reply: 'Soltando o som!', results: bigTracks }),
    searchDeezerAll: async (q) => ({ success: true, results: bigTracks.map(t => ({ ...t, itemType: 'track', query: q })) })
  };

  for (const [pathname, query, method, body] of [
    ['/api/playlist-tracks', '?id=9991', 'GET', {}],
    ['/api/dj-chat', '', 'POST', { userMessage: 'toca rock', country: 'BR' }],
    ['/api/all', '?q=rock', 'GET', {}]
  ]) {
    const req = { method, headers: { 'accept-encoding': 'br, gzip' } };
    const res = createMockRes();
    const handled = await musicaRouter.handle(req, res, {
      ...ctxBase,
      reqUrl: new URL(`http://127.0.0.1:8080${pathname}${query}`),
      pathname,
      body
    });
    assert.equal(handled, true);
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['Content-Encoding'], 'br');
    assert.equal(res.headers['X-Content-Type-Options'], 'nosniff');
    const decoded = JSON.parse(zlib.brotliDecompressSync(res.bodyBuffer).toString('utf8'));
    assert.equal(decoded.success, true);
  }
});

test('routes/musica /api/all resolve localidade e isola cache quando query esta vazia', async () => {
  const seenQueries = [];
  const ctx = {
    searchDeezerAll: async (q) => {
      seenQueries.push(q);
      return { success: true, results: makeTracks(2, q || 'br') };
    }
  };

  const reqUs = { method: 'GET', headers: { 'cf-ipcountry': 'US' } };
  const resUs = createMockRes();
  await musicaRouter.handle(reqUs, resUs, {
    ...ctx,
    reqUrl: new URL('http://127.0.0.1:8080/api/all'),
    pathname: '/api/all',
    body: {}
  });
  const bodyUs = JSON.parse(resUs.bodyBuffer.toString('utf8'));
  assert.equal(bodyUs.detectedCountry, 'US');
  assert.equal(seenQueries[0], 'top hits usa billboard');

  const reqBr = { method: 'GET', headers: { 'cf-ipcountry': 'BR' } };
  const resBr = createMockRes();
  await musicaRouter.handle(reqBr, resBr, {
    ...ctx,
    reqUrl: new URL('http://127.0.0.1:8080/api/all'),
    pathname: '/api/all',
    body: {}
  });
  const bodyBr = JSON.parse(resBr.bodyBuffer.toString('utf8'));
  assert.equal(bodyBr.detectedCountry, 'BR');
  assert.equal(seenQueries[1], '');
});

test('routes/musica /api/recommendations registra faixas tocadas na sessao mesmo no hit do recFastCache', async () => {
  const session = { djChatHistory: [], playedTrackTitles: new Set() };
  let upstreamCalls = 0;
  const ctx = {
    getOrCreateClientSession: () => session,
    getAiMusicRecommendations: async () => {
      upstreamCalls += 1;
      return { success: true, summary: 'Hits', results: makeTracks(3, 'CacheHitTest') };
    }
  };

  const req1 = { method: 'POST', headers: { 'cf-ipcountry': 'PT', 'accept-encoding': 'identity' } };
  const res1 = createMockRes();
  await musicaRouter.handle(req1, res1, {
    ...ctx,
    reqUrl: new URL('http://127.0.0.1:8080/api/recommendations'),
    pathname: '/api/recommendations',
    body: { country: 'PT' }
  });
  assert.equal(upstreamCalls, 1);

  const session2 = { djChatHistory: [], playedTrackTitles: new Set() };
  const req2 = { method: 'POST', headers: { 'cf-ipcountry': 'PT', 'accept-encoding': 'identity' } };
  const res2 = createMockRes();
  await musicaRouter.handle(req2, res2, {
    ...ctx,
    getOrCreateClientSession: () => session2,
    reqUrl: new URL('http://127.0.0.1:8080/api/recommendations'),
    pathname: '/api/recommendations',
    body: { country: 'PT' }
  });
  assert.equal(upstreamCalls, 1, 'Segunda chamada deve reutilizar recFastCache');
  assert.equal(session2.playedTrackTitles.size, 3, 'Hit do cache também deve popular playedTrackTitles da sessão');
});

test('routes/musica /api/recommendations isola recFastCache de playedTrackTitles por sessao', async () => {
  const dirtySession = {
    djChatHistory: [],
    playedTrackTitles: new Set(['track 1', 'track 2', 'track 3', 'track 4', 'track 5', 'track 6'])
  };
  const cleanSession = { djChatHistory: [], playedTrackTitles: new Set() };
  const midSession = { djChatHistory: [], playedTrackTitles: new Set(['track 1', 'track 2', 'track 3']) };
  let upstreamCalls = 0;

  const ctx = {
    getOrCreateClientSession: (cid) => (cid === 'dirty' ? dirtySession : (cid === 'mid' ? midSession : cleanSession)),
    getAiMusicRecommendations: async (_q, _cat, exclude) => {
      upstreamCalls += 1;
      const exSet = new Set((exclude || []).map((t) => String(t).toLowerCase()));
      const all = makeTracks(12, 'Track').filter((t) => !exSet.has(t.title.toLowerCase()));
      return { success: true, summary: 'Hits', results: all };
    }
  };

  // 1) Sessão com histórico prévio não pode poluir o recFastCache compartilhado no cache miss
  const reqDirty = { method: 'POST', headers: { 'x-client-id': 'dirty', 'cf-ipcountry': 'ES', 'accept-encoding': 'identity' } };
  const resDirty = createMockRes();
  await musicaRouter.handle(reqDirty, resDirty, {
    ...ctx,
    reqUrl: new URL('http://127.0.0.1:8080/api/recommendations'),
    pathname: '/api/recommendations',
    body: { country: 'ES', category: 'pop' }
  });
  const bodyDirty = JSON.parse(resDirty.bodyBuffer.toString('utf8'));
  assert.equal(bodyDirty.results.length, 6);

  // 2) Sessão limpa deve receber todas as 12 faixas sem herdar exclusões da primeira sessão e popular o cache limpo
  const reqClean = { method: 'POST', headers: { 'x-client-id': 'clean', 'cf-ipcountry': 'ES', 'accept-encoding': 'identity' } };
  const resClean = createMockRes();
  await musicaRouter.handle(reqClean, resClean, {
    ...ctx,
    reqUrl: new URL('http://127.0.0.1:8080/api/recommendations'),
    pathname: '/api/recommendations',
    body: { country: 'ES', category: 'pop' }
  });
  const bodyClean = JSON.parse(resClean.bodyBuffer.toString('utf8'));
  assert.equal(upstreamCalls, 2);
  assert.equal(bodyClean.results.length, 12);

  // 3) Sessão com histórico parcial filtra o hit do recFastCache sem chamar upstream quando sobram >= 6 inéditas
  const reqMid = { method: 'POST', headers: { 'x-client-id': 'mid', 'cf-ipcountry': 'ES', 'accept-encoding': 'identity' } };
  const resMid = createMockRes();
  await musicaRouter.handle(reqMid, resMid, {
    ...ctx,
    reqUrl: new URL('http://127.0.0.1:8080/api/recommendations'),
    pathname: '/api/recommendations',
    body: { country: 'ES', category: 'pop' }
  });
  const bodyMid = JSON.parse(resMid.bodyBuffer.toString('utf8'));
  assert.equal(upstreamCalls, 2, 'Hit filtrado deve evitar chamada upstream quando sobram >= 6 faixas inéditas');
  assert.equal(bodyMid.results.length, 9);
  assert.equal(resMid.headers['Cache-Control'], undefined, 'Resposta filtrada por sessão não deve enviar Cache-Control público');

  // 4) Sessão exaurida (todas as 12 faixas já tocadas) cai para upstream em vez de repetir faixas
  const reqDirty2 = { method: 'POST', headers: { 'x-client-id': 'dirty', 'cf-ipcountry': 'ES', 'accept-encoding': 'identity' } };
  const resDirty2 = createMockRes();
  await musicaRouter.handle(reqDirty2, resDirty2, {
    ...ctx,
    reqUrl: new URL('http://127.0.0.1:8080/api/recommendations'),
    pathname: '/api/recommendations',
    body: { country: 'ES', category: 'pop' }
  });
  const bodyDirty2 = JSON.parse(resDirty2.bodyBuffer.toString('utf8'));
  assert.equal(upstreamCalls, 3);
  assert.equal(bodyDirty2.results.length, 0);
});
