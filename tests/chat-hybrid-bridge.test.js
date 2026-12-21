'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadHybridBridgeEnv({ withAndroidVoice = true } = {}) {
  const existingStyle = { id: 'chat-inline-style' };
  const headChildren = [existingStyle];
  const head = {
    firstChild: existingStyle,
    children: headChildren,
    insertBefore(node, ref) {
      const idx = headChildren.indexOf(ref);
      if (idx === -1) headChildren.push(node);
      else headChildren.splice(idx, 0, node);
      head.firstChild = headChildren[0] || null;
      return node;
    },
    appendChild(node) {
      headChildren.push(node);
      head.firstChild = headChildren[0] || null;
      return node;
    }
  };

  let voiceCallArgs = null;
  const listeners = {};
  const sandbox = {
    URL,
    Date,
    Math,
    Blob: class MockBlob {
      constructor(parts, opts) { this.parts = parts; this.type = opts && opts.type; }
    },
    Headers: class MockHeaders {
      forEach() {}
    },
    Request: class MockRequest {
      constructor(u, i) { this.url = u; this.init = i; }
    },
    Event: class MockEvent {
      constructor(type) { this.type = type; }
    },
    navigator: {
      userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 PapaleguasAndroidApp/1.0',
      sendBeacon: () => true
    },
    location: { pathname: '/chat', protocol: 'https:', origin: 'https://papaleguas.app', href: 'https://papaleguas.app/chat' },
    document: {
      cookie: '',
      head,
      documentElement: head,
      activeElement: null,
      querySelector: () => null,
      getElementById: (id) => headChildren.find((n) => n && n.id === id) || null,
      createElement: (tag) => ({ tagName: tag.toUpperCase(), id: '', textContent: '' })
    },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    addEventListener: (ev, fn) => { listeners[ev] = fn; },
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (cb) => setTimeout(cb, 0),
    cancelAnimationFrame: (id) => clearTimeout(id)
  };
  sandbox.window = sandbox;
  sandbox.window.parent = sandbox;
  sandbox.window.top = sandbox;

  if (withAndroidVoice) {
    sandbox.PapaleguasAndroid = {
      supportsNativeVoice: () => true,
      startVoiceRecognition: (lang, prompt) => {
        voiceCallArgs = { lang, prompt };
      }
    };
  }

  const code = fs.readFileSync(path.join(__dirname, '../src/hybrid-bridge.js'), 'utf8');
  vm.runInNewContext(code, sandbox, { filename: 'src/hybrid-bridge.js' });

  return {
    sandbox,
    headChildren,
    getVoiceCallArgs: () => voiceCallArgs
  };
}

