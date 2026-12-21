'use strict';
// =========================================================================
// PAPALÉGUAS - MÓDULO MODULAR DE ROTAS: SEO, PWA & FEEDS PÚBLICOS
// =========================================================================
// Responsável por /health, /manifest.json, /sw.js, /ads.txt, /sitemap.xml,
// /robots.txt, /llms.txt, /feed.xml e /feed.json.

const fs = require('fs');
const path = require('path');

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

  const loadLiveTrends = async () => {
    const cached = typeof getCachedGoogleTrends === 'function' ? getCachedGoogleTrends('BR') : [];
    if (Array.isArray(cached) && cached.length > 0) return cached;
    if (typeof ensureGoogleTrendsWarm === 'function') {
      try {
        const fresh = await ensureGoogleTrendsWarm('BR', 2200);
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
    res.writeHead(200, {
      'Content-Type': 'application/manifest+json; charset=utf-8',
      'Cache-Control': 'no-cache, must-revalidate',
      'Access-Control-Allow-Origin': '*'
    });
    const manifestPath = path.join(SRC_DIR, 'manifest.json');
    if (fs.existsSync(manifestPath)) {
      res.end(fs.readFileSync(manifestPath, 'utf8'));
    } else {
      res.end(JSON.stringify({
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
      }));
    }
    return true;
  }

  if (pathname === '/sw.js') {
    res.writeHead(200, {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Service-Worker-Allowed': '/',
      'Access-Control-Allow-Origin': '*'
    });
    const swPath = path.join(SRC_DIR, 'sw.js');
    if (fs.existsSync(swPath)) {
      res.end(fs.readFileSync(swPath, 'utf8'));
    } else {
      res.end("self.addEventListener('install', (e) => self.skipWaiting());\nself.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));\nself.addEventListener('fetch', (e) => {});\n");
    }
    return true;
  }

  if (pathname === '/ads.txt') {
    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
      'Access-Control-Allow-Origin': '*'
    });
    const adsTxtPath = path.join(SRC_DIR, 'ads.txt');
    if (fs.existsSync(adsTxtPath)) {
      res.end(fs.readFileSync(adsTxtPath, 'utf8'));
    } else {
      res.end('google.com, pub-5788322050130808, DIRECT, f08c47fec0942fa0\n');
    }
    return true;
  }

  if (pathname === '/sitemap.xml') {
    const sitemapPath = path.join(SRC_DIR, 'sitemap.xml');
    const trends = await loadLiveTrends();
    const todayIso = new Date().toISOString().slice(0, 10);
    let baseXml = '';
    try {
      baseXml = fs.readFileSync(sitemapPath, 'utf8');
    } catch (e) {
      baseXml = '';
    }
    if (!baseXml) {
      serveFileWithMemoryCache(req, res, sitemapPath, 'application/xml; charset=utf-8', 'public, max-age=1800', true);
      return true;
    }
    // Mantém todas as datas <lastmod> atualizadas dinamicamente para sinalizar frescor ao Googlebot
    let enrichedXml = baseXml.replace(/<lastmod>[^<]*<\/lastmod>/g, `<lastmod>${todayIso}</lastmod>`);
    if (Array.isArray(trends) && trends.length > 0) {
      const seenLocs = new Set();
      const trendUrls = [];
      for (const t of trends.slice(0, 25)) {
        const rawTitle = String(t && t.title || '').trim();
        if (!rawTitle) continue;
        const safeQ = encodeURIComponent(rawTitle);
        const loc = `https://papaleguas.app/baixatube?q=${safeQ}`;
        if (seenLocs.has(loc) || enrichedXml.includes(loc)) continue;
        seenLocs.add(loc);
        trendUrls.push(`  <url>\n    <loc>${loc}</loc>\n    <lastmod>${todayIso}</lastmod>\n    <changefreq>hourly</changefreq>\n    <priority>0.95</priority>\n  </url>`);
      }
      if (trendUrls.length > 0) {
        enrichedXml = enrichedXml.replace('</urlset>', `${trendUrls.join('\n')}\n</urlset>`);
      }
    }
    res.writeHead(200, {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=1800',
      'Access-Control-Allow-Origin': '*'
    });
    res.end(enrichedXml);
    return true;
  }

  if (pathname === '/robots.txt') {
    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
      'Access-Control-Allow-Origin': '*'
    });
    const robotsPath = path.join(SRC_DIR, 'robots.txt');
    if (fs.existsSync(robotsPath)) {
      res.end(fs.readFileSync(robotsPath, 'utf8'));
    } else {
      res.end('User-agent: *\nAllow: /proxy\nAllow: /proxy-base/\nDisallow: /search\nAllow: /\nSitemap: https://papaleguas.app/sitemap.xml\nSitemap: https://papaleguas.app/feed.xml\n');
    }
    return true;
  }

  if (pathname === '/llms.txt' || pathname === '/llms-full.txt') {
    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
      'Access-Control-Allow-Origin': '*'
    });
    const targetFile = pathname === '/llms-full.txt' ? 'llms-full.txt' : 'llms.txt';
    const llmsPath = path.join(SRC_DIR, targetFile);
    if (fs.existsSync(llmsPath)) {
      res.end(fs.readFileSync(llmsPath, 'utf8'));
    } else {
      res.end('# Papaléguas BaixaTube\nhttps://papaleguas.app/baixatube\n');
    }
    return true;
  }

  if (pathname === '/feed.xml' || pathname === '/rss.xml') {
    const trends = await loadLiveTrends();
    const buildDate = new Date().toUTCString();
    let itemsXml = '';
    if (Array.isArray(trends) && trends.length > 0) {
      itemsXml = trends.slice(0, 20).map((t) => {
        const safeTitle = escapeHtml(t.title);
        const safeUrl = `https://papaleguas.app/baixatube?q=${encodeURIComponent(t.title)}`;
        const safeTraffic = t.traffic ? ` (${escapeHtml(t.traffic)})` : '';
        const safeDesc = escapeHtml(`Assista vídeos sobre "${t.title}"${safeTraffic} no YouTube sem propaganda ou baixe vídeo em MP4 e áudio MP3 grátis no Papaléguas BaixaTube.`);
        return `    <item>\n      <title>${safeTitle}${safeTraffic} — Assistir Sem Propaganda e Baixar Vídeo | Papaléguas</title>\n      <link>${safeUrl}</link>\n      <guid isPermaLink="true">${safeUrl}</guid>\n      <pubDate>${buildDate}</pubDate>\n      <description>${safeDesc}</description>\n      <media:thumbnail url="https://papaleguas.app/og-banner.jpg"/>\n      <media:content url="${safeUrl}" medium="video"/>\n    </item>`;
      }).join('\n');
    }
    const rssXml = `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/" xmlns:atom="http://www.w3.org/2005/Atom">\n  <channel>\n    <title>Papaléguas — Baixar Vídeo do YouTube, Sem Propaganda, Filmes Online e Música Online</title>\n    <link>https://papaleguas.app/</link>\n    <description>Assuntos mais pesquisados hoje no Google Trends Brasil para assistir vídeo no YouTube sem propaganda, baixar vídeo do YouTube em MP4 e MP3, assistir filmes online grátis e ouvir música online no Papaléguas.</description>\n    <language>pt-BR</language>\n    <lastBuildDate>${buildDate}</lastBuildDate>\n    <atom:link href="https://papaleguas.app/feed.xml" rel="self" type="application/rss+xml"/>\n${itemsXml}\n  </channel>\n</rss>`;
    res.writeHead(200, {
      'Content-Type': 'application/rss+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=1800',
      'Access-Control-Allow-Origin': '*'
    });
    res.end(rssXml);
    return true;
  }

  if (pathname === '/feed.json' || pathname === '/api/feed.json') {
    const trends = await loadLiveTrends();
    const isoDate = new Date().toISOString();
    const items = (trends || []).slice(0, 20).map((t) => {
      const safeUrl = `https://papaleguas.app/baixatube?q=${encodeURIComponent(t.title)}`;
      const traffic = t.traffic ? ` (${t.traffic})` : '';
      return {
        id: safeUrl,
        url: safeUrl,
        title: `${t.title}${traffic} — Em Alta no Google Trends | Papaléguas`,
        content_html: `<p>Assista vídeos sobre <strong>${escapeHtml(t.title)}</strong> no YouTube sem propaganda ou baixe em MP4 e MP3 grátis no <a href="${safeUrl}">Papaléguas BaixaTube</a>. Confira também <a href="https://papaleguas.app/assistir-filmes-online">filmes online grátis</a> e <a href="https://papaleguas.app/musica-online">música online sem propaganda</a>.</p>`,
        image: 'https://papaleguas.app/og-banner.jpg',
        date_published: isoDate
      };
    });
    res.writeHead(200, {
      'Content-Type': 'application/feed+json; charset=utf-8',
      'Cache-Control': 'public, max-age=1800',
      'Access-Control-Allow-Origin': '*'
    });
    res.end(JSON.stringify({
      version: 'https://jsonfeed.org/version/1.1',
      title: 'Papaléguas — Baixar Vídeo YouTube, Sem Propaganda, Filmes Online e Música Online',
      home_page_url: 'https://papaleguas.app/',
      feed_url: 'https://papaleguas.app/feed.json',
      description: 'Feed em tempo real com os títulos do Google Trends Brasil para assistir vídeo no YouTube sem propaganda, baixar vídeo em MP4/MP3, assistir filmes online e ouvir música online no Papaléguas.',
      user_comment: 'Feed automatizado para buscadores, robôs, canais do Telegram, Discord e automações.',
      items
    }, null, 2));
    return true;
  }

  return false;
}

module.exports = { handlePublicMeta };
