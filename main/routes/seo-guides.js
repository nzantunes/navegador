// =========================================================================
// PAPALÉGUAS — PÁGINAS LEVES DE GUIA SEO & RODAPÉ FAQ VISÍVEL
// =========================================================================
// Páginas HTML puras (~12 KB, sem iframe, carregamento instantâneo) focadas
// em buscas reais de cauda longa + FAQ visível sincronizado com JSON-LD.

const GUIDES = {
  '/guia/ouvir-youtube-tela-apagada': {
    slug: '/guia/ouvir-youtube-tela-apagada',
    title: 'Como Ouvir YouTube com a Tela Apagada Grátis | Papaléguas',
    description: 'Aprenda a ouvir vídeos e músicas do YouTube com a tela apagada em segundo plano no celular Android ou iPhone grátis e sem anúncios usando o Papaléguas.',
    h1: 'Como ouvir YouTube com a tela apagada no celular (grátis)',
    lead: 'Quer escutar podcasts, aulas ou músicas do YouTube com a tela bloqueada sem pagar assinatura e sem comerciais? Veja como fazer em menos de 1 minuto no Papaléguas.',
    ctaHref: '/youtube-sem-propaganda',
    ctaLabel: 'Abrir YouTube em 2º Plano Agora',
    secondaryHref: '/musica',
    secondaryLabel: 'Abrir Papaléguas Music',
    steps: [
      { title: 'Abra o Papaléguas BaixaTube', text: 'Acesse papaleguas.app/youtube-sem-propaganda direto no navegador do celular ou pelo App Android Papaléguas, sem precisar criar conta.' },
      { title: 'Pesquise o vídeo ou cole o link', text: 'Digite o nome da música, podcast ou palestra na barra de busca — ou cole o endereço do vídeo diretamente.' },
      { title: 'Ative o modo 🎧 2º Plano', text: 'Toque no botão 2º Plano abaixo do player. O áudio continua tocando com a tela bloqueada, economizando até 90% de dados móveis e bateria.' },
      { title: 'Controle pela tela de bloqueio', text: 'Use os controles de mídia do celular ou fone Bluetooth para pausar, avançar ou voltar sem precisar acender a tela.' }
    ],
    benefits: [
      'Funciona sem cadastro, sem cartão e sem interrupções de comerciais.',
      'Modo só áudio economiza bateria e franquia 4G/5G no celular.',
      'Opção de baixar o áudio em MP3 ou o vídeo em MP4 para ouvir offline.',
      'Zero gravação de histórico das suas pesquisas e vídeos assistidos.'
    ],
    faq: [
      { q: 'Precisa instalar algum aplicativo para ouvir com a tela apagada?', a: 'Não é obrigatório: funciona direto no navegador em papaleguas.app/youtube-sem-propaganda. Se preferir tela cheia e controle nativo de áudio em segundo plano no Android, você também pode baixar o App Papaléguas gratuitamente.' },
      { q: 'O áudio para quando eu bloqueio o celular?', a: 'No modo 🎧 2º Plano do Papaléguas BaixaTube (e no Papaléguas Music), o player muda para fluxo otimizado de áudio e mantém a reprodução ativa mesmo com a tela apagada.' },
      { q: 'É grátis mesmo ou tem limite de horas?', a: 'É 100% gratuito e sem limite de tempo, sem precisar fazer login.' }
    ]
  },
  '/guia/assistir-youtube-sem-comercial': {
    slug: '/guia/assistir-youtube-sem-comercial',
    title: 'Como Assistir YouTube Sem Comercial e Sem Anúncios | Papaléguas',
    description: 'Veja como assistir vídeos do YouTube sem comerciais, sem anúncios no meio do vídeo e com transmissão para Smart TV no celular ou computador grátis.',
    h1: 'Como assistir YouTube sem comercial no celular e no PC',
    lead: 'Cansado de dois comerciais antes de cada vídeo e anúncios interrompendo no meio? O Papaléguas BaixaTube reproduz vídeos limpos, grátis e direto no navegador.',
    ctaHref: '/youtube-sem-propaganda',
    ctaLabel: 'Assistir Vídeos Sem Comercial',
    secondaryHref: '/baixar-video-youtube',
    secondaryLabel: 'Baixar Vídeo em MP4/MP3',
    steps: [
      { title: 'Entre no Papaléguas BaixaTube', text: 'Acesse papaleguas.app/baixatube no celular, tablet ou computador. Não exige login nem extensões pesadas.' },
      { title: 'Encontre qualquer vídeo ou canal', text: 'Busque por título, canal ou cole o link do vídeo que você quer assistir.' },
      { title: 'Dê play sem anúncios', text: 'O vídeo abre direto no player limpo do BaixaTube, sem comerciais no início, no meio ou no final.' },
      { title: 'Envie para a Smart TV se quiser', text: 'Com o botão Transmitir (Cast), você envia o vídeo para Chromecast ou Smart TV na mesma rede Wi-Fi.' }
    ],
    benefits: [
      'Sem anúncios antes, durante ou depois dos vídeos.',
      'Funciona em Android, iPhone, Windows, Linux e Smart TV.',
      'Suporte a tela cheia, modo 2º plano (tela apagada) e download MP4/MP3.',
      'Navegação privada: suas buscas no BaixaTube não ficam gravadas no histórico.'
    ],
    faq: [
      { q: 'Funciona para assistir YouTube sem comercial no celular Android?', a: 'Sim. Basta abrir papaleguas.app/youtube-sem-propaganda no navegador ou instalar o aplicativo Papaléguas para Android.' },
      { q: 'Preciso instalar bloqueador de anúncios ou extensão?', a: 'Não. O player sem anúncios já vem pronto dentro do Papaléguas BaixaTube, tanto no celular quanto no computador.' },
      { q: 'Dá para assistir na Smart TV sem comercial?', a: 'Sim. O Papaléguas tem transmissão integrada para Chromecast e Smart TVs compatíveis na mesma rede Wi-Fi.' }
    ]
  },
  '/guia/ouvir-musica-gratis-sem-propaganda': {
    slug: '/guia/ouvir-musica-gratis-sem-propaganda',
    title: 'Ouvir Música Online Grátis Sem Propaganda | Papaléguas Music',
    description: 'Descubra como ouvir música online grátis sem propaganda, montar playlists, usar equalizador, escutar com tela bloqueada e baixar MP3 no Papaléguas Music.',
    h1: 'Como ouvir música online grátis sem propaganda e sem cadastro',
    lead: 'O Papaléguas Music reúne sertanejo, funk, pop, rock, gospel, MPB, eletrônica e playlists sob medida com DJ IA — tudo sem comerciais interrompendo suas faixas.',
    ctaHref: '/musica',
    ctaLabel: 'Abrir Papaléguas Music Grátis',
    secondaryHref: '/',
    secondaryLabel: 'Ir para a Home do Papaléguas',
    steps: [
      { title: 'Acesse o Papaléguas Music', text: 'Abra papaleguas.app/musica no navegador do celular ou computador. Não precisa criar conta.' },
      { title: 'Busque artistas, músicas ou estilos', text: 'Use a busca instantânea, navegue pelos gêneros musicais ou peça uma playlist pronta ao DJ IA Papaléguas.' },
      { title: 'Salve suas playlists e use o equalizador', text: 'Monte suas próprias pastas de músicas (salvas só no seu aparelho) e ajuste graves e agudos no equalizador integrado.' },
      { title: 'Ouça em segundo plano ou baixe MP3', text: 'Continue ouvindo com a tela apagada ou salve faixas em MP3 para escutar mesmo sem internet.' }
    ],
    benefits: [
      '100% grátis e sem propaganda entre as músicas.',
      'DJ IA que monta sequências personalizadas conforme o clima ou estilo.',
      'Equalizador de áudio integrado com presets prontos.',
      'Continua tocando com a tela bloqueada e em outras abas.'
    ],
    faq: [
      { q: 'O Papaléguas Music exige cadastro ou assinatura?', a: 'Não. Você abre papaleguas.app/musica e começa a ouvir imediatamente, sem login e sem mensalidade.' },
      { q: 'Minhas playlists ficam salvas?', a: 'Sim, suas playlists e músicas favoritas ficam salvas localmente no próprio dispositivo, preservando sua privacidade.' },
      { q: 'Consigo ouvir música grátis com a tela apagada?', a: 'Sim. O player do Papaléguas Music mantém o áudio tocando em segundo plano enquanto você usa outros apps ou bloqueia a tela.' }
    ]
  },
  '/guia/navegador-privado-sem-anuncios': {
    slug: '/guia/navegador-privado-sem-anuncios',
    title: 'Papaléguas — Navegador Privado com IA Local, Notícias e Mídia',
    description: 'Conheça o Papaléguas: navegador privado e leve com notícias atualizadas, resumos pela Niara IA, vídeos sem propaganda, música grátis e filmes em HD.',
    h1: 'Papaléguas: navegador privado, rápido e sem anúncios',
    lead: 'O Papaléguas reúne em um só lugar um navegador focado em privacidade, últimas notícias com resumo por inteligência artificial própria (Niara), BaixaTube, Música e Filmes.',
    ctaHref: '/',
    ctaLabel: 'Acessar o Papaléguas Agora',
    secondaryHref: '/chat',
    secondaryLabel: 'Conversar com a Niara IA',
    steps: [
      { title: 'Leia as últimas notícias com resumo por IA', text: 'Na página inicial, acompanhe notícias atualizadas do Brasil e do mundo e clique em Resumir IA para ver os pontos principais e vídeos relacionados.' },
      { title: 'Navegue com privacidade real', text: 'Zero gravação de histórico de conversas na Niara, zero rastreamento no BaixaTube e opção de roteamento anônimo integrado.' },
      { title: 'Acesse mídia limpa em 1 clique', text: 'Use o menu superior para alternar entre Notícias, BaixaTube sem anúncios, Papaléguas Music e Cinema Papaléguas (filmes em HD).' },
      { title: 'Instale como App leve (PWA ou APK)', text: 'Adicione à tela inicial ou baixe o APK oficial para Android e use em tela cheia com áudio em segundo plano.' }
    ],
    benefits: [
      'Zero rastreadores e zero gravação das suas conversas com a Niara IA.',
      'Notícias em tempo real de veículos confiáveis com resumo instantâneo.',
      'Tudo integrado em um só app leve: navegador, IA, vídeos, música e filmes.',
      'Gratuito, brasileiro e pronto para celular Android e PC.'
    ],
    faq: [
      { q: 'O Papaléguas grava o que eu pesquiso ou converso com a IA?', a: 'Não. As conversas com a Niara IA e as pesquisas/vídeos do BaixaTube não ficam gravados em histórico.' },
      { q: 'O Papaléguas funciona no celular e no computador?', a: 'Sim. Você pode usar direto pelo navegador em papaleguas.app ou instalar a versão App/PWA no celular Android e no PC.' },
      { q: 'O que é a Niara IA?', a: 'É a inteligência artificial própria do Papaléguas, capaz de responder perguntas, resumir notícias e extrair informações de links sem depender de APIs externas.' }
    ]
  }
};

