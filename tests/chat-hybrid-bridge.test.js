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

  let swCalledOnFileProto = 0;
  const sandbox = {
    Promise,
    Date,
    setTimeout: (fn, ms) => (ms >= 1000 ? 0 : setTimeout(fn, ms)),
    clearTimeout,
    torBrowserAPI: { isElectron: true },
    navigator: {
      serviceWorker: {
        register: async () => { swCalledOnFileProto++; return {}; },
        getRegistration: async () => { swCalledOnFileProto++; return null; }
      }
    },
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
  assert.equal(swCalledOnFileProto, 0, 'Não deve chamar ServiceWorker em protocolo file:// (Electron Desktop)');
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

test('hybrid-bridge.js roteia client-log em Electron file:// para localhost:8080, ignora data:/file: e restaura idle em no-match Android', async () => {
  const bridgeCode = fs.readFileSync(path.join(__dirname, '../src/hybrid-bridge.js'), 'utf8');
  const fetchCalls = [];
  let beaconCalled = 0;

  const sandbox = {
    URL,
    Date,
    Math,
    Blob: class MockBlob {
      constructor(parts, opts) { this.parts = parts; this.type = opts && opts.type; }
    },
    Event: class MockEvent {
      constructor(type) { this.type = type; }
    },
    torBrowserAPI: { isElectron: true },
    navigator: {
      userAgent: 'Mozilla/5.0 Electron/34.0.0 PapaleguasDesktop',
      sendBeacon: () => { beaconCalled++; return true; }
    },
    location: { pathname: '/index.html', protocol: 'file:', origin: 'null', href: 'file:///app/src/index.html' },
    document: {
      cookie: '',
      head: { firstChild: null, appendChild() {} },
      documentElement: { firstChild: null, appendChild() {} },
      activeElement: null,
      querySelector: () => null,
      getElementById: () => null,
      createElement: (tag) => ({ tagName: tag.toUpperCase(), id: '', textContent: '' })
    },
    fetch: async (resource, init) => {
      fetchCalls.push({ resource, init });
      return { ok: true, status: 200, json: async () => ({}) };
    },
    addEventListener: () => {},
    setTimeout,
    clearTimeout
  };
  sandbox.window = sandbox;
  sandbox.window.parent = sandbox;
  sandbox.window.top = sandbox;

  vm.runInNewContext(bridgeCode, sandbox, { filename: 'src/hybrid-bridge.js' });

  // 1. Não injeta cabeçalho ngrok em data:URL mesmo quando location.origin === 'null' (file://)
  await sandbox.fetch('data:text/plain,hello');
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].init, undefined);

  // 2. Erros em Electron file:// devem ir para http://localhost:8080/api/client-log via fetch (sem sendBeacon em file://)
  sandbox.__papaReportError({ kind: 'onerror', message: 'electron file error test', source: 'renderer.js', line: 12 });
  await new Promise((r) => setTimeout(r, 2600));
  assert.equal(beaconCalled, 0);
  const logCall = fetchCalls.find((c) => c.resource === 'http://localhost:8080/api/client-log');
  assert.ok(logCall, 'client-log em Electron file:// deve usar http://localhost:8080/api/client-log');
  assert.equal(logCall.init.method, 'POST');

  // 3. No Android nativo, errorCode === 'no-match' deve sempre disparar onStateChange('idle')
  const { sandbox: androidBox } = loadHybridBridgeEnv({ withAndroidVoice: true });
  const states = [];
  const classes = new Set();
  const inputEl = { placeholder: 'Fale...', value: '', getAttribute: () => 'Fale...', dispatchEvent: () => {} };
  const buttonEl = {
    title: 'Mic',
    getAttribute: () => 'Mic',
    classList: {
      toggle: (c, f) => (f ? classes.add(c) : classes.delete(c)),
      remove: (...list) => list.forEach((c) => classes.delete(c))
    }
  };
  const p = androidBox.PapaleguasVoice.start({
    buttonEl,
    inputEl,
    onStateChange: (s) => states.push(s)
  });
  androidBox.__pplDeliverNativeVoiceResult('', 'no-match');
  await p;
  assert.deepEqual(states, ['listening', 'idle']);
  assert.equal(classes.has('is-listening'), false);
  assert.match(inputEl.placeholder, /Não entendi/);
});

