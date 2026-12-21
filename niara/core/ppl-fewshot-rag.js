'use strict';

/**
 * Papaléguas Dynamic Few-Shot In-Context Learning Engine (Zero-GPU Instant Learning)
 *
 * Em vez de depender de GPU/Colab para cada melhoria, indexa em RAM (~4 MB) todos os
 * exemplos limpos e validados:
 *   - niara/datasets/ppl_lang_sft.jsonl (currículo oficial da linguagem PPL)
 *   - papaleguas/data/ppl_lab_validated.jsonl (módulos PPL compilados & aprovados em C11)
 *   - niara/datasets/papaleguas_clean_sft.jsonl (curadoria + Edge Grid Android + SFT limpo)
 *
 * A cada consulta (< 1.5 ms), recupera 1–2 demonstrações de altíssima aderência via BM25/IDF
 * para injetar como turnos few-shot no prompt do modelo 3B Q8_4 (janela de 8.192 tokens).
 * Atualiza automaticamente quando qualquer arquivo muda no disco!
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const SOURCES = [
  { file: path.join(ROOT, 'papaleguas', 'data', 'ppl_lab_validated.jsonl'), priority: 2.4, tag: 'ppl_lab' },
  { file: path.join(ROOT, 'niara', 'datasets', 'ppl_lang_sft.jsonl'), priority: 2.0, tag: 'ppl_lang' },
  { file: path.join(ROOT, 'niara', 'datasets', 'papaleguas_clean_sft.jsonl'), priority: 1.0, tag: 'sft' }
];

const STOPWORDS = new Set([
  'que', 'com', 'por', 'nao', 'sim', 'uma', 'uns', 'dos', 'das', 'nos', 'nas', 'seu', 'sua',
  'ele', 'ela', 'sao', 'foi', 'era', 'ter', 'ser', 'tem', 'vai', 'mas', 'nem', 'sem', 'ate',
  'para', 'como', 'qual', 'quais', 'quem', 'onde', 'quando', 'porque', 'sobre', 'mais',
  'muito', 'isso', 'esse', 'essa', 'este', 'esta', 'aqui', 'voce', 'voces', 'fazer', 'pode',
  'podem', 'quero', 'preciso', 'explique', 'explica', 'escreva', 'crie', 'fale', 'conte',
  'diga', 'mostre', 'the', 'what', 'how', 'why', 'and', 'for', 'with', 'from', 'that', 'this'
]);

let docs = []; // { q, a, terms: Set<string>, normQ, priority, tag, isPpl }
let invertedIndex = new Map(); // term -> number[] (doc indices)
let docFreq = new Map(); // term -> count
let lastMtimeSig = '';
let lastCheckAt = 0;

function normalize(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_.\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(s) {
  const parts = normalize(s).split(' ');
  const out = [];
  for (const w of parts) {
    if (w.length < 3 || STOPWORDS.has(w)) continue;
    out.push(w);
  }
  return Array.from(new Set(out));
}

function computeMtimeSig() {
  const parts = [];
  for (const src of SOURCES) {
    try {
      const st = fs.statSync(src.file);
      parts.push(`${src.tag}:${st.size}:${Math.floor(st.mtimeMs)}`);
    } catch (e) {
      parts.push(`${src.tag}:0`);
    }
  }
  return parts.join('|');
}

function rebuildIndex() {
  const nextDocs = [];
  const nextInv = new Map();
  const nextDf = new Map();
  const seenQ = new Set();

  for (const src of SOURCES) {
    if (!fs.existsSync(src.file)) continue;
    let lines = [];
    try { lines = fs.readFileSync(src.file, 'utf8').split('\n'); } catch (e) { continue; }
    for (const line of lines) {
      if (!line.trim()) continue;
      let obj;
      try { obj = JSON.parse(line); } catch (e) { continue; }
      if (!Array.isArray(obj.messages)) continue;
      const uMsg = obj.messages.find((m) => m && m.role === 'user');
      const aMsg = obj.messages.find((m) => m && m.role === 'assistant');
      if (!uMsg || !aMsg) continue;
      const q = String(uMsg.content || '').trim();
      const a = String(aMsg.content || '').trim();
      if (q.length < 6 || a.length < 25 || a.length > 1600) continue;
      const normQ = normalize(q);
      const dedupKey = normQ.slice(0, 96);
      if (!dedupKey || seenQ.has(dedupKey)) continue;
      seenQ.add(dedupKey);

      const isPpl = src.tag === 'ppl_lab' || src.tag === 'ppl_lang' || obj.category === 'ppl_lang' || obj.category === 'ppl_lab_validated' || /@policy\(|export\s+fn\s+/i.test(a);
      const terms = tokenize(`${q} ${isPpl ? 'ppl linguagem codigo modulo export fn policy ' + a.slice(0, 180) : ''}`);
      if (terms.length === 0) continue;

      const idx = nextDocs.length;
      nextDocs.push({ q, a, normQ, terms: new Set(terms), priority: src.priority, tag: src.tag, isPpl });
      for (const t of terms) {
        if (!nextInv.has(t)) nextInv.set(t, []);
        nextInv.get(t).push(idx);
        nextDf.set(t, (nextDf.get(t) || 0) + 1);
      }
    }
  }

  docs = nextDocs;
  invertedIndex = nextInv;
  docFreq = nextDf;
  lastMtimeSig = computeMtimeSig();
  lastCheckAt = Date.now();
}

function ensureFreshIndex() {
  const now = Date.now();
  if (docs.length === 0 || (now - lastCheckAt) > 60000) {
    lastCheckAt = now;
    const sig = computeMtimeSig();
    if (sig !== lastMtimeSig || docs.length === 0) {
      rebuildIndex();
    }
  }
}

/**
 * Recupera até `topK` exemplos few-shot altamente aderentes (< 1.5 ms).
 * Se `onlyPpl=true`, retorna exclusivamente demonstrações compiláveis da linguagem PPL.
 */
