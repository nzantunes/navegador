'use strict';

// Helper compartilhado para artigos da ESPN (evita HTTP 202 AWS WAF no /proxy e enriquece resumo + foto HD no /api/latest-news).

const { createLruCache } = require('./lru-cache');

const articleCache = createLruCache({ maxEntries: 300, ttlMs: 30 * 60 * 1000 });
const negativeCache = createLruCache({ maxEntries: 200, ttlMs: 2 * 60 * 1000 });
const inFlight = new Map();

const ESPN_LOCALE_MAP = {
  'espn.com.br': { lang: 'pt', region: 'br' },
  'espn.com.ar': { lang: 'es', region: 'ar' },
  'espn.com.mx': { lang: 'es', region: 'mx' },
  'espn.com.co': { lang: 'es', region: 'co' },
  'espn.co.uk': { lang: 'en', region: 'gb' },
  'espn.com': { lang: 'en', region: 'us' }
};

function parseEspnArticleTarget(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const cfg = ESPN_LOCALE_MAP[host];
    if (!cfg) return null;
    const idM = u.pathname.match(/\/_\/id\/(\d+)/i);
    if (!idM || !idM[1]) return null;
    return { id: idM[1], lang: cfg.lang, region: cfg.region, host };
  } catch (e) {
    return null;
  }
}

