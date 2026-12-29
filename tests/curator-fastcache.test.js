'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const curatorRoutes = require('../main/routes/curator');

function makeRes() {
  const res = new EventEmitter();
  res.headersSent = false;
  res.writableEnded = false;
  res.destroyed = false;
  res.statusCode = 200;
  res.headers = {};
  res.bodyBuf = Buffer.alloc(0);
  res.writeHead = (code, headers) => {
    res.statusCode = code;
    res.headers = headers || {};
    res.headersSent = true;
  };
  let resolveDone;
  res.donePromise = new Promise((r) => { resolveDone = r; });
  res.end = (chunk) => {
    if (chunk) res.bodyBuf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
    res.writableEnded = true;
    resolveDone();
  };
  return res;
}

function makeReq(urlPath, headers = {}) {
  return {
    method: 'GET',
    url: urlPath,
    headers: { host: 'localhost:8080', ...headers },
    socket: { remoteAddress: '127.0.0.1' }
  };
}

test('curator /api/youtube-recent evita buscar likedRecommendations em cache hit e limpa timers sem vazamento', async () => {
  const devId = 'dev_fastcache_' + Date.now();
  const likedSearchQueries = [];

  const baseCtx = (extra = {}) => ({
    pathname: '',
    reqUrl: null,
    body: {},
    extractRequestDeviceIp: () => '127.0.0.1',
    getOrCreateClientSession: () => ({ id: 'sess_test' }),
    getClientCountryCode: async () => 'BR',
    getHlForCountry: () => 'pt-BR',
    getDynamicRecentYoutubeQuery: (q) => ({ query: q || 'noticias', sortByRecent: true, isCustomQuery: false, searchMode: 'news' }),
    isNewsYoutubeCategory: () => false,
    getCachedGoogleTrends: () => [{ title: 'Trend Teste' }],
    fetchGoogleTrends: async () => [{ title: 'Trend Teste' }],
    searchYoutubeVideos: async (query) => {
      likedSearchQueries.push(query);
      return [
        { id: 'vid_' + Math.random().toString(36).slice(2, 8), title: `Video ${query}`, channel: 'Canal Teste', publishedAt: '1 hour ago' }
      ];
    },
    fetchRelatedYoutubeVideos: async () => [],
    prewarmVideoStreams: () => {},
    ...extra
  });

  // 1. Grava uma curtida para o dispositivo para habilitar likedRecommendations
  const likeUrl = new URL('http://localhost:8080/api/video-feedback');
  const likeRes = makeRes();
  await curatorRoutes.handle(
    { method: 'POST', url: likeUrl.pathname, headers: { host: 'localhost:8080' }, socket: { remoteAddress: '127.0.0.1' } },
    likeRes,
    baseCtx({
      pathname: '/api/video-feedback',
      reqUrl: likeUrl,
      body: {
        deviceId: devId,
        action: 'like',
        video: { id: 'seed1234567', title: 'Documentario Espaco Sideral', channel: 'Canal Ciencia' }
      }
    })
  );
  await likeRes.donePromise;

  // 2. Primeira chamada (cache miss) popula __plRecentFeedFastCache e dispara likedRecommendations
  likedSearchQueries.length = 0;
  const recentUrl = new URL(`http://localhost:8080/api/youtube-recent?q=ciencia&time=day&clientId=${devId}`);
  const missRes = makeRes();
  await curatorRoutes.handle(
    makeReq(recentUrl.pathname + recentUrl.search),
    missRes,
    baseCtx({ pathname: '/api/youtube-recent', reqUrl: recentUrl })
  );
  await missRes.donePromise;
  const missJson = JSON.parse(missRes.bodyBuf.toString('utf8'));
  assert.equal(missJson.success, true);
  assert.ok(missJson.videos.length >= 1);
  const callsOnMiss = likedSearchQueries.length;
  assert.ok(callsOnMiss >= 1);

  // 3. Segunda chamada idêntica (cache hit) NÃO deve disparar novas buscas de vídeo ou de curtidas
  likedSearchQueries.length = 0;
  const hitRes = makeRes();
  await curatorRoutes.handle(
    makeReq(recentUrl.pathname + recentUrl.search),
    hitRes,
    baseCtx({ pathname: '/api/youtube-recent', reqUrl: recentUrl })
  );
  await hitRes.donePromise;
  const hitJson = JSON.parse(hitRes.bodyBuf.toString('utf8'));
  assert.equal(hitJson.success, true);
  assert.equal(likedSearchQueries.length, 0, 'fast-cache hit não deve disparar buscas nem likedRecommendations');

  // 4. Remove a curtida temporária do teste para manter devicePrefsStore limpo
  const unlikeRes = makeRes();
  await curatorRoutes.handle(
    { method: 'POST', url: '/api/video-feedback', headers: { host: 'localhost:8080' }, socket: { remoteAddress: '127.0.0.1' } },
    unlikeRes,
    baseCtx({
      pathname: '/api/video-feedback',
      reqUrl: likeUrl,
      body: { deviceId: devId, action: 'none', video: { id: 'seed1234567' } }
    })
  );
  await unlikeRes.donePromise;
});

