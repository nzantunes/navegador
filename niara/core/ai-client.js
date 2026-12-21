'use strict';

// =========================================================================
// PAPALÉGUAS PPL-AI CLIENT — 100% IA NATIVA (SEM APIS EXTERNAS)
// Roteia todas as chamadas internas exclusivamente para o motor nativo
// Papaléguas PPL-AI (ppl-ai-worker: cérebros local 3B/1.5B + rápido 0.5B).
// =========================================================================

const path = require('path');

let _pplWorkerRef = null;
let _pplWorkerAttempted = false;

function getPplWorker(loadIfMissing = true) {
  if (_pplWorkerRef) return _pplWorkerRef;
  if (!loadIfMissing) {
    try {
      const resolved = require.resolve('./ppl-ai-worker');
      if (require.cache[resolved] && require.cache[resolved].exports) {
        _pplWorkerRef = require.cache[resolved].exports;
        return _pplWorkerRef;
      }
    } catch (e) {}
    return null;
  }
  if (_pplWorkerAttempted) return _pplWorkerRef;
  _pplWorkerAttempted = true;
  try {
    _pplWorkerRef = require('./ppl-ai-worker');
  } catch (e) {
    _pplWorkerRef = null;
  }
  return _pplWorkerRef;
}

function normalizeMessageContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part.text === 'string') return part.text;
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  if (content && typeof content === 'object') {
    try { return JSON.stringify(content); } catch (e) { return String(content); }
  }
  return String(content || '');
}

function buildChatMlPrompt(payload = {}) {
  const messages = Array.isArray(payload.messages) ? payload.messages : [];
  const wantJson = Boolean(payload.response_format && payload.response_format.type === 'json_object');
  const systemParts = [];
  const turns = [];

  for (const m of messages) {
    if (!m || !m.role) continue;
    const role = String(m.role).toLowerCase();
    const text = normalizeMessageContent(m.content).trim();
    if (!text) continue;
    if (role === 'system') {
      systemParts.push(text.slice(0, 1800));
    } else if (role === 'assistant' || role === 'model') {
      turns.push({ role: 'assistant', content: text.slice(0, 1200) });
    } else if (role === 'tool') {
      turns.push({ role: 'user', content: `[Resultado da ferramenta]: ${text.slice(0, 1200)}` });
    } else {
      turns.push({ role: 'user', content: text.slice(0, 1800) });
    }
  }

  let systemText = systemParts.join('\n\n').trim();
  if (!systemText) {
    systemText = 'Você é a Papaléguas PPL-AI, assistente nativa do navegador Papaléguas. Responda em português do Brasil de forma clara, precisa e objetiva.';
  }
  if (wantJson && !/json/i.test(systemText)) {
    systemText += '\nResponda ESTRITAMENTE com um objeto JSON válido, sem texto extra.';
  }

  let prompt = `<|im_start|>system\n${systemText}<|im_end|>\n`;
  const recentTurns = turns.slice(-8);
  for (const t of recentTurns) {
    prompt += `<|im_start|>${t.role}\n${t.content}<|im_end|>\n`;
  }
  prompt += '<|im_start|>assistant\n';
  return prompt;
}

function extractCleanContent(rawText, wantJson = false) {
  let text = String(rawText || '')
    .split(/<\|im_end\|>|<\|endoftext\|>|<\|im_start\|>/)[0]
    .replace(/(?:<\|im_end|_end\|>|<\|endoftext|_end\|)\s*$/i, '')
    .trim();

  if (!text) return '';

  if (wantJson) {
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced && fenced[1]) {
      text = fenced[1].trim();
    }
    const firstBrace = text.indexOf('{');
    const lastBrace = text.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      const candidate = text.slice(firstBrace, lastBrace + 1).trim();
      try {
        JSON.parse(candidate);
        return candidate;
      } catch (e) {}
    }
  }
  return text;
}

function resolveNativeModelName(st) {
  const info = (st && st.info) || {};
  const dim = Number(info.dim) || 0;
  const size = dim >= 2048 ? '3b' : (dim >= 1536 ? '1.5b' : (dim > 0 ? '0.5b' : 'native'));
  const quant = String(info.quant || 'q8').toLowerCase();
  return `papaleguas-ppl-${size}-${quant}`;
}

