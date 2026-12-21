'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let pplRuntime = null;
try { pplRuntime = require('../papaleguas-lang/runtime'); } catch (e) {}

function getBotTrackerPpl() {
  try { return pplRuntime ? pplRuntime.loadNativeModule('bot_tracker') : null; } catch (e) { return null; }
}

function getUrlFilterPpl() {
  try { return pplRuntime ? pplRuntime.loadNativeModule('url_filter') : null; } catch (e) { return null; }
}

const DATA_DIR = path.join(__dirname, '..', 'papaleguas', 'data');
const DB_PATH = path.join(DATA_DIR, 'downloads.sqlite');
const FALLBACK_JSON_PATH = path.join(DATA_DIR, 'app_downloads.json');
const GUARD_SECRET_PATH = path.join(__dirname, '..', 'data', '.guard-secret');
const ACTIVE_WINDOW_MS = 2 * 60 * 1000; // 2 minutos para considerar ativo/online
const DOWNLOAD_BURST_WINDOW_MS = 60 * 1000; // janela de 60s para detectar scanner multi-OS

let db = null;
let dbEngine = 'JSON';
let cachedInstallSecret = '';
const recentDownloadAttemptsByIp = new Map();

function getInstallConfirmSecret() {
  if (cachedInstallSecret) return cachedInstallSecret;
  try {
    if (fs.existsSync(GUARD_SECRET_PATH)) {
      const raw = fs.readFileSync(GUARD_SECRET_PATH, 'utf8').trim();
      if (raw.length >= 16) {
        cachedInstallSecret = raw;
        return cachedInstallSecret;
      }
    }
  } catch (e) {}
  cachedInstallSecret = crypto.randomBytes(32).toString('hex');
  return cachedInstallSecret;
}

function createInstallConfirmToken(installId, os = '') {
  const cleanId = sanitizeInstallId(installId);
  if (!cleanId) return '';
  const cleanOs = normalizeOs(os, '');
  return crypto
    .createHmac('sha256', getInstallConfirmSecret())
    .update(`install-confirm:${cleanId}:${cleanOs}`)
    .digest('hex')
    .slice(0, 24);
}

function verifyInstallConfirmToken(installId, os = '', token = '') {
  const cleanId = sanitizeInstallId(installId);
  const rawToken = String(token || '').trim().toLowerCase();
  if (!cleanId || !/^[a-f0-9]{24}$/.test(rawToken)) return false;
  const expected = createInstallConfirmToken(cleanId, os);
  if (!expected || expected.length !== rawToken.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(expected, 'utf8'), Buffer.from(rawToken, 'utf8'));
  } catch (e) {
    return false;
  }
}

function normalizeIp(ip) {
  return String(ip || '').trim().replace(/^::ffff:/i, '').toLowerCase();
}

function getIpv6Prefix64(ip) {
  const clean = normalizeIp(ip);
  if (!clean || !clean.includes(':') || clean.includes('.')) return '';
  const halves = clean.split('::');
  if (halves.length > 2) return '';
  const left = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const right = halves[1] ? halves[1].split(':').filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (missing < 0) return '';
  const full = halves.length === 2
    ? [...left, ...Array(missing).fill('0'), ...right]
    : left;
  if (full.length !== 8) return '';
  return full.slice(0, 4).map((g) => g.padStart(4, '0')).join(':');
}

function isReducedMobileUa(ua) {
  return /android\s+10;\s*k\b/i.test(String(ua || ''));
}

function isSameDeviceUa(uaA, uaB) {
  const a = String(uaA || '').trim().toLowerCase();
  const b = String(uaB || '').trim().toLowerCase();
  if (!a || !b) return false;
  if (a === b) return true;
  // renderer.js trunca UA em 100/140 chars e backend em 240 chars
  const cmpLen = Math.min(a.length, b.length, 90);
  return cmpLen >= 24 && a.slice(0, cmpLen) === b.slice(0, cmpLen);
}

function pickRicherUa(existingUa, incomingUa) {
  const a = String(existingUa || '').trim();
  const b = String(incomingUa || '').trim();
  if (!a) return b;
  if (!b) return a;
  const aReduced = isReducedMobileUa(a);
  const bReduced = isReducedMobileUa(b);
  if (aReduced && !bReduced) return b;
  if (!aReduced && bReduced) return a;
  return b.length > a.length ? b : a;
}

function isLocalPrivateIp(ip) {
  const clean = normalizeIp(ip);
  if (!clean) return false;
  if (clean === '127.0.0.1' || clean === '::1' || clean === 'localhost') return true;
  if (clean.startsWith('192.168.') || clean.startsWith('10.') || /^172\.(1[6-9]|2\d|3[0-1])\./.test(clean)) return true;
  if (clean.startsWith('fe80:') || clean.startsWith('fc') || clean.startsWith('fd')) return true;
  return false;
}

