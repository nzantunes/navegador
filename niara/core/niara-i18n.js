'use strict';

/**
 * Detecção automática de idioma/país pelo aparelho + aprendizado multilíngue da Niara.
 * Suporta: pt (BR/PT), en (US/GB), es (ES/MX/AR), de (DE), fr (FR), it (IT).
 */

const COUNTRY_TO_LOCALE = {
  BR: { lang: 'pt', country: 'BR', hl: 'pt-BR', gl: 'BR' },
  PT: { lang: 'pt', country: 'PT', hl: 'pt-PT', gl: 'PT' },
  AO: { lang: 'pt', country: 'AO', hl: 'pt-PT', gl: 'AO' },
  MZ: { lang: 'pt', country: 'MZ', hl: 'pt-PT', gl: 'MZ' },
  CV: { lang: 'pt', country: 'CV', hl: 'pt-PT', gl: 'CV' },
  GW: { lang: 'pt', country: 'GW', hl: 'pt-PT', gl: 'GW' },
  ST: { lang: 'pt', country: 'ST', hl: 'pt-PT', gl: 'ST' },
  TL: { lang: 'pt', country: 'TL', hl: 'pt-PT', gl: 'TL' },
  US: { lang: 'en', country: 'US', hl: 'en-US', gl: 'US' },
  GB: { lang: 'en', country: 'GB', hl: 'en-GB', gl: 'GB' },
  CA: { lang: 'en', country: 'CA', hl: 'en-CA', gl: 'CA' },
  AU: { lang: 'en', country: 'AU', hl: 'en-AU', gl: 'AU' },
  IE: { lang: 'en', country: 'IE', hl: 'en-IE', gl: 'IE' },
  NZ: { lang: 'en', country: 'NZ', hl: 'en-NZ', gl: 'NZ' },
  ZA: { lang: 'en', country: 'ZA', hl: 'en-ZA', gl: 'ZA' },
  IN: { lang: 'en', country: 'IN', hl: 'en-IN', gl: 'IN' },
  ES: { lang: 'es', country: 'ES', hl: 'es', gl: 'ES' },
  MX: { lang: 'es', country: 'MX', hl: 'es-419', gl: 'MX' },
  AR: { lang: 'es', country: 'AR', hl: 'es-419', gl: 'AR' },
  CO: { lang: 'es', country: 'CO', hl: 'es-419', gl: 'CO' },
  CL: { lang: 'es', country: 'CL', hl: 'es-419', gl: 'CL' },
  PE: { lang: 'es', country: 'PE', hl: 'es-419', gl: 'PE' },
  UY: { lang: 'es', country: 'UY', hl: 'es-419', gl: 'UY' },
  PY: { lang: 'es', country: 'PY', hl: 'es-419', gl: 'PY' },
  EC: { lang: 'es', country: 'EC', hl: 'es-419', gl: 'EC' },
  BO: { lang: 'es', country: 'BO', hl: 'es-419', gl: 'BO' },
  VE: { lang: 'es', country: 'VE', hl: 'es-419', gl: 'VE' },
  CR: { lang: 'es', country: 'CR', hl: 'es-419', gl: 'CR' },
  PA: { lang: 'es', country: 'PA', hl: 'es-419', gl: 'PA' },
  DO: { lang: 'es', country: 'DO', hl: 'es-419', gl: 'DO' },
  GT: { lang: 'es', country: 'GT', hl: 'es-419', gl: 'GT' },
  HN: { lang: 'es', country: 'HN', hl: 'es-419', gl: 'HN' },
  SV: { lang: 'es', country: 'SV', hl: 'es-419', gl: 'SV' },
  NI: { lang: 'es', country: 'NI', hl: 'es-419', gl: 'NI' },
  PR: { lang: 'es', country: 'PR', hl: 'es-419', gl: 'PR' },
  CU: { lang: 'es', country: 'CU', hl: 'es-419', gl: 'CU' },
  DE: { lang: 'de', country: 'DE', hl: 'de', gl: 'DE' },
  AT: { lang: 'de', country: 'AT', hl: 'de', gl: 'AT' },
  CH: { lang: 'de', country: 'CH', hl: 'de', gl: 'CH' },
  FR: { lang: 'fr', country: 'FR', hl: 'fr', gl: 'FR' },
  BE: { lang: 'fr', country: 'BE', hl: 'fr', gl: 'BE' },
  LU: { lang: 'fr', country: 'LU', hl: 'fr', gl: 'LU' },
  IT: { lang: 'it', country: 'IT', hl: 'it', gl: 'IT' }
};

