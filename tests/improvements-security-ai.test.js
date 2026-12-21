'use strict';
// =========================================================================
// PAPALÉGUAS - SUÍTE DE TESTES: IA MULTI-PROVEDOR, SEGURANÇA, PERFORMANCE & MERCADO
// =========================================================================

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const aiClient = require('../main/ai-client');
const { redactSensitive } = require('../main/log-redact');
const { RateLimiter } = require('../main/security/rate-limit');
const { createRequestGuard } = require('../main/security/request-guard');
const adminRoutes = require('../main/routes/admin');
const { buildIpCamLiveHtml } = require('../main/routes/ipcam-live');
const pythonRunner = require('../main/python-runner');
const { sendCompressed } = require('../main/compression');
const marketAnalyzer = require('../main/market-analyzer');
const siteAgent = require('../main/site-agent');
const curatorRoutes = require('../main/routes/curator');
const pplRuntime = require('../papaleguas-lang/runtime');
const vm = require('vm');

function mockReq({ ip = '203.0.113.50', cfIp = '', method = 'GET', url = '/', headers = {} } = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = { ...headers };
  if (cfIp) req.headers['cf-connecting-ip'] = cfIp;
  req.socket = { remoteAddress: ip };
  req.destroy = () => {};
  return req;
}

function mockRes() {
  const res = new EventEmitter();
  res.statusCode = 200;
  res.headers = {};
  res.headersSent = false;
  res.writableEnded = false;
  res.destroyed = false;
  res.body = '';
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  res.writeHead = (code, hdrs = {}) => {
    res.statusCode = code;
    res.headersSent = true;
    for (const [k, v] of Object.entries(hdrs)) res.headers[k.toLowerCase()] = v;
  };
  res.end = (chunk = '') => {
    res.body = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk || '');
    res.writableEnded = true;
    res.emit('finish');
  };
  return res;
}

test('ai-client: 100% Papaléguas PPL-AI nativa (ChatML, extração JSON e zero provedores externos)', () => {
  const { buildChatMlPrompt, extractCleanContent } = aiClient._internals;

  const prompt = buildChatMlPrompt({
    messages: [
      { role: 'system', content: 'Você é o Agente Papaléguas.' },
      { role: 'user', content: 'Responda em JSON o resultado de 2+2.' }
    ],
    response_format: { type: 'json_object' }
  });

  assert.ok(prompt.includes('<|im_start|>system\nVocê é o Agente Papaléguas.'));
  assert.ok(prompt.includes('<|im_start|>user\nResponda em JSON o resultado de 2+2.<|im_end|>'));
  assert.ok(prompt.endsWith('<|im_start|>assistant\n'));

  const cleanJson = extractCleanContent('```json\n{"resultado": 4}\n```<|im_end|>', true);
  assert.deepEqual(JSON.parse(cleanJson), { resultado: 4 });

  const cleanText = extractCleanContent('O resultado é 4.<|im_end|>lixo', false);
  assert.equal(cleanText, 'O resultado é 4.');

  const status = aiClient.getAiStatus();
  assert.equal(status.provider, 'papaleguas-ppl-ai');
  assert.equal(status.nativeEnabled, true);
  assert.equal(status.openaiEnabled, false);
  assert.equal(status.geminiEnabled, false);
  assert.equal(status.grokEnabled, false);
  assert.deepEqual(status.availableProviders, ['papaleguas-ppl-ai']);
  assert.equal(aiClient.hasOpenAi(), false);
  assert.equal(aiClient.hasGemini(), false);
  assert.equal(aiClient.hasGrok(), false);
  assert.equal(aiClient.providerLabel(), 'Papaléguas PPL-AI');
});

test('Higiene de segredos e redaction de logs (OpenAI, Gemini AIza/AQ, xAI) + privacy_shield.ppl', () => {
  const trackedFiles = ['main/gpt-agent.js', 'main/ai-client.js', 'main/server.js'];
  for (const rel of trackedFiles) {
    const src = fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
    assert.equal(/sk-proj-[A-Za-z0-9_-]{20,}/.test(src), false, `${rel} não pode conter chave OpenAI hardcoded`);
    assert.equal(/AIza[0-9A-Za-z_-]{20,}/.test(src), false, `${rel} não pode conter chave Gemini hardcoded`);
    assert.equal(/AQ\.Ab8[A-Za-z0-9_-]{15,}/.test(src), false, `${rel} não pode conter chave Google AQ hardcoded`);
  }

  const sample = 'keys: sk-proj-abcdef1234567890 AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz1234 AQ.Ab8RN6LMuHTi0RUVbZVri97H7wJNgA_FaWlub0 xai-1234567890abcdef';
  const clean = redactSensitive(sample);
  assert.equal(clean.includes('sk-proj-'), false);
  assert.equal(clean.includes('AIzaSy'), false);
  assert.equal(clean.includes('AQ.Ab8RN6'), false);
  assert.equal(clean.includes('xai-12345'), false);

  const privacyPpl = pplRuntime.loadNativeModule('privacy_shield');
  assert.ok(privacyPpl, 'privacy_shield.ppl.node deve estar carregado');
  assert.equal(privacyPpl.is_private_or_lan_ip('172.24.10.5'), true);
  assert.equal(privacyPpl.is_private_or_lan_ip('169.254.1.2'), true);
  assert.equal(privacyPpl.is_private_or_lan_ip('8.8.8.8'), false);
  assert.equal(privacyPpl.has_sensitive_log_pattern('AQ.Ab8RN6LMuHTi0RUVbZVri97'), true);
  assert.equal(privacyPpl.has_sensitive_log_pattern('AIzaSyTestKey1234567890'), true);
});

test('RequestGuard não bloqueia por volume de requisições por dispositivo e mantém proteção anti-scanner', () => {
  const rl = new RateLimiter({ windowMs: 10000, max: 100 });
  const t0 = 500000;
  for (let i = 0; i < 12; i++) rl.hit('198.51.100.2', t0 + i * 10);
  assert.equal(rl.getEstimatedCount('198.51.100.2', t0 + 200), 12);

  const guard = createRequestGuard({ secret: 'd'.repeat(64) });
  try {
    const ip = '198.51.100.55';
    for (let i = 0; i < 120; i++) {
      const req = mockReq({ cfIp: ip });
      const res = mockRes();
      assert.equal(guard.check(req, res, '/api/ping'), false);
    }
    const stats = guard.getPplShieldStats();
    assert.equal(stats.rateLimitDisabled, true);
  } finally {
    guard.stop();
  }
});

test('Rotas admin protegem /api/telegram-bot/status e /api/telegram-bot/set-token contra acesso público', async () => {
  let forbiddenCalls = 0;
  let tokenUpdated = false;
  const ctxBase = {
    PORT: 8080,
    telegramBot: {
      getStatus: () => ({ enabled: true }),
      setToken: async () => { tokenUpdated = true; return { ok: true }; }
    },
    papaleguasTracker: { extractClientIp: () => '203.0.113.10', isPrivateIp: () => false, validateSession: () => false },
    isLocalAdminRequest: () => false,
    sendForbiddenAdminResponse: (res) => {
      forbiddenCalls += 1;
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Forbidden' }));
    }
  };

  const r1 = mockRes();
  await adminRoutes.handle(mockReq({ method: 'GET' }), r1, { ...ctxBase, pathname: '/api/telegram-bot/status' });
  assert.equal(r1.statusCode, 403);

  const r2 = mockRes();
  await adminRoutes.handle(mockReq({ method: 'POST' }), r2, { ...ctxBase, pathname: '/api/telegram-bot/set-token', body: { token: 'hacked' } });
  assert.equal(r2.statusCode, 403);
  assert.equal(tokenUpdated, false);
  assert.equal(forbiddenCalls, 2);
});

