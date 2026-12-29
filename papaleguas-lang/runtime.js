'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const { compileFile } = require('./compiler');

const DEFAULT_MODULES_DIR = path.join(__dirname, 'modules');
const DEFAULT_ACTIVE_DIR = path.join(__dirname, 'active');

const inProcessCache = new Map();
const activeKeyByPath = new Map();
const fastLookupCache = new Map();
const dirWatchers = new Map();
const activeWatchedDirs = new Set();
const STAT_CHECK_TTL_MS = 15000;
const STAT_CHECK_TTL_WATCHED_MS = 120000;
const RECOMPILE_COOLDOWN_MS = 30000;
const recompileRetryState = new Map();
const runtimeStats = {
  fastHits: 0,
  statChecks: 0,
  dlopenCount: 0,
  napiCalls: 0,
  cliFallbacks: 0,
  dlopenErrors: 0,
  recompileCooldownSkips: 0,
  evictedCacheEntries: 0,
  warmedModules: []
};

function closeDirWatch(activeDir) {
  const watcher = dirWatchers.get(activeDir);
  if (watcher) {
    try { watcher.close(); } catch (_) {}
    dirWatchers.delete(activeDir);
  }
  activeWatchedDirs.delete(activeDir);
}

function invalidateDirCache(activeDir, modName = null) {
  const prefix = `${activeDir}:`;
  if (modName) {
    const key = `${prefix}${modName}`;
    fastLookupCache.delete(key);
    recompileRetryState.delete(key);
    return;
  }
  for (const key of fastLookupCache.keys()) {
    if (key.startsWith(prefix)) fastLookupCache.delete(key);
  }
  for (const key of recompileRetryState.keys()) {
    if (key.startsWith(prefix)) recompileRetryState.delete(key);
  }
}

function ensureDirWatch(activeDir) {
  if (dirWatchers.has(activeDir)) {
    if (!fs.existsSync(activeDir)) {
      closeDirWatch(activeDir);
      invalidateDirCache(activeDir);
    }
    return;
  }
  try {
    if (!fs.existsSync(activeDir)) return;
    const watcher = fs.watch(activeDir, (eventType, filename) => {
      if (!fs.existsSync(activeDir)) {
        closeDirWatch(activeDir);
        invalidateDirCache(activeDir);
        return;
      }
      if (!filename) {
        invalidateDirCache(activeDir);
        return;
      }
      if (filename.includes('.tmp.')) return;
      if (!/\.(ppl\.node|pplbin|meta\.json)$/.test(filename)) return;
      const modName = filename.replace(/\.(ppl\.node|pplbin|meta\.json)$/, '');
      invalidateDirCache(activeDir, modName);
    });
    if (watcher) {
      dirWatchers.set(activeDir, watcher);
      activeWatchedDirs.add(activeDir);
      if (typeof watcher.on === 'function') {
        watcher.on('error', () => {
          closeDirWatch(activeDir);
        });
      }
      if (typeof watcher.unref === 'function') watcher.unref();
    }
  } catch (e) {
    closeDirWatch(activeDir);
  }
}

function writeFileAtomic(dest, content) {
  const tmpDest = `${dest}.tmp.${process.pid}`;
  try {
    fs.writeFileSync(tmpDest, content, 'utf8');
    fs.renameSync(tmpDest, dest);
  } catch (err) {
    try { if (fs.existsSync(tmpDest)) fs.unlinkSync(tmpDest); } catch (_) {}
    throw err;
  }
}

function promoteArtifactAtomic(src, dest, mode = null) {
  const tmpDest = `${dest}.tmp.${process.pid}`;
  try {
    fs.copyFileSync(src, tmpDest);
    if (mode !== null) fs.chmodSync(tmpDest, mode);
    fs.renameSync(tmpDest, dest);
  } catch (err) {
    try { if (fs.existsSync(tmpDest)) fs.unlinkSync(tmpDest); } catch (_) {}
    throw err;
  }
}

/**
 * Runtime Nativo Papaléguas (.ppl)
 * Prioriza execução in-process via N-API (.ppl.node) direto na CPU com zero overhead,
 * mantendo fallback para binário CLI (.pplbin) em sandbox.
 */
