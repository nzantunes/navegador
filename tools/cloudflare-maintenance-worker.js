// Cloudflare Worker — Página amigável de manutenção para erros 502/503/504 da origem
// Como ativar na Cloudflare (funciona no plano gratuito):
// 1. Acesse dash.cloudflare.com -> Workers & Pages -> Create Worker
// 2. Cole este código e clique em "Deploy"
// 3. Em Triggers -> Routes, adicione a rota: papaleguas.app/* (e *.papaleguas.app/* se usar subdomínios)

const MAINTENANCE_HTML = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="refresh" content="12" />
  <title>Papaléguas em Manutenção</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      min-height: 100vh; display: flex; align-items: center; justify-content: center;
      background: radial-gradient(circle at top, #0f1c34 0%, #070b14 65%);
      color: #e2e8f0; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; padding: 24px;
    }
    .card {
      width: min(500px, 100%); background: rgba(15, 23, 42, 0.88);
      border: 1px solid rgba(56, 189, 248, 0.22); border-radius: 24px;
      padding: 40px 30px; text-align: center; box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55);
    }
    .icon {
      width: 72px; height: 72px; margin: 0 auto 20px; border-radius: 20px;
      background: linear-gradient(135deg, rgba(56, 189, 248, 0.18), rgba(99, 102, 241, 0.22));
      border: 1px solid rgba(56, 189, 248, 0.35); display: flex; align-items: center;
      justify-content: center; font-size: 36px;
    }
    .badge {
      display: inline-flex; align-items: center; gap: 8px; padding: 6px 14px;
      border-radius: 999px; font-size: 12px; font-weight: 700; letter-spacing: 0.04em;
      text-transform: uppercase; color: #38bdf8; background: rgba(56, 189, 248, 0.1);
      border: 1px solid rgba(56, 189, 248, 0.28); margin-bottom: 18px;
    }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: #38bdf8; animation: pulse 1.6s infinite; }
    @keyframes pulse { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.35; transform: scale(0.75); } }
    h1 { font-size: 26px; font-weight: 800; color: #f8fafc; margin-bottom: 12px; }
    p { font-size: 15px; line-height: 1.6; color: #94a3b8; margin-bottom: 26px; }
    .btn {
      display: inline-block; padding: 12px 26px; border-radius: 12px; border: none;
      background: linear-gradient(135deg, #0ea5e9, #2563eb); color: #fff;
      font-size: 15px; font-weight: 700; cursor: pointer;
      box-shadow: 0 8px 24px rgba(14, 165, 233, 0.35);
    }
    .hint { margin-top: 18px; font-size: 12px; color: #64748b; }
  </style>
</head>
<body>
  <main class="card">
    <div class="icon">⚡</div>
    <div class="badge"><span class="dot"></span> Atualização em andamento</div>
    <h1>Papaléguas em manutenção</h1>
    <p>
      Estamos aplicando melhorias rápidas no servidor para deixar sua navegação ainda mais veloz e segura.<br />
      <strong>Retorne em alguns minutos</strong> — esta página será recarregada automaticamente.
    </p>
    <button class="btn" onclick="location.reload()">Tentar novamente agora</button>
    <div class="hint">Tentando reconectar automaticamente em alguns segundos…</div>
  </main>
</body>
</html>`;

export default {
  async fetch(request) {
    try {
      const response = await fetch(request);
      if (response.status === 502 || response.status === 503 || response.status === 504) {
        const accept = request.headers.get('accept') || '';
        if (accept.includes('text/html') || request.method === 'GET') {
          return new Response(MAINTENANCE_HTML, {
            status: 503,
            headers: {
              'Content-Type': 'text/html; charset=utf-8',
              'Cache-Control': 'no-store',
              'Retry-After': '15'
            }
          });
        }
      }
      return response;
    } catch (e) {
      return new Response(MAINTENANCE_HTML, {
        status: 503,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Retry-After': '15'
        }
      });
    }
  }
};
