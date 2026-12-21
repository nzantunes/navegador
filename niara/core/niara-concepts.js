'use strict';

/**
 * Grafo Semântico de Conceitos & Sinônimos da Niara (Aprendizado 100% Autônomo em PT-BR)
 *
 * Aprende sozinho quais conceitos estão fortemente associados nos textos que a Niara lê
 * usando similaridade de cosseno sobre co-ocorrência de termos (co(a,b) / sqrt(df(a)*df(b))),
 * sem precisar de LLM nem GPU (< 200ms para milhares de textos, < 0,1ms por consulta).
 *
 * Exemplo real: se a Niara lê notícias sobre Selic, aprende sozinha que
 *   "selic" <-> ["juros", "copom", "inflacao", "banco", "central", "ipca"]
 * permitindo encontrar respostas certas na .pplmem mesmo quando o usuário pergunta com outras palavras.
 */

const fs = require('fs');
const path = require('path');

const DATA_DIR = path.resolve(__dirname, '../../papaleguas/data');
const GRAPH_FILE = path.join(DATA_DIR, 'niara_concept_graph.json');

const STOPWORDS = new Set([
  'quem', 'qual', 'quais', 'como', 'onde', 'quando', 'porque', 'para', 'com', 'sem', 'sobre',
  'que', 'foi', 'era', 'sao', 'esta', 'estao', 'tem', 'tinha', 'ter', 'ser', 'fazer', 'fez',
  'uma', 'uns', 'umas', 'dos', 'das', 'nos', 'nas', 'pelo', 'pela', 'pelos', 'pelas', 'isso',
  'esse', 'essa', 'este', 'esta', 'aquele', 'aquela', 'voce', 'voces', 'meu', 'minha', 'seu',
  'sua', 'seus', 'suas', 'mais', 'menos', 'muito', 'muita', 'muitos', 'tudo', 'todo', 'toda',
  'todos', 'todas', 'entre', 'apos', 'antes', 'depois', 'ainda', 'tambem', 'segundo', 'mesmo',
  'mesma', 'pode', 'podem', 'pode', 'deve', 'devem', 'foram', 'seja', 'seria', 'havia', 'hoje',
  'ontem', 'amanha', 'agora', 'aqui', 'fonte', 'parte', 'noticia', 'noticias', 'materia',
  'brasil', 'brasileiro', 'brasileira', 'ano', 'anos', 'dia', 'dias', 'vez', 'vezes', 'novo',
  'nova', 'novos', 'novas', 'grande', 'grandes', 'maior', 'menor', 'outro', 'outra', 'outros',
  'outras', 'cada', 'disse', 'afirmou', 'mostra', 'mostram', 'http', 'https', 'www', 'com', 'org'
]);

let graph = {
  version: 1,
  updatedAt: null,
  docsAnalyzed: 0,
  vocabSize: 0,
  edges: {} // word -> [[relatedWord, weight], ...]
};
let loaded = false;

function normalizeWord(w) {
  return String(w || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function extractDocTerms(text, maxPerDoc = 18) {
  const raw = String(text || '')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\[parte\s+\d+\]/gi, ' ')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ');
  const parts = raw.split(/\s+/);
  const uniq = [];
  const seen = new Set();
  for (const p of parts) {
    if (p.length < 4 || p.length > 24) continue;
    if (/^\d+$/.test(p) && p.length !== 4) continue; // mantém anos (ex: 2026, 2027), descarta números soltos
    if (STOPWORDS.has(p) || seen.has(p)) continue;
    seen.add(p);
    uniq.push(p);
    if (uniq.length >= maxPerDoc) break;
  }
  return uniq;
}

function loadGraph() {
  if (loaded) return graph;
  loaded = true;
  try {
    if (fs.existsSync(GRAPH_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(GRAPH_FILE, 'utf8'));
      if (parsed && parsed.edges && typeof parsed.edges === 'object') {
        graph = parsed;
      }
    }
  } catch (e) {}
  return graph;
}

function saveGraph() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(GRAPH_FILE + '.tmp', JSON.stringify(graph), 'utf8');
    fs.renameSync(GRAPH_FILE + '.tmp', GRAPH_FILE);
  } catch (e) {}
}

/**
 * Treina o grafo de associações diretamente sobre um lote de entradas da memória da Niara.
 * Leva ~100-200ms para 6.000 documentos em JS puro (0% LLM).
 */
