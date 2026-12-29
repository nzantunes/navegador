'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { loadNativeModule, getRuntimeStats } = require('../papaleguas-lang/runtime');
const { compileSource, resolvePplImports } = require('../papaleguas-lang/compiler');

test('ensureDirWatch recupera quando activeDir é criado após primeira chamada e loadNativeModule funciona', () => {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ppl_rt_watch_'));
  const lateActiveDir = path.join(baseDir, 'late_active');
  const modulesDir = path.join(baseDir, 'modules');
  fs.mkdirSync(modulesDir, { recursive: true });

  const pplSrc = [
    '@policy(max_loops=10, no_network=true)',
    'export fn add_one(x: u64) -> u64 { return x + 1; }'
  ].join('\n');
  fs.writeFileSync(path.join(modulesDir, 'late_mod.ppl'), pplSrc, 'utf8');

  try {
    // 1. Primeira tentativa com activeDir ausente: ensureDirWatch não deve bloquear watches futuros
    assert.throws(() => loadNativeModule('missing_late_mod', { activeDir: lateActiveDir, modulesDir }), /não encontrado/);

    // 2. Cria activeDir e compila módulo válido
    fs.mkdirSync(lateActiveDir, { recursive: true });
    compileSource(pplSrc, { outDir: lateActiveDir, name: 'late_mod', wasm: false });
    const statsBefore = getRuntimeStats();
    const mod = loadNativeModule('late_mod', { activeDir: lateActiveDir, modulesDir });
    assert.ok(mod, 'Módulo deve carregar após criação do activeDir');
    assert.equal(Number(mod.add_one(41)), 42);
    const statsAfter = getRuntimeStats();
    assert.ok(statsAfter.watchedDirsCount >= statsBefore.watchedDirsCount, 'Diretório recém-criado deve ser monitorado');
  } finally {
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
});

test('loadNativeModule aplica cooldown anti-stall quando dlopen e recompilação falham repetidamente', () => {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ppl_rt_cooldown_'));
  const activeDir = path.join(baseDir, 'active');
  const modulesDir = path.join(baseDir, 'modules');
  fs.mkdirSync(activeDir, { recursive: true });
  fs.mkdirSync(modulesDir, { recursive: true });

  try {
    // Binário .ppl.node corrompido + fonte .ppl inválido -> dlopen falha e recompilação falha
    fs.writeFileSync(path.join(activeDir, 'broken_mod.ppl.node'), 'not-an-elf-binary', 'utf8');
    fs.writeFileSync(path.join(modulesDir, 'broken_mod.ppl'), 'export fn broken( { return 1; }', 'utf8');

    const s0 = getRuntimeStats();
    const r1 = loadNativeModule('broken_mod', { activeDir, modulesDir });
    assert.equal(r1, null);
    const s1 = getRuntimeStats();
    assert.ok(s1.dlopenErrors > s0.dlopenErrors, 'Primeira falha deve contabilizar dlopenErrors');

    // Segunda chamada imediata não deve reiniciar compilação síncrona (cooldown ativo)
    const r2 = loadNativeModule('broken_mod', { activeDir, modulesDir });
    assert.equal(r2, null);
    const s2 = getRuntimeStats();
    assert.ok(s2.recompileCooldownSkips > s1.recompileCooldownSkips, 'Segunda chamada imediata deve entrar em cooldown sem bloquear com gcc');

    // Corrige o fonte .ppl e força reload explícito: deve sair do cooldown e compilar com sucesso
    fs.writeFileSync(
      path.join(modulesDir, 'broken_mod.ppl'),
      '@policy(max_loops=10, no_network=true)\nexport fn ok_fn(x: u64) -> u64 { return x * 2; }\n',
      'utf8'
    );
    const r3 = loadNativeModule('broken_mod', { activeDir, modulesDir, forceReload: true });
    assert.ok(r3, 'forceReload deve limpar cooldown e carregar módulo corrigido');
    assert.equal(Number(r3.ok_fn(21)), 42);
  } finally {
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
});

test('resolvePplImports rejeita caminho absoluto e preserva comentário inicial antes de @policy', () => {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ppl_imp_pol_'));
  try {
    fs.writeFileSync(
      path.join(baseDir, 'helper_math.ppl'),
      '@policy(max_loops=10, no_network=true)\nfn dbl(v: u64) -> u64 { return v * 2; }\n',
      'utf8'
    );
    assert.throws(
      () => resolvePplImports('import "/etc/passwd";\nexport fn main() -> u64 { return 0; }\n', path.join(baseDir, 'main.ppl')),
      /Caminho de import inválido/
    );
    const mainSrc = [
      '// Cabeçalho explicativo do módulo',
      '@policy(max_loops=20, no_network=true)',
      'import helper_math;',
      'export fn calc(x: u64) -> u64 { return dbl(x) + 1; }'
    ].join('\n');
    const expanded = resolvePplImports(mainSrc, path.join(baseDir, 'main.ppl'));
    const idxPolicy = expanded.indexOf('@policy(max_loops=20');
    const idxImportFn = expanded.indexOf('fn dbl(');
    assert.ok(idxPolicy >= 0 && idxImportFn > idxPolicy, '@policy deve permanecer acima das funções importadas mesmo com comentário inicial');
  } finally {
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
});

test('compileSource executa promoção atômica sem arquivos .tmp residuais e não reaproveita cache C11 em x64-direct', () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ppl_atomic_compile_'));
  const src = [
    '@policy(max_loops=10, no_network=true)',
    'export fn main() -> u64 { return 42; }'
  ].join('\n');
  try {
    const c11Meta = compileSource(src, { outDir, name: 'atomic_mod', wasm: false });
    assert.equal(c11Meta.cached, false);
    assert.ok(fs.existsSync(c11Meta.binPath));

    const leftoversAfterC11 = fs.readdirSync(outDir).filter((f) => f.includes('.tmp.'));
    assert.deepEqual(leftoversAfterC11, [], 'Não deve restar arquivo .tmp após compilação C11');

    const x64Meta = compileSource(src, { outDir, name: 'atomic_mod', backend: 'x64-direct' });
    assert.equal(x64Meta.backend, 'ppl-x64-elf-direct');
    assert.equal(x64Meta.zeroC11, true);
    assert.ok(fs.existsSync(x64Meta.x64Path), 'Backend x64-direct deve gerar .pplx64 sem retornar cache C11');

    const leftoversAfterX64 = fs.readdirSync(outDir).filter((f) => f.includes('.tmp.'));
    assert.deepEqual(leftoversAfterX64, [], 'Não deve restar arquivo .tmp após compilação x64-direct');
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});