test('hybrid-bridge.js em iframe Android retransmite voz nativa para o frame topo mesmo quando PapaleguasAndroid existe no iframe', async () => {
  const { sandbox: topBox, getVoiceCallArgs } = loadHybridBridgeEnv({ withAndroidVoice: true });
  const topListeners = {};
  topBox.addEventListener = (ev, fn) => { topListeners[ev] = fn; };
  // Recarrega no topBox para capturar listener de message
  const bridgeCode = fs.readFileSync(path.join(__dirname, '../src/hybrid-bridge.js'), 'utf8');
  let topVoiceArgs = null;
  topBox.PapaleguasAndroid.startVoiceRecognition = (lang, prompt) => { topVoiceArgs = { lang, prompt }; };
  vm.runInNewContext(bridgeCode, topBox, { filename: 'src/hybrid-bridge.js' });

  const childListeners = {};
  let childDirectVoiceCalls = 0;
  const childBox = {
    URL,
    Date,
    Math,
    Blob: topBox.Blob,
    Event: topBox.Event,
    navigator: topBox.navigator,
    location: { pathname: '/newtab.html', protocol: 'https:', origin: 'https://papaleguas.app', href: 'https://papaleguas.app/newtab.html' },
    document: {
      cookie: '',
      head: { firstChild: null, appendChild() {} },
      documentElement: { firstChild: null, appendChild() {} },
      activeElement: null,
      querySelector: () => null,
      getElementById: () => null,
      createElement: (tag) => ({ tagName: tag.toUpperCase(), id: '', textContent: '' })
    },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    addEventListener: (ev, fn) => { childListeners[ev] = fn; },
    postMessage: (msg) => {
      if (childListeners.message) childListeners.message({ data: msg, source: topBox });
    },
    setTimeout,
    clearTimeout,
    PapaleguasAndroid: {
      supportsNativeVoice: () => true,
      startVoiceRecognition: () => { childDirectVoiceCalls++; }
    }
  };
  childBox.window = childBox;
  childBox.window.parent = topBox;
  childBox.window.top = topBox;
  topBox.postMessage = (msg) => {
    if (topListeners.message) topListeners.message({ data: msg, source: childBox });
  };

  vm.runInNewContext(bridgeCode, childBox, { filename: 'src/hybrid-bridge.js' });

  let gotResult = '';
  const inputEl = { placeholder: 'Pesquisar', value: '', getAttribute: () => 'Pesquisar', dispatchEvent: () => {} };
  const p = childBox.PapaleguasVoice.start({
    inputEl,
    lang: 'pt-BR',
    prompt: 'Fale sua pesquisa...',
    onResult: (txt) => { gotResult = txt; }
  });

  // Iframe NÃO deve chamar PapaleguasAndroid local diretamente; deve delegar ao frame topo
  assert.equal(childDirectVoiceCalls, 0);
  assert.deepEqual(topVoiceArgs, { lang: 'pt-BR', prompt: 'Fale sua pesquisa...' });
  assert.equal(getVoiceCallArgs(), null);

  // MainActivity.deliverNativeVoiceResult sempre executa no frame topo
  topBox.__pplDeliverNativeVoiceResult('previsão do tempo hoje', '');
  await p;
  assert.equal(gotResult, 'previsão do tempo hoje');
  assert.equal(inputEl.value, 'previsão do tempo hoje');
});

test('window.fetch ignora AbortError no streak de erros, cancela retry ao abortar e zera streak no retry bem-sucedido', async () => {
  const { sandbox } = loadHybridBridgeEnv({ withAndroidVoice: false });
  const bridgeCode = fs.readFileSync(path.join(__dirname, '../src/hybrid-bridge.js'), 'utf8');
  let mode = 'abort';
  let calls = 0;
  sandbox.__pplAdaptiveBackoffMs = () => 180;
  sandbox.fetch = async () => {
    calls++;
    if (mode === 'abort') {
      const err = new Error('The operation was aborted.');
      err.name = 'AbortError';
      throw err;
    }
    if (mode === 'flaky' && calls === 1) {
      throw new Error('temporary network error');
    }
    return { ok: true, status: 200 };
  };
  vm.runInNewContext(bridgeCode, sandbox, { filename: 'src/hybrid-bridge.js' });

  // 1. AbortError não deve incrementar __pplConnErrorStreak nem disparar retry
  const ac1 = new AbortController();
  ac1.abort();
  await assert.rejects(() => sandbox.fetch('/api/search?q=a', { signal: ac1.signal }), { name: 'AbortError' });
  assert.equal(calls, 1);
  assert.equal(sandbox.__pplConnErrorStreak || 0, 0);

  // 2. Abort durante a espera de backoff deve cancelar imediatamente sem segunda chamada
  calls = 0;
  mode = 'flaky';
  const ac2 = new AbortController();
  const tStart = Date.now();
  const pending = sandbox.fetch('/api/search?q=b', { signal: ac2.signal });
  setTimeout(() => ac2.abort(new Error('cancelled-by-user')), 20);
  await assert.rejects(() => pending, /cancelled-by-user/);
  assert.ok(Date.now() - tStart < 150, 'não deve esperar todo o backoff após abort');
  assert.equal(calls, 1);

  // 3. Retry GET bem-sucedido deve zerar __pplConnErrorStreak
  calls = 0;
  mode = 'flaky';
  const okRes = await sandbox.fetch('/api/search?q=c');
  assert.equal(okRes.status, 200);
  assert.equal(calls, 2);
  assert.equal(sandbox.__pplConnErrorStreak, 0);
});

