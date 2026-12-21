'use strict';

/**
 * Papaléguas PPL Language Teacher (Camada 1)
 *
 * Extrai a especificação oficial da linguagem PPL (README-PPL.md, verifier.js e os
 * 24 módulos reais em papaleguas-lang/modules/*.ppl) e ensina ambas as IAs:
 *   1) Gera `niara/datasets/ppl_lang_sft.jsonl` (ChatML SFT pronto para QLoRA 3B).
 *   2) Sincroniza o currículo limpo no `.pplmem` da Papaléguas IA (:8080) e da Niara (:3000).
 */

const fs = require('fs');
const path = require('path');
const http = require('http');

const ROOT = path.join(__dirname, '..', '..');
const MODULES_DIR = path.join(ROOT, 'papaleguas-lang', 'modules');
const VERIFIER_FILE = path.join(ROOT, 'papaleguas-lang', 'verifier.js');
const OUT_SFT_FILE = path.join(ROOT, 'niara', 'datasets', 'ppl_lang_sft.jsonl');
const NIARA_STANDALONE_SFT = '/home/nain/Área de trabalho/niara/datasets/ppl_lang_sft.jsonl';

const SYS_PROMPT = 'Você é a Papaléguas PPL-AI, especialista na linguagem própria PPL (Papaléguas Programming Language, compilada para C11/AVX2 e N-API). Escreva sempre código PPL válido, tipado e seguro com @policy(...).';

function extractBuiltinsSummary() {
  const src = fs.readFileSync(VERIFIER_FILE, 'utf8');
  const matches = [...src.matchAll(/'([a-z0-9_.]+)':\s*\{\s*params:\s*\[([^\]]*)\],\s*returnType:\s*'([^']+)'/g)];
  const groups = {};
  for (const m of matches) {
    const name = m[1];
    const params = m[2].replace(/'/g, '').trim();
    const ret = m[3];
    const prefix = name.includes('.') ? name.split('.')[0] : 'core';
    if (!groups[prefix]) groups[prefix] = [];
    groups[prefix].push(`${name}(${params}) -> ${ret}`);
  }
  return groups;
}

function extractExportedFunctions(filePath) {
  const src = fs.readFileSync(filePath, 'utf8');
  const lines = src.split('\n');
  const policyLine = lines.find((l) => l.trim().startsWith('@policy(')) || '@policy(max_loops=100, no_network=true, zero_traces=true)';
  const funcs = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^export\s+fn\s+([a-zA-Z0-9_]+)\s*\(([^)]*)\)\s*->\s*([a-zA-Z0-9_]+)\s*\{/);
    if (!m) continue;
    let depth = 0;
    const body = [];
    for (let j = i; j < Math.min(lines.length, i + 45); j++) {
      body.push(lines[j]);
      for (const ch of lines[j]) {
        if (ch === '{') depth++;
        else if (ch === '}') depth--;
      }
      if (depth <= 0 && j > i) {
        i = j;
        break;
      }
    }
    const code = body.join('\n').trim();
    if (code.length >= 35 && code.length <= 1400) {
      funcs.push({
        module: path.basename(filePath, '.ppl'),
        name: m[1],
        params: m[2].trim(),
        returnType: m[3].trim(),
        policy: policyLine.trim(),
        code
      });
    }
  }
  return funcs;
}

