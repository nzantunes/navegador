'use strict';

const fs = require('fs');
const path = require('path');
const { swallowed } = require('../../main/logger');

let externalStorage = null;
try { externalStorage = require('../../main/external-storage'); } catch (e) {}

const DATA_DIR = path.join(__dirname, '../../papaleguas/data');
const REASONING_FILE = path.join(DATA_DIR, 'ppl_reasoning_memory.json');
const MAX_REASONING_ENTRIES = 600;
const MAX_CURATED_SAMPLES = 2500;

const PT_STOPWORDS = new Set([
  'para', 'como', 'mais', 'pelo', 'pela', 'pelos', 'pelas', 'isso', 'este', 'esta',
  'esse', 'essa', 'aquele', 'aquela', 'voce', 'voces', 'sobre', 'entre', 'apos',
  'onde', 'quando', 'quem', 'qual', 'quais', 'porque', 'muito', 'muita', 'tambem',
  'pode', 'podem', 'fazer', 'feito', 'sendo', 'foram', 'eram', 'sera', 'serao',
  'aqui', 'agora', 'hoje', 'ontem', 'ainda', 'mesmo', 'mesma', 'todos', 'todas',
  'cada', 'outro', 'outra', 'outros', 'outras', 'seus', 'suas', 'nosso', 'nossa',
  'numa', 'nuns', 'dessa', 'desse', 'desta', 'deste', 'disso', 'nisto', 'nisso',
  'porem', 'contudo', 'entao', 'assim', 'apenas', 'somente', 'sobre', 'contra'
]);

// Padrões iniciais de raciocínio em PT-BR (in-context learning leve para o 1.5B Q4_0)
const DEFAULT_REASONING_PATTERNS = [
  {
    id: 'rp_seed_compare',
    category: 'comparison',
    pattern: 'diferenca comparar melhor vantagem desvantagem versus vs',
    hint: 'Compare os itens em 2 pontos objetivos (principal diferença + quando escolher cada um), usando apenas fatos das fontes.',
    source: 'seed',
    hits: 0,
    createdAt: '2026-11-28T00:00:00.000Z'
  },
  {
    id: 'rp_seed_cause',
    category: 'explanation',
    pattern: 'por que porque motivo causa explica explicar como funciona',
    hint: 'Explique primeiro a causa principal em 1 frase direta e depois o efeito prático ou detalhe essencial citado nas fontes.',
    source: 'seed',
    hits: 0,
    createdAt: '2026-11-28T00:00:00.000Z'
  },
  {
    id: 'rp_seed_steps',
    category: 'howto',
    pattern: 'como fazer passo passos configurar instalar resolver tutorial',
    hint: 'Liste os passos objetivos em ordem lógica (2 a 3 passos curtos), sem introduções longas.',
    source: 'seed',
    hits: 0,
    createdAt: '2026-11-28T00:00:00.000Z'
  },
  {
    id: 'rp_seed_numbers',
    category: 'data',
    pattern: 'quanto custa valor preco taxa juros data horario quando quantos vagas',
    hint: 'Destaque primeiro o número, data ou horário exato encontrado nas fontes sem arredondar nem inventar valores.',
    source: 'seed',
    hits: 0,
    createdAt: '2026-11-28T00:00:00.000Z'
  },
  {
    id: 'rp_seed_news',
    category: 'news',
    pattern: 'aconteceu noticia novidades resumo atualizacao hoje fase resultado',
    hint: 'Resuma o fato principal (o quê, quem e quando) em 1 frase direta e complemente com o dado mais relevante das fontes [1], [2].',
    source: 'seed',
    hits: 0,
    createdAt: '2026-11-28T00:00:00.000Z'
  }
];

let store = {
  version: 1,
  totalVerifiedAnswers: 0,
  totalCorrectionsLearned: 0,
  totalFilteredForeign: 0,
  totalCitationsFixed: 0,
  entries: DEFAULT_REASONING_PATTERNS.slice(),
  curatedForLora: []
};

let saveTimer = null;

function normText(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function extractTokens(s) {
  return normText(s)
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !PT_STOPWORDS.has(w));
}

function loadStore() {
  try {
    if (!fs.existsSync(REASONING_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(REASONING_FILE, 'utf8'));
    if (raw && typeof raw === 'object') {
      store.totalVerifiedAnswers = Number(raw.totalVerifiedAnswers || 0);
      store.totalCorrectionsLearned = Number(raw.totalCorrectionsLearned || 0);
      store.totalFilteredForeign = Number(raw.totalFilteredForeign || 0);
      store.totalCitationsFixed = Number(raw.totalCitationsFixed || 0);
      if (Array.isArray(raw.entries) && raw.entries.length > 0) {
        const existingIds = new Set(raw.entries.map((e) => e && e.id));
        const merged = raw.entries.slice();
        for (const seed of DEFAULT_REASONING_PATTERNS) {
          if (!existingIds.has(seed.id)) merged.push(seed);
        }
        store.entries = merged.slice(-MAX_REASONING_ENTRIES);
      }
      if (Array.isArray(raw.curatedForLora)) {
        store.curatedForLora = raw.curatedForLora.slice(-MAX_CURATED_SAMPLES);
      }
    }
  } catch (e) {
    swallowed(e, 'pplReasoning:loadStore');
  }
}

function scheduleStoreSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = `${REASONING_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
      fs.renameSync(tmp, REASONING_FILE);
      if (externalStorage && typeof externalStorage.mirrorFileToExternal === 'function') {
        externalStorage.mirrorFileToExternal(REASONING_FILE, 'memory');
      }
    } catch (e) {
      swallowed(e, 'pplReasoning:saveStore');
    }
  }, 4000);
  if (saveTimer.unref) saveTimer.unref();
}

loadStore();

/**
 * Detecta texto ruidoso em espanhol ou domínios estrangeiros que poluem o contexto PT-BR do 1.5B.
 */
function isForeignOrNoisyText(text, url = '') {
  const t = String(text || '');
  const u = String(url || '').toLowerCase();

  // Domínios estritamente em espanhol (ex: mdzol.com, clarin, lanacion, infobae sem /brasil)
  if (u && /(?:^https?:\/\/(?:www\.)?(?:mdzol\.com|clarin\.com|lanacion\.com\.ar|pagina12\.com\.ar|cronista\.com|ambito\.com|minutouno\.com|tn\.com\.ar|infobae\.com|eluniversal\.com\.mx|milenio\.com|reforma\.com|marca\.com|as\.com|elmundo\.es|abc\.es|lavanguardia\.com|20minutos\.es)(?:\/|$)|\.com\.ar(?:\/|$)|\.com\.mx(?:\/|$)|\.com\.co(?:\/|$))/i.test(u)) {
    if (!/\/(?:brasil|pt-br|portugues)\b/i.test(u)) return true;
  }

  // Sinais fortes de espanhol no texto (¿, ¡ ou alta densidade de palavras exclusivas de ES sem marcadores PT)
  if (/[¿¡]/.test(t)) return true;
  const lo = ` ${t.toLowerCase()} `;
  const esHits = (lo.match(/\b(?:el|los|las|del|pero|según|segun|también|tambien|además|ademas|mientras|hacia|sueño|sueno|gobierno|país|pais|encuentra|están|estan|después|despues|años|anos|puede|será|había|habia|dijo|tras|quién|quien|qué|cómo|dónde|cuando|donde|vivienda|hipotecarios|riesgo|dólar oficial|trepó|sube y los)\b/g) || []).length;
  const ptHits = (lo.match(/\b(?:não|nao|você|voce|também|tambem|está|esta|são|sao|para|com|pelo|pela|pelos|pelas|isso|este|esta|após|apos|então|entao|ainda|sobre|país|governo|milhões|bilhões|notícias|brasil|brasileiro|brasileira|ação|ações|informações)\b/g) || []).length;
  const ptAccents = (t.match(/[ãõçêôâ]/gi) || []).length;
  const esAccents = (t.match(/[ñ¿¡]/gi) || []).length;

  if (esAccents >= 1 && ptAccents === 0) return true;
  if (esHits >= 4 && ptAccents === 0 && esHits > ptHits * 1.4) return true;
  return false;
}

/**
 * Classifica o tipo de raciocínio necessário para a pergunta e retorna 1 instrução curta + eventual correção aprendida.
 */
function getReasoningGuidance(question) {
  const q = String(question || '').trim();
  if (!q) return { category: 'general', hint: '', learnedFact: '' };

  const qNorm = normText(q);
  const qTokens = extractTokens(q);

  // 1. Primeiro verifica se existe alguma correção/regra ensinada pelo usuário que casa com a pergunta!
  let bestCorrection = null;
  let bestCorrScore = 0;
  for (const e of store.entries) {
    if (!e || e.source !== 'user-correction') continue;
    const pTokens = extractTokens((e.pattern || '') + ' ' + (e.question || ''));
    let overlap = 0;
    for (const tok of qTokens) {
      if (pTokens.includes(tok)) overlap++;
    }
    const ratio = qTokens.length > 0 ? overlap / qTokens.length : 0;
    if (overlap >= 2 && ratio >= 0.4 && overlap + ratio * 3 > bestCorrScore) {
      bestCorrScore = overlap + ratio * 3;
      bestCorrection = e;
    }
  }
  if (bestCorrection) {
    bestCorrection.hits = (bestCorrection.hits || 0) + 1;
    scheduleStoreSave();
    return {
      category: 'correction',
      hint: 'Aplique exatamente a regra/correção verificada abaixo.',
      learnedFact: bestCorrection.goodAnswer || bestCorrection.hint || ''
    };
  }

  // 2. Classificação rápida de padrão de raciocínio
  let targetCategory = 'news';
  if (/(?:diferen[cç]a|compar[ea]|versus|\bvs\b|melhor\s+entre|qual\s+[eé]\s+melhor|vantag|desvantag)/i.test(q)) {
    targetCategory = 'comparison';
  } else if (/(?:como\s+(?:fazer|funciona|instalar|configurar|resolver|criar|usar|baixar)|passo\s+a\s+passo|tutorial)/i.test(q)) {
    targetCategory = 'howto';
  } else if (/(?:por\s+que|porque|qual\s+o\s+motivo|explique|explica|causa\s+d)/i.test(q)) {
    targetCategory = 'explanation';
  } else if (/(?:quanto|valor|pre[cç]o|taxa|juros|quando|que\s+horas|hor[aá]rio|quantos|quantas|vagas|data\s+d)/i.test(q)) {
    targetCategory = 'data';
  }

  const matched = store.entries.find((e) => e && e.category === targetCategory) || DEFAULT_REASONING_PATTERNS[4];
  if (matched) matched.hits = (matched.hits || 0) + 1;
  return {
    category: targetCategory,
    hint: (matched && matched.hint) || '',
    learnedFact: ''
  };
}

/**
 * Filtra ruído/espanhol, deduplica snippets parecidos e ranqueia por relevância real à pergunta.
 */
function selectCleanContext(question, webSources = [], memFacts = []) {
  const qTokens = extractTokens(question);
  const scoreText = (txt, hasUrl) => {
    const toks = extractTokens(txt);
    let overlap = 0;
    for (const qt of qTokens) {
      if (toks.includes(qt)) overlap += 1;
    }
    const density = qTokens.length > 0 ? (overlap / qTokens.length) : 0;
    return overlap * 2.2 + density * 5 + (hasUrl ? 0.6 : 0);
  };

  const isDuplicate = (txt, acceptedList) => {
    const tSet = new Set(extractTokens(txt));
    if (tSet.size < 3) return false;
    for (const prev of acceptedList) {
      const pSet = prev._tokSet;
      if (!pSet || pSet.size < 3) continue;
      let inter = 0;
      tSet.forEach((w) => { if (pSet.has(w)) inter++; });
      const union = tSet.size + pSet.size - inter;
      if (union > 0 && (inter / union) >= 0.62) return true;
    }
    return false;
  };

  // Filtra e ranqueia webSources preservando o índice original (1-based) para citações [1], [2]...
  const cleanWeb = [];
  for (let i = 0; i < (webSources || []).length; i++) {
    const s = webSources[i];
    if (!s) continue;
    const rawTxt = `${s.title || ''} ${s.snippet || ''}`.trim();
    if (!rawTxt || rawTxt.length < 15) continue;
    if (isForeignOrNoisyText(rawTxt, s.url || '')) {
      store.totalFilteredForeign += 1;
      continue;
    }
    const item = {
      citeNum: i + 1,
      title: s.title || s.host || '',
      snippet: s.snippet || s.title || '',
      url: s.url || '',
      score: scoreText(rawTxt, Boolean(s.url)),
      _tokSet: new Set(extractTokens(rawTxt))
    };
    if (!isDuplicate(rawTxt, cleanWeb)) {
      cleanWeb.push(item);
    }
  }
  cleanWeb.sort((a, b) => (b.score - a.score) || (a.citeNum - b.citeNum));

  // Filtra e ranqueia memFacts (.pplmem)
  const cleanMem = [];
  for (const rawM of (memFacts || [])) {
    const s = String(rawM || '').trim();
    if (s.length < 20) continue;
    const srcM = s.match(/\|\s*Fonte:\s*(https?:\/\/\S+)/i);
    const mUrl = srcM ? srcM[1] : '';
    const body = s.replace(/\|\s*Fonte:\s*https?:\/\/\S+/gi, '').trim();
    if (isForeignOrNoisyText(body, mUrl)) {
      store.totalFilteredForeign += 1;
      continue;
    }
    const item = {
      text: body,
      url: mUrl,
      score: scoreText(body, Boolean(mUrl)),
      _tokSet: new Set(extractTokens(body))
    };
    if (!isDuplicate(body, cleanWeb) && !isDuplicate(body, cleanMem)) {
      cleanMem.push(item);
    }
  }
  cleanMem.sort((a, b) => b.score - a.score);

  return {
    topWeb: cleanWeb.slice(0, 3),
    topMem: cleanMem.slice(0, 2)
  };
}

/**
 * Fecha resposta longa cortada no meio por maxTokens preservando blocos de código markdown fechados
 * (evita podar respostas técnicas terminadas em crase/bloco ```).
 */