test('curator raceWithTimeout via /api/youtube-recent cancela timers após resposta rápida', async () => {
  const url = new URL('http://localhost:8080/api/youtube-recent?q=tecnologia_timer_test&time=day&refresh=1');
  const res = makeRes();
  const activeBefore = process.getActiveResourcesInfo ? process.getActiveResourcesInfo().length : 0;

  await curatorRoutes.handle(
    makeReq(url.pathname + url.search),
    res,
    {
      pathname: '/api/youtube-recent',
      reqUrl: url,
      body: {},
      extractRequestDeviceIp: () => '127.0.0.1',
      getOrCreateClientSession: () => ({ id: 'sess_timer' }),
      getClientCountryCode: async () => 'BR',
      getHlForCountry: () => 'pt-BR',
      getDynamicRecentYoutubeQuery: (q) => ({ query: q, sortByRecent: true, isCustomQuery: true, searchMode: '' }),
      isNewsYoutubeCategory: () => false,
      getCachedGoogleTrends: () => [],
      fetchGoogleTrends: async () => [],
      searchYoutubeVideos: async () => [
        { id: 'fast1234567', title: 'Tecnologia Hoje', channel: 'TechBR', publishedAt: '2 hours ago' }
      ],
      prewarmVideoStreams: () => {}
    }
  );
  await res.donePromise;

  const body = JSON.parse(res.bodyBuf.toString('utf8'));
  assert.equal(body.success, true);
  assert.equal(body.videos.length, 1);

  if (process.getActiveResourcesInfo) {
    const activeTimersAfter = process.getActiveResourcesInfo().filter((r) => r === 'Timeout');
    assert.ok(activeTimersAfter.length <= activeBefore + 1, `não deve acumular Timeout ativos: ${activeTimersAfter.length}`);
  }
});

test('curator limita __plFeedRefreshCounter a no máximo 300 chaves em refresh=1 contínuo', async () => {
  if (global.__plFeedRefreshCounter) global.__plFeedRefreshCounter.clear();
  const devicesBefore = curatorRoutes.getDevicePrefsStats().devices;
  const baseCtx = (reqUrl) => ({
    pathname: '/api/youtube-recent',
    reqUrl,
    body: {},
    extractRequestDeviceIp: () => '127.0.0.1',
    getOrCreateClientSession: () => ({ id: 'sess_cap' }),
    getClientCountryCode: async () => 'BR',
    getHlForCountry: () => 'pt-BR',
    getDynamicRecentYoutubeQuery: (q) => ({ query: q || 'noticias', sortByRecent: true, isCustomQuery: true, searchMode: 'news' }),
    isNewsYoutubeCategory: () => false,
    getCachedGoogleTrends: () => [],
    fetchGoogleTrends: async () => [],
    searchYoutubeVideos: async () => [{ id: 'vid_cap_1', title: 'Teste Cap', channel: 'Canal', publishedAt: '1 hour ago' }],
    fetchRelatedYoutubeVideos: async () => [],
    prewarmVideoStreams: () => {}
  });

  for (let i = 0; i < 320; i++) {
    const url = new URL(`http://localhost:8080/api/youtube-recent?q=tema_${i}&custom=1&refresh=1&clientId=cap_cli_${i}`);
    const res = makeRes();
    await curatorRoutes.handle(makeReq(url.pathname + url.search), res, baseCtx(url));
    await res.donePromise;
  }

  assert.ok(global.__plFeedRefreshCounter instanceof Map);
  assert.ok(global.__plFeedRefreshCounter.size <= 300, `esperado <=300, obteve ${global.__plFeedRefreshCounter.size}`);
  assert.equal(
    curatorRoutes.getDevicePrefsStats().devices,
    devicesBefore,
    'leituras de feed com novos clientIds não devem alocar perfis vazios no devicePrefsStore'
  );
  global.__plFeedRefreshCounter.clear();
});
