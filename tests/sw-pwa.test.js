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
  assert.equal(en.windowObj.pplI18n.t('Digite um ativo (ex: Ouro, PETR4, ETH) ou pergunte algo...'), 'Enter an asset (e.g. Gold, AAPL, ETH) or ask anything...');
  assert.equal(en.windowObj.pplI18n.t('Escreva sua sugestão de melhoria aqui e clique em Enviar...'), 'Write your improvement suggestion here and click Send...');
  assert.equal(en.windowObj.pplI18n.t('💡 Escreva sua sugestão com pelo menos 3 caracteres para enviar.'), '💡 Write at least 3 characters for your suggestion to send.');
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

test('chat.html e newtab.html disparam fallback JSON quando SSE encerra sem done/tokens', () => {
  for (const rel of ['../src/chat.html', '../src/newtab.html']) {
    const html = fs.readFileSync(path.join(__dirname, rel), 'utf8');
    assert.ok(
      html.includes("throw new Error('empty_sse_stream')"),
      `${rel} deve acionar fallback /api/site-agent em SSE vazio`
    );
    assert.ok(
      html.includes('const fbCtrl = typeof AbortController') && html.includes('signal: fbCtrl ? fbCtrl.signal : undefined'),
      `${rel} deve limitar timeout do fallback /api/site-agent com AbortController`
    );
    assert.ok(
      html.includes('fbData && (fbData.reply || fbData.action)'),
      `${rel} deve aceitar resposta fallback com reply ou action`
    );
  }
});

test('fetch faz fallback para cache ou OFFLINE_HTML quando rede devolve 502/503/504 (reinicio/tunel)', async () => {
  let nextStatus = 502;
  const { listeners, stores, MockRequest, MockResponse } = loadSwInMockEnv({
    fetchImpl: async () => new MockResponse('<html>Bad Gateway</html>', { status: nextStatus, statusText: 'Bad Gateway' })
  });

  let installPromise;
  listeners.install({
    waitUntil(p) { installPromise = p; }
  });
  await installPromise;

  const activeCacheName = fs.readFileSync(path.join(__dirname, '../src/sw.js'), 'utf8').match(/const CACHE_NAME = '([^']+)';/)[1];
  const mainCache = stores.get(activeCacheName);
  mainCache.set('https://papaleguas.app/chat.html', new MockResponse('<html>chat cached</html>', { status: 200 }));
  mainCache.set('https://papaleguas.app/styles.css', new MockResponse('body{}', { status: 200 }));

  // 1. Navigate com 502 deve servir versao em cache em vez da pagina 502 do tunel
  let nav502Promise;
  listeners.fetch({
    request: new MockRequest('https://papaleguas.app/chat.html?ui_lang=en', { mode: 'navigate' }),
    respondWith(p) { nav502Promise = p; }
  });
  const nav502Resp = await nav502Promise;
  assert.equal(nav502Resp.status, 200);
  assert.equal(nav502Resp.body, '<html>chat cached</html>');

  // 2. Navigate com 503 sem cache de rota deve servir OFFLINE_HTML amigavel
  mainCache.delete('https://papaleguas.app/chat.html');
  nextStatus = 503;
  let nav503Promise;
  listeners.fetch({
    request: new MockRequest('https://papaleguas.app/rota-sem-cache', { mode: 'navigate' }),
    respondWith(p) { nav503Promise = p; }
  });
  const nav503Resp = await nav503Promise;
  assert.equal(nav503Resp.status, 200);
  assert.ok(String(nav503Resp.body).includes('Servidor Desconectado'));

  // 3. Navigate com 404 nao deve ser mascarado pelo fallback offline
  nextStatus = 404;
  let nav404Promise;
  listeners.fetch({
    request: new MockRequest('https://papaleguas.app/nao-encontrada', { mode: 'navigate' }),
    respondWith(p) { nav404Promise = p; }
  });
  const nav404Resp = await nav404Promise;
  assert.equal(nav404Resp.status, 404);

  // 4. Asset estatico com ?v=novo durante 502 deve aproveitar versao em cache via ignoreSearch
  nextStatus = 502;
  let css502Promise;
  listeners.fetch({
    request: new MockRequest('https://papaleguas.app/styles.css?v=999', { destination: 'style' }),
    respondWith(p) { css502Promise = p; }
  });
  const css502Resp = await css502Promise;
  assert.equal(css502Resp.status, 200);
  assert.equal(css502Resp.body, 'body{}');
});

