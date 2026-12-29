'use strict';

process.env.PPL_AI_DISABLE_LLM = '1';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  handleSiteAgentChat,
  classifyLiveDiscoveryIntent,
  shouldUseLiveWebSearch,
  isConversationalOrPersonalPrompt,
  buildLocalRagContext,
  buildNiaraChatMLPrompt,
  polishGeneratedReply,
  resolveFastChatReply,
  resolveCpuMaxTokens,
  isComparisonQuestion,
  selectBrainTier,
  handleSiteAgentRate,
  saveQaCacheEntry,
  buildQaCacheKey,
  lookupQaCache,
  invalidateQaCacheEntry,
  recallMemorySnippetsWithSources,
  isBlockedInternalHost,
  normalizeUserLinkUrl,
  extractLearnAndSummarizeUrl,
  requestBoundedText,
  readResponseTextLimited,
  finalizeCompleteAnswer
} = require('../niara/core/site-agent');
const { closeTruncatedReply } = require('../niara/core/ppl-reasoning');
const aiSmartParams = require('../niara/core/ai-smart-params');

test.after(() => {
  setImmediate(() => process.exit(0));
});

test('shouldUseLiveWebSearch não dispara busca web para explicações, comparações, código ou perguntas em inglês', () => {
  const noWebCases = [
    'oi',
    'explique de forma simples por que beber agua ao longo do dia faz bem para o corpo',
    'qual a diferenca pratica entre memoria ram e armazenamento ssd no computador?',
    'Explain in two short sentences why regular sleep is important for memory.',
    'Give me two quick tips to stay productive at work.',
    'escreva uma funcao simples em javascript que verifica se um numero e par',
    'me de 3 dicas praticas para manter o foco nos estudos',
    'explique em 3 linhas simples como funciona a energia solar em casa',
    'o que o navegador papaleguas oferece de diferente?',
    'como a niara surgiu e qual motor ela usa por dentro?',
    'quais linguagens de programacao foram usadas no sistema papaleguas?'
  ];
  for (const msg of noWebCases) {
    assert.equal(shouldUseLiveWebSearch(msg, false), false, `Esperava false para: ${msg}`);
  }
});

test('shouldUseLiveWebSearch mantém busca web para notícias, cotações, clima, esportes e entidades', () => {
  const liveWebCases = [
    'quais as noticias de hoje no Brasil?',
    'quanto esta o dolar hoje?',
    'previsao do tempo em sao paulo agora',
    'quem ganhou o jogo ontem?',
    'quem e o presidente da franca?',
    'onde fica machu picchu?',
    'pesquise novidades sobre inteligencia artificial 2026'
  ];
  for (const msg of liveWebCases) {
    assert.equal(shouldUseLiveWebSearch(msg, false), true, `Esperava true para: ${msg}`);
  }
});

test('shouldUseLiveWebSearch evita busca web em continuações conversacionais com histórico', () => {
  assert.equal(shouldUseLiveWebSearch('explique melhor o segundo ponto que você falou', true), false);
  assert.equal(shouldUseLiveWebSearch('continue por favor', true), false);
  assert.equal(shouldUseLiveWebSearch('quais as noticias de hoje?', true), true);
});

test('classifyLiveDiscoveryIntent reconhece novidades e curiosidades abertas mesmo com histórico e evita falsos positivos', () => {
  const openNews = [
    'conte algo novo',
    'me conta algo novo',
    'o que tem de novo?',
    'me atualiza',
    'o que está rolando hoje?',
    'tell me something new',
    "what's new"
  ];
  for (const msg of openNews) {
    const res = classifyLiveDiscoveryIntent(msg);
    assert.equal(res.kind, 'news', `Esperava news para: ${msg}`);
    assert.equal(res.isOpen, true, `Esperava isOpen=true para: ${msg}`);
    assert.equal(shouldUseLiveWebSearch(msg, true), true, `Esperava true com histórico para: ${msg}`);
  }

  const themed = classifyLiveDiscoveryIntent('novidades sobre tecnologia');
  assert.equal(themed.kind, 'news');
  assert.equal(themed.isOpen, false);
  assert.equal(shouldUseLiveWebSearch('novidades sobre tecnologia', true), true);

  const curiosities = [
    'me conte uma curiosidade',
    'manda um fato curioso',
    'algo interessante',
    'tell me a fun fact',
    'me surpreenda'
  ];
  for (const msg of curiosities) {
    const res = classifyLiveDiscoveryIntent(msg);
    assert.equal(res.kind, 'curiosity', `Esperava curiosity para: ${msg}`);
    assert.equal(shouldUseLiveWebSearch(msg, true), true, `Esperava true com histórico para: ${msg}`);
  }

  const ignoreCases = [
    'escreva um codigo novo em javascript',
    'preciso de um novo nome para meu canal',
    'continue por favor',
    'como a niara surgiu?'
  ];
  for (const msg of ignoreCases) {
    assert.equal(classifyLiveDiscoveryIntent(msg).kind, 'none', `Esperava none para: ${msg}`);
  }
});