function resolveModuleBinary(moduleName, activeDir = DEFAULT_ACTIVE_DIR, modulesDir = DEFAULT_MODULES_DIR) {
  const binPath = path.join(activeDir, `${moduleName}.pplbin`);
  const napiPath = path.join(activeDir, `${moduleName}.ppl.node`);
  const metaPath = path.join(activeDir, `${moduleName}.meta.json`);
  const hasNapi = fs.existsSync(napiPath);
  const hasBin = fs.existsSync(binPath);
  if (hasNapi || hasBin) {
    let meta = null;
    try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch (e) {}
    return {
      binPath: hasBin ? binPath : null,
      napiPath: hasNapi ? napiPath : null,
      meta
    };
  }
  const srcPath = path.join(modulesDir, `${moduleName}.ppl`);
  if (fs.existsSync(srcPath)) {
    const meta = compileFile(srcPath, { outDir: activeDir, name: moduleName });
    return { binPath: meta.binPath, napiPath: meta.napiPath || null, meta };
  }
  throw new Error(`[Papaléguas Runtime] Módulo '${moduleName}' não encontrado.`);
}

function loadNativeModule(moduleName, options = {}) {
  const activeDir = options.activeDir || DEFAULT_ACTIVE_DIR;
  const fastKey = `${activeDir}:${moduleName}`;
  const now = Date.now();
  if (options.forceReload) {
    fastLookupCache.delete(fastKey);
    recompileRetryState.delete(fastKey);
  }
  const ttlMs = activeWatchedDirs.has(activeDir) ? STAT_CHECK_TTL_WATCHED_MS : STAT_CHECK_TTL_MS;
  const cachedFast = fastLookupCache.get(fastKey);
  if (cachedFast && (now - cachedFast.checkedAt < ttlMs)) {
    runtimeStats.fastHits++;
    return cachedFast.exports;
  }

  ensureDirWatch(activeDir);
  runtimeStats.statChecks++;
  const modulesDir = options.modulesDir || DEFAULT_MODULES_DIR;
  const napiCandidate = path.join(activeDir, `${moduleName}.ppl.node`);
  const binCandidate = path.join(activeDir, `${moduleName}.pplbin`);
  let napiPath = null;
  let binPath = null;
  let stat = null;
  try {
    stat = fs.statSync(napiCandidate);
    napiPath = napiCandidate;
    if (fs.existsSync(binCandidate)) binPath = binCandidate;
  } catch (e) {
    const resolved = resolveModuleBinary(moduleName, activeDir, modulesDir);
    napiPath = resolved.napiPath;
    binPath = resolved.binPath;
    if (napiPath) {
      try { stat = fs.statSync(napiPath); } catch (_) { stat = null; }
    }
  }
  if (!napiPath || !stat) {
    if (binPath) {
      fastLookupCache.set(fastKey, { exports: null, binPath, checkedAt: now });
    }
    return null;
  }

  const cacheKey = `${napiPath}:${stat.mtimeMs}`;
  if (inProcessCache.has(cacheKey)) {
    const exportsObj = inProcessCache.get(cacheKey);
    fastLookupCache.set(fastKey, { exports: exportsObj, binPath, checkedAt: now });
    return exportsObj;
  }
  try {
    const mod = { exports: {} };
    process.dlopen(mod, napiPath);
    runtimeStats.dlopenCount++;
    recompileRetryState.delete(fastKey);
    const prevKey = activeKeyByPath.get(napiPath);
    if (prevKey && prevKey !== cacheKey && inProcessCache.delete(prevKey)) {
      runtimeStats.evictedCacheEntries++;
    }
    activeKeyByPath.set(napiPath, cacheKey);
    inProcessCache.set(cacheKey, mod.exports);
    fastLookupCache.set(fastKey, { exports: mod.exports, binPath, checkedAt: now });
    return mod.exports;
  } catch (err) {
    runtimeStats.dlopenErrors++;
    // Se o binário N-API falhou ao abrir, recompila em diretório isolado com cooldown anti-stall sem sujar activeDir
    const srcPath = path.join(modulesDir, `${moduleName}.ppl`);
    if (!options._retried && fs.existsSync(srcPath)) {
      const prevRetry = recompileRetryState.get(fastKey);
      const canRetry = !prevRetry || prevRetry.mtimeMs !== stat.mtimeMs || (now - prevRetry.lastAttemptAt) >= RECOMPILE_COOLDOWN_MS;
      if (!canRetry) {
        runtimeStats.recompileCooldownSkips++;
        if (binPath) fastLookupCache.set(fastKey, { exports: null, binPath, checkedAt: now });
        return null;
      }
      recompileRetryState.set(fastKey, { lastAttemptAt: now, mtimeMs: stat.mtimeMs });
      let healDir = null;
      try {
        fs.mkdirSync(activeDir, { recursive: true });
        healDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ppl-heal-'));
        const healed = compileFile(srcPath, { outDir: healDir, name: moduleName, force: true });
        if (healed && healed.binPath && fs.existsSync(healed.binPath)) {
          promoteArtifactAtomic(healed.binPath, binCandidate, 0o755);
        }
        if (healed && healed.napiPath && fs.existsSync(healed.napiPath)) {
          promoteArtifactAtomic(healed.napiPath, napiCandidate, 0o755);
        }
        const stagedMeta = path.join(healDir, `${moduleName}.meta.json`);
        if (fs.existsSync(stagedMeta)) {
          const metaObj = Object.assign({}, JSON.parse(fs.readFileSync(stagedMeta, 'utf8')), {
            binPath: binCandidate,
            napiPath: healed && healed.napiPath ? napiCandidate : null
          });
          const activeMetaPath = path.join(activeDir, `${moduleName}.meta.json`);
          writeFileAtomic(activeMetaPath, JSON.stringify(metaObj, null, 2));
        }
        return loadNativeModule(moduleName, Object.assign({}, options, { _retried: true, forceReload: true }));
      } catch (e2) {
        if (binPath) fastLookupCache.set(fastKey, { exports: null, binPath, checkedAt: now });
      } finally {
        if (healDir) {
          try { fs.rmSync(healDir, { recursive: true, force: true }); } catch (_) {}
        }
      }
    }
    return null;
  }
}