test('newtab.html e chat.html excluem mensagem atual do historico enviado a Niara (sem duplicacao)', () => {
  for (const rel of ['../src/chat.html', '../src/newtab.html']) {
    const html = fs.readFileSync(path.join(__dirname, rel), 'utf8');
    assert.ok(
      html.includes('history: agentHistory.slice(0, -1).slice('),
      `${rel} deve excluir a mensagem recem-inserida do history enviado ao backend`
    );
  }
  const newtabHtml = fs.readFileSync(path.join(__dirname, '../src/newtab.html'), 'utf8');
  assert.ok(
    newtabHtml.includes('JSON.stringify(agentHistory.slice(0, -1).slice(-4))'),
    'newtab.html deve excluir a mensagem atual no startLocalAiChatStream'
  );
});

test('renderer.js limpa estado loading e aborta /api/url-suggest ao fechar tela cheia, limpar busca ou receber 503', async () => {
  const rendererSrc = fs.readFileSync(path.join(__dirname, '../src/renderer.js'), 'utf8');
  const closeStart = rendererSrc.indexOf('function closeSearchFullscreen(');
  const closeEnd = rendererSrc.indexOf('function appendRefreshSuggestionsButton(');
  const fetchStart = rendererSrc.indexOf('let urlSuggestAbortCtrl = null;');
  const fetchEnd = rendererSrc.indexOf('urlInput.addEventListener(\'keydown\'');
  assert.ok(closeStart > 0 && closeEnd > closeStart, 'deve localizar closeSearchFullscreen');
  assert.ok(fetchStart > 0 && fetchEnd > fetchStart, 'deve localizar fetchUrlSuggestions/scheduleUrlSuggestions');

  const snippet = rendererSrc.slice(closeStart, closeEnd) + '\n' + rendererSrc.slice(fetchStart, fetchEnd);
  let abortCalled = 0;
  let nextStatus = 200;
  let rejectPendingFetch = null;
  const inputObj = { value: 'papaleguas', blur() {} };
  const urlSuggestState = { items: [], q: '', active: -1, hasMore: true, loading: false, page: 0, timer: null };

  const sandbox = {
    AbortController: class {
      constructor() { this.signal = { aborted: false }; }
      abort() {
        abortCalled += 1;
        this.signal.aborted = true;
        if (rejectPendingFetch) {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          const fn = rejectPendingFetch;
          rejectPendingFetch = null;
          fn(err);
        }
      }
    },
    CLIENT_ID: 'test-client',
    searchFs: { hidden: false },
    searchFsOpen: true,
    searchFsList: { innerHTML: '' },
    urlInput: inputObj,
    urlSuggestState,
    activeSuggestInput: () => inputObj,
    localUrlSuggestions: () => [],
    renderUrlSuggestions: () => {},
    renderFullscreenSuggestions: () => {},
    requestSuggestionPreviews: () => {},
    hideUrlSuggestions: () => {},
    swallowed: () => {},
    encodeURIComponent,
    setTimeout,
    clearTimeout,
    fetch: (_url, opts) => new Promise((resolve, reject) => {
      if (nextStatus !== 200) {
        resolve({ ok: false, status: nextStatus, json: async () => ({}) });
        return;
      }
      if (opts && opts.signal && opts.signal.aborted) {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
        return;
      }
      rejectPendingFetch = reject;
    })
  };
  vm.runInNewContext(
    `${snippet}\nthis.__api = { closeSearchFullscreen, fetchUrlSuggestions, scheduleUrlSuggestions, cancelUrlSuggestRequest };`,
    sandbox
  );

  // 1. Fechar pesquisa em tela cheia com fetch em andamento deve abortar e zerar loading
  const pending1 = sandbox.__api.fetchUrlSuggestions(true);
  assert.equal(urlSuggestState.loading, true);
  sandbox.__api.closeSearchFullscreen(true);
  await pending1;
  assert.equal(abortCalled, 1);
  assert.equal(urlSuggestState.loading, false);

  // 2. Reduzir consulta para < 2 caracteres durante carregamento deve abortar e zerar loading
  sandbox.searchFsOpen = true;
  inputObj.value = 'musica';
  const pending2 = sandbox.__api.fetchUrlSuggestions(true);
  assert.equal(urlSuggestState.loading, true);
  inputObj.value = 'm';
  sandbox.__api.scheduleUrlSuggestions();
  await pending2;
  assert.equal(abortCalled, 2);
  assert.equal(urlSuggestState.loading, false);

  // 3. Resposta HTTP 503 nao deve quebrar em res.json() nem travar loading
  nextStatus = 503;
  inputObj.value = 'filmes';
  await sandbox.__api.fetchUrlSuggestions(true);
  assert.equal(urlSuggestState.loading, false);
  assert.equal(urlSuggestState.hasMore, false);
});

