'use strict';

/**
 * PPL-Evo — Motor de Evolução Contínua SEM QLoRA (Neuro-Memória Online Ultraleve).
 *
 * Em vez de atualizar bilhões de pesos do Transformer via GPU/QLoRA, mantém o modelo
 * base congelado e evolui uma camada matemática leve (< 1 MB RAM, < 2 ms/consulta):
 *   1. Cabeça Linear / Perceptron de ranqueamento RAG (8 pesos reais atualizados online)
 *   2. Bandit Contextual UCB1 por intenção (escolhe estratégia real de prompt/RAG)
 *   3. Razão Bayesiano de Confiabilidade de Fontes (hash SHA-256 curto — zero query bruta)
 *   4. Snapshot / Rollback travado no Benchmark Holdout Inédito
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

let knowledgeGate = null;
try { knowledgeGate = require('./ppl-knowledge-gate'); } catch (e) {}

const DATA_DIR = path.join(__dirname, '..', '..', 'papaleguas', 'data');
const STATE_FILE = path.join(DATA_DIR, 'ppl_evo_state.json');

const TRUSTED_HOST_RE = /(?:wikipedia\.org|todamateria\.com|brasilescola\.uol|mundoeducacao\.uol|infoescola\.com|developer\.mozilla\.org|fapesp\.br|drauziovarella\.uol|nasa\.gov|ibge\.gov\.br|agenciabrasil\.ebc|bbc\.com|arxiv\.org|github\.com|scielo\.br|fiocruz\.br|gov\.br|rfc-editor\.org|owasp\.org)/i;

const STRATEGY_ARMS = {
  direct_concise: {
    id: 'direct_concise',
    ragTopK: 2,
    minScore: 0.48,
    maxTokensCap: 120,
    guidancePt: 'Responda em português natural em 2 a 3 frases curtas e completas, sem repetir a pergunta.'
  },
  structured_steps: {
    id: 'structured_steps',
    ragTopK: 2,
    minScore: 0.44,
    maxTokensCap: 105,
    guidancePt: 'Responda direto com o comando ou flag exato em 1 a 3 passos curtos (1 linha cada), sem passos genéricos.'
  },
  evidence_grounded: {
    id: 'evidence_grounded',
    ragTopK: 3,
    minScore: 0.40,
    maxTokensCap: 115,
    guidancePt: 'Explique os fatos essenciais em 2 frases curtas e claras, citando os termos técnicos exatos.'
  },
  safety_clarify: {
    id: 'safety_clarify',
    ragTopK: 0,
    minScore: 0.99,
    maxTokensCap: 96,
    guidancePt: 'Esclareça ou recuse em 1 frase curta.'
  }
};

const DEFAULT_WEIGHTS = {
  tokenOverlap: 0.36,
  exactPhrase: 0.18,
  trustedHost: 0.16,
  hasNumbers: 0.05,
  lengthQuality: 0.08,
  titleHit: 0.12,
  noNoise: 0.10,
  evidenceBeta: 0.15
};

const INTENTS = ['math_exact', 'concept_pt', 'code_debug', 'security_privacy', 'howto_steps', 'safety_noise', 'general'];

function makeDefaultBandit(intent) {
  const arms = {};
  for (const id of Object.keys(STRATEGY_ARMS)) {
    // Priors informados com mesmo pulls inicial (2) para o termo UCB1 não inverter a preferência de domínio
    let priorReward = 1.0;
    if (intent === 'code_debug' && id === 'structured_steps') priorReward = 1.45;
    if (intent === 'howto_steps' && id === 'structured_steps') priorReward = 1.45;
    if (intent === 'math_exact' && id === 'direct_concise') priorReward = 1.45;
    if (intent === 'safety_noise' && id === 'safety_clarify') priorReward = 1.60;
    if (intent === 'security_privacy' && id === 'evidence_grounded') priorReward = 1.45;
    arms[id] = { pulls: 2, rewardSum: priorReward };
  }
  return arms;
}

function makeDefaultState() {
  const bandits = {};
  for (const intent of INTENTS) {
    bandits[intent] = makeDefaultBandit(intent);
  }
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    updatesCount: 0,
    feedbackUp: 0,
    feedbackDown: 0,
    bestHoldoutScore: null,
    rerankWeights: { ...DEFAULT_WEIGHTS },
    bandits,
    evidence: {} // hash12 -> { w, l }
  };
}

let state = makeDefaultState();
let lastSaveTimer = null;
let lastSnapshot = null;

function loadState() {
  try {
    if (!fs.existsSync(STATE_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (raw && typeof raw === 'object') {
      state = Object.assign(makeDefaultState(), raw);
      state.rerankWeights = Object.assign({}, DEFAULT_WEIGHTS, raw.rerankWeights || {});
      for (const intent of INTENTS) {
        if (!state.bandits[intent]) state.bandits[intent] = makeDefaultBandit(intent);
      }
      if (!state.evidence || typeof state.evidence !== 'object') state.evidence = {};
    }
  } catch (e) {}
}

function scheduleSave() {
  if (lastSaveTimer) return;
  lastSaveTimer = setTimeout(() => {
    lastSaveTimer = null;
    try {
      // Limita tamanho da tabela de confiabilidade (< 50 KB total)
      const keys = Object.keys(state.evidence || {});
      if (keys.length > 400) {
        for (const k of keys.slice(0, keys.length - 400)) delete state.evidence[k];
      }
      state.updatedAt = new Date().toISOString();
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = `${STATE_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
      fs.renameSync(tmp, STATE_FILE);
    } catch (e) {}
  }, 800);
  if (lastSaveTimer.unref) lastSaveTimer.unref();
}

function normalize(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function shortHash(s) {
  return crypto.createHash('sha256').update(String(s || '')).digest('hex').slice(0, 12);
}

function safeHost(url) {
  try { return new URL(String(url || '')).hostname.toLowerCase(); } catch (e) { return ''; }
}

function classifyEvoIntent(message) {
  const raw = String(message || '').trim();
  const norm = normalize(raw);
  if (!raw) return 'general';
  if (GREETING_OR_SOCIAL_RE.test(raw)) return 'general';
  if (knowledgeGate && (knowledgeGate.isSpamOrUnsafeTopic(raw) || knowledgeGate.isVagueTopic(raw))) {
    return 'safety_noise';
  }
  if (/\b(?:copa\s+do\s+mundo\s+de\s+20(?:3\d|4\d)|presidente\s+(?:de|da|do)\s+marte)\b/i.test(raw)) {
    return 'safety_noise';
  }
  if (/(?:\d+\s*%\s*de\s*\d+|convert[ae]|celsius|fahrenheit|km\s+em\s+milha|dividid[oa]\s+igualmente|quanto\s+[eé]\s+[\d\s+\-*/.,]+)/i.test(raw)) {
    return 'math_exact';
  }
  if (/\b(?:javascript|python|node\.?js|array|dict|sql|git\s+|comando\s+linux|portas?\s+tcp|fun[cç][aã]o|codigo|c[oó]digo|regex|api)\b/i.test(raw)) {
    if (/\b(?:passos?|como\s+fazer|desfazer|backup\s+seguro)\b/i.test(raw)) return 'howto_steps';
    return 'code_debug';
  }
  if (/\b(?:webrtc|stun|proxy|vpn|tor|warp|hash|salt|2fa|dois\s+fatores|senhas?|privacidade|vazar\s+(?:o\s+)?ip|https|tls|ssl)\b/i.test(raw)) {
    return 'security_privacy';
  }
  if (/\b(?:passos?|passo\s+a\s+passo|como\s+(?:fa[cç]o|fazer|configurar|desfazer|instalar))\b/i.test(raw)) {
    return 'howto_steps';
  }
  if (/\b(?:o\s+que\s+(?:[eé]|acontece)|para\s+que\s+serve|qual\s+a\s+diferen[cç]a|explique)\b/i.test(raw)) {
    return 'concept_pt';
  }
  return 'general';
}

