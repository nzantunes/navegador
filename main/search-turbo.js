'use strict';

/**
 * Papaléguas Search Turbo Engine (Quorum Race + Circuit Breaker + RRF + Zero-Click Cards + L3 PPLZ)
 * -------------------------------------------------------------------------------------------------
 * 1) Circuit Breaker adaptativo por motor (bloqueios/CAPTCHAs entram em cooldown 10 min)
 * 2) Quorum Race: retorna assim que >= 2 motores rápidos atingem >= 12 resultados (+250ms grace)
 * 3) Ranking unificado RRF + cobertura rigorosa de termos + limpeza de títulos sujos
 * 4) Cards Instantâneos Zero-Click (< 2ms, 0% CPU LLM): Calculadora, Conversor, Hora/Fusos, Sugestão
 * 5) Cache semântico + persistência L3 PPLZ (SSD / HD Externo)
 */

let externalStorage = null;
try { externalStorage = require('./external-storage'); } catch (e) {}

// =========================================================================
// 1. CIRCUIT BREAKER ADAPTATIVO POR MOTOR
// =========================================================================
const CB_FAIL_THRESHOLD = 3;
const CB_COOLDOWN_MS = 10 * 60 * 1000; // 10 min
const engineHealth = new Map();

function getEngineState(name) {
  let st = engineHealth.get(name);
  if (!st) {
    st = { failures: 0, successes: 0, openUntil: 0, avgMs: 0, lastError: '' };
    engineHealth.set(name, st);
  }
  return st;
}

function isEngineHealthy(name) {
  const st = getEngineState(name);
  if (st.openUntil > Date.now()) return false;
  return true;
}

function recordEngineSuccess(name, elapsedMs, count) {
  const st = getEngineState(name);
  if (count > 0) {
    st.failures = 0;
    st.openUntil = 0;
    st.successes += 1;
    st.avgMs = st.avgMs ? Math.round(st.avgMs * 0.7 + elapsedMs * 0.3) : Math.round(elapsedMs);
  } else {
    recordEngineFailure(name, 'empty');
  }
}

function recordEngineFailure(name, reason = 'timeout') {
  const st = getEngineState(name);
  st.failures += 1;
  st.lastError = String(reason || 'fail');
  if (st.failures >= CB_FAIL_THRESHOLD) {
    st.openUntil = Date.now() + CB_COOLDOWN_MS;
    st.failures = 0;
  }
}

function getEngineHealthSummary() {
  const out = {};
  const now = Date.now();
  for (const [k, v] of engineHealth.entries()) {
    out[k] = {
      healthy: v.openUntil <= now,
      cooldownSec: v.openUntil > now ? Math.ceil((v.openUntil - now) / 1000) : 0,
      successes: v.successes,
      failures: v.failures,
      avgMs: v.avgMs,
      lastError: v.lastError
    };
  }
  return out;
}

