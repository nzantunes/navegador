'use strict';
// =========================================================================
// PAPALÉGUAS - MÓDULO MODULAR DE ROTAS: ADMINISTRAÇÃO & TELEGRAM BOT & AGENT CHAT
// =========================================================================
// Responsável por /api/telegram-bot* e /api/papaleguas/*.

const { swallowed } = require('../logger');

async function handle(req, res, ctx) {
  const {
    pathname,
    body = {},
    PORT,
    telegramBot,
    papaleguasTracker,
    torManager,
    isLocalAdminRequest,
    isStrictLocalAdminRequest,
    sendForbiddenAdminResponse,
    isAppTorEnabled,
    isServerConsoleLogsPaused,
    setServerConsoleLogsPaused,
    getLocalNetworkIp
  } = ctx;

  // 1. Integração Telegram Bot & Webhook
  if (pathname === '/api/telegram-bot' && req.method === 'POST') {
    try {
      telegramBot.processIncomingUpdate(body).then(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      }).catch((err) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      });
    } catch (e) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: e.message }));
    }
    return true;
  }

  if (pathname === '/api/telegram-bot/status') {
    if (!isLocalAdminRequest(req)) {
      sendForbiddenAdminResponse(res, true);
      return true;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, status: telegramBot.getStatus() }));
    return true;
  }

  if (pathname === '/api/telegram-bot/set-token' && req.method === 'POST') {
    if (!isLocalAdminRequest(req)) {
      sendForbiddenAdminResponse(res, true);
      return true;
    }
    const clientIpCheckTg = papaleguasTracker.extractClientIp(req);
    const isLocalTg = papaleguasTracker.isPrivateIp(clientIpCheckTg);
    if (!isLocalTg && !papaleguasTracker.validateSession(req)) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: 'Acesso restrito ao administrador.' }));
      return true;
    }
    telegramBot.setToken(body.token).then((result) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, result }));
    }).catch((err) => {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message }));
    });
    return true;
  }

  // 2. Endpoints Administrativos Papaléguas
  if (!pathname.startsWith('/api/papaleguas')) return false;

  const isStrictLocal = typeof isStrictLocalAdminRequest === 'function'
    ? isStrictLocalAdminRequest(req)
    : papaleguasTracker.isPrivateIp(papaleguasTracker.extractClientIp(req));
  const isHttpsReq = String(req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https'
    || String(req.headers['cf-visitor'] || '').includes('https');
  const cookieSuffix = `Path=/; HttpOnly; Max-Age=604800; SameSite=Lax${isHttpsReq ? '; Secure' : ''}`;

  const isPublicClientTelemetry = (
    pathname === '/api/papaleguas/device-telemetry' ||
    pathname === '/api/papaleguas/app-download' ||
    pathname === '/api/papaleguas/app-install-confirm' ||
    pathname === '/api/papaleguas/app-heartbeat'
  );
  if (!isPublicClientTelemetry) {
    const isAuthRoute = (
      pathname === '/api/papaleguas/status' ||
      pathname === '/api/papaleguas/login' ||
      pathname === '/api/papaleguas/logout' ||
      (pathname === '/api/papaleguas/setup' && !papaleguasTracker.hasAdminAccount())
    );
    const isLocalAllowedRoute = isStrictLocal && (
      pathname === '/api/papaleguas/app-downloads-stats' ||
      pathname === '/api/papaleguas/app-downloads-clear' ||
      pathname === '/api/papaleguas/toggle-tor' ||
      pathname === '/api/papaleguas/system-resources' ||
      pathname === '/api/papaleguas/ai-compute-mode' ||
      pathname === '/api/papaleguas/search-health'
    );
    if (!isAuthRoute && !isLocalAllowedRoute && !isStrictLocal && !papaleguasTracker.validateSession(req)) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: 'Acesso restrito. Faça login como administrador para continuar.' }));
      return true;
    }
  }

  if (pathname === '/api/papaleguas/status') {
    const authenticated = isStrictLocal || papaleguasTracker.validateSession(req);
    const hasAdmin = papaleguasTracker.hasAdminAccount();
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-cache, no-store, must-revalidate'
    });
    if (!authenticated) {
      res.end(JSON.stringify({
        hasAdmin,
        authenticated: false,
        username: null
      }));
      return true;
    }
    const torOn = isAppTorEnabled();
    let torConnected = false;
    if (torOn) {
      try {
        const torStatus = await torManager.checkTorStatus();
        torConnected = Boolean(torStatus && torStatus.connected);
      } catch (e) { swallowed(e, 'admin:status@89'); }
    }
    const activePublicUrl = 'https://papaleguas.app';
    const reqServerHost = (req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim() || `${getLocalNetworkIp()}:${PORT}`;
    res.end(JSON.stringify({
      hasAdmin,
      authenticated,
      username: 'Administrador',
      serverName: reqServerHost,
      isTrackingEnabled: papaleguasTracker.isTrackingEnabled(),
      serverLogsPaused: isServerConsoleLogsPaused(),
      tunnelUrl: activePublicUrl,
      cloudflareTunnelUrl: activePublicUrl,
      ngrokTunnelUrl: null,
      ngrokTunnelConnecting: false,
      lanAccessUrl: `http://${getLocalNetworkIp()}:${PORT}`,
      torEnabled: torOn,
      torConnected
    }));
    return true;
  }

  if (pathname === '/api/papaleguas/tunnel-restart' && req.method === 'POST') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, url: 'https://papaleguas.app', connecting: false }));
    return true;
  }

  if (pathname === '/api/papaleguas/setup' && req.method === 'POST') {
    try {
      const { username, password } = body;
      const result = papaleguasTracker.createAdminAccount(username, password);
      if (result.success && result.token) {
        res.setHeader('Set-Cookie', `papaleguas_token=${result.token}; ${cookieSuffix}`);
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return true;
  }

  if (pathname === '/api/papaleguas/login' && req.method === 'POST') {
    try {
      const { username, password } = body;
      const result = papaleguasTracker.authenticateAdmin(username, password);
      if (result.success) {
        res.setHeader('Set-Cookie', `papaleguas_token=${result.token}; ${cookieSuffix}`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
      } else {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
      }
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return true;
  }

  if (pathname === '/api/papaleguas/logout' && req.method === 'POST') {
    papaleguasTracker.logoutAdmin(req);
    res.setHeader('Set-Cookie', `papaleguas_token=; Path=/; HttpOnly; Max-Age=0; SameSite=Lax${isHttpsReq ? '; Secure' : ''}`);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true }));
    return true;
  }

  if (pathname === '/api/papaleguas/metrics') {
    const metrics = papaleguasTracker.calculateAcceptanceAndEvolutionMetrics();
    const reqServerHost = (req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim() || `${getLocalNetworkIp()}:${PORT}`;
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-cache, no-store, must-revalidate'
    });
    res.end(JSON.stringify({
      success: true,
      serverName: reqServerHost,
      tunnelUrl: 'https://papaleguas.app',
      cloudflareTunnelUrl: 'https://papaleguas.app',
      ngrokTunnelUrl: null,
      ngrokTunnelConnecting: false,
      lanAccessUrl: `http://${getLocalNetworkIp()}:${PORT}`,
      ...metrics
    }));
    return true;
  }

  if (pathname === '/api/papaleguas/device-telemetry' && req.method === 'POST') {
    try {
      const clientIp = papaleguasTracker.extractClientIp(req);
      const updated = papaleguasTracker.updateClientTelemetry(clientIp, body || {});
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, clientIp, updated: Boolean(updated) }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return true;
  }

  if (pathname === '/api/papaleguas/app-download' && req.method === 'POST') {
    try {
      const downloadsDb = require('../downloads-db');
      const clientIp = papaleguasTracker.extractClientIp(req);
      const actionType = (body && body.type) || 'app_download';
      const reqUa = (body && body.userAgent) || req.headers['user-agent'] || '';
      const uaCheck = downloadsDb.isLikelyBotUserAgent(reqUa, { allowCliInstaller: false });
      if (uaCheck && uaCheck.isBot) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ success: false, blocked: true, error: 'Evento automatizado ignorado', reason: uaCheck.reason }));
        return true;
      }
      papaleguasTracker.logConversion(clientIp, actionType, body || {});
      let dbResult = null;
      try {
        const reqOs = (body && (body.targetOs || body.os || body.detectedOs || body.platform)) || '';
        const reqInstallId = (body && (body.installId || body.install_id)) || '';
        if (actionType === 'appinstalled' || actionType === 'prompt_accepted') {
          dbResult = downloadsDb.markInstalled({
            installId: reqInstallId,
            os: reqOs,
            source: actionType,
            ip: clientIp,
            userAgent: reqUa
          });
        } else if (actionType !== 'modal_opened') {
          const recentSame = downloadsDb.findRecentDownloadFromIp(clientIp, reqOs, 10 * 60 * 1000);
          if (recentSame && recentSame.install_id) {
            dbResult = { ok: true, install_id: recentSame.install_id, deduplicated: true };
          } else {
            dbResult = downloadsDb.recordDownload({
              installId: reqInstallId,
              os: reqOs,
              source: actionType,
              ip: clientIp,
              userAgent: reqUa
            });
          }
        }
      } catch (e) {}
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        clientIp,
        actionType,
        installId: (dbResult && dbResult.install_id) || null
      }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return true;
  }

  if (pathname === '/api/papaleguas/app-install-confirm') {
    // Exige POST + token HMAC assinado + install_id já existente: impede crawlers que leem URLs dentro de .sh/.cmd via GET
    if (req.method !== 'POST') {
      res.writeHead(405, {
        'Content-Type': 'application/json; charset=utf-8',
        'Allow': 'POST',
        'Cache-Control': 'no-store'
      });
      res.end(JSON.stringify({ success: false, error: 'Método não permitido. Use POST com token de instalação válido.' }));
      return true;
    }
    try {
      const downloadsDb = require('../downloads-db');
      const clientIp = papaleguasTracker.extractClientIp(req);
      const installId = downloadsDb.sanitizeInstallId((body && (body.installId || body.install_id || body.id)) || '');
      const os = (body && (body.os || body.detectedOs || body.platform)) || '';
      const token = (body && (body.token || body.confirmToken)) || req.headers['x-install-token'] || '';
      const source = (body && body.source) || 'installer_confirm';
      const userAgent = (body && body.userAgent) || req.headers['user-agent'] || '';

      const uaCheck = downloadsDb.isLikelyBotUserAgent(userAgent, { allowCliInstaller: true });
      if (uaCheck && uaCheck.isBot) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ success: false, error: 'Confirmação automatizada rejeitada', reason: uaCheck.reason }));
        return true;
      }

      if (!installId || !downloadsDb.verifyInstallConfirmToken(installId, os, token)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ success: false, error: 'Token de confirmação de instalação inválido ou ausente' }));
        return true;
      }

      if (!downloadsDb.hasInstallId(installId)) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ success: false, error: 'install_id não encontrado nos downloads válidos' }));
        return true;
      }

      const result = downloadsDb.markInstalled({
        installId,
        os,
        source,
        ip: clientIp,
        userAgent
      });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ success: true, ...result }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return true;
  }

  if (pathname === '/api/papaleguas/app-heartbeat' && req.method === 'POST') {
    try {
      const downloadsDb = require('../downloads-db');
      const clientIp = papaleguasTracker.extractClientIp(req);
      const installId = (body && (body.installId || body.install_id)) || '';
      const os = (body && (body.os || body.detectedOs || body.platform)) || '';
      const isOpen = Boolean(body && body.isOpen);
      const userAgent = (body && body.userAgent) || req.headers['user-agent'] || '';
      const uaCheck = downloadsDb.isLikelyBotUserAgent(userAgent, { allowCliInstaller: false });
      if (uaCheck && uaCheck.isBot) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ success: false, error: 'Heartbeat de robô ignorado', reason: uaCheck.reason }));
        return true;
      }
      const result = downloadsDb.recordHeartbeat({
        installId,
        os,
        ip: clientIp,
        userAgent,
        isOpen
      });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ success: Boolean(result && result.ok), ...result }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return true;
  }

  if (pathname === '/api/papaleguas/app-downloads-stats') {
    try {
      const downloadsDb = require('../downloads-db');
      const stats = downloadsDb.getStats(60);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, must-revalidate'
      });
      res.end(JSON.stringify({ success: true, ...stats }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return true;
  }

  if (pathname === '/api/papaleguas/app-downloads-clear' && req.method === 'POST') {
    try {
      const downloadsDb = require('../downloads-db');
      const result = downloadsDb.clearAll();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, ...result }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return true;
  }

  if (pathname === '/api/papaleguas/clear-data' && req.method === 'POST') {
    const result = papaleguasTracker.clearAllAnalyticsData();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
    return true;
  }

  if (pathname === '/api/papaleguas/clear-requests' && req.method === 'POST') {
    const result = papaleguasTracker.clearCapturedRequests();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
    return true;
  }

  if (pathname === '/api/papaleguas/requests') {
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-cache, no-store, must-revalidate'
    });
    res.end(JSON.stringify({
      success: true,
      requests: papaleguasTracker.getCapturedRequests(150)
    }));
    return true;
  }

  if (pathname === '/api/papaleguas/toggle-tracking' && req.method === 'POST') {
    const current = papaleguasTracker.isTrackingEnabled();
    const newEnabled = body && typeof body.enabled === 'boolean' ? body.enabled : !current;
    const updated = papaleguasTracker.setTrackingEnabled(newEnabled);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      isTrackingEnabled: updated,
      message: updated ? 'Registro de logs e requisições ATIVADO.' : 'Registro de logs e requisições PAUSADO.'
    }));
    return true;
  }

  if (pathname === '/api/papaleguas/server-logs' && req.method === 'POST') {
    const isPaused = body && (body.paused === true || body.value === 'paused');
    const updatedPaused = setServerConsoleLogsPaused(isPaused);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      serverLogsPaused: updatedPaused,
      message: updatedPaused ? 'Logs do terminal pausados (modo silencioso).' : 'Logs do terminal ativados (visíveis).'
    }));
    return true;
  }

  // 3. Gerenciamento do Bloqueador de IPs (Firewall)
  if (pathname === '/api/papaleguas/blocked-ips') {
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-cache, no-store, must-revalidate'
    });
    res.end(JSON.stringify({
      success: true,
      blockedIps: typeof papaleguasTracker.getBlockedIps === 'function' ? papaleguasTracker.getBlockedIps() : []
    }));
    return true;
  }

  if (pathname === '/api/papaleguas/block-ip' && req.method === 'POST') {
    const ip = body && body.ip ? String(body.ip).trim() : '';
    const reason = body && body.reason ? String(body.reason).trim() : 'Bloqueado manualmente no painel admin';
    if (!ip) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: 'Endereço de IP obrigatório.' }));
      return true;
    }
    const result = typeof papaleguasTracker.blockIp === 'function' 
      ? papaleguasTracker.blockIp(ip, reason)
      : { success: false, error: 'Serviço de bloqueio indisponível' };
    res.writeHead(result.success ? 200 : 400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
    return true;
  }

  if (pathname === '/api/papaleguas/unblock-ip' && req.method === 'POST') {
    const ip = body && body.ip ? String(body.ip).trim() : '';
    if (!ip) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: 'Endereço de IP obrigatório.' }));
      return true;
    }
    const result = typeof papaleguasTracker.unblockIp === 'function'
      ? papaleguasTracker.unblockIp(ip)
      : { success: false, error: 'Serviço de bloqueio indisponível' };
    const scannerAgent = ctx.scannerShieldAgent || require('../scanner-shield-agent');
    if (result && result.success && scannerAgent && typeof scannerAgent.onManualUnblock === 'function') {
      try { scannerAgent.onManualUnblock(ip); } catch (e) {}
    }
    res.writeHead(result.success ? 200 : 400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
    return true;
  }

  // 3b. Agente Autônomo Anti-Scanner & Robôs (PPL shield_guard)
  const scannerAgent = ctx.scannerShieldAgent || require('../scanner-shield-agent');
  if (pathname === '/api/papaleguas/scanner-agent' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-cache, no-store, must-revalidate'
    });
    res.end(JSON.stringify(scannerAgent.getStatus()));
    return true;
  }

  if (pathname === '/api/papaleguas/scanner-agent/config' && req.method === 'POST') {
    const updated = scannerAgent.updateConfig(body || {});
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(updated));
    return true;
  }

  if (pathname === '/api/papaleguas/scanner-agent/patrol-now' && req.method === 'POST') {
    const patrol = scannerAgent.patrolTick();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ...scannerAgent.getStatus(), patrol }));
    return true;
  }

  if (pathname === '/api/papaleguas/scanner-agent/whitelist' && req.method === 'POST') {
    const ip = body && body.ip ? String(body.ip).trim() : '';
    const action = body && body.action === 'remove' ? 'remove' : 'add';
    const result = action === 'remove' ? scannerAgent.removeFromWhitelist(ip) : scannerAgent.addToWhitelist(ip);
    res.writeHead(result.success ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ...result, status: scannerAgent.getStatus() }));
    return true;
  }

  if (pathname === '/api/papaleguas/scanner-agent/clear-events' && req.method === 'POST') {
    scannerAgent.clearEvents();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(scannerAgent.getStatus()));
    return true;
  }

  // 4. Central de Comando de Robôs & Agentes (Bot Commander)
  const botCommander = ctx.botCommander || require('../bot-commander');
  if (pathname === '/api/papaleguas/bot-commander') {
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-cache, no-store, must-revalidate'
    });
    res.end(JSON.stringify({
      success: true,
      config: botCommander.getConfig(),
      connectedBots: botCommander.getConnectedBots(100),
      stats: botCommander.getStats()
    }));
    return true;
  }

  if (pathname === '/api/papaleguas/bot-commander/set-command' && req.method === 'POST') {
    const updated = botCommander.setConfig(body);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      config: updated,
      message: 'Comando emitido com sucesso. Todos os robôs que conectarem executarão esta ordem.'
    }));
    return true;
  }

  if (pathname === '/api/papaleguas/bot-commander/clear-bots' && req.method === 'POST') {
    const resClear = botCommander.clearConnectedBots();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(resClear));
    return true;
  }

  return false;
}

module.exports = { handle };