const LANG_DEFAULTS = {
  pt: { lang: 'pt', country: 'BR', hl: 'pt-BR', gl: 'BR' },
  en: { lang: 'en', country: 'US', hl: 'en-US', gl: 'US' },
  es: { lang: 'es', country: 'ES', hl: 'es', gl: 'ES' },
  de: { lang: 'de', country: 'DE', hl: 'de', gl: 'DE' },
  fr: { lang: 'fr', country: 'FR', hl: 'fr', gl: 'FR' },
  it: { lang: 'it', country: 'IT', hl: 'it', gl: 'IT' }
};

const UI_STRINGS = {
  pt: {
    directSummary: '💡 **Resumo direto:**',
    newsHeader: '🧠 **Notícias e informações verificadas da Papaléguas IA:**',
    topicHeader: (t) => `🧠 **O que aprendi sobre "${t}":**`,
    sourceLabel: 'Fonte',
    alsoIn: 'Também em',
    moreSources: (n) => `+${n} fonte${n > 1 ? 's' : ''}`,
    searchingStatus: (loc) => `🌍 Buscando informações em ${loc.hl} (${loc.country})...`,
    readingArticlesStatus: '📰 Lendo o conteúdo completo das notícias para detalhar melhor...',
    findingLinksStatus: '🔗 Papaléguas IA buscando os links originais das fontes...',
    greetingReply: 'Olá! ⚡ Sou a **Papaléguas IA**. Pergunte sobre notícias de hoje, ciência, tecnologia, ou clique em um assunto acima!',
    footer: '⚡ *Organizado em tempo real pelo Motor PPL + Grafo de Conceitos da Papaléguas IA.*',
    unknown: 'Ainda não tenho informações verificadas sobre isso na minha memória para não gerar desinformação. Se quiser, você pode me ensinar escrevendo **"corrigindo: ..."** ou pesquisar na Web pelo Papaléguas que eu passo a saber!'
  },
  en: {
    directSummary: '💡 **Direct summary:**',
    newsHeader: '🧠 **Verified news & knowledge from Papaléguas AI:**',
    topicHeader: (t) => `🧠 **What I learned about "${t}":**`,
    sourceLabel: 'Source',
    alsoIn: 'Also on',
    moreSources: (n) => `+${n} source${n > 1 ? 's' : ''}`,
    searchingStatus: (loc) => `🌍 Searching live information in ${loc.hl} (${loc.country})...`,
    readingArticlesStatus: '📰 Reading full articles to give you richer details...',
    findingLinksStatus: '🔗 Papaléguas AI locating original source links...',
    greetingReply: 'Hello! ⚡ I am **Papaléguas AI**. Ask me about today’s news, science, tech, or tap any suggested topic below!',
    footer: '⚡ *Organized in real time by Papaléguas AI (PPL + Concept Graph).*',
    unknown: 'I do not have verified information about this in my memory yet to avoid misinformation. You can search the web with Papaléguas or ask about another topic!'
  },
  es: {
    directSummary: '💡 **Resumen directo:**',
    newsHeader: '🧠 **Noticias e información verificada de Papaléguas IA:**',
    topicHeader: (t) => `🧠 **Lo que aprendí sobre "${t}":**`,
    sourceLabel: 'Fuente',
    alsoIn: 'También en',
    moreSources: (n) => `+${n} fuente${n > 1 ? 's' : ''}`,
    searchingStatus: (loc) => `🌍 Buscando información en vivo en ${loc.hl} (${loc.country})...`,
    readingArticlesStatus: '📰 Leyendo el contenido completo de las noticias...',
    findingLinksStatus: '🔗 Papaléguas IA buscando los enlaces originales...',
    greetingReply: '¡Hola! ⚡ Soy **Papaléguas IA**. Pregúntame sobre las noticias de hoy, ciencia, tecnología o toca cualquier tema sugerido.',
    footer: '⚡ *Organizado en tiempo real por Papaléguas IA (PPL + Grafo de Conceptos).*',
    unknown: 'Todavía no tengo información verificada sobre esto en mi memoria para evitar desinformación. ¡Puedes buscar en la web con Papaléguas!'
  },
  de: {
    directSummary: '💡 **Kurzzusammenfassung:**',
    newsHeader: '🧠 **Verifizierte Nachrichten & Wissen von Papaléguas KI:**',
    topicHeader: (t) => `🧠 **Was ich über "${t}" gelernt habe:**`,
    sourceLabel: 'Quelle',
    alsoIn: 'Auch bei',
    moreSources: (n) => `+${n} Quelle${n > 1 ? 'n' : ''}`,
    searchingStatus: (loc) => `🌍 Suche aktuelle Informationen auf ${loc.hl} (${loc.country})...`,
    readingArticlesStatus: '📰 Lese vollständige Artikel für mehr Details...',
    findingLinksStatus: '🔗 Papaléguas KI sucht Originalquellen...',
    greetingReply: 'Hallo! ⚡ Ich bin **Papaléguas KI**. Frag mich nach aktuellen Nachrichten, Wissenschaft, Technik oder klicke auf ein Thema!',
    footer: '⚡ *In Echtzeit organisiert von Papaléguas KI (PPL + Konzeptgraph).*',
    unknown: 'Ich habe dazu noch keine verifizierten Informationen in meinem Speicher, um Fehlinformationen zu vermeiden.'
  },
  fr: {
    directSummary: '💡 **Résumé direct :**',
    newsHeader: '🧠 **Actualités et informations vérifiées de Papaléguas IA :**',
    topicHeader: (t) => `🧠 **Ce que j’ai appris sur « ${t} » :**`,
    sourceLabel: 'Source',
    alsoIn: 'Aussi sur',
    moreSources: (n) => `+${n} source${n > 1 ? 's' : ''}`,
    searchingStatus: (loc) => `🌍 Recherche d’informations en direct (${loc.hl} • ${loc.country})...`,
    readingArticlesStatus: '📰 Lecture des articles complets pour plus de détails...',
    findingLinksStatus: '🔗 Papaléguas IA recherche les liens des sources...',
    greetingReply: 'Bonjour ! ⚡ Je suis **Papaléguas IA**. Posez-moi une question sur l’actualité, la science ou cliquez sur un sujet !',
    footer: '⚡ *Organisé en temps réel par Papaléguas IA (PPL + Graphe de Concepts).*',
    unknown: 'Je n’ai pas encore d’informations vérifiées à ce sujet dans ma mémoire afin d’éviter toute désinformation.'
  },
  it: {
    directSummary: '💡 **Riassunto diretto:**',
    newsHeader: '🧠 **Notizie e informazioni verificate da Papaléguas IA:**',
    topicHeader: (t) => `🧠 **Cosa ho imparato su "${t}":**`,
    sourceLabel: 'Fonte',
    alsoIn: 'Anche su',
    moreSources: (n) => `+${n} font${n > 1 ? 'i' : 'e'}`,
    searchingStatus: (loc) => `🌍 Ricerca informazioni in tempo reale (${loc.hl} • ${loc.country})...`,
    readingArticlesStatus: '📰 Lettura completa degli articoli per maggiori dettagli...',
    findingLinksStatus: '🔗 Papaléguas IA cerca i link originali...',
    greetingReply: 'Ciao! ⚡ Sono **Papaléguas IA**. Chiedimi le notizie di oggi, scienza, tecnologia o clicca su un argomento!',
    footer: '⚡ *Organizzato in tempo reale da Papaléguas IA (PPL + Grafo Concettuale).*',
    unknown: 'Non ho ancora informazioni verificate su questo nella mia memoria per evitare disinformazione.'
  }
};

