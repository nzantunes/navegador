'use strict';

/**
 * Monitor em Tempo Real de CPU, Memória RAM, Temperatura e Processo Papaléguas
 * -----------------------------------------------------------------------------
 * - Leituras diretas do kernel Linux (/proc/stat, /proc/meminfo, /sys/class/thermal)
 *   sem spawn de processos externos (~0,1 ms por coleta).
 * - Fallback multiplataforma via módulo nativo `os` (Windows/macOS).
 * - Mantém histórico circular dos últimos 60 pontos para gráficos em tempo real.
 * - Ticker automático de 1,5s ativo apenas enquanto o Painel Admin estiver consultando
 *   (pausa sozinho após 30s sem acesso → 0% de overhead em repouso).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

let pplRuntime = null;
try { pplRuntime = require('../papaleguas-lang/runtime'); } catch (e) {}

const MAX_HISTORY = 60;
const SAMPLE_INTERVAL_MS = 1500;
const ACTIVE_WINDOW_MS = 30000;

let prevCpuSnap = null;
let prevProcCpu = null;
let prevProcHrNs = null;
let cachedTempPath = undefined; // undefined = not probed yet, null = unavailable
let cachedCpuModel = '';
let history = [];
let latestSnapshot = null;
let lastRequestedAt = 0;
let samplerTimer = null;

function readProcStat() {
  try {
    if (process.platform !== 'linux') return null;
    const raw = fs.readFileSync('/proc/stat', 'utf8');
    const lines = raw.split('\n');
    let total = null;
    const cores = [];
    for (const line of lines) {
      if (!line.startsWith('cpu')) break;
      const parts = line.trim().split(/\s+/);
      const label = parts[0];
      const user = Number(parts[1] || 0);
      const nice = Number(parts[2] || 0);
      const sys = Number(parts[3] || 0);
      const idle = Number(parts[4] || 0);
      const iowait = Number(parts[5] || 0);
      const irq = Number(parts[6] || 0);
      const softirq = Number(parts[7] || 0);
      const steal = Number(parts[8] || 0);
      const idleAll = idle + iowait;
      const nonIdle = user + nice + sys + irq + softirq + steal;
      const sum = idleAll + nonIdle;
      if (label === 'cpu') {
        total = { idle: idleAll, total: sum };
      } else if (/^cpu\d+$/.test(label)) {
        cores.push({ core: Number(label.slice(3)), idle: idleAll, total: sum });
      }
    }
    if (!total) return null;
    return { total, cores };
  } catch (e) {
    return null;
  }
}

function readOsCpusFallback() {
  const list = os.cpus() || [];
  let sumIdle = 0;
  let sumTotal = 0;
  const cores = list.map((c, idx) => {
    const t = c.times || {};
    const idle = Number(t.idle || 0);
    const total = Number(t.user || 0) + Number(t.nice || 0) + Number(t.sys || 0) + Number(t.irq || 0) + idle;
    sumIdle += idle;
    sumTotal += total;
    return { core: idx, idle, total };
  });
  return { total: { idle: sumIdle, total: sumTotal }, cores };
}

function readCpuSnapshot() {
  return readProcStat() || readOsCpusFallback();
}

function readCpuTempC() {
  if (process.platform !== 'linux') return null;
  try {
    if (cachedTempPath === undefined) {
      cachedTempPath = null;
      const base = '/sys/class/thermal';
      if (fs.existsSync(base)) {
        const zones = fs.readdirSync(base).filter((z) => z.startsWith('thermal_zone'));
        const preferred = ['x86_pkg_temp', 'coretemp', 'k10temp', 'cpu-thermal', 'cpu_thermal', 'soc_thermal'];
        let fallbackPath = null;
        for (const z of zones) {
          const typeFile = path.join(base, z, 'type');
          const tempFile = path.join(base, z, 'temp');
          if (!fs.existsSync(tempFile)) continue;
          let zType = '';
          try { zType = fs.readFileSync(typeFile, 'utf8').trim().toLowerCase(); } catch (e) {}
          try {
            const rawVal = Number(fs.readFileSync(tempFile, 'utf8').trim());
            const deg = rawVal > 1000 ? rawVal / 1000 : rawVal;
            if (!Number.isFinite(deg) || deg <= 5 || deg >= 130) continue;
            if (preferred.some((p) => zType.includes(p))) {
              cachedTempPath = tempFile;
              break;
            }
            if (!fallbackPath) fallbackPath = tempFile;
          } catch (e) {}
        }
        if (!cachedTempPath && fallbackPath) cachedTempPath = fallbackPath;
      }
    }
    if (!cachedTempPath) return null;
    const rawVal = Number(fs.readFileSync(cachedTempPath, 'utf8').trim());
    const deg = rawVal > 1000 ? rawVal / 1000 : rawVal;
    if (!Number.isFinite(deg) || deg <= 0 || deg >= 130) return null;
    return Number(deg.toFixed(1));
  } catch (e) {
    return null;
  }
}

function readMemoryStats() {
  const procMem = process.memoryUsage();
  let totalBytes = os.totalmem();
  let availableBytes = os.freemem();
  let cachedBytes = 0;
  let swapTotalBytes = 0;
  let swapFreeBytes = 0;

  if (process.platform === 'linux') {
    try {
      const raw = fs.readFileSync('/proc/meminfo', 'utf8');
      const map = {};
      for (const line of raw.split('\n')) {
        const m = line.match(/^([A-Za-z0-9_()]+):\s+(\d+)/);
        if (m) map[m[1]] = Number(m[2]) * 1024;
      }
      if (map.MemTotal > 0) totalBytes = map.MemTotal;
      if (typeof map.MemAvailable === 'number' && map.MemAvailable >= 0) {
        availableBytes = map.MemAvailable;
      } else if (typeof map.MemFree === 'number') {
        availableBytes = map.MemFree + (map.Buffers || 0) + (map.Cached || 0);
      }
      cachedBytes = (map.Buffers || 0) + (map.Cached || 0) + (map.SReclaimable || 0);
      swapTotalBytes = map.SwapTotal || 0;
      swapFreeBytes = map.SwapFree || 0;
    } catch (e) {}
  }

  const usedBytes = Math.max(0, totalBytes - availableBytes);
  const usagePct = totalBytes > 0 ? Number(((usedBytes / totalBytes) * 100).toFixed(1)) : 0;
  const swapUsedBytes = Math.max(0, swapTotalBytes - swapFreeBytes);
  const swapPct = swapTotalBytes > 0 ? Number(((swapUsedBytes / swapTotalBytes) * 100).toFixed(1)) : 0;

  let pplzRamCache = null;
  try {
    const zMod = pplRuntime ? pplRuntime.loadNativeModule('ppl_compress') : null;
    if (zMod && typeof zMod.stats_json === 'function') {
      const st = JSON.parse(String(zMod.stats_json() || '{}'));
      if (st && st.ok && st.ramCache) pplzRamCache = st.ramCache;
    }
  } catch (e) {}

  return {
    totalBytes,
    usedBytes,
    availableBytes,
    cachedBytes,
    usagePct,
    swapTotalBytes,
    swapUsedBytes,
    swapPct,
    processRssBytes: procMem.rss || 0,
    processHeapUsedBytes: procMem.heapUsed || 0,
    processHeapTotalBytes: procMem.heapTotal || 0,
    processExternalBytes: procMem.external || 0,
    pplzRamCache
  };
}

function collectSample() {
  const now = Date.now();
  const curCpu = readCpuSnapshot();
  const osCpus = os.cpus() || [];
  const coreCount = Math.max(1, curCpu.cores.length || osCpus.length || 1);

  if (!cachedCpuModel && osCpus[0] && osCpus[0].model) {
    cachedCpuModel = String(osCpus[0].model).replace(/\s+/g, ' ').trim();
  }

  let speedMhz = 0;
  if (osCpus.length > 0) {
    let totalMhz = 0;
    for (const c of osCpus) totalMhz += Number(c.speed || 0);
    speedMhz = Math.round(totalMhz / osCpus.length);
  }

  let cpuPct = 0;
  let perCore = [];

  if (prevCpuSnap) {
    const dTotal = curCpu.total.total - prevCpuSnap.total.total;
    const dIdle = curCpu.total.idle - prevCpuSnap.total.idle;
    if (dTotal > 0) {
      cpuPct = Number(Math.max(0, Math.min(100, ((dTotal - dIdle) / dTotal) * 100)).toFixed(1));
    } else if (latestSnapshot && latestSnapshot.cpu) {
      cpuPct = latestSnapshot.cpu.usagePct;
    }

    perCore = curCpu.cores.map((c, idx) => {
      const p = prevCpuSnap.cores[idx];
      let pct = 0;
      if (p) {
        const dt = c.total - p.total;
        const di = c.idle - p.idle;
        if (dt > 0) pct = Number(Math.max(0, Math.min(100, ((dt - di) / dt) * 100)).toFixed(1));
        else if (latestSnapshot && latestSnapshot.cpu && latestSnapshot.cpu.perCore[idx]) {
          pct = latestSnapshot.cpu.perCore[idx].pct;
        }
      }
      return { core: c.core, pct };
    });
  } else {
    perCore = curCpu.cores.map((c) => ({ core: c.core, pct: 0 }));
  }

  prevCpuSnap = curCpu;

  // Processo Node.js CPU %
  const curProcCpu = process.cpuUsage();
  const curHrNs = process.hrtime.bigint();
  let processCpuPct = 0;
  let processCpuSystemPct = 0;
  if (prevProcCpu && prevProcHrNs) {
    const elapsedUs = Number(curHrNs - prevProcHrNs) / 1000;
    const dProcUs = (curProcCpu.user - prevProcCpu.user) + (curProcCpu.system - prevProcCpu.system);
    if (elapsedUs > 50000) {
      processCpuPct = Number(Math.max(0, Math.min(100 * coreCount, (dProcUs / elapsedUs) * 100)).toFixed(1));
      processCpuSystemPct = Number(Math.max(0, Math.min(100, processCpuPct / coreCount)).toFixed(1));
    } else if (latestSnapshot && latestSnapshot.cpu) {
      processCpuPct = latestSnapshot.cpu.processCpuPct;
      processCpuSystemPct = latestSnapshot.cpu.processCpuSystemPct;
    }
  }
  prevProcCpu = curProcCpu;
  prevProcHrNs = curHrNs;

  const ram = readMemoryStats();
  const tempC = readCpuTempC();
  const loadAvg = os.loadavg().map((v) => Number(v.toFixed(2)));

  const point = {
    ts: now,
    cpuPct,
    ramPct: ram.usagePct,
    procCpuPct: processCpuSystemPct,
    procRssMb: Number((ram.processRssBytes / (1024 * 1024)).toFixed(1))
  };
  history.push(point);
  if (history.length > MAX_HISTORY) {
    history = history.slice(history.length - MAX_HISTORY);
  }

  latestSnapshot = {
    ok: true,
    ts: now,
    hostname: os.hostname(),
    platform: `${os.type()} ${os.release()} (${os.arch()})`,
    cpu: {
      usagePct: cpuPct,
      perCore,
      cores: coreCount,
      model: cachedCpuModel || 'CPU',
      speedMhz,
      loadAvg,
      processCpuPct,
      processCpuSystemPct,
      tempC
    },
    ram,
    uptime: {
      serverSeconds: Math.floor(process.uptime()),
      systemSeconds: Math.floor(os.uptime())
    },
    history
  };

  return latestSnapshot;
}

function ensureSamplerRunning() {
  if (samplerTimer) return;
  samplerTimer = setInterval(() => {
    if (Date.now() - lastRequestedAt > ACTIVE_WINDOW_MS) {
      clearInterval(samplerTimer);
      samplerTimer = null;
      return;
    }
    try { collectSample(); } catch (e) {}
  }, SAMPLE_INTERVAL_MS);
  if (samplerTimer.unref) samplerTimer.unref();
}

function getSystemResourcesSnapshot() {
  const now = Date.now();
  lastRequestedAt = now;
  ensureSamplerRunning();
  if (!latestSnapshot || (now - latestSnapshot.ts) >= 900) {
    return collectSample();
  }
  return latestSnapshot;
}

// Baseline inicial no boot (sem iniciar timer em repouso)
try {
  prevCpuSnap = readCpuSnapshot();
  prevProcCpu = process.cpuUsage();
  prevProcHrNs = process.hrtime.bigint();
} catch (e) {}

module.exports = {
  getSystemResourcesSnapshot
};