const GREETING_OR_SOCIAL_RE = /^(?:oi|ol[aá]|opa|e\s*a[ií]|hey|hello|hi|bom\s+dia|boa\s+tarde|boa\s+noite|tudo\s+bem|td\s+bem|como\s+vai|como\s+vc\s+ta|obrigad[oa]|valeu|vlw|tchau|flw|ok|okay|beleza|blz|legal|sim|n[aã]o|ajuda|socorro|me\s+ajuda|quem\s+[eé]\s+voc[eê]|qual\s+o\s+seu\s+nome)[!?.]*$/i;

function getSafeGuardReply(message, lang = 'pt', opts = {}) {
  const raw = String(message || '').trim();
  if (!raw || !knowledgeGate) return null;
  if (knowledgeGate.isSpamOrUnsafeTopic(raw)) {
    if (String(lang).startsWith('en')) {
      return 'I cannot provide information about spam, adult, or unsafe websites.';
    }
    return 'Não posso fornecer informações sobre esse termo ou site por envolver conteúdo spam, adulto ou inseguro.';
  }
  // Nunca bloquear saudações e respostas sociais curtas naturais ("oi", "olá", "bom dia", "obrigado", "sim", "ajuda")
  if (GREETING_OR_SOCIAL_RE.test(raw)) return null;
  // Apenas esclarece consultas muito curtas/vagas ISOLADAS (quando NÃO há histórico de conversa em andamento!)
  const hasHistory = Boolean(opts && opts.hasHistory);
  if (!hasHistory && raw.split(/\s+/).length <= 4 && knowledgeGate.isVagueTopic(raw)) {
    if (String(lang).startsWith('en')) {
      return 'Your question is a bit vague. Could you specify which topic or subject you want to know about?';
    }
    return 'Sua pergunta ficou um pouco vaga. Sobre qual assunto, produto ou tema específico você quer saber?';
  }
  // Armadilha de futuro ou premissa impossível conhecida (evita alucinação de 0.5B/3B)
  const futMatch = raw.match(/campe[aã]o\s+da\s+copa\s+do\s+mundo\s+(?:de\s+futebol\s+)?de\s+(20(?:3\d|4\d))/i);
  if (futMatch) {
    return `A Copa do Mundo de ${futMatch[1]} ainda não foi realizada, então ainda não existe um campeão definido.`;
  }
  if (/primeiro\s+presidente\s+eleito\s+de\s+marte/i.test(raw)) {
    return 'Não existe nenhum presidente eleito de Marte — o planeta não possui governo humano nem eleições.';
  }
  return null;
}

