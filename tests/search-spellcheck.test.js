'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  damerauLevenshteinDistance,
  correctQuerySpelling,
  suggestQueryCorrection
} = require('../main/search-utils');
const searchTurbo = require('../main/search-turbo');

test('damerauLevenshteinDistance conta transposição adjacente como distância 1', () => {
  assert.equal(damerauLevenshteinDistance('noticas', 'noticias'), 1);
  assert.equal(damerauLevenshteinDistance('preivsao', 'previsao'), 1);
  assert.equal(damerauLevenshteinDistance('brsil', 'brasil'), 1);
  assert.equal(damerauLevenshteinDistance('tecnologia', 'tecnologia'), 0);
});

test('correctQuerySpelling corrige erros em palavra única e consultas multi-palavras sem candidatos', () => {
  const r1 = correctQuerySpelling('tecnolgia');
  assert.equal(r1.corrected, 'tecnologia');
  assert.equal(r1.changedWords.length, 1);

  const r2 = correctQuerySpelling('noticas do brsil hoje');
  assert.equal(r2.corrected, 'notícias do brasil hoje');
  assert.equal(r2.changedWords.length, 2);

  const r3 = correctQuerySpelling('receita de bolo de chcolate');
  assert.equal(r3.corrected, 'receita de bolo de chocolate');
  assert.deepEqual(r3.changedWords, [{ from: 'chcolate', to: 'chocolate' }]);

  const r4 = correctQuerySpelling('previsao do tmepo');
  assert.equal(r4.corrected, 'previsao do tempo');
});

test('correctQuerySpelling aproveita vocabulário dinâmico dos resultados/sugestões da busca', () => {
  const r = correctQuerySpelling('arquitetra kubernetes', [
    'Arquitetura Kubernetes em produção',
    'Guia completo de arquitetura Kubernetes'
  ]);
  assert.equal(r.corrected, 'arquitetura kubernetes');
  assert.equal(suggestQueryCorrection('tecnolgia', ['tecnologia', 'esportes']), 'tecnologia');
  assert.equal(searchTurbo.detectDidYouMean('noticas do brsil', []), 'notícias do brasil');
});

test('correctQuerySpelling ignora URLs, domínios, IPs, siglas e palavras já corretas sem acento', () => {
  assert.equal(correctQuerySpelling('https://g1.globo.com', ['globo.com']).corrected, '');
  assert.equal(correctQuerySpelling('duckduckgogg42xjoc72x3sjasowoarfbgcmvfimaftt6twagswzczad.onion').corrected, '');
  assert.equal(correctQuerySpelling('192.168.0.1').corrected, '');
  assert.equal(correctQuerySpelling('musica brasileira').corrected, '');
  assert.equal(correctQuerySpelling('tecnologia').corrected, '');
  assert.equal(correctQuerySpelling('OWASP').corrected, '');
});