test('chat.html carrega hybrid-bridge.js e auto-update.js e delega #pl-agent-mic para PapaleguasVoice', () => {
  const chatHtml = fs.readFileSync(path.join(__dirname, '../src/chat.html'), 'utf8');
  assert.match(chatHtml, /<script src="\/hybrid-bridge\.js\?v=119" defer><\/script>/);
  assert.match(chatHtml, /<script src="\/auto-update\.js\?v=138" defer><\/script>/);
  assert.match(chatHtml, /window\.PapaleguasVoice && typeof window\.PapaleguasVoice\.start === 'function'/);
  assert.match(chatHtml, /window\.PapaleguasVoice\.start\(\{/);
});

test('PapaleguasVoice aciona reconhecimento nativo Android (PapaleguasAndroid) e preserva estilo do botao no head', async () => {
  const { sandbox, headChildren, getVoiceCallArgs } = loadHybridBridgeEnv({ withAndroidVoice: true });

  const classes = new Set();
  const buttonEl = {
    title: 'Falar por voz',
    getAttribute: (k) => (k === 'title' ? buttonEl.title : ''),
    classList: {
      toggle: (cls, force) => {
        if (force) classes.add(cls);
        else classes.delete(cls);
      },
      remove: (...clsList) => clsList.forEach((c) => classes.delete(c))
    }
  };
  const dispatched = [];
  const inputEl = {
    placeholder: 'Pergunte qualquer coisa...',
    value: '',
    getAttribute: (k) => (k === 'placeholder' ? 'Pergunte qualquer coisa...' : ''),
    dispatchEvent: (ev) => dispatched.push(ev.type)
  };

  let gotResult = '';
  let gotEnd = null;
  const states = [];

  const voicePromise = sandbox.PapaleguasVoice.start({
    buttonEl,
    inputEl,
    lang: 'pt-BR',
    placeholderMsg: '🎤 Ouvindo... fale agora!',
    prompt: 'Fale sua pergunta para a Papaléguas IA...',
    onStateChange: (s) => states.push(s),
    onResult: (txt) => { gotResult = txt; },
    onEnd: (ok, txt) => { gotEnd = { ok, txt }; }
  });

  // 1. Estilo universal deve ser inserido ANTES dos estilos inline da página
  assert.equal(headChildren[0].id, 'ppl-universal-voice-css');
  assert.equal(headChildren[1].id, 'chat-inline-style');

  // 2. Ponte nativa Android deve ter sido chamada e botão marcado como ouvindo
  assert.deepEqual(getVoiceCallArgs(), {
    lang: 'pt-BR',
    prompt: 'Fale sua pergunta para a Papaléguas IA...'
  });
  assert.equal(classes.has('is-listening'), true);

  // 3. Simula retorno nativo do RecognizerIntent do Android
  sandbox.__pplDeliverNativeVoiceResult('Qual a cotação do dólar hoje?', '');
  await voicePromise;

  assert.equal(gotResult, 'Qual a cotação do dólar hoje?');
  assert.deepEqual(gotEnd, { ok: true, txt: 'Qual a cotação do dólar hoje?' });
  assert.equal(inputEl.value, 'Qual a cotação do dólar hoje?');
  assert.deepEqual(dispatched, ['input']);
  assert.equal(classes.has('is-listening'), false);
  assert.deepEqual(states, ['listening', 'idle']);
});

test('PapaleguasVoice encerra estado is-listening com seguranca em cancelamento Android', async () => {
  const { sandbox } = loadHybridBridgeEnv({ withAndroidVoice: true });
  const classes = new Set();
  const buttonEl = {
    title: 'Mic',
    getAttribute: () => 'Mic',
    classList: {
      toggle: (c, f) => (f ? classes.add(c) : classes.delete(c)),
      remove: (...list) => list.forEach((c) => classes.delete(c))
    }
  };
  let endStatus = null;
  const p = sandbox.PapaleguasVoice.start({
    buttonEl,
    inputEl: { placeholder: '', value: '', getAttribute: () => '', dispatchEvent: () => {} },
    onEnd: (ok) => { endStatus = ok; }
  });
  assert.equal(classes.has('is-listening'), true);
  sandbox.__pplDeliverNativeVoiceResult('', 'cancelled');
  await p;
  assert.equal(endStatus, false);
  assert.equal(classes.has('is-listening'), false);
});

test('window.fetch preserva Request (POST, body, headers), URL e não faz retry de POST falho', async () => {
  const { sandbox } = loadHybridBridgeEnv({ withAndroidVoice: false });
  const calls = [];
  let failNext = false;

  class RichRequest {
    constructor(input, init = {}) {
      if (input instanceof RichRequest) {
        this.url = input.url;
        this.method = init.method || input.method;
        this.body = init.body !== undefined ? init.body : input.body;
        this.signal = init.signal || input.signal;
        this.headers = init.headers || input.headers;
      } else {
        this.url = typeof input === 'string' ? input : input.href;
        this.method = init.method || 'GET';
        this.body = init.body;
        this.signal = init.signal;
        this.headers = init.headers || {};
      }
      this.bodyUsed = false;
    }
  }
  sandbox.Request = RichRequest;
  // Reinicia ambiente com fetch rastreável usando RichRequest
  const bridgeCode = fs.readFileSync(path.join(__dirname, '../src/hybrid-bridge.js'), 'utf8');
  sandbox.fetch = async (resource, init) => {
    calls.push({ resource, init });
    if (failNext) throw new Error('network down');
    return { ok: true, status: 200 };
  };
  vm.runInNewContext(bridgeCode, sandbox, { filename: 'src/hybrid-bridge.js' });

  // 1. Request POST com headers próprios deve preservar method, body, Content-Type e adicionar ngrok-skip
  const postReq = new RichRequest('/api/site-agent', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{"q":"oi"}'
  });
  await sandbox.fetch(postReq);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].resource.url, '/api/site-agent');
  assert.equal(calls[0].resource.method, 'POST');
  assert.equal(calls[0].resource.body, '{"q":"oi"}');
  assert.equal(calls[0].resource.headers['content-type'], 'application/json');
  assert.equal(calls[0].resource.headers['ngrok-skip-browser-warning'], '1');

  // 2. Request POST que falha NÃO pode sofrer retry automático
  failNext = true;
  await assert.rejects(() => sandbox.fetch(postReq), /network down/);
  assert.equal(calls.length, 2, 'POST falho não deve ser repetido');

  // 3. URL same-origin deve usar href e injetar ngrok-skip sem mutar init do chamador
  failNext = false;
  const callerInit = { method: 'GET', headers: { 'X-Test': '1' } };
  await sandbox.fetch(new URL('/api/ping', 'https://papaleguas.app'), callerInit);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].resource, 'https://papaleguas.app/api/ping');
  assert.equal(calls[2].init.headers['x-test'], '1');
  assert.equal(calls[2].init.headers['ngrok-skip-browser-warning'], '1');
  assert.equal(callerInit.headers['ngrok-skip-browser-warning'], undefined);

  // 4. URL cross-origin deve passar direto sem cabeçalho customizado
  await sandbox.fetch(new URL('https://example.com/data.json'));
  assert.equal(calls.length, 4);
  assert.ok(calls[3].resource instanceof URL);
  assert.equal(calls[3].init, undefined);
});

