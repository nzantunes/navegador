'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const searchTurbo = require('../main/search-turbo');

test('buildSemanticSearchKey preserva equivalência semântica PT-BR e remove pontuação final', () => {
  const k1 = searchTurbo.buildSemanticSearchKey('Como fazer bolo de chocolate?', false, 'all');
  const k2 = searchTurbo.buildSemanticSearchKey('bolo de chocolate', false, 'all');
  assert.equal(k1, 'search_v2:all:dir:bolo chocolate');
  assert.equal(k1, k2);

  const kAccent = searchTurbo.buildSemanticSearchKey('Ação São Paulo.', true, 'web');
  assert.equal(kAccent, 'search_v2:web:tor:acao sao paulo');
});

test('buildSemanticSearchKey evita colisão entre scripts não-latinos, operadores e símbolos técnicos', () => {
  const jp1 = searchTurbo.buildSemanticSearchKey('東京 天気', false, 'all');
  const jp2 = searchTurbo.buildSemanticSearchKey('大阪 天気', false, 'all');
  assert.notEqual(jp1, jp2);
  assert.ok(jp1.endsWith(':東京 天気'));

  const ru1 = searchTurbo.buildSemanticSearchKey('новости дня', false, 'all');
  const ru2 = searchTurbo.buildSemanticSearchKey('погода завтра', false, 'all');
  assert.notEqual(ru1, ru2);

  const cpp = searchTurbo.buildSemanticSearchKey('c++', false, 'all');
  const cs = searchTurbo.buildSemanticSearchKey('c#', false, 'all');
  const c = searchTurbo.buildSemanticSearchKey('c', false, 'all');
  assert.equal(new Set([cpp, cs, c]).size, 3);

  const mathKeys = ['10+5', '10-5', '10*5', '10/5'].map((q) => searchTurbo.buildSemanticSearchKey(q, false, 'all'));
  assert.equal(new Set(mathKeys).size, 4);

  const siteOp = searchTurbo.buildSemanticSearchKey('site:github.com react', false, 'all');
  const plain = searchTurbo.buildSemanticSearchKey('react', false, 'all');
  assert.notEqual(siteOp, plain);
  assert.ok(siteOp.includes('site:github.com'));

  const excl = searchTurbo.buildSemanticSearchKey('-pdf python', false, 'all');
  const incl = searchTurbo.buildSemanticSearchKey('pdf python', false, 'all');
  assert.notEqual(excl, incl);
});

test('buildSemanticSearchKey retorna string vazia para consulta sem tokens válidos', () => {
  assert.equal(searchTurbo.buildSemanticSearchKey('???', false, 'all'), '');
  assert.equal(searchTurbo.buildSemanticSearchKey('...', false, 'all'), '');
  assert.equal(searchTurbo.buildSemanticSearchKey('', false, 'all'), '');
});

test('sortByRrfAndCoverage ordena de forma idêntica a computeRrfAndCoverageScore em O(N) chamadas', () => {
  const tokens = ['receita', 'bolo', 'chocolate'];
  const q = 'receita bolo chocolate';
  const items = [
    { title: 'Receita simples', snippet: 'algo generico', url: 'https://a.com/1', rrfScore: 0.02 },
    { title: 'Receita de Bolo de Chocolate', snippet: 'bolo de chocolate fofinho', url: 'https://b.com/2', rrfScore: 0.03 },
    { title: 'Bolo caseiro', snippet: 'sem cobertura', url: 'https://c.com/3', rrfScore: 0.01 },
    { title: 'Receita Bolo Chocolate Fácil', snippet: 'receita bolo chocolate', url: 'https://d.com/4', rrfScore: 0.025 }
  ];
  let calls = 0;
  const baseFn = (it) => {
    calls += 1;
    return (it.title || '').length * 0.1;
  };
  const expected = items
    .map((it) => ({ url: it.url, sc: searchTurbo.computeRrfAndCoverageScore(it, tokens, q, baseFn) }))
    .sort((a, b) => b.sc - a.sc)
    .map((x) => x.url);

  calls = 0;
  const copy = items.slice();
  const sorted = searchTurbo.sortByRrfAndCoverage(copy, tokens, q, baseFn);
  assert.equal(calls, items.length);
  assert.deepEqual(sorted.map((x) => x.url), expected);
});

