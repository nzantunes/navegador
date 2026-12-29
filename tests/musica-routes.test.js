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

test('routes/musica aplica single-flight coalescing em /api/playlist-tracks, /api/all e /api/recommendations', async () => {
  let plCalls = 0;
  let allCalls = 0;
  let recCalls = 0;
  const sessions = new Map();
  const getSession = (cid) => {
    if (!sessions.has(cid)) sessions.set(cid, { djChatHistory: [], playedTrackTitles: new Set() });
    return sessions.get(cid);
  };

  const ctx = {
    getOrCreateClientSession: getSession,
    getDeezerPlaylistTracks: async () => {
      plCalls += 1;
      await new Promise((r) => setTimeout(r, 25));
      return { success: true, tracks: makeTracks(4, 'CoalescePL') };
    },
    searchDeezerAll: async () => {
      allCalls += 1;
      await new Promise((r) => setTimeout(r, 25));
      return { success: true, results: makeTracks(4, 'CoalesceAll') };
    },
    getAiMusicRecommendations: async () => {
      recCalls += 1;
      await new Promise((r) => setTimeout(r, 25));
      return { success: true, summary: 'Hits', results: makeTracks(8, 'CoalesceRec') };
    }
  };

  const runBurst = (pathname, query, method, bodyBuilder) => Promise.all(
    Array.from({ length: 4 }, (_, idx) => {
      const req = {
        method,
        headers: { 'x-client-id': `burst-${idx}`, 'cf-ipcountry': 'JP', 'accept-encoding': 'identity' }
      };
      const res = createMockRes();
      return musicaRouter.handle(req, res, {
        ...ctx,
        reqUrl: new URL(`http://127.0.0.1:8080${pathname}${query}`),
        pathname,
        body: bodyBuilder ? bodyBuilder(idx) : {}
      }).then(() => ({ res, body: JSON.parse(res.bodyBuffer.toString('utf8')) }));
    })
  );

  const [plBurst, allBurst, recBurst] = await Promise.all([
    runBurst('/api/playlist-tracks', '?id=778899', 'GET'),
    runBurst('/api/all', '?q=coalesce_rock_unique', 'GET'),
    runBurst('/api/recommendations', '', 'POST', () => ({ country: 'JP', category: 'jpop_burst' }))
  ]);

  assert.equal(plCalls, 1, 'Rajada simultânea em /api/playlist-tracks deve disparar 1 upstream');
  assert.equal(allCalls, 1, 'Rajada simultânea em /api/all deve disparar 1 upstream');
  assert.equal(recCalls, 1, 'Rajada simultânea em /api/recommendations deve disparar 1 upstream');
  assert.equal(plBurst.every((x) => x.res.statusCode === 200 && x.body.tracks.length === 4), true);
  assert.equal(allBurst.every((x) => x.res.statusCode === 200 && x.body.results.length === 4), true);
  assert.equal(recBurst.every((x) => x.res.statusCode === 200 && x.body.results.length === 8), true);
});

test('routes/musica trata falha upstream com HTTP 502 JSON limpo sem derrubar o servidor', async () => {
  const ctx = {
    getOrCreateClientSession: () => ({ djChatHistory: [], playedTrackTitles: new Set() }),
    searchDeezerPlaylists: async () => { throw new Error('deezer timeout'); },
    chatDjPapaleguas: async () => { throw new Error('dj error'); }
  };

  const reqPl = { method: 'GET', headers: { 'cf-ipcountry': 'BR', 'accept-encoding': 'identity' } };
  const resPl = createMockRes();
  await musicaRouter.handle(reqPl, resPl, {
    ...ctx,
    reqUrl: new URL('http://127.0.0.1:8080/api/playlists?q=falha_simulada_991'),
    pathname: '/api/playlists',
    body: {}
  });
  assert.equal(resPl.statusCode, 502);
  const plErr = JSON.parse(resPl.bodyBuffer.toString('utf8'));
  assert.equal(plErr.success, false);
  assert.deepEqual(plErr.results, []);

  const reqDj = { method: 'POST', headers: { 'cf-ipcountry': 'BR', 'accept-encoding': 'identity' } };
  const resDj = createMockRes();
  await musicaRouter.handle(reqDj, resDj, {
    ...ctx,
    reqUrl: new URL('http://127.0.0.1:8080/api/dj-chat'),
    pathname: '/api/dj-chat',
    body: { userMessage: 'toca rock' }
  });
  assert.equal(resDj.statusCode, 502);
  const djErr = JSON.parse(resDj.bodyBuffer.toString('utf8'));
  assert.equal(djErr.success, false);
});