function hasBalancedCodeFences(text) {
  return ((String(text || '').match(/```/g) || []).length % 2) === 0;
}

function closeTruncatedReply(rawText, minLen = 160) {
  let text = String(rawText || '').trim();
  if (!text || text.length <= minLen) return text;
  const balanced = hasBalancedCodeFences(text);
  if (balanced && (/[.!?…)"'»\]`\n]$/.test(text) || /https?:\/\/\S+$/i.test(text))) {
    return text;
  }
  const searchLimit = balanced ? text.length : Math.max(0, text.lastIndexOf('```'));
  const head = text.slice(0, searchLimit);
  const lastEnd = Math.max(
    head.lastIndexOf('. '),
    head.lastIndexOf('.\n'),
    head.lastIndexOf('! '),
    head.lastIndexOf('!\n'),
    head.lastIndexOf('? '),
    head.lastIndexOf('?\n')
  );
  if (lastEnd >= Math.floor(text.length * 0.5)) {
    return text.slice(0, lastEnd + 1).trim();
  }
  if (!balanced && searchLimit >= 0 && text.indexOf('\n', searchLimit) !== -1) {
    return `${text}\n\`\`\``;
  }
  if (balanced) {
    const lastClause = Math.max(head.lastIndexOf(', '), head.lastIndexOf('; '));
    if (lastClause > lastEnd && lastClause >= Math.floor(text.length * 0.55)) {
      return `${text.slice(0, lastClause).trim()}.`;
    }
    if (lastEnd >= Math.max(40, Math.floor(text.length * 0.30))) {
      return text.slice(0, lastEnd + 1).trim();
    }
    const lastSpace = head.lastIndexOf(' ');
    if (lastSpace >= Math.floor(text.length * 0.70)) {
      return `${text.slice(0, lastSpace).trim()}…`;
    }
  }
  return text;
}

/**
 * Verificação pós-geração (< 1ms em CPU):
 * - Remove vazamentos de prompt / ChatML / prefixos robóticos
 * - Valida e corrige citações [1]..[N] (remove números inexistentes e ancora se faltou citação)
 * - Fecha frase limpa sem corte abrupto
 */
function verifyAndPolishAnswer(question, rawAnswer, sources = [], options = {}) {
  let text = String(rawAnswer || '')
    .split(/<\|im_end\|>|<\|endoftext\|>|<\|im_start\|>/)[0]
    .replace(/(?:<\|im_end|_end\|>|<\|endoftext|_end\|)\s*$/i, '')
    .replace(/^(?:Resumo(?:\s+direto)?|Resposta(?:\s+da\s+IA)?|Assistente)\s*:\s*/i, '')
    .trim();

  if (!text) return { text: '', fixedCitations: false, verified: false };

  let fixedCitations = false;
  const maxCite = Array.isArray(sources) ? sources.length : 0;

  if (maxCite > 0) {
    // Remove citações alucinadas fora da faixa [1..maxCite]
    text = text.replace(/\[(\d{1,3})\]/g, (match, numStr) => {
      const n = parseInt(numStr, 10);
      if (n >= 1 && n <= maxCite) return `[${n}]`;
      fixedCitations = true;
      return '';
    });
    // Limpa espaços duplicados deixados por remoção de citação inválida
    text = text.replace(/\s+([.,;!?])/g, '$1').replace(/[ \t]{2,}/g, ' ').trim();

    // Se o modo pede citação (busca) e o 1.5B esqueceu de colocar qualquer [n], ancora na fonte mais alinhada
    if (options.requireCitation && !/\[\d+\]/.test(text) && text.length >= 30) {
      const ansTokens = extractTokens(text);
      let bestNum = 1;
      let bestHits = -1;
      for (let i = 0; i < Math.min(maxCite, 5); i++) {
        const s = sources[i];
        const sToks = extractTokens(`${(s && s.title) || ''} ${(s && s.snippet) || ''}`);
        let hits = 0;
        for (const t of ansTokens) {
          if (sToks.includes(t)) hits++;
        }
        if (hits > bestHits) {
          bestHits = hits;
          bestNum = i + 1;
        }
      }
      if (/[.!?]$/.test(text)) {
        text = text.replace(/([.!?])$/, ` [${bestNum}]$1`);
      } else {
        text += ` [${bestNum}].`;
      }
      fixedCitations = true;
    }
  }

  // Fecha na última sentença completa se cortou no meio por maxTokens (preservando blocos de código)
  text = closeTruncatedReply(text, 160);

  if (fixedCitations) store.totalCitationsFixed += 1;
  store.totalVerifiedAnswers += 1;

  // Coleta exemplos limpos e bem formados em PT-BR para o futuro dataset .ppllora
  if (options.collectForLora && text.length >= 60 && text.length <= 700 && !isForeignOrNoisyText(text)) {
    const qClean = String(question || '').trim().slice(0, 220);
    const key = normText(qClean).slice(0, 70);
    if (qClean.length >= 8 && !store.curatedForLora.some((x) => x && normText(x.question).slice(0, 70) === key)) {
      store.curatedForLora.push({
        question: qClean,
        answer: text,
        category: options.category || 'general',
        sourcesCount: maxCite,
        at: new Date().toISOString()
      });
      if (store.curatedForLora.length > MAX_CURATED_SAMPLES) {
        store.curatedForLora = store.curatedForLora.slice(-MAX_CURATED_SAMPLES);
      }
    }
  }
  scheduleStoreSave();

  return { text, fixedCitations, verified: true };
}

/**
 * Detecta quando o usuário ensina ou corrige a IA diretamente no chat:
 * ex.: "aprenda que...", "lembre que...", "corrigindo: ...", "na verdade a resposta certa é..."
 */
function detectUserTeaching(message) {
  const raw = String(message || '').trim();
  if (raw.length < 14 || raw.length > 600) return null;
  const m = raw.match(/^(?:aprenda\s+que|lembre(?:-se)?\s+que|guarde\s+na\s+mem[oó]ria\s+que|memorize\s+que|corrigindo\s*:?|corre[cç][aã]o\s*:?|na\s+verdade\s*,?\s*(?:a\s+resposta\s+(?:certa|correta)\s+[eé]|o\s+certo\s+[eé]))\s+(.{8,})/i);
  if (!m || !m[1]) return null;
  const fact = m[1].trim();
  return { raw, fact };
}