// =========================================================================
// 2. QUORUM RACE (ELIMINA ESPERA DE 2,2s POR MOTORES BLOQUEADOS/LENTOS)
// =========================================================================
function runSearchQuorumRace(engineTasks, options = {}) {
  const minEngines = Number(options.minEngines || 2);
  const minPrimaryEngines = Number(options.minPrimaryEngines || 1);
  const minItems = Number(options.minItems || 16);
  const graceMs = Number(options.graceMs || 350);
  const hardTimeoutMs = Number(options.hardTimeoutMs || 2100);
  const onLateBatch = typeof options.onLateBatch === 'function' ? options.onLateBatch : null;

  const activeTasks = engineTasks.filter((t) => t && (t.alwaysRun || isEngineHealthy(t.name)));
  const tasksToRun = activeTasks.length >= 2 ? activeTasks : engineTasks;
  const totalPrimaryTasks = tasksToRun.filter((t) => !t.auxiliary).length;
  const requiredPrimary = Math.min(minPrimaryEngines, totalPrimaryTasks);

  return new Promise((resolve) => {
    const collected = new Map();
    const completed = new Set();
    let respondedWithHits = 0;
    let primaryRespondedWithHits = 0;
    let primaryRemaining = totalPrimaryTasks;
    let totalItems = 0;
    let remaining = tasksToRun.length;
    let settled = false;
    let graceTimer = null;

    if (remaining === 0) return resolve(collected);

    const finish = (isHardTimeout = false) => {
      if (settled) return;
      settled = true;
      if (graceTimer) clearTimeout(graceTimer);
      clearTimeout(hardTimer);
      if (isHardTimeout) {
        for (const task of tasksToRun) {
          if (task && !task.skipHealth && !completed.has(task.name)) {
            recordEngineFailure(task.name, 'quorum_timeout');
          }
        }
      }
      resolve(collected);
    };

    const hardTimer = setTimeout(() => finish(true), hardTimeoutMs);

    const maybeScheduleGrace = () => {
      if (graceTimer) return;
      const primaryMet = primaryRespondedWithHits >= requiredPrimary || primaryRemaining <= 0;
      if (primaryMet && respondedWithHits >= minEngines && totalItems >= minItems) {
        graceTimer = setTimeout(() => finish(false), graceMs);
      }
    };

    tasksToRun.forEach((task) => {
      const t0 = Date.now();
      const isAux = Boolean(task.auxiliary);
      Promise.resolve()
        .then(() => task.fn())
        .then((items) => {
          const list = Array.isArray(items) ? items : [];
          const dt = Date.now() - t0;
          completed.add(task.name);
          if (!task.skipHealth) recordEngineSuccess(task.name, dt, list.length);
          if (settled) {
            if (list.length > 0 && onLateBatch) {
              try { onLateBatch(task.name, list); } catch (e) {}
            }
            return;
          }
          collected.set(task.name, list);
          if (list.length > 0) {
            respondedWithHits += 1;
            if (!isAux) primaryRespondedWithHits += 1;
            totalItems += list.length;
          }
          remaining -= 1;
          if (!isAux) primaryRemaining -= 1;
          if (remaining <= 0) {
            finish(false);
          } else {
            maybeScheduleGrace();
          }
        })
        .catch((err) => {
          completed.add(task.name);
          if (!task.skipHealth) recordEngineFailure(task.name, err && err.message ? err.message : 'err');
          if (settled) return;
          collected.set(task.name, []);
          remaining -= 1;
          if (!isAux) primaryRemaining -= 1;
          if (remaining <= 0) {
            finish(false);
          } else {
            maybeScheduleGrace();
          }
        });
    });
  });
}

// =========================================================================
// 3. LIMPEZA DE TÍTULOS + RANKING RRF UNIFICADO + COBERTURA RIGOROSA
// =========================================================================
function cleanSearchTitle(rawTitle, host = '') {
  let t = String(rawTitle || '').replace(/\s+/g, ' ').trim();
  if (!t) return host || 'Resultado';
  const cleanHost = String(host || '').replace(/^www\./i, '').trim();
  if (cleanHost && t.length > cleanHost.length + 8) {
    // Remove padrões sujos tipo "Receita Maneira receitamaneira.com.br Receitas Caseiras..."
    // ou breadcrumbs tipo "www.site.com.br › categoria › Título Real"
    const hostEsc = cleanHost.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const breadcrumbM = t.match(new RegExp(`^(?:https?:\\/\\/)?(?:www\\.)?${hostEsc}(?:\\s*[›>»]\\s*[^›>»]{1,40}){1,3}\\s*[›>»]\\s*(.{8,})$`, 'i'));
    if (breadcrumbM && breadcrumbM[1]) {
      t = breadcrumbM[1].trim();
    } else {
      const m = t.match(new RegExp(`^.{2,45}?\\s+(?:https?:\\/\\/)?(?:www\\.)?${hostEsc}(?:\\/\\S*)?\\s+(.{10,})$`, 'i'));
      if (m && m[1]) t = m[1].trim();
      t = t.replace(new RegExp(`\\s*(?:https?:\\/\\/)?(?:www\\.)?${hostEsc}(?:\\/[\\w\\-/.]*)?\\s*`, 'gi'), ' ').replace(/\s+/g, ' ').trim();
    }
    t = t.replace(/^[›>»|•·\-–—:]+\s*/, '').trim();
  }
  return t.slice(0, 140) || rawTitle;
}

const normSearchText = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