test('ipcam-live escapa quebra de tag </script> na URL da câmera (anti-XSS)', () => {
  const evilUrl = 'http://cam.example/</script><script>alert(1)</script>';
  const html = buildIpCamLiveHtml({
    camUrl: evilUrl,
    camTitle: 'Cam <script>',
    clientId: 'cli_test',
    escapeHtml: (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  });
  assert.equal(html.includes('</script><script>alert(1)'), false);
  assert.ok(html.includes('\\u003c/script\\u003e'));
});

test('python-runner sanitiza nomes de pacotes pip contra injeção de comandos e vincula em 127.0.0.1', () => {
  assert.equal(pythonRunner.sanitizePythonPackageName('flask'), 'flask');
  assert.equal(pythonRunner.sanitizePythonPackageName('scikit-learn'), 'scikit-learn');
  assert.equal(pythonRunner.sanitizePythonPackageName('flask; rm -rf /'), '');
  assert.equal(pythonRunner.sanitizePythonPackageName('$(whoami)'), '');
  assert.equal(pythonRunner.sanitizePythonPackageName('--index-url=http://evil'), '');
  assert.equal(pythonRunner.sanitizePythonPackageName('pkg && id'), '');

  const src = fs.readFileSync(path.join(__dirname, '../main/python-runner.js'), 'utf8');
  assert.equal(src.includes("host='0.0.0.0'"), false, 'Servidores Python não devem escutar em 0.0.0.0');
  assert.ok(src.includes('_retried: true'), 'Auto-cura deve limitar recursão com _retried');
});

test('compression: protege contra resposta já encerrada e identifica tráfego Cloudflare', () => {
  const req = mockReq({ ip: '127.0.0.1', cfIp: '198.51.100.12', headers: { 'accept-encoding': 'gzip' } });
  const res = mockRes();
  res.headersSent = true;
  res.writableEnded = true;
  assert.doesNotThrow(() => {
    sendCompressed(req, res, 200, { 'Content-Type': 'text/plain' }, 'A'.repeat(4000));
  });
});

test('market-analyzer: elimina falsos positivos, preserva precisão de micro-criptos (PEPE), moeda EUR e simulação US/BR', async () => {
  // Não deve sequestrar buscas comuns
  assert.equal(marketAnalyzer.isMarketQuery('filme de ação'), false);
  assert.equal(marketAnalyzer.isMarketQuery('lançamentos netflix 2026'), false);
  assert.equal(marketAnalyzer.isMarketQuery('preço de notebook barato'), false);
  assert.equal(marketAnalyzer.isMarketQuery('como baixar música no papaléguas'), false);

  // Deve continuar detectando consultas financeiras reais
  assert.equal(marketAnalyzer.isMarketQuery('analise bitcoin'), true);
  assert.equal(marketAnalyzer.isMarketQuery('PETR4'), true);
  assert.equal(marketAnalyzer.isMarketQuery('ações netflix'), true);
  assert.equal(marketAnalyzer.isMarketQuery('cotação apple'), true);
  assert.equal(marketAnalyzer.isMarketQuery('ouro'), true);

  // Precisão sub-centavo (PEPE ~0.00000842)
  const candles = Array.from({ length: 25 }, (_, i) => {
    const base = 0.000008 + i * 0.00000002;
    return { open: base, high: base * 1.03, low: base * 0.97, close: base * 1.01, volume: 100000 };
  });
  const pepeAsset = { id: 'PEPE', name: 'Pepe (PEPE)', kind: 'crypto', currency: 'USD', sourceUrl: 'https://binance.com' };
  const analysis = marketAnalyzer.computeTechnicalAnalysis(pepeAsset, {
    provider: 'Binance',
    providerHost: 'binance.com',
    current: 0.00000842,
    pct24h: 2.5,
    candles
  }, 5.8);

  assert.ok(analysis.stopLoss > 0 && analysis.stopLoss < analysis.buyLow, 'stopLoss de PEPE deve ficar abaixo de buyLow');
  assert.ok(analysis.buyLow < analysis.buyHigh && analysis.sellLow < analysis.sellHigh);
  assert.ok(analysis.riskReward > 0, 'R/R de PEPE deve ser positivo sem perda de precisão inteira');
  assert.ok(marketAnalyzer.formatPrice(0.00000842, 'USD').includes('0,00000842'), 'formatPrice deve mostrar 8 casas decimais para < 0.0001');

  // currencyOverride para ações europeias (EUR)
  const sapAsset = { id: 'SAP.DE', name: 'SAP SE (SAP.DE)', kind: 'stock_us', currency: 'USD', sourceUrl: 'https://finance.yahoo.com' };
  const eurCandles = Array.from({ length: 20 }, (_, i) => ({ open: 200 + i, high: 204 + i, low: 198 + i, close: 201 + i, volume: 1000 }));
  const eurAnalysis = marketAnalyzer.computeTechnicalAnalysis(sapAsset, {
    provider: 'Yahoo Finance',
    providerHost: 'finance.yahoo.com',
    current: 220,
    pct24h: 1.1,
    currencyOverride: 'EUR',
    candles: eurCandles
  }, 5.8);
  assert.equal(eurAnalysis.currency, 'EUR');
  assert.ok(marketAnalyzer.formatPrice(220, 'EUR').startsWith('€ '));

  // Simulação de aporte com formato US ($1000.50) e BR (1.500,50 reais)
  const simUs = await marketAnalyzer.answerInteractiveMarketFollowUp('quero investir $1000.50', [eurAnalysis]);
  assert.equal(simUs.handled, true);
  assert.ok(simUs.reply.includes('US$ 1.000,50'), `esperava US$ 1.000,50, obteve: ${simUs.reply}`);

  const simBr = await marketAnalyzer.answerInteractiveMarketFollowUp('tenho 1.500,50 reais', [eurAnalysis]);
  assert.equal(simBr.handled, true);
  assert.ok(simBr.reply.includes('R$ 1.500,50'), `esperava R$ 1.500,50, obteve: ${simBr.reply}`);
});

test('site-agent: responde chat local sem travar e não captura perguntas gerais do site após contexto de mercado', async () => {
  const res = mockRes();
  await siteAgent.handleSiteAgentChat(
    mockReq({ method: 'POST', ip: '127.0.0.1' }),
    res,
    { message: 'Como criar playlist e baixar músicas?', clientId: 'test_agent_1' },
    { aiClient: null, botCommander: null }
  );
  assert.equal(res.statusCode, 200);
  const parsed = JSON.parse(res.body);
  assert.equal(parsed.ok, true);
  assert.ok(/playlist|música/i.test(parsed.reply));
});

test('Blindagem de regressão: webview sandbox, rotas restritas em server.js e clearRamTempFiles seguro', () => {
  const preloadSrc = fs.readFileSync(path.join(__dirname, '../main/preload-webview.js'), 'utf8');
  assert.ok(preloadSrc.includes('isProxiedRemotePage'), 'preload-webview deve isolar páginas /proxy');
  assert.ok(preloadSrc.includes('if (isInternalPage) {\n  window.addEventListener(\'message\''), 'listener postMessage privilegiado deve ficar dentro de if (isInternalPage)');

  const serverSrc = fs.readFileSync(path.join(__dirname, '../main/server.js'), 'utf8');
  assert.ok(serverSrc.includes("if (pathname.startsWith('/api/python/')) {\n      if (!isLocalAdminRequest(req))"), '/api/python/* deve exigir isLocalAdminRequest');
  assert.ok(serverSrc.includes("if (pathname === '/api/clear-traces') {\n      if (!isLocalAdminRequest(req))"), '/api/clear-traces deve exigir isLocalAdminRequest');
  assert.ok(serverSrc.includes("if (pathname === '/api/site-agent/feedbacks/clear' && req.method === 'POST') {\n        if (!isLocalAdminRequest(req))"), '/api/site-agent/feedbacks/clear deve exigir isLocalAdminRequest');
  assert.ok(serverSrc.includes('isPapaleguasOwnedTempName'), 'clearRamTempFiles deve apagar apenas arquivos temporários do Papaléguas');
  assert.ok(serverSrc.includes('isSafeCamCType'), '/api/ipcam-frame deve validar Content-Type');
  assert.equal(serverSrc.includes('onionSearch && typeof onionSearch.checkOnionAlive'), false, 'ReferenceError onionSearch deve estar corrigido');
});

function loadBaixaTubeTopicHelpersFromServer() {
  const serverSrc = fs.readFileSync(path.join(__dirname, '../main/server.js'), 'utf8');
  const startIdx = serverSrc.indexOf('const GENERIC_HOME_CATEGORIES = new Set(');
  const endIdx = serverSrc.indexOf('function filterVideosByCountryRelevance(');
  assert.ok(startIdx > 0 && endIdx > startIdx, 'Helpers de aderência de tema devem existir em main/server.js');
  const snippet = serverSrc.slice(startIdx, endIdx);
  const sandbox = {
    normalizeDjText: (str) => String(str || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim(),
    textHasEastAsianScript: (t) => /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(String(t || '')),
    isEastAsianHeavyTitle: () => false
  };
  vm.runInNewContext(
    `${snippet}\nthis.exports = { isGenericHomeCategory, themeMatchTokens, tokenMatchesText, scoreTopicMatchForVideo, keepThemeVideos, filterRelatedVideosOnTopic };`,
    sandbox
  );
  return sandbox.exports;
}

test('BaixaTube helpers: filtram tema por fronteira de palavra, removem stopwords e bloqueiam ruído fora do tema', () => {
  const {
    isGenericHomeCategory,
    tokenMatchesText,
    keepThemeVideos,
    filterRelatedVideosOnTopic
  } = loadBaixaTubeTopicHelpersFromServer();

  assert.equal(isGenericHomeCategory('noticias'), true);
  assert.equal(isGenericHomeCategory('em alta'), true);
  assert.equal(isGenericHomeCategory('bolo de cenoura'), false);

  // Fronteira de palavra: "ia" não pode casar com "dia" ou "notícia"
  assert.equal(tokenMatchesText('ia', 'bom dia brasil hoje', 'bomdiabrasilhoje'), 0);
  assert.ok(tokenMatchesText('ia', 'curso de ia generativa', 'cursodeiagenerativa') >= 2);

  // Stopwords ("como", "fazer") não podem aprovar vídeos fora do tema
  const mixedSearch = [
    { id: 'off1', title: 'Como fazer dinheiro rápido no Pix hoje', channel: 'Renda Extra' },
    { id: 'off2', title: 'Melhores lances Flamengo x Palmeiras', channel: 'Esporte Total' },
    { id: 'on1', title: 'Bolo de cenoura fofinho com cobertura de chocolate', channel: 'Cozinha Prática' },
    { id: 'on2', title: 'Receita fácil de bolo de cenoura de liquidificador', channel: 'Chef Ana' }
  ];
  const kept = keepThemeVideos(mixedSearch, 'como fazer bolo de cenoura', { strict: true });
  assert.deepEqual(kept.map((v) => v.id), ['on1', 'on2']);

  // Recomendações abaixo do vídeo clicado removem ruído aleatório do Up Next
  const mixedRelated = [
    { id: 'noise1', title: 'Plantão de Notícias Política Agora', channel: 'Jornal TV' },
    { id: 'noise2', title: 'Top 10 Gols da Rodada Brasileirão', channel: 'Futebol HD' },
    { id: 'rel1', title: 'Cobertura de Chocolate para Bolo de Cenoura', channel: 'Doces da Bia' },
    { id: 'rel2', title: 'Segredo do Bolo de Cenoura não solar', channel: 'Cozinha Prática' }
  ];
  const filteredRel = filterRelatedVideosOnTopic(mixedRelated, {
    title: 'Bolo de cenoura fofinho com cobertura de chocolate',
    channel: 'Cozinha Prática',
    query: 'bolo de cenoura'
  });
  assert.deepEqual(filteredRel.map((v) => v.id), ['rel1', 'rel2']);
});

test('BaixaTube rotas: pesquisa por tema e recomendações de vídeo clicado não fogem do tema nem misturam curtidas aleatórias', async () => {
  const helpers = loadBaixaTubeTopicHelpersFromServer();
  const deviceId = 'dev_topic_test_999';
  const baseCtx = {
    extractRequestDeviceIp: () => '127.0.0.1',
    getClientCountryCode: async () => 'BR',
    getOrCreateClientSession: () => ({ id: 'sess_test' }),
    getHlForCountry: () => 'pt-BR',
    isGenericHomeCategory: helpers.isGenericHomeCategory,
    keepThemeVideos: helpers.keepThemeVideos,
    filterRelatedVideosOnTopic: helpers.filterRelatedVideosOnTopic,
    extractRelatedKeywords: () => 'bolo cenoura fofinho'
  };

  try {
    // 1. Registra uma curtida totalmente fora do tema ("Flamengo futebol") e uma descurtida para o dispositivo
    const likeRes = mockRes();
    await curatorRoutes.handle(mockReq({ method: 'POST', ip: '127.0.0.1' }), likeRes, {
      ...baseCtx,
      pathname: '/api/video-feedback',
      reqUrl: new URL('http://localhost/api/video-feedback'),
      body: { deviceId, action: 'like', videoId: 'liked_fut1', title: 'Melhores lances Flamengo x Palmeiras Libertadores', channel: 'Esporte TV' },
      getAiCuratorSuggestions: async () => ({ success: true, items: [{ id: 'liked_rel_fut', title: 'Gols do Flamengo ontem', channel: 'Esporte TV' }] })
    });
    assert.equal(likeRes.statusCode, 200);

    const dislikeRes = mockRes();
    await curatorRoutes.handle(mockReq({ method: 'POST', ip: '127.0.0.1' }), dislikeRes, {
      ...baseCtx,
      pathname: '/api/video-feedback',
      reqUrl: new URL('http://localhost/api/video-feedback'),
      body: { deviceId, action: 'dislike', videoId: 'bolo_disliked', title: 'Bolo de cenoura queimado', channel: 'Canal Ruim' }
    });
    assert.equal(dislikeRes.statusCode, 200);

    // 2. Pesquisa por tema em /api/youtube-recent
    const searchCalls = [];
    const recentRes = mockRes();
    const recentUrl = new URL(`http://localhost/api/youtube-recent?q=${encodeURIComponent('como fazer bolo de cenoura')}&custom=1&includeLiked=0&deviceId=${deviceId}&country=BR&manual=1`);
    await curatorRoutes.handle(mockReq({ method: 'GET', url: recentUrl.pathname + recentUrl.search, ip: '127.0.0.1' }), recentRes, {
      ...baseCtx,
      pathname: '/api/youtube-recent',
      reqUrl: recentUrl,
      getDynamicRecentYoutubeQuery: (q, forceCustom) => ({ query: q, sortByRecent: !forceCustom, isCustomQuery: true, searchMode: '' }),
      searchYoutubeVideos: async (query, hl, sortByRecent, timeFilter) => {
        searchCalls.push({ query, sortByRecent, timeFilter });
        return [
          { id: 'bolo_ok1', title: 'Bolo de cenoura fofinho fácil', channel: 'Cozinha A', publishedTime: '2 months ago' },
          { id: 'bolo_disliked', title: 'Bolo de cenoura queimado', channel: 'Canal Ruim', publishedTime: '1 hour ago' },
          { id: 'fut_like_match', title: 'Flamengo x Palmeiras Libertadores hoje', channel: 'Esporte TV', publishedTime: '10 minutes ago' },
          { id: 'spam_pix', title: 'Como fazer dinheiro no Pix agora', channel: 'Spam Pix', publishedTime: '5 minutes ago' },
          { id: 'bolo_ok2', title: 'Receita de bolo de cenoura com chocolate', channel: 'Cozinha B', publishedTime: '1 year ago' }
        ];
      },
      fetchGoogleTrends: async () => []
    });
    assert.equal(recentRes.statusCode, 200);
    const recentJson = JSON.parse(recentRes.body);
    assert.equal(recentJson.success, true);
    assert.equal(searchCalls[0].sortByRecent, false, 'Pesquisa personalizada deve usar relevância do YouTube e não ordenação forçada por última hora');
    assert.equal(searchCalls[0].timeFilter, 'none');
    assert.deepEqual(recentJson.videos.map((v) => v.id), ['bolo_ok1', 'bolo_ok2']);
    assert.equal(recentJson.likedRelatedVideos.length, 0, 'Pesquisa personalizada não deve injetar curtidas aleatórias');

    // 3. Clique em um vídeo em /api/curator-recommendations
    const curatorCalls = [];
    let trendingCalled = false;
    const recRes = mockRes();
    await curatorRoutes.handle(mockReq({ method: 'POST', ip: '127.0.0.1' }), recRes, {
      ...baseCtx,
      pathname: '/api/curator-recommendations',
      reqUrl: new URL('http://localhost/api/curator-recommendations'),
      body: {
        deviceId,
        currentVideoId: 'bolo_ok1',
        currentTitle: 'Bolo de cenoura fofinho fácil',
        currentChannel: 'Cozinha A',
        currentQuery: 'como fazer bolo de cenoura',
        page: 1,
        timeFilter: 'none',
        country: 'BR',
        isManualCountry: true
      },
      fetchTrendingVideos: async () => {
        trendingCalled = true;
        return [{ id: 'trend_off', title: 'Trending Aleatório', channel: 'Viral' }];
      },
      getAiCuratorSuggestions: async (opts) => {
        curatorCalls.push(opts);
        return {
          success: true,
          reason: 'Relacionados ao vídeo',
          items: [
            { id: 'bolo_rel1', title: 'Bolo de cenoura com calda crocante', channel: 'Cozinha C' },
            { id: 'bolo_rel2', title: 'Bolo de cenoura fofinho sem erro', channel: 'Cozinha A' },
            { id: 'bolo_disliked', title: 'Bolo de cenoura queimado', channel: 'Canal Ruim' }
          ]
        };
      },
      searchYoutubeVideos: async () => [
        { id: 'backup_off', title: 'Flamengo x Palmeiras Libertadores ao vivo', channel: 'Esporte TV' },
        { id: 'backup_on', title: 'Receita bolo de cenoura de liquidificador', channel: 'Chef D' }
      ]
    });

    assert.equal(recRes.statusCode, 200);
    const recJson = JSON.parse(recRes.body);
    assert.equal(recJson.success, true);
    assert.equal(trendingCalled, false, 'Não deve cair em trending genérico ao recomendar para vídeo clicado');
    // Apenas 1 chamada imediata (sem segunda semente de curtidas aleatórias!)
    assert.equal(curatorCalls.length, 1);
    assert.equal(curatorCalls[0].currentVideoId, 'bolo_ok1');
    assert.deepEqual(recJson.items.map((v) => v.id), ['bolo_rel1', 'bolo_rel2', 'backup_on']);

    // 4. Scroll infinito de tema personalizado não injeta "mercado noticias 2026"
    const scrollQueries = [];
    const scrollRes = mockRes();
    await curatorRoutes.handle(mockReq({ method: 'POST', ip: '127.0.0.1' }), scrollRes, {
      ...baseCtx,
      pathname: '/api/curator-recommendations',
      reqUrl: new URL('http://localhost/api/curator-recommendations'),
      body: {
        deviceId,
        currentQuery: 'astronomia buraco negro',
        page: 2,
        timeFilter: 'hour',
        country: 'BR',
        isManualCountry: true
      },
      rotateThemeSearchQueries: (q) => ({ queries: [q, `${q} explicacao`], searchMode: '', isCustomQuery: true }),
      searchYoutubeVideos: async (term) => {
        scrollQueries.push(term);
        return [
          { id: 'astro1', title: 'O que acontece dentro de um buraco negro na astronomia', channel: 'Space Today' },
          { id: 'off_mkt', title: 'Mercado notícias 2026 dólar hoje', channel: 'Economia' }
        ];
      }
    });
    assert.equal(scrollRes.statusCode, 200);
    const scrollJson = JSON.parse(scrollRes.body);
    assert.equal(scrollQueries.some((q) => /mercado noticias 2026/i.test(q)), false);
    assert.deepEqual(scrollJson.items.map((v) => v.id), ['astro1']);
  } finally {
    // Remove entradas de teste para não deixar lixo nas preferências em disco
    for (const vid of ['liked_fut1', 'bolo_disliked']) {
      await curatorRoutes.handle(mockReq({ method: 'POST', ip: '127.0.0.1' }), mockRes(), {
        ...baseCtx,
        pathname: '/api/video-feedback',
        reqUrl: new URL('http://localhost/api/video-feedback'),
        body: { deviceId, action: 'remove', videoId: vid }
      }).catch(() => {});
    }
    const os = require('os');
    for (const prefsPath of [
      path.join(os.homedir(), '.config', 'papaleguas_prefs', 'device_video_prefs.json'),
      path.join(os.homedir(), '.papaleguas_downloads', 'device_video_prefs.json'),
      path.join(__dirname, '../data/device_video_prefs.json')
    ]) {
      try {
        if (!fs.existsSync(prefsPath)) continue;
        const parsed = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
        if (parsed && parsed.devices) {
          let dirty = false;
          for (const k of Object.keys(parsed.devices)) {
            if (k.includes(deviceId)) { delete parsed.devices[k]; dirty = true; }
          }
          if (dirty) fs.writeFileSync(prefsPath, JSON.stringify(parsed, null, 2), 'utf8');
        }
      } catch (e) {}
    }
  }
});

test('BaixaTube Curtidos: sem curtidas retorna vazio (zero recomendações); com curtida mostra só mesmo canal ou mesmo tema', async () => {
  const freshDeviceId = 'dev_zero_likes_test_777';
  let searchCalledWhenEmpty = false;
  let curatorCalledWhenEmpty = false;
  const baseCtx = {
    extractRequestDeviceIp: () => '127.0.0.1',
    getClientCountryCode: async () => 'BR',
    getOrCreateClientSession: () => ({ id: 'sess_zero' }),
    getHlForCountry: () => 'pt-BR',
    getAiCuratorSuggestions: async () => {
      curatorCalledWhenEmpty = true;
      return { success: true, items: [{ id: 'leak1', title: 'Drama Aleatório', channel: 'WeTV' }] };
    },
    searchYoutubeVideos: async () => {
      searchCalledWhenEmpty = true;
      return [{ id: 'leak2', title: 'Forced to marry CEO', channel: 'Purple Grape Drama' }];
    },
    fetchTrendingVideos: async () => {
      searchCalledWhenEmpty = true;
      return [{ id: 'leak3', title: 'Trending Aleatório', channel: 'Viral' }];
    }
  };

  try {
    // 1. Dispositivo SEM nenhuma curtida -> /api/curator-recommendations (curtidos) e /api/youtube-liked-feed retornam VAZIO
    const emptyCuratorRes = mockRes();
    await curatorRoutes.handle(mockReq({ method: 'POST', ip: '127.0.0.1' }), emptyCuratorRes, {
      ...baseCtx,
      pathname: '/api/curator-recommendations',
      reqUrl: new URL('http://localhost/api/curator-recommendations'),
      body: { deviceId: freshDeviceId, currentQuery: 'curtidos', page: 2, country: 'BR', isManualCountry: true }
    });
    assert.equal(emptyCuratorRes.statusCode, 200);
    const emptyCuratorJson = JSON.parse(emptyCuratorRes.body);
    assert.deepEqual(emptyCuratorJson.items, []);
    assert.equal(emptyCuratorJson.likedCount, 0);

    const emptyFeedRes = mockRes();
    await curatorRoutes.handle(mockReq({ method: 'GET', ip: '127.0.0.1' }), emptyFeedRes, {
      ...baseCtx,
      pathname: '/api/youtube-liked-feed',
      reqUrl: new URL(`http://localhost/api/youtube-liked-feed?deviceId=${freshDeviceId}&country=BR&manual=1`)
    });
    assert.equal(emptyFeedRes.statusCode, 200);
    const emptyFeedJson = JSON.parse(emptyFeedRes.body);
    assert.deepEqual(emptyFeedJson.videos, []);
    assert.equal(searchCalledWhenEmpty, false, 'Sem curtidas não deve buscar vídeos aleatórios');
    assert.equal(curatorCalledWhenEmpty, false, 'Sem curtidas não deve chamar curador genérico');

    // 2. Após curtir 1 vídeo -> só recomenda vídeos do MESMO CANAL (prioridade) ou do MESMO TEMA
    const likedSearchMock = async () => [
      { id: 'noise_drama', title: 'Forced to marry the devil CEO', channel: 'Purple Grape Drama' },
      { id: 'noise_dia', title: 'Bom dia Brasil plantão político', channel: 'Jornal TV' },
      { id: 'topic_match', title: 'Experiência foguete de garrafa pet com água', channel: 'Ciência Fácil' },
      { id: 'channel_match', title: 'Construímos um submarino caseiro incrível', channel: 'Manual do Mundo' }
    ];

    const fbRes = mockRes();
    await curatorRoutes.handle(mockReq({ method: 'POST', ip: '127.0.0.1' }), fbRes, {
      ...baseCtx,
      pathname: '/api/video-feedback',
      reqUrl: new URL('http://localhost/api/video-feedback'),
      body: {
        deviceId: freshDeviceId,
        action: 'like',
        videoId: 'liked_foguete_1',
        title: 'Como fazer um foguete de garrafa pet',
        channel: 'Manual do Mundo',
        country: 'BR',
        isManualCountry: true
      },
      searchYoutubeVideos: likedSearchMock
    });
    assert.equal(fbRes.statusCode, 200);
    const fbJson = JSON.parse(fbRes.body);
    assert.deepEqual(fbJson.relatedVideos.map((v) => v.id), ['channel_match', 'topic_match']);
    assert.equal(fbJson.relatedVideos[0].likedMatchType, 'channel');
    assert.equal(fbJson.relatedVideos[1].likedMatchType, 'topic');

    // 3. Scroll na aba Curtidos continua restrito ao mesmo canal/tema
    const scrollLikedRes = mockRes();
    await curatorRoutes.handle(mockReq({ method: 'POST', ip: '127.0.0.1' }), scrollLikedRes, {
      ...baseCtx,
      pathname: '/api/curator-recommendations',
      reqUrl: new URL('http://localhost/api/curator-recommendations'),
      body: { deviceId: freshDeviceId, currentQuery: 'curtidos', page: 2, country: 'BR', isManualCountry: true },
      searchYoutubeVideos: likedSearchMock
    });
    assert.equal(scrollLikedRes.statusCode, 200);
    const scrollLikedJson = JSON.parse(scrollLikedRes.body);
    assert.deepEqual(scrollLikedJson.items.map((v) => v.id), ['channel_match', 'topic_match']);

    // 4. Verifica proteções no frontend (newtab.html)
    const newtabSrc = fs.readFileSync(path.join(__dirname, '../src/newtab.html'), 'utf8');
    assert.ok(newtabSrc.includes("if (devicePrefs.likes.length === 0) {\n          hasMore = false;"), 'Aba Curtidos vazia deve desativar hasMore');
    assert.ok(newtabSrc.includes("if (currentThemeCheck === 'curtidos' && !currentActiveVideoId && (!devicePrefs.likes || devicePrefs.likes.length === 0))"), 'loadMoreCuratedVideos deve bloquear carregamento quando não há curtidas');
  } finally {
    await curatorRoutes.handle(mockReq({ method: 'POST', ip: '127.0.0.1' }), mockRes(), {
      ...baseCtx,
      pathname: '/api/video-feedback',
      reqUrl: new URL('http://localhost/api/video-feedback'),
      body: { deviceId: freshDeviceId, action: 'remove', videoId: 'liked_foguete_1' }
    }).catch(() => {});
    const os = require('os');
    for (const prefsPath of [
      path.join(os.homedir(), '.config', 'papaleguas_prefs', 'device_video_prefs.json'),
      path.join(os.homedir(), '.papaleguas_downloads', 'device_video_prefs.json'),
      path.join(__dirname, '../data/device_video_prefs.json')
    ]) {
      try {
        if (!fs.existsSync(prefsPath)) continue;
        const parsed = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
        if (parsed && parsed.devices) {
          let dirty = false;
          for (const k of Object.keys(parsed.devices)) {
            if (k.includes(freshDeviceId)) { delete parsed.devices[k]; dirty = true; }
          }
          if (dirty) fs.writeFileSync(prefsPath, JSON.stringify(parsed, null, 2), 'utf8');
        }
      } catch (e) {}
    }
  }
});

test('Botão Voltar (renderer.js): fecha a aba atual ao retornar para a aba anterior/origem e preserva histórico interno da aba', () => {
  const rendererSrc = fs.readFileSync(path.join(__dirname, '../src/renderer.js'), 'utf8');
  const closeStart = rendererSrc.indexOf('function closeTab(tabId)');
  const closeEnd = rendererSrc.indexOf('function getActiveTab()');
  const backStart = rendererSrc.indexOf('function canActiveTabGoBack()');
  const backEnd = rendererSrc.indexOf('function updateNavControls(wv)');
  assert.ok(closeStart > 0 && closeEnd > closeStart && backStart > 0 && backEnd > backStart);

  const snippet = rendererSrc.slice(closeStart, closeEnd) + '\n' + rendererSrc.slice(backStart, backEnd);
  const makeTab = ({ id, url, openerTabId = null, returnToTabId = null, historyDepth = 0 }) => {
    let depth = historyDepth;
    let removed = false;
    return {
      id,
      url,
      title: id,
      openerTabId,
      returnToTabId,
      lastSearchUrl: '',
      get removed() { return removed; },
      header: { remove() { removed = true; }, querySelector: () => ({ textContent: '' }) },
      webview: {
        remove() { removed = true; },
        canGoBack: () => depth > 0,
        goBack: () => { if (depth > 0) depth -= 1; },
        loadURL: () => {}
      }
    };
  };

  const sandbox = {
    DEFAULT_URL: 'newtab.html',
    appVideoFullscreen: false,
    tabs: [],
    activeTabId: null,
    previousActiveTabId: null,
    document: {
      documentElement: { classList: { contains: () => false, remove: () => {} } },
      body: { classList: { contains: () => false, remove: () => {} } },
      getElementById: () => ({ style: {} })
    },
    isPortalTabUrl: (u) => /\/(musica|filmes|baixatube|youtube)|musica\.html/i.test(String(u || '')),
    getMediaPortalKind: (t) => {
      const u = String((typeof t === 'string' ? t : (t && t.url)) || '').toLowerCase();
      if (!u || u.includes('/search')) return '';
      if (u.includes('/musica') || u.includes('musica.html')) return 'musica';
      if (u.includes('/filmes')) return 'filmes';
      if (u.includes('/baixatube') || u.includes('/youtube') || u.includes('newtab.html')) return 'baixatube';
      return '';
    },
    stopBaixaTubeBackgroundMedia: () => {},
    isHomeOrBaixaTubeTab: (t) => Boolean(t && t.url && /newtab\.html|baixatube/i.test(t.url)),
    sameViewUrl: (a, b) => String(a || '') === String(b || ''),
    getActiveTab: () => sandbox.tabs.find((t) => t.id === sandbox.activeTabId),
    activateTab: (id) => {
      if (sandbox.activeTabId && sandbox.activeTabId !== id) sandbox.previousActiveTabId = sandbox.activeTabId;
      sandbox.activeTabId = id;
    },
    hidePageLoading: () => {},
    renderOpenTabsMenu: () => {},
    clearGlobalMusicState: () => { sandbox.musicCleared = true; },
    musicCleared: false,
    goHomeFromFullscreen: () => { sandbox.wentHome = true; },
    wentHome: false,
    updateNavControls: () => {}
  };

  vm.runInNewContext(`${snippet}\nthis.api = { closeTab, closeTabAndActivate, canActiveTabGoBack, handleGoBack };`, sandbox);

  // Cenário 1: link aberto em nova aba a partir de /search -> Voltar fecha a aba do link e reativa /search
  const tSearch = makeTab({ id: 'tab-search', url: '/search?q=carros' });
  const tLink = makeTab({ id: 'tab-link', url: '/proxy?url=https://site.com', openerTabId: 'tab-search', historyDepth: 1 });
  sandbox.tabs = [tSearch, tLink];
  sandbox.activeTabId = 'tab-link';
  assert.equal(sandbox.api.canActiveTabGoBack(), true);
  // 1º clique volta no histórico interno da aba sem fechar ainda
  sandbox.api.handleGoBack();
  assert.equal(sandbox.tabs.length, 2);
  assert.equal(sandbox.activeTabId, 'tab-link');
  // 2º clique fecha a aba atual e volta para /search
  sandbox.api.handleGoBack();
  assert.equal(sandbox.tabs.length, 1);
  assert.equal(sandbox.activeTabId, 'tab-search');
  assert.equal(tLink.removed, true);

  // Cenário 2: Música aberta a partir da Home (returnToTabId) -> Voltar fecha a aba Música e volta para a Home
  const tHome = makeTab({ id: 'tab-home', url: 'newtab.html' });
  const tMusic = makeTab({ id: 'tab-music', url: '/musica', returnToTabId: 'tab-home' });
  sandbox.tabs = [tHome, tMusic];
  sandbox.activeTabId = 'tab-music';
  sandbox.musicCleared = false;
  sandbox.api.handleGoBack();
  assert.equal(sandbox.tabs.length, 1);
  assert.equal(sandbox.activeTabId, 'tab-home');
  assert.equal(tMusic.removed, true);
  assert.equal(sandbox.musicCleared, true);

  // Cenário 3: Home única aberta -> Voltar fica desabilitado (não fecha a última aba)
  assert.equal(sandbox.api.canActiveTabGoBack(), false);
});

test('BaixaTube player (newtab.html): sair do vídeo e trocar de tema não deixa caixa preta órfã em #home-player-dock', () => {
  const html = fs.readFileSync(path.join(__dirname, '../src/newtab.html'), 'utf8');
  assert.equal(html.includes('dock.appendChild(box)'), false, 'restoreHomePlayerToMedium não pode mover #home-player-box para fora de #home-player-section');
  assert.ok(html.includes('function ensureHomePlayerBoxInScale()'), 'deve garantir #home-player-box sempre dentro de #home-player-scale');
  assert.ok(html.includes("section.style.display = currentActiveVideoId ? 'flex' : 'none';"), 'restoreHomePlayerToMedium não pode reabrir player preto sem vídeo ativo');
  assert.ok(html.includes("document.body.classList.remove('video-true-fs', 'phone-landscape-fs');"), 'closeHomePlayer deve limpar video-true-fs do body e documentElement');
});

test('Alternância entre portais (BaixaTube <-> Filmes <-> Música): fecha o portal anterior, bloqueia duplicatas de Filmes e restaura em 0ms pelo pool', () => {
  const rendererSrc = fs.readFileSync(path.join(__dirname, '../src/renderer.js'), 'utf8');
  const start = rendererSrc.indexOf('function getMediaPortalKind(tabOrUrl)');
  const end = rendererSrc.indexOf('function playYoutubeVideoInApp(');
  assert.ok(start > 0 && end > start, 'Helpers de exclusividade e pool de portais devem existir em src/renderer.js');

  const snippet = rendererSrc.slice(start, end);
  const makePortalTab = (id, url) => {
    const classes = new Set();
    const tab = {
      id,
      url,
      openerTabId: null,
      returnToTabId: null,
      headerRemoved: false,
      webviewRemoved: false,
      muted: false,
      header: {
        isConnected: true,
        remove() { this.isConnected = false; tab.headerRemoved = true; }
      },
      webview: {
        isConnected: true,
        classList: {
          add: (...cs) => cs.forEach((c) => classes.add(c)),
          remove: (...cs) => cs.forEach((c) => classes.delete(c)),
          contains: (c) => classes.has(c)
        },
        setAudioMuted(m) { tab.muted = Boolean(m); },
        remove() { this.isConnected = false; tab.webviewRemoved = true; }
      }
    };
    return tab;
  };

  const sandbox = {
    DEFAULT_URL: 'newtab.html',
    tabs: [],
    activeTabId: null,
    previousActiveTabId: null,
    musicClearedCount: 0,
    ytKeepAliveStopped: 0,
    tabsContainer: { appendChild(el) { el.isConnected = true; } },
    stopYtKeepAlive: () => { sandbox.ytKeepAliveStopped += 1; },
    clearGlobalMusicState: () => { sandbox.musicClearedCount += 1; },
    renderOpenTabsMenu: () => {},
    getActiveTab: () => sandbox.tabs.find((t) => t.id === sandbox.activeTabId),
    updateNavControls: () => {},
    document: { getElementById: () => ({ classList: { add: () => {} } }) }
  };
  vm.runInNewContext(`${snippet}\nthis.api = { portalTabPool, getMediaPortalKind, parkPortalTab, restoreParkedPortalTab, closeOtherMediaPortalTabs };`, sandbox);

  const tSearch = makePortalTab('tab-search', '/search?q=noticias');
  const tBaixa = makePortalTab('tab-baixa', '/baixatube');
  const tFilmes1 = makePortalTab('tab-filmes-1', '/filmes');
  const tFilmesDup = makePortalTab('tab-filmes-dup', '/filmes?country=BR');

  // 1. Sai do BaixaTube para Filmes (mesmo com uma aba duplicada de Filmes) -> fecha BaixaTube (estaciona no pool) E destrói duplicata de Filmes!
  sandbox.tabs = [tSearch, tBaixa, tFilmes1, tFilmesDup];
  sandbox.activeTabId = 'tab-filmes-1';
  sandbox.api.closeOtherMediaPortalTabs('filmes', 'tab-filmes-1');
  assert.deepEqual(sandbox.tabs.map((t) => t.id), ['tab-search', 'tab-filmes-1']);
  assert.equal(tBaixa.headerRemoved, true, 'Aba do BaixaTube deve sair da barra de abas');
  assert.equal(tBaixa.muted, true, 'BaixaTube estacionado deve ficar mudo');
  assert.equal(tBaixa.webview.classList.contains('portal-parked'), true);
  assert.equal(sandbox.api.portalTabPool.baixatube, tBaixa);
  assert.equal(tFilmesDup.webviewRemoved, true, 'Duplicata de Filmes deve ser destruída');
  assert.ok(sandbox.ytKeepAliveStopped >= 1);

  // 2. Sai de Filmes e vai para Música -> fecha Filmes da barra de abas e estaciona no pool
  const tMusic = makePortalTab('tab-music', '/musica');
  sandbox.tabs.push(tMusic);
  sandbox.activeTabId = 'tab-music';
  sandbox.api.closeOtherMediaPortalTabs('musica', 'tab-music');
  assert.deepEqual(sandbox.tabs.map((t) => t.id), ['tab-search', 'tab-music']);
  assert.equal(tFilmes1.headerRemoved, true);
  assert.equal(sandbox.api.portalTabPool.filmes, tFilmes1);

  // 3. Volta para o BaixaTube -> restaura em 0ms o mesmo webview do pool (sem recriar!), fecha Música e limpa estado global
  const restoredBaixa = sandbox.api.restoreParkedPortalTab('baixatube');
  assert.equal(restoredBaixa, tBaixa, 'Deve restaurar exatamente o mesmo objeto/webview do pool em 0ms');
  assert.equal(restoredBaixa.muted, false, 'Deve desmutar ao restaurar');
  assert.equal(restoredBaixa.webview.classList.contains('portal-parked'), false);
  sandbox.activeTabId = restoredBaixa.id;
  sandbox.api.closeOtherMediaPortalTabs('baixatube', restoredBaixa.id);
  assert.deepEqual(sandbox.tabs.map((t) => t.id), ['tab-search', 'tab-baixa']);
  assert.equal(tMusic.headerRemoved, true);
  assert.equal(sandbox.musicClearedCount, 1);

  // Confirma que os 3 abridores de portal usam restoreParkedPortalTab, closeOtherMediaPortalTabs e pré-aquecimento
  assert.ok(rendererSrc.includes("restoreParkedPortalTab('musica')"), 'openPapaleguasMusic deve restaurar do pool em 0ms');
  assert.ok(rendererSrc.includes("restoreParkedPortalTab('filmes')"), 'openFilmesOnline deve restaurar do pool em 0ms');
  assert.ok(rendererSrc.includes("restoreParkedPortalTab('baixatube')"), 'openYoutube deve restaurar do pool em 0ms');
  assert.ok(rendererSrc.includes("closeOtherMediaPortalTabs('musica', targetMusicTab.id)"));
  assert.ok(rendererSrc.includes("closeOtherMediaPortalTabs('filmes', targetFilmesTab.id)"));
  assert.ok(rendererSrc.includes("closeOtherMediaPortalTabs('baixatube', targetBaixaTab.id)"));
  assert.ok(rendererSrc.includes("parked: true, portalKind: 'filmes'"), 'deve pré-aquecer Filmes silenciosamente no pool');
});

test('BaixaTube feed resiliência & mini player de música fantasma: /api/youtube-recent respeita prazos rígidos e renderer não mostra "-- / Nenhuma faixa tocando"', async () => {
  const freshDeviceId = `dev_timeout_guard_${Date.now()}`;
  const newsStub = Array.from({ length: 8 }, (_, idx) => ({
    id: `news_vid_${idx}`,
    title: `Notícia Brasil urgente edição ${idx + 1}`,
    channel: `Jornal ${idx + 1}`,
    publishedAt: 'há 10 minutos'
  }));
  let trendsCalls = 0;

  const t0 = Date.now();
  const res = mockRes();
  await curatorRoutes.handle(mockReq({ method: 'GET', ip: '127.0.0.1' }), res, {
    pathname: '/api/youtube-recent',
    reqUrl: new URL(`http://localhost/api/youtube-recent?q=noticias&time=hour&country=BR&manual=1&refresh=1&rseq=77&deviceId=${freshDeviceId}`),
    body: {},
    getOrCreateClientSession: () => ({}),
    extractRequestDeviceIp: () => '127.0.0.1',
    getClientCountryCode: async () => new Promise(() => {}), // se manual=1, não deve travar esperando GeoIP
    getHlForCountry: () => 'pt-BR',
    isNewsYoutubeCategory: () => true,
    getDynamicRecentYoutubeQuery: () => ({ query: 'noticias brasil hoje', sortByRecent: true, isCustomQuery: false, searchMode: 'news' }),
    fetchMixedNewsVideos: async () => newsStub,
    // Simula Google Trends pendurado indefinidamente — prazo de 2000ms deve destravar o feed!
    fetchGoogleTrends: async () => {
      trendsCalls += 1;
      return new Promise(() => {});
    },
    getCachedGoogleTrends: () => [],
    searchYoutubeVideos: async () => newsStub
  });
  const elapsedMs = Date.now() - t0;

  assert.equal(res.statusCode, 200);
  const json = JSON.parse(res.body);
  assert.equal(json.success, true);
  assert.equal(json.countryCode, 'BR');
  assert.ok(Array.isArray(json.videos) && json.videos.length >= 6, 'Deve entregar os vídeos de notícias mesmo se Google Trends travar');
  assert.ok(trendsCalls >= 1);
  assert.ok(elapsedMs < 4500, `Feed deveria responder rápido mesmo com Google Trends travado (levou ${elapsedMs}ms)`);

  // Verifica retry automático e escape seguro no botão Tentar Novamente em src/newtab.html
  const newtabSrc = fs.readFileSync(path.join(__dirname, '../src/newtab.html'), 'utf8');
  assert.ok(newtabSrc.includes('function fetchFeedWithTimeout(url, opts = {}, timeoutMs = 22000)'), 'Timeout padrão do feed deve tolerar oscilações');
  assert.ok(newtabSrc.includes('Retentativa automática silenciosa'), 'loadRecentYouTubeFeed deve fazer retentativa automática antes de mostrar erro');
  assert.ok(newtabSrc.includes('const safeQArg = escapeHtml(JSON.stringify(String(query || \'noticias\')))'), 'Botão Tentar Novamente deve escapar query com segurança');

  // Verifica eliminação do mini player fantasma "-- / Nenhuma faixa tocando" em src/renderer.js
  const rendererSrc = fs.readFileSync(path.join(__dirname, '../src/renderer.js'), 'utf8');
  assert.ok(rendererSrc.includes('let lastGlobalMusicState = null;'), 'Não deve restaurar estado fantasma de música do localStorage no boot');
  assert.ok(rendererSrc.includes("if (!getMusicTab()) {"), 'updateGlobalMusicPlayerUI deve recusar exibir mini player sem aba de Música aberta');
  assert.ok(rendererSrc.includes("trackTitle === '--' || /nenhuma faixa tocando/i.test(trackArtist)"), 'Deve ignorar estado placeholder "-- / Nenhuma faixa tocando"');
  assert.ok(rendererSrc.includes("if (!tabs.some((t) => t && t.id === tab.id)) return;"), 'Deve ignorar eventos IPC de abas estacionadas no pool');

  // Verifica compressão Brotli/Gzip + keepAlive em fetchYoutubeHtml (evita timeout baixando 1.5MB sem compressão por busca)
  const serverSrc = fs.readFileSync(path.join(__dirname, '../main/server.js'), 'utf8');
  assert.ok(serverSrc.includes("'Accept-Encoding': 'br, gzip, deflate'"), 'fetchYoutubeHtml deve negociar Brotli/Gzip');
  assert.ok(serverSrc.includes('const youtubeHttpsAgent = new https.Agent({ keepAlive: true'), 'fetchYoutubeHtml deve reutilizar conexões TLS via keepAlive');
});

test('Anti-robô em /api/download-app e /api/papaleguas/app-install-confirm: bloqueia scanners, exige POST+HMAC e preserva humanos', async () => {
  const downloadsDb = require('../main/downloads-db');

  // 1. Scanners e crawlers conhecidos são bloqueados
  const paloAlto = downloadsDb.isLikelyBotDownloadRequest({
    userAgent: 'Hello from Palo Alto Networks, find out more about our scans in https://docs-cortex.paloaltonetworks.com/r/1/Cortex-Xpanse/Scanning-activity',
    ip: '198.235.24.84',
    os: 'windows'
  });
  assert.equal(paloAlto.isBot, true);
  assert.equal(paloAlto.blockDownload, true);

  const tencentFakeIos = downloadsDb.isLikelyBotDownloadRequest({
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 13_2_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.0.3 Mobile/15E148 Safari/604.1',
    ip: '49.51.72.76',
    os: 'linux'
  });
  assert.equal(tencentFakeIos.isBot, true);
  assert.equal(tencentFakeIos.blockDownload, true);

  // Hit frio cross-OS sem referer (Android UA baixando Windows direto sem visitar o site)
  const coldMismatch = downloadsDb.isLikelyBotDownloadRequest({
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    ip: '198.51.100.77',
    os: 'windows',
    headers: { host: 'papaleguas.app' }
  });
  assert.equal(coldMismatch.isBot, true);
  assert.equal(coldMismatch.blockDownload, true);

  // Varredura multi-OS em rajada pelo mesmo IP externo
  const burstIp = `203.0.113.${Math.floor(Math.random() * 200) + 10}`;
  downloadsDb.isLikelyBotDownloadRequest({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
    ip: burstIp,
    os: 'windows',
    headers: { host: 'papaleguas.app', referer: 'https://papaleguas.app/', 'sec-fetch-site': 'same-origin' }
  });
  const burstSecond = downloadsDb.isLikelyBotDownloadRequest({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
    ip: burstIp,
    os: 'linux',
    headers: { host: 'papaleguas.app', referer: 'https://papaleguas.app/', 'sec-fetch-site': 'same-origin' }
  });
  assert.equal(burstSecond.isBot, true);
  assert.equal(burstSecond.reason, 'multi_os_burst_scanner');

  // 2. Humano real navegando em papaleguas.app passa normalmente
  const realHuman = downloadsDb.isLikelyBotDownloadRequest({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
    ip: '2001:db8:3055:be00::abcd',
    os: 'windows',
    headers: { host: 'papaleguas.app', referer: 'https://papaleguas.app/', 'sec-fetch-site': 'same-origin' }
  });
  assert.equal(realHuman.isBot, false);
  assert.equal(realHuman.blockDownload, false);

  // 3. /api/papaleguas/app-install-confirm: rejeita GET (405), token inválido (403), ID inexistente (404), e aceita POST+HMAC real (200)
  const adminCtxBase = {
    pathname: '/api/papaleguas/app-install-confirm',
    papaleguasTracker: { extractClientIp: () => '2001:db8:3055:be00::abcd', isPrivateIp: () => false, validateSession: () => false },
    isLocalAdminRequest: () => false,
    sendForbiddenAdminResponse: (r) => { r.writeHead(403); r.end('forbidden'); }
  };

  // GET deve ser barrado com 405 (impede crawler lendo URL dentro do .sh/.cmd)
  const getRes = mockRes();
  await adminRoutes.handle(
    mockReq({ method: 'GET', url: '/api/papaleguas/app-install-confirm?id=ppl_fake123456&os=linux', headers: { 'user-agent': 'Mozilla/5.0 Chrome/134.0' } }),
    getRes,
    { ...adminCtxBase, body: {} }
  );
  assert.equal(getRes.statusCode, 405);

  // POST sem token válido -> 403
  const badTokRes = mockRes();
  await adminRoutes.handle(
    mockReq({ method: 'POST', url: '/api/papaleguas/app-install-confirm', headers: { 'user-agent': 'curl/8.5.0' } }),
    badTokRes,
    { ...adminCtxBase, body: { id: 'ppl_fake123456', os: 'linux', token: '000000000000000000000000' } }
  );
  assert.equal(badTokRes.statusCode, 403);

  // POST com token válido mas install_id inexistente no banco -> 404
  const ghostId = 'ppl_ghost999888';
  const ghostToken = downloadsDb.createInstallConfirmToken(ghostId, 'linux');
  const notFoundRes = mockRes();
  await adminRoutes.handle(
    mockReq({ method: 'POST', url: '/api/papaleguas/app-install-confirm', headers: { 'user-agent': 'curl/8.5.0' } }),
    notFoundRes,
    { ...adminCtxBase, body: { id: ghostId, os: 'linux', token: ghostToken } }
  );
  assert.equal(notFoundRes.statusCode, 404);

  // POST legítimo com download real existente + token HMAC válido -> 200 e limpa registro temporário no finally
  const created = downloadsDb.recordDownload({
    os: 'linux',
    source: 'unit_test_confirm',
    ip: '2001:db8:3055:be00::9999',
    userAgent: 'Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:135.0) Gecko/20100101 Firefox/135.0'
  });
  try {
    const validToken = downloadsDb.createInstallConfirmToken(created.install_id, 'linux');
    // Mesmo com token válido, UA falsificado de crawler iOS 13.2.3 deve ser rejeitado (403)
    const fakeUaRes = mockRes();
    await adminRoutes.handle(
      mockReq({ method: 'POST', url: '/api/papaleguas/app-install-confirm', headers: { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 13_2_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.0.3 Mobile/15E148 Safari/604.1' } }),
      fakeUaRes,
      { ...adminCtxBase, body: { id: created.install_id, os: 'linux', token: validToken } }
    );
    assert.equal(fakeUaRes.statusCode, 403);

    // Instalador real via curl + token válido -> 200 OK
    const okRes = mockRes();
    await adminRoutes.handle(
      mockReq({ method: 'POST', url: '/api/papaleguas/app-install-confirm', headers: { 'user-agent': 'curl/8.5.0' } }),
      okRes,
      { ...adminCtxBase, body: { id: created.install_id, os: 'linux', token: validToken } }
    );
    assert.equal(okRes.statusCode, 200);
    const okJson = JSON.parse(okRes.body);
    assert.equal(okJson.success, true);
    assert.equal(okJson.matched, true);
  } finally {
    if (created && created.id) {
      downloadsDb.deleteByIds([created.id]);
    }
  }

  // 4. Confirma proteções no HTML, robots.txt e instaladores em server.js
  const robotsTxt = fs.readFileSync(path.join(__dirname, '../src/robots.txt'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(__dirname, '../src/index.html'), 'utf8');
  const serverSrc = fs.readFileSync(path.join(__dirname, '../main/server.js'), 'utf8');
  assert.ok(robotsTxt.includes('Disallow: /api/download-app'));
  assert.ok(robotsTxt.includes('Disallow: /api/papaleguas/'));
  assert.ok(indexHtml.includes('href="/api/download-app?os=windows" rel="nofollow noopener"'));
  assert.ok(serverSrc.includes("'X-Robots-Tag': 'noindex, nofollow'"));
  assert.ok(serverSrc.includes('Invoke-WebRequest -Method Post -Uri'));
  assert.ok(serverSrc.includes('curl -fsS -m 5 -X POST -H "Content-Type: application/json"'));
});

test('Performance multi-usuário: Single-Flight no feed, compressão Brotli/Gzip, fila global yt-dlp, cache stat e cota dedicada de áudio leve', async () => {
  // 1. Single-Flight em /api/youtube-recent: 10 requisições simultâneas frias compartilham 1 única busca ao YouTube
  const uniqueTopic = `perf_sf_${Date.now()}`;
  let searchExecutions = 0;
  const stubVideos = Array.from({ length: 12 }, (_, i) => ({
    id: `sf_vid_${i}_abcdef`,
    title: `Vídeo de desempenho sobre ${uniqueTopic} episódio ${i + 1} com detalhes completos`,
    channel: `Canal Performance ${i + 1}`,
    publishedAt: 'há 15 minutos',
    description: 'Descrição detalhada para ultrapassar 1KB e testar compressão Brotli no feed JSON.'
  }));

  const makeReqCtx = () => ({
    pathname: '/api/youtube-recent',
    reqUrl: new URL(`http://localhost/api/youtube-recent?q=${encodeURIComponent(uniqueTopic)}&time=none&country=BR&manual=1&custom=1`),
    body: {},
    getOrCreateClientSession: () => ({}),
    extractRequestDeviceIp: () => '203.0.113.55',
    getClientCountryCode: async () => 'BR',
    getHlForCountry: () => 'pt-BR',
    isNewsYoutubeCategory: () => false,
    getDynamicRecentYoutubeQuery: () => ({ query: uniqueTopic, sortByRecent: false, isCustomQuery: true, searchMode: '' }),
    searchYoutubeVideos: async () => {
      searchExecutions += 1;
      await new Promise((r) => setTimeout(r, 90));
      return stubVideos;
    },
    getCachedGoogleTrends: () => [{ title: 'Tendência Teste', traffic: '50K+' }]
  });

  const responses = Array.from({ length: 10 }, () => mockRes());
  await Promise.all(responses.map((res) =>
    curatorRoutes.handle(mockReq({ method: 'GET', ip: '203.0.113.55', headers: {} }), res, makeReqCtx())
  ));

  assert.equal(searchExecutions, 1, `Single-Flight deveria executar 1 busca para 10 usuários simultâneos (executou ${searchExecutions})`);
  for (const r of responses) {
    assert.equal(r.statusCode, 200);
    const parsed = JSON.parse(r.body);
    assert.equal(parsed.videos.length, 12);
  }

  // 2. Compressão Brotli/Gzip no feed JSON (/api/youtube-recent) quando cliente envia Accept-Encoding: br, gzip
  const compRes = new EventEmitter();
  let compBuf = null;
  const compDone = new Promise((resolve) => {
    compRes.statusCode = 200;
    compRes.headers = {};
    compRes.headersSent = false;
    compRes.writableEnded = false;
    compRes.destroyed = false;
    compRes.writeHead = (code, hdrs = {}) => {
      compRes.statusCode = code;
      compRes.headersSent = true;
      for (const [k, v] of Object.entries(hdrs)) compRes.headers[k.toLowerCase()] = v;
    };
    compRes.end = (chunk) => {
      compBuf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk || ''), 'utf8');
      compRes.writableEnded = true;
      resolve();
    };
  });
  await curatorRoutes.handle(
    mockReq({ method: 'GET', ip: '203.0.113.55', headers: { 'accept-encoding': 'br, gzip', 'cf-connecting-ip': '203.0.113.55' } }),
    compRes,
    makeReqCtx()
  );
  await compDone;
  assert.equal(compRes.statusCode, 200);
  assert.ok(['br', 'gzip'].includes(compRes.headers['content-encoding']), `Feed JSON deve ser comprimido (recebeu: ${compRes.headers['content-encoding']})`);
  assert.ok(compBuf && compBuf.length < 1500, 'Payload JSON comprimido deve ficar bem menor que o texto bruto');

  // 3. Cota dedicada de áudio leve em RequestGuard: 15 streams /api/audio-stream não bloqueiam nem roubam vagas de /api/stream-video
  const { createRequestGuard, LIGHT_AUDIO_PATHS } = require('../main/security/request-guard');
  assert.ok(LIGHT_AUDIO_PATHS.has('/api/audio-stream'));
  const guard = createRequestGuard({ secret: 'p'.repeat(64) });
  try {
    const audioResList = [];
    for (let i = 0; i < 15; i++) {
      const r = mockRes();
      const blocked = guard.check(
        mockReq({ headers: { 'cf-connecting-ip': '198.51.100.88' } }),
        r,
        '/api/audio-stream',
        { nativeRateLimitActive: true }
      );
      assert.equal(blocked, false, `Áudio leve #${i + 1} não deveria ser bloqueado (cota dedicada = 20)`);
      audioResList.push(r);
    }
    // Vídeo pesado continua com suas próprias vagas livres mesmo com 15 áudios abertos
    const videoRes = mockRes();
    const videoBlocked = guard.check(
      mockReq({ headers: { 'cf-connecting-ip': '198.51.100.88' } }),
      videoRes,
      '/api/stream-video',
      { nativeRateLimitActive: true }
    );
    assert.equal(videoBlocked, false, 'Streams de áudio leve não devem consumir slots de /api/stream-video');
    audioResList.forEach((r) => r.emit('close'));
    videoRes.emit('close');
  } finally {
    guard.stop();
  }

  // 4. Confirma ausência de fsyncSync em curator.js e presença de fila global yt-dlp, Single-Flight e stat cache em server.js
  const curatorSrc = fs.readFileSync(path.join(__dirname, '../main/routes/curator.js'), 'utf8');
  const serverSrc = fs.readFileSync(path.join(__dirname, '../main/server.js'), 'utf8');
  assert.equal(curatorSrc.includes('fsyncSync'), false, 'curator.js não deve travar o event loop com fsyncSync');
  assert.ok(curatorSrc.includes('flushDevicePrefsStoreAsync'), 'Preferências devem ser salvas de forma assíncrona com debounce');
  assert.ok(serverSrc.includes('const youtubeSearchInFlight = new Map();'), 'searchYoutubeVideos deve usar Single-Flight');
  assert.ok(serverSrc.includes('const prewarmGlobalQueue = [];'), 'prewarmVideoStreams deve usar fila global única');
  assert.ok(serverSrc.includes('const STATIC_STAT_TTL_MS = 5000;'), 'serveFileWithMemoryCache deve cachear stat em memória');
});

test('Experiência do usuário: Modo 2º Plano (Só Áudio), Continuar Assistindo + Minha Lista (local) e Compartilhar com Open Graph em BaixaTube e Filmes', () => {
  const newtabSrc = fs.readFileSync(path.join(__dirname, '../src/newtab.html'), 'utf8');
  const serverSrc = fs.readFileSync(path.join(__dirname, '../main/server.js'), 'utf8');

  // 1. BaixaTube: Modo 2º Plano (Só Áudio / Tela Apagada)
  assert.ok(newtabSrc.includes('id="home-audio-only-stage"'), 'BaixaTube deve conter palco visual do Modo 2º Plano');
  assert.ok(newtabSrc.includes('id="home-btn-audio-only"'), 'Barra do player deve ter botão 🎧 2º Plano');
  assert.ok(newtabSrc.includes('function enterHomeAudioOnlyMode('), 'Deve implementar enterHomeAudioOnlyMode');
  assert.ok(newtabSrc.includes('function exitHomeAudioOnlyMode('), 'Deve implementar exitHomeAudioOnlyMode');
  assert.ok(newtabSrc.includes('if (!pipOpen && !isHomeAudioOnlyMode)'), 'visibilitychange não deve desligar o Modo 2º Plano ao desbloquear a tela');

  // 2. BaixaTube: Continuar Assistindo + Minha Lista (localStorage, zero login)
  assert.ok(newtabSrc.includes('id="home-personal-shelf"'), 'BaixaTube deve ter prateleira Continuar Assistindo / Minha Lista');
  assert.ok(newtabSrc.includes("const HOME_WATCH_PROGRESS_KEY = 'papaleguas_watch_progress_v1';"));
  assert.ok(newtabSrc.includes("const HOME_SAVED_LIST_KEY = 'papaleguas_saved_list_v1';"));
  assert.ok(newtabSrc.includes('function saveHomeWatchProgress('));
  assert.ok(newtabSrc.includes('function getSavedHomeWatchTime('));
  assert.ok(newtabSrc.includes('id="home-btn-save-active"'));

  // 3. BaixaTube: Compartilhar sem anúncios (Web Share API + fallback)
  assert.ok(newtabSrc.includes('function shareVideoRich('));
  assert.ok(newtabSrc.includes('id="home-btn-share-direct"'));
  assert.ok(newtabSrc.includes('navigator.share'));

  // 4. Filmes (/filmes): Open Graph para WhatsApp/Telegram + Continuar Assistindo + Minha Lista + Compartilhar
  assert.ok(serverSrc.includes('if (SOCIAL_CRAWLER_REGEX.test(filmesUa))'), '/filmes deve servir card Open Graph rico para crawlers sociais (WhatsApp/Telegram)');
  assert.ok(serverSrc.includes('pageUrl: `https://papaleguas.app/filmes?v=${cleanVid}`'));
  assert.ok(serverSrc.includes('id="cinema-personal-shelf"'), '/filmes deve ter prateleira Continuar Assistindo / Minha Lista');
  assert.ok(serverSrc.includes("const CINEMA_PROGRESS_KEY = 'papaleguas_cinema_progress_v1';"));
  assert.ok(serverSrc.includes("const CINEMA_WATCHLIST_KEY = 'papaleguas_cinema_watchlist_v1';"));
  assert.ok(serverSrc.includes('function shareCinemaMovie('), '/filmes deve implementar shareCinemaMovie');
  assert.ok(serverSrc.includes('id="btn-cinema-watchlist"'));
  assert.ok(serverSrc.includes('id="btn-cinema-share"'));
});

test('Player em segundo plano no celular (MediaSession / Central de Notificações / Gerenciador de Tarefas): blindagem contra conflitos e estados travados', () => {
  const rendererSrc = fs.readFileSync(path.join(__dirname, '../src/renderer.js'), 'utf8');
  const newtabSrc = fs.readFileSync(path.join(__dirname, '../src/newtab.html'), 'utf8');
  const musicaSrc = fs.readFileSync(path.join(__dirname, '../src/musica.js'), 'utf8');

  // 1. Sem maxresdefault.jpg (404 / capa preta no Android) na MediaSession de renderer.js e newtab.html
  const rendererMediaSlice = rendererSrc.slice(
    rendererSrc.indexOf('function setupParentYtMediaSession('),
    rendererSrc.indexOf('function startParentYtAudio(')
  );
  const newtabMediaSlice = newtabSrc.slice(
    newtabSrc.indexOf('function updateYtMediaSession('),
    newtabSrc.indexOf('let videoFsArmed = false;')
  );
  assert.equal(rendererMediaSlice.includes('maxresdefault.jpg'), false, 'setupParentYtMediaSession não deve usar maxresdefault.jpg (404 no Android)');
  assert.equal(newtabMediaSlice.includes('maxresdefault.jpg'), false, 'updateYtMediaSession não deve usar maxresdefault.jpg (404 no Android)');
  assert.ok(rendererMediaSlice.includes('/api/thumb/'), 'setupParentYtMediaSession deve usar /api/thumb/ confiável');
  assert.ok(newtabMediaSlice.includes('/api/thumb/'), 'updateYtMediaSession deve usar /api/thumb/ confiável');

  // 2. Desbloqueio de áudio não deve deixar WAV silencioso em loop sequestrando o MediaSession
  const unlockParentSlice = rendererSrc.slice(
    rendererSrc.indexOf('function unlockYtNotifyAudio('),
    rendererSrc.indexOf('function postYoutubeCommand(')
  );
  assert.ok(unlockParentSlice.includes('ytNotifyAudio.loop = false;'), 'unlockYtNotifyAudio não pode deixar WAV silencioso em loop infinito');
  assert.ok(unlockParentSlice.includes('ytNotifyAudio.pause()'), 'unlockYtNotifyAudio deve pausar o WAV silencioso logo após desbloquear');

  const unlockHomeSlice = newtabSrc.slice(
    newtabSrc.indexOf('function unlockAudioAnchor('),
    newtabSrc.indexOf('function homeAudioStreamUrl(')
  );
  assert.ok(unlockHomeSlice.includes('audioAnchor.loop = false;'), 'unlockAudioAnchor não pode deixar WAV silencioso em loop infinito');
  assert.ok(unlockHomeSlice.includes('audioAnchor.pause()'), 'unlockAudioAnchor deve pausar o WAV silencioso logo após desbloquear');

  // 3. Dono único do MediaSession, limpeza ao fechar player, ponte keep-alive na troca para 2º plano e respeito ao Pause do usuário
  assert.ok(rendererSrc.includes('const isRealBgStream = () => Boolean('), 'Listeners de ytNotifyAudio devem filtrar apenas stream-audio real');
  assert.ok(rendererSrc.includes('stopBaixaTubeBackgroundMedia();'), 'Fechar player ou tocar Música deve limpar áudio/MediaSession do BaixaTube');
  assert.ok(rendererSrc.includes('if (lastYoutubeState.audioOnlyMode)'), 'visibilitychange no shell deve respeitar Modo 2º Plano (Só Áudio)');
  assert.ok(rendererSrc.includes('if (lastGlobalMusicState && lastGlobalMusicState.isPlaying && getMusicTab()) return;'), 'visibilitychange do BaixaTube não deve sequestrar notificação da Música');
  assert.ok(rendererSrc.includes("if (lastYoutubeState.isPlaying) {\n        postYoutubeCommand('unmute');"), 'Voltar ao app deve respeitar se o usuário pausou na notificação');

  // 4. BaixaTube iframe: dono único, envio de audioOnlyMode e controle de audioAnchor
  assert.ok(newtabSrc.includes('function shouldNewtabOwnMediaSession()'), 'newtab.html deve controlar posse única do MediaSession');
  assert.ok(newtabSrc.includes('audioOnlyMode: Boolean(isHomeAudioOnlyMode)'), 'broadcastHomeYtState deve informar audioOnlyMode ao shell pai');
  assert.ok(newtabSrc.includes('if (isHomeAudioOnlyMode && audioAnchor)'), 'papaleguas-yt-control deve rotear comandos para audioAnchor no Modo 2º Plano');
  assert.ok(newtabSrc.includes("navigator.mediaSession.playbackState = 'none';\n          navigator.mediaSession.metadata = null;"), 'closeHomePlayer deve limpar metadata da notificação');

  // 5. Central de Música: URL absoluta + MIME correto na capa, sync em 2º plano e limpeza em stop
  assert.ok(musicaSrc.includes('function resolveMediaSessionArtwork('), 'musica.js deve resolver capa absoluta com MIME correto para Android');
  assert.ok(musicaSrc.includes("} else if (action === 'stop') {"), 'musica.js deve tratar action=stop limpando o MediaSession');
  assert.ok(musicaSrc.includes('hasLoadedTrack'), 'visibilitychange em musica.js não deve marcar paused sem faixa carregada');

  // 6. Blindagem anti-volume baixo em 2º plano (anti-ducking Android + 44.1kHz estéreo + 140-drc Stable Volume + volume 1.0)
  const bridgeSrc = fs.readFileSync(path.join(__dirname, '../src/hybrid-bridge.js'), 'utf8');
  const serverSrc = fs.readFileSync(path.join(__dirname, '../main/server.js'), 'utf8');
  assert.ok(bridgeSrc.includes('const sr = 44100;'), 'Keep-alive deve gerar silêncio 44.1kHz estéreo (nunca 8kHz mono que causa ducking no Android)');
  assert.ok(bridgeSrc.includes('el.volume = 0.001;'), 'Keep-alive deve usar volume mínimo 0.001 e pausar se stop() venceu race');
  assert.ok(rendererSrc.includes('ytNotifyAudio.volume = 1.0;'), 'ytNotifyAudio deve forçar volume 1.0 em segundo plano');
  assert.ok(newtabSrc.includes('audioAnchor.volume = 1.0;'), 'audioAnchor deve forçar volume 1.0 no Modo 2º Plano');
  assert.ok(serverSrc.includes('140-drc'), 'Stream de áudio deve priorizar formato DRC (YouTube Stable Volume) para manter volume cheio em 2º plano');
});

test('APK Android nativo (Papaleguas-Android.apk): MediaPlaybackService com ícone próprio Papaléguas, KeepAliveWebView e bridge JS', () => {
  const apkPath = path.join(__dirname, '../android-app/dist/Papaleguas-Android.apk');
  assert.ok(fs.existsSync(apkPath), 'APK assinado deve existir em android-app/dist/Papaleguas-Android.apk');
  const apkStat = fs.statSync(apkPath);
  assert.ok(apkStat.size > 100000, 'APK deve ter tamanho válido (>100KB)');

  const manifestXml = fs.readFileSync(path.join(__dirname, '../android-app/AndroidManifest.xml'), 'utf8');
  const serviceJava = fs.readFileSync(path.join(__dirname, '../android-app/src/app/papaleguas/browser/MediaPlaybackService.java'), 'utf8');
  const activityJava = fs.readFileSync(path.join(__dirname, '../android-app/src/app/papaleguas/browser/MainActivity.java'), 'utf8');
  const updaterJava = fs.readFileSync(path.join(__dirname, '../android-app/src/app/papaleguas/browser/AppUpdater.java'), 'utf8');
  const receiverJava = fs.readFileSync(path.join(__dirname, '../android-app/src/app/papaleguas/browser/ApkInstallReceiver.java'), 'utf8');
  const rendererSrc = fs.readFileSync(path.join(__dirname, '../src/renderer.js'), 'utf8');
  const serverSrc = fs.readFileSync(path.join(__dirname, '../main/server.js'), 'utf8');

  assert.ok(manifestXml.includes('android:foregroundServiceType="mediaPlayback"'), 'Manifest deve declarar foregroundServiceType mediaPlayback');
  assert.ok(manifestXml.includes('FOREGROUND_SERVICE_MEDIA_PLAYBACK'), 'Manifest deve declarar permissão FOREGROUND_SERVICE_MEDIA_PLAYBACK');
  assert.ok(manifestXml.includes('REQUEST_INSTALL_PACKAGES'), 'Manifest deve declarar permissão REQUEST_INSTALL_PACKAGES para atualização direta in-app');
  assert.ok(manifestXml.includes('android:name=".ApkInstallReceiver"'), 'Manifest deve registrar ApkInstallReceiver para PackageInstaller');
  assert.ok(manifestXml.includes('android:versionCode="4"') && manifestXml.includes('android:versionName="1.0.3"'), 'APK deve estar na v1.0.3 (versionCode 4) com atualização direta OTA');
  assert.ok(manifestXml.includes('android.intent.action.MEDIA_BUTTON'), 'Manifest deve registrar MEDIA_BUTTON no MediaPlaybackService');
  assert.ok(updaterJava.includes('/api/android-app/version') && updaterJava.includes('PackageInstaller.SessionParams') && updaterJava.includes('PendingIntent.FLAG_MUTABLE'), 'AppUpdater deve baixar, validar SHA-256 e instalar via PackageInstaller compatível com Android 14');
  assert.ok(receiverJava.includes('STATUS_PENDING_USER_ACTION') && receiverJava.includes('STATUS_SUCCESS'), 'ApkInstallReceiver deve tratar confirmação e sucesso da instalação');
  assert.ok(serverSrc.includes("if (pathname === '/api/android-app/version')"), 'server.js deve expor /api/android-app/version com versionCode e sha256');
  assert.ok(serviceJava.includes('setSmallIcon(R.drawable.ic_stat_papaleguas)'), 'Notificação do player deve usar o ícone oficial do Papaléguas');
  assert.ok(serviceJava.includes('new Notification.MediaStyle()'), 'Serviço deve usar Notification.MediaStyle ligado à MediaSession');
  assert.ok(serviceJava.includes('Notification.CATEGORY_TRANSPORT'), 'Notificação de mídia deve usar CATEGORY_TRANSPORT para tela de bloqueio / central de controle');
  assert.ok(serviceJava.includes('NotificationManager.IMPORTANCE_DEFAULT'), 'Canal de mídia deve usar IMPORTANCE_DEFAULT silencioso para aparecer na tela de bloqueio (HyperOS/MIUI/Android 14)');
  assert.ok(serviceJava.includes('FOREGROUND_SERVICE_IMMEDIATE'), 'Notificação foreground deve aparecer imediatamente no Android 12-14');
  assert.ok(!serviceJava.includes('audioManager.requestAudioFocus('), 'MediaPlaybackService NUNCA deve disputar AudioFocus com o Chromium WebView (causa pausa imediata no BaixaTube/Música)');
  assert.ok(activityJava.includes('addJavascriptInterface(new PapaleguasJsBridge(), "PapaleguasAndroid")'), 'MainActivity deve expor bridge PapaleguasAndroid');
  assert.ok(activityJava.includes('openNotificationSettings'), 'MainActivity deve expor atalho para abrir configurações de notificação se estiverem bloqueadas');
  assert.ok(activityJava.includes('RESOURCE_PROTECTED_MEDIA_ID'), 'MainActivity deve permitir RESOURCE_PROTECTED_MEDIA_ID para embeds YouTube no BaixaTube');
  assert.ok(activityJava.includes('webView.resumeTimers()'), 'MainActivity deve retomar timers do WebView ao dar play pela notificação');
  assert.ok(rendererSrc.includes('function isNativeAndroidApk()'), 'renderer.js deve detectar APK nativo');
  assert.ok(rendererSrc.includes("if (ver === '1.0.0') return false;"), 'renderer.js deve proteger APKs v1.0.0 antigos contra o conflito de AudioFocus sem exigir reinstalação imediata');
  assert.ok(rendererSrc.includes('window.__pplNativeMediaAction = function'), 'renderer.js deve tratar comandos de mídia vindos do Android');
  assert.ok(serverSrc.includes("if (pathname === '/papaleguas.apk' || pathname === '/apk')"), 'server.js deve servir /papaleguas.apk diretamente');
  assert.ok(serverSrc.includes('application/vnd.android.package-archive'), 'server.js deve enviar MIME oficial de APK Android');

  // Botão Baixar App ao lado de Nova Aba + Recomendação automática do Agente Papaléguas ao entrar
  const indexHtml = fs.readFileSync(path.join(__dirname, '../src/index.html'), 'utf8');
  const newtabSrc = fs.readFileSync(path.join(__dirname, '../src/newtab.html'), 'utf8');
  const siteAgentSrc = fs.readFileSync(path.join(__dirname, '../main/site-agent.js'), 'utf8');
  assert.ok(indexHtml.includes('id="new-tab-btn"') && indexHtml.includes('id="btn-install-app"'), 'index.html deve posicionar Baixar App ao lado de Nova Aba');
  assert.ok(indexHtml.indexOf('id="btn-install-app"') > indexHtml.indexOf('id="new-tab-btn"'), 'Baixar App deve ficar logo após o botão + (Nova Aba)');
  assert.ok(newtabSrc.includes('id="pl-agent-app-promo-card"'), 'Agente Papaléguas deve exibir card de recomendação do App Oficial');
  assert.ok(newtabSrc.includes('papaleguas_app_promo_dismissed_v1'), 'Agente Papaléguas deve abrir automaticamente ao entrar e respeitar dispensa');
  assert.ok(newtabSrc.includes('window.__plIsInstalledAppRuntime') && newtabSrc.includes('html.pl-installed-app .papaleguas-welcome-anchor'), 'Agente Papaléguas IA não deve aparecer no APK nem em aplicativos já baixados/instalados');
  assert.ok(siteAgentSrc.includes('https://papaleguas.app/papaleguas.apk'), 'site-agent.js deve recomendar o APK oficial do Papaléguas');

  // Proteção contra regressão: /filmes pré-aquecido no portalTabPool não pode sobrescrever a URL da aba BaixaTube via navigate-sync
  assert.ok(rendererSrc.includes('function isEventFromParkedPortal(evSource)'), 'renderer.js deve filtrar mensagens vindas de portais estacionados no portalTabPool');
  assert.ok(rendererSrc.includes('if (event && event.source && isEventFromParkedPortal(event.source))'), 'navigate-sync deve ignorar mensagens de portais pré-aquecidos para não corromper a aba ativa BaixaTube com /filmes');
  assert.ok(rendererSrc.includes('const isRealFilmesTab = (t) =>'), 'openFilmesOnline deve verificar se o iframe da aba realmente carrega /filmes e não newtab.html');
  const stylesCss = fs.readFileSync(path.join(__dirname, '../src/styles.css'), 'utf8');
  assert.ok(stylesCss.includes('html.client-phone .web-client-iframe.portal-parked'), 'styles.css no celular deve manter portais estacionados ocultos mesmo em landscape');

  // Botão de loading ao clicar em links até abrir a página + Botão de fechar todas as abas abertas
  assert.ok(indexHtml.includes('id="link-loading-btn"') && indexHtml.includes('id="btn-cancel-page-loading"'), 'index.html deve ter botão de loading interativo ao clicar em links');
  assert.ok(indexHtml.includes('id="tabs-menu-close-all"') && indexHtml.includes('id="btn-bar-close-all-tabs"') && indexHtml.includes('id="btn-close-all-tabs"'), 'index.html deve ter botão para fechar todas as abas no celular e desktop');
  assert.ok(rendererSrc.includes('function closeAllTabs()') && rendererSrc.includes('function stopActiveTabLoading()'), 'renderer.js deve implementar closeAllTabs e stopActiveTabLoading');
  assert.ok(stylesCss.includes('.link-loading-btn') && stylesCss.includes('.tabs-menu-close-all'), 'styles.css deve estilizar botão de loading e botão fechar todas as abas');
});
