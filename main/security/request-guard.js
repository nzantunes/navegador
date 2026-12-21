'use strict';
// =========================================================================
// PAPALÉGUAS - GUARDA DE REQUISIÇÕES (sessão, bloqueio admin e anti-scanner)
// =========================================================================
// Regras:
// - Limites de requisições e concorrência por dispositivo/IP foram removidos
//   (nenhum dispositivo recebe 429 por volume de requisições ou streams).
// - Mantém: bloqueio manual de IP pelo administrador (403), bloqueio de rotas
//   de scanner/exploit via shield_guard.ppl (403) e emissão do cookie pl_sid.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
let pplRuntime = null;
try { pplRuntime = require('../../papaleguas-lang/runtime'); } catch (e) {}

const COOKIE_NAME = 'pl_sid';
const COOKIE_MAX_AGE_SEC = 30 * 24 * 3600;

// Áudio leve (~128kbps): cota dedicada maior para não disputar vaga com vídeos pesados / downloads
const LIGHT_AUDIO_PATHS = new Set([
  '/api/audio-stream',
  '/api/audio-stream-id'
]);

const HEAVY_MEDIA_PATHS = new Set([
  '/api/stream-audio',
  '/api/stream-video',
  '/api/media/download',
  '/api/media/download-job',
  '/api/media/download-stream',
  '/api/media/detect',
  '/api/media/play-url'
]);

function isPrivateIp(ip) {
  if (!ip) return true;
  const clean = String(ip).trim().replace(/^::ffff:/, '').toLowerCase();
  const shieldMod = pplRuntime ? pplRuntime.loadNativeModule('shield_guard') : null;
  if (shieldMod && typeof shieldMod.is_private_ip === 'function') {
    return Boolean(shieldMod.is_private_ip(clean));
  }
  if (clean === '::1' || clean === 'localhost' || clean.startsWith('127.')) return true;
  if (/^10\./.test(clean) || /^192\.168\./.test(clean) || /^169\.254\./.test(clean)) return true;
  const m = clean.match(/^172\.(\d{1,3})\./);
  if (m) {
    const o = parseInt(m[1], 10);
    if (o >= 16 && o <= 31) return true;
  }
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(clean)) return true; // Tailscale/CGNAT local
  return clean.startsWith('fc') || clean.startsWith('fd') || clean.startsWith('fe80:');
}

const FORWARD_HEADERS = ['cf-connecting-ip', 'true-client-ip', 'x-real-ip', 'x-forwarded-for'];

let _ownerIpv6Prefixes64 = null;
let _ownerIpv6PrefixesAt = 0;
let _ownerWhitelistCache = null;
let _ownerWhitelistAt = 0;

