'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

test('ai-edge-grid não armazena nem expõe campo ip bruto', () => {
  const src = fs.readFileSync(path.join(ROOT, 'niara/core/ai-edge-grid.js'), 'utf8');
  assert.ok(src.includes('sanitizeContributorPublic'));
  assert.ok(src.includes('delete dev.ip'));
  assert.ok(!/ip:\s*String\(meta\.ip/.test(src));

  const stateFile = path.join(ROOT, 'papaleguas/data/ai_edge_grid_state.json');
  if (fs.existsSync(stateFile)) {
    const raw = fs.readFileSync(stateFile, 'utf8');
    assert.equal(/"ip"\s*:/.test(raw), false, 'ai_edge_grid_state.json ainda contém campo ip bruto');
  }
});

test('src/ai-grid.html não exibe dev.ip e src/newtab.html não envia deviceIp em /api/country-detect', () => {
  const aiGrid = fs.readFileSync(path.join(ROOT, 'src/ai-grid.html'), 'utf8');
  assert.equal(/\bdev\.ip\b/.test(aiGrid), false);

  const newtab = fs.readFileSync(path.join(ROOT, 'src/newtab.html'), 'utf8');
  assert.equal(newtab.includes("'/api/country-detect' + ipQuery"), false);
});

test('request-guard e scanner-shield-agent não possuem IP público hardcoded', () => {
  const ipv4Re = /\b(?!127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|0\.0\.0\.0|169\.254\.|100\.6[4-9]\.)(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g;
  const ipv6Re = /\b2[0-9a-f]{3}:[0-9a-f:]{4,}/gi;
  for (const rel of ['main/security/request-guard.js', 'main/scanner-shield-agent.js', 'papaleguas/tracker.js']) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8').split('\n').filter((l) => !/^\s*(?:\/\/|\*)/.test(l)).join('\n');
    assert.deepEqual((text.match(ipv4Re) || []).filter((x) => x !== '255.255.255.255'), [], `IPv4 hardcoded em ${rel}`);
    const v6 = (text.match(ipv6Re) || []).filter((ip) => !/^(?:2a06:98c0:|2606:4700:|2803:f800:|2a03:2880:)/i.test(ip));
    assert.deepEqual(v6, [], `IPv6 hardcoded em ${rel}`);
    assert.ok(text.includes('owner_whitelist.json'), `whitelist dinâmica ausente em ${rel}`);
  }
});

test('server.js e curator.js aplicam fail-closed, no-referrer e sem X-Powered-By', () => {
  const server = fs.readFileSync(path.join(ROOT, 'main/server.js'), 'utf8');
  assert.ok(server.includes("res.removeHeader('X-Powered-By')"));
  assert.ok(server.includes("res.setHeader('Referrer-Policy', 'no-referrer')"));
  assert.ok(server.includes('blockedFailClosed: true') || server.includes('warpOffline: true'));
  assert.ok(server.includes('RTCSessionDescription'));
  assert.ok(server.includes('isInitialIpCheck'));
  assert.ok(/pathname === '\/api\/papaleguas\/toggle-tor'[\s\S]{0,200}isLocalAdminRequest\(req\)/.test(server));

  const curator = fs.readFileSync(path.join(ROOT, 'main/routes/curator.js'), 'utf8');
  assert.equal(curator.includes("'X-Powered-By'"), false);
  assert.equal(/clientIp:\s*effectiveIp/.test(curator), false);
});
