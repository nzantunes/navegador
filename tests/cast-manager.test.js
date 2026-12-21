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
    assert.equal(soapActions.length, 2);
    assert.ok(soapActions[0].includes('SetAVTransportURI'));
    assert.ok(soapActions[1].includes('Play'));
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
    assert.equal(soapActions.length, 2);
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
