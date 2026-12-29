/**
 * Cache LRU (Least Recently Used) compatível com a interface Map.
 * Evita crescimento ilimitado de memória em servidores 24/7 e promove itens acessados.
 * Integrado ao Motor PPL (agent_intent + hw_probe + search_index).
 */
const crypto = require('crypto');
let pplRuntime = null;
try { pplRuntime = require('../papaleguas-lang/runtime'); } catch (e) {}
let externalStorage = null;
try { externalStorage = require('./external-storage'); } catch (e) {}

function getAgentIntentPpl() {
  try { return pplRuntime ? pplRuntime.loadNativeModule('agent_intent') : null; } catch (e) { return null; }
}

function getHwProbePpl() {
  try { return pplRuntime ? pplRuntime.loadNativeModule('hw_probe') : null; } catch (e) { return null; }
}

function getPplCompressPpl() {
  try { return pplRuntime ? pplRuntime.loadNativeModule('ppl_compress') : null; } catch (e) { return null; }
}

const PPLZ_MIN_COMPRESS_BYTES = 2048;
const PPLZ_DISK_SPILL_BYTES = 16384; // Objetos >= 16 KB também recebem camada L3 em disco/HD Externo compactada em PPLZ!
const PPLZ_MAX_RAW_KEY_LEN = 180;
let nextCacheInstanceId = 1;

function buildCompressedCacheKey(cacheNs, key) {
  const raw = String(key);
  if (raw.length <= PPLZ_MAX_RAW_KEY_LEN && !raw.includes('\0')) {
    return cacheNs + raw;
  }
  const digest = crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16);
  const safePrefix = raw.slice(0, 140).replace(/\0/g, '_');
  return `${cacheNs}${safePrefix}#${digest}`;
}

function isSafeJsonValue(val, depth = 0) {
  if (depth > 8) return false;
  if (val === null || val === undefined) return true;
  const t = typeof val;
  if (t === 'string' || t === 'number' || t === 'boolean') return true;
  if (t !== 'object') return false;
  if (Buffer.isBuffer(val) || val instanceof Uint8Array || val instanceof Date || val instanceof RegExp || val instanceof Map || val instanceof Set) {
    return false;
  }
  if (Array.isArray(val)) {
    const sample = Math.min(val.length, 32);
    for (let i = 0; i < sample; i++) {
      if (!isSafeJsonValue(val[i], depth + 1)) return false;
    }
    return true;
  }
  const proto = Object.getPrototypeOf(val);
  if (proto !== Object.prototype && proto !== null) return false;
  const keys = Object.keys(val);
  const sample = Math.min(keys.length, 32);
  for (let i = 0; i < sample; i++) {
    if (!isSafeJsonValue(val[keys[i]], depth + 1)) return false;
  }
  return true;
}

function getPplzCacheStats() {
  const zMod = getPplCompressPpl();
  if (!zMod || typeof zMod.stats_json !== 'function') return null;
  try { return JSON.parse(String(zMod.stats_json() || '{}')); } catch (e) { return null; }
}

const activeLruCaches = new Set();

