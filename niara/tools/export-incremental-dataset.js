#!/usr/bin/env node
'use strict';

/**
 * Exportador Incremental de Dataset da Niara (Papaléguas IA) — Evolução por Versões (v1, v2, v3...).
 *
 * Em vez de retreinar tudo do zero toda vez, rastreia os exemplos já treinados em:
 *   niara/datasets/incremental_state.json
 *
 * A cada execução, gera uma pasta de lote em niara/datasets/batches/v<N>/ contendo:
 *   - niara_delta_v<N>.jsonl  -> Apenas os exemplos NOVOS desde a versão anterior
 *   - niara_replay_v<N>.jsonl -> Novos exemplos + 100% das correções manuais + 25% replay de exemplos antigos
 *                                (Experience Replay: ensina o novo sem esquecer o antigo!)
 *   - manifest.json           -> Resumo e auditoria da versão
 *
 * Uso:
 *   node niara/tools/export-incremental-dataset.js --dry-run   # Apenas verifica quantos exemplos novos há
 *   node niara/tools/export-incremental-dataset.js             # Gera o próximo lote incremental (v1, v2...)
 *   node niara/tools/export-incremental-dataset.js --force     # Gera mesmo se houver poucos exemplos novos
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const NIARA_DIR = path.resolve(__dirname, '..');
const DATASETS_DIR = path.join(NIARA_DIR, 'datasets');
const BATCHES_DIR = path.join(DATASETS_DIR, 'batches');
const MEMORY_DIR = path.join(NIARA_DIR, 'memory');
const STATE_FILE = path.join(DATASETS_DIR, 'incremental_state.json');
const ARCHIVE_FILE = path.join(DATASETS_DIR, 'trained_pool.jsonl');
const BASE_EXPORTER = path.join(__dirname, 'export-training-dataset.js');

function parseArgs(argv) {
  const opts = {
    dryRun: false,
    force: false,
    max: 5000,
    maxPerTopic: 6,
    minLen: 40,
    minNew: 20,
    replayRatio: 0.25
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--force') opts.force = true;
    else if (a === '--max' && argv[i + 1]) opts.max = Math.max(50, parseInt(argv[++i], 10) || 5000);
    else if (a === '--max-per-topic' && argv[i + 1]) opts.maxPerTopic = Math.max(1, parseInt(argv[++i], 10) || 6);
    else if (a === '--min-len' && argv[i + 1]) opts.minLen = Math.max(12, parseInt(argv[++i], 10) || 40);
    else if (a === '--min-new' && argv[i + 1]) opts.minNew = Math.max(1, parseInt(argv[++i], 10) || 20);
    else if (a === '--replay-ratio' && argv[i + 1]) {
      const r = parseFloat(argv[++i]);
      if (Number.isFinite(r) && r >= 0 && r <= 1) opts.replayRatio = r;
    }
  }
  return opts;
}

function normForHash(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function sampleHash(obj) {
  const msgs = Array.isArray(obj && obj.messages) ? obj.messages : [];
  const u = msgs.find((m) => m && m.role === 'user');
  const a = msgs.find((m) => m && m.role === 'assistant');
  const key = `${normForHash(u && u.content)}||${normForHash(a && a.content)}`;
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 24);
}

function readJsonl(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const lines = fs.readFileSync(filePath, 'utf8').split('\n');
  const out = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && Array.isArray(parsed.messages)) out.push(parsed);
    } catch (e) {}
  }
  return out;
}

function loadState() {
  if (!fs.existsSync(STATE_FILE)) {
    return {
      currentVersion: 0,
      trainedHashes: [],
      history: []
    };
  }
  try {
    const data = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    return {
      currentVersion: Number(data.currentVersion) || 0,
      trainedHashes: Array.isArray(data.trainedHashes) ? data.trainedHashes : [],
      history: Array.isArray(data.history) ? data.history : []
    };
  } catch (e) {
    return { currentVersion: 0, trainedHashes: [], history: [] };
  }
}

function loadUserCorrectionHashes() {
  const set = new Set();
  const file = path.join(MEMORY_DIR, 'ppl_reasoning_memory.json');
  if (!fs.existsSync(file)) return set;
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const entries = Array.isArray(data && data.entries) ? data.entries : [];
    for (const e of entries) {
      if (!e || e.source !== 'user-correction') continue;
      const q = String(e.question || e.pattern || '').trim();
      const a = String(e.goodAnswer || e.hint || '').trim();
      if (!q || !a) continue;
      const prompt = q.endsWith('?') ? q : `Sobre "${q}", qual é a informação correta?`;
      const h = sampleHash({
        messages: [
          { role: 'user', content: prompt },
          { role: 'assistant', content: a }
        ]
      });
      set.add(h);
    }
  } catch (e) {}
  return set;
}

function shuffleDeterministic(arr, seedNum) {
  const out = arr.slice();
  let s = (seedNum || 1337) >>> 0;
  for (let i = out.length - 1; i > 0; i--) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const j = s % (i + 1);
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

function main() {
  const opts = parseArgs(process.argv);
  fs.mkdirSync(DATASETS_DIR, { recursive: true });

  const tmpExport = path.join(DATASETS_DIR, '.tmp_full_export.jsonl');
  try {
    execFileSync(
      process.execPath,
      [
        BASE_EXPORTER,
        '--out', tmpExport,
        '--max', String(opts.max),
        '--max-per-topic', String(opts.maxPerTopic),
        '--min-len', String(opts.minLen)
      ],
      { stdio: 'pipe' }
    );
  } catch (err) {
    console.error('Erro ao executar export-training-dataset.js:', err.message);
    process.exit(1);
  }

  const allFresh = readJsonl(tmpExport);
  try { fs.unlinkSync(tmpExport); } catch (e) {}

  const state = loadState();
  const trainedSet = new Set(state.trainedHashes);
  const correctionHashes = loadUserCorrectionHashes();
  const nextVersion = state.currentVersion + 1;

  const newSamples = [];
  const alwaysKeepCorrections = [];
  const seenNow = new Set();

  for (const s of allFresh) {
    const h = sampleHash(s);
    if (seenNow.has(h)) continue;
    seenNow.add(h);
    if (correctionHashes.has(h)) {
      alwaysKeepCorrections.push({ hash: h, sample: s });
    }
    if (!trainedSet.has(h)) {
      newSamples.push({ hash: h, sample: s });
    }
  }

  // Carrega pool já treinado anteriormente para Experience Replay
  const pastPool = readJsonl(ARCHIVE_FILE);
  const replayTarget = Math.min(
    pastPool.length,
    Math.max(Math.round(newSamples.length * opts.replayRatio), Math.min(pastPool.length, 50))
  );
  const replayPicked = shuffleDeterministic(pastPool, nextVersion * 7919).slice(0, replayTarget);

  // Monta lote combinado (novos + 100% correções manuais + replay antigo) sem duplicatas
  const combined = [];
  const combHashes = new Set();
  const pushUnique = (sample, hash) => {
    const h = hash || sampleHash(sample);
    if (combHashes.has(h)) return false;
    combHashes.add(h);
    combined.push(sample);
    return true;
  };

  for (const item of alwaysKeepCorrections) pushUnique(item.sample, item.hash);
  for (const item of newSamples) pushUnique(item.sample, item.hash);
  for (const s of replayPicked) pushUnique(s);

  const shuffledCombined = shuffleDeterministic(combined, nextVersion * 104729);

  console.log('=== Exportador Incremental Niara (Evolução por Versões) ===');
  console.log(`Versão atual treinada: v${state.currentVersion}`);
  console.log(`Próxima versão:        v${nextVersion}`);
  console.log(`Total limpo disponível:${allFresh.length}`);
  console.log(`Exemplos NOVOS:        ${newSamples.length}`);
  console.log(`Correções prioritárias:${alwaysKeepCorrections.length}`);
  console.log(`Replay de memória:     ${replayPicked.length} (evita esquecimento)`);
  console.log(`Total no lote v${nextVersion}:      ${shuffledCombined.length}`);

  if (opts.dryRun) {
    console.log('\n[DRY-RUN] Nenhum arquivo foi alterado. Rode sem --dry-run para gerar o lote.');
    return;
  }

  if (newSamples.length < opts.minNew && !opts.force) {
    console.log(`\nAguardando mais aprendizado: apenas ${newSamples.length} novos exemplos (mínimo: ${opts.minNew}).`);
    console.log('Deixe a Niara estudar mais ou use --force para gerar o lote agora.');
    return;
  }

  const batchDir = path.join(BATCHES_DIR, `v${nextVersion}`);
  fs.mkdirSync(batchDir, { recursive: true });

  const deltaPath = path.join(batchDir, `niara_delta_v${nextVersion}.jsonl`);
  const replayPath = path.join(batchDir, `niara_replay_v${nextVersion}.jsonl`);
  const manifestPath = path.join(batchDir, 'manifest.json');

  fs.writeFileSync(
    deltaPath,
    newSamples.map((x) => JSON.stringify({ messages: x.sample.messages })).join('\n') + (newSamples.length ? '\n' : ''),
    'utf8'
  );
  fs.writeFileSync(
    replayPath,
    shuffledCombined.map((x) => JSON.stringify({ messages: x.messages })).join('\n') + (shuffledCombined.length ? '\n' : ''),
    'utf8'
  );

  // Atualiza pool histórico e estado incremental
  const appendLines = newSamples.map((x) => JSON.stringify({ messages: x.sample.messages })).join('\n');
  if (appendLines) {
    fs.appendFileSync(ARCHIVE_FILE, appendLines + '\n', 'utf8');
  }

  for (const item of newSamples) {
    trainedSet.add(item.hash);
  }

  const manifest = {
    version: nextVersion,
    createdAt: new Date().toISOString(),
    newSamples: newSamples.length,
    priorityCorrections: alwaysKeepCorrections.length,
    replaySamples: replayPicked.length,
    totalInReplayBatch: shuffledCombined.length,
    cumulativeTrainedSamples: trainedSet.size,
    files: {
      delta: deltaPath,
      replay: replayPath
    }
  };

  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  state.currentVersion = nextVersion;
  state.trainedHashes = Array.from(trainedSet);
  state.history.push({
    version: nextVersion,
    createdAt: manifest.createdAt,
    newSamples: manifest.newSamples,
    totalInReplayBatch: manifest.totalInReplayBatch
  });
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + '\n', 'utf8');

  const sizeKb = (fs.statSync(replayPath).size / 1024).toFixed(1);
  console.log(`\n✅ Lote v${nextVersion} pronto para treino no Google Colab!`);
  console.log(`   Envie este arquivo no Colab: ${replayPath} (${sizeKb} KB)`);
  console.log(`   Somente novos (referência):  ${deltaPath}`);
}

main();