function parseLocaleTag(tag) {
  const s = String(tag || '').trim();
  if (!s) return null;
  const first = s.split(',')[0].split(';')[0].trim();
  const m = first.match(/^([a-z]{2})(?:[-_]([a-z]{2}))?/i);
  if (!m) return null;
  const lang = m[1].toLowerCase();
  const region = m[2] ? m[2].toUpperCase() : '';
  if (!LANG_DEFAULTS[lang]) {
    // Qualquer idioma estrangeiro fora dos 6 suportados (ex: ja-JP, ko-KR, nl-NL, ru-RU, zh-CN) usa inglês internacional
    const fallbackCountry = (region && /^[A-Z]{2}$/.test(region)) ? region : 'US';
    return { lang: 'en', country: fallbackCountry, hl: 'en-US', gl: fallbackCountry, rawLang: lang };
  }
  if (region && COUNTRY_TO_LOCALE[region] && COUNTRY_TO_LOCALE[region].lang === lang) {
    return Object.assign({}, COUNTRY_TO_LOCALE[region]);
  }
  const base = LANG_DEFAULTS[lang];
  return region ? { lang, country: region, hl: `${lang}-${region}`, gl: region } : Object.assign({}, base);
}

/**
 * Detecta idioma e país priorizando SEMPRE o idioma do dispositivo que está acessando:
 *   1) Override explícito (?ui_lang= / body.forceLang)
 *   2) Idioma do dispositivo (body.lang / Accept-Language) — preservando country/gl do país real da rede quando disponível
 *   3) País real da conexão via Cloudflare/Geo-IP (cf-ipcountry — quando o dispositivo não informou idioma ou veio via Tor/VPN sem idioma estrangeiro)
 *   4) Fallback seguro
 */
