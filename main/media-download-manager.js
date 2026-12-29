'use strict';

const fs = require('fs');
const path = require('path');

const MEDIA_FILE_PREFIX_RE = /^media_\d+_[a-z0-9]+/i;
const PARTIAL_EXT_RE = /\.(?:part|ytdl|temp|info\.json|temp\.[a-z0-9]+|f\d+\.(?:mp4|webm|m4a|mkv|opus|ogg))$/i;
const NON_MEDIA_SIDECAR_RE = /\.(?:json|jpg|jpeg|png|webp|gif|vtt|srt|ass|lrc|txt|description)$/i;
const MEDIA_EXT_PRIORITY = ['mp4', 'mp3', 'm4a', 'webm', 'mkv', 'm4v', 'ogg', 'opus'];

function normalizeMediaCacheTarget(urlOrId) {
  const raw = String(urlOrId || '').trim();
  if (!raw) return '';
  if (/^[a-zA-Z0-9_-]{11}$/.test(raw)) {
    return `yt:${raw}`;
  }
  try {
    const u = new URL(raw);
    const host = String(u.hostname || '').toLowerCase();
    if (/(?:^|\.)youtube\.com$/i.test(host)) {
      const v = u.searchParams.get('v');
      if (u.pathname === '/watch' && v && /^[a-zA-Z0-9_-]{11}$/.test(v)) {
        return `yt:${v}`;
      }
      const sm = u.pathname.match(/^\/(?:shorts|embed|v)\/([a-zA-Z0-9_-]{11})/i);
      if (sm) return `yt:${sm[1]}`;
    }
    if (/^youtu\.be$/i.test(host)) {
      const ym = u.pathname.match(/^\/([a-zA-Z0-9_-]{11})/i);
      if (ym) return `yt:${ym[1]}`;
    }
    return `url:${u.href}`;
  } catch (e) {
    return `q:${raw.toLowerCase()}`;
  }
}

function normalizeQualityKey(format, quality) {
  const fmt = String(format || 'mp4').trim().toLowerCase() === 'mp3' ? 'mp3' : 'mp4';
  if (fmt === 'mp3') return 'mp3';
  const q = String(quality || '720').trim().toLowerCase().replace(/p$/, '');
  if (q === '1080' || q === '720' || q === '480' || q === '360' || q === 'best') return q;
  return '720';
}

function buildDownloadCacheKey(urlOrId, format = 'mp4', quality = '720', lang = 'pt') {
  const fmt = String(format || 'mp4').trim().toLowerCase() === 'mp3' ? 'mp3' : 'mp4';
  const qKey = normalizeQualityKey(fmt, quality);
  const langShort = String(lang || 'pt').split('-')[0].replace(/[^a-zA-Z]/g, '').toLowerCase() || 'pt';
  const targetKey = normalizeMediaCacheTarget(urlOrId);
  return `${targetKey}|${fmt}|${qKey}|${langShort}`;
}

function cleanupPartialDownloadFiles(dir, fileId) {
  if (!dir || !fileId || !MEDIA_FILE_PREFIX_RE.test(fileId)) return 0;
  let removed = 0;
  try {
    if (!fs.existsSync(dir)) return 0;
    const entries = fs.readdirSync(dir);
    for (const name of entries) {
      if (!name.startsWith(fileId)) continue;
      const fullPath = path.join(dir, name);
      try {
        const st = fs.statSync(fullPath);
        if (st.isFile()) {
          fs.unlinkSync(fullPath);
          removed++;
        }
      } catch (e) {}
    }
  } catch (e) {}
  return removed;
}

/**
 * Resolve o arquivo de mídia final não-vazio produzido para um fileId,
 * ignorando arquivos parciais/temporários e sidecars (.info.json, legendas, capas).
 */
function resolveCompletedMediaFile(dir, fileId, preferredExt = 'mp4') {
  if (!dir || !fileId || !MEDIA_FILE_PREFIX_RE.test(fileId)) return null;
  const resolvedDir = path.resolve(String(dir));
  const pref = String(preferredExt || 'mp4').trim().toLowerCase().replace(/^\./, '');
  const priorityOrder = [];
  if (pref) priorityOrder.push(pref);
  for (const ext of MEDIA_EXT_PRIORITY) {
    if (!priorityOrder.includes(ext)) priorityOrder.push(ext);
  }

  let entries;
  try {
    if (!fs.existsSync(resolvedDir)) return null;
    entries = fs.readdirSync(resolvedDir);
  } catch (e) {
    return null;
  }

  const candidates = [];
  for (const name of entries) {
    if (!name.startsWith(`${fileId}.`)) continue;
    if (PARTIAL_EXT_RE.test(name) || NON_MEDIA_SIDECAR_RE.test(name)) continue;
    const fullPath = path.resolve(resolvedDir, name);
    if (!fullPath.startsWith(resolvedDir + path.sep)) continue;
    try {
      const st = fs.statSync(fullPath);
      if (!st.isFile() || st.size <= 0) continue;
      const extMatch = name.toLowerCase().match(/\.([a-z0-9]+)$/);
      const ext = extMatch ? extMatch[1] : '';
      const rankIdx = priorityOrder.indexOf(ext);
      candidates.push({
        filename: name,
        filePath: fullPath,
        ext: ext || pref || 'mp4',
        size: st.size,
        rank: rankIdx === -1 ? priorityOrder.length : rankIdx
      });
    } catch (e) {}
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => (a.rank - b.rank) || (b.size - a.size));
  const best = candidates[0];
  return {
    filename: best.filename,
    filePath: best.filePath,
    ext: best.ext,
    size: best.size
  };
}

