#!/usr/bin/env node
'use strict';

/**
 * Exportador de Corpus PT-BR para o Papaléguas-Nano (Modelo 100% próprio do zero em PPL).
 *
 * Junta todo o conhecimento limpo em português acumulado pela Niara:
 *   1. niara/memory/niara_memory.pplz         (todas as memórias aprendidas)
 *   2. niara/memory/ppl_reasoning_memory.json (correções manuais + respostas curadas)
 *   3. niara/datasets/niara_train.jsonl       (diálogos ChatML limpos)
 *
 * Gera: niara/datasets/papaleguas_nano_corpus.txt
 * Pronto para treinar ou continuar evoluindo o Papaléguas-Nano no Google Colab.
 *
 * Uso:
 *   node niara/tools/export-nano-corpus.js
 */

const fs = require('fs');
const path = require('path');

const NIARA_DIR = path.resolve(__dirname, '..');
const ROOT_DIR = path.resolve(NIARA_DIR, '..');
const MEMORY_DIR = path.join(NIARA_DIR, 'memory');
const DATASETS_DIR = path.join(NIARA_DIR, 'datasets');
const OUT_FILE = path.join(DATASETS_DIR, 'papaleguas_nano_corpus.txt');

let pplRuntime = null;
try { pplRuntime = require(path.join(ROOT_DIR, 'papaleguas-lang/runtime')); } catch (e) {}

function cleanText(s) {
  return String(s || '')
    .replace(/\r\n/g, '\n')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\[parte\s+\d+\]\s*:\s*/gi, ' ')
    .replace(/[@©]\s*\d{4}\s*[-–—]?\s*(?:all\s+rights?\s+reserved|todos\s+os\s+direitos\s+reservados)[^.\n]*\.?/gi, ' ')
    .replace(/designed\s+and\s+developed\s+by\s+[A-Za-z0-9_.-]+\.?/gi, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function isGoodPtBr(t) {
  if (!t || t.length < 35) return false;
  if (/(?:just a moment|__cf_chl_|enable javascript|403 forbidden|captcha|verify you are human)/i.test(t)) return false;
  const lo = ` ${t.toLowerCase()} `;
  const ptAccents = (t.match(/[ãõçêôâáéíóú]/gi) || []).length;
  const enHits = (lo.match(/\b(?:the|and|that|with|from|this|have|which|their|would|there|been|were|when|into|more|will|they|your|what)\b/g) || []).length;
  const ptHits = (lo.match(/\b(?:não|nao|para|com|que|uma|pelo|pela|sobre|como|mais|também|tambem|está|esta|são|sao|brasil|entre|após|apos|ainda)\b/g) || []).length;
  if (enHits >= 5 && ptAccents <= 1 && enHits > ptHits * 1.8) return false;
  return ptAccents > 0 || ptHits >= 2;
}

function readNiaraPplz() {
  const pplzFile = path.join(MEMORY_DIR, 'niara_memory.pplz');
  if (!pplRuntime || !fs.existsSync(pplzFile)) return [];
  try {
    const zMod = pplRuntime.loadNativeModule('ppl_compress');
    const raw = String(zMod.read_file(pplzFile) || '');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed && parsed.entries) ? parsed.entries : [];
  } catch (e) {
    return [];
  }
}

function main() {
  fs.mkdirSync(DATASETS_DIR, { recursive: true });
  const docs = [];
  const seen = new Set();
  const addDoc = (txt) => {
    const c = cleanText(txt);
    if (!isGoodPtBr(c)) return false;
    const key = c.toLowerCase().slice(0, 90);
    if (seen.has(key)) return false;
    seen.add(key);
    docs.push(c);
    return true;
  };

  let countCorr = 0;
  let countCurated = 0;
  let countMem = 0;
  let countJsonl = 0;

  // 1) Correções manuais e respostas curadas (peso extra: inseridas em formato ChatML)
  const rFile = path.join(MEMORY_DIR, 'ppl_reasoning_memory.json');
  if (fs.existsSync(rFile)) {
    try {
      const rData = JSON.parse(fs.readFileSync(rFile, 'utf8'));
      for (const e of (rData.entries || [])) {
        if (!e || e.source !== 'user-correction') continue;
        const q = cleanText(e.question || e.pattern || '');
        const a = cleanText(e.goodAnswer || e.hint || '');
        if (q.length >= 4 && a.length >= 15) {
          docs.push(`<|im_start|>user\n${q}<|im_end|>\n<|im_start|>assistant\n${a}<|im_end|>`);
          countCorr++;
        }
      }
      for (const c of (rData.curatedForLora || [])) {
        if (!c || !c.question || !c.answer) continue;
        const q = cleanText(c.question);
        const a = cleanText(c.answer);
        if (q.length >= 4 && isGoodPtBr(a)) {
          docs.push(`<|im_start|>user\n${q}<|im_end|>\n<|im_start|>assistant\n${a}<|im_end|>`);
          countCurated++;
        }
      }
    } catch (e) {}
  }

  // 2) Diálogos ChatML já exportados
  const trainJsonl = path.join(DATASETS_DIR, 'niara_train.jsonl');
  if (fs.existsSync(trainJsonl)) {
    const lines = fs.readFileSync(trainJsonl, 'utf8').split('\n');
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const obj = JSON.parse(line);
        const msgs = Array.isArray(obj && obj.messages) ? obj.messages : [];
        const u = msgs.find((m) => m && m.role === 'user');
        const a = msgs.find((m) => m && m.role === 'assistant');
        if (u && a && isGoodPtBr(a.content)) {
          const block = `<|im_start|>user\n${cleanText(u.content)}<|im_end|>\n<|im_start|>assistant\n${cleanText(a.content)}<|im_end|>`;
          const key = cleanText(a.content).toLowerCase().slice(0, 90);
          if (!seen.has(key)) {
            seen.add(key);
            docs.push(block);
            countJsonl++;
          }
        }
      } catch (e) {}
    }
  }

  // 3) Todo o conhecimento da niara_memory.pplz
  const entries = readNiaraPplz();
  for (const e of entries) {
    if (!e) continue;
    const topic = cleanText(e.topic || '');
    const title = cleanText(e.title || '');
    const body = cleanText(e.summary || e.text || e.snippet || '');
    const full = title && !body.startsWith(title) ? `${title}. ${body}` : (body || title);
    if (!isGoodPtBr(full)) continue;
    const block = topic ? `Tema: ${topic}\n${full}` : full;
    if (addDoc(block)) countMem++;
  }

  const output = docs.join('\n\n<|eos|>\n\n') + '\n';
  fs.writeFileSync(OUT_FILE, output, 'utf8');
  const sizeMb = (fs.statSync(OUT_FILE).size / (1024 * 1024)).toFixed(2);

  console.log('=== Corpus PT-BR Papaléguas-Nano (100% Próprio) ===');
  console.log(`Arquivo gerado:       ${OUT_FILE} (${sizeMb} MB)`);
  console.log(`Total de documentos:  ${docs.length}`);
  console.log(`  - Correções:        ${countCorr}`);
  console.log(`  - Curados:          ${countCurated}`);
  console.log(`  - Diálogos ChatML:  ${countJsonl}`);
  console.log(`  - Memória .pplz:    ${countMem}`);
}

main();