function computeRrfAndCoverageScore(item, tokens, rawQuery, baseScoreFn) {
  const base = typeof baseScoreFn === 'function' ? Number(baseScoreFn(item, tokens, rawQuery) || 0) : 0;
  let score = base;

  // Reciprocal Rank Fusion (RRF) acumulado de múltiplos motores
  const rrf = Number(item.rrfScore || 0);
  if (rrf > 0) score += rrf * 120;

  // Cobertura rigorosa de termos para consultas com 2+ palavras (impede resultados genéricos no topo!)
  if (Array.isArray(tokens) && tokens.length >= 2) {
    const titleN = normSearchText(item.title || '');
    const bodyN = `${titleN} ${normSearchText(item.snippet || '')} ${normSearchText(item.url || '')}`;
    let matchedAll = 0;
    let matchedTitle = 0;
    for (const tk of tokens) {
      const hasT = titleN.includes(tk);
      const hasB = hasT || bodyN.includes(tk);
      if (hasT) matchedTitle += 1;
      if (hasB) matchedAll += 1;
    }
    const cov = matchedAll / tokens.length;
    if (cov >= 0.999) {
      score += 24;
      if (matchedTitle === tokens.length) score += 16;
    } else if (tokens.length >= 3 && cov < 0.67) {
      // Ex: "receita bolo chocolate" casou só "receita" (1/3 = 0.33) -> rebaixa fortemente!
      score -= 32;
    } else if (tokens.length === 2 && cov < 0.99) {
      score -= 14;
    }
  }

  return score;
}

/**
 * Ordena resultados por RRF + cobertura em O(N) avaliações de score (Schwartzian transform),
 * evitando recalcular regexes e normalizações NFD O(N log N) vezes dentro do comparador do .sort().
 */
function sortByRrfAndCoverage(items, tokens, rawQuery, baseScoreFn) {
  if (!Array.isArray(items) || items.length <= 1) return items;
  const scored = items.map((item, idx) => ({
    item,
    idx,
    score: computeRrfAndCoverageScore(item, tokens, rawQuery, baseScoreFn)
  }));
  scored.sort((a, b) => (b.score - a.score) || (a.idx - b.idx));
  for (let i = 0; i < scored.length; i++) {
    items[i] = scored[i].item;
  }
  return items;
}