test('routes/musica /api/search aplica SWR, single-flight coalescing, Brotli, clamping e HTTP 502', async () => {
  let calls = 0;
  const seenParams = [];
  const ctx = {
    searchDeezer: async (q, limit, order, index) => {
      calls += 1;
      seenParams.push({ q, limit, order, index });
      await new Promise((r) => setTimeout(r, 20));
      if (q === 'fail_upstream') throw new Error('deezer search error');
      return { success: true, results: makeTracks(25, q || 'trending'), total: 25, nextIndex: index + 25 };
    }
  };

  // Rajada simultânea com parâmetros inválidos (limit=abc, index=-10)
  const burst = await Promise.all(
    Array.from({ length: 4 }, () => {
      const req = { method: 'GET', headers: { 'accept-encoding': 'br, gzip' } };
      const res = createMockRes();
      return musicaRouter.handle(req, res, {
        ...ctx,
        reqUrl: new URL('http://127.0.0.1:8080/api/search?q=%20sertanejo_burst%20&limit=abc&index=-10'),
        pathname: '/api/search',
        body: {}
      }).then(() => res);
    })
  );

  assert.equal(calls, 1, 'Rajada em /api/search deve coalescer em 1 chamada upstream');
  assert.deepEqual(seenParams[0], { q: 'sertanejo_burst', limit: 30, order: 'RANKING', index: 0 });
  assert.equal(burst[0].statusCode, 200);
  assert.equal(burst[0].headers['Content-Encoding'], 'br');
  assert.equal(burst[0].headers['Cache-Control'], 'public, max-age=120');
  const decoded = JSON.parse(zlib.brotliDecompressSync(burst[0].bodyBuffer).toString('utf8'));
  assert.equal(decoded.results.length, 25);

  // Hit imediato do cache SWR sem nova chamada upstream
  const reqHit = { method: 'GET', headers: { 'accept-encoding': 'identity' } };
  const resHit = createMockRes();
  await musicaRouter.handle(reqHit, resHit, {
    ...ctx,
    reqUrl: new URL('http://127.0.0.1:8080/api/search?q=sertanejo_burst&limit=30&index=0'),
    pathname: '/api/search',
    body: {}
  });
  assert.equal(calls, 1, 'Segunda consulta idêntica deve responder do cache SWR');

  // Erro upstream retorna 502 JSON limpo
  const reqErr = { method: 'GET', headers: { 'accept-encoding': 'identity' } };
  const resErr = createMockRes();
  await musicaRouter.handle(reqErr, resErr, {
    ...ctx,
    reqUrl: new URL('http://127.0.0.1:8080/api/search?q=fail_upstream'),
    pathname: '/api/search',
    body: {}
  });
  assert.equal(resErr.statusCode, 502);
  const errBody = JSON.parse(resErr.bodyBuffer.toString('utf8'));
  assert.equal(errBody.success, false);
  assert.deepEqual(errBody.results, []);
});