function createLruCache({ maxEntries = 500, ttlMs = 0, compress = true } = {}) {
  const cacheNs = `lru${nextCacheInstanceId++}:`;
  const baseLimit = Math.max(1, Number(maxEntries) || 500);
  let limit = baseLimit;
  const ttl = Math.max(0, Number(ttlMs) || 0);
  const ttlSec = ttl > 0 ? Math.max(1, Math.ceil(ttl / 1000)) : 0;
  const store = new Map();
  const hits = new Map();
  const entryTimes = new Map();

  function removeEntry(key, entry) {
    releaseEntry(entry);
    store.delete(key);
    hits.delete(key);
    entryTimes.delete(key);
  }

  function extractExplicitTimestamp(val) {
    if (!val || typeof val !== 'object') return 0;
    const ts = val.t || val.ts || val.timestamp || 0;
    return typeof ts === 'number' && ts > 0 ? ts : 0;
  }

  function releaseEntry(entry) {
    if (entry && typeof entry === 'object' && entry.__pplz === true && entry.cKey) {
      const zMod = getPplCompressPpl();
      if (zMod && typeof zMod.cache_del === 'function') {
        try { zMod.cache_del(entry.cKey); } catch (e) {}
      }
      if (entry.onDisk && externalStorage && typeof externalStorage.diskCacheDel === 'function') {
        try { externalStorage.diskCacheDel(entry.cKey); } catch (e) {}
      }
    }
  }

  function packEntry(key, value) {
    if (!compress) return value;
    const zMod = getPplCompressPpl();
    if (!zMod || typeof zMod.cache_set !== 'function') return value;
    try {
      const isStr = typeof value === 'string';
      if (isStr) {
        if (value.length < PPLZ_MIN_COMPRESS_BYTES) return value;
        const cKey = buildCompressedCacheKey(cacheNs, key);
        // Zero rastros em disco: mantém compressão PPLZ estritamente em RAM volátil (nunca grava buscas/URLs no disco)
        if (zMod.cache_set(cKey, value, ttlSec)) {
          return { __pplz: true, cKey, isStr: true, onDisk: false, t: Date.now() };
        }
        return value;
      }
      if (value && typeof value === 'object' && isSafeJsonValue(value, 0)) {
        const serialized = JSON.stringify(value);
        if (!serialized || serialized.length < PPLZ_MIN_COMPRESS_BYTES) return value;
        const cKey = buildCompressedCacheKey(cacheNs, key);
        const ts = value.t || value.ts || value.timestamp || Date.now();
        // Zero rastros em disco: mantém compressão PPLZ estritamente em RAM volátil (nunca grava buscas/URLs no disco)
        if (zMod.cache_set(cKey, serialized, ttlSec)) {
          return { __pplz: true, cKey, isStr: false, onDisk: false, t: ts };
        }
      }
    } catch (e) {}
    return value;
  }

  function unpackEntry(entry) {
    if (!entry || typeof entry !== 'object' || entry.__pplz !== true) return entry;
    const zMod = getPplCompressPpl();
    try {
      let raw = (zMod && typeof zMod.cache_get === 'function') ? zMod.cache_get(entry.cKey) : '';
      if (!raw && entry.onDisk && externalStorage && typeof externalStorage.diskCacheGet === 'function') {
        raw = externalStorage.diskCacheGet(entry.cKey);
        if (raw && zMod && typeof zMod.cache_set === 'function') {
          zMod.cache_set(entry.cKey, raw, ttlSec);
        }
      }
      if (!raw) return undefined;
      return entry.isStr ? raw : JSON.parse(raw);
    } catch (e) {
      return undefined;
    }
  }

  function isExpired(key, entry, now = Date.now()) {
    if (!ttl) return false;
    const explicitTs = extractExplicitTimestamp(entry);
    const ts = explicitTs || entryTimes.get(key) || 0;
    return ts > 0 && (now - ts > ttl);
  }

  const cacheObj = {
    get size() {
      return store.size;
    },
    get maxEntries() {
      return limit;
    },
    has(key) {
      if (!store.has(key)) return false;
      const val = store.get(key);
      if (isExpired(key, val)) {
        removeEntry(key, val);
        return false;
      }
      if (val && typeof val === 'object' && val.__pplz === true) {
        const unpacked = unpackEntry(val);
        if (unpacked === undefined) {
          removeEntry(key, null);
          return false;
        }
      }
      return true;
    },
    get(key) {
      if (!store.has(key)) return undefined;
      const val = store.get(key);
      if (isExpired(key, val)) {
        removeEntry(key, val);
        return undefined;
      }
      const unpacked = unpackEntry(val);
      if (val && typeof val === 'object' && val.__pplz === true && unpacked === undefined) {
        removeEntry(key, null);
        return undefined;
      }
      // Promove item acessado para o final (mais recente)
      store.delete(key);
      store.set(key, val);
      hits.set(key, (hits.get(key) || 0) + 1);
      return unpacked;
    },
    set(key, value) {
      const now = Date.now();
      if (store.has(key)) {
        removeEntry(key, store.get(key));
      } else if (store.size >= limit) {
        if (ttl) this.pruneExpired(now);
        while (store.size >= limit) {
          const oldestKey = store.keys().next().value;
          if (oldestKey === undefined) break;
          removeEntry(oldestKey, store.get(oldestKey));
        }
      }
      const storedTs = extractExplicitTimestamp(value) || now;
      store.set(key, packEntry(key, value));
      entryTimes.set(key, storedTs);
      if (!hits.has(key)) hits.set(key, 1);
      return this;
    },
    delete(key) {
      const had = store.has(key);
      if (had) releaseEntry(store.get(key));
      hits.delete(key);
      entryTimes.delete(key);
      return store.delete(key);
    },
    clear() {
      for (const v of store.values()) releaseEntry(v);
      store.clear();
      hits.clear();
      entryTimes.clear();
    },
    keys() {
      return store.keys();
    },
    *values() {
      for (const [k, v] of Array.from(store.entries())) {
        if (isExpired(k, v)) {
          removeEntry(k, v);
          continue;
        }
        const unpacked = unpackEntry(v);
        if (v && typeof v === 'object' && v.__pplz === true && unpacked === undefined) {
          removeEntry(k, null);
          continue;
        }
        yield unpacked;
      }
    },
    *entries() {
      for (const [k, v] of Array.from(store.entries())) {
        if (isExpired(k, v)) {
          removeEntry(k, v);
          continue;
        }
        const unpacked = unpackEntry(v);
        if (v && typeof v === 'object' && v.__pplz === true && unpacked === undefined) {
          removeEntry(k, null);
          continue;
        }
        yield [k, unpacked];
      }
    },
    forEach(cb, thisArg) {
      for (const [k, v] of Array.from(store.entries())) {
        if (isExpired(k, v)) {
          removeEntry(k, v);
          continue;
        }
        const unpacked = unpackEntry(v);
        if (v && typeof v === 'object' && v.__pplz === true && unpacked === undefined) {
          removeEntry(k, null);
          continue;
        }
        cb.call(thisArg, unpacked, k, cacheObj);
      }
    },
    pruneExpired(now = Date.now()) {
      if (!ttl) return 0;
      let removed = 0;
      for (const [k, v] of Array.from(store.entries())) {
        if (isExpired(k, v, now)) {
          removeEntry(k, v);
          removed += 1;
        }
      }
      return removed;
    },
    setScale(scaleRatio = 1, pressurePct = null) {
      const intentMod = getAgentIntentPpl();
      if (pressurePct !== null && intentMod && typeof intentMod.compute_effective_cache_max === 'function') {
        try {
          const eff = Number(intentMod.compute_effective_cache_max(baseLimit, Math.max(0, Math.min(100, Math.floor(pressurePct)))));
          if (eff > 0) limit = Math.max(10, eff);
        } catch (e) {
          const ratio = Math.max(0.25, Math.min(2, Number(scaleRatio) || 1));
          limit = Math.max(10, Math.round(baseLimit * ratio));
        }
      } else {
        const ratio = Math.max(0.25, Math.min(2, Number(scaleRatio) || 1));
        limit = Math.max(10, Math.round(baseLimit * ratio));
      }
      let evicted = 0;
      if (store.size > limit && intentMod && typeof intentMod.score_cache_eviction_priority === 'function' && store.size <= 2000) {
        try {
          const now = Date.now();
          const p = pressurePct !== null ? Math.max(0, Math.min(100, Math.floor(pressurePct))) : 50;
          const scored = [];
          for (const [k, v] of store.entries()) {
            const ts = extractExplicitTimestamp(v) || entryTimes.get(k) || 0;
            const age = ts > 0 ? Math.max(0, now - ts) : 0;
            const hc = hits.get(k) || 1;
            const prio = Number(intentMod.score_cache_eviction_priority(age, ttl, hc, p)) || 0;
            scored.push([k, prio]);
          }
          scored.sort((a, b) => b[1] - a[1]);
          const toDrop = store.size - limit;
          for (let i = 0; i < toDrop && i < scored.length; i++) {
            removeEntry(scored[i][0], store.get(scored[i][0]));
            evicted += 1;
          }
          return evicted;
        } catch (e) {}
      }
      while (store.size > limit) {
        const oldestKey = store.keys().next().value;
        if (oldestKey === undefined) break;
        removeEntry(oldestKey, store.get(oldestKey));
        evicted += 1;
      }
      return evicted;
    },
    [Symbol.iterator]() {
      return this.entries();
    }
  };
  activeLruCaches.add(cacheObj);
  return cacheObj;
}

