'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');

const { buildIpCamLiveHtml, parseSafeCamUrl, buildFreshIpCamFrameUrl } = require('../main/routes/ipcam-live');

function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function extractInlineScript(html) {
  const matches = [...String(html || '').matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)];
  return matches.length > 0 ? matches[matches.length - 1][1] : '';
}

function createScriptHarness(html) {
  const elements = new Map();
  const makeEl = (id, tag = 'div') => {
    const listeners = {};
    const el = {
      id,
      tagName: tag.toUpperCase(),
      textContent: '',
      disabled: false,
      src: '',
      naturalWidth: 0,
      naturalHeight: 0,
      style: {},
      attributes: {},
      setAttribute(k, v) { this.attributes[k] = String(v); },
      removeAttribute(k) {
        delete this.attributes[k];
        if (k === 'src') this.src = '';
      },
      addEventListener(type, fn) {
        listeners[type] = listeners[type] || [];
        listeners[type].push(fn);
      },
      dispatch(type) {
        for (const fn of listeners[type] || []) fn({ type });
      },
      click() {
        this.dispatch('click');
      }
    };
    elements.set(id, el);
    return el;
  };

  const imgEl = makeEl('camLiveImg', 'img');
  const fpsEl = makeEl('camFpsInfo', 'span');
  const statusEl = makeEl('liveStatusText', 'span');
  const dotEl = makeEl('liveDot', 'span');
  const pauseBtn = makeEl('btnPauseCam', 'button');
  const snapBtn = makeEl('btnSnapCam', 'button');
  const fsBtn = makeEl('btnFsCam', 'button');
  const wrapEl = makeEl('camStageWrap', 'div');

  const docListeners = {};
  const winListeners = {};
  const downloads = [];
  const preloaders = [];
  const timers = new Map();
  let nextTimerId = 1;

  class MockImage {
    constructor() {
      this._src = '';
      this.onload = null;
      this.onerror = null;
      preloaders.push(this);
    }
    set src(val) {
      this._src = String(val);
    }
    get src() {
      return this._src;
    }
  }

  const document = {
    hidden: false,
    title: 'Cam',
    fullscreenElement: null,
    getElementById(id) {
      return elements.get(id) || null;
    },
    addEventListener(type, fn) {
      docListeners[type] = docListeners[type] || [];
      docListeners[type].push(fn);
    },
    createElement(tag) {
      if (tag === 'canvas') {
        return {
          width: 0,
          height: 0,
          getContext() {
            return { drawImage() {} };
          },
          toDataURL() {
            return 'data:image/jpeg;base64,MOCKFRAME';
          }
        };
      }
      if (tag === 'a') {
        return {
          download: '',
          href: '',
          click() {
            downloads.push({ download: this.download, href: this.href });
          }
        };
      }
      return {};
    }
  };

  const windowObj = {
    location: { href: 'http://localhost:8080/ipcam-live' },
    addEventListener(type, fn) {
      winListeners[type] = winListeners[type] || [];
      winListeners[type].push(fn);
    }
  };

  const sandbox = {
    window: windowObj,
    document,
    Image: MockImage,
    Date,
    Math,
    encodeURIComponent,
    setTimeout(fn, delay) {
      const id = nextTimerId++;
      timers.set(id, { id, fn, delay });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    }
  };
  sandbox.globalThis = sandbox;

  const script = extractInlineScript(html);
  vm.runInNewContext(script, sandbox);

  return {
    imgEl,
    fpsEl,
    statusEl,
    dotEl,
    pauseBtn,
    snapBtn,
    fsBtn,
    wrapEl,
    document,
    preloaders,
    timers,
    downloads,
    fireVisibility(hidden) {
      document.hidden = hidden;
      for (const fn of docListeners.visibilitychange || []) fn({});
    },
    firePageHide() {
      for (const fn of winListeners.pagehide || []) fn({});
    },
    firePageShow(persisted = true) {
      for (const fn of winListeners.pageshow || []) fn({ persisted });
    },
    runNextTimer() {
      const first = timers.values().next().value;
      if (!first) return false;
      timers.delete(first.id);
      first.fn();
      return true;
    }
  };
}

