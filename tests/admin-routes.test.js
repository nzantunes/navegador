'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const adminRoutes = require('../main/routes/admin');

function createMockRes() {
  let statusCode = 0;
  const headers = {};
  let body = '';
  return {
    setHeader(k, v) { headers[String(k).toLowerCase()] = v; },
    writeHead(code, hdrs = {}) {
      statusCode = code;
      for (const [k, v] of Object.entries(hdrs)) {
        headers[String(k).toLowerCase()] = v;
      }
    },
    end(chunk = '') { body = String(chunk || ''); },
    get statusCode() { return statusCode; },
    get headers() { return headers; },
    get json() { return body ? JSON.parse(body) : null; }
  };
}

function createBaseCtx(overrides = {}) {
  return {
    pathname: '/api/papaleguas/status',
    body: {},
    PORT: 8080,
    telegramBot: {
      getStatus: () => ({ configured: false }),
      processIncomingUpdate: async () => {},
      setToken: async () => ({ ok: true })
    },
    papaleguasTracker: {
      extractClientIp: () => '198.51.100.10',
      isPrivateIp: () => false,
      validateSession: () => false,
      hasAdminAccount: () => true,
      isTrackingEnabled: () => false,
      calculateAcceptanceAndEvolutionMetrics: () => ({}),
      logConversion: () => {}
    },
    torManager: {
      checkTorStatus: async () => ({ connected: true })
    },
    isLocalAdminRequest: () => false,
    isStrictLocalAdminRequest: () => false,
    sendForbiddenAdminResponse: (res) => {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false }));
    },
    isAppTorEnabled: () => false,
    isServerConsoleLogsPaused: () => false,
    setServerConsoleLogsPaused: (v) => Boolean(v),
    getLocalNetworkIp: () => '127.0.0.1',
    ...overrides
  };
}

test('admin: bloqueia rotas protegidas para remoto sem sessão e oculta detalhes em /status', async () => {
  const resDenied = createMockRes();
  const handledDenied = await adminRoutes.handle(
    { method: 'GET', headers: {} },
    resDenied,
    createBaseCtx({ pathname: '/api/papaleguas/requests' })
  );
  assert.equal(handledDenied, true);
  assert.equal(resDenied.statusCode, 401);

  const resStatus = createMockRes();
  await adminRoutes.handle(
    { method: 'GET', headers: {} },
    resStatus,
    createBaseCtx({ pathname: '/api/papaleguas/status' })
  );
  assert.equal(resStatus.statusCode, 200);
  assert.equal(resStatus.json.authenticated, false);
  assert.equal(resStatus.json.hasAdmin, true);
  assert.equal(resStatus.json.torEnabled, undefined);
});

test('admin: /api/papaleguas/status aplica timeout rápido quando torManager trava', async () => {
  const res = createMockRes();
  const t0 = Date.now();
  await adminRoutes.handle(
    { method: 'GET', headers: { host: 'localhost:8080' } },
    res,
    createBaseCtx({
      pathname: '/api/papaleguas/status',
      isStrictLocalAdminRequest: () => true,
      isAppTorEnabled: () => true,
      torManager: {
        checkTorStatus: () => new Promise(() => {})
      }
    })
  );
  const elapsed = Date.now() - t0;
  assert.equal(res.statusCode, 200);
  assert.equal(res.json.authenticated, true);
  assert.equal(res.json.torEnabled, true);
  assert.equal(res.json.torConnected, false);
  assert.ok(elapsed < 2600, `status demorou ${elapsed}ms com Tor travado`);
});

test('admin: /api/papaleguas/app-install-confirm exige POST e rejeita token inválido', async () => {
  const resGet = createMockRes();
  await adminRoutes.handle(
    { method: 'GET', headers: { 'user-agent': 'Mozilla/5.0' } },
    resGet,
    createBaseCtx({ pathname: '/api/papaleguas/app-install-confirm' })
  );
  assert.equal(resGet.statusCode, 405);

  const resPost = createMockRes();
  await adminRoutes.handle(
    { method: 'POST', headers: { 'user-agent': 'Mozilla/5.0' } },
    resPost,
    createBaseCtx({
      pathname: '/api/papaleguas/app-install-confirm',
      body: { installId: 'ppl_invalid_123', os: 'android', token: 'badtoken' }
    })
  );
  assert.equal(resPost.statusCode, 403);
});

