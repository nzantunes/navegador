#!/usr/bin/env node
'use strict';

/**
 * Exportador de Dataset de Treino da Niara (Papaléguas IA) -> ChatML JSONL (PT-BR).
 *
 * Lê as memórias consolidadas em niara/memory/:
 *   1. ppl_reasoning_memory.json  (curatedForLora + correções ensinadas pelo usuário)
 *   2. niara_memory.pplz          (memória de conhecimento compactada em PPL)
 *   3. agent_feedbacks.json       (diálogos registrados do chat)
 *
 * Filtra conteúdo estrangeiro (ES/EN), ruído sintético repetitivo e aplica limite por tópico
 * para gerar um dataset balanceado e limpo em PT-BR pronto para fine-tuning LoRA/QLoRA
 * (Unsloth, Axolotl, TRL ou llama.cpp).
 *
 * Uso:
 *   node niara/tools/export-training-dataset.js
 *   node niara/tools/export-training-dataset.js --out niara/datasets/niara_train.jsonl --max 3000 --max-per-topic 5
 */

const fs = require('fs');
const path = require('path');

const NIARA_DIR = path.resolve(__dirname, '..');
const ROOT_DIR = path.resolve(NIARA_DIR, '..');
const MEMORY_DIR = path.join(NIARA_DIR, 'memory');
const DATASETS_DIR = path.join(NIARA_DIR, 'datasets');

let pplReasoning = null;
try { pplReasoning = require(path.join(NIARA_DIR, 'core/ppl-reasoning')); } catch (e) {}

let pplRuntime = null;
try { pplRuntime = require(path.join(ROOT_DIR, 'papaleguas-lang/runtime')); } catch (e) {}

let knowledgeGate = null;
try { knowledgeGate = require(path.join(NIARA_DIR, 'core/ppl-knowledge-gate')); } catch (e) {}

const SYSTEM_PROMPT_PT =
  'Voce e a Niara (Papaleguas IA), uma inteligencia artificial brasileira criada na linguagem PPL. ' +
  'Responda sempre em portugues do Brasil claro, natural, objetivo e fiel aos fatos conhecidos.';

const QUESTION_TEMPLATES = [
  (topic, title) => `O que você sabe sobre ${topic}, em especial "${title}"?`,
  (topic, title) => `Resuma as principais informações sobre "${title}" (${topic}).`,
  (topic, title) => `Me explique o tema "${title}" relacionado a ${topic}.`,
  (topic, title) => `Quais são os detalhes mais importantes sobre "${title}"?`
];

function parseArgs(argv) {
  const opts = {
    out: path.join(DATASETS_DIR, 'niara_train.jsonl'),
    max: 3000,
    minLen: 40,
    maxPerTopic: 5
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out' && argv[i + 1]) {
      opts.out = path.resolve(process.cwd(), argv[++i]);
    } else if (a === '--max' && argv[i + 1]) {
      opts.max = Math.max(10, parseInt(argv[++i], 10) || 3000);
    } else if (a === '--min-len' && argv[i + 1]) {
      opts.minLen = Math.max(12, parseInt(argv[++i], 10) || 40);
    } else if (a === '--max-per-topic' && argv[i + 1]) {
      opts.maxPerTopic = Math.max(1, parseInt(argv[++i], 10) || 5);
    }
  }
  return opts;
}