test('parseSafeCamUrl aceita apenas HTTP/HTTPS e rejeita esquemas perigosos', () => {
  assert.equal(parseSafeCamUrl('http://198.51.100.20/snap.jpg').href, 'http://198.51.100.20/snap.jpg');
  assert.equal(parseSafeCamUrl('https://cam.example.com/live').href, 'https://cam.example.com/live');
  assert.equal(parseSafeCamUrl('javascript:alert(1)'), null);
  assert.equal(parseSafeCamUrl('file:///etc/passwd'), null);
  assert.equal(parseSafeCamUrl(''), null);
});

test('buildIpCamLiveHtml bloqueia link/polling para URLs inválidas ou não-HTTP', () => {
  const html = buildIpCamLiveHtml({
    camUrl: 'javascript:alert(1)',
    camTitle: 'Teste XSS <script>',
    clientId: 'cli_1',
    escapeHtml
  });

  assert.equal(html.includes('/proxy?url='), false);
  assert.equal(html.includes('URL inválida ou ausente'), true);
  assert.equal(html.includes('&lt;script&gt;'), true);

  const harness = createScriptHarness(html);
  assert.equal(harness.statusEl.textContent, 'INDISPONÍVEL');
  assert.equal(harness.pauseBtn.disabled, true);
  assert.equal(harness.snapBtn.disabled, true);
  assert.equal(harness.preloaders.length, 0);
  assert.equal(harness.timers.size, 0);
});

test('snapshot: pausar e retomar rapidamente não duplica timers nem aceita frame obsoleto', () => {
  const html = buildIpCamLiveHtml({
    camUrl: 'http://198.51.100.5/snapshot.jpg',
    camTitle: 'Praça Central',
    clientId: 'cli_2',
    escapeHtml
  });
  const h = createScriptHarness(html);
  assert.equal(h.preloaders.length, 1);
  const preloader = h.preloaders[0];

  // Primeiro quadro completa e agenda 1 único timer
  preloader.onload();
  assert.equal(h.timers.size, 1);
  assert.match(h.fpsEl.textContent, /Quadros ao vivo: 1/);

  // Pausar limpa timer pendente; retomar inicia novo request imediatamente
  h.pauseBtn.click();
  assert.equal(h.timers.size, 0);
  h.pauseBtn.click();
  assert.equal(h.timers.size, 0);

  // Completa segundo quadro: deve existir no máximo 1 timer pendente
  preloader.onload();
  assert.equal(h.timers.size, 1);
  assert.match(h.fpsEl.textContent, /Quadros ao vivo: 2/);

  // Aba oculta cancela timer; aba visível retoma sem duplicar
  h.fireVisibility(true);
  assert.equal(h.timers.size, 0);
  assert.match(h.fpsEl.textContent, /segundo plano/i);

  h.fireVisibility(false);
  assert.equal(h.timers.size, 0);
  preloader.onload();
  assert.equal(h.timers.size, 1);

  h.firePageHide();
  assert.equal(h.timers.size, 0);
});

test('snapBtn ignora captura sem quadro carregado e exporta quando há frame válido', () => {
  const html = buildIpCamLiveHtml({
    camUrl: 'http://198.51.100.6/snapshot.jpg',
    camTitle: 'Porto',
    clientId: 'cli_3',
    escapeHtml
  });
  const h = createScriptHarness(html);

  h.snapBtn.click();
  assert.equal(h.downloads.length, 0);
  assert.match(h.fpsEl.textContent, /Aguardando quadro válido/);

  h.imgEl.naturalWidth = 1280;
  h.imgEl.naturalHeight = 720;
  h.snapBtn.click();
  assert.equal(h.downloads.length, 1);
  assert.equal(h.downloads[0].href, 'data:image/jpeg;base64,MOCKFRAME');
});

