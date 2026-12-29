'use strict';

/**
 * Papaléguas Edge AI Grid — Processamento Cooperativo no APK Android
 *
 * Distribui micro-tarefas seguras de processamento (JSON puro, sem código remoto)
 * para a CPU ociosa dos aparelhos Android (Wi-Fi + bateria >= 35% + temp < 40°C):
 *  1) clean_extract: limpeza de texto/HTML, extração TF-IDF das melhores frases e keywords
 *  2) score_sft: avaliação de qualidade e higienização de candidatos de treino SFT/LoRA
 *  3) simhash_dedup: cálculo de SimHash 64-bit para deduplicação semântica da memória .pplmem
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const niaraLearner = require('./niara-learner');
const pplReasoning = require('./ppl-reasoning');

const DATA_DIR = path.join(__dirname, '..', '..', 'papaleguas', 'data');
const STATE_FILE = path.join(DATA_DIR, 'ai_edge_grid_state.json');
const EDGE_SFT_FILE = path.join(DATA_DIR, 'edge_curated_sft.jsonl');
const FEEDBACKS_FILE = path.join(DATA_DIR, 'agent_feedbacks.json');
const CLEAN_SFT_FILE = path.join(__dirname, '..', 'datasets', 'papaleguas_clean_sft.jsonl');
const REASONING_MEM_FILE = path.join(DATA_DIR, 'ppl_reasoning_memory.json');

const TASK_TTL_MS = 5 * 60 * 1000;
const MAX_ACTIVE_TASKS = 200;

let state = {
  version: 2,
  enabled: false,
  totalTasksIssued: 0,
  totalTasksCompleted: 0,
  cleanExtractedCount: 0,
  sftScoredCount: 0,
  sftApprovedCount: 0,
  neuralDistilledCount: 0,
  quorumApprovedCount: 0,
  rejectedPoisonCount: 0,
  simhashIndexedCount: 0,
  duplicatesFound: 0,
  totalEdgeCpuMs: 0,
  lastResultAt: null,
  contributors: {}, // deviceId -> { lastSeenAt, tasksDone, cpuMs, model, platform, hasLlm, cores }
  recentResults: []
};

const activeTasks = new Map(); // taskId -> { id, kind, createdAt, meta }
const simhashIndex = new Map(); // hashHex -> topic
const processedKeys = new Set();
const writtenEdgeSftKeys = new Set();
const quorumPending = new Map(); // itemKey -> { votes: [{ deviceId, summary, question, answer, score, at }] }
let saveTimer = null;
let taskCursor = 0;

function extractLexicalTokens(str) {
  return decodeHtmlEntities(str)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4);
}

function lexicalOverlapRatio(sourceText, candidateText) {
  const srcSet = new Set(extractLexicalTokens(sourceText));
  const candToks = extractLexicalTokens(candidateText);
  if (srcSet.size === 0 || candToks.length === 0) return 0;
  let hits = 0;
  for (const t of candToks) {
    if (srcSet.has(t)) hits++;
  }
  return hits / candToks.length;
}

function isPoisonOrInjection(text, allowedUrl) {
  const s = String(text || '');
  if (!s.trim()) return true;
  if (/<script\b|javascript:|ignore\s+previous\s+instructions|system\s*prompt|jailbreak|eval\s*\(/i.test(s)) return true;
  // Bloqueia links injetados que não estavam na fonte original
  const urls = s.match(/https?:\/\/[^\s)>"']+/gi) || [];
  if (urls.length > 0) {
    const allowedHost = (() => {
      try { return allowedUrl ? new URL(allowedUrl).hostname.toLowerCase() : ''; } catch (e) { return ''; }
    })();
    for (const u of urls) {
      try {
        const h = new URL(u).hostname.toLowerCase();
        if (!allowedHost || h !== allowedHost) return true;
      } catch (e) { return true; }
    }
  }
  return false;
}

function countDistinctRecentDevices() {
  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  let n = 0;
  for (const [id, v] of Object.entries(state.contributors || {})) {
    if (id === 'apk_test_e2e' || id.startsWith('test_')) continue;
    const ms = v && v.lastSeenAt ? Date.parse(v.lastSeenAt) : 0;
    if (ms >= cutoff) n++;
  }
  return n;
}

function recordQuorumVote(itemKey, deviceId, payload, sourceText, sourceUrl) {
  if (isPoisonOrInjection(payload.summary || payload.answer || '', sourceUrl)) {
    state.rejectedPoisonCount = (state.rejectedPoisonCount || 0) + 1;
    return { promoted: false, rejected: 'poison_pattern' };
  }
  const candText = `${payload.summary || ''} ${payload.answer || ''}`.trim();
  const overlap = sourceText ? lexicalOverlapRatio(sourceText, candText) : 0.5;
  if (sourceText && overlap < 0.25) {
    state.rejectedPoisonCount = (state.rejectedPoisonCount || 0) + 1;
    return { promoted: false, rejected: 'low_source_grounding' };
  }

  const distinctDevices = countDistinctRecentDevices();
  // Se houver 2+ dispositivos reais ativos na rede, exige quórum de 2 dispositivos independentes;
  // com apenas 1 dispositivo ativo, promove direto se a aderência à fonte for forte (>= 0.40).
  const requiredQuorum = distinctDevices >= 2 ? 2 : 1;
  if (requiredQuorum === 1 && overlap >= 0.40) {
    state.quorumApprovedCount = (state.quorumApprovedCount || 0) + 1;
    return { promoted: true, quorum: 'single_grounded', overlap };
  }

  let entry = quorumPending.get(itemKey);
  if (!entry) {
    entry = { votes: [] };
    quorumPending.set(itemKey, entry);
    if (quorumPending.size > 1200) {
      const first = quorumPending.keys().next().value;
      if (first) quorumPending.delete(first);
    }
  }
  if (!entry.votes.some((v) => v.deviceId === deviceId)) {
    entry.votes.push(Object.assign({ deviceId, at: Date.now() }, payload));
  }
  if (entry.votes.length >= 2) {
    // Valida concordância mínima entre os 2 mini neurônios distintos
    const v0 = entry.votes[0];
    const v1 = entry.votes[1];
    const agree = lexicalOverlapRatio(`${v0.summary || ''} ${v0.answer || ''}`, `${v1.summary || ''} ${v1.answer || ''}`);
    quorumPending.delete(itemKey);
    if (agree >= 0.22 || (typeof v0.score === 'number' && typeof v1.score === 'number' && Math.abs(v0.score - v1.score) <= 0.25)) {
      state.quorumApprovedCount = (state.quorumApprovedCount || 0) + 1;
      return { promoted: true, quorum: '2_of_2', agree };
    }
    state.rejectedPoisonCount = (state.rejectedPoisonCount || 0) + 1;
    return { promoted: false, rejected: 'quorum_disagreement' };
  }
  return { promoted: false, pendingQuorum: true };
}

const HTML_ENTITY_MAP = {
  aacute: 'á', Aacute: 'Á', agrave: 'à', Agrave: 'À', acirc: 'â', Acirc: 'Â', atilde: 'ã', Atilde: 'Ã',
  eacute: 'é', Eacute: 'É', ecirc: 'ê', Ecirc: 'Ê', iacute: 'í', Iacute: 'Í',
  oacute: 'ó', Oacute: 'Ó', ocirc: 'ô', Ocirc: 'Ô', otilde: 'õ', Otilde: 'Õ',
  uacute: 'ú', Uacute: 'Ú', uuml: 'ü', Uuml: 'Ü', ccedil: 'ç', Ccedil: 'Ç',
  amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', ndash: '–', mdash: '—',
  laquo: '«', raquo: '»', ordm: 'º', ordf: 'ª', copy: '©', reg: '®'
};

function decodeHtmlEntities(txt) {
  return String(txt || '')
    .replace(/&#(\d+);/g, (_, n) => { const c = Number(n); return (c >= 32 && c <= 0x10ffff) ? String.fromCodePoint(c) : ' '; })
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => { const c = parseInt(h, 16); return (c >= 32 && c <= 0x10ffff) ? String.fromCodePoint(c) : ' '; })
    .replace(/&([a-zA-Z]+);/g, (m, name) => (Object.prototype.hasOwnProperty.call(HTML_ENTITY_MAP, name) ? HTML_ENTITY_MAP[name] : m))
    .replace(/\s+/g, ' ')
    .trim();
}

function normSftDedupKey(q) {
  return decodeHtmlEntities(q).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 140);
}

function seedWrittenEdgeSftKeys() {
  try {
    if (!fs.existsSync(EDGE_SFT_FILE)) return;
    const lines = fs.readFileSync(EDGE_SFT_FILE, 'utf8').split('\n');
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const obj = JSON.parse(line);
        const uMsg = Array.isArray(obj.messages) ? obj.messages.find((m) => m && m.role === 'user') : null;
        if (uMsg && uMsg.content) {
          const k = normSftDedupKey(uMsg.content);
          if (k) writtenEdgeSftKeys.add(k);
        }
      } catch (e) {}
    }
  } catch (e) {}
}
seedWrittenEdgeSftKeys();

function loadState() {
  try {
    if (!fs.existsSync(STATE_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (raw && typeof raw === 'object') {
      state = Object.assign({}, state, raw);
      state.enabled = process.env.PAPALEGUAS_AI_GRID_ENABLED === '1';
      if (!state.contributors || typeof state.contributors !== 'object') state.contributors = {};
      if (!Array.isArray(state.recentResults)) state.recentResults = [];
      let strippedIps = false;
      for (const dev of Object.values(state.contributors)) {
        if (dev && typeof dev === 'object' && 'ip' in dev) {
          delete dev.ip;
          strippedIps = true;
        }
      }
      if (strippedIps) scheduleSave();
    }
  } catch (e) {}
}

function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = `${STATE_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
      fs.renameSync(tmp, STATE_FILE);
    } catch (e) {}
  }, 2000);
  if (saveTimer.unref) saveTimer.unref();
}

function pruneExpiredTasks() {
  const now = Date.now();
  for (const [id, t] of activeTasks.entries()) {
    if (now - t.createdAt > TASK_TTL_MS) activeTasks.delete(id);
  }
  while (activeTasks.size > MAX_ACTIVE_TASKS) {
    const firstKey = activeTasks.keys().next().value;
    if (!firstKey) break;
    activeTasks.delete(firstKey);
  }
}

let sftDatasetCache = null;
let sftDatasetMtime = 0;

function loadSftDatasetEntries() {
  try {
    if (!fs.existsSync(CLEAN_SFT_FILE)) return [];
    const mtime = fs.statSync(CLEAN_SFT_FILE).mtimeMs;
    if (sftDatasetCache && sftDatasetMtime === mtime) return sftDatasetCache;
    const lines = fs.readFileSync(CLEAN_SFT_FILE, 'utf8').split('\n');
    const out = [];
    for (const line of lines) {
      if (!line || line.charCodeAt(0) !== 123) continue;
      try {
        const obj = JSON.parse(line);
        const msgs = Array.isArray(obj.messages) ? obj.messages : [];
        const u = msgs.find((m) => m && m.role === 'user');
        const a = msgs.find((m) => m && m.role === 'assistant');
        if (u && a && u.content && a.content && u.content.length >= 8 && a.content.length >= 35) {
          out.push({ q: String(u.content).slice(0, 320), a: String(a.content).slice(0, 1200) });
        }
      } catch (e) {}
    }
    sftDatasetCache = out;
    sftDatasetMtime = mtime;
    return out;
  } catch (e) {
    return [];
  }
}

function buildSftScoringTask() {
  const batch = [];
  // 1. Feedbacks recentes do chat ao vivo
  try {
    if (fs.existsSync(FEEDBACKS_FILE)) {
      const arr = JSON.parse(fs.readFileSync(FEEDBACKS_FILE, 'utf8'));
      if (Array.isArray(arr)) {
        for (let i = arr.length - 1; i >= 0 && batch.length < 4; i--) {
          const f = arr[i];
          if (!f || !f.message || !f.reply) continue;
          const q = String(f.message).trim();
          const a = String(f.reply).trim();
          if (q.length < 8 || a.length < 35) continue;
          const key = `sft:${q.slice(0, 60)}`;
          if (processedKeys.has(key)) continue;
          batch.push({ key, question: q.slice(0, 320), answer: a.slice(0, 1200) });
        }
      }
    }
  } catch (e) {}

  // 2. Fila profunda de 2.781+ exemplos do dataset SFT (cursor rotativo persistido!)
  if (batch.length < 4) {
    const ds = loadSftDatasetEntries();
    if (ds.length > 0) {
      let cur = Number(state.sftDatasetCursor || 0) % ds.length;
      for (let tries = 0; tries < ds.length && batch.length < 4; tries++) {
        const idx = (cur + tries) % ds.length;
        const item = ds[idx];
        const key = `sftds:${idx}`;
        if (processedKeys.has(key)) continue;
        batch.push({ key, question: item.q, answer: item.a });
      }
      state.sftDatasetCursor = (cur + 4) % ds.length;
    }
  }

  if (batch.length === 0) return null;
  return { kind: 'score_sft', items: batch };
}

function buildKnowledgeTask(preferSimhash) {
  try {
    const pool = [];
    if (niaraLearner && typeof niaraLearner.getRecentKnowledge === 'function') {
      const recent = (typeof niaraLearner.getKnowledgeCorpus === 'function'
        ? niaraLearner.getKnowledgeCorpus(500)
        : niaraLearner.getRecentKnowledge(100)) || [];
      for (const r of recent) {
        if (!r) continue;
        const text = String(r.summary || r.preview || r.text || '').trim();
        if (text.length < 45) continue;
        pool.push({
          topic: String(r.topic || 'conhecimento').trim().slice(0, 80),
          url: String(r.url || '').trim().slice(0, 260),
          text: text.slice(0, 1800)
        });
      }
    }
    // Complementa com a base curada de raciocínio + dataset SFT para SimHash/TF-IDF contínuo
    if (pool.length < 200 && fs.existsSync(REASONING_MEM_FILE)) {
      try {
        const rm = JSON.parse(fs.readFileSync(REASONING_MEM_FILE, 'utf8'));
        const curated = Array.isArray(rm && rm.curatedForLora) ? rm.curatedForLora : [];
        for (const c of curated) {
          if (!c || !c.answer || c.answer.length < 45) continue;
          pool.push({
            topic: String(c.question || c.category || 'raciocínio').trim().slice(0, 80),
            url: '',
            text: `${c.question ? `${c.question} — ` : ''}${c.answer}`.slice(0, 1800)
          });
        }
      } catch (e) {}
    }
    if (pool.length === 0) return null;

    const items = [];
    const startCur = Number(preferSimhash ? (state.simhashCursor || 0) : (state.extractCursor || 0)) % pool.length;
    const prefix = preferSimhash ? 'sh:' : 'ce:';
    for (let i = 0; i < pool.length && items.length < 4; i++) {
      const idx = (startCur + i) % pool.length;
      const r = pool[idx];
      const key = `${prefix}${idx}:${r.topic.slice(0, 24)}`;
      if (processedKeys.has(key)) continue;
      items.push({ key, topic: r.topic, url: r.url, text: r.text });
    }
    if (preferSimhash) state.simhashCursor = (startCur + 4) % pool.length;
    else state.extractCursor = (startCur + 4) % pool.length;

    if (items.length === 0) return null;
    return {
      kind: preferSimhash ? 'simhash_dedup' : 'clean_extract',
      items
    };
  } catch (e) {
    return null;
  }
}

function buildNeuralDistillTask() {
  try {
    if (!niaraLearner || typeof niaraLearner.getKnowledgeCorpus !== 'function') return null;
    const corpus = niaraLearner.getKnowledgeCorpus(600) || [];
    const sourced = corpus.filter((r) => r && r.topic && r.text && /^https?:\/\//i.test(String(r.url || '')) && String(r.text).length >= 120);
    if (sourced.length === 0) return null;
    const startCur = Number(state.neuralCursor || 0) % sourced.length;
    const items = [];
    for (let i = 0; i < sourced.length && items.length < 2; i++) {
      const idx = (startCur + i) % sourced.length;
      const r = sourced[idx];
      const topic = String(r.topic || '').trim().slice(0, 90);
      const key = `nd:${idx}:${topic.slice(0, 24)}`;
      if (processedKeys.has(key)) continue;
      items.push({
        key,
        topic,
        url: String(r.url || '').trim().slice(0, 260),
        text: String(r.text || '').trim().slice(0, 1400)
      });
    }
    state.neuralCursor = (startCur + 2) % sourced.length;
    if (items.length === 0) return null;
    return { kind: 'neural_distill', items };
  } catch (e) {
    return null;
  }
}

function touchContributor(deviceId, meta = {}, addTask = false, addCpuMs = 0) {
  const id = String(deviceId || 'apk-anon').trim().slice(0, 48);
  const nowIso = new Date().toISOString();
  const prev = state.contributors[id] || {
    firstSeenAt: nowIso,
    tasksDone: 0,
    cpuMs: 0
  };
  const platform = String(meta.platform || prev.platform || 'android').toLowerCase().trim().slice(0, 20);
  state.contributors[id] = {
    firstSeenAt: prev.firstSeenAt || nowIso,
    lastSeenAt: nowIso,
    tasksDone: (prev.tasksDone || 0) + (addTask ? 1 : 0),
    cpuMs: (prev.cpuMs || 0) + (Number(addCpuMs) || 0),
    platform,
    hasLlm: meta.hasLlm !== undefined ? Boolean(meta.hasLlm) : Boolean(prev.hasLlm),
    model: String(meta.deviceModel || meta.model || prev.model || platform).trim().slice(0, 56),
    cores: Math.max(1, Math.min(32, Number(meta.cores) || prev.cores || 4)),
    batteryPct: meta.batteryPct !== undefined ? Number(meta.batteryPct) : (prev.batteryPct !== undefined ? prev.batteryPct : null),
    charging: meta.charging !== undefined ? Boolean(meta.charging) : Boolean(prev.charging),
    tempC: meta.tempC !== undefined ? Number(meta.tempC) : (prev.tempC !== undefined ? prev.tempC : null),
    wifi: meta.wifi !== undefined ? Boolean(meta.wifi) : (prev.wifi !== undefined ? prev.wifi : true),
    appVersion: String(meta.appVersion || prev.appVersion || '').slice(0, 24),
    status: String(meta.status || prev.status || 'online').slice(0, 32)
  };
  const devKeys = Object.keys(state.contributors);
  if (devKeys.length > 120) {
    devKeys.sort((a, b) => String(state.contributors[a].lastSeenAt || '').localeCompare(String(state.contributors[b].lastSeenAt || '')));
    delete state.contributors[devKeys[0]];
  }
}

function registerHeartbeat(body = {}, _clientIp = '') {
  if (!state.enabled) return { ok: true, enabled: false, disabled: true, nextPollSec: 3600 };
  const deviceId = String(body.deviceId || 'apk-anon').trim().slice(0, 48);
  touchContributor(deviceId, Object.assign({}, body), false, 0);
  scheduleSave();
  return { ok: true, deviceId, serverTime: new Date().toISOString() };
}

function issueTask(deviceId = 'apk-anon', meta = {}) {
  if (!state.enabled) return { ok: true, enabled: false, hasTask: false, reason: 'grid_disabled', nextPollSec: 3600 };
  touchContributor(deviceId, Object.assign({}, meta, { status: 'requesting_task' }), false, 0);
  pruneExpiredTasks();

  // Reseta cache de chaves processadas se esgotar para manter ciclos contínuos com dados novos
  if (processedKeys.size > 1500) processedKeys.clear();

  const wantsNeural = Boolean(meta.hasLlm);
  const cycle = state.totalTasksIssued % (wantsNeural ? 4 : 3);
  let spec = null;
  if (wantsNeural && cycle === 0) {
    spec = buildNeuralDistillTask() || buildSftScoringTask() || buildKnowledgeTask(false);
  } else if (cycle === 0) {
    spec = buildSftScoringTask() || buildKnowledgeTask(false) || buildKnowledgeTask(true);
  } else if (cycle === 1) {
    spec = buildKnowledgeTask(false) || buildKnowledgeTask(true) || buildSftScoringTask();
  } else if (cycle === 2) {
    spec = buildKnowledgeTask(true) || buildKnowledgeTask(false) || buildSftScoringTask();
  } else {
    spec = buildSftScoringTask() || buildKnowledgeTask(false);
  }

  if (!spec || !Array.isArray(spec.items) || spec.items.length === 0) {
    return { ok: true, hasTask: false, nextPollSec: 90 };
  }

  const taskId = `edge_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  activeTasks.set(taskId, {
    id: taskId,
    kind: spec.kind,
    deviceId: String(deviceId || 'apk-anon').slice(0, 48),
    platform: String(meta.platform || 'android').slice(0, 20),
    createdAt: Date.now(),
    items: spec.items
  });
  state.totalTasksIssued += 1;
  scheduleSave();

  return {
    ok: true,
    hasTask: true,
    taskId,
    kind: spec.kind,
    items: spec.items.map((it) => ({
      key: it.key,
      topic: it.topic || '',
      url: it.url || '',
      text: it.text || '',
      question: it.question || '',
      answer: it.answer || ''
    })),
    nextPollSec: wantsNeural ? 120 : 90
  };
}

function submitResult(body = {}) {
  if (!state.enabled) return { ok: false, enabled: false, error: 'grid_disabled' };
  const taskId = String(body.taskId || '').trim();
  const deviceId = String(body.deviceId || 'apk-anon').trim().slice(0, 48);
  const cpuMs = Math.max(0, Math.min(60000, Number(body.cpuMs) || 0));
  const deviceModel = String(body.deviceModel || 'Android').trim().slice(0, 48);
  const cores = Math.max(1, Math.min(32, Number(body.cores) || 4));
  const results = Array.isArray(body.results) ? body.results : [];

  const task = activeTasks.get(taskId);
  if (!task) {
    return { ok: false, error: 'task_not_found_or_expired' };
  }
  activeTasks.delete(taskId);

  let applied = 0;
  let approvedNow = 0;
  let dupesNow = 0;

  const origByKey = new Map();
  for (const it of (task.items || [])) {
    if (it && it.key) origByKey.set(String(it.key), it);
  }
  let quorumPendingNow = 0;

  if (task.kind === 'neural_distill') {
    const linesToAppend = [];
    for (const r of results) {
      if (!r || !r.key) continue;
      const orig = origByKey.get(String(r.key));
      if (!orig) continue;
      const summary = decodeHtmlEntities(r.summary || r.answer || '').slice(0, 620);
      const question = decodeHtmlEntities(r.question || `O que é ${orig.topic}?`).slice(0, 220);
      const answer = decodeHtmlEntities(r.answer || summary).slice(0, 900);
      if (summary.length < 40 || answer.length < 35) continue;
      if (pplReasoning && typeof pplReasoning.isForeignOrNoisyText === 'function' && pplReasoning.isForeignOrNoisyText(summary, orig.url)) continue;

      const qCheck = recordQuorumVote(String(r.key), deviceId, { summary, question, answer }, orig.text, orig.url);
      if (qCheck.pendingQuorum) {
        quorumPendingNow++;
        continue;
      }
      if (!qCheck.promoted) continue;

      processedKeys.add(String(r.key));
      const dedupKey = normSftDedupKey(question);
      if (!dedupKey || !writtenEdgeSftKeys.has(dedupKey)) {
        if (dedupKey) writtenEdgeSftKeys.add(dedupKey);
        linesToAppend.push(JSON.stringify({
          messages: [
            { role: 'system', content: 'Você é a Papaléguas IA, assistente conversacional em português do Brasil.' },
            { role: 'user', content: question },
            { role: 'assistant', content: answer }
          ],
          meta: {
            source: `mini-neuron-${task.platform || 'desktop'}`,
            topic: orig.topic,
            url: orig.url,
            quorum: qCheck.quorum,
            device: deviceModel,
            at: new Date().toISOString()
          }
        }));
      }
      try {
        if (niaraLearner && typeof niaraLearner.learnFromSnippets === 'function') {
          niaraLearner.learnFromSnippets(orig.topic, [`${summary}${orig.url ? ` | Fonte: ${orig.url}` : ''}`.slice(0, 720)], 'mini-neuron');
        }
      } catch (e) {}
      state.neuralDistilledCount = (state.neuralDistilledCount || 0) + 1;
      approvedNow++;
      applied++;
    }
    if (linesToAppend.length > 0) {
      try {
        fs.mkdirSync(DATA_DIR, { recursive: true });
        fs.appendFileSync(EDGE_SFT_FILE, linesToAppend.join('\n') + '\n', 'utf8');
      } catch (e) {}
    }
  } else if (task.kind === 'clean_extract') {
    for (const r of results) {
      if (!r || !r.key) continue;
      const orig = origByKey.get(String(r.key));
      const cleanSummary = decodeHtmlEntities(r.cleanSummary || '');
      const topic = decodeHtmlEntities((orig && orig.topic) || r.topic || 'edge').slice(0, 80);
      const url = String((orig && orig.url) || r.url || '').trim();
      const keywords = Array.isArray(r.keywords) ? r.keywords.slice(0, 6).map((k) => decodeHtmlEntities(k)).filter(Boolean) : [];
      if (cleanSummary.length < 40) continue;
      if (pplReasoning && typeof pplReasoning.isForeignOrNoisyText === 'function' && pplReasoning.isForeignOrNoisyText(cleanSummary, url)) continue;

      const qCheck = recordQuorumVote(String(r.key), deviceId, { summary: cleanSummary }, orig ? orig.text : '', url);
      if (qCheck.pendingQuorum) {
        quorumPendingNow++;
        continue;
      }
      if (!qCheck.promoted) continue;

      processedKeys.add(String(r.key));
      const formatted = keywords.length
        ? `${cleanSummary} [Tags: ${keywords.join(', ')}]${url ? ` | Fonte: ${url}` : ''}`
        : (url ? `${cleanSummary} | Fonte: ${url}` : cleanSummary);
      try {
        if (niaraLearner && typeof niaraLearner.learnFromSnippets === 'function') {
          niaraLearner.learnFromSnippets(topic, [formatted.slice(0, 720)], 'mini-neuron');
        }
        state.cleanExtractedCount += 1;
        applied++;
      } catch (e) {}
    }
  } else if (task.kind === 'score_sft') {
    const linesToAppend = [];
    for (const r of results) {
      if (!r || !r.key) continue;
      const orig = origByKey.get(String(r.key));
      state.sftScoredCount += 1;
      const score = Number(r.qualityScore) || 0;
      const q = decodeHtmlEntities((orig && orig.question) || r.question || '');
      const a = decodeHtmlEntities((orig && orig.answer) || r.cleanAnswer || '');
      if (score >= 0.72 && q.length >= 8 && a.length >= 35) {
        const qCheck = recordQuorumVote(String(r.key), deviceId, { summary: a, score }, orig ? orig.answer : a, '');
        if (qCheck.pendingQuorum) {
          quorumPendingNow++;
          continue;
        }
        if (!qCheck.promoted) continue;

        processedKeys.add(String(r.key));
        const dedupKey = normSftDedupKey(q);
        if (dedupKey && writtenEdgeSftKeys.has(dedupKey)) {
          state.duplicatesFound += 1;
          dupesNow++;
          continue;
        }
        if (dedupKey) {
          if (writtenEdgeSftKeys.size >= 25000) writtenEdgeSftKeys.clear();
          writtenEdgeSftKeys.add(dedupKey);
        }
        if (pplReasoning && typeof pplReasoning.verifyAndPolishAnswer === 'function') {
          try {
            pplReasoning.verifyAndPolishAnswer(q, a, [], { source: 'mini-neuron-curated', collectForLora: true });
          } catch (e) {}
        }
        linesToAppend.push(JSON.stringify({
          messages: [
            { role: 'system', content: 'Você é a Papaléguas IA, assistente conversacional em português do Brasil.' },
            { role: 'user', content: q },
            { role: 'assistant', content: a }
          ],
          meta: { source: `mini-neuron-${task.platform || 'app'}`, score: Number(score.toFixed(2)), quorum: qCheck.quorum, device: deviceModel, at: new Date().toISOString() }
        }));
        state.sftApprovedCount += 1;
        approvedNow++;
        applied++;
      } else {
        processedKeys.add(String(r.key));
      }
    }
    if (linesToAppend.length > 0) {
      try {
        fs.mkdirSync(DATA_DIR, { recursive: true });
        fs.appendFileSync(EDGE_SFT_FILE, linesToAppend.join('\n') + '\n', 'utf8');
      } catch (e) {}
    }
  } else if (task.kind === 'simhash_dedup') {
    for (const r of results) {
      if (!r || !r.key) continue;
      processedKeys.add(String(r.key));
      const hashHex = String(r.simhash64 || '').trim().toLowerCase();
      const topic = String(r.topic || 'conhecimento').trim().slice(0, 80);
      if (!/^[0-9a-f]{8,16}$/.test(hashHex)) continue;
      if (simhashIndex.has(hashHex)) {
        state.duplicatesFound += 1;
        dupesNow++;
      } else {
        simhashIndex.set(hashHex, topic);
        if (simhashIndex.size > 10000) {
          const first = simhashIndex.keys().next().value;
          if (first) simhashIndex.delete(first);
        }
      }
      state.simhashIndexedCount += 1;
      applied++;
    }
  }

  state.totalTasksCompleted += 1;
  state.totalEdgeCpuMs += cpuMs;
  state.lastResultAt = new Date().toISOString();

  touchContributor(deviceId, Object.assign({}, body, {
    deviceModel,
    cores,
    status: 'contributed_ok'
  }), true, cpuMs);

  state.recentResults.unshift({
    at: state.lastResultAt,
    taskId,
    kind: task.kind,
    deviceId,
    deviceModel,
    cores,
    cpuMs,
    applied,
    approvedNow,
    dupesNow
  });
  if (state.recentResults.length > 30) state.recentResults = state.recentResults.slice(0, 30);
  scheduleSave();

  return {
    ok: true,
    taskId,
    kind: task.kind,
    applied,
    totalTasksCompleted: state.totalTasksCompleted,
    nextPollSec: 45
  };
}

function sanitizeContributorPublic(v) {
  if (!v || typeof v !== 'object') return {};
  const copy = Object.assign({}, v);
  delete copy.ip;
  return copy;
}

function getStatus() {
  const now = Date.now();
  const devices = Object.entries(state.contributors || {})
    .filter(([id]) => id !== 'apk_test_e2e')
    .map(([deviceId, v]) => {
      const seenMs = v && v.lastSeenAt ? Date.parse(v.lastSeenAt) : 0;
      const idleSec = seenMs ? Math.max(0, Math.round((now - seenMs) / 1000)) : 999999;
      const online = idleSec <= 120;
      const recent = idleSec <= 600;
      return Object.assign({ deviceId, online, recent, idleSec }, sanitizeContributorPublic(v));
    })
    .sort((a, b) => a.idleSec - b.idleSec);
  const safeContributors = {};
  for (const [k, v] of Object.entries(state.contributors || {})) {
    if (k === 'apk_test_e2e') continue;
    safeContributors[k] = sanitizeContributorPublic(v);
  }
  const onlineNow = devices.filter((d) => d.online).length;
  const activeDevices = devices.filter((d) => d.recent).length;
  const byPlatform = { linux: 0, windows: 0, android: 0, ios: 0, web: 0 };
  for (const d of devices) {
    const p = String(d.platform || 'android').toLowerCase();
    byPlatform[p] = (byPlatform[p] || 0) + 1;
  }
  return {
    ok: true,
    enabled: state.enabled,
    onlineNow,
    activeDevices,
    totalContributors: devices.length,
    byPlatform,
    quorumMode: countDistinctRecentDevices() >= 2 ? 'strict_2_of_2' : 'bootstrap_grounded',
    totalTasksIssued: state.totalTasksIssued,
    totalTasksCompleted: state.totalTasksCompleted,
    cleanExtractedCount: state.cleanExtractedCount,
    neuralDistilledCount: state.neuralDistilledCount || 0,
    quorumApprovedCount: state.quorumApprovedCount || 0,
    rejectedPoisonCount: state.rejectedPoisonCount || 0,
    quorumPendingCount: quorumPending.size,
    sftScoredCount: state.sftScoredCount,
    sftApprovedCount: state.sftApprovedCount,
    simhashIndexedCount: state.simhashIndexedCount,
    duplicatesFound: state.duplicatesFound,
    totalEdgeCpuMs: state.totalEdgeCpuMs,
    lastResultAt: state.lastResultAt,
    devices,
    contributors: safeContributors,
    recentResults: state.recentResults.filter((r) => r && r.deviceId !== 'apk_test_e2e').slice(0, 20)
  };
}

loadState();

module.exports = {
  registerHeartbeat,
  issueTask,
  submitResult,
  getStatus
};
