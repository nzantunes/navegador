'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const searchTurbo = require('../main/search-turbo');

test('buildSemanticSearchKey preserva equivalência semântica PT-BR e remove pontuação final', () => {
  const k1 = searchTurbo.buildSemanticSearchKey('Como fazer bolo de chocolate?', false, 'all');
  const k2 = searchTurbo.buildSemanticSearchKey('bolo de chocolate', false, 'all');
  assert.equal(k1, 'search_v2:all:dir:bolo chocolate');
  assert.equal(k1, k2);

  const kAccent = searchTurbo.buildSemanticSearchKey('Ação São Paulo.', true, 'web');
  assert.equal(kAccent, 'search_v2:web:tor:acao sao paulo');
});

test('buildSemanticSearchKey evita colisão entre scripts não-latinos, operadores e símbolos técnicos', () => {
  const jp1 = searchTurbo.buildSemanticSearchKey('東京 天気', false, 'all');
  const jp2 = searchTurbo.buildSemanticSearchKey('大阪 天気', false, 'all');
  assert.notEqual(jp1, jp2);
  assert.ok(jp1.endsWith(':東京 天気'));

  const ru1 = searchTurbo.buildSemanticSearchKey('новости дня', false, 'all');
  const ru2 = searchTurbo.buildSemanticSearchKey('погода завтра', false, 'all');
  assert.notEqual(ru1, ru2);

  const cpp = searchTurbo.buildSemanticSearchKey('c++', false, 'all');
  const cs = searchTurbo.buildSemanticSearchKey('c#', false, 'all');
  const c = searchTurbo.buildSemanticSearchKey('c', false, 'all');
  assert.equal(new Set([cpp, cs, c]).size, 3);

  const mathKeys = ['10+5', '10-5', '10*5', '10/5'].map((q) => searchTurbo.buildSemanticSearchKey(q, false, 'all'));
  assert.equal(new Set(mathKeys).size, 4);

  const siteOp = searchTurbo.buildSemanticSearchKey('site:github.com react', false, 'all');
  const plain = searchTurbo.buildSemanticSearchKey('react', false, 'all');
  assert.notEqual(siteOp, plain);
  assert.ok(siteOp.includes('site:github.com'));

  const excl = searchTurbo.buildSemanticSearchKey('-pdf python', false, 'all');
  const incl = searchTurbo.buildSemanticSearchKey('pdf python', false, 'all');
  assert.notEqual(excl, incl);
});

test('buildSemanticSearchKey retorna string vazia para consulta sem tokens válidos', () => {
  assert.equal(searchTurbo.buildSemanticSearchKey('???', false, 'all'), '');
  assert.equal(searchTurbo.buildSemanticSearchKey('...', false, 'all'), '');
  assert.equal(searchTurbo.buildSemanticSearchKey('', false, 'all'), '');
});