function learnCorrection(questionOrTopic, factText, niaraLearner = null) {
  const cleanFact = String(factText || '').trim().slice(0, 520);
  if (cleanFact.length < 8) return null;
  const cleanPattern = extractTokens(`${questionOrTopic || ''} ${cleanFact}`).slice(0, 12).join(' ');
  const entry = {
    id: `rp_usr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
    category: 'correction',
    pattern: cleanPattern,
    question: String(questionOrTopic || cleanFact).slice(0, 180),
    goodAnswer: cleanFact,
    hint: cleanFact,
    source: 'user-correction',
    hits: 0,
    createdAt: new Date().toISOString()
  };
  store.entries.push(entry);
  if (store.entries.length > MAX_REASONING_ENTRIES) {
    // Mantém sempre os seeds e remove apenas entradas antigas
    const seeds = store.entries.filter((e) => e && e.source === 'seed');
    const custom = store.entries.filter((e) => e && e.source !== 'seed').slice(-(MAX_REASONING_ENTRIES - seeds.length));
    store.entries = seeds.concat(custom);
  }
  store.totalCorrectionsLearned += 1;
  store.curatedForLora.push({
    question: entry.question,
    answer: cleanFact,
    category: 'user-correction',
    sourcesCount: 1,
    at: entry.createdAt
  });
  scheduleStoreSave();

  if (niaraLearner && typeof niaraLearner.learnFromSnippets === 'function') {
    try {
      niaraLearner.learnFromSnippets(
        String(questionOrTopic || 'regra ensinada pelo usuario').slice(0, 90),
        [`[Regra/Correção Verificada] ${cleanFact}`],
        'evergreen'
      );
    } catch (e) {}
  }
  return entry;
}

function getStats() {
  const userCorrections = store.entries.filter((e) => e && e.source === 'user-correction').length;
  return {
    totalPatterns: store.entries.length,
    userCorrections,
    curatedLoraSamples: store.curatedForLora.length,
    totalVerifiedAnswers: store.totalVerifiedAnswers,
    totalCorrectionsLearned: store.totalCorrectionsLearned,
    totalFilteredForeign: store.totalFilteredForeign,
    totalCitationsFixed: store.totalCitationsFixed,
    storageFile: REASONING_FILE
  };
}

function periods_plural(n, base) {
  if (n === 1) return base;
  return base === 'mês' ? 'meses' : 'anos';
}

function fmtNumBr(n, maxDecimals = 2) {
  if (!Number.isFinite(n)) return String(n);
  const rounded = Math.abs(n - Math.round(n)) < 1e-9 ? Math.round(n) : Number(n.toFixed(maxDecimals));
  return String(rounded).replace('.', ',');
}

function parseLocaleNum(raw) {
  const s = String(raw || '').trim().replace(/\s+/g, '');
  if (!s) return NaN;
  if (/^\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(s)) {
    return Number(s.replace(/\./g, '').replace(',', '.'));
  }
  return Number(s.replace(',', '.'));
}

/**
 * Extrai fatos pessoais mencionados pelo usuário no histórico recente da conversa
 * (nome, gostos, cidade, profissão) para memória de trabalho coerente multi-turno.
 */
function extractSessionMemory(history = []) {
  const mem = { name: '', likes: [], city: '', role: '' };
  if (!Array.isArray(history) || history.length === 0) return mem;
  const likesSet = new Set();
  for (const turn of history) {
    if (!turn || (turn.role !== 'user' && turn.role !== 'human')) continue;
    const txt = String(turn.content || '').trim();
    if (!txt) continue;

    const mName = txt.match(/\b(?:meu\s+nome\s+[eé]|me\s+chamo|pode\s+me\s+chamar\s+de|my\s+name\s+is|call\s+me)\s+([A-ZÀ-ÿa-z][A-ZÀ-ÿa-z'-]{1,28})/i);
    if (mName && !/^(?:que|qual|como|onde|aqui|isso|tudo|bem|oi|ola)$/i.test(mName[1])) {
      mem.name = mName[1].charAt(0).toUpperCase() + mName[1].slice(1);
    }

    const mCity = txt.match(/\b(?:moro\s+em|vivo\s+em|sou\s+de|i\s+live\s+in)\s+([A-ZÀ-ÿa-z][A-ZÀ-ÿa-z\s'-]{2,32}?)(?:[,.!?]|(?:\s+(?:e|mas|com|que|há|ha)\b)|$)/i);
    if (mCity) mem.city = mCity[1].trim();

    const mLike = txt.match(/\b(?:eu\s+)?(?:adoro|amo|gosto\s+(?:muito\s+)?de|curto|sou\s+f[aã]\s+de|i\s+love|i\s+really\s+like|i\s+like)\s+([^,.!?\n]{2,45})/i);
    if (mLike) {
      const cleanLike = mLike[1].replace(/\s+(?:e\s+voc[eê]|tamb[eé]m|demais|muito)$/i, '').trim();
      if (cleanLike.length >= 2 && !likesSet.has(cleanLike.toLowerCase())) {
        likesSet.add(cleanLike.toLowerCase());
        mem.likes.push(cleanLike);
      }
    }

    const mRole = txt.match(/\b(?:trabalho\s+(?:como|com)|sou\s+(?:estudante\s+de|programador|desenvolvedor|engenheir[oa]|m[eé]dic[oa]|professor[a]?|designer|m[uú]sic[oa])|estudo)\s+([^,.!?\n]{2,40})/i);
    if (mRole) mem.role = mRole[0].trim();
  }
  return mem;
}

/**
 * Motor de Raciocínio Simbólico Determinístico (< 1ms, 100% precisão):
 * Resolve descontos/acréscimos, potências/raízes, conversões de unidades,
 * calendário exato (dia da semana, contagem regressiva, idade) e memória de conversa.
 */
function solveSymbolicQuery(message, history = [], clientLocale = null) {
  const raw = String(message || '').trim();
  if (!raw || raw.length > 260) return null;
  const q = normText(raw);
  const lang = (clientLocale && clientLocale.lang) || 'pt';

  // 1. Memória de trabalho da conversa (nome / gostos citados pelo usuário no histórico)
  const asksOwnName = /\b(?:qual\s+(?:[eé]\s+)?(?:o\s+)?meu\s+nome|como\s+eu\s+me\s+chamo|lembra\s+(?:do\s+)?meu\s+nome|what\s+is\s+my\s+name|do\s+you\s+remember\s+my\s+name)\b/i.test(raw);
  const asksOwnLikes = /\b(?:qual\s+(?:assunto|coisa|tema)\s+eu\s+disse\s+que\s+(?:gosto|adoro|amo)|do\s+que\s+eu\s+(?:disse\s+que\s+)?(?:gosto|adoro)|o\s+que\s+eu\s+disse\s+que\s+(?:gosto|adoro)|what\s+did\s+i\s+say\s+i\s+like)\b/i.test(raw);
  if (asksOwnName || asksOwnLikes) {
    const mem = extractSessionMemory(history);
    if ((asksOwnName && mem.name) || (asksOwnLikes && mem.likes.length > 0)) {
      const parts = [];
      if (lang === 'en') {
        if (mem.name) parts.push(`Your name is **${mem.name}**`);
        if (mem.likes.length > 0) parts.push(`you mentioned you enjoy **${mem.likes.join(', ')}**`);
        if (mem.city) parts.push(`you live in **${mem.city}**`);
        return { reply: `🧠 Of course I remember! ${parts.join(' and ')}.`, engine: 'Papaléguas Memória Conversacional (PPL)', category: 'session_memory' };
      }
      if (mem.name) parts.push(`seu nome é **${mem.name}**`);
      if (mem.likes.length > 0) parts.push(`você disse que gosta de **${mem.likes.join(', ')}**`);
      if (mem.city) parts.push(`mora em **${mem.city}**`);
      return { reply: `🧠 Claro que lembro! Pelo que conversamos, ${parts.join(' e ')}.`, engine: 'Papaléguas Memória Conversacional (PPL)', category: 'session_memory' };
    }
  }

  // 2. Desconto / acréscimo percentual em preço/valor (ex.: "produto custa 450 reais com 20% de desconto")
  const mDisc1 = raw.match(/(?:custa|vale|pre[cç]o(?:\s+de)?|valor(?:\s+de)?|de|r\$)\s*(\d+(?:[.,]\d+)?)\s*(?:reais|r\$|usd|\$|€)?[\s\w]{0,28}?(\d+(?:[.,]\d+)?)\s*%\s*(?:de\s+)?(desconto|abatimento|off|menos|acr[eé]scimo|aumento|juros|mais)/i);
  const mDisc2 = raw.match(/(\d+(?:[.,]\d+)?)\s*%\s*(?:de\s+)?(desconto|abatimento|off|acr[eé]scimo|aumento|juros)\s*(?:em|sobre|de|no|na)\s*(?:r\$\s*)?(\d+(?:[.,]\d+)?)/i);
  if (mDisc1 || mDisc2) {
    const base = parseLocaleNum(mDisc1 ? mDisc1[1] : mDisc2[3]);
    const pct = parseLocaleNum(mDisc1 ? mDisc1[2] : mDisc2[1]);
    const kind = normText(mDisc1 ? mDisc1[3] : mDisc2[2]);
    if (Number.isFinite(base) && Number.isFinite(pct) && base > 0) {
      const delta = (base * pct) / 100;
      const isIncrease = /(acrescimo|aumento|juros|mais)/.test(kind);
      const finalVal = isIncrease ? (base + delta) : (base - delta);
      const isMoney = /\b(?:reais|real|produto|custa|preco|preço)\b|r\$/i.test(raw);
      const fmtVal = (v) => isMoney ? `R$ ${v.toFixed(2).replace('.', ',')}` : fmtNumBr(v, 2);
      return {
        reply: isIncrease
          ? `🧮 **Cálculo Exato:**\nCom **+${fmtNumBr(pct)}%** sobre **${fmtVal(base)}**, o acréscimo é de **${fmtVal(delta)}** e o valor final fica **${fmtVal(finalVal)}**.`
          : `🧮 **Cálculo Exato:**\nCom **${fmtNumBr(pct)}% de desconto** em **${fmtVal(base)}**, você economiza **${fmtVal(delta)}** e o valor final fica **${fmtVal(finalVal)}**.`,
        engine: 'Papaléguas Raciocínio Simbólico (PPL)',
        category: 'math_discount'
      };
    }
  }

  // 3. Raiz quadrada e potência
  const mSqrt = q.match(/raiz\s+quadrada\s+de\s+(\d+(?:[.,]\d+)?)/);
  if (mSqrt) {
    const n = parseLocaleNum(mSqrt[1]);
    if (Number.isFinite(n) && n >= 0) {
      return {
        reply: `🧮 **Cálculo Exato:** √${fmtNumBr(n)} = **${fmtNumBr(Math.sqrt(n), 4)}**`,
        engine: 'Papaléguas Raciocínio Simbólico (PPL)',
        category: 'math_sqrt'
      };
    }
  }
  const mPow = q.match(/(\d+(?:[.,]\d+)?)\s*(?:elevado\s+a|a\s+potencia\s+de|\^)\s*(\d+(?:[.,]\d+)?)/);
  if (mPow && !/[a-z]\^/.test(q)) {
    const a = parseLocaleNum(mPow[1]);
    const b = parseLocaleNum(mPow[2]);
    if (Number.isFinite(a) && Number.isFinite(b) && Math.abs(b) <= 100) {
      const res = Math.pow(a, b);
      if (Number.isFinite(res)) {
        return {
          reply: `🧮 **Cálculo Exato:** ${fmtNumBr(a)}^${fmtNumBr(b)} = **${fmtNumBr(res, 4)}**`,
          engine: 'Papaléguas Raciocínio Simbólico (PPL)',
          category: 'math_pow'
        };
      }
    }
  }

  // 4. Conversão de temperatura (°C <-> °F <-> K)
  const mTemp = q.match(/(-?\d+(?:[.,]\d+)?)\s*(?:graus?\s*)?(celsius|°c|\bc\b|fahrenheit|°f|\bf\b|kelvin|\bk\b)\s*(?:para|em|to|in|=)\s*(?:graus?\s*)?(celsius|°c|\bc\b|fahrenheit|°f|\bf\b|kelvin|\bk\b)/);
  if (mTemp) {
    const val = parseLocaleNum(mTemp[1]);
    const fromU = mTemp[2].replace('°', '')[0];
    const toU = mTemp[3].replace('°', '')[0];
    if (Number.isFinite(val) && fromU !== toU) {
      let c = val;
      if (fromU === 'f') c = (val - 32) * 5 / 9;
      else if (fromU === 'k') c = val - 273.15;
      let out = c;
      let unitOut = '°C';
      if (toU === 'f') { out = c * 9 / 5 + 32; unitOut = '°F'; }
      else if (toU === 'k') { out = c + 273.15; unitOut = 'K'; }
      const unitIn = fromU === 'c' ? '°C' : (fromU === 'f' ? '°F' : 'K');
      return {
        reply: `🌡️ **Conversão Exata:** **${fmtNumBr(val, 2)} ${unitIn}** = **${fmtNumBr(out, 2)} ${unitOut}**`,
        engine: 'Papaléguas Conversor Exato (PPL)',
        category: 'unit_temp'
      };
    }
  }

  // 5. Conversão de distância, peso e dados digitais
  const unitRules = [
    { re: /(\d+(?:[.,]\d+)?)\s*(?:km|quilometros?)\s*(?:para|em|sao|equivale|to|in)?\s*(?:milhas?|miles?)|quantas?\s+milhas?\s+(?:sao|tem|equivale(?:m)?\s+a)\s*(\d+(?:[.,]\d+)?)\s*(?:km|quilometros?)/i, fn: (v) => `${fmtNumBr(v)} km = **${fmtNumBr(v * 0.621371, 3)} milhas**` },
    { re: /(\d+(?:[.,]\d+)?)\s*(?:milhas?|miles?)\s*(?:para|em|to|in)\s*(?:km|quilometros?)|quantos?\s+(?:km|quilometros?)\s+(?:sao|tem)\s*(\d+(?:[.,]\d+)?)\s*(?:milhas?|miles?)/i, fn: (v) => `${fmtNumBr(v)} milhas = **${fmtNumBr(v * 1.60934, 3)} km**` },
    { re: /(\d+(?:[.,]\d+)?)\s*(?:kg|quilos?|quilogramas?)\s*(?:para|em|to|in)\s*(?:libras?|lbs?)|quantas?\s+libras?\s+(?:sao|tem)\s*(\d+(?:[.,]\d+)?)\s*(?:kg|quilos?)/i, fn: (v) => `${fmtNumBr(v)} kg = **${fmtNumBr(v * 2.20462, 3)} libras (lb)**` },
    { re: /(\d+(?:[.,]\d+)?)\s*(?:libras?|lbs?)\s*(?:para|em|to|in)\s*(?:kg|quilos?|quilogramas?)/i, fn: (v) => `${fmtNumBr(v)} lb = **${fmtNumBr(v * 0.453592, 3)} kg**` },
    { re: /(\d+(?:[.,]\d+)?)\s*(?:polegadas?|inches?)\s*(?:para|em|to|in)\s*(?:cm|centimetros?)/i, fn: (v) => `${fmtNumBr(v)} polegadas = **${fmtNumBr(v * 2.54, 2)} cm**` },
    { re: /(\d+(?:[.,]\d+)?)\s*(?:gb|gigabytes?)\s*(?:para|em|to|in)\s*(?:mb|megabytes?)/i, fn: (v) => `${fmtNumBr(v)} GB = **${fmtNumBr(v * 1024, 0)} MB** (binário) ou **${fmtNumBr(v * 1000, 0)} MB** (decimal)` },
    { re: /(\d+(?:[.,]\d+)?)\s*(?:tb|terabytes?)\s*(?:para|em|to|in)\s*(?:gb|gigabytes?)/i, fn: (v) => `${fmtNumBr(v)} TB = **${fmtNumBr(v * 1024, 0)} GB** (binário) ou **${fmtNumBr(v * 1000, 0)} GB** (decimal)` }
  ];
  for (const rule of unitRules) {
    const mU = q.match(rule.re);
    if (mU) {
      const v = parseLocaleNum(mU[1] || mU[2]);
      if (Number.isFinite(v)) {
        return {
          reply: `📏 **Conversão Exata:** ${rule.fn(v)}`,
          engine: 'Papaléguas Conversor Exato (PPL)',
          category: 'unit_conv'
        };
      }
    }
  }

  // 6. Calendário exato: dia da semana para data dd/mm/aaaa
  const mDateDow = q.match(/(?:que\s+dia\s+da\s+semana|qual\s+dia\s+da\s+semana|dia\s+da\s+semana\s+(?:cai|e|sera|foi)|what\s+day\s+of\s+the\s+week)[\s\w]{0,20}?(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (mDateDow) {
    const dd = parseInt(mDateDow[1], 10);
    const mm = parseInt(mDateDow[2], 10);
    const yyyy = parseInt(mDateDow[3], 10);
    if (dd >= 1 && dd <= 31 && mm >= 1 && mm <= 12 && yyyy >= 1900 && yyyy <= 2200) {
      const dt = new Date(Date.UTC(yyyy, mm - 1, dd, 12, 0, 0));
      const daysPt = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
      const daysEn = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
      const dStr = `${String(dd).padStart(2, '0')}/${String(mm).padStart(2, '0')}/${yyyy}`;
      return {
        reply: lang === 'en'
          ? `📅 **Exact Calendar:** **${dStr}** falls on a **${daysEn[dt.getUTCDay()]}**.`
          : `📅 **Calendário Exato:** A data **${dStr}** cai em uma **${daysPt[dt.getUTCDay()]}**.`,
        engine: 'Papaléguas Calendário Exato (PPL)',
        category: 'calendar_dow'
      };
    }
  }

  // 7. Contagem regressiva até data dd/mm/aaaa ou Natal / Ano Novo
  const mCountdown = q.match(/quantos?\s+dias?\s+(?:faltam|falta)\s+(?:para|ate)\s+(?:o\s+)?(natal|ano\s+novo|(\d{1,2})[\/\-](\d{1,2})(?:[\/\-](\d{4}))?)/);
  if (mCountdown) {
    const now = new Date();
    const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    let targetUtc = null;
    let label = '';
    if (mCountdown[1] === 'natal') {
      let y = now.getFullYear();
      targetUtc = Date.UTC(y, 11, 25);
      if (targetUtc < todayUtc) targetUtc = Date.UTC(y + 1, 11, 25);
      label = `Natal (${new Date(targetUtc).getUTCFullYear()})`;
    } else if (/ano\s+novo/.test(mCountdown[1])) {
      targetUtc = Date.UTC(now.getFullYear() + 1, 0, 1);
      label = `Ano Novo (${now.getFullYear() + 1})`;
    } else if (mCountdown[2] && mCountdown[3]) {
      const dd = parseInt(mCountdown[2], 10);
      const mm = parseInt(mCountdown[3], 10);
      let yyyy = mCountdown[4] ? parseInt(mCountdown[4], 10) : now.getFullYear();
      targetUtc = Date.UTC(yyyy, mm - 1, dd);
      if (!mCountdown[4] && targetUtc < todayUtc) {
        yyyy += 1;
        targetUtc = Date.UTC(yyyy, mm - 1, dd);
      }
      label = `${String(dd).padStart(2, '0')}/${String(mm).padStart(2, '0')}/${yyyy}`;
    }
    if (targetUtc !== null) {
      const diffDays = Math.round((targetUtc - todayUtc) / 86400000);
      return {
        reply: diffDays >= 0
          ? `📅 **Calendário Exato:** Faltam **${diffDays} dia${diffDays === 1 ? '' : 's'}** para **${label}**.`
          : `📅 **Calendário Exato:** **${label}** já passou há **${Math.abs(diffDays)} dias**.`,
        engine: 'Papaléguas Calendário Exato (PPL)',
        category: 'calendar_countdown'
      };
    }
  }

  // 8. Cálculo de idade exata por ano de nascimento
  const mAge = q.match(/(?:quem\s+nasceu|nasci|nascido)\s+em\s+(19\d{2}|20\d{2})[\s\w]{0,25}?(?:quantos\s+anos|idade)(?:[\s\w]{0,12}?em\s+(19\d{2}|20\d{2}))?/);
  if (mAge) {
    const birthYear = parseInt(mAge[1], 10);
    const refYear = mAge[2] ? parseInt(mAge[2], 10) : new Date().getFullYear();
    if (refYear >= birthYear && birthYear >= 1900) {
      const age = refYear - birthYear;
      return {
        reply: `📅 **Cálculo Exato:** Quem nasceu em **${birthYear}** completa **${age} anos** em **${refYear}** (${age - 1} anos antes do aniversário e **${age} anos** após o aniversário).`,
        engine: 'Papaléguas Calendário Exato (PPL)',
        category: 'calendar_age'
      };
    }
  }

  // 9. Média aritmética, soma, mínimo e máximo de uma lista de números
  const mAvg = q.match(/(?:media|average)\s+(?:aritmetica\s+)?(?:de|entre|of)\s+([\d.,\s;eand]+)/i);
  if (mAvg) {
    const nums = (mAvg[1].match(/\d+(?:[.,]\d+)?/g) || []).map(parseLocaleNum).filter(Number.isFinite);
    if (nums.length >= 2 && nums.length <= 50) {
      const sum = nums.reduce((a, b) => a + b, 0);
      const mean = sum / nums.length;
      const min = Math.min(...nums);
      const max = Math.max(...nums);
      return {
        reply: lang === 'en'
          ? `🧮 **Exact Statistics (${nums.length} values):**\n• **Average:** **${fmtNumBr(mean, 4).replace(',', '.')}**\n• **Sum:** ${fmtNumBr(sum, 4).replace(',', '.')} • **Min:** ${fmtNumBr(min, 4).replace(',', '.')} • **Max:** ${fmtNumBr(max, 4).replace(',', '.')}`
          : `🧮 **Cálculo Estatístico Exato (${nums.length} valores):**\n• **Média:** **${fmtNumBr(mean, 4)}**\n• **Soma:** ${fmtNumBr(sum, 4)} • **Mínimo:** ${fmtNumBr(min, 4)} • **Máximo:** ${fmtNumBr(max, 4)}`,
        engine: 'Papaléguas Raciocínio Simbólico (PPL)',
        category: 'math_average'
      };
    }
  }

  // 10. Regra de três simples (ex.: "se 4 custam 60, quanto custam 7?")
  const mRule3 = q.match(/(?:regra\s+de\s+tres[:\s]*)?se\s+(\d+(?:[.,]\d+)?)\s+[\w\s]{0,18}?(?:custam?|valem?|equivale(?:m)?\s+a|sao|fazem?|levam?|rendem?|pesa(?:m)?)\s*(?:r\$\s*)?(\d+(?:[.,]\d+)?)[\w\s,]{0,24}?(?:quanto|quantos|qual)[\w\s]{0,18}?(\d+(?:[.,]\d+)?)/);
  if (mRule3) {
    const a = parseLocaleNum(mRule3[1]);
    const b = parseLocaleNum(mRule3[2]);
    const c = parseLocaleNum(mRule3[3]);
    if (Number.isFinite(a) && Number.isFinite(b) && Number.isFinite(c) && a !== 0) {
      const x = (b * c) / a;
      return {
        reply: `🧮 **Regra de Três Exata:**\nSe **${fmtNumBr(a)}** → **${fmtNumBr(b)}**, então **${fmtNumBr(c)}** → **${fmtNumBr(x, 4)}** *(cálculo: ${fmtNumBr(b)} × ${fmtNumBr(c)} ÷ ${fmtNumBr(a)})*.`,
        engine: 'Papaléguas Raciocínio Simbólico (PPL)',
        category: 'math_rule3'
      };
    }
  }

  // 11. Cálculo de IMC (Índice de Massa Corporal)
  const mImc = q.match(/\b(?:imc|bmi)\b/);
  if (mImc) {
    const mWeight = q.match(/(?:peso\s*(?:de)?\s*)?(\d+(?:[.,]\d+)?)\s*(?:kg|quilos?)/);
    const mHeight = q.match(/(?:altura\s*(?:de)?\s*)?(\d(?:[.,]\d{1,2}))\s*(?:m|metros?)?\b|(\d{3})\s*cm/);
    if (mWeight && mHeight) {
      const kg = parseLocaleNum(mWeight[1]);
      const h = mHeight[2] ? Number(mHeight[2]) / 100 : parseLocaleNum(mHeight[1]);
      if (Number.isFinite(kg) && Number.isFinite(h) && kg > 10 && kg < 400 && h > 0.5 && h < 2.6) {
        const imc = kg / (h * h);
        const cls = imc < 18.5 ? 'Abaixo do peso' : (imc < 25 ? 'Peso normal' : (imc < 30 ? 'Sobrepeso' : 'Obesidade'));
        return {
          reply: `⚖️ **IMC Exato:** **${fmtNumBr(imc, 2)}** (${cls}) — calculado para **${fmtNumBr(kg, 1)} kg** e **${fmtNumBr(h, 2)} m**.`,
          engine: 'Papaléguas Raciocínio Simbólico (PPL)',
          category: 'math_imc'
        };
      }
    }
  }

  // 12. Juros compostos / simples (ex.: "juros compostos de 1000 a 2% ao mes por 12 meses")
  const mJuros = q.match(/juros\s+(compostos?|simples)\s+(?:de\s+)?(?:r\$\s*)?(\d+(?:[.,]\d+)?)[\w\s]{0,16}?(\d+(?:[.,]\d+)?)\s*%[\w\s]{0,18}?(?:por|durante|em)\s+(\d+)\s*(mes|meses|ano|anos)/);
  if (mJuros) {
    const isComp = mJuros[1].startsWith('compost');
    const principal = parseLocaleNum(mJuros[2]);
    const ratePct = parseLocaleNum(mJuros[3]);
    const periods = parseInt(mJuros[4], 10);
    const unitBase = /^an/.test(mJuros[5]) ? 'ano' : 'mês';
    const unit = periods_plural(parseInt(mJuros[4], 10), unitBase);
    if (Number.isFinite(principal) && Number.isFinite(ratePct) && periods > 0 && periods <= 600) {
      const r = ratePct / 100;
      const total = isComp ? principal * Math.pow(1 + r, periods) : principal * (1 + r * periods);
      const interest = total - principal;
      const fmtM = (v) => `R$ ${v.toFixed(2).replace('.', ',')}`;
      return {
        reply: `💰 **Juros ${isComp ? 'Compostos' : 'Simples'} (Cálculo Exato):**\n• **Capital inicial:** ${fmtM(principal)} a **${fmtNumBr(ratePct)}%** por **${periods} ${unit}**\n• **Juros acumulados:** **${fmtM(interest)}**\n• **Montante final:** **${fmtM(total)}**`,
        engine: 'Papaléguas Raciocínio Simbólico (PPL)',
        category: 'math_interest'
      };
    }
  }

  // 13. Porcentagem em inglês (ex.: "what is 15% of 840?")
  const mEnPct = q.match(/(?:what\s+is\s+)?(\d+(?:[.,]\d+)?)\s*%\s+of\s+(\d+(?:[.,]\d+)?)/);
  if (mEnPct) {
    const pct = parseLocaleNum(mEnPct[1]);
    const base = parseLocaleNum(mEnPct[2]);
    if (Number.isFinite(pct) && Number.isFinite(base)) {
      const res = (base * pct) / 100;
      return {
        reply: `🧮 **Exact Math:** **${pct}% of ${base} = ${Number(res.toFixed(4))}**`,
        engine: 'Papaléguas Symbolic Math (PPL)',
        category: 'math_percent_en'
      };
    }
  }

  // 13b. Porcentagem em português (ex.: "Quanto é 35% de 480?", "12,5% de R$ 1.200")
  if (!/%.*%/.test(q) && !/[+\-*/^]/.test(q) && !/\b(?:desconto|abatimento|off|acrescimo|aumento|juros|compostos?|simples)\b/.test(q)) {
    const mPtPct = q.match(/(\d+(?:[.,]\d+)?)\s*%\s+(?:de|sobre)\s+(?:r\$\s*)?(\d+(?:[.,]\d+)*)(?!\s*(?:%|x\b|vezes|parcelas|mes|ano|kg|km|ml|g\b|l\b))/);
    if (mPtPct) {
      const pct = parseLocaleNum(mPtPct[1]);
      const base = parseLocaleNum(mPtPct[2]);
      if (Number.isFinite(pct) && Number.isFinite(base)) {
        const res = (base * pct) / 100;
        const isMoney = /\b(?:reais|real)\b|r\$/i.test(raw);
        const fmtMoney = (v) => `R$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        const resStr = isMoney ? fmtMoney(res) : fmtNumBr(res, 4);
        const baseStr = isMoney ? fmtMoney(base) : fmtNumBr(base, 4);
        return {
          reply: `🧮 **Cálculo Exato:** **${fmtNumBr(pct, 4)}%** de **${baseStr}** = **${resStr}**`,
          engine: 'Papaléguas Raciocínio Simbólico (PPL)',
          category: 'math_percent_pt'
        };
      }
    }
  }

  // 13c. Divisão igualitária de conta/valor (ex.: "Se uma conta de R$ 342 for dividida igualmente entre 6 pessoas, quanto cada uma paga?")
  if (!/\b(?:%|desconto|juros|parcela)\b/.test(q)) {
    const mSplit1 = q.match(/(?:conta|valor|total|quantia|despesa|r\$)?\s*(?:de\s+)?(?:r\$\s*)?(\d+(?:[.,]\d+)*)\s*(?:reais)?[\w\s]{0,24}?(?:dividid[oa]s?|repartid[oa]s?|partilhad[oa]s?|rachad[oa]s?)\s*(?:igualmente\s+)?(?:entre|por|para|em)\s+(\d+(?:[.,]\d+)*)\s*(?:pessoas?|amigos?|participantes?|partes?|irmaos?|integrantes?)?/);
    const mSplit2 = q.match(/(?:dividir|divida|repartir|reparta|rachar|rache)\s+(?:igualmente\s+)?(?:uma?\s+conta\s+de\s+)?(?:r\$\s*)?(\d+(?:[.,]\d+)*)\s*(?:reais\s+)?(?:igualmente\s+)?(?:entre|por|para|em)\s+(\d+(?:[.,]\d+)*)\s*(?:pessoas?|amigos?|participantes?|partes?|irmaos?|integrantes?)?/);
    const mSplit = mSplit1 || mSplit2;
    if (mSplit) {
      const total = parseLocaleNum(mSplit[1]);
      const parts = parseLocaleNum(mSplit[2]);
      if (Number.isFinite(total) && Number.isFinite(parts) && total > 0 && parts > 0) {
        const each = total / parts;
        const isMoney = /\b(?:reais|real|conta|paga|pagar|despesa|rachar)\b|r\$/i.test(raw);
        const fmtMoney = (v) => `R$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        const totalStr = isMoney ? fmtMoney(total) : fmtNumBr(total, 4);
        const eachStr = isMoney ? fmtMoney(each) : fmtNumBr(each, 4);
        const unitLbl = /\b(?:pessoas?|amigos?|participantes?|irmaos?|integrantes?)\b/.test(q) ? 'por pessoa' : 'por parte';
        return {
          reply: `🧮 **Divisão Exata:** **${totalStr}** ÷ **${fmtNumBr(parts, 2)}** = **${eachStr}** ${unitLbl}.`,
          engine: 'Papaléguas Raciocínio Simbólico (PPL)',
          category: 'math_split_equal'
        };
      }
    }
  }

  // 10) Equação de 1º grau exata (ex.: "2x + 10 = 34", "3x - 5 = 16", "x + 7 = 20")
  const mLin = raw.match(/(?:^|[^\w])(-?\d*(?:[.,]\d+)?)\s*x\s*([+-])\s*(\d+(?:[.,]\d+)?)\s*=\s*(-?\d+(?:[.,]\d+)?)/i);
  if (mLin) {
    const aStr = mLin[1].trim();
    const a = (aStr === '' || aStr === '+') ? 1 : (aStr === '-' ? -1 : parseLocaleNum(aStr));
    const sign = mLin[2] === '-' ? -1 : 1;
    const b = sign * parseLocaleNum(mLin[3]);
    const c = parseLocaleNum(mLin[4]);
    if (Number.isFinite(a) && a !== 0 && Number.isFinite(b) && Number.isFinite(c)) {
      const x = (c - b) / a;
      const xFmt = Number.isInteger(x) ? String(x) : Number(x.toFixed(4)).toLocaleString('pt-BR');
      return {
        reply: `🧮 **Equação de 1º Grau (Exata):**\n• \`${a === 1 ? '' : a}x ${b >= 0 ? '+' : '-'} ${Math.abs(b)} = ${c}\`\n• **x = ${xFmt}** *(cálculo: (${c} ${b >= 0 ? '-' : '+'} ${Math.abs(b)}) ÷ ${a})*`,
        engine: 'Papaléguas Raciocínio Simbólico (PPL)',
        category: 'math_linear_eq'
      };
    }
  }

  // 11) Financiamento / Parcelas com Juros (Tabela Price): "R$ 5000 em 12x a 2% ao mês"
  const mPrice = raw.match(/(?:parcela|financiamento|financiar|empr[eé]stimo|quanto\s+fica).*?(?:r\$\s*)?(\d+(?:[.,]\d+)?)\s*(?:reais)?.*?(?:em\s+)?(\d{1,3})\s*(?:x|vezes|parcelas|meses).*?(\d+(?:[.,]\d+)?)\s*%/i);
  if (mPrice) {
    const pv = parseLocaleNum(mPrice[1]);
    const n = parseInt(mPrice[2], 10);
    const ratePct = parseLocaleNum(mPrice[3]);
    if (Number.isFinite(pv) && pv > 0 && n >= 1 && n <= 480 && Number.isFinite(ratePct) && ratePct >= 0) {
      const i = ratePct / 100;
      const pmt = i === 0 ? (pv / n) : (pv * (i * Math.pow(1 + i, n)) / (Math.pow(1 + i, n) - 1));
      const total = pmt * n;
      const juros = total - pv;
      const fmt = (v) => v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      return {
        reply: `💰 **Cálculo de Parcelas (Tabela Price Exata):**\n• **Valor:** R$ ${fmt(pv)} em **${n}x** a **${ratePct}% a.m.**\n• **Parcela fixa:** **R$ ${fmt(pmt)}/mês**\n• **Total pago:** R$ ${fmt(total)} *(juros totais: R$ ${fmt(juros)})*`,
        engine: 'Papaléguas Raciocínio Simbólico (PPL)',
        category: 'math_price_loan'
      };
    }
  }

  // 12) Melhor Custo-Benefício (ex.: "500ml por R$ 7 ou 1L por R$ 12", "500g por 10 ou 1kg por 18")
  const mComp = raw.match(/(\d+(?:[.,]\d+)?)\s*(ml|l|g|kg)\s*(?:por|a|custa|de)?\s*(?:r\$\s*)?(\d+(?:[.,]\d+)?)\s*(?:ou|vs\.?|versus|contra|e)\s*(\d+(?:[.,]\d+)?)\s*(ml|l|g|kg)\s*(?:por|a|custa|de)?\s*(?:r\$\s*)?(\d+(?:[.,]\d+)?)/i);
  if (mComp) {
    const toBase = (qty, unit) => {
      const u = unit.toLowerCase();
      if (u === 'l' || u === 'kg') return { val: qty * 1000, kind: u === 'l' ? 'vol' : 'mass', baseUnit: u === 'l' ? 'L' : 'kg' };
      return { val: qty, kind: u === 'ml' ? 'vol' : 'mass', baseUnit: u === 'ml' ? 'L' : 'kg' };
    };
    const a = toBase(parseLocaleNum(mComp[1]), mComp[2]);
    const pA = parseLocaleNum(mComp[3]);
    const b = toBase(parseLocaleNum(mComp[4]), mComp[5]);
    const pB = parseLocaleNum(mComp[6]);
    if (a.kind === b.kind && a.val > 0 && b.val > 0 && pA > 0 && pB > 0) {
      const unitA = (pA / a.val) * 1000;
      const unitB = (pB / b.val) * 1000;
      const fmt = (v) => v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const best = Math.abs(unitA - unitB) < 0.005
        ? 'As duas opções têm o **mesmo custo por ' + a.baseUnit + '**.'
        : (unitA < unitB
          ? `A **1ª opção (${mComp[1]}${mComp[2]} por R$ ${fmt(pA)})** compensa mais (**${Math.round(((unitB - unitA) / unitB) * 100)}% mais barata**)!`
          : `A **2ª opção (${mComp[4]}${mComp[5]} por R$ ${fmt(pB)})** compensa mais (**${Math.round(((unitA - unitB) / unitA) * 100)}% mais barata**)!`);
      return {
        reply: `🛒 **Comparação Exata de Custo-Benefício:**\n• Opção 1: **R$ ${fmt(unitA)}/${a.baseUnit}**\n• Opção 2: **R$ ${fmt(unitB)}/${b.baseUnit}**\n• ✅ ${best}`,
        engine: 'Papaléguas Raciocínio Simbólico (PPL)',
        category: 'math_unit_price'
      };
    }
  }

  // 13) Cálculo Exato de IMC (ex.: "IMC 78kg 1,75m", "peso 78 altura 1.75")
  if (/\bimc\b|\bpeso\b.*\baltura\b|\baltura\b.*\bpeso\b/i.test(raw)) {
    const mW = raw.match(/(\d{2,3}(?:[.,]\d+)?)\s*(?:kg|quilos?)/i) || raw.match(/peso\s*(?:de\s*)?(\d{2,3}(?:[.,]\d+)?)/i);
    const mH = raw.match(/(1[.,]\d{2}|2[.,]\d{2})\s*m?\b/i) || raw.match(/altura\s*(?:de\s*)?(\d{3})\s*cm/i);
    if (mW && mH) {
      const w = parseLocaleNum(mW[1]);
      let h = parseLocaleNum(mH[1]);
      if (h > 3) h = h / 100;
      if (w >= 20 && w <= 300 && h >= 1.0 && h <= 2.5) {
        const imc = w / (h * h);
        const cls = imc < 18.5 ? 'Abaixo do peso' : (imc < 25 ? 'Peso normal' : (imc < 30 ? 'Sobrepeso' : 'Obesidade'));
        return {
          reply: `⚖️ **Cálculo Exato de IMC:**\n• Peso: **${w} kg** • Altura: **${h.toFixed(2).replace('.', ',')} m**\n• **IMC = ${imc.toFixed(1).replace('.', ',')}** — Classificação OMS: **${cls}**`,
          engine: 'Papaléguas Raciocínio Simbólico (PPL)',
          category: 'math_imc'
        };
      }
    }
  }

  // 14) Fuso Horário Mundial Exato (ex.: "que horas são em Tóquio agora?")
  if (/(?:que\s+horas\s+s[aã]o|hor[aá]rio\s+(?:atual|agora)\s+em|hora\s+em|what\s+time\s+is\s+it\s+in)/i.test(raw)) {
    const ZONES = [
      { re: /t[oó]quio|tokyo|jap[aã]o/i, label: 'Tóquio (Japão)', tz: 'Asia/Tokyo' },
      { re: /londres|london|reino\s+unido/i, label: 'Londres (Reino Unido)', tz: 'Europe/London' },
      { re: /nova\s+(?:york|iorque)|new\s+york/i, label: 'Nova York (EUA)', tz: 'America/New_York' },
      { re: /los\s+angeles|calif[oó]rnia/i, label: 'Los Angeles (EUA)', tz: 'America/Los_Angeles' },
      { re: /lisboa|portugal/i, label: 'Lisboa (Portugal)', tz: 'Europe/Lisbon' },
      { re: /paris|fran[cç]a/i, label: 'Paris (França)', tz: 'Europe/Paris' },
      { re: /madri|madrid|espanha/i, label: 'Madri (Espanha)', tz: 'Europe/Madrid' },
      { re: /roma|it[aá]lia/i, label: 'Roma (Itália)', tz: 'Europe/Rome' },
      { re: /berlim|alemanha/i, label: 'Berlim (Alemanha)', tz: 'Europe/Berlin' },
      { re: /sydney|austr[aá]lia/i, label: 'Sydney (Austrália)', tz: 'Australia/Sydney' },
      { re: /dubai|emirados/i, label: 'Dubai (EAU)', tz: 'Asia/Dubai' },
      { re: /bras[ií]lia|s[aã]o\s+paulo|rio\s+de\s+janeiro|brasil/i, label: 'Brasília (Brasil)', tz: 'America/Sao_Paulo' }
    ];
    const hit = ZONES.find((z) => z.re.test(raw));
    if (hit) {
      try {
        const now = new Date();
        const timeStr = new Intl.DateTimeFormat('pt-BR', { timeZone: hit.tz, hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(now);
        const dateStr = new Intl.DateTimeFormat('pt-BR', { timeZone: hit.tz, weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' }).format(now);
        return {
          reply: `🕒 **Horário Exato em ${hit.label}:** **${timeStr}** (${dateStr}).`,
          engine: 'Papaléguas Relógio Mundial (PPL)',
          category: 'world_clock'
        };
      } catch (e) {}
    }
  }

  // 15) Regra de três simples direta (ex.: "se 5 metros custam 40 reais, quanto custam 12 metros?" ou "regra de 3: 4 para 20, 9 para x")
  {
    const r3a = raw.match(/\bse\s+([\d.,]+)\s+([^\d,.;?!]{1,24}?)\s+(?:custam?|valem?|produzem?|fazem?|levam?|rendem?|equivalem?\s+a|d[aã]o|gastam?|consomem?)\s+(?:r\$\s*)?([\d.,]+)\s*([^,.;?!]{0,20})[,;\s]+(?:quanto\s+(?:custam?|valem?|produzem?|fazem?|levam?|rendem?|d[aã]o|gastam?|consomem?)|quant[oa]s?\s+[^?\d]{0,20}?(?:em|para|com)?)\s*([\d.,]+)/i);
    const r3b = !r3a ? raw.match(/\bregra\s+de\s+(?:3|tr[eê]s)\b[^\d]*([\d.,]+)\s+(?:est[aá]\s+para|para|->|=|:)\s*([\d.,]+)[^\d]+([\d.,]+)/i) : null;
    if (r3a) {
      const a = parseLocaleNum(r3a[1]);
      const b = parseLocaleNum(r3a[3]);
      const c = parseLocaleNum(r3a[5]);
      const unitB = String(r3a[4] || '').trim();
      if (Number.isFinite(a) && a !== 0 && Number.isFinite(b) && Number.isFinite(c)) {
        const x = (b * c) / a;
        const suffix = unitB ? ` ${unitB}` : '';
        return {
          reply: `📐 **Regra de Três Exata:** (${fmtNumBr(b)} × ${fmtNumBr(c)}) ÷ ${fmtNumBr(a)} = **${fmtNumBr(x, 4)}${suffix}**.`,
          engine: 'Papaléguas Raciocínio Simbólico (PPL)',
          category: 'math_rule_of_three'
        };
      }
    } else if (r3b) {
      const a = parseLocaleNum(r3b[1]);
      const b = parseLocaleNum(r3b[2]);
      const c = parseLocaleNum(r3b[3]);
      if (Number.isFinite(a) && a !== 0 && Number.isFinite(b) && Number.isFinite(c)) {
        const x = (b * c) / a;
        return {
          reply: `📐 **Regra de Três Exata:** (${fmtNumBr(b)} × ${fmtNumBr(c)}) ÷ ${fmtNumBr(a)} = **${fmtNumBr(x, 4)}**.`,
          engine: 'Papaléguas Raciocínio Simbólico (PPL)',
          category: 'math_rule_of_three'
        };
      }
    }
  }

  // 16) Juros compostos, juros simples e parcelamento (Price / sem juros)
  {
    const jcM = raw.match(/\bjuros\s+(compostos?|simples)\b[^\d]*(?:r\$\s*)?([\d.,]+)[^\d]+([\d.,]+)\s*%[^\d]+(\d+)\s*(m[eê]s(?:es)?|anos?)/i);
    if (jcM) {
      const isComp = jcM[1].toLowerCase().startsWith('compost');
      const cap = parseLocaleNum(jcM[2]);
      const ratePct = parseLocaleNum(jcM[3]);
      const n = Number(jcM[4]);
      const unit = jcM[5].toLowerCase().startsWith('ano') ? 'anos' : 'meses';
      if (Number.isFinite(cap) && cap > 0 && Number.isFinite(ratePct) && ratePct >= 0 && Number.isFinite(n) && n > 0 && n <= 600) {
        const r = ratePct / 100;
        const total = isComp ? cap * Math.pow(1 + r, n) : cap * (1 + r * n);
        const juros = total - cap;
        return {
          reply: `💰 **Juros ${isComp ? 'Compostos' : 'Simples'} (Exato):** Capital R$ ${fmtNumBr(cap, 2)} a ${fmtNumBr(ratePct, 2)}% por ${n} ${unit} → Montante **R$ ${fmtNumBr(total, 2)}** (juros de **R$ ${fmtNumBr(juros, 2)}**).`,
          engine: 'Papaléguas Raciocínio Simbólico (PPL)',
          category: 'math_interest'
        };
      }
    }
    const parcM = raw.match(/\b(?:parcelar|financiar|empr[eé]stimo\s+de)\s+(?:r\$\s*)?([\d.,]+)\s+(?:reais\s+)?em\s+(\d+)\s*(?:x|vezes|parcelas?)(?:\s+(?:com\s+)?([\d.,]+)\s*%\s*(?:ao\s+m[eê]s|a\.?m\.?))?/i);
    if (parcM) {
      const principal = parseLocaleNum(parcM[1]);
      const n = Number(parcM[2]);
      const ratePct = parcM[3] ? parseLocaleNum(parcM[3]) : 0;
      if (Number.isFinite(principal) && principal > 0 && Number.isFinite(n) && n >= 1 && n <= 480 && Number.isFinite(ratePct) && ratePct >= 0) {
        const r = ratePct / 100;
        const pmt = r === 0 ? (principal / n) : (principal * (r * Math.pow(1 + r, n)) / (Math.pow(1 + r, n) - 1));
        const total = pmt * n;
        const extra = r === 0 ? 'sem juros' : `a ${fmtNumBr(ratePct, 2)}% a.m. (total R$ ${fmtNumBr(total, 2)}, juros R$ ${fmtNumBr(total - principal, 2)})`;
        return {
          reply: `💳 **Parcelamento Exato:** R$ ${fmtNumBr(principal, 2)} em **${n}x de R$ ${fmtNumBr(pmt, 2)}** ${extra}.`,
          engine: 'Papaléguas Raciocínio Simbólico (PPL)',
          category: 'math_installments'
        };
      }
    }
  }

  // 17) Diferença entre datas e dias úteis (dd/mm/aaaa)
  {
    const parseBrDate = (dStr) => {
      const m = String(dStr || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
      if (!m) return null;
      const d = new Date(Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1])));
      if (d.getUTCFullYear() !== Number(m[3]) || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[1])) return null;
      return d;
    };
    const betweenM = raw.match(/\bquantos\s+dias\s+(?:([uú]teis)\s+)?(?:h[aá]\s+)?entre\s+(\d{1,2}\/\d{1,2}\/\d{4})\s+e\s+(\d{1,2}\/\d{1,2}\/\d{4})/i);
    if (betweenM) {
      const onlyBiz = Boolean(betweenM[1]);
      const d1 = parseBrDate(betweenM[2]);
      const d2 = parseBrDate(betweenM[3]);
      if (d1 && d2) {
        const start = d1 <= d2 ? d1 : d2;
        const end = d1 <= d2 ? d2 : d1;
        const diffDays = Math.round((end.getTime() - start.getTime()) / 86400000);
        if (onlyBiz && diffDays <= 4000) {
          let biz = 0;
          for (let cur = new Date(start.getTime()); cur <= end; cur.setUTCDate(cur.getUTCDate() + 1)) {
            const dow = cur.getUTCDay();
            if (dow !== 0 && dow !== 6) biz++;
          }
          return {
            reply: `📅 **Dias Úteis Exatos:** entre ${betweenM[2]} e ${betweenM[3]} há **${biz} dias úteis** (seg–sex, desconsiderando feriados; total de ${diffDays} dias corridos).`,
            engine: 'Papaléguas Raciocínio Simbólico (PPL)',
            category: 'date_business_days'
          };
        }
        return {
          reply: `📅 **Diferença Exata entre Datas:** entre ${betweenM[2]} e ${betweenM[3]} há **${diffDays} dias** (${fmtNumBr(diffDays / 7, 1)} semanas).`,
          engine: 'Papaléguas Raciocínio Simbólico (PPL)',
          category: 'date_diff'
        };
      }
    }
    const untilM = raw.match(/\bquantos\s+dias\s+(?:faltam\s+para|at[eé])\s+(\d{1,2}\/\d{1,2}\/\d{4})/i);
    if (untilM) {
      const target = parseBrDate(untilM[1]);
      if (target) {
        const now = new Date();
        const todayUtc = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
        const diff = Math.round((target.getTime() - todayUtc.getTime()) / 86400000);
        const msg = diff > 0
          ? `Faltam **${diff} dias** para ${untilM[1]}.`
          : (diff === 0 ? `${untilM[1]} é **hoje**!` : `${untilM[1]} foi há **${Math.abs(diff)} dias**.`);
        return {
          reply: `📅 **Calendário Exato:** ${msg}`,
          engine: 'Papaléguas Raciocínio Simbólico (PPL)',
          category: 'date_countdown'
        };
      }
    }
  }

  // 18) Conversão de dados digitais (B, KB, MB, GB, TB) e velocidade (km/h <-> m/s <-> mph)
  {
    const dataM = raw.match(/(?:converta|convert[ae]|quantos?|quanto\s+[eé])?[^\d]*([\d.,]+)\s*(bytes?|kb|mb|gb|tb)\s+(?:em|para|to|=)\s*(bytes?|kb|mb|gb|tb)\b/i)
      || raw.match(/\bquantos?\s+(bytes?|kb|mb|gb|tb)\s+(?:tem|cabem\s+em|h[aá]\s+em|existem\s+em)\s+([\d.,]+)\s*(bytes?|kb|mb|gb|tb)\b/i);
    if (dataM) {
      const isQuantos = /^quantos?/i.test(dataM[0]) && /^(?:bytes?|kb|mb|gb|tb)$/i.test(dataM[1]);
      const val = parseLocaleNum(isQuantos ? dataM[2] : dataM[1]);
      const fromU = String(isQuantos ? dataM[3] : dataM[2]).toLowerCase().replace(/^bytes?$/, 'b');
      const toU = String(isQuantos ? dataM[1] : dataM[3]).toLowerCase().replace(/^bytes?$/, 'b');
      const powMap = { b: 0, kb: 1, mb: 2, gb: 3, tb: 4 };
      if (Number.isFinite(val) && powMap[fromU] !== undefined && powMap[toU] !== undefined && fromU !== toU) {
        const binRes = val * Math.pow(1024, powMap[fromU] - powMap[toU]);
        const decRes = val * Math.pow(1000, powMap[fromU] - powMap[toU]);
        return {
          reply: `💾 **Conversão de Dados Exata:** ${fmtNumBr(val, 4)} ${fromU.toUpperCase()} = **${fmtNumBr(binRes, 4)} ${toU.toUpperCase()}** (padrão binário 1024) ou **${fmtNumBr(decRes, 4)} ${toU.toUpperCase()}** (decimal 1000).`,
          engine: 'Papaléguas Raciocínio Simbólico (PPL)',
          category: 'unit_data'
        };
      }
    }
    const spdM = raw.match(/([\d.,]+)\s*(km\/h|m\/s|mph)\s+(?:em|para|to|=)\s*(km\/h|m\/s|mph)\b/i);
    if (spdM) {
      const v = parseLocaleNum(spdM[1]);
      const fU = spdM[2].toLowerCase();
      const tU = spdM[3].toLowerCase();
      if (Number.isFinite(v) && fU !== tU) {
        const toMs = fU === 'km/h' ? v / 3.6 : (fU === 'mph' ? v * 0.44704 : v);
        const out = tU === 'km/h' ? toMs * 3.6 : (tU === 'mph' ? toMs / 0.44704 : toMs);
        return {
          reply: `⚡ **Conversão de Velocidade Exata:** ${fmtNumBr(v, 2)} ${fU} = **${fmtNumBr(out, 2)} ${tU}**.`,
          engine: 'Papaléguas Raciocínio Simbólico (PPL)',
          category: 'unit_speed'
        };
      }
    }
  }

  // 19) Conversão de bases numéricas (decimal, binário, hexadecimal, octal)
  {
    const baseToM = raw.match(/\b(?:converta|convert[ae]|quanto\s+[eé])\s+(0x[0-9a-f]+|0b[01]+|[0-9a-f]+)\s+(?:de\s+(bin[aá]rio|hexadecimal|hex|octal|decimal)\s+)?(?:em|para|to)\s+(bin[aá]rio|hexadecimal|hex|octal|decimal)\b/i);
    if (baseToM) {
      const rawVal = baseToM[1].trim();
      const fromLabel = String(baseToM[2] || '').toLowerCase();
      const toLabel = String(baseToM[3] || '').toLowerCase();
      const parseBase = (lbl) => lbl.startsWith('bin') ? 2 : (lbl.startsWith('hex') ? 16 : (lbl.startsWith('oct') ? 8 : 10));
      let fromBase = fromLabel ? parseBase(fromLabel) : 10;
      let cleanDigits = rawVal;
      if (/^0x/i.test(rawVal)) { fromBase = 16; cleanDigits = rawVal.slice(2); }
      else if (/^0b/i.test(rawVal)) { fromBase = 2; cleanDigits = rawVal.slice(2); }
      const toBase = parseBase(toLabel);
      const validRe = fromBase === 2 ? /^[01]+$/ : (fromBase === 8 ? /^[0-7]+$/ : (fromBase === 16 ? /^[0-9a-f]+$/i : /^\d+$/));
      if (validRe.test(cleanDigits) && fromBase !== toBase) {
        const num = parseInt(cleanDigits, fromBase);
        if (Number.isSafeInteger(num)) {
          const out = toBase === 16 ? '0x' + num.toString(16).toUpperCase() : num.toString(toBase);
          return {
            reply: `🔢 **Conversão de Base Exata:** \`${rawVal}\` (base ${fromBase}) = **\`${out}\`** (base ${toBase}).`,
            engine: 'Papaléguas Raciocínio Simbólico (PPL)',
            category: 'math_base_conversion'
          };
        }
      }
    }
  }

  // 20) Estatística rápida (média, mediana, soma, mínimo/máximo)
  {
    const statM = raw.match(/\b(m[eé]dia|mediana|soma|m[aá]ximo|m[ií]nimo)\s+(?:de|dos\s+n[uú]meros|entre)?\s*[:\-]?\s*([\d.,\s;e]+)[?!.]*$/i);
    if (statM) {
      const op = statM[1].toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const nums = (statM[2].match(/\d+(?:[.,]\d+)?/g) || []).map((x) => parseLocaleNum(x)).filter(Number.isFinite);
      if (nums.length >= 2 && nums.length <= 50) {
        const sum = nums.reduce((a, b) => a + b, 0);
        const sorted = nums.slice().sort((a, b) => a - b);
        const mid = Math.floor(sorted.length / 2);
        const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
        const avg = sum / nums.length;
        const val = op === 'media' ? avg : (op === 'mediana' ? median : (op === 'soma' ? sum : (op === 'maximo' ? sorted[sorted.length - 1] : sorted[0])));
        const label = op === 'media' ? 'Média' : (op === 'mediana' ? 'Mediana' : (op === 'soma' ? 'Soma' : (op === 'maximo' ? 'Máximo' : 'Mínimo')));
        return {
          reply: `📊 **Estatística Exata (${nums.length} valores):** **${label} = ${fmtNumBr(val, 4)}** (soma: ${fmtNumBr(sum, 4)}, mín: ${fmtNumBr(sorted[0], 4)}, máx: ${fmtNumBr(sorted[sorted.length - 1], 4)}).`,
          engine: 'Papaléguas Raciocínio Simbólico (PPL)',
          category: 'math_stats'
        };
      }
    }
  }

  // 21) Expressões aritméticas simples (ex.: "Qual é 2+2?", "quanto é 15 * 8?", "(100 - 25) / 5", "25 mais 17")
  const looksLikeMathQuery = raw.length <= 120 && !/\b(?:cep|cpf|cnpj|telefone|vers[aã]o|porta|ip|http|www|cap[ií]tulo|artigo|lei|ano|data|hora)\b/i.test(raw);
  if (looksLikeMathQuery) {
    let expr = raw
      .replace(/^(?:(?:ol[aá]|oi|ei|me\s+diga|me\s+diz|diga|por\s+favor)[,:\s]+)*/i, '')
      .replace(/^(?:qual\s+(?:[eé]|seria)\s+(?:o\s+resultado\s+de\s+)?|quanto\s+(?:[eé]|d[aá]|vale|fica)\s+|calcule\s+|calcula\s+|resolva\s+|resolve\s+|what\s+is\s+|calculate\s+)/i, '')
      .replace(/[?!.=\s]+$/g, '')
      .replace(/\bmais\b/gi, '+')
      .replace(/\bmenos\b/gi, '-')
      .replace(/\b(?:vezes|multiplicado\s+por)\b/gi, '*')
      .replace(/\bdividido\s+por\b/gi, '/')
      .replace(/[×·]/g, '*')
      .replace(/÷/g, '/')
      .replace(/(\d)\s*[xX]\s*(\d)/g, '$1*$2')
      .replace(/(\d),(\d)/g, '$1.$2')
      .trim();

    if (/^[\d\s()+\-*/.]+$/.test(expr) && /[+\-*/]/.test(expr) && /\d/.test(expr)) {
      const tokens = expr.match(/\d+(?:\.\d+)?|[()+\-*/]/g);
      if (tokens && tokens.length >= 3 && tokens.length <= 40) {
        let pos = 0;
        const parseExpr = () => {
          let left = parseTerm();
          while (pos < tokens.length && (tokens[pos] === '+' || tokens[pos] === '-')) {
            const op = tokens[pos++];
            const right = parseTerm();
            left = op === '+' ? left + right : left - right;
          }
          return left;
        };
        const parseTerm = () => {
          let left = parseFactor();
          while (pos < tokens.length && (tokens[pos] === '*' || tokens[pos] === '/')) {
            const op = tokens[pos++];
            const right = parseFactor();
            if (op === '/' && right === 0) return NaN;
            left = op === '*' ? left * right : left / right;
          }
          return left;
        };
        const parseFactor = () => {
          if (tokens[pos] === '+') { pos++; return parseFactor(); }
          if (tokens[pos] === '-') { pos++; return -parseFactor(); }
          if (tokens[pos] === '(') {
            pos++;
            const v = parseExpr();
            if (tokens[pos] !== ')') return NaN;
            pos++;
            return v;
          }
          const num = Number(tokens[pos++]);
          return Number.isFinite(num) ? num : NaN;
        };
        const val = parseExpr();
        if (pos === tokens.length && Number.isFinite(val)) {
          const prettyExpr = expr.replace(/\*/g, '×').replace(/\//g, '÷');
          const resStr = lang === 'en'
            ? (Number.isInteger(val) ? String(val) : String(Number(val.toFixed(6))))
            : fmtNumBr(val, 6);
          return {
            reply: lang === 'en'
              ? `🧮 **Exact Math:** ${prettyExpr} = **${resStr}**`
              : `🧮 **Cálculo Exato:** ${prettyExpr} = **${resStr}**`,
            engine: 'Papaléguas Raciocínio Simbólico (PPL)',
            category: 'math_arithmetic'
          };
        }
      }
    }
  }

  return null;
}

function getUserCorrections(limit = 20) {
  const cap = Math.max(1, Math.min(200, Number(limit) || 20));
  return (Array.isArray(store.entries) ? store.entries : [])
    .filter((e) => e && e.source !== 'seed' && (e.learnedFact || e.hint))
    .slice(-cap)
    .reverse();
}

function getRecentCurated(limit = 15) {
  const cap = Math.max(1, Math.min(200, Number(limit) || 15));
  return (Array.isArray(store.curatedForLora) ? store.curatedForLora : [])
    .slice(-cap)
    .reverse();
}

function flushStoreNow() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${REASONING_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
    fs.renameSync(tmp, REASONING_FILE);
    if (externalStorage && typeof externalStorage.mirrorFileToExternal === 'function') {
      externalStorage.mirrorFileToExternal(REASONING_FILE, 'memory');
    }
    return true;
  } catch (e) {
    swallowed(e, 'pplReasoning:flushStoreNow');
    return false;
  }
}

module.exports = {
  isForeignOrNoisyText,
  getReasoningGuidance,
  selectCleanContext,
  verifyAndPolishAnswer,
  closeTruncatedReply,
  hasBalancedCodeFences,
  detectUserTeaching,
  learnCorrection,
  extractSessionMemory,
  solveSymbolicQuery,
  getUserCorrections,
  getRecentCurated,
  flushStoreNow,
  getStats
};