test('Whisper voice capture aborta upload preso ao cancelar/clicar novamente e libera tracks se recorder.start falhar', async () => {
  const { sandbox } = loadHybridBridgeEnv({ withAndroidVoice: false });
  const bridgeCode = fs.readFileSync(path.join(__dirname, '../src/hybrid-bridge.js'), 'utf8');

  let trackStopped = 0;
  let whisperAborted = false;
  let resolveSlowWhisper = null;
  let shouldThrowStart = false;
  let recorderInstance = null;

  sandbox.AbortController = AbortController;
  sandbox.alert = () => {};
  sandbox.Blob = class MockAudioBlob {
    constructor(parts, opts) {
      this.parts = parts;
      this.type = opts && opts.type;
      this.size = 1024;
    }
  };
  sandbox.navigator = {
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Electron/30.0.0',
    sendBeacon: () => true,
    mediaDevices: {
      getUserMedia: async () => ({
        getTracks: () => [{ stop: () => { trackStopped++; } }]
      })
    }
  };
  sandbox.MediaRecorder = class MockMediaRecorder {
    static isTypeSupported(m) { return m === 'audio/webm'; }
    constructor() {
      this.mimeType = 'audio/webm';
      recorderInstance = this;
    }
    start() {
      if (shouldThrowStart) throw new Error('mic busy');
    }
    stop() {
      if (this.ondataavailable) this.ondataavailable({ data: { size: 1024 } });
      if (this.onstop) this.onstop();
    }
  };
  sandbox.fetch = (url, init) => new Promise((resolve, reject) => {
    if (String(url).includes('/api/whisper')) {
      if (init && init.signal) {
        init.signal.addEventListener('abort', () => {
          whisperAborted = true;
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        }, { once: true });
      }
      resolveSlowWhisper = resolve;
      return;
    }
    resolve({ ok: true, status: 200, json: async () => ({}) });
  });

  vm.runInNewContext(bridgeCode, sandbox, { filename: 'src/hybrid-bridge.js' });

  const classes = new Set();
  const buttonEl = {
    title: 'Voz',
    getAttribute: () => 'Voz',
    classList: { toggle: (c, f) => (f ? classes.add(c) : classes.delete(c)) }
  };
  const inputEl = {
    placeholder: 'Pergunte',
    value: '',
    getAttribute: () => 'Pergunte',
    dispatchEvent: () => {}
  };
  let delivered = '';
  let endCalls = 0;

  await sandbox.PapaleguasVoice.start({
    buttonEl,
    inputEl,
    onResult: (t) => { delivered = t; },
    onEnd: () => { endCalls++; }
  });
  assert.equal(sandbox.PapaleguasVoice.isActive(), true);
  assert.ok(recorderInstance);

  // Primeiro clique enquanto grava: encerra captura e entra em upload /api/whisper
  sandbox.PapaleguasVoice.stop();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(inputEl.placeholder, '⏳ Transcrevendo voz...');
  assert.equal(sandbox.PapaleguasVoice.isActive(), true);

  // Segundo clique enquanto transcrição está presa: deve abortar fetch e restaurar idle imediatamente
  sandbox.PapaleguasVoice.stop();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(whisperAborted, true);
  assert.equal(sandbox.PapaleguasVoice.isActive(), false);
  assert.equal(classes.has('is-listening'), false);
  assert.equal(endCalls, 1);
  assert.equal(delivered, '');

  // Se uma resposta atrasada resolver depois do cancelamento, não deve entregar texto
  if (resolveSlowWhisper) {
    resolveSlowWhisper({ ok: true, status: 200, json: async () => ({ text: 'texto tardio' }) });
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(delivered, '');
  assert.equal(endCalls, 1);

  // Se recorder.start() falhar, tracks do microfone devem ser encerrados imediatamente
  shouldThrowStart = true;
  const beforeStops = trackStopped;
  await sandbox.PapaleguasVoice.start({ buttonEl, inputEl });
  assert.equal(trackStopped, beforeStops + 1);
  assert.equal(sandbox.PapaleguasVoice.isActive(), false);
});

test('auto-update.js aborta checkServerVersion preso por timeout, permite retry imediato apos falha e aguarda installing >900ms', async () => {
  const autoUpdateCode = fs.readFileSync(path.join(__dirname, '../src/auto-update.js'), 'utf8');
  let fetchCount = 0;
  let abortedFirst = false;
  let reloadCount = 0;
  const swListeners = new Map();
  const stateListeners = [];
  let skipWaitingSent = false;

  const installingWorker = {
    state: 'installing',
    addEventListener: (ev, fn) => { if (ev === 'statechange') stateListeners.push(fn); },
    removeEventListener: () => {},
    postMessage(msg) {
      if (msg && msg.type === 'SKIP_WAITING') {
        skipWaitingSent = true;
        const fn = swListeners.get('controllerchange');
        if (fn) setTimeout(() => fn(), 5);
      }
    }
  };
  const fakeReg = {
    waiting: null,
    installing: installingWorker,
    addEventListener: () => {},
    async update() {}
  };

  const sandbox = {
    Promise,
    Date,
    AbortController,
    setTimeout,
    clearTimeout,
    __pplUpdateCheckTimeoutMs: 35,
    navigator: {
      serviceWorker: {
        register: async () => fakeReg,
        getRegistration: async () => fakeReg,
        addEventListener: (ev, fn) => swListeners.set(ev, fn),
        removeEventListener: (ev) => swListeners.delete(ev)
      }
    },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    caches: { keys: async () => [], delete: async () => true },
    location: { protocol: 'https:', reload: () => { reloadCount++; } },
    document: {
      hidden: false,
      body: { appendChild: () => {} },
      getElementById: () => null,
      createElement: () => ({ style: {}, appendChild() {}, addEventListener() {} }),
      createTextNode: (t) => ({ textContent: t }),
      addEventListener: () => {}
    },
    fetch: (url, opts) => {
      fetchCount++;
      if (fetchCount === 1) {
        return new Promise((_, reject) => {
          if (opts && opts.signal) {
            opts.signal.addEventListener('abort', () => {
              abortedFirst = true;
              const err = new Error('Aborted');
              err.name = 'AbortError';
              reject(err);
            }, { once: true });
          }
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ serverVersion: '2026.12.24-v325' })
      });
    },
    console
  };
  sandbox.window = sandbox;
  sandbox.window.parent = sandbox;
  sandbox.window.top = sandbox;

  vm.runInNewContext(autoUpdateCode, sandbox, { filename: 'src/auto-update.js' });
  // Cancela timer inicial de 1200ms apenas aguardando a chamada explícita:
  const firstRes = await sandbox.papaleguasCheckUpdate(false);
  assert.equal(firstRes, null);
  assert.equal(abortedFirst, true);

  // Após falha por timeout, nova chamada não-forçada NÃO deve ficar bloqueada pelo throttle de 15s
  const secondRes = await sandbox.papaleguasCheckUpdate(false);
  assert.equal(secondRes, '2026.12.24-v325');
  assert.equal(fetchCount, 2);

  // Agora valida que triggerManualUpdate espera o worker installing concluir (>900ms) sem recarregar cedo demais
  const updatePromise = sandbox.papaleguasForceUpdate();
  await new Promise((r) => setTimeout(r, 980));
  assert.equal(reloadCount, 0, 'Não deve recarregar aos 900ms enquanto worker installing ainda está baixando');
  assert.equal(skipWaitingSent, false);

  installingWorker.state = 'installed';
  stateListeners.forEach((fn) => fn());
  await updatePromise;
  assert.equal(skipWaitingSent, true);
  assert.equal(reloadCount, 1);
});

