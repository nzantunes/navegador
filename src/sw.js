// Service Worker para Papaléguas PWA + PPL Client Offload (cache em disco de .ppl.wasm, assets e thumbs)
const CACHE_NAME = 'papaleguas-pwa-2026.12.29-v385';
const WASM_CACHE_NAME = 'papaleguas-ppl-wasm-v2';
const THUMB_CACHE_NAME = 'papaleguas-media-thumbs-v1';
const MAX_THUMB_ENTRIES = 180;
const OFFLINE_URL = '/offline.html';

const OFFLINE_HTML = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Papaléguas - Reconectar</title>
  <style>
    * { box-sizing: border-box; }
    body {
      background: #0b0d14;
      color: #f1f5f9;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
      margin: 0;
      padding: 20px;
      text-align: center;
    }
    .card {
      background: #111422;
      border: 1px solid rgba(56, 189, 248, 0.35);
      border-radius: 18px;
      padding: 26px 20px;
      max-width: 400px;
      width: 100%;
      box-shadow: 0 16px 40px rgba(0, 0, 0, 0.7);
    }
    .mascot {
      width: 68px;
      height: 68px;
      border-radius: 14px;
      margin-bottom: 14px;
      border: 2px solid rgba(56, 189, 248, 0.5);
      box-shadow: 0 4px 16px rgba(2, 132, 199, 0.4);
    }
    h2 { margin: 0 0 8px 0; font-size: 19px; color: #38bdf8; font-weight: 700; }
    p { font-size: 13px; color: #94a3b8; line-height: 1.5; margin: 0 0 18px 0; }
    .btn {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      width: 100%;
      padding: 12px;
      margin-bottom: 10px;
      border-radius: 10px;
      border: none;
      font-size: 13.5px;
      font-weight: 700;
      cursor: pointer;
      text-decoration: none;
      transition: all 0.2s;
    }
    .btn-primary {
      background: linear-gradient(135deg, #0284c7, #2563eb);
      color: #fff;
      box-shadow: 0 4px 14px rgba(2, 132, 199, 0.4);
    }
    .btn-primary:active { transform: scale(0.98); }
    .btn-secondary {
      background: rgba(255, 255, 255, 0.08);
      color: #e2e8f0;
      border: 1px solid rgba(255, 255, 255, 0.15);
    }
    .input-wrap {
      margin-top: 18px;
      border-top: 1px solid rgba(255, 255, 255, 0.1);
      padding-top: 16px;
      text-align: left;
    }
    label { font-size: 11.5px; color: #cbd5e1; font-weight: 600; display: block; margin-bottom: 6px; }
    input {
      width: 100%;
      padding: 11px;
      border-radius: 8px;
      border: 1px solid rgba(56, 189, 248, 0.3);
      background: #1a1e2e;
      color: #fff;
      font-size: 13px;
      margin-bottom: 10px;
    }
    input:focus { outline: none; border-color: #38bdf8; }
  </style>
</head>
<body>
  <div class="card">
    <img src="icon-192.png" alt="Papaléguas" class="mascot" onerror="this.onerror=null;this.src='papaleguas_icon.png';">
    <h2>Servidor Desconectado</h2>
    <p>O endereço do túnel Cloudflare mudou ou seu computador está offline.</p>
    <button class="btn btn-primary" onclick="location.reload()">🔄 Tentar Reconectar</button>
    
    <div class="input-wrap">
      <label for="newUrl">Ou cole o novo link gerado no computador:</label>
      <input type="url" id="newUrl" placeholder="https://...trycloudflare.com">
      <button class="btn btn-secondary" onclick="openNewUrl()">Acessar Novo Endereço</button>
    </div>
  </div>
  <script>
    function openNewUrl() {
      var val = (document.getElementById('newUrl').value || '').trim();
      if (val) {
        if (!/^https?:\\/\\//i.test(val)) val = 'https://' + val;
        window.location.href = val;
      }
    }
  </script>
</body>
</html>`;

const SHELL_ASSETS = [
  '/',
  '/baixatube',
  '/chat',
  '/chat.html',
  '/musica',
  '/index.html',
  '/newtab.html',
  '/newtab.css',
  '/newtab.css?v=5',
  '/newtab.css?v=3',
  '/newtab.css?v=2',
  '/newtab.css?v=1',
  '/musica.html',
  '/musica.js',
  '/musica.js?v=129',
  '/styles.css',
  '/styles.css?v=69',
  '/styles.css?v=68',
  '/styles.css?v=67',
  '/styles.css?v=66',
  '/styles.css?v=65',
  '/styles.css?v=46',
  '/renderer.js',
  '/renderer.js?v=161',
  '/renderer.js?v=160',
  '/install-guide.js?v=1',
  '/renderer.js?v=159',
  '/renderer.js?v=158',
  '/renderer.js?v=157',
  '/renderer.js?v=156',
  '/renderer.js?v=155',
  '/renderer.js?v=154',
  '/renderer.js?v=153',
  '/renderer.js?v=152',
  '/renderer.js?v=151',
  '/renderer.js?v=150',
  '/renderer.js?v=149',
  '/hybrid-bridge.js',
  '/hybrid-bridge.js?v=119',
  '/hybrid-bridge.js?v=118',
  '/ppl-net-crypto.js?v=5',
  '/ppl-net-crypto.js?v=4',
  '/ppl-worker.js?v=2',
  '/ppl-client-offload.js?v=2',
  '/ppl-i18n.js',
  '/ppl-i18n.js?v=20261227',
  '/ppl-local-ai.js?v=20261220',
  '/hls.min.js',
  '/fab-drag.js?v=109',
  '/fab-drag.js?v=1',
  '/client-cast.js?v=111',
  '/cast-hub.js?v=111',
  '/auto-update.js',
  '/auto-update.js?v=138',
  '/i18n-ip.js',
  '/i18n-ip.js?v=108',
  '/manifest.json',
  '/icon-192.png',
  '/icon-192.png?v=4',
  '/icon-512.png',
  '/icon-512.png?v=4',
  '/icon-maskable.png',
  '/papaleguas_icon.png',
  '/papaleguas_logo.png'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      const resp = new Response(OFFLINE_HTML, {
        headers: { 'Content-Type': 'text/html; charset=utf-8' }
      });
      await cache.put(OFFLINE_URL, resp);
      // Precache individual resiliente: falha pontual em 1 asset nao descarta o restante do shell
      await Promise.allSettled(
        SHELL_ASSETS.map(async (assetUrl) => {
          try {
            const netResp = await fetch(withAntiWarningHeaders(new Request(assetUrl)));
            if (netResp && netResp.status === 200) {
              await cache.put(assetUrl, netResp);
            }
          } catch (err) {}
        })
      );
    }).catch(() => {})
  );
});

self.addEventListener('activate', (event) => {
  const keepCaches = new Set([CACHE_NAME, WASM_CACHE_NAME, THUMB_CACHE_NAME]);
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (!keepCaches.has(key)) {
            return caches.delete(key);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

async function trimCacheEntries(cacheName, maxEntries) {
  try {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    if (keys.length > maxEntries) {
      const excess = keys.length - maxEntries;
      for (let i = 0; i < excess; i++) {
        await cache.delete(keys[i]);
      }
    }
  } catch (e) {}
}

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

// Função auxiliar para injetar cabeçalho que pula tela 'Visit Site' do ngrok
function withAntiWarningHeaders(request) {
  try {
    // Domínios de terceiros: não altera (cabeçalho customizado quebraria CORS / no-cors)
    if (new URL(request.url).origin !== self.location.origin) return request;
    const headers = new Headers(request.headers);
    headers.set('ngrok-skip-browser-warning', '1');
    return new Request(request, { headers });
  } catch (e) {
    return request;
  }
}

self.addEventListener('fetch', (event) => {
  const url = event.request.url || '';

  // Áudio, vídeo e fluxos de mídia: NUNCA interceptar com respondWith!
  // Deixa o navegador fazer streaming direto pela conexão de rede nativa em segundo plano.
  // Se o Service Worker intercepta Range/audio, o Android suspende a thread do worker ao minimizar,
  // causando cortes de áudio e engasgos.
  // Requisições não-GET (POST/PUT/DELETE) e streams da Papaléguas IA / Quântico:
  // NUNCA interceptar no Service Worker! Evita queda de SSE no Firefox após ~30s e clonagem de body POST.
  const acceptHeader = (event.request.headers && event.request.headers.get && event.request.headers.get('accept')) || '';
  const hasRangeHeader = Boolean(event.request.headers && event.request.headers.get && event.request.headers.get('range'));
  if (event.request.method !== 'GET' ||
      hasRangeHeader ||
      acceptHeader.includes('text/event-stream') ||
      url.includes('/proxy') ||
      url.includes('/video-watch') ||
      url.includes('/api/external-video-stream') ||
      url.includes('/api/media/play-url') ||
      url.includes('/api/site-agent') ||
      url.includes('/api/search-answer') ||
      url.includes('/api/search-chat') ||
      url.includes('/api/niara/') ||
      url.includes('/api/quantum/') ||
      event.request.destination === 'audio' ||
      event.request.destination === 'video' ||
      url.includes('/api/stream-') ||
      url.includes('/api/audio-') ||
      url.includes('/api/downloaded-track-file')) {
    return;
  }

  // Módulos PPL WebAssembly (.ppl.wasm): Cache-First + atualização em segundo plano (0 ms no disco do cliente)
  if (url.includes('/api/ppl-wasm')) {
    event.respondWith(
      caches.open(WASM_CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(event.request);
        const netPromise = fetch(withAntiWarningHeaders(event.request)).then((resp) => {
          if (resp && resp.status === 200) cache.put(event.request, resp.clone()).catch(() => {});
          return resp;
        }).catch(() => cached || new Response('', { status: 503, statusText: 'Offline' }));
        return cached || netPromise;
      })
    );
    return;
  }

  // Miniaturas e capas (/api/preview-img, /api/cover, /api/yt-thumb): Cache-First no disco do cliente (alivia banda do servidor)
  if (event.request.method === 'GET' && (url.includes('/api/preview-img') || url.includes('/api/cover') || url.includes('/api/yt-thumb'))) {
    event.respondWith(
      caches.open(THUMB_CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(event.request);
        if (cached) return cached;
        try {
          const resp = await fetch(withAntiWarningHeaders(event.request));
          if (resp && resp.status === 200) {
            cache.put(event.request, resp.clone()).then(() => trimCacheEntries(THUMB_CACHE_NAME, MAX_THUMB_ENTRIES)).catch(() => {});
          }
          return resp;
        } catch (err) {
          return new Response('', { status: 503, statusText: 'Offline' });
        }
      })
    );
    return;
  }

  // Chamadas para API não passam pelo cache do Service Worker (rotas /proxy já passam direto pela rede acima)
  if (url.includes('/api/')) {
    event.respondWith(
      fetch(withAntiWarningHeaders(event.request)).catch(() => new Response(JSON.stringify({ ok: false, offline: true, error: 'Sem conexão no momento' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      }))
    );
    return;
  }

  async function getNavigateFallback(request) {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request) ||
                   await cache.match(request, { ignoreSearch: true }) ||
                   await cache.match('/index.html') ||
                   await cache.match('/');
    return cached || await cache.match(OFFLINE_URL) || new Response(OFFLINE_HTML, {
      headers: { 'Content-Type': 'text/html; charset=utf-8' }
    });
  }

  // Navegação de página (quando abre o app): 5xx do túnel/reinício também cai para cache ou tela reconectar
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(withAntiWarningHeaders(event.request))
        .then((networkResp) => {
          if (networkResp && networkResp.status === 200 && !(url.includes('/filmes') && /[?&]r=/.test(url))) {
            const copy = networkResp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy)).catch(() => {});
          }
          if (!networkResp || networkResp.status >= 500) {
            return getNavigateFallback(event.request);
          }
          return networkResp;
        })
        .catch(() => getNavigateFallback(event.request))
    );
    return;
  }

  // Recursos estáticos locais (apenas mesma origem): Stale-While-Revalidate + fallback offline/5xx seguro
  let isSameOrigin = false;
  try {
    isSameOrigin = new URL(url).origin === self.location.origin;
  } catch (e) {}

  if (isSameOrigin &&
      (event.request.destination === 'style' ||
       event.request.destination === 'script' ||
       event.request.destination === 'image' ||
       event.request.destination === 'font')) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(event.request);
        const fallbackFromCache = async (netResp) => {
          if (cached) return cached;
          const fallback = await cache.match(event.request, { ignoreSearch: true });
          return fallback || netResp || new Response('', { status: 503, statusText: 'Offline' });
        };
        const fetchPromise = fetch(withAntiWarningHeaders(event.request)).then((networkResp) => {
          if (networkResp && networkResp.status === 200) {
            cache.put(event.request, networkResp.clone()).catch(() => {});
            return networkResp;
          }
          if (!networkResp || networkResp.status >= 500) {
            return fallbackFromCache(networkResp);
          }
          return networkResp;
        }).catch(() => fallbackFromCache(null));
        return cached || fetchPromise;
      })
    );
    return;
  }
});