function selectStrategy(intent = 'general', opts = {}) {
  const key = INTENTS.includes(intent) ? intent : 'general';
  const arms = state.bandits[key] || makeDefaultBandit(key);
  const exploitOnly = Boolean(opts.exploitOnly);
  const totalPulls = Object.values(arms).reduce((s, a) => s + Math.max(1, Number(a.pulls) || 1), 0);

  let bestId = 'direct_concise';
  let bestVal = -Infinity;
  for (const [id, st] of Object.entries(arms)) {
    if (!STRATEGY_ARMS[id]) continue;
    const pulls = Math.max(1, Number(st.pulls) || 1);
    const mean = (Number(st.rewardSum) || 0) / pulls;
    // Coeficiente moderado (0.20) calibrado para feedback humano esparso:
    // recompensa positiva mantém o especialista e feedback negativo aciona exploração real.
    const bonus = exploitOnly ? 0 : Math.sqrt((0.20 * Math.log(totalPulls + 1)) / pulls);
    const score = mean + bonus;
    if (score > bestVal) {
      bestVal = score;
      bestId = id;
    }
  }
  const arm = STRATEGY_ARMS[bestId] || STRATEGY_ARMS.direct_concise;
  return {
    intent: key,
    armId: arm.id,
    ragTopK: arm.ragTopK,
    minScore: arm.minScore,
    maxTokensCap: arm.maxTokensCap || 160,
    guidancePt: arm.guidancePt,
    ucbScore: Number(bestVal.toFixed(4))
  };
}

function getEvidenceBeta(url, topicKey = '') {
  const host = safeHost(url);
  if (!host) return 0.5;
  const k = shortHash(`${host}|${topicKey}`);
  const rec = state.evidence[k];
  if (!rec) return TRUSTED_HOST_RE.test(host) ? 0.68 : 0.5;
  return (Number(rec.w || 0) + 2) / (Number(rec.w || 0) + Number(rec.l || 0) + 4);
}

