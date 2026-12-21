'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadSwInMockEnv({ fetchImpl, origin = 'https://papaleguas.app' } = {}) {
  const listeners = {};
  const stores = new Map();

  function getStore(name) {
    if (!stores.has(name)) stores.set(name, new Map());
    const map = stores.get(name);
    return {
      async put(req, resp) {
        const key = typeof req === 'string' ? new URL(req, origin).href : new URL(req.url, origin).href;
        map.set(key, resp);
      },
      async match(req, opts = {}) {
        const full = typeof req === 'string' ? new URL(req, origin).href : new URL(req.url, origin).href;
        if (map.has(full)) return map.get(full);
        if (opts && opts.ignoreSearch) {
          const targetPath = new URL(full).pathname;
          for (const [k, v] of map.entries()) {
            if (new URL(k).pathname === targetPath) return v;
          }
        }
        return undefined;
      },
      async keys() {
        return Array.from(map.keys()).map((u) => ({ url: u }));
      },
      async delete(req) {
        const key = typeof req === 'string' ? new URL(req, origin).href : new URL(req.url, origin).href;
        return map.delete(key);
      }
    };
  }

  class MockHeaders {
    constructor(init = {}) {
      this._m = new Map();
      if (init instanceof MockHeaders) {
        for (const [k, v] of init._m.entries()) this._m.set(k, v);
      } else if (init && typeof init === 'object') {
        for (const [k, v] of Object.entries(init)) this._m.set(k.toLowerCase(), String(v));
      }
    }
    set(k, v) { this._m.set(String(k).toLowerCase(), String(v)); }
    get(k) { return this._m.get(String(k).toLowerCase()) ?? null; }
  }

  class MockRequest {
    constructor(input, init = {}) {
      if (input instanceof MockRequest) {
        this.url = input.url;
        this.method = init.method || input.method || 'GET';
        this.mode = init.mode || input.mode || '';
        this.destination = init.destination || input.destination || '';
        this.headers = new MockHeaders(init.headers || input.headers);
      } else {
        this.url = new URL(String(input), origin).href;
        this.method = init.method || 'GET';
        this.mode = init.mode || '';
        this.destination = init.destination || '';
        this.headers = new MockHeaders(init.headers);
      }
    }
  }

  class MockResponse {
    constructor(body = '', init = {}) {
      this.body = body;
      this.status = init.status ?? 200;
      this.statusText = init.statusText ?? 'OK';
      this.headers = new MockHeaders(init.headers);
    }
    clone() {
      return new MockResponse(this.body, {
        status: this.status,
        statusText: this.statusText,
        headers: this.headers
      });
    }
  }

  const sandbox = {
    URL,
    Headers: MockHeaders,
    Request: MockRequest,
    Response: MockResponse,
    caches: {
      async open(name) { return getStore(name); },
      async keys() { return Array.from(stores.keys()); },
      async delete(name) { return stores.delete(name); }
    },
    fetch: fetchImpl || (async () => new MockResponse('ok', { status: 200 })),
    self: {
      location: { origin, href: origin + '/sw.js' },
      skipWaiting() {},
      clients: { claim: async () => {} },
      addEventListener(type, fn) {
        listeners[type] = fn;
      }
    },
    setTimeout,
    clearTimeout
  };
  sandbox.globalThis = sandbox;

  const swCode = fs.readFileSync(path.join(__dirname, '../src/sw.js'), 'utf8');
  vm.runInNewContext(swCode, sandbox, { filename: 'src/sw.js' });

  return { listeners, stores, MockRequest, MockResponse };
}