function extractFileIdFromName(filename) {
  const m = String(filename || '').match(/^(media_\d+_[a-z0-9]+)/i);
  return m ? m[1] : '';
}

function pruneExpiredMediaDownloads(dirs, opts = {}) {
  const list = Array.isArray(dirs) ? dirs : [dirs];
  const now = typeof opts.now === 'number' ? opts.now : Date.now();
  const maxFileAgeMs = typeof opts.maxFileAgeMs === 'number' ? opts.maxFileAgeMs : (2 * 60 * 60 * 1000);
  const maxPartialAgeMs = typeof opts.maxPartialAgeMs === 'number' ? opts.maxPartialAgeMs : (30 * 60 * 1000);
  const activeFileIds = opts.activeFileIds instanceof Set ? opts.activeFileIds : new Set();

  let removedFiles = 0;
  let freedBytes = 0;
  const seenDirs = new Set();

  for (const rawDir of list) {
    if (!rawDir) continue;
    const dir = path.resolve(String(rawDir));
    if (seenDirs.has(dir)) continue;
    seenDirs.add(dir);

    try {
      if (!fs.existsSync(dir)) continue;
      const names = fs.readdirSync(dir);
      for (const name of names) {
        if (!MEDIA_FILE_PREFIX_RE.test(name)) continue;
        const fileId = extractFileIdFromName(name);
        if (fileId && activeFileIds.has(fileId)) continue;

        const fullPath = path.join(dir, name);
        try {
          const st = fs.statSync(fullPath);
          if (!st.isFile()) continue;
          const ageMs = now - st.mtimeMs;
          const isPartial = PARTIAL_EXT_RE.test(name);
          const ttl = isPartial ? maxPartialAgeMs : maxFileAgeMs;
          if (ageMs >= ttl) {
            fs.unlinkSync(fullPath);
            removedFiles++;
            freedBytes += st.size || 0;
          }
        } catch (e) {}
      }
    } catch (e) {}
  }

  return { removedFiles, freedBytes };
}

function createAbortError(message = 'Download cancelado pelo usuário') {
  const err = new Error(message);
  err.code = 'ERR_DOWNLOAD_CANCELLED';
  return err;
}