test('Android native voice limpa timeout/pendingTopNativeVoice, destrava ao re-clicar e não deixa iframe preso ao sobrescrever no topo', async () => {
  const bridgeCode = fs.readFileSync(path.join(__dirname, '../src/hybrid-bridge.js'), 'utf8');
  const topListeners = {};
  let topCalls = 0;
  const topBox = {
    URL,
    Date,
    Math,
    Blob: class MockBlob {},
    Event: class MockEvent { constructor(t) { this.type = t; } },
    navigator: { userAgent: 'PapaleguasAndroidApp/1.0', sendBeacon: () => true },
    location: { pathname: '/', protocol: 'https:', origin: 'https://papaleguas.app', href: 'https://papaleguas.app/' },
    document: {
      cookie: '',
      head: { firstChild: null, appendChild() {} },
      documentElement: { firstChild: null, appendChild() {} },
      activeElement: null,
      querySelector: () => null,
      getElementById: () => null,
      createElement: (tag) => ({ tagName: tag.toUpperCase(), id: '', textContent: '' })
    },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    addEventListener: (ev, fn) => { topListeners[ev] = fn; },
    setTimeout,
    clearTimeout,
    __pplNativeVoiceTimeoutMs: 40,
    PapaleguasAndroid: {
      supportsNativeVoice: () => true,
      startVoiceRecognition: () => { topCalls++; }
    }
  };
  topBox.window = topBox;
  topBox.window.parent = topBox;
  topBox.window.top = topBox;
  vm.runInNewContext(bridgeCode, topBox, { filename: 'src/hybrid-bridge.js' });

  const childListeners = {};
  const childBox = {
    URL,
    Date,
    Math,
    Blob: topBox.Blob,
    Event: topBox.Event,
    navigator: topBox.navigator,
    location: { pathname: '/newtab.html', protocol: 'https:', origin: 'https://papaleguas.app', href: 'https://papaleguas.app/newtab.html' },
    document: topBox.document,
    fetch: topBox.fetch,
    addEventListener: (ev, fn) => { childListeners[ev] = fn; },
    postMessage: (msg) => {
      if (childListeners.message) childListeners.message({ data: msg, source: topBox });
    },
    setTimeout,
    clearTimeout
  };
  childBox.window = childBox;
  childBox.window.parent = topBox;
  childBox.window.top = topBox;
  topBox.postMessage = (msg) => {
    if (topListeners.message) topListeners.message({ data: msg, source: childBox });
  };
  vm.runInNewContext(bridgeCode, childBox, { filename: 'src/hybrid-bridge.js' });

  // 1) Iframe inicia voz nativa; topo inicia logo em seguida -> iframe anterior deve ser encerrado com segurança
  let childEnded = null;
  const childPromise = childBox.PapaleguasVoice.start({
    inputEl: { placeholder: '', value: '', getAttribute: () => '', dispatchEvent: () => {} },
    onEnd: (ok) => { childEnded = ok; }
  });

  const classes = new Set();
  const btn = {
    title: 'Mic',
    getAttribute: () => 'Mic',
    classList: {
      toggle: (c, f) => (f ? classes.add(c) : classes.delete(c)),
      remove: (...l) => l.forEach((c) => classes.delete(c))
    }
  };
  let topResults = 0;
  let topEndCount = 0;
  const topInput = { placeholder: 'Fale', value: '', getAttribute: () => 'Fale', dispatchEvent: () => {} };
  const topPromise1 = topBox.PapaleguasVoice.start({
    buttonEl: btn,
    inputEl: topInput,
    onResult: () => { topResults++; },
    onEnd: () => { topEndCount++; }
  });

  await childPromise;
  assert.equal(childEnded, false);
  assert.equal(classes.has('is-listening'), true);

  // 2) Re-clicar no mesmo botão destrava UI imediatamente e ignora entrega tardia do Android
  const topPromiseReclick = topBox.PapaleguasVoice.start({ buttonEl: btn, inputEl: topInput });
  await Promise.all([topPromise1, topPromiseReclick]);
  assert.equal(classes.has('is-listening'), false);
  assert.equal(topEndCount, 1);
  topBox.__pplDeliverNativeVoiceResult('texto tardio ignorado', '');
  assert.equal(topResults, 0);
  assert.equal(topInput.value, '');

  // 3) Timeout limpa pendingTopNativeVoice e encerra sem fallback preso
  let timedOutEnded = null;
  let timedOutErr = null;
  const topPromiseTimeout = topBox.PapaleguasVoice.start({
    buttonEl: btn,
    inputEl: topInput,
    onResult: () => { topResults++; },
    onError: (err) => { timedOutErr = err; },
    onEnd: (ok) => { timedOutEnded = ok; }
  });
  await topPromiseTimeout;
  assert.match(String(timedOutErr && timedOutErr.message), /Microfone indisponível/);
  assert.equal(timedOutEnded, false);
  assert.equal(classes.has('is-listening'), false);
  // Entrega tardia pós-timeout também não deve preencher input
  topBox.__pplDeliverNativeVoiceResult('pos timeout', '');
  assert.equal(topResults, 0);
  assert.equal(topCalls, 3);
});