function isLikelyBotUserAgent(userAgent = '', { allowCliInstaller = false } = {}) {
  const raw = String(userAgent || '').trim();
  if (!raw || raw.length < 12) {
    if (allowCliInstaller && /^(?:curl|wget|powershell)/i.test(raw)) {
      return { isBot: false, reason: '' };
    }
    return { isBot: true, reason: 'empty_or_short_ua' };
  }
  const lower = raw.toLowerCase();

  // Assinaturas explícitas de robôs, crawlers, scanners de segurança e scripts automatizados
  if (/(?:\bbot\b|bot\/|crawler|spider|palo alto|cortex-xpanse|xpanse|censys|shodan|zgrab|fasthttp|scrapy|headlesschrome|phantomjs|slimerjs|python-requests|python-urllib|go-http-client|axios\/|java\/|libwww|ahrefs|semrush|seranking|dotbot|bingbot|googlebot|adsbot|yandex|baiduspider|mj12bot|petalbot|bytespider|gptbot|claudebot|anthropic|perplexity|sitewatch|bidswitch|facebookexternalhit|whatsapp|telegrambot|slackbot|discordbot|http:\/\/|https:\/\/)/i.test(raw)) {
    return { isBot: true, reason: 'known_bot_or_scanner_ua' };
  }

  if (!allowCliInstaller && /(?:^|\s)(?:curl\/|wget\/|windows powershell|powershell\/|libcurl|okhttp\/|node-fetch|undici)/i.test(lower)) {
    return { isBot: true, reason: 'cli_client_ua' };
  }

  // Assinatura clássica congelada do DevTools/Puppeteer (iPhone iOS 13.2.3 de 2019 usada em massa por bots da Tencent Cloud)
  if (/iphone os 13_2_3\b/i.test(raw) && /version\/13\.0\.3\s+mobile\/15e148\s+safari\/604\.1/i.test(raw)) {
    return { isBot: true, reason: 'spoofed_ios13_crawler_ua' };
  }

  // Integra detector PPL de bot-commander se disponível (evita divergência entre módulos)
  try {
    const botCommander = require('./bot-commander');
    if (botCommander && typeof botCommander.detectBot === 'function') {
      const det = botCommander.detectBot({ headers: { 'user-agent': raw } });
      if (det && det.isBot) {
        return { isBot: true, reason: `bot_commander_${det.category || 'bot'}` };
      }
    }
  } catch (e) {}

  return { isBot: false, reason: '' };
}

function isLikelyBotDownloadRequest({ userAgent = '', ip = '', headers = {}, os = '', installId = '' } = {}) {
  const uaCheck = isLikelyBotUserAgent(userAgent, { allowCliInstaller: false });
  if (uaCheck.isBot) {
    return { isBot: true, blockDownload: true, reason: uaCheck.reason };
  }

  const cleanIp = String(ip || '').trim().replace(/^::ffff:/, '');
  if (!cleanIp || isLocalPrivateIp(cleanIp)) {
    return { isBot: false, blockDownload: false, reason: '' };
  }

  const targetOs = normalizeOs(os, userAgent);
  const now = Date.now();

  // Detecta varredura multi-OS em rajada pelo mesmo IP externo (ex.: baixar ios+android+windows+linux em segundos)
  let bucket = recentDownloadAttemptsByIp.get(cleanIp);
  if (!bucket || (now - bucket.firstTs) > DOWNLOAD_BURST_WINDOW_MS) {
    bucket = { firstTs: now, osSet: new Set(), count: 0 };
  }
  bucket.osSet.add(targetOs);
  bucket.count += 1;
  recentDownloadAttemptsByIp.set(cleanIp, bucket);
  if (recentDownloadAttemptsByIp.size > 500) {
    for (const [k, v] of recentDownloadAttemptsByIp.entries()) {
      if ((now - v.firstTs) > DOWNLOAD_BURST_WINDOW_MS) recentDownloadAttemptsByIp.delete(k);
    }
  }
  if (bucket.osSet.size >= 3 || (bucket.osSet.size >= 2 && (now - bucket.firstTs) < 10000)) {
    return { isBot: true, blockDownload: true, reason: 'multi_os_burst_scanner' };
  }

  const h = headers || {};
  const referer = String(h.referer || h.referrer || '').toLowerCase();
  const host = String(h['x-forwarded-host'] || h.host || '').split(',')[0].trim().toLowerCase();
  const secFetchSite = String(h['sec-fetch-site'] || '').toLowerCase().trim();
  const secFetchMode = String(h['sec-fetch-mode'] || '').toLowerCase().trim();
  const accept = String(h.accept || '').toLowerCase();

  const hasSameOriginContext = Boolean(
    secFetchSite === 'same-origin' ||
    (referer && ((host && referer.includes(host)) || referer.includes('papaleguas.app')))
  );
  const hasValidInstallId = Boolean(sanitizeInstallId(installId));

  // Hit frio direto em /api/download-app sem contexto do site nem install_id
  if (!hasSameOriginContext && !hasValidInstallId) {
    const uaOs = normalizeOs('', userAgent);
    const isCrossPlatformColdHit = Boolean(
      (uaOs === 'ios' && (targetOs === 'windows' || targetOs === 'linux' || targetOs === 'android')) ||
      (uaOs === 'android' && (targetOs === 'ios' || targetOs === 'windows' || targetOs === 'linux')) ||
      (uaOs === 'windows' && targetOs === 'ios') ||
      (uaOs === 'macos' && (targetOs === 'windows' || targetOs === 'linux' || targetOs === 'android' || targetOs === 'ios')) ||
      (uaOs === 'linux' && (targetOs === 'ios' || targetOs === 'android'))
    );
    if (isCrossPlatformColdHit) {
      return { isBot: true, blockDownload: true, reason: 'cold_os_mismatch_crawler' };
    }
    if (secFetchMode !== 'navigate' && !accept.includes('text/html')) {
      return { isBot: true, blockDownload: false, reason: 'cold_non_browser_fetch' };
    }
  }

  return { isBot: false, blockDownload: false, reason: '' };
}

function generateInstallId() {
  return 'ppl_' + crypto.randomBytes(6).toString('hex');
}