test('chat.html e newtab.html abortam SSE ativo ao limpar conversa e preservam texto parcial em queda mid-stream', () => {
  for (const rel of ['../src/chat.html', '../src/newtab.html']) {
    const html = fs.readFileSync(path.join(__dirname, rel), 'utf8');
    assert.ok(html.includes('function abortActiveAgentStream('), `${rel} deve definir abortActiveAgentStream`);
    assert.ok(html.includes('myStreamGen !== activeStreamGen'), `${rel} deve ignorar stream obsoleto apos nova conversa`);
    assert.ok(html.includes('const partialText = streamedText ? streamedText.trim() : \'\';'), `${rel} deve preservar resposta parcial se SSE cair apos tokens`);
  }
});

test('ppl-i18n.js traduz atributos dinamicos via MutationObserver e protege streaming em .pl-agent-msg', async () => {
  const i18nCode = fs.readFileSync(path.join(__dirname, '../src/ppl-i18n.js'), 'utf8');
  let observerCb = null;
  let observeOpts = null;
  const dynAttrs = { placeholder: 'Pergunte qualquer coisa para a Papaléguas IA...' };
  const dynBtn = {
    nodeType: 1,
    tagName: 'INPUT',
    hasAttribute: (k) => Object.prototype.hasOwnProperty.call(dynAttrs, k),
    getAttribute: (k) => dynAttrs[k],
    setAttribute: (k, v) => { dynAttrs[k] = v; }
  };
  const streamTextNode = {
    nodeType: 3,
    nodeValue: 'Copiar',
    parentElement: {
      tagName: 'DIV',
      closest: () => null,
      matches: (sel) => sel.includes('.pl-agent-msg.agent')
    }
  };
  const windowObj = {
    location: { search: '?ui_lang=en' },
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
    MutationObserver: class {
      constructor(cb) { observerCb = cb; }
      observe(_el, opts) { observeOpts = opts; }
    },
    setTimeout,
    clearTimeout,
    document: {
      readyState: 'complete',
      title: 'Papaléguas IA • Chat Oficial',
      documentElement: { lang: 'pt-BR' },
      body: { nodeType: 1, tagName: 'BODY', hasAttribute: () => false },
      createTreeWalker: () => ({ nextNode: () => null })
    }
  };
  vm.runInNewContext(i18nCode, sandbox, { filename: 'src/ppl-i18n.js' });

  assert.equal(observeOpts && observeOpts.attributes, true);
  assert.ok(Array.isArray(observeOpts.attributeFilter) && observeOpts.attributeFilter.includes('placeholder'));
  observerCb([
    { type: 'attributes', target: dynBtn },
    { type: 'characterData', target: streamTextNode }
  ]);
  await new Promise((r) => setTimeout(r, 110));
  assert.equal(dynAttrs.placeholder, 'Ask Papaléguas AI anything...');
  assert.equal(streamTextNode.nodeValue, 'Copiar', 'Texto em streaming de .pl-agent-msg.agent nao deve ser traduzido pela heuristica de UI');
});

