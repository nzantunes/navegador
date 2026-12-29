/**
 * Utilitários de limpeza de texto e relevância do buscador Papaléguas.
 */

let pplRuntime = null;
try { pplRuntime = require('../papaleguas-lang/runtime'); } catch (e) {}

function foldSearchText(text) {
  const s = String(text || '');
  if (!s) return '';
  const rankMod = pplRuntime ? pplRuntime.loadNativeModule('search_rank') : null;
  if (rankMod && typeof rankMod.fold_text === 'function') {
    return String(rankMod.fold_text(s));
  }
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function normalizeSearchTokens(text) {
  return foldSearchText(text)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !['de', 'da', 'do', 'das', 'dos', 'em', 'no', 'na', 'para', 'com', 'por', 'the', 'and', 'for', 'with'].includes(t));
}

/**
 * Remove restos de atributos HTML vazados (ex: `abc"> Título Real`) e entidades duplicadas.
 */
function sanitizeSearchText(raw, decodeEntitiesFn) {
  let text = String(raw || '');
  if (typeof decodeEntitiesFn === 'function') {
    text = decodeEntitiesFn(text);
    // Segunda passada para entidades duplamente codificadas (ex: &amp;amp;)
    if (/&[a-z0-9#]+;/i.test(text)) {
      text = decodeEntitiesFn(text);
    }
  }
  const rankMod = pplRuntime ? pplRuntime.loadNativeModule('search_rank') : null;
  if (rankMod && typeof rankMod.sanitize_text === 'function' && text.length <= 4000) {
    return String(rankMod.sanitize_text(text) || '').replace(/^[•·\s]+/, '');
  }
  // Fallback JS: remove fragmentos de atributos HTML vazados antes de `">`
  const attrLeakIdx = text.lastIndexOf('">');
  if (attrLeakIdx !== -1) {
    const after = text.slice(attrLeakIdx + 2).trim();
    if (after.length >= 3) {
      text = after;
    } else {
      text = text.slice(0, attrLeakIdx).trim();
    }
  }
  return text
    .replace(/<[^>]+>/g, ' ')
    .replace(/^[\s"'`<>|•·-]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Pontua a aderência de um resultado à consulta original do usuário.
 */
function scoreSearchRelevance(item, originalQuery) {
  if (!item || !originalQuery) return 0;
  const qNorm = foldSearchText(originalQuery).replace(/\s+/g, '');
  const tokens = normalizeSearchTokens(originalQuery);

  const titleNorm = foldSearchText(item.title || '');
  const urlNorm = foldSearchText(item.url || '');
  const snipNorm = foldSearchText(item.snippet || '');

  let exactUrl = false;
  let exactTitle = false;
  let exactSnip = false;
  if (qNorm.length >= 4) {
    exactUrl = urlNorm.replace(/[^a-z0-9]/g, '').includes(qNorm);
    exactTitle = titleNorm.replace(/[^a-z0-9]/g, '').includes(qNorm);
    exactSnip = snipNorm.replace(/[^a-z0-9]/g, '').includes(qNorm);
  }

  let titleHits = 0;
  let urlHits = 0;
  let snipHits = 0;
  for (const tok of tokens) {
    if (titleNorm.includes(tok)) titleHits += 1;
    if (urlNorm.includes(tok)) urlHits += 1;
    if (snipNorm.includes(tok)) snipHits += 1;
  }

  const rankMod = pplRuntime ? pplRuntime.loadNativeModule('search_rank') : null;
  if (rankMod && typeof rankMod.score_relevance_signals === 'function') {
    return Number(rankMod.score_relevance_signals(exactUrl, exactTitle, exactSnip, titleHits, urlHits, snipHits));
  }

  let score = 0;
  if (exactUrl) score += 10;
  if (exactTitle) score += 8;
  if (exactSnip) score += 4;
  score += (titleHits * 4) + (urlHits * 3) + (snipHits * 2);
  return score;
}

/**
 * Calcula ajuste anti-spam/anti-SEO-farm/anti-phishing com base em relatos reais de usuários:
 * penaliza homógrafos punycode (xn--), URLs excessivamente longas/fragmentadas e clickbait,
 * e recompensa URLs raiz/oficiais limpas.
 */
function computeAntiSpamPenalty(item) {
  if (!item || !item.url) return 0;
  let adjustment = 0;
  const rawUrl = String(item.url || '');
  const rawTitle = String(item.title || '');

  try {
    const parsed = new URL(rawUrl);
    const host = (parsed.hostname || '').toLowerCase();
    const path = parsed.pathname || '/';

    const dotCount = (host.match(/\./g) || []).length;
    const hyphenCount = (path.match(/-/g) || []).length;
    const segments = path.split('/').filter(Boolean);
    const isRoot = segments.length <= 1 && !parsed.search;
    const isPunyOrIp = host.includes('xn--') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host);

    const rankMod = pplRuntime ? pplRuntime.loadNativeModule('search_rank') : null;
    if (rankMod && typeof rankMod.score_url_signals === 'function') {
      adjustment += Number(rankMod.score_url_signals(rawUrl.length, dotCount, hyphenCount, isRoot, isPunyOrIp));
    } else {
      // 1. Homógrafos punycode (phishing) ou IP direto na URL
      if (isPunyOrIp) adjustment -= 20;
      // 2. Excesso de subdomínios (ex.: a.b.c.d.spam.com)
      if (dotCount >= 4) adjustment -= 8;
      // 3. URLs muito longas ou com slug recheado de palavras-chave (SEO farm)
      if (rawUrl.length > 140 || hyphenCount >= 8) adjustment -= 6;
      // 4. Recompensa página oficial/raiz limpa (ex.: https://site.com/ ou 1 nível)
      if (isRoot) adjustment += 4;
    }
  } catch (e) {
    adjustment -= 5;
  }

  // 5. Padrões típicos de clickbait / fazenda de conteúdo SEO
  if (/(?:voc[eê]\s+n[aã]o\s+vai\s+acreditar|clique\s+aqui\s+para\s+ver|top\s+\d+\s+melhores.*\b202[4-9]\b)/i.test(rawTitle)) {
    adjustment -= 7;
  }
  const rankModTitle = pplRuntime ? pplRuntime.loadNativeModule('search_rank') : null;
  if (rankModTitle && typeof rankModTitle.score_title_signals === 'function') {
    adjustment += Number(rankModTitle.score_title_signals(rawTitle));
  } else {
    const letters = rawTitle.replace(/[^a-zA-ZÀ-ÿ]/g, '');
    if (letters.length >= 12) {
      const upper = letters.replace(/[^A-ZÀ-Ý]/g, '').length;
      if (upper / letters.length > 0.75) adjustment -= 5;
    }
  }

  return adjustment;
}

function levenshteinDistance(a, b) {
  const s = String(a || '');
  const t = String(b || '');
  if (s === t) return 0;
  if (!s.length) return t.length;
  if (!t.length) return s.length;
  const rankMod = pplRuntime ? pplRuntime.loadNativeModule('search_rank') : null;
  if (rankMod && typeof rankMod.levenshtein_dist === 'function' && s.length <= 250 && t.length <= 250) {
    return Number(rankMod.levenshtein_dist(s, t));
  }
  const prev = new Array(t.length + 1);
  const curr = new Array(t.length + 1);
  for (let j = 0; j <= t.length; j++) prev[j] = j;
  for (let i = 1; i <= s.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= t.length; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= t.length; j++) prev[j] = curr[j];
  }
  return prev[t.length];
}

/**
 * Distância de Damerau-Levenshtein (transposição de letras adjacentes conta como 1),
 * ideal para erros reais de digitação em buscas web (ex.: "noticas" -> "noticias").
 */
function damerauLevenshteinDistance(a, b) {
  const s = String(a || '');
  const t = String(b || '');
  const m = s.length;
  const n = t.length;
  if (s === t) return 0;
  if (!m) return n;
  if (!n) return m;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      let best = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && s[i - 1] === t[j - 2] && s[i - 2] === t[j - 1]) {
        best = Math.min(best, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = best;
    }
  }
  return dp[m][n];
}

// Léxico compacto PT-BR + termos web/tech mais pesquisados (lookup local < 0.5 ms, zero API externa)
const PT_WEB_SPELL_WORDS = [
  'brasil', 'brasileiro', 'portugal', 'português', 'inglês', 'espanhol', 'tradução', 'tradutor', 'dicionário',
  'notícias', 'notícia', 'jornal', 'hoje', 'ontem', 'amanhã', 'agora', 'mundo', 'política', 'economia',
  'previsão', 'tempo', 'clima', 'chuva', 'temperatura', 'horário', 'calendário', 'feriado', 'feriados',
  'receita', 'receitas', 'bolo', 'chocolate', 'frango', 'arroz', 'feijão', 'macarrão', 'pizza', 'sobremesa', 'cozinha',
  'tecnologia', 'computador', 'notebook', 'celular', 'smartphone', 'telefone', 'internet', 'navegador', 'aplicativo',
  'programa', 'programação', 'código', 'algoritmo', 'sistema', 'servidor', 'segurança', 'privacidade', 'criptografia',
  'senha', 'senhas', 'backup', 'download', 'baixar', 'instalar', 'atualizar', 'atualização', 'configurar', 'configuração',
  'windows', 'linux', 'ubuntu', 'android', 'iphone', 'python', 'javascript', 'typescript', 'html', 'banco', 'dados',
  'pesquisa', 'pesquisar', 'buscar', 'busca', 'corretor', 'ortografia', 'ortográfico', 'gramática', 'texto', 'documento',
  'música', 'músicas', 'vídeo', 'vídeos', 'filme', 'filmes', 'série', 'séries', 'cinema', 'televisão', 'rádio', 'podcast',
  'esporte', 'esportes', 'futebol', 'campeonato', 'brasileirão', 'seleção', 'placar', 'classificação', 'tabela', 'jogo', 'jogos',
  'saúde', 'medicina', 'remédio', 'sintomas', 'doença', 'hospital', 'médico', 'vacina', 'exercício', 'academia', 'dieta',
  'educação', 'escola', 'faculdade', 'universidade', 'curso', 'cursos', 'estudar', 'prova', 'concurso', 'vestibular', 'enem',
  'trabalho', 'emprego', 'vagas', 'currículo', 'salário', 'empresa', 'empresas', 'negócio', 'vendas', 'mercado', 'preço',
  'dinheiro', 'dólar', 'euro', 'cotação', 'bitcoin', 'investimento', 'poupança', 'imposto', 'renda', 'finanças', 'crédito',
  'viagem', 'viagens', 'passagem', 'passagens', 'hotel', 'hotéis', 'turismo', 'praia', 'aeroporto', 'mapa', 'endereço', 'cep',
  'carro', 'carros', 'moto', 'motos', 'veículo', 'trânsito', 'gasolina', 'combustível', 'seguro', 'aluguel', 'casa', 'apartamento',
  'história', 'geografia', 'ciência', 'ciências', 'física', 'química', 'biologia', 'matemática', 'astronomia', 'planeta', 'universo',
  'inteligência', 'artificial', 'robótica', 'energia', 'elétrica', 'solar', 'natureza', 'animais', 'cachorro', 'gato', 'planta',
  'wikipédia', 'youtube', 'whatsapp', 'instagram', 'facebook', 'google', 'github', 'netflix', 'spotify', 'amazon', 'mercado', 'correios',
  'governo', 'prefeitura', 'receita', 'federal', 'detran', 'inss', 'fgts', 'caixa', 'pix', 'boleto', 'fatura', 'conta',
  'melhor', 'melhores', 'como', 'fazer', 'porque', 'quando', 'onde', 'qual', 'quais', 'quem', 'sobre', 'para', 'mais', 'menos',
  'gratuito', 'grátis', 'online', 'oficial', 'site', 'página', 'contato', 'suporte', 'ajuda', 'tutorial', 'guia', 'passo', 'passos',
  'problema', 'problemas', 'erro', 'erros', 'solução', 'corrigir', 'consertar', 'funciona', 'funcionar', 'diferença', 'significado',
  'desenho', 'foto', 'fotos', 'imagem', 'imagens', 'papel', 'parede', 'livro', 'livros', 'resumo', 'artigo', 'pdf', 'câmera',
  'são', 'paulo', 'rio', 'janeiro', 'belo', 'horizonte', 'brasília', 'salvador', 'fortaleza', 'curitiba', 'recife', 'manaus',
  'porto', 'alegre', 'goiânia', 'campinas', 'florianópolis', 'vitória', 'natal', 'maceió', 'belém', 'cuiabá'
];

const PT_WEB_LEXICON_MAP = new Map();
const PT_WEB_LEXICON_BY_LEN = new Map();
for (const word of PT_WEB_SPELL_WORDS) {
  const f = foldSearchText(word);
  if (!f || f.length < 4 || PT_WEB_LEXICON_MAP.has(f)) continue;
  PT_WEB_LEXICON_MAP.set(f, word);
  const bucket = PT_WEB_LEXICON_BY_LEN.get(f.length) || [];
  bucket.push([f, word]);
  PT_WEB_LEXICON_BY_LEN.set(f.length, bucket);
}

function isKnownLexiconWord(folded) {
  if (!folded) return false;
  if (PT_WEB_LEXICON_MAP.has(folded)) return true;
  // Reconhece flexões regulares de gênero/plural (ex.: brasileira/brasileiros, tecnologias, aplicativos)
  if (folded.endsWith('s') && PT_WEB_LEXICON_MAP.has(folded.slice(0, -1))) return true;
  if (folded.endsWith('es') && PT_WEB_LEXICON_MAP.has(folded.slice(0, -2))) return true;
  if (folded.endsWith('a') && PT_WEB_LEXICON_MAP.has(folded.slice(0, -1) + 'o')) return true;
  if (folded.endsWith('o') && PT_WEB_LEXICON_MAP.has(folded.slice(0, -1) + 'a')) return true;
  if (folded.endsWith('as') && PT_WEB_LEXICON_MAP.has(folded.slice(0, -2) + 'o')) return true;
  if (folded.endsWith('os') && PT_WEB_LEXICON_MAP.has(folded.slice(0, -2) + 'a')) return true;
  return false;
}

function isLikelyPortugueseInflection(a, b) {
  if (!a || !b || a === b) return false;
  if (a + 's' === b || b + 's' === a || a + 'es' === b || b + 'es' === a) return true;
  if (a.length === b.length && a.length >= 5 && a.slice(0, -1) === b.slice(0, -1)) {
    const pair = a[a.length - 1] + b[b.length - 1];
    if (pair === 'ao' || pair === 'oa') return true;
  }
  if (a.length === b.length && a.length >= 6 && a.slice(0, -2) === b.slice(0, -2)) {
    const endA = a.slice(-2);
    const endB = b.slice(-2);
    if ((endA === 'as' && endB === 'os') || (endA === 'os' && endB === 'as')) return true;
  }
  return false;
}

function isSpellCheckableToken(tok) {
  if (!tok || tok.length < 4 || tok.length > 28) return false;
  if (/[0-9_@/.:+\-#]/.test(tok)) return false;
  // Ignora siglas/acrônimos em caixa alta (ex.: NASA, HTTP, OWASP)
  if (tok === tok.toUpperCase() && tok !== tok.toLowerCase()) return false;
  return /^[a-zà-öø-ÿ]+$/i.test(tok);
}

/**
 * Corrige ortografia de consultas de pesquisa web usando:
 * 1) correspondência de frase inteira com sugestões/títulos reais (Damerau-Levenshtein);
 * 2) correção palavra-a-palavra combinando vocabulário da busca + léxico PT-BR embutido.
 * Ignora URLs, domínios, IPs, códigos e não dispara banner apenas por falta de acento.
 */
function correctQuerySpelling(query, candidates = []) {
  const rawQ = String(query || '').trim();
  const empty = { corrected: '', changedWords: [] };
  if (rawQ.length < 4 || rawQ.length > 160) return empty;
  if (/^(?:https?:\/\/|www\.)/i.test(rawQ) || /\.(?:com|org|net|gov|edu|br|io|dev|ai|onion|xyz|app)\b/i.test(rawQ)) return empty;
  if (/^\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?$/.test(rawQ)) return empty;

  const norm = (s) => foldSearchText(s)
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const qNorm = norm(rawQ);
  if (!qNorm || qNorm.length < 4) return empty;

  const cleanCandidates = (Array.isArray(candidates) ? candidates : [])
    .map((c) => String(c || '').trim())
    .filter(Boolean);

  // Passo 1: comparação de frase completa com candidatos próximos (ex.: sugestões de pesquisa)
  let bestPhrase = '';
  let bestPhraseDist = Infinity;
  const qWordsNorm = qNorm.split(' ');
  const maxPhraseDist = Math.max(1, Math.min(3, Math.floor(qNorm.length / 4)));

  for (const clean of cleanCandidates) {
    const cNorm = norm(clean);
    if (!cNorm || cNorm === qNorm) continue;
    const cWordsNorm = cNorm.split(' ');
    if (cWordsNorm.length !== qWordsNorm.length) continue;
    if (Math.abs(cNorm.length - qNorm.length) > maxPhraseDist) continue;
    const d = damerauLevenshteinDistance(qNorm, cNorm);
    if (d > 0 && d <= maxPhraseDist && d < bestPhraseDist) {
      bestPhraseDist = d;
      bestPhrase = clean;
    }
  }
  if (bestPhrase) {
    const origToks = rawQ.split(/\s+/);
    const corrToks = bestPhrase.split(/\s+/);
    const changedWords = [];
    for (let i = 0; i < Math.min(origToks.length, corrToks.length); i++) {
      if (foldSearchText(origToks[i]) !== foldSearchText(corrToks[i])) {
        changedWords.push({ from: origToks[i], to: corrToks[i] });
      }
    }
    return { corrected: bestPhrase, changedWords };
  }

  // Passo 2: correção palavra-a-palavra usando vocabulário dos candidatos + léxico PT-BR
  const dynamicVocab = new Map(); // folded -> { word, freq }
  for (const cand of cleanCandidates.slice(0, 40)) {
    const words = cand.match(/[a-zA-ZÀ-ÖØ-öø-ÿ]{4,28}/g) || [];
    for (const w of words) {
      const f = foldSearchText(w);
      if (!f || f.length < 4) continue;
      const cur = dynamicVocab.get(f);
      if (cur) {
        cur.freq += 1;
        // Prefere forma minúscula/acentuada natural quando aparecer
        if (w === w.toLowerCase() && cur.word !== cur.word.toLowerCase()) cur.word = w;
      } else {
        dynamicVocab.set(f, { word: w.toLowerCase(), freq: 1 });
      }
    }
  }

  const rawTokens = rawQ.split(/\s+/);
  const outTokens = [...rawTokens];
  const changedWords = [];

  for (let i = 0; i < rawTokens.length; i++) {
    const rawTok = rawTokens[i];
    const m = rawTok.match(/^([^a-zA-ZÀ-ÖØ-öø-ÿ]*)([a-zA-ZÀ-ÖØ-öø-ÿ]+)([^a-zA-ZÀ-ÖØ-öø-ÿ]*)$/);
    if (!m) continue;
    const [, lead, word, trail] = m;
    if (!isSpellCheckableToken(word)) continue;
    const f = foldSearchText(word);
    // Já existe no léxico (ou flexão regular gênero/plural) ou aparece com frequência >= 2 nos resultados/sugestões
    if (isKnownLexiconWord(f)) continue;
    const dynHit = dynamicVocab.get(f);
    if (dynHit && dynHit.freq >= 2) continue;

    const maxWordDist = f.length >= 7 ? 2 : 1;
    let bestWord = '';
    let bestScore = Infinity;

    const evaluateCandidate = (candFold, candWord, bonus = 0) => {
      if (!candFold || candFold === f) return;
      if (isLikelyPortugueseInflection(f, candFold)) return;
      if (Math.abs(candFold.length - f.length) > maxWordDist) return;
      const d = damerauLevenshteinDistance(f, candFold);
      if (d <= 0 || d > maxWordDist) return;
      // Para palavras curtas (4-5 chars), exige mesma inicial ou distância 1 estrita
      if (f.length <= 5 && d > 1) return;
      const sameFirst = candFold[0] === f[0] ? 0 : 0.35;
      const score = d + sameFirst - bonus;
      if (score < bestScore) {
        bestScore = score;
        bestWord = candWord;
      }
    };

    // 2a. Checa léxico PT-BR nos buckets de tamanho compatível
    for (let len = Math.max(4, f.length - maxWordDist); len <= f.length + maxWordDist; len++) {
      const bucket = PT_WEB_LEXICON_BY_LEN.get(len);
      if (!bucket) continue;
      for (const [cf, cw] of bucket) {
        evaluateCandidate(cf, cw, 0.1);
      }
    }

    // 2b. Checa vocabulário real retornado pela busca/sugestões (freq >= 2 para evitar ruído)
    for (const [cf, info] of dynamicVocab.entries()) {
      if (info.freq < 2) continue;
      evaluateCandidate(cf, info.word, Math.min(0.25, info.freq * 0.05));
    }

    if (bestWord && foldSearchText(bestWord) !== f) {
      const cased = (word[0] === word[0].toUpperCase() && word.slice(1) === word.slice(1).toLowerCase())
        ? bestWord[0].toUpperCase() + bestWord.slice(1)
        : bestWord;
      outTokens[i] = `${lead}${cased}${trail}`;
      changedWords.push({ from: word, to: cased });
    }
  }

  if (changedWords.length === 0) return empty;
  const corrected = outTokens.join(' ').trim();
  if (foldSearchText(corrected) === foldSearchText(rawQ)) return empty;
  return { corrected, changedWords };
}

/**
 * Sugere correção ortográfica ("Você quis dizer...") comparando a consulta
 * com frases sugeridas, títulos do índice local e léxico PT-BR sem latência extra.
 */
function suggestQueryCorrection(query, candidates) {
  return correctQuerySpelling(query, candidates).corrected;
}

/**
 * Calcula boost de indexação/frescor usando o módulo nativo PPL `search_index`.
 */
function computePplBatchBoost(item) {
  if (!item || !item.url) return 0;
  const idxMod = pplRuntime ? pplRuntime.loadNativeModule('search_index') : null;
  if (!idxMod || typeof idxMod.batch_slot_score !== 'function') return 0;
  const clicks = Math.max(0, Math.min(10000, Number(item.clicks || item.popularity || 0) || 0));
  const freshnessHours = Math.max(1, Math.min(8760, Number(item.freshnessHours || item.ageHours || 24) || 24));
  const raw = Number(idxMod.batch_slot_score(String(item.url), clicks, freshnessHours)) || 0;
  return Math.max(0, Math.min(10, Math.round(raw / 10)));
}

module.exports = {
  foldSearchText,
  normalizeSearchTokens,
  sanitizeSearchText,
  scoreSearchRelevance,
  computeAntiSpamPenalty,
  computePplBatchBoost,
  levenshteinDistance,
  damerauLevenshteinDistance,
  correctQuerySpelling,
  suggestQueryCorrection
};
