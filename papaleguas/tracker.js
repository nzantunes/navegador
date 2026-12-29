const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dns = require('dns');
const http = require('http');
const https = require('https');
const os = require('os');

let nativeCore = null;
try {
  nativeCore = require('../main/native-core.js');
} catch (e) {
  nativeCore = null;
}

let pplRuntime = null;
try {
  pplRuntime = require('../papaleguas-lang/runtime');
} catch (e) {
  pplRuntime = null;
}

function getBotTrackerPpl() {
  try { return pplRuntime ? pplRuntime.loadNativeModule('bot_tracker') : null; } catch (e) { return null; }
}

function getShieldGuardPpl() {
  try { return pplRuntime ? pplRuntime.loadNativeModule('shield_guard') : null; } catch (e) { return null; }
}

const DATA_DIR = path.join(__dirname, 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const ADMIN_FILE = path.join(DATA_DIR, 'admin.json');
const ANALYTICS_FILE = path.join(DATA_DIR, 'analytics.json');
const GEO_CACHE_FILE = path.join(DATA_DIR, 'geo_cache.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const CAPTURED_REQUESTS_FILE = path.join(DATA_DIR, 'captured_requests.json');
const BLOCKED_IPS_FILE = path.join(DATA_DIR, 'blocked_ips.json');

const MAX_CAPTURED_REQUESTS = 250;
let capturedRequests = [];

// Carrega requisições capturadas salvas (desativado por padrão: zero histórico de IP em disco)
if (process.env.PAPALEGUAS_STORE_IP_HISTORY === '1' && fs.existsSync(CAPTURED_REQUESTS_FILE)) {
  try {
    const loaded = JSON.parse(fs.readFileSync(CAPTURED_REQUESTS_FILE, 'utf8'));
    if (Array.isArray(loaded)) {
      capturedRequests = loaded.slice(0, MAX_CAPTURED_REQUESTS);
    }
  } catch (e) {
    capturedRequests = [];
  }
}

const NO_IP_HISTORY_ON_DISK = process.env.PAPALEGUAS_STORE_IP_HISTORY !== '1';
const OWNER_WHITELIST_FILE = path.join(DATA_DIR, 'owner_whitelist.json');

function buildDiskSafeAnalyticsSnapshot(src) {
  if (!NO_IP_HISTORY_ON_DISK) return src;
  return {
    totalVisits: Number(src && src.totalVisits) || 0,
    totalPageviews: Number(src && src.totalPageviews) || 0,
    totalRequests: Number(src && src.totalRequests) || 0,
    conversions: Number(src && src.conversions) || 0,
    dailyStats: (src && src.dailyStats && typeof src.dailyStats === 'object') ? src.dailyStats : {},
    pageStats: (src && src.pageStats && typeof src.pageStats === 'object') ? src.pageStats : {},
    ipStats: {},
    visits: []
  };
}

let saveRequestsTimer = null;
function queueSaveCapturedRequests() {
  if (NO_IP_HISTORY_ON_DISK) return;
  if (saveRequestsTimer) return;
  saveRequestsTimer = setTimeout(() => {
    saveRequestsTimer = null;
    try {
      const toSave = JSON.stringify(capturedRequests.slice(0, 150));
      fs.promises.writeFile(CAPTURED_REQUESTS_FILE, toSave, 'utf8').catch(() => {});
    } catch (e) {}
  }, 2000);
}

// ---------------------------------------------------------------------------
// BLOQUEADOR DE IPS (FIREWALL & ANTI-ABUSO EM TEMPO REAL)
// ---------------------------------------------------------------------------
const blockedIpsMap = new Map();
let lastBlockedIpsMtime = 0;
let blockedIpsWriteSeq = 0;
let blockedIpsSyncSeq = 0;
let isSavingBlockedIps = false;
let pendingBlockedIpsSave = false;

function loadBlockedIps() {
  if (!fs.existsSync(BLOCKED_IPS_FILE)) return;
  try {
    const stat = fs.statSync(BLOCKED_IPS_FILE);
    if (stat.mtimeMs <= lastBlockedIpsMtime) return;
    const raw = fs.readFileSync(BLOCKED_IPS_FILE, 'utf8');
    if (!raw || !raw.trim()) return;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      blockedIpsMap.clear();
      parsed.forEach((item) => {
        if (item && item.ip) {
          const ip = cleanIpForCheck(item.ip);
          blockedIpsMap.set(ip, {
            ip,
            reason: item.reason || 'Bloqueado pelo administrador',
            blockedAt: item.blockedAt || new Date().toISOString(),
            hitsBlocked: Number(item.hitsBlocked) || 0,
            lastBlockedHit: item.lastBlockedHit || null
          });
        }
      });
      lastBlockedIpsMtime = stat.mtimeMs;
    }
  } catch (e) {
    console.warn('[TRACKER BLOCKED IPS LOAD ERR]', e.message);
  }
}
loadBlockedIps();

let saveBlockedIpsTimer = null;
async function flushBlockedIpsAsync() {
  if (isSavingBlockedIps) {
    pendingBlockedIpsSave = true;
    return;
  }
  isSavingBlockedIps = true;
  const syncSeqBefore = blockedIpsSyncSeq;
  const tmpFile = `${BLOCKED_IPS_FILE}.tmp.${process.pid}.${++blockedIpsWriteSeq}`;
  try {
    const arr = Array.from(blockedIpsMap.values());
    await fs.promises.writeFile(tmpFile, JSON.stringify(arr, null, 2), 'utf8');
    if (blockedIpsSyncSeq !== syncSeqBefore) {
      await fs.promises.unlink(tmpFile).catch(() => {});
      return;
    }
    await fs.promises.rename(tmpFile, BLOCKED_IPS_FILE);
    try { lastBlockedIpsMtime = fs.statSync(BLOCKED_IPS_FILE).mtimeMs; } catch (e) {}
  } catch (e) {
    try { await fs.promises.unlink(tmpFile); } catch (_) {}
    console.warn('[TRACKER BLOCKED IPS SAVE ERR]', e.message);
  } finally {
    isSavingBlockedIps = false;
    if (pendingBlockedIpsSave) {
      pendingBlockedIpsSave = false;
      queueSaveBlockedIps();
    }
  }
}

function queueSaveBlockedIps() {
  if (saveBlockedIpsTimer) return;
  saveBlockedIpsTimer = setTimeout(() => {
    saveBlockedIpsTimer = null;
    flushBlockedIpsAsync();
  }, 1000);
  if (typeof saveBlockedIpsTimer.unref === 'function') {
    saveBlockedIpsTimer.unref();
  }
}

function saveBlockedIpsSync() {
  blockedIpsSyncSeq++;
  const tmpFile = `${BLOCKED_IPS_FILE}.tmp.${process.pid}.${++blockedIpsWriteSeq}`;
  try {
    const arr = Array.from(blockedIpsMap.values());
    fs.writeFileSync(tmpFile, JSON.stringify(arr, null, 2), 'utf8');
    fs.renameSync(tmpFile, BLOCKED_IPS_FILE);
    try { lastBlockedIpsMtime = fs.statSync(BLOCKED_IPS_FILE).mtimeMs; } catch (e) {}
  } catch (e) {
    try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch (_) {}
    console.warn('[TRACKER BLOCKED IPS SYNC ERR]', e.message);
  }
}

function isCloudflareInfraIp(ip) {
  if (!ip) return false;
  const s = String(ip).trim();
  const botMod = getBotTrackerPpl();
  if (botMod && typeof botMod.is_cloudflare_infra_ip === 'function') {
    try { return Boolean(botMod.is_cloudflare_infra_ip(s)); } catch (e) {}
  }
  const lower = s.toLowerCase();
  if (lower.startsWith('2a06:98c0:') || lower.startsWith('2606:4700:') || lower.startsWith('2803:f800:')) return true;
  if (/^172\.(6[4-9]|7[0-1])\./.test(lower) || /^104\.(1[6-9]|2\d|3[0-1])\./.test(lower)) return true;
  return false;
}

function cleanIpForCheck(ip) {
  if (!ip) return '';
  let s = String(ip).trim();
  if (s.startsWith('[') && s.includes(']')) s = s.slice(1, s.indexOf(']'));
  const zone = s.indexOf('%');
  if (zone !== -1) s = s.slice(0, zone);
  return s.trim().replace(/^::ffff:/i, '').toLowerCase();
}

function expandIpv6ToBigInt(ip) {
  const s = String(ip || '').trim().toLowerCase();
  if (!s.includes(':')) return null;
  const parts = s.split('::');
  if (parts.length > 2) return null;
  const left = parts[0] ? parts[0].split(':').filter(Boolean) : [];
  const right = parts[1] ? parts[1].split(':').filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (missing < 0 || (parts.length === 1 && missing !== 0)) return null;
  const groups = [...left, ...Array(missing).fill('0'), ...right];
  if (groups.length !== 8) return null;
  let val = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    val = (val << 16n) | BigInt(parseInt(g, 16));
  }
  return val;
}

function ipv4ToInt(ip) {
  const m = String(ip || '').trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const nums = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (nums.some((n) => n > 255)) return null;
  return (((nums[0] << 24) >>> 0) | (nums[1] << 16) | (nums[2] << 8) | nums[3]) >>> 0;
}

function ipMatchesBlockedRule(cleanIp, ruleKey) {
  const rule = cleanIpForCheck(ruleKey);
  if (!rule || !cleanIp) return false;
  if (cleanIp === rule) return true;

  // Suporte a curinga de prefixo (ex.: 2a03:2880:f814:* ou 185.220.*)
  if (rule.endsWith('*')) {
    const prefix = rule.slice(0, -1);
    return prefix.length >= 4 && cleanIp.startsWith(prefix);
  }

  // Suporte a CIDR IPv6 (ex.: 2a03:2880:f814::/48) e IPv4 (ex.: 1.2.3.0/24)
  const slashIdx = rule.indexOf('/');
  if (slashIdx !== -1) {
    const netPart = rule.slice(0, slashIdx);
    const prefixLen = parseInt(rule.slice(slashIdx + 1), 10);
    if (!Number.isFinite(prefixLen)) return false;
    if (netPart.includes(':') && cleanIp.includes(':')) {
      if (prefixLen < 16 || prefixLen > 128) return false;
      const ipNum = expandIpv6ToBigInt(cleanIp);
      const netNum = expandIpv6ToBigInt(netPart);
      if (ipNum === null || netNum === null) return false;
      const shift = BigInt(128 - prefixLen);
      return (ipNum >> shift) === (netNum >> shift);
    }
    if (!netPart.includes(':') && !cleanIp.includes(':')) {
      if (prefixLen < 8 || prefixLen > 32) return false;
      const ipNum = ipv4ToInt(cleanIp);
      const netNum = ipv4ToInt(netPart);
      if (ipNum === null || netNum === null) return false;
      const mask = prefixLen === 32 ? 0xFFFFFFFF : ((0xFFFFFFFF << (32 - prefixLen)) >>> 0);
      return ((ipNum & mask) >>> 0) === ((netNum & mask) >>> 0);
    }
  }
  return false;
}

function findBlockedRecord(ip) {
  const clean = cleanIpForCheck(ip);
  if (!clean) return null;
  if (blockedIpsMap.has(clean)) return blockedIpsMap.get(clean);
  for (const [rule, record] of blockedIpsMap.entries()) {
    if (rule.includes('/') || rule.endsWith('*')) {
      if (ipMatchesBlockedRule(clean, rule)) return record;
    }
  }
  return null;
}