function resolveClientLocale(req, body = null, queryLang = '') {
  const forcedLang = String((body && body.forceLang) || queryLang || '').trim();
  const explicitLang = String((body && body.lang) || '').trim();
  const cfCountry = String((body && body.country) || (req && req.headers && req.headers['cf-ipcountry']) || '').trim().toUpperCase();
  const acceptLang = String((req && req.headers && req.headers['accept-language']) || '').trim();

  // 1) Se veio um override explícito (ex: ?ui_lang=en ou ?lang=es na query)
  const fromForced = parseLocaleTag(forcedLang);
  if (fromForced) {
    return fromForced;
  }

  const hasValidCfCountry = Boolean(cfCountry && /^[A-Z]{2}$/.test(cfCountry) && cfCountry !== 'XX' && cfCountry !== 'T1');
  const netCountryLocale = hasValidCfCountry
    ? (COUNTRY_TO_LOCALE[cfCountry]
      ? Object.assign({ countryFromNetwork: true }, COUNTRY_TO_LOCALE[cfCountry])
      : { lang: 'en', country: cfCountry, hl: 'en-US', gl: cfCountry, countryFromNetwork: true })
    : null;

  // 2) Idioma explícito do aparelho (navigator.language enviado pelo cliente ou Accept-Language)
  const fromDevice = parseLocaleTag(explicitLang) || parseLocaleTag(acceptLang);
  if (fromDevice) {
    // Se o dispositivo declarou idioma estrangeiro (não-PT), respeita SEMPRE o idioma do dispositivo
    if (fromDevice.lang !== 'pt') {
      if (netCountryLocale) {
        return Object.assign({}, fromDevice, { country: netCountryLocale.country, gl: netCountryLocale.gl });
      }
      return fromDevice;
    }
    // Se o dispositivo está em PT mas acessando de país não-lusófono via rede (ex: VPN/Tor), respeita país se não houve body.lang explícito
    if (!explicitLang && netCountryLocale && netCountryLocale.lang !== 'pt') {
      return netCountryLocale;
    }
    return fromDevice;
  }

  // 3) País real da rede quando o cliente não enviou idioma do dispositivo
  if (netCountryLocale) {
    return netCountryLocale;
  }

  return Object.assign({}, LANG_DEFAULTS.pt);
}

/**
 * Classifica o idioma real de um texto/notícia em < 0,05ms (pt, en, es, de, fr, it).
 */