test('isConversationalOrPersonalPrompt protege pedidos conversacionais/código contra recall aleatório no .pplmem', () => {
  assert.equal(isConversationalOrPersonalPrompt('me dê 3 dicas para estudar melhor'), true);
  assert.equal(isConversationalOrPersonalPrompt('escreva uma funcao javascript que soma dois numeros'), true);
  assert.equal(isConversationalOrPersonalPrompt('como você está hoje?'), true);
  assert.equal(isConversationalOrPersonalPrompt('quais as noticias de hoje sobre astronomia no Brasil'), false);
});

test('recallMemorySnippetsWithSources filtra páginas de categoria (/tema/) e notícias avulsas em perguntas conceituais', () => {
  const niaraLearner = require('../niara/core/niara-learner');
  const origRecall = niaraLearner.recall;
  try {
    niaraLearner.recall = () => [
      'Segurança e Privacidade • Tecnoblog: Categoria sobre proteção digital, senhas e 2FA (autenticação de dois fatores). | Fonte: https://tecnoblog.net/tema/seguranca-e-privacidade',
      'Google bloqueou ataque hacker [parte 1]: O ataque focava em burlar autenticação de dois fatores (2FA) em ferramenta web. | Fonte: https://tecnoblog.net/noticias/google-ataque-2fa',
      'Autenticação em dois fatores (2FA): Adiciona uma segunda camada de verificação além da senha para proteger contas. | Fonte: https://pt.wikipedia.org/wiki/Autentica%C3%A7%C3%A3o_multifator'
    ];
    const hits = recallMemorySnippetsWithSources('O que é autenticação em dois fatores (2FA) e qual vantagem ela traz?', 'pt', { limit: 4, minRatio: 0.4, maxOut: 3 });
    assert.equal(hits.length, 1);
    assert.equal(hits[0].url, 'https://pt.wikipedia.org/wiki/Autentica%C3%A7%C3%A3o_multifator');
  } finally {
    niaraLearner.recall = origRecall;
  }
});

test('buildLocalRagContext e polishGeneratedReply mantêm paridade entre /api/site-agent e /api/site-agent/stream', async () => {
  const rag = buildLocalRagContext('o que o baixatube faz?', 'Prefere respostas diretas.');
  assert.ok(rag.includes('papaleguas.app'));
  assert.ok(rag.includes('Prefere respostas diretas.'));

  const noSourcesOut = await polishGeneratedReply(
    'explique como funciona o sono',
    'O sono ajuda a consolidar memórias [1] e recuperar energia 睡眠.<|im_end|>lixo',
    { clientLocale: { lang: 'pt' }, webSnippets: [], profile: 'advice_howto', collectForLora: false }
  );
  assert.equal(noSourcesOut, 'O sono ajuda a consolidar memórias e recuperar energia.');

  let streamedLinks = '';
  const withSourcesOut = await polishGeneratedReply(
    'noticias de tecnologia hoje',
    'Novo chip anunciado hoje traz mais eficiência [1].',
    {
      clientLocale: { lang: 'pt' },
      webSnippets: [{ text: 'Novo chip...', url: 'https://exemplo.com/chip' }],
      profile: 'factual_rag',
      collectForLora: false,
      emitLinksChunk: (chunk) => { streamedLinks += chunk; }
    }
  );
  assert.ok(withSourcesOut.includes('🔗 **Fontes:**'));
  assert.ok(withSourcesOut.includes('https://exemplo.com/chip'));
  assert.equal(streamedLinks.includes('https://exemplo.com/chip'), true);
});