// =========================================================================
// 4. CARDS INSTANTÂNEOS ZERO-CLICK (< 2ms, 0% CPU LLM)
// =========================================================================
function tryBuildInstantAnswer(rawQuery) {
  const q = String(rawQuery || '').trim();
  if (!q || q.length > 160) return null;
  const qNorm = q.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
  const fmtBr = (n, maxDec = 4) => Number(n).toLocaleString('pt-BR', { maximumFractionDigits: maxDec });
  const toNum = (s) => parseFloat(String(s).replace(/\./g, (m, off, str) => (str.includes(',') ? '' : '.')).replace(',', '.'));

  // 4.1 Juros compostos
  const jurosM = qNorm.match(/juros\s+compostos\s+(?:de\s+)?(?:r\$\s*)?(\d+(?:[.,]\d+)?)\s+(?:a|com|taxa\s+de)\s+(\d+(?:[.,]\d+)?)\s*%\s*(?:ao\s+mes|a\.m\.|ao\s+ano|a\.a\.)?\s*(?:por|em|durante)\s+(\d+)\s*(?:meses|mes|anos?|periodos?)/i);
  if (jurosM) {
    const cap = toNum(jurosM[1]);
    const taxa = toNum(jurosM[2]) / 100;
    const n = parseInt(jurosM[3], 10);
    if (Number.isFinite(cap) && Number.isFinite(taxa) && n > 0 && n <= 600) {
      const montante = cap * Math.pow(1 + taxa, n);
      const juros = montante - cap;
      return {
        type: 'calculator',
        icon: '🧮',
        badge: 'Calculadora Financeira Instantânea • PPL',
        title: `R$ ${fmtBr(montante, 2)}`,
        subtitle: `Capital R$ ${fmtBr(cap, 2)} • Taxa ${fmtBr(taxa * 100, 2)}% × ${n} períodos`,
        details: [`Juros acumulados: R$ ${fmtBr(juros, 2)}`, `Montante final: R$ ${fmtBr(montante, 2)}`]
      };
    }
  }

  // 4.2 Porcentagem ("15% de 850")
  const pctM = qNorm.match(/^(?:quanto\s+e\s+)?(\d+(?:[.,]\d+)?)\s*%\s*de\s*(?:r\$\s*)?(\d+(?:[.,]\d+)?)\??$/i);
  if (pctM) {
    const p = toNum(pctM[1]);
    const v = toNum(pctM[2]);
    if (Number.isFinite(p) && Number.isFinite(v)) {
      const res = (p / 100) * v;
      return {
        type: 'calculator',
        icon: '🧮',
        badge: 'Calculadora Instantânea • PPL',
        title: fmtBr(res, 4),
        subtitle: `${fmtBr(p, 2)}% de ${fmtBr(v, 4)}`,
        details: [`Com acréscimo (+${fmtBr(p, 2)}%): ${fmtBr(v + res, 4)}`, `Com desconto (-${fmtBr(p, 2)}%): ${fmtBr(v - res, 4)}`]
      };
    }
  }

  // 4.3 Raiz quadrada ("raiz quadrada de 144")
  const sqrtM = qNorm.match(/^(?:quanto\s+e\s+)?raiz\s+quadrada\s+de\s+(\d+(?:[.,]\d+)?)\??$/i);
  if (sqrtM) {
    const v = toNum(sqrtM[1]);
    if (Number.isFinite(v) && v >= 0) {
      return {
        type: 'calculator',
        icon: '🧮',
        badge: 'Calculadora Instantânea • PPL',
        title: fmtBr(Math.sqrt(v), 6),
        subtitle: `√${fmtBr(v, 4)}`,
        details: []
      };
    }
  }

  // 4.4 Expressão matemática direta ("250 * 12", "(45 + 15) / 3", "2^10")
  const exprM = qNorm.match(/^(?:quanto\s+e\s+|calcule\s+|calcula\s+)?([0-9.,\s+\-*/()^x×÷]+)\??$/i);
  if (exprM && /[+\-*/^x×÷]/.test(exprM[1])) {
    const cleanExpr = exprM[1].replace(/[x×]/gi, '*').replace(/÷/g, '/').replace(/\^/g, '**').replace(/,/g, '.').trim();
    if (/^[0-9.\s+\-*/()]+$/.test(cleanExpr) && cleanExpr.length <= 64) {
      try {
        const val = Function('"use strict"; return (' + cleanExpr + ');')();
        if (typeof val === 'number' && Number.isFinite(val)) {
          return {
            type: 'calculator',
            icon: '🧮',
            badge: 'Calculadora Instantânea • PPL',
            title: fmtBr(val, 6),
            subtitle: `${exprM[1].trim()} =`,
            details: []
          };
        }
      } catch (e) {}
    }
  }

  // 4.5 Conversor de Unidades ("50 km em milhas", "100 f em c", "2.5 gb em mb", "80 kg em libras")
  const convM = qNorm.match(/^(?:converter\s+|quanto\s+e\s+)?(-?\d+(?:[.,]\d+)?)\s*([a-z°]+)\s+(?:em|para|to|in)\s+([a-z°]+)\??$/i);
  if (convM) {
    const val = toNum(convM[1]);
    const u1 = convM[2].replace('°', '');
    const u2 = convM[3].replace('°', '');
    if (Number.isFinite(val)) {
      const converted = convertUnitPair(val, u1, u2);
      if (converted) {
        return {
          type: 'converter',
          icon: '📏',
          badge: `Conversor Instantâneo (${converted.category}) • PPL`,
          title: `${fmtBr(converted.result, 4)} ${converted.toLabel}`,
          subtitle: `${fmtBr(val, 4)} ${converted.fromLabel} =`,
          details: converted.formula ? [converted.formula] : []
        };
      }
    }
  }

  // 4.6 Hora exata / Fusos horários ("que horas sao", "hora em toquio", "data de hoje")
  if (/^(?:que\s+horas?\s+(?:sao|e|agora)|horario\s+(?:de\s+brasilia|agora)|data\s+de\s+hoje|que\s+dia\s+e\s+hoje)\??$/i.test(qNorm)) {
    const now = new Date();
    const hora = now.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const data = now.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' });
    return {
      type: 'clock',
      icon: '🕒',
      badge: 'Horário Oficial de Brasília • Instantâneo',
      title: hora,
      subtitle: data.charAt(0).toUpperCase() + data.slice(1),
      details: ['Fuso: America/Sao_Paulo (BRT, UTC-3)']
    };
  }
  const tzMap = {
    toquio: { tz: 'Asia/Tokyo', label: 'Tóquio, Japão' },
    tokyo: { tz: 'Asia/Tokyo', label: 'Tóquio, Japão' },
    londres: { tz: 'Europe/London', label: 'Londres, Reino Unido' },
    lisboa: { tz: 'Europe/Lisbon', label: 'Lisboa, Portugal' },
    portugal: { tz: 'Europe/Lisbon', label: 'Lisboa, Portugal' },
    paris: { tz: 'Europe/Paris', label: 'Paris, França' },
    madrid: { tz: 'Europe/Madrid', label: 'Madri, Espanha' },
    'nova york': { tz: 'America/New_York', label: 'Nova York, EUA' },
    'new york': { tz: 'America/New_York', label: 'Nova York, EUA' },
    miami: { tz: 'America/New_York', label: 'Miami, EUA' },
    'los angeles': { tz: 'America/Los_Angeles', label: 'Los Angeles, EUA' },
    'buenos aires': { tz: 'America/Argentina/Buenos_Aires', label: 'Buenos Aires, Argentina' },
    dubai: { tz: 'Asia/Dubai', label: 'Dubai, Emirados Árabes' },
    pequim: { tz: 'Asia/Shanghai', label: 'Pequim, China' },
    sydney: { tz: 'Australia/Sydney', label: 'Sydney, Austrália' }
  };
  const tzM = qNorm.match(/^(?:que\s+horas?\s+(?:sao|e)\s+(?:em|na|no)\s+|hora\s+(?:em|na|no)\s+|horario\s+(?:de|em)\s+)(.+?)\??$/i);
  if (tzM) {
    const cityKey = tzM[1].trim();
    const tzInfo = tzMap[cityKey];
    if (tzInfo) {
      const now = new Date();
      const hora = now.toLocaleTimeString('pt-BR', { timeZone: tzInfo.tz, hour: '2-digit', minute: '2-digit', second: '2-digit' });
      const data = now.toLocaleDateString('pt-BR', { timeZone: tzInfo.tz, weekday: 'long', day: '2-digit', month: 'long' });
      return {
        type: 'clock',
        icon: '🌍',
        badge: `Horário Mundial • ${tzInfo.label}`,
        title: hora,
        subtitle: data.charAt(0).toUpperCase() + data.slice(1),
        details: [`Fuso: ${tzInfo.tz}`]
      };
    }
  }

  return null;
}

