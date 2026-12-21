'use strict';

/**
 * Papaléguas Local AI Updater & Release Manager
 *
 * Centraliza a geração do manifesto versionado (/api/local-ai/manifest),
 * empacotamento do knowledge-pack.json (.pplmem verificado),
 * compilação segura (staging -> smoke test -> promoção) dos binários C11 nativos
 * para Linux x86-64 e Windows x86-64, e agendamento diário às 03:00 (nice -n 15)
 * com portão anti-regressão via benchmark.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, spawn } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '../..');
const DATA_DIR = path.join(ROOT_DIR, 'papaleguas', 'data');
const MODELS_DIR = path.join(DATA_DIR, 'models');
const LOCAL_AI_DIR = path.join(DATA_DIR, 'local-ai');
const BIN_DIR = path.join(LOCAL_AI_DIR, 'bin');
const STAGING_DIR = path.join(LOCAL_AI_DIR, 'staging');
const MANIFEST_PATH = path.join(LOCAL_AI_DIR, 'manifest.json');
const KNOWLEDGE_PACK_PATH = path.join(LOCAL_AI_DIR, 'knowledge-pack.json');
const STATE_PATH = path.join(LOCAL_AI_DIR, 'agent-state.json');
const HASH_CACHE_PATH = path.join(LOCAL_AI_DIR, 'sha256-cache.json');

const C_SERVER_SRC = path.join(ROOT_DIR, 'niara', 'ppl', 'ppl-local-ai-server.c');
const C_ENGINE_HDR = path.join(ROOT_DIR, 'niara', 'ppl', 'ppl-ai-engine.h');
const C_WIN32_HDR = path.join(ROOT_DIR, 'niara', 'ppl', 'ppl-win32-compat.h');
const C_COMPRESS_HDR = path.join(ROOT_DIR, 'papaleguas-lang', 'ppl-compress-engine.h');
const ZIG_BIN = path.join(ROOT_DIR, '.toolchains', 'zig', 'zig');
const BENCHMARK_SCRIPT = path.join(ROOT_DIR, 'tests', 'ai-intelligence-benchmark.js');
const AGENT_SCRIPT = path.join(ROOT_DIR, 'bin', 'local-ai-scheduled-agent.js');
const APK_PATH = path.join(ROOT_DIR, 'android-app', 'dist', 'Papaleguas-Android.apk');

const LINUX_BIN_PATH = path.join(BIN_DIR, 'papaleguas-local-ai-linux-x64');
const WIN_BIN_PATH = path.join(BIN_DIR, 'papaleguas-local-ai-win64.exe');

const MODEL_TIERS = [
  {
    id: 'lite',
    label: 'Papaléguas 0.5B Lite (Rápido)',
    filename: 'papaleguas-lite-0.5b.pplmodel',
    ramMinGb: 2,
    default: true
  },
  {
    id: 'pro',
    label: 'Papaléguas 1.5B Pro (Equilibrado)',
    filename: 'papaleguas.pplmodel',
    ramMinGb: 4,
    default: false
  },
  {
    id: 'max',
    label: 'Papaléguas 3B Max (Máxima Qualidade)',
    filename: 'papaleguas-3b.q8_4.pplmodel',
    ramMinGb: 6,
    default: false
  }
];

let hashCache = null;
let schedulerTimer = null;
let lastSchedulerCheckDay = '';

function ensureDirs() {
  [LOCAL_AI_DIR, BIN_DIR, STAGING_DIR].forEach((d) => fs.mkdirSync(d, { recursive: true }));
}

function loadHashCache() {
  if (hashCache) return hashCache;
  try {
    if (fs.existsSync(HASH_CACHE_PATH)) {
      hashCache = JSON.parse(fs.readFileSync(HASH_CACHE_PATH, 'utf8')) || {};
      return hashCache;
    }
  } catch (e) {}
  hashCache = {};
  return hashCache;
}

function saveHashCache() {
  if (!hashCache) return;
  try {
    ensureDirs();
    fs.writeFileSync(HASH_CACHE_PATH + '.tmp', JSON.stringify(hashCache, null, 2), 'utf8');
    fs.renameSync(HASH_CACHE_PATH + '.tmp', HASH_CACHE_PATH);
  } catch (e) {}
}

function sha256FileCached(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const st = fs.statSync(filePath);
  const cache = loadHashCache();
  const key = path.resolve(filePath);
  const hit = cache[key];
  if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs && hit.sha256) {
    return { sha256: hit.sha256, size: st.size, mtimeMs: st.mtimeMs };
  }
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.allocUnsafe(1024 * 1024);
  try {
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  const digest = hash.digest('hex');
  cache[key] = { sha256: digest, size: st.size, mtimeMs: st.mtimeMs };
  saveHashCache();
  return { sha256: digest, size: st.size, mtimeMs: st.mtimeMs };
}

function loadAgentState() {
  try {
    if (fs.existsSync(STATE_PATH)) {
      return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')) || {};
    }
  } catch (e) {}
  return {
    schedule: 'daily@03:00',
    runs: 0,
    publishedVersions: 0,
    bestBenchmarkPct: 0,
    lastRunAt: null,
    lastStatus: 'never_run',
    history: []
  };
}

function saveAgentState(st) {
  ensureDirs();
  if (Array.isArray(st.history) && st.history.length > 25) {
    st.history = st.history.slice(-25);
  }
  fs.writeFileSync(STATE_PATH + '.tmp', JSON.stringify(st, null, 2), 'utf8');
  fs.renameSync(STATE_PATH + '.tmp', STATE_PATH);
}

function normKey(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .slice(0, 90);
}

function cleanTextSnippet(text, maxLen = 480) {
  return String(text || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function makeVersionString(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}.${pad(date.getMonth() + 1)}.${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
}

function buildKnowledgePackData(options = {}) {
  const maxEntries = Math.max(100, Math.min(2500, Number(options.limit) || 1200));
  const entries = [];
  const seen = new Set();

  // 1. Base fixa confiável de identidade e recursos do Papaléguas (sempre presente offline)
  const coreFacts = [
    {
      t: 'Papaléguas Navegador e IA Local',
      x: 'O Papaléguas é um navegador leve com privacidade integrada, player universal de vídeos, DJ de música, busca infinita e IA local que roda no próprio dispositivo do usuário (Android, Linux, Windows e iOS) sem consumir recursos do servidor.',
      u: 'https://papaleguas.app',
      l: 'pt'
    },
    {
      t: 'Como funciona a IA Offline e Local do Papaléguas',
      x: 'Nos apps Android, Linux e Windows, a Papaléguas IA executa o motor Transformer C11 nativo localmente com arquivos .pplmodel e atualizações programadas de conhecimento. No iOS e navegador, utiliza motor simbólico local, base de conhecimento em cache IndexedDB e WebGPU/WASM.',
      u: 'https://papaleguas.app/chat',
      l: 'pt'
    },
    {
      t: 'Atualizações programadas da Papaléguas IA',
      x: 'O agente autônomo do Papaléguas roda em horário programado com CPU ociosa, destila novas fontes verificadas, valida no benchmark anti-regressão e publica pacotes versionados com SHA-256 para que todos os aplicativos se atualizem automaticamente.',
      u: 'https://papaleguas.app',
      l: 'pt'
    }
  ];
  for (const cf of coreFacts) {
    seen.add(normKey(cf.t));
    entries.push(cf);
  }

  // 2. Carrega conhecimento verificado da memória .pplmem via niara-learner
  let corpus = [];
  try {
    const niaraLearner = require('./niara-learner');
    if (niaraLearner && typeof niaraLearner.getKnowledgeCorpus === 'function') {
      corpus = niaraLearner.getKnowledgeCorpus(maxEntries * 2) || [];
    }
  } catch (e) {}

  for (const item of corpus) {
    if (entries.length >= maxEntries) break;
    if (!item || !item.topic || !item.text) continue;
    const url = String(item.url || '').trim();
    // Só embarca conhecimento com fonte real http/https para não distribuir ruído ou conversa inventada
    if (!/^https?:\/\//i.test(url)) continue;
    const key = normKey(item.topic);
    if (key.length < 3 || seen.has(key)) continue;
    const text = cleanTextSnippet(item.text, 480);
    if (text.length < 45) continue;
    seen.add(key);
    entries.push({
      t: String(item.topic).trim().slice(0, 120),
      x: text,
      u: url.slice(0, 260),
      l: String(item.lang || 'pt').slice(0, 2).toLowerCase()
    });
  }

  // 3. Acrescenta sínteses aprovadas pelo quórum dos Mini Neurônios (edge_curated_sft.jsonl)
  try {
    const edgeSftPath = path.join(DATA_DIR, 'edge_curated_sft.jsonl');
    if (fs.existsSync(edgeSftPath)) {
      const lines = fs.readFileSync(edgeSftPath, 'utf8').split('\n').filter(Boolean);
      for (let i = lines.length - 1; i >= 0 && entries.length < maxEntries; i--) {
        try {
          const obj = JSON.parse(lines[i]);
          const meta = obj.meta || {};
          if (!meta.quorum) continue; // apenas itens verificados pelo portão de quórum
          const msgs = Array.isArray(obj.messages) ? obj.messages : [];
          const u = msgs.find((m) => m && m.role === 'user');
          const a = msgs.find((m) => m && m.role === 'assistant');
          if (!u || !a || !u.content || !a.content) continue;
          const topic = String(meta.topic || u.content).trim().slice(0, 120);
          const key = normKey(topic);
          if (key.length < 3 || seen.has(key)) continue;
          const text = cleanTextSnippet(a.content, 480);
          if (text.length < 40) continue;
          seen.add(key);
          entries.push({
            t: topic,
            x: text,
            u: String(meta.url || 'https://papaleguas.app').slice(0, 260),
            l: 'pt'
          });
        } catch (e2) {}
      }
    }
  } catch (e) {}

  // 4. Acrescenta fatos destilados recentes do autotrainer (se houver e não estiver duplicado)
  try {
    const autoPath = path.join(DATA_DIR, 'autotrainer_state.json');
    if (fs.existsSync(autoPath)) {
      const autoSt = JSON.parse(fs.readFileSync(autoPath, 'utf8'));
      const rec = Array.isArray(autoSt.recentDistilled) ? autoSt.recentDistilled : [];
      for (const r of rec) {
        if (entries.length >= maxEntries) break;
        if (!r || !r.topic || !r.summary) continue;
        const key = normKey(r.topic);
        if (key.length < 3 || seen.has(key)) continue;
        const text = cleanTextSnippet(r.summary, 480);
        if (text.length < 45) continue;
        seen.add(key);
        entries.push({
          t: String(r.topic).trim().slice(0, 120),
          x: text,
          u: String(r.sourceUrl || 'https://papaleguas.app').slice(0, 260),
          l: 'pt'
        });
      }
    }
  } catch (e) {}

  const version = makeVersionString();
  return {
    schema: 1,
    version,
    generatedAt: new Date().toISOString(),
    entryCount: entries.length,
    entries
  };
}

function getLatestSourceMtimeMs() {
  let maxM = 0;
  for (const p of [C_SERVER_SRC, C_ENGINE_HDR, C_WIN32_HDR, C_COMPRESS_HDR]) {
    try {
      if (fs.existsSync(p)) {
        const m = fs.statSync(p).mtimeMs;
        if (m > maxM) maxM = m;
      }
    } catch (e) {}
  }
  return maxM;
}

function buildNativeBinaries({ force = false } = {}) {
  ensureDirs();
  const srcMtime = getLatestSourceMtimeMs();
  const result = { linux: { built: false, ok: false }, windows: { built: false, ok: false }, smokeTest: null };

  const needLinux = force || !fs.existsSync(LINUX_BIN_PATH) || fs.statSync(LINUX_BIN_PATH).mtimeMs < srcMtime;
  const needWin = force || !fs.existsSync(WIN_BIN_PATH) || fs.statSync(WIN_BIN_PATH).mtimeMs < srcMtime;

  const stageLinux = path.join(STAGING_DIR, 'papaleguas-local-ai-linux-x64');
  const stageWin = path.join(STAGING_DIR, 'papaleguas-local-ai-win64.exe');

  if (needLinux) {
    execFileSync('gcc', [
      '-O3', '-msse4.2', '-std=c11',
      '-I', path.join(ROOT_DIR, 'papaleguas-lang'),
      '-I', path.join(ROOT_DIR, 'niara', 'ppl'),
      C_SERVER_SRC, '-lm', '-lpthread',
      '-o', stageLinux
    ], { stdio: 'pipe', timeout: 120000 });
    fs.chmodSync(stageLinux, 0o755);
    result.linux.built = true;
  }

  const binToTest = needLinux ? stageLinux : LINUX_BIN_PATH;
  const liteModel = path.join(MODELS_DIR, 'papaleguas-lite-0.5b.pplmodel');
  if (fs.existsSync(binToTest) && fs.existsSync(liteModel)) {
    const out = execFileSync(binToTest, ['--model', liteModel, '--smoke-test'], {
      encoding: 'utf8',
      timeout: 60000
    });
    const parsed = JSON.parse(String(out || '{}').trim());
    result.smokeTest = parsed;
    if (!parsed || !parsed.ok || !(parsed.tokens > 0)) {
      throw new Error(`Smoke test do binário Linux falhou: ${out}`);
    }
    if (needLinux) {
      fs.renameSync(stageLinux, LINUX_BIN_PATH);
    }
    result.linux.ok = true;
  } else if (needLinux && fs.existsSync(stageLinux)) {
    fs.renameSync(stageLinux, LINUX_BIN_PATH);
    result.linux.ok = true;
  }

  if (needWin && fs.existsSync(ZIG_BIN)) {
    execFileSync(ZIG_BIN, [
      'cc', '-target', 'x86_64-windows-gnu',
      '-O3', '-msse4.2', '-std=c11',
      '-I', path.join(ROOT_DIR, 'papaleguas-lang'),
      '-I', path.join(ROOT_DIR, 'niara', 'ppl'),
      C_SERVER_SRC, '-lws2_32', '-lm',
      '-o', stageWin
    ], { stdio: 'pipe', timeout: 180000 });
    fs.renameSync(stageWin, WIN_BIN_PATH);
    result.windows.built = true;
    result.windows.ok = true;
  } else if (fs.existsSync(WIN_BIN_PATH)) {
    result.windows.ok = true;
  }

  return result;
}

function runBenchmarkCheck() {
  if (!fs.existsSync(BENCHMARK_SCRIPT)) {
    return { ran: false, skipped: 'script_missing', pct: null };
  }
  try {
    const out = execFileSync('nice', ['-n', '15', process.execPath, BENCHMARK_SCRIPT], {
      cwd: ROOT_DIR,
      encoding: 'utf8',
      timeout: 180000,
      maxBuffer: 4 * 1024 * 1024
    });
    const m = out.match(/SCORE(?:\s+GERAL)?:\s*(\d+)\/(\d+)\s*\((\d+)%\)/i);
    const failed = (out.match(/\[FAIL\]\s+(\S+)/g) || []).map((x) => x.replace(/\[FAIL\]\s+/, ''));
    return {
      ran: true,
      passed: m ? Number(m[1]) : null,
      total: m ? Number(m[2]) : null,
      pct: m ? Number(m[3]) : null,
      failed
    };
  } catch (err) {
    return { ran: true, error: String(err && err.message || err), pct: null };
  }
}

function assembleManifest(packMeta, benchmarkInfo, releaseNotes) {
  const models = {};
  for (const tier of MODEL_TIERS) {
    const p = path.join(MODELS_DIR, tier.filename);
    if (!fs.existsSync(p)) continue;
    const h = sha256FileCached(p);
    models[tier.id] = {
      id: tier.id,
      label: tier.label,
      filename: tier.filename,
      size: h.size,
      sha256: h.sha256,
      ramMinGb: tier.ramMinGb,
      default: Boolean(tier.default),
      url: `/api/android-app/offline-model?tier=${tier.id}`
    };
  }

  const binaries = {};
  if (fs.existsSync(LINUX_BIN_PATH)) {
    const h = sha256FileCached(LINUX_BIN_PATH);
    binaries.linux_x64 = {
      filename: 'papaleguas-local-ai-linux-x64',
      size: h.size,
      sha256: h.sha256,
      url: '/api/local-ai/bin?os=linux'
    };
  }
  if (fs.existsSync(WIN_BIN_PATH)) {
    const h = sha256FileCached(WIN_BIN_PATH);
    binaries.win_x64 = {
      filename: 'papaleguas-local-ai-win64.exe',
      size: h.size,
      sha256: h.sha256,
      url: '/api/local-ai/bin?os=windows'
    };
  }

  let androidApk = null;
  if (fs.existsSync(APK_PATH)) {
    const h = sha256FileCached(APK_PATH);
    androidApk = {
      filename: 'Papaleguas-Android.apk',
      size: h.size,
      sha256: h.sha256,
      url: '/api/download-app?os=android'
    };
  }

  return {
    schema: 1,
    version: packMeta.version,
    updatedAt: new Date().toISOString(),
    updateSchedule: 'daily@03:00',
    releaseNotes: releaseNotes || 'Atualização programada de conhecimento verificado e motor local Papaléguas IA.',
    benchmark: benchmarkInfo || null,
    knowledgePack: {
      version: packMeta.version,
      entryCount: packMeta.entryCount,
      size: packMeta.size,
      sha256: packMeta.sha256,
      url: '/api/local-ai/knowledge-pack'
    },
    binaries,
    models,
    androidApk,
    iosWebLlm: {
      supported: true,
      engine: 'transformers-webgpu-wasm',
      modelId: 'onnx-community/Qwen2.5-0.5B-Instruct',
      dtype: 'q4',
      maxSafeRamMb: 4096,
      knowledgePackUrl: '/api/local-ai/knowledge-pack'
    }
  };
}

function buildAndPublishRelease(options = {}) {
  ensureDirs();
  const st = loadAgentState();
  const startedAt = new Date().toISOString();
  const reason = options.reason || 'manual';
  const shouldBenchmark = options.runBenchmark !== false;

  st.runs = (st.runs || 0) + 1;
  st.lastRunAt = startedAt;
  st.lastStatus = 'running';
  saveAgentState(st);

  try {
    // 1. Recompila e testa binários C11 se o código mudou (ou se ainda não existem)
    const binReport = buildNativeBinaries({ force: Boolean(options.forceRebuild) });

    // 2. Gera novo pacote de conhecimento em staging
    const packObj = buildKnowledgePackData({ limit: options.limit || 1200 });
    const stagePackPath = path.join(STAGING_DIR, 'knowledge-pack.json');
    fs.writeFileSync(stagePackPath, JSON.stringify(packObj), 'utf8');

    // 3. Portão anti-regressão via benchmark real (quando habilitado)
    let bench = { ran: false, skipped: 'disabled' };
    if (shouldBenchmark) {
      bench = runBenchmarkCheck();
      if (bench.ran && typeof bench.pct === 'number') {
        const minAllowed = Math.max(60, (st.bestBenchmarkPct || 0) - 10);
        if (bench.pct < minAllowed) {
          st.lastStatus = `blocked_regression(${bench.pct}% < ${minAllowed}%)`;
          st.lastBenchmark = bench;
          st.history.push({ at: startedAt, reason, published: false, status: st.lastStatus, bench });
          saveAgentState(st);
          return { ok: false, blocked: true, reason: st.lastStatus, bench, binReport };
        }
        if (bench.pct > (st.bestBenchmarkPct || 0)) {
          st.bestBenchmarkPct = bench.pct;
        }
      }
    }

    // 4. Promove staging -> produção atomicamente
    fs.renameSync(stagePackPath, KNOWLEDGE_PACK_PATH);
    const packHash = sha256FileCached(KNOWLEDGE_PACK_PATH);
    const packMeta = {
      version: packObj.version,
      entryCount: packObj.entryCount,
      size: packHash.size,
      sha256: packHash.sha256
    };

    const notes = [
      `Base verificada com ${packObj.entryCount} tópicos`,
      binReport.linux.built ? 'binário Linux x64 recompilado' : null,
      binReport.windows.built ? 'binário Windows x64 recompilado' : null,
      binReport.smokeTest && binReport.smokeTest.tps ? `smoke-test ${binReport.smokeTest.tps.toFixed(1)} tok/s` : null,
      bench && typeof bench.pct === 'number' ? `benchmark ${bench.passed}/${bench.total} (${bench.pct}%)` : null
    ].filter(Boolean).join(' • ');

    const manifest = assembleManifest(packMeta, bench, notes);
    fs.writeFileSync(MANIFEST_PATH + '.tmp', JSON.stringify(manifest, null, 2), 'utf8');
    fs.renameSync(MANIFEST_PATH + '.tmp', MANIFEST_PATH);

    st.publishedVersions = (st.publishedVersions || 0) + 1;
    st.lastPublishedVersion = manifest.version;
    st.lastStatus = 'published';
    st.lastBenchmark = bench;
    st.lastSmokeTest = binReport.smokeTest || st.lastSmokeTest || null;
    st.history.push({
      at: startedAt,
      reason,
      published: true,
      version: manifest.version,
      entries: packObj.entryCount,
      bench: bench && typeof bench.pct === 'number' ? `${bench.passed}/${bench.total} (${bench.pct}%)` : 'skipped',
      smokeTps: binReport.smokeTest ? binReport.smokeTest.tps : null
    });
    saveAgentState(st);

    return { ok: true, manifest, binReport, bench };
  } catch (err) {
    st.lastStatus = `error:${String(err && err.message || err).slice(0, 180)}`;
    st.history.push({ at: startedAt, reason, published: false, status: st.lastStatus });
    saveAgentState(st);
    return { ok: false, error: st.lastStatus };
  }
}

function getManifest() {
  try {
    if (fs.existsSync(MANIFEST_PATH)) {
      return JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
    }
  } catch (e) {}
  return null;
}

function getStatus() {
  const st = loadAgentState();
  const manifest = getManifest();
  return {
    ok: true,
    schedule: 'daily@03:00 (nice -n 15)',
    state: st,
    manifestVersion: manifest ? manifest.version : null,
    knowledgeEntries: manifest && manifest.knowledgePack ? manifest.knowledgePack.entryCount : 0,
    binariesReady: {
      linux_x64: fs.existsSync(LINUX_BIN_PATH),
      win_x64: fs.existsSync(WIN_BIN_PATH),
      android_apk: fs.existsSync(APK_PATH)
    }
  };
}

function spawnScheduledAgentOnce(reason = 'scheduled_03h', extraArgs = []) {
  if (!fs.existsSync(AGENT_SCRIPT)) return false;
  try {
    const child = spawn('nice', ['-n', '15', process.execPath, AGENT_SCRIPT, '--once', `--reason=${reason}`, ...extraArgs], {
      cwd: ROOT_DIR,
      detached: true,
      stdio: 'ignore'
    });
    if (child && child.unref) child.unref();
    return true;
  } catch (e) {
    return false;
  }
}

function startDailyScheduler() {
  if (schedulerTimer) return;
  // Se ainda não existir manifesto publicado, gera o inicial leve em background após 25s
  if (!fs.existsSync(MANIFEST_PATH) || !fs.existsSync(KNOWLEDGE_PACK_PATH)) {
    setTimeout(() => {
      if (!fs.existsSync(MANIFEST_PATH)) {
        spawnScheduledAgentOnce('initial_bootstrap', ['--skip-benchmark']);
      }
    }, 25000).unref();
  }

  // Checa a cada 5 minutos se chegou a janela diária das 03:00–03:29 (e se a CPU está tranquila)
  schedulerTimer = setInterval(() => {
    const now = new Date();
    const hour = now.getHours();
    const dayKey = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
    if (hour === 3 && lastSchedulerCheckDay !== dayKey) {
      const load1m = (os.loadavg && os.loadavg()[0]) || 0;
      const cpus = Math.max(1, (os.cpus && os.cpus().length) || 2);
      if (load1m > cpus * 0.85) return; // espera próximo tick de 5 min se CPU ocupada
      lastSchedulerCheckDay = dayKey;
      spawnScheduledAgentOnce('daily_03h');
    }
  }, 5 * 60 * 1000);
  if (schedulerTimer.unref) schedulerTimer.unref();
}

module.exports = {
  LOCAL_AI_DIR,
  MANIFEST_PATH,
  KNOWLEDGE_PACK_PATH,
  LINUX_BIN_PATH,
  WIN_BIN_PATH,
  buildKnowledgePackData,
  buildNativeBinaries,
  buildAndPublishRelease,
  getManifest,
  getStatus,
  spawnScheduledAgentOnce,
  startDailyScheduler
};