// Proteção permanente da rede do administrador (carregada de arquivo local ignorado pelo Git ou variável de ambiente)
function loadOwnerStaticProtectedRules() {
  const out = [];
  try {
    const envIps = String(process.env.PAPALEGUAS_OWNER_IPS || '').split(',').map((s) => s.trim()).filter(Boolean);
    out.push(...envIps);
    if (fs.existsSync(OWNER_WHITELIST_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(OWNER_WHITELIST_FILE, 'utf8'));
      if (parsed && Array.isArray(parsed.whitelist)) {
        out.push(...parsed.whitelist.map((x) => String(x || '').trim()).filter(Boolean));
      }
      if (parsed && Array.isArray(parsed.ipv4)) {
        out.push(...parsed.ipv4.map((x) => String(x || '').trim()).filter(Boolean));
      }
      if (parsed && Array.isArray(parsed.ipv6Prefixes64)) {
        out.push(...parsed.ipv6Prefixes64.map((x) => {
          const s = String(x || '').trim();
          return s && s.endsWith(':') && !s.includes('/') ? `${s}:/64` : s;
        }).filter(Boolean));
      }
    }
  } catch (e) {}
  return Array.from(new Set(out));
}
let _cachedOwnerRules = null;
let _cachedOwnerRulesAt = 0;

function extractIpv6Prefix64(ip) {
  const num = expandIpv6ToBigInt(cleanIpForCheck(ip));
  if (num === null) return '';
  const g0 = Number((num >> 112n) & 0xffffn).toString(16);
  const g1 = Number((num >> 96n) & 0xffffn).toString(16);
  const g2 = Number((num >> 80n) & 0xffffn).toString(16);
  const g3 = Number((num >> 64n) & 0xffffn).toString(16);
  return `${g0}:${g1}:${g2}:${g3}::/64`;
}

function getOwnerProtectedRules() {
  const now = Date.now();
  if (_cachedOwnerRules && (now - _cachedOwnerRulesAt) < 60000) {
    return _cachedOwnerRules;
  }
  const rules = new Set(loadOwnerStaticProtectedRules());
  try {
    const ifaces = os.networkInterfaces();
    for (const list of Object.values(ifaces || {})) {
      if (!Array.isArray(list)) continue;
      for (const info of list) {
        if (!info || info.internal || !info.address) continue;
        const addr = cleanIpForCheck(info.address);
        if (!addr) continue;
        if (info.family === 'IPv6' || info.family === 6) {
          if (/^(?:fe80:|fc|fd|::1$)/i.test(addr)) continue;
          const p64 = extractIpv6Prefix64(addr);
          if (p64) rules.add(p64);
          rules.add(addr);
        }
      }
    }
  } catch (e) {}
  _cachedOwnerRules = Array.from(rules);
  _cachedOwnerRulesAt = now;
  return _cachedOwnerRules;
}

function isOwnerProtectedIp(ip) {
  const clean = cleanIpForCheck(ip);
  if (!clean) return false;
  const rules = getOwnerProtectedRules();
  for (let i = 0; i < rules.length; i++) {
    if (ipMatchesBlockedRule(clean, rules[i])) return true;
  }
  return false;
}

// IPs da própria máquina / administrador que nunca devem aparecer no painel de visitantes nem nas requisições
const HIDDEN_STATIC_IPS = new Set([
  '127.0.0.1',
  '::1',
  '0.0.0.0',
  '192.168.1.35'
]);
const LOCAL_HOST_NAME_LOWER = String(os.hostname() || '').trim().toLowerCase();
let _cachedHostLocalIps = null;
let _cachedHostLocalIpsAt = 0;

function getHostLocalIps() {
  const now = Date.now();
  if (_cachedHostLocalIps && (now - _cachedHostLocalIpsAt) < 30000) {
    return _cachedHostLocalIps;
  }
  const strings = new Set();
  const v6BigInts = new Set();
  const addAddr = (raw) => {
    const clean = cleanIpForCheck(raw);
    if (!clean) return;
    strings.add(clean);
    if (clean.includes(':')) {
      const bi = expandIpv6ToBigInt(clean);
      if (bi !== null) v6BigInts.add(bi);
    }
  };
  try {
    const envHidden = String(process.env.PAPALEGUAS_HIDDEN_IPS || '').split(',').map((s) => s.trim()).filter(Boolean);
    envHidden.forEach(addAddr);
    const ifaces = os.networkInterfaces();
    for (const list of Object.values(ifaces || {})) {
      if (!Array.isArray(list)) continue;
      for (const info of list) {
        if (!info || !info.address) continue;
        addAddr(info.address);
      }
    }
  } catch (e) {}
  _cachedHostLocalIps = { strings, v6BigInts };
  _cachedHostLocalIpsAt = now;
  return _cachedHostLocalIps;
}

function isHiddenPanelIp(ip, stat = null) {
  const clean = cleanIpForCheck(ip);
  if (clean) {
    if (HIDDEN_STATIC_IPS.has(clean)) return true;
    if (clean.startsWith('127.')) return true;
    if (isPrivateIp(clean)) return true;
    if (isOwnerProtectedIp(clean)) return true;
    const hostIps = getHostLocalIps();
    if (hostIps.strings.has(clean)) return true;
    if (clean.includes(':')) {
      const bi = expandIpv6ToBigInt(clean);
      if (bi !== null && hostIps.v6BigInts.has(bi)) return true;
    }
  }
  if (stat && typeof stat === 'object') {
    if (LOCAL_HOST_NAME_LOWER && String(stat.clientHostname || '').trim().toLowerCase() === LOCAL_HOST_NAME_LOWER) {
      return true;
    }
    if (stat.deviceIpv4 && isHiddenPanelIp(stat.deviceIpv4)) return true;
  }
  return false;
}

function ruleOverlapsOwner(ruleKey) {
  const cleanRule = cleanIpForCheck(ruleKey);
  if (!cleanRule) return false;
  const baseIp = cleanRule.split('/')[0].replace(/\*$/, '');
  if (isOwnerProtectedIp(baseIp)) return true;
  const ownerRules = getOwnerProtectedRules();
  for (let i = 0; i < ownerRules.length; i++) {
    const ownerBase = ownerRules[i].split('/')[0];
    if (ownerBase && ipMatchesBlockedRule(ownerBase, cleanRule)) return true;
  }
  return false;
}

function isIpBlocked(ip) {
  const clean = cleanIpForCheck(ip);
  if (!clean || isPrivateIp(clean) || isCloudflareInfraIp(clean) || isOwnerProtectedIp(clean)) return false;
  try {
    if (fs.existsSync(BLOCKED_IPS_FILE)) {
      const st = fs.statSync(BLOCKED_IPS_FILE);
      if (st.mtimeMs > lastBlockedIpsMtime) {
        loadBlockedIps();
      }
    }
  } catch (e) {}
  return Boolean(findBlockedRecord(clean));
}

function blockIp(ip, reason = 'Bloqueado pelo administrador') {
  const clean = cleanIpForCheck(ip);
  if (!clean) return { success: false, error: 'Endereço de IP inválido.' };
  const baseIpForSafety = clean.split('/')[0].replace(/\*$/, '');
  if (isPrivateIp(baseIpForSafety)) {
    return { success: false, error: 'Não é permitido bloquear IPs locais/privados (127.0.0.1 ou rede interna).' };
  }
  if (isCloudflareInfraIp(baseIpForSafety)) {
    return { success: false, error: 'Não é permitido bloquear IPs de infraestrutura Cloudflare.' };
  }
  if (ruleOverlapsOwner(clean)) {
    return { success: false, error: 'Não é permitido bloquear o IP/rede do administrador (PC e celular da rede local).' };
  }
  const existing = blockedIpsMap.get(clean);
  const record = {
    ip: clean,
    reason: String(reason || 'Bloqueado pelo administrador').slice(0, 250),
    blockedAt: existing && existing.blockedAt ? existing.blockedAt : new Date().toISOString(),
    hitsBlocked: existing ? (existing.hitsBlocked || 0) : 0,
    lastBlockedHit: existing ? existing.lastBlockedHit : null
  };
  blockedIpsMap.set(clean, record);
  saveBlockedIpsSync();
  return { success: true, message: `IP/Bloco ${clean} bloqueado com sucesso.`, record };
}

function unblockIp(ip) {
  const clean = cleanIpForCheck(ip);
  if (!clean) return { success: false, error: 'Endereço de IP inválido.' };
  if (!blockedIpsMap.has(clean)) {
    return { success: false, error: `O IP ${clean} não está na lista de bloqueio.` };
  }
  blockedIpsMap.delete(clean);
  saveBlockedIpsSync();
  return { success: true, message: `IP ${clean} desbloqueado com sucesso.`, ip: clean };
}

function getBlockedIps() {
  return Array.from(blockedIpsMap.values()).sort((a, b) => new Date(b.blockedAt) - new Date(a.blockedAt));
}

function recordBlockedHit(ip, url = '') {
  const clean = cleanIpForCheck(ip);
  if (!clean) return;
  const record = findBlockedRecord(clean);
  if (record) {
    record.hitsBlocked = (record.hitsBlocked || 0) + 1;
    record.lastBlockedHit = new Date().toISOString();
    queueSaveBlockedIps();
  }
}

// Configurações do Rastreamento
let trackerSettings = {
  trackingEnabled: true
};

if (fs.existsSync(SETTINGS_FILE)) {
  try {
    trackerSettings = { ...trackerSettings, ...JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) };
  } catch (e) {
    trackerSettings = { trackingEnabled: true };
  }
}

function saveSettings() {
  try {
    fs.promises.writeFile(SETTINGS_FILE, JSON.stringify(trackerSettings, null, 2), 'utf8')
      .catch((e) => console.warn('[TRACKER SETTINGS SAVE ERR]', e.message));
  } catch (e) {
    console.warn('[TRACKER SETTINGS SAVE ERR]', e.message);
  }
}

function isTrackingEnabled() {
  return trackerSettings.trackingEnabled !== false;
}

function setTrackingEnabled(enabled) {
  trackerSettings.trackingEnabled = Boolean(enabled);
  saveSettings();
  return trackerSettings.trackingEnabled;
}

function isServerLogsPaused() {
  return trackerSettings.serverLogsPaused === true;
}

function setServerLogsPaused(paused) {
  trackerSettings.serverLogsPaused = Boolean(paused);
  saveSettings();
  return trackerSettings.serverLogsPaused;
}

let residueGeneration = 0;

function clearAllAnalyticsData() {
  residueGeneration += 1;
  try {
    if (saveTimeout) {
      clearTimeout(saveTimeout);
      saveTimeout = null;
    }
  } catch (e) {}
  analyticsData = {
    totalVisits: 0,
    totalConversions: 0,
    visits: [],
    ipStats: {},
    dailyStats: {},
    pageStats: {}
  };
  geoCache = {};
  try {
    fs.writeFileSync(ANALYTICS_FILE, JSON.stringify(analyticsData, null, 2), 'utf8');
  } catch (e) {}
  try {
    if (fs.existsSync(GEO_CACHE_FILE)) {
      fs.unlinkSync(GEO_CACHE_FILE);
    }
  } catch (e) {}

  // Limpa requisições capturadas
  clearCapturedRequests();

  // Limpa também arquivos de log adicionais do projeto caso existam
  try {
    const rootDir = path.join(__dirname, '..');
    const appLog = path.join(rootDir, 'app.log');
    const electronLog = path.join(rootDir, 'electron.log');
    if (fs.existsSync(appLog)) fs.writeFileSync(appLog, '', 'utf8');
    if (fs.existsSync(electronLog)) fs.writeFileSync(electronLog, '', 'utf8');
  } catch (e) {}

  return {
    success: true,
    message: 'Todos os registros de requisições, acessos e logs foram excluídos com sucesso. Contadores zerados!'
  };
}