function convertUnitPair(val, u1, u2) {
  const len = {
    km: { f: 1000, lbl: 'km' }, quilometro: { f: 1000, lbl: 'km' }, quilometros: { f: 1000, lbl: 'km' },
    m: { f: 1, lbl: 'm' }, metro: { f: 1, lbl: 'm' }, metros: { f: 1, lbl: 'm' },
    cm: { f: 0.01, lbl: 'cm' }, mm: { f: 0.001, lbl: 'mm' },
    mi: { f: 1609.344, lbl: 'milhas' }, milha: { f: 1609.344, lbl: 'milhas' }, milhas: { f: 1609.344, lbl: 'milhas' },
    ft: { f: 0.3048, lbl: 'pés' }, pe: { f: 0.3048, lbl: 'pés' }, pes: { f: 0.3048, lbl: 'pés' },
    in: { f: 0.0254, lbl: 'pol' }, pol: { f: 0.0254, lbl: 'pol' }, polegada: { f: 0.0254, lbl: 'pol' }, polegadas: { f: 0.0254, lbl: 'pol' }
  };
  if (len[u1] && len[u2]) {
    return { category: 'Comprimento', result: (val * len[u1].f) / len[u2].f, fromLabel: len[u1].lbl, toLabel: len[u2].lbl };
  }
  const mass = {
    t: { f: 1e6, lbl: 't' }, ton: { f: 1e6, lbl: 't' }, tonelada: { f: 1e6, lbl: 't' },
    kg: { f: 1000, lbl: 'kg' }, quilo: { f: 1000, lbl: 'kg' }, quilos: { f: 1000, lbl: 'kg' },
    g: { f: 1, lbl: 'g' }, grama: { f: 1, lbl: 'g' }, gramas: { f: 1, lbl: 'g' },
    mg: { f: 0.001, lbl: 'mg' },
    lb: { f: 453.59237, lbl: 'libras' }, lbs: { f: 453.59237, lbl: 'libras' }, libra: { f: 453.59237, lbl: 'libras' }, libras: { f: 453.59237, lbl: 'libras' },
    oz: { f: 28.349523, lbl: 'onças' }
  };
  if (mass[u1] && mass[u2]) {
    return { category: 'Massa', result: (val * mass[u1].f) / mass[u2].f, fromLabel: mass[u1].lbl, toLabel: mass[u2].lbl };
  }
  const dataU = {
    b: { f: 1, lbl: 'B' }, bytes: { f: 1, lbl: 'B' },
    kb: { f: 1024, lbl: 'KB' }, mb: { f: 1024 ** 2, lbl: 'MB' },
    gb: { f: 1024 ** 3, lbl: 'GB' }, tb: { f: 1024 ** 4, lbl: 'TB' }
  };
  if (dataU[u1] && dataU[u2]) {
    return { category: 'Dados Digitais', result: (val * dataU[u1].f) / dataU[u2].f, fromLabel: dataU[u1].lbl, toLabel: dataU[u2].lbl };
  }
  const tAlias = { c: 'c', celsius: 'c', f: 'f', fahrenheit: 'f', k: 'k', kelvin: 'k' };
  const t1 = tAlias[u1], t2 = tAlias[u2];
  if (t1 && t2 && t1 !== t2) {
    const cVal = t1 === 'c' ? val : (t1 === 'f' ? (val - 32) * (5 / 9) : val - 273.15);
    const out = t2 === 'c' ? cVal : (t2 === 'f' ? (cVal * 9 / 5) + 32 : cVal + 273.15);
    const lbls = { c: '°C', f: '°F', k: 'K' };
    return { category: 'Temperatura', result: out, fromLabel: lbls[t1], toLabel: lbls[t2] };
  }
  return null;
}

