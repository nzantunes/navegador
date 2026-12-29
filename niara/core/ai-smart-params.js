'use strict';

/**
 * Papaléguas IA — Controlador de Parâmetros Inteligentes & Auto-Ajuste em Tempo Real
 *
 * Gerencia perfis dinâmicos por intenção (conversa, conselho, criativo, factual/RAG, código, tradução),
 * configura penalidades nativas no motor C11 (repeat_penalty, freq_penalty, presence_penalty, min_p, top_k),
 * e realiza auto-ajuste leve baseado na telemetria real de geração.
 */

const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '../../papaleguas/data');
const PARAMS_FILE = path.join(DATA_DIR, 'ai_smart_params.json');

const DEFAULT_PROFILES = {
  chat_casual: {
    temperature: 0.24,
    topP: 0.85,
    minP: 0.06,
    topK: 36,
    repeatPenalty: 1.06,
    freqPenalty: 0.03,
    presencePenalty: 0.00,
    maxTokens: 240,
    historyTurns: 4
  },
  advice_howto: {
    temperature: 0.18,
    topP: 0.84,
    minP: 0.06,
    topK: 32,
    repeatPenalty: 1.06,
    freqPenalty: 0.03,
    presencePenalty: 0.00,
    maxTokens: 260,
    historyTurns: 4
  },
  creative_writing: {
    temperature: 0.58,
    topP: 0.90,
    minP: 0.05,
    topK: 44,
    repeatPenalty: 1.08,
    freqPenalty: 0.05,
    presencePenalty: 0.04,
    maxTokens: 480,
    historyTurns: 4
  },
  factual_rag: {
    temperature: 0.14,
    topP: 0.80,
    minP: 0.07,
    topK: 28,
    repeatPenalty: 1.05,
    freqPenalty: 0.02,
    presencePenalty: 0.00,
    maxTokens: 320,
    historyTurns: 4
  },
  code_tech: {
    temperature: 0.15,
    topP: 0.82,
    minP: 0.07,
    topK: 32,
    repeatPenalty: 1.05,
    freqPenalty: 0.02,
    presencePenalty: 0.00,
    maxTokens: 560,
    historyTurns: 5
  },
  translation: {
    temperature: 0.12,
    topP: 0.80,
    minP: 0.07,
    topK: 24,
    repeatPenalty: 1.04,
    freqPenalty: 0.02,
    presencePenalty: 0.00,
    maxTokens: 320,
    historyTurns: 4
  }
};

const PROFILE_TEMP_FLOOR = {
  chat_casual: 0.18,
  advice_howto: 0.14,
  creative_writing: 0.42,
  factual_rag: 0.12,
  code_tech: 0.12,
  translation: 0.10
};

const DEFAULT_CONFIG = {
  version: 9,
  updatedAt: new Date().toISOString(),
  cognitive: {
    symbolicMath: true,
    unitConverter: true,
    calendarReasoner: true,
    sessionMemory: true,
    quantumPrune: true,
    antiLoopGuard: true,
    ragRelevanceThreshold: 0.42
  },
  profiles: JSON.parse(JSON.stringify(DEFAULT_PROFILES)),
  telemetry: {
    totalQueries: 0,
    symbolicSolved: 0,
    ragGrounded: 0,
    loopBreaks: 0,
    avgLatencyMs: 0,
    avgTps: 0,
    byProfile: {}
  }
};

let config = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
let saveTimer = null;

function clamp(v, lo, hi, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, n));
}

function sanitizeProfile(raw, base) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    temperature: Number(clamp(src.temperature, 0.0, 1.4, base.temperature).toFixed(3)),
    topP: Number(clamp(src.topP, 0.1, 1.0, base.topP).toFixed(3)),
    minP: Number(clamp(src.minP, 0.0, 0.5, base.minP).toFixed(3)),
    topK: Math.round(clamp(src.topK, 1, 64, base.topK)),
    repeatPenalty: Number(clamp(src.repeatPenalty, 1.0, 1.5, base.repeatPenalty).toFixed(3)),
    freqPenalty: Number(clamp(src.freqPenalty, 0.0, 1.0, base.freqPenalty).toFixed(3)),
    presencePenalty: Number(clamp(src.presencePenalty, 0.0, 1.0, base.presencePenalty).toFixed(3)),
    maxTokens: Math.round(clamp(src.maxTokens, 32, 1200, base.maxTokens)),
    historyTurns: Math.round(clamp(src.historyTurns, 2, 8, base.historyTurns))
  };
}