async function fetchEspnPublicArticleData(rawUrl, options = {}) {
  const target = parseEspnArticleTarget(rawUrl);
  if (!target) return null;

  const cacheKey = `${target.lang}:${target.region}:${target.id}`;
  const cached = articleCache.get(cacheKey);
  if (cached) return cached;
  if (negativeCache.get(cacheKey)) return null;
  if (inFlight.has(cacheKey)) return inFlight.get(cacheKey);

  const fetchImpl = (options && typeof options.fetchImpl === 'function')
    ? options.fetchImpl
    : (typeof fetch === 'function' ? fetch : null);
  if (!fetchImpl) return null;

  const timeoutMs = Math.max(1200, Math.min(7000, Number(options && options.timeoutMs) || 3500));
  const externalSignal = options && options.signal;

  const job = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => { try { controller.abort(); } catch (e) {} }, timeoutMs);
    if (timer.unref) timer.unref();
    const onExtAbort = () => { try { controller.abort(); } catch (e) {} };
    if (externalSignal && typeof externalSignal.addEventListener === 'function') {
      if (externalSignal.aborted) { clearTimeout(timer); return null; }
      externalSignal.addEventListener('abort', onExtAbort, { once: true });
    }

    try {
      const apiUrl = `https://now.core.api.espn.com/v1/sports/news/${encodeURIComponent(target.id)}?lang=${target.lang}&region=${target.region}`;
      const resp = await fetchImpl(apiUrl, {
        headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json' },
        signal: controller.signal
      });
      if (!resp || !resp.ok) {
        if (resp && resp.status === 404) negativeCache.set(cacheKey, true);
        return null;
      }
      const data = await resp.json();
      const item = data && Array.isArray(data.headlines) ? data.headlines[0] : null;
      if (!item) {
        negativeCache.set(cacheKey, true);
        return null;
      }
      const imgs = Array.isArray(item.images) ? item.images : [];
      const bestImg = imgs.find((im) => im && im.type === 'header' && im.url) || imgs.find((im) => im && im.url) || null;
      const result = {
        id: target.id,
        host: target.host,
        headline: String(item.headline || item.title || '').trim(),
        description: String(item.description || '').trim(),
        storyHtml: String(item.story || '').trim(),
        image: bestImg && /^https?:\/\//i.test(String(bestImg.url)) ? String(bestImg.url).trim() : '',
        imageCaption: bestImg && bestImg.caption ? String(bestImg.caption).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : '',
        byline: String(item.byline || '').trim(),
        published: String(item.published || item.originallyPosted || '').trim(),
        canonicalUrl: String((item.links && item.links.web && item.links.web.href) || rawUrl || '').trim()
      };
      if (!result.headline && !result.storyHtml) {
        negativeCache.set(cacheKey, true);
        return null;
      }
      articleCache.set(cacheKey, result);
      return result;
    } catch (e) {
      return null;
    } finally {
      clearTimeout(timer);
      if (externalSignal && typeof externalSignal.removeEventListener === 'function') {
        externalSignal.removeEventListener('abort', onExtAbort);
      }
      inFlight.delete(cacheKey);
    }
  })();

  inFlight.set(cacheKey, job);
  return job;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeStoryHtml(rawHtml) {
  let out = String(rawHtml || '');
  out = out.replace(/<(script|iframe|style|object|embed|form|input|button|textarea|select)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  out = out.replace(/<(script|iframe|style|object|embed|input|link|meta)\b[^>]*\/?>/gi, '');
  out = out.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  out = out.replace(/\b(href|src)\s*=\s*(["'])\s*javascript:[\s\S]*?\2/gi, '$1="#"');
  out = out.replace(/<a\b(?![^>]*\brel=)[^>]*>/gi, (m) => m.replace(/>$/, ' target="_blank" rel="noopener noreferrer">'));
  return out;
}

function formatDatePt(iso) {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  try {
    return new Date(ms).toLocaleString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch (e) {
    return '';
  }
}

function buildEspnReaderHtml(article, originalUrl = '') {
  const art = article || {};
  const title = escapeHtml(art.headline || 'Matéria ESPN');
  const host = escapeHtml(art.host || 'espn.com.br');
  const desc = art.description ? `<p class="lead">${escapeHtml(art.description)}</p>` : '';
  const byline = art.byline ? `Por ${escapeHtml(art.byline)}` : '';
  const dateStr = escapeHtml(formatDatePt(art.published));
  const metaParts = [byline, dateStr].filter(Boolean).join(' • ');
  const imgBlock = art.image
    ? `<figure class="hero"><img src="${escapeHtml(art.image)}" alt="${title}" referrerpolicy="no-referrer">${art.imageCaption ? `<figcaption>${escapeHtml(art.imageCaption)}</figcaption>` : ''}</figure>`
    : '';
  const safeUrl = String(art.canonicalUrl || originalUrl || '').replace(/[\r\n"'<>]/g, '');
  const safeUrlJs = JSON.stringify(safeUrl);
  const bodyHtml = sanitizeStoryHtml(art.storyHtml || '');

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<title>${title} — ${host}</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; background: #090d16; color: #e2e8f0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.65; }
  .bar { position: sticky; top: 0; z-index: 20; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 10px 14px; background: rgba(15, 23, 42, 0.94); border-bottom: 1px solid rgba(56, 189, 248, 0.25); backdrop-filter: blur(8px); }
  .btn { background: #1e293b; color: #f8fafc; border: 1px solid rgba(148, 163, 184, 0.35); border-radius: 999px; padding: 7px 13px; font-size: 13px; font-weight: 600; cursor: pointer; text-decoration: none; white-space: nowrap; }
  .btn-primary { background: #0284c7; border-color: #38bdf8; }
  .badge { font-size: 12px; color: #38bdf8; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  main { max-width: 760px; margin: 0 auto; padding: 18px 16px 48px; }
  h1 { margin: 6px 0 10px; font-size: clamp(22px, 5vw, 32px); line-height: 1.24; color: #f8fafc; }
  .meta { font-size: 13px; color: #94a3b8; margin-bottom: 14px; }
  .lead { font-size: 17px; color: #cbd5e1; margin: 0 0 16px; font-weight: 500; }
  .hero { margin: 0 0 18px; }
  .hero img { width: 100%; height: auto; border-radius: 12px; display: block; background: #0f172a; }
  .hero figcaption { font-size: 12px; color: #94a3b8; margin-top: 6px; }
  article p { font-size: 16.5px; margin: 0 0 15px; color: #e2e8f0; }
  article h2, article h3 { color: #f8fafc; margin: 22px 0 10px; line-height: 1.3; }
  article a { color: #38bdf8; }
  article img { max-width: 100%; height: auto; border-radius: 10px; margin: 10px 0; }
  article blockquote { margin: 14px 0; padding: 10px 14px; border-left: 3px solid #38bdf8; background: rgba(15, 23, 42, 0.7); color: #cbd5e1; border-radius: 0 8px 8px 0; }
  article ul, article ol { padding-left: 20px; margin: 0 0 15px; }
  .note { margin-top: 26px; padding: 12px 14px; border-radius: 10px; background: rgba(30, 41, 59, 0.65); border: 1px solid rgba(56, 189, 248, 0.22); font-size: 13px; color: #94a3b8; }
</style>
</head>
<body>
  <header class="bar">
    <button type="button" class="btn" onclick="goBack()">← Voltar</button>
    <span class="badge">📖 Modo Leitura • ${host}</span>
    <button type="button" class="btn btn-primary" onclick="openOriginal()">↗️ Original</button>
  </header>
  <main>
    <h1>${title}</h1>
    ${metaParts ? `<div class="meta">${metaParts}</div>` : ''}
    ${desc}
    ${imgBlock}
    <article>${bodyHtml}</article>
    <div class="note">Exibido no Modo Leitura Papaléguas (sem anúncios) porque ${host} exige verificação anti-bot em webviews.</div>
  </main>
  <script>
    function goBack() {
      try { if (history.length > 1) { history.back(); return; } } catch (e) {}
      try { if (window.parent && window.parent !== window) { window.parent.postMessage({ type: 'papaleguas-go-back' }, '*'); } } catch (e) {}
    }
    function openOriginal() {
      var u = ${safeUrlJs};
      if (!u) return;
      try {
        var br = window.PapaleguasAndroid || (window.parent && window.parent !== window && window.parent.PapaleguasAndroid) || (window.top && window.top !== window && window.top.PapaleguasAndroid);
        if (br && typeof br.openExternalUrl === 'function') { br.openExternalUrl(u); return; }
      } catch (e) {}
      try { window.open(u, '_blank', 'noopener,noreferrer'); } catch (e) { location.href = u; }
    }
  </script>
</body>
</html>`;
}

module.exports = {
  parseEspnArticleTarget,
  fetchEspnPublicArticleData,
  buildEspnReaderHtml
};
