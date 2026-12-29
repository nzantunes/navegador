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
  const clean = cleanIpToken(ip).toLowerCase();
  if (!clean || clean === '::' || clean === '0.0.0.0' || clean.startsWith('0.')) return true;
  if (/^fe[89ab][0-9a-f]:/.test(clean)) return true;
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

function isCloudflareProxyIp(ip) {
  const clean = cleanIpToken(ip).toLowerCase();
  if (!clean) return false;
  const botMod = pplRuntime ? pplRuntime.loadNativeModule('bot_tracker') : null;
  if (botMod && typeof botMod.is_cloudflare_infra_ip === 'function') {
    try { return Boolean(botMod.is_cloudflare_infra_ip(clean)); } catch (e) {}
  }
  if (clean.startsWith('2a06:98c0:') || clean.startsWith('2606:4700:') || clean.startsWith('2803:f800:')) return true;
  return /^172\.(6[4-9]|7[0-1])\./.test(clean) || /^104\.(1[6-9]|2\d|3[0-1])\./.test(clean);
}

const FORWARD_HEADERS = ['cf-connecting-ip', 'true-client-ip', 'x-real-ip', 'x-forwarded-for'];

let _ownerIpv6Prefixes64 = null;
let _ownerIpv6PrefixesAt = 0;
let _ownerIpv6PrefixesEnv = '';
let _ownerWhitelistCache = null;
let _ownerWhitelistAt = 0;
let _ownerWhitelistEnv = '';

function expandIpv6Hextets(ip) {
  const clean = cleanIpToken(ip).toLowerCase();
  if (!clean || !clean.includes(':')) return null;
  const parts = clean.split('::');
  if (parts.length > 2) return null;
  const left = parts[0] ? parts[0].split(':').filter(Boolean) : [];
  const right = parts[1] ? parts[1].split(':').filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (missing < 0 || (parts.length === 1 && missing !== 0)) return null;
  const groups = [...left, ...Array(missing).fill('0'), ...right];
  if (groups.length !== 8) return null;
  const out = [];
  for (let i = 0; i < 8; i++) {
    if (!/^[0-9a-f]{1,4}$/.test(groups[i])) return null;
    out.push(parseInt(groups[i], 16).toString(16));
  }
  return out;
}

function extractIpv6Prefix64(ip) {
  const raw = cleanIpToken(ip).toLowerCase().replace(/\/64$/i, '');
  if (!raw || !raw.includes(':')) return '';
  // Aceita notação curta de 4 hextets terminada em ':' (formato legado)
  const normalized = (!raw.includes('::') && raw.endsWith(':') && raw.split(':').filter(Boolean).length === 4)
    ? `${raw}:`
    : raw;
  const hextets = expandIpv6Hextets(normalized);
  if (!hextets) return '';
  return `${hextets[0]}:${hextets[1]}:${hextets[2]}:${hextets[3]}::/64`;
}

function loadLocalOwnerWhitelist() {
  const now = Date.now();
  const envRaw = String(process.env.PAPALEGUAS_OWNER_IPS || '');
  if (_ownerWhitelistCache && _ownerWhitelistEnv === envRaw && (now - _ownerWhitelistAt) < 60000) {
    return _ownerWhitelistCache;
  }
  const out = { ipv4: new Set(), ipv6: new Set(), ipv6Prefixes64: new Set() };
  const addEntry = (raw, isPrefixHint = false) => {
    const clean = cleanIpToken(raw).toLowerCase();
    if (!clean) return;
    if (clean.includes(':')) {
      if (isPrefixHint || clean.endsWith('/64') || (clean.endsWith(':') && !clean.endsWith('::'))) {
        const p64 = extractIpv6Prefix64(clean);
        if (p64) out.ipv6Prefixes64.add(p64);
      } else {
        const hextets = expandIpv6Hextets(clean);
        if (hextets) out.ipv6.add(hextets.join(':'));
      }
      return;
    }
    out.ipv4.add(clean);
  };
  try {
    envRaw.split(',').forEach((entry) => addEntry(entry, false));
    const wf = path.join(__dirname, '..', '..', 'papaleguas', 'data', 'owner_whitelist.json');
    if (fs.existsSync(wf)) {
      const parsed = JSON.parse(fs.readFileSync(wf, 'utf8'));
      if (parsed && Array.isArray(parsed.whitelist)) {
        parsed.whitelist.forEach((v) => addEntry(v, false));
      }
      if (parsed && Array.isArray(parsed.ipv4)) {
        parsed.ipv4.forEach((v) => addEntry(v, false));
      }
      if (parsed && Array.isArray(parsed.ipv6Prefixes64)) {
        parsed.ipv6Prefixes64.forEach((v) => addEntry(v, true));
      }
    }
  } catch (e) {}
  _ownerWhitelistCache = out;
  _ownerWhitelistAt = now;
  _ownerWhitelistEnv = envRaw;
  return out;
}