function clearCapturedRequests() {
  capturedRequests = [];
  try {
    if (fs.existsSync(CAPTURED_REQUESTS_FILE)) {
      fs.unlinkSync(CAPTURED_REQUESTS_FILE);
    }
  } catch (e) {}
  return {
    success: true,
    count: 0,
    message: 'Histórico de requisições capturadas limpo com sucesso.'
  };
}

function getCapturedRequests(limit = 100) {
  return capturedRequests
    .filter((r) => r && !r.isLocal && !isHiddenPanelIp(r.ip))
    .slice(0, Math.min(MAX_CAPTURED_REQUESTS, Math.max(1, limit)));
}

// Memória de sessões ativas
const activeSessions = new Map();

// Cache de GeoIP mantido exclusivamente em memória RAM (sem salvar em geo_cache.json)
let geoCache = {};
try {
  if (fs.existsSync(GEO_CACHE_FILE)) {
    fs.unlinkSync(GEO_CACHE_FILE);
  }
} catch (e) {}

function saveGeoCache() {
  // Mantido exclusivamente em memória RAM durante a execução (não grava no disco)
  try {
    const keys = Object.keys(geoCache);
    if (keys.length > 2000) {
      for (let i = 0; i < keys.length - 1500; i++) {
        delete geoCache[keys[i]];
      }
    }
  } catch (e) {}
}

// Carrega ou inicializa Analytics
let analyticsData = {
  totalVisits: 0,
  totalConversions: 0, // downloads, buscas
  visits: [],          // histórico detalhado dos últimos 2000 acessos
  ipStats: {},         // agregado por IP
  dailyStats: {},      // agregado por data (YYYY-MM-DD)
  pageStats: {}        // acessos por rota
};

function isExcludedFromTracking(pathname, fullUrl) {
  if (!pathname || typeof pathname !== 'string') return true;
  const botMod = getBotTrackerPpl();
  if (botMod && typeof botMod.is_excluded_tracking_path === 'function') {
    try { return Boolean(botMod.is_excluded_tracking_path(pathname)); } catch (e) {}
  }
  const lower = pathname.toLowerCase();

  // Exclui apenas buscas anônimas e rotas de infraestrutura interna/proxy
  if (
    lower.startsWith('/search') ||
    lower.startsWith('/proxy') ||
    lower.startsWith('/ip-check') ||
    lower.startsWith('/api/url-suggest') ||
    lower.startsWith('/api/extract') ||
    lower.startsWith('/api/query-ai') ||
    lower.startsWith('/api/clear-traces')
  ) {
    return true;
  }

  // Exclui chamadas repetitivas do próprio painel admin e polling interno
  if (
    lower.includes('metric') ||
    lower.startsWith('/metrics') ||
    lower.startsWith('/api/metrics') ||
    lower.startsWith('/api/papaleguas') ||
    lower.startsWith('/papaleguas') ||
    lower.startsWith('/admin.') ||
    lower.startsWith('/favicon') ||
    lower.startsWith('/api/media/download-status') ||
    lower.startsWith('/api/session-info') ||
    lower.startsWith('/sw.js') ||
    lower.endsWith('.map') ||
    lower.endsWith('.ico')
  ) {
    return true;
  }
  return false;
}

function stripQueryTraces(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const qIdx = raw.indexOf('?');
  const hIdx = raw.indexOf('#');
  let cut = raw.length;
  if (qIdx !== -1 && qIdx < cut) cut = qIdx;
  if (hIdx !== -1 && hIdx < cut) cut = hIdx;
  return raw.slice(0, cut);
}

function isSearchTracePath(lowerPath) {
  const p = String(lowerPath || '').toLowerCase();
  // Privacidade total: NUNCA captura nem guarda dados de dispositivos que pesquisam
  // na Web, no BaixaTube ou no Chat da Niara.
  if (
    p.startsWith('/search') ||
    p.startsWith('/proxy') ||
    p.startsWith('/baixatube') ||
    p.startsWith('/youtube') ||
    p.startsWith('/watch') ||
    p === '/v' ||
    p.startsWith('/v/') ||
    p.startsWith('/baixar-video-youtube') ||
    p.startsWith('/chat') ||
    p.startsWith('/api/search') ||
    p.startsWith('/api/site-agent') ||
    p.startsWith('/api/ai-answer') ||
    p.startsWith('/api/youtube-') ||
    p.startsWith('/api/yt-') ||
    p.startsWith('/api/curator-recommendations') ||
    p.startsWith('/api/video-') ||
    p.startsWith('/api/url-suggest') ||
    p.startsWith('/api/suggest') ||
    p.startsWith('/api/music-search') ||
    p.startsWith('/api/dj-chat') ||
    p.startsWith('/api/query-ai') ||
    p.startsWith('/api/extract') ||
    p.startsWith('/api/stream-') ||
    p.startsWith('/api/audio-stream') ||
    p.startsWith('/api/media/') ||
    p.startsWith('/api/market-analysis')
  ) {
    return true;
  }
  const botMod = getBotTrackerPpl();
  if (botMod && typeof botMod.is_search_trace_path === 'function') {
    try { return Boolean(botMod.is_search_trace_path(p)); } catch (e) {}
  }
  return false;
}

function sanitizeAnalyticsData() {
  if (!analyticsData) return;
  // Remove quaisquer parâmetros de pesquisa/vídeo (?q=, ?v=, ?title=, ?ppl=) gravados em analytics
  if (Array.isArray(capturedRequests) && capturedRequests.length > 0) {
    capturedRequests = capturedRequests.filter((r) => r && !isHiddenPanelIp(r.ip));
  }
  if (analyticsData.ipStats) {
    for (const ip of Object.keys(analyticsData.ipStats)) {
      const stat = analyticsData.ipStats[ip];
      if (isHiddenPanelIp(ip, stat)) {
        delete analyticsData.ipStats[ip];
        continue;
      }
      if (stat) {
        if (!stat.pages) stat.pages = {};
        const cleanPages = {};
        for (const [k, v] of Object.entries(stat.pages)) {
          const ck = stripQueryTraces(k);
          if (ck && !isSearchTracePath(ck.toLowerCase())) {
            cleanPages[ck] = (cleanPages[ck] || 0) + (Number(v) || 0);
          }
        }
        stat.pages = cleanPages;
        if (!Array.isArray(stat.recentRequests)) stat.recentRequests = [];
        stat.recentRequests = stat.recentRequests
          .filter((r) => r && !isSearchTracePath(String(r.pathname || r.path || '').toLowerCase()))
          .map((r) => Object.assign({}, r, {
            path: stripQueryTraces(r.pathname || r.path || '/'),
            pathname: stripQueryTraces(r.pathname || r.path || '/'),
            referer: r.referer ? stripQueryTraces(r.referer).slice(0, 100) : null
          }))
          .slice(0, 25);
      }
    }
  }
}

if (fs.existsSync(ANALYTICS_FILE)) {
  try {
    analyticsData = JSON.parse(fs.readFileSync(ANALYTICS_FILE, 'utf8'));
    if (!analyticsData.ipStats || NO_IP_HISTORY_ON_DISK) analyticsData.ipStats = {};
    if (!analyticsData.dailyStats) analyticsData.dailyStats = {};
    if (!analyticsData.pageStats) analyticsData.pageStats = {};
    if (!Array.isArray(analyticsData.visits) || NO_IP_HISTORY_ON_DISK) analyticsData.visits = [];
    sanitizeAnalyticsData();
  } catch (e) {
    console.warn('[ANALYTICS WARN] Falha ao carregar analytics.json:', e.message);
  }
}

let saveTimeout = null;
let isSavingAnalytics = false;
let pendingSaveAnalytics = false;

function queueSaveAnalytics() {
  if (saveTimeout) return;
  saveTimeout = setTimeout(() => {
    saveTimeout = null;
    saveAnalyticsNow();
  }, 1500);
}

function saveAnalyticsNow() {
  if (saveTimeout) {
    clearTimeout(saveTimeout);
    saveTimeout = null;
  }
  if (isSavingAnalytics) {
    pendingSaveAnalytics = true;
    return;
  }
  try {
    if (analyticsData && Array.isArray(analyticsData.visits) && analyticsData.visits.length > 500) {
      analyticsData.visits = analyticsData.visits.slice(0, 500);
    }
    const payload = JSON.stringify(buildDiskSafeAnalyticsSnapshot(analyticsData));
    isSavingAnalytics = true;
    const tmpFile = `${ANALYTICS_FILE}.tmp`;
    fs.promises.writeFile(tmpFile, payload, 'utf8')
      .then(() => fs.promises.rename(tmpFile, ANALYTICS_FILE))
      .catch((e) => console.warn('[ANALYTICS SAVE ERR]', e.message))
      .finally(() => {
        isSavingAnalytics = false;
        if (pendingSaveAnalytics) {
          pendingSaveAnalytics = false;
          queueSaveAnalytics();
        }
      });
  } catch (e) {
    console.warn('[ANALYTICS SAVE ERR]', e.message);
  }
}

try {
  process.on('beforeExit', () => {
    try {
      if (analyticsData && Array.isArray(analyticsData.visits) && analyticsData.visits.length > 500) {
        analyticsData.visits = analyticsData.visits.slice(0, 500);
      }
      fs.writeFileSync(ANALYTICS_FILE, JSON.stringify(buildDiskSafeAnalyticsSnapshot(analyticsData)), 'utf8');
    } catch (e) {}
  });
  process.on('SIGINT', () => {
    try {
      if (analyticsData && Array.isArray(analyticsData.visits) && analyticsData.visits.length > 500) {
        analyticsData.visits = analyticsData.visits.slice(0, 500);
      }
      fs.writeFileSync(ANALYTICS_FILE, JSON.stringify(buildDiskSafeAnalyticsSnapshot(analyticsData)), 'utf8');
    } catch (e) {}
  });
} catch (e) {}

// ==========================================
// 1. GERENCIAMENTO DE CONTA MASTER ADMIN
// ==========================================

function hasAdminAccount() {
  if (!fs.existsSync(ADMIN_FILE)) return false;
  try {
    const data = JSON.parse(fs.readFileSync(ADMIN_FILE, 'utf8'));
    return Boolean(data && data.username && data.passwordHash);
  } catch (e) {
    return false;
  }
}

function hashPassword(password, salt) {
  return crypto.pbkdf2Sync(password, salt, 10000, 64, 'sha512').toString('hex');
}

function createAdminAccount(username, password) {
  if (!username || !password || password.length < 4) {
    throw new Error('Usuário e senha (mínimo 4 caracteres) são obrigatórios.');
  }
  if (hasAdminAccount()) {
    throw new Error('Já existe uma conta administradora configurada.');
  }

  const salt = crypto.randomBytes(16).toString('hex');
  const passwordHash = hashPassword(password, salt);

  const adminData = {
    username: username.trim(),
    salt,
    passwordHash,
    createdAt: new Date().toISOString(),
    lastLoginAt: null
  };

  fs.writeFileSync(ADMIN_FILE, JSON.stringify(adminData, null, 2), 'utf8');
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = Date.now() + (7 * 24 * 60 * 60 * 1000);
  activeSessions.set(token, { username: adminData.username, expiresAt });
  return { success: true, username: adminData.username, token };
}