function cleanText(s) {
  return String(s || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function isLikelyEnglish(text) {
  const lo = ` ${text.toLowerCase()} `;
  const ptAccents = (text.match(/[ãõçêôâáéíóú]/gi) || []).length;
  const enHits = (lo.match(/\b(?:the|and|that|with|from|this|have|which|their|about|would|there|been|were|when|into|more|will|they|your|what|some|than|other|after|could)\b/g) || []).length;
  const ptHits = (lo.match(/\b(?:não|nao|para|com|que|uma|pelo|pela|sobre|como|mais|também|tambem|está|esta|são|sao|brasil|entre|após|apos|ainda)\b/g) || []).length;
  return enHits >= 5 && ptAccents <= 1 && enHits > ptHits * 1.8;
}

function isGarbageOrCodeNoise(text) {
  const t = String(text || '');
  // Páginas de bloqueio Cloudflare / JS / tokens base64 longos
  if (/(?:just a moment|__cf_chl_|cRay:|cTplV:|cUPMDTk:|enable javascript|access denied|403 forbidden|captcha|verify you are human)/i.test(t)) {
    return true;
  }
  // Tokens sem espaço muito longos que não são URLs (ex: base64/hashes/JS minificado)
  const withoutUrls = t.replace(/https?:\/\/\S+/gi, ' ');
  if (/[A-Za-z0-9_.-]{45,}/.test(withoutUrls)) return true;
  // Proporção de letras/espaços muito baixa (muito símbolo/código)
  const letters = (withoutUrls.match(/[a-zA-ZÀ-ÿ\s]/g) || []).length;
  if (withoutUrls.length > 40 && letters / withoutUrls.length < 0.72) return true;
  return false;
}

function isCleanPtBr(text, minLen, url = '') {
  const t = cleanText(text);
  if (t.length < minLen) return false;
  if (isGarbageOrCodeNoise(t)) return false;
  if (pplReasoning && typeof pplReasoning.isForeignOrNoisyText === 'function') {
    if (pplReasoning.isForeignOrNoisyText(t, url)) return false;
  }
  if (isLikelyEnglish(t)) return false;
  // Filtra logs sintéticos repetitivos ou respostas de erro/fallback
  if (/^(erro|desculpe,?\s+n[aã]o\s+consegui|model_not_loaded|experimento\s+qu[aâ]ntico\s+ppl)/i.test(t)) return false;
  // Exige pelo menos algum sinal de texto em português (acento ou palavra comum PT)
  const hasPtSignal = /[ãõçêôâáéíóú]/i.test(t) || /\b(?:que|para|com|não|uma|pelo|pela|sobre|como|mais|brasil|entre|segundo|também)\b/i.test(t);
  if (!hasPtSignal) return false;
  return true;
}

function normKey(s) {
  return cleanText(s)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function dedupeKey(userMsg, assistantMsg) {
  return `${normKey(userMsg).slice(0, 80)}::${normKey(assistantMsg).slice(0, 90)}`;
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (e) {
    return null;
  }
}

function readNiaraMemoryEntries() {
  const pplzFile = path.join(MEMORY_DIR, 'niara_memory.pplz');
  const jsonFile = path.join(ROOT_DIR, 'papaleguas/data/niara_memory.json');

  let rawJson = '';
  if (pplRuntime && fs.existsSync(pplzFile)) {
    try {
      const zMod = pplRuntime.loadNativeModule('ppl_compress');
      if (zMod && typeof zMod.read_file === 'function') {
        rawJson = String(zMod.read_file(pplzFile) || '');
      }
    } catch (e) {
      rawJson = '';
    }
  }
  if (!rawJson && fs.existsSync(jsonFile)) {
    try { rawJson = fs.readFileSync(jsonFile, 'utf8'); } catch (e) {}
  }
  if (!rawJson) return [];
  try {
    const parsed = JSON.parse(rawJson);
    return Array.isArray(parsed && parsed.entries) ? parsed.entries : [];
  } catch (e) {
    return [];
  }
}

function main() {
  const opts = parseArgs(process.argv);
  const seen = new Set();
  const topicCounts = new Map();
  const samples = [];
  const stats = {
    reasoningCurated: 0,
    userCorrections: 0,
    niaraMemory: 0,
    agentFeedbacks: 0,
    skippedForeignOrNoisy: 0,
    skippedDuplicate: 0,
    skippedTopicCap: 0
  };

  function addSample(userMsg, assistantMsg, sourceTag, url = '') {
    const u = cleanText(userMsg);
    const a = cleanText(assistantMsg);
    if (!u || u.length < 4 || !isCleanPtBr(a, opts.minLen, url)) {
      stats.skippedForeignOrNoisy++;
      return false;
    }
    if (knowledgeGate) {
      const uNorm = knowledgeGate.normalizeText(u);
      if (
        knowledgeGate.isSpamOrUnsafeTopic(u, url) ||
        knowledgeGate.isSpamOrUnsafeTopic(a, url) ||
        (knowledgeGate.VAGUE_QUESTION_RE && knowledgeGate.VAGUE_QUESTION_RE.test(uNorm))
      ) {
        stats.skippedForeignOrNoisy++;
        return false;
      }
    }
    const key = dedupeKey(u, a);
    if (seen.has(key)) {
      stats.skippedDuplicate++;
      return false;
    }
    seen.add(key);
    samples.push({
      messages: [
        { role: 'system', content: SYSTEM_PROMPT_PT },
        { role: 'user', content: u },
        { role: 'assistant', content: a }
      ],
      source: sourceTag
    });
    return true;
  }

  // 1. Correções explícitas ensinadas pelo usuário e amostras verificadas de raciocínio
  const reasoning = readJsonSafe(path.join(MEMORY_DIR, 'ppl_reasoning_memory.json'));
  if (reasoning && typeof reasoning === 'object') {
    const entries = Array.isArray(reasoning.entries) ? reasoning.entries : [];
    for (const e of entries) {
      if (!e || e.source !== 'user-correction') continue;
      const q = cleanText(e.question || e.pattern || '');
      const a = cleanText(e.goodAnswer || e.hint || '');
      if (!q || !a) continue;
      const userPrompt = q.endsWith('?') ? q : `Sobre "${q}", qual é a informação correta?`;
      if (addSample(userPrompt, a, 'user-correction')) {
        stats.userCorrections++;
      }
    }

    const curated = Array.isArray(reasoning.curatedForLora) ? reasoning.curatedForLora : [];
    for (const item of curated) {
      if (!item || !item.question || !item.answer) continue;
      if (addSample(item.question, item.answer, 'reasoning-curated')) {
        stats.reasoningCurated++;
      }
    }
  }

  // 2. Diálogos de feedback do chat
  const feedbacks = readJsonSafe(path.join(MEMORY_DIR, 'agent_feedbacks.json'));
  if (Array.isArray(feedbacks)) {
    for (const fb of feedbacks) {
      if (!fb || !fb.message || !fb.reply) continue;
      if (addSample(fb.message, fb.reply, 'agent-feedback')) {
        stats.agentFeedbacks++;
      }
    }
  }

  // 3. Conhecimento aprendido pela Niara (niara_memory.pplz) com balanceamento por tópico
  const memEntries = readNiaraMemoryEntries();
  const sortedMem = memEntries.slice().sort((a, b) => {
    const aEv = (a && a.kind === 'evergreen') ? 1 : 0;
    const bEv = (b && b.kind === 'evergreen') ? 1 : 0;
    if (aEv !== bEv) return bEv - aEv;
    return String(b && (b.learnedAt || b.at) || '').localeCompare(String(a && (a.learnedAt || a.at) || ''));
  });

  let templateIdx = 0;
  for (const entry of sortedMem) {
    if (samples.length >= opts.max) break;
    if (!entry) continue;
    const topic = cleanText(entry.topic || '');
    const title = cleanText(entry.title || '');
    const summary = cleanText(entry.summary || entry.text || entry.snippet || '');
    const source = cleanText(entry.source || entry.domain || '');
    const url = cleanText(entry.url || '');

    if (knowledgeGate && (knowledgeGate.isSpamOrUnsafeTopic(topic, url) || knowledgeGate.isSpamOrUnsafeTopic(title, url) || knowledgeGate.isVagueTopic(topic || title))) {
      stats.skippedForeignOrNoisy++;
      continue;
    }

    const topicKey = normKey(topic || title.slice(0, 40) || 'geral');
    const currentCount = topicCounts.get(topicKey) || 0;
    if (currentCount >= opts.maxPerTopic) {
      stats.skippedTopicCap++;
      continue;
    }

    const body = summary.length >= title.length
      ? summary
      : (title && summary ? `${title} — ${summary}` : (title || summary));
    if (!body || body.length < opts.minLen) {
      stats.skippedForeignOrNoisy++;
      continue;
    }

    // Extrai título embutido no padrão "<Título> [parte N]: <conteúdo>" quando entry.title não veio separado
    let effectiveTitle = title;
    let effectiveBody = body;
    const partMatch = body.match(/^([^:\n]{12,150}?)\s*\[parte\s+\d+\]\s*:\s*(.+)$/i);
    if (partMatch) {
      if (!effectiveTitle) effectiveTitle = cleanText(partMatch[1]);
      effectiveBody = cleanText(partMatch[2]);
    }
    if (!effectiveBody || effectiveBody.length < opts.minLen) {
      stats.skippedForeignOrNoisy++;
      continue;
    }

    let question = '';
    if (effectiveTitle && effectiveTitle.length >= 12 && effectiveTitle.length <= 160 && !isLikelyEnglish(effectiveTitle)) {
      question = QUESTION_TEMPLATES[templateIdx++ % QUESTION_TEMPLATES.length](topic || 'atualidades', effectiveTitle);
    } else if (topic && !isLikelyEnglish(topic)) {
      question = `Me conte o que você aprendeu sobre ${topic}.`;
    } else {
      stats.skippedForeignOrNoisy++;
      continue;
    }

    const answer = source && !effectiveBody.includes(source)
      ? `${effectiveBody}\n\nFonte: ${source}`
      : effectiveBody;

    if (addSample(question, answer, 'niara-memory', url)) {
      stats.niaraMemory++;
      topicCounts.set(topicKey, currentCount + 1);
    }
  }

  const finalSamples = samples.slice(0, opts.max);
  fs.mkdirSync(path.dirname(opts.out), { recursive: true });
  const lines = finalSamples.map((s) => JSON.stringify({ messages: s.messages }));
  fs.writeFileSync(opts.out, lines.join('\n') + (lines.length ? '\n' : ''), 'utf8');

  const sizeKb = (fs.statSync(opts.out).size / 1024).toFixed(1);
  console.log('=== Exportação de Dataset Niara (ChatML JSONL PT-BR) ===');
  console.log(`Arquivo gerado:       ${opts.out} (${sizeKb} KB)`);
  console.log(`Total de exemplos:    ${finalSamples.length}`);
  console.log(`  - Correções usuário: ${stats.userCorrections}`);
  console.log(`  - Raciocínio curado: ${stats.reasoningCurated}`);
  console.log(`  - Diálogos chat:     ${stats.agentFeedbacks}`);
  console.log(`  - Memória Niara:     ${stats.niaraMemory} (${topicCounts.size} tópicos distintos)`);
  console.log(`Ignorados (ruído/ES/EN): ${stats.skippedForeignOrNoisy}`);
  console.log(`Ignorados (limite tóp.): ${stats.skippedTopicCap}`);
  console.log(`Ignorados (duplic.):     ${stats.skippedDuplicate}`);
}

main();
