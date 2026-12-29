'use strict';
// =========================================================================
// PAPALÉGUAS - MÓDULO MODULAR DE ROTAS: SEO, PWA & FEEDS PÚBLICOS
// =========================================================================
// Responsável por /health, /manifest.json, /sw.js, /ads.txt, /sitemap.xml,
// /robots.txt, /llms.txt, /feed.xml e /feed.json.

const fs = require('fs');
const path = require('path');
const { sendCompressed } = require('../compression');

const MAX_STATIC_FILE_CACHE = 24;
const MAX_FEED_CACHE_ENTRIES = 12;
const FEED_CACHE_TTL_MS = 60 * 1000;
const TRENDS_WARM_HARD_TIMEOUT_MS = 2600;

const staticFileCache = new Map();
const renderedFeedCache = new Map();
let trendsWarmInFlight = null;

function defaultEscapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function readStaticFileCached(filePath) {
  try {
    const stat = await fs.promises.stat(filePath);
    if (!stat.isFile()) return null;
    const cached = staticFileCache.get(filePath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return cached;
    }
    const content = await fs.promises.readFile(filePath, 'utf8');
    const entry = { mtimeMs: stat.mtimeMs, size: stat.size, content };
    if (staticFileCache.size >= MAX_STATIC_FILE_CACHE) {
      const oldestKey = staticFileCache.keys().next().value;
      if (oldestKey !== undefined) staticFileCache.delete(oldestKey);
    }
    staticFileCache.set(filePath, entry);
    return entry;
  } catch (e) {
    staticFileCache.delete(filePath);
    return null;
  }
}

function getTrendsFingerprint(trends) {
  if (!Array.isArray(trends) || trends.length === 0) return 'empty';
  return `${trends.length}:${trends.slice(0, 5).map((t) => `${String(t && t.title || '').trim()}:${String(t && t.traffic || '')}`).join('|')}`;
}

function getRenderedFeed(cacheKey) {
  const entry = renderedFeedCache.get(cacheKey);
  if (!entry) return null;
  if ((Date.now() - entry.ts) > FEED_CACHE_TTL_MS) {
    renderedFeedCache.delete(cacheKey);
    return null;
  }
  renderedFeedCache.delete(cacheKey);
  renderedFeedCache.set(cacheKey, entry);
  return entry.body;
}

function setRenderedFeed(cacheKey, body) {
  renderedFeedCache.delete(cacheKey);
  if (renderedFeedCache.size >= MAX_FEED_CACHE_ENTRIES) {
    const oldestKey = renderedFeedCache.keys().next().value;
    if (oldestKey !== undefined) renderedFeedCache.delete(oldestKey);
  }
  renderedFeedCache.set(cacheKey, { ts: Date.now(), body });
}

function clearSeoFeedsCaches() {
  staticFileCache.clear();
  renderedFeedCache.clear();
}