function createMediaDownloadCoordinator(opts = {}) {
  const maxConcurrent = Math.max(1, Number(opts.maxConcurrent) || 2);
  const resultCacheTtlMs = Math.max(60 * 1000, Number(opts.resultCacheTtlMs) || (30 * 60 * 1000));
  const maxCacheEntries = Math.max(8, Number(opts.maxCacheEntries) || 100);
  const existsSync = typeof opts.existsSync === 'function' ? opts.existsSync : fs.existsSync;
  const nowFn = typeof opts.now === 'function' ? opts.now : Date.now;

  const inFlight = new Map();
  const resultCache = new Map();
  const queue = [];
  let activeCount = 0;

  function pruneCache() {
    const now = nowFn();
    for (const [k, cached] of resultCache.entries()) {
      if (!cached || (now - cached.savedAt >= resultCacheTtlMs)) {
        resultCache.delete(k);
      }
    }
    while (resultCache.size >= maxCacheEntries) {
      const oldestKey = resultCache.keys().next().value;
      if (oldestKey === undefined) break;
      resultCache.delete(oldestKey);
    }
  }

  function getCachedResult(key) {
    const cached = resultCache.get(key);
    if (!cached) return null;
    if (nowFn() - cached.savedAt >= resultCacheTtlMs) {
      resultCache.delete(key);
      return null;
    }
    if (!cached.result || !cached.result.filePath || !existsSync(cached.result.filePath)) {
      resultCache.delete(key);
      return null;
    }
    resultCache.delete(key);
    resultCache.set(key, cached);
    return cached.result;
  }

  function updateQueuePositions() {
    for (let i = 0; i < queue.length; i++) {
      const entry = queue[i];
      if (!entry || entry.aborted) continue;
      entry.emitProgress({
        stage: 'queued',
        progress: 4,
        queuePosition: i + 1,
        text: `Na fila de download (posição ${i + 1})... aguardando vaga`
      });
    }
  }

  function drainQueue() {
    while (activeCount < maxConcurrent && queue.length > 0) {
      const entry = queue.shift();
      if (!entry || entry.aborted) continue;
      activeCount++;
      entry.started = true;
      updateQueuePositions();

      let execPromise;
      try {
        execPromise = Promise.resolve(entry.executorFn(entry.emitProgress, entry.controller.signal));
      } catch (syncErr) {
        execPromise = Promise.reject(syncErr);
      }

      execPromise
        .then((result) => {
          activeCount = Math.max(0, activeCount - 1);
          if (inFlight.get(entry.key) === entry) inFlight.delete(entry.key);
          if (entry.aborted) {
            entry.rejectAll(createAbortError());
          } else {
            if (result && result.filePath && existsSync(result.filePath)) {
              pruneCache();
              resultCache.delete(entry.key);
              resultCache.set(entry.key, { result, savedAt: nowFn() });
            }
            entry.resolveAll(result);
          }
          drainQueue();
        }, (err) => {
          activeCount = Math.max(0, activeCount - 1);
          if (inFlight.get(entry.key) === entry) inFlight.delete(entry.key);
          entry.rejectAll(err);
          drainQueue();
        });
    }
    if (queue.length > 0) {
      updateQueuePositions();
    }
  }

  function run(key, executorFn, runOpts = {}) {
    const onProgress = typeof runOpts.onProgress === 'function' ? runOpts.onProgress : null;
    const signal = runOpts.signal || null;

    if (signal && signal.aborted) {
      return Promise.reject(createAbortError());
    }

    const cached = getCachedResult(key);
    if (cached) {
      const cachedResult = { ...cached, cached: true };
      if (onProgress) {
        try {
          onProgress({
            stage: 'complete',
            progress: 100,
            text: 'Arquivo pronto em cache local!',
            success: true,
            ...cachedResult
          });
        } catch (e) {}
      }
      return Promise.resolve(cachedResult);
    }

    let entry = inFlight.get(key);
    if (entry && entry.aborted) entry = null;
    if (!entry) {
      entry = {
        key,
        executorFn,
        controller: new AbortController(),
        subscribers: new Set(),
        lastProgress: null,
        started: false,
        aborted: false,
        emitProgress(payload) {
          entry.lastProgress = payload;
          for (const sub of entry.subscribers) {
            if (sub.cancelled || !sub.onProgress) continue;
            try { sub.onProgress(payload); } catch (e) {}
          }
        },
        resolveAll(result) {
          const subs = Array.from(entry.subscribers);
          entry.subscribers.clear();
          for (const sub of subs) {
            sub.cleanup();
            if (!sub.cancelled) sub.resolve(result);
          }
        },
        rejectAll(err) {
          const subs = Array.from(entry.subscribers);
          entry.subscribers.clear();
          for (const sub of subs) {
            sub.cleanup();
            if (!sub.cancelled) sub.reject(err);
          }
        }
      };
      inFlight.set(key, entry);
      queue.push(entry);
    }

    return new Promise((resolve, reject) => {
      const sub = {
        onProgress,
        resolve,
        reject,
        cancelled: false,
        cleanup: () => {}
      };

      const handleAbort = () => {
        if (sub.cancelled) return;
        sub.cancelled = true;
        sub.cleanup();
        entry.subscribers.delete(sub);
        reject(createAbortError());

        if (entry.subscribers.size === 0 && !entry.aborted) {
          entry.aborted = true;
          if (inFlight.get(entry.key) === entry) inFlight.delete(entry.key);
          try { entry.controller.abort(); } catch (e) {}
          if (!entry.started) {
            const idx = queue.indexOf(entry);
            if (idx !== -1) queue.splice(idx, 1);
            updateQueuePositions();
          }
        }
      };

      if (signal && typeof signal.addEventListener === 'function') {
        signal.addEventListener('abort', handleAbort, { once: true });
        sub.cleanup = () => {
          try { signal.removeEventListener('abort', handleAbort); } catch (e) {}
        };
      }

      entry.subscribers.add(sub);
      if (entry.lastProgress && onProgress) {
        try { onProgress(entry.lastProgress); } catch (e) {}
      }

      drainQueue();
    });
  }

  function clearCache() {
    resultCache.clear();
  }

  function getStats() {
    return {
      maxConcurrent,
      activeCount,
      queuedCount: queue.length,
      inFlightCount: inFlight.size,
      cachedCount: resultCache.size
    };
  }

  return {
    run,
    clearCache,
    getStats
  };
}

module.exports = {
  normalizeMediaCacheTarget,
  buildDownloadCacheKey,
  cleanupPartialDownloadFiles,
  resolveCompletedMediaFile,
  pruneExpiredMediaDownloads,
  createMediaDownloadCoordinator
};
