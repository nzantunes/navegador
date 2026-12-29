'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const { handlePublicMeta, clearSeoFeedsCaches } = require('../main/routes/seo-feeds');

function createMockRes() {
  return {
    statusCode: 0,
    headers: {},
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    bodyBuf: null,
    donePromise: null,
    _resolve: null,
    writeHead(code, hdrs = {}) {
      this.statusCode = code;
      this.headers = { ...hdrs };
      this.headersSent = true;
    },
    end(chunk) {
      this.bodyBuf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk || ''), 'utf8');
      this.writableEnded = true;
      if (this._resolve) this._resolve();
    }
  };
}

async function dispatchMeta(pathname, opts = {}) {
  const req = {
    method: opts.method || 'GET',
    headers: opts.headers || {},
    socket: { remoteAddress: opts.remoteAddress || '203.0.113.10' }
  };
  const res = createMockRes();
  res.donePromise = new Promise((r) => { res._resolve = r; });
  const handled = await handlePublicMeta(req, res, {
    pathname,
    SRC_DIR: opts.srcDir,
    SERVER_BUILD_VERSION: '2026.12.22-test',
    isTorRoutingEnabled: () => false,
    getCachedGoogleTrends: opts.getCachedGoogleTrends || (() => []),
    ensureGoogleTrendsWarm: opts.ensureGoogleTrendsWarm,
    trendsWarmTimeoutMs: opts.trendsWarmTimeoutMs,
    serveFileWithMemoryCache: opts.serveFileWithMemoryCache || (() => {}),
    escapeHtml: (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  });
  if (handled) await res.donePromise;
  return { handled, res };
}

test('seo-feeds: coalesce de trends concorrentes, filtro de títulos vazios e compressão gzip/br', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ppl-seo-test-'));
  t.after(() => {
    clearSeoFeedsCaches();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  fs.writeFileSync(path.join(tmpDir, 'sitemap.xml'), '<?xml version="1.0" encoding="UTF-8"?>\n<urlset>\n  <url><loc>https://papaleguas.app/</loc><lastmod>2025-01-01</lastmod></url>\n</urlset>', 'utf8');
  fs.writeFileSync(path.join(tmpDir, 'sw.js'), '// sw v1\n' + 'x'.repeat(1200), 'utf8');

  clearSeoFeedsCaches();

  let warmCalls = 0;
  const ensureWarm = async () => {
    warmCalls += 1;
    await new Promise((r) => setTimeout(r, 25));
    return [
      { title: 'Copa do Mundo', traffic: '100K+' },
      { title: '   ' },
      { title: null },
      { title: 'Node & Linux <2026>' }
    ];
  };

  const [r1, r2] = await Promise.all([
    dispatchMeta('/feed.xml', { srcDir: tmpDir, ensureGoogleTrendsWarm: ensureWarm, headers: { 'accept-encoding': 'gzip' } }),
    dispatchMeta('/feed.json', { srcDir: tmpDir, ensureGoogleTrendsWarm: ensureWarm, headers: { 'accept-encoding': 'br, gzip' } })
  ]);

  assert.equal(r1.handled, true);
  assert.equal(r2.handled, true);
  assert.equal(warmCalls, 1, 'requisições concorrentes devem compartilhar uma única chamada ensureGoogleTrendsWarm');

  assert.equal(r1.res.headers['Content-Encoding'], 'gzip');
  const feedXml = zlib.gunzipSync(r1.res.bodyBuf).toString('utf8');
  assert.ok(feedXml.includes('Copa do Mundo'));
  assert.ok(!feedXml.includes('q=undefined'), 'não deve emitir itens sem título');
  assert.ok(feedXml.includes('Node &amp; Linux &lt;2026&gt;'));

  assert.equal(r2.res.headers['Content-Encoding'], 'br');
  const feedJson = JSON.parse(zlib.brotliDecompressSync(r2.res.bodyBuf).toString('utf8'));
  assert.equal(feedJson.items.length, 2);

  // Cache de arquivo estático detecta alteração imediata via mtime/size (ex: bump em sw.js)
  const sw1 = await dispatchMeta('/sw.js', { srcDir: tmpDir, headers: { 'accept-encoding': 'gzip' } });
  const sw1Text = sw1.res.headers['Content-Encoding'] === 'gzip'
    ? zlib.gunzipSync(sw1.res.bodyBuf).toString('utf8')
    : sw1.res.bodyBuf.toString('utf8');
  assert.ok(sw1Text.startsWith('// sw v1'));

  await new Promise((r) => setTimeout(r, 15));
  fs.writeFileSync(path.join(tmpDir, 'sw.js'), '// sw v2-updated\n' + 'y'.repeat(1200), 'utf8');
  const sw2 = await dispatchMeta('/sw.js', { srcDir: tmpDir, headers: { 'accept-encoding': 'gzip' } });
  const sw2Text = sw2.res.headers['Content-Encoding'] === 'gzip'
    ? zlib.gunzipSync(sw2.res.bodyBuf).toString('utf8')
    : sw2.res.bodyBuf.toString('utf8');
  assert.ok(sw2Text.startsWith('// sw v2-updated'));

  // Sitemap atualiza <lastmod> preservando URLs canônicas sem injetar ?q= de thin content
  const sm = await dispatchMeta('/sitemap.xml', {
    srcDir: tmpDir,
    getCachedGoogleTrends: () => [{ title: 'Tema Teste' }, { title: '' }],
    headers: { 'accept-encoding': 'gzip' }
  });
  const smText = sm.res.headers['Content-Encoding'] === 'gzip'
    ? zlib.gunzipSync(sm.res.bodyBuf).toString('utf8')
    : sm.res.bodyBuf.toString('utf8');
  assert.ok(!smText.includes('2025-01-01'));
  assert.ok(smText.includes('https://papaleguas.app/'));
  assert.ok(!smText.includes('?q='), 'sitemap não deve injetar buscas temporárias ?q=');

  // HEAD não comprime nem envia corpo
  const headRes = await dispatchMeta('/sitemap.xml', {
    method: 'HEAD',
    srcDir: tmpDir,
    headers: { 'accept-encoding': 'br, gzip' }
  });
  assert.equal(headRes.res.statusCode, 200);
  assert.equal(headRes.res.headers['Content-Encoding'], undefined);
  assert.ok(Number(headRes.res.headers['Content-Length']) > 0);
  assert.equal(headRes.res.bodyBuf.length, 0);

  // Timeout duro em ensureGoogleTrendsWarm travado libera /feed.xml sem pendurar
  clearSeoFeedsCaches();
  const t0 = Date.now();
  const hungFeed = await dispatchMeta('/feed.xml', {
    srcDir: tmpDir,
    ensureGoogleTrendsWarm: () => new Promise(() => {}),
    trendsWarmTimeoutMs: 60
  });
  assert.equal(hungFeed.res.statusCode, 200);
  assert.ok(Date.now() - t0 < 500);
  assert.ok(hungFeed.res.bodyBuf.toString('utf8').includes('<rss'));
});