test('renderer.js cancela/aborta /api/page-preview ao fechar busca e nao grava null permanente em HTTP 503', async () => {
  const rendererSrc = fs.readFileSync(path.join(__dirname, '../src/renderer.js'), 'utf8');
  const hideStart = rendererSrc.indexOf('function hideUrlSuggestions()');
  const hideEnd = rendererSrc.indexOf('function getSuggestionKindIcon(');
  const previewStart = rendererSrc.indexOf('const pagePreviewStore = new Map();');
  const previewEnd = rendererSrc.indexOf('function buildSuggestionRow(');
  assert.ok(hideStart > 0 && hideEnd > hideStart);
  assert.ok(previewStart > 0 && previewEnd > previewStart);

  const snippet = rendererSrc.slice(hideStart, hideEnd) + '\n' + rendererSrc.slice(previewStart, previewEnd);
  let abortCalled = 0;
  let nextStatus = 503;
  let rejectPending = null;
  const urlSuggestState = {
    items: [{ kind: 'site', url: 'https://exemplo.com/a' }],
    active: 0
  };
  const sandbox = {
    Map,
    Set,
    AbortController: class {
      constructor() { this.signal = { aborted: false }; }
      abort() {
        abortCalled += 1;
        this.signal.aborted = true;
        if (rejectPending) {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          const fn = rejectPending;
          rejectPending = null;
          fn(err);
        }
      }
    },
    CLIENT_ID: 'test-client',
    searchFsOpen: true,
    urlSuggestPanel: { hidden: false },
    searchFsList: null,
    urlSuggestList: null,
    urlSuggestState,
    isOnionUrl: () => false,
    encodeURIComponent,
    setTimeout,
    clearTimeout,
    fetch: (_url, opts) => {
      if (nextStatus !== 200) {
        return Promise.resolve({ ok: false, status: nextStatus, json: async () => ({}) });
      }
      return new Promise((_resolve, reject) => {
        if (opts && opts.signal && opts.signal.aborted) {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
          return;
        }
        rejectPending = reject;
      });
    }
  };
  vm.runInNewContext(
    `${snippet}\nthis.__api = { runSuggestionPreviews, hideUrlSuggestions, cancelSuggestionPreviews, pagePreviewStore, pagePreviewPending };`,
    sandbox
  );

  // 1. HTTP 503 nao deve gravar null permanente no cache pagePreviewStore
  await sandbox.__api.runSuggestionPreviews();
  assert.equal(sandbox.__api.pagePreviewStore.has('https://exemplo.com/a'), false);
  assert.equal(sandbox.__api.pagePreviewPending.size, 0);

  // 2. Fechar sugestoes durante fetch pendente deve abortar o request
  nextStatus = 200;
  const pendingRun = sandbox.__api.runSuggestionPreviews();
  sandbox.__api.hideUrlSuggestions();
  await pendingRun;
  assert.equal(abortCalled, 1);
  assert.equal(sandbox.__api.pagePreviewPending.size, 0);
});