function getOwnerIpv6Prefixes64() {
  const now = Date.now();
  const envRaw = String(process.env.PAPALEGUAS_OWNER_IPS || '');
  if (_ownerIpv6Prefixes64 && _ownerIpv6PrefixesEnv === envRaw && (now - _ownerIpv6PrefixesAt) < 60000) {
    return _ownerIpv6Prefixes64;
  }
  const localCfg = loadLocalOwnerWhitelist();
  const set = new Set(localCfg.ipv6Prefixes64);
  try {
    const ifaces = os.networkInterfaces();
    for (const list of Object.values(ifaces || {})) {
      if (!Array.isArray(list)) continue;
      for (const info of list) {
        if (!info || info.internal || !info.address) continue;
        if (info.family === 'IPv6' || info.family === 6) {
          const clean = cleanIpToken(info.address).toLowerCase();
          if (/^(?:fe80:|fc|fd|::1$|::$)/.test(clean)) continue;
          const p64 = extractIpv6Prefix64(clean);
          if (p64) set.add(p64);
        }
      }
    }
  } catch (e) {}
  _ownerIpv6Prefixes64 = Array.from(set);
  _ownerIpv6PrefixesAt = now;
  _ownerIpv6PrefixesEnv = envRaw;
  return _ownerIpv6Prefixes64;
}

function isOwnerHomeIp(ip) {
  const clean = cleanIpToken(ip).toLowerCase();
  if (!clean) return false;
  const localCfg = loadLocalOwnerWhitelist();
  if (!clean.includes(':')) {
    return localCfg.ipv4.has(clean);
  }
  const hextets = expandIpv6Hextets(clean);
  if (!hextets) return false;
  if (localCfg.ipv6.has(hextets.join(':'))) return true;
  const p64 = `${hextets[0]}:${hextets[1]}:${hextets[2]}:${hextets[3]}::/64`;
  return getOwnerIpv6Prefixes64().includes(p64);
}

function cleanIpToken(raw) {
  let s = String(raw || '').trim();
  if (s.startsWith('[') && s.includes(']')) s = s.slice(1, s.indexOf(']'));
  const zone = s.indexOf('%');
  if (zone !== -1) s = s.slice(0, zone);
  return s.trim().replace(/^::ffff:/i, '');
}

function safeDecodeUriComponent(str) {
  try {
    return decodeURIComponent(str);
  } catch (e) {
    // Decodifica runs UTF-8 válidas e bytes ASCII %XX mesmo diante de sequências malformadas (ex.: %ZZ, %c0%af)
    return str.replace(/(?:%[0-9a-fA-F]{2})+/g, (seq) => {
      try {
        return decodeURIComponent(seq);
      } catch (err) {
        return seq.replace(/%([0-9a-fA-F]{2})/g, (m, hex) => {
          const code = parseInt(hex, 16);
          return code < 0x80 ? String.fromCharCode(code) : m;
        });
      }
    });
  }
}

function decodePathForGuard(rawPath) {
  let cur = String(rawPath || '').split('?')[0].split('#')[0];
  for (let i = 0; i < 2; i++) {
    const next = safeDecodeUriComponent(cur);
    if (next === cur) break;
    cur = next;
  }
  return cur
    .replace(/\0/g, '')
    .replace(/\\/g, '/')
    .replace(/;[^/]*/g, '')
    .replace(/\/\.(?=\/|$)/g, '')
    .replace(/\/{2,}/g, '/');
}