test('buscas respeitam Tor por sessão/parâmetro sem serem anuladas por isAppTorEnabled()', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const serverSrc = fs.readFileSync(path.join(__dirname, '../main/server.js'), 'utf8');
  assert.match(serverSrc, /function resolveEffectiveTor\(useTor\)/);
  assert.doesNotMatch(serverSrc, /Boolean\(\s*(?:\(\s*)?useTor[^;\n]*&&\s*isAppTorEnabled\(\)/);
  assert.match(serverSrc, /searchTopicImages\(q,\s*isTorRoutingEnabled\(clientSession\)/);
  assert.match(serverSrc, /searchTopicVideos\(q,\s*limit,\s*page,\s*isTorRoutingEnabled\(clientSession\)/);
});

test('buscas, sugestões, APIs abertas e prévias preservam WARP/Tor sem vazamento de IP direto', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const serverSrc = fs.readFileSync(path.join(__dirname, '../main/server.js'), 'utf8');
  assert.match(serverSrc, /function getPrivacyOutboundAgent\(useTor,\s*hostname = ''\)/);
  assert.match(serverSrc, /searchOpenKnowledgeApis\(q,\s*\{[\s\S]{0,120}agent:\s*getPrivacyOutboundAgent\(viaTor\)/);
  assert.match(serverSrc, /searchPublicIpCameras\(q,\s*24,\s*0,\s*null,\s*getPrivacyOutboundAgent\(torOn\)\)/);
  assert.match(serverSrc, /safe\(fetchSuggestPhrases\(q,\s*torOn\),\s*\[\]\)/);
  assert.doesNotMatch(serverSrc, /safe\(fetchSuggestPhrases\(q,\s*false\)/);
  assert.match(serverSrc, /fetchWikiTopicSummary\(q,\s*useTor\)/);
  assert.match(serverSrc, /searchGoogleNewsRss\(q,\s*2,\s*useTor\)/);
  assert.match(serverSrc, /getPrivacyOutboundAgent\(useTor,\s*'api\.duckduckgo\.com'\)/);
  assert.match(serverSrc, /getPrivacyOutboundAgent\(torOn,\s*source\.hostname\)/);
});

test('runSearchQuorumRace registra falha de timeout no circuit breaker apenas ao estourar hardTimeoutMs', async () => {
  const hungEngine = 'test_hung_engine_' + Date.now();
  const slowEngine = 'test_slow_grace_' + Date.now();
  const fastA = 'test_fast_a_' + Date.now();
  const fastB = 'test_fast_b_' + Date.now();

  // 1) Quando estoura hardTimeoutMs, motor pendente deve acumular quorum_timeout e abrir cooldown após 3 falhas
  for (let i = 0; i < 3; i++) {
    await searchTurbo.runSearchQuorumRace([
      { name: hungEngine, alwaysRun: true, fn: () => new Promise(() => {}) }
    ], { minEngines: 1, minPrimaryEngines: 1, minItems: 1, graceMs: 10, hardTimeoutMs: 25 });
  }
  const healthAfterHard = searchTurbo.getEngineHealthSummary();
  assert.equal(healthAfterHard[hungEngine].healthy, false);
  assert.equal(healthAfterHard[hungEngine].lastError, 'quorum_timeout');

  // 2) Quando encerra cedo via graceMs, motor mais lento NÃO deve ser penalizado com quorum_timeout
  await searchTurbo.runSearchQuorumRace([
    { name: fastA, alwaysRun: true, fn: async () => [{ url: 'https://a.example', title: 'A' }] },
    { name: fastB, alwaysRun: true, fn: async () => [{ url: 'https://b.example', title: 'B' }] },
    { name: slowEngine, alwaysRun: true, fn: () => new Promise((r) => setTimeout(() => r([{ url: 'https://c.example', title: 'C' }]), 80)) }
  ], { minEngines: 2, minPrimaryEngines: 1, minItems: 2, graceMs: 15, hardTimeoutMs: 200 });
  const healthAfterGrace = searchTurbo.getEngineHealthSummary();
  assert.equal(healthAfterGrace[slowEngine], undefined);
});

test('fetchBrowserText segue redirect HTTP/2 sem ser cancelado por session.close() e respeita maxBytes em HTTP/1.1', async () => {
  const http = require('node:http');
  const { EventEmitter } = require('node:events');

  let finalHits = 0;
  const server = http.createServer((req, res) => {
    if (req.url === '/redir') {
      res.writeHead(302, { Location: '/final' });
      res.end();
      return;
    }
    if (req.url === '/final') {
      finalHits += 1;
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('OK_FINAL_BODY');
      return;
    }
    if (req.url === '/huge') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('X'.repeat(5000));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    let h2Calls = 0;
    const fetcher = searchTurbo.createBrowserHttpFetcher({
      openHttp2Session: async () => {
        h2Calls += 1;
        const session = new EventEmitter();
        session.closed = false;
        session.destroyed = false;
        session.close = () => {
          session.closed = true;
          process.nextTick(() => session.emit('close'));
        };
        session.destroy = () => {
          session.destroyed = true;
          process.nextTick(() => session.emit('close'));
        };
        session.request = (hdrs) => {
          const stream = new EventEmitter();
          stream.closed = false;
          stream.destroyed = false;
          stream.close = () => { stream.closed = true; };
          stream.end = () => {
            process.nextTick(() => {
              if (hdrs[':path'] === '/h2-redir') {
                stream.emit('response', { ':status': 302, location: `http://127.0.0.1:${port}/final` });
                stream.emit('end');
              } else {
                stream.emit('response', { ':status': 200 });
                stream.emit('data', Buffer.from('H2_OK'));
                stream.emit('end');
              }
            });
          };
          return stream;
        };
        return session;
      }
    });

    const redirected = await fetcher.fetchBrowserText(`https://mock.local/h2-redir`, { useTor: false, timeoutMs: 2000 });
    assert.equal(redirected, 'OK_FINAL_BODY');
    assert.equal(h2Calls, 1);
    assert.equal(finalHits, 1);

    const http1Redir = await fetcher.fetchHttpsText({
      protocol: 'http:',
      hostname: '127.0.0.1',
      port,
      path: '/redir',
      method: 'GET'
    }, null, 2000);
    assert.equal(http1Redir, 'OK_FINAL_BODY');

    const capped = await fetcher.fetchHttpsText({
      protocol: 'http:',
      hostname: '127.0.0.1',
      port,
      path: '/huge',
      method: 'GET',
      maxBytes: 120
    }, null, 2000);
    assert.ok(capped.length >= 120 && capped.length <= 5000);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('raceWithTimeout retorna valor dentro do prazo ou fallback no timeout', async () => {
  const ok = await searchTurbo.raceWithTimeout(Promise.resolve('fast'), 200, 'fallback');
  assert.equal(ok, 'fast');
  const slow = await searchTurbo.raceWithTimeout(new Promise(() => {}), 20, 'fallback');
  assert.equal(slow, 'fallback');
});

test('fetchBrowserText não dispara fallback HTTP/1 redundante após timeout HTTP/2 e preserva fallback em erro rápido', async () => {
  const { EventEmitter } = require('node:events');
  let h1Calls = 0;
  let mode = 'hang';

  const fakeHttps = {
    request(_opts, cb) {
      h1Calls += 1;
      const req = new EventEmitter();
      req.setTimeout = () => {};
      req.destroy = () => {};
      req.write = () => {};
      req.end = () => {
        const res = new EventEmitter();
        res.statusCode = 200;
        res.headers = {};
        res.resume = () => {};
        process.nextTick(() => {
          cb(res);
          res.emit('data', Buffer.from('H1_FALLBACK_OK'));
          res.emit('end');
        });
      };
      return req;
    }
  };

  const fetcher = searchTurbo.createBrowserHttpFetcher({
    https: fakeHttps,
    openHttp2Session: async () => {
      const session = new EventEmitter();
      session.closed = false;
      session.destroyed = false;
      session.close = () => { session.closed = true; };
      session.destroy = () => { session.destroyed = true; };
      session.request = () => {
        const stream = new EventEmitter();
        stream.closed = false;
        stream.destroyed = false;
        stream.close = () => { stream.closed = true; };
        stream.end = () => {
          if (mode === 'error') {
            process.nextTick(() => stream.emit('error', new Error('GOAWAY')));
          }
          // em mode === 'hang', stream nunca responde para testar timeoutMs
        };
        return stream;
      };
      return session;
    }
  });

  const keepAlive = setTimeout(() => {}, 1500);
  try {
    const t0 = Date.now();
    const timedOut = await fetcher.fetchBrowserText('https://mock.local/slow', { useTor: false, timeoutMs: 320 });
    const elapsed = Date.now() - t0;
    assert.equal(timedOut, '');
    assert.equal(h1Calls, 0);
    assert.ok(elapsed < 600, `esperava encerrar perto de 320ms, levou ${elapsed}ms`);

    mode = 'error';
    const recovered = await fetcher.fetchBrowserText('https://mock.local/fast-err', { useTor: false, timeoutMs: 800 });
    assert.equal(recovered, 'H1_FALLBACK_OK');
    assert.equal(h1Calls, 1);
  } finally {
    clearTimeout(keepAlive);
  }
});

test('fetchBrowserText trata RST_STREAM/close prematuro em HTTP/2 e fetchHttpsText trata close abrupto sem travar no timeout', async () => {
  const { EventEmitter } = require('node:events');
  let h1Mode = 'ok';
  let passedBudgetMs = 0;

  const fakeHttps = {
    request(_opts, cb) {
      const req = new EventEmitter();
      req.setTimeout = () => {};
      req.destroy = () => {};
      req.write = () => {};
      req.end = () => {
        const res = new EventEmitter();
        res.statusCode = 200;
        res.headers = {};
        res.resume = () => {};
        process.nextTick(() => {
          cb(res);
          if (h1Mode === 'abrupt_close') {
            res.emit('data', Buffer.from('PARCIAL'));
            res.emit('close');
          } else {
            res.emit('data', Buffer.from('H1_AFTER_H2_CLOSE'));
            res.emit('end');
          }
        });
      };
      return req;
    }
  };

  const fetcher = searchTurbo.createBrowserHttpFetcher({
    https: fakeHttps,
    openHttp2Session: async (_target, _useTor, budgetMs) => {
      passedBudgetMs = budgetMs;
      const session = new EventEmitter();
      session.closed = false;
      session.destroyed = false;
      session.close = () => { session.closed = true; };
      session.destroy = () => { session.destroyed = true; };
      session.request = () => {
        const stream = new EventEmitter();
        stream.closed = false;
        stream.destroyed = false;
        stream.close = () => { stream.closed = true; };
        stream.end = () => {
          process.nextTick(() => stream.emit('close'));
        };
        return stream;
      };
      return session;
    }
  });

  const t0 = Date.now();
  const res = await fetcher.fetchBrowserText('https://mock.local/rst-stream', { useTor: false, timeoutMs: 2500 });
  assert.equal(res, 'H1_AFTER_H2_CLOSE');
  assert.ok(passedBudgetMs > 0 && passedBudgetMs <= 2500);
  assert.ok((Date.now() - t0) < 400, 'close prematuro do stream H2 deve encerrar sem aguardar timeout');

  h1Mode = 'abrupt_close';
  const t1 = Date.now();
  const abrupt = await fetcher.fetchHttpsText({ protocol: 'https:', hostname: 'mock.local', path: '/', method: 'GET' }, null, 2000);
  assert.equal(abrupt, '');
  assert.ok((Date.now() - t1) < 400, 'close abrupto em HTTP/1.1 deve encerrar sem aguardar hardTimer');
});