function detectTextLanguage(text, url = '', options = null) {
  const strict = Boolean(options && options.strict);
  const t = ` ${String(text || '').toLowerCase()} `;
  const u = String(url || '').toLowerCase();

  const scores = { pt: 0, en: 0, es: 0, de: 0, fr: 0, it: 0 };

  // Pistas fortes de domínio
  if (/\.br(?:\/|$)|globo\.com|uol\.com|agenciabrasil|ibge\.gov|fapesp\.br|tecnoblog\.net|canaltech\.com|cnnbrasil|jovempan|todamateria|brasilescola|pt\.wikipedia/i.test(u)) scores.pt += 4;
  if (/\.de(?:\/|$)|dw\.com\/de|fussball|spiegel\.de|bild\.de|zeit\.de|de\.wikipedia/i.test(u)) scores.de += 5;
  if (/\.fr(?:\/|$)|france24\.com\/fr|lemonde\.fr|lefigaro\.fr|fr\.wikipedia/i.test(u)) scores.fr += 5;
  if (/\.it(?:\/|$)|ansa\.it|repubblica\.it|corriere\.it|it\.wikipedia/i.test(u)) scores.it += 5;
  if (/\.es(?:\/|$)|\.mx(?:\/|$)|\.ar(?:\/|$)|bbc\.com\/mundo|elpais\.com|es\.wikipedia/i.test(u)) scores.es += 4;
  if (/bbc\.com\/news|reuters\.com|apnews\.com|en\.wikipedia|techcrunch\.com|theverge\.com/i.test(u)) scores.en += 4;

  // Caracteres característicos
  if (/[ãõç]/.test(t)) scores.pt += 4;
  if (/[ßäöü]/.test(t)) scores.de += 5;
  if (/[ñ¿¡]/.test(t)) scores.es += 5;
  if (/[œæèëîïùû]/.test(t) && !/[ãõç]/.test(t)) scores.fr += 3;

  // Palavras funcionais de alta frequência (inclui verbos/pronomes curtos de chat para perguntas breves)
  scores.pt += (t.match(/\b(?:não|nao|para|com|que|uma|pelo|pela|sobre|também|tambem|está|são|brasil|após|ainda|entre|segundo|hoje|mais|como|dicas|qual|quem|onde|porque|por|você|voce|meu|minha|fazer)\b/g) || []).length * 1.5;
  scores.en += (t.match(/\b(?:the|and|that|with|from|this|have|which|their|would|there|been|were|when|into|will|they|your|what|about|give|two|three|short|quick|tips|to|for|how|why|who|where|can|could|should|help|please|explain|tell|work|stay|better|night|sleep|make|does|are|was|my|you|productive)\b/g) || []).length * 1.5;
  scores.es += (t.match(/\b(?:los|las|del|por|con|para|una|pero|como|más|este|esta|entre|también|según|después|sobre|desde|donde|cuando|dame|consejos|mejorar|trabajo|dormir|hola|gracias)\b/g) || []).length * 1.5;
  scores.de += (t.match(/\b(?:der|die|das|und|ist|ein|eine|nicht|mit|auf|für|von|den|dem|des|sich|auch|wird|nach|bei|zum|zur|heute|tipps|wie|kann|besser|schlafen)\b/g) || []).length * 1.8;
  scores.fr += (t.match(/\b(?:les|des|une|dans|pour|avec|sur|est|sont|pas|plus|par|qui|que|mais|cette|chez|après|selon|aussi|conseils|comment|mieux|dormir|travail|bonjour|salut|merci)\b/g) || []).length * 1.6;
  scores.it += (t.match(/\b(?:degli|della|delle|nella|nel|sono|con|per|una|che|non|anche|dopo|secondo|questo|questa|stato|stati|oggi|consigli|come|meglio|dormire|ciao|grazie)\b/g) || []).length * 1.6;

  let bestLang = 'pt';
  let bestScore = scores.pt;
  for (const k of ['en', 'es', 'de', 'fr', 'it']) {
    if (scores[k] > bestScore) {
      bestScore = scores[k];
      bestLang = k;
    }
  }
  if (strict) return bestScore >= 3.5 ? bestLang : null;
  return bestScore >= 2 ? bestLang : 'pt';
}

function getUiStrings(lang) {
  return UI_STRINGS[lang] || UI_STRINGS.pt;
}

const NAMED_HTML_ENTITIES = {
  quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', amp: '&',
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', yacute: 'ý',
  Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú', Yacute: 'Ý',
  acirc: 'â', ecirc: 'ê', icirc: 'î', ocirc: 'ô', ucirc: 'û',
  Acirc: 'Â', Ecirc: 'Ê', Icirc: 'Î', Ocirc: 'Ô', Ucirc: 'Û',
  atilde: 'ã', otilde: 'õ', ntilde: 'ñ',
  Atilde: 'Ã', Otilde: 'Õ', Ntilde: 'Ñ',
  agrave: 'à', egrave: 'è', igrave: 'ì', ograve: 'ò', ugrave: 'ù',
  Agrave: 'À', Egrave: 'È', Igrave: 'Ì', Ograve: 'Ò', Ugrave: 'Ù',
  auml: 'ä', euml: 'ë', iuml: 'ï', ouml: 'ö', uuml: 'ü', szlig: 'ß',
  Auml: 'Ä', Euml: 'Ë', Iuml: 'Ï', Ouml: 'Ö', Uuml: 'Ü',
  ccedil: 'ç', Ccedil: 'Ç',
  oelig: 'œ', OElig: 'Œ', aelig: 'æ', AElig: 'Æ',
  ndash: '–', mdash: '—', hellip: '…',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  laquo: '«', raquo: '»', bull: '•', middot: '·',
  copy: '©', reg: '®', trade: '™', deg: '°', ordm: 'º', ordf: 'ª',
  euro: '€', pound: '£', yen: '¥', sect: '§',
  times: '×', divide: '÷', plusmn: '±',
  shy: '', zwj: '', zwnj: '', lrm: '', rlm: ''
};