function sanitizeInstallId(raw) {
  const s = String(raw || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
  if (!s) return '';
  const botMod = getBotTrackerPpl();
  if (botMod && typeof botMod.is_valid_install_id === 'function') {
    try { return botMod.is_valid_install_id(s) ? s : ''; } catch (e) {}
  }
  return s.length >= 6 ? s : '';
}

function normalizeOs(rawOs, userAgent = '') {
  const s = String(rawOs || '').toLowerCase().trim();
  if (s === 'windows' || s === 'win' || s === 'win32' || s === 'win64') return 'windows';
  if (s === 'android') return 'android';
  if (s === 'ios' || s === 'iphone' || s === 'ipad') return 'ios';
  if (s === 'linux' || s === 'ubuntu' || s === 'debian') return 'linux';
  if (s === 'macos' || s === 'mac' || s === 'darwin' || s === 'osx') return 'macos';

  const ua = String(userAgent || '').toLowerCase();
  if (ua) {
    const ufMod = getUrlFilterPpl();
    if (ufMod && typeof ufMod.detect_os === 'function') {
      try {
        const detected = String(ufMod.detect_os(ua, '') || '').toLowerCase();
        if (detected && (detected !== 'windows' || ua.includes('windows'))) {
          return detected;
        }
      } catch (e) {}
    }
  }
  if (ua.includes('android')) return 'android';
  if (ua.includes('iphone') || ua.includes('ipad') || ua.includes('ipod')) return 'ios';
  if (ua.includes('windows')) return 'windows';
  if (ua.includes('mac os x') || ua.includes('macintosh')) return 'macos';
  if (ua.includes('linux')) return 'linux';
  return 'other';
}

function computeStatus(row, nowMs = Date.now()) {
  if (!row) return 'downloaded';
  const lastSeenMs = row.last_seen_at ? Date.parse(row.last_seen_at) : NaN;
  const hasLastSeen = Number.isFinite(lastSeenMs);
  const ageMs = hasLastSeen ? Math.max(0, Math.floor(nowMs - lastSeenMs)) : ACTIVE_WINDOW_MS + 1;
  const botMod = getBotTrackerPpl();
  if (botMod && typeof botMod.compute_install_status === 'function') {
    try {
      const code = Number(botMod.compute_install_status(Boolean(row.installed_at), hasLastSeen, ageMs, ACTIVE_WINDOW_MS));
      if (code === 2) return 'active';
      if (code === 1) return 'installed';
      return 'downloaded';
    } catch (e) {}
  }
  if (hasLastSeen && ageMs <= ACTIVE_WINDOW_MS) {
    return 'active';
  }
  if (row.installed_at || row.last_seen_at) {
    return 'installed';
  }
  return 'downloaded';
}

function ensureColumns(conn) {
  try {
    const cols = conn.prepare('PRAGMA table_info(app_downloads)').all();
    const existing = new Set(cols.map((c) => c.name));
    if (!existing.has('install_id')) {
      conn.exec("ALTER TABLE app_downloads ADD COLUMN install_id TEXT NOT NULL DEFAULT '';");
    }
    if (!existing.has('installed_at')) {
      conn.exec('ALTER TABLE app_downloads ADD COLUMN installed_at TEXT DEFAULT NULL;');
    }
    if (!existing.has('last_seen_at')) {
      conn.exec('ALTER TABLE app_downloads ADD COLUMN last_seen_at TEXT DEFAULT NULL;');
    }
    if (!existing.has('opens_count')) {
      conn.exec('ALTER TABLE app_downloads ADD COLUMN opens_count INTEGER NOT NULL DEFAULT 0;');
    }
    conn.exec('CREATE INDEX IF NOT EXISTS idx_app_downloads_install_id ON app_downloads(install_id);');
    conn.exec('CREATE INDEX IF NOT EXISTS idx_app_downloads_last_seen ON app_downloads(last_seen_at DESC);');
  } catch (e) {}
}

function areSameDeviceRows(existingRow, candidate, { incomingIsDownload = false } = {}) {
  if (!existingRow || !candidate) return false;
  const exId = sanitizeInstallId(existingRow.install_id || existingRow.installId || '');
  const inId = sanitizeInstallId(candidate.install_id || candidate.installId || '');
  if (exId && inId && exId === inId) return true;

  const exOs = normalizeOs(existingRow.os, existingRow.user_agent || existingRow.userAgent || '');
  const inOs = normalizeOs(candidate.os, candidate.user_agent || candidate.userAgent || '');
  if (!exOs || exOs !== inOs) return false;

  const exIp = normalizeIp(existingRow.ip);
  const inIp = normalizeIp(candidate.ip);
  if (!exIp || !inIp) return false;

  const exUa = String(existingRow.user_agent || existingRow.userAgent || '');
  const inUa = String(candidate.user_agent || candidate.userAgent || '');
  const sameUa = isSameDeviceUa(exUa, inUa);

  // 1) Mesmo IP exato + mesmo OS + mesmo UA (cobre reinstalação, limpeza de storage e múltiplos cliques)
  if (exIp === inIp && sameUa) return true;

  // 2) Mesmo IPv6 público completo + mesmo OS (um IPv6 /128 público é único por dispositivo;
  //    conecta download no Chrome com UA reduzido "Android 10; K" ao WebView do APK instalado)
  const inPrefix64 = getIpv6Prefix64(inIp);
  if (inPrefix64 && !isLocalPrivateIp(inIp) && exIp === inIp) return true;

  // 3) Mesmo prefixo IPv6 /64 público + mesmo OS + mesmo UA (rotação SLAAC de privacidade no mesmo aparelho)
  if (inPrefix64 && !isLocalPrivateIp(inIp) && sameUa) {
    const exPrefix64 = getIpv6Prefix64(exIp);
    if (exPrefix64 && exPrefix64 === inPrefix64) return true;
  }

  // 4) Mesmo IPv4/LAN + mesmo OS quando vincula download não confirmado ou UA reduzido do Chrome Mobile
  if (exIp === inIp) {
    const exInstalled = Boolean(existingRow.installed_at || existingRow.last_seen_at);
    const inInstalled = !incomingIsDownload && Boolean(candidate.installed_at || candidate.last_seen_at || candidate.installed);
    const anyReducedUa = isReducedMobileUa(exUa) || isReducedMobileUa(inUa) || !exUa || !inUa;
    if (incomingIsDownload && (!exInstalled || anyReducedUa)) return true;
    if (!exInstalled && inInstalled) return true;
    if (anyReducedUa && (incomingIsDownload || !exInstalled)) return true;
  }

  return false;
}

function findMatchingDeviceRowSqlite(conn, { installId = '', os = '', ip = '', userAgent = '', installed = false, incomingIsDownload = false } = {}) {
  const cleanInstallId = sanitizeInstallId(installId);
  if (cleanInstallId) {
    const byId = conn.prepare(
      'SELECT * FROM app_downloads WHERE install_id = ? ORDER BY (installed_at IS NOT NULL OR last_seen_at IS NOT NULL) DESC, COALESCE(last_seen_at, created_at) DESC, id DESC LIMIT 1'
    ).get(cleanInstallId);
    if (byId) return byId;
  }
  const cleanOs = normalizeOs(os, userAgent);
  const cleanIp = normalizeIp(ip);
  if (!cleanIp || !cleanOs) return null;

  const candidates = conn.prepare(
    'SELECT * FROM app_downloads WHERE os = ? ORDER BY (installed_at IS NOT NULL OR last_seen_at IS NOT NULL) DESC, COALESCE(last_seen_at, created_at) DESC, id DESC LIMIT 200'
  ).all(cleanOs);

  const probe = { install_id: cleanInstallId, os: cleanOs, ip: cleanIp, user_agent: userAgent, installed };
  for (const row of candidates) {
    if (areSameDeviceRows(row, probe, { incomingIsDownload })) {
      return row;
    }
  }
  return null;
}

function findMatchingDeviceRowList(list, { installId = '', os = '', ip = '', userAgent = '', installed = false, incomingIsDownload = false } = {}) {
  const cleanInstallId = sanitizeInstallId(installId);
  if (cleanInstallId) {
    const matchesById = list.filter((item) => item && item.install_id === cleanInstallId);
    if (matchesById.length > 0) {
      matchesById.sort((a, b) => Number(Boolean(b.installed_at || b.last_seen_at)) - Number(Boolean(a.installed_at || a.last_seen_at)) || Number(b.id || 0) - Number(a.id || 0));
      return matchesById[0];
    }
  }
  const cleanOs = normalizeOs(os, userAgent);
  const cleanIp = normalizeIp(ip);
  if (!cleanIp || !cleanOs) return null;

  const probe = { install_id: cleanInstallId, os: cleanOs, ip: cleanIp, user_agent: userAgent, installed };
  const sorted = list
    .filter((item) => item && normalizeOs(item.os, item.user_agent || '') === cleanOs)
    .sort((a, b) => Number(Boolean(b.installed_at || b.last_seen_at)) - Number(Boolean(a.installed_at || a.last_seen_at)) || String(b.last_seen_at || b.created_at || '').localeCompare(String(a.last_seen_at || a.created_at || '')));
  for (const row of sorted) {
    if (areSameDeviceRows(row, probe, { incomingIsDownload })) {
      return row;
    }
  }
  return null;
}

function mergeTwoRows(keeper, dup) {
  const keeperInstalled = Boolean(keeper.installed_at || keeper.last_seen_at);
  const dupInstalled = Boolean(dup.installed_at || dup.last_seen_at);
  const createdAt = (!keeper.created_at || (dup.created_at && dup.created_at < keeper.created_at))
    ? (dup.created_at || keeper.created_at)
    : keeper.created_at;

  let installedAt = keeper.installed_at || null;
  if (dup.installed_at && (!installedAt || dup.installed_at < installedAt)) {
    installedAt = dup.installed_at;
  }

  let lastSeenAt = keeper.last_seen_at || null;
  if (dup.last_seen_at && (!lastSeenAt || dup.last_seen_at > lastSeenAt)) {
    lastSeenAt = dup.last_seen_at;
  }

  const opensCount = Number(keeper.opens_count || 0) + Number(dup.opens_count || 0);
  // Prefere o install_id mais recente entre registros instalados (ou o mais recente no geral)
  let installId = keeper.install_id || '';
  if (dup.install_id) {
    if (dupInstalled && (!keeperInstalled || String(dup.last_seen_at || dup.created_at || '') >= String(keeper.last_seen_at || keeper.created_at || ''))) {
      installId = dup.install_id;
    } else if (!keeperInstalled && String(dup.created_at || '') >= String(keeper.created_at || '')) {
      installId = dup.install_id;
    }
  }

  let source = keeper.source || 'download_app';
  if (dupInstalled && !keeperInstalled && dup.source) {
    source = dup.source;
  } else if ((installedAt || lastSeenAt) && source === 'download_app' && dup.source && dup.source !== 'download_app') {
    source = dup.source;
  }

  const ip = (String(dup.last_seen_at || dup.created_at || '') >= String(keeper.last_seen_at || keeper.created_at || '') && dup.ip)
    ? dup.ip
    : (keeper.ip || dup.ip || '');
  const userAgent = pickRicherUa(keeper.user_agent, dup.user_agent);

  return {
    ...keeper,
    install_id: installId,
    source,
    ip,
    user_agent: userAgent,
    created_at: createdAt,
    installed_at: installedAt,
    last_seen_at: lastSeenAt,
    opens_count: (installedAt || lastSeenAt) ? Math.max(1, opensCount) : opensCount
  };
}

function deduplicateExistingRows(connOverride = null) {
  const conn = connOverride || initDb();
  if (conn) {
    try {
      const rows = conn.prepare('SELECT * FROM app_downloads ORDER BY created_at ASC, id ASC').all();
      if (!rows || rows.length <= 1) return { ok: true, merged: 0, remaining: rows ? rows.length : 0 };

      const groups = [];
      for (const row of rows) {
        const isDownloadOnly = !row.installed_at && !row.last_seen_at;
        let matchedGroup = null;
        for (const g of groups) {
          if (areSameDeviceRows(g.merged, row, { incomingIsDownload: isDownloadOnly })) {
            matchedGroup = g;
            break;
          }
        }
        if (matchedGroup) {
          matchedGroup.merged = mergeTwoRows(matchedGroup.merged, row);
          matchedGroup.dupIds.push(row.id);
        } else {
          groups.push({ keeperId: row.id, merged: { ...row }, dupIds: [] });
        }
      }

      let mergedCount = 0;
      const updateStmt = conn.prepare(`
        UPDATE app_downloads
        SET install_id = ?, source = ?, ip = ?, user_agent = ?, created_at = ?, installed_at = ?, last_seen_at = ?, opens_count = ?
        WHERE id = ?
      `);
      for (const g of groups) {
        if (g.dupIds.length === 0) continue;
        const m = g.merged;
        updateStmt.run(
          m.install_id || '',
          m.source || 'download_app',
          m.ip || '',
          m.user_agent || '',
          m.created_at,
          m.installed_at || null,
          m.last_seen_at || null,
          Number(m.opens_count || 0),
          g.keeperId
        );
        const placeholders = g.dupIds.map(() => '?').join(',');
        conn.prepare(`DELETE FROM app_downloads WHERE id IN (${placeholders})`).run(...g.dupIds);
        mergedCount += g.dupIds.length;
      }
      return { ok: true, merged: mergedCount, remaining: groups.length, dbEngine };
    } catch (e) {
      return { ok: false, merged: 0, error: e.message };
    }
  }

  const list = readFallbackList();
  if (list.length <= 1) return { ok: true, merged: 0, remaining: list.length, dbEngine };
  const sorted = list.slice().sort((a, b) => String((a && a.created_at) || '').localeCompare(String((b && b.created_at) || '')));
  const groups = [];
  let mergedCount = 0;
  for (const row of sorted) {
    if (!row) continue;
    const isDownloadOnly = !row.installed_at && !row.last_seen_at;
    let matched = null;
    for (const g of groups) {
      if (areSameDeviceRows(g, row, { incomingIsDownload: isDownloadOnly })) {
        matched = g;
        break;
      }
    }
    if (matched) {
      Object.assign(matched, mergeTwoRows(matched, row));
      mergedCount += 1;
    } else {
      groups.push({ ...row });
    }
  }
  if (mergedCount > 0) writeFallbackList(groups);
  return { ok: true, merged: mergedCount, remaining: groups.length, dbEngine };
}

function initDb() {
  if (db) return db;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(DB_PATH);
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = NORMAL;');
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec(`
      CREATE TABLE IF NOT EXISTS app_downloads (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        install_id TEXT NOT NULL DEFAULT '',
        os TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'download_app',
        ip TEXT NOT NULL DEFAULT '',
        user_agent TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        installed_at TEXT DEFAULT NULL,
        last_seen_at TEXT DEFAULT NULL,
        opens_count INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_app_downloads_os ON app_downloads(os);
      CREATE INDEX IF NOT EXISTS idx_app_downloads_created ON app_downloads(created_at DESC);
    `);
    ensureColumns(db);
    dbEngine = 'SQLite (node:sqlite)';
    try { deduplicateExistingRows(db); } catch (e) {}
    return db;
  } catch (err) {
    db = null;
    dbEngine = 'JSON-Fallback';
    return null;
  }
}

