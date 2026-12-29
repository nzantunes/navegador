#!/usr/bin/env node
'use strict';

const assert = require('assert');
const path = require('path');
const os = require('os');
const fs = require('fs');

const {
  runPplTests,
  checkSource,
  getReferencedEngineHeaders,
  computeModuleHeadersFingerprint,
  COMPILER_ABI_VERSION
} = require('../papaleguas-lang/compiler');
const { generateC } = require('../papaleguas-lang/codegen-c');
const { optimizeAst } = require('../papaleguas-lang/optimizer');
const { loadNativeModule, getRuntimeStats } = require('../papaleguas-lang/runtime');
const { computeAdaptiveProfile } = require('../bin/papaleguas-agent');

const ROOT = path.resolve(__dirname, '..');
const SUITE_FILE = path.join(ROOT, 'tests', 'ppl-v5-suite.ppl');
const OUT_DIR = path.join(os.tmpdir(), `ppl_v5_test_${process.pid}`);

let failed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`  ✅ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ❌ ${name}: ${err && err.message ? err.message : err}`);
  }
}

console.log('=== Suíte Automatizada PPL (Compilador, @test, N-API, Headers & Histerese) ===');

test('Compilar e executar @test nativos em tests/ppl-v5-suite.ppl', () => {
  const res = runPplTests(SUITE_FILE, { outDir: OUT_DIR, name: 'ppl_v5_suite', force: true, wasm: false });
  assert.strictEqual(res.ok, true, `Falha nos testes PPL: ${JSON.stringify(res)}`);
  assert.strictEqual(res.exitCode, 0, `exitCode inesperado: ${res.exitCode}`);
  assert.ok((res.passed || 0) >= 4, `Esperado >=4 testes passando, obtido: ${JSON.stringify(res)}`);
  assert.strictEqual(res.failed || 0, 0, `Testes falharam: ${JSON.stringify(res)}`);
});

test('Execução in-process N-API via runtime.loadNativeModule()', () => {
  const mod = loadNativeModule('ppl_v5_suite', { activeDir: OUT_DIR });
  assert.ok(mod, 'Módulo N-API não carregado');
  assert.strictEqual(Number(mod.sum_dynamic_scores(10, 25, 65)), 100);
  assert.strictEqual(mod.lookup_lang_feature('  ARENA '), '256KB-thread-local');
  assert.strictEqual(mod.lookup_lang_feature('collections'), 'vec+map-C11');
  const expectedMix = ((0x9E3779B97F4A7C15n ^ 0x50504C5F32303236n) + 1n) & ((1n << 64n) - 1n);
  assert.strictEqual(mod.mix_u64_roundtrip(0x9E3779B97F4A7C15n, 1n), expectedMix);
  assert.strictEqual(mod.echo_i64(-1234567890123n), -1234567890123);
  assert.strictEqual(mod.lookup_lang_feature(null), '');
  // Decodificação 1-pass UTF-8 (curta, contorno de 16 KB com emoji 4B e longa > 16 KB via malloc)
  assert.strictEqual(Number(mod.str_byte_len('Atenção 🚀')), Buffer.byteLength('Atenção 🚀', 'utf8'));
  const boundaryStr = 'a'.repeat(16380) + '🚀';
  assert.strictEqual(Number(mod.str_byte_len(boundaryStr)), Buffer.byteLength(boundaryStr, 'utf8'));
  const longStr = 'p'.repeat(24576);
  assert.strictEqual(Number(mod.str_byte_len(longStr)), 24576);
  assert.strictEqual(Number(mod.str_byte_len(null)), 0);
  // str.contains_ci com filtro primeiro+ultimo char, memchr e casos de borda
  assert.strictEqual(mod.has_ci('Papaleguas Chromecast TV', 'CHROMECAST'), true);
  assert.strictEqual(mod.has_ci('http://192.168.0.1/live', '://192.168.'), true);
  assert.strictEqual(mod.has_ci('AB', 'ab'), true);
  assert.strictEqual(mod.has_ci('xYz', 'Y'), true);
  assert.strictEqual(mod.has_ci('a.b', '.'), true);
  assert.strictEqual(mod.has_ci('curta', 'muito_maior_que_curta'), false);
  assert.strictEqual(mod.has_ci('abc', ''), false);
  assert.strictEqual(mod.has_ci('', 'a'), false);
  assert.strictEqual(mod.has_ci('Café 🚀', '🚀'), true);
  const stats = getRuntimeStats();
  assert.ok(stats.dlopenCount >= 1);
  assert.strictEqual(typeof stats.evictedCacheEntries, 'number');
});

test('Fingerprint seletivo de headers C (.h) por módulo', () => {
  assert.deepStrictEqual(getReferencedEngineHeaders('export fn f() -> u64 { return 1; }'), []);
  assert.strictEqual(computeModuleHeadersFingerprint('export fn f() -> u64 { return 1; }'), 'none');

  const scraperHeaders = getReferencedEngineHeaders('return net.scrape_text(u); ai.mem_load(p);');
  assert.ok(scraperHeaders.includes('ppl-scraper-engine.h'));
  assert.ok(scraperHeaders.includes('ppl-ai-engine.h'));
  const fp = computeModuleHeadersFingerprint('return net.scrape_text(u);');
  assert.strictEqual(fp.length, 16);
});

