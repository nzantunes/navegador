'use strict';

/**
 * Papaléguas .pplmem Curator & Compactor
 *
 * Higieniza e compacta `papaleguas/data/papaleguas_memory.pplmem`:
 *  1. Cria backup automático (`papaleguas_memory.pplmem.bak`).
 *  2. Lê todos os registros via `mem_get(i)` nativo C11.
 *  3. Aplica o Portão de Relevância (`assessKnowledgeRelevance`) + limpeza de entidades HTML + deduplicação.
 *  4. Remove código JS/CSS, banners de cookies/dark mode, fofoca/esporte efêmero, falsas regras sintéticas e fragmentos [parte 3..9].
 *  5. Semeia resumos enciclopédicos limpos da Wikipédia PT para temas estruturais essenciais.
 *  6. Regrava o `.pplmem` compactado (PPLZ v3) e mede a precisão real do `recall()`.
 */

const fs = require('fs');
const path = require('path');
const https = require('https');

const ROOT = path.join(__dirname, '..', '..');
const srcArg = process.argv.find((a) => a.startsWith('--src='));
const PPL_MEM_FILE = srcArg
  ? path.resolve(srcArg.slice(6))
  : path.join(ROOT, 'papaleguas', 'data', 'papaleguas_memory.pplmem');
const outArg = process.argv.find((a) => a.startsWith('--out='));
const OUT_FILE = outArg ? path.resolve(ROOT, outArg.slice(6)) : PPL_MEM_FILE;
const PPL_MEM_BAK = `${PPL_MEM_FILE}.bak`;
const aiMod = require(path.join(ROOT, 'papaleguas-lang', 'active', 'papaleguas_ai.ppl.node'));

// Portão de relevância puro (sem carregar memória/timers do aprendiz autônomo)
const { assessKnowledgeRelevance, decodeHtmlEntities } = require('../core/ppl-knowledge-gate');

const CORE_WIKI_SEEDS = [
  'História do Brasil',
  'Internet',
  'Bitcoin',
  'Inteligência artificial',
  'Fotossíntese',
  'Energia solar',
  'Sistema Solar',
  'Física quântica',
  'Criptografia',
  'Segurança da informação',
  'Programação de computadores',
  'Inflação',
  'Revolução Industrial',
  'Geografia do Brasil',
  'Constituição brasileira de 1988',
  'Ácido desoxirribonucleico',
  'Banco de dados',
  'Rede de computadores',
  'Mudança climática',
  'Sistema imunológico'
];