test('auto-update.js funciona sem ServiceWorker (Electron file:// / HTTP LAN) e preserva caches WASM/Thumbs', async () => {
  const autoUpdateCode = fs.readFileSync(path.join(__dirname, '../src/auto-update.js'), 'utf8');
  const deletedCaches = [];
  const fetchedUrls = [];
  let reloadCount = 0;
  const store = new Map([['pl_app_version', '2026.12.18-v294']]);
  const createdNodes = [];
  const bodyChildren = [];

  function makeNode(tag) {
    const node = {
      tagName: String(tag || 'DIV').toUpperCase(),
      id: '',
      style: {},
      children: [],
      textContent: '',
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      addEventListener() {}
    };
    createdNodes.push(node);
    return node;
  }

  const sandbox = {
    Promise,
    Date,
    setTimeout: (fn, ms) => (ms >= 1000 ? 0 : setTimeout(fn, ms)),
    clearTimeout,
    torBrowserAPI: { isElectron: true },
    navigator: {},
    localStorage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k)
    },
    caches: {
      keys: async () => ['papaleguas-pwa-2026.12.18-v294', 'papaleguas-ppl-wasm-v2', 'papaleguas-media-thumbs-v1'],
      delete: async (k) => {
        deletedCaches.push(k);
        return true;
      }
    },
    location: {
      protocol: 'file:',
      reload: () => { reloadCount++; }
    },
    document: {
      hidden: false,
      body: {
        appendChild: (n) => {
          bodyChildren.push(n);
          return n;
        }
      },
      getElementById: (id) => bodyChildren.find((n) => n && n.id === id) || null,
      createElement: makeNode,
      createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
      addEventListener: () => {}
    },
    fetch: async (url) => {
      fetchedUrls.push(String(url));
      return {
        ok: true,
        status: 200,
        json: async () => ({ serverVersion: '2026.12.18-v295<img onerror=alert(1)>' })
      };
    },
    console
  };
  sandbox.window = sandbox;
  sandbox.window.parent = sandbox;
  sandbox.window.top = sandbox;

  vm.runInNewContext(autoUpdateCode, sandbox, { filename: 'src/auto-update.js' });

  assert.equal(typeof sandbox.papaleguasCheckUpdate, 'function');
  assert.equal(typeof sandbox.papaleguasForceUpdate, 'function');

  await sandbox.papaleguasCheckUpdate(true);
  assert.ok(fetchedUrls[0].startsWith('http://localhost:8080/api/session-info?_pl_upd='));
  const pill = bodyChildren.find((n) => n.id === 'pl-update-ready-pill');
  assert.ok(pill, 'Deve montar banner de atualização mesmo sem Service Worker');
  assert.match(pill.children[0].textContent, /Nova versão v295<img onerror=alert\(1\)>/);
  assert.equal(pill.innerHTML, undefined);

  await sandbox.papaleguasForceUpdate();
  assert.deepEqual(deletedCaches, ['papaleguas-pwa-2026.12.18-v294']);
  assert.equal(reloadCount, 1);
  assert.equal(store.get('pl_app_version'), undefined);
});

