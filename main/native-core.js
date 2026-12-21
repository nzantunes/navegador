/**
 * Papaléguas Native Engine Bridge v2.0 (Rust + Node-API)
 * Fornece aceleração nativa em Rust para:
 * - Motor de Busca e Indexador Próprio (BM25 + Inverted Index em memória + persistência)
 * - Extrator ultrarrápido de metadados HTML e links Web / .onion (Spider/Crawler)
 * - Sanitizador de URLs anti-rastreamento (remove utm_*, fbclid, gclid, etc.)
 * - Bloqueador de domínios de anúncios e trackers em nanossegundos
 * - Classificador Bot vs Humano e Token Bucket Rate Limiter
 */

const path = require('path');
const fs = require('fs');
const net = require('net');
const dns = require('dns');
let pplRuntime = null;
try { pplRuntime = require('../papaleguas-lang/runtime'); } catch (e) {}
function getPplMod(name) {
  return pplRuntime && typeof pplRuntime.loadNativeModule === 'function' ? pplRuntime.loadNativeModule(name) : null;
}

const OS_META_TABLE = {
  ios: { osId: 'ios', osName: 'iPhone / iPad (iOS)', shortLabel: 'Baixar App iOS', icon: '🍎', downloadUrl: '/download/app?os=ios', fileName: 'Papaleguas-iOS.mobileconfig', badge: 'WebClip Nativo iOS • Tela Cheia', isMobile: true },
  android: { osId: 'android', osName: 'Android (Smartphone / Tablet / TV)', shortLabel: 'Baixar App Android', icon: '🤖', downloadUrl: '/download/app?os=android', fileName: 'Papaleguas-Android-Installer.html', badge: 'App Nativo Android • Sem Anúncios', isMobile: true },
  linux: { osId: 'linux', osName: 'Linux (Ubuntu / Debian / Mint / 64-bit)', shortLabel: 'Baixar p/ Linux', icon: '🐧', downloadUrl: '/download/app?os=linux', fileName: 'instalar-papaleguas-linux.sh', badge: 'Instalador Nativo Linux', isMobile: false },
  macos: { osId: 'macos', osName: 'macOS (Apple Silicon / Intel)', shortLabel: 'Baixar p/ macOS', icon: '🍏', downloadUrl: '/download/app?os=macos', fileName: 'Instalar-Papaleguas-Mac.command', badge: 'Instalador Nativo macOS', isMobile: false },
  windows: { osId: 'windows', osName: 'Windows 10 / 11 (64-bit)', shortLabel: 'Baixar p/ Windows', icon: '🪟', downloadUrl: '/download/app?os=windows', fileName: 'Instalar-Papaleguas-Windows.cmd', badge: 'Instalador Desktop Windows', isMobile: false }
};

let rustCore = null;
let isRustActive = false;

const INDEX_FILE_PATH = path.join(__dirname, '..', 'papaleguas', 'data', 'rust_search_index.json');
const INDEX_PPLZ_PATH = path.join(__dirname, '..', 'papaleguas', 'data', 'rust_search_index.pplz');
let externalStorage = null;
try { externalStorage = require('./external-storage'); } catch (e) {}

try {
  const binaryPath = path.join(__dirname, '..', 'papaleguas-core', 'papaleguas_core.node');
  if (fs.existsSync(binaryPath)) {
    rustCore = require(binaryPath);
    isRustActive = true;
    console.log('[RUST ENGINE] ⚡ Motor nativo Papaléguas Core ativo e operacional:', rustCore.rustVersion());
    if (typeof rustCore.loadSearchIndex === 'function') {
      try {
        const dir = path.dirname(INDEX_FILE_PATH);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        // Se existir índice compactado PPLZ (4x menor) e não houver JSON local, restaura via C11 PPLZ instantaneamente!
        if (!fs.existsSync(INDEX_FILE_PATH) && fs.existsSync(INDEX_PPLZ_PATH)) {
          const zMod = getPplMod('ppl_compress');
          if (zMod && typeof zMod.decompress_file === 'function') {
            zMod.decompress_file(INDEX_PPLZ_PATH, INDEX_FILE_PATH);
          }
        }
        if (fs.existsSync(INDEX_FILE_PATH)) {
          const loaded = rustCore.loadSearchIndex(INDEX_FILE_PATH);
          if (loaded > 0) {
            console.log(`[RUST ENGINE] 📚 Índice de busca próprio carregado: ${loaded} páginas prontas em memória.`);
          }
        }
      } catch (err) {}
    }
  } else {
    console.warn('[RUST ENGINE] Binário nativo não encontrado em:', binaryPath, '- operando com fallback JS.');
  }
} catch (e) {
  console.warn('[RUST ENGINE] Falha ao inicializar módulo nativo Rust:', e.message, '- operando com fallback JS.');
  rustCore = null;
  isRustActive = false;
}

