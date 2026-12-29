'use strict';

/**
 * Papaléguas Independent Web Crawler (main/ppl-web-crawler.js)
 * ------------------------------------------------------------
 * Descobre e indexa páginas públicas da Web e da rede Tor de forma 100%
 * AUTÔNOMA, usando apenas feeds RSS/Atom públicos, Wikipédia aleatória PT-BR
 * e portais-semente curados.
 *
 * GARANTIAS:
 * - ZERO leitura de pesquisas ou histórico de navegação do usuário.
 * - ZERO gravação de IPs ou dados pessoais em disco.
 * - Gate anti-spam / anti-adulto / anti-Cloudflare / anti-Special:Search ANTES de indexar.
 * - Polidez por host (cooldown >= 30s, máx. 20 URLs/domínio na fila) e freio de CPU.
 * - Roteamento fail-closed pela camada segura do servidor (WARP/Tor).
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

let knowledgeGate = null;
try { knowledgeGate = require('../niara/core/ppl-knowledge-gate'); } catch (e) {}

const STATE_PATH = path.join(__dirname, '..', 'papaleguas', 'data', 'ppl_crawler_state.json');

// Seeds públicos independentes (zero vínculo com buscas de usuários)
const PUBLIC_RSS_FEEDS = [
  // Notícias & Brasil
  'https://g1.globo.com/rss/g1/',
  'https://feeds.folha.uol.com.br/emcimadahora/rss091.xml',
  'https://rss.uol.com.br/feed/noticias.xml',
  'https://feeds.bbci.co.uk/portuguese/rss.xml',
  'https://agenciabrasil.ebc.com.br/rss/ultimasnoticias/feed.xml',
  // Tecnologia & Programação
  'https://tecnoblog.net/feed/',
  'https://canaltech.com.br/rss/',
  'https://www.tabnews.com.br/recentes/rss',
  'https://dev.to/feed',
  'https://hnrss.org/frontpage',
  // Ciência & Cultura
  'https://revistapesquisa.fapesp.br/feed/',
  'https://www.omelete.com.br/rss/',
  // Economia & Esportes
  'https://www.infomoney.com.br/feed/',
  'https://exame.com/feed/',
  'https://ge.globo.com/rss/ge/'
];

const PUBLIC_SEED_PAGES = [
  'https://pt.wikipedia.org/wiki/Wikip%C3%A9dia:P%C3%A1gina_principal',
  'https://www.brasilescola.uol.com.br/',
  'https://www.todamateria.com.br/',
  'https://www.gov.br/pt-br/noticias',
  'https://www.tudogostoso.com.br/',
  'https://developer.mozilla.org/pt-BR/docs/Web',
  'https://www.techtudo.com.br/',
  'https://canaltech.com.br/',
  'https://g1.globo.com/'
];

const PUBLIC_SITEMAPS = [
  'https://tecnoblog.net/sitemap_index.xml',
  'https://canaltech.com.br/sitemap.xml',
  'https://revistapesquisa.fapesp.br/sitemap_index.xml',
  'https://www.todamateria.com.br/sitemap.xml'
];

const WIKI_RANDOM_API = 'https://pt.wikipedia.org/api/rest_v1/page/random/summary';

const ADULT_OR_SPAM_HOST_RE = /\b(xvideos|xnxx|pornhub|redtube|xhamster|youporn|brazzers|spankbang|eporner|chaturbate|stripchat|cam4|bongacams|porno|pornografia|putaria|hentai|av4|escort|bet365|blaze\.com|fortune\s*tiger|tigrinho|cassino|casino|aposta|apostas)\b/i;
const BAD_URL_EXT_RE = /\.(?:jpg|jpeg|png|gif|webp|svg|ico|bmp|tiff|mp4|webm|mkv|avi|mov|mp3|ogg|wav|flac|m4a|zip|rar|7z|tar|gz|exe|apk|dmg|iso|deb|rpm|bin|msi|woff|woff2|ttf|otf|css|js|mjs|json|xml|map|rss|atom)(?:[?#]|$)/i;
const BAD_URL_PATH_RE = /(?:\/special:(?:search|userlogin|createaccount|random|export|watchlist)|\/wp-login|\/wp-admin|\/login\b|\/signin\b|\/signup\b|\/register\b|\/logout\b|\/cart\b|\/checkout\b|\/carrinho\b|\/minha-conta\b|\/account\b|\/my-account\b|\/search(?:\/|\?|$)|\/busca(?:\/|\?|$)|\/pesquisa\?|\?(?:.*&)?(?:s|q|query|search|replytocom|share|fbclid|gclid)=|\/intent\/tweet|\/sharer\.php|\/share\?|\/feed\/?$|\.rss$)/i;
const BLOCKED_HOSTS_RE = /(^|\.)(facebook\.com|instagram\.com|twitter\.com|x\.com|tiktok\.com|pinterest\.|linkedin\.com|t\.me|whatsapp\.com|accounts\.google\.com|doubleclick\.net|googlesyndication\.com|googletagmanager\.com|google-analytics\.com|adservice\.google\.|amzn\.to|bit\.ly|tinyurl\.com|t\.co|youtu\.be|youtube\.com|vimeo\.com|spotify\.com)$/i;
const BAD_TITLE_RE = /^(403|404|500|502|503|error|erro|not found|p[aá]gina n[aã]o encontrada|access denied|acesso negado|attention required|just a moment|checking your browser|cloudflare|captcha|verify you are human|resultados da pesquisa|search results|sign in|login|entrar|fazer login)\b/i;

const MAX_QUEUE_SIZE = 600;
const MAX_VISITED_SIZE = 6000;
const MAX_PER_HOST_IN_QUEUE = 20;
const HOST_COOLDOWN_MS = 30 * 1000;
const CRAWL_INTERVAL_MS = 18 * 1000;
const FEED_INTERVAL_MS = 10 * 60 * 1000;

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => {
      const code = parseInt(h, 16);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    });
}

function cleanText(raw, maxLen = 320) {
  const s = decodeHtmlEntities(
    String(raw || '')
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
  return s.length <= maxLen ? s : (s.slice(0, maxLen - 1).trimEnd() + '…');
}

function normalizeUrlKey(url) {
  try {
    const u = new URL(url);
    u.hash = '';
    const host = u.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
    const p = u.pathname.replace(/\/+$/, '') || '/';
    return `${host}${p}`;
  } catch (e) {
    return '';
  }
}

function extractHost(url) {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch (e) { return ''; }
}

function isCrawlableUrl(rawUrl, nativeCore = null) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  let u;
  try { u = new URL(rawUrl.trim()); } catch (e) { return false; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  const host = u.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local')) return false;
  if (BLOCKED_HOSTS_RE.test(host)) return false;
  if (ADULT_OR_SPAM_HOST_RE.test(host)) return false;
  if (nativeCore && typeof nativeCore.isPrivateOrLocalHost === 'function' && nativeCore.isPrivateOrLocalHost(host)) return false;
  if (nativeCore && typeof nativeCore.isTrackerOrAd === 'function' && nativeCore.isTrackerOrAd(u.href)) return false;
  const full = u.pathname + u.search;
  if (BAD_URL_EXT_RE.test(u.pathname)) return false;
  if (BAD_URL_PATH_RE.test(full)) return false;
  if (ADULT_OR_SPAM_HOST_RE.test(full)) return false;
  if (knowledgeGate && typeof knowledgeGate.isSpamOrUnsafeTopic === 'function' && knowledgeGate.isSpamOrUnsafeTopic(full, u.href)) {
    return false;
  }
  return true;
}

function isCleanIndexedDoc(url, title, snippet) {
  const t = cleanText(title, 180);
  const s = cleanText(snippet, 420);
  if (t.length < 6 || t.length > 180) return false;
  if (s.length < 24) return false;
  if (BAD_TITLE_RE.test(t)) return false;
  if ((t.match(/\uFFFD/g) || []).length >= 2) return false;
  if (ADULT_OR_SPAM_HOST_RE.test(`${url} ${t} ${s}`)) return false;
  if (/special:search|resultados da pesquisa de/i.test(`${url} ${t}`)) return false;
  if (knowledgeGate && typeof knowledgeGate.isSpamOrUnsafeTopic === 'function') {
    if (knowledgeGate.isSpamOrUnsafeTopic(`${t} ${s}`, url)) return false;
  }
  return true;
}

function parseRssOrAtomItems(xmlText, feedUrl) {
  const xml = String(xmlText || '');
  const items = [];
  const blocks = xml.match(/<(?:item|entry)\b[\s\S]*?<\/(?:item|entry)>/gi) || [];
  for (const block of blocks.slice(0, 25)) {
    const tMatch = block.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
    const lMatch = block.match(/<link\b[^>]*href=["']([^"']+)["']/i) || block.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i);
    const dMatch = block.match(/<(?:description|summary|content)\b[^>]*>([\s\S]*?)<\/(?:description|summary|content)>/i);
    const dtMatch = block.match(/<(?:pubDate|published|updated)\b[^>]*>([\s\S]*?)<\/(?:pubDate|published|updated)>/i);
    let url = lMatch ? decodeHtmlEntities(lMatch[1]).trim() : '';
    if (url && !/^https?:\/\//i.test(url)) {
      try { url = new URL(url, feedUrl).href; } catch (e) { url = ''; }
    }
    const title = cleanText(tMatch ? tMatch[1] : '', 160);
    const snippet = cleanText(dMatch ? dMatch[1] : '', 380);
    const date = cleanText(dtMatch ? dtMatch[1] : '', 60);
    if (url && title) items.push({ url, title, snippet, date });
  }
  return items;
}

function parseHtmlPageLight(htmlText, baseUrl) {
  const html = String(htmlText || '').slice(0, 350000);
  const tMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const ogTMatch = html.match(/<meta\b[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i);
  const descMatch = html.match(/<meta\b[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i)
    || html.match(/<meta\b[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i)
    || html.match(/<meta\b[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i);
  const title = cleanText(tMatch ? tMatch[1] : (ogTMatch ? ogTMatch[1] : ''), 160);
  let snippet = cleanText(descMatch ? descMatch[1] : '', 380);
  if (snippet.length < 30) {
    const pMatches = html.match(/<p\b[^>]*>[\s\S]{40,500}?<\/p>/gi) || [];
    const joined = pMatches.slice(0, 3).map((p) => cleanText(p, 200)).filter((p) => p.length >= 35).join(' ');
    if (joined.length >= 30) snippet = joined.slice(0, 380);
  }
  const links = [];
  const onionLinks = [];
  const seenLocal = new Set();
  const hrefRe = /<a\b[^>]+href=["']([^"'#]+)["']/gi;
  let m;
  while ((m = hrefRe.exec(html)) && (links.length < 30 || onionLinks.length < 6)) {
    const raw = decodeHtmlEntities(m[1]).trim();
    if (!raw || /^(?:javascript|mailto|tel|data):/i.test(raw)) continue;
    let abs = '';
    try { abs = new URL(raw, baseUrl).href; } catch (e) { continue; }
    if (!/^https?:\/\//i.test(abs)) continue;
    if (seenLocal.has(abs)) continue;
    seenLocal.add(abs);
    if (/\.onion(?:\/|$)/i.test(abs)) {
      if (onionLinks.length < 6) onionLinks.push(abs);
    } else if (links.length < 30) {
      links.push(abs);
    }
  }
  return { title, snippet, links, onionLinks };
}

function parseSitemapUrls(xmlText, limit = 24) {
  const xml = String(xmlText || '').slice(0, 500000);
  const out = [];
  const seen = new Set();
  const locRe = /<loc\b[^>]*>([\s\S]*?)<\/loc>/gi;
  let m;
  while ((m = locRe.exec(xml)) && out.length < limit) {
    const raw = decodeHtmlEntities(m[1]).trim();
    if (!/^https?:\/\//i.test(raw) || seen.has(raw)) continue;
    // Ignora links para sub-sitemaps .xml na lista de páginas finais
    if (/\.xml(?:\.gz)?(?:[?#]|$)/i.test(raw)) continue;
    seen.add(raw);
    out.push(raw);
  }
  return out;
}

function createPplWebCrawler(deps = {}) {
  const fetchText = deps.fetchText;
  const nativeCore = deps.nativeCore;
  const shouldUseTor = typeof deps.shouldUseTor === 'function' ? deps.shouldUseTor : () => true;
  const isEnabled = typeof deps.isEnabled === 'function' ? deps.isEnabled : () => process.env.PPL_CRAWLER !== '0';

  const queue = [];
  const hostQueuedCounts = new Map();
  const hostLastCrawlAt = new Map();
  const hostFailCounts = new Map();
  const hostBackoffUntil = new Map();
  const visited = new Set();
  let crawlTimer = null;
  let feedTimer = null;
  let bootTimer = null;
  let isCrawling = false;
  let isHarvesting = false;
  let saveTimer = null;
  let feedCursor = 0;
  let sitemapCursor = 0;

  let stats = {
    discoveredTotal: 0,
    indexedTotal: 0,
    rejectedSpamTotal: 0,
    feedsHarvestedTotal: 0,
    sitemapsHarvestedTotal: 0,
    fetchErrorsTotal: 0,
    lastRunAt: '',
    lastFeedAt: '',
    lastIndexedUrl: '',
    lastIndexedTitle: ''
  };

  try {
    if (fs.existsSync(STATE_PATH)) {
      const saved = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
      if (saved && typeof saved === 'object') {
        stats = Object.assign(stats, {
          discoveredTotal: Number(saved.discoveredTotal) || 0,
          indexedTotal: Number(saved.indexedTotal) || 0,
          rejectedSpamTotal: Number(saved.rejectedSpamTotal) || 0,
          feedsHarvestedTotal: Number(saved.feedsHarvestedTotal) || 0,
          sitemapsHarvestedTotal: Number(saved.sitemapsHarvestedTotal) || 0,
          fetchErrorsTotal: Number(saved.fetchErrorsTotal) || 0,
          lastRunAt: String(saved.lastRunAt || ''),
          lastFeedAt: String(saved.lastFeedAt || ''),
          lastIndexedUrl: String(saved.lastIndexedUrl || ''),
          lastIndexedTitle: String(saved.lastIndexedTitle || '')
        });
        if (Array.isArray(saved.visitedKeys)) {
          for (const k of saved.visitedKeys.slice(-3000)) {
            if (typeof k === 'string' && k) visited.add(k);
          }
        }
        if (Array.isArray(saved.pendingQueue)) {
          for (const entry of saved.pendingQueue.slice(0, 300)) {
            if (!entry || typeof entry.url !== 'string') continue;
            if (!isCrawlableUrl(entry.url, nativeCore)) continue;
            const host = extractHost(entry.url);
            if (!host) continue;
            const used = hostQueuedCounts.get(host) || 0;
            if (used >= MAX_PER_HOST_IN_QUEUE) continue;
            hostQueuedCounts.set(host, used + 1);
            queue.push({ url: entry.url, host, originTag: String(entry.originTag || 'restored') });
          }
        }
      }
    }
  } catch (e) {}

  function scheduleSaveState() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      try {
        const dir = path.dirname(STATE_PATH);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        // Persiste snapshot compacto da fila + visited (sem queries nem IPs de usuários)
        fs.writeFileSync(STATE_PATH, JSON.stringify({
          ...stats,
          queueLength: queue.length,
          uniqueHostsInQueue: hostQueuedCounts.size,
          pendingQueue: queue.slice(0, 300).map((q) => ({ url: q.url, originTag: q.originTag })),
          visitedKeys: Array.from(visited).slice(-3000),
          updatedAt: new Date().toISOString()
        }, null, 2));
      } catch (e) {}
    }, 8000);
    if (typeof saveTimer.unref === 'function') saveTimer.unref();
  }

  function recordHostFailure(host) {
    if (!host) return;
    const fails = (hostFailCounts.get(host) || 0) + 1;
    hostFailCounts.set(host, fails);
    const backoffMs = fails >= 3 ? 2 * 60 * 60 * 1000 : (fails === 2 ? 60 * 60 * 1000 : 15 * 60 * 1000);
    hostBackoffUntil.set(host, Date.now() + backoffMs);
  }

  function recordHostSuccess(host) {
    if (!host) return;
    hostFailCounts.delete(host);
    hostBackoffUntil.delete(host);
  }

  function rememberVisited(key) {
    if (visited.size >= MAX_VISITED_SIZE) {
      const iter = visited.values();
      for (let i = 0; i < 800; i++) {
        const n = iter.next();
        if (n.done) break;
        visited.delete(n.value);
      }
    }
    visited.add(key);
  }

  function enqueueUrls(urls, originTag = 'crawler') {
    if (!Array.isArray(urls)) return 0;
    let added = 0;
    for (const raw of urls) {
      if (queue.length >= MAX_QUEUE_SIZE) break;
      if (!raw || typeof raw !== 'string') continue;
      const clean = (nativeCore && typeof nativeCore.stripTrackingParams === 'function')
        ? nativeCore.stripTrackingParams(raw.trim())
        : raw.trim();
      if (!isCrawlableUrl(clean, nativeCore)) continue;
      const key = normalizeUrlKey(clean);
      if (!key || visited.has(key)) continue;
      const host = extractHost(clean);
      const usedForHost = hostQueuedCounts.get(host) || 0;
      if (usedForHost >= MAX_PER_HOST_IN_QUEUE) continue;
      rememberVisited(key);
      hostQueuedCounts.set(host, usedForHost + 1);
      queue.push({ url: clean, host, originTag });
      stats.discoveredTotal++;
      added++;
    }
    return added;
  }

  function popNextPoliteUrl() {
    const now = Date.now();
    for (let i = 0; i < queue.length; i++) {
      const entry = queue[i];
      const backoff = hostBackoffUntil.get(entry.host) || 0;
      if (now < backoff) continue;
      const last = hostLastCrawlAt.get(entry.host) || 0;
      if ((now - last) >= HOST_COOLDOWN_MS) {
        queue.splice(i, 1);
        const cur = hostQueuedCounts.get(entry.host) || 1;
        if (cur <= 1) hostQueuedCounts.delete(entry.host);
        else hostQueuedCounts.set(entry.host, cur - 1);
        hostLastCrawlAt.set(entry.host, now);
        return entry;
      }
    }
    return null;
  }

  function safeIndexDoc(url, title, snippet, category = 'ppl-crawler') {
    if (!nativeCore || typeof nativeCore.indexDocument !== 'function') return false;
    if (!isCrawlableUrl(url, nativeCore) || !isCleanIndexedDoc(url, title, snippet)) {
      stats.rejectedSpamTotal++;
      return false;
    }
    const ok = Boolean(nativeCore.indexDocument(url, cleanText(title, 160), cleanText(snippet, 380), '', category));
    if (ok) {
      stats.indexedTotal++;
      stats.lastIndexedUrl = url;
      stats.lastIndexedTitle = cleanText(title, 120);
      scheduleSaveState();
    }
    return ok;
  }

  async function harvestFeedsBatch() {
    if (isHarvesting || !isEnabled() || typeof fetchText !== 'function') return { harvested: 0, indexed: 0 };
    if (os.loadavg()[0] > 3.2) return { harvested: 0, indexed: 0, skippedLoad: true };
    isHarvesting = true;
    let harvested = 0;
    let indexed = 0;
    const viaTor = Boolean(shouldUseTor());
    try {
      // Colhe 4 feeds RSS públicos em rodízio por ciclo (leve na CPU/rede)
      const batch = [];
      for (let i = 0; i < 4; i++) {
        batch.push(PUBLIC_RSS_FEEDS[(feedCursor + i) % PUBLIC_RSS_FEEDS.length]);
      }
      feedCursor = (feedCursor + 4) % PUBLIC_RSS_FEEDS.length;

      for (const feedUrl of batch) {
        try {
          const xml = await fetchText(feedUrl, { useTor: viaTor, timeoutMs: viaTor ? 9000 : 6500 });
          if (!xml || xml.length < 120) continue;
          const items = parseRssOrAtomItems(xml, feedUrl);
          if (!items.length) continue;
          harvested++;
          stats.feedsHarvestedTotal++;
          for (const it of items.slice(0, 12)) {
            if (safeIndexDoc(it.url, it.title, it.snippet, 'ppl-crawler-rss')) indexed++;
            enqueueUrls([it.url], 'rss');
          }
        } catch (e) {
          stats.fetchErrorsTotal++;
        }
      }

      // 3 artigos aleatórios reais da Wikipédia PT-BR (expansão enciclopédica sem depender de buscas)
      for (let i = 0; i < 3; i++) {
        try {
          const raw = await fetchText(WIKI_RANDOM_API, { useTor: viaTor, timeoutMs: viaTor ? 8000 : 5500 });
          if (!raw || raw.length < 60) continue;
          const data = JSON.parse(raw);
          const pageUrl = data && data.content_urls && data.content_urls.desktop && data.content_urls.desktop.page;
          const title = data && data.title;
          const extract = data && data.extract;
          if (pageUrl && title && extract && safeIndexDoc(pageUrl, title, extract, 'ppl-crawler-wiki')) {
            indexed++;
          }
        } catch (e) {}
      }

      // 1 sitemap XML público em rodízio (descoberta evergreen além de notícias)
      const smUrl = PUBLIC_SITEMAPS[sitemapCursor % PUBLIC_SITEMAPS.length];
      sitemapCursor = (sitemapCursor + 1) % PUBLIC_SITEMAPS.length;
      try {
        const smXml = await fetchText(smUrl, { useTor: viaTor, timeoutMs: viaTor ? 9000 : 6500 });
        if (smXml && smXml.length > 100) {
          const smLinks = parseSitemapUrls(smXml, 24);
          if (smLinks.length > 0) {
            stats.sitemapsHarvestedTotal++;
            enqueueUrls(smLinks, 'sitemap');
          }
        }
      } catch (e) {
        stats.fetchErrorsTotal++;
      }

      stats.lastFeedAt = new Date().toISOString();
      scheduleSaveState();
    } finally {
      isHarvesting = false;
    }
    return { harvested, indexed };
  }

  async function runCrawlStep() {
    if (isCrawling || !isEnabled() || typeof fetchText !== 'function') return { ok: false, reason: 'busy_or_disabled' };
    if (os.loadavg()[0] > 3.2) return { ok: false, reason: 'high_load' };
    if (queue.length < 20) enqueueUrls(PUBLIC_SEED_PAGES, 'seed');
    const target = popNextPoliteUrl();
    if (!target) return { ok: false, reason: 'cooldown_or_empty' };

    isCrawling = true;
    stats.lastRunAt = new Date().toISOString();
    const viaTor = Boolean(shouldUseTor());
    const isOnion = /\.onion(?:\/|$)/i.test(target.url);
    try {
      const html = await fetchText(target.url, { useTor: isOnion ? true : viaTor, timeoutMs: isOnion ? 12000 : 7000 });
      if (!html || html.length < 250) {
        recordHostFailure(target.host);
        return { ok: false, reason: 'empty_html' };
      }
      const parsed = parseHtmlPageLight(html, target.url);
      if (BAD_TITLE_RE.test(parsed.title || '')) {
        recordHostFailure(target.host);
        stats.rejectedSpamTotal++;
        return { ok: false, reason: 'blocked_title' };
      }
      recordHostSuccess(target.host);
      const indexed = safeIndexDoc(target.url, parsed.title, parsed.snippet, isOnion ? 'ppl-crawler-onion' : 'ppl-crawler');
      const queuedLinks = enqueueUrls(parsed.links.slice(0, 12), 'spider');
      if (isOnion || viaTor) {
        enqueueUrls(parsed.onionLinks.slice(0, 4), 'spider-onion');
      }
      scheduleSaveState();
      return { ok: true, url: target.url, indexed, queuedLinks };
    } catch (e) {
      recordHostFailure(target.host);
      stats.fetchErrorsTotal++;
      return { ok: false, reason: 'fetch_error' };
    } finally {
      isCrawling = false;
    }
  }

  function start() {
    enqueueUrls(PUBLIC_SEED_PAGES, 'seed');
    if (!crawlTimer) {
      crawlTimer = setInterval(() => { runCrawlStep().catch(() => {}); }, CRAWL_INTERVAL_MS);
      if (typeof crawlTimer.unref === 'function') crawlTimer.unref();
    }
    if (!feedTimer) {
      feedTimer = setInterval(() => { harvestFeedsBatch().catch(() => {}); }, FEED_INTERVAL_MS);
      if (typeof feedTimer.unref === 'function') feedTimer.unref();
    }
    if (!bootTimer) {
      bootTimer = setTimeout(() => { harvestFeedsBatch().catch(() => {}); }, 20000);
      if (typeof bootTimer.unref === 'function') bootTimer.unref();
    }
  }

  function stop() {
    if (crawlTimer) { clearInterval(crawlTimer); crawlTimer = null; }
    if (feedTimer) { clearInterval(feedTimer); feedTimer = null; }
    if (bootTimer) { clearTimeout(bootTimer); bootTimer = null; }
  }

  function getStatus() {
    const now = Date.now();
    let backedOffHostsCount = 0;
    for (const until of hostBackoffUntil.values()) {
      if (until > now) backedOffHostsCount++;
    }
    return {
      enabled: Boolean(isEnabled()),
      independentFromUserSearches: true,
      seedFeedsCount: PUBLIC_RSS_FEEDS.length,
      seedSitemapsCount: PUBLIC_SITEMAPS.length,
      seedPagesCount: PUBLIC_SEED_PAGES.length,
      queueLength: queue.length,
      visitedCount: visited.size,
      uniqueHostsInQueue: hostQueuedCounts.size,
      backedOffHostsCount,
      viaTor: Boolean(shouldUseTor()),
      ...stats
    };
  }

  return {
    start,
    stop,
    runCrawlStep,
    harvestFeedsBatch,
    getStatus,
    enqueueUrls,
    isCrawlableUrl: (u) => isCrawlableUrl(u, nativeCore),
    isCleanIndexedDoc,
    parseRssOrAtomItems,
    parseHtmlPageLight,
    parseSitemapUrls
  };
}

module.exports = {
  createPplWebCrawler,
  PUBLIC_RSS_FEEDS,
  PUBLIC_SITEMAPS,
  PUBLIC_SEED_PAGES,
  isCrawlableUrl,
  isCleanIndexedDoc,
  parseRssOrAtomItems,
  parseHtmlPageLight,
  parseSitemapUrls
};