function buildFromEntries(entries, { maxDocs = 6000, maxVocab = 2500, topNeighbors = 6 } = {}) {
  const list = Array.isArray(entries) ? entries.slice(-maxDocs) : [];
  if (list.length < 10) return getStats();

  const df = new Map();
  const co = new Map(); // "a|b" -> count
  let docsAnalyzed = 0;

  for (const e of list) {
    if (!e) continue;
    const text = typeof e === 'string'
      ? e
      : `${e.topic || ''} ${e.title || ''} ${e.text || e.summary || ''}`;
    const terms = extractDocTerms(text, 16);
    if (terms.length < 2) continue;
    docsAnalyzed++;
    for (let i = 0; i < terms.length; i++) {
      const a = terms[i];
      df.set(a, (df.get(a) || 0) + 1);
      for (let j = i + 1; j < terms.length; j++) {
        const b = terms[j];
        const pairKey = a < b ? `${a}|${b}` : `${b}|${a}`;
        co.set(pairKey, (co.get(pairKey) || 0) + 1);
      }
    }
  }

  // Filtra termos com frequência útil (aparecem >= 3 vezes e em < 35% dos docs)
  const maxDf = Math.max(20, Math.floor(docsAnalyzed * 0.35));
  const validTerms = Array.from(df.entries())
    .filter(([, count]) => count >= 3 && count <= maxDf)
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxVocab);
  const validSet = new Set(validTerms.map(([w]) => w));

  const adj = new Map();
  for (const [pairKey, c] of co.entries()) {
    if (c < 3) continue;
    const sep = pairKey.indexOf('|');
    const a = pairKey.slice(0, sep);
    const b = pairKey.slice(sep + 1);
    if (!validSet.has(a) || !validSet.has(b)) continue;
    const dfa = df.get(a) || 1;
    const dfb = df.get(b) || 1;
    const sim = c / Math.sqrt(dfa * dfb);
    if (sim < 0.16) continue;
    const wScore = Number(sim.toFixed(3));
    if (!adj.has(a)) adj.set(a, []);
    if (!adj.has(b)) adj.set(b, []);
    adj.get(a).push([b, wScore]);
    adj.get(b).push([a, wScore]);
  }

  const edges = {};
  let vocabSize = 0;
  for (const [word, neighbors] of adj.entries()) {
    neighbors.sort((x, y) => y[1] - x[1]);
    const top = neighbors.slice(0, topNeighbors);
    if (top.length > 0) {
      edges[word] = top;
      vocabSize++;
    }
  }

  graph = {
    version: 1,
    updatedAt: new Date().toISOString(),
    docsAnalyzed,
    vocabSize,
    edges
  };
  loaded = true;
  saveGraph();
  return getStats();
}

/**
 * Expande termos de uma pergunta com conceitos fortemente associados (< 0,1ms).
 * Retorna lista de { term, weight } sem duplicar os termos originais.
 */
function expandQueryTerms(terms, maxExtra = 5) {
  loadGraph();
  const edges = graph.edges || {};
  const inputSet = new Set((Array.isArray(terms) ? terms : []).map(normalizeWord).filter(Boolean));
  if (inputSet.size === 0) return [];

  const candidates = new Map();
  for (const t of inputSet) {
    const neigh = edges[t];
    if (!Array.isArray(neigh)) continue;
    for (const [rel, w] of neigh) {
      if (inputSet.has(rel)) continue;
      // Dá bônus se o mesmo conceito vizinho se conecta a 2+ termos da pergunta!
      const prev = candidates.get(rel) || 0;
      candidates.set(rel, prev + Number(w || 0));
    }
  }

  return Array.from(candidates.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxExtra)
    .map(([term, weight]) => ({ term, weight: Number(weight.toFixed(3)) }));
}

function getRelatedConcepts(word, limit = 6) {
  loadGraph();
  const k = normalizeWord(word);
  const neigh = (graph.edges && graph.edges[k]) || [];
  return neigh.slice(0, limit).map(([term, weight]) => ({ term, weight }));
}

function getStats() {
  loadGraph();
  const keys = Object.keys(graph.edges || {});
  let totalLinks = 0;
  for (const k of keys) totalLinks += (graph.edges[k] || []).length;
  return {
    updatedAt: graph.updatedAt,
    docsAnalyzed: graph.docsAnalyzed || 0,
    vocabSize: keys.length,
    totalLinks
  };
}

/**
 * Atalho por texto livre: retorna só os termos associados (strings).
 * Usado pela busca (main/server.js), curadoria DJ e varredura web do chat (site-agent.js),
 * que chamavam `expandQuery` — função que não existia, então a expansão nunca rodava.
 */
function expandQuery(text, maxExtra = 5) {
  const terms = extractDocTerms(text, 12);
  if (terms.length === 0) return [];
  return expandQueryTerms(terms, maxExtra).map((x) => x.term);
}

module.exports = {
  loadGraph,
  buildFromEntries,
  expandQueryTerms,
  expandQuery,
  getRelatedConcepts,
  getStats
};
