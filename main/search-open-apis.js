'use strict';

/**
 * Papaléguas Open Knowledge & Public APIs Search Provider
 * -------------------------------------------------------
 * Consulta APIs públicas oficiais, gratuitas e sem CAPTCHA em paralelo
 * para enriquecer o buscador nativo (/search) com conteúdo técnico,
 * enciclopédico, científico, literário e de referência.
 *
 * ZERO gravação de consultas do usuário em disco (100% volátil).
 */

const https = require('https');
const zlib = require('zlib');

const USER_AGENT = 'PapaleguasSearch/2.0 (+https://papaleguas.app)';

function decodeEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => {
      const code = parseInt(h, 16);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    });
}

function cleanText(str, maxLen = 280) {
  const s = decodeEntities(String(str || '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length <= maxLen) return s;
  return s.slice(0, maxLen - 1).trimEnd() + '…';
}

function fetchOpenApiText(url, { timeoutMs = 1700, agent = undefined, maxBytes = 250000 } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (val) => {
      if (done) return;
      done = true;
      resolve(val);
    };
    const timer = setTimeout(() => {
      try { req.destroy(); } catch (e) {}
      finish('');
    }, timeoutMs);
    if (timer.unref) timer.unref();

    let req;
    try {
      req = https.get(url, {
        agent,
        headers: {
          'User-Agent': USER_AGENT,
          'Accept': 'application/json, application/xml, text/xml;q=0.9, */*;q=0.8',
          'Accept-Encoding': 'gzip, deflate'
        }
      }, (res) => {
        if (!res || res.statusCode < 200 || res.statusCode >= 300) {
          try { res.resume(); } catch (e) {}
          clearTimeout(timer);
          finish('');
          return;
        }
        const chunks = [];
        let total = 0;
        res.on('data', (chunk) => {
          total += chunk.length;
          if (total <= maxBytes) chunks.push(chunk);
        });
        res.on('end', () => {
          clearTimeout(timer);
          const buf = Buffer.concat(chunks);
          const enc = String(res.headers['content-encoding'] || '').toLowerCase();
          if (enc === 'gzip') {
            zlib.gunzip(buf, (err, out) => finish(err ? '' : out.toString('utf8')));
          } else if (enc === 'deflate') {
            zlib.inflate(buf, (err, out) => finish(err ? '' : out.toString('utf8')));
          } else {
            finish(buf.toString('utf8'));
          }
        });
        res.on('error', () => {
          clearTimeout(timer);
          finish('');
        });
      });
      req.on('error', () => {
        clearTimeout(timer);
        finish('');
      });
    } catch (e) {
      clearTimeout(timer);
      finish('');
    }
  });
}

async function fetchOpenApiJson(url, opts) {
  const txt = await fetchOpenApiText(url, opts);
  if (!txt) return null;
  try {
    return JSON.parse(txt);
  } catch (e) {
    return null;
  }
}

