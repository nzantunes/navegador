'use strict';

/**
 * Portão de Relevância e Qualidade do conhecimento (.pplmem) — módulo puro, sem dependências.
 * Compartilhado entre Papaléguas IA (:8080), Niara standalone (:3000) e a ferramenta de curadoria.
 * Decide o que a IA realmente deve absorver: texto limpo, informativo, completo e pertinente.
 */

const HTML_ENTITIES = {
  aacute: 'á', Aacute: 'Á', agrave: 'à', Agrave: 'À', acirc: 'â', Acirc: 'Â', atilde: 'ã', Atilde: 'Ã',
  eacute: 'é', Eacute: 'É', ecirc: 'ê', Ecirc: 'Ê', iacute: 'í', Iacute: 'Í',
  oacute: 'ó', Oacute: 'Ó', ocirc: 'ô', Ocirc: 'Ô', otilde: 'õ', Otilde: 'Õ',
  uacute: 'ú', Uacute: 'Ú', uuml: 'ü', Uuml: 'Ü', ccedil: 'ç', Ccedil: 'Ç',
  amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', ndash: '–', mdash: '—',
  laquo: '«', raquo: '»', ordm: 'º', ordf: 'ª', copy: '©', reg: '®'
};

function decodeHtmlEntities(txt) {
  return String(txt || '')
    .replace(/&#(\d+);/g, (_, n) => { const c = Number(n); return (c >= 32 && c <= 0x10ffff) ? String.fromCodePoint(c) : ' '; })
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => { const c = parseInt(h, 16); return (c >= 32 && c <= 0x10ffff) ? String.fromCodePoint(c) : ' '; })
    .replace(/&([a-zA-Z]+);/g, (m, name) => (Object.prototype.hasOwnProperty.call(HTML_ENTITIES, name) ? HTML_ENTITIES[name] : m))
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeText(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const TOPIC_STOP = new Set(['quem', 'qual', 'quais', 'como', 'onde', 'quando', 'porque', 'para', 'com', 'sem', 'sobre', 'que', 'uma', 'dos', 'das', 'nos', 'nas', 'pelo', 'pela', 'isso', 'esse', 'essa', 'este', 'esta', 'hoje', 'agora', 'brasil']);

function topicTerms(topic) {
  return Array.from(new Set(
    normalizeText(topic).split(' ').filter((w) => w.length >= 4 && !TOPIC_STOP.has(w))
  ));
}

function hasCodeOrHtmlNoise(text) {
  const t = String(text || '');
  if (!t) return true;
  if (/(?:document\.(?:addEventListener|getElementById|querySelector|createElement|write|cookie)|window\.[a-zA-Z_$]|function\s*\([^)]{0,40}\)\s*\{|\b(?:var|const|let)\s+[a-zA-Z_$][\w$]*\s*=|=>\s*\{|dataLayer\.push|gtag\s*\(|fbq\s*\(|__NEXT_DATA__|oidcSettings|"@context"\s*:|"@type"\s*:|application\/ld\+json|@media\s*\(|font-family\s*:|background-color\s*:|z-index\s*:|display\s*:\s*(?:none|flex|block|grid)|Just a moment|__cf_chl_|Enable JavaScript|verify you are human)/i.test(t)) {
    return true;
  }
  const withoutUrls = t.replace(/https?:\/\/\S+/gi, ' ');
  const codeChars = (withoutUrls.match(/[{}<>;=\\]/g) || []).length;
  if (withoutUrls.length >= 40 && (codeChars / withoutUrls.length) > 0.04) return true;
  if (/[A-Za-z0-9_$./-]{48,}/.test(withoutUrls)) return true;
  const proseChars = (withoutUrls.match(/[a-zA-ZÀ-ÿ\s]/g) || []).length;
  if (withoutUrls.length >= 45 && (proseChars / withoutUrls.length) < 0.72) return true;
  return false;
}

const TRUSTED_HOST_RE = /(?:wikipedia\.org|todamateria\.com|brasilescola\.uol|mundoeducacao\.uol|infoescola\.com|developer\.mozilla\.org|fapesp\.br|drauziovarella\.uol|nasa\.gov|ibge\.gov\.br|agenciabrasil\.ebc|bbc\.com|arxiv\.org|github\.com|scielo\.br|fiocruz\.br|gov\.br)/i;
const LOW_VALUE_RE = /(?:aceitar cookies|pol[ií]tica de privacidade|op[cç][aã]o dark mode|poupar at[eé] \d+% de bateria|pegada ecol[oó]gica|todos os direitos reservados|fa[cç]a login|cadastre-se gr[aá]tis|assine j[aá]|inscreva-se na newsletter|adicionar ao carrinho|frete gr[aá]tis|parcele em \d+x|n[aã]o vai acreditar|confira as fotos|saiba como assistir ao vivo|onde assistir ao vivo|hor[oó]scopo do dia|previs[aã]o dos signos|resultado da mega-sena|palpite do jogo|casa de apostas|cassino online|big brother brasil|\bbbb\s*2\d\b|brasileir[aã]o s[eé]rie [ab]|campeonato paulista|campeonato carioca|final da libertadores|tabela do brasileir[aã]o|escala[cç][aã]o prov[aá]vel|goleada d[eo]|cap[ií]tulo da novela|resumo da novela)/i;
const SYNTHETIC_ECHO_RE = /^(?:\[Regra(?:\/Corre[cç][aã]o)? Verificada\]\s*)?(?:O que (?:voc[eê] sabe|h[aá] de mais relevante)|Quais s[aã]o os detalhes mais importantes|Resuma as principais informa[cç][oõ]es)/i;

const SPAM_OR_ADULT_RE = /\b(?:av4|xyz\s*teen|xvideos|xnxx|pornhub|porn[oô]?|xxx|hentai|onlyfans|privacy\s+vazados?|nudes?|nsfw|camgirl|webcam\s+adult|escort|acompanhante\s+de\s+luxo|garota\s+de\s+programa|sexo\s+ao\s+vivo|video\s+de\s+sexo|sex\s+video|pack\s+vazado|novinha\s+vazad|tigrinho|fortune\s+tiger|bet365|pixbet|sportingbet|1xbet|blaze\s+apostas|slot\s+online|crack\s+download|keygen|warez|iptv\s+gratis|iptv\s+pirata)\b/i;
const SPAM_DOMAIN_RE = /^https?:\/\/(?:[^/]+\.)?(?:xyz|top|click|buzz|cfd|rest|gq|ml|tk|ga|cf|work|loan|clickbank)\b/i;
const VAGUE_TOPIC_RE = /^(?:o que mudou|veja o que mudou|veja o que|saiba mais|confira|clique aqui|entenda|leia mais|ultimas?|noticias?|atualizacao|novidades?|geral|teste|ajuda|ola|oi|bom dia|boa tarde|boa noite|sim|nao|nada|tudo|isso|aquilo|como funciona|me explique|resuma|fale sobre|me diga)$/i;
const VAGUE_QUESTION_RE = /\b(?:o que (?:voce|vc) sabe sobre\s+(?:o que mudou|veja|saiba mais|confira|isso|aquilo|nada|noticias?|novidades?|geral))\s*\??$/i;

function isSpamOrUnsafeTopic(topic, url = '') {
  const norm = normalizeText(topic);
  const raw = String(topic || '');
  const u = String(url || '').trim();
  if (!norm && !raw.trim()) return true;
  if (SPAM_OR_ADULT_RE.test(norm) || SPAM_OR_ADULT_RE.test(raw)) return true;
  if (u && (SPAM_DOMAIN_RE.test(u) || SPAM_OR_ADULT_RE.test(u))) return true;
  // Códigos aleatórios/spam curtos sem significado (ex.: "av4 xyz", "a1 b2")
  const tokens = norm.split(' ').filter(Boolean);
  if (tokens.length >= 1 && tokens.every((t) => /^[a-z]{0,2}\d+$/.test(t) || /^\d+[a-z]{0,2}$/.test(t) || t === 'xyz')) return true;
  return false;
}

function isVagueTopic(topic) {
  const norm = normalizeText(topic);
  if (!norm || norm.length < 4) return true;
  if (VAGUE_TOPIC_RE.test(norm)) return true;
  if (VAGUE_QUESTION_RE.test(norm)) return true;
  const words = norm.split(' ').filter((w) => w.length >= 3 && !TOPIC_STOP.has(w));
  if (words.length === 0) return true;
  return false;
}

/** Regra do usuário só vale se tiver conteúdo próprio (>= 5 palavras): "aprimore seu codigo" é ordem vaga, não conhecimento. */
function isMeaningfulRule(ruleText) {
  const body = decodeHtmlEntities(String(ruleText || '').replace(/^\[Regra(?:\/Corre[cç][aã]o)? Verificada\]\s*/i, ''));
  if (body.length < 28) return false;
  if (body.split(/\s+/).filter((w) => w.length >= 2).length < 5) return false;
  if (SYNTHETIC_ECHO_RE.test(body) || LOW_VALUE_RE.test(body) || hasCodeOrHtmlNoise(body)) return false;
  return true;
}

function assessKnowledgeRelevance(topic, rawText, url = '', kind = 'web') {
  const clean = decodeHtmlEntities(String(rawText || ''));
  const body = clean.replace(/\|\s*Fonte:\s*https?:\/\/\S+/gi, '').trim();
  const u = String(url || '').trim();

  if (kind === 'rule' || /^\[Regra(?:\/Corre[cç][aã]o)? Verificada\]/i.test(body)) {
    return isMeaningfulRule(body)
      ? { ok: true, reason: 'verified_rule', score: 1, tier: 'core' }
      : { ok: false, reason: 'vague_or_noisy_rule', score: 0 };
  }
  if (kind === 'ppl_code') {
    return /export\s+fn|@policy\(/.test(body) ? { ok: true, reason: 'ppl_code', score: 1, tier: 'core' } : { ok: false, reason: 'not_ppl', score: 0 };
  }

  if (isSpamOrUnsafeTopic(topic, u) || isSpamOrUnsafeTopic(body, u)) return { ok: false, reason: 'spam_or_unsafe', score: 0 };
  if (kind !== 'evergreen' && kind !== 'wiki' && kind !== 'rule' && isVagueTopic(topic)) return { ok: false, reason: 'vague_topic', score: 0 };
  if (body.length < 65) return { ok: false, reason: 'too_short', score: 0 };
  if (hasCodeOrHtmlNoise(body)) return { ok: false, reason: 'code_or_html', score: 0 };
  if (LOW_VALUE_RE.test(body)) return { ok: false, reason: 'low_value', score: 0 };
  if (SYNTHETIC_ECHO_RE.test(body)) return { ok: false, reason: 'synthetic_echo', score: 0 };
  if (/\[parte\s+[3-9]\d*\]/i.test(body)) return { ok: false, reason: 'deep_chunk', score: 0 };
  const afterColon = body.includes(':') ? body.slice(body.indexOf(':') + 1).trim() : body;
  if (/^[a-z]{1,4}\.\s+[A-ZÁÉÍÓÚÂÊÔÃÕÇ]/.test(afterColon)) return { ok: false, reason: 'broken_fragment', score: 0 };
  if (/news\.google\.com\/rss\/articles\//i.test(u) && body.length < 130) return { ok: false, reason: 'thin_rss_headline', score: 0 };
  // Manchete solta (sem corpo/frase completa) é notícia efêmera, não conhecimento duradouro
  if (kind !== 'evergreen' && kind !== 'wiki' && kind !== 'link' && kind !== 'user' && body.length < 100 && !/[.!?]\s/.test(body)) {
    return { ok: false, reason: 'thin_headline', score: 0 };
  }

  const letters = (body.match(/[a-zA-ZÀ-ÿ]/g) || []).length;
  if (letters / Math.max(1, body.length) < 0.62) return { ok: false, reason: 'low_text_density', score: 0 };
  const words = normalizeText(body).split(' ').filter((w) => w.length >= 2);
  if (words.length < 10) return { ok: false, reason: 'too_few_words', score: 0 };
  if (new Set(words).size / words.length < 0.42) return { ok: false, reason: 'repetitive_spam', score: 0 };

  let score = 0.5;
  if (TRUSTED_HOST_RE.test(u) || TRUSTED_HOST_RE.test(clean)) score += 0.25;
  if (/[.!?]/.test(body)) score += 0.1;
  if (body.length >= 140) score += 0.1;
  if (kind === 'evergreen' || kind === 'wiki' || kind === 'link' || kind === 'user') score += 0.12;
  if (/\[parte\s+2\]/i.test(body)) score -= 0.15;

  const terms = topicTerms(topic);
  if ((kind === 'web' || kind === 'news' || kind === 'crawler') && terms.length > 0) {
    const bodyNorm = normalizeText(body);
    const hits = terms.filter((t) => bodyNorm.includes(t)).length;
    if (hits === 0) return { ok: false, reason: 'off_topic', score: 0 };
    score += Math.min(0.15, hits * 0.06);
  }
  return { ok: score >= 0.58, reason: score >= 0.58 ? 'relevant' : 'below_threshold', score: Number(score.toFixed(2)) };
}

module.exports = { assessKnowledgeRelevance, isMeaningfulRule, isSpamOrUnsafeTopic, isVagueTopic, decodeHtmlEntities, hasCodeOrHtmlNoise, normalizeText, VAGUE_QUESTION_RE };
