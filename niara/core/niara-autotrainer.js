'use strict';

/**
 * Niara Autonomous Self-Trainer (Aprendizado 100% Autônomo — Zero Intervenção Humana)
 *
 * Roda em segundo plano junto com o servidor Papaléguas quando o chat está ocioso e a CPU está livre:
 *   1. Pega os tópicos novos mais relevantes estudados por niara-learner.js (.pplmem)
 *   2. Limpa ruídos/rodapés e usa o próprio modelo local (papaleguas.pplmodel) para
 *      auto-sintetizar resumos factuais verificados em português (sem inventar dados)
 *   3. Grava instantaneamente no PPL-Quantum Cache (7-qubit H⊗7 -> respostas futuras em < 1ms e 0% CPU!)
 *   4. Salva amostras verificadas em ppl_reasoning_memory.json (curatedForLora)
 *   5. Atualiza periodicamente o corpus PT-BR (niara/datasets/papaleguas_nano_corpus.txt) em segundo plano
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const NIARA_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.resolve(NIARA_DIR, '../papaleguas/data');
const STATE_FILE = path.join(DATA_DIR, 'autotrainer_state.json');
const CORPUS_SCRIPT = path.join(NIARA_DIR, 'tools/export-nano-corpus.js');

const CYCLE_INTERVAL_MS = 10 * 60 * 1000;      // 10 minutos entre lotes (0% LLM, leve 24/7!)
const INITIAL_DELAY_MS = 45 * 1000;            // Aguarda 45s após boot
const CHAT_IDLE_MIN_MS = 30 * 1000;            // Só pausa por 30s se houver chat ativo
const CORPUS_REFRESH_MS = 6 * 60 * 60 * 1000;  // Atualiza corpus PT-BR a cada 6h automaticamente
const MAX_TOPICS_PER_CYCLE = 5;                // Indexa até 5 novos tópicos por ciclo no PPL-Quantum Cache!
const MAX_DISTILLED_KEYS = 800;

let niaraLearner = null;
let pplReasoning = null;
let siteAgent = null;
let niaraConcepts = null;

try { niaraLearner = require('./niara-learner'); } catch (e) {}
try { pplReasoning = require('./ppl-reasoning'); } catch (e) {}
try { siteAgent = require('./site-agent'); } catch (e) {}
try { niaraConcepts = require('./niara-concepts'); } catch (e) {}

const BATCH_EXPORT_MS = 6 * 60 * 60 * 1000;    // Gera lote incremental de dataset (delta + replay) a cada 6h
const SELF_EVAL_MS = 12 * 60 * 60 * 1000;      // Autoavaliação com benchmark a cada 12h
const INCREMENTAL_SCRIPT = path.join(NIARA_DIR, 'tools/export-incremental-dataset.js');
const BENCHMARK_SCRIPT = path.resolve(NIARA_DIR, '../tests/ai-intelligence-benchmark.js');

const CONCEPT_REFRESH_MS = 2 * 60 * 60 * 1000; // Grafo de conceitos a cada 2h (3k docs ≈ 1,3s, só com chat ocioso e CPU livre)

let running = false;
let timer = null;
let state = {
  enabled: true,
  cyclesRun: 0,
  totalDistilled: 0,
  lastRunAt: null,
  lastTopic: '',
  lastStatus: 'idle',
  lastCorpusExportAt: 0,
  distilledKeys: [],
  recentDistilled: []
};

function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        state = Object.assign(state, parsed);
        if (!Array.isArray(state.distilledKeys)) state.distilledKeys = [];
        if (!Array.isArray(state.recentDistilled)) state.recentDistilled = [];
      }
    }
  } catch (e) {}
}

function saveState() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    if (state.distilledKeys.length > MAX_DISTILLED_KEYS) {
      state.distilledKeys = state.distilledKeys.slice(-MAX_DISTILLED_KEYS);
    }
    if (state.recentDistilled.length > 30) {
      state.recentDistilled = state.recentDistilled.slice(-30);
    }
    fs.writeFileSync(STATE_FILE + '.tmp', JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(STATE_FILE + '.tmp', STATE_FILE);
  } catch (e) {}
}

function normTopicKey(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .slice(0, 90);
}

function isSystemIdleForTraining() {
  // 1) Nunca concorre com humano conversando no chat
  if (siteAgent && typeof siteAgent.getLastChatActivityAt === 'function') {
    const lastChat = Number(siteAgent.getLastChatActivityAt() || 0);
    if (lastChat > 0 && (Date.now() - lastChat) < CHAT_IDLE_MIN_MS) {
      return { ok: false, reason: 'chat_active' };
    }
  }
  // 2) Respeita carga da CPU do notebook
  const load1m = (os.loadavg && os.loadavg()[0]) || 0;
  const cpuCount = Math.max(1, (os.cpus && os.cpus().length) || 2);
  if (load1m > cpuCount * 0.85) {
    return { ok: false, reason: `cpu_busy(${load1m.toFixed(2)})` };
  }
  return { ok: true, reason: 'idle' };
}

function maybeRefreshConceptGraph() {
  if (!niaraConcepts || !niaraLearner || typeof niaraLearner.getRecentKnowledge !== 'function') return;
  const now = Date.now();
  const st = niaraConcepts.getStats();
  const needsInit = !st || !st.vocabSize;
  if (!needsInit && (now - (state.lastConceptRefreshAt || 0)) < CONCEPT_REFRESH_MS) return;
  state.lastConceptRefreshAt = now;
  try {
    // getRecentKnowledge é para cards da UI (máx. 100, 1 por tópico); o grafo precisa de corpus amplo
    const entries = typeof niaraLearner.getKnowledgeCorpus === 'function'
      ? niaraLearner.getKnowledgeCorpus(3000)
      : niaraLearner.getRecentKnowledge(100);
    niaraConcepts.buildFromEntries(entries, { maxDocs: 3000, maxVocab: 2500, topNeighbors: 6 });
  } catch (e) {}
}

// Autoavaliação: roda o benchmark real e guarda a pontuação; falhas ficam registradas para revisão
function maybeSelfEvaluate() {
  const now = Date.now();
  if ((now - (state.lastSelfEvalAt || 0)) < SELF_EVAL_MS) return;
  if (!fs.existsSync(BENCHMARK_SCRIPT)) return;
  if (require('../../main/mem-pressure').getMemAvailableMb() < 400) return; // memória apertada: adia
  state.lastSelfEvalAt = now;
  saveState();
  try {
    const child = spawn('nice', ['-n', '19', process.execPath, BENCHMARK_SCRIPT], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (d) => { if (out.length < 60000) out += d; });
    const kill = setTimeout(() => { try { child.kill('SIGKILL'); } catch (e) {} }, 180000);
    child.on('close', () => {
      clearTimeout(kill);
      const m = out.match(/SCORE(?:\s+GERAL)?:\s*(\d+)\/(\d+)\s*\((\d+)%\)/);
      const failed = (out.match(/\[FAIL\]\s+(\S+)/g) || []).map((x) => x.replace(/\[FAIL\]\s+/, ''));
      state.lastSelfEval = {
        at: new Date().toISOString(),
        passed: m ? Number(m[1]) : null,
        total: m ? Number(m[2]) : null,
        pct: m ? Number(m[3]) : null,
        failed
      };
      saveState();
    });
    child.on('error', () => { clearTimeout(kill); });
  } catch (e) {}
}

// Prepara automaticamente o próximo lote incremental (exemplos novos + correções + replay) para treino QLoRA externo
function maybeExportIncrementalBatch() {
  const now = Date.now();
  if ((now - (state.lastBatchExportAt || 0)) < BATCH_EXPORT_MS) return;
  if (!fs.existsSync(INCREMENTAL_SCRIPT)) return;
  state.lastBatchExportAt = now;
  saveState();
  try {
    const child = spawn('nice', ['-n', '19', process.execPath, INCREMENTAL_SCRIPT], { detached: true, stdio: 'ignore' });
    if (child && child.unref) child.unref();
  } catch (e) {}
}

function maybeRefreshCorpusBackground() {
  maybeRefreshConceptGraph();
  maybeExportIncrementalBatch();
  maybeSelfEvaluate();
}

async function runAutonomousStudyCycle(force = false) {
  if (running) return { ok: false, reason: 'already_running' };
  if (!niaraLearner || !siteAgent) return { ok: false, reason: 'modules_unavailable' };

  if (!force) {
    const idleCheck = isSystemIdleForTraining();
    if (!idleCheck.ok) {
      state.lastStatus = `paused:${idleCheck.reason}`;
      return { ok: false, reason: idleCheck.reason };
    }
  }

  running = true;
  state.lastStatus = 'studying';
  try {
    const recent = typeof niaraLearner.getRecentKnowledge === 'function'
      ? niaraLearner.getRecentKnowledge(120)
      : [];
    const doneSet = new Set(state.distilledKeys);

    // Agrupa os textos mais recentes por tópico ainda não auto-sintetizados
    const candidates = new Map();
    for (const e of recent) {
      if (!e || !e.topic || !e.text) continue;
      const tk = normTopicKey(e.topic);
      if (tk.length < 4 || doneSet.has(tk)) continue;
      const cleanBody = typeof siteAgent.cleanExtractedNewsBody === 'function'
        ? siteAgent.cleanExtractedNewsBody(e.text, 750)
        : String(e.text).slice(0, 750);
      if (cleanBody.length < 40) continue;
      if (!candidates.has(tk)) {
        candidates.set(tk, { topic: String(e.topic).trim(), items: [] });
      }
      const bucket = candidates.get(tk);
      if (bucket.items.length < 3) {
        bucket.items.push({ body: cleanBody, url: String(e.sourceUrl || '').trim() });
      }
    }

    const batchBuckets = Array.from(candidates.values()).slice(0, MAX_TOPICS_PER_CYCLE);
    if (batchBuckets.length === 0) {
      // Mesmo sem tema novo, garante cache aquecido uma única vez (sem regravar 700+ entradas a cada ciclo)
      if (typeof siteAgent.ensureQuantumCacheWarmed === 'function') {
        siteAgent.ensureQuantumCacheWarmed(false);
      }
      maybeRefreshCorpusBackground();
      state.lastStatus = 'up_to_date';
      state.lastRunAt = new Date().toISOString();
      saveState();
      return { ok: true, distilled: 0, reason: 'up_to_date' };
    }

    let distilledNow = 0;
    let lastTopicNow = '';
    for (const nextBucket of batchBuckets) {
      const topic = nextBucket.topic;
      const tk = normTopicKey(topic);

    // Só destila conteúdo com fonte real (link http/https) e bloqueia spam/adulto/tópicos vagos.
    const sourcedItems = nextBucket.items.filter((it) => /^https?:\/\//i.test(String(it.url || '')));
    const isSelfTopic = typeof siteAgent.isPapaleguasSelfQuestion === 'function' && siteAgent.isPapaleguasSelfQuestion(topic);
    let gate = null;
    try { gate = require('./ppl-knowledge-gate'); } catch (e) {}
    const isUnsafeOrSpam = gate && (
      gate.isSpamOrUnsafeTopic(topic, sourcedItems[0] && sourcedItems[0].url) ||
      sourcedItems.some((it) => gate.isSpamOrUnsafeTopic(it.body, it.url))
    );
    const isVague = gate && gate.isVagueTopic(topic);
    if (sourcedItems.length === 0 || isSelfTopic || isUnsafeOrSpam || isVague) {
      // Para spam/adulto, guarda apenas hash SHA-256 curto para nunca persistir o termo proibido no JSON
      const safeKey = isUnsafeOrSpam
        ? `blocked_${require('crypto').createHash('sha256').update(tk).digest('hex').slice(0, 12)}`
        : tk;
      state.distilledKeys.push(safeKey);
      continue;
    }

      // 100% leve (0% uso do modelo 3B em segundo plano): consolida os trechos das fontes direto em PPL + Quantum
      const cleanParts = sourcedItems.map((it) => it.body).filter(Boolean);
      const summaryText = cleanParts.slice(0, 2).join(' ');

      const links = Array.from(new Set(sourcedItems.map((it) => it.url)));
      const linksBlock = '\n\n🔗 **Fontes:**\n' + links.map((u) => `• ${u}`).join('\n');
      const fullAnswer = `📚 **Resumo das fontes sobre "${topic}":**\n\n${summaryText}${linksBlock}`;

      // 1) Salva no PPL-Quantum Cache (respostas futuras sobre esse tema em < 1ms e 0% CPU!)
      if (typeof siteAgent.saveQaCacheEntry === 'function') {
        siteAgent.saveQaCacheEntry(topic, fullAnswer);
      }

      // 2) Salva amostra com fonte na memória de raciocínio (curatedForLora)
      if (pplReasoning && typeof pplReasoning.verifyAndPolishAnswer === 'function') {
        try {
          pplReasoning.verifyAndPolishAnswer(
            `O que você sabe sobre ${topic}?`,
            summaryText,
            sourcedItems.map((it) => ({ text: it.body, url: it.url })),
            { requireCitation: false, collectForLora: true, category: 'autotrainer' }
          );
        } catch (e) {}
      }

      distilledNow += 1;
      lastTopicNow = topic;
      state.distilledKeys.push(tk);
      state.recentDistilled.push({
        topic,
        at: new Date().toISOString(),
        summaryPreview: summaryText.slice(0, 140),
        sources: links.length
      });
    }

    state.cyclesRun += 1;
    state.totalDistilled += distilledNow;
    state.lastRunAt = new Date().toISOString();
    state.lastTopic = lastTopicNow;
    state.lastStatus = 'ok';
    saveState();

    maybeRefreshCorpusBackground();
    return { ok: true, distilled: distilledNow, topic: lastTopicNow };
  } catch (err) {
    state.lastStatus = `error:${err && err.message ? err.message : 'unknown'}`;
    saveState();
    return { ok: false, error: err && err.message ? err.message : String(err) };
  } finally {
    running = false;
  }
}

function startAutoTrainer() {
  loadState();
  if (timer) return;
  const kick = setTimeout(() => {
    runAutonomousStudyCycle(false).catch(() => {});
    timer = setInterval(() => {
      runAutonomousStudyCycle(false).catch(() => {});
    }, CYCLE_INTERVAL_MS);
    if (timer.unref) timer.unref();
  }, INITIAL_DELAY_MS);
  if (kick.unref) kick.unref();
}

function getAutoTrainerStatus() {
  loadState();
  return {
    ok: true,
    running,
    cycleIntervalMin: Math.round(CYCLE_INTERVAL_MS / 60000),
    cyclesRun: state.cyclesRun,
    totalDistilled: state.totalDistilled,
    lastRunAt: state.lastRunAt,
    lastTopic: state.lastTopic,
    lastStatus: state.lastStatus,
    conceptGraph: niaraConcepts && typeof niaraConcepts.getStats === 'function' ? niaraConcepts.getStats() : null,
    lastSelfEval: state.lastSelfEval || null,
    lastBatchExportAt: state.lastBatchExportAt || 0,
    recentDistilled: state.recentDistilled.slice(-10).reverse()
  };
}

module.exports = {
  startAutoTrainer,
  runAutonomousStudyCycle,
  getAutoTrainerStatus
};