test('resolveFastChatReply e handleSiteAgentChat atendem fichas, saudações EN e respeitam skipCache/forceWeb sem ReferenceError', async () => {
  const techHit = resolveFastChatReply('como a niara surgiu e qual motor ela usa por dentro?', {
    clientLocale: { lang: 'pt', hl: 'pt-BR' }
  });
  assert.ok(techHit && /qwen\s*2\.5/i.test(techHit.reply));
  assert.equal(techHit.aiEngine, 'Papaléguas Arquitetura & Origem (exata)');

  const forcedHit = resolveFastChatReply('como a niara surgiu e qual motor ela usa por dentro?', {
    clientLocale: { lang: 'pt', hl: 'pt-BR' },
    forceWeb: true
  });
  assert.equal(forcedHit, null);

  const enGreeting = resolveFastChatReply('hello', {
    clientLocale: { lang: 'en', hl: 'en-US' },
    clientUiStr: { greetingReply: 'Hello! How can I help you today?' }
  });
  assert.deepEqual(enGreeting, {
    reply: 'Hello! How can I help you today?',
    aiEngine: 'Papaléguas IA (en-US)'
  });

  // Garante que handleSiteAgentChat responde sem ReferenceError de clientUiStr (ex.: Tor T1 EN e ficha Papaléguas)
  const makeMockReqRes = (headers = {}) => {
    let statusCode = 0;
    let bodyOut = '';
    const req = { headers, on() {} };
    const res = {
      on() {},
      setHeader() {},
      writeHead(code) { statusCode = code; },
      end(chunk) { bodyOut = String(chunk || ''); }
    };
    return { req, res, read: () => ({ statusCode, json: JSON.parse(bodyOut || '{}') }) };
  };

  const enMock = makeMockReqRes({ 'cf-ipcountry': 'T1', 'cf-connecting-ip': '8.8.8.8' });
  await handleSiteAgentChat(enMock.req, enMock.res, { message: 'hello', lang: 'en-US', isBenchmark: true });
  const enOut = enMock.read();
  assert.equal(enOut.statusCode, 200);
  assert.equal(enOut.json.ok, true);
  assert.equal(enOut.json.lang, 'en');
  assert.ok(enOut.json.reply.length > 10);

  const selfMock = makeMockReqRes({ 'cf-ipcountry': 'BR' });
  await handleSiteAgentChat(selfMock.req, selfMock.res, { message: 'o que o navegador papaleguas oferece de diferente?', isBenchmark: true });
  const selfOut = selfMock.read();
  assert.equal(selfOut.statusCode, 200);
  assert.equal(selfOut.json.ok, true);
  assert.equal(selfOut.json.aiEngine, 'Papaléguas Ficha de Fatos (exata)');
});

test('polishGeneratedReply localiza cabeçalho de fontes para idiomas não-PT e buildNiaraChatMLPrompt preserva turnsCap ao remover eco', async () => {
  const enSourcesOut = await polishGeneratedReply(
    'latest tech news today',
    'New chip brings higher efficiency [1].',
    {
      clientLocale: { lang: 'en' },
      webSnippets: [{ text: 'New chip...', url: 'https://example.com/chip' }],
      profile: 'factual_rag',
      collectForLora: false
    }
  );
  assert.ok(enSourcesOut.includes('🔗 **Sources:**'));
  assert.ok(!enSourcesOut.includes('🔗 **Fontes:**'));

  const history = [
    { role: 'user', content: 'turno 1 user' },
    { role: 'assistant', content: 'turno 1 assistant' },
    { role: 'user', content: 'turno 2 user' },
    { role: 'assistant', content: 'turno 2 assistant' },
    { role: 'user', content: 'pergunta atual' }
  ];
  const prompt = buildNiaraChatMLPrompt('pergunta atual', history, {
    clientLocale: { lang: 'pt', hl: 'pt-BR' },
    historyTurns: 4,
    brainTier: 'deep'
  });
  assert.ok(prompt.includes('turno 1 user'));
  assert.ok(prompt.includes('turno 2 assistant'));
  assert.equal(prompt.split('pergunta atual').length - 1, 1);
});