function loadLocalOwnerWhitelist() {
  const now = Date.now();
  if (_ownerWhitelistCache && (now - _ownerWhitelistAt) < 60000) return _ownerWhitelistCache;
  const out = { ipv4: new Set(), ipv6Prefixes64: new Set() };
  try {
    const envIps = String(process.env.PAPALEGUAS_OWNER_IPS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    for (const entry of envIps) {
      if (entry.includes(':')) out.ipv6Prefixes64.add(entry.replace(/\/64$/, ''));
      else out.ipv4.add(entry);
    }
    const wf = path.join(__dirname, '..', '..', 'papaleguas', 'data', 'owner_whitelist.json');
    if (fs.existsSync(wf)) {
      const parsed = JSON.parse(fs.readFileSync(wf, 'utf8'));
      if (parsed && Array.isArray(parsed.ipv4)) {
        for (const v of parsed.ipv4) {
          const clean = String(v || '').trim().toLowerCase();
          if (clean) out.ipv4.add(clean);
        }
      }
      if (parsed && Array.isArray(parsed.ipv6Prefixes64)) {
        for (const v of parsed.ipv6Prefixes64) {
          const clean = String(v || '').trim().toLowerCase();
          if (clean) out.ipv6Prefixes64.add(clean);
        }
      }
    }
  } catch (e) {}
  _ownerWhitelistCache = out;
  _ownerWhitelistAt = now;
  return out;
}

function getOwnerIpv6Prefixes64() {
  const now = Date.now();
  if (_ownerIpv6Prefixes64 && (now - _ownerIpv6PrefixesAt) < 60000) return _ownerIpv6Prefixes64;
  const localCfg = loadLocalOwnerWhitelist();
  const set = new Set(localCfg.ipv6Prefixes64);
  try {
    const ifaces = os.networkInterfaces();
    for (const list of Object.values(ifaces || {})) {
      if (!Array.isArray(list)) continue;
      for (const info of list) {
        if (!info || info.internal || !info.address) continue;
        if (info.family === 'IPv6' || info.family === 6) {
          const clean = String(info.address).trim().toLowerCase();
          if (/^(?:fe80:|fc|fd|::1$)/.test(clean)) continue;
          const parts = clean.split(':');
          if (parts.length >= 4 && !clean.includes('::')) {
            set.add(parts.slice(0, 4).join(':') + ':');
          }
        }
      }
    }
  } catch (e) {}
  _ownerIpv6Prefixes64 = Array.from(set);
  _ownerIpv6PrefixesAt = now;
  return _ownerIpv6Prefixes64;
}

function isOwnerHomeIp(ip) {
  const clean = String(ip || '').trim().replace(/^::ffff:/i, '').toLowerCase();
  if (!clean) return false;
  const localCfg = loadLocalOwnerWhitelist();
  if (localCfg.ipv4.has(clean)) return true;
  const prefixes = getOwnerIpv6Prefixes64();
  for (let i = 0; i < prefixes.length; i++) {
    if (clean.startsWith(prefixes[i])) return true;
  }
  return false;
}

/**
 * Identifica quem fez a requisição.
 * @returns {{ ip: string, isLocal: boolean }}
 */
function identifyRequester(req) {
  const headers = (req && req.headers) || {};
  const socketIp = String((req && req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, '');
  const cf = headers['cf-connecting-ip'];
  if (cf) {
    const cfIp = String(cf).trim();
    return { ip: cfIp, isLocal: isOwnerHomeIp(cfIp) };
  }

  const hasForwarding = FORWARD_HEADERS.some((h) => headers[h]);
  if (isPrivateIp(socketIp) && !hasForwarding) {
    return { ip: socketIp || '127.0.0.1', isLocal: true };
  }
  if (isPrivateIp(socketIp) && hasForwarding) {
    // Atrás de um proxy local (ngrok etc.): usa o primeiro IP público informado
    const candidates = [headers['true-client-ip'], headers['x-real-ip']]
      .concat(String(headers['x-forwarded-for'] || '').split(','))
      .map((v) => String(v || '').trim())
      .filter(Boolean);
    const pub = candidates.find((ip) => !isPrivateIp(ip));
    if (pub) return { ip: pub, isLocal: isOwnerHomeIp(pub) };
    return { ip: socketIp || '127.0.0.1', isLocal: true };
  }
  return { ip: socketIp, isLocal: isPrivateIp(socketIp) || isOwnerHomeIp(socketIp) };
}

function loadOrCreateSecret(secretFile) {
  if (process.env.PAPALEGUAS_SESSION_SECRET) return process.env.PAPALEGUAS_SESSION_SECRET;
  try {
    const existing = fs.readFileSync(secretFile, 'utf8').trim();
    if (existing.length >= 32) return existing;
  } catch (e) { /* ainda não existe */ }
  const secret = crypto.randomBytes(32).toString('hex');
  try {
    fs.mkdirSync(path.dirname(secretFile), { recursive: true });
    fs.writeFileSync(secretFile, secret, { mode: 0o600 });
  } catch (e) { /* sem disco: segredo só em memória até reiniciar */ }
  return secret;
}

function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach((part) => {
    const idx = part.indexOf('=');
    if (idx > 0) out[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
  });
  return out;
}

/**
 * @param {{ secretFile?: string, logger?: { warn: Function }, isIpBlocked?: Function }} [opts]
 */
function createRequestGuard(opts = {}) {
  const secretFile = opts.secretFile || path.join(__dirname, '..', '..', 'data', '.guard-secret');
  const secret = opts.secret || loadOrCreateSecret(secretFile);
  const logger = opts.logger || null;

  const blockedLog = new Map();
  function logBlock(kind, ip) {
    if (!logger) return;
    const key = kind + '|' + ip;
    const last = blockedLog.get(key) || 0;
    if (Date.now() - last < 60000) return;
    blockedLog.set(key, Date.now());
    if (blockedLog.size > 5000) blockedLog.clear();
    logger.warn(`bloqueio aplicado: ${kind} (ip=${ip})`);
  }

  function sign(issuedAt) {
    return crypto.createHmac('sha256', secret).update(String(issuedAt)).digest('base64url').slice(0, 32);
  }

  function makeSessionCookieValue(now = Date.now()) {
    const issued = Math.floor(now / 1000);
    return `${issued}.${sign(issued)}`;
  }

  function hasValidSession(req) {
    const value = parseCookies(req.headers && req.headers.cookie)[COOKIE_NAME];
    if (!value) return false;
    const [issued, sig] = value.split('.');
    if (!issued || !sig) return false;
    const age = Date.now() / 1000 - Number(issued);
    if (!(age >= -60 && age <= COOKIE_MAX_AGE_SEC)) return false;
    const expected = sign(issued);
    return sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  }

  // Marca o navegador como "usuário do app" ao abrir qualquer página HTML.
  function maybeIssueSessionCookie(req, res, pathname) {
    if (req.method !== 'GET' || pathname.startsWith('/proxy') || pathname.startsWith('/api/')) return;
    const dest = String(req.headers['sec-fetch-dest'] || '');
    const accept = String(req.headers.accept || '');
    if (dest !== 'document' && dest !== 'iframe' && !accept.includes('text/html')) return;
    if (hasValidSession(req)) return;
    const secure = req.headers['cf-connecting-ip'] || req.headers['x-forwarded-proto'] === 'https';
    res.setHeader('Set-Cookie', `${COOKIE_NAME}=${makeSessionCookieValue()}; Path=/; Max-Age=${COOKIE_MAX_AGE_SEC}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`);
  }

  /**
   * Aplica as regras de sessão, bloqueio admin e anti-scanner.
   * Sem limite de requisições ou conexões simultâneas por dispositivo/IP.
   * Retorna true apenas se a requisição foi BLOQUEADA (403 já enviado).
   * @param {import('http').IncomingMessage} req
   * @param {import('http').ServerResponse} res
   * @param {string} pathname
   */
  function check(req, res, pathname) {
    if (pathname === '/binance_pay_qr.jpg') return false;
    const who = identifyRequester(req);
    if (who.isLocal) return false;

    if (typeof opts.isIpBlocked === 'function' && opts.isIpBlocked(who.ip)) {
      if (!res.headersSent) {
        res.writeHead(403, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Connection': 'close',
          'Cache-Control': 'no-store'
        });
        res.end('403 Forbidden: Acesso bloqueado pelo administrador.');
      }
      try { if (req.socket && !req.socket.destroyed) req.socket.destroy(); } catch (e) {}
      return true;
    }

    maybeIssueSessionCookie(req, res, pathname);

    if (pplRuntime) {
      try {
        const shieldMod = pplRuntime.loadNativeModule('shield_guard');
        const tunerMod = pplRuntime.loadNativeModule('auto_tuner');
        if (tunerMod && typeof tunerMod.active_profile_code === 'function') {
          guardStats.profileCode = Number(tunerMod.active_profile_code()) || 0;
        }
        if (shieldMod && typeof shieldMod.is_scanner_path === 'function' && shieldMod.is_scanner_path(String(pathname || ''))) {
          guardStats.pplBlocked += 1;
          logBlock('ppl-scanner-path', who.ip);
          if (!res.headersSent) {
            res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end('403 Bloqueado pelo escudo anti-scanner Papaléguas (.ppl).');
          }
          return true;
        }
      } catch (e) {}
    }

    return false;
  }

  const guardStats = {
    pplScored: 0,
    pplBlocked: 0,
    lastScore: 0,
    adaptiveThreshold: 0,
    profileCode: 0,
    rateLimitDisabled: true
  };

  return {
    check,
    identifyRequester,
    hasValidSession,
    makeSessionCookieValue,
    getPplShieldStats: () => Object.assign({}, guardStats),
    stop: () => {}
  };
}

module.exports = { createRequestGuard, identifyRequester, isPrivateIp, LIGHT_AUDIO_PATHS, HEAVY_MEDIA_PATHS, COOKIE_NAME };