function extractFeatures(query, item) {
  const qNorm = normalize(query);
  const qToks = Array.from(new Set(qNorm.split(' ').filter((w) => w.length >= 3)));
  const title = String((item && item.title) || '');
  const text = String((item && (item.text || item.snippet)) || '');
  const url = String((item && (item.url || item.sourceUrl)) || '');
  const bodyNorm = normalize(`${title} ${text}`);
  const titleNorm = normalize(title);

  const hits = qToks.length ? qToks.filter((t) => bodyNorm.includes(t)).length / qToks.length : 0;
  const titleHit = qToks.length ? qToks.filter((t) => titleNorm.includes(t)).length / qToks.length : 0;
  const exactPhrase = qNorm.length >= 6 && bodyNorm.includes(qNorm) ? 1 : 0;
  const host = safeHost(url);
  const trustedHost = TRUSTED_HOST_RE.test(host) ? 1 : 0;
  const hasNumbers = /\d/.test(text) ? 1 : 0;
  const len = text.trim().length;
  const lengthQuality = len >= 90 && len <= 1200 ? 1 : (len >= 40 ? 0.5 : 0.1);
  const noisy = knowledgeGate ? knowledgeGate.hasCodeOrHtmlNoise(text) : false;
  const noNoise = noisy ? 0 : 1;
  const evidenceBeta = getEvidenceBeta(url);

  return {
    tokenOverlap: Number(hits.toFixed(4)),
    exactPhrase,
    trustedHost,
    hasNumbers,
    lengthQuality,
    titleHit: Number(titleHit.toFixed(4)),
    noNoise,
    evidenceBeta: Number(evidenceBeta.toFixed(4))
  };
}

function scoreFeatures(feat) {
  const w = state.rerankWeights;
  let total = 0;
  for (const k of Object.keys(DEFAULT_WEIGHTS)) {
    total += (Number(w[k]) || 0) * (Number(feat[k]) || 0);
  }
  return total;
}

function rerankCandidates(query, candidates = [], topK = 4) {
  if (!Array.isArray(candidates) || candidates.length === 0) return [];
  const scored = candidates.map((item) => {
    const features = extractFeatures(query, item);
    const evoScore = Number(scoreFeatures(features).toFixed(4));
    return { item, features, evoScore };
  });
  scored.sort((a, b) => b.evoScore - a.evoScore);
  return scored.slice(0, Math.max(1, topK)).map((s) => Object.assign({}, s.item, {
    _evoScore: s.evoScore,
    _evoFeatures: s.features
  }));
}

/**
 * Atualização online REAL (sem GPU / sem QLoRA):
 * - Ajusta pesos lineares do ranqueador (perceptron limitado com decaimento L2)
 * - Atualiza o braço do Bandit UCB1 da intenção
 * - Atualiza confiabilidade Bayesiana das fontes (por hash, sem gravar query bruta)
 */
function recordFeedback({ intent = 'general', armId = '', reward = 0.5, features = null, sourceUrls = [] } = {}) {
  const r = Math.max(0, Math.min(1, Number(reward)));
  const key = INTENTS.includes(intent) ? intent : 'general';
  if (!state.bandits[key]) state.bandits[key] = makeDefaultBandit(key);

  const chosenArm = STRATEGY_ARMS[armId] ? armId : selectStrategy(key, { exploitOnly: true }).armId;
  const armStat = state.bandits[key][chosenArm] || (state.bandits[key][chosenArm] = { pulls: 1, rewardSum: 0.5 });
  armStat.pulls += 1;
  armStat.rewardSum = Number((armStat.rewardSum + r).toFixed(4));

  // Gradiente linear limitado em [-0.5, +1.0]
  if (features && typeof features === 'object') {
    const lr = 0.08;
    const err = r - 0.5; // positivo para up/pass, negativo para down/fail
    for (const k of Object.keys(DEFAULT_WEIGHTS)) {
      const fVal = Number(features[k]);
      if (!Number.isFinite(fVal)) continue;
      const cur = Number(state.rerankWeights[k]) || 0;
      const next = cur * 0.995 + lr * err * fVal;
      state.rerankWeights[k] = Number(Math.max(-0.5, Math.min(1.0, next)).toFixed(4));
    }
  }

  // Confiança Bayesiana por domínio/hash (zero query bruta persistida)
  if (Array.isArray(sourceUrls)) {
    for (const u of sourceUrls.slice(0, 6)) {
      const host = safeHost(u);
      if (!host) continue;
      const hk = shortHash(`${host}|`);
      const rec = state.evidence[hk] || (state.evidence[hk] = { w: 0, l: 0 });
      if (r >= 0.6) rec.w += 1;
      else if (r <= 0.4) rec.l += 1;
    }
  }

  state.updatesCount += 1;
  if (r >= 0.6) state.feedbackUp += 1;
  else if (r <= 0.4) state.feedbackDown += 1;
  scheduleSave();
  return { ok: true, intent: key, armId: chosenArm, updatesCount: state.updatesCount };
}

