'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { tokenize } = require('./lexer');
const { parse } = require('./parser');
const { verify } = require('./verifier');
const { optimizeAst } = require('./optimizer');
const { generateC } = require('./codegen-c');
const { generateWat, selectWasmEligibleFunctions } = require('./codegen-wasm');
const { generateNativeX64Elf, selectX64EligibleFunctions } = require('./codegen-x64');

function safeUnlink(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch (_) {}
}

function atomicWriteFile(dest, content, encoding = 'utf8') {
  const tmpDest = `${dest}.tmp.${process.pid}`;
  try {
    fs.writeFileSync(tmpDest, content, encoding);
    fs.renameSync(tmpDest, dest);
  } catch (err) {
    safeUnlink(tmpDest);
    throw err;
  }
}

function atomicPromoteTemp(tmpPath, dest, mode = null) {
  if (mode !== null) fs.chmodSync(tmpPath, mode);
  fs.renameSync(tmpPath, dest);
}

function formatSourceContext(source, message) {
  const m = String(message || '').match(/(\d+):(\d+)/);
  if (!m) return '';
  const lineNo = parseInt(m[1], 10);
  const colNo = parseInt(m[2], 10);
  const srcLines = String(source || '').split(/\r?\n/);
  if (lineNo < 1 || lineNo > srcLines.length) return '';
  const codeLine = srcLines[lineNo - 1];
  const caret = ' '.repeat(Math.max(0, colNo - 1)) + '^';
  return `\n  ${lineNo} | ${codeLine}\n  ${' '.repeat(String(lineNo).length)} | ${caret}`;
}

/**
 * Pré-processador de módulos PPL (`import nome;` ou `import "caminho/modulo";`).
 * Resolve na ordem: diretório do arquivo -> promoted/ (criados pela IA!) -> modules/
 * Protegido contra ciclos de importação.
 */
function resolvePplImports(source, filePath = '<memory>', visited = new Set()) {
  const baseDir = (filePath && filePath !== '<memory>') ? path.dirname(path.resolve(filePath)) : __dirname;
  const promotedDir = path.join(__dirname, 'promoted');
  const modulesDir = path.join(__dirname, 'modules');
  const absSelf = (filePath && filePath !== '<memory>') ? path.resolve(filePath) : '<memory>';
  visited.add(absSelf);

  const lines = String(source || '').split('\n');
  const importedChunks = [];
  const keptLines = [];

  for (const line of lines) {
    const m = line.match(/^\s*import\s+(?:"([^"]+)"|'([^']+)'|([a-zA-Z0-9_./-]+))\s*;?\s*$/);
    if (!m) {
      keptLines.push(line);
      continue;
    }
    const rawMod = (m[1] || m[2] || m[3] || '').trim();
    if (!rawMod || rawMod.includes('..') || path.isAbsolute(rawMod)) {
      throw new Error(`[Papaléguas Import] Caminho de import inválido: '${rawMod}'`);
    }
    const cleanName = rawMod.replace(/\.ppl$/i, '');
    const candidates = [
      path.join(baseDir, `${cleanName}.ppl`),
      path.join(promotedDir, `auto_${cleanName}.ppl`),
      path.join(promotedDir, `${cleanName}.ppl`),
      path.join(modulesDir, `${cleanName}.ppl`)
    ];
    const found = candidates.find((p) => fs.existsSync(p));
    if (!found) {
      throw new Error(`[Papaléguas Import] Módulo '${rawMod}' não encontrado (buscado em local, promoted/ e modules/).`);
    }
    const resolvedPath = path.resolve(found);
    if (visited.has(resolvedPath)) continue;
    visited.add(resolvedPath);
    let modSrc = fs.readFileSync(resolvedPath, 'utf8');
    modSrc = resolvePplImports(modSrc, resolvedPath, visited);
    // Remove @policy de nível de módulo do arquivo importado e rebaixa `export fn` duplicado apenas se necessário (mantém `fn`)
    modSrc = modSrc.replace(/^\s*@policy\([^)]*\)\s*;?\s*$/gm, '');
    modSrc = modSrc.replace(/\bexport\s+fn\s+/g, 'fn ');
    importedChunks.push(`// --- import ${cleanName} ---\n${modSrc.trim()}\n`);
  }

  if (importedChunks.length === 0) return source;
  // Mantém comentários iniciais + @policy do arquivo principal no topo absoluto, seguido dos módulos importados e depois o código principal
  const mainBody = keptLines.join('\n');
  const polMatch = mainBody.match(/^((?:[ \t]*(?:\/\/[^\n]*)?\r?\n)*[ \t]*@policy\([^)]*\)\s*;?)/);
  if (polMatch) {
    const rest = mainBody.slice(polMatch[0].length);
    return `${polMatch[1]}\n\n${importedChunks.join('\n')}\n${rest}`;
  }
  return `${importedChunks.join('\n')}\n${mainBody}`;
}

