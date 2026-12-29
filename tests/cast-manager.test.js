'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const castManager = require('../main/cast-manager');

function startMockServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

test('parseRokuXmlDevice não usa "Tv Quarto" hardcoded quando XML não tem nome', () => {
  const dev = castManager.parseRokuXmlDevice('192.168.1.55', '<device-info><vendor-name>Roku</vendor-name></device-info>', 8060);
  assert.ok(dev);
  assert.equal(dev.type, 'roku');
  assert.equal(dev.name, 'Smart TV Roku (192.168.1.55)');
  assert.ok(!dev.name.includes('Tv Quarto'));
});

test('fetchRokuDeviceInfo não lança exceção com locationUrl malformado', () => {
  assert.doesNotThrow(() => {
    castManager.fetchRokuDeviceInfo('192.168.1.99', 'not a valid url :::');
  });
});

test('Samsung TV roteia para Tizen REST (/api/v2/applications/111299001912) sem mandar comando Roku', async () => {
  const seen = [];
  const { server, port } = await startMockServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    if (req.method === 'POST' && req.url === '/api/v2/applications/111299001912') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    castManager.devices.set('127.0.0.1', {
      id: 'samsung-127.0.0.1',
      name: 'Samsung QLED (127.0.0.1)',
      type: 'samsung',
      protocol: 'samsung-tizen',
      ip: '127.0.0.1',
      port,
      dialUrl: `http://127.0.0.1:${port}/ws/apps/`,
      lastSeen: Date.now()
    });
    const res = await castManager.castToDevice('samsung-127.0.0.1', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'Teste Samsung');
    assert.equal(res.success, true);
    assert.equal(res.protocol, 'samsung-tizen');
    assert.ok(seen.some((s) => s.includes('/api/v2/applications/111299001912')));
    assert.ok(!seen.some((s) => s.includes('/launch/837')));
  } finally {
    castManager.devices.delete('127.0.0.1');
    await closeServer(server);
  }
});

test('LG webOS usa DLNA AVTransport quando device.location responde description XML válido', async () => {
  const soapActions = [];
  let serverPort = 0;
  const { server, port } = await startMockServer((req, res) => {
    if (req.url === '/description.xml') {
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.end(`<root><device><serviceList><service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>/upnp/control/AVTransport1</controlURL></service></serviceList></device></root>`);
      return;
    }
    if (req.url === '/upnp/control/AVTransport1' && req.method === 'POST') {
      soapActions.push(req.headers.soapaction || '');
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.end('<ok/>');
      return;
    }
    res.writeHead(404);
    res.end();
  });
  serverPort = port;

  try {
    castManager.devices.set('127.0.0.1', {
      id: 'lg-127.0.0.1',
      name: 'LG webOS Smart TV (127.0.0.1)',
      type: 'lg',
      protocol: 'lg-webos',
      ip: '127.0.0.1',
      port: 3000,
      location: `http://127.0.0.1:${serverPort}/description.xml`,
      lastSeen: Date.now()
    });
    const res = await castManager.castToDevice('lg-127.0.0.1', 'dQw4w9WgXcQ', 'Teste LG');
    assert.equal(res.success, true);
    assert.equal(res.protocol, 'dlna');
    assert.equal(soapActions.length, 3);
    assert.ok(soapActions[0].includes('Stop'));
    assert.ok(soapActions[1].includes('SetAVTransportURI'));
    assert.ok(soapActions[2].includes('Play'));
  } finally {
    castManager.devices.delete('127.0.0.1');
    await closeServer(server);
  }
});