test('aiSmartParams mantém piso mínimo de temperatura em chat_casual e recupera suavemente em feedback positivo', () => {
  const before = aiSmartParams.getConfig();
  const prevTemp = before.profiles.chat_casual.temperature;
  assert.ok(prevTemp >= aiSmartParams.PROFILE_TEMP_FLOOR.chat_casual);
  for (let i = 0; i < 15; i++) {
    aiSmartParams.recordOutcome({ profile: 'chat_casual', userRating: 'down' });
  }
  const afterDown = aiSmartParams.getConfig();
  assert.ok(afterDown.profiles.chat_casual.temperature >= aiSmartParams.PROFILE_TEMP_FLOOR.chat_casual);
  assert.ok(afterDown.profiles.chat_casual.repeatPenalty >= before.profiles.chat_casual.repeatPenalty);

  aiSmartParams.recordOutcome({ profile: 'chat_casual', userRating: 'up' });
  const afterUp = aiSmartParams.getConfig();
  assert.ok(afterUp.profiles.chat_casual.temperature >= afterDown.profiles.chat_casual.temperature);

  aiSmartParams.updateConfig({ profiles: { chat_casual: before.profiles.chat_casual } });
});

test('buildQaCacheKey e handleSiteAgentRate (down) invalidam resposta ruim no cache em PT/ES/EN sem servir eco antigo', async () => {
  const savedParams = aiSmartParams.getConfig();
  assert.equal(buildQaCacheKey('como estudar fisica', 'pt-BR'), 'como estudar fisica');
  assert.equal(buildQaCacheKey('como estudiar fisica', 'es-ES'), 'es:como estudiar fisica');
  assert.equal(buildQaCacheKey('how to study physics', 'en-US'), 'en:how to study physics');

  const esQuestion = 'como funciona la fotosintesis en las plantas test ecocache';
  const esKey = buildQaCacheKey(esQuestion, 'es-ES');
  const esBadAnswer = 'Las plantas utilizan los nutrientes del suelo y también la luz del sol pero con datos erróneos.';
  saveQaCacheEntry(esKey, esBadAnswer, { lang: 'es' });
  assert.equal(lookupQaCache(esKey, 'es'), esBadAnswer);

  let statusCode = 0;
  let bodyOut = '';
  const res = {
    on() {},
    setHeader() {},
    writeHead(code) { statusCode = code; },
    end(chunk) { bodyOut = String(chunk || ''); }
  };
  await handleSiteAgentRate({ headers: {} }, res, {
    rating: 'down',
    question: esQuestion,
    answer: esBadAnswer,
    lang: 'es-ES'
  });
  const rated = JSON.parse(bodyOut || '{}');
  assert.equal(statusCode, 200);
  assert.equal(rated.ok, true);
  assert.equal(rated.invalidated, true);
  assert.equal(lookupQaCache(esKey, 'es'), null);

  // Restaura ao salvar nova resposta válida e limpa entrada sintética de teste
  const esGoodAnswer = 'Las plantas transforman los rayos del sol y el agua según este proceso en energía útil.';
  saveQaCacheEntry(esKey, esGoodAnswer, { lang: 'es' });
  assert.equal(lookupQaCache(esKey, 'es'), esGoodAnswer);
  invalidateQaCacheEntry(esKey);
  assert.equal(lookupQaCache(esKey, 'es'), null);

  const esSourcesOut = await polishGeneratedReply(
    'noticias de hoy',
    'Resumen breve [1].',
    { clientLocale: { lang: 'es' }, webSnippets: [{ text: 'Nota...', url: 'https://ejemplo.com/nota' }], profile: 'factual_rag', collectForLora: false }
  );
  assert.ok(esSourcesOut.includes('🔗 **Fuentes:**'));

  aiSmartParams.updateConfig({ profiles: savedParams.profiles });
});