test('newtab.html envia lang e country no resumo de noticia sem forcar portugues para outros idiomas', () => {
  const newtabHtml = fs.readFileSync(path.join(__dirname, '../src/newtab.html'), 'utf8');
  assert.ok(newtabHtml.includes('const newsLangBase = String(newsLang).toLowerCase().slice(0, 2);'));
  assert.ok(newtabHtml.includes('Summarize and translate the main points of this news article clearly and objectively'));
  assert.ok(newtabHtml.includes('lang: newsLang,'));
  assert.ok(newtabHtml.includes('fallbackTitle: headline,'));
});

test('chat i18n traduz boas-vindas/controles/data-msg pelo idioma do dispositivo e nunca rebaixa para PT', async () => {
  const i18nCode = fs.readFileSync(path.join(__dirname, '../src/ppl-i18n.js'), 'utf8');
  const chatHtml = fs.readFileSync(path.join(__dirname, '../src/chat.html'), 'utf8');
  const newtabHtml = fs.readFileSync(path.join(__dirname, '../src/newtab.html'), 'utf8');
  const niaraI18n = require('../niara/core/niara-i18n');

  assert.ok(chatHtml.includes('class="pl-agent-msg agent" data-i18n-welcome="1"'));
  assert.ok(newtabHtml.includes('class="pl-agent-msg agent" data-i18n-welcome="1"'));

  const welcomeTextNode = {
    nodeType: 3,
    nodeValue: 'Olá! ⚡ Sou a ',
    parentElement: {
      tagName: 'DIV',
      matches: () => true,
      closest: (sel) => sel.includes('data-i18n-welcome')
    }
  };
  const chipAttrs = { 'data-msg': 'Quais as notícias de hoje no Brasil?' };
  const chipEl = {
    nodeType: 1,
    tagName: 'BUTTON',
    hasAttribute: (k) => Object.prototype.hasOwnProperty.call(chipAttrs, k),
    getAttribute: (k) => chipAttrs[k],
    setAttribute: (k, v) => { chipAttrs[k] = v; }
  };
  const nodes = [welcomeTextNode, chipEl];
  let idx = 0;

  const sandbox = {
    window: { location: { search: '' }, dispatchEvent: () => {} },
    navigator: { language: 'es-MX', languages: ['es-MX', 'en-US'] },
    localStorage: { getItem: () => '' },
    URLSearchParams,
    CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } },
    NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 },
    MutationObserver: class { observe() {} },
    fetch: () => Promise.resolve({ ok: true, json: async () => ({ ok: true, lang: 'pt', country: 'BR' }) }),
    setTimeout,
    clearTimeout,
    document: {
      readyState: 'complete',
      title: 'Papaléguas IA • Chat Oficial',
      documentElement: { lang: 'pt-BR' },
      body: { nodeType: 1, tagName: 'BODY', hasAttribute: () => false },
      createTreeWalker: () => ({ nextNode: () => nodes[idx++] || null })
    }
  };
  vm.runInNewContext(i18nCode, sandbox, { filename: 'src/ppl-i18n.js' });
  await new Promise((r) => setTimeout(r, 30));

  // Mesmo com /api/client-locale retornando 'pt', idioma do dispositivo ('es') prevalece
  assert.equal(sandbox.window.__pplUiLang, 'es');
  assert.equal(welcomeTextNode.nodeValue, '¡Hola! ⚡ Soy ');
  assert.equal(chipAttrs['data-msg'], '¿Cuáles son las noticias de hoy?');
  assert.equal(sandbox.window.pplI18n.t('💬 Histórico'), '💬 Historial');
  assert.equal(sandbox.window.pplI18n.t('📎 Arquivo'), '📎 Archivo');
  assert.equal(sandbox.window.pplI18n.t('⬇️ Baixar App Agora'), '⬇️ Descargar App Ahora');

  // niara-i18n resolve idioma do dispositivo mesmo com IP de outro país ou idioma fora dos 6 (ex: ja-JP -> en)
  assert.equal(niaraI18n.resolveClientLocale({ headers: { 'cf-ipcountry': 'BR', 'accept-language': 'en-US,en;q=0.9' } }).lang, 'en');
  assert.equal(niaraI18n.resolveClientLocale({ headers: { 'cf-ipcountry': 'US', 'accept-language': 'es-ES,es;q=0.9' } }).lang, 'es');
  assert.equal(niaraI18n.resolveClientLocale({ headers: { 'accept-language': 'ja-JP,ja;q=0.9' } }).lang, 'en');
  assert.equal(niaraI18n.resolveClientLocale({ headers: { 'cf-ipcountry': 'DE' } }).lang, 'de');
});