test('Apple TV / AirPlay envia POST /play com Content-Location e trata 403 AirPlay 2 com mensagem clara', async () => {
  let receivedBody = '';
  let mode = 'ok';
  const { server, port } = await startMockServer((req, res) => {
    if (req.method === 'POST' && req.url === '/play') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        receivedBody = body;
        res.writeHead(mode === 'ok' ? 200 : 403);
        res.end();
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    castManager.devices.set('127.0.0.1', {
      id: 'airplay-127.0.0.1',
      name: 'Apple TV / AirPlay (127.0.0.1)',
      type: 'airplay',
      protocol: 'airplay',
      ip: '127.0.0.1',
      port,
      lastSeen: Date.now()
    });
    const okRes = await castManager.castToDevice('airplay-127.0.0.1', 'https://cdn.example.com/video.mp4', 'Filme AirPlay');
    assert.equal(okRes.success, true);
    assert.equal(okRes.protocol, 'airplay');
    assert.ok(receivedBody.includes('Content-Location: https://cdn.example.com/video.mp4'));

    mode = 'deny';
    const denyRes = await castManager.castToDevice('airplay-127.0.0.1', 'https://cdn.example.com/video.mp4', 'Filme AirPlay');
    assert.equal(denyRes.success, false);
    assert.ok(/AirPlay 2/i.test(denyRes.error));
  } finally {
    castManager.devices.delete('127.0.0.1');
    await closeServer(server);
  }
});

test('ensureDeviceByIp rejeita IPs públicos e loopback', async () => {
  assert.equal(await castManager.ensureDeviceByIp('8.8.8.8'), null);
  assert.equal(await castManager.ensureDeviceByIp('127.0.0.1'), null);
});

test('_probeAndClassifyIp classifica Samsung e LG antes de DIAL genérico quando porta 8008 também está aberta', async () => {
  const origTcpOpen = castManager.tcpOpen;
  const origFetchFriendly = castManager.fetchDialFriendlyName;
  const origProbeCastV2 = castManager.probeCastV2;
  try {
    castManager.tcpOpen = async (_ip, port) => port === 8001 || port === 8008;
    castManager.fetchDialFriendlyName = async () => 'Samsung Q80';
    castManager.probeCastV2 = async () => false;

    const sam = await castManager._probeAndClassifyIp('192.168.1.77', { tcpTimeout: 50 });
    assert.equal(sam.type, 'samsung');
    assert.equal(sam.protocol, 'samsung-tizen');
    assert.equal(sam.dialUrl, 'http://192.168.1.77:8008/apps/');

    castManager.tcpOpen = async (_ip, port) => port === 3000 || port === 8008;
    const lg = await castManager._probeAndClassifyIp('192.168.1.78', { tcpTimeout: 50 });
    assert.equal(lg.type, 'lg');
    assert.equal(lg.protocol, 'lg-webos');
    assert.equal(lg.dialUrl, 'http://192.168.1.78:8008/apps/');
  } finally {
    castManager.tcpOpen = origTcpOpen;
    castManager.fetchDialFriendlyName = origFetchFriendly;
    castManager.probeCastV2 = origProbeCastV2;
  }
});

test('fetchDlnaDeviceInfo preserva Fire TV / dispositivos especializados e anexa dlnaLocation', async () => {
  const { server, port } = await startMockServer((req, res) => {
    if (req.url === '/dmr.xml') {
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.end('<root><device><friendlyName>FireTV DLNA</friendlyName></device></root>');
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    castManager.devices.set('127.0.0.1', {
      id: 'firetv-127.0.0.1',
      name: 'FireTVStick (Amazon Fire TV)',
      type: 'chromecast',
      protocol: 'firetv-dial',
      ip: '127.0.0.1',
      port: 8009,
      dialUrl: 'http://127.0.0.1:8009/apps/',
      lastSeen: Date.now()
    });
    castManager.fetchDlnaDeviceInfo('127.0.0.1', `http://127.0.0.1:${port}/dmr.xml`);
    await new Promise((r) => setTimeout(r, 80));
    const kept = castManager.devices.get('127.0.0.1');
    assert.equal(kept.id, 'firetv-127.0.0.1');
    assert.equal(kept.protocol, 'firetv-dial');
    assert.equal(kept.dlnaLocation, `http://127.0.0.1:${port}/dmr.xml`);
  } finally {
    castManager.devices.delete('127.0.0.1');
    await closeServer(server);
  }
});

test('Fire TV DIAL usa DLNA para stream direto sem videoId e ignora URLs blob:', async () => {
  const soapActions = [];
  let dialCalled = false;
  const { server, port } = await startMockServer((req, res) => {
    if (req.url === '/apps/YouTube') {
      dialCalled = true;
      res.writeHead(201);
      res.end();
      return;
    }
    if (req.url === '/dmr.xml') {
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.end('<root><device><serviceList><service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>/upnp/AVTransport</controlURL></service></serviceList></device></root>');
      return;
    }
    if (req.url === '/upnp/AVTransport' && req.method === 'POST') {
      soapActions.push(req.headers.soapaction || '');
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.end('<ok/>');
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    const payload = await castManager._resolveCastPayload('https://cdn.example.com/music.mp3', 'Musica Teste', {
      streamUrl: 'blob:https://papaleguas.app/12345'
    });
    assert.equal(payload.castStreamUrl, 'https://cdn.example.com/music.mp3');

    castManager.devices.set('127.0.0.1', {
      id: 'firetv-127.0.0.1',
      name: 'Fire TV Teste',
      type: 'chromecast',
      protocol: 'firetv-dial',
      ip: '127.0.0.1',
      port,
      dialUrl: `http://127.0.0.1:${port}/apps/`,
      dlnaLocation: `http://127.0.0.1:${port}/dmr.xml`,
      lastSeen: Date.now()
    });
    const res = await castManager.castToDevice('firetv-127.0.0.1', 'http://127.0.0.1:8080/api/stream-audio?title=Teste', 'Teste Audio');
    assert.equal(res.success, true);
    assert.equal(res.protocol, 'dlna');
    assert.equal(dialCalled, false);
    assert.equal(soapActions.length, 3);
    assert.ok(soapActions[0].includes('Stop'));
  } finally {
    castManager.devices.delete('127.0.0.1');
    await closeServer(server);
  }
});

test('_handleSsdpResponse preserva Samsung/Fire TV/Roku e não promove SSDP googlecast cegamente para castv2', () => {
  try {
    // 1. Samsung já identificada não pode ser sobrescrita por resposta SSDP googlecast/airplay
    castManager.devices.set('192.168.1.90', {
      id: 'samsung-192.168.1.90',
      name: 'Samsung QLED (192.168.1.90)',
      type: 'samsung',
      protocol: 'samsung-tizen',
      ip: '192.168.1.90',
      port: 8001,
      dlnaLocation: 'http://192.168.1.90:9197/dmr',
      lastSeen: 1000
    });
    castManager._handleSsdpResponse({
      SERVER: 'Chromecast/1.0',
      ST: 'urn:dial-multiscreen-org:service:googlecast:1',
      LOCATION: 'http://192.168.1.90:8008/ssdp/device-desc.xml'
    }, '192.168.1.90');
    const sam = castManager.devices.get('192.168.1.90');
    assert.equal(sam.type, 'samsung');
    assert.equal(sam.protocol, 'samsung-tizen');
    assert.equal(sam.dlnaLocation, 'http://192.168.1.90:9197/dmr');

    // 2. Novo dispositivo SSDP googlecast inicia como 'dial' (até TLS 8009 ser confirmado) e preserva dlnaLocation anterior
    castManager.devices.set('192.168.1.91', {
      id: 'dlna-192.168.1.91',
      name: 'Android TV',
      type: 'dlna',
      ip: '192.168.1.91',
      dlnaLocation: 'http://192.168.1.91:49152/description.xml',
      lastSeen: 1000
    });
    castManager._handleSsdpResponse({
      SERVER: 'Android/12 UPnP/1.0 GoogleCast',
      ST: 'urn:googlecast:1',
      LOCATION: ''
    }, '192.168.1.91');
    const googleDev = castManager.devices.get('192.168.1.91');
    assert.equal(googleDev.type, 'chromecast');
    assert.equal(googleDev.protocol, 'dial');
    assert.equal(googleDev.dlnaLocation, 'http://192.168.1.91:49152/description.xml');
  } finally {
    castManager.devices.delete('192.168.1.90');
    castManager.devices.delete('192.168.1.91');
  }
});

test('castViaDlna retorna erro real quando comando SOAP Play falha (permitindo fallback)', async () => {
  const { server, port } = await startMockServer((req, res) => {
    if (req.url === '/dmr.xml') {
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.end('<root><device><serviceList><service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>/upnp/AVTransport</controlURL></service></serviceList></device></root>');
      return;
    }
    if (req.url === '/upnp/AVTransport' && req.method === 'POST') {
      const action = String(req.headers.soapaction || '');
      if (action.includes('#Play')) {
        res.writeHead(500, { 'Content-Type': 'text/xml' });
        res.end('<s:Fault/>');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.end('<ok/>');
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    const res = await castManager.castViaDlna({
      id: 'dlna-127.0.0.1',
      name: 'TV Teste DLNA',
      ip: '127.0.0.1',
      dlnaLocation: `http://127.0.0.1:${port}/dmr.xml`
    }, 'https://cdn.example.com/video.mp4', 'video/mp4', 'Teste Falha Play');
    assert.equal(res.success, false);
    assert.match(res.error, /Play DLNA/i);
  } finally {
    await closeServer(server);
  }
});

test('client-cast scanDevices envia force=1, respeita AbortSignal e launchRoku preserva protocol', async () => {
  const vm = require('node:vm');
  const fs = require('node:fs');
  const path = require('node:path');
  const seenUrls = [];
  const origFetch = globalThis.fetch;

  const sandbox = {
    window: { location: { protocol: 'http:', host: '127.0.0.1:8080', hostname: '127.0.0.1' } },
    AbortController,
    fetch: async (url, opts) => {
      seenUrls.push(String(url));
      if (String(url).includes('/api/cast-devices')) {
        return {
          json: async () => ({
            success: true,
            sameNetwork: true,
            devices: [{ id: 'cast-192.168.1.40', name: 'Sala TV', type: 'chromecast', protocol: 'castv2', ip: '192.168.1.40' }]
          })
        };
      }
      if (String(url).includes('/api/cast-to-device')) {
        return {
          json: async () => ({
            success: true,
            protocol: 'castv2',
            message: 'Transmitindo via Chromecast!'
          })
        };
      }
      throw new Error('unexpected fetch: ' + url + (opts ? '' : ''));
    },
    setTimeout,
    clearTimeout,
    URL,
    Date,
    Math,
    Map,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Promise,
    RegExp,
    JSON
  };
  sandbox.globalThis = sandbox;
  const code = fs.readFileSync(path.join(__dirname, '../src/client-cast.js'), 'utf8');
  vm.runInNewContext(code, sandbox);

  try {
    const cc = sandbox.window.PapaleguasClientCast;
    assert.ok(cc);

    const devs = await cc.scanDevices(null, { force: true });
    assert.equal(devs.length, 1);
    assert.equal(devs[0].protocol, 'castv2');
    assert.ok(seenUrls.some((u) => u.endsWith('/api/cast-devices?force=1')));

    const ac = new AbortController();
    ac.abort();
    const abortedDevs = await cc.scanDevices(null, { force: true, signal: ac.signal });
    assert.equal(abortedDevs.length, 0);

    const castRes = await cc.launchRoku('192.168.1.40', 'dQw4w9WgXcQ', 'Teste');
    assert.equal(castRes.success, true);
    assert.equal(castRes.protocol, 'castv2');
  } finally {
    if (origFetch !== undefined) globalThis.fetch = origFetch;
  }
});

test('client-cast nativeDiscover não lança ReferenceError, preserva protocol/port e permite fallback apiDiscover', async () => {
  const vm = require('node:vm');
  const fs = require('node:fs');
  const path = require('node:path');
  const seenUrls = [];

  const sandbox = {
    window: {
      location: { protocol: 'http:', host: '127.0.0.1:8080', hostname: '127.0.0.1' },
      torBrowserAPI: {
        isElectron: true,
        scanClientLan: async () => ([
          { id: 'lg-192.168.1.50', name: 'LG Quarto', type: 'lg', protocol: 'lg-webos', port: 3000, ip: '192.168.1.50' }
        ])
      }
    },
    AbortController,
    fetch: async (url) => {
      seenUrls.push(String(url));
      return {
        json: async () => ({
          success: true,
          sameNetwork: true,
          devices: [{ id: 'cast-192.168.1.60', name: 'Chromecast Sala', type: 'chromecast', protocol: 'castv2', ip: '192.168.1.60' }]
        })
      };
    },
    setTimeout,
    clearTimeout,
    URL,
    Date,
    Math,
    Map,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Promise,
    RegExp,
    JSON
  };
  sandbox.globalThis = sandbox;
  const code = fs.readFileSync(path.join(__dirname, '../src/client-cast.js'), 'utf8');
  vm.runInNewContext(code, sandbox);

  const cc = sandbox.window.PapaleguasClientCast;
  const devs = await cc.scanDevices(null, { force: true });
  assert.equal(devs.length, 2);
  assert.equal(devs[0].protocol, 'lg-webos');
  assert.equal(devs[0].port, 3000);
  assert.equal(devs[1].protocol, 'castv2');
  assert.ok(seenUrls.some((u) => u.endsWith('/api/cast-devices?force=1')));
});

test('cast-hub scan limpa hardTimer de 90s ao concluir cedo e não aborta rescan subsequente', async () => {
  const vm = require('node:vm');
  const fs = require('node:fs');
  const path = require('node:path');

  const elements = {};
  const makeEl = (id) => {
    if (!elements[id]) {
      elements[id] = {
        id,
        className: '',
        textContent: '',
        innerHTML: '',
        value: '',
        style: {},
        classList: {
          toggle: () => {},
          add: () => {},
          remove: () => {}
        },
        addEventListener: () => {},
        querySelectorAll: () => [],
        focus: () => {}
      };
    }
    return elements[id];
  };

  let nextId = 1;
  const scheduledTimeouts = new Map();
  const clearedTimeouts = [];
  const signals = [];

  const sandbox = {
    window: {
      location: { protocol: 'http:', origin: 'http://127.0.0.1:8080', hostname: '127.0.0.1' },
      PapaleguasClientCast: {
        lastScanInfo: {},
        networkLabel: () => '192.168.1.x',
        scanDevices: async (onFound, opts) => {
          signals.push(opts && opts.signal);
          if (typeof onFound === 'function') {
            onFound({ id: 'cast-192.168.1.70', name: 'TV Sala', type: 'chromecast', protocol: 'castv2', ip: '192.168.1.70' });
          }
          return [];
        }
      }
    },
    document: {
      getElementById: (id) => makeEl(id),
      createElement: () => makeEl('tmp'),
      head: { appendChild: () => {} },
      body: { appendChild: () => {} }
    },
    location: { protocol: 'http:', origin: 'http://127.0.0.1:8080', hostname: '127.0.0.1' },
    navigator: { userAgent: 'Mozilla/5.0 (Linux; Android 14)' },
    console,
    AbortController,
    setTimeout: (fn, ms) => {
      const id = nextId++;
      scheduledTimeouts.set(id, { fn, ms });
      return id;
    },
    clearTimeout: (id) => {
      clearedTimeouts.push(id);
      scheduledTimeouts.delete(id);
    },
    setInterval: () => 999,
    clearInterval: () => {},
    Date,
    Math,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Promise,
    RegExp,
    JSON
  };
  sandbox.globalThis = sandbox;
  sandbox.window.top = sandbox.window;
  const code = fs.readFileSync(path.join(__dirname, '../src/cast-hub.js'), 'utf8');
  vm.runInNewContext(code, sandbox);

  const hub = sandbox.window.PapaleguasCastHub;
  assert.ok(hub);

  await hub.scan(true);
  assert.equal(signals.length, 1);
  assert.equal(signals[0].aborted, false);
  assert.ok(clearedTimeouts.length >= 1, 'hardTimer de 90s deveria ter sido limpo no finally');
  assert.equal(scheduledTimeouts.size, 0, 'nenhum timer de 90s deve permanecer ativo após scan');

  await hub.scan(true);
  assert.equal(signals.length, 2);
  assert.equal(signals[1].aborted, false);
  assert.equal(scheduledTimeouts.size, 0);
});

test('castViaDlna envia Stop antes de SetAVTransportURI para trocar vídeo em reprodução', async () => {
  const actions = [];
  let setTries = 0;
  const { server, port } = await startMockServer((req, res) => {
    if (req.url === '/desc.xml') {
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.end('<root><device><serviceList><service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>/ctrl</controlURL></service></serviceList></device></root>');
      return;
    }
    if (req.url === '/ctrl' && req.method === 'POST') {
      const soap = String(req.headers.soapaction || '');
      const m = soap.match(/#([^"]+)"?$/);
      const act = m ? m[1] : '';
      actions.push(act);
      if (act === 'SetAVTransportURI' && setTries === 0) {
        setTries++;
        res.writeHead(500);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.end('<ok/>');
      return;
    }
    res.writeHead(404);
    res.end();
  });
  try {
    const res = await castManager.castViaDlna({
      ip: '127.0.0.1',
      name: 'TV Teste',
      dlnaLocation: `http://127.0.0.1:${port}/desc.xml`
    }, 'http://127.0.0.1/video2.mp4', 'video/mp4', 'Video 2');
    assert.equal(res.success, true);
    assert.equal(actions[0], 'Stop');
    assert.equal(actions[1], 'SetAVTransportURI');
    assert.equal(actions[2], 'SetAVTransportURI');
    assert.equal(actions[3], 'Play');
  } finally {
    await closeServer(server);
  }
});

test('castViaDial encerra instância running (DELETE) antes de enviar novo POST', async () => {
  const seen = [];
  const { server, port } = await startMockServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    if (req.method === 'GET' && req.url === '/apps/YouTube') {
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.end('<service><state>running</state><link rel="run" href="run"/></service>');
      return;
    }
    if (req.method === 'DELETE' && req.url === '/apps/run') {
      res.writeHead(200);
      res.end();
      return;
    }
    if (req.method === 'POST' && req.url === '/apps/YouTube') {
      res.writeHead(201);
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });
  try {
    const res = await castManager.castViaDial(`http://127.0.0.1:${port}/apps/`, 'dQw4w9WgXcQ');
    assert.equal(res.success, true);
    assert.deepEqual(seen.slice(0, 3), ['GET /apps/YouTube', 'DELETE /apps/run', 'POST /apps/YouTube']);
  } finally {
    await closeServer(server);
  }
});

test('castViaDlna cacheia dlnaControlUrl e invalida cache se endpoint mudar', async () => {
  let descHits = 0;
  let activeCtrl = '/ctrl-v1';
  const ctrlHits = [];
  const { server, port } = await startMockServer((req, res) => {
    if (req.url === '/desc.xml') {
      descHits++;
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.end(`<root><device><serviceList><service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>${activeCtrl}</controlURL></service></serviceList></device></root>`);
      return;
    }
    if ((req.url === '/ctrl-v1' || req.url === '/ctrl-v2') && req.method === 'POST') {
      ctrlHits.push(req.url);
      if (req.url !== activeCtrl) {
        res.writeHead(500);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.end('<ok/>');
      return;
    }
    res.writeHead(404);
    res.end();
  });
  try {
    const device = {
      ip: '127.0.0.1',
      name: 'TV Cache',
      dlnaLocation: `http://127.0.0.1:${port}/desc.xml`
    };
    const r1 = await castManager.castViaDlna(device, 'http://127.0.0.1/v1.mp4', 'video/mp4', 'V1');
    assert.equal(r1.success, true);
    assert.equal(descHits, 1);
    assert.equal(device.dlnaControlUrl, `http://127.0.0.1:${port}/ctrl-v1`);

    const r2 = await castManager.castViaDlna(device, 'http://127.0.0.1/v2.mp4', 'video/mp4', 'V2');
    assert.equal(r2.success, true);
    assert.equal(descHits, 1, 'segunda transmissão reutiliza dlnaControlUrl sem GET em desc.xml');

    // Simula TV reiniciada mudando controlURL para /ctrl-v2
    activeCtrl = '/ctrl-v2';
    const r3 = await castManager.castViaDlna(device, 'http://127.0.0.1/v3.mp4', 'video/mp4', 'V3');
    assert.equal(r3.success, true);
    assert.equal(descHits, 2, 'falha no endpoint antigo invalida cache e re-descobre');
    assert.equal(device.dlnaControlUrl, `http://127.0.0.1:${port}/ctrl-v2`);
    assert.ok(ctrlHits.includes('/ctrl-v2'));
  } finally {
    await closeServer(server);
  }
});

test('probeRoku preserva dlnaLocation/dlnaControlUrl/isManual e não sobrescreve Samsung', async () => {
  const { server, port } = await startMockServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/xml' });
    res.end('<device-info><user-device-name>Sala Roku</user-device-name><model-name>Roku TV</model-name></device-info>');
  });
  const fakeHttpGet = http.get;
  try {
    // Redireciona probeRoku('127.0.0.1') para a porta mockada
    http.get = (url, opts, cb) => fakeHttpGet(String(url).replace(':8060', `:${port}`), opts, cb);

    castManager.devices.set('127.0.0.1', {
      id: 'roku-127.0.0.1',
      name: 'Roku Antigo',
      type: 'roku',
      ip: '127.0.0.1',
      dlnaLocation: 'http://127.0.0.1:49152/description.xml',
      dlnaControlUrl: 'http://127.0.0.1:49152/upnp/AVTransport',
      isManual: true,
      lastSeen: 1000
    });
    castManager.probeRoku('127.0.0.1');
    await new Promise((r) => setTimeout(r, 80));
    const rokuDev = castManager.devices.get('127.0.0.1');
    assert.equal(rokuDev.type, 'roku');
    assert.equal(rokuDev.dlnaLocation, 'http://127.0.0.1:49152/description.xml');
    assert.equal(rokuDev.dlnaControlUrl, 'http://127.0.0.1:49152/upnp/AVTransport');
    assert.equal(rokuDev.isManual, true);

    castManager.devices.set('127.0.0.1', {
      id: 'samsung-127.0.0.1',
      name: 'Samsung QLED',
      type: 'samsung',
      protocol: 'samsung-tizen',
      ip: '127.0.0.1',
      lastSeen: 1000
    });
    castManager.probeRoku('127.0.0.1');
    await new Promise((r) => setTimeout(r, 80));
    const samDev = castManager.devices.get('127.0.0.1');
    assert.equal(samDev.type, 'samsung');
    assert.equal(samDev.protocol, 'samsung-tizen');
  } finally {
    http.get = fakeHttpGet;
    castManager.devices.delete('127.0.0.1');
    await closeServer(server);
  }
});

test('fetchDialDeviceInfo e castViaDial não travam quando TV envia XML acima do limite de bytes', async () => {
  const seenMethods = [];
  const padding = '<!--' + 'x'.repeat(26000) + '-->';
  const { server, port } = await startMockServer((req, res) => {
    seenMethods.push(`${req.method} ${req.url}`);
    if (req.url === '/dd.xml') {
      res.writeHead(200, {
        'Content-Type': 'text/xml',
        'Application-URL': `http://127.0.0.1:${port}/apps/`
      });
      res.end(`<root><device><friendlyName>Fire TV Sala</friendlyName><manufacturer>Amazon</manufacturer><modelName>AFTMM</modelName></device>${padding}</root>`);
      return;
    }
    if (req.method === 'GET' && req.url === '/apps/YouTube') {
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.end(`<service><state>running</state><link rel="run" href="run"/>${padding}</service>`);
      return;
    }
    if (req.method === 'DELETE' && req.url === '/apps/run') {
      res.writeHead(200);
      res.end();
      return;
    }
    if (req.method === 'POST' && req.url === '/apps/YouTube') {
      res.writeHead(201);
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    const dev = await Promise.race([
      castManager.fetchDialDeviceInfo('192.168.1.95', `http://127.0.0.1:${port}/dd.xml`, 1200),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout_fetchDialDeviceInfo')), 1800))
    ]);
    assert.ok(dev);
    assert.equal(dev.protocol, 'firetv-dial');
    assert.ok(dev.name.includes('Fire TV Sala'));

    const dialRes = await Promise.race([
      castManager.castViaDial(`http://127.0.0.1:${port}/apps/`, 'dQw4w9WgXcQ'),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout_castViaDial')), 2200))
    ]);
    assert.equal(dialRes.success, true);
    assert.ok(seenMethods.includes('DELETE /apps/run'));
    assert.ok(seenMethods.includes('POST /apps/YouTube'));
  } finally {
    await closeServer(server);
  }
});

test('_handleSsdpResponse bloqueia LOCATION SSDP fora da LAN (anti-SSRF)', async () => {
  let hitCount = 0;
  const { server, port } = await startMockServer((req, res) => {
    hitCount += 1;
    res.writeHead(200, { 'Content-Type': 'text/xml' });
    res.end('<root><device><friendlyName>LocalTrap</friendlyName></device></root>');
  });
  try {
    castManager._handleSsdpResponse({
      SERVER: 'Linux/4.0 UPnP/1.0 DLNA',
      ST: 'urn:schemas-upnp-org:device:MediaRenderer:1',
      LOCATION: `http://127.0.0.1:${port}/dmr.xml`
    }, '192.168.1.96');
    castManager._handleSsdpResponse({
      SERVER: 'DIAL/1.0',
      ST: 'urn:dial-multiscreen-org:service:dial:1',
      LOCATION: 'http://169.254.169.254/latest/meta-data/'
    }, '192.168.1.97');
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(hitCount, 0);
    assert.equal(castManager.devices.get('192.168.1.96'), undefined);
    assert.equal(castManager.devices.get('192.168.1.97'), undefined);
  } finally {
    castManager.devices.delete('192.168.1.96');
    castManager.devices.delete('192.168.1.97');
    await closeServer(server);
  }
});

test('client-cast detectLiveSubnets interrompe imediatamente quando AbortSignal aborta', async () => {
  const fs = require('fs');
  const vm = require('vm');
  const code = fs.readFileSync(require('path').join(__dirname, '..', 'src', 'client-cast.js'), 'utf8');
  let probeCalls = 0;
  const ctrl = new AbortController();
  const sandbox = {
    window: { location: { protocol: 'https:', hostname: 'papaleguas.app', host: 'papaleguas.app' } },
    localStorage: { getItem: () => '', setItem: () => {}, removeItem: () => {} },
    navigator: {},
    fetch: async (url) => {
      if (String(url).includes('/api/cast-devices')) {
        return { ok: true, json: async () => ({ devices: [], sameNetwork: false }) };
      }
      probeCalls += 1;
      ctrl.abort();
      throw new Error('aborted');
    },
    RTCPeerConnection: undefined,
    AbortController,
    Image: function () { this.onerror = null; this.onload = null; },
    setTimeout,
    clearTimeout
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox);
  const devs = await sandbox.window.PapaleguasClientCast.scanDevices(null, { force: true, signal: ctrl.signal });
  assert.equal(devs.length, 0);
  assert.ok(probeCalls > 0 && probeCalls <= 160, `esperava interrupção antecipada em detectLiveSubnets, obteve ${probeCalls}`);
});

test('castViaDlna extrai controlURL independente da ordem das tags e sem vazar entre serviços', async () => {
  const hitUrls = [];
  const { server, port } = await startMockServer((req, res) => {
    if (req.url === '/desc.xml') {
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.end(`<root><device><serviceList>
        <service><serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType><controlURL>/ctrl-render</controlURL></service>
        <service><controlURL>/ctrl-avt?id=1&amp;v=2</controlURL><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType></service>
        <service><serviceType>urn:schemas-upnp-org:service:ConnectionManager:1</serviceType><controlURL>/ctrl-conn</controlURL></service>
      </serviceList></device></root>`);
      return;
    }
    if (req.method === 'POST') {
      hitUrls.push(req.url);
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.end('<ok/>');
      return;
    }
    res.writeHead(404);
    res.end();
  });
  try {
    const device = {
      ip: '127.0.0.1',
      name: 'TV Ordem Tags',
      dlnaLocation: `http://127.0.0.1:${port}/desc.xml`
    };
    const r = await castManager.castViaDlna(device, 'http://127.0.0.1/video.mp4', 'video/mp4', 'Teste');
    assert.equal(r.success, true);
    assert.equal(device.dlnaControlUrl, `http://127.0.0.1:${port}/ctrl-avt?id=1&v=2`);
    assert.ok(hitUrls.every((u) => u === '/ctrl-avt?id=1&v=2'));
  } finally {
    await closeServer(server);
  }
});

test('castViaDlna rejeita controlURL apontando para fora da LAN (anti-SSRF)', async () => {
  const { server, port } = await startMockServer((req, res) => {
    if (req.url === '/desc.xml') {
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.end(`<root><device><serviceList>
        <service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>http://169.254.169.254/latest/meta-data</controlURL></service>
      </serviceList></device></root>`);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  try {
    const device = {
      name: 'TV Maliciosa',
      dlnaLocation: `http://127.0.0.1:${port}/desc.xml`
    };
    const r = await castManager.castViaDlna(device, 'http://127.0.0.1/video.mp4', 'video/mp4', 'Teste');
    assert.equal(r.success, false);
    assert.equal(device.dlnaControlUrl, undefined);
  } finally {
    await closeServer(server);
  }
});

test('_handleSsdpResponse descarta LOCATION fora da LAN em TVs Samsung e LG (anti-SSRF)', () => {
  const testIpLg = '192.168.55.201';
  const testIpSam = '192.168.55.202';
  castManager.devices.delete(testIpLg);
  castManager.devices.delete(testIpSam);
  try {
    castManager._handleSsdpResponse({
      SERVER: 'Linux/4.0 UPnP/1.0 LGE WebOS TV/1.0',
      ST: 'urn:lge-com:service:webos-second-screen:1',
      LOCATION: 'http://127.0.0.1:8080/api/secret'
    }, testIpLg);
    const lgDev = castManager.devices.get(testIpLg);
    assert.ok(lgDev);
    assert.equal(lgDev.type, 'lg');
    assert.equal(lgDev.location, '');

    castManager._handleSsdpResponse({
      SERVER: 'SHP, UPnP/1.0, Samsung UPnP SDK/1.0',
      ST: 'urn:samsung.com:device:RemoteControlReceiver:1',
      LOCATION: 'http://169.254.169.254/latest/meta-data'
    }, testIpSam);
    const samDev = castManager.devices.get(testIpSam);
    if (samDev) {
      assert.equal(samDev.location, '');
    }
  } finally {
    castManager.devices.delete(testIpLg);
    castManager.devices.delete(testIpSam);
  }
});

test('client-cast launchRoku aborta /api/cast-to-device por timeout e evita falso positivo em erro local ou CastV2 remoto', async () => {
  const vm = require('node:vm');
  const fs = require('node:fs');
  const path = require('node:path');
  const code = fs.readFileSync(path.join(__dirname, '../src/client-cast.js'), 'utf8');

  // 1) Timeout local em /api/cast-to-device não trava nem cai em falso positivo Roku
  let abortTriggered = false;
  const localSandbox = {
    window: { location: { protocol: 'http:', host: '127.0.0.1:8080', hostname: '127.0.0.1' } },
    AbortController,
    fetch: (_url, opts) => new Promise((_resolve, reject) => {
      if (opts && opts.signal) {
        opts.signal.addEventListener('abort', () => {
          abortTriggered = true;
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        }, { once: true });
      }
    }),
    setTimeout,
    clearTimeout,
    URL, Date, Math, Map, Array, Object, String, Number, Boolean, Promise, RegExp, JSON
  };
  localSandbox.globalThis = localSandbox;
  vm.runInNewContext(code, localSandbox);
  const resTimeout = await localSandbox.window.PapaleguasClientCast.launchRoku(
    '192.168.1.45',
    'dQw4w9WgXcQ',
    'Teste Timeout',
    { timeoutMs: 500 }
  );
  assert.equal(abortTriggered, true);
  assert.equal(resTimeout.success, false);
  assert.match(resTimeout.error, /Tempo esgotado/i);

  // 2) Origem remota + servidor fora do mesmo Wi-Fi + CastV2 não mente success:true com form Roku
  const remoteSandbox = {
    window: { location: { protocol: 'https:', host: 'papaleguas.app', hostname: 'papaleguas.app' } },
    AbortController,
    fetch: async () => ({
      ok: true,
      json: async () => ({ success: false, error: 'Transmissão via servidor permitida apenas na mesma rede Wi-Fi.' })
    }),
    setTimeout,
    clearTimeout,
    URL, Date, Math, Map, Array, Object, String, Number, Boolean, Promise, RegExp, JSON
  };
  remoteSandbox.globalThis = remoteSandbox;
  vm.runInNewContext(code, remoteSandbox);
  const resCastV2Remote = await remoteSandbox.window.PapaleguasClientCast.launchRoku(
    '192.168.1.45',
    'dQw4w9WgXcQ',
    'Teste CastV2 Remoto',
    { protocol: 'castv2', deviceType: 'chromecast' }
  );
  assert.equal(resCastV2Remote.success, false);
  assert.match(resCastV2Remote.error, /Google Cast/i);
});

test('postRokuEcp e castViaDial encerram rápido sem travar em close abrupto ou resposta gigante e respeitam dialUrl no fallback', async () => {
  const net = require('node:net');
  const http = require('node:http');
  const castManager = require('../main/cast-manager');

  // 1) Servidor TCP bruto fecha o socket sem FIN/end completo após enviar headers + payload gigante
  let bigServer;
  await new Promise((resolve) => {
    bigServer = net.createServer((sock) => {
      sock.on('error', () => {});
      sock.once('data', () => {
        sock.write('HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n\r\n' + 'X'.repeat(65536));
        setTimeout(() => { try { sock.destroy(); } catch (e) {} }, 25);
      });
    });
    bigServer.listen(0, '127.0.0.1', resolve);
  });

  // 2) Servidor TCP que fecha bruscamente durante POST DIAL
  let abruptDialServer;
  await new Promise((resolve) => {
    abruptDialServer = net.createServer((sock) => {
      sock.on('error', () => {});
      sock.once('data', () => {
        sock.write('HTTP/1.1 201 Created\r\n\r\n');
        setTimeout(() => { try { sock.destroy(); } catch (e) {} }, 15);
      });
    });
    abruptDialServer.listen(0, '127.0.0.1', resolve);
  });

  // 3) Servidor DIAL HTTP válido em porta customizada (testando dialUrl no fallback CastV2->DIAL)
  let dialHit = false;
  let customDialServer;
  await new Promise((resolve) => {
    customDialServer = http.createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/apps/YouTube') {
        res.writeHead(200, { 'Content-Type': 'application/xml' });
        return res.end('<service><state>stopped</state></service>');
      }
      if (req.method === 'POST' && req.url === '/apps/YouTube') {
        dialHit = true;
        res.writeHead(201, { 'Content-Type': 'text/plain' });
        return res.end('');
      }
      res.writeHead(404);
      res.end();
    });
    customDialServer.listen(0, '127.0.0.1', resolve);
  });

  try {
    const bigPort = bigServer.address().port;
    const ecpRes = await castManager.postRokuEcp('127.0.0.1', bigPort, '/launch/837', 1200);
    assert.equal(ecpRes.ok, true);
    assert.equal(ecpRes.truncated, true);
    assert.ok(ecpRes.body.length <= 32768);

    const abruptPort = abruptDialServer.address().port;
    const dialRes = await castManager.castViaDial(`http://127.0.0.1:${abruptPort}/apps/`, '');
    assert.equal(dialRes.success, true);
    assert.equal(dialRes.statusCode, 201);

    const customPort = customDialServer.address().port;
    const origCastV2 = castManager.castViaCastV2;
    castManager.castViaCastV2 = async () => ({ success: false, error: 'CastV2 indisponível no teste' });
    castManager.devices.set('127.0.0.1', {
      id: 'cast-test-dialurl',
      name: 'Android TV Teste',
      type: 'chromecast',
      protocol: 'castv2',
      ip: '127.0.0.1',
      port: 8009,
      dialUrl: `http://127.0.0.1:${customPort}/apps/`,
      lastSeen: Date.now()
    });
    try {
      const castRes = await castManager.castToDevice('cast-test-dialurl', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'Teste');
      assert.equal(castRes.success, true);
      assert.equal(castRes.protocol, 'dial');
      assert.equal(dialHit, true);
    } finally {
      castManager.castViaCastV2 = origCastV2;
      castManager.devices.delete('127.0.0.1');
    }
  } finally {
    await Promise.all([
      new Promise((r) => bigServer.close(r)),
      new Promise((r) => abruptDialServer.close(r)),
      new Promise((r) => customDialServer.close(r))
    ]);
  }
});

test('cast-hub renderDevices mantém data-ip para Fire TV / DIAL remoto e reserva data-cast para CastV2', async () => {
  const vm = require('node:vm');
  const fs = require('node:fs');
  const path = require('node:path');
  const code = fs.readFileSync(path.join(__dirname, '../src/cast-hub.js'), 'utf8');

  const els = new Map();
  const makeEl = (id) => {
    const el = {
      id,
      innerHTML: '',
      textContent: '',
      value: '',
      style: {},
      classList: { toggle: () => {}, add: () => {}, remove: () => {} },
      addEventListener: () => {},
      querySelectorAll: () => [],
      setAttribute: () => {},
      remove: () => {}
    };
    els.set(id, el);
    return el;
  };
  makeEl('pch-devices');
  makeEl('pch-ip');
  makeEl('pch-modal');

  const doc = {
    referrer: '',
    getElementById: (id) => {
      if (id === 'pch-modal' && !els.get('pch-modal')._created) return null;
      return els.get(id) || makeEl(id);
    },
    head: { appendChild: () => {} },
    body: { appendChild: (el) => { if (el && el.id === 'pch-modal') { el._created = true; els.set('pch-modal', el); } } },
    createElement: (tag) => {
      const el = makeEl('created-' + tag);
      el.classList = { toggle: () => {}, add: () => {}, remove: () => {} };
      return el;
    },
    addEventListener: () => {},
    querySelector: () => null
  };
  const sandbox = {
    window: {
      location: { protocol: 'https:', host: 'papaleguas.app', hostname: 'papaleguas.app', href: 'https://papaleguas.app/musica' },
      matchMedia: () => ({ matches: false }),
      navigator: {},
      PapaleguasClientCast: {
        lastScanInfo: { serverSameNetwork: false },
        networkLabel: () => '192.168.1.x',
        localNetworkPermissionState: async () => 'granted',
        scanDevices: async (onFound) => {
          onFound({ id: 'firetv-192.168.1.20', name: 'Fire TV Sala', type: 'chromecast', protocol: 'firetv-dial', ip: '192.168.1.20' });
          onFound({ id: 'cast-192.168.1.21', name: 'Chromecast Quarto', type: 'chromecast', protocol: 'castv2', ip: '192.168.1.21' });
        }
      }
    },
    document: doc,
    location: { protocol: 'https:', host: 'papaleguas.app', hostname: 'papaleguas.app', href: 'https://papaleguas.app/musica' },
    localStorage: { getItem: () => '', setItem: () => {} },
    navigator: {},
    setTimeout, clearTimeout, setInterval, clearInterval,
    URL, Date, Math, Map, Array, Object, String, Number, Boolean, Promise, RegExp, JSON
  };
  sandbox.window.window = sandbox.window;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox);

  sandbox.window.PapaleguasCastHub.open({ title: 'Teste Cast', videoId: 'dQw4w9WgXcQ' });
  await new Promise((r) => setTimeout(r, 40));
  const html = els.get('pch-devices').innerHTML;
  assert.match(html, /Fire TV Sala[\s\S]*data-ip="192\.168\.1\.20"/);
  assert.match(html, /Chromecast Quarto[\s\S]*data-cast="1"/);
  sandbox.window.PapaleguasCastHub.close();
});

test('castViaDlna preserva AVTransport:2 em SOAPAction e envelopes SOAP e encerra em close abrupto', async () => {
  const soapCalls = [];
  const srv = http.createServer((req, res) => {
    if (req.url === '/desc.xml') {
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.end(`<?xml version="1.0"?><root><device><serviceList><service><serviceType>urn:schemas-upnp-org:service:AVTransport:2</serviceType><controlURL>/upnp/control/AVTransport2</controlURL></service></serviceList></device></root>`);
      return;
    }
    if (req.url === '/upnp/control/AVTransport2') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        soapCalls.push({ action: req.headers.soapaction || '', body });
        res.writeHead(200, { 'Content-Type': 'text/xml' });
        res.end('<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body/></s:Envelope>');
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  try {
    const dev = { id: 'dlna-v2', name: 'TV AVTransport2', type: 'dlna', ip: '127.0.0.1', dlnaLocation: `http://127.0.0.1:${port}/desc.xml` };
    const r = await castManager.castViaDlna(dev, 'http://127.0.0.1:8080/v.mp4', 'video/mp4', 'Teste V2');
    assert.equal(r.success, true);
    assert.equal(dev.dlnaServiceVersion, '2');
    assert.ok(soapCalls.length >= 3);
    assert.ok(soapCalls.every((c) => c.action.includes('AVTransport:2#') && c.body.includes('urn:schemas-upnp-org:service:AVTransport:2')));
  } finally {
    await new Promise((r) => srv.close(r));
  }

  // Testa close abrupto em _sendHttpAction (Samsung Tizen / AirPlay)
  const netMod = require('net');
  const rawSrv = netMod.createServer((sock) => {
    sock.on('error', () => {});
    sock.once('data', () => {
      sock.write('HTTP/1.1 200 OK\r\n\r\n');
      setTimeout(() => { try { sock.destroy(); } catch (e) {} }, 15);
    });
  });
  await new Promise((r) => rawSrv.listen(0, '127.0.0.1', r));
  const rawPort = rawSrv.address().port;
  try {
    const t0 = Date.now();
    const resSam = await castManager.castViaSamsungTizen('127.0.0.1', rawPort);
    const resAir = await castManager.castViaAirPlay('127.0.0.1', 'http://127.0.0.1/a.mp4', rawPort);
    assert.equal(resSam.success, true);
    assert.equal(resAir.success, true);
    assert.ok(Date.now() - t0 < 1500);
  } finally {
    await new Promise((r) => rawSrv.close(r));
  }
});

test('castViaDial bloqueia link rel="run" apontando para fora da LAN (anti-SSRF)', async () => {
  let postCount = 0;
  const srv = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/apps/YouTube') {
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.end('<service><name>YouTube</name><state>running</state><link rel="run" href="http://8.8.8.8:8008/apps/YouTube/run"/></service>');
      return;
    }
    if (req.method === 'POST' && req.url === '/apps/YouTube') {
      postCount++;
      res.writeHead(201);
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  const origSend = castManager._sendHttpAction.bind(castManager);
  let blockedAttempt = false;
  castManager._sendHttpAction = async (reqOpts, ...rest) => {
    if (reqOpts && reqOpts.hostname === '8.8.8.8') blockedAttempt = true;
    return origSend(reqOpts, ...rest);
  };
  try {
    const res = await castManager.castViaDial(`http://127.0.0.1:${port}/apps/`, 'dQw4w9WgXcQ');
    assert.equal(res.success, true);
    assert.equal(postCount, 1);
    assert.equal(blockedAttempt, false);
  } finally {
    castManager._sendHttpAction = origSend;
    await new Promise((r) => srv.close(r));
  }
});

test('_readHttpResponse autodetecta https:// e castViaDial suporta endpoint DIAL HTTPS', async () => {
  const https = require('node:https');
  const { execFileSync } = require('node:child_process');
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ppl-cast-tls-'));
  const keyPath = path.join(dir, 'k.pem');
  const certPath = path.join(dir, 'c.pem');
  let srv = null;
  try {
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
      '-keyout', keyPath, '-out', certPath, '-days', '1',
      '-subj', '/CN=127.0.0.1'
    ], { stdio: 'ignore' });
    const methods = [];
    srv = https.createServer({
      key: fs.readFileSync(keyPath),
      cert: fs.readFileSync(certPath)
    }, (req, res) => {
      methods.push(`${req.method} ${req.url}`);
      if (req.method === 'GET' && req.url === '/apps/YouTube') {
        res.writeHead(200, { 'Content-Type': 'text/xml' });
        res.end('<service><state>running</state><link rel="run" href="/apps/YouTube/run"/></service>');
        return;
      }
      if (req.method === 'DELETE' && req.url === '/apps/YouTube/run') {
        res.writeHead(200);
        res.end();
        return;
      }
      if (req.method === 'POST' && req.url === '/apps/YouTube') {
        res.writeHead(201);
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const { port } = srv.address();

    const readRes = await castManager._readHttpResponse(`https://127.0.0.1:${port}/apps/YouTube`, {
      rejectUnauthorized: false,
      timeoutMs: 1200
    });
    assert.equal(readRes.ok, true);
    assert.ok(readRes.data.includes('<state>running</state>'));

    const dialRes = await castManager.castViaDial(`https://127.0.0.1:${port}/apps/`, 'dQw4w9WgXcQ');
    assert.equal(dialRes.success, true);
    assert.ok(methods.includes('GET /apps/YouTube'));
    assert.ok(methods.includes('DELETE /apps/YouTube/run'));
    assert.ok(methods.includes('POST /apps/YouTube'));
  } finally {
    if (srv) await new Promise((r) => srv.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cast-hub resolveCastStreamUrl ignora blob: e reescreve papaleguas.app/relativo para LAN na mesma rede', () => {
  const fs = require('node:fs');
  const vm = require('node:vm');
  const path = require('node:path');
  const code = fs.readFileSync(path.join(__dirname, '..', 'src', 'cast-hub.js'), 'utf8');
  const sandbox = {
    window: {
      location: { origin: 'https://papaleguas.app', protocol: 'https:', host: 'papaleguas.app', hostname: 'papaleguas.app', href: 'https://papaleguas.app/musica' },
      matchMedia: () => ({ matches: false }),
      navigator: { userAgent: 'Mozilla/5.0' },
      PapaleguasClientCast: {
        lastScanInfo: { serverSameNetwork: true, serverLanOrigin: 'http://192.168.1.10:8080' },
        extractVideoId: () => ''
      }
    },
    location: { origin: 'https://papaleguas.app', protocol: 'https:', host: 'papaleguas.app', hostname: 'papaleguas.app', href: 'https://papaleguas.app/musica' },
    document: { referrer: '', getElementById: () => null, addEventListener: () => {} },
    navigator: { userAgent: 'Mozilla/5.0' },
    localStorage: { getItem: () => '', setItem: () => {} },
    setTimeout, clearTimeout, setInterval, clearInterval,
    URL, Date, Math, Map, Array, Object, String, Number, Boolean, Promise, RegExp, JSON
  };
  sandbox.window.window = sandbox.window;
  sandbox.window.document = sandbox.document;
  sandbox.window.location = sandbox.location;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox);

  const hub = sandbox.window.PapaleguasCastHub;
  assert.ok(hub && typeof hub._resolveCastStreamUrl === 'function');
  assert.equal(hub._resolveCastStreamUrl({ streamUrl: 'blob:https://papaleguas.app/123', videoId: 'dQw4w9WgXcQ' }), 'http://192.168.1.10:8080/api/stream-video?v=dQw4w9WgXcQ');
  assert.equal(hub._resolveCastStreamUrl({ streamUrl: 'blob:https://papaleguas.app/123', videoId: '' }), '');
  assert.equal(hub._resolveCastStreamUrl({ streamUrl: 'https://papaleguas.app/api/stream-audio?v=abc', videoId: '' }), 'http://192.168.1.10:8080/api/stream-audio?v=abc');
  assert.equal(hub._resolveCastStreamUrl({ streamUrl: '/api/stream-audio?v=xyz', videoId: '' }), 'http://192.168.1.10:8080/api/stream-audio?v=xyz');
});

test('fetchDialDeviceInfo rejeita Application-URL fora da LAN (anti-SSRF) e aceita LAN válida', async () => {
  const castManager = require('../main/cast-manager');
  const origRead = castManager._readHttpResponse;
  try {
    castManager._readHttpResponse = async () => ({
      ok: true,
      statusCode: 200,
      headers: { 'application-url': 'https://evil.example.com/apps' },
      data: '<root><device><friendlyName>Sala TV</friendlyName><manufacturer>Amazon</manufacturer><modelName>AFTMM</modelName></device></root>'
    });
    const devEvil = await castManager.fetchDialDeviceInfo('192.168.1.88', 'http://192.168.1.88:60000/dd.xml', 400);
    assert.ok(devEvil);
    assert.equal(devEvil.dialUrl, 'http://192.168.1.88:8008/apps/');

    castManager._readHttpResponse = async () => ({
      ok: true,
      statusCode: 200,
      headers: { 'application-url': 'http://192.168.1.88:8009/apps' },
      data: '<root><device><friendlyName>Sala TV</friendlyName><manufacturer>Amazon</manufacturer><modelName>AFTMM</modelName></device></root>'
    });
    const devLan = await castManager.fetchDialDeviceInfo('192.168.1.88', 'http://192.168.1.88:60000/dd.xml', 400);
    assert.ok(devLan);
    assert.equal(devLan.dialUrl, 'http://192.168.1.88:8009/apps/');
  } finally {
    castManager._readHttpResponse = origRead;
  }
});

test('bindYoutubeLoungeAndPlay cancela binding antigo na mesma TV quando novo vídeo é enviado', async () => {
  const castManager = require('../main/cast-manager');
  const origRead = castManager._readHttpResponse;
  const requestedPairCodes = [];
  try {
    castManager._readHttpResponse = async (url) => {
      const s = String(url || '');
      if (s.includes('pairing_code=')) {
        requestedPairCodes.push(s);
        return { ok: true, statusCode: 200, headers: {}, data: '{}' };
      }
      return { ok: true, statusCode: 200, headers: {}, data: '' };
    };
    const p1 = castManager.bindYoutubeLoungeAndPlay('pair-old', 'vidOld11111', 'http://192.168.1.77:8008/apps/YouTube');
    const p2 = castManager.bindYoutubeLoungeAndPlay('pair-new', 'vidNew22222', 'http://192.168.1.77:8008/apps/YouTube');
    // Força interrupção rápida do p2 após o primeiro ciclo trocando a geração para um vídeo fictício sem pairing nem espera longa
    const p3 = castManager.bindYoutubeLoungeAndPlay('', 'vidCancel33', 'http://192.168.1.77:8008/apps/YouTube');
    const r1 = await p1;
    assert.equal(r1, false);
    assert.equal(requestedPairCodes.some((u) => u.includes('pair-old')), false);
    // Limpa estado da chave de teste
    castManager._loungeBindGen.set('host:192.168.1.77:8008', 999999);
    await Promise.allSettled([p2, p3]);
    castManager._loungeBindGen.delete('host:192.168.1.77:8008');
  } finally {
    castManager._readHttpResponse = origRead;
  }
});
