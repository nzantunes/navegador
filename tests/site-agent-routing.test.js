'use strict';

process.env.PPL_AI_DISABLE_LLM = '1';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  handleSiteAgentChat,
  shouldUseLiveWebSearch,
  isConversationalOrPersonalPrompt,
  buildLocalRagContext,
  buildNiaraChatMLPrompt,
  polishGeneratedReply,
  resolveFastChatReply
} = require('../niara/core/site-agent');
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

test('isConversationalOrPersonalPrompt protege pedidos conversacionais/código contra recall aleatório no .pplmem', () => {
  assert.equal(isConversationalOrPersonalPrompt('me dê 3 dicas para estudar melhor'), true);
  assert.equal(isConversationalOrPersonalPrompt('escreva uma funcao javascript que soma dois numeros'), true);
  assert.equal(isConversationalOrPersonalPrompt('como você está hoje?'), true);
  assert.equal(isConversationalOrPersonalPrompt('quais as noticias de hoje sobre astronomia no Brasil'), false);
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