async function handlePublicMeta(req, res, ctx) {
  const {
    pathname,
    SRC_DIR,
    SERVER_BUILD_VERSION,
    isTorRoutingEnabled,
    getCachedGoogleTrends,
    ensureGoogleTrendsWarm,
    serveFileWithMemoryCache,
    escapeHtml
  } = ctx;
  const safeEscapeHtml = typeof escapeHtml === 'function' ? escapeHtml : defaultEscapeHtml;

  const loadLiveTrends = async () => {
    const cached = typeof getCachedGoogleTrends === 'function' ? getCachedGoogleTrends('BR') : [];
    if (Array.isArray(cached) && cached.length > 0) return cached;
    if (typeof ensureGoogleTrendsWarm === 'function') {
      if (!trendsWarmInFlight) {
        const timeoutMs = Number.isFinite(Number(ctx.trendsWarmTimeoutMs)) && Number(ctx.trendsWarmTimeoutMs) > 0
          ? Number(ctx.trendsWarmTimeoutMs)
          : TRENDS_WARM_HARD_TIMEOUT_MS;
        let timer = null;
        const warmPromise = Promise.race([
          Promise.resolve()
            .then(() => ensureGoogleTrendsWarm('BR', Math.min(2200, timeoutMs)))
            .catch(() => []),
          new Promise((resolve) => {
            timer = setTimeout(() => resolve([]), timeoutMs);
          })
        ]).finally(() => {
          if (timer) clearTimeout(timer);
          if (trendsWarmInFlight === warmPromise) trendsWarmInFlight = null;
        });
        trendsWarmInFlight = warmPromise;
      }
      try {
        const fresh = await trendsWarmInFlight;
        if (Array.isArray(fresh) && fresh.length > 0) return fresh;
      } catch (e) {}
    }
    return [];
  };

  if (pathname === '/health' || pathname === '/api/health') {
    const mem = process.memoryUsage();
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'Access-Control-Allow-Origin': '*'
    });
    res.end(JSON.stringify({
      status: 'ok',
      version: SERVER_BUILD_VERSION,
      uptimeSec: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
      memory: {
        rssMb: Math.round(mem.rss / 1024 / 1024),
        heapUsedMb: Math.round(mem.heapUsed / 1024 / 1024)
      },
      torActive: typeof isTorRoutingEnabled === 'function' ? isTorRoutingEnabled() : false,
      app: 'Papaleguas Browser & BaixaTube',
      officialDomain: 'https://papaleguas.app'
    }));
    return true;
  }

  if (pathname === '/manifest.json' || pathname === '/manifest.webmanifest') {
    const manifestPath = path.join(SRC_DIR, 'manifest.json');
    const cachedManifest = await readStaticFileCached(manifestPath);
    const body = cachedManifest ? cachedManifest.content : JSON.stringify({
      name: 'Papaléguas BaixaTube',
      short_name: 'Papaléguas',
      start_url: '/',
      id: '/',
      scope: '/',
      display: 'standalone',
      background_color: '#0b0d14',
      theme_color: '#0b0d14',
      icons: [
        { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: '/icon-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        { src: '/papaleguas_icon.png', sizes: '512x512', type: 'image/png', purpose: 'any' }
      ]
    });
    sendCompressed(req, res, 200, {
      'Content-Type': 'application/manifest+json; charset=utf-8',
      'Cache-Control': 'no-cache, must-revalidate',
      'Access-Control-Allow-Origin': '*'
    }, body);
    return true;
  }

  if (pathname === '/sw.js') {
    const swPath = path.join(SRC_DIR, 'sw.js');
    const cachedSw = await readStaticFileCached(swPath);
    const body = cachedSw
      ? cachedSw.content
      : "self.addEventListener('install', (e) => self.skipWaiting());\nself.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));\nself.addEventListener('fetch', (e) => {});\n";
    sendCompressed(req, res, 200, {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Service-Worker-Allowed': '/',
      'Access-Control-Allow-Origin': '*'
    }, body);
    return true;
  }

  if (pathname === '/ads.txt') {
    const adsTxtPath = path.join(SRC_DIR, 'ads.txt');
    const cachedAds = await readStaticFileCached(adsTxtPath);
    const body = cachedAds ? cachedAds.content : 'google.com, pub-5788322050130808, DIRECT, f08c47fec0942fa0\n';
    sendCompressed(req, res, 200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
      'Access-Control-Allow-Origin': '*'
    }, body);
    return true;
  }

  if (pathname === '/sitemap.xml') {
    const sitemapPath = path.join(SRC_DIR, 'sitemap.xml');
    const cachedBase = await readStaticFileCached(sitemapPath);
    const baseXml = cachedBase ? cachedBase.content : '';
    if (!baseXml) {
      serveFileWithMemoryCache(req, res, sitemapPath, 'application/xml; charset=utf-8', 'public, max-age=1800', true);
      return true;
    }
    const todayIso = new Date().toISOString().slice(0, 10);
    const cacheKey = `sitemap:${cachedBase.mtimeMs}:${todayIso}`;
    let enrichedXml = getRenderedFeed(cacheKey);
    if (!enrichedXml) {
      // Sitemap limpo apenas com URLs canônicas reais (sem buscas temporárias ?q= que causam thin content no Google)
      enrichedXml = baseXml.replace(/<lastmod>[^<]*<\/lastmod>/g, `<lastmod>${todayIso}</lastmod>`);
      setRenderedFeed(cacheKey, enrichedXml);
    }
    sendCompressed(req, res, 200, {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=1800',
      'Access-Control-Allow-Origin': '*'
    }, enrichedXml);
    return true;
  }

  if (pathname === '/robots.txt') {
    const robotsPath = path.join(SRC_DIR, 'robots.txt');
    const cachedRobots = await readStaticFileCached(robotsPath);
    const body = cachedRobots
      ? cachedRobots.content
      : 'User-agent: *\nAllow: /proxy\nAllow: /proxy-base/\nDisallow: /search\nAllow: /\nSitemap: https://papaleguas.app/sitemap.xml\nSitemap: https://papaleguas.app/feed.xml\n';
    sendCompressed(req, res, 200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
      'Access-Control-Allow-Origin': '*'
    }, body);
    return true;
  }

  if (pathname === '/llms.txt' || pathname === '/llms-full.txt') {
    const targetFile = pathname === '/llms-full.txt' ? 'llms-full.txt' : 'llms.txt';
    const llmsPath = path.join(SRC_DIR, targetFile);
    const cachedLlms = await readStaticFileCached(llmsPath);
    const body = cachedLlms ? cachedLlms.content : '# Papaléguas BaixaTube\nhttps://papaleguas.app/baixatube\n';
    sendCompressed(req, res, 200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
      'Access-Control-Allow-Origin': '*'
    }, body);
    return true;
  }

  if (pathname === '/feed.xml' || pathname === '/rss.xml') {
    const trends = await loadLiveTrends();
    const validTrends = (Array.isArray(trends) ? trends : []).filter((t) => t && String(t.title || '').trim());
    const todayIso = new Date().toISOString().slice(0, 10);
    const cacheKey = `feedxml:${todayIso}:${getTrendsFingerprint(validTrends)}`;
    let rssXml = getRenderedFeed(cacheKey);
    if (!rssXml) {
      const buildDate = new Date().toUTCString();
      let itemsXml = '';
      if (validTrends.length > 0) {
        itemsXml = validTrends.slice(0, 20).map((t) => {
          const cleanTitle = String(t.title).trim();
          const safeTitle = safeEscapeHtml(cleanTitle);
          const safeUrl = `https://papaleguas.app/baixatube?q=${encodeURIComponent(cleanTitle)}`;
          const safeTraffic = t.traffic ? ` (${safeEscapeHtml(t.traffic)})` : '';
          const safeDesc = safeEscapeHtml(`Assista vídeos sobre "${cleanTitle}"${safeTraffic} no YouTube sem propaganda ou baixe vídeo em MP4 e áudio MP3 grátis no Papaléguas BaixaTube.`);
          return `    <item>\n      <title>${safeTitle}${safeTraffic} — Assistir Sem Propaganda e Baixar Vídeo | Papaléguas</title>\n      <link>${safeUrl}</link>\n      <guid isPermaLink="true">${safeUrl}</guid>\n      <pubDate>${buildDate}</pubDate>\n      <description>${safeDesc}</description>\n      <media:thumbnail url="https://papaleguas.app/og-banner.jpg"/>\n      <media:content url="${safeUrl}" medium="video"/>\n    </item>`;
        }).join('\n');
      }
      rssXml = `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/" xmlns:atom="http://www.w3.org/2005/Atom">\n  <channel>\n    <title>Papaléguas — Baixar Vídeo do YouTube, Sem Propaganda, Filmes Online e Música Online</title>\n    <link>https://papaleguas.app/</link>\n    <description>Assuntos mais pesquisados hoje no Google Trends Brasil para assistir vídeo no YouTube sem propaganda, baixar vídeo do YouTube em MP4 e MP3, assistir filmes online grátis e ouvir música online no Papaléguas.</description>\n    <language>pt-BR</language>\n    <lastBuildDate>${buildDate}</lastBuildDate>\n    <atom:link href="https://papaleguas.app/feed.xml" rel="self" type="application/rss+xml"/>\n${itemsXml}\n  </channel>\n</rss>`;
      setRenderedFeed(cacheKey, rssXml);
    }
    sendCompressed(req, res, 200, {
      'Content-Type': 'application/rss+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=1800',
      'Access-Control-Allow-Origin': '*'
    }, rssXml);
    return true;
  }

  if (pathname === '/feed.json' || pathname === '/api/feed.json') {
    const trends = await loadLiveTrends();
    const validTrends = (Array.isArray(trends) ? trends : []).filter((t) => t && String(t.title || '').trim());
    const todayIso = new Date().toISOString().slice(0, 10);
    const cacheKey = `feedjson:${todayIso}:${getTrendsFingerprint(validTrends)}`;
    let feedJson = getRenderedFeed(cacheKey);
    if (!feedJson) {
      const isoDate = new Date().toISOString();
      const items = validTrends.slice(0, 20).map((t) => {
        const cleanTitle = String(t.title).trim();
        const safeUrl = `https://papaleguas.app/baixatube?q=${encodeURIComponent(cleanTitle)}`;
        const traffic = t.traffic ? ` (${t.traffic})` : '';
        return {
          id: safeUrl,
          url: safeUrl,
          title: `${cleanTitle}${traffic} — Em Alta no Google Trends | Papaléguas`,
          content_html: `<p>Assista vídeos sobre <strong>${safeEscapeHtml(cleanTitle)}</strong> no YouTube sem propaganda ou baixe em MP4 e MP3 grátis no <a href="${safeUrl}">Papaléguas BaixaTube</a>. Confira também <a href="https://papaleguas.app/assistir-filmes-online">filmes online grátis</a> e <a href="https://papaleguas.app/musica-online">música online sem propaganda</a>.</p>`,
          image: 'https://papaleguas.app/og-banner.jpg',
          date_published: isoDate
        };
      });
      feedJson = JSON.stringify({
        version: 'https://jsonfeed.org/version/1.1',
        title: 'Papaléguas — Baixar Vídeo YouTube, Sem Propaganda, Filmes Online e Música Online',
        home_page_url: 'https://papaleguas.app/',
        feed_url: 'https://papaleguas.app/feed.json',
        description: 'Feed em tempo real com os títulos do Google Trends Brasil para assistir vídeo no YouTube sem propaganda, baixar vídeo em MP4/MP3, assistir filmes online e ouvir música online no Papaléguas.',
        user_comment: 'Feed automatizado para buscadores, robôs, canais do Telegram, Discord e automações.',
        items
      }, null, 2);
      setRenderedFeed(cacheKey, feedJson);
    }
    sendCompressed(req, res, 200, {
      'Content-Type': 'application/feed+json; charset=utf-8',
      'Cache-Control': 'public, max-age=1800',
      'Access-Control-Allow-Origin': '*'
    }, feedJson);
    return true;
  }

  return false;
}

module.exports = { handlePublicMeta, clearSeoFeedsCaches };