function normalizeKey(s) {
  return decodeHtmlEntities(String(s || ''))
    .replace(/\|\s*Fonte:\s*https?:\/\/\S+/gi, '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function fetchWikiSummaryPt(title) {
  return new Promise((resolve) => {
    const slug = encodeURIComponent(title.replace(/\s+/g, '_'));
    const req = https.get({
      hostname: 'pt.wikipedia.org',
      path: `/api/rest_v1/page/summary/${slug}`,
      headers: { 'User-Agent': 'Papaleguas-AI-Curator/2.0 (https://papaleguas.app)' },
      timeout: 5000
    }, (res) => {
      if (res.statusCode !== 200) { res.resume(); return resolve(null); }
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        try {
          const j = JSON.parse(raw);
          const extract = decodeHtmlEntities(j.extract || '');
          const url = (j.content_urls && j.content_urls.desktop && j.content_urls.desktop.page) || `https://pt.wikipedia.org/wiki/${slug}`;
          if (extract.length >= 80) {
            resolve({ topic: j.title || title, text: `${j.title || title}: ${extract}`.slice(0, 680) + ` | Fonte: ${url}` });
          } else {
            resolve(null);
          }
        } catch (e) { resolve(null); }
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

async function run() {
  if (!fs.existsSync(PPL_MEM_FILE)) {
    console.error('Arquivo .pplmem não encontrado:', PPL_MEM_FILE);
    process.exit(1);
  }
  const beforeBytes = fs.statSync(PPL_MEM_FILE).size;
  fs.copyFileSync(PPL_MEM_FILE, PPL_MEM_BAK);

  const loaded = Number(aiMod.mem_load(PPL_MEM_FILE));
  const kept = [];
  const seen = new Set();
  const droppedByReason = {};

  for (let i = 0; i < loaded; i++) {
    const raw = String(aiMod.mem_get(i) || '');
    const tab = raw.indexOf('\t');
    if (tab < 0) continue;
    const topic = decodeHtmlEntities(raw.slice(0, tab)).slice(0, 90);
    const textRaw = raw.slice(tab + 1).trim();
    if (!textRaw) continue;

    const srcM = textRaw.match(/\|\s*Fonte:\s*(https?:\/\/\S+)/i);
    const url = srcM ? srcM[1].replace(/[.,;!?)]+$/, '') : '';
    const bodyClean = decodeHtmlEntities(textRaw.replace(/\|\s*Fonte:\s*https?:\/\/\S+/gi, ''));
    const rebuiltText = url
      ? `${bodyClean.slice(0, Math.max(120, 760 - (` | Fonte: ${url}`).length))} | Fonte: ${url}`
      : bodyClean.slice(0, 760);

    const check = assessKnowledgeRelevance(topic, rebuiltText, url, 'curate');
    if (!check.ok) {
      droppedByReason[check.reason] = (droppedByReason[check.reason] || 0) + 1;
      continue;
    }

    const dedupKey = normalizeKey(bodyClean).slice(0, 96);
    if (!dedupKey || seen.has(dedupKey)) {
      droppedByReason.duplicate = (droppedByReason.duplicate || 0) + 1;
      continue;
    }
    seen.add(dedupKey);
    kept.push({ topic: topic || 'conhecimento', text: rebuiltText, score: check.score });
  }

  // Semeia resumos enciclopédicos limpos da Wikipédia PT para temas estruturais essenciais
  let wikiSeeded = 0;
  const wikiResults = await Promise.all(CORE_WIKI_SEEDS.map(fetchWikiSummaryPt));
  for (const w of wikiResults) {
    if (!w || !w.text) continue;
    const dedupKey = normalizeKey(w.text).slice(0, 96);
    if (!dedupKey || seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    kept.push({ topic: w.topic, text: w.text, score: 1.0 });
    wikiSeeded++;
  }

  // Reconstrói o .pplmem nativo limpo e compactado
  aiMod.mem_clear();
  for (const item of kept) {
    aiMod.mem_add(item.topic, item.text);
  }
  const saved = aiMod.mem_save(OUT_FILE);
  const afterBytes = fs.statSync(OUT_FILE).size;
  const afterCount = Number(aiMod.mem_count());

  console.log(JSON.stringify({
    ok: saved,
    outFile: OUT_FILE,
    backup: PPL_MEM_BAK,
    before: { records: loaded, sizeMB: Number((beforeBytes / 1024 / 1024).toFixed(2)) },
    after: { records: afterCount, sizeMB: Number((afterBytes / 1024 / 1024).toFixed(2)) },
    removedCount: loaded - (kept.length - wikiSeeded),
    wikiSeeded,
    droppedByReason
  }, null, 2));

  // Testa o recall real diretamente no arquivo recém-curado (sem recarregar o arquivo antigo!)
  const testQueries = [
    'o que e fotossintese',
    'como funciona o bitcoin',
    'historia do brasil',
    'o que e inteligencia artificial',
    'como funciona a internet'
  ];
  console.log('\n=== TESTE DE RECALL APÓS CURADORIA (NO ARQUIVO LIMPO) ===');
  for (const q of testQueries) {
    const rawHits = String(aiMod.mem_recall(q, 6) || '').split('\n').filter(Boolean);
    console.log(`\nQ: ${q} -> ${rawHits.length} hits (C11 direto)`);
    for (const h of rawHits.slice(0, 3)) console.log('  *', String(h).slice(0, 155));
  }
  process.exit(0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