test('auto-update.js aguarda reg.update(), envia SKIP_WAITING e recarrega no controllerchange', async () => {
  const autoUpdateCode = fs.readFileSync(path.join(__dirname, '../src/auto-update.js'), 'utf8');
  const events = [];
  const swListeners = new Map();
  let reloadCount = 0;

  const waitingWorker = {
    state: 'installed',
    postMessage(msg) {
      events.push(['postMessage', msg]);
      const fn = swListeners.get('controllerchange');
      if (fn) setTimeout(() => fn(), 5);
    }
  };
  const fakeReg = {
    waiting: null,
    installing: null,
    addEventListener: () => {},
    async update() {
      await new Promise((r) => setTimeout(r, 15));
      events.push(['update-done']);
      fakeReg.waiting = waitingWorker;
    }
  };

  const sandbox = {
    Promise,
    Date,
    setTimeout,
    clearTimeout,
    navigator: {
      serviceWorker: {
        register: async () => fakeReg,
        getRegistration: async () => fakeReg,
        addEventListener: (ev, fn) => swListeners.set(ev, fn),
        removeEventListener: (ev) => swListeners.delete(ev)
      }
    },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    caches: {
      keys: async () => ['papaleguas-pwa-2026.12.18-v294'],
      delete: async (k) => {
        events.push(['cache-deleted', k]);
        return true;
      }
    },
    location: {
      protocol: 'https:',
      reload: () => {
        events.push(['reload']);
        reloadCount++;
      }
    },
    document: {
      hidden: false,
      body: { appendChild: () => {} },
      getElementById: () => null,
      createElement: () => ({ style: {}, appendChild() {}, addEventListener() {} }),
      createTextNode: (t) => ({ textContent: t }),
      addEventListener: () => {}
    },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    console
  };
  sandbox.window = sandbox;
  sandbox.window.parent = sandbox;
  sandbox.window.top = sandbox;

  vm.runInNewContext(autoUpdateCode, sandbox, { filename: 'src/auto-update.js' });
  await new Promise((r) => setTimeout(r, 25));
  events.length = 0;
  await sandbox.papaleguasForceUpdate();

  assert.equal(reloadCount, 1);
  assert.deepEqual(events.map((e) => e[0]), ['cache-deleted', 'update-done', 'postMessage', 'reload']);
  assert.equal(events[2][1].type, 'SKIP_WAITING');
});