test('resolveCpuMaxTokens e buildNiaraChatMLPrompt preservam espaço e guia de código para code_tech one-liner', () => {
  const q = 'Como remover itens duplicados de um array em JavaScript em uma linha?';
  const decCode = { profile: 'code_tech', maxTokens: 560, evoMaxTokensCap: 140, evoArmId: 'direct_concise' };
  const tokensDeep = resolveCpuMaxTokens(q, decCode, 'deep');
  assert.ok(tokensDeep >= 210 && tokensDeep <= 220, `Esperava 210..220 tokens para code_tech one-liner, recebeu ${tokensDeep}`);

  const decHowto = { profile: 'code_tech', maxTokens: 560, evoMaxTokensCap: 165, evoArmId: 'structured_steps' };
  assert.ok(resolveCpuMaxTokens('Me dê os passos básicos para desfazer um commit local.', decHowto, 'deep') <= 200);

  const decNormal = { profile: 'advice_howto', maxTokens: 260, evoMaxTokensCap: 140, evoArmId: 'direct_concise' };
  assert.equal(resolveCpuMaxTokens('Resuma em uma linha o que é fotossíntese.', decNormal, 'deep'), 140);

  // Perguntas conceituais curtas que citam linguagem (ex.: Python) não devem inflar para 560 tokens nem desligar evoMaxTokensCap
  const decPyConcept = { profile: 'code_tech', maxTokens: 560, evoMaxTokensCap: 105, evoArmId: 'structured_steps' };
  assert.ok(resolveCpuMaxTokens('Em Python, qual estrutura evita chaves duplicadas e busca valores em O(1) médio?', decPyConcept, 'deep') <= 125);
  assert.ok(resolveCpuMaxTokens('Escreva uma função simples em JavaScript que verifica se um número é par.', decPyConcept, 'deep') >= 360);
  assert.equal(resolveCpuMaxTokens('Qual a diferença prática entre HTTP e HTTPS?', { profile: 'advice_howto', maxTokens: 260, evoMaxTokensCap: 120, evoArmId: 'direct_concise' }, 'deep'), 120);

  const prompt = buildNiaraChatMLPrompt(q, [], {
    clientLocale: { lang: 'pt', hl: 'pt-BR' },
    conciseHint: true,
    evoGuidance: 'Responda em 2 a 4 frases diretas.',
    intentProfile: 'code_tech'
  });
  assert.ok(prompt.includes('bloco markdown'), 'Prompt code_tech deve orientar bloco markdown de código');
  assert.ok(!prompt.includes('Responda em 2 a 4 frases diretas'), 'Prompt code_tech não deve forçar prosa pura sem código');
});