test('routes/musica nao envia Cache-Control publico quando upstream retorna success=false', async () => {
  const ctx = {
    getDeezerPlaylistTracks: async () => ({ success: false, error: 'Timeout', tracks: [] }),
    searchDeezerPlaylists: async () => ({ success: false, error: 'Timeout', results: [] }),
    searchDeezerAll: async () => ({ success: false, error: 'Timeout', results: [] })
  };

  for (const [pathname, query] of [
    ['/api/playlist-tracks', '?id=nocache_fail_1'],
    ['/api/playlists', '?q=nocache_fail_2'],
    ['/api/all', '?q=nocache_fail_3']
  ]) {
    const req = { method: 'GET', headers: { 'cf-ipcountry': 'BR', 'accept-encoding': 'identity' } };
    const res = createMockRes();
    await musicaRouter.handle(req, res, {
      ...ctx,
      reqUrl: new URL(`http://127.0.0.1:8080${pathname}${query}`),
      pathname,
      body: {}
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['Cache-Control'], undefined, `${pathname} com success=false não deve cachear por 120s`);
    const body = JSON.parse(res.bodyBuffer.toString('utf8'));
    assert.equal(body.success, false);
  }
});

test('routes/musica /api/recommendations reutiliza _cachePool sem reconsultar upstream nem vazar _cachePool no JSON', async () => {
  const session = { djChatHistory: [], playedTrackTitles: new Set() };
  let upstreamCalls = 0;
  const fullPool = makeTracks(48, 'PoolTrack');
  const ctx = {
    getOrCreateClientSession: () => session,
    getAiMusicRecommendations: async () => {
      upstreamCalls += 1;
      const out = { success: true, summary: 'Hits', results: fullPool.slice(0, 24) };
      Object.defineProperty(out, '_cachePool', { value: fullPool, enumerable: false });
      return out;
    }
  };

  const req1 = { method: 'POST', headers: { 'cf-ipcountry': 'JP', 'accept-encoding': 'identity' } };
  const res1 = createMockRes();
  await musicaRouter.handle(req1, res1, {
    ...ctx,
    reqUrl: new URL('http://127.0.0.1:8080/api/recommendations'),
    pathname: '/api/recommendations',
    body: { country: 'JP', category: 'jpop_pool' }
  });
  const body1 = JSON.parse(res1.bodyBuffer.toString('utf8'));
  assert.equal(upstreamCalls, 1);
  assert.equal(body1.results.length, 24);
  assert.equal(body1._cachePool, undefined);

  const req2 = { method: 'POST', headers: { 'cf-ipcountry': 'JP', 'accept-encoding': 'identity' } };
  const res2 = createMockRes();
  await musicaRouter.handle(req2, res2, {
    ...ctx,
    reqUrl: new URL('http://127.0.0.1:8080/api/recommendations'),
    pathname: '/api/recommendations',
    body: { country: 'JP', category: 'jpop_pool' }
  });
  const body2 = JSON.parse(res2.bodyBuffer.toString('utf8'));
  assert.equal(upstreamCalls, 1, 'Segunda chamada do mesmo cliente deve reaproveitar _cachePool de 48 itens sem chamar upstream');
  assert.equal(body2.results.length, 24);
  assert.equal(body2.results[0].title, 'PoolTrack 25');

  const reqHead = { method: 'HEAD', headers: { 'cf-ipcountry': 'JP', 'accept-encoding': 'br' } };
  const resHead = createMockRes();
  await musicaRouter.handle(reqHead, resHead, {
    ...ctx,
    reqUrl: new URL('http://127.0.0.1:8080/api/recommendations'),
    pathname: '/api/recommendations',
    body: { country: 'JP', category: 'jpop_pool' }
  });
  assert.equal(resHead.statusCode, 200);
  assert.equal(resHead.bodyBuffer.length, 0, 'HEAD não deve enviar corpo');
  assert.equal(resHead.headers['Content-Encoding'], undefined, 'HEAD não deve comprimir corpo vazio');
});

test('routes/musica aquece recFastCache via _cachePool mesmo em sessão recorrente e ignora excludeTitles não-array em /api/dj-chat', async () => {
  const returningSession = {
    djChatHistory: [],
    playedTrackTitles: new Set(Array.from({ length: 12 }, (_, i) => `warmtrack ${i + 1}`))
  };
  const freshSession = { djChatHistory: [], playedTrackTitles: new Set() };
  let upstreamCalls = 0;
  const fullPool = makeTracks(48, 'WarmTrack');
  let capturedExclude = null;

  const ctx = {
    getOrCreateClientSession: (cid) => (cid === 'returning' ? returningSession : freshSession),
    getAiMusicRecommendations: async (_q, _cat, exclude) => {
      upstreamCalls += 1;
      const exSet = new Set((exclude || []).map((t) => String(t).toLowerCase()));
      const filtered = fullPool.filter((t) => !exSet.has(t.title.toLowerCase())).slice(0, 24);
      const out = { success: true, summary: 'Hits', results: filtered };
      Object.defineProperty(out, '_cachePool', { value: fullPool, enumerable: false });
      return out;
    },
    chatDjPapaleguas: async (_msg, _hist, exclude) => {
      capturedExclude = exclude;
      return { success: true, playMusic: true, reply: 'Ok', results: makeTracks(2, 'DjSafe') };
    }
  };

  // 1) Sessão recorrente no miss aquece recFastCache com pool limpo (_cachePool)
  const reqRet = { method: 'POST', headers: { 'x-client-id': 'returning', 'cf-ipcountry': 'KR', 'accept-encoding': 'identity' } };
  const resRet = createMockRes();
  await musicaRouter.handle(reqRet, resRet, {
    ...ctx,
    reqUrl: new URL('http://127.0.0.1:8080/api/recommendations'),
    pathname: '/api/recommendations',
    body: { country: 'KR', category: 'kpop_warm' }
  });
  const bodyRet = JSON.parse(resRet.bodyBuffer.toString('utf8'));
  assert.equal(upstreamCalls, 1);
  assert.equal(bodyRet.results[0].title, 'WarmTrack 13');

  // 2) Sessão nova subsequente acerta o recFastCache com as top 24 limpas sem chamar upstream
  const reqFresh = { method: 'POST', headers: { 'x-client-id': 'fresh', 'cf-ipcountry': 'KR', 'accept-encoding': 'identity' } };
  const resFresh = createMockRes();
  await musicaRouter.handle(reqFresh, resFresh, {
    ...ctx,
    reqUrl: new URL('http://127.0.0.1:8080/api/recommendations'),
    pathname: '/api/recommendations',
    body: { country: 'KR', category: 'kpop_warm' }
  });
  const bodyFresh = JSON.parse(resFresh.bodyBuffer.toString('utf8'));
  assert.equal(upstreamCalls, 1, 'Sessão nova deve aproveitar recFastCache aquecido por _cachePool');
  assert.equal(bodyFresh.results.length, 24);
  assert.equal(bodyFresh.results[0].title, 'WarmTrack 1');

  // 3) /api/dj-chat com excludeTitles string não deve espalhar caracteres no array exclude
  const reqDj = { method: 'POST', headers: { 'x-client-id': 'fresh', 'cf-ipcountry': 'BR', 'accept-encoding': 'identity' } };
  const resDj = createMockRes();
  await musicaRouter.handle(reqDj, resDj, {
    ...ctx,
    reqUrl: new URL('http://127.0.0.1:8080/api/dj-chat'),
    pathname: '/api/dj-chat',
    body: { userMessage: 'toca pop', excludeTitles: 'nao_array' }
  });
  assert.equal(resDj.statusCode, 200);
  assert.equal(capturedExclude.includes('n'), false);

  // 4) Socket destruído em erro upstream não lança exceção
  const resDestroyed = {
    headersSent: false,
    writableEnded: false,
    destroyed: true,
    writeHead() { throw new Error('should not write'); },
    end() { throw new Error('should not end'); }
  };
  await musicaRouter.handle(
    { method: 'GET', headers: { 'cf-ipcountry': 'KR' } },
    resDestroyed,
    {
      ...ctx,
      searchDeezerPlaylists: async () => { throw new Error('boom'); },
      reqUrl: new URL('http://127.0.0.1:8080/api/playlists?q=test_err'),
      pathname: '/api/playlists',
      body: {}
    }
  );
});
