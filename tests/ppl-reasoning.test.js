'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const pplReasoning = require('../niara/core/ppl-reasoning');

test('solveSymbolicQuery resolve porcentagem PT-BR exata sem acionar LLM', () => {
  const r1 = pplReasoning.solveSymbolicQuery('Quanto é 35% de 480?');
  assert.ok(r1);
  assert.equal(r1.category, 'math_percent_pt');
  assert.match(r1.reply, /\b168\b/);

  const r2 = pplReasoning.solveSymbolicQuery('quanto e 15% de 840?');
  assert.ok(r2);
  assert.equal(r2.category, 'math_percent_pt');
  assert.match(r2.reply, /\b126\b/);

  const r3 = pplReasoning.solveSymbolicQuery('calcule 12,5% de R$ 1.200');
  assert.ok(r3);
  assert.equal(r3.category, 'math_percent_pt');
  assert.match(r3.reply, /R\$\s*150,00/);

  // Não deve sequestrar desconto ou juros compostos (tratados por regras próprias)
  const disc = pplReasoning.solveSymbolicQuery('um produto custa 450 reais com 20% de desconto');
  assert.ok(disc);
  assert.equal(disc.category, 'math_discount');

  const multi = pplReasoning.solveSymbolicQuery('Quanto é 15% de 840 + 10% de 200?');
  assert.equal(multi, null);
});

test('solveSymbolicQuery resolve divisão igualitária de conta/valor e bloqueia divisor zero', () => {
  const s1 = pplReasoning.solveSymbolicQuery('Se uma conta de R$ 342 for dividida igualmente entre 6 pessoas, quanto cada uma paga?');
  assert.ok(s1);
  assert.equal(s1.category, 'math_split_equal');
  assert.match(s1.reply, /R\$\s*57,00/);
  assert.match(s1.reply, /por pessoa/);

  const s2 = pplReasoning.solveSymbolicQuery('dividir 240 igualmente entre 4 amigos');
  assert.ok(s2);
  assert.equal(s2.category, 'math_split_equal');
  assert.match(s2.reply, /\b60\b/);

  const zero = pplReasoning.solveSymbolicQuery('dividir R$ 100 entre 0 pessoas');
  assert.equal(zero, null);
});

test('solveSymbolicQuery resolve regra de tres, juros/parcelamento, datas/dias uteis, dados/velocidade, bases e mediana (<1ms)', () => {
  const r3 = pplReasoning.solveSymbolicQuery('Se 5 metros custam 40 reais, quanto custam 12 metros?');
  assert.ok(r3 && /math_rule/.test(r3.category));
  assert.match(r3.reply, /\b96\b/);

  const r3b = pplReasoning.solveSymbolicQuery('regra de 3: 4 para 20, 9 para x');
  assert.ok(r3b && r3b.category === 'math_rule_of_three');
  assert.match(r3b.reply, /\b45\b/);

  const jc = pplReasoning.solveSymbolicQuery('Calcule juros compostos de 1000 reais a 2% ao mês por 12 meses');
  assert.ok(jc && jc.category === 'math_interest');
  assert.match(jc.reply, /1\.?268,24/);

  const parc = pplReasoning.solveSymbolicQuery('parcelar 1200 em 6x');
  assert.ok(parc && parc.category === 'math_installments');
  assert.match(parc.reply, /200/);

  const parcJ = pplReasoning.solveSymbolicQuery('parcelar 1000 em 10x com 2% ao mês');
  assert.ok(parcJ && /^(?:math_price_loan|math_installments)$/.test(parcJ.category));
  assert.match(parcJ.reply, /111,33/);

  const dt = pplReasoning.solveSymbolicQuery('quantos dias entre 01/01/2026 e 11/01/2026?');
  assert.ok(dt && dt.category === 'date_diff');
  assert.match(dt.reply, /\b10 dias\b/);

  const biz = pplReasoning.solveSymbolicQuery('quantos dias úteis entre 02/03/2026 e 08/03/2026?');
  assert.ok(biz && biz.category === 'date_business_days');
  assert.match(biz.reply, /\b5 dias úteis\b/);

  const gb = pplReasoning.solveSymbolicQuery('quantos MB tem 2,5 GB?');
  assert.ok(gb && gb.category === 'unit_data');
  assert.match(gb.reply, /2\.?560/);

  const spd = pplReasoning.solveSymbolicQuery('108 km/h em m/s');
  assert.ok(spd && spd.category === 'unit_speed');
  assert.match(spd.reply, /\b30\b/);

  const bin = pplReasoning.solveSymbolicQuery('converta 255 para binário');
  assert.ok(bin && bin.category === 'math_base_conversion');
  assert.match(bin.reply, /11111111/);

  const hex = pplReasoning.solveSymbolicQuery('quanto é 0xFF em decimal?');
  assert.ok(hex && hex.category === 'math_base_conversion');
  assert.match(hex.reply, /\b255\b/);

  const med = pplReasoning.solveSymbolicQuery('qual a mediana de 7, 2, 9, 4 e 5?');
  assert.ok(med && med.category === 'math_stats');
  assert.match(med.reply, /Mediana = 5\b/);
});

test('closeTruncatedReply fecha cortes no meio da palavra em cláusula ou sentença anterior sem deixar fragmento quebrado', () => {
  const cutMidWord = 'A estrutura correta é o dicionário em Python. Ele evita chaves duplicadas e permite busca em O(1) médio, o que significa que a busca por um val';
  const closed = pplReasoning.closeTruncatedReply(cutMidWord, 120);
  assert.equal(closed, 'A estrutura correta é o dicionário em Python. Ele evita chaves duplicadas e permite busca em O(1) médio.');
});