test('Histerese + cooldown no auto_tuner evitam thrashing em torno de 50%', () => {
  const t0 = 1_000_000;
  // Começa em turbo com RAM a 48%
  const p1 = computeAdaptiveProfile({ memoryPressurePct: 48, cpuCores: 4 }, null, t0);
  assert.strictEqual(p1.name, 'turbo');

  // Oscila para 51% -> deve permanecer turbo (zona morta até 56%)
  const p2 = computeAdaptiveProfile({ memoryPressurePct: 51, cpuCores: 4 }, { profile: p1, switchedAt: t0 }, t0 + 30_000);
  assert.strictEqual(p2.name, 'turbo');

  // Sobe para 58% dentro do cooldown (30s) -> segura turbo até passar 5 min
  const p3 = computeAdaptiveProfile({ memoryPressurePct: 58, cpuCores: 4 }, { profile: p1, switchedAt: t0 }, t0 + 30_000);
  assert.strictEqual(p3.name, 'turbo');

  // Sobe para 58% após cooldown (6 min) -> muda para balanced
  const p4 = computeAdaptiveProfile({ memoryPressurePct: 58, cpuCores: 4 }, { profile: p1, switchedAt: t0 }, t0 + 360_000);
  assert.strictEqual(p4.name, 'balanced');

  // Oscila para 49% após cooldown -> permanece balanced (só volta a turbo <= 44%)
  const p5 = computeAdaptiveProfile({ memoryPressurePct: 49, cpuCores: 4 }, { profile: p4, switchedAt: t0 + 360_000 }, t0 + 800_000);
  assert.strictEqual(p5.name, 'balanced');

  // Emergência crítica >= 88% -> fura cooldown imediatamente para high_pressure
  const p6 = computeAdaptiveProfile({ memoryPressurePct: 90, cpuCores: 4 }, { profile: p4, switchedAt: t0 + 360_000 }, t0 + 370_000);
  assert.strictEqual(p6.name, 'high_pressure');
});

test('str.fold_diacritics usa arena thread-local sem malloc e ABI v6 ativa', () => {
  assert.strictEqual(COMPILER_ABI_VERSION, 'ppl-c11-lto-v6');
  const checked = checkSource('@policy(max_loops=10, no_network=true)\nexport fn fold_q(s: str) -> str { return str.fold_diacritics(s); }');
  const cCode = generateC(checked.ast, checked.verification, { mode: 'napi' });
  const m = cCode.match(/static const char\* ppl_str_fold_diacritics\(const char\* s\) \{[\s\S]*?\n\}/);
  assert.ok(m, 'Função ppl_str_fold_diacritics não encontrada no código C gerado');
  assert.ok(m[0].includes('ppl_arena_alloc'), 'ppl_str_fold_diacritics deve usar ppl_arena_alloc');
  assert.ok(!m[0].includes('malloc('), 'ppl_str_fold_diacritics não deve usar malloc() sem free()');
});

test('optimizer.js propaga const escalares com segurança contra shadowing e dobra curto-circuito', () => {
  const src = [
    '@policy(max_loops=10, no_network=true)',
    'const BASE: u64 = 10;',
    'const DERIVED: u64 = BASE * 2 + 5;',
    'const NEG: i64 = -4;',
    'export fn calc_const(x: u64, flag: bool) -> u64 {',
    '  if BASE < 5 { return 999; }',
    '  if false and (x > 0) { return 888; }',
    '  let b: bool = not (not flag);',
    '  if true or b {',
    '    let z: u64 = x * 0;',
    '    return DERIVED + z;',
    '  }',
    '  return 0;',
    '}',
    'export fn shadow_param(BASE: u64) -> u64 { return BASE + 1; }',
    'export fn shadow_let() -> i64 { let NEG: i64 = 7; return NEG; }'
  ].join('\n');
  const checked = checkSource(src);
  const { ast, stats } = optimizeAst(checked.ast);
  assert.ok(stats.foldedConstants >= 4, `Esperado >=4 foldedConstants, obtido ${stats.foldedConstants}`);
  assert.ok(stats.algebraicSimplifications >= 4, `Esperado >=4 algebraicSimplifications, obtido ${stats.algebraicSimplifications}`);
  assert.ok(stats.eliminatedDeadBranches >= 2, `Esperado >=2 eliminatedDeadBranches, obtido ${stats.eliminatedDeadBranches}`);
  const calcFn = ast.functions.find((f) => f.name === 'calc_const');
  assert.strictEqual(calcFn.body.stmts[0].type, 'LetStmt');
  assert.strictEqual(calcFn.body.stmts[0].init.type, 'IdentExpr');
  assert.strictEqual(calcFn.body.stmts[0].init.name, 'flag');
  assert.strictEqual(calcFn.body.stmts[1].type, 'LetStmt');
  assert.strictEqual(calcFn.body.stmts[1].init.value, '0');
  assert.strictEqual(calcFn.body.stmts[2].type, 'ReturnStmt');
  assert.strictEqual(calcFn.body.stmts[2].value.type, 'BinaryExpr');
  assert.strictEqual(calcFn.body.stmts[2].value.left.value, '25');
  const spFn = ast.functions.find((f) => f.name === 'shadow_param');
  assert.strictEqual(spFn.body.stmts[0].value.left.type, 'IdentExpr');
  const slFn = ast.functions.find((f) => f.name === 'shadow_let');
  assert.strictEqual(slFn.body.stmts[1].value.type, 'IdentExpr');
});

try { fs.rmSync(OUT_DIR, { recursive: true, force: true }); } catch (e) {}

if (failed > 0) {
  console.error(`\n❌ ${failed} teste(s) falharam.`);
  process.exit(1);
}
console.log('\n✅ Todos os testes PPL passaram!');