function applyHardwareTunerToCaches(recommendedLimit = 5000, shedLoad = false) {
  const ratio = shedLoad ? 0.5 : (recommendedLimit >= 10000 ? 1.25 : 1.0);
  let pressurePct = shedLoad ? 80 : 40;
  try {
    const hwMod = getHwProbePpl();
    if (hwMod && typeof hwMod.memory_pressure_pct === 'function') {
      const realPressure = require('./mem-pressure').getMemPressurePct(Number(hwMod.memory_pressure_pct()) || pressurePct);
      // Quando shedLoad é solicitado explicitamente, usa faixa 75-89% (redução 50%) via PPL
      pressurePct = shedLoad ? 80 : realPressure;
    }
  } catch (e) {}
  let entriesBefore = 0;
  let entriesAfter = 0;
  let totalRemoved = 0;
  for (const c of activeLruCaches) {
    entriesBefore += c.size;
    totalRemoved += c.pruneExpired();
    totalRemoved += c.setScale(ratio, shedLoad ? 80 : null);
    entriesAfter += c.size;
  }
  return { cachesCount: activeLruCaches.size, entriesBefore, entriesAfter, totalRemoved, shedLoad, recommendedLimit, pressurePct };
}

module.exports = { createLruCache, applyHardwareTunerToCaches, getPplzCacheStats };