test('Whisper cancela captura durante getUserMedia pendente, preserva placeholder original e envia client-log no pagehide', async () => {
  const { sandbox } = loadHybridBridgeEnv({ withAndroidVoice: false });
  const beaconCalls = [];
  const docListeners = {};
  const winListeners = {};
  sandbox.navigator.sendBeacon = (url, blob) => {
    beaconCalls.push({ url, blob });
    return true;
  };
  sandbox.addEventListener = (ev, fn) => { winListeners[ev] = fn; };
  sandbox.document.addEventListener = (ev, fn) => { docListeners[ev] = fn; };

  let resolveGum;
  let gumCalls = 0;
  let stoppedTracks = 0;
  let recorderConstructed = 0;
  sandbox.navigator.mediaDevices = {
    getUserMedia: () => {
      gumCalls++;
      return new Promise((resolve) => { resolveGum = resolve; });
    }
  };
  sandbox.MediaRecorder = class MockMediaRecorder {
    constructor() { recorderConstructed++; }
  };

  // Reexecuta hybrid-bridge.js com listeners pagehide/visibilitychange ativos
  const code = fs.readFileSync(path.join(__dirname, '../src/hybrid-bridge.js'), 'utf8');
  vm.runInNewContext(code, sandbox, { filename: 'src/hybrid-bridge.js' });

  const classes = new Set();
  const btn = {
    title: 'Falar',
    getAttribute() { return this.title; },
    classList: {
      toggle: (c, f) => (f ? classes.add(c) : classes.delete(c)),
      remove: (...l) => l.forEach((c) => classes.delete(c))
    }
  };
  const input = {
    placeholder: 'Pergunte algo...',
    value: '',
    getAttribute(name) { return name === 'placeholder' ? this.placeholder : ''; },
    dispatchEvent: () => {}
  };

  let endedCount = 0;
  const p1 = sandbox.PapaleguasVoice.start({
    buttonEl: btn,
    inputEl: input,
    onEnd: () => { endedCount++; }
  });
  // Segundo clique enquanto getUserMedia ainda não resolveu
  const p2 = sandbox.PapaleguasVoice.start({ buttonEl: btn, inputEl: input });
  assert.equal(gumCalls, 1);
  assert.equal(classes.has('is-listening'), false);
  assert.equal(input.placeholder, 'Pergunte algo...');

  resolveGum({
    getTracks: () => [{ stop: () => { stoppedTracks++; } }]
  });
  await Promise.all([p1, p2]);
  assert.equal(stoppedTracks, 1);
  assert.equal(recorderConstructed, 0);
  assert.equal(endedCount, 1);

  // Simula aviso temporário no input e reabertura rápida: placeholder original não deve ser perdido
  input.placeholder = '⚠️ Não entendi. Toque no microfone e fale novamente.';
  const p3 = sandbox.PapaleguasVoice.start({ buttonEl: btn, inputEl: input });
  const p4 = sandbox.PapaleguasVoice.start({ buttonEl: btn, inputEl: input });
  resolveGum({ getTracks: () => [{ stop: () => {} }] });
  await Promise.all([p3, p4]);
  assert.equal(input.placeholder, 'Pergunte algo...');

  // Erro enfileirado deve ser enviado imediatamente ao disparar pagehide
  sandbox.__papaReportError({ kind: 'onerror', message: 'Falha de teste pagehide' });
  assert.equal(beaconCalls.length, 0);
  winListeners.pagehide();
  assert.equal(beaconCalls.length, 1);
  assert.match(beaconCalls[0].url, /\/api\/client-log$/);
});

test('Whisper cancela captura durante AudioContext.resume pendente, limpa sessão no pagehide e auto-update evita SKIP_WAITING duplicado', async () => {
  const { sandbox } = loadHybridBridgeEnv({ withAndroidVoice: false });
  const winListeners = {};
  sandbox.addEventListener = (ev, fn) => { winListeners[ev] = fn; };

  let resolveResume;
  let closedCtx = 0;
  let stoppedTracks = 0;
  let recorderStarted = 0;

  sandbox.navigator.mediaDevices = {
    getUserMedia: async () => ({
      getTracks: () => [{ stop: () => { stoppedTracks++; } }]
    })
  };
  sandbox.MediaRecorder = class MockMediaRecorder {
    start() { recorderStarted++; }
    stop() {}
  };
  sandbox.AudioContext = class MockAudioContext {
    constructor() { this.state = 'suspended'; }
    resume() { return new Promise((r) => { resolveResume = r; }); }
    createMediaStreamSource() { return { connect: () => {} }; }
    createAnalyser() { return { fftSize: 512 }; }
    close() { this.state = 'closed'; closedCtx++; }
  };

  const bridgeCode = fs.readFileSync(path.join(__dirname, '../src/hybrid-bridge.js'), 'utf8');
  vm.runInNewContext(bridgeCode, sandbox, { filename: 'src/hybrid-bridge.js' });

  const classes = new Set();
  const btn = {
    title: 'Falar',
    getAttribute() { return this.title; },
    classList: {
      toggle: (c, f) => (f ? classes.add(c) : classes.delete(c)),
      remove: (...l) => l.forEach((c) => classes.delete(c))
    }
  };
  const input = { placeholder: 'Pergunte algo...', value: '', getAttribute() { return this.placeholder; }, dispatchEvent: () => {} };

  const pStart = sandbox.PapaleguasVoice.start({ buttonEl: btn, inputEl: input });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(typeof resolveResume, 'function');
  // Cancela no meio do audioCtx.resume() pendente (ex.: pagehide / navegação)
  winListeners.pagehide();
  resolveResume();
  await pStart;

  assert.equal(stoppedTracks, 1);
  assert.equal(closedCtx, 1);
  assert.equal(recorderStarted, 0);
  assert.equal(classes.has('is-listening'), false);
  assert.equal(sandbox.PapaleguasVoice.isActive(), false);

  // auto-update.js não deve anexar listeners duplicados nem enviar SKIP_WAITING repetido no mesmo installing worker
  let postMsgs = 0;
  const stateHandlers = [];
  const installingWorker = {
    state: 'installing',
    addEventListener: (ev, fn) => { if (ev === 'statechange') stateHandlers.push(fn); },
    removeEventListener: () => {},
    postMessage: (msg) => { if (msg && msg.type === 'SKIP_WAITING') postMsgs++; }
  };
  let updateFoundCb = null;
  const reg = {
    installing: installingWorker,
    waiting: null,
    addEventListener: (ev, fn) => { if (ev === 'updatefound') updateFoundCb = fn; },
    update: async () => {
      if (updateFoundCb) updateFoundCb();
    }
  };
  const updSandbox = {
    navigator: {
      serviceWorker: {
        register: async () => reg,
        getRegistration: async () => reg,
        addEventListener: () => {},
        removeEventListener: () => {}
      }
    },
    location: { protocol: 'https:', reload: () => {} },
    document: { hidden: false, getElementById: () => null, addEventListener: () => {} },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    fetch: async () => ({ ok: true, json: async () => ({}) }),
    setTimeout,
    clearTimeout
  };
  updSandbox.window = updSandbox;
  updSandbox.window.parent = updSandbox;
  updSandbox.window.top = updSandbox;
  const updCode = fs.readFileSync(path.join(__dirname, '../src/auto-update.js'), 'utf8');
  vm.runInNewContext(updCode, updSandbox, { filename: 'src/auto-update.js' });

  const updPromise = updSandbox.papaleguasForceUpdate();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(stateHandlers.length, 1);
  installingWorker.state = 'installed';
  stateHandlers[0]();
  assert.equal(postMsgs, 1);
  await updPromise;
});