// -------------------------------------------------------------
// Fallback JavaScript puro se o Rust não estiver disponível + Normalização IP/SSRF
// -------------------------------------------------------------
function parseNonCanonicalIpv4(host) {
  const s = String(host || '').trim().toLowerCase();
  if (!/^(?:0x[0-9a-f]+|0[0-7]*|[1-9]\d*)(?:\.(?:0x[0-9a-f]+|0[0-7]*|[1-9]\d*)){0,3}$/.test(s)) {
    return null;
  }
  const parts = s.split('.');
  const nums = [];
  for (const part of parts) {
    let val;
    if (part.startsWith('0x')) val = parseInt(part.slice(2), 16);
    else if (part.length > 1 && part.startsWith('0')) val = parseInt(part.slice(1), 8);
    else val = parseInt(part, 10);
    if (!Number.isFinite(val) || val < 0 || val > 0xffffffff) return null;
    nums.push(val);
  }
  let a, b, c, d;
  if (nums.length === 1) {
    const v = nums[0];
    a = (v >>> 24) & 255; b = (v >>> 16) & 255; c = (v >>> 8) & 255; d = v & 255;
  } else if (nums.length === 2) {
    if (nums[0] > 255 || nums[1] > 0xffffff) return null;
    a = nums[0]; b = (nums[1] >>> 16) & 255; c = (nums[1] >>> 8) & 255; d = nums[1] & 255;
  } else if (nums.length === 3) {
    if (nums[0] > 255 || nums[1] > 255 || nums[2] > 0xffff) return null;
    a = nums[0]; b = nums[1]; c = (nums[2] >>> 8) & 255; d = nums[2] & 255;
  } else {
    if (nums.some((n) => n > 255)) return null;
    [a, b, c, d] = nums;
  }
  return `${a}.${b}.${c}.${d}`;
}

function parseIpv6Groups(ip) {
  if (!net.isIPv6(ip)) return null;
  const halves = ip.split('::');
  if (halves.length > 2) return null;
  const parseSide = (side) => {
    if (!side) return [];
    const tokens = side.split(':');
    const out = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.includes('.')) {
        if (i !== tokens.length - 1) return null;
        const m = tok.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
        if (!m) return null;
        const oct = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
        if (oct.some((n) => n > 255)) return null;
        out.push((oct[0] << 8) | oct[1], (oct[2] << 8) | oct[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(tok)) return null;
        out.push(parseInt(tok, 16));
      }
    }
    return out;
  };
  const left = parseSide(halves[0]);
  if (!left) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const right = parseSide(halves[1]);
  if (!right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...Array(missing).fill(0), ...right];
}

function isPrivateIpv4Canonical(ipv4) {
  const m = String(ipv4 || '').match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const a = Number(m[1]), b = Number(m[2]), c = Number(m[3]), d = Number(m[4]);
  if (a > 255 || b > 255 || c > 255 || d > 255) return false;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a >= 224) return true; // Multicast (224/4) & reservado/broadcast (240/4)
  const shield = getPplMod('shield_guard');
  if (shield && typeof shield.is_private_ip === 'function') {
    return Boolean(shield.is_private_ip(ipv4));
  }
  return false;
}