test('newtab.html aborta /api/youtube-suggest e /api/latest-news pendentes e evita race ou travamento', () => {
  const newtabHtml = fs.readFileSync(path.join(__dirname, '../src/newtab.html'), 'utf8');

  assert.ok(newtabHtml.includes('function cancelPendingYtSuggestions()'), 'newtab.html deve cancelar timer e AbortController de /api/youtube-suggest');
  assert.ok(newtabHtml.includes('ytSuggestAbortController'), 'newtab.html deve rastrear ytSuggestAbortController');
  assert.ok(newtabHtml.includes("fetch('/api/youtube-suggest?q=' + encodeURIComponent(q), ctrl ? { signal: ctrl.signal } : undefined)"), 'fetchYtSuggestions deve passar AbortSignal');
  assert.ok(newtabHtml.includes("e.name === 'AbortError'"), 'fetchYtSuggestions deve ignorar AbortError sem apagar sugestoes mais novas');

  assert.ok(newtabHtml.includes('_homeNewsRefreshAbort'), 'loadHomeAiResearchSuggestions deve abortar refresh anterior de /api/latest-news');
  assert.ok(newtabHtml.includes('_homeNewsAppendAbort'), 'loadHomeAiResearchSuggestions deve proteger scroll infinito com timeout em /api/latest-news');
  assert.ok(newtabHtml.includes("fetch('/api/latest-news' + qs, fetchOpts)"), 'loadHomeAiResearchSuggestions deve usar fetchOpts com signal');
});

test('downloadVideoDirect e triggerGlobalMediaDownload cancelam jobs/polls pendentes com geracao + AbortController', () => {
  const newtabHtml = fs.readFileSync(path.join(__dirname, '../src/newtab.html'), 'utf8');
  const rendererJs = fs.readFileSync(path.join(__dirname, '../src/renderer.js'), 'utf8');

  assert.ok(newtabHtml.includes('function cancelActiveHomeDownload()'), 'newtab.html deve cancelar download/poll anterior');
  assert.ok(newtabHtml.includes('activeHomeDownloadGen'), 'newtab.html deve rastrear geracao do download');
  assert.ok(newtabHtml.includes('activeHomeDownloadAbort'), 'newtab.html deve abortar fetch pendente ao fechar modal');
  assert.ok(newtabHtml.includes('if (myGen !== activeHomeDownloadGen) return;'), 'newtab.html deve ignorar respostas de download obsoletas');
  assert.ok(newtabHtml.includes('activeHomeDownloadTimer = setTimeout(pollStatus, 400);'), 'newtab.html deve usar polling sequencial sem empilhar requests');

  assert.ok(rendererJs.includes('function cancelGlobalMediaDownload()'), 'renderer.js deve cancelar download/poll global anterior');
  assert.ok(rendererJs.includes('globalMediaDownloadGen'), 'renderer.js deve rastrear geracao do download global');
  assert.ok(rendererJs.includes('globalMediaDownloadAbort'), 'renderer.js deve abortar fetch global pendente ao fechar modal');
  assert.ok(rendererJs.includes('if (myGen !== globalMediaDownloadGen) return;'), 'renderer.js deve ignorar respostas globais obsoletas');
  assert.ok(rendererJs.includes('globalMediaPollTimer = setTimeout(pollStatus, 650);'), 'renderer.js deve usar polling sequencial sem empilhar requests');
});