function decodeAndStripHtml(raw) {
  let s = String(raw || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  // Decodifica 2x para tratar dupla codificação (&amp;oacute;, &amp;lt;a href=...&amp;gt;)
  for (let pass = 0; pass < 2; pass++) {
    s = s
      .replace(/&#x([0-9a-f]+);/gi, (full, hex) => {
        const code = parseInt(hex, 16);
        if (code >= 32 && code <= 0x10ffff) {
          try { return String.fromCodePoint(code); } catch (e) { return ' '; }
        }
        return ' ';
      })
      .replace(/&#(\d+);/g, (_, n) => {
        const code = parseInt(n, 10);
        if (code >= 32 && code <= 0x10ffff) {
          try { return String.fromCodePoint(code); } catch (e) { return ' '; }
        }
        return ' ';
      })
      .replace(/&([a-zA-Z]{2,10});/g, (full, name) => {
        if (Object.prototype.hasOwnProperty.call(NAMED_HTML_ENTITIES, name)) {
          return NAMED_HTML_ENTITIES[name];
        }
        const low = name.toLowerCase();
        if (Object.prototype.hasOwnProperty.call(NAMED_HTML_ENTITIES, low)) {
          return NAMED_HTML_ENTITIES[low];
        }
        return full;
      })
      .replace(/<[^>]*>/g, ' ')
      .replace(/<\/?[a-z][^>]*$/gi, ' ');
  }
  return s.replace(/\s*[-–—|]\s*$/g, '').replace(/\s+/g, ' ').trim();
}

/**
 * Busca notícias ao vivo no Google News RSS no idioma e país exatos do aparelho do usuário.
 */
async function fetchLocalizedNewsRss(query, locale, limit = 4, timeoutMs = 4500) {
  if (typeof fetch !== 'function') return [];
  const loc = locale || LANG_DEFAULTS.pt;
  const q = String(query || '').trim();
  if (!q) return [];
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=${encodeURIComponent(loc.hl)}&gl=${encodeURIComponent(loc.gl)}&ceid=${encodeURIComponent(`${loc.gl}:${loc.lang}`)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => { try { controller.abort(); } catch (e) {} }, timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; PapaleguasIA/2.0)' }
    });
    if (!res.ok) return [];
    const xml = await res.text();
    const items = [];
    const itemRe = /<item>([\s\S]*?)<\/item>/gi;
    let m;
    while ((m = itemRe.exec(xml)) !== null && items.length < limit) {
      const block = m[1];
      const getTag = (tag) => {
        const tm = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
        return tm ? decodeAndStripHtml(tm[1]) : '';
      };
      const title = getTag('title');
      const link = getTag('link');
      const pubDate = getTag('pubDate');
      let desc = getTag('description');
      const source = getTag('source');
      if (!title || !link) continue;
      // Google News RSS costuma colocar em <description> o próprio título + nome do portal: evita duplicação!
      const normKey = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9\u00c0-\u024f]+/g, ' ').trim();
      const titleClean = title.replace(/\s+[-–—|]\s+[^-–—|]{2,40}$/, '').trim();
      if (desc) {
        const dn = normKey(desc);
        const tn = normKey(titleClean || title);
        if (!dn || dn === tn || dn.startsWith(tn) || tn.startsWith(dn) || dn.length < 35) {
          desc = '';
        }
      }
      const body = desc ? `${title} — ${desc}` : title;
      items.push({
        title: titleClean || title,
        text: body,
        url: link,
        publisher: source || '',
        publishedAt: pubDate,
        lang: loc.lang,
        country: loc.country
      });
    }
    return items;
  } catch (e) {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  resolveClientLocale,
  detectTextLanguage,
  decodeAndStripHtml,
  getUiStrings,
  fetchLocalizedNewsRss,
  LANG_DEFAULTS,
  COUNTRY_TO_LOCALE
};