test('auto-update.js atualiza banner existente para versão mais nova e agenda reload pós-SKIP_WAITING tardio', async () => {
  const autoUpdateCode = fs.readFileSync(path.join(__dirname, '../src/auto-update.js'), 'utf8');
  const store = new Map([['pl_app_version', '2026.12.28-v374']]);
  const bodyChildren = [];
  let serverVerResp = '2026.12.28-v375';
  let reloadCount = 0;

  function makeNode(tag) {
    return {
      tagName: String(tag || 'DIV').toUpperCase(),
      id: '',
      style: {},
      children: [],
      firstChild: null,
      textContent: '',
      appendChild(child) {
        if (!this.firstChild) this.firstChild = child;
        this.children.push(child);
        return child;
      },
      addEventListener() {}
    };
  }

  const stateHandlers = [];
  const installingWorker = {
    state: 'installing',
    addEventListener: (ev, fn) => { if (ev === 'statechange') stateHandlers.push(fn); },
    removeEventListener: () => {},
    postMessage: () => {}
  };
  const reg = {
    installing: installingWorker,
    waiting: null,
    addEventListener: () => {},
    update: async () => {}
  };

  const updSandbox = {
    Promise,
    Date,
    setTimeout,
    clearTimeout,
    navigator: {
      serviceWorker: {
        register: async () => reg,
        getRegistration: async () => reg,
        addEventListener: () => {},
        removeEventListener: () => {}
      }
    },
    localStorage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k)
    },
    location: {
      protocol: 'https:',
      reload: () => { reloadCount++; }
    },
    document: {
      hidden: false,
      body: { appendChild: (n) => { bodyChildren.push(n); return n; } },
      getElementById: (id) => bodyChildren.find((n) => n && n.id === id) || null,
      createElement: makeNode,
      createTextNode: (t) => ({ textContent: t }),
      addEventListener: () => {}
    },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ serverVersion: serverVerResp }) }),
    console
  };
  updSandbox.window = updSandbox;
  updSandbox.window.parent = updSandbox;
  updSandbox.window.top = updSandbox;

  vm.runInNewContext(autoUpdateCode, updSandbox, { filename: 'src/auto-update.js' });
  await updSandbox.papaleguasCheckUpdate(true);
  const pill = bodyChildren.find((n) => n.id === 'pl-update-ready-pill');
  assert.ok(pill);
  assert.match(pill.firstChild.textContent, /Nova versão v375/);

  serverVerResp = '2026.12.28-v376';
  await updSandbox.papaleguasCheckUpdate(true);
  assert.match(pill.firstChild.textContent, /Nova versão v376/);

  const t0 = Date.now();
  const forcePromise = updSandbox.papaleguasForceUpdate();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(reloadCount, 0);
  installingWorker.state = 'installed';
  stateHandlers[0]();
  await forcePromise;
  const elapsedMs = Date.now() - t0;
  assert.equal(reloadCount, 1);
  assert.ok(elapsedMs < 2200, `Deveria recarregar via postSkipTimer (~900ms), levou ${elapsedMs}ms`);
});