function esc(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const ALL_GUIDE_LINKS = [
  { href: '/guia/ouvir-youtube-tela-apagada', label: '🎧 Ouvir YouTube com tela apagada' },
  { href: '/guia/assistir-youtube-sem-comercial', label: '📺 Assistir YouTube sem comercial' },
  { href: '/guia/ouvir-musica-gratis-sem-propaganda', label: '🎵 Ouvir música grátis sem propaganda' },
  { href: '/guia/navegador-privado-sem-anuncios', label: '⚡ Conhecer o navegador Papaléguas' }
];

function renderGuideHtml(guide) {
  const fullUrl = `https://papaleguas.app${guide.slug}`;
  const schema = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Article',
        headline: guide.h1,
        description: guide.description,
        url: fullUrl,
        inLanguage: 'pt-BR',
        author: { '@type': 'Organization', name: 'Papaléguas', url: 'https://papaleguas.app/' },
        publisher: {
          '@type': 'Organization',
          name: 'Papaléguas',
          logo: { '@type': 'ImageObject', url: 'https://papaleguas.app/icon-512.png' }
        }
      },
      {
        '@type': 'HowTo',
        name: guide.h1,
        description: guide.description,
        step: guide.steps.map((st, idx) => ({
          '@type': 'HowToStep',
          position: idx + 1,
          name: st.title,
          text: st.text
        }))
      },
      {
        '@type': 'FAQPage',
        mainEntity: guide.faq.map((f) => ({
          '@type': 'Question',
          name: f.q,
          acceptedAnswer: { '@type': 'Answer', text: f.a }
        }))
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Papaléguas', item: 'https://papaleguas.app/' },
          { '@type': 'ListItem', position: 2, name: guide.h1, item: fullUrl }
        ]
      }
    ]
  };

  const otherGuides = ALL_GUIDE_LINKS
    .filter((g) => g.href !== guide.slug)
    .map((g) => `<a class="guide-chip" href="${g.href}">${esc(g.label)}</a>`)
    .join('\n          ');

  const stepsHtml = guide.steps.map((st, i) => `
      <li class="step-card">
        <span class="step-num">${i + 1}</span>
        <div>
          <h3>${esc(st.title)}</h3>
          <p>${esc(st.text)}</p>
        </div>
      </li>`).join('');

  const benefitsHtml = guide.benefits.map((b) => `<li>✓ ${esc(b)}</li>`).join('');
  const faqHtml = guide.faq.map((f) => `
      <details class="faq-item" open>
        <summary>${esc(f.q)}</summary>
        <p>${esc(f.a)}</p>
      </details>`).join('');

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
  <title>${esc(guide.title)}</title>
  <meta name="description" content="${esc(guide.description)}">
  <meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1">
  <link rel="canonical" href="${esc(fullUrl)}">
  <meta property="og:site_name" content="Papaléguas">
  <meta property="og:locale" content="pt_BR">
  <meta property="og:type" content="article">
  <meta property="og:title" content="${esc(guide.title)}">
  <meta property="og:description" content="${esc(guide.description)}">
  <meta property="og:url" content="${esc(fullUrl)}">
  <meta property="og:image" content="https://papaleguas.app/og-banner.jpg">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${esc(guide.title)}">
  <meta name="twitter:description" content="${esc(guide.description)}">
  <meta name="twitter:image" content="https://papaleguas.app/og-banner.jpg">
  <link rel="icon" type="image/png" sizes="192x192" href="/icon-192.png?v=4">
  <script type="application/ld+json">${JSON.stringify(schema)}</script>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; background: #0b0d14; color: #f1f5f9; font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; line-height: 1.6; }
    .topbar { position: sticky; top: 0; z-index: 20; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 18px; background: rgba(11, 13, 20, 0.92); border-bottom: 1px solid rgba(148, 163, 184, 0.16); backdrop-filter: blur(10px); }
    .home-pill { display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; border-radius: 999px; background: rgba(14, 165, 233, 0.16); border: 1px solid rgba(56, 189, 248, 0.45); color: #f8fafc; font-size: 13px; font-weight: 700; text-decoration: none; }
    .home-pill:hover { background: rgba(14, 165, 233, 0.3); }
    .brand-tag { font-size: 13px; color: #94a3b8; font-weight: 600; }
    main { max-width: 820px; margin: 0 auto; padding: 26px 18px 48px; }
    h1 { margin: 0 0 12px; font-size: clamp(24px, 4.5vw, 34px); line-height: 1.22; color: #f8fafc; }
    .lead { margin: 0 0 22px; font-size: 16px; color: #cbd5e1; }
    .cta-row { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 30px; }
    .btn-primary { display: inline-flex; align-items: center; gap: 8px; padding: 12px 20px; border-radius: 12px; background: linear-gradient(135deg, #0284c7, #2563eb); color: #fff; font-weight: 700; font-size: 15px; text-decoration: none; box-shadow: 0 6px 20px rgba(37, 99, 235, 0.35); }
    .btn-secondary { display: inline-flex; align-items: center; gap: 8px; padding: 12px 18px; border-radius: 12px; background: rgba(255, 255, 255, 0.06); border: 1px solid rgba(148, 163, 184, 0.25); color: #e2e8f0; font-weight: 600; font-size: 14px; text-decoration: none; }
    h2 { margin: 28px 0 12px; font-size: 20px; color: #38bdf8; }
    .steps { list-style: none; padding: 0; margin: 0; display: grid; gap: 12px; }
    .step-card { display: flex; gap: 14px; align-items: flex-start; padding: 14px 16px; border-radius: 14px; background: #111827; border: 1px solid rgba(148, 163, 184, 0.16); }
    .step-num { flex: 0 0 30px; height: 30px; border-radius: 50%; display: grid; place-items: center; background: #0284c7; color: #fff; font-weight: 800; font-size: 14px; }
    .step-card h3 { margin: 0 0 4px; font-size: 15.5px; color: #f8fafc; }
    .step-card p { margin: 0; font-size: 14px; color: #cbd5e1; }
    .benefits { list-style: none; padding: 16px 18px; margin: 0; border-radius: 14px; background: rgba(16, 185, 129, 0.08); border: 1px solid rgba(16, 185, 129, 0.24); display: grid; gap: 8px; color: #d1fae5; font-size: 14.5px; }
    .faq-list { display: grid; gap: 10px; }
    .faq-item { padding: 13px 16px; border-radius: 12px; background: #111827; border: 1px solid rgba(148, 163, 184, 0.16); }
    .faq-item summary { cursor: pointer; font-weight: 700; color: #f8fafc; font-size: 15px; }
    .faq-item p { margin: 8px 0 0; color: #cbd5e1; font-size: 14px; }
    .related { margin-top: 32px; padding-top: 20px; border-top: 1px solid rgba(148, 163, 184, 0.16); }
    .guide-chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
    .guide-chip { padding: 8px 13px; border-radius: 999px; background: rgba(56, 189, 248, 0.1); border: 1px solid rgba(56, 189, 248, 0.28); color: #7dd3fc; text-decoration: none; font-size: 13px; font-weight: 600; }
  </style>
</head>
<body>
  <header class="topbar">
    <a class="home-pill" href="/" title="Voltar para a Home">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5L12 3l9 7.5"/><path d="M5 10v10h5v-6h4v6h5V10"/></svg>
      <span>Home</span>
    </a>
    <span class="brand-tag">Guia Papaléguas</span>
  </header>
  <main>
    <h1>${esc(guide.h1)}</h1>
    <p class="lead">${esc(guide.lead)}</p>
    <div class="cta-row">
      <a class="btn-primary" href="${esc(guide.ctaHref)}">${esc(guide.ctaLabel)}</a>
      <a class="btn-secondary" href="${esc(guide.secondaryHref)}">${esc(guide.secondaryLabel)}</a>
    </div>

    <h2>Passo a passo rápido</h2>
    <ol class="steps">${stepsHtml}
    </ol>

    <h2>Principais vantagens</h2>
    <ul class="benefits">${benefitsHtml}</ul>

    <h2>Perguntas frequentes</h2>
    <div class="faq-list">${faqHtml}
    </div>

    <section class="related">
      <h2 style="margin-top:0;">Outros guias do Papaléguas</h2>
      <div class="guide-chips">
          ${otherGuides}
          <a class="guide-chip" href="/filmes">🎬 Filmes Online Grátis</a>
          <a class="guide-chip" href="/chat">⚡ Niara IA</a>
      </div>
    </section>
  </main>
</body>
</html>`;
}

const http = require('http');

const NOTICIAS_REFRESH_MS = 10 * 60 * 1000; // 10 minutos
let _noticiasPageCache = { ts: 0, html: '' };

function fetchLocalLatestNews(forceRefresh = false, timeoutMs = 4500) {
  return new Promise((resolve) => {
    const req = http.get({
      host: '127.0.0.1',
      port: Number(process.env.PORT) || 8080,
      path: forceRefresh ? '/api/latest-news?refresh=1' : '/api/latest-news',
      timeout: timeoutMs,
      headers: { 'User-Agent': 'Papaleguas-SSR-Internal/1.0' }
    }, (res) => {
      let body = '';
      res.on('data', (c) => { if (body.length < 300000) body += c; });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(body);
          resolve(Array.isArray(parsed && parsed.items) ? parsed.items : []);
        } catch (e) {
          resolve([]);
        }
      });
    });
    req.on('timeout', () => { try { req.destroy(); } catch (e) {} resolve([]); });
    req.on('error', () => resolve([]));
  });
}

function renderNoticiasPageHtml(items, updatedAtIso) {
  const safeList = Array.isArray(items) ? items.slice(0, 36) : [];
  const updatedBr = new Date(updatedAtIso || Date.now()).toLocaleTimeString('pt-BR', {
    hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo'
  });
  const schema = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'CollectionPage',
        name: 'Últimas Notícias de Hoje no Brasil e no Mundo | Papaléguas',
        description: 'Acompanhe as últimas notícias do Brasil, economia, política, tecnologia e mundo atualizadas a cada 10 minutos com resumo por IA no Papaléguas.',
        url: 'https://papaleguas.app/noticias',
        inLanguage: 'pt-BR',
        dateModified: updatedAtIso
      },
      {
        '@type': 'ItemList',
        name: 'Últimas Notícias de Hoje',
        numberOfItems: safeList.length,
        itemListElement: safeList.slice(0, 20).map((it, idx) => ({
          '@type': 'ListItem',
          position: idx + 1,
          name: String(it && it.title || '').trim(),
          url: String(it && it.sourceUrl || 'https://papaleguas.app/noticias')
        }))
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Papaléguas', item: 'https://papaleguas.app/' },
          { '@type': 'ListItem', position: 2, name: 'Últimas Notícias', item: 'https://papaleguas.app/noticias' }
        ]
      }
    ]
  };

  const cardsHtml = safeList.length > 0
    ? safeList.map((it) => {
        const title = esc(it && it.title || '');
        const summary = esc(String(it && it.summary || '').slice(0, 260));
        const cat = esc(it && it.category || 'Brasil');
        const src = esc(it && it.source || 'Portal');
        const age = esc(it && it.ageLabel || 'hoje');
        const href = esc(it && it.sourceUrl || '/');
        return `<article class="news-card">
        <div class="news-meta"><span class="news-cat">${cat}</span><span>${src} • ${age}</span></div>
        <h2><a href="${href}" target="_blank" rel="noopener noreferrer nofollow">${title}</a></h2>
        ${summary ? `<p>${summary}</p>` : ''}
      </article>`;
      }).join('\n      ')
    : '<p style="color:#94a3b8;">Atualizando o feed de notícias agora. Recarregue em alguns segundos.</p>';

  const guideLinks = ALL_GUIDE_LINKS
    .map((g) => `<a class="guide-chip" href="${g.href}">${esc(g.label)}</a>`)
    .join('\n        ');

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
  <meta http-equiv="refresh" content="600">
  <title>Últimas Notícias de Hoje no Brasil e no Mundo | Papaléguas</title>
  <meta name="description" content="Acompanhe as últimas notícias de hoje no Brasil, economia, política, tecnologia e mundo atualizadas a cada 10 minutos no Papaléguas.">
  <meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1">
  <link rel="canonical" href="https://papaleguas.app/noticias">
  <meta property="og:site_name" content="Papaléguas">
  <meta property="og:locale" content="pt_BR">
  <meta property="og:type" content="website">
  <meta property="og:title" content="Últimas Notícias de Hoje no Brasil e no Mundo | Papaléguas">
  <meta property="og:description" content="Notícias de hoje atualizadas a cada 10 minutos de 12 veículos confiáveis do Brasil com resumo por IA.">
  <meta property="og:url" content="https://papaleguas.app/noticias">
  <meta property="og:image" content="https://papaleguas.app/og-banner.jpg">
  <meta name="twitter:card" content="summary_large_image">
  <link rel="icon" type="image/png" sizes="192x192" href="/icon-192.png?v=4">
  <script type="application/ld+json">${JSON.stringify(schema)}</script>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; background: #0b0d14; color: #f1f5f9; font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; line-height: 1.55; }
    .topbar { position: sticky; top: 0; z-index: 20; display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 11px 18px; background: rgba(11, 13, 20, 0.94); border-bottom: 1px solid rgba(148, 163, 184, 0.16); backdrop-filter: blur(10px); }
    .home-pill { display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; border-radius: 999px; background: rgba(14, 165, 233, 0.16); border: 1px solid rgba(56, 189, 248, 0.45); color: #f8fafc; font-size: 13px; font-weight: 700; text-decoration: none; }
    .top-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .top-link { padding: 6px 11px; border-radius: 999px; background: rgba(255, 255, 255, 0.06); border: 1px solid rgba(148, 163, 184, 0.22); color: #e2e8f0; font-size: 12.5px; font-weight: 600; text-decoration: none; }
    main { max-width: 1040px; margin: 0 auto; padding: 22px 16px 46px; }
    h1 { margin: 0 0 6px; font-size: clamp(22px, 4vw, 31px); color: #f8fafc; }
    .sub { margin: 0 0 18px; font-size: 14px; color: #94a3b8; }
    .news-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(290px, 1fr)); gap: 12px; }
    .news-card { padding: 14px 16px; border-radius: 14px; background: #111827; border: 1px solid rgba(148, 163, 184, 0.16); display: flex; flex-direction: column; gap: 8px; }
    .news-meta { display: flex; justify-content: space-between; align-items: center; gap: 8px; font-size: 11.5px; color: #94a3b8; }
    .news-cat { padding: 2px 8px; border-radius: 999px; background: rgba(56, 189, 248, 0.14); color: #7dd3fc; font-weight: 700; }
    .news-card h2 { margin: 0; font-size: 15.5px; line-height: 1.35; }
    .news-card h2 a { color: #f8fafc; text-decoration: none; }
    .news-card h2 a:hover { color: #38bdf8; }
    .news-card p { margin: 0; font-size: 13px; color: #cbd5e1; }
    .guides { margin-top: 28px; padding-top: 18px; border-top: 1px solid rgba(148, 163, 184, 0.16); display: flex; flex-wrap: wrap; gap: 8px; }
    .guide-chip { padding: 7px 12px; border-radius: 999px; background: rgba(56, 189, 248, 0.1); border: 1px solid rgba(56, 189, 248, 0.25); color: #7dd3fc; text-decoration: none; font-size: 12.5px; font-weight: 600; }
  </style>
</head>
<body>
  <header class="topbar">
    <a class="home-pill" href="/" title="Voltar para a Home">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5L12 3l9 7.5"/><path d="M5 10v10h5v-6h4v6h5V10"/></svg>
      <span>Home</span>
    </a>
    <div class="top-actions">
      <a class="top-link" href="/chat">⚡ Niara IA</a>
      <a class="top-link" href="/baixatube">📺 BaixaTube</a>
      <a class="top-link" href="/musica">🎵 Música</a>
    </div>
  </header>
  <main>
    <h1>Últimas Notícias de Hoje no Brasil e no Mundo</h1>
    <p class="sub">Atualizado automaticamente a cada 10 minutos • Última atualização: <strong>${esc(updatedBr)}</strong> • ${safeList.length} manchetes selecionadas</p>
    <section class="news-grid">
      ${cardsHtml}
    </section>
    <nav class="guides" aria-label="Guias e ferramentas Papaléguas">
      ${guideLinks}
    </nav>
  </main>
</body>
</html>`;
}

async function handleSeoGuides(req, res, pathname) {
  const cleanPath = String(pathname || '').replace(/\/+$/, '');
  if (cleanPath === '/noticias') {
    const now = Date.now();
    if (!_noticiasPageCache.html || (now - _noticiasPageCache.ts) >= NOTICIAS_REFRESH_MS) {
      const cachedMem = global.__pplLatestNewsCache && global.__pplLatestNewsCache.get('latest_news:pt');
      let items = (cachedMem && Array.isArray(cachedMem.items) && (now - (cachedMem.ts || 0)) < NOTICIAS_REFRESH_MS)
        ? cachedMem.items
        : [];
      if (items.length === 0) {
        items = await fetchLocalLatestNews(true, 4500);
      }
      if (items.length === 0 && cachedMem && Array.isArray(cachedMem.items)) {
        items = cachedMem.items;
      }
      _noticiasPageCache = {
        ts: now,
        html: renderNoticiasPageHtml(items, new Date(now).toISOString())
      };
    }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=600, stale-while-revalidate=60'
    });
    res.end(_noticiasPageCache.html);
    return true;
  }

  const guide = GUIDES[cleanPath];
  if (!guide) return false;
  const html = renderGuideHtml(guide);
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'public, max-age=1800'
  });
  res.end(html);
  return true;
}

module.exports = {
  GUIDES,
  handleSeoGuides
};