function warmupNativeModules(moduleNames = [], options = {}) {
  const activeDir = options.activeDir || DEFAULT_ACTIVE_DIR;
  const modulesDir = options.modulesDir || DEFAULT_MODULES_DIR;
  const loaded = [];
  for (const name of moduleNames) {
    try {
      const mod = loadNativeModule(name, { activeDir, modulesDir });
      if (mod) loaded.push(name);
    } catch (e) {}
  }
  runtimeStats.warmedModules = loaded;
  return loaded;
}

function getRuntimeStats() {
  return {
    fastHits: runtimeStats.fastHits,
    statChecks: runtimeStats.statChecks,
    dlopenCount: runtimeStats.dlopenCount,
    napiCalls: runtimeStats.napiCalls,
    cliFallbacks: runtimeStats.cliFallbacks,
    dlopenErrors: runtimeStats.dlopenErrors,
    recompileCooldownSkips: runtimeStats.recompileCooldownSkips,
    evictedCacheEntries: runtimeStats.evictedCacheEntries,
    inProcessCacheSize: inProcessCache.size,
    cachedModules: fastLookupCache.size,
    watchedDirsCount: activeWatchedDirs.size,
    warmedModules: runtimeStats.warmedModules.slice()
  };
}

function invokeNative(moduleName, fnName, args = [], options = {}) {
  const activeDir = options.activeDir || DEFAULT_ACTIVE_DIR;
  const modulesDir = options.modulesDir || DEFAULT_MODULES_DIR;
  const addon = loadNativeModule(moduleName, { activeDir, modulesDir });
  if (addon && typeof addon[fnName] === 'function') {
    runtimeStats.napiCalls++;
    return addon[fnName](...args);
  }
  const cachedFast = fastLookupCache.get(`${activeDir}:${moduleName}`);
  let binPath = (cachedFast && cachedFast.binPath && fs.existsSync(cachedFast.binPath)) ? cachedFast.binPath : null;
  if (!binPath) {
    binPath = resolveModuleBinary(moduleName, activeDir, modulesDir).binPath;
    if (binPath && cachedFast) cachedFast.binPath = binPath;
  }
  if (!binPath) {
    throw new Error(`[Papaléguas Runtime] Função '${fnName}' indisponível no módulo '${moduleName}'.`);
  }
  runtimeStats.cliFallbacks++;
  const strArgs = [String(fnName), ...args.map((a) => String(a))];
  const stdout = execFileSync(binPath, strArgs, {
    encoding: 'utf8',
    timeout: options.timeoutMs || 3000
  });
  const parsed = JSON.parse(String(stdout || '').trim());
  if (!parsed || !parsed.ok) {
    throw new Error(`[Papaléguas Runtime] Erro ao executar ${moduleName}.${fnName}: ${(parsed && parsed.error) || 'unknown'}`);
  }
  return parsed.result;
}

function listActiveModules(activeDir = DEFAULT_ACTIVE_DIR) {
  if (!fs.existsSync(activeDir)) return [];
  const files = fs.readdirSync(activeDir).filter((f) => f.endsWith('.meta.json'));
  return files.map((f) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(activeDir, f), 'utf8'));
    } catch (e) {
      return null;
    }
  }).filter(Boolean);
}

module.exports = {
  resolveModuleBinary,
  loadNativeModule,
  warmupNativeModules,
  getRuntimeStats,
  invokeNative,
  listActiveModules,
  invalidateDirCache,
  closeDirWatch
};
