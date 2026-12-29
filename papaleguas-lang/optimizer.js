'use strict';

/**
 * Otimizador de AST da Linguagem Papaléguas (.ppl)
 * Executa passes seguros sobre a AST verificada antes do codegen C11 / WebAssembly:
 *  - Constant Folding (aritmética, lógica, comparações, bitwise)
 *  - Algebraic Simplification (x + 0, x * 1, x * 0, true and x, false or x)
 *  - Dead-Branch Pruning (if true / if false)
 *  - Dead-Code Elimination (statements após return / break / continue)
 */

function isIntLit(n) { return Boolean(n && n.type === 'IntLiteral'); }
function isFloatLit(n) { return Boolean(n && n.type === 'FloatLiteral'); }
function isBoolLit(n) { return Boolean(n && n.type === 'BoolLiteral'); }
function isScalarLit(n) { return isIntLit(n) || isFloatLit(n) || isBoolLit(n); }
function isPureSimple(n) { return isScalarLit(n) || Boolean(n && n.type === 'IdentExpr'); }

function collectLocalNames(fn) {
  const names = new Set();
  for (const p of (fn && fn.params) || []) {
    if (p && p.name) names.add(p.name);
  }
  function walkBlock(block) {
    if (!block || !Array.isArray(block.stmts)) return;
    for (const s of block.stmts) {
      if (!s) continue;
      if (s.type === 'LetStmt' && s.name) names.add(s.name);
      else if (s.type === 'ForStmt') {
        if (s.iter) names.add(s.iter);
        walkBlock(s.body);
      } else if (s.type === 'WhileStmt') {
        walkBlock(s.body);
      } else if (s.type === 'IfStmt') {
        walkBlock(s.consequent);
        if (s.alternate) {
          if (s.alternate.type === 'Block') walkBlock(s.alternate);
          else walkBlock({ stmts: [s.alternate] });
        }
      } else if (s.type === 'MatchStmt') {
        for (const a of s.arms || []) walkBlock(a && a.body);
      } else if (s.type === 'Block') {
        walkBlock(s);
      }
    }
  }
  walkBlock(fn && fn.body);
  return names;
}
function intVal(n) {
  if (!isIntLit(n)) return NaN;
  const v = typeof n.value === 'number' ? n.value : Number(n.value);
  return Number.isSafeInteger(v) ? v : NaN;
}
function floatVal(n) {
  if (!isFloatLit(n)) return NaN;
  const v = typeof n.value === 'number' ? n.value : Number(n.value);
  return Number.isFinite(v) ? v : NaN;
}

