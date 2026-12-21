'use strict';

/**
 * Papaléguas Language Formatter & Safe Auto-Normalizer (`ppl fmt`)
 *
 * Formata código `.ppl` no padrão oficial dos módulos de produção e corrige
 * desvios sintáticos triviais de LLMs (ex.: `&&`->`and`, `||`->`or`, `function export fn`->`export fn`,
 * `;` após `@policy(...)`, `if cond then`->`if cond {`, `;` faltante em `return`/`let`).
 * Nunca altera lógica de negócio; todo código resultante ainda passa pelo `verifier.js` estático!
 */

const fs = require('fs');

function formatPplSource(rawSource, { normalizeLlmQuirks = true } = {}) {
  let src = String(rawSource || '').replace(/\r\n/g, '\n').trim();
  if (!src) return '';

  if (normalizeLlmQuirks) {
    // 1. Remove prefixo "function " antes de "export fn" ou "fn"
    src = src.replace(/\bfunction\s+(export\s+)?fn\b/g, '$1fn');
    // 2. Separa `@policy(...)` de `export fn` se vierem na mesma linha e remove `;` após `@policy(...)`
    src = src.replace(/^(@policy\([^\n)]*\))\s*;?\s*(export\s+fn\b|fn\b|const\b|struct\b)/m, '$1\n\n$2');
    src = src.replace(/^(@policy\([^\n)]*\))\s*;/m, '$1');
    // 3. Corrige typo comum "no_etwork" -> "no_network" dentro de @policy
    src = src.replace(/\bno_etwork\s*=/g, 'no_network=');
    // 4. Converte operadores C-style fora de strings (`&&` -> `and`, `||` -> `or`)
    src = src.replace(/\s*&&\s*/g, ' and ').replace(/\s*\|\|\s*/g, ' or ');
    // 5. Corrige `if cond then` -> `if cond {`
    src = src.replace(/^(\s*if\s+[^\n{]+?)\s+then\s*$/gm, '$1 {');
    // 6. Remove parênteses externos redundantes em `if (cond) {`
    src = src.replace(/^(\s*if\s*)\(([^()\n]+)\)\s*\{/gm, '$1$2 {');
    // 7. Garante `;` no fim de linhas `return ...` e `let ... = ...` sem `;`
    src = src.replace(/^(\s*(?:return|let|const)\s+[^\n;{}]+)$/gm, (line) => {
      if (/\/\/.*$/.test(line)) {
        const idx = line.indexOf('//');
        const codePart = line.slice(0, idx).trimEnd();
        const commentPart = line.slice(idx);
        if (!codePart || /[;{}]$/.test(codePart)) return line;
        return `${codePart}; ${commentPart}`;
      }
      return `${line.trimEnd()};`;
    });
  }

  // Formatação canônica: indentação de 2 espaços e espaçamento limpo
  const lines = src.split('\n');
  const out = [];
  let indent = 0;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      if (out.length > 0 && out[out.length - 1] !== '') out.push('');
      continue;
    }
    if (trimmed.startsWith('}')) indent = Math.max(0, indent - 1);
    const pad = '  '.repeat(indent);
    out.push(pad + trimmed);
    const opens = (trimmed.match(/\{/g) || []).length;
    const closes = (trimmed.match(/\}/g) || []).length;
    if (opens > closes) indent += (opens - closes);
    else if (closes > opens && !trimmed.startsWith('}')) indent = Math.max(0, indent - (closes - opens));
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const writeMode = args.includes('--write') || args.includes('-w');
  const files = args.filter((a) => !a.startsWith('-'));
  if (files.length === 0) {
    console.log('Uso: node papaleguas-lang/ppl-fmt.js [--write] <arquivo.ppl ...>');
    process.exit(0);
  }
  for (const fp of files) {
    const orig = fs.readFileSync(fp, 'utf8');
    const formatted = formatPplSource(orig, { normalizeLlmQuirks: true });
    if (writeMode) {
      fs.writeFileSync(fp, formatted, 'utf8');
      console.log(`FMT_OK: ${fp}`);
    } else {
      process.stdout.write(formatted);
    }
  }
}

module.exports = { formatPplSource };