test('sw.js CACHE_NAME esta sincronizado com versoes ativas de index.html, newtab.html, musica.html e chat.html', () => {
  const sw = fs.readFileSync(path.join(__dirname, '../src/sw.js'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(__dirname, '../src/index.html'), 'utf8');
  const newtabHtml = fs.readFileSync(path.join(__dirname, '../src/newtab.html'), 'utf8');
  const musicaHtml = fs.readFileSync(path.join(__dirname, '../src/musica.html'), 'utf8');
  const chatHtml = fs.readFileSync(path.join(__dirname, '../src/chat.html'), 'utf8');

  const cacheMatch = sw.match(/const CACHE_NAME = '(papaleguas-pwa-[^']+)';/);
  assert.ok(cacheMatch && cacheMatch[1], 'CACHE_NAME deve estar definido em src/sw.js');

  for (const html of [indexHtml, newtabHtml, musicaHtml, chatHtml]) {
    const assetUrls = [...html.matchAll(/(?:href|src)=["'](\/[^"'#]+\.(?:js|css)\?v=\d+)["']/g)].map((m) => m[1]);
    for (const url of assetUrls) {
      assert.ok(sw.includes(`'${url}'`), `SHELL_ASSETS deve conter ${url}`);
    }
  }
  assert.ok(sw.includes("'/ppl-i18n.js'"));
  assert.ok(sw.includes("'/chat.html'"));
  assert.ok(chatHtml.includes('<link rel="manifest" href="/manifest.json"'), 'chat.html deve declarar manifest.json para PWA');
  assert.ok(chatHtml.includes('<meta name="theme-color"'), 'chat.html deve declarar theme-color para PWA');
});

test('install resiliente nao descarta todo o SHELL_ASSETS se 1 asset falhar', async () => {
  const { listeners, stores } = loadSwInMockEnv({
    fetchImpl: async (req) => {
      if (req.url.endsWith('/fab-drag.js?v=1')) {
        throw new Error('network glitch');
      }
      return {
        status: 200,
        clone() { return this; }
      };
    }
  });

  let installPromise;
  listeners.install({
    waitUntil(p) { installPromise = p; }
  });
  await installPromise;

  const swSrc = fs.readFileSync(path.join(__dirname, '../src/sw.js'), 'utf8');
  const activeCacheName = swSrc.match(/const CACHE_NAME = '([^']+)';/)[1];
  const cache = stores.get(activeCacheName);
  assert.ok(cache, 'Cache principal deve existir');
  assert.ok(cache.has('https://papaleguas.app/offline.html'));
  assert.ok(cache.has('https://papaleguas.app/styles.css?v=65'));
  assert.ok(cache.has('https://papaleguas.app/renderer.js?v=149'));
  assert.equal(cache.has('https://papaleguas.app/fab-drag.js?v=1'), false);
});

