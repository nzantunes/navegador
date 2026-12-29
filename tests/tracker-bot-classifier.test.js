'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const tracker = require('../papaleguas/tracker.js');

const CHROME_LINUX_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36';
const CHROME_MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
const FROZEN_IOS13_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 13_2_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.0.3 Mobile/15E148 Safari/604.1';

test('helpers: separa APIs de runtime JS de assets e HTML puro', () => {
  assert.equal(tracker.isJsRuntimeApiPath('/api/ppl-wasm'), true);
  assert.equal(tracker.isJsRuntimeApiPath('/api/pqc/handshake'), true);
  assert.equal(tracker.isJsRuntimeApiPath('/api/country-detect'), true);
  assert.equal(tracker.isJsRuntimeApiPath('/api/latest-news'), true);
  assert.equal(tracker.isJsRuntimeApiPath('/renderer.js'), false);
  assert.equal(tracker.isJsRuntimeApiPath('/sw.js'), false);
  assert.equal(tracker.isJsRuntimeApiPath('/filmes'), false);
  assert.equal(tracker.isInteractiveProductPath('/renderer.js'), false);
  assert.equal(tracker.isInteractiveProductPath('/filmes'), false);
  assert.equal(tracker.isInteractiveProductPath('/api/site-agent'), true);

  assert.equal(tracker.isBrowserSubresourcePath('/renderer.js'), true);
  assert.equal(tracker.isBrowserSubresourcePath('/styles.css'), true);
  assert.equal(tracker.isBrowserSubresourcePath('/api/cover'), true);
  assert.equal(tracker.isBrowserSubresourcePath('/favicon.ico'), false);
  assert.equal(tracker.isBrowserSubresourcePath('/apple-touch-icon.png'), false);
});

test('bot: Alibaba batendo só em /filmes é Scraper (Datacenter)', () => {
  const res = tracker.classifyVisitorClient('47.82.11.98', {
    userAgent: CHROME_MAC_UA,
    hasBrowserHeaders: true,
    usedInteractiveRoute: true,
    pages: { '/filmes': 1 },
    geo: { org: 'Alibaba.com LLC', isp: 'Alibaba (US) Technology Co., Ltd.', as: 'AS45102 Alibaba (US) Technology Co., Ltd.' }
  });
  assert.equal(res.isBot, true);
  assert.equal(res.isHuman, false);
  assert.equal(res.label, '🤖 Scraper (Datacenter)');
});

test('bot: Digital LLC com ASN M247 batendo só em / é Scraper (Datacenter)', () => {
  const res = tracker.classifyVisitorClient('104.253.228.146', {
    userAgent: CHROME_MAC_UA,
    hasBrowserHeaders: true,
    pages: { '/': 1 },
    geo: { org: 'Digital LLC', isp: 'Digital LLC', as: 'AS9009 M247 Europe SRL' }
  });
  assert.equal(res.isBot, true);
  assert.equal(res.label, '🤖 Scraper (Datacenter)');
});

test('bot: Tencent / Aceville com UA congelado iOS 13.2.3', () => {
  const res = tracker.classifyVisitorClient('175.27.163.171', {
    userAgent: FROZEN_IOS13_UA,
    hasBrowserHeaders: true,
    pages: { '/': 1 },
    geo: { org: 'Tencent cloud computing (Beijing) Co., Ltd.' }
  });
  assert.equal(res.isBot, true);
  assert.equal(res.label, '🤖 Bot (iOS 13.2.3)');
});

test('bot: Digital Ocean (com espaço) em / + /favicon.ico', () => {
  const res = tracker.classifyVisitorClient('45.55.152.2', {
    userAgent: CHROME_LINUX_UA,
    hasBrowserHeaders: true,
    pages: { '/': 2, '/favicon.ico': 1 },
    geo: { org: 'Digital Ocean', isp: 'DigitalOcean, LLC' }
  });
  assert.equal(res.isBot, true);
  assert.equal(res.label, '🤖 Scraper (Datacenter)');
});