test('admin: /api/papaleguas/app-download ignora bot UA e aceita modal_opened humano', async () => {
  const resBot = createMockRes();
  await adminRoutes.handle(
    { method: 'POST', headers: { 'user-agent': 'Googlebot/2.1 (+http://www.google.com/bot.html)' } },
    resBot,
    createBaseCtx({
      pathname: '/api/papaleguas/app-download',
      body: { type: 'download_app', os: 'android' }
    })
  );
  assert.equal(resBot.statusCode, 403);
  assert.equal(resBot.json.blocked, true);

  const resHuman = createMockRes();
  await adminRoutes.handle(
    { method: 'POST', headers: { 'user-agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36' } },
    resHuman,
    createBaseCtx({
      pathname: '/api/papaleguas/app-download',
      body: { type: 'modal_opened', os: 'android', installId: '<script>bad</script>' }
    })
  );
  assert.equal(resHuman.statusCode, 200);
  assert.equal(resHuman.json.success, true);
  assert.equal(resHuman.json.installId, null);
});

test('admin: ignora X-Forwarded-Proto/CF-Visitor/X-Forwarded-Host em socket público direto', async () => {
  const resPublic = createMockRes();
  await adminRoutes.handle(
    {
      method: 'POST',
      headers: {
        host: 'papaleguas.local:8080',
        'x-forwarded-proto': 'https',
        'cf-visitor': '{"scheme":"https"}',
        'x-forwarded-host': 'evil.attacker.invalid'
      },
      socket: { remoteAddress: '198.51.100.42', encrypted: false }
    },
    resPublic,
    createBaseCtx({
      pathname: '/api/papaleguas/login',
      papaleguasTracker: {
        ...createBaseCtx().papaleguasTracker,
        authenticateAdmin: () => ({ success: true, token: 'tok_pub_123' })
      }
    })
  );
  assert.equal(resPublic.statusCode, 200);
  assert.ok(!String(resPublic.headers['set-cookie'] || '').includes('; Secure'));

  const resPublicMetrics = createMockRes();
  await adminRoutes.handle(
    {
      method: 'GET',
      headers: { host: 'papaleguas.local:8080', 'x-forwarded-host': 'evil.attacker.invalid' },
      socket: { remoteAddress: '198.51.100.42', encrypted: false }
    },
    resPublicMetrics,
    createBaseCtx({
      pathname: '/api/papaleguas/metrics',
      papaleguasTracker: {
        ...createBaseCtx().papaleguasTracker,
        validateSession: () => true
      }
    })
  );
  assert.equal(resPublicMetrics.statusCode, 200);
  assert.equal(resPublicMetrics.json.serverName, 'papaleguas.local:8080');

  const resTrusted = createMockRes();
  await adminRoutes.handle(
    {
      method: 'POST',
      headers: {
        host: '127.0.0.1:8080',
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'papaleguas.app'
      },
      socket: { remoteAddress: '127.0.0.1', encrypted: false }
    },
    resTrusted,
    createBaseCtx({
      pathname: '/api/papaleguas/login',
      isStrictLocalAdminRequest: () => true,
      papaleguasTracker: {
        ...createBaseCtx().papaleguasTracker,
        authenticateAdmin: () => ({ success: true, token: 'tok_loc_123' })
      }
    })
  );
  assert.equal(resTrusted.statusCode, 200);
  assert.ok(String(resTrusted.headers['set-cookie'] || '').includes('; Secure'));
});

test('admin: /api/telegram-bot/set-token tolera body nulo sem lançar exceção síncrona', async () => {
  const res = createMockRes();
  const handled = await adminRoutes.handle(
    { method: 'POST', headers: { host: '127.0.0.1:8080' }, socket: { remoteAddress: '127.0.0.1' } },
    res,
    createBaseCtx({
      pathname: '/api/telegram-bot/set-token',
      body: null,
      isLocalAdminRequest: () => true,
      papaleguasTracker: { ...createBaseCtx().papaleguasTracker, isPrivateIp: () => true },
      telegramBot: {
        ...createBaseCtx().telegramBot,
        setToken: async (tok) => {
          if (!tok) throw new Error('Token obrigatório');
          return { ok: true };
        }
      }
    })
  );
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(handled, true);
  assert.equal(res.statusCode, 400);
  assert.equal(res.json.success, false);
});
