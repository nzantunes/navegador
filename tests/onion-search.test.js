'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const onionSearch = require('../main/onion-search');

test('isSafeOnionUrl bloqueia bypass por path/query e esquemas não-HTTP', () => {
  assert.equal(onionSearch.isSafeOnionUrl('http://duckduckgogg42xjoc72x3sjasowoarfbgcmvfimaftt6twagswzczad.onion/'), true);
  assert.equal(onionSearch.isSafeOnionUrl('https://juhanurmih5wuwwkgackgahsvksxtku8bg2ifh5e2z5nbwsufinsuiayd.onion/search'), true);

  assert.equal(onionSearch.isSafeOnionUrl('https://attacker.com/.onion'), false);
  assert.equal(onionSearch.isSafeOnionUrl('https://attacker.com/?q=site.onion'), false);
  assert.equal(onionSearch.isSafeOnionUrl('http://127.0.0.1:8080/health'), false);
  assert.equal(onionSearch.isSafeOnionUrl('file:///etc/passwd?.onion'), false);
  assert.equal(onionSearch.isSafeOnionUrl('http://.onion/'), false);
  assert.equal(onionSearch.isSafeOnionUrl(''), false);
});

test('crawlOnionSublinks rejeita URL não-.onion mesmo contendo substring .onion', async () => {
  const res = await onionSearch.crawlOnionSublinks('https://attacker.com/.onion', 500);
  assert.deepEqual(res, []);
});

test('checkOnionAlive nunca vaza .onion para Tor2Web clearnet em erro ou timeout', async () => {
  const requestedUrls = [];
  const fakeHttp = {
    request(parsedUrl, _opts, _cb) {
      requestedUrls.push(parsedUrl.href);
      const req = new EventEmitter();
      req.destroy = () => {
        // Simula comportamento real do Node: destroy() após timeout emite 'error'
        process.nextTick(() => req.emit('error', new Error('socket hang up')));
      };
      req.end = () => {
        process.nextTick(() => req.emit('timeout'));
      };
      return req;
    }
  };

  const target = 'http://testleakcheck77777777777777777777777777777777777777777ad.onion/';
  const st = await onionSearch.checkOnionAlive(target, 300, {
    skipPplProbe: true,
    agent: { fake: true },
    httpClient: fakeHttp,
    httpsClient: fakeHttp
  });

  assert.equal(st.online, false);
  assert.equal(st.statusCode, 504);
  assert.equal(st.badge, 'Timeout');
  assert.deepEqual(requestedUrls, [target]);

  // Aguarda um tick para garantir que erro pós-timeout não sobrescreva o cache nem vaze fallback
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(onionSearch.getOnionStatusSync(target).statusCode, 504);
});

test('checkOnionAlive bloqueia redirect de .onion para clearnet ou loopback', async () => {
  const requestedUrls = [];
  const fakeHttp = {
    request(parsedUrl, _opts, cb) {
      requestedUrls.push(parsedUrl.href);
      const req = new EventEmitter();
      req.destroy = () => {};
      req.end = () => {
        const res = new EventEmitter();
        res.statusCode = 302;
        res.headers = { location: 'http://127.0.0.1:8080/api/papaleguas/system-resources' };
        res.resume = () => {};
        process.nextTick(() => cb(res));
      };
      return req;
    }
  };

  const target = 'http://redirecttrap7777777777777777777777777777777777777777ad.onion/';
  const st = await onionSearch.checkOnionAlive(target, 500, {
    skipPplProbe: true,
    agent: { fake: true },
    httpClient: fakeHttp,
    httpsClient: fakeHttp
  });

  assert.equal(st.online, false);
  assert.equal(st.badge, 'Redirect Bloqueado');
  assert.deepEqual(requestedUrls, [target]);
});