function isTechQuery(q) {
  return /\b(python|javascript|typescript|node\.?js|react|vue|angular|next\.?js|html|css|sql|postgres|mysql|mongodb|redis|docker|kubernetes|linux|ubuntu|bash|git|github|api|rest|graphql|json|regex|rust|golang|java|kotlin|swift|php|c\+\+|c#|dotnet|flutter|android|ios|ia|ai|llm|machine learning|deep learning|algoritmo|codigo|código|programacao|programação|tutorial|framework|biblioteca|erro|bug|npm|pip|ssh|nginx|apache|http|https|tcp|dns|vpn|servidor|banco de dados|compilador|wasm|webassembly|frontend|backend)\b/i.test(q);
}

function isAcademicOrReferenceQuery(q) {
  return /\b(ciencia|ciência|cientifico|científico|estudo|estudos|pesquisa|artigo|artigos|paper|pdf|doi|scielo|pubmed|fisica|física|quimica|química|biologia|medicina|saude|saúde|doenca|doença|tratamento|filosofia|matematica|matemática|psicologia|neurociencia|neurociência|astronomia|fotossintese|fotossíntese|evolucao|evolução|teoria|conceito|educacao|educação|universidade|tese|dissertacao|dissertação)\b/i.test(q);
}

function isGuideOrDefinitionQuery(q) {
  return /\b(o que e|o que é|significado|definicao|definição|sinonimo|sinônimo|como fazer|como funciona|como usar|passo a passo|guia|manual|curso|aprender|tutorial|receita|dicas|diferenca|diferença|exemplo|exemplos)\b/i.test(q);
}

function reconstructOpenAlexAbstract(invIdx, maxWords = 45) {
  if (!invIdx || typeof invIdx !== 'object') return '';
  const words = [];
  for (const [word, positions] of Object.entries(invIdx)) {
    if (!Array.isArray(positions)) continue;
    for (const p of positions) {
      if (p >= 0 && p < maxWords) words[p] = word;
    }
  }
  return cleanText(words.filter(Boolean).join(' '), 240);
}

async function searchWikipediaLang(q, lang, limit, opts) {
  const url = `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&utf8=&format=json&srlimit=${limit}`;
  const data = await fetchOpenApiJson(url, opts);
  const items = data && data.query && Array.isArray(data.query.search) ? data.query.search : [];
  return items.map((it) => ({
    title: cleanText(it.title, 140),
    url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(String(it.title || '').replace(/\s+/g, '_'))}`,
    snippet: cleanText(it.snippet || '', 260),
    source: lang === 'pt' ? 'wikipedia' : 'wikipedia-en'
  })).filter((x) => x.title && x.url);
}

async function searchWikidata(q, opts) {
  const url = `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(q)}&language=pt&uselang=pt&format=json&limit=4`;
  const data = await fetchOpenApiJson(url, opts);
  const items = data && Array.isArray(data.search) ? data.search : [];
  return items
    .filter((it) => it && it.id && it.label && it.description)
    .map((it) => ({
      title: `${cleanText(it.label, 100)} — Wikidata`,
      url: `https://www.wikidata.org/wiki/${encodeURIComponent(it.id)}`,
      snippet: cleanText(`${it.description}${Array.isArray(it.aliases) && it.aliases.length ? ' (também conhecido como: ' + it.aliases.slice(0, 3).join(', ') + ')' : ''}`, 240),
      source: 'wikidata'
    }));
}

async function searchWikibooksAndWiktionary(q, opts) {
  const [booksData, dictData] = await Promise.all([
    fetchOpenApiJson(`https://pt.wikibooks.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&utf8=&format=json&srlimit=3`, opts),
    fetchOpenApiJson(`https://pt.wiktionary.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&utf8=&format=json&srlimit=2`, opts)
  ]);
  const out = [];
  const books = booksData && booksData.query && Array.isArray(booksData.query.search) ? booksData.query.search : [];
  for (const it of books) {
    out.push({
      title: `${cleanText(it.title, 120)} — Wikilivros`,
      url: `https://pt.wikibooks.org/wiki/${encodeURIComponent(String(it.title || '').replace(/\s+/g, '_'))}`,
      snippet: cleanText(it.snippet || '', 240),
      source: 'wikibooks'
    });
  }
  const defs = dictData && dictData.query && Array.isArray(dictData.query.search) ? dictData.query.search : [];
  for (const it of defs) {
    out.push({
      title: `${cleanText(it.title, 100)} — Wikcionário`,
      url: `https://pt.wiktionary.org/wiki/${encodeURIComponent(String(it.title || '').replace(/\s+/g, '_'))}`,
      snippet: cleanText(it.snippet || '', 240),
      source: 'wiktionary'
    });
  }
  return out;
}

async function searchStackOverflow(q, opts) {
  const url = `https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&q=${encodeURIComponent(q)}&site=stackoverflow&pagesize=5`;
  const data = await fetchOpenApiJson(url, opts);
  const items = data && Array.isArray(data.items) ? data.items : [];
  return items
    .filter((it) => it && it.link && it.title)
    .map((it) => {
      const tags = Array.isArray(it.tags) ? it.tags.slice(0, 4).join(', ') : '';
      const meta = [
        typeof it.score === 'number' ? `${it.score} votos` : '',
        typeof it.answer_count === 'number' ? `${it.answer_count} respostas` : '',
        it.is_answered ? 'respondida' : '',
        tags ? `tags: ${tags}` : ''
      ].filter(Boolean).join(' · ');
      return {
        title: `${cleanText(it.title, 130)} — Stack Overflow`,
        url: String(it.link),
        snippet: cleanText(meta || 'Discussão técnica no Stack Overflow.', 240),
        source: 'stackoverflow'
      };
    });
}