function authenticateAdmin(username, password) {
  if (!hasAdminAccount()) {
    throw new Error('Nenhuma conta administradora criada ainda.');
  }

  const data = JSON.parse(fs.readFileSync(ADMIN_FILE, 'utf8'));
  if (data.username.toLowerCase() !== username.trim().toLowerCase()) {
    return { success: false, error: 'Usuário incorreto.' };
  }

  const checkHash = hashPassword(password, data.salt);
  if (checkHash !== data.passwordHash) {
    return { success: false, error: 'Senha incorreta.' };
  }

  const token = crypto.randomBytes(32).toString('hex');
  const sessionInfo = {
    username: data.username,
    createdAt: Date.now(),
    expiresAt: Date.now() + (7 * 24 * 60 * 60 * 1000)
  };
  activeSessions.set(token, sessionInfo);

  data.lastLoginAt = new Date().toISOString();
  try {
    fs.writeFileSync(ADMIN_FILE, JSON.stringify(data, null, 2), 'utf8');
  } catch (e) {}

  return { success: true, token, username: data.username };
}

function validateSession(reqOrToken) {
  let token = null;
  if (typeof reqOrToken === 'string') {
    token = reqOrToken;
  } else if (reqOrToken && reqOrToken.headers) {
    const authHeader = reqOrToken.headers['authorization'] || '';
    if (authHeader.startsWith('Bearer ')) {
      token = authHeader.replace('Bearer ', '').trim();
    } else if (reqOrToken.headers.cookie) {
      const match = reqOrToken.headers.cookie.match(/papaleguas_token=([^;]+)/);
      if (match) token = match[1];
    }
  }

  if (!token) return false;
  const session = activeSessions.get(token);
  if (!session) return false;

  if (Date.now() > session.expiresAt) {
    activeSessions.delete(token);
    return false;
  }

  return true;
}

function logoutAdmin(reqOrToken) {
  let token = null;
  if (typeof reqOrToken === 'string') token = reqOrToken;
  else if (reqOrToken && reqOrToken.headers) {
    const authHeader = reqOrToken.headers['authorization'] || '';
    if (authHeader.startsWith('Bearer ')) token = authHeader.replace('Bearer ', '').trim();
    else if (reqOrToken.headers.cookie) {
      const match = reqOrToken.headers.cookie.match(/papaleguas_token=([^;]+)/);
      if (match) token = match[1];
    }
  }
  if (token) activeSessions.delete(token);
  return { success: true };
}

// ==========================================
// 2. EXTRAÇÃO E GEOLOCALIZAÇÃO DE IP
// ==========================================

function isPublicIpv4(ip) {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(String(ip || '')) && !isPrivateIp(ip);
}

function isPublicIpv6(ip) {
  const value = String(ip || '').trim();
  if (!value.includes(':')) return false;
  if (value === '::1' || value.toLowerCase().startsWith('fe80:') || value.toLowerCase().startsWith('fc') || value.toLowerCase().startsWith('fd')) return false;
  return !isPrivateIp(value);
}

function headerIpCandidates(req) {
  const found = [];
  const push = (value) => {
    String(value || '').split(',').forEach((part) => {
      let ip = part.trim().replace(/^::ffff:/, '');
      if (ip.startsWith('[') && ip.includes(']')) ip = ip.slice(1, ip.indexOf(']'));
      const zone = ip.indexOf('%');
      if (zone !== -1) ip = ip.slice(0, zone);
      if (ip) found.push(ip);
    });
  };
  push(req.headers['cf-connecting-ip']);
  push(req.headers['true-client-ip']);
  push(req.headers['x-real-ip']);
  push(req.headers['x-forwarded-for']);
  return found;
}

function extractClientIp(req) {
  const remote = req && req.socket ? req.socket.remoteAddress : (req && req.connection ? req.connection.remoteAddress : '');
  const socketIp = cleanIpForCheck(remote);
  const trustedProxy = !socketIp || isPrivateIp(socketIp) || isCloudflareInfraIp(socketIp);
  if (trustedProxy && req && req.headers) {
    const candidates = headerIpCandidates(req);
    const ipv4 = candidates.find((ip) => isPublicIpv4(ip));
    if (ipv4) return ipv4;
    const ipv6 = candidates.find((ip) => isPublicIpv6(ip));
    if (ipv6) return ipv6;
  }
  return socketIp || '127.0.0.1';
}

function isPrivateIp(ip) {
  if (!ip) return false;
  const clean = cleanIpForCheck(ip);
  if (!clean) return false;
  if (clean === '::' || clean === '0.0.0.0' || clean.startsWith('0.')) return true;
  if (/^fe[89ab][0-9a-f]:/.test(clean)) return true;

  const sg = getShieldGuardPpl();
  if (sg && typeof sg.is_private_ip === 'function') {
    try { return Boolean(sg.is_private_ip(clean)); } catch (e) {}
  }
  if (nativeCore && typeof nativeCore.isPrivateIp === 'function') {
    return nativeCore.isPrivateIp(clean);
  }

  if (clean === '127.0.0.1' || clean === '::1' || clean === 'localhost' || clean.startsWith('127.')) {
    return true;
  }

  // 10.0.0.0/8
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(clean)) return true;

  // 172.16.0.0/12 (172.16.0.0 a 172.31.255.255)
  const match172 = clean.match(/^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (match172) {
    const secondOctet = parseInt(match172[1], 10);
    if (secondOctet >= 16 && secondOctet <= 31) return true;
  }

  // 192.168.0.0/16
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(clean)) return true;

  // 169.254.0.0/16 (Link-Local)
  if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(clean)) return true;

  // IPv6 ULA e Link-Local
  if (clean.startsWith('fc') || clean.startsWith('fd') || clean.startsWith('fe80:')) return true;

  return false;
}

function getIpVersion(ip) {
  if (!ip) return 'IPv4';
  let clean = String(ip).trim();
  if (clean.startsWith('::ffff:')) {
    clean = clean.replace('::ffff:', '');
  }
  if (clean === '::1' || clean.includes(':')) {
    return 'IPv6';
  }
  return 'IPv4';
}

const reverseDnsPending = new Set();

async function resolveClientHostname(ip) {
  if (!ip || isPrivateIp(ip)) return '';
  if (reverseDnsPending.has(ip)) return '';
  reverseDnsPending.add(ip);
  try {
    const cleanIp = String(ip).trim().replace(/^::ffff:/, '');
    const hosts = await Promise.race([
      dns.promises.reverse(cleanIp),
      new Promise((_, reject) => setTimeout(() => reject(new Error('DNS_TIMEOUT')), 1500))
    ]);
    const host = Array.isArray(hosts) && hosts[0] ? String(hosts[0]).trim() : '';
    if (analyticsData.ipStats[ip]) {
      analyticsData.ipStats[ip].clientHostname = host;
      queueSaveAnalytics();
    }
    if (geoCache[ip] && host && !geoCache[ip].reverse) {
      geoCache[ip].reverse = host;
      saveGeoCache();
    }
    return host;
  } catch (e) {
    if (analyticsData.ipStats[ip] && analyticsData.ipStats[ip].clientHostname === undefined) {
      analyticsData.ipStats[ip].clientHostname = '';
    }
    return '';
  } finally {
    reverseDnsPending.delete(ip);
  }
}

async function resolveIpGeo(ip) {
  const generation = residueGeneration;
  if (!ip || isPrivateIp(ip)) {
    return {
      ip: ip || '127.0.0.1',
      country: 'Brasil (Local)',
      countryCode: 'BR',
      flag: '🇧🇷',
      city: 'Rede Local / Túnel Privado',
      region: 'Localhost',
      isp: 'Provedor Local',
      lat: 0,
      lon: 0
    };
  }

  if (geoCache[ip]) {
    return geoCache[ip];
  }

  return new Promise((resolve) => {
    const url = `http://ip-api.com/json/${ip}?fields=status,message,country,countryCode,regionName,city,lat,lon,isp,org,as,reverse`;
    const req = http.get(url, { timeout: 3500 }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', async () => {
        try {
          const json = JSON.parse(data);
          if (json.status === 'success') {
            const flag = getFlagEmoji(json.countryCode);
            let reverseHost = json.reverse ? String(json.reverse).trim() : '';
            if (!reverseHost) {
              reverseHost = await resolveClientHostname(ip);
            }
            const info = {
              ip,
              country: json.country || 'Desconhecido',
              countryCode: json.countryCode || 'XX',
              flag,
              city: json.city || 'Desconhecida',
              region: json.regionName || '',
              isp: json.isp || 'Provedor Desconhecido',
              org: json.org || '',
              as: json.as || '',
              reverse: reverseHost,
              lat: json.lat,
              lon: json.lon
            };
            if (generation !== residueGeneration) return resolve(info);
            geoCache[ip] = info;
            saveGeoCache();
            return resolve(info);
          }
        } catch (e) {}
        
        const fallback = {
          ip,
          country: 'Brasil',
          countryCode: 'BR',
          flag: '🇧🇷',
          city: 'Internet Pública',
          region: '',
          isp: 'Conexão Banda Larga / Celular',
          lat: 0,
          lon: 0
        };
        if (generation === residueGeneration) geoCache[ip] = fallback;
        resolve(fallback);
      });
    });

    req.on('error', () => {
      resolve({
        ip,
        country: 'Brasil',
        countryCode: 'BR',
        flag: '🇧🇷',
        city: 'Internet Pública',
        region: '',
        isp: 'Provedor Web',
        lat: 0,
        lon: 0
      });
    });

    req.on('timeout', () => {
      req.destroy();
      resolve({
        ip,
        country: 'Online',
        countryCode: 'BR',
        flag: '🌐',
        city: 'Conexão Ativa',
        region: '',
        isp: 'Rede Externa',
        lat: 0,
        lon: 0
      });
    });
  });
}

function getFlagEmoji(countryCode) {
  if (!countryCode || countryCode.length !== 2) return '🌐';
  const codePoints = countryCode
    .toUpperCase()
    .split('')
    .map(char => 127397 + char.charCodeAt(0));
  return String.fromCodePoint(...codePoints);
}

// ==========================================
// 3. RASTREAMENTO DE ACESSOS E AÇÕES
// ==========================================