function loadConfig() {
  try {
    if (!fs.existsSync(PARAMS_FILE)) {
      saveConfigNow();
      return;
    }
    const parsed = JSON.parse(fs.readFileSync(PARAMS_FILE, 'utf8'));
    if (parsed && typeof parsed === 'object') {
      const oldVersion = Number(parsed.version || 0);
      if (parsed.cognitive && typeof parsed.cognitive === 'object') {
        config.cognitive = Object.assign({}, DEFAULT_CONFIG.cognitive, parsed.cognitive);
        config.cognitive.ragRelevanceThreshold = Number(clamp(config.cognitive.ragRelevanceThreshold, 0.15, 0.85, 0.42).toFixed(2));
      }
      for (const key of Object.keys(DEFAULT_PROFILES)) {
        const savedProf = parsed.profiles && parsed.profiles[key];
        const minFloor = PROFILE_TEMP_FLOOR[key] || 0.10;
        // Migra perfis antigos (< v8) ou temperaturas colapsadas (< v9) para manter fluidez natural
        if (oldVersion < 8 && savedProf) {
          config.profiles[key] = sanitizeProfile(
            Object.assign({}, savedProf, DEFAULT_PROFILES[key]),
            DEFAULT_PROFILES[key]
          );
        } else if (oldVersion < 9 && savedProf) {
          const merged = Object.assign({}, savedProf);
          if (typeof merged.temperature === 'number' && merged.temperature < minFloor) {
            merged.temperature = DEFAULT_PROFILES[key].temperature;
          }
          config.profiles[key] = sanitizeProfile(merged, DEFAULT_PROFILES[key]);
        } else {
          config.profiles[key] = sanitizeProfile(savedProf, DEFAULT_PROFILES[key]);
        }
      }
      if (parsed.telemetry && typeof parsed.telemetry === 'object') {
        config.telemetry = Object.assign({}, DEFAULT_CONFIG.telemetry, parsed.telemetry);
      }
      if (oldVersion < 9) {
        config.version = 9;
        saveConfigNow();
      }
    }
  } catch (e) {}
}