async function searchGitHubRepos(q, opts) {
  const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&per_page=5&sort=stars`;
  const data = await fetchOpenApiJson(url, opts);
  const items = data && Array.isArray(data.items) ? data.items : [];
  return items
    .filter((it) => it && it.html_url && it.full_name)
    .map((it) => {
      const stars = typeof it.stargazers_count === 'number' ? `★ ${it.stargazers_count.toLocaleString('pt-BR')}` : '';
      const lang = it.language ? `[${it.language}]` : '';
      const desc = cleanText(it.description || 'Repositório open-source no GitHub.', 200);
      return {
        title: `${cleanText(it.full_name, 100)} ${lang} — GitHub`.replace(/\s+/g, ' ').trim(),
        url: String(it.html_url),
        snippet: cleanText(`${stars ? stars + ' · ' : ''}${desc}`, 250),
        source: 'github'
      };
    });
}

async function searchMdnDocs(q, opts) {
  const url = `https://developer.mozilla.org/api/v1/search?q=${encodeURIComponent(q)}&size=4`;
  const data = await fetchOpenApiJson(url, opts);
  const docs = data && Array.isArray(data.documents) ? data.documents : [];
  return docs
    .filter((d) => d && d.mdn_url && d.title)
    .map((d) => ({
      title: `${cleanText(d.title, 120)} — MDN Web Docs`,
      url: `https://developer.mozilla.org${d.mdn_url}`,
      snippet: cleanText(d.summary || '', 250),
      source: 'mdn'
    }));
}

async function searchHackerNews(q, opts) {
  const url = `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(q)}&tags=story&hitsPerPage=4`;
  const data = await fetchOpenApiJson(url, opts);
  const hits = data && Array.isArray(data.hits) ? data.hits : [];
  return hits
    .filter((h) => h && (h.url || h.objectID) && h.title)
    .map((h) => ({
      title: cleanText(h.title, 130),
      url: String(h.url || `https://news.ycombinator.com/item?id=${h.objectID}`),
      snippet: cleanText(`Artigo em destaque na comunidade tech (${h.points || 0} pontos, ${h.num_comments || 0} comentários).`, 220),
      source: 'hackernews'
    }));
}

