// PPL Web Worker — Executa módulos .ppl.wasm e tarefas pesadas de ranking/filtragem
// diretamente na CPU do cliente (thread separada, zero travamento na UI principal).
'use strict';

const wasmExports = {};

async function loadWasmModule(name) {
  if (wasmExports[name]) return wasmExports[name];
  if (typeof WebAssembly === 'undefined') return null;
  try {
    const res = await fetch('/api/ppl-wasm?module=' + encodeURIComponent(name));
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    const inst = await WebAssembly.instantiate(buf, {});
    if (inst && inst.instance && inst.instance.exports) {
      wasmExports[name] = inst.instance.exports;
      return wasmExports[name];
    }
  } catch (e) {}
  return null;
}

// Pré-carrega os módulos WASM no boot do Worker (no APK são servidos em 0ms dos assets embarcados)
Promise.allSettled([
  loadWasmModule('apk_engine'),
  loadWasmModule('client_guard'),
  loadWasmModule('rate_guard'),
  loadWasmModule('bm25_engine'),
  loadWasmModule('music_engine'),
  loadWasmModule('video_stream'),
  loadWasmModule('cast_engine'),
  loadWasmModule('market_engine')
]);

function foldText(s) {
  try {
    return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  } catch (e) {
    return String(s || '').toLowerCase();
  }
}