test('checkOnionAlive segue redirect válido dentro da rede .onion e marca online', async () => {
  const requestedUrls = [];
  const fakeClient = {
    request(parsedUrl, _opts, cb) {
      requestedUrls.push(parsedUrl.href);
      const req = new EventEmitter();
      req.destroy = () => {};
      req.end = () => {
        const res = new EventEmitter();
        if (parsedUrl.protocol === 'http:') {
          res.statusCode = 301;
          res.headers = { location: 'https://validonion777777777777777777777777777777777777777777ad.onion/home' };
        } else {
          res.statusCode = 200;
          res.headers = {};
        }
        res.resume = () => {};
        process.nextTick(() => cb(res));
      };
      return req;
    }
  };

  const target = 'http://validonion777777777777777777777777777777777777777777ad.onion/';
  const st = await onionSearch.checkOnionAlive(target, 500, {
    skipPplProbe: true,
    agent: { fake: true },
    httpClient: fakeClient,
    httpsClient: fakeClient
  });

  assert.equal(st.online, true);
  assert.equal(st.statusCode, 200);
  assert.equal(requestedUrls.length, 2);
});

test('fetchAhmiaToken bloqueia consulta sem proxy e extrai token imediatamente sem aguardar 60KB/end', async () => {
  let calledWithoutAgent = false;
  const noAgentClient = {
    get() {
      calledWithoutAgent = true;
      return new EventEmitter();
    }
  };
  const blocked = await onionSearch.fetchAhmiaToken(false, 400, {
    bypassCache: true,
    agent: null,
    client: noAgentClient
  });
  assert.equal(blocked, null);
  assert.equal(calledWithoutAgent, false);

  let destroyed = false;
  const fakeClient = {
    get(_url, _opts, cb) {
      const req = new EventEmitter();
      req.destroy = () => { destroyed = true; };
      const res = new EventEmitter();
      res.statusCode = 200;
      res.setEncoding = () => {};
      res.resume = () => {};
      process.nextTick(() => {
        cb(res);
        res.emit('data', '<html><form><input type="hidden" name="abc123" value="tok999"></form>' + 'x'.repeat(65000));
      });
      return req;
    }
  };
  const tok = await onionSearch.fetchAhmiaToken(false, 500, {
    bypassCache: true,
    agent: { fake: true },
    client: fakeClient
  });
  assert.ok(tok);
  assert.equal(tok.name, 'abc123');
  assert.equal(tok.value, 'tok999');
  assert.equal(destroyed, true);
});

test('fetchTorHtmlText e queryAhmiaEndpoint encerram no hardTimer, tratam close abrupto e bloqueiam sem proxy Tor', async () => {
  let calledWithoutAgent = false;
  const blocked = await onionSearch.queryAhmiaEndpoint('privacy', null, false, 300, {
    agent: null,
    client: {
      get() {
        calledWithoutAgent = true;
        return new EventEmitter();
      }
    }
  });
  assert.deepEqual(blocked, []);
  assert.equal(calledWithoutAgent, false);

  // Stream fecha com 'close' sem emitir 'end': não pode pendurar a Promise
  const closeClient = {
    get(_url, _opts, cb) {
      const req = new EventEmitter();
      req.destroy = () => {};
      const res = new EventEmitter();
      res.statusCode = 200;
      res.setEncoding = () => {};
      process.nextTick(() => {
        cb(res);
        res.emit('data', '<html><body>partial-ok</body></html>');
        res.emit('close');
      });
      return req;
    }
  };
  const closeBody = await onionSearch.fetchTorHtmlText('http://testclose777777777777777777777777777777777777777777ad.onion/', {
    agent: { fake: true },
    client: closeClient,
    timeoutMs: 400
  });
  assert.match(closeBody, /partial-ok/);

  // Stream trava sem emitir 'timeout' nem 'end': hardTimer deve destruir req e resolver vazio
  let hungDestroyed = false;
  const hungClient = {
    get() {
      const req = new EventEmitter();
      req.destroy = () => { hungDestroyed = true; };
      return req;
    }
  };
  const keepAlive = setTimeout(() => {}, 1500);
  try {
    const t0 = Date.now();
    const hungBody = await onionSearch.fetchTorHtmlText('http://testhung7777777777777777777777777777777777777777777ad.onion/', {
      agent: { fake: true },
      client: hungClient,
      timeoutMs: 300
    });
    assert.equal(hungBody, '');
    assert.equal(hungDestroyed, true);
    assert.ok(Date.now() - t0 < 900);
  } finally {
    clearTimeout(keepAlive);
  }
});