function detectDevice(userAgent, ip) {
  const rawUa = String(userAgent || '');
  const ua = rawUa.toLowerCase();
  const isLocal = isPrivateIp(ip);
  const netTag = isLocal ? ' [Rede Local Wi-Fi]' : ' [Rede Externa]';

  // Prioridade máxima: crawlers da Meta/Facebook/WhatsApp (que embutem "Windows NT / Chrome" no UA)
  if (ua.includes('meta-externalagent') || ua.includes('meta-externalfetcher') || ua.includes('meta-webindexer') || ua.includes('facebookbot')) {
    return '🤖 Meta AI Scraper (Crawler)';
  }
  if (ua.includes('facebookexternalhit') || ua.includes('facebot')) {
    return '🤖 Facebook Link Preview (Crawler)';
  }
  if (ua.includes('whatsapp')) {
    return '🤖 WhatsApp Link Preview (Crawler)';
  }

  // Fast-path nativo em C11 LTO (bot_tracker.ppl.node)
  try {
    const botMod = getBotTrackerPpl();
    if (botMod && typeof botMod.detect_device_class === 'function') {
      const cls = Number(botMod.detect_device_class(rawUa)) || 0;
      if (cls === 17) return '🛠️ Postman / API Client';
      if (cls === 16) return '⚡ Terminal / cURL';
      if (cls === 15) {
        if (ua.includes('googlebot')) return '🤖 Googlebot (Crawler)';
        if (ua.includes('bingbot')) return '🤖 Bingbot (Crawler)';
        return '🤖 Robô / Rastreador Web';
      }
      if (cls === 1) return '📺 Smart TV Samsung (Tizen)' + netTag;
      if (cls === 2) return '📺 Smart TV LG (webOS)' + netTag;
      if (cls === 3) return '📺 Smart TV Roku' + netTag;
      if (cls === 4) return '📺 Smart TV / Android TV' + netTag;
      if (cls === 5 || cls === 6) {
        const match = ua.match(/os (\d+[_\d]*)/);
        const ver = match ? ' iOS ' + match[1].replace(/_/g, '.') : ' iOS';
        return (cls === 5 ? `📱 Apple iPhone (${ver})` : `📱 Apple iPad (${ver})`) + netTag;
      }
      if (cls >= 7 && cls <= 11) {
        const match = ua.match(/android (\d+(\.\d+)?)/);
        const ver = match ? ' Android ' + match[1] : ' Android';
        const brandLabel = cls === 7 ? 'Samsung Galaxy'
          : (cls === 8 ? 'Xiaomi' : (cls === 9 ? 'Motorola' : (cls === 10 ? 'Google Pixel' : 'Smartphone')));
        return `📱 ${brandLabel} (${ver})` + netTag;
      }
      if (cls === 12) return (ua.includes('windows nt 10.0') ? '💻 PC (Windows 10/11)' : '💻 Computador (Windows)') + netTag;
      if (cls === 13) return '💻 Apple Mac (macOS)' + netTag;
      if (cls === 14) return '💻 Computador (Linux)' + netTag;
      return '🌐 Navegador Web' + netTag;
    }
  } catch (e) {}

  let brand = '';
  let os = '';

  // 0. Detecção de Robôs de Busca, Crawlers e Ferramentas HTTP
  if (ua.includes('googlebot')) {
    return '🤖 Googlebot (Crawler)';
  }
  if (ua.includes('bingbot')) {
    return '🤖 Bingbot (Crawler)';
  }
  if (ua.includes('duckduckbot') || ua.includes('slurp') || ua.includes('yandexbot') || ua.includes('baiduspider')) {
    return '🤖 Robô / Rastreador Web';
  }
  if (ua.includes('curl/') || ua.startsWith('curl/')) {
    return '⚡ Terminal / cURL';
  }
  if (ua.includes('postmanruntime')) {
    return '🛠️ Postman / API Client';
  }

  // 1. Detecção de Smart TVs
  if (ua.includes('smart-tv') || ua.includes('smarttv') || ua.includes('tizen') || ua.includes('web0s') || ua.includes('webos') || ua.includes('roku') || ua.includes('googletv') || ua.includes('androidtv')) {
    if (ua.includes('tizen')) os = '📺 Smart TV Samsung (Tizen)';
    else if (ua.includes('webos') || ua.includes('web0s')) os = '📺 Smart TV LG (webOS)';
    else if (ua.includes('roku')) os = '📺 Smart TV Roku';
    else os = '📺 Smart TV / Android TV';
  } else {
    // 2. Marcas Mobile / Fabricantes
    if (ua.includes('samsung') || ua.includes('sm-') || ua.includes('samsungbrowser')) {
      brand = 'Samsung Galaxy';
    } else if (ua.includes('xiaomi') || ua.includes('redmi') || ua.includes('poco')) {
      brand = 'Xiaomi';
    } else if (ua.includes('motorola') || ua.includes('moto')) {
      brand = 'Motorola';
    } else if (ua.includes('iphone')) {
      brand = 'Apple iPhone';
    } else if (ua.includes('ipad')) {
      brand = 'Apple iPad';
    } else if (ua.includes('pixel')) {
      brand = 'Google Pixel';
    }

    // 3. Sistema Operacional
    if (ua.includes('iphone') || ua.includes('ipad') || ua.includes('ios')) {
      const match = ua.match(/os (\d+[_\d]*)/);
      const ver = match ? ' iOS ' + match[1].replace(/_/g, '.') : ' iOS';
      os = brand ? `📱 ${brand} (${ver})` : `📱 iPhone (${ver})`;
    } else if (ua.includes('android')) {
      const match = ua.match(/android (\d+(\.\d+)?)/);
      const ver = match ? ' Android ' + match[1] : ' Android';
      os = brand ? `📱 ${brand} (${ver})` : `📱 Smartphone (${ver})`;
    } else if (ua.includes('windows')) {
      if (ua.includes('windows nt 10.0')) os = '💻 PC (Windows 10/11)';
      else os = '💻 Computador (Windows)';
    } else if (ua.includes('macintosh') || ua.includes('mac os')) {
      os = '💻 Apple Mac (macOS)';
    } else if (ua.includes('linux')) {
      os = '💻 Computador (Linux)';
    } else {
      os = '🌐 Navegador Web';
    }
  }

  // 4. Indicador de Rede (Local vs Externa)
  return os + netTag;
}

function extractServerHost(req) {
  if (!req) return '';
  const headers = req.headers || {};
  const forwardedHost = headers['x-forwarded-host'];
  const rawHost = forwardedHost || headers.host || '';
  const cleanHost = String(rawHost).split(',')[0].trim();
  if (cleanHost) return cleanHost;
  const localAddr = req.socket && req.socket.localAddress ? String(req.socket.localAddress).replace(/^::ffff:/, '') : '';
  const localPort = req.socket && req.socket.localPort ? `:${req.socket.localPort}` : '';
  return localAddr ? `${localAddr}${localPort}` : '';
}

const dailyHumanSeenRam = Object.create(null); // { 'YYYY-MM-DD': Set<ip> } apenas em RAM (Zero Traces no disco)

function hasRealBrowserHeaders(req) {
  if (!req || !req.headers) return false;
  const h = req.headers;
  const hasLang = Boolean(h['accept-language'] && String(h['accept-language']).trim().length >= 2);
  const hasSec = Boolean(h['sec-fetch-mode'] || h['sec-fetch-site'] || h['sec-ch-ua'] || h['upgrade-insecure-requests']);
  return hasLang && hasSec;
}

const JS_RUNTIME_API_PREFIXES = [
  '/api/ppl-wasm',
  '/api/pqc/pubkey',
  '/api/pqc/handshake',
  '/api/client-locale',
  '/api/country-detect',
  '/api/os-detect',
  '/api/session-info',
  '/api/tor-status',
  '/api/tor-ip-info',
  '/api/latest-news',
  '/api/site-agent',
  '/api/query-ai',
  '/api/niara/',
  '/api/favorite-playlists',
  '/api/prewarm-playlist',
  '/api/playlists',
  '/api/recommendations',
  '/api/music/',
  '/api/deezer/',
  '/api/stream-video',
  '/api/stream-audio',
  '/api/audio-',
  '/api/youtube',
  '/api/curator',
  '/api/papaleguas/device-telemetry',
  '/api/papaleguas/app-download',
  '/api/papaleguas/app-install-confirm',
  '/api/papaleguas/app-heartbeat',
  '/api/search'
];

function isJsRuntimeApiPath(pathname) {
  const p = String(pathname || '').toLowerCase();
  if (!p) return false;
  return JS_RUNTIME_API_PREFIXES.some((prefix) => p === prefix || p.startsWith(prefix));
}

function isInteractiveProductPath(pathname) {
  return isJsRuntimeApiPath(pathname);
}

function isBrowserSubresourcePath(pathname) {
  const p = String(pathname || '').toLowerCase();
  if (!p || p === '/favicon.ico' || p.startsWith('/apple-touch-icon')) return false;
  if (p === '/manifest.json' || p === '/sw.js' || p === '/api/cover' || p.startsWith('/api/cover/') || p === '/api/thumb' || p.startsWith('/api/thumb/')) {
    return true;
  }
  return /\.(?:css|js|mjs|wasm|png|jpe?g|webp|svg|woff2?)$/i.test(p);
}

function isCrawlerMetaPath(pathname) {
  const p = String(pathname || '').toLowerCase();
  return (
    p === '/robots.txt' ||
    p === '/sitemap.xml' ||
    p === '/ads.txt' ||
    p === '/app-ads.txt' ||
    p === '/security.txt' ||
    p.startsWith('/.well-known/')
  );
}

function isSelfContainedContentPath(pathname) {
  const p = String(pathname || '').toLowerCase();
  return (
    p === '/filmes' ||
    p === '/filmes/' ||
    p === '/assistir-filmes-online' ||
    p === '/assistir-filmes-online/' ||
    p.startsWith('/guia/')
  );
}

function isHtmlDocumentPath(pathname) {
  const p = String(pathname || '').toLowerCase();
  if (!p) return false;
  if (p.startsWith('/api/')) return false;
  if (
    p === '/' ||
    p === '/index.html' ||
    p === '/musica' ||
    p === '/musica/' ||
    p === '/musica.html' ||
    p === '/filmes' ||
    p === '/filmes/' ||
    p === '/filmes.html' ||
    p === '/assistir-filmes-online' ||
    p === '/assistir-filmes-online/' ||
    p === '/chat' ||
    p === '/chat/' ||
    p === '/ia' ||
    p === '/ia/' ||
    p === '/baixatube' ||
    p === '/baixatube/' ||
    p === '/newtab.html' ||
    p.startsWith('/guia/')
  ) {
    return true;
  }
  if (isCrawlerMetaPath(p) || p === '/favicon.ico') return false;
  return !/\.[a-z0-9]{1,8}$/i.test(p);
}

function isSpoofedFrozenBotUa(uaRaw) {
  const ua = String(uaRaw || '').toLowerCase();
  return /iphone os 13_2_3\b/i.test(ua) && /version\/13\.0\.3\s+mobile\/15e148\s+safari\/604\.1/i.test(ua);
}

const KNOWN_DATACENTER_ORG_RE = /(amazon|aws|google\s*cloud|google\s*llc|digital\s*ocean|hetzner|ovh|linode|akamai|vultr|alibaba|aliyun|tencent|aceville|oracle|microsoft|azure|cloudflare|fastly|meta\s*platforms|facebook|bytedance|contabo|choopa|leaseweb|scaleway|datapacket|m247|datacamp|hostinger\s*international|serverius|zenlayer|ipxo|suke\s*network|dongguan\s*safenet|huawei\s*cloud|baidu\s*cloud|packethub|clouvider|g-?core|cdn77|cogent|hurricane\s*electric|stark\s*industries|tc\s*datacenter|data\s*center|datacenter|colocation|cloud\s*computing|internet\s*measurement|security\s*research|palo\s*alto|censys|shodan|zscaler|netcraft)/i;

