'use strict';

const net = require('net');

/**
 * Testa conectividade TCP em host:port dentro do timeout informado.
 */
function checkPortAvailability(host, port, timeoutMs = 1200) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch (e) {}
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
    try {
      socket.connect(port, host);
    } catch (e) {
      done(false);
    }
  });
}

/**
 * Protege o processo pai contra evento 'error' não tratado no ChildProcess
 * e sinaliza término precoce para evitar polling ocioso.
 */
function attachDaemonChildHandlers(mgr, child) {
  if (!child || typeof child.once !== 'function') return;
  mgr._spawnFailed = false;
  mgr._childExited = false;
  child.once('error', () => {
    mgr._spawnFailed = true;
    if (mgr.child === child) mgr.child = null;
  });
  child.once('exit', () => {
    mgr._childExited = true;
    if (mgr.child === child) mgr.child = null;
  });
}

/**
 * Garante que o daemon SOCKS esteja ativo, com coalescing de chamadas concorrentes,
 * recuperação após cooldown (em vez de trava permanente) e saída imediata em falha.
 */
async function ensureDaemonRunning(mgr, opts) {
  if (mgr._ensurePromise) return mgr._ensurePromise;

  const run = (async () => {
    let status = await opts.checkStatus();
    if (status && status.connected) return status;

    const now = Date.now();
    const cooldown = Number.isFinite(opts.retryCooldownMs) ? opts.retryCooldownMs : 30000;
    const lastSpawnAt = mgr._lastSpawnAt || 0;

    if (!mgr.startAttempted || (now - lastSpawnAt) >= cooldown) {
      mgr.startAttempted = true;
      mgr._lastSpawnAt = now;
      mgr._spawnFailed = false;
      mgr._childExited = false;
      const spawned = Boolean(opts.spawnDaemon());
      if (!spawned) return status;
    } else {
      return status;
    }

    const maxAttempts = opts.maxAttempts || 20;
    const intervalMs = opts.intervalMs || 300;
    for (let i = 0; i < maxAttempts; i++) {
      if (mgr._spawnFailed || mgr._childExited) {
        status = await opts.checkStatus();
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
      status = await opts.checkStatus();
      if (status && status.connected) return status;
    }
    return status;
  })();

  mgr._ensurePromise = run;
  try {
    return await run;
  } finally {
    if (mgr._ensurePromise === run) mgr._ensurePromise = null;
  }
}

module.exports = {
  checkPortAvailability,
  attachDaemonChildHandlers,
  ensureDaemonRunning
};