function buildCoreCurriculum() {
  const groups = extractBuiltinsSummary();
  const pairs = [
    {
      topic: 'linguagem PPL sintaxe e tipos',
      q: 'Quais são os tipos básicos, operadores e regras da linguagem PPL (Papaléguas Programming Language)?',
      a: 'A linguagem **PPL** é estaticamente tipada, segura e compilada para **C11/AVX2 + N-API** (`papaleguas-lang/compiler.js`):\n' +
        '• **Tipos primitivos:** `u64` (inteiro sem sinal), `i64` (inteiro com sinal), `f64` (ponto flutuante), `bool` (`true`/`false`), `str` (string UTF-8), `void` e `struct Nome { campo: tipo }`.\n' +
        '• **Declarações:** `const NOME: u64 = 10;`, `let x: u64 = 0;`, `export fn nome(a: u64) -> u64 { ... }`.\n' +
        '• **Operadores lógicos:** use palavras **`and`**, **`or`**, **`not`** (não use `&&`, `||`, `!`).\n' +
        '• **Política de segurança obrigatória no topo:** `@policy(max_loops=100, no_network=true, zero_traces=true)` (ou `allow_fs=true` / `allow_network=true` quando necessário).\n' +
        '• **Chamadas proibidas pelo verifier:** `eval`, `exec`, `system`, `malloc`, `free`, `memcpy`, `raw_ptr`, `unsafe_cast`.'
    },
    {
      topic: 'linguagem PPL exemplo completo',
      q: 'Mostre um exemplo mínimo válido de módulo na linguagem PPL com @policy, struct e export fn.',
      a: 'Exemplo completo e compilável em PPL:\n\n```ppl\n@policy(max_loops=100, no_network=true, zero_traces=true)\n\nconst MAX_LIMIT: u64 = 100;\n\nstruct ScoreResult {\n  value: u64,\n  valid: bool\n}\n\nexport fn clamp_score(raw: u64) -> u64 {\n  if raw > MAX_LIMIT {\n    return MAX_LIMIT;\n  }\n  return raw;\n}\n\nexport fn is_high_quality(text: str, min_len: u64) -> bool {\n  let clean: str = str.trim(text);\n  if str.len(clean) < min_len or str.is_empty(clean) {\n    return false;\n  }\n  return true;\n}\n```'
    },
    {
      topic: 'linguagem PPL manipulacao de strings',
      q: 'Quais funções nativas de string (str.*) existem na linguagem PPL?',
      a: `As funções nativas \`str.*\` da linguagem PPL (verificadas em \`papaleguas-lang/verifier.js\`) incluem:\n• ${(groups.str || []).slice(0, 22).join('\n• ')}`
    },
    {
      topic: 'linguagem PPL funcoes de matematica e hardware',
      q: 'Quais funções nativas de matemática (math.*) e hardware (hw.*) existem na linguagem PPL?',
      a: `Funções nativas de matemática e hardware na linguagem PPL:\n• **Core:** ${(groups.core || []).join(', ')}\n• **Math:** ${(groups.math || []).join(', ')}\n• **Hardware:** ${(groups.hw || []).join(', ')}`
    },
    {
      topic: 'linguagem PPL motor de IA e memoria pplmem',
      q: 'Quais funções nativas ai.* existem na linguagem PPL para controlar o modelo neural e a memória .pplmem?',
      a: `O namespace nativo \`ai.*\` da linguagem PPL expõe o motor Transformer C11/AVX2 e a memória semântica \`.pplmem\`:\n• ${(groups.ai || []).join('\n• ')}`
    },
    {
      topic: 'linguagem PPL pipeline de compilacao',
      q: 'Como um arquivo .ppl é verificado e compilado para código nativo no Papaléguas?',
      a: 'O pipeline em `papaleguas-lang/compiler.js` executa 4 fases: 1) `lexer.js` + `parser.js` gera a AST; 2) `verifier.js` valida tipos, `@policy(...)`, proíbe chamadas inseguras e impede loops infinitos; 3) `optimizer.js` + `codegen-c.js` gera C11 seguro; 4) `gcc -O3 -march=native -mavx2 -mfma` compila para addon nativo `.ppl.node` (N-API) ou binário standalone `.pplbin`. Para validar sem compilar, usa-se `checkSource(source)`.'
    }
  ];

  // Extrai exemplos reais compilados dos módulos .ppl do projeto
  if (fs.existsSync(MODULES_DIR)) {
    const files = fs.readdirSync(MODULES_DIR).filter((f) => f.endsWith('.ppl')).sort();
    for (const file of files) {
      const fullPath = path.join(MODULES_DIR, file);
      let funcs = [];
      try { funcs = extractExportedFunctions(fullPath); } catch (e) {}
      for (const fn of funcs.slice(0, 3)) {
        pairs.push({
          topic: `linguagem PPL módulo ${fn.module} função ${fn.name}`,
          q: `Escreva a função \`${fn.name}(${fn.params}) -> ${fn.returnType}\` na linguagem PPL do módulo \`${fn.module}.ppl\`.`,
          a: `Implementação real em PPL (\`${fn.module}.ppl\`):\n\n\`\`\`ppl\n${fn.policy}\n\n${fn.code}\n\`\`\``
        });
      }
    }
  }
  return pairs;
}

function postPeerFacts(port, facts) {
  return new Promise((resolve) => {
    const payload = Buffer.from(JSON.stringify({
      from: 'PPL-Curriculum-Teacher',
      topic: 'linguagem PPL programação compilador C11',
      message: 'Compartilhando currículo oficial da linguagem PPL (sintaxe, tipos, builtins e módulos reais) para evolução autônoma.',
      facts
    }), 'utf8');
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: '/api/peer/message',
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': payload.length },
      timeout: 8000
    }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        try { resolve({ port, ok: res.statusCode === 200, json: JSON.parse(raw) }); }
        catch (e) { resolve({ port, ok: false, status: res.statusCode }); }
      });
    });
    req.on('error', (err) => resolve({ port, ok: false, error: err.message }));
    req.on('timeout', () => { req.destroy(); resolve({ port, ok: false, error: 'timeout' }); });
    req.write(payload);
    req.end();
  });
}

async function main() {
  const pairs = buildCoreCurriculum();
  const sftLines = pairs.map((p) => JSON.stringify({
    messages: [
      { role: 'system', content: SYS_PROMPT },
      { role: 'user', content: p.q },
      { role: 'assistant', content: p.a }
    ],
    category: 'ppl_lang'
  }));

  fs.mkdirSync(path.dirname(OUT_SFT_FILE), { recursive: true });
  fs.writeFileSync(OUT_SFT_FILE, sftLines.join('\n') + '\n', 'utf8');

  let copiedToNiara = false;
  try {
    if (fs.existsSync(path.dirname(NIARA_STANDALONE_SFT))) {
      fs.writeFileSync(NIARA_STANDALONE_SFT, sftLines.join('\n') + '\n', 'utf8');
      copiedToNiara = true;
    }
  } catch (e) {}

  // Prepara fatos compactos e estruturados da linguagem PPL para injetar ao vivo no .pplmem de ambas as IAs
  const peerFacts = pairs.slice(0, 24).map((p) => ({
    topic: p.topic.slice(0, 75),
    text: `${p.q} — ${p.a}`.replace(/\s+/g, ' ').slice(0, 620),
    kind: 'distilled'
  }));

  const [res8080, res3000] = await Promise.all([
    postPeerFacts(8080, peerFacts),
    postPeerFacts(3000, peerFacts)
  ]);

  console.log(JSON.stringify({
    ok: true,
    curriculumPairs: pairs.length,
    sftFile: OUT_SFT_FILE,
    copiedToNiara,
    taughtPapaleguas8080: { ok: res8080.ok, absorbed: res8080.json && res8080.json.absorbed },
    taughtNiara3000: { ok: res3000.ok, absorbed: res3000.json && res3000.json.absorbed }
  }, null, 2));
}

if (require.main === module) {
  main().catch((e) => { console.error(e); process.exit(1); });
}

module.exports = { buildCoreCurriculum };