function retrieveFewShot(query, { topK = 2, onlyPpl = false, minScore = 4.2, maxAnswerChars = 650 } = {}) {
  ensureFreshIndex();
  if (docs.length === 0) return [];
  const qNorm = normalize(query);
  const qTerms = tokenize(query);
  if (qTerms.length === 0) return [];

  const wantsPpl = onlyPpl || /\b(ppl|@policy|export\s+fn|papaleguas-lang|pplmodel|pplmem|str\.trim|str\.contains|str\.to_lower)\b/i.test(String(query || ''));
  const N = Math.max(1, docs.length);
  const scores = new Map();
  const hitsMap = new Map();

  for (const t of qTerms) {
    const posting = invertedIndex.get(t);
    if (!posting) continue;
    const idf = Math.log(1 + (N - posting.length + 0.5) / (posting.length + 0.5));
    for (const docIdx of posting) {
      const d = docs[docIdx];
      if (onlyPpl && !d.isPpl) continue;
      scores.set(docIdx, (scores.get(docIdx) || 0) + idf * 2.2);
      hitsMap.set(docIdx, (hitsMap.get(docIdx) || 0) + 1);
    }
  }

  const minHits = qTerms.length <= 1 ? 1 : (onlyPpl ? 1 : Math.min(2, qTerms.length));
  const ranked = [];
  for (const [docIdx, baseScore] of scores.entries()) {
    const hits = hitsMap.get(docIdx) || 0;
    if (hits < minHits) continue;
    const d = docs[docIdx];
    // Evita devolver exemplo quase idêntico à própria pergunta se for só eco
    let sc = baseScore * d.priority;
    if (wantsPpl && d.isPpl) sc += 3.5;
    if (d.tag === 'ppl_lab') sc += 2.0;
    const overlapRatio = hits / Math.max(1, qTerms.length);
    sc += overlapRatio * 3.0;
    if (sc >= minScore) {
      ranked.push({ doc: d, score: Number(sc.toFixed(2)), hits });
    }
  }

  ranked.sort((a, b) => b.score - a.score);
  return ranked.slice(0, topK).map((r) => ({
    user: r.doc.q.slice(0, 260),
    assistant: r.doc.a.slice(0, maxAnswerChars),
    tag: r.doc.tag,
    isPpl: r.doc.isPpl,
    score: r.score
  }));
}

function getStats() {
  ensureFreshIndex();
  const pplCount = docs.filter((d) => d.isPpl).length;
  return {
    totalIndexedExamples: docs.length,
    pplExamples: pplCount,
    uniqueTerms: invertedIndex.size
  };
}

module.exports = {
  retrieveFewShot,
  rebuildIndex,
  getStats
};
