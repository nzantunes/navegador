/**
 * Cache LRU (Least Recently Used) compatível com a interface Map.
 * Evita crescimento ilimitado de memória em servidores 24/7 e promove itens acessados.
 * Integrado ao Motor PPL (agent_intent + hw_probe + search_index).
 */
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
let nextCacheInstanceId = 1;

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
        const cKey = cacheNs + String(key).slice(0, 220);
        // Zero rastros em disco: mantém compressão PPLZ estritamente em RAM volátil (nunca grava buscas/URLs no disco)
        if (zMod.cache_set(cKey, value, ttlSec)) {
          return { __pplz: true, cKey, isStr: true, onDisk: false, t: Date.now() };
        }
        return value;
      }
      if (value && typeof value === 'object' && isSafeJsonValue(value, 0)) {
        const serialized = JSON.stringify(value);
        if (!serialized || serialized.length < PPLZ_MIN_COMPRESS_BYTES) return value;
        const cKey = cacheNs + String(key).slice(0, 220);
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

  function isExpired(entry, now = Date.now()) {
    if (!ttl || !entry || typeof entry !== 'object') return false;
    const ts = entry.t || entry.ts || entry.timestamp || 0;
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
      if (isExpired(val)) {
        releaseEntry(val);
        store.delete(key);
        hits.delete(key);
        return false;
      }
      if (val && typeof val === 'object' && val.__pplz === true) {
        const unpacked = unpackEntry(val);
        if (unpacked === undefined) {
          store.delete(key);
          hits.delete(key);
          return false;
        }
      }
      return true;
    },
    get(key) {
      if (!store.has(key)) return undefined;
      const val = store.get(key);
      if (isExpired(val)) {
        releaseEntry(val);
        store.delete(key);
        hits.delete(key);
        return undefined;
      }
      const unpacked = unpackEntry(val);
      if (val && typeof val === 'object' && val.__pplz === true && unpacked === undefined) {
        store.delete(key);
        hits.delete(key);
        return undefined;
      }
      // Promove item acessado para o final (mais recente)
      store.delete(key);
      store.set(key, val);
      hits.set(key, (hits.get(key) || 0) + 1);
      return unpacked;
    },
    set(key, value) {
      if (store.has(key)) {
        releaseEntry(store.get(key));
        store.delete(key);
      } else if (store.size >= limit) {
        const oldestKey = store.keys().next().value;
        if (oldestKey !== undefined) {
          releaseEntry(store.get(oldestKey));
          store.delete(oldestKey);
          hits.delete(oldestKey);
        }
      }
      store.set(key, packEntry(key, value));
      if (!hits.has(key)) hits.set(key, 1);
      return this;
    },
    delete(key) {
      if (store.has(key)) releaseEntry(store.get(key));
      hits.delete(key);
      return store.delete(key);
    },
    clear() {
      for (const v of store.values()) releaseEntry(v);
      store.clear();
      hits.clear();
    },
    keys() {
      return store.keys();
    },
    *values() {
      for (const v of store.values()) yield unpackEntry(v);
    },
    *entries() {
      for (const [k, v] of store.entries()) yield [k, unpackEntry(v)];
    },
    forEach(cb, thisArg) {
      for (const [k, v] of store.entries()) cb.call(thisArg, unpackEntry(v), k, cacheObj);
    },
    pruneExpired(now = Date.now()) {
      if (!ttl) return 0;
      let removed = 0;
      for (const [k, v] of store.entries()) {
        if (isExpired(v, now)) {
          releaseEntry(v);
          store.delete(k);
          hits.delete(k);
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
            const ts = (v && typeof v === 'object') ? (v.t || v.ts || v.timestamp || 0) : 0;
            const age = ts > 0 ? Math.max(0, now - ts) : 0;
            const hc = hits.get(k) || 1;
            const prio = Number(intentMod.score_cache_eviction_priority(age, ttl, hc, p)) || 0;
            scored.push([k, prio]);
          }
          scored.sort((a, b) => b[1] - a[1]);
          const toDrop = store.size - limit;
          for (let i = 0; i < toDrop && i < scored.length; i++) {
            releaseEntry(store.get(scored[i][0]));
            store.delete(scored[i][0]);
            hits.delete(scored[i][0]);
            evicted += 1;
          }
          return evicted;
        } catch (e) {}
      }
      while (store.size > limit) {
        const oldestKey = store.keys().next().value;
        if (oldestKey === undefined) break;
        releaseEntry(store.get(oldestKey));
        store.delete(oldestKey);
        hits.delete(oldestKey);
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
