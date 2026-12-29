'use strict';

// Resolvedor compartilhado de URLs de artigos do Google News (/rss/articles/... -> URL real do portal).
// Usa o fluxo oficial data-n-a-sg/data-n-a-ts + DotsSplashUi/data/batchexecute (RPC Fbv4je) com cache LRU e dedup.

const { createLruCache } = require('./lru-cache');

const UA_CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const resolvedCache = createLruCache({ maxEntries: 500, ttlMs: 6 * 60 * 60 * 1000 });
const negativeCache = createLruCache({ maxEntries: 300, ttlMs: 2 * 60 * 1000 });
const inFlight = new Map();

function isPrivateOrLocalHostname(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!h) return true;
  if (h === 'localhost' || h === '::1' || h === '0.0.0.0' || h.endsWith('.local')) return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return true;
  if (/^172\.(?:1[6-9]|2\d|3[01])\./.test(h)) return true;
  return false;
}

function isValidDecodedArticleUrl(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    if (!host || host === 'news.google.com' || isPrivateOrLocalHostname(host)) return false;
    return true;
  } catch (e) {
    return false;
  }
}

function extractArticleId(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (u.hostname.toLowerCase().replace(/^www\./, '') !== 'news.google.com') return '';
    const m = u.pathname.match(/^\/(?:rss\/)?articles\/([^/?#]+)/i);
    return m && m[1] ? m[1] : '';
  } catch (e) {
    return '';
  }
}

function isGoogleNewsArticleUrl(rawUrl) {
  return Boolean(extractArticleId(rawUrl));
}

function unescapeBatchUrl(str) {
  return String(str || '')
    .replace(/\\u003d/gi, '=')
    .replace(/\\u0026/gi, '&')
    .replace(/\\u002f/gi, '/')
    .replace(/\\\//g, '/')
    .replace(/\\"/g, '"')
    .trim();
}

async function resolveGoogleNewsArticleUrl(rawUrl, options = {}) {
  const articleId = extractArticleId(rawUrl);
  if (!articleId) return '';

  const cached = resolvedCache.get(articleId);
  if (cached) return cached;
  if (negativeCache.get(articleId)) return '';

  if (inFlight.has(articleId)) {
    return inFlight.get(articleId);
  }

  const fetchImpl = (options && typeof options.fetchImpl === 'function')
    ? options.fetchImpl
    : (typeof fetch === 'function' ? fetch : null);
  if (!fetchImpl) return '';

  const timeoutMs = Math.max(1500, Math.min(8000, Number(options && options.timeoutMs) || 3500));
  const externalSignal = options && options.signal;

  const job = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      try { controller.abort(); } catch (e) {}
    }, timeoutMs);
    if (timer.unref) timer.unref();
    const onExtAbort = () => { try { controller.abort(); } catch (e) {} };
    if (externalSignal && typeof externalSignal.addEventListener === 'function') {
      if (externalSignal.aborted) {
        clearTimeout(timer);
        return '';
      }
      externalSignal.addEventListener('abort', onExtAbort, { once: true });
    }

    try {
      const gResp = await fetchImpl(`https://news.google.com/articles/${encodeURIComponent(articleId)}`, {
        method: 'GET',
        headers: {
          'User-Agent': UA_CHROME,
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
        },
        signal: controller.signal
      });
      if (!gResp || !gResp.ok) return '';
      const gHtml = await gResp.text();
      const sgM = gHtml.match(/data-n-a-sg="([^"]+)"/);
      const tsM = gHtml.match(/data-n-a-ts="([^"]+)"/);
      const sg = sgM && sgM[1];
      const ts = tsM && tsM[1];
      if (!sg || !ts) {
        negativeCache.set(articleId, true);
        return '';
      }

      const payload = [[
        [
          'Fbv4je',
          JSON.stringify([
            'garturlreq',
            [['X', 'X', ['X', 'X'], null, null, 1, 1, 'US:en', null, 1, null, null, null, null, null, 0, 1], 'X', 'X', 1, [1, 1, 1], 1, 1, null, 0, 0, null, 0],
            articleId,
            Number(ts),
            sg
          ]),
          null,
          'generic'
        ]
      ]];

      const bResp = await fetchImpl('https://news.google.com/_/DotsSplashUi/data/batchexecute', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          'User-Agent': UA_CHROME
        },
        body: 'f.req=' + encodeURIComponent(JSON.stringify(payload)),
        signal: controller.signal
      });
      if (!bResp || !bResp.ok) return '';
      const bTxt = await bResp.text();
      const urlM = bTxt.match(/garturlres\\",\\"(https?:\\?\/\\?\/[^\\"]+)/);
      const candidate = urlM && urlM[1] ? unescapeBatchUrl(urlM[1]) : '';
      if (candidate && isValidDecodedArticleUrl(candidate)) {
        resolvedCache.set(articleId, candidate);
        return candidate;
      }
      negativeCache.set(articleId, true);
      return '';
    } catch (e) {
      return '';
    } finally {
      clearTimeout(timer);
      if (externalSignal && typeof externalSignal.removeEventListener === 'function') {
        externalSignal.removeEventListener('abort', onExtAbort);
      }
      inFlight.delete(articleId);
    }
  })();

  inFlight.set(articleId, job);
  return job;
}

module.exports = {
  isGoogleNewsArticleUrl,
  resolveGoogleNewsArticleUrl
};