function isPrivateOrReservedIpv6(ip) {
  const groups = parseIpv6Groups(ip);
  if (!groups) return true;
  if (groups.every((g) => g === 0)) return true; // ::
  if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return true; // ::1
  const isV4Mapped = groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff;
  const isV4Compat = groups.slice(0, 6).every((g) => g === 0) && (groups[6] !== 0 || groups[7] !== 0);
  if (isV4Mapped || isV4Compat) {
    const v4 = `${groups[6] >> 8}.${groups[6] & 255}.${groups[7] >> 8}.${groups[7] & 255}`;
    return isPrivateIpv4Canonical(v4);
  }
  if ((groups[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 (ULA)
  if ((groups[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 (Link-local)
  if ((groups[0] & 0xff00) === 0xff00) return true; // ff00::/8 (Multicast)
  const shield = getPplMod('shield_guard');
  if (shield && typeof shield.is_private_ip === 'function') {
    return Boolean(shield.is_private_ip(ip));
  }
  return false;
}

function normalizeProxyHostname(host) {
  return String(host || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/%[^/\s]+$/, '')
    .replace(/\.+$/, '');
}

function extractEmbeddedAliasIp(clean) {
  const m = clean.match(/^(?:.+\.)?(nip\.io|sslip\.io|xip\.io)$/i);
  if (!m) return null;
  const prefix = clean.slice(0, clean.length - m[1].length - 1);
  if (!prefix) return null;
  const dotted = prefix.match(/(?:^|[.-])(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (dotted) return dotted[1];
  const dashed = prefix.match(/(?:^|[.-])(\d{1,3}-\d{1,3}-\d{1,3}-\d{1,3})$/);
  if (dashed) return dashed[1].replace(/-/g, '.');
  const hex8 = prefix.match(/(?:^|[.-])([0-9a-f]{8})$/i);
  if (hex8) {
    const n = parseInt(hex8[1], 16);
    if (Number.isFinite(n)) {
      return `${(n >>> 24) & 255}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`;
    }
  }
  return null;
}

function isInternalHostname(clean) {
  if (!clean || clean.length > 253 || /[\s@/\\]/.test(clean)) return true;
  if (
    clean === 'localhost' ||
    clean === 'home.arpa' ||
    clean === 'localtest.me' ||
    clean === 'lvh.me' ||
    clean === 'vcap.me' ||
    clean === 'localh.st' ||
    clean === 'ip6-localhost' ||
    clean === 'ip6-loopback' ||
    clean.endsWith('.localhost') ||
    clean.endsWith('.local') ||
    clean.endsWith('.internal') ||
    clean.endsWith('.localdomain') ||
    clean.endsWith('.home.arpa') ||
    clean.endsWith('.localtest.me') ||
    clean.endsWith('.lvh.me') ||
    clean.endsWith('.vcap.me') ||
    clean.endsWith('.localh.st')
  ) {
    return true;
  }
  const aliasIp = extractEmbeddedAliasIp(clean);
  if (aliasIp && jsIsPrivateIp(aliasIp)) return true;
  return false;
}

function jsIsPrivateIp(ip) {
  if (!ip) return false;
  const clean = normalizeProxyHostname(ip).replace(/^::ffff:/, '');
  if (clean === 'localhost') return true;
  if (net.isIPv6(clean)) return isPrivateOrReservedIpv6(clean);
  const v4 = parseNonCanonicalIpv4(clean);
  if (v4) return isPrivateIpv4Canonical(v4);
  return false;
}

const jsTokenBucket = new Map();
function jsCheckRateLimit(ip, maxBurst = 120, refillPerSec = 20) {
  const now = Date.now();
  if (jsTokenBucket.size > 2000) {
    jsTokenBucket.clear();
  }
  let bucket = jsTokenBucket.get(ip);
  if (!bucket) {
    bucket = { tokens: maxBurst, last: now };
    jsTokenBucket.set(ip, bucket);
  }
  const elapsedSec = (now - bucket.last) / 1000;
  bucket.tokens = Math.min(maxBurst, bucket.tokens + elapsedSec * refillPerSec);
  bucket.last = now;
  if (bucket.tokens >= 1) {
    bucket.tokens -= 1;
    return true;
  }
  return false;
}

let pendingSaveTimer = null;
function scheduleIndexSave() {
  if (!isRustActive || !rustCore || typeof rustCore.saveSearchIndex !== 'function') return;
  if (pendingSaveTimer) return;
  pendingSaveTimer = setTimeout(() => {
    pendingSaveTimer = null;
    try {
      const dir = path.dirname(INDEX_FILE_PATH);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      rustCore.saveSearchIndex(INDEX_FILE_PATH);
      const zMod = getPplMod('ppl_compress');
      if (zMod && typeof zMod.compress_file === 'function') {
        const r = JSON.parse(String(zMod.compress_file(INDEX_FILE_PATH, INDEX_PPLZ_PATH) || '{}'));
        if (r && r.ok && externalStorage) {
          externalStorage.mirrorFileToExternal(INDEX_PPLZ_PATH, 'backups');
        }
      }
    } catch (e) {}
  }, 5000);
  if (typeof pendingSaveTimer.unref === 'function') pendingSaveTimer.unref();
}

// -------------------------------------------------------------
// API Exportada com Aceleração Rust v2.0
// -------------------------------------------------------------
module.exports = {
  isRustActive,
  INDEX_FILE_PATH,

  rustVersion() {
    return isRustActive && rustCore ? rustCore.rustVersion() : 'Papaleguas JS Core (Fallback)';
  },

  getEngineMetrics() {
    if (isRustActive && rustCore) {
      try {
        return rustCore.getEngineMetrics();
      } catch (e) {}
    }
    return {
      version: 'JS-Fallback',
      active_rate_limit_entries: jsTokenBucket.size,
      blocked_tracker_domains_count: 0,
      rust_uptime_secs: 0,
      indexed_documents_count: 0,
      indexed_terms_count: 0,
      cleaned_urls_count: 0,
      queries_served_count: 0
    };
  },

  isPrivateIp(ip) {
    const clean = normalizeProxyHostname(ip);
    if (!clean) return false;
    if (clean === 'localhost') return true;
    if (net.isIPv6(clean)) return isPrivateOrReservedIpv6(clean);
    const v4 = parseNonCanonicalIpv4(clean);
    if (v4) return isPrivateIpv4Canonical(v4);
    if (isRustActive && rustCore && !clean.includes('.')) {
      try {
        return Boolean(rustCore.isPrivateIp(clean));
      } catch (e) {}
    }
    return false;
  },

  isSafeProxyHost(host) {
    const clean = normalizeProxyHostname(host);
    if (isInternalHostname(clean)) return false;
    if (net.isIPv6(clean)) return !isPrivateOrReservedIpv6(clean);
    const v4 = parseNonCanonicalIpv4(clean);
    if (v4) return !isPrivateIpv4Canonical(v4);
    // Domínios públicos (ex.: fdroid.org, fcbarcelona.com) não devem ser tratados como prefixo IPv6 ULA fc*/fd*
    return true;
  },

  resolveAndValidateProxyHost(host, opts = {}) {
    const clean = normalizeProxyHostname(host);
    if (!this.isSafeProxyHost(clean)) {
      return Promise.resolve({ ok: false, reason: 'blocked_host', addresses: [] });
    }
    const ipType = net.isIP(clean);
    if (ipType) {
      return Promise.resolve({ ok: true, isIpLiteral: true, addresses: [{ address: clean, family: ipType }] });
    }
    const v4Canonical = parseNonCanonicalIpv4(clean);
    if (v4Canonical) {
      return Promise.resolve({ ok: true, isIpLiteral: true, addresses: [{ address: v4Canonical, family: 4 }] });
    }
    if (opts && opts.skipDns) {
      return Promise.resolve({ ok: true, dnsSkipped: true, addresses: [] });
    }
    const timeoutMs = Math.max(300, Math.min(8000, Number((opts && opts.timeoutMs) || 2500)));
    const lookupFn = (opts && typeof opts.lookup === 'function') ? opts.lookup : dns.lookup;
    return new Promise((resolve) => {
      let settled = false;
      const done = (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(res);
      };
      const timer = setTimeout(() => {
        if (opts && opts.failClosedOnDnsError) {
          done({ ok: false, reason: 'dns_timeout', addresses: [] });
        } else {
          done({ ok: true, dnsUnresolved: true, addresses: [] });
        }
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      try {
        lookupFn(clean, { all: true }, (err, addrs) => {
          if (err || !Array.isArray(addrs) || addrs.length === 0) {
            if (opts && opts.failClosedOnDnsError) {
              return done({ ok: false, reason: 'dns_error', error: err ? (err.code || err.message) : 'empty', addresses: [] });
            }
            return done({ ok: true, dnsUnresolved: true, addresses: [] });
          }
          for (const a of addrs) {
            if (a && a.address && this.isPrivateIp(a.address)) {
              return done({ ok: false, reason: 'private_dns_ip', ip: a.address, addresses: addrs });
            }
          }
          return done({ ok: true, addresses: addrs });
        });
      } catch (e) {
        if (opts && opts.failClosedOnDnsError) {
          done({ ok: false, reason: 'dns_error', error: e.message, addresses: [] });
        } else {
          done({ ok: true, dnsUnresolved: true, addresses: [] });
        }
      }
    });
  },

  createSafeSocketLookup(baseLookup = dns.lookup) {
    const self = this;
    return function safeSocketLookup(hostname, options, callback) {
      let opts = options;
      let cb = callback;
      if (typeof opts === 'function') {
        cb = opts;
        opts = {};
      }
      if (!self.isSafeProxyHost(hostname)) {
        const err = new Error(`SSRF_BLOCKED_HOST:${hostname}`);
        err.code = 'ERR_SSRF_BLOCKED';
        return cb(err);
      }
      const lookupOpts = {
        all: true,
        family: (opts && typeof opts.family === 'number') ? opts.family : 0
      };
      if (opts && opts.hints !== undefined) lookupOpts.hints = opts.hints;
      baseLookup(hostname, lookupOpts, (err, addrs) => {
        if (err) return cb(err);
        if (!Array.isArray(addrs) || addrs.length === 0) {
          const nf = new Error(`ENOTFOUND:${hostname}`);
          nf.code = 'ENOTFOUND';
          return cb(nf);
        }
        for (const a of addrs) {
          if (a && a.address && self.isPrivateIp(a.address)) {
            const blocked = new Error(`SSRF_BLOCKED_IP:${a.address}`);
            blocked.code = 'ERR_SSRF_BLOCKED';
            return cb(blocked);
          }
        }
        if (opts && opts.all) return cb(null, addrs);
        return cb(null, addrs[0].address, addrs[0].family);
      });
    };
  },

  isTrackerOrAd(url) {
    const lower = String(url || '').toLowerCase();
    const urlFilter = getPplMod('url_filter');
    if (urlFilter && typeof urlFilter.is_ad_domain_or_keyword === 'function' && urlFilter.is_ad_domain_or_keyword(lower)) {
      return true;
    }
    if (isRustActive && rustCore) {
      try {
        return Boolean(rustCore.isTrackerOrAd(String(url || '')));
      } catch (e) {}
    }
    return lower.includes('doubleclick.net') || lower.includes('google-analytics.com') || lower.includes('adnxs.com') || lower.includes('criteo.com');
  },

  stripTrackingParams(url) {
    let cleaned = String(url || '');
    if (isRustActive && rustCore && typeof rustCore.stripTrackingParams === 'function') {
      try {
        cleaned = rustCore.stripTrackingParams(cleaned) || cleaned;
      } catch (e) {}
    }
    if (cleaned.includes('?')) {
      try {
        const parsed = new URL(cleaned);
        const dropRe = /^(utm_[a-z0-9_]+|fbclid|gclid|dclid|msclkid|yclid|mc_cid|mc_eid|_ga|_gl|igshid|twclid|ttclid)$/i;
        let changed = false;
        for (const key of Array.from(parsed.searchParams.keys())) {
          if (dropRe.test(key)) {
            parsed.searchParams.delete(key);
            changed = true;
          }
        }
        if (changed) cleaned = parsed.toString();
      } catch (e) {}
    }
    return cleaned;
  },

  cleanHtmlText(html) {
    const raw = String(html || '');
    const rankMod = getPplMod('search_rank');
    if (rankMod && typeof rankMod.sanitize_text === 'function' && raw.length <= 4000) {
      return String(rankMod.sanitize_text(raw) || '');
    }
    if (isRustActive && rustCore && typeof rustCore.cleanHtmlText === 'function') {
      try {
        return rustCore.cleanHtmlText(raw);
      } catch (e) {}
    }
    return raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  },

  extractPageMetadataAndLinks(baseUrl, html) {
    if (isRustActive && rustCore && typeof rustCore.extractPageMetadataAndLinks === 'function') {
      try {
        const res = rustCore.extractPageMetadataAndLinks(String(baseUrl || ''), String(html || ''));
        scheduleIndexSave();
        return res;
      } catch (e) {}
    }
    return { title: '', description: '', textExcerpt: '', links: [], onionLinks: [] };
  },

  indexDocument(url, title, snippet = '', extraBody = '', category = 'web') {
    if (isRustActive && rustCore && typeof rustCore.indexDocument === 'function') {
      try {
        const ok = Boolean(rustCore.indexDocument(
          String(url || ''),
          String(title || ''),
          String(snippet || ''),
          String(extraBody || ''),
          String(category || 'web')
        ));
        if (ok) scheduleIndexSave();
        return ok;
      } catch (e) {}
    }
    return false;
  },

  indexDocumentsBatch(docs) {
    if (isRustActive && rustCore && typeof rustCore.indexDocumentsBatch === 'function' && Array.isArray(docs) && docs.length > 0) {
      try {
        const payload = JSON.stringify(docs.map((d) => ({
          url: String(d.url || ''),
          title: String(d.title || ''),
          snippet: String(d.snippet || ''),
          source: String(d.source || 'web')
        })));
        const count = rustCore.indexDocumentsBatch(payload);
        if (count > 0) scheduleIndexSave();
        return count;
      } catch (e) {}
    }
    return 0;
  },

  searchLocalIndex(query, limit = 25, onlyOnion = false) {
    if (isRustActive && rustCore && typeof rustCore.searchLocalIndex === 'function') {
      try {
        const max = Math.max(1, Number(limit) || 25);
        const wantOnion = Boolean(onlyOnion);
        const fetchLimit = wantOnion ? max : Math.min(100, max * 2);
        const raw = rustCore.searchLocalIndex(String(query || ''), fetchLimit, wantOnion) || [];
        const isOnion = (u) => /(?:^|\/\/|[./])[^/]*\.onion(?:[/:?#]|$)/i.test(String(u || ''));
        return raw
          .filter((h) => h && h.url && (wantOnion ? isOnion(h.url) : !isOnion(h.url)))
          .slice(0, max);
      } catch (e) {}
    }
    return [];
  },

  saveSearchIndexNow() {
    if (isRustActive && rustCore && typeof rustCore.saveSearchIndex === 'function') {
      try {
        const dir = path.dirname(INDEX_FILE_PATH);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        return Boolean(rustCore.saveSearchIndex(INDEX_FILE_PATH));
      } catch (e) {}
    }
    return false;
  },

  detectOsPlatform(userAgent = '', secChPlatform = '') {
    const ua = String(userAgent || '').toLowerCase();
    const secCh = String(secChPlatform || '').toLowerCase();
    const urlFilter = getPplMod('url_filter');
    if (urlFilter && typeof urlFilter.detect_os === 'function') {
      const osId = String(urlFilter.detect_os(ua, secCh) || 'windows');
      return OS_META_TABLE[osId] || OS_META_TABLE.windows;
    }
    if (isRustActive && rustCore && typeof rustCore.detectOsPlatform === 'function') {
      try {
        return rustCore.detectOsPlatform(String(userAgent || ''), String(secChPlatform || ''));
      } catch (e) {}
    }
    if (/iphone|ipad|ipod/.test(ua)) return OS_META_TABLE.ios;
    if (/android/.test(ua)) return OS_META_TABLE.android;
    if (/linux|x11|ubuntu/.test(ua)) return OS_META_TABLE.linux;
    return OS_META_TABLE.windows;
  },

  checkRateLimit(ip, maxBurst = 120, refillPerSec = 20) {
    if (isRustActive && rustCore) {
      try {
        return Boolean(rustCore.checkRateLimit(String(ip || ''), maxBurst, refillPerSec));
      } catch (e) {}
    }
    return jsCheckRateLimit(ip, maxBurst, refillPerSec);
  },

  classifyClient(ip, stat) {
    if (isRustActive && rustCore && stat) {
      try {
        const pagesJson = JSON.stringify(Object.keys(stat.pages || {}));
        const hasLanOrScreen = Boolean(
          stat.deviceLanIpv4 ||
          stat.screen ||
          (Array.isArray(stat.discoveredDevices) && stat.discoveredDevices.length > 0)
        );
        const isLocal = isRustActive ? rustCore.isPrivateIp(String(ip || '')) : jsIsPrivateIp(ip);
        
        const res = rustCore.classifyClient(
          String(ip || ''),
          String(stat.userAgent || ''),
          String(stat.device || ''),
          pagesJson,
          isLocal,
          hasLanOrScreen
        );

        return {
          isBot: Boolean(res.isBot),
          isHuman: Boolean(res.isHuman),
          type: res.clientType,
          label: res.label,
          riskScore: res.riskScore || 0
        };
      } catch (e) {
        // Fallback para lógica JS em caso de erro de serialização
      }
    }

    return null;
  }
};