async function callMainAi(payload = {}) {
  const worker = getPplWorker(true);
  if (!worker || typeof worker.generateRawPrompt !== 'function') {
    throw new Error('Motor nativo Papaléguas PPL-AI indisponível');
  }

  const st = typeof worker.getStatus === 'function' ? worker.getStatus() : null;
  const deepReady = Boolean(st && st.modelLoaded);
  const fastReady = Boolean(typeof worker.hasFastBrain === 'function' && worker.hasFastBrain());
  if (!deepReady && !fastReady) {
    throw new Error('Papaléguas PPL-AI ainda carregando ou desativada no modo atual');
  }

  const wantJson = Boolean(payload && payload.response_format && payload.response_format.type === 'json_object');
  const reqTimeout = Number(payload && payload.timeoutMs) || 25000;
  const requestedBrain = payload && (payload.brain === 'fast' || payload.brain === 'deep') ? payload.brain : '';

  // Chamadas auxiliares JSON (Curador, DJ, Search Picks) nunca bloqueiam o 3B nem disputam CPU com chat ativo
  if (wantJson) {
    if (!fastReady || (typeof worker.isBusy === 'function' && worker.isBusy())) {
      throw new Error('Papaléguas PPL-AI reservada para o chat do usuário');
    }
  }

  let selectedBrain = requestedBrain;
  if (!selectedBrain) {
    if (wantJson) {
      selectedBrain = 'fast';
    } else if (fastReady && (reqTimeout <= 8500 || !deepReady)) {
      selectedBrain = 'fast';
    } else {
      selectedBrain = deepReady ? 'deep' : 'fast';
    }
  }

  const prompt = buildChatMlPrompt(payload);
  const maxTokens = Math.min(1024, Math.max(64, Number(payload && payload.max_tokens) || (wantJson ? 260 : 420)));
  const temperature = typeof (payload && payload.temperature) === 'number'
    ? Math.max(0.05, Math.min(1.0, payload.temperature))
    : (wantJson ? 0.2 : 0.45);

  const res = await worker.generateRawPrompt(prompt, {
    brain: selectedBrain,
    maxTokens,
    temperature,
    topP: wantJson ? 0.85 : 0.88,
    timeoutMs: Math.max(4000, Math.min(60000, reqTimeout))
  });

  if (!res || !res.ok || !res.text) {
    throw new Error(res && res.busy ? 'Papaléguas PPL-AI ocupada no momento' : 'Papaléguas PPL-AI não retornou resposta a tempo');
  }

  const content = extractCleanContent(res.text, wantJson);
  if (!content) {
    throw new Error('Papaléguas PPL-AI retornou resposta vazia');
  }

  const modelName = resolveNativeModelName(st);
  return {
    id: `ppl_${Date.now().toString(36)}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: modelName,
    choices: [{
      index: 0,
      message: {
        role: 'assistant',
        content
      },
      finish_reason: 'stop'
    }],
    _provider: 'papaleguas-ppl-ai',
    _brain: res.brainUsed || selectedBrain
  };
}

function getAiStatus() {
  const worker = getPplWorker(false);
  const st = (worker && typeof worker.getStatus === 'function') ? worker.getStatus() : null;
  const modelLoaded = Boolean(st && st.modelLoaded);
  const fastReady = Boolean(st && st.fastBrain && st.fastBrain.ready);
  const modelName = resolveNativeModelName(st);
  return {
    provider: 'papaleguas-ppl-ai',
    model: modelName,
    label: 'Papaléguas PPL-AI (Nativa)',
    nativeEnabled: true,
    modelLoaded,
    fastBrainReady: fastReady,
    grokEnabled: false,
    geminiEnabled: false,
    openaiEnabled: false,
    availableProviders: ['papaleguas-ppl-ai'],
    cooldowns: {}
  };
}

function providerLabel() {
  return 'Papaléguas PPL-AI';
}

// Compatibilidade com assinaturas antigas (sem qualquer integração externa)
function setOpenAiFallbackKey() {}
function setOutboundAgent() {}
function resetProviderCooldowns() {}
function refreshXaiKey() { return ''; }
function refreshGeminiKey() { return ''; }
function hasGrok() { return false; }
function hasGemini() { return false; }
function hasOpenAi() { return false; }
function hasNativeAi() {
  const st = getAiStatus();
  return Boolean(st.modelLoaded || st.fastBrainReady);
}

module.exports = {
  callMainAi,
  callPapaleguasAi: callMainAi,
  setOpenAiFallbackKey,
  setOutboundAgent,
  refreshXaiKey,
  refreshGeminiKey,
  hasGrok,
  hasGemini,
  hasOpenAi,
  hasNativeAi,
  getAiStatus,
  resetProviderCooldowns,
  providerLabel,
  _internals: {
    buildChatMlPrompt,
    extractCleanContent,
    resolveNativeModelName
  }
};