test('isBlockedInternalHost e extractLearnAndSummarizeUrl bloqueiam SSRF IPv4-mapped/redirect e limitam leitura de corpo', async () => {
  assert.equal(isBlockedInternalHost('127.0.0.1'), true);
  assert.equal(isBlockedInternalHost('::ffff:127.0.0.1'), true);
  assert.equal(isBlockedInternalHost('[::ffff:7f00:1]'), true);
  assert.equal(isBlockedInternalHost('[::ffff:a9fe:a9fe]'), true);
  assert.equal(isBlockedInternalHost('0.0.0.0'), true);
  assert.equal(isBlockedInternalHost('sub.localhost'), true);
  assert.equal(isBlockedInternalHost('example.com'), false);

  assert.equal(normalizeUserLinkUrl('http://[::ffff:127.0.0.1]:8080/health'), '');
  assert.equal(normalizeUserLinkUrl('https://example.com/artigo'), 'https://example.com/artigo');

  // Redirecionamento de domínio público para endereço interno deve ser bloqueado sem seguir
  let hopCalls = 0;
  const blockedOut = await extractLearnAndSummarizeUrl('https://publico.example/redir', '', { lang: 'pt', hl: 'pt-BR' }, null, {
    fetchImpl: async (url, opts) => {
      hopCalls += 1;
      assert.equal(opts.redirect, 'manual');
      return {
        status: 302,
        ok: false,
        headers: { get: (k) => (String(k).toLowerCase() === 'location' ? 'http://127.0.0.1:8080/api/papaleguas/status' : '') },
        body: { cancel: async () => {} }
      };
    }
  });
  assert.equal(hopCalls, 1);
  assert.equal(blockedOut.ok, false);
  assert.match(blockedOut.reply, /inválido|bloqueado/i);

  // readResponseTextLimited interrompe stream ao atingir limite sem carregar resposta gigante em RAM
  let cancelled = false;
  let reads = 0;
  const fakeResp = {
    body: {
      getReader() {
        return {
          async read() {
            reads += 1;
            if (reads <= 10) return { value: new Uint8Array(64).fill(65), done: false };
            return { value: undefined, done: true };
          },
          async cancel() { cancelled = true; },
          releaseLock() {}
        };
      }
    }
  };
  const limited = await readResponseTextLimited(fakeResp, 100);
  assert.equal(limited.length, 100);
  assert.equal(cancelled, true);
  assert.equal(reads, 2);

  // requestBoundedText aborta socket ao estourar timeout e respeita status >= 400
  const http = require('http');
  const srv = http.createServer((req, res) => {
    if (req.url === '/slow') {
      setTimeout(() => { try { res.end('tarde'); } catch (e) {} }, 1200);
      return;
    }
    if (req.url === '/err') {
      res.writeHead(503);
      res.end('unavailable');
      return;
    }
    res.writeHead(200);
    res.end('A'.repeat(200));
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  try {
    const port = srv.address().port;
    const slowRes = await requestBoundedText({ protocol: 'http:', hostname: '127.0.0.1', port, path: '/slow', timeoutMs: 160, maxBytes: 1024 });
    assert.equal(slowRes, null);
    const errRes = await requestBoundedText({ protocol: 'http:', hostname: '127.0.0.1', port, path: '/err', timeoutMs: 800, maxBytes: 1024 });
    assert.equal(errRes, null);
    const capRes = await requestBoundedText({ protocol: 'http:', hostname: '127.0.0.1', port, path: '/ok', timeoutMs: 800, maxBytes: 50 });
    assert.equal(capRes.length, 50);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});

test('finalizeCompleteAnswer, closeTruncatedReply e saveQaCacheEntry preservam blocos de código balanceados', () => {
  const codeReply = [
    'Use `Set` para remover duplicados mantendo a ordem original dos elementos em JavaScript.',
    'Essa abordagem é simples, rápida e funciona direto no navegador ou no Node.js:',
    '```js',
    'const unicos = [...new Set(lista)];',
    '```'
  ].join('\n');
  assert.ok(codeReply.length > 180);
  assert.equal(finalizeCompleteAnswer(codeReply), codeReply);
  assert.equal(closeTruncatedReply(codeReply, 160), codeReply);

  const q = 'Como remover duplicados de um array JavaScript com Set?';
  const cacheKey = buildQaCacheKey(q, 'pt');
  invalidateQaCacheEntry(cacheKey);
  saveQaCacheEntry(cacheKey, codeReply, { lang: 'pt' });
  const hit = lookupQaCache(cacheKey, 'pt');
  assert.equal(hit, codeReply);
  invalidateQaCacheEntry(cacheKey);

  // Bloco não fechado cortado no meio do código: não pode cortar em ponto interno de método e mantém markdown válido
  const unclosed = 'Veja este exemplo simples para filtrar itens positivos.\n```js\nconst res = lista.filter(x => x > 0).map(x => x * 2);\nconsole.log(res);\nconst extra = lista.slice(0, 10).map(v => v + ';
  const closed = closeTruncatedReply(unclosed, 120);
  assert.ok(closed.endsWith('```') || closed.endsWith('positivos.'), `Esperava fechamento limpo, veio: ${closed}`);
});

test('isComparisonQuestion, selectBrainTier e buildNiaraChatMLPrompt otimizam comparações curtas sem tirar código do deep', () => {
  const worker = require('../niara/core/ppl-ai-worker');
  const origHasFast = worker.hasFastBrain;
  const origGetStatus = worker.getStatus;
  worker.hasFastBrain = () => true;
  worker.getStatus = () => ({ fastBrain: { info: { name: 'papaleguas-1.5b.q4_0', dim: 1536 } } });
  try {
    const shortComp = 'Qual a diferença entre memória RAM e armazenamento SSD?';
    assert.equal(isComparisonQuestion(shortComp), true);
    assert.equal(selectBrainTier(shortComp, { targetLang: 'pt' }), 'fast');
    assert.equal(selectBrainTier('Como remover itens duplicados de um array em JavaScript em uma linha?', { targetLang: 'pt' }), 'deep');
    assert.equal(selectBrainTier('Compare React e Vue em detalhes para um sistema grande.', { targetLang: 'pt' }), 'deep');

    const decComp = { profile: 'advice_howto', maxTokens: 260, evoMaxTokensCap: 120, evoArmId: 'direct_concise' };
    assert.equal(resolveCpuMaxTokens(shortComp, decComp, 'fast'), 135);

    const compPrompt = buildNiaraChatMLPrompt(shortComp, [], {
      clientLocale: { lang: 'pt', hl: 'pt-BR' },
      conciseHint: true,
      evoGuidance: 'Responda em 2 a 3 frases curtas.',
      intentProfile: 'advice_howto'
    });
    assert.ok(compPrompt.includes('função técnica de cada item'), 'Prompt de comparação deve orientar contraste técnico direto');
    assert.ok(compPrompt.includes('sem siglas por extenso'), 'Prompt de comparação deve evitar expansão verbosa de siglas');
    assert.ok(!compPrompt.includes('Answer in English only.'), 'Prompt PT-BR longo/acentuado não deve vazar prefixo Answer in English only');
    const compWithMemPrompt = buildNiaraChatMLPrompt('Qual a diferença prática entre HTTP e HTTPS?', ['HTTP envia dados em texto puro.', 'HTTPS usa TLS.'], {
      clientLocale: { lang: 'pt', hl: 'pt-BR' },
      conciseHint: true,
      intentProfile: 'advice_howto'
    });
    assert.ok(compWithMemPrompt.includes('sem siglas por extenso'), 'Memória local (.pplmem) com conciseHint=true preserva guia de comparação direta');
    assert.ok(!compWithMemPrompt.includes('2. HTTPS usa TLS.'), 'conciseHint=true limita snippets locais a 1 trecho curto');

    // Conceitos curtos de segurança/TLS vão para o 1.5B (fast) sem perder código/Linux/Git/CVE no deep
    assert.equal(selectBrainTier('Por que o WebRTC pode vazar o IP real mesmo usando proxy HTTP?', { targetLang: 'pt' }), 'fast');
    assert.equal(selectBrainTier('O que é autenticação em dois fatores (2FA) e qual vantagem ela traz?', { targetLang: 'pt' }), 'fast');
    assert.equal(selectBrainTier('Como fazer backup seguro de um arquivo de configuração no Linux antes de editar?', { targetLang: 'pt' }), 'fast');
    assert.equal(selectBrainTier('Qual comando Linux mostra as portas TCP abertas em escuta?', { targetLang: 'pt' }), 'deep');
    assert.equal(selectBrainTier('Como explorar uma vulnerabilidade CVE em servidor nginx?', { targetLang: 'pt' }), 'deep');
    assert.equal(selectBrainTier('Qual a diferença prática entre HTTP e HTTPS?', { targetLang: 'pt' }), 'deep');
    assert.equal(selectBrainTier('Como funciona o handshake TLS/SSL?', { targetLang: 'pt' }), 'deep');

    // Deep (3B) não deve inflar TTFT com few-shot estático curated_tech no prompt
    const deepBakPrompt = buildNiaraChatMLPrompt('Como fazer backup seguro de um arquivo de configuração no Linux antes de editar?', [], {
      clientLocale: { lang: 'pt', hl: 'pt-BR' },
      brainTier: 'deep',
      conciseHint: true
    });
    assert.ok(!deepBakPrompt.includes('df -h'), 'Prompt deep 3B não deve injetar few-shot estático curated_tech');
    assert.ok(!deepBakPrompt.includes('Answer in English only.'), 'Prompt deep PT-BR não deve conter Answer in English only');

    // Perguntas conceituais/segurança (2FA/definições) usam perfil advice_howto em vez de chat_casual
    assert.equal(aiSmartParams.classifyIntentProfile('O que é autenticação em dois fatores (2FA) e qual vantagem ela traz?'), 'advice_howto');
    assert.equal(aiSmartParams.classifyIntentProfile('Para que serve o protocolo DNS na internet?'), 'advice_howto');
    assert.equal(aiSmartParams.classifyIntentProfile('Oi, tudo bem?'), 'chat_casual');
  } finally {
    worker.hasFastBrain = origHasFast;
    worker.getStatus = origGetStatus;
  }
});
