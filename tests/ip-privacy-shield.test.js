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

test('ppl-knowledge-gate bloqueia spam/adulto e tópicos vagos, liberando temas válidos', () => {
  const gate = require('../niara/core/ppl-knowledge-gate');
  assert.equal(gate.isSpamOrUnsafeTopic('av4 xyz teen'), true);
  assert.equal(gate.isSpamOrUnsafeTopic('pack vazado xvideos'), true);
  assert.equal(gate.isSpamOrUnsafeTopic('curso bom', 'https://spam-site.xyz/a'), true);
  assert.equal(gate.isVagueTopic('o que mudou'), true);
  assert.equal(gate.isVagueTopic('veja o que mudou'), true);

  assert.equal(gate.isSpamOrUnsafeTopic('Inteligência Artificial no Brasil', 'https://pt.wikipedia.org/wiki/IA'), false);
  assert.equal(gate.isVagueTopic('Fotossíntese nas plantas'), false);
});

test('pesquisas de URL/busca e links abertos pelo usuário não gravam na memória .pplmem', () => {
  const server = fs.readFileSync(path.join(ROOT, 'main/server.js'), 'utf8');
  assert.equal(/niaraLearner\.learnFromSnippets\(String\(question/.test(server), false);

  const siteAgent = fs.readFileSync(path.join(ROOT, 'niara/core/site-agent.js'), 'utf8');
  assert.equal(/niaraLearner\.learnFromSnippets\(rawQ\.slice/.test(siteAgent), false);
  assert.equal(/niaraLearner\.learnFromSnippets\(learnTitle/.test(siteAgent), false);
});

test('TorManager e WarpManager recuperam após cooldown, coalescem chamadas concorrentes e evitam crash em erro de spawn', async () => {
  const { EventEmitter } = require('events');
  const TorManager = require('../main/tor-manager');
  const WarpManager = require('../main/warp-manager');
  const { attachDaemonChildHandlers } = require('../main/security/socks-daemon-helper');

  // 1. Coalescing + recuperação após queda (não fica preso em startAttempted=true)
  let torConnected = false;
  let torSpawns = 0;
  const tor = new TorManager({ retryCooldownMs: 25, maxAttempts: 4, intervalMs: 10 });
  tor.checkTorStatus = async () => ({ connected: torConnected, host: '127.0.0.1', port: 9050 });
  tor.spawnDaemon = () => {
    torSpawns += 1;
    if (torSpawns === 2) torConnected = true;
    return true;
  };

  const [r1, r2] = await Promise.all([tor.ensureRunning(), tor.ensureRunning()]);
  assert.equal(r1.connected, false);
  assert.equal(r2.connected, false);
  assert.equal(torSpawns, 1, 'chamadas concorrentes devem coalescer em 1 spawn');

  await new Promise((r) => setTimeout(r, 35));
  const r3 = await tor.ensureRunning();
  assert.equal(r3.connected, true, 'deve permitir novo spawn após cooldown');
  assert.equal(torSpawns, 2);

  // 2. Falha imediata de spawnDaemon não bloqueia no polling e handler protege evento error sem throw
  let warpChecks = 0;
  const warp = new WarpManager({ retryCooldownMs: 25, maxAttempts: 10, intervalMs: 50 });
  warp.checkWarpStatus = async () => {
    warpChecks += 1;
    return { connected: false, host: '127.0.0.1', port: 40000 };
  };
  warp.spawnDaemon = () => false;
  const wr = await warp.ensureRunning();
  assert.equal(wr.connected, false);
  assert.equal(warpChecks, 1, 'não deve fazer polling quando spawnDaemon falha');

  const fakeChild = new EventEmitter();
  warp.child = fakeChild;
  attachDaemonChildHandlers(warp, fakeChild);
  fakeChild.emit('error', new Error('ENOENT'));
  assert.equal(warp._spawnFailed, true);
  assert.equal(warp.child, null);
});

test('tracker, request-guard e log-redact protegem IPv4-mapped/IPv6 privados, bloqueiam spoofing em socket público direto e redigem JSON', () => {
  const tracker = require('../papaleguas/tracker');
  const { isPrivateIp, identifyRequester, createRequestGuard } = require('../main/security/request-guard');
  const { redactSensitive } = require('../main/log-redact');

  // 1. Normalização consistente de IPs privados/especiais antes do shield_guard.ppl
  for (const priv of ['::ffff:127.0.0.1', '::ffff:192.168.1.5', '[::1]', 'FE80::1%eth0', 'fe90::1', '0.0.0.0', '::']) {
    assert.equal(tracker.isPrivateIp(priv), true, `tracker.isPrivateIp(${priv}) deveria ser true`);
    assert.equal(isPrivateIp(priv), true, `requestGuard.isPrivateIp(${priv}) deveria ser true`);
  }
  assert.equal(tracker.isPrivateIp('198.51.100.10'), false);
  assert.equal(isPrivateIp('198.51.100.10'), false);

  // 2. Conexão direta de IP público não-proxy não pode forjar IP no tracker nem evadir bloqueio do socket no RequestGuard
  const directSpoofReq = {
    socket: { remoteAddress: '198.51.100.5', destroyed: false, destroy() {} },
    headers: {
      'cf-connecting-ip': '203.0.113.99',
      'x-forwarded-for': '203.0.113.88'
    }
  };
  assert.equal(tracker.extractClientIp(directSpoofReq), '198.51.100.5');
  assert.equal(identifyRequester(directSpoofReq).ip, '198.51.100.5');
  assert.equal(identifyRequester(directSpoofReq).isLocal, false);
  const guard = createRequestGuard({ secret: 'e'.repeat(64), isIpBlocked: (ip) => ip === '198.51.100.5' });
  const fakeRes = { headersSent: false, writeHead() { this.headersSent = true; }, end() {}, setHeader() {} };
  assert.equal(guard.check(directSpoofReq, fakeRes, '/'), true);
  // Socket público não-proxy com CF-Connecting-IP/X-Forwarded-Proto forjado não recebe flag Secure em HTTP direto
  let issuedCookie = '';
  const openSpoofReq = {
    method: 'GET',
    socket: { remoteAddress: '198.51.100.6' },
    headers: { accept: 'text/html', 'cf-connecting-ip': '203.0.113.99', 'x-forwarded-proto': 'https' }
  };
  const cookieRes = { headersSent: false, setHeader(k, v) { if (String(k).toLowerCase() === 'set-cookie') issuedCookie = String(v); }, writeHead() {}, end() {} };
  assert.equal(guard.check(openSpoofReq, cookieRes, '/'), false);
  assert.ok(issuedCookie.includes('pl_sid='), 'deveria emitir cookie pl_sid');
  assert.equal(issuedCookie.includes('; Secure'), false, 'socket público não-proxy não deve confiar em headers para marcar Secure');
  guard.stop();

  // 3. Conexão vinda de túnel local (127.0.0.1) ou borda Cloudflare (172.64.0.1) confia em CF-Connecting-IP público
  const tunnelReq = {
    socket: { remoteAddress: '::ffff:127.0.0.1' },
    headers: { 'cf-connecting-ip': '198.51.100.44' }
  };
  const cfEdgeReq = {
    socket: { remoteAddress: '172.64.0.1' },
    headers: { 'cf-connecting-ip': '198.51.100.45' }
  };
  assert.equal(tracker.extractClientIp(tunnelReq), '198.51.100.44');
  assert.equal(identifyRequester(tunnelReq).ip, '198.51.100.44');
  assert.equal(tracker.extractClientIp(cfEdgeReq), '198.51.100.45');
  assert.equal(identifyRequester(cfEdgeReq).ip, '198.51.100.45');

  // 4. Redação de segredos em logs JSON
  const rawJson = JSON.stringify({ user: 'admin', password: 'SuperSecretPassword!', api_key: 'xyz987', token: 'tok_abc' });
  const redacted = redactSensitive(rawJson);
  assert.equal(redacted.includes('SuperSecretPassword!'), false);
  assert.equal(redacted.includes('xyz987'), false);
  assert.equal(redacted.includes('tok_abc'), false);
  assert.ok(redacted.includes('"[oculto]"'));
});

test('adblocker bloqueia adservice.google.* e bypass por query/sufixo sem bloquear Google/HLS/X legítimos; scannerShield valida IPv6', () => {
  const { evaluateAdblockRequest } = require('../main/adblocker');
  const scannerAgent = require('../main/scanner-shield-agent');

  // Bloqueios que antes vazavam por substring allowlist (google.com, x.com, .ts) ou pattern *.doubleclick.net
  for (const blockedUrl of [
    'https://adservice.google.com/adsid/integrator.js',
    'https://adservice.google.com.br/pagead/1p-conversion/',
    'https://doubleclick.net/pixel?ref=https://www.google.com',
    'https://google-analytics.com/analytics.js?next=https://x.com',
    'https://doubleclick.net/pixel.ts',
    'https://revx.com/ads.js'
  ]) {
    assert.equal(evaluateAdblockRequest({ url: blockedUrl }).cancel, true, `Deveria bloquear ${blockedUrl}`);
  }

  // Fluxos legítimos preservados
  for (const allowedUrl of [
    'https://www.google.com/search?q=papaleguas',
    'https://accounts.google.com/o/oauth2/v2/auth',
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://cdn.example.com/live/stream.m3u8',
    'https://cdn.example.com/live/seg01.ts',
    'https://x.com/home',
    'http://localhost:8080/api/ping'
  ]) {
    assert.equal(evaluateAdblockRequest({ url: allowedUrl }).cancel, false, `Não deveria bloquear ${allowedUrl}`);
  }

  assert.equal(scannerAgent.getIpv6Prefix48('invalid:ip:here:1:2:3:4:5'), '');
  assert.equal(scannerAgent.getIpv6Prefix48('2001:0db8:abcd:0012::1'), '2001:db8:abcd::/48');
});

test('adblocker fecha bypass via /drm/, /license, widevine, embed substring e Plex/Pluto; scannerShield barra bot falsificado em scanner_path', () => {
  const { evaluateAdblockRequest } = require('../main/adblocker');
  const scannerAgent = require('../main/scanner-shield-agent');

  for (const details of [
    { url: 'https://doubleclick.net/drm/pixel.js' },
    { url: 'https://adsco.re/license/check.js' },
    { url: 'https://widevine.doubleclick.net/ad.js' },
    { url: 'https://ads-vidsrc-tracker.com/ads.js' },
    { url: 'https://googlesyndication.com/pagead/js/adsbygoogle.js', referrer: 'https://pluto.tv/' }
  ]) {
    assert.equal(evaluateAdblockRequest(details).cancel, true, `Deveria bloquear ${details.url}`);
  }

  for (const details of [
    { url: 'https://vidsrc.to/embed/movie/1' },
    { url: 'https://drm.example.com/widevine/license' },
    { url: 'https://cdn.pluto.tv/hls/seg.m3u8', referrer: 'https://pluto.tv/' }
  ]) {
    assert.equal(evaluateAdblockRequest(details).cancel, false, `Não deveria bloquear ${details.url}`);
  }

  const testIp = '198.51.100.222';
  const goodUa = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
  const prevTracker = scannerAgent.tracker;
  const prevConfig = { ...scannerAgent.config };
  const prevStats = { ...scannerAgent.stats };
  const prevEventsLen = scannerAgent.recentEvents.length;
  const blockedLog = [];
  scannerAgent.tracker = {
    isPrivateIp: () => false,
    isCloudflareInfraIp: () => false,
    isOwnerProtectedIp: () => false,
    isIpBlocked: () => false,
    blockIp: (ip, reason) => { blockedLog.push({ ip, reason }); }
  };
  scannerAgent.config.autoBlockSubnet = false;
  try {
    assert.equal(scannerAgent.isProtectedIp(testIp, goodUa), 'good_bot');
    const legit = scannerAgent.inspectRequest({ headers: { 'user-agent': goodUa }, url: '/musica' }, '/musica', testIp);
    assert.equal(legit.blocked, false);

    const probe = scannerAgent.inspectRequest({ headers: { 'user-agent': goodUa }, url: '/.env' }, '/.env', testIp);
    assert.equal(probe.blocked, true);
    assert.equal(probe.rule, 'scanner_path');
    assert.equal(blockedLog.length, 1);
  } finally {
    if (scannerAgent.saveTimer) { clearTimeout(scannerAgent.saveTimer); scannerAgent.saveTimer = null; }
    scannerAgent.ipWindows.delete(testIp);
    scannerAgent.recentEvents.length = prevEventsLen;
    scannerAgent.stats = prevStats;
    scannerAgent.config = prevConfig;
    scannerAgent.tracker = prevTracker;
  }
});

test('request-guard e scannerShield aplicam correspondência canônica IPv6 /64 com compressão :: sem vazar /48', () => {
  const os = require('node:os');
  const { isOwnerHomeIp, getOwnerIpv6Prefixes64, extractIpv6Prefix64, identifyRequester } = require('../main/security/request-guard');
  const scannerAgent = require('../main/scanner-shield-agent');

  assert.equal(extractIpv6Prefix64('2001:0db8:abcd:0012::1'), '2001:db8:abcd:12::/64');
  assert.equal(extractIpv6Prefix64('2001:db8:abcd:12:a:b:c:d'), '2001:db8:abcd:12::/64');
  assert.equal(extractIpv6Prefix64('2001:db8:abcd::/64'), '2001:db8:abcd:0::/64');

  const prevOwnerEnv = process.env.PAPALEGUAS_OWNER_IPS;
  const origNetIfaces = os.networkInterfaces;
  try {
    process.env.PAPALEGUAS_OWNER_IPS = '2001:0db8:abcd:0012::/64,2001:db8:cafe::42';
    os.networkInterfaces = () => ({
      eth0: [{ address: '2001:db8:beef:1::100', family: 'IPv6', internal: false }]
    });

    const prefixes = getOwnerIpv6Prefixes64();
    assert.ok(prefixes.includes('2001:db8:abcd:12::/64'));
    assert.ok(prefixes.includes('2001:db8:beef:1::/64'), 'deve extrair /64 de interface IPv6 com ::');
    assert.equal(isOwnerHomeIp('2001:db8:abcd:12:1:2:3:4'), true);
    assert.equal(isOwnerHomeIp('2001:db8:abcd:13::1'), false, 'não pode vazar para outro /64');
    assert.equal(isOwnerHomeIp('2001:db8:cafe:0:0:0:0:0042'), true, 'deve reconhecer IPv6 exato com zeros');
    assert.equal(isOwnerHomeIp('2001:db8:cafe::43'), false, 'IPv6 exato sem /64 não libera toda a rede');
    assert.equal(isOwnerHomeIp('2001:db8:beef:1::999'), true);

    const reqViaTunnel = {
      socket: { remoteAddress: '127.0.0.1' },
      headers: { 'cf-connecting-ip': '2001:db8:beef:1:a::2' }
    };
    assert.equal(identifyRequester(reqViaTunnel).isLocal, true);
  } finally {
    os.networkInterfaces = origNetIfaces;
    if (prevOwnerEnv === undefined) delete process.env.PAPALEGUAS_OWNER_IPS;
    else process.env.PAPALEGUAS_OWNER_IPS = prevOwnerEnv;
    // Restaura cache interno do request-guard sem vazar mock da interface
    getOwnerIpv6Prefixes64();
  }

  // Fallback sem tracker em scannerShield não pode alargar ::/64 para /48
  const prevTracker = scannerAgent.tracker;
  const prevWhitelist = scannerAgent.config.whitelist.slice();
  try {
    scannerAgent.tracker = null;
    scannerAgent.config.whitelist = ['2001:db8:abcd::/64'];
    assert.equal(scannerAgent.isWhitelistedIp('2001:db8:abcd:0:1::5'), true);
    assert.equal(scannerAgent.isWhitelistedIp('2001:db8:abcd:9999::1'), false);
  } finally {
    scannerAgent.tracker = prevTracker;
    scannerAgent.config.whitelist = prevWhitelist;
  }
});