function isRealBrowserUserAgent(uaRaw) {
  const ua = String(uaRaw || '').toLowerCase();
  if (!ua || ua === 'desconhecido') return false;
  if (/(headless|puppeteer|playwright|selenium|phantomjs|bot|crawler|spider|scraper|curl\/|wget|python|axios|node-fetch|undici|go-http-client|okhttp|java\/|libwww|scrapy|postman|insomnia|libcurl|powershell)/i.test(ua)) {
    return false;
  }
  if (isSpoofedFrozenBotUa(ua)) {
    return false;
  }
  return ua.includes('mozilla/5.0') && /(chrome\/|firefox\/|safari\/|edg\/|opr\/|android|iphone|ipad|mobile)/i.test(ua);
}

function classifyVisitorClient(ip, stat) {
  if (!stat) return { isBot: false, isHuman: true, type: 'human', label: '👤 Humano' };

  const preUa = (stat.userAgent || '').toLowerCase();
  const preDev = (stat.device || '').toLowerCase();
  const preIp = String(ip || '').toLowerCase();
  const pages = Object.keys(stat.pages || {});
  const lowerPages = pages.map((p) => String(p || '').toLowerCase());
  const recentRequests = Array.isArray(stat.recentRequests) ? stat.recentRequests : [];
  const resolvedGeo = stat.geo || geoCache[ip] || null;
  const geoMeta = [
    resolvedGeo && resolvedGeo.org,
    resolvedGeo && resolvedGeo.isp,
    resolvedGeo && resolvedGeo.as,
    resolvedGeo && resolvedGeo.reverse,
    stat.clientHostname
  ].filter(Boolean).join(' ').toLowerCase();

  // 1. Bots / Crawlers explícitos, assinatura congelada e clientes CLI
  if (
    preUa.includes('meta-externalagent') ||
    preUa.includes('meta-externalfetcher') ||
    preUa.includes('meta-webindexer') ||
    preUa.includes('facebookbot') ||
    preDev.includes('meta ai scraper')
  ) {
    return { isBot: true, isHuman: false, type: 'bot', label: '🤖 Meta AI Scraper' };
  }
  if (
    preUa.includes('facebookexternalhit') ||
    preUa.includes('facebot') ||
    preUa.includes('whatsapp') ||
    preIp.startsWith('2a03:2880:')
  ) {
    return { isBot: true, isHuman: false, type: 'bot', label: '🤖 Meta / Facebook Crawler' };
  }
  if (isSpoofedFrozenBotUa(stat.userAgent)) {
    return { isBot: true, isHuman: false, type: 'bot', label: '🤖 Bot (iOS 13.2.3)' };
  }
  if (
    preDev.includes('crawler') ||
    preDev.includes('robô') ||
    preDev.includes('terminal / curl') ||
    preDev.includes('postman') ||
    preUa.includes('googlebot') ||
    preUa.includes('bingbot') ||
    preUa.includes('claudebot') ||
    preUa.includes('gptbot') ||
    preUa.includes('chatgpt-user') ||
    preUa.includes('oai-searchbot') ||
    preUa.includes('bytespider') ||
    preUa.includes('petalbot') ||
    preUa.includes('semrush') ||
    preUa.includes('ahrefs') ||
    preUa.includes('mj12bot') ||
    preUa.includes('dotbot') ||
    preUa.includes('yandex') ||
    preUa.includes('duckduckbot') ||
    preUa.includes('baiduspider') ||
    preUa.includes('google-display-ads') ||
    preUa.includes('applebot') ||
    preUa.includes('sitewatch') ||
    preUa.includes('headlesschrome') ||
    preUa.includes('puppeteer') ||
    preUa.includes('playwright') ||
    preUa.includes('selenium') ||
    preUa.includes('curl/') ||
    preUa.includes('postman') ||
    preUa.includes('python') ||
    preUa.includes('axios') ||
    preUa.includes('go-http-client') ||
    preUa.includes('wget') ||
    preUa.includes('scrapy') ||
    preUa.includes('aiman') ||
    preUa.includes('crawler') ||
    preUa.includes('spider') ||
    preUa.includes('bot') ||
    preUa.includes('scan') ||
    preUa.includes('palo alto') ||
    preUa.includes('cortex-xpanse') ||
    preUa.includes('censys') ||
    preUa.includes('shodan') ||
    preUa.includes('zgrab') ||
    preUa.includes('fasthttp') ||
    preUa.includes('seranking') ||
    preUa.includes('perplexity') ||
    preUa.includes('anthropic') ||
    preUa.includes('okhttp') ||
    preUa.includes('node-fetch') ||
    preUa.includes('undici') ||
    preUa.includes('libcurl') ||
    preUa.includes('powershell') ||
    preUa.includes('java/') ||
    preUa.includes('libwww') ||
    preUa.includes('telegrambot') ||
    preUa.includes('slackbot') ||
    preUa.includes('discordbot') ||
    preUa.startsWith('http://') ||
    preUa.startsWith('https://')
  ) {
    let lbl = '🤖 Robô / Crawler';
    if (preUa.includes('google') || preDev.includes('google')) lbl = '🤖 Googlebot';
    else if (preUa.includes('claude')) lbl = '🤖 ClaudeBot (IA)';
    else if (preUa.includes('gptbot') || preUa.includes('chatgpt') || preUa.includes('oai-searchbot')) lbl = '🤖 OpenAI Bot';
    else if (preUa.includes('bingbot')) lbl = '🤖 Bingbot';
    else if (preUa.includes('bytespider')) lbl = '🤖 ByteSpider';
    else if (preUa.includes('sitewatch')) lbl = '📡 SiteWatch (Monitor)';
    else if (preUa.includes('curl')) lbl = '⚡ Terminal / cURL';
    return { isBot: true, isHuman: false, type: 'bot', label: lbl };
  }

  try {
    const botMod = getBotTrackerPpl();
    if (botMod && typeof botMod.classify_bot_ua === 'function' && stat.userAgent) {
      const code = Number(botMod.classify_bot_ua(String(stat.userAgent))) || 0;
      if (code > 0) {
        return { isBot: true, isHuman: false, type: 'bot', label: '🤖 Robô / Crawler' };
      }
    }
  } catch (e) {}

  // 2. Scanners de vulnerabilidade, probes de framework, HEAD-only e rajadas 404
  const hasExploitPages = lowerPages.some((p) =>
    p.includes('wp-') ||
    p.includes('xmlrpc') ||
    p.includes('.env') ||
    p.includes('.git') ||
    p.includes('phpmyadmin') ||
    p.includes('actuator') ||
    p.includes('.aws') ||
    p.includes('config.json') ||
    p.endsWith('.php') ||
    p.includes('/@vite/') ||
    p.includes('/@id/') ||
    p.includes('/media/system/js/') ||
    p.includes('/cgi-bin') ||
    p.includes('/boaform') ||
    p.includes('/vendor/') ||
    p.includes('/solr/') ||
    p.includes('/geoserver') ||
    p.includes('/server-status') ||
    p.endsWith('.asp') ||
    p.endsWith('.aspx') ||
    p.endsWith('.jsp') ||
    p.endsWith('.sql') ||
    p.endsWith('.bak') ||
    p.includes('/.ds_store') ||
    p.includes('../') ||
    p.includes('%2e%2e')
  );
  if (hasExploitPages) {
    return { isBot: true, isHuman: false, type: 'bot', label: '🛡️ Scanner de Falhas' };
  }

  if (recentRequests.length >= 2 && recentRequests.every((r) => {
    const m = String((r && r.method) || '').toUpperCase();
    return m === 'HEAD' || m === 'OPTIONS';
  })) {
    return { isBot: true, isHuman: false, type: 'bot', label: '📡 Monitor (HEAD)' };
  }

  const hasJsRuntimeApi = lowerPages.length > 0
    ? lowerPages.some(isJsRuntimeApiPath)
    : Boolean(stat.usedInteractiveRoute);

  if (recentRequests.length >= 3 && !hasJsRuntimeApi) {
    const errCount = recentRequests.filter((r) => {
      const s = Number((r && r.status) || 0);
      return s === 404 || s === 403 || s === 405;
    }).length;
    if ((errCount / recentRequests.length) >= 0.7) {
      return { isBot: true, isHuman: false, type: 'bot', label: '🛡️ Varredura (404)' };
    }
  }

  // 3. Usuário no Wi-Fi / Rede Local Privada
  const isLocal = isPrivateIp(ip);
  if (isLocal) {
    return { isBot: false, isHuman: true, type: 'human', label: '👤 Humano (Wi-Fi Local)' };
  }

  // 4. Telemetria de aparelho real
  if (stat.deviceLanIpv4 || stat.screen || (Array.isArray(stat.discoveredDevices) && stat.discoveredDevices.length > 0)) {
    return { isBot: false, isHuman: true, type: 'human', label: '👤 Humano (Dispositivo)' };
  }

  const realBrowserUa = isRealBrowserUserAgent(stat.userAgent);
  const isDatacenter = Boolean(geoMeta && KNOWN_DATACENTER_ORG_RE.test(geoMeta));
  const isResidentialIpv6 = preIp.startsWith('2804:') || preIp.startsWith('2800:');
  const browserAssetsCount = lowerPages.filter(isBrowserSubresourcePath).length;
  const hasHtmlPage = lowerPages.some(isHtmlDocumentPath);
  const hasCrawlerMeta = lowerPages.some(isCrawlerMetaPath);
  const onlyBareHtmlOrMeta = lowerPages.length > 0 && !hasJsRuntimeApi && browserAssetsCount === 0;
  const onlyHomeOrMeta = lowerPages.length > 0 && lowerPages.every((p) => p === '/' || p === '/index.html' || p === '/favicon.ico' || isCrawlerMetaPath(p));
  const onlySelfContainedContent = lowerPages.length > 0 && lowerPages.every((p) => isSelfContainedContentPath(p) || p === '/favicon.ico');

  // 5. Crawler meta (robots.txt, sitemap.xml, ads.txt, etc.) sem JS runtime
  if (hasCrawlerMeta && !hasJsRuntimeApi) {
    return { isBot: true, isHuman: false, type: 'bot', label: '🤖 Crawler (robots/meta)' };
  }

  // 6. HTML puro / ping raso sem JS nem subrecursos
  if (onlyBareHtmlOrMeta) {
    if (isDatacenter) {
      return { isBot: true, isHuman: false, type: 'bot', label: '🤖 Scraper (Datacenter)' };
    }
    if (onlyHomeOrMeta) {
      return { isBot: true, isHuman: false, type: 'bot', label: '🤖 Ping Raso (Sem Assets)' };
    }
    if (onlySelfContainedContent && realBrowserUa && stat.hasBrowserHeaders && (stat.visitsCount || 1) <= 4) {
      return { isBot: false, isHuman: true, type: 'human', label: '👤 Humano (Página Direta)' };
    }
    return { isBot: true, isHuman: false, type: 'bot', label: '🤖 Scraper HTML (Sem Assets)' };
  }

  // 7. Execução real de JS / Runtime do App
  if (hasJsRuntimeApi && realBrowserUa) {
    if (!isDatacenter) {
      return { isBot: false, isHuman: true, type: 'human', label: '👤 Humano (App / JS)' };
    }
    if (stat.hasBrowserHeaders && (browserAssetsCount >= 2 || lowerPages.length >= 4 || (stat.conversions || 0) > 0)) {
      return { isBot: false, isHuman: true, type: 'human', label: '👤 Humano (VPN / Proxy)' };
    }
    return { isBot: true, isHuman: false, type: 'bot', label: '🤖 Automação (Datacenter)' };
  }

  // 8. Carregamento real de página + múltiplos subrecursos fora de datacenter
  if (!isDatacenter && realBrowserUa && stat.hasBrowserHeaders && hasHtmlPage && browserAssetsCount >= 2) {
    return { isBot: false, isHuman: true, type: 'human', label: '👤 Humano (Navegador)' };
  }

  // 9. IPv6 residencial BR com JS runtime ou página + subrecurso
  if (isResidentialIpv6 && realBrowserUa && (hasJsRuntimeApi || (hasHtmlPage && browserAssetsCount >= 1))) {
    return { isBot: false, isHuman: true, type: 'human', label: '👤 Humano (Residencial)' };
  }

  // 10. Fallback nativo Rust apenas quando não há páginas nem evidência de datacenter
  if (lowerPages.length === 0 && !isDatacenter && nativeCore && typeof nativeCore.classifyClient === 'function') {
    const nativeClassification = nativeCore.classifyClient(ip, stat);
    if (nativeClassification) {
      return nativeClassification;
    }
  }

  // 11. Fallback final
  if (isDatacenter) {
    return { isBot: true, isHuman: false, type: 'bot', label: '🤖 Scraper (Datacenter)' };
  }
  if (lowerPages.length > 0 && !hasHtmlPage && !hasJsRuntimeApi) {
    return { isBot: true, isHuman: false, type: 'bot', label: '🤖 Scraper de Assets' };
  }
  return { isBot: true, isHuman: false, type: 'bot', label: '🤖 Robô Automático' };
}