// =========================================================================
// 5. "VOCÊ QUIS DIZER..." (DISTÂNCIA DE EDIÇÃO DAMERAU-LEVENSHTEIN)
// =========================================================================
function editDistance(a, b) {
  const s1 = String(a || '');
  const s2 = String(b || '');
  const m = s1.length, n = s2.length;
  if (Math.abs(m - n) > 3) return 99;
  const dp = Array.from({ length: m + 1 }, () => new Int16Array(n + 1));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = s1[i - 1] === s2[j - 1] ? 0 : 1;
      let v = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && s1[i - 1] === s2[j - 2] && s1[i - 2] === s2[j - 1]) {
        v = Math.min(v, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = v;
    }
  }
  return dp[m][n];
}

function detectDidYouMean(query, relatedPhrases = []) {
  const q = String(query || '').trim();
  if (q.length < 4) return null;
  try {
    const { correctQuerySpelling } = require('./search-utils');
    if (typeof correctQuerySpelling === 'function') {
      const res = correctQuerySpelling(q, Array.isArray(relatedPhrases) ? relatedPhrases : []);
      if (res && res.corrected) return res.corrected;
    }
  } catch (e) {}
  if (!Array.isArray(relatedPhrases) || relatedPhrases.length === 0) return null;
  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const qN = norm(q);
  const qWords = qN.split(' ');
  for (const cand of relatedPhrases.slice(0, 6)) {
    const cStr = String(cand || '').trim();
    const cN = norm(cStr);
    if (!cN || cN === qN) continue;
    const cWords = cN.split(' ');
    if (cWords.length !== qWords.length) continue;
    const dist = editDistance(qN, cN);
    if (dist >= 1 && dist <= 2) {
      return cStr;
    }
  }
  return null;
}

// =========================================================================
// 6. CHAVE CANÔNICA SEMÂNTICA + CACHE L3 PERSISTENTE PPLZ (SSD / HD EXTERNO)
// =========================================================================
const SEMANTIC_FILLERS = new Set(['de', 'do', 'da', 'dos', 'das', 'o', 'a', 'os', 'as', 'um', 'uma', 'como', 'fazer', 'qual', 'quais', 'que', 'e', 'em', 'na', 'no', 'para', 'pra']);