test('fetch nao grava recursos cross-origin no CACHE_NAME nem devolve undefined offline', async () => {
  let rejectFetch = false;
  const { listeners, stores, MockRequest, MockResponse } = loadSwInMockEnv({
    fetchImpl: async (req) => {
      if (rejectFetch) throw new Error('offline');
      return new MockResponse('body:' + req.url, { status: 200 });
    }
  });

  // 1. Cross-origin image nao deve ser interceptada nem gravada em CACHE_NAME
  let crossResp = null;
  listeners.fetch({
    request: new MockRequest('https://i.ytimg.com/vi/abc/hqdefault.jpg', { destination: 'image' }),
    respondWith(p) { crossResp = p; }
  });
  assert.equal(crossResp, null, 'Imagem cross-origin deve passar direto sem inflar CACHE_NAME');

  // 2. Popula /styles.css no cache e testa fallback offline para /styles.css?v=999 (ignoreSearch)
  let warmPromise;
  listeners.fetch({
    request: new MockRequest('https://papaleguas.app/styles.css', { destination: 'style' }),
    respondWith(p) { warmPromise = p; }
  });
  const warmResp = await warmPromise;
  assert.equal(warmResp.status, 200);

  rejectFetch = true;
  let offlineMatchPromise;
  listeners.fetch({
    request: new MockRequest('https://papaleguas.app/styles.css?v=999', { destination: 'style' }),
    respondWith(p) { offlineMatchPromise = p; }
  });
  const offlineMatched = await offlineMatchPromise;
  assert.equal(offlineMatched.status, 200);
  assert.equal(offlineMatched.body, 'body:https://papaleguas.app/styles.css');

  // 3. Asset inexistente offline deve retornar Response 503 valido (nunca undefined)
  let missPromise;
  listeners.fetch({
    request: new MockRequest('https://papaleguas.app/nao-existe.js', { destination: 'script' }),
    respondWith(p) { missPromise = p; }
  });
  const missResp = await missPromise;
  assert.ok(missResp instanceof MockResponse);
  assert.equal(missResp.status, 503);

  // 4. /api/ppl-wasm offline miss deve retornar Response 503 valido (nunca undefined)
  let wasmPromise;
  listeners.fetch({
    request: new MockRequest('https://papaleguas.app/api/ppl-wasm?mod=x', { destination: '' }),
    respondWith(p) { wasmPromise = p; }
  });
  const wasmResp = await wasmPromise;
  assert.ok(wasmResp instanceof MockResponse);
  assert.equal(wasmResp.status, 503);

  // 5. SSE / proxy / POST / Range / text/event-stream nunca devem ser interceptados
  for (const req of [
    new MockRequest('https://papaleguas.app/api/site-agent/stream', { method: 'GET' }),
    new MockRequest('https://papaleguas.app/proxy?url=https://example.com', { method: 'GET' }),
    new MockRequest('https://papaleguas.app/api/search', { method: 'POST' }),
    new MockRequest('https://papaleguas.app/media/custom.bin', { method: 'GET', headers: { range: 'bytes=0-1023' } }),
    new MockRequest('https://papaleguas.app/events/live', { method: 'GET', headers: { accept: 'text/event-stream' } })
  ]) {
    let intercepted = false;
    listeners.fetch({
      request: req,
      respondWith() { intercepted = true; }
    });
    assert.equal(intercepted, false, `${req.method} ${req.url} nao deve ser interceptado`);
  }

  // 6. Navegacao offline em sub-rotas com query (?q=..., ?ui_lang=...) deve resolver via ignoreSearch antes de cair em /index.html
  const activeCacheName = fs.readFileSync(path.join(__dirname, '../src/sw.js'), 'utf8').match(/const CACHE_NAME = '([^']+)';/)[1];
  const mainCache = stores.get(activeCacheName);
  mainCache.set('https://papaleguas.app/baixatube', new MockResponse('<html>baixatube</html>', { status: 200 }));
  mainCache.set('https://papaleguas.app/index.html', new MockResponse('<html>index</html>', { status: 200 }));
  let navPromise;
  listeners.fetch({
    request: new MockRequest('https://papaleguas.app/baixatube?q=musica', { mode: 'navigate' }),
    respondWith(p) { navPromise = p; }
  });
  const navResp = await navPromise;
  assert.equal(navResp.status, 200);
  assert.equal(navResp.body, '<html>baixatube</html>');
  assert.equal(mainCache.has('https://i.ytimg.com/vi/abc/hqdefault.jpg'), false);
});