async function searchOpenAlex(q, opts) {
  const url = `https://api.openalex.org/works?search=${encodeURIComponent(q)}&per-page=5&select=id,doi,title,publication_year,cited_by_count,primary_location,authorships,abstract_inverted_index`;
  const data = await fetchOpenApiJson(url, opts);
  const works = data && Array.isArray(data.results) ? data.results : [];
  return works
    .filter((w) => w && w.title)
    .map((w) => {
      const landing = w.primary_location && w.primary_location.landing_page_url;
      const pdfUrl = w.primary_location && w.primary_location.pdf_url;
      const urlFinal = landing || pdfUrl || w.doi || w.id;
      if (!urlFinal || !/^https?:\/\//i.test(urlFinal)) return null;
      const authors = Array.isArray(w.authorships)
        ? w.authorships.slice(0, 2).map((a) => a && a.author && a.author.display_name).filter(Boolean).join(', ')
        : '';
      const meta = [
        w.publication_year ? `(${w.publication_year})` : '',
        authors,
        typeof w.cited_by_count === 'number' && w.cited_by_count > 0 ? `${w.cited_by_count} citações` : ''
      ].filter(Boolean).join(' · ');
      const abs = reconstructOpenAlexAbstract(w.abstract_inverted_index);
      return {
        title: cleanText(w.title, 140),
        url: String(urlFinal),
        snippet: cleanText([meta, abs].filter(Boolean).join(' — ') || 'Artigo científico indexado no OpenAlex.', 260),
        source: 'openalex'
      };
    })
    .filter(Boolean);
}

async function searchOpenLibrary(q, opts) {
  const url = `https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&limit=4&fields=key,title,author_name,first_publish_year`;
  const data = await fetchOpenApiJson(url, opts);
  const docs = data && Array.isArray(data.docs) ? data.docs : [];
  return docs
    .filter((d) => d && d.key && d.title)
    .map((d) => {
      const authors = Array.isArray(d.author_name) ? d.author_name.slice(0, 2).join(', ') : '';
      const year = d.first_publish_year ? `(${d.first_publish_year})` : '';
      return {
        title: `${cleanText(d.title, 120)} ${year} — Open Library`.replace(/\s+/g, ' ').trim(),
        url: `https://openlibrary.org${d.key}`,
        snippet: cleanText(`Livro${authors ? ' de ' + authors : ''}${year ? ' ' + year : ''} no catálogo aberto Open Library.`, 220),
        source: 'openlibrary'
      };
    });
}

async function searchOpenKnowledgeApis(query, { timeoutMs = 1750, agent = undefined } = {}) {
  const q = String(query || '').trim();
  if (!q || q.length < 2) return [];
  const opts = { timeoutMs, agent };

  const tech = isTechQuery(q);
  const academic = isAcademicOrReferenceQuery(q);
  const guide = isGuideOrDefinitionQuery(q);

  const qLow = q.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const OPEN_STOP = new Set(['que', 'tem', 'ter', 'pra', 'pro', 'por', 'com', 'sem', 'uma', 'uns', 'umas', 'dos', 'das', 'nos', 'nas', 'num', 'como', 'onde', 'quando', 'quem', 'qual', 'quais', 'para', 'sobre', 'hoje', 'agora', 'aqui', 'isso', 'esse', 'essa', 'mais', 'menos', 'muito', 'tudo', 'todo', 'toda', 'vai', 'vou', 'foi', 'sao', 'ser', 'nao', 'sim', 'the', 'and', 'for', 'with', 'what', 'how', 'today', 'news']);
  const meaningfulTokens = qLow.split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !OPEN_STOP.has(w));
  if (meaningfulTokens.length === 0) return [];

  const tasks = [
    searchWikipediaLang(q, 'pt', 6, opts),
    searchWikidata(q, opts)
  ];

  if (tech) {
    tasks.push(
      searchStackOverflow(q, opts),
      searchGitHubRepos(q, opts),
      searchMdnDocs(q, opts),
      searchHackerNews(q, opts),
      searchWikipediaLang(q, 'en', 3, opts)
    );
  }
  if (academic) {
    tasks.push(
      searchOpenAlex(q, { timeoutMs: Math.min(timeoutMs + 250, 2000), agent }),
      searchOpenLibrary(q, opts)
    );
    if (!tech) tasks.push(searchWikipediaLang(q, 'en', 3, opts));
  }
  if (guide) {
    tasks.push(searchWikibooksAndWiktionary(q, opts));
  }

  const settled = await Promise.allSettled(tasks);
  const hasPtWiki = settled[0] && settled[0].status === 'fulfilled' && Array.isArray(settled[0].value) && settled[0].value.length > 0;
  // Só consulta Wikipedia EN como último recurso se a PT-BR não retornar nada (evita poluir resultados em português)
  if (!tech && !academic && !hasPtWiki) {
    try {
      const enFallback = await searchWikipediaLang(q, 'en', 2, { timeoutMs: Math.min(timeoutMs, 1400), agent });
      if (Array.isArray(enFallback) && enFallback.length > 0) {
        settled.push({ status: 'fulfilled', value: enFallback });
      }
    } catch (e) {}
  }
  const merged = [];
  const seen = new Set();
  for (const res of settled) {
    if (res.status !== 'fulfilled' || !Array.isArray(res.value)) continue;
    for (const item of res.value) {
      if (!item || !item.url || !item.title) continue;
      const key = String(item.url).toLowerCase().replace(/\/$/, '');
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(item);
    }
  }
  return merged;
}

module.exports = {
  searchOpenKnowledgeApis,
  isTechQuery,
  isAcademicOrReferenceQuery,
  isGuideOrDefinitionQuery
};