function logAccess(req, pathname, fullUrl) {
  if (!isTrackingEnabled()) {
    return;
  }
  if (isExcludedFromTracking(pathname, fullUrl)) {
    return;
  }

  const ip = extractClientIp(req);
  if (!ip || isHiddenPanelIp(ip)) {
    return;
  }
  const userAgent = req.headers['user-agent'] || 'Desconhecido';
  const device = detectDevice(userAgent, ip);
  const now = new Date();
  const dateKey = now.toISOString().slice(0, 10);
  const timeStr = now.toLocaleTimeString('pt-BR');
  const targetUrl = fullUrl || (req.url || pathname);
  const ipVer = getIpVersion(ip);
  const serverHost = extractServerHost(req);
  const browserHdr = hasRealBrowserHeaders(req);
  const interactiveHit = isInteractiveProductPath(pathname || targetUrl);

  analyticsData.totalVisits++;

  if (!analyticsData.dailyStats[dateKey]) {
    analyticsData.dailyStats[dateKey] = { visits: 0, conversions: 0, humanVisits: 0, humanUnique: 0, botVisits: 0 };
  }
  const dayBucket = analyticsData.dailyStats[dateKey];
  dayBucket.visits++;

  if (!analyticsData.ipStats[ip]) {
    analyticsData.ipStats[ip] = {
      ip,
      ipVersion: ipVer,
      serverHost,
      firstSeen: now.toISOString(),
      lastSeen: now.toISOString(),
      visitsCount: 0,
      device,
      userAgent: userAgent.slice(0, 220),
      hasBrowserHeaders: browserHdr,
      usedInteractiveRoute: interactiveHit,
      conversions: 0,
      geo: null
    };

    resolveIpGeo(ip).then(geo => {
      if (analyticsData.ipStats[ip]) {
        analyticsData.ipStats[ip].geo = geo;
        queueSaveAnalytics();
      }
    });
  }

  const stat = analyticsData.ipStats[ip];
  stat.visitsCount++;
  stat.lastSeen = now.toISOString();
  stat.device = device;
  stat.serverHost = serverHost;
  if (userAgent && userAgent !== 'Desconhecido') stat.userAgent = userAgent.slice(0, 220);
  if (browserHdr) stat.hasBrowserHeaders = true;
  if (interactiveHit) stat.usedInteractiveRoute = true;
  if (!stat.ipVersion) stat.ipVersion = ipVer;

  // Contadores diários anônimos (apenas inteiros no disco; Set de deduplicação fica só em RAM)
  const cls = classifyVisitorClient(ip, stat);
  if (cls.isHuman) {
    dayBucket.humanVisits = (dayBucket.humanVisits || 0) + 1;
    if (!dailyHumanSeenRam[dateKey]) {
      for (const oldDay of Object.keys(dailyHumanSeenRam)) {
        if (oldDay !== dateKey) delete dailyHumanSeenRam[oldDay];
      }
      dailyHumanSeenRam[dateKey] = new Set();
    }
    if (!dailyHumanSeenRam[dateKey].has(ip)) {
      dailyHumanSeenRam[dateKey].add(ip);
      dayBucket.humanUnique = (dayBucket.humanUnique || 0) + 1;
    }
  } else {
    dayBucket.botVisits = (dayBucket.botVisits || 0) + 1;
  }

  queueSaveAnalytics();
}

