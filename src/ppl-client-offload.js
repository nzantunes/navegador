// PPL Client Offload — Aproveita CPU (Web Worker + .ppl.wasm), RAM (LRU) e Disco (IndexedDB + SW)
// do dispositivo do visitante para acelerar o site e aliviar a carga no servidor :8080.
(function installPplClientOffload() {
  if (typeof window === 'undefined' || window.PplClientOffload) return;

  const DB_NAME = 'papaleguas_client_offload_v1';
  const STORE_NAME = 'kv_cache';
  let ramMaxEntries = 120;
  const IDB_MAX_ENTRIES = 250;
  let workerBudgetMs = 2500;

  const ramCache = new Map();
  let dbPromise = null;
  let worker = null;
  let workerSeq = 0;
  const pendingCalls = new Map();

  function getNativeAndroidBridge() {
    try {
      if (window.PapaleguasAndroid) return window.PapaleguasAndroid;
      if (window.parent && window.parent !== window && window.parent.PapaleguasAndroid) return window.parent.PapaleguasAndroid;
    } catch (e) {}
    return null;
  }

  function readDeviceTelemetry() {
    const conn = (typeof navigator !== 'undefined' && (navigator.connection || navigator.mozConnection || navigator.webkitConnection)) || null;
    const fallback = {
      isNativeApk: false,
      ramMb: Math.max(1024, Math.round(((typeof navigator !== 'undefined' && navigator.deviceMemory) || 4) * 1024)),
      availRamMb: 1536,
      isLowRam: false,
      cpuCores: (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4,
      batteryPct: 100,
      isCharging: false,
      isPowerSave: false,
      isOnline: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
      isWifi: !conn || !conn.type || conn.type === 'wifi' || conn.type === 'ethernet',
      isMetered: Boolean(conn && (conn.saveData || conn.type === 'cellular')),
      rttMs: (conn && Number(conn.rtt)) || 120,
      isHidden: typeof document !== 'undefined' && Boolean(document.hidden),
      bundledWasmCount: 0,
      bundledWasmModules: []
    };
    const bridge = getNativeAndroidBridge();
    if (bridge && typeof bridge.getDeviceTelemetry === 'function') {
      try {
        const parsed = JSON.parse(bridge.getDeviceTelemetry() || '{}');
        if (parsed && typeof parsed === 'object') {
          return Object.assign({}, fallback, parsed, {
            isNativeApk: true,
            rttMs: (conn && Number(conn.rtt)) || fallback.rttMs,
            isHidden: typeof document !== 'undefined' && Boolean(document.hidden)
          });
        }
      } catch (e) {}
    }
    return fallback;
  }

  function computeApkProfileSync(telemetry) {
    const tel = telemetry || readDeviceTelemetry();
    const ae = (typeof window.__pplLoadBundledWasmSync === 'function') ? window.__pplLoadBundledWasmSync('apk_engine') : null;
    const ramMb = Math.max(512, Math.floor(Number(tel.ramMb) || 4096));
    const isLowRam = Boolean(tel.isLowRam);
    const cpuCores = Math.max(1, Math.floor(Number(tel.cpuCores) || 4));
    const batteryPct = Math.max(0, Math.min(100, Math.floor(Number(tel.batteryPct) || 100)));
    const isCharging = Boolean(tel.isCharging);
    const isPowerSave = Boolean(tel.isPowerSave);
    const isOnline = tel.isOnline !== false;
    const isWifi = tel.isWifi !== false;
    const isMetered = Boolean(tel.isMetered);
    const isHidden = Boolean(tel.isHidden);
    const rttMs = Math.max(0, Math.floor(Number(tel.rttMs) || 120));
    if (ae && typeof ae.optimal_frame_cache_depth === 'function') {
      try {
        return {
          wasm: true,
          source: 'apk-bundled',
          frameCacheDepth: Number(ae.optimal_frame_cache_depth(BigInt(ramMb), isLowRam ? 1 : 0, BigInt(batteryPct))),
          ramCacheEntries: Number(ae.optimal_ram_cache_entries(BigInt(ramMb), isLowRam ? 1 : 0)),
          mediaPrewarmCount: Number(ae.optimal_media_prewarm_count(isWifi ? 1 : 0, BigInt(batteryPct), isCharging ? 1 : 0, BigInt(ramMb))),
          downloadTimeoutMs: Number(ae.optimal_download_timeout_ms(isWifi ? 1 : 0, BigInt(rttMs), 1n)),
          downloadRetryTimeoutMs: Number(ae.optimal_download_timeout_ms(isWifi ? 1 : 0, BigInt(rttMs), 2n)),
          shouldDeferBackground: Boolean(Number(ae.should_defer_background_work(BigInt(batteryPct), isCharging ? 1 : 0, isPowerSave ? 1 : 0, isHidden ? 1 : 0))),
          workerBudgetMs: Number(ae.compute_apk_worker_budget_ms(BigInt(cpuCores), isPowerSave ? 1 : 0, BigInt(batteryPct))),
          cacheMode: Number(ae.select_apk_cache_mode(isOnline ? 1 : 0, isMetered ? 1 : 0, 0n))
        };
      } catch (e) {}
    }
    return {
      wasm: false,
      source: 'fallback',
      frameCacheDepth: isLowRam || ramMb <= 2048 ? 4 : (ramMb >= 6144 ? 12 : 10),
      ramCacheEntries: isLowRam || ramMb <= 2048 ? 60 : (ramMb >= 6144 ? 240 : 120),
      mediaPrewarmCount: (!isCharging && batteryPct <= 12) ? 0 : (isWifi ? 3 : 1),
      downloadTimeoutMs: isWifi ? 35000 : 50000,
      downloadRetryTimeoutMs: isWifi ? 26000 : 37500,
      shouldDeferBackground: !isCharging && (isPowerSave || batteryPct <= 15),
      workerBudgetMs: isPowerSave ? 3500 : 2500,
      cacheMode: !isOnline ? 2 : (isMetered ? 1 : 0)
    };
  }

  let currentTelemetry = readDeviceTelemetry();
  let currentApkProfile = computeApkProfileSync(currentTelemetry);
  ramMaxEntries = Math.max(40, Math.min(300, Number(currentApkProfile.ramCacheEntries) || 120));
  workerBudgetMs = Math.max(1800, Math.min(5000, Number(currentApkProfile.workerBudgetMs) || 2500));

  function applyApkProfile(profile) {
    if (!profile || typeof profile !== 'object') return;
    currentApkProfile = Object.assign({}, currentApkProfile, profile);
    if (Number.isFinite(currentApkProfile.ramCacheEntries)) {
      ramMaxEntries = Math.max(40, Math.min(300, Number(currentApkProfile.ramCacheEntries)));
    }
    if (Number.isFinite(currentApkProfile.workerBudgetMs)) {
      workerBudgetMs = Math.max(1800, Math.min(5000, Number(currentApkProfile.workerBudgetMs)));
    }
    const bridge = getNativeAndroidBridge();
    if (bridge && typeof bridge.setWebViewCacheMode === 'function' && Number.isFinite(currentApkProfile.cacheMode)) {
      try { bridge.setWebViewCacheMode(Number(currentApkProfile.cacheMode)); } catch (e) {}
    }
  }
  applyApkProfile(currentApkProfile);

  const stats = {
    ramHits: 0,
    idbHits: 0,
    misses: 0,
    workerTasks: 0,
    wasmLoaded: currentApkProfile.wasm ? ['apk_engine'] : [],
    wasmSource: currentTelemetry.bundledWasmCount > 0 ? 'apk-bundled' : 'network',
    bundledWasmCount: currentTelemetry.bundledWasmCount || 0,
    swRegistered: false,
    deviceCores: currentTelemetry.cpuCores || 0,
    deviceMemoryGb: Math.round(((currentTelemetry.ramMb || 0) / 1024) * 10) / 10
  };

  function openDb() {
    if (dbPromise) return dbPromise;
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME, { keyPath: 'k' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch (e) {
        resolve(null);
      }
    });
    return dbPromise;
  }

  function ramSet(key, value, expiresAt) {
    while (ramCache.size >= ramMaxEntries) {
      const oldest = ramCache.keys().next().value;
      if (oldest === undefined) break;
      ramCache.delete(oldest);
    }
    ramCache.set(key, { value, expiresAt });
  }

  async function cacheGet(key) {
    const now = Date.now();
    const ramHit = ramCache.get(key);
    if (ramHit) {
      if (ramHit.expiresAt > now) {
        stats.ramHits++;
        return ramHit.value;
      }
      ramCache.delete(key);
    }
    const db = await openDb();
    if (!db) {
      stats.misses++;
      return null;
    }
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).get(key);
        req.onsuccess = () => {
          const rec = req.result;
          if (rec && rec.expiresAt > Date.now()) {
            stats.idbHits++;
            ramSet(key, rec.value, rec.expiresAt);
            resolve(rec.value);
          } else {
            stats.misses++;
            resolve(null);
          }
        };
        req.onerror = () => { stats.misses++; resolve(null); };
      } catch (e) {
        stats.misses++;
        resolve(null);
      }
    });
  }

  async function cacheSet(key, value, ttlMs = 300000) {
    const expiresAt = Date.now() + Math.max(5000, Number(ttlMs) || 300000);
    ramSet(key, value, expiresAt);
    const db = await openDb();
    if (!db) return false;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        store.put({ k: key, value, expiresAt, savedAt: Date.now() });
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch (e) {
        resolve(false);
      }
    });
  }

  async function pruneExpiredIdb() {
    const db = await openDb();
    if (!db) return;
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const allReq = store.getAll();
      allReq.onsuccess = () => {
        const rows = Array.isArray(allReq.result) ? allReq.result : [];
        const now = Date.now();
        const alive = [];
        for (const r of rows) {
          if (!r || r.expiresAt <= now) store.delete(r.k);
          else alive.push(r);
        }
        if (alive.length > IDB_MAX_ENTRIES) {
          alive.sort((a, b) => (a.savedAt || 0) - (b.savedAt || 0));
          const excess = alive.length - IDB_MAX_ENTRIES;
          for (let i = 0; i < excess; i++) store.delete(alive[i].k);
        }
      };
    } catch (e) {}
  }

  function ensureWorker() {
    if (worker) return worker;
    if (typeof Worker === 'undefined' || (window.location && window.location.protocol === 'file:')) return null;
    try {
      worker = new Worker('/ppl-worker.js?v=2');
      worker.onmessage = (ev) => {
        const msg = ev && ev.data ? ev.data : {};
        if (Array.isArray(msg.wasmLoaded) && msg.wasmLoaded.length) {
          stats.wasmLoaded = msg.wasmLoaded.slice();
        }
        const entry = pendingCalls.get(msg.id);
        if (!entry) return;
        pendingCalls.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.ok) entry.resolve(msg.result);
        else entry.reject(new Error(msg.error || 'worker_error'));
      };
      worker.onerror = () => {
        worker = null;
      };
    } catch (e) {
      worker = null;
    }
    return worker;
  }

  function callWorker(op, payload, timeoutMs) {
    const effectiveTimeout = timeoutMs || workerBudgetMs || 2500;
    const w = ensureWorker();
    if (!w) return Promise.resolve(null);
    stats.workerTasks++;
    return new Promise((resolve) => {
      const id = ++workerSeq;
      const timer = setTimeout(() => {
        pendingCalls.delete(id);
        resolve(null);
      }, effectiveTimeout);
      pendingCalls.set(id, { resolve, reject: () => resolve(null), timer });
      try {
        w.postMessage(Object.assign({ id, op }, payload || {}));
      } catch (e) {
        clearTimeout(timer);
        pendingCalls.delete(id);
        resolve(null);
      }
    });
  }

  async function rankVideos(videos, query) {
    if (!Array.isArray(videos) || videos.length === 0) return [];
    const res = await callWorker('rankVideos', { videos, query });
    return Array.isArray(res) && res.length > 0 ? res : videos;
  }

  async function rankTracks(tracks, query, recentTitles = []) {
    if (!Array.isArray(tracks) || tracks.length === 0) return [];
    const res = await callWorker('rankTracks', { tracks, query, recentTitles });
    return Array.isArray(res) && res.length > 0 ? res : tracks;
  }

  async function rankCastDevices(devices) {
    if (!Array.isArray(devices) || devices.length === 0) return [];
    const res = await callWorker('rankCastDevices', { devices });
    return Array.isArray(res) && res.length > 0 ? res : devices;
  }

  async function clampEqGain(gainDb) {
    const res = await callWorker('clampEqGain', { gainDb });
    if (typeof res === 'number' && isFinite(res)) return res;
    return Math.max(-12, Math.min(12, Number(gainDb) || 0));
  }

  async function bm25Score(params) {
    const res = await callWorker('bm25Score', params || {});
    return (typeof res === 'number' && isFinite(res)) ? res : 0;
  }

  async function selectEndpoint(lanRttMs, tunnelRttMs, consecutiveErrors = 0) {
    const res = await callWorker('selectEndpoint', { lanRttMs, tunnelRttMs, consecutiveErrors });
    return (typeof res === 'number' && isFinite(res)) ? res : (consecutiveErrors >= 2 ? 2 : 1);
  }

  async function classifyMarketSignal(params) {
    const res = await callWorker('classifyMarketSignal', params || {});
    return res || { signalCode: 3, wasm: false };
  }

  async function filterWebResults(items, filterMode, query) {
    if (!Array.isArray(items)) return [];
    const res = await callWorker('filterWebResults', { items, filterMode, query });
    return Array.isArray(res) ? res : items;
  }

  async function computeBackoff(attempt, baseMs = 250, maxMs = 8000) {
    const res = await callWorker('computeBackoff', { attempt, baseMs, maxMs });
    if (typeof res === 'number' && isFinite(res)) return res;
    return Math.min(maxMs, baseMs * (1 << Math.min(6, Math.max(0, (attempt || 1) - 1))));
  }

  // Registra Service Worker se ainda não estiver ativo (HTTPS ou localhost)
  try {
    const isSecure = window.location && (window.location.protocol === 'https:' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
    if (isSecure && 'serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).then(() => {
        stats.swRegistered = true;
      }).catch(() => {});
    }
  } catch (e) {}

  async function refreshApkProfile() {
    currentTelemetry = readDeviceTelemetry();
    const syncProfile = computeApkProfileSync(currentTelemetry);
    if (syncProfile && syncProfile.wasm) {
      applyApkProfile(syncProfile);
      return currentApkProfile;
    }
    const workerProfile = await callWorker('computeApkProfile', { telemetry: currentTelemetry });
    if (workerProfile && typeof workerProfile === 'object') {
      applyApkProfile(workerProfile);
    } else {
      applyApkProfile(syncProfile);
    }
    return currentApkProfile;
  }

  // Reajusta o perfil PPL automaticamente quando a rede ou visibilidade mudar no celular
  try {
    window.addEventListener('online', () => { refreshApkProfile(); });
    window.addEventListener('offline', () => { refreshApkProfile(); });
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => { refreshApkProfile(); });
    }
  } catch (e) {}

  // Aquecimento leve em segundo plano (respeita modo economia de bateria / bateria baixa via apk_engine.ppl)
  setTimeout(() => {
    refreshApkProfile().then((prof) => {
      callWorker('ping', {});
      if (!prof || !prof.shouldDeferBackground) {
        pruneExpiredIdb();
      }
    }).catch(() => {});
  }, 1500);

  window.PplClientOffload = {
    get: cacheGet,
    set: cacheSet,
    rankVideos,
    rankTracks,
    rankCastDevices,
    clampEqGain,
    bm25Score,
    selectEndpoint,
    classifyMarketSignal,
    filterWebResults,
    computeBackoff,
    getApkProfile: () => Object.assign({}, currentApkProfile),
    getDeviceTelemetry: () => Object.assign({}, currentTelemetry),
    refreshApkProfile,
    getStats: () => Object.assign({}, stats, {
      ramEntries: ramCache.size,
      ramMaxEntries,
      workerBudgetMs,
      workerActive: Boolean(worker),
      apkProfile: Object.assign({}, currentApkProfile)
    })
  };
})();