test('bot: scanners de framework, rajada 404 e monitor HEAD-only', () => {
  const viteScan = tracker.classifyVisitorClient('45.138.12.40', {
    userAgent: CHROME_LINUX_UA,
    hasBrowserHeaders: true,
    pages: { '/': 2, '/@vite/client': 2 }
  });
  assert.equal(viteScan.isBot, true);
  assert.equal(viteScan.label, '🛡️ Scanner de Falhas');

  const joomlaScan = tracker.classifyVisitorClient('161.118.251.142', {
    userAgent: CHROME_LINUX_UA,
    pages: { '/media/system/js/core.js': 1 }
  });
  assert.equal(joomlaScan.isBot, true);
  assert.equal(joomlaScan.label, '🛡️ Scanner de Falhas');

  const fuzz404 = tracker.classifyVisitorClient('198.51.100.22', {
    userAgent: CHROME_LINUX_UA,
    hasBrowserHeaders: true,
    pages: { '/foo': 1, '/bar': 1, '/baz': 1, '/': 1 },
    recentRequests: [
      { method: 'GET', path: '/foo', status: 404 },
      { method: 'GET', path: '/bar', status: 404 },
      { method: 'GET', path: '/baz', status: 404 },
      { method: 'GET', path: '/', status: 200 }
    ]
  });
  assert.equal(fuzz404.isBot, true);
  assert.equal(fuzz404.label, '🛡️ Varredura (404)');

  const headMonitor = tracker.classifyVisitorClient('198.51.100.23', {
    userAgent: CHROME_LINUX_UA,
    pages: { '/': 2 },
    recentRequests: [
      { method: 'HEAD', path: '/', status: 200 },
      { method: 'HEAD', path: '/filmes', status: 200 }
    ]
  });
  assert.equal(headMonitor.isBot, true);
  assert.equal(headMonitor.label, '📡 Monitor (HEAD)');
});

test('bot: scraper que baixa só /api/cover e /renderer.js sem HTML nem API runtime', () => {
  const res = tracker.classifyVisitorClient('203.0.113.50', {
    userAgent: CHROME_LINUX_UA,
    hasBrowserHeaders: true,
    pages: { '/api/cover': 36, '/renderer.js': 13 },
    geo: { org: 'Example ISP' }
  });
  assert.equal(res.isBot, true);
  assert.equal(res.label, '🤖 Scraper de Assets');
});

test('bot: datacenter IPXO/Suke Network batendo apenas 3 APIs sem subrecursos', () => {
  const res = tracker.classifyVisitorClient('217.113.26.133', {
    userAgent: CHROME_LINUX_UA,
    hasBrowserHeaders: true,
    pages: { '/api/ppl-wasm': 1, '/api/country-detect': 1, '/api/latest-news': 1 },
    geo: { org: 'Ipxo Limited', isp: 'Suke Network Limited', as: 'AS198767 SUKE NETWORK LIMITED' }
  });
  assert.equal(res.isBot, true);
  assert.equal(res.label, '🤖 Automação (Datacenter)');
});

test('bot: /musica:1 puro sem assets nem APIs é Scraper HTML (Sem Assets)', () => {
  const res = tracker.classifyVisitorClient('203.0.113.99', {
    userAgent: CHROME_MAC_UA,
    hasBrowserHeaders: true,
    pages: { '/musica': 1 },
    geo: { org: 'Claro NXT Telecomunicacoes Ltda' }
  });
  assert.equal(res.isBot, true);
  assert.equal(res.label, '🤖 Scraper HTML (Sem Assets)');
});

test('humano: residencial BR com runtime JS (Cilnet)', () => {
  const res = tracker.classifyVisitorClient('189.28.240.231', {
    userAgent: CHROME_LINUX_UA,
    hasBrowserHeaders: true,
    pages: { '/api/ppl-wasm': 1, '/api/country-detect': 1, '/api/latest-news': 2 },
    geo: { org: 'Cilnet Comunicação e Informática S.A', reverse: '189-28-240-231.clientes.cilnet.com.br' }
  });
  assert.equal(res.isHuman, true);
  assert.equal(res.label, '👤 Humano (App / JS)');
});

test('humano: VPN/RCN (155.117.195.126) com sessão completa do app', () => {
  const res = tracker.classifyVisitorClient('155.117.195.126', {
    userAgent: CHROME_LINUX_UA,
    hasBrowserHeaders: true,
    pages: {
      '/': 2,
      '/renderer.js': 13,
      '/api/ppl-wasm': 8,
      '/api/pqc/handshake': 2,
      '/musica': 2,
      '/api/cover': 36
    },
    geo: { org: 'Brander Group Inc', isp: 'RCN', as: 'AS6079 RCN' }
  });
  assert.equal(res.isHuman, true);
  assert.equal(res.label, '👤 Humano (App / JS)');
});

test('humano: residencial Starlink BR abrindo /filmes:1 com headers de navegador', () => {
  const res = tracker.classifyVisitorClient('179.238.107.251', {
    userAgent: CHROME_MAC_UA,
    hasBrowserHeaders: true,
    visitsCount: 2,
    pages: { '/filmes': 1 },
    geo: { org: 'Starlink Brazil Serviços de Internet Ltd' }
  });
  assert.equal(res.isHuman, true);
  assert.equal(res.label, '👤 Humano (Página Direta)');
});