test('hybrid-bridge.js propaga cancelamento de voz nativa do iframe para o topo evitando resposta atrasada órfã', async () => {
  const bridgeCode = fs.readFileSync(path.join(__dirname, '../src/hybrid-bridge.js'), 'utf8');
  const topListeners = {};
  const iframeListeners = {};
  let nativeCalls = 0;

  const topBox = {
    URL,
    Date,
    Math,
    Event: class MockEvent { constructor(t) { this.type = t; } },
    navigator: { userAgent: 'PapaleguasAndroidApp/1.0' },
    PapaleguasAndroid: {
      supportsNativeVoice: () => true,
      startVoiceRecognition: () => { nativeCalls++; }
    },
    location: { href: 'https://papaleguas.app/', origin: 'https://papaleguas.app', pathname: '/' },
    document: { querySelector: () => null, getElementById: () => null, createElement: () => ({}), addEventListener: () => {}, head: { firstChild: null, appendChild() {} } },
    fetch: async () => ({ ok: true }),
    setTimeout,
    clearTimeout,
    addEventListener: (ev, fn) => { topListeners[ev] = fn; }
  };
  topBox.window = topBox;
  topBox.parent = topBox;
  topBox.top = topBox;

  const iframeBox = {
    URL,
    Date,
    Math,
    Event: class MockEvent { constructor(t) { this.type = t; } },
    navigator: { userAgent: 'PapaleguasAndroidApp/1.0' },
    location: { href: 'https://papaleguas.app/chat', origin: 'https://papaleguas.app', pathname: '/chat' },
    document: { querySelector: () => null, getElementById: () => null, createElement: () => ({}), addEventListener: () => {}, head: { firstChild: null, appendChild() {} } },
    fetch: async () => ({ ok: true }),
    setTimeout,
    clearTimeout,
    addEventListener: (ev, fn) => { iframeListeners[ev] = fn; }
  };
  iframeBox.window = iframeBox;
  iframeBox.top = topBox;
  iframeBox.parent = {
    PapaleguasAndroid: topBox.PapaleguasAndroid,
    postMessage: (data) => {
      if (topListeners.message) topListeners.message({ data, source: iframeBox });
    }
  };
  iframeBox.postMessage = (data) => {
    if (iframeListeners.message) iframeListeners.message({ data, source: topBox });
  };

  vm.runInNewContext(bridgeCode, topBox, { filename: 'src/hybrid-bridge.js' });
  vm.runInNewContext(bridgeCode, iframeBox, { filename: 'src/hybrid-bridge.js' });

  const input = { placeholder: 'Pergunte...', value: '', getAttribute() { return this.placeholder; }, dispatchEvent: () => {} };
  const btn = { title: 'Voz', getAttribute() { return this.title; }, classList: { toggle: () => {} } };
  const results = [];
  const p1 = iframeBox.PapaleguasVoice.start({
    buttonEl: btn,
    inputEl: input,
    onResult: (t) => results.push(t)
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(nativeCalls, 1);

  // Cancela no iframe (ex.: usuário tocou para parar ou fechou) antes do Android responder
  iframeBox.PapaleguasVoice.cancel();
  await p1;

  // Se o Android entregar um resultado atrasado da sessão cancelada, o topo não deve reenviar para o iframe
  topBox.__pplDeliverNativeVoiceResult('texto atrasado fantasma', '');
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(results, []);
  assert.equal(input.value, '');
});

test('hybrid-bridge.js propaga cancelamento em iframe aninhado e WebSpeech ignora onresult duplicado após final/cancel', async () => {
  const bridgeCode = fs.readFileSync(path.join(__dirname, '../src/hybrid-bridge.js'), 'utf8');
  const topListeners = {};
  const midListeners = {};
  const childListeners = {};
  let nativeCalls = 0;

  const makeDoc = () => ({
    querySelector: () => null,
    getElementById: () => null,
    createElement: () => ({}),
    addEventListener: () => {},
    head: { firstChild: null, appendChild() {} }
  });

  const topBox = {
    URL, Date, Math,
    Event: class MockEvent { constructor(t) { this.type = t; } },
    navigator: { userAgent: 'PapaleguasAndroidApp/1.0' },
    PapaleguasAndroid: {
      supportsNativeVoice: () => true,
      startVoiceRecognition: () => { nativeCalls++; }
    },
    location: { href: 'https://papaleguas.app/', origin: 'https://papaleguas.app', pathname: '/' },
    document: makeDoc(),
    fetch: async () => ({ ok: true }),
    setTimeout, clearTimeout,
    addEventListener: (ev, fn) => { topListeners[ev] = fn; }
  };
  topBox.window = topBox;
  topBox.parent = topBox;
  topBox.top = topBox;

  const midBox = {
    URL, Date, Math,
    Event: class MockEvent { constructor(t) { this.type = t; } },
    navigator: { userAgent: 'PapaleguasAndroidApp/1.0' },
    location: { href: 'https://papaleguas.app/newtab', origin: 'https://papaleguas.app', pathname: '/newtab' },
    document: makeDoc(),
    fetch: async () => ({ ok: true }),
    setTimeout, clearTimeout,
    addEventListener: (ev, fn) => { midListeners[ev] = fn; }
  };
  midBox.window = midBox;
  midBox.top = topBox;
  midBox.parent = {
    PapaleguasAndroid: topBox.PapaleguasAndroid,
    postMessage: (data) => { if (topListeners.message) topListeners.message({ data, source: midBox }); }
  };
  midBox.postMessage = (data) => { if (midListeners.message) midListeners.message({ data, source: topBox }); };

  const childBox = {
    URL, Date, Math,
    Event: class MockEvent { constructor(t) { this.type = t; } },
    navigator: { userAgent: 'PapaleguasAndroidApp/1.0' },
    location: { href: 'https://papaleguas.app/chat', origin: 'https://papaleguas.app', pathname: '/chat' },
    document: makeDoc(),
    fetch: async () => ({ ok: true }),
    setTimeout, clearTimeout,
    addEventListener: (ev, fn) => { childListeners[ev] = fn; }
  };
  childBox.window = childBox;
  childBox.top = topBox;
  childBox.parent = {
    PapaleguasAndroid: topBox.PapaleguasAndroid,
    postMessage: (data) => { if (midListeners.message) midListeners.message({ data, source: childBox }); }
  };
  childBox.postMessage = (data) => { if (childListeners.message) childListeners.message({ data, source: midBox }); };

  vm.runInNewContext(bridgeCode, topBox, { filename: 'src/hybrid-bridge.js' });
  vm.runInNewContext(bridgeCode, midBox, { filename: 'src/hybrid-bridge.js' });
  vm.runInNewContext(bridgeCode, childBox, { filename: 'src/hybrid-bridge.js' });

  const childInput = { placeholder: 'Pergunte...', value: '', getAttribute() { return this.placeholder; }, dispatchEvent: () => {} };
  const childBtn = { title: 'Voz', getAttribute() { return this.title; }, classList: { toggle: () => {} } };
  const childResults = [];
  const pNested = childBox.PapaleguasVoice.start({
    buttonEl: childBtn,
    inputEl: childInput,
    onResult: (t) => childResults.push(t)
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(nativeCalls, 1);

  childBox.PapaleguasVoice.cancel();
  await pNested;
  topBox.__pplDeliverNativeVoiceResult('eco aninhado fantasma', '');
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(childResults, []);
  assert.equal(childInput.value, '');

  // WebSpeech: não dispara onResult duas vezes e chama rec.stop() ao receber resultado final
  let speechRecInstance = null;
  let speechStops = 0;
  const speechBox = {
    URL, Date, Math,
    Event: class MockEvent { constructor(t) { this.type = t; } },
    navigator: { userAgent: 'Mozilla/5.0' },
    SpeechRecognition: class MockSpeechRec {
      constructor() { speechRecInstance = this; }
      start() {}
      stop() { speechStops++; }
      abort() {}
    },
    location: { href: 'https://papaleguas.app/chat', origin: 'https://papaleguas.app', pathname: '/chat' },
    document: makeDoc(),
    fetch: async () => ({ ok: true }),
    setTimeout, clearTimeout,
    addEventListener: () => {}
  };
  speechBox.window = speechBox;
  speechBox.parent = speechBox;
  speechBox.top = speechBox;
  vm.runInNewContext(bridgeCode, speechBox, { filename: 'src/hybrid-bridge.js' });

  const speechResults = [];
  const speechInput = { placeholder: 'Pergunte...', value: '', getAttribute() { return this.placeholder; }, dispatchEvent: () => {} };
  const speechBtn = { title: 'Voz', getAttribute() { return this.title; }, classList: { toggle: () => {} } };
  await speechBox.PapaleguasVoice.start({
    buttonEl: speechBtn,
    inputEl: speechInput,
    onResult: (t) => speechResults.push(t)
  });
  assert.ok(speechRecInstance);
  speechRecInstance.onresult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'abrir musica' } }] });
  speechRecInstance.onresult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'duplicado' } }] });
  assert.deepEqual(speechResults, ['abrir musica']);
  assert.equal(speechInput.value, 'abrir musica');
  assert.equal(speechStops, 1);
});

