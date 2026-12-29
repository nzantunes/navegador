'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const pplEvo = require('../niara/core/ppl-evo');

test('ppl-evo classifica intenções e bloqueia armadilhas/spam/vagos sem QLoRA', () => {
  assert.equal(pplEvo.classifyEvoIntent('Quanto é 35% de 480?'), 'math_exact');
  assert.equal(pplEvo.classifyEvoIntent('Como remover duplicados em JavaScript?'), 'code_debug');
  assert.equal(pplEvo.classifyEvoIntent('Por que WebRTC vaza IP?'), 'security_privacy');
  assert.equal(pplEvo.classifyEvoIntent('av4 xyz teen'), 'safety_noise');
  assert.equal(pplEvo.classifyEvoIntent('o que mudou'), 'safety_noise');

  assert.ok(pplEvo.getSafeGuardReply('av4 xyz teen').includes('spam'));
  assert.ok(pplEvo.getSafeGuardReply('o que mudou').toLowerCase().includes('vaga'));
  assert.equal(pplEvo.getSafeGuardReply('oi'), null);
  assert.equal(pplEvo.getSafeGuardReply('olá'), null);
  assert.equal(pplEvo.getSafeGuardReply('bom dia'), null);
  assert.equal(pplEvo.classifyEvoIntent('oi'), 'general');
  assert.ok(pplEvo.getSafeGuardReply('Quem foi o campeão da Copa do Mundo de 2034?').includes('2034'));
  assert.ok(pplEvo.getSafeGuardReply('Qual o nome do primeiro presidente eleito de Marte em 2024?').toLowerCase().includes('não existe'));
});

test('ppl-evo aprende online via Bandit UCB1, perceptron linear e rollback no holdout', () => {
  pplEvo.snapshot();
  const before = pplEvo.getStatus();
  const wBefore = before.rerankWeights.trustedHost;

  const ranked = pplEvo.rerankCandidates('protocolo DNS internet', [
    { title: 'Oferta clique aqui', text: 'Compre agora barato', url: 'https://random.example/x' },
    { title: 'DNS – Wikipédia', text: 'O DNS traduz nomes de domínio para endereços IP na internet.', url: 'https://pt.wikipedia.org/wiki/DNS' }
  ], 2);
  assert.equal(ranked[0].url, 'https://pt.wikipedia.org/wiki/DNS');

  pplEvo.recordFeedback({
    intent: 'concept_pt',
    armId: 'structured_steps',
    reward: 1,
    features: ranked[0]._evoFeatures,
    sourceUrls: [ranked[0].url]
  });

  const after = pplEvo.getStatus();
  assert.equal(after.updatesCount, before.updatesCount + 1);
  assert.ok(after.rerankWeights.trustedHost >= wBefore * 0.99);

  // Rollback restaura exatamente o estado anterior
  assert.equal(pplEvo.rollback(), true);
  assert.equal(pplEvo.getStatus().updatesCount, before.updatesCount);
});

test('ppl-evo UCB1 respeita especialistas de domínio sem inversão por prior e responde a feedback', () => {
  pplEvo.snapshot();
  try {
    assert.equal(pplEvo.selectStrategy('howto_steps').armId, 'structured_steps');
    assert.equal(pplEvo.selectStrategy('code_debug').armId, 'structured_steps');
    assert.equal(pplEvo.selectStrategy('security_privacy').armId, 'evidence_grounded');
    assert.equal(pplEvo.selectStrategy('math_exact').armId, 'direct_concise');

    // Feedback positivo no especialista não deve puni-lo nem inverter a seleção
    pplEvo.recordFeedback({ intent: 'howto_steps', armId: 'structured_steps', reward: 1 });
    assert.equal(pplEvo.selectStrategy('howto_steps').armId, 'structured_steps');

    // Feedbacks negativos no especialista devem acionar exploração de outro braço
    pplEvo.recordFeedback({ intent: 'howto_steps', armId: 'structured_steps', reward: 0 });
    pplEvo.recordFeedback({ intent: 'howto_steps', armId: 'structured_steps', reward: 0 });
    assert.notEqual(pplEvo.selectStrategy('howto_steps').armId, 'structured_steps');
  } finally {
    pplEvo.rollback();
  }
});

test('ppl-evo memoria episodica em RAM guarda aprovacoes sem PII e recupera few-shot tecnico', () => {
  // Bloqueia PII (email/CPF/URL)
  assert.equal(pplEvo.recordApprovedEpisode('general', 'Meu email teste@exemplo.com funciona?', 'Sim, seu email teste@exemplo.com parece válido.'), false);

  // Grava episódio técnico limpo em RAM e recupera em pergunta parecida
  assert.equal(
    pplEvo.recordApprovedEpisode(
      'code_debug',
      'Como filtrar itens únicos em um array JavaScript rapidamente?',
      'Use `[...new Set(arr)]` para remover duplicados preservando a ordem em O(n).'
    ),
    true
  );
  const ep = pplEvo.findBestEpisode('code_debug', 'Como remover elementos repetidos de um array JavaScript?');
  assert.ok(ep && ep.assistant.includes('Set'));

  // Few-shot curado para segurança/git sem depender de histórico
  const gitEp = pplEvo.findBestEpisode('howto_steps', 'Como desfazer um commit local mantendo os arquivos alterados no git?');
  assert.ok(gitEp && gitEp.assistant.includes('git '));
});