async function rankVideosInWorker(videos, query) {
  if (!Array.isArray(videos) || videos.length === 0) return [];
  const cg = await loadWasmModule('client_guard');
  const qNorm = foldText(query || '').trim();
  const seen = new Set();
  const scored = [];
  for (let i = 0; i < videos.length; i++) {
    const v = videos[i];
    if (!v || !v.id || seen.has(v.id)) continue;
    seen.add(v.id);
    const title = foldText(v.title || '');
    const channel = foldText(v.channel || '');
    let score = 100 - Math.min(80, i * 2);
    if (cg && typeof cg.score_home_feed_item === 'function') {
      try {
        const ageHours = Math.max(0, Math.floor(Number(v.ageHours) || 12));
        const wasmScore = Number(cg.score_home_feed_item(
          v.isLive ? 1 : 0,
          v.isGoogleTrend ? 1 : 0,
          (v.liked || v.relatedToLiked) ? 1 : 0,
          BigInt(ageHours),
          (v.thumbnail || v.thumb) ? 1 : 0
        ));
        score = wasmScore - Math.min(40, i);
      } catch (e) {}
    } else {
      if (v.isGoogleTrend) score += 25;
      if (v.liked || v.relatedToLiked) score += 35;
    }
    if (qNorm.length >= 3) {
      if (title.includes(qNorm)) score += 45;
      if (channel.includes(qNorm)) score += 20;
    }
    scored.push({ v, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.map((x) => x.v);
}

async function rankTracksInWorker(tracks, query, recentTitles) {
  if (!Array.isArray(tracks) || tracks.length === 0) return [];
  const me = await loadWasmModule('music_engine');
  const qNorm = foldText(query || '').trim();
  const recentSet = new Set((Array.isArray(recentTitles) ? recentTitles : []).map((t) => foldText(t).trim()));
  const artistCounts = new Map();
  const scored = [];
  for (let i = 0; i < tracks.length; i++) {
    const tr = tracks[i];
    if (!tr || !tr.title) continue;
    const tNorm = foldText(tr.title).trim();
    const aNorm = foldText(tr.artist || '').trim();
    const sameArtist = artistCounts.get(aNorm) || 0;
    if (aNorm) artistCounts.set(aNorm, sameArtist + 1);
    const isRecent = recentSet.has(tNorm);

    let titleScore = 0;
    if (qNorm.length >= 2) {
      if (tNorm === qNorm) titleScore += 140;
      else if (tNorm.includes(qNorm)) titleScore += 80;
      if (aNorm && aNorm.includes(qNorm)) titleScore += 50;
    }

    let score = 100 + titleScore - (isRecent ? 85 : 0) - Math.min(40, sameArtist * 20);
    if (me && typeof me.score_audio_candidate === 'function' && typeof me.score_dj_playlist_diversity === 'function') {
      try {
        const audioScore = Number(me.score_audio_candidate(
          BigInt(Math.max(0, Math.floor(Number(tr.duration) || 210))),
          BigInt(Math.max(0, Math.floor(Number(tr.bitrate) || 128))),
          (tr.isOfficial || tr.verified) ? 1 : 0,
          BigInt(Math.max(0, Math.floor(titleScore)))
        ));
        const divScore = Number(me.score_dj_playlist_diversity(
          BigInt(sameArtist),
          isRecent ? 1 : 0,
          BigInt(i)
        ));
        score = audioScore + divScore;
      } catch (e) {}
    }
    scored.push({ tr, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.map((x) => x.tr);
}

async function rankCastDevicesInWorker(devices) {
  if (!Array.isArray(devices) || devices.length === 0) return [];
  const ce = await loadWasmModule('cast_engine');
  const now = Date.now();
  const mapType = (d) => {
    const id = String((d && d.id) || '').toLowerCase();
    const tp = String((d && d.type) || '').toLowerCase();
    if (id.startsWith('samsung-')) return 4;
    if (id.startsWith('lg-')) return 5;
    if (id.startsWith('airplay-')) return 6;
    if (tp === 'roku') return 1;
    if (tp === 'dlna') return 2;
    if (tp === 'chromecast') return 3;
    return 0;
  };
  const scored = devices.map((d) => {
    let score = 50;
    const ageSec = Math.max(0, Math.floor((now - (d.lastSeen || now)) / 1000));
    const hasFriendly = Boolean(d.name && !/^Smart TV \(|^Chromecast \/ (?:Google|Android) TV \(/i.test(d.name));
    if (ce && typeof ce.score_cast_device === 'function') {
      try {
        score = Number(ce.score_cast_device(
          BigInt(mapType(d)),
          hasFriendly ? 1 : 0,
          BigInt(ageSec),
          d.isManual ? 1 : 0
        ));
      } catch (e) {}
    }
    return { d, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.map((x) => x.d);
}

function filterWebResultsInWorker(items, filterMode, query) {
  if (!Array.isArray(items)) return [];
  const mode = String(filterMode || 'all').toLowerCase();
  const qNorm = foldText(query || '').trim();
  return items.filter((item) => {
    if (!item) return false;
    const url = String(item.url || '').toLowerCase();
    if (mode === 'official') {
      return /\.(gov|edu|org|mil)(\.[a-z]{2})?(\/|$)/i.test(url);
    }
    if (mode === 'recent') {
      return Boolean(item.date || item.publishedAt);
    }
    if (qNorm && mode === 'match') {
      return foldText((item.title || '') + ' ' + url + ' ' + (item.snippet || '')).includes(qNorm);
    }
    return true;
  });
}

self.onmessage = async function (ev) {
  const data = ev && ev.data ? ev.data : {};
  const id = data.id;
  const op = data.op;
  try {
    let result = null;
    if (op === 'ping') {
      result = { ok: true, wasmLoaded: Object.keys(wasmExports) };
    } else if (op === 'rankVideos') {
      result = await rankVideosInWorker(data.videos, data.query);
    } else if (op === 'rankTracks') {
      result = await rankTracksInWorker(data.tracks, data.query, data.recentTitles);
    } else if (op === 'rankCastDevices') {
      result = await rankCastDevicesInWorker(data.devices);
    } else if (op === 'clampEqGain') {
      const me = await loadWasmModule('music_engine');
      const scaled = Math.round((Number(data.gainDb) || 0) * 10);
      if (me && typeof me.clamp_eq_gain_db === 'function') {
        result = Number(me.clamp_eq_gain_db(BigInt(scaled))) / 10;
      } else {
        result = Math.max(-12, Math.min(12, Number(data.gainDb) || 0));
      }
    } else if (op === 'classifyMarketSignal') {
      const mk = await loadWasmModule('market_engine');
      if (mk && typeof mk.classify_trade_signal === 'function') {
        const sig = Number(mk.classify_trade_signal(
          BigInt(Math.max(0, Math.round((Number(data.rsi) || 50) * 100))),
          data.aboveSma7 ? 1 : 0,
          data.aboveSma21 ? 1 : 0,
          data.sma7AboveSma21 ? 1 : 0,
          BigInt(Math.round((Number(data.pct24h) || 0) * 100)),
          BigInt(Math.max(0, Math.min(100, Math.round(Number(data.rangePosPct) || 50))))
        ));
        result = { signalCode: sig, wasm: true };
      } else {
        result = { signalCode: 3, wasm: false };
      }
    } else if (op === 'filterWebResults') {
      result = filterWebResultsInWorker(data.items, data.filterMode, data.query);
    } else if (op === 'computeBackoff') {
      const rg = await loadWasmModule('rate_guard');
      if (rg && typeof rg.compute_backoff_ms === 'function') {
        result = Number(rg.compute_backoff_ms(
          BigInt(Math.max(1, Math.floor(Number(data.attempt) || 1))),
          BigInt(Math.max(50, Math.floor(Number(data.baseMs) || 250))),
          BigInt(Math.max(250, Math.floor(Number(data.maxMs) || 8000)))
        ));
      } else {
        const step = Math.min(8, Math.max(1, Number(data.attempt) || 1));
        result = Math.min(Number(data.maxMs) || 8000, (Number(data.baseMs) || 250) * (1 << (step - 1)));
      }
    } else if (op === 'selectEndpoint') {
      const cg = await loadWasmModule('client_guard');
      if (cg && typeof cg.select_best_endpoint === 'function') {
        result = Number(cg.select_best_endpoint(
          BigInt(Math.max(0, Math.floor(Number(data.lanRttMs) || 0))),
          BigInt(Math.max(0, Math.floor(Number(data.tunnelRttMs) || 0))),
          BigInt(Math.max(0, Math.floor(Number(data.consecutiveErrors) || 0)))
        ));
      } else {
        result = (Number(data.consecutiveErrors) || 0) >= 2 ? 2 : 1;
      }
    } else if (op === 'computeApkProfile') {
      const ae = await loadWasmModule('apk_engine');
      const tel = (data && data.telemetry) || {};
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
        result = {
          wasm: true,
          frameCacheDepth: Number(ae.optimal_frame_cache_depth(BigInt(ramMb), isLowRam ? 1 : 0, BigInt(batteryPct))),
          ramCacheEntries: Number(ae.optimal_ram_cache_entries(BigInt(ramMb), isLowRam ? 1 : 0)),
          mediaPrewarmCount: Number(ae.optimal_media_prewarm_count(isWifi ? 1 : 0, BigInt(batteryPct), isCharging ? 1 : 0, BigInt(ramMb))),
          downloadTimeoutMs: Number(ae.optimal_download_timeout_ms(isWifi ? 1 : 0, BigInt(rttMs), 1n)),
          downloadRetryTimeoutMs: Number(ae.optimal_download_timeout_ms(isWifi ? 1 : 0, BigInt(rttMs), 2n)),
          shouldDeferBackground: Boolean(Number(ae.should_defer_background_work(BigInt(batteryPct), isCharging ? 1 : 0, isPowerSave ? 1 : 0, isHidden ? 1 : 0))),
          workerBudgetMs: Number(ae.compute_apk_worker_budget_ms(BigInt(cpuCores), isPowerSave ? 1 : 0, BigInt(batteryPct))),
          cacheMode: Number(ae.select_apk_cache_mode(isOnline ? 1 : 0, isMetered ? 1 : 0, BigInt(Math.max(0, Math.floor(Number(tel.cacheAgeSec) || 0)))))
        };
      } else {
        result = {
          wasm: false,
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
    } else if (op === 'bm25Score') {
      const bm = await loadWasmModule('bm25_engine');
      if (bm && typeof bm.bm25_term_score === 'function') {
        result = Number(bm.bm25_term_score(
          BigInt(Math.max(0, Math.floor(Number(data.tf) || 0))),
          BigInt(Math.max(1, Math.floor(Number(data.docLen) || 100))),
          BigInt(Math.max(1, Math.floor(Number(data.avgDocLen) || 100))),
          BigInt(Math.max(0, Math.floor(Number(data.docFreq) || 1))),
          BigInt(Math.max(1, Math.floor(Number(data.totalDocs) || 100)))
        ));
      } else {
        result = 0;
      }
    }
    self.postMessage({ id, ok: true, result, wasmLoaded: Object.keys(wasmExports) });
  } catch (err) {
    self.postMessage({ id, ok: false, error: err && err.message ? err.message : String(err) });
  }
};