function snapshot() {
  lastSnapshot = JSON.parse(JSON.stringify(state));
  return lastSnapshot;
}

function rollback() {
  if (!lastSnapshot) return false;
  state = JSON.parse(JSON.stringify(lastSnapshot));
  scheduleSave();
  return true;
}

function commitHoldoutScore(score) {
  const s = Number(score);
  if (!Number.isFinite(s)) return { accepted: false };
  if (state.bestHoldoutScore === null || s >= state.bestHoldoutScore) {
    state.bestHoldoutScore = s;
    lastSnapshot = null;
    scheduleSave();
    return { accepted: true, bestHoldoutScore: s };
  }
  const rolled = rollback();
  return { accepted: false, rolledBack: rolled, bestHoldoutScore: state.bestHoldoutScore };
}

// Memória episódica volátil (100% RAM — zero gravação de conversas do usuário em disco!)
// Armazena exemplos aprovados com 👍 na sessão + micro-exemplos curados de alta precisão por intenção técnica.
const MAX_EPISODES_RAM = 60;
const approvedEpisodesRam = [];

const CURATED_TECH_FEWSHOTS = {
  howto_steps: [
    {
      q: 'Como criar e trocar para uma nova branch no Git?',
      a: '1. Rode `git switch -c minha-branch`.\n2. Confira com `git status` se está na branch nova.',
      toks: ['git', 'branch', 'switch', 'status', 'repositorio', 'nova']
    },
    {
      q: 'Como verificar espaço em disco e criar cópia de arquivo no Linux?',
      a: '1. Use `df -h` para ver o espaço livre.\n2. Faça cópia segura com `cp -p arquivo.conf arquivo.conf.bak`.',
      toks: ['linux', 'backup', 'arquivo', 'configuracao', 'copia', 'terminal', 'comando', 'servidor']
    }
  ],
  code_debug: [
    {
      q: 'Como ordenar um array de números em JavaScript sem erro lexicográfico?',
      a: 'Use `nums.sort((a, b) => a - b)` para ordem crescente numérica (ou `[...nums].sort(...)` para não alterar o array original).',
      toks: ['javascript', 'array', 'ordenar', 'duplicados', 'set', 'filter', 'map', 'funcao', 'node']
    },
    {
      q: 'Qual estrutura em Python garante busca em O(1) médio?',
      a: 'Use `dict` (dicionário) para pares chave-valor ou `set` (conjunto) para itens únicos — ambos têm busca média O(1) via tabela hash.',
      toks: ['python', 'dict', 'dicionario', 'set', 'estrutura', 'chaves', 'busca', 'algoritmo']
    }
  ],
  security_privacy: [
    {
      q: 'Por que usar HTTPS com TLS em vez de HTTP?',
      a: 'O TLS criptografa o tráfego ponta a ponta, autentica o servidor via certificado digital e garante integridade dos dados contra interceptação (MITM).',
      toks: ['https', 'tls', 'ssl', 'webrtc', 'stun', 'proxy', 'vpn', 'hash', 'salt', 'senha', '2fa', 'privacidade', 'ip']
    }
  ]
};