/**
 * Compila código-fonte Papaléguas (.ppl) -> AST verificada -> C11 seguro -> Binário Nativo de Hardware.
 */
function checkSource(source, filePath = '<memory>') {
  const expandedSource = resolvePplImports(source, filePath);
  let tokens;
  let ast;
  try {
    tokens = tokenize(expandedSource);
    ast = parse(tokens);
  } catch (err) {
    const ctx = formatSourceContext(expandedSource, err && err.message);
    if (ctx && err) err.message += ctx;
    throw err;
  }
  const verification = verify(ast);
  if (!verification.ok) {
    const firstCtx = formatSourceContext(expandedSource, verification.errors[0]);
    const err = new Error(
      `[Papaléguas Verifier] Falha de segurança/tipagem em ${filePath}:\n  - ` + verification.errors.join('\n  - ') + firstCtx
    );
    err.errors = verification.errors;
    throw err;
  }
  return { tokens, ast, verification, expandedSource };
}

function findNodeIncludeDir() {
  const candidates = ['/usr/include/node', '/usr/include/nodejs/src', '/usr/local/include/node'];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'node_api.h'))) return dir;
  }
  return null;
}

const COMPILER_ABI_VERSION = 'ppl-c11-lto-v6';

function getReferencedEngineHeaders(source) {
  const src = String(source || '');
  const headers = [];
  if (/\bai\.[a-z_]+\s*\(/.test(src)) headers.push('ppl-ai-engine.h');
  if (/\bquantum\.[a-z_]+\s*\(/.test(src)) headers.push('ppl-quantum-engine.h');
  if (/\bz\.[a-z_]+\s*\(/.test(src)) headers.push('ppl-compress-engine.h');
  if (/\bnet\.(https_get|scrape_text|search_rss|search_web_ppl|search_wiki_pt|crawl_page)\s*\(/.test(src)) {
    headers.push('ppl-scraper-engine.h');
  }
  if (/\bpqc\.[a-z_]+\s*\(/.test(src)) headers.push('ppl-pqc-engine.h');
  return headers;
}

function computeModuleHeadersFingerprint(source) {
  const headers = getReferencedEngineHeaders(source);
  if (headers.length === 0) return 'none';
  const h = crypto.createHash('sha256');
  for (const name of headers) {
    const p = path.join(__dirname, name);
    try {
      const st = fs.statSync(p);
      h.update(`${name}:${st.size}:${Math.floor(st.mtimeMs)};`);
    } catch (e) {}
  }
  return h.digest('hex').slice(0, 16);
}

function computeEngineHeadersFingerprint() {
  const h = crypto.createHash('sha256');
  const headers = ['ppl-ai-engine.h', 'ppl-quantum-engine.h', 'ppl-compress-engine.h', 'ppl-scraper-engine.h', 'ppl-pqc-engine.h'];
  for (const name of headers) {
    const p = path.join(__dirname, name);
    try {
      const st = fs.statSync(p);
      h.update(`${name}:${st.size}:${Math.floor(st.mtimeMs)};`);
    } catch (e) {}
  }
  return h.digest('hex').slice(0, 16);
}

function compileSource(source, options = {}) {
  const filePath = options.filePath || '<memory>';
  const outDir = options.outDir || path.join(__dirname, 'build');
  const moduleName = options.name || path.basename(filePath, '.ppl') || 'module';
  const startMs = Date.now();
  const expandedSourceForHash = resolvePplImports(source, filePath);
  const sourceHash = crypto.createHash('sha256').update(expandedSourceForHash).digest('hex');
  const headersHash = computeModuleHeadersFingerprint(expandedSourceForHash);

  const metaPath = path.join(outDir, `${moduleName}.meta.json`);
  const binPath = path.join(outDir, `${moduleName}.pplbin`);
  const napiCandidate = path.join(outDir, `${moduleName}.ppl.node`);
  if (!options.force && options.backend !== 'x64-direct' && fs.existsSync(metaPath) && fs.existsSync(binPath)) {
    try {
      const prevMeta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      const nodeIncPresent = Boolean(findNodeIncludeDir());
      const napiOk = !nodeIncPresent || (prevMeta.napiPath && fs.existsSync(prevMeta.napiPath)) || fs.existsSync(napiCandidate);
      if (prevMeta && prevMeta.sourceHash === sourceHash && prevMeta.headersHash === headersHash && prevMeta.compilerVersion === COMPILER_ABI_VERSION && napiOk) {
        return Object.assign({}, prevMeta, { cached: true, compileMs: Date.now() - startMs });
      }
    } catch (e) {}
  }

  const { ast: rawAst, verification } = checkSource(source, filePath);
  const { ast, stats: optimizerStats } = options.optimize === false
    ? { ast: rawAst, stats: { foldedConstants: 0, algebraicSimplifications: 0, eliminatedDeadBranches: 0, eliminatedDeadStmts: 0 } }
    : optimizeAst(rawAst);

  fs.mkdirSync(outDir, { recursive: true });

  // Modo Binário Direto PPL -> x86-64 ELF64 (ZERO C11 / ZERO GCC!)
  if (options.backend === 'x64-direct') {
    const x64Path = path.join(outDir, `${moduleName}.pplx64`);
    const tmpX64Path = `${x64Path}.tmp.${process.pid}`;
    let directRes;
    try {
      directRes = generateNativeX64Elf(ast, { outPath: tmpX64Path });
      if (!directRes.ok) {
        safeUnlink(tmpX64Path);
        throw new Error(`[Papaléguas x86-64 Direct] Não elegível para ELF direto: ${directRes.reason}`);
      }
      atomicPromoteTemp(tmpX64Path, x64Path, 0o755);
    } catch (err) {
      safeUnlink(tmpX64Path);
      throw err;
    }
    return {
      ok: true,
      name: moduleName,
      backend: 'ppl-x64-elf-direct',
      zeroC11: true,
      zeroGcc: true,
      binPath: x64Path,
      x64Path,
      bytes: directRes.bytes,
      codeBytes: directRes.codeBytes,
      functions: directRes.functions,
      compileMs: Date.now() - startMs
    };
  }

  const cCode = generateC(ast, verification, { mode: 'cli' });
  const cPath = path.join(outDir, `${moduleName}.c`);

  atomicWriteFile(cPath, cCode, 'utf8');

  const commonFlags = [
    '-std=c11',
    '-O3',
    '-march=native',
    '-flto=auto',
    '-fno-math-errno',
    '-fno-trapping-math',
    '-fomit-frame-pointer',
    '-pthread',
    '-fstack-protector-strong',
    '-D_FORTIFY_SOURCE=2',
    `-I${__dirname}`,
    '-Wall',
    '-Wextra',
    '-Wno-unused-parameter',
    '-Wno-unused-function'
  ];

  const sslFlags = ((cCode.includes('SSL_CTX_new') || cCode.includes('ppl-scraper-engine.h')) && fs.existsSync('/usr/include/openssl/ssl.h'))
    ? ['-lssl', '-lcrypto']
    : [];
  const mathFlags = (cCode.includes('#include <math.h>') || cCode.includes('ppl-ai-engine.h') || cCode.includes('ppl-quantum-engine.h'))
    ? ['-lm']
    : [];

  const tmpBinPath = `${binPath}.tmp.${process.pid}`;
  let tmpNapiPath = null;
  let napiPath = null;
  let tmpWasmPath = null;
  let wasmPath = null;
  let wasmFunctions = [];
  let tmpX64Out = null;
  let x64DirectPath = null;
  let x64DirectBytes = 0;

  try {
    execFileSync('gcc', [...commonFlags, cPath, '-o', tmpBinPath, ...sslFlags, ...mathFlags], { encoding: 'utf8', timeout: 60000 });

    const nodeInc = findNodeIncludeDir();
    if (nodeInc) {
      const napiCPath = path.join(outDir, `${moduleName}.napi.c`);
      napiPath = path.join(outDir, `${moduleName}.ppl.node`);
      tmpNapiPath = `${napiPath}.tmp.${process.pid}`;
      const napiCode = generateC(ast, verification, { mode: 'napi' });
      atomicWriteFile(napiCPath, napiCode, 'utf8');
      execFileSync(
        'gcc',
        [...commonFlags, '-shared', '-fPIC', `-I${nodeInc}`, napiCPath, '-o', tmpNapiPath, ...sslFlags, ...mathFlags],
        { encoding: 'utf8', timeout: 60000 }
      );
    }

    if (options.wasm !== false && fs.existsSync('/usr/bin/wat2wasm')) {
      try {
        const eligible = selectWasmEligibleFunctions(ast);
        const watCode = generateWat(ast);
        if (watCode) {
          const watPath = path.join(outDir, `${moduleName}.wat`);
          const outWasm = path.join(outDir, `${moduleName}.ppl.wasm`);
          const candidateTmpWasm = `${outWasm}.tmp.${process.pid}`;
          atomicWriteFile(watPath, watCode, 'utf8');
          execFileSync('/usr/bin/wat2wasm', [watPath, '-o', candidateTmpWasm], { encoding: 'utf8', timeout: 10000 });
          tmpWasmPath = candidateTmpWasm;
          wasmPath = outWasm;
          wasmFunctions = eligible.filter((f) => f.isExport || f.name === 'main').map((f) => f.name);
        }
      } catch (e) {
        safeUnlink(tmpWasmPath);
        tmpWasmPath = null;
        wasmPath = null;
        wasmFunctions = [];
      }
    }

    try {
      const x64Out = path.join(outDir, `${moduleName}.pplx64`);
      const candidateTmpX64 = `${x64Out}.tmp.${process.pid}`;
      const x64Res = generateNativeX64Elf(ast, { outPath: candidateTmpX64 });
      if (x64Res && x64Res.ok) {
        tmpX64Out = candidateTmpX64;
        x64DirectPath = x64Out;
        x64DirectBytes = x64Res.bytes;
      } else {
        safeUnlink(candidateTmpX64);
      }
    } catch (e) {
      safeUnlink(tmpX64Out);
      tmpX64Out = null;
      x64DirectPath = null;
    }

    // Promoção atômica em lote só ocorre após compilação completa sem falhas
    atomicPromoteTemp(tmpBinPath, binPath, 0o755);
    if (tmpNapiPath && napiPath) atomicPromoteTemp(tmpNapiPath, napiPath, 0o755);
    if (tmpWasmPath && wasmPath) atomicPromoteTemp(tmpWasmPath, wasmPath);
    if (tmpX64Out && x64DirectPath) atomicPromoteTemp(tmpX64Out, x64DirectPath, 0o755);
  } finally {
    safeUnlink(tmpBinPath);
    safeUnlink(tmpNapiPath);
    safeUnlink(tmpWasmPath);
    safeUnlink(tmpX64Out);
  }

  const exportedFunctions = (ast.functions || [])
    .filter((f) => f.isExport || f.name === 'main')
    .map((f) => ({
      name: f.name,
      params: f.params,
      returnType: f.returnType,
      policy: f.policy
    }));

  const meta = {
    name: moduleName,
    compilerVersion: COMPILER_ABI_VERSION,
    sourcePath: filePath,
    sourceHash,
    headersHash,
    binPath,
    napiPath,
    x64DirectPath,
    x64DirectBytes,
    wasmPath,
    wasmFunctions,
    cPath,
    policy: verification.policy,
    optimizerStats,
    exportedFunctions,
    compiledAt: new Date().toISOString(),
    compileMs: Date.now() - startMs,
    cached: false
  };
  atomicWriteFile(metaPath, JSON.stringify(meta, null, 2), 'utf8');

  return meta;
}

function whichBinary(name) {
  try {
    const out = execFileSync('which', [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).trim();
    return out || null;
  } catch (e) {
    return null;
  }
}

function findAndroidNdkClang() {
  const ndkRoot = process.env.ANDROID_NDK_HOME || process.env.ANDROID_NDK_ROOT || '';
  if (!ndkRoot) return null;
  const binDir = path.join(ndkRoot, 'toolchains', 'llvm', 'prebuilt', 'linux-x86_64', 'bin');
  const candidates = ['aarch64-linux-android24-clang', 'aarch64-linux-android26-clang', 'aarch64-linux-android21-clang'];
  for (const c of candidates) {
    const full = path.join(binDir, c);
    if (fs.existsSync(full)) return full;
  }
  return null;
}

function detectToolchains() {
  const gccPath = whichBinary('gcc');
  const watPath = whichBinary('wat2wasm') || (fs.existsSync('/usr/bin/wat2wasm') ? '/usr/bin/wat2wasm' : null);
  const mingwPath = whichBinary('x86_64-w64-mingw32-gcc');
  const arm64Path = whichBinary('aarch64-linux-gnu-gcc');
  const androidClang = findAndroidNdkClang();

  return {
    'linux-x64-direct': {
      available: true,
      compiler: 'PPL Native x86-64 ELF64 (Zero C11 / Zero GCC)',
      os: 'Linux x86_64 (Binário Direto Puro)',
      outputs: ['.pplx64'],
      hint: 'Embutido nativamente no PPL'
    },
    'linux-x64': {
      available: Boolean(gccPath),
      compiler: gccPath,
      os: 'Linux x86_64',
      outputs: ['.pplbin', '.ppl.node'],
      hint: 'sudo apt install gcc'
    },
    'wasm': {
      available: Boolean(watPath),
      compiler: watPath,
      os: 'Universal (Windows, macOS, Linux, Android, iOS)',
      outputs: ['.ppl.wasm'],
      hint: 'sudo apt install wabt'
    },
    'windows-x64': {
      available: Boolean(mingwPath),
      compiler: mingwPath,
      os: 'Windows 64-bit',
      outputs: ['.exe', '.dll'],
      hint: 'sudo apt install mingw-w64'
    },
    'linux-arm64': {
      available: Boolean(arm64Path),
      compiler: arm64Path,
      os: 'Linux ARM64 (Raspberry Pi / TV Box / Server ARM)',
      outputs: ['.arm64.pplbin', '.arm64.so'],
      hint: 'sudo apt install gcc-aarch64-linux-gnu'
    },
    'android-arm64': {
      available: Boolean(androidClang),
      compiler: androidClang,
      os: 'Android ARM64 (Celular / Tablet / TV)',
      outputs: ['.so'],
      hint: 'Instalar Android NDK e definir ANDROID_NDK_HOME'
    }
  };
}

function compileTarget(source, target, options = {}) {
  const t = String(target || 'linux-x64').trim().toLowerCase();
  const filePath = options.filePath || '<memory>';
  const outDir = options.outDir || path.join(__dirname, 'dist', t);
  const moduleName = options.name || path.basename(filePath, '.ppl') || 'module';
  const startMs = Date.now();
  const toolchains = detectToolchains();

  if (t === 'all') {
    const results = {};
    for (const [k, info] of Object.entries(toolchains)) {
      if (!info.available) continue;
      results[k] = compileTarget(source, k, Object.assign({}, options, { outDir: path.join(outDir, k), allowSkipDirect: true }));
    }
    return { ok: true, target: 'all', results, compileMs: Date.now() - startMs };
  }

  if (!toolchains[t]) {
    throw new Error(`[Papaléguas Compiler] Alvo desconhecido: '${t}'. Alvos suportados: ${Object.keys(toolchains).join(', ')}`);
  }
  if (!toolchains[t].available) {
    return { ok: false, skipped: true, target: t, reason: `Toolchain indisponível (${toolchains[t].hint})` };
  }

  if (t === 'linux-x64-direct') {
    try {
      const res = compileSource(source, Object.assign({}, options, { outDir, name: moduleName, backend: 'x64-direct' }));
      return {
        ok: true,
        target: t,
        artifact: res.x64Path,
        bytes: res.bytes,
        codeBytes: res.codeBytes,
        zeroC11: true,
        zeroGcc: true,
        functions: res.functions,
        compileMs: res.compileMs
      };
    } catch (err) {
      if (options.allowSkipDirect && /Não elegível para ELF direto:/i.test(String(err && err.message || ''))) {
        return {
          ok: true,
          skipped: true,
          target: t,
          reason: err.message,
          compileMs: Date.now() - startMs
        };
      }
      throw err;
    }
  }

  if (t === 'linux-x64') {
    const meta = compileSource(source, Object.assign({}, options, { outDir, name: moduleName, wasm: false }));
    const bytes = fs.existsSync(meta.binPath) ? fs.statSync(meta.binPath).size : 0;
    return {
      ok: true,
      target: t,
      artifact: meta.binPath,
      extraArtifact: meta.napiPath || null,
      bytes,
      compileMs: meta.compileMs,
      cached: Boolean(meta.cached)
    };
  }

  const { ast: rawAst, verification } = checkSource(source, filePath);
  const { ast } = options.optimize === false ? { ast: rawAst } : optimizeAst(rawAst);
  fs.mkdirSync(outDir, { recursive: true });

  if (t === 'wasm') {
    const eligible = selectWasmEligibleFunctions(ast);
    const watCode = generateWat(ast);
    if (!watCode) {
      return { ok: true, skipped: true, target: t, reason: 'Módulo usa apenas APIs de string/sistema (compilado em C11 nativo)' };
    }
    const watPath = path.join(outDir, `${moduleName}.wat`);
    const wasmPath = path.join(outDir, `${moduleName}.ppl.wasm`);
    const tmpWasmPath = `${wasmPath}.tmp.${process.pid}`;
    atomicWriteFile(watPath, watCode, 'utf8');
    try {
      execFileSync(toolchains.wasm.compiler, [watPath, '-o', tmpWasmPath], { encoding: 'utf8', timeout: 10000 });
      atomicPromoteTemp(tmpWasmPath, wasmPath);
    } finally {
      safeUnlink(tmpWasmPath);
    }
    return {
      ok: true,
      target: t,
      artifact: wasmPath,
      wasmFunctions: eligible.filter((f) => f.isExport || f.name === 'main').map((f) => f.name),
      bytes: fs.statSync(wasmPath).size,
      compileMs: Date.now() - startMs,
      cached: false
    };
  }

  // Cross-compilation C11 (windows-x64, linux-arm64, android-arm64)
  const cCode = generateC(ast, verification, { mode: 'cli' });
  const cPath = path.join(outDir, `${moduleName}.c`);
  fs.writeFileSync(cPath, cCode, 'utf8');
  const cc = toolchains[t].compiler;
  const baseFlags = ['-std=c11', '-O3', `-I${__dirname}`, '-Wall', '-Wextra', '-Wno-unused-parameter', '-Wno-unused-function'];
  const crossMathFlags = (cCode.includes('#include <math.h>') || cCode.includes('ppl-ai-engine.h')) ? ['-lm'] : [];

  if (t === 'windows-x64') {
    const exePath = path.join(outDir, `${moduleName}.exe`);
    execFileSync(cc, [...baseFlags, cPath, '-o', exePath, ...crossMathFlags], { encoding: 'utf8', timeout: 20000 });
    return { ok: true, target: t, artifact: exePath, bytes: fs.statSync(exePath).size, compileMs: Date.now() - startMs, cached: false };
  }
  if (t === 'linux-arm64') {
    const binPath = path.join(outDir, `${moduleName}.arm64.pplbin`);
    execFileSync(cc, [...baseFlags, '-pthread', cPath, '-o', binPath, ...crossMathFlags], { encoding: 'utf8', timeout: 20000 });
    return { ok: true, target: t, artifact: binPath, bytes: fs.statSync(binPath).size, compileMs: Date.now() - startMs, cached: false };
  }
  if (t === 'android-arm64') {
    const soPath = path.join(outDir, `lib${moduleName}.so`);
    execFileSync(cc, [...baseFlags, '-shared', '-fPIC', cPath, '-o', soPath, ...crossMathFlags], { encoding: 'utf8', timeout: 20000 });
    return { ok: true, target: t, artifact: soPath, bytes: fs.statSync(soPath).size, compileMs: Date.now() - startMs, cached: false };
  }
  return { ok: false, target: t, reason: 'target_unhandled' };
}

function compileFile(pplFilePath, options = {}) {
  const absPath = path.resolve(pplFilePath);
  const source = fs.readFileSync(absPath, 'utf8');
  return compileSource(source, Object.assign({}, options, {
    filePath: absPath,
    name: options.name || path.basename(absPath, '.ppl')
  }));
}

function runPplTests(pplFilePath, options = {}) {
  const compiled = compileFile(pplFilePath, options);
  if (!compiled || !compiled.binPath || !fs.existsSync(compiled.binPath)) {
    throw new Error(`[Papaléguas Test] Binário não encontrado para ${pplFilePath}`);
  }
  let stdout = '';
  let exitCode = 0;
  try {
    stdout = execFileSync(compiled.binPath, ['--test'], { encoding: 'utf8', timeout: 15000 });
  } catch (err) {
    exitCode = err && typeof err.status === 'number' ? err.status : 1;
    stdout = String((err && err.stdout) || '').trim();
  }
  try {
    const parsed = JSON.parse(stdout.trim());
    return Object.assign({ exitCode, compileMs: compiled.compileMs, binPath: compiled.binPath }, parsed);
  } catch (e) {
    return { ok: false, exitCode, error: 'invalid_test_output', raw: stdout.slice(0, 400) };
  }
}

module.exports = {
  checkSource,
  compileSource,
  compileFile,
  compileTarget,
  detectToolchains,
  resolvePplImports,
  runPplTests,
  getReferencedEngineHeaders,
  computeModuleHeadersFingerprint,
  findNodeIncludeDir,
  COMPILER_ABI_VERSION
};