function readFallbackList() {
  try {
    if (fs.existsSync(FALLBACK_JSON_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(FALLBACK_JSON_PATH, 'utf8'));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (e) {}
  return [];
}

function writeFallbackList(list) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(FALLBACK_JSON_PATH, JSON.stringify(list.slice(-2000), null, 2), 'utf8');
  } catch (e) {}
}

function recordDownload({ os, source = 'download_app', ip = '', userAgent = '', installId = '', installed = false } = {}) {
  const cleanOs = normalizeOs(os, userAgent);
  const cleanSource = String(source || 'download_app').slice(0, 48);
  const cleanIp = process.env.PAPALEGUAS_STORE_IP_HISTORY === '1'
    ? String(ip || '').replace(/^::ffff:/, '').slice(0, 64)
    : '';
  const cleanUa = String(userAgent || '').slice(0, 240);
  const explicitInstallId = sanitizeInstallId(installId);
  const cleanInstallId = explicitInstallId || generateInstallId();
  const createdAt = new Date().toISOString();
  const installedAt = installed ? createdAt : null;
  const lastSeenAt = installed ? createdAt : null;
  const opensCount = installed ? 1 : 0;

  const conn = initDb();
  if (conn) {
    try {
      const existing = findMatchingDeviceRowSqlite(conn, {
        installId: explicitInstallId,
        os: cleanOs,
        ip: cleanIp,
        userAgent: cleanUa,
        installed,
        incomingIsDownload: !installed
      });
      if (existing) {
        const nextUa = pickRicherUa(existing.user_agent, cleanUa);
        const nextIp = cleanIp || existing.ip || '';
        const nextInstalledAt = existing.installed_at || (installed ? createdAt : null);
        const nextLastSeenAt = installed ? createdAt : (existing.last_seen_at || null);
        const nextOpens = installed
          ? Math.max(1, Number(existing.opens_count || 0) + (existing.installed_at ? 0 : 1))
          : Number(existing.opens_count || 0);
        const nextInstallId = existing.install_id || cleanInstallId;
        const nextSource = (installed && existing.source === 'download_app') ? cleanSource : (existing.source || cleanSource);

        conn.prepare(`
          UPDATE app_downloads
          SET install_id = ?,
              source = ?,
              ip = ?,
              user_agent = ?,
              installed_at = ?,
              last_seen_at = ?,
              opens_count = ?
          WHERE id = ?
        `).run(nextInstallId, nextSource, nextIp, nextUa, nextInstalledAt, nextLastSeenAt, nextOpens, existing.id);

        const updatedRow = {
          ...existing,
          install_id: nextInstallId,
          source: nextSource,
          ip: nextIp,
          user_agent: nextUa,
          installed_at: nextInstalledAt,
          last_seen_at: nextLastSeenAt,
          opens_count: nextOpens
        };
        return {
          ok: true,
          deduplicated: true,
          id: existing.id,
          install_id: nextInstallId,
          os: existing.os,
          source: nextSource,
          ip: nextIp,
          created_at: existing.created_at,
          installed_at: nextInstalledAt,
          last_seen_at: nextLastSeenAt,
          opens_count: nextOpens,
          status: computeStatus(updatedRow),
          dbEngine
        };
      }

      const stmt = conn.prepare(
        'INSERT INTO app_downloads (install_id, os, source, ip, user_agent, created_at, installed_at, last_seen_at, opens_count) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      );
      const info = stmt.run(cleanInstallId, cleanOs, cleanSource, cleanIp, cleanUa, createdAt, installedAt, lastSeenAt, opensCount);
      return {
        ok: true,
        id: Number(info.lastInsertRowid || 0),
        install_id: cleanInstallId,
        os: cleanOs,
        source: cleanSource,
        ip: cleanIp,
        created_at: createdAt,
        installed_at: installedAt,
        last_seen_at: lastSeenAt,
        opens_count: opensCount,
        status: installed ? 'active' : 'downloaded',
        dbEngine
      };
    } catch (e) {}
  }

  const list = readFallbackList();
  const existing = findMatchingDeviceRowList(list, {
    installId: explicitInstallId,
    os: cleanOs,
    ip: cleanIp,
    userAgent: cleanUa,
    installed,
    incomingIsDownload: !installed
  });
  if (existing) {
    existing.user_agent = pickRicherUa(existing.user_agent, cleanUa);
    if (cleanIp) existing.ip = cleanIp;
    if (!existing.install_id) existing.install_id = cleanInstallId;
    if (installed) {
      if (!existing.installed_at) {
        existing.installed_at = createdAt;
        existing.opens_count = Math.max(1, Number(existing.opens_count || 0) + 1);
      }
      existing.last_seen_at = createdAt;
      if (existing.source === 'download_app') existing.source = cleanSource;
    }
    writeFallbackList(list);
    return { ok: true, deduplicated: true, ...existing, status: computeStatus(existing), dbEngine };
  }

  const entry = {
    id: list.length + 1,
    install_id: cleanInstallId,
    os: cleanOs,
    source: cleanSource,
    ip: cleanIp,
    user_agent: cleanUa,
    created_at: createdAt,
    installed_at: installedAt,
    last_seen_at: lastSeenAt,
    opens_count: opensCount
  };
  list.push(entry);
  writeFallbackList(list);
  return { ok: true, ...entry, status: installed ? 'active' : 'downloaded', dbEngine };
}

function markInstalled({ installId = '', os = '', ip = '', userAgent = '', source = 'app_installed' } = {}) {
  const explicitInstallId = sanitizeInstallId(installId);
  const cleanInstallId = explicitInstallId || generateInstallId();
  const cleanOs = normalizeOs(os, userAgent);
  const cleanIp = process.env.PAPALEGUAS_STORE_IP_HISTORY === '1'
    ? String(ip || '').replace(/^::ffff:/, '').slice(0, 64)
    : '';
  const cleanUa = String(userAgent || '').slice(0, 240);
  const cleanSource = String(source || 'app_installed').slice(0, 48);
  const now = new Date().toISOString();

  const conn = initDb();
  if (conn) {
    try {
      const existing = findMatchingDeviceRowSqlite(conn, {
        installId: explicitInstallId,
        os: cleanOs,
        ip: cleanIp,
        userAgent: cleanUa,
        installed: true,
        incomingIsDownload: false
      });
      if (existing) {
        const nextOpens = Math.max(1, Number(existing.opens_count || 0) + (existing.installed_at ? 0 : 1));
        const nextInstallId = explicitInstallId || existing.install_id || cleanInstallId;
        const nextIp = cleanIp || existing.ip || '';
        const nextUa = pickRicherUa(existing.user_agent, cleanUa);
        const nextSource = existing.source === 'download_app' ? cleanSource : (existing.source || cleanSource);
        conn.prepare(`
          UPDATE app_downloads
          SET install_id = ?,
              source = ?,
              installed_at = COALESCE(installed_at, ?),
              last_seen_at = ?,
              opens_count = ?,
              ip = ?,
              user_agent = ?
          WHERE id = ?
        `).run(nextInstallId, nextSource, now, now, nextOpens, nextIp, nextUa, existing.id);
        return {
          ok: true,
          matched: true,
          id: existing.id,
          install_id: nextInstallId,
          os: existing.os,
          installed_at: existing.installed_at || now,
          last_seen_at: now,
          opens_count: nextOpens,
          status: 'active',
          dbEngine
        };
      }
      return recordDownload({
        os: cleanOs,
        source: cleanSource,
        ip: cleanIp,
        userAgent: cleanUa,
        installId: cleanInstallId,
        installed: true
      });
    } catch (e) {}
  }

  const list = readFallbackList();
  const existing = findMatchingDeviceRowList(list, {
    installId: explicitInstallId,
    os: cleanOs,
    ip: cleanIp,
    userAgent: cleanUa,
    installed: true,
    incomingIsDownload: false
  });
  if (existing) {
    if (explicitInstallId) existing.install_id = explicitInstallId;
    if (!existing.installed_at) {
      existing.installed_at = now;
      existing.opens_count = Math.max(1, Number(existing.opens_count || 0) + 1);
    }
    if (existing.source === 'download_app') existing.source = cleanSource;
    existing.last_seen_at = now;
    if (cleanIp) existing.ip = cleanIp;
    existing.user_agent = pickRicherUa(existing.user_agent, cleanUa);
    writeFallbackList(list);
    return { ok: true, matched: true, ...existing, status: 'active', dbEngine };
  }
  return recordDownload({
    os: cleanOs,
    source: cleanSource,
    ip: cleanIp,
    userAgent: cleanUa,
    installId: cleanInstallId,
    installed: true
  });
}

function recordHeartbeat({ installId = '', os = '', ip = '', userAgent = '', isOpen = false } = {}) {
  const cleanInstallId = sanitizeInstallId(installId);
  if (!cleanInstallId) {
    return { ok: false, error: 'install_id inválido ou ausente' };
  }
  const cleanOs = normalizeOs(os, userAgent);
  const cleanIp = process.env.PAPALEGUAS_STORE_IP_HISTORY === '1'
    ? String(ip || '').replace(/^::ffff:/, '').slice(0, 64)
    : '';
  const cleanUa = String(userAgent || '').slice(0, 240);
  const now = new Date().toISOString();

  const conn = initDb();
  if (conn) {
    try {
      const existing = findMatchingDeviceRowSqlite(conn, {
        installId: cleanInstallId,
        os: cleanOs,
        ip: cleanIp,
        userAgent: cleanUa,
        installed: true,
        incomingIsDownload: false
      });
      if (existing) {
        const nextOpens = Math.max(1, Number(existing.opens_count || 0) + ((isOpen || !existing.installed_at) ? 1 : 0));
        const nextIp = cleanIp || existing.ip || '';
        const nextUa = pickRicherUa(existing.user_agent, cleanUa);
        const nextSource = existing.source === 'download_app' ? 'app_active' : (existing.source || 'app_active');
        conn.prepare(`
          UPDATE app_downloads
          SET install_id = ?,
              source = ?,
              installed_at = COALESCE(installed_at, ?),
              last_seen_at = ?,
              opens_count = ?,
              ip = ?,
              user_agent = ?
          WHERE id = ?
        `).run(cleanInstallId, nextSource, now, now, nextOpens, nextIp, nextUa, existing.id);
        return {
          ok: true,
          matched: true,
          id: existing.id,
          install_id: cleanInstallId,
          os: existing.os,
          installed_at: existing.installed_at || now,
          last_seen_at: now,
          opens_count: nextOpens,
          status: 'active',
          dbEngine
        };
      }
      return recordDownload({
        os: cleanOs,
        source: 'app_active',
        ip: cleanIp,
        userAgent: cleanUa,
        installId: cleanInstallId,
        installed: true
      });
    } catch (e) {}
  }

  const list = readFallbackList();
  const existing = findMatchingDeviceRowList(list, {
    installId: cleanInstallId,
    os: cleanOs,
    ip: cleanIp,
    userAgent: cleanUa,
    installed: true,
    incomingIsDownload: false
  });
  if (existing) {
    existing.install_id = cleanInstallId;
    if (!existing.installed_at) {
      existing.installed_at = now;
      existing.opens_count = Math.max(1, Number(existing.opens_count || 0) + 1);
    } else if (isOpen) {
      existing.opens_count = Number(existing.opens_count || 0) + 1;
    }
    if (existing.source === 'download_app') existing.source = 'app_active';
    existing.last_seen_at = now;
    if (cleanIp) existing.ip = cleanIp;
    existing.user_agent = pickRicherUa(existing.user_agent, cleanUa);
    writeFallbackList(list);
    return { ok: true, matched: true, ...existing, status: 'active', dbEngine };
  }
  return recordDownload({
    os: cleanOs,
    source: 'app_active',
    ip: cleanIp,
    userAgent: cleanUa,
    installId: cleanInstallId,
    installed: true
  });
}

function getStats(limit = 50) {
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
  const byOs = { windows: 0, android: 0, ios: 0, linux: 0, macos: 0, other: 0 };
  const nowMs = Date.now();
  const since24h = new Date(nowMs - 24 * 3600 * 1000).toISOString();
  const activeCutoff = new Date(nowMs - ACTIVE_WINDOW_MS).toISOString();

  const conn = initDb();
  if (conn) {
    try {
      const totalRow = conn.prepare('SELECT COUNT(*) AS cnt FROM app_downloads').get();
      const last24Row = conn.prepare('SELECT COUNT(*) AS cnt FROM app_downloads WHERE created_at >= ?').get(since24h);
      const installedRow = conn.prepare('SELECT COUNT(*) AS cnt FROM app_downloads WHERE installed_at IS NOT NULL OR last_seen_at IS NOT NULL').get();
      const activeRow = conn.prepare('SELECT COUNT(*) AS cnt FROM app_downloads WHERE last_seen_at IS NOT NULL AND last_seen_at >= ?').get(activeCutoff);
      const osRows = conn.prepare('SELECT os, COUNT(*) AS cnt FROM app_downloads GROUP BY os').all();
      for (const r of osRows) {
        const k = (r.os in byOs) ? r.os : 'other';
        byOs[k] += Number(r.cnt || 0);
      }
      const recentRaw = conn.prepare(
        'SELECT id, install_id, os, source, ip, user_agent, created_at, installed_at, last_seen_at, opens_count FROM app_downloads ORDER BY COALESCE(last_seen_at, created_at) DESC, id DESC LIMIT ?'
      ).all(safeLimit);

      const total = Number((totalRow && totalRow.cnt) || 0);
      const installedCount = Number((installedRow && installedRow.cnt) || 0);
      const activeCount = Number((activeRow && activeRow.cnt) || 0);
      const recent = recentRaw.map((row) => ({
        ...row,
        opens_count: Number(row.opens_count || 0),
        status: computeStatus(row, nowMs)
      }));

      return {
        ok: true,
        total,
        last24h: Number((last24Row && last24Row.cnt) || 0),
        installedCount,
        activeCount,
        downloadedOnlyCount: Math.max(0, total - installedCount),
        installRate: total > 0 ? Math.round((installedCount / total) * 100) : 0,
        activeWindowSec: Math.round(ACTIVE_WINDOW_MS / 1000),
        byOs,
        recent,
        dbEngine,
        dbFile: 'papaleguas/data/downloads.sqlite'
      };
    } catch (e) {}
  }

  const list = readFallbackList();
  let last24h = 0;
  let installedCount = 0;
  let activeCount = 0;
  for (const item of list) {
    if (!item) continue;
    const k = (item.os in byOs) ? item.os : 'other';
    byOs[k] += 1;
    if (item.created_at >= since24h) last24h += 1;
    const st = computeStatus(item, nowMs);
    if (st === 'active') {
      installedCount += 1;
      activeCount += 1;
    } else if (st === 'installed') {
      installedCount += 1;
    }
  }
  const total = list.length;
  const recent = list
    .slice()
    .sort((a, b) => String((b && (b.last_seen_at || b.created_at)) || '').localeCompare(String((a && (a.last_seen_at || a.created_at)) || '')))
    .slice(0, safeLimit)
    .map((item) => ({
      ...item,
      opens_count: Number((item && item.opens_count) || 0),
      status: computeStatus(item, nowMs)
    }));

  return {
    ok: true,
    total,
    last24h,
    installedCount,
    activeCount,
    downloadedOnlyCount: Math.max(0, total - installedCount),
    installRate: total > 0 ? Math.round((installedCount / total) * 100) : 0,
    activeWindowSec: Math.round(ACTIVE_WINDOW_MS / 1000),
    byOs,
    recent,
    dbEngine,
    dbFile: 'papaleguas/data/app_downloads.json'
  };
}

function hasInstallId(installId) {
  const cleanInstallId = sanitizeInstallId(installId);
  if (!cleanInstallId) return false;
  const conn = initDb();
  if (conn) {
    try {
      const row = conn.prepare('SELECT id FROM app_downloads WHERE install_id = ? LIMIT 1').get(cleanInstallId);
      return Boolean(row && row.id);
    } catch (e) {}
  }
  const list = readFallbackList();
  return list.some((item) => item && item.install_id === cleanInstallId);
}

function findRecentDownloadFromIp(ip, os, windowMs = 10 * 60 * 1000) {
  const cleanIp = normalizeIp(ip);
  if (!cleanIp) return null;
  const cleanOs = normalizeOs(os, '');
  const cutoff = new Date(Date.now() - Math.max(1000, windowMs)).toISOString();
  const conn = initDb();
  if (conn) {
    try {
      const row = conn.prepare(
        'SELECT id, install_id, os, created_at FROM app_downloads WHERE LOWER(ip) = ? AND os = ? AND COALESCE(last_seen_at, created_at) >= ? ORDER BY id DESC LIMIT 1'
      ).get(cleanIp, cleanOs, cutoff);
      return row || null;
    } catch (e) {}
  }
  const list = readFallbackList();
  for (let i = list.length - 1; i >= 0; i--) {
    const item = list[i];
    if (item && normalizeIp(item.ip) === cleanIp && item.os === cleanOs && (item.last_seen_at || item.created_at) >= cutoff) {
      return item;
    }
  }
  return null;
}

function deleteByIds(ids = []) {
  const cleanIds = Array.from(new Set(
    (Array.isArray(ids) ? ids : []).map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0)
  ));
  if (cleanIds.length === 0) return { ok: true, deleted: 0, dbEngine };
  const conn = initDb();
  if (conn) {
    try {
      const placeholders = cleanIds.map(() => '?').join(',');
      const info = conn.prepare(`DELETE FROM app_downloads WHERE id IN (${placeholders})`).run(...cleanIds);
      return { ok: true, deleted: Number(info.changes || 0), dbEngine };
    } catch (e) {}
  }
  const list = readFallbackList();
  const idSet = new Set(cleanIds);
  const next = list.filter((item) => !item || !idSet.has(Number(item.id)));
  const deleted = list.length - next.length;
  writeFallbackList(next);
  return { ok: true, deleted, dbEngine };
}

function clearAll() {
  const conn = initDb();
  if (conn) {
    try {
      conn.exec('DELETE FROM app_downloads;');
      return { ok: true, cleared: true, dbEngine };
    } catch (e) {}
  }
  writeFallbackList([]);
  return { ok: true, cleared: true, dbEngine };
}

module.exports = {
  generateInstallId,
  sanitizeInstallId,
  normalizeOs,
  createInstallConfirmToken,
  verifyInstallConfirmToken,
  isLikelyBotUserAgent,
  isLikelyBotDownloadRequest,
  hasInstallId,
  findRecentDownloadFromIp,
  deduplicateExistingRows,
  deleteByIds,
  recordDownload,
  markInstalled,
  recordHeartbeat,
  getStats,
  clearAll,
  ACTIVE_WINDOW_MS,
  DB_PATH
};