function buildSemanticSearchKey(query, torOn, mode) {
  const norm = String(query || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Mn}+/gu, '')
    .replace(/[^\p{L}\p{N}+#*\/=:\-.\s]/gu, ' ')
    .replace(/[.:]+(?=\s|$)/g, ' ')
    .trim();
  const toks = norm.split(/\s+/).filter(Boolean);
  if (toks.length === 0) return '';
  const core = toks.filter((w) => !SEMANTIC_FILLERS.has(w));
  const canonical = (core.length >= 2 ? core : toks).join(' ');
  return canonical ? `search_v2:${mode}:${torOn ? 'tor' : 'dir'}:${canonical}` : '';
}

const L3_SEARCH_TTL_MS = 15 * 60 * 1000; // 15 min no Cache L3 PPLZ (sobrevive reinícios!)

// Zero rastros: pesquisas dos usuários nunca são gravadas em disco (Cache L3 desativado)
function loadSearchFromL3Pplz() {
  return null;
}

function saveSearchToL3Pplz() {}

function raceWithTimeout(promise, ms, fallback) {
  let timer = null;
  return Promise.race([
    Promise.resolve(promise).catch(() => fallback),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(fallback), ms);
    })
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Cliente HTTP/2 + HTTP/1.1 sem cookies para buscas, com seguimento seguro de redirects,
 * limite de bytes e proteção contra cancelamento prematuro no fechamento da sessão HTTP/2.
 */
function createBrowserHttpFetcher(deps = {}) {
  const httpLib = deps.http || require('http');
  const httpsLib = deps.https || require('https');
  const decodeBuffer = typeof deps.decodeMaybeGzip === 'function'
    ? deps.decodeMaybeGzip
    : (buf) => (buf ? buf.toString('utf8') : '');
  const getPrivacyAgent = typeof deps.getPrivacyOutboundAgent === 'function'
    ? deps.getPrivacyOutboundAgent
    : () => undefined;
  const getWebHeaders = typeof deps.webSourceHeaders === 'function'
    ? deps.webSourceHeaders
    : () => ({});
  const h2Headers = deps.browserH2Headers || {};
  const openH2Session = typeof deps.openHttp2Session === 'function'
    ? deps.openHttp2Session
    : null;
  const onSwallowed = typeof deps.swallowed === 'function' ? deps.swallowed : () => {};

  function fetchHttpsText(options, body, timeoutMs = 9000, _hops = 0) {
    const startedAt = Date.now();
    const deadlineMs = Math.max(300, Number(timeoutMs) || 9000);
    return new Promise((resolve) => {
      let settled = false;
      let hardTimer = null;
      const done = (val) => {
        if (settled) return;
        settled = true;
        if (hardTimer) clearTimeout(hardTimer);
        resolve(val);
      };

      const lib = options.protocol === 'http:' ? httpLib : httpsLib;
      const headers = Object.assign({ 'Accept-Encoding': 'gzip, deflate, br' }, options.headers || {});
      delete headers.cookie;
      delete headers.Cookie;

      let req;
      try {
        req = lib.request({ ...options, headers }, (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume();
            if (_hops >= 4) return done('');
            try {
              const proto = options.protocol === 'http:' ? 'http' : 'https';
              const portPart = options.port ? `:${options.port}` : '';
              const next = new URL(res.headers.location, `${proto}://${options.hostname}${portPart}${options.path || '/'}`);
              if (next.protocol !== 'http:' && next.protocol !== 'https:') return done('');
              const nextHeaders = Object.assign({}, options.headers || {});
              delete nextHeaders.cookie;
              delete nextHeaders.Cookie;
              delete nextHeaders.host;
              delete nextHeaders.Host;
              if (hardTimer) clearTimeout(hardTimer);
              const remainingMs = deadlineMs - (Date.now() - startedAt);
              if (remainingMs < 250) return done('');
              settled = true;
              fetchHttpsText({
                hostname: next.hostname,
                port: next.port || (next.protocol === options.protocol ? options.port : undefined),
                path: next.pathname + next.search,
                method: 'GET',
                protocol: next.protocol,
                agent: options.agent,
                headers: nextHeaders,
                maxBytes: options.maxBytes
              }, null, remainingMs, _hops + 1).then(resolve, () => resolve(''));
              return;
            } catch (e) {
              return done('');
            }
          }

          const chunks = [];
          let size = 0;
          const limit = options.maxBytes || 700000;
          res.on('data', (chunk) => {
            if (settled) return;
            if (size < limit) {
              chunks.push(chunk);
              size += chunk.length;
            }
            if (size >= limit) {
              const text = decodeBuffer(Buffer.concat(chunks), res.headers['content-encoding'], res.headers['content-type']);
              done(text);
              try { req.destroy(); } catch (e) {}
            }
          });
          res.on('end', () => {
            done(decodeBuffer(Buffer.concat(chunks), res.headers['content-encoding'], res.headers['content-type']));
          });
          res.on('error', () => done(''));
          res.on('aborted', () => done(''));
          res.on('close', () => done(''));
        });
      } catch (e) {
        return done('');
      }

      hardTimer = setTimeout(() => {
        try { if (req) req.destroy(); } catch (e) {}
        done('');
      }, deadlineMs);
      if (hardTimer.unref) hardTimer.unref();

      req.setTimeout(deadlineMs, () => {
        try { req.destroy(); } catch (e) {}
        done('');
      });
      req.on('error', () => done(''));
      if (body) req.write(body);
      req.end();
    });
  }

  async function fetchBrowserText(url, { headers = {}, useTor = true, timeoutMs = 9000, hops = 0, maxBytes = 1500000 } = {}) {
    const startedAt = Date.now();
    const totalBudgetMs = Math.max(300, Number(timeoutMs) || 9000);
    const remainingBudgetMs = () => totalBudgetMs - (Date.now() - startedAt);

    let target;
    try {
      target = new URL(url);
    } catch (e) {
      return '';
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') return '';

    const reqHeaders = Object.assign({}, headers);
    delete reqHeaders.cookie;
    delete reqHeaders.Cookie;

    const viaHttp1 = (budgetMs = remainingBudgetMs()) => {
      if (budgetMs < 250) return Promise.resolve('');
      return fetchHttpsText({
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || undefined,
        path: target.pathname + target.search,
        method: 'GET',
        agent: getPrivacyAgent(useTor, target.hostname),
        headers: { ...getWebHeaders(), ...reqHeaders },
        maxBytes
      }, null, Math.max(300, budgetMs));
    };

    if (target.protocol !== 'https:' || !openH2Session) {
      return viaHttp1(totalBudgetMs);
    }

    let session = null;
    try {
      session = await openH2Session(target, useTor, remainingBudgetMs());
    } catch (e) {
      return viaHttp1(remainingBudgetMs());
    }
    if (!session || session.__earlyError || session.destroyed || session.closed) {
      try { if (session && !session.destroyed) session.destroy(); } catch (e) { onSwallowed(e, 'server:fetchBrowserText@early'); }
      return viaHttp1(remainingBudgetMs());
    }

    const h2Remaining = remainingBudgetMs();
    if (h2Remaining < 250) {
      try { if (!session.closed && !session.destroyed) session.close(); } catch (e) {}
      return '';
    }

    const outcome = await new Promise((resolve) => {
      let settled = false;
      let timer = null;
      const done = (value) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(value);
      };
      timer = setTimeout(() => {
        try { if (!session.destroyed) session.destroy(); } catch (e) {}
        done({ text: '', redirect: '', timedOut: true });
      }, Math.max(300, h2Remaining));
      if (timer.unref) timer.unref();
      session.on('error', () => done({ text: '', redirect: '' }));
      session.on('close', () => done({ text: '', redirect: '' }));

      let stream;
      try {
        stream = session.request({
          ...h2Headers,
          ...reqHeaders,
          ':method': 'GET',
          ':path': target.pathname + target.search,
          ':authority': target.host,
          ':scheme': 'https'
        });
      } catch (e) {
        return done({ text: '', redirect: '' });
      }

      let status = 0;
      let encoding = '';
      let contentType = '';
      let location = '';
      let totalBytes = 0;
      const chunks = [];
      stream.on('response', (head) => {
        status = Number(head[':status']) || 0;
        encoding = head['content-encoding'] || '';
        contentType = head['content-type'] || '';
        location = head.location || '';
      });
      stream.on('data', (chunk) => {
        if (settled) return;
        if (totalBytes < maxBytes) {
          chunks.push(chunk);
          totalBytes += chunk.length;
        }
        if (totalBytes >= maxBytes) {
          done({ text: decodeBuffer(Buffer.concat(chunks), encoding, contentType), redirect: '' });
          try { if (!stream.closed && !stream.destroyed) stream.close(); } catch (e) {}
        }
      });
      stream.on('error', () => done({ text: '', redirect: '' }));
      stream.on('close', () => done({ text: '', redirect: '' }));
      stream.on('end', () => {
        if (status >= 300 && status < 400 && location && hops < 4) {
          let next = '';
          try { next = new URL(location, url).href; } catch (e) { onSwallowed(e, 'server:fetchBrowserText@2754'); }
          done({ text: '', redirect: next });
          return;
        }
        done({ text: decodeBuffer(Buffer.concat(chunks), encoding, contentType), redirect: '' });
      });
      stream.end();
    });

    try { if (!session.closed && !session.destroyed) session.close(); } catch (e) { onSwallowed(e, 'server:fetchBrowserText@2766'); }
    if (outcome && outcome.redirect) {
      const rem = remainingBudgetMs();
      if (rem < 250) return '';
      return fetchBrowserText(outcome.redirect, { headers: reqHeaders, useTor, timeoutMs: rem, hops: hops + 1, maxBytes });
    }
    if (outcome && outcome.text) return outcome.text;
    if (outcome && outcome.timedOut) return '';
    return viaHttp1(remainingBudgetMs());
  }

  return { fetchHttpsText, fetchBrowserText };
}

module.exports = {
  runSearchQuorumRace,
  getEngineHealthSummary,
  cleanSearchTitle,
  computeRrfAndCoverageScore,
  sortByRrfAndCoverage,
  tryBuildInstantAnswer,
  detectDidYouMean,
  buildSemanticSearchKey,
  loadSearchFromL3Pplz,
  saveSearchToL3Pplz,
  raceWithTimeout,
  createBrowserHttpFetcher
};