function optimizeAst(ast) {
  const stats = {
    foldedConstants: 0,
    algebraicSimplifications: 0,
    eliminatedDeadBranches: 0,
    eliminatedDeadStmts: 0
  };

  if (!ast || ast.type !== 'Program') return { ast, stats };

  // Constantes escalares dobradas sequencialmente (suporta const encadeada e propagação segura)
  const constScalars = new Map();

  function optExpr(node, shadowed = new Set()) {
    if (!node || typeof node !== 'object') return node;

    switch (node.type) {
      case 'IdentExpr': {
        if (!shadowed.has(node.name) && constScalars.has(node.name)) {
          stats.foldedConstants++;
          return Object.assign({}, constScalars.get(node.name), { line: node.line, col: node.col });
        }
        return node;
      }

      case 'UnaryExpr': {
        const operand = optExpr(node.operand, shadowed);
        if ((node.op === 'not' || node.op === '!') && isBoolLit(operand)) {
          stats.foldedConstants++;
          return { type: 'BoolLiteral', value: !operand.value, inferredType: 'bool', line: node.line, col: node.col };
        }
        if ((node.op === 'not' || node.op === '!') && operand && operand.type === 'UnaryExpr' && (operand.op === 'not' || operand.op === '!')) {
          stats.algebraicSimplifications++;
          return operand.operand;
        }
        if (node.op === '-' && isIntLit(operand)) {
          const v = intVal(operand);
          if (Number.isSafeInteger(v)) {
            stats.foldedConstants++;
            const foldedType = node.inferredType || (v > 0 ? 'i64' : (operand.inferredType || 'u64'));
            return { type: 'IntLiteral', value: String(-v), inferredType: foldedType, line: node.line, col: node.col };
          }
        }
        if (node.op === '-' && isFloatLit(operand)) {
          const v = floatVal(operand);
          if (Number.isFinite(v)) {
            stats.foldedConstants++;
            return { type: 'FloatLiteral', value: String(-v), inferredType: 'f64', line: node.line, col: node.col };
          }
        }
        return Object.assign({}, node, { operand });
      }

      case 'BinaryExpr': {
        const left = optExpr(node.left, shadowed);
        const right = optExpr(node.right, shadowed);
        const op = node.op;

        // Constant folding: Int op Int (mantém seguro dentro de inteiros JS exatos)
        if (isIntLit(left) && isIntLit(right)) {
          const a = intVal(left);
          const b = intVal(right);
          if (Number.isSafeInteger(a) && Number.isSafeInteger(b)) {
            const intOutType = node.inferredType || ((left.inferredType === 'i64' || right.inferredType === 'i64' || a < 0 || b < 0) ? 'i64' : 'u64');
            if (op === '+' && Number.isSafeInteger(a + b)) { stats.foldedConstants++; return { type: 'IntLiteral', value: String(a + b), inferredType: intOutType, line: node.line, col: node.col }; }
            if (op === '-' && Number.isSafeInteger(a - b)) { stats.foldedConstants++; return { type: 'IntLiteral', value: String(a - b), inferredType: intOutType, line: node.line, col: node.col }; }
            if (op === '*' && Number.isSafeInteger(a * b)) { stats.foldedConstants++; return { type: 'IntLiteral', value: String(a * b), inferredType: intOutType, line: node.line, col: node.col }; }
            if (op === '/' && b !== 0 && !(a === Number.MIN_SAFE_INTEGER && b === -1)) { stats.foldedConstants++; return { type: 'IntLiteral', value: String(Math.trunc(a / b)), inferredType: intOutType, line: node.line, col: node.col }; }
            if (op === '%' && b !== 0 && !(a === Number.MIN_SAFE_INTEGER && b === -1)) { stats.foldedConstants++; return { type: 'IntLiteral', value: String(a % b), inferredType: intOutType, line: node.line, col: node.col }; }
            if (op === '==') { stats.foldedConstants++; return { type: 'BoolLiteral', value: a === b, inferredType: 'bool', line: node.line, col: node.col }; }
            if (op === '!=') { stats.foldedConstants++; return { type: 'BoolLiteral', value: a !== b, inferredType: 'bool', line: node.line, col: node.col }; }
            if (op === '<') { stats.foldedConstants++; return { type: 'BoolLiteral', value: a < b, inferredType: 'bool', line: node.line, col: node.col }; }
            if (op === '<=') { stats.foldedConstants++; return { type: 'BoolLiteral', value: a <= b, inferredType: 'bool', line: node.line, col: node.col }; }
            if (op === '>') { stats.foldedConstants++; return { type: 'BoolLiteral', value: a > b, inferredType: 'bool', line: node.line, col: node.col }; }
            if (op === '>=') { stats.foldedConstants++; return { type: 'BoolLiteral', value: a >= b, inferredType: 'bool', line: node.line, col: node.col }; }
          }
        }

        // Constant folding: Float op Float
        if (isFloatLit(left) && isFloatLit(right)) {
          const a = floatVal(left);
          const b = floatVal(right);
          if (Number.isFinite(a) && Number.isFinite(b)) {
            if (op === '+') { stats.foldedConstants++; return { type: 'FloatLiteral', value: String(a + b), line: node.line, col: node.col }; }
            if (op === '-') { stats.foldedConstants++; return { type: 'FloatLiteral', value: String(a - b), line: node.line, col: node.col }; }
            if (op === '*') { stats.foldedConstants++; return { type: 'FloatLiteral', value: String(a * b), line: node.line, col: node.col }; }
            if (op === '/' && b !== 0) { stats.foldedConstants++; return { type: 'FloatLiteral', value: String(a / b), line: node.line, col: node.col }; }
          }
        }

        // Constant folding: Bool op Bool
        if (isBoolLit(left) && isBoolLit(right)) {
          if (op === 'and') { stats.foldedConstants++; return { type: 'BoolLiteral', value: left.value && right.value, line: node.line, col: node.col }; }
          if (op === 'or') { stats.foldedConstants++; return { type: 'BoolLiteral', value: left.value || right.value, line: node.line, col: node.col }; }
          if (op === '==') { stats.foldedConstants++; return { type: 'BoolLiteral', value: left.value === right.value, line: node.line, col: node.col }; }
          if (op === '!=') { stats.foldedConstants++; return { type: 'BoolLiteral', value: left.value !== right.value, line: node.line, col: node.col }; }
        }

        // Algebraic simplifications (identidades e curto-circuito seguros)
        if (op === '+' && isIntLit(right) && intVal(right) === 0) { stats.algebraicSimplifications++; return left; }
        if (op === '+' && isIntLit(left) && intVal(left) === 0) { stats.algebraicSimplifications++; return right; }
        if (op === '-' && isIntLit(right) && intVal(right) === 0) { stats.algebraicSimplifications++; return left; }
        if (op === '*' && isIntLit(right) && intVal(right) === 1) { stats.algebraicSimplifications++; return left; }
        if (op === '*' && isIntLit(left) && intVal(left) === 1) { stats.algebraicSimplifications++; return right; }
        if (op === '*' && isIntLit(right) && intVal(right) === 0 && isPureSimple(left)) { stats.algebraicSimplifications++; return { type: 'IntLiteral', value: '0', line: node.line, col: node.col }; }
        if (op === '*' && isIntLit(left) && intVal(left) === 0 && isPureSimple(right)) { stats.algebraicSimplifications++; return { type: 'IntLiteral', value: '0', line: node.line, col: node.col }; }
        if (op === 'and' && isBoolLit(left) && left.value === true) { stats.algebraicSimplifications++; return right; }
        if (op === 'and' && isBoolLit(right) && right.value === true) { stats.algebraicSimplifications++; return left; }
        if (op === 'and' && isBoolLit(left) && left.value === false) { stats.algebraicSimplifications++; return left; }
        if (op === 'or' && isBoolLit(left) && left.value === false) { stats.algebraicSimplifications++; return right; }
        if (op === 'or' && isBoolLit(right) && right.value === false) { stats.algebraicSimplifications++; return left; }
        if (op === 'or' && isBoolLit(left) && left.value === true) { stats.algebraicSimplifications++; return left; }

        return Object.assign({}, node, { left, right });
      }

      case 'CallExpr':
        return Object.assign({}, node, { args: (node.args || []).map((a) => optExpr(a, shadowed)) });
      case 'ArrayLiteral':
        return Object.assign({}, node, { elements: (node.elements || []).map((el) => optExpr(el, shadowed)) });
      case 'StructLiteral':
        return Object.assign({}, node, {
          fields: (node.fields || []).map((f) => Object.assign({}, f, { value: optExpr(f.value, shadowed) }))
        });
      case 'IndexExpr':
        return Object.assign({}, node, { target: optExpr(node.target, shadowed), index: optExpr(node.index, shadowed) });
      case 'MemberExpr':
        return (node.target && node.target.type === 'IdentExpr')
          ? node
          : Object.assign({}, node, { target: optExpr(node.target, shadowed) });
      default:
        return node;
    }
  }

  function optBlock(block, shadowed = new Set()) {
    if (!block || !Array.isArray(block.stmts)) return block;
    const outStmts = [];
    let terminated = false;

    for (const stmt of block.stmts) {
      if (terminated) {
        stats.eliminatedDeadStmts++;
        continue;
      }

      switch (stmt.type) {
        case 'LetStmt':
          outStmts.push(Object.assign({}, stmt, { init: optExpr(stmt.init, shadowed) }));
          break;
        case 'AssignStmt':
          outStmts.push(Object.assign({}, stmt, { value: optExpr(stmt.value, shadowed) }));
          break;
        case 'IndexAssignStmt':
          outStmts.push(Object.assign({}, stmt, { index: optExpr(stmt.index, shadowed), value: optExpr(stmt.value, shadowed) }));
          break;
        case 'MemberAssignStmt':
          outStmts.push(Object.assign({}, stmt, { value: optExpr(stmt.value, shadowed) }));
          break;
        case 'ReturnStmt':
          outStmts.push(Object.assign({}, stmt, { value: stmt.value ? optExpr(stmt.value, shadowed) : null }));
          terminated = true;
          break;
        case 'BreakStmt':
        case 'ContinueStmt':
          outStmts.push(stmt);
          terminated = true;
          break;
        case 'ExprStmt':
          outStmts.push(Object.assign({}, stmt, { expr: optExpr(stmt.expr, shadowed) }));
          break;
        case 'Block': {
          const optSub = optBlock(stmt, shadowed);
          outStmts.push(optSub);
          if ((optSub.stmts || []).some((cs) => cs && (cs.type === 'ReturnStmt' || cs.type === 'BreakStmt' || cs.type === 'ContinueStmt'))) {
            terminated = true;
          }
          break;
        }
        case 'IfStmt': {
          const test = optExpr(stmt.test, shadowed);
          const cons = optBlock(stmt.consequent, shadowed);
          const alt = stmt.alternate
            ? (stmt.alternate.type === 'Block' ? optBlock(stmt.alternate, shadowed) : optBlock({ type: 'Block', stmts: [stmt.alternate], line: stmt.alternate.line, col: stmt.alternate.col }, shadowed))
            : null;
          if (isBoolLit(test)) {
            stats.eliminatedDeadBranches++;
            const chosen = test.value ? cons : alt;
            if (chosen && Array.isArray(chosen.stmts)) {
              const hasLet = chosen.stmts.some((cs) => cs && cs.type === 'LetStmt');
              if (hasLet) {
                // Preserva escopo lexical em C11 quando o ramo eliminado contém declaração `let`.
                outStmts.push({ type: 'Block', stmts: chosen.stmts, line: chosen.line || stmt.line, col: chosen.col || stmt.col });
                if (chosen.stmts.some((cs) => cs && (cs.type === 'ReturnStmt' || cs.type === 'BreakStmt' || cs.type === 'ContinueStmt'))) {
                  terminated = true;
                }
              } else {
                for (const cs of chosen.stmts) {
                  outStmts.push(cs);
                  if (cs.type === 'ReturnStmt' || cs.type === 'BreakStmt' || cs.type === 'ContinueStmt') {
                    terminated = true;
                    break;
                  }
                }
              }
            }
          } else {
            outStmts.push(Object.assign({}, stmt, { test, consequent: cons, alternate: alt }));
          }
          break;
        }
        case 'WhileStmt': {
          const test = optExpr(stmt.test, shadowed);
          if (isBoolLit(test) && test.value === false) {
            stats.eliminatedDeadBranches++;
            break;
          }
          outStmts.push(Object.assign({}, stmt, { test, body: optBlock(stmt.body, shadowed) }));
          break;
        }
        case 'ForStmt':
          outStmts.push(Object.assign({}, stmt, { start: optExpr(stmt.start, shadowed), end: optExpr(stmt.end, shadowed), body: optBlock(stmt.body, shadowed) }));
          break;
        case 'MatchStmt':
          outStmts.push(Object.assign({}, stmt, {
            subject: optExpr(stmt.subject, shadowed),
            arms: (stmt.arms || []).map((a) => Object.assign({}, a, {
              patterns: (a.patterns || []).map((p) => optExpr(p, shadowed)),
              body: optBlock(a.body, shadowed)
            }))
          }));
          break;
        default:
          outStmts.push(stmt);
      }
    }

    return Object.assign({}, block, { stmts: outStmts });
  }

  const optimizedConsts = [];
  for (const c of ast.consts || []) {
    const init = optExpr(c.init, new Set());
    if (c && isScalarLit(init)) {
      constScalars.set(c.name, c.varType ? Object.assign({}, init, { inferredType: c.varType }) : init);
    }
    optimizedConsts.push(Object.assign({}, c, { init }));
  }

  const optimizedFunctions = (ast.functions || []).map((fn) =>
    Object.assign({}, fn, { body: optBlock(fn.body, collectLocalNames(fn)) })
  );

  return {
    ast: Object.assign({}, ast, { consts: optimizedConsts, functions: optimizedFunctions }),
    stats
  };
}

module.exports = { optimizeAst };