test('ppl-i18n.js expoe window.pplI18n.t e traduz title/placeholder/aria-label (incluindo TEXTAREA)', () => {
  const i18nCode = fs.readFileSync(path.join(__dirname, '../src/ppl-i18n.js'), 'utf8');
  const runI18n = (search) => {
    const attrs = {
      title: 'Colar link para extrair, aprender e resumir com a IA',
      placeholder: 'Pesquise ou digite um endereço...',
      'aria-label': 'Mensagem para a Papaléguas IA'
    };
    const childEl = {
      nodeType: 1,
      tagName: 'BUTTON',
      hasAttribute: (k) => Object.prototype.hasOwnProperty.call(attrs, k),
      getAttribute: (k) => attrs[k],
      setAttribute: (k, v) => { attrs[k] = v; }
    };
    const textareaAttrs = {
      placeholder: 'Pergunte qualquer coisa para a Papaléguas IA...',
      'aria-label': 'Mensagem para a Papaléguas IA'
    };
    const textareaEl = {
      nodeType: 1,
      tagName: 'TEXTAREA',
      hasAttribute: (k) => Object.prototype.hasOwnProperty.call(textareaAttrs, k),
      getAttribute: (k) => textareaAttrs[k],
      setAttribute: (k, v) => { textareaAttrs[k] = v; }
    };
    const textareaTextNode = {
      nodeType: 3,
      nodeValue: 'Remover',
      parentElement: { tagName: 'TEXTAREA' }
    };
    const rootEl = {
      nodeType: 1,
      tagName: 'BODY',
      hasAttribute: () => false
    };
    let walked = 0;
    const nodes = [childEl, textareaEl, textareaTextNode];
    const windowObj = {
      location: { search },
      addEventListener() {},
      dispatchEvent() {},
      CustomEvent: function (name, init) { this.name = name; this.detail = init && init.detail; }
    };
    const sandbox = {
      window: windowObj,
      navigator: { language: 'pt-BR' },
      URLSearchParams,
      CustomEvent: windowObj.CustomEvent,
      NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 },
      MutationObserver: class { observe() {} },
      setTimeout,
      clearTimeout,
      document: {
        readyState: 'complete',
        title: 'Papaléguas IA • Chat Oficial',
        documentElement: { lang: 'pt-BR' },
        body: rootEl,
        createTreeWalker: () => ({
          nextNode: () => (walked < nodes.length ? nodes[walked++] : null)
        })
      }
    };
    vm.runInNewContext(i18nCode, sandbox, { filename: 'src/ppl-i18n.js' });
    return { windowObj, attrs, textareaAttrs, textareaTextNode, docTitle: sandbox.document.title };
  };

  const en = runI18n('?ui_lang=en');
  assert.ok(en.windowObj.pplI18n && typeof en.windowObj.pplI18n.t === 'function', 'window.pplI18n.t deve existir');
  assert.equal(en.windowObj.pplI18n.getLang(), 'en');
  assert.equal(en.windowObj.pplI18n.t('📋 Copiar'), '📋 Copy');
  assert.equal(en.windowObj.pplI18n.t('✓ Copiado!'), '✓ Copied!');
  assert.equal(en.windowObj.pplI18n.t('📎 Arquivo'), '📎 File');
  assert.equal(en.windowObj.pplI18n.t('🧠 Memória'), '🧠 Memory');
  assert.equal(en.windowObj.pplI18n.t('🎓 Meus Estudos'), '🎓 My Studies');
  assert.equal(en.attrs.title, 'Paste a link to extract, learn & summarize with AI');
  assert.equal(en.attrs['aria-label'], 'Message to Papaléguas AI');
  assert.equal(en.textareaAttrs.placeholder, 'Ask Papaléguas AI anything...');
  assert.equal(en.textareaAttrs['aria-label'], 'Message to Papaléguas AI');
  assert.equal(en.textareaTextNode.nodeValue, 'Remover', 'Texto interno de TEXTAREA nao deve ser alterado');
  assert.equal(en.docTitle, 'Papaléguas AI • Official Chat');

  const es = runI18n('?ui_lang=es');
  assert.equal(es.windowObj.pplI18n.t('🧠 Memória'), '🧠 Memoria');
  assert.equal(es.attrs['aria-label'], 'Mensaje para Papaléguas IA');

  const pt = runI18n('?ui_lang=pt');
  assert.equal(pt.windowObj.pplI18n.getLang(), 'pt');
  assert.equal(pt.windowObj.pplI18n.t('✓ Copiado!'), '✓ Copiado!');
  assert.equal(pt.attrs.title, 'Colar link para extrair, aprender e resumir com a IA');
});