function saveConfigNow() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    config.updatedAt = new Date().toISOString();
    const tmp = `${PARAMS_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(config, null, 2), 'utf8');
    fs.renameSync(tmp, PARAMS_FILE);
  } catch (e) {}
}

function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    saveConfigNow();
  }, 5000);
  if (saveTimer.unref) saveTimer.unref();
}

function classifyIntentProfile(message, { hasFactualContext = false, hasAction = false } = {}) {
  const s = String(message || '').trim().toLowerCase();
  if (hasAction || hasFactualContext) return 'factual_rag';
  if (/\b(?:traduza|traduzir|translate|em\s+(?:ingl[eê]s|espanhol|franc[eê]s|alem[aã]o|italiano|portugu[eê]s)|como\s+se\s+diz)\b/i.test(s)) {
    return 'translation';
  }
  if (/(?:c\+\+|\b(?:c[oó]digo|javascript|typescript|python|rust|java|golang|php|ruby|kotlin|swift|dart|flutter|react|html|css|sql|node\.?js|fun[cç][aã]o|algoritmo|bug|erro\s+no\s+c[oó]digo|regex|api|json|linux|bash|git|commit|branch|merge|rebase|docker|kubernetes|terminal|shell|ssh|ppl)\b)/i.test(s)) {
    return 'code_tech';
  }
  if (/\b(?:crie|escreva|poema|hist[oó]ria|piada|conto|redija|mensagem\s+de|carta|frase\s+motivacional|slogan|ideia\s+criativa|write|story|poem|joke|motivational)\b/i.test(s)) {
    return 'creative_writing';
  }
  if (/\b(?:dicas?|passos?|passo\s+a\s+passo|como\s+(?:fazer|posso|melhorar|aprender|come[cç]ar|estudar|dormir|relaxar|manter)|conselho|recomenda|diferen[cç]a|compare|explique|explica|o\s+que\s+(?:[eé]|s[aã]o|significa)|para\s+que\s+serve|vantage[mn]s?|benef[ií]cios?|autentica[cç][aã]o|2fa|tips?|advice|how\s+to|explain|what\s+(?:is|are)|why\s+does)\b/i.test(s)) {
    return 'advice_howto';
  }
  return 'chat_casual';
}

function resolveParamsForMessage(message, context = {}) {
  const profileName = classifyIntentProfile(message, context);
  const p = config.profiles[profileName] || DEFAULT_PROFILES.chat_casual;
  return Object.assign({ profile: profileName }, p);
}

function recordOutcome({ profile = 'chat_casual', latencyMs = 0, tps = 0, loopBroken = false, ragUsed = false, symbolicSolved = false, userRating = '' } = {}) {
  const t = config.telemetry;
  t.totalQueries = (t.totalQueries || 0) + 1;
  if (symbolicSolved) t.symbolicSolved = (t.symbolicSolved || 0) + 1;
  if (ragUsed) t.ragGrounded = (t.ragGrounded || 0) + 1;
  if (latencyMs > 0) {
    t.avgLatencyMs = t.avgLatencyMs > 0
      ? Math.round(t.avgLatencyMs * 0.85 + latencyMs * 0.15)
      : Math.round(latencyMs);
  }
  if (tps > 0) {
    t.avgTps = t.avgTps > 0
      ? Number((t.avgTps * 0.85 + tps * 0.15).toFixed(2))
      : Number(tps.toFixed(2));
  }
  if (!t.byProfile || typeof t.byProfile !== 'object') t.byProfile = {};
  if (!t.byProfile[profile]) t.byProfile[profile] = { count: 0, loopBreaks: 0, avgMs: 0, ratedUp: 0, ratedDown: 0 };
  const bp = t.byProfile[profile];
  bp.count++;
  if (latencyMs > 0) bp.avgMs = bp.avgMs > 0 ? Math.round(bp.avgMs * 0.85 + latencyMs * 0.15) : Math.round(latencyMs);

  // Auto-calibração bidirecional segura guiada por feedback real do usuário (👍 / 👎)
  const cur = config.profiles[profile];
  const baseProf = DEFAULT_PROFILES[profile];
  const tempFloor = PROFILE_TEMP_FLOOR[profile] || 0.12;
  if (userRating === 'up') {
    bp.ratedUp = (bp.ratedUp || 0) + 1;
    if (cur && baseProf) {
      if (cur.temperature < baseProf.temperature) {
        cur.temperature = Number(Math.min(baseProf.temperature, cur.temperature + 0.01).toFixed(2));
      }
      if (cur.repeatPenalty > baseProf.repeatPenalty) {
        cur.repeatPenalty = Number(Math.max(baseProf.repeatPenalty, cur.repeatPenalty - 0.005).toFixed(3));
      }
    }
  } else if (userRating === 'down') {
    bp.ratedDown = (bp.ratedDown || 0) + 1;
    if (cur && profile !== 'creative_writing') {
      cur.temperature = Number(Math.max(tempFloor, cur.temperature - 0.015).toFixed(2));
      cur.repeatPenalty = Number(Math.min(1.14, (cur.repeatPenalty || 1.06) + 0.01).toFixed(3));
      cur.minP = Number(Math.min(0.09, (cur.minP || 0.06) + 0.005).toFixed(3));
    }
  }

  // Auto-ajuste seguro: se houve quebra de loop repetitivo, reforça levemente repeatPenalty/freqPenalty desse perfil
  if (loopBroken) {
    t.loopBreaks = (t.loopBreaks || 0) + 1;
    bp.loopBreaks++;
    const cur = config.profiles[profile];
    if (cur) {
      cur.repeatPenalty = Number(Math.min(1.30, cur.repeatPenalty + 0.02).toFixed(3));
      cur.freqPenalty = Number(Math.min(0.32, cur.freqPenalty + 0.02).toFixed(3));
    }
  }
  scheduleSave();
}

function updateConfig(patch = {}) {
  if (patch && patch.cognitive && typeof patch.cognitive === 'object') {
    config.cognitive = Object.assign({}, config.cognitive, patch.cognitive);
    config.cognitive.ragRelevanceThreshold = Number(clamp(config.cognitive.ragRelevanceThreshold, 0.15, 0.85, 0.42).toFixed(2));
  }
  if (patch && patch.profiles && typeof patch.profiles === 'object') {
    for (const [k, v] of Object.entries(patch.profiles)) {
      if (DEFAULT_PROFILES[k]) {
        config.profiles[k] = sanitizeProfile(Object.assign({}, config.profiles[k], v), DEFAULT_PROFILES[k]);
      }
    }
  }
  saveConfigNow();
  return getConfig();
}

function getConfig() {
  return JSON.parse(JSON.stringify(config));
}

loadConfig();

module.exports = {
  getConfig,
  updateConfig,
  classifyIntentProfile,
  resolveParamsForMessage,
  recordOutcome,
  PROFILE_TEMP_FLOOR,
  DEFAULT_PROFILES,
  PARAMS_FILE
};