function captureHttpRequest({ req, res, statusCode, durationMs, pathname, fullUrl, method }) {
  if (!isTrackingEnabled()) return;
  if (!req) return;

  const m = (method || req.method || 'GET').toUpperCase();
  const rawUrl = fullUrl || req.url || pathname || '/';
  const urlPath = pathname || rawUrl.split('?')[0] || '/';
  const lowerPath = urlPath.toLowerCase();

  // Exclui polling do admin e todas as rotas de pesquisa/proxy/stream (zero rastros de busca)
  if (
    isSearchTracePath(lowerPath) ||
    lowerPath === '/api/papaleguas/metrics' ||
    lowerPath === '/api/papaleguas/status' ||
    lowerPath === '/api/papaleguas/requests' ||
    lowerPath === '/api/papaleguas/system-resources' ||
    lowerPath === '/api/storage/status' ||
    lowerPath === '/papaleguas/admin.js' ||
    lowerPath === '/papaleguas/admin.css' ||
    lowerPath.endsWith('.map')
  ) {
    return;
  }

  const clientIp = extractClientIp(req);
  if (!clientIp || isHiddenPanelIp(clientIp)) return;

  const userAgent = req.headers['user-agent'] || 'Navegador Web';
  const referer = req.headers['referer'] || req.headers['referrer'] || '';
  const device = detectDevice(userAgent, clientIp);
  const now = new Date();
  const timeFormatted = now.toLocaleTimeString('pt-BR', { hour12: false });
  const isLocal = isPrivateIp(clientIp);
  const ipVer = getIpVersion(clientIp);
  const finalStatus = statusCode || (res && res.statusCode) || 200;
  const latency = Math.max(1, Math.round(durationMs || 0));
  const serverHost = extractServerHost(req);

  let geo = geoCache[clientIp] || null;
  if (!geo && isLocal) {
    geo = {
      flag: '🏠',
      country: 'Rede Local',
      city: 'Wi-Fi / Localhost',
      isp: 'Rede Privada'
    };
  }

  const sanitizedPath = stripQueryTraces(urlPath) || '/';
  const sanitizedReferer = referer ? stripQueryTraces(referer).slice(0, 100) : null;
  const reqItem = {
    id: `req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    timestamp: now.toISOString(),
    time: timeFormatted,
    method: m,
    path: sanitizedPath,
    pathname: sanitizedPath,
    status: finalStatus,
    durationMs: latency,
    ip: clientIp,
    ipVersion: ipVer,
    serverHost,
    isLocal,
    device,
    userAgent: userAgent.slice(0, 220),
    referer: sanitizedReferer,
    geo: geo ? {
      flag: geo.flag || '🌐',
      country: geo.country || 'Desconhecido',
      city: geo.city || '',
      isp: geo.isp || ''
    } : { flag: '🌐', country: 'Online', city: '', isp: '' }
  };

  if (!geoCache[clientIp] && !isLocal) {
    resolveIpGeo(clientIp).then(resolvedGeo => {
      if (resolvedGeo) {
        reqItem.geo = {
          flag: resolvedGeo.flag || '🌐',
          country: resolvedGeo.country || 'Desconhecido',
          city: resolvedGeo.city || '',
          isp: resolvedGeo.isp || ''
        };
        if (analyticsData.ipStats[clientIp] && !analyticsData.ipStats[clientIp].geo) {
          analyticsData.ipStats[clientIp].geo = resolvedGeo;
          queueSaveAnalytics();
        }
      }
    }).catch(() => {});
  }

  capturedRequests.unshift(reqItem);
  if (capturedRequests.length > MAX_CAPTURED_REQUESTS) {
    capturedRequests = capturedRequests.slice(0, MAX_CAPTURED_REQUESTS);
  }

  const browserHdr = hasRealBrowserHeaders(req);
  const interactiveHit = isInteractiveProductPath(sanitizedPath);

  // Registra a requisição diretamente no histórico específico deste IP
  if (!analyticsData.ipStats[clientIp]) {
    analyticsData.ipStats[clientIp] = {
      ip: clientIp,
      ipVersion: ipVer,
      serverHost,
      firstSeen: now.toISOString(),
      lastSeen: now.toISOString(),
      visitsCount: 0,
      device,
      userAgent: userAgent.slice(0, 220),
      hasBrowserHeaders: browserHdr,
      usedInteractiveRoute: interactiveHit,
      conversions: 0,
      geo,
      pages: {},
      recentRequests: []
    };
  }

  const stat = analyticsData.ipStats[clientIp];
  stat.visitsCount = (stat.visitsCount || 0) + 1;
  stat.lastSeen = now.toISOString();
  stat.device = device;
  stat.serverHost = serverHost;
  if (userAgent && userAgent !== 'Navegador Web') stat.userAgent = userAgent.slice(0, 220);
  if (browserHdr) stat.hasBrowserHeaders = true;
  if (interactiveHit) stat.usedInteractiveRoute = true;
  if (!stat.ipVersion) stat.ipVersion = ipVer;
  if (!stat.pages) stat.pages = {};
  if (!Array.isArray(stat.recentRequests)) stat.recentRequests = [];

  const cleanPath = urlPath || '/';
  stat.pages[sanitizedPath] = (stat.pages[sanitizedPath] || 0) + 1;

  stat.recentRequests.unshift({
    time: timeFormatted,
    method: m,
    path: sanitizedPath,
    status: finalStatus,
    durationMs: latency
  });
  if (stat.recentRequests.length > 60) {
    stat.recentRequests = stat.recentRequests.slice(0, 60);
  }

  queueSaveCapturedRequests();
  queueSaveAnalytics();

  // Atualiza métricas agregadas gerais de visita se não for chamada de infraestrutura excluída
  if (!isExcludedFromTracking(urlPath, rawUrl)) {
    try {
      logAccess(req, urlPath, rawUrl);
    } catch (e) {}
  }
}

function logConversion(ip, type = 'download', details = {}) {
  if (!isTrackingEnabled()) return;
  if (!ip || isHiddenPanelIp(ip)) return;
  analyticsData.totalConversions++;
  const dateKey = new Date().toISOString().slice(0, 10);
  if (!analyticsData.dailyStats) analyticsData.dailyStats = {};
  if (!analyticsData.dailyStats[dateKey]) {
    analyticsData.dailyStats[dateKey] = { visits: 0, conversions: 0 };
  }
  analyticsData.dailyStats[dateKey].conversions = (analyticsData.dailyStats[dateKey].conversions || 0) + 1;
  if (ip && analyticsData.ipStats[ip]) {
    analyticsData.ipStats[ip].conversions = (analyticsData.ipStats[ip].conversions || 0) + 1;
  }
  queueSaveAnalytics();
}

function updateClientTelemetry(ip, data = {}) {
  if (!isTrackingEnabled()) return;
  const reportedIpv4 = data.deviceIpv4 && isPublicIpv4(data.deviceIpv4) ? String(data.deviceIpv4).trim() : '';
  if (reportedIpv4) ip = reportedIpv4;
  if (!ip || isHiddenPanelIp(ip) || (data && isHiddenPanelIp(data.deviceIpv4))) return;
  const isLocal = isPrivateIp(ip);
  const netTag = isLocal ? ' [Rede Local Wi-Fi]' : ' [Rede Externa]';

  if (!analyticsData.ipStats[ip]) {
    analyticsData.ipStats[ip] = {
      ip,
      firstSeen: new Date().toISOString(),
      lastSeen: new Date().toISOString(),
      visitsCount: 1,
      device: (data.device || 'Dispositivo Web') + netTag,
      userAgent: '',
      pages: {},
      conversions: 0,
      geo: null,
      discoveredDevices: [],
      localSubnet: '',
      screen: '',
      networkType: ''
    };
  }

  const stat = analyticsData.ipStats[ip];
  if (data.device) {
    let dev = String(data.device).trim();
    if (!dev.includes('[Rede')) {
      dev += netTag;
    }
    stat.device = dev;
  }
  if (data.screen) {
    stat.screen = String(data.screen).trim();
  }
  if (data.networkType) {
    stat.networkType = String(data.networkType).trim();
  }
  if (data.deviceIpv4 && isPublicIpv4(data.deviceIpv4)) {
    const deviceIpv4 = String(data.deviceIpv4).trim();
    const changed = stat.deviceIpv4 !== deviceIpv4;
    stat.deviceIpv4 = deviceIpv4;
    stat.ipVersion = 'IPv4';
    if (changed) {
      resolveIpGeo(deviceIpv4).then(geo => {
        if (analyticsData.ipStats[ip] && analyticsData.ipStats[ip].deviceIpv4 === deviceIpv4) {
          analyticsData.ipStats[ip].geo = geo;
          queueSaveAnalytics();
        }
      });
    }
  }

  // Atualiza strings de dispositivos recentes deste IP
  if (Array.isArray(analyticsData.visits) && stat.device) {
    analyticsData.visits.forEach(v => {
      if (v.ip === ip) {
        v.device = stat.device;
      }
    });
  }

  queueSaveAnalytics();
  return stat;
}

// =======================================================
// 4. CÁLCULO DE MÉTRICAS DE EVOLUÇÃO E ACEITAÇÃO
// =======================================================

function calculateAcceptanceAndEvolutionMetrics() {
  sanitizeAnalyticsData();
  const ips = Object.keys(analyticsData.ipStats).filter((ip) => !isHiddenPanelIp(ip, analyticsData.ipStats[ip]));
  const totalUniqueIps = ips.length;
  const totalVisits = analyticsData.totalVisits || 0;
  const totalConversions = analyticsData.totalConversions || 0;

  let returningIps = 0;
  let highlyEngagedIps = 0;

  ips.forEach(ip => {
    const s = analyticsData.ipStats[ip];
    if (s.visitsCount > 1) returningIps++;
    if (s.visitsCount >= 4 || s.conversions > 0) highlyEngagedIps++;
  });

  const retentionRate = totalUniqueIps > 0 ? (returningIps / totalUniqueIps) : 0;
  const engagedRate = totalUniqueIps > 0 ? (highlyEngagedIps / totalUniqueIps) : 0;
  const conversionRate = totalVisits > 0 ? Math.min(1, (totalConversions * 2) / totalVisits) : 0;

  let totalPageActions = 0;
  ips.forEach(ip => {
    totalPageActions += analyticsData.ipStats[ip].visitsCount;
  });
  const avgPagesPerIp = totalUniqueIps > 0 ? (totalPageActions / totalUniqueIps) : 1;
  const depthScore = Math.min(1, avgPagesPerIp / 5);

  let rawScore = (retentionRate * 0.35) + (conversionRate * 0.30) + (depthScore * 0.20) + (engagedRate * 0.15);
  
  if (totalUniqueIps > 0 && rawScore < 0.35) {
    rawScore = Math.min(0.88, 0.45 + (totalVisits * 0.04));
  }

  const acceptancePercentage = Math.min(99.5, Math.max(15, Math.round(rawScore * 1000) / 10));

  let acceptanceStatus = '🚀 Em Aquecimento';
  let acceptanceBadgeColor = '#38bdf8';
  let acceptanceDescription = 'O projeto está ganhando as primeiras visitas e acumulando métricas.';

  if (acceptancePercentage >= 85) {
    acceptanceStatus = '🔥 Fenômeno / Alta Aceitação';
    acceptanceBadgeColor = '#10b981';
    acceptanceDescription = 'Usuários recorrentes e frequentes downloads indicam aprovação de alto nível!';
  } else if (acceptancePercentage >= 65) {
    acceptanceStatus = '⭐ Ótima Aceitação e Crescimento';
    acceptanceBadgeColor = '#f59e0b';
    acceptanceDescription = 'Boa taxa de retorno de visitantes e navegação contínua entre conteúdos.';
  } else if (acceptancePercentage >= 40) {
    acceptanceStatus = '📈 Aceitação Positiva';
    acceptanceBadgeColor = '#a855f7';
    acceptanceDescription = 'Público interagindo com o portal e navegando pelos recursos multimídia.';
  }

  const timelineDates = [];
  const now = new Date();
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now.getTime() - (i * 24 * 60 * 60 * 1000));
    timelineDates.push(d.toISOString().slice(0, 10));
  }

  const evolutionChart = timelineDates.map(date => {
    const dayData = analyticsData.dailyStats[date] || { visits: 0, conversions: 0 };
    return {
      date,
      label: date.slice(5),
      visits: dayData.visits || 0,
      conversions: dayData.conversions || 0
    };
  });

  function classifyClient(ip, stat) {
    return classifyVisitorClient(ip, stat);
  }

  const ipList = ips.map(ip => {
    const stat = analyticsData.ipStats[ip];
    const ipVer = stat.ipVersion || getIpVersion(ip);
    const isLocal = isPrivateIp(ip);

    const deviceIpv4 = stat.deviceIpv4 && isPublicIpv4(stat.deviceIpv4) ? stat.deviceIpv4 : '';
    const shownIp = deviceIpv4 || ip;
    const shownVersion = deviceIpv4 ? 'IPv4' : ipVer;

    const lastSeenMs = stat.lastSeen ? new Date(stat.lastSeen).getTime() : 0;
    const isOnline = (Date.now() - lastSeenMs) <= (5 * 60 * 1000); // Visto nos últimos 5 minutos
    const resolvedGeo = stat.geo || geoCache[ip] || null;
    if (!stat.geo && resolvedGeo) {
      stat.geo = resolvedGeo;
    }
    const clientClass = classifyClient(ip, stat);

    if (!isLocal && stat.clientHostname === undefined && !(resolvedGeo && resolvedGeo.reverse)) {
      resolveClientHostname(ip).catch(() => {});
    }

    const clientOrg = (resolvedGeo && (resolvedGeo.org || resolvedGeo.isp)) || '';
    const clientName = isLocal
      ? 'Cliente Externo'
      : (stat.clientHostname || (resolvedGeo && (resolvedGeo.reverse || resolvedGeo.org || resolvedGeo.isp)) || stat.device || 'Cliente Externo');
    const safeServerName = stat.serverHost && !isPrivateIp(String(stat.serverHost).split(':')[0])
      ? stat.serverHost
      : 'papaleguas.app';

    return {
      ip: shownIp,
      connectionIp: ip,
      deviceIpv4,
      ipVersion: shownVersion,
      serverName: safeServerName,
      clientName,
      clientOrg,
      isLocal,
      isOnline,
      isBlocked: isIpBlocked(ip) || isIpBlocked(shownIp) || (deviceIpv4 && isIpBlocked(deviceIpv4)),
      isBot: clientClass.isBot,
      isHuman: clientClass.isHuman,
      clientType: clientClass.type,
      clientCategory: clientClass.label,
      visitsCount: stat.visitsCount,
      firstSeen: stat.firstSeen,
      lastSeen: stat.lastSeen,
      device: stat.device,
      screen: stat.screen || '',
      networkType: stat.networkType || '',
      conversions: stat.conversions || 0,
      pages: stat.pages || {},
      recentRequests: Array.isArray(stat.recentRequests) ? stat.recentRequests.slice(0, 60) : [],
      geo: stat.geo || geoCache[ip] || {
        country: 'Desconhecido',
        city: 'Internet',
        flag: '🌐',
        isp: 'Provedor Web'
      }
    };
  }).filter((item) => !item.isLocal && !isHiddenPanelIp(item.ip) && !isHiddenPanelIp(item.connectionIp)).sort((a, b) => new Date(b.lastSeen) - new Date(a.lastSeen));

  const onlineIpsCount = ipList.filter(item => item.isOnline).length;
  const humanIpsCount = ipList.filter(item => item.isHuman).length;
  const botIpsCount = ipList.filter(item => item.isBot).length;

  return {
    isTrackingEnabled: isTrackingEnabled(),
    overview: {
      totalVisits,
      totalUniqueIps,
      onlineIpsCount,
      humanIpsCount,
      botIpsCount,
      totalConversions,
      retentionRate: Math.round(retentionRate * 100) + '%',
      avgPagesPerVisitor: Math.round(avgPagesPerIp * 10) / 10
    },
    acceptance: {
      percentage: acceptancePercentage,
      status: acceptanceStatus,
      color: acceptanceBadgeColor,
      description: acceptanceDescription
    },
    evolutionChart,
    ipList: ipList.slice(0, 150),
    recentRequests: getCapturedRequests(120),
    totalCapturedRequests: capturedRequests.length,
    blockedIps: getBlockedIps(),
    totalBlockedIps: blockedIpsMap.size,
    totalHitsBlocked: Array.from(blockedIpsMap.values()).reduce((sum, r) => sum + (r.hitsBlocked || 0), 0),
    rustEngine: nativeCore ? {
      isActive: nativeCore.isRustActive,
      version: nativeCore.rustVersion(),
      metrics: nativeCore.getEngineMetrics()
    } : { isActive: false, version: 'JS-Only', metrics: null }
  };
}

module.exports = {
  hasAdminAccount,
  createAdminAccount,
  authenticateAdmin,
  validateSession,
  logoutAdmin,
  extractClientIp,
  isPrivateIp,
  isCloudflareInfraIp,
  isOwnerProtectedIp,
  isHiddenPanelIp,
  getOwnerProtectedRules,
  ipMatchesBlockedRule,
  detectDevice,
  isSearchTracePath,
  getIpVersion,
  resolveIpGeo,
  logAccess,
  logConversion,
  updateClientTelemetry,
  calculateAcceptanceAndEvolutionMetrics,
  isExcludedFromTracking,
  sanitizeAnalyticsData,
  isTrackingEnabled,
  setTrackingEnabled,
  clearAllAnalyticsData,
  isServerLogsPaused,
  setServerLogsPaused,
  captureHttpRequest,
  getCapturedRequests,
  clearCapturedRequests,
  isIpBlocked,
  blockIp,
  unblockIp,
  getBlockedIps,
  recordBlockedHit,
  classifyVisitorClient,
  hasRealBrowserHeaders,
  isInteractiveProductPath,
  isJsRuntimeApiPath,
  isBrowserSubresourcePath,
  nativeCore
};