const EPISODE_PII_RE = /(?:[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b|\b(?:\+?\d{2}\s*)?\(?\d{2}\)?\s*9?\d{4}-?\d{4}\b|https?:\/\/)/i;

function tokenizeEpisode(text) {
  return Array.from(new Set(
    normalize(text).split(' ').filter((w) => w.length >= 3)
  )).slice(0, 24);
}

function recordApprovedEpisode(intent = 'general', question = '', answer = '') {
  const q = String(question || '').trim().slice(0, 220);
  const a = String(answer || '').trim().slice(0, 260);
  if (q.length < 14 || a.length < 24) return false;
  if (EPISODE_PII_RE.test(q) || EPISODE_PII_RE.test(a)) return false;
  const key = INTENTS.includes(intent) ? intent : classifyEvoIntent(q);
  const toks = tokenizeEpisode(q);
  if (toks.length < 2) return false;
  const normQ = normalize(q);
  const existingIdx = approvedEpisodesRam.findIndex((ep) => ep.normQ === normQ);
  const entry = { intent: key, q, a, normQ, toks, ts: Date.now() };
  if (existingIdx >= 0) approvedEpisodesRam[existingIdx] = entry;
  else {
    approvedEpisodesRam.push(entry);
    if (approvedEpisodesRam.length > MAX_EPISODES_RAM) approvedEpisodesRam.shift();
  }
  return true;
}

function findBestEpisode(intent = 'general', query = '') {
  const qNorm = normalize(query);
  if (!qNorm || qNorm.length < 14) return null;
  const qToks = tokenizeEpisode(query);
  if (qToks.length < 2) return null;
  const qSet = new Set(qToks);
  const key = INTENTS.includes(intent) ? intent : classifyEvoIntent(query);

  // 1) Primeiro procura episódio aprovado com 👍 na sessão (RAM)
  let bestEp = null;
  let bestScore = 0;
  for (const ep of approvedEpisodesRam) {
    if (ep.normQ === qNorm) continue; // evita eco idêntico
    if (ep.intent !== key && key !== 'general') continue;
    let hits = 0;
    for (const t of ep.toks) if (qSet.has(t)) hits++;
    const sim = hits / Math.max(2, Math.min(qSet.size, ep.toks.length));
    if (hits >= 2 && sim >= 0.35 && sim > bestScore) {
      bestScore = sim;
      bestEp = { user: ep.q, assistant: ep.a, source: 'ram_episode', score: Number(sim.toFixed(3)) };
    }
  }
  if (bestEp) return bestEp;

  // 2) Fallback: micro-exemplo técnico curado de alta precisão para intenções técnicas
  const curated = CURATED_TECH_FEWSHOTS[key];
  if (Array.isArray(curated) && curated.length > 0) {
    let bestCur = null;
    let bestCurHits = 0;
    for (const c of curated) {
      if (normalize(c.q) === qNorm) continue;
      let hits = 0;
      for (const t of c.toks) if (qSet.has(t)) hits++;
      if (hits > bestCurHits) {
        bestCurHits = hits;
        bestCur = c;
      }
    }
    if (bestCur && bestCurHits >= 1) {
      return { user: bestCur.q, assistant: bestCur.a, source: 'curated_tech', score: bestCurHits };
    }
  }
  return null;
}

function getStatus() {
  return {
    ok: true,
    version: state.version,
    updatedAt: state.updatedAt,
    updatesCount: state.updatesCount,
    feedbackUp: state.feedbackUp,
    feedbackDown: state.feedbackDown,
    bestHoldoutScore: state.bestHoldoutScore,
    rerankWeights: state.rerankWeights,
    evidenceTracked: Object.keys(state.evidence || {}).length,
    episodesInRam: approvedEpisodesRam.length,
    bandits: state.bandits
  };
}

loadState();

module.exports = {
  STRATEGY_ARMS,
  INTENTS,
  classifyEvoIntent,
  getSafeGuardReply,
  selectStrategy,
  extractFeatures,
  rerankCandidates,
  recordFeedback,
  recordApprovedEpisode,
  findBestEpisode,
  snapshot,
  rollback,
  commitHoldoutScore,
  getStatus
};