test('auto-update.js remove pill obsoleto quando versao ja coincide e limpa listener updatefound', async () => {
  const updaterCode = fs.readFileSync(path.join(__dirname, '../src/auto-update.js'), 'utf8');
  const store = { pl_app_version: '2026.12.28-v377' };
  let serverVer = '2026.12.28-v378';
  let removedUpdateFound = 0;
  let pillRemoved = false;
  const fakePill = {
    id: 'pl-update-ready-pill',
    firstChild: { textContent: 'Nova versão' },
    parentNode: { removeChild: () => { pillRemoved = true; delete nodes['pl-update-ready-pill']; } }
  };
  const nodes = {};
  const makeNode = (tag) => {
    const n = {
      tagName: tag,
      id: '',
      style: {},
      children: [],
      parentNode: { removeChild: (c) => { if (c.id === 'pl-update-ready-pill') pillRemoved = true; delete nodes[c.id]; } },
      appendChild: (c) => { n.children.push(c); if (c && !n.firstChild) n.firstChild = c; },
      addEventListener: () => {}
    };
    return n;
  };
  const reg = {
    waiting: null,
    installing: null,
    addEventListener: (ev) => { if (ev === 'updatefound') reg._uf++; },
    removeEventListener: (ev) => { if (ev === 'updatefound') removedUpdateFound++; },
    update: async () => {},
    _uf: 0
  };
  const sandbox = {
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; }
    },
    navigator: {
      serviceWorker: {
        register: async () => reg,
        getRegistration: async () => reg,
        addEventListener: () => {},
        removeEventListener: () => {}
      }
    },
    document: {
      hidden: false,
      body: { appendChild: (el) => { if (el && el.id) nodes[el.id] = el; } },
      getElementById: (id) => nodes[id] || null,
      createElement: makeNode,
      createTextNode: (t) => ({ textContent: t }),
      addEventListener: () => {}
    },
    location: { protocol: 'https:', reload: () => {} },
    fetch: async () => ({ ok: true, json: async () => ({ ok: true, serverVersion: serverVer }) }),
    setTimeout, clearTimeout,
    console: { warn: () => {} }
  };
  sandbox.window = sandbox;
  sandbox.parent = sandbox;
  sandbox.top = sandbox;
  vm.runInNewContext(updaterCode, sandbox, { filename: 'src/auto-update.js' });

  await sandbox.papaleguasCheckUpdate(true);
  assert.ok(nodes['pl-update-ready-pill']);
  nodes['pl-update-ready-pill'] = fakePill;
  serverVer = '2026.12.28-v377';
  await sandbox.papaleguasCheckUpdate(true);
  assert.equal(pillRemoved, true);

  await sandbox.papaleguasForceUpdate();
  assert.equal(removedUpdateFound, 1);
});