test('mjpeg: pausa congela quadro para fechar conexão, retoma stream e reconecta em erro', () => {
  const html = buildIpCamLiveHtml({
    camUrl: 'http://198.51.100.7/mjpg/video.mjpg',
    camTitle: 'Rodovia',
    clientId: 'cli_4',
    escapeHtml
  });
  const h = createScriptHarness(html);
  assert.match(h.imgEl.src, /\/api\/ipcam-frame\?/);
  h.imgEl.naturalWidth = 800;
  h.imgEl.naturalHeight = 600;

  // Pausar MJPEG congela em data URL (encerra conexão HTTP de stream)
  h.pauseBtn.click();
  assert.equal(h.imgEl.src, 'data:image/jpeg;base64,MOCKFRAME');

  // Erro disparado enquanto pausado não agenda reconexão
  h.imgEl.onerror();
  assert.equal(h.timers.size, 0);

  // Retomar reinicia stream MJPEG e erro passa a agendar backoff único
  h.pauseBtn.click();
  assert.match(h.imgEl.src, /\/api\/ipcam-frame\?/);
  h.imgEl.onerror();
  assert.equal(h.timers.size, 1);
  assert.match(h.fpsEl.textContent, /Reconectando stream MJPEG/);

  h.runNextTimer();
  assert.equal(h.timers.size, 0);
  assert.match(h.imgEl.src, /\/api\/ipcam-frame\?/);
});

test('buildFreshIpCamFrameUrl preserva hash, evita && e injeta _ts com segurança', () => {
  assert.equal(
    buildFreshIpCamFrameUrl('http://198.51.100.8/shot.jpg?COUNTER', '12345'),
    'http://198.51.100.8/shot.jpg?12345'
  );
  assert.equal(
    buildFreshIpCamFrameUrl('http://198.51.100.8/shot.jpg?cam=1&#live', '12345'),
    'http://198.51.100.8/shot.jpg?cam=1&_ts=12345#live'
  );
  assert.equal(
    buildFreshIpCamFrameUrl('http://198.51.100.8/cgi-bin/snapshot.cgi#top', '999'),
    'http://198.51.100.8/cgi-bin/snapshot.cgi?_ts=999#top'
  );
  assert.equal(
    buildFreshIpCamFrameUrl('http://198.51.100.8/mjpg/video.mjpg', '999'),
    'http://198.51.100.8/mjpg/video.mjpg'
  );
});

test('mjpeg: reconexão incrementa URL única, reseta backoff após pausa e retoma no pageshow', () => {
  const html = buildIpCamLiveHtml({
    camUrl: 'http://198.51.100.9/mjpg/video.mjpg',
    camTitle: 'Viaduto',
    clientId: 'cli_5',
    escapeHtml
  });
  const h = createScriptHarness(html);
  const firstSrc = h.imgEl.src;

  // Simula 3 erros seguidos aumentando backoff
  h.imgEl.onerror();
  const d1 = h.timers.values().next().value.delay;
  h.runNextTimer();
  const secondSrc = h.imgEl.src;
  assert.notEqual(secondSrc, firstSrc, 'cada reconexão MJPEG deve gerar URL única');

  h.imgEl.onerror();
  h.runNextTimer();
  h.imgEl.onerror();
  const d3 = h.timers.values().next().value.delay;
  assert.ok(d3 > d1, 'backoff deve crescer durante sequência de erros');

  // Pausar e retomar deve zerar o streak de backoff
  h.pauseBtn.click();
  h.pauseBtn.click();
  h.imgEl.onerror();
  const dAfterResume = h.timers.values().next().value.delay;
  assert.equal(dAfterResume, d1, 'pausar e retomar deve resetar backoff de erro');

  // pagehide seguido de pageshow (bfcache) retoma com nova URL se não estiver pausado
  const beforeBfCache = h.imgEl.src;
  h.firePageHide();
  h.firePageShow(true);
  assert.notEqual(h.imgEl.src, beforeBfCache);
});