/**
 * Identifica quem fez a requisição.
 * @returns {{ ip: string, isLocal: boolean }}
 */
function isTrustedProxySocket(socketIp) {
  return !socketIp || isPrivateIp(socketIp) || isCloudflareProxyIp(socketIp);
}

function identifyRequester(req) {
  const headers = (req && req.headers) || {};
  const socketIp = cleanIpToken(req && req.socket && req.socket.remoteAddress);
  const trustedProxy = isTrustedProxySocket(socketIp);
  if (!trustedProxy) {
    // Socket público direto (fora de túnel/Cloudflare): ignora cabeçalhos de proxy para impedir spoofing de IP/Wi-Fi.
    return { ip: socketIp || '127.0.0.1', isLocal: isOwnerHomeIp(socketIp) };
  }
  const cfRaw = headers['cf-connecting-ip'];
  if (cfRaw) {
    const cfPub = String(cfRaw).split(',').map(cleanIpToken).find((ip) => ip && !isPrivateIp(ip));
    if (cfPub) {
      return { ip: cfPub, isLocal: isOwnerHomeIp(cfPub) };
    }
  }

  const hasForwarding = FORWARD_HEADERS.some((h) => headers[h]);
  if (isPrivateIp(socketIp) && !hasForwarding) {
    return { ip: socketIp || '127.0.0.1', isLocal: true };
  }
  if (trustedProxy && hasForwarding) {
    // Atrás de um proxy/túnel confiável (cloudflared/NGINX/Cloudflare): usa o primeiro IP público válido;
    // se os cabeçalhos vierem apenas com IP privado/forjado, nunca concede privilégio local.
    const candidates = [headers['true-client-ip'], headers['x-real-ip']]
      .concat(String(headers['x-forwarded-for'] || '').split(','))
      .map(cleanIpToken)
      .filter(Boolean);
    const pub = candidates.find((ip) => !isPrivateIp(ip));
    if (pub) return { ip: pub, isLocal: isOwnerHomeIp(pub) };
    return { ip: candidates[0] || socketIp || '127.0.0.1', isLocal: false };
  }
  return { ip: socketIp || '127.0.0.1', isLocal: isPrivateIp(socketIp) || isOwnerHomeIp(socketIp) };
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
    const parts = value.split('.');
    if (parts.length !== 2) return false;
    const [issued, sig] = parts;
    if (!/^\d{1,12}$/.test(issued) || !sig) return false;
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
    const socketIp = cleanIpToken(req && req.socket && req.socket.remoteAddress);
    const trustedProxy = isTrustedProxySocket(socketIp);
    const fwdProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
    const secure = Boolean(trustedProxy && (req.headers['cf-connecting-ip'] || fwdProto === 'https'));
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

    const socketIp = cleanIpToken(req && req.socket && req.socket.remoteAddress);
    if (typeof opts.isIpBlocked === 'function' && (opts.isIpBlocked(who.ip) || (socketIp && !isPrivateIp(socketIp) && opts.isIpBlocked(socketIp)))) {
      const blockedIp = opts.isIpBlocked(who.ip) ? who.ip : socketIp;
      if (!res.headersSent) {
        res.writeHead(403, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Connection': 'close',
          'Cache-Control': 'no-store'
        });
        res.end('403 Forbidden: Acesso bloqueado pelo administrador.');
      }
      logBlock('admin-ip', blockedIp);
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
        const rawPath = String(pathname || '');
        const decodedPath = decodePathForGuard(rawPath);
        if (shieldMod && typeof shieldMod.is_scanner_path === 'function' && (shieldMod.is_scanner_path(rawPath) || (decodedPath !== rawPath && shieldMod.is_scanner_path(decodedPath)))) {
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

module.exports = { createRequestGuard, identifyRequester, isPrivateIp, isTrustedProxySocket, isOwnerHomeIp, getOwnerIpv6Prefixes64, extractIpv6Prefix64, decodePathForGuard, cleanIpToken, LIGHT_AUDIO_PATHS, HEAVY_MEDIA_PATHS, COOKIE_NAME };
