'use strict';

/**
 * Gerenciador de Armazenamento em HD Externo (USB/SATA) + Compactador Nativo PPLZ v1
 * -----------------------------------------------------------------------------------
 * - Detecta automaticamente HDs externos plug-and-play (lsblk + /media + /run/media + /mnt)
 *   ou caminho manual configurado (PAPALEGUAS_EXT_HD / Painel Admin).
 * - Direciona automaticamente tudo que precisa de espaço e velocidade com PPLZ:
 *   1) Memória ilimitada da IA (.pplz, .pplmem PPMZ e arquivos históricos compactados)
 *   2) Cache L3 persistente em disco compactado (.pplz) para aliviar RAM e acelerar buscas
 *   3) Downloads pesados de mídia (BaixaTube / Música / Vídeos)
 *   4) Índice de busca Rust (.pplz) e backups compactados automáticos
 *   5) Modelos grandes de IA (.pplmodel) quando presentes no HD Externo
 * - Fallback 100% transparente para o SSD interno se o HD Externo for desconectado.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

let pplRuntime = null;
try { pplRuntime = require('../papaleguas-lang/runtime'); } catch (e) {}

const LOCAL_DATA_DIR = path.join(__dirname, '../papaleguas/data');
const CONFIG_FILE = path.join(LOCAL_DATA_DIR, 'storage_config.json');
const LOCAL_DOWNLOADS_DIR = path.join(os.homedir(), '.papaleguas_downloads');
const LOCAL_ARCHIVE_DIR = path.join(LOCAL_DATA_DIR, 'archive');
const LOCAL_DISK_CACHE_DIR = path.join(LOCAL_DATA_DIR, 'pplz_disk_cache');

const EXT_FOLDER_NAME = 'papaleguas-storage';
const HOTPLUG_POLL_MS = 15000;
const AUTO_SYNC_INTERVAL_MS = 20 * 60 * 1000; // 20 min
const EXT_DISK_CACHE_BUDGET_BYTES = 8 * 1024 * 1024 * 1024;   // 8 GB no HD Externo
const LOCAL_DISK_CACHE_BUDGET_BYTES = 256 * 1024 * 1024;      // 256 MB no SSD interno

let config = {
  mode: 'auto',      // 'auto' | 'custom' | 'internal'
  customPath: '',
  useForDownloads: true,
  useForMemory: true,
  useForDiskCache: true
};

let state = {
  detectedDrives: [],
  activeExternal: null, // { mountPoint, rootDir, label, device, fstype, totalBytes, freeBytes, source }
  lastScanAt: null,
  lastSyncAt: null,
  lastSyncSummary: null,
  diskCacheHits: 0,
  diskCacheMisses: 0,
  diskCacheWrites: 0,
  migratedChunks: 0
};

let hotplugTimer = null;
let autoSyncTimer = null;
let syncInFlight = false;

function getPplCompress() {
  try {
    const mod = pplRuntime ? pplRuntime.loadNativeModule('ppl_compress') : null;
    return (mod && typeof mod.compress_file === 'function' && typeof mod.write_file === 'function') ? mod : null;
  } catch (e) {
    return null;
  }
}

function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        config = Object.assign(config, parsed);
      }
    }
  } catch (e) {}
  if (process.env.PAPALEGUAS_EXT_HD && !config.customPath) {
    config.mode = 'custom';
    config.customPath = String(process.env.PAPALEGUAS_EXT_HD).trim();
  }
}

function saveConfig() {
  try {
    fs.mkdirSync(LOCAL_DATA_DIR, { recursive: true });
    const tmp = `${CONFIG_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(config, null, 2), 'utf8');
    fs.renameSync(tmp, CONFIG_FILE);
  } catch (e) {}
}

function getFsSpaceStats(targetDir) {
  try {
    if (typeof fs.statfsSync === 'function') {
      const st = fs.statfsSync(targetDir);
      const bsize = Number(st.bsize || 4096);
      const totalBytes = Number(st.blocks || 0) * bsize;
      const freeBytes = Number(st.bavail || st.bfree || 0) * bsize;
      return { totalBytes, freeBytes };
    }
  } catch (e) {}
  return { totalBytes: 0, freeBytes: 0 };
}

function isDirWritable(dirPath) {
  try {
    if (!dirPath || !fs.existsSync(dirPath)) return false;
    const st = fs.statSync(dirPath);
    if (!st.isDirectory()) return false;
    const probe = path.join(dirPath, `.ppl_write_probe_${process.pid}`);
    fs.writeFileSync(probe, 'ok', 'utf8');
    fs.unlinkSync(probe);
    return true;
  } catch (e) {
    return false;
  }
}

function ensureStorageLayout(rootDir) {
  const dirs = {
    root: rootDir,
    memory: path.join(rootDir, 'memory'),
    archive: path.join(rootDir, 'memory', 'archive'),
    cache: path.join(rootDir, 'cache'),
    downloads: path.join(rootDir, 'downloads'),
    models: path.join(rootDir, 'models'),
    backups: path.join(rootDir, 'backups')
  };
  for (const d of Object.values(dirs)) {
    fs.mkdirSync(d, { recursive: true });
  }
  return dirs;
}

function isSystemMountPoint(mp) {
  const s = String(mp || '').trim();
  if (!s || s === '/' || s.startsWith('/boot') || s.startsWith('/snap') ||
      s.startsWith('/sys') || s.startsWith('/proc') || s.startsWith('/dev') ||
      s.startsWith('/run/user') || s.startsWith('/run/credentials') || s === '/tmp') {
    return true;
  }
  return false;
}

function detectExternalDrives() {
  const found = [];
  const seenMounts = new Set();

  const tryAddMount = (mountPoint, meta = {}) => {
    const cleanMp = path.resolve(String(mountPoint || '').trim());
    if (!cleanMp || seenMounts.has(cleanMp) || isSystemMountPoint(cleanMp)) return;
    if (!fs.existsSync(cleanMp)) return;
    seenMounts.add(cleanMp);
    const space = getFsSpaceStats(cleanMp);
    // Ignora partições minúsculas (< 128 MB) que costumam ser EFI/imagens ISO
    if (space.totalBytes > 0 && space.totalBytes < 128 * 1024 * 1024) return;
    const writable = isDirWritable(cleanMp);
    found.push({
      mountPoint: cleanMp,
      rootDir: path.join(cleanMp, EXT_FOLDER_NAME),
      label: String(meta.label || path.basename(cleanMp) || 'HD Externo'),
      device: String(meta.device || ''),
      fstype: String(meta.fstype || ''),
      tran: String(meta.tran || ''),
      removable: Boolean(meta.removable),
      writable,
      totalBytes: space.totalBytes,
      freeBytes: space.freeBytes,
      totalGb: Number((space.totalBytes / (1024 ** 3)).toFixed(2)),
      freeGb: Number((space.freeBytes / (1024 ** 3)).toFixed(2)),
      source: String(meta.source || 'scan')
    });
  };

  // 1) Consulta lsblk JSON (Linux): detecta qualquer USB / disco removível / HD secundário montado
  try {
    const raw = execFileSync('lsblk', ['-J', '-b', '-o', 'NAME,LABEL,MOUNTPOINT,SIZE,RM,TRAN,FSTYPE,TYPE'], {
      timeout: 2500,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    });
    const parsed = JSON.parse(raw || '{}');
    const walk = (nodes, parentTran = '', parentRm = false) => {
      if (!Array.isArray(nodes)) return;
      for (const n of nodes) {
        const tran = String(n.tran || parentTran || '').toLowerCase();
        const rm = Boolean(n.rm === true || n.rm === 1 || n.rm === '1' || parentRm);
        const mp = String(n.mountpoint || '').trim();
        const isExternalCandidate = Boolean(
          mp && !isSystemMountPoint(mp) &&
          (tran === 'usb' || tran === 'mmc' || tran === 'nvme-usb' || rm ||
           mp.startsWith('/media/') || mp.startsWith('/run/media/') || mp.startsWith('/mnt/'))
        );
        if (isExternalCandidate) {
          tryAddMount(mp, {
            label: n.label || path.basename(mp),
            device: n.name ? `/dev/${n.name}` : '',
            fstype: n.fstype || '',
            tran,
            removable: rm,
            source: 'lsblk'
          });
        }
        if (Array.isArray(n.children)) walk(n.children, tran, rm);
      }
    };
    walk(parsed.blockdevices || []);
  } catch (e) {}

  // 2) Varredura direta nos diretórios padrão de montagem de HD Externo Linux
  const userName = (os.userInfo && os.userInfo().username) || process.env.USER || '';
  const mountParents = [
    userName ? path.join('/media', userName) : '',
    userName ? path.join('/run/media', userName) : '',
    '/media',
    '/mnt'
  ].filter(Boolean);

  for (const parent of mountParents) {
    try {
      if (!fs.existsSync(parent)) continue;
      for (const entry of fs.readdirSync(parent, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        if (parent === '/media' && entry.name === userName) continue;
        const full = path.join(parent, entry.name);
        tryAddMount(full, { label: entry.name, source: 'mount-dir' });
      }
    } catch (e) {}
  }

  // Ordena priorizando graváveis e com maior espaço livre
  found.sort((a, b) => {
    if (a.writable !== b.writable) return a.writable ? -1 : 1;
    return (b.freeBytes || 0) - (a.freeBytes || 0);
  });
  return found;
}

function refreshExternalStorage() {
  const prevMount = state.activeExternal ? state.activeExternal.mountPoint : '';
  const drives = detectExternalDrives();
  state.detectedDrives = drives;
  state.lastScanAt = new Date().toISOString();

  let chosen = null;
  if (config.mode === 'internal') {
    chosen = null;
  } else if (config.mode === 'custom' && config.customPath) {
    const customResolved = path.resolve(config.customPath);
    if (fs.existsSync(customResolved) && isDirWritable(customResolved)) {
      const space = getFsSpaceStats(customResolved);
      const rootDir = path.basename(customResolved) === EXT_FOLDER_NAME
        ? customResolved
        : path.join(customResolved, EXT_FOLDER_NAME);
      chosen = {
        mountPoint: customResolved,
        rootDir,
        label: path.basename(customResolved) || 'HD Personalizado',
        device: 'custom',
        fstype: '',
        writable: true,
        totalBytes: space.totalBytes,
        freeBytes: space.freeBytes,
        totalGb: Number((space.totalBytes / (1024 ** 3)).toFixed(2)),
        freeGb: Number((space.freeBytes / (1024 ** 3)).toFixed(2)),
        source: 'custom'
      };
    }
  } else {
    chosen = drives.find((d) => d.writable) || null;
  }

  if (chosen) {
    try {
      ensureStorageLayout(chosen.rootDir);
      state.activeExternal = chosen;
    } catch (e) {
      state.activeExternal = null;
    }
  } else {
    state.activeExternal = null;
  }

  const newMount = state.activeExternal ? state.activeExternal.mountPoint : '';
  if (newMount && newMount !== prevMount) {
    console.log(`[EXT-HD + PPLZ] 💾 HD Externo ativado automaticamente: ${state.activeExternal.label} (${state.activeExternal.mountPoint} • ${state.activeExternal.freeGb} GB livres)`);
    // Ao conectar um HD externo, migra arquivos antigos e sincroniza tudo compactado em PPLZ!
    setTimeout(() => { syncAllToExternalHd().catch(() => {}); }, 1500);
  } else if (!newMount && prevMount) {
    console.log(`[EXT-HD + PPLZ] ⚠️ HD Externo desconectado (${prevMount}) — operando normalmente no SSD interno com PPLZ.`);
  }

  return state.activeExternal;
}

function isExternalActive() {
  if (!state.activeExternal) return false;
  try {
    if (fs.existsSync(state.activeExternal.rootDir)) return true;
  } catch (e) {}
  state.activeExternal = null;
  return false;
}

function getActiveDownloadsDir() {
  if (config.useForDownloads && isExternalActive()) {
    const dir = path.join(state.activeExternal.rootDir, 'downloads');
    try {
      fs.mkdirSync(dir, { recursive: true });
      return dir;
    } catch (e) {}
  }
  try { fs.mkdirSync(LOCAL_DOWNLOADS_DIR, { recursive: true }); } catch (e) {}
  return LOCAL_DOWNLOADS_DIR;
}

function getAllDownloadsDirs() {
  const dirs = [];
  if (isExternalActive()) {
    dirs.push(path.join(state.activeExternal.rootDir, 'downloads'));
  }
  dirs.push(LOCAL_DOWNLOADS_DIR);
  return Array.from(new Set(dirs.map((d) => path.resolve(d))));
}

function getArchiveDir() {
  if (config.useForMemory && isExternalActive()) {
    const dir = path.join(state.activeExternal.rootDir, 'memory', 'archive');
    try {
      fs.mkdirSync(dir, { recursive: true });
      return dir;
    } catch (e) {}
  }
  try { fs.mkdirSync(LOCAL_ARCHIVE_DIR, { recursive: true }); } catch (e) {}
  return LOCAL_ARCHIVE_DIR;
}

function getDiskCacheDir() {
  if (config.useForDiskCache && isExternalActive()) {
    const dir = path.join(state.activeExternal.rootDir, 'cache');
    try {
      fs.mkdirSync(dir, { recursive: true });
      return dir;
    } catch (e) {}
  }
  try { fs.mkdirSync(LOCAL_DISK_CACHE_DIR, { recursive: true }); } catch (e) {}
  return LOCAL_DISK_CACHE_DIR;
}

function resolveModelFile(defaultModelPath) {
  if (isExternalActive() && defaultModelPath) {
    const extCandidate = path.join(state.activeExternal.rootDir, 'models', path.basename(defaultModelPath));
    try {
      if (fs.existsSync(extCandidate) && fs.statSync(extCandidate).size > 1024 * 1024) {
        return extCandidate;
      }
    } catch (e) {}
  }
  return defaultModelPath;
}

// Espelha um arquivo já compactado (.pplz / .pplmem) para o HD Externo de forma assíncrona (zero travamento!)
function mirrorFileToExternal(localFilePath, subFolder = 'memory', targetName = '') {
  if (!config.useForMemory || !isExternalActive()) return false;
  if (!localFilePath || !fs.existsSync(localFilePath)) return false;
  try {
    const destDir = path.join(state.activeExternal.rootDir, subFolder);
    const destPath = path.join(destDir, targetName || path.basename(localFilePath));
    const tmpPath = `${destPath}.tmp`;
    fs.promises.mkdir(destDir, { recursive: true })
      .then(() => fs.promises.copyFile(localFilePath, tmpPath))
      .then(() => fs.promises.rename(tmpPath, destPath))
      .catch(() => {});
    return true;
  } catch (e) {
    return false;
  }
}

// =========================================================================
// CACHE L3 PERSISTENTE EM DISCO COMPACTADO VIA PPLZ (HD Externo ou SSD)
// =========================================================================
function diskCacheKeyPath(cacheKey) {
  const hash = crypto.createHash('sha1').update(String(cacheKey || '')).digest('hex');
  return path.join(getDiskCacheDir(), `${hash}.pplz`);
}

function diskCacheSet(cacheKey, payloadStr, ttlMs = 0) {
  const zMod = getPplCompress();
  if (!zMod || !cacheKey || typeof payloadStr !== 'string' || payloadStr.length < 4096) return false;
  try {
    const envelope = JSON.stringify({
      k: String(cacheKey).slice(0, 180),
      exp: ttlMs > 0 ? (Date.now() + Number(ttlMs)) : 0,
      v: payloadStr
    });
    const outPath = diskCacheKeyPath(cacheKey);
    const res = JSON.parse(String(zMod.write_file(outPath, envelope) || '{}'));
    if (res && res.ok) {
      state.diskCacheWrites += 1;
      return true;
    }
  } catch (e) {}
  return false;
}

function diskCacheGet(cacheKey) {
  const zMod = getPplCompress();
  if (!zMod || !cacheKey) return '';
  try {
    const p = diskCacheKeyPath(cacheKey);
    if (!fs.existsSync(p)) {
      state.diskCacheMisses += 1;
      return '';
    }
    const raw = String(zMod.read_file(p) || '');
    if (!raw) {
      state.diskCacheMisses += 1;
      return '';
    }
    const env = JSON.parse(raw);
    if (env && env.exp && Date.now() > Number(env.exp)) {
      fs.promises.unlink(p).catch(() => {});
      state.diskCacheMisses += 1;
      return '';
    }
    if (env && typeof env.v === 'string') {
      state.diskCacheHits += 1;
      return env.v;
    }
  } catch (e) {}
  state.diskCacheMisses += 1;
  return '';
}

function diskCacheDel(cacheKey) {
  if (!cacheKey) return false;
  try {
    const p = diskCacheKeyPath(cacheKey);
    if (fs.existsSync(p)) {
      fs.promises.unlink(p).catch(() => {});
      return true;
    }
  } catch (e) {}
  return false;
}

function pruneDiskCache() {
  try {
    const dir = getDiskCacheDir();
    if (!fs.existsSync(dir)) return 0;
    const budget = isExternalActive() ? EXT_DISK_CACHE_BUDGET_BYTES : LOCAL_DISK_CACHE_BUDGET_BYTES;
    const entries = fs.readdirSync(dir)
      .filter((f) => f.endsWith('.pplz'))
      .map((f) => {
        const full = path.join(dir, f);
        try {
          const st = fs.statSync(full);
          return { full, size: st.size, mtimeMs: st.mtimeMs };
        } catch (e) { return null; }
      })
      .filter(Boolean);

    let total = entries.reduce((acc, x) => acc + x.size, 0);
    if (total <= budget) return 0;
    entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
    let removed = 0;
    for (const item of entries) {
      if (total <= budget * 0.85) break;
      try {
        fs.unlinkSync(item.full);
        total -= item.size;
        removed += 1;
      } catch (e) {}
    }
    return removed;
  } catch (e) {
    return 0;
  }
}

// =========================================================================
// COMPACTAÇÃO EM LOTE PPLZ & SINCRONIZAÇÃO COM HD EXTERNO
// =========================================================================
async function syncAllToExternalHd() {
  if (syncInFlight) return { ok: false, busy: true };
  syncInFlight = true;
  const started = Date.now();
  const zMod = getPplCompress();
  const extActive = isExternalActive();
  const summary = {
    ok: true,
    targetMode: extActive ? 'external-hd' : 'internal-ssd',
    targetDir: extActive ? state.activeExternal.rootDir : LOCAL_DATA_DIR,
    compressedFiles: [],
    mirroredFiles: [],
    migratedArchiveChunks: 0,
    totalRawBytes: 0,
    totalCompBytes: 0,
    elapsedMs: 0
  };

  try {
    const backupDir = extActive
      ? path.join(state.activeExternal.rootDir, 'backups')
      : path.join(LOCAL_DATA_DIR, 'pplz_backups');
    await fs.promises.mkdir(backupDir, { recursive: true });

    // 1) Compacta arquivos de dados pesados com PPLZ v1 (índice Rust, analytics, logs grandes, etc.)
    const filesToCompress = [
      { src: path.join(LOCAL_DATA_DIR, 'rust_search_index.json'), outName: 'rust_search_index.pplz' },
      { src: path.join(LOCAL_DATA_DIR, 'lh-report.json'), outName: 'lh-report.pplz' }
    ];

    if (zMod) {
      for (const item of filesToCompress) {
        if (!fs.existsSync(item.src)) continue;
        try {
          const st = fs.statSync(item.src);
          if (st.size < 1024) continue;
          const dest = path.join(backupDir, item.outName);
          const r = JSON.parse(String(zMod.compress_file(item.src, dest) || '{}'));
          if (r && r.ok) {
            summary.compressedFiles.push({
              file: item.outName,
              rawBytes: r.rawBytes,
              compBytes: r.compBytes,
              ratio: r.ratio,
              savedPct: r.savedPct
            });
            summary.totalRawBytes += Number(r.rawBytes || 0);
            summary.totalCompBytes += Number(r.compBytes || 0);
          }
        } catch (e) {}
      }
    }

    // 2) Limpa niara_memory.json legado se niara_memory.pplz já existe e é íntegro (economiza 3,3+ MB imediatos!)
    const pplzMem = path.join(LOCAL_DATA_DIR, 'niara_memory.pplz');
    const legacyJsonMem = path.join(LOCAL_DATA_DIR, 'niara_memory.json');
    if (zMod && fs.existsSync(pplzMem) && fs.existsSync(legacyJsonMem)) {
      try {
        const stPplz = fs.statSync(pplzMem);
        if (stPplz.size > 1024) {
          await fs.promises.unlink(legacyJsonMem);
        }
      } catch (e) {}
    }

    // 3) Se o HD Externo estiver conectado, espelha memória já compactada + migra arquivos históricos locais!
    if (extActive) {
      const extMemDir = path.join(state.activeExternal.rootDir, 'memory');
      const extArcDir = path.join(extMemDir, 'archive');
      await fs.promises.mkdir(extArcDir, { recursive: true });

      for (const fname of ['niara_memory.pplz', 'papaleguas_memory.pplmem']) {
        const src = path.join(LOCAL_DATA_DIR, fname);
        if (fs.existsSync(src)) {
          const dst = path.join(extMemDir, fname);
          const tmp = `${dst}.tmp`;
          await fs.promises.copyFile(src, tmp);
          await fs.promises.rename(tmp, dst);
          const sz = fs.statSync(dst).size;
          summary.mirroredFiles.push({ file: fname, bytes: sz });
        }
      }

      // Migra blocos .pplz locais do arquivo ilimitado para o HD Externo
      if (fs.existsSync(LOCAL_ARCHIVE_DIR)) {
        const localArcFiles = fs.readdirSync(LOCAL_ARCHIVE_DIR).filter((f) => f.endsWith('.pplz') || f.endsWith('.ndjson'));
        for (const af of localArcFiles) {
          const src = path.join(LOCAL_ARCHIVE_DIR, af);
          if (af.endsWith('.ndjson') && zMod) {
            const dst = path.join(extArcDir, af.replace(/\.ndjson$/, '.pplz'));
            const r = JSON.parse(String(zMod.compress_file(src, dst) || '{}'));
            if (r && r.ok) {
              await fs.promises.unlink(src).catch(() => {});
              summary.migratedArchiveChunks += 1;
              state.migratedChunks += 1;
            }
          } else {
            const dst = path.join(extArcDir, af);
            const tmp = `${dst}.tmp`;
            await fs.promises.copyFile(src, tmp);
            await fs.promises.rename(tmp, dst);
            await fs.promises.unlink(src).catch(() => {});
            summary.migratedArchiveChunks += 1;
            state.migratedChunks += 1;
          }
        }
      }
    }

    pruneDiskCache();
    summary.elapsedMs = Date.now() - started;
    summary.savedBytes = Math.max(0, summary.totalRawBytes - summary.totalCompBytes);
    summary.savedPct = summary.totalRawBytes > 0
      ? Number((100 * (summary.savedBytes / summary.totalRawBytes)).toFixed(1))
      : 0;
    state.lastSyncAt = new Date().toISOString();
    state.lastSyncSummary = summary;
    return summary;
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  } finally {
    syncInFlight = false;
  }
}

function selectExternalPath(newPath = '') {
  const clean = String(newPath || '').trim();
  if (!clean || clean.toLowerCase() === 'auto') {
    config.mode = 'auto';
    config.customPath = '';
    saveConfig();
    refreshExternalStorage();
    return { ok: true, mode: config.mode, activeExternal: state.activeExternal };
  }
  if (clean.toLowerCase() === 'internal' || clean.toLowerCase() === 'local') {
    config.mode = 'internal';
    config.customPath = '';
    saveConfig();
    refreshExternalStorage();
    return { ok: true, mode: config.mode, activeExternal: null };
  }
  const resolved = path.resolve(clean);
  if (!fs.existsSync(resolved) || !isDirWritable(resolved)) {
    return { ok: false, error: `Caminho não encontrado ou sem permissão de escrita: ${resolved}` };
  }
  config.mode = 'custom';
  config.customPath = resolved;
  saveConfig();
  refreshExternalStorage();
  return { ok: true, mode: config.mode, activeExternal: state.activeExternal };
}

function getStorageStatus() {
  const localSpace = getFsSpaceStats(LOCAL_DATA_DIR);
  const zMod = getPplCompress();
  let pplzStats = null;
  if (zMod && typeof zMod.stats_json === 'function') {
    try { pplzStats = JSON.parse(String(zMod.stats_json() || '{}')); } catch (e) {}
  }

  // Calcula tamanho atual do Cache L3 em disco
  let diskCacheFiles = 0;
  let diskCacheBytes = 0;
  try {
    const dir = getDiskCacheDir();
    if (fs.existsSync(dir)) {
      for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith('.pplz')) continue;
        try {
          diskCacheBytes += fs.statSync(path.join(dir, f)).size;
          diskCacheFiles += 1;
        } catch (e) {}
      }
    }
  } catch (e) {}

  return {
    ok: true,
    mode: config.mode,
    customPath: config.customPath,
    externalConnected: isExternalActive(),
    activeExternal: state.activeExternal,
    detectedDrives: state.detectedDrives,
    internalSsd: {
      dataDir: LOCAL_DATA_DIR,
      totalGb: Number((localSpace.totalBytes / (1024 ** 3)).toFixed(2)),
      freeGb: Number((localSpace.freeBytes / (1024 ** 3)).toFixed(2))
    },
    activePaths: {
      downloads: getActiveDownloadsDir(),
      archive: getArchiveDir(),
      diskCache: getDiskCacheDir()
    },
    diskCacheL3: {
      files: diskCacheFiles,
      bytes: diskCacheBytes,
      hits: state.diskCacheHits,
      misses: state.diskCacheMisses,
      writes: state.diskCacheWrites,
      budgetGb: Number(((isExternalActive() ? EXT_DISK_CACHE_BUDGET_BYTES : LOCAL_DISK_CACHE_BUDGET_BYTES) / (1024 ** 3)).toFixed(2))
    },
    pplz: pplzStats,
    migratedChunks: state.migratedChunks,
    lastScanAt: state.lastScanAt,
    lastSyncAt: state.lastSyncAt,
    lastSyncSummary: state.lastSyncSummary
  };
}

function startExternalStorageMonitor() {
  loadConfig();
  refreshExternalStorage();

  if (!hotplugTimer) {
    hotplugTimer = setInterval(() => {
      try { refreshExternalStorage(); } catch (e) {}
    }, HOTPLUG_POLL_MS);
    if (hotplugTimer.unref) hotplugTimer.unref();
  }
  if (!autoSyncTimer) {
    // Executa primeira compactação PPLZ leve 12s após o boot e depois a cada 20 min
    setTimeout(() => { syncAllToExternalHd().catch(() => {}); }, 12000).unref();
    autoSyncTimer = setInterval(() => {
      syncAllToExternalHd().catch(() => {});
    }, AUTO_SYNC_INTERVAL_MS);
    if (autoSyncTimer.unref) autoSyncTimer.unref();
  }
}

loadConfig();
refreshExternalStorage();

module.exports = {
  startExternalStorageMonitor,
  refreshExternalStorage,
  isExternalActive,
  getActiveDownloadsDir,
  getAllDownloadsDirs,
  getArchiveDir,
  getDiskCacheDir,
  resolveModelFile,
  mirrorFileToExternal,
  diskCacheSet,
  diskCacheGet,
  diskCacheDel,
  pruneDiskCache,
  syncAllToExternalHd,
  selectExternalPath,
  getStorageStatus
};
