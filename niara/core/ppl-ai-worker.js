'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { fork } = require('child_process');
const { Worker, isMainThread, parentPort: _workerParentPort, workerData } = require('worker_threads');
const isFastChild = process.argv.includes('--fast-child');
const parentPort = isFastChild
  ? { postMessage: (m) => { try { if (process.send) process.send(m); } catch (e) {} }, on: (ev, fn) => process.on(ev, fn) }
  : _workerParentPort;

const MODEL_3B_Q4_FILE = path.join(__dirname, '../../papaleguas/data/models/papaleguas-3b.q4_0.pplmodel');
const MODEL_3B_FILE = path.join(__dirname, '../../papaleguas/data/models/papaleguas-3b.q8_4.pplmodel');
const MODEL_1_5B_Q4_FILE = path.join(__dirname, '../../papaleguas/data/models/papaleguas-1.5b.q4_0.pplmodel');
const MODEL_1_5B_FILE = path.join(__dirname, '../../papaleguas/data/models/papaleguas.pplmodel');
const DEFAULT_MODEL_FILE = process.env.PPL_AI_MODEL_PATH || (
  fs.existsSync(MODEL_3B_Q4_FILE) ? MODEL_3B_Q4_FILE :
  (fs.existsSync(MODEL_3B_FILE) ? MODEL_3B_FILE :
  (fs.existsSync(MODEL_1_5B_Q4_FILE) ? MODEL_1_5B_Q4_FILE : MODEL_1_5B_FILE))
);
const DEEP_IS_3B = !process.env.PPL_AI_MODEL_PATH && (DEFAULT_MODEL_FILE === MODEL_3B_Q4_FILE || DEFAULT_MODEL_FILE === MODEL_3B_FILE);
// Dual-Brain Q4_0: com o 3B como cérebro profundo, o 1.5B Q4_0 (12.3 tok/s decode, -224MB) vira o cérebro rápido do dia a dia
const FAST_MODEL_FILE = process.env.PPL_AI_FAST_MODEL_PATH || (DEEP_IS_3B
  ? (fs.existsSync(MODEL_1_5B_Q4_FILE) ? MODEL_1_5B_Q4_FILE : (fs.existsSync(MODEL_1_5B_FILE) ? MODEL_1_5B_FILE : path.join(__dirname, '../../papaleguas/data/models/papaleguas-lite-0.5b.pplmodel')))
  : path.join(__dirname, '../../papaleguas/data/models/papaleguas-lite-0.5b.pplmodel'));
const DUAL_BRAIN_ENABLED = process.env.PPL_AI_DUAL_BRAIN === '1' || (DEEP_IS_3B && process.env.PPL_AI_DUAL_BRAIN !== '0');
const COMPUTE_CONFIG_FILE = path.join(__dirname, '../../papaleguas/data/ai_compute_config.json');
const VALID_MODES = new Set(['eco', 'balanced', 'turbo', 'hybrid', 'ppl-pure']);
let externalStorage = null;
try { externalStorage = require('../../main/external-storage'); } catch (e) {}

function isLlmDisabled() {
  if (process.env.PPL_AI_DISABLE_LLM === '1') return true;
  try {
    if (fs.existsSync(COMPUTE_CONFIG_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(COMPUTE_CONFIG_FILE, 'utf8'));
      if (parsed && (parsed.llmDisabled === true || String(parsed.mode || '').toLowerCase() === 'ppl-pure')) {
        return true;
      }
    }
  } catch (e) {}
  return false;
}

function readSavedComputeMode() {
  try {
    if (fs.existsSync(COMPUTE_CONFIG_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(COMPUTE_CONFIG_FILE, 'utf8'));
      const m = String(parsed && parsed.mode || '').toLowerCase();
      if (VALID_MODES.has(m)) return m;
    }
  } catch (e) {}
  return 'balanced';
}

function saveComputeModeToDisk(mode) {
  try {
    fs.mkdirSync(path.dirname(COMPUTE_CONFIG_FILE), { recursive: true });
    const tmp = `${COMPUTE_CONFIG_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ mode, updatedAt: new Date().toISOString() }, null, 2), 'utf8');
    fs.renameSync(tmp, COMPUTE_CONFIG_FILE);
  } catch (e) {}
}

if (!isMainThread || isFastChild) {
  if (isFastChild) {
    const exitOnOrphan = () => { try { process.exit(0); } catch (e) {} };
    process.on('disconnect', exitOnOrphan);
    const orphanWatchTimer = setInterval(() => {
      if (!process.connected || process.ppid === 1) exitOnOrphan();
    }, 2500);
    if (typeof orphanWatchTimer.unref === 'function') orphanWatchTimer.unref();
  }
  let pplRuntime = null;
  let aiMod = null;
  let status = { moduleLoaded: false, modelLoaded: false, info: { loaded: false } };
  const abortView = (!isFastChild && workerData && workerData.abortSab instanceof SharedArrayBuffer)
    ? new Int32Array(workerData.abortSab)
    : null;
  let fastAbortFd = null;
  const fastAbortBuf = Buffer.allocUnsafe(4);
  if (isFastChild && process.env.PPL_FAST_ABORT_FILE) {
    try { fastAbortFd = fs.openSync(process.env.PPL_FAST_ABORT_FILE, 'r+'); } catch (e) { fastAbortFd = null; }
  }
  const isJobAborted = (jobId) => {
    if (!(jobId > 0)) return false;
    if (abortView) return Atomics.load(abortView, jobId & 15) === jobId;
    if (fastAbortFd !== null) {
      try {
        fs.readSync(fastAbortFd, fastAbortBuf, 0, 4, (jobId & 15) * 4);
        return fastAbortBuf.readInt32LE(0) === jobId;
      } catch (e) {}
    }
    return false;
  };
  const clearJobAbort = (jobId) => {
    if (!(jobId > 0)) return;
    if (abortView) {
      Atomics.compareExchange(abortView, jobId & 15, jobId, 0);
      return;
    }
    if (fastAbortFd !== null) {
      try {
        fs.readSync(fastAbortFd, fastAbortBuf, 0, 4, (jobId & 15) * 4);
        if (fastAbortBuf.readInt32LE(0) === jobId) {
          fastAbortBuf.writeInt32LE(0, 0);
          fs.writeSync(fastAbortFd, fastAbortBuf, 0, 4, (jobId & 15) * 4);
        }
      } catch (e) {}
    }
  };

  try {
    if (!isLlmDisabled()) {
      pplRuntime = require('../../papaleguas-lang/runtime');
      aiMod = pplRuntime.loadNativeModule('papaleguas_ai');
    }
    if (aiMod) {
      status.moduleLoaded = true;
      const baseModelPath = isFastChild ? FAST_MODEL_FILE : ((workerData && workerData.modelPath) || DEFAULT_MODEL_FILE);
      const modelPath = (externalStorage && typeof externalStorage.resolveModelFile === 'function')
        ? externalStorage.resolveModelFile(baseModelPath)
        : baseModelPath;
      if (modelPath && fs.existsSync(modelPath)) {
        const ok = Boolean(aiMod.load_model(modelPath));
        status.modelLoaded = ok && Boolean(aiMod.is_ready());
        try {
          status.info = JSON.parse(aiMod.get_model_info() || '{"loaded":false}');
        } catch (e) {}
        if (status.modelLoaded && typeof aiMod.set_profile === 'function') {
          let initialMode = isFastChild ? 'turbo' : ((workerData && workerData.computeMode) || readSavedComputeMode());
          // Modelos >= 1.5B/3B (dim >= 1536) ganham ~1.7-2x de velocidade em modo 'turbo' (usa todos os núcleos disponíveis)
          const modelDim = Number(status.info && status.info.dim) || 0;
          if (modelDim >= 1536 && initialMode === 'balanced' && !fs.existsSync(COMPUTE_CONFIG_FILE)) {
            initialMode = 'turbo';
          }
          try { aiMod.set_profile(initialMode); } catch (e) {}
          try {
            status.info = JSON.parse(aiMod.get_model_info() || '{"loaded":false}');
          } catch (e) {}
        }
      }
    }
  } catch (err) {
    status.error = err && err.message ? err.message : String(err);
  }

  parentPort.postMessage({ type: 'ready', status });

  // Pré-aquece o KV-cache do prompt de sistema APÓS sinalizar 'ready', sem bloquear requisições iniciais!
  if (status.modelLoaded && aiMod && typeof aiMod.stream_start === 'function') {
    setImmediate(() => {
      try {
        // Prefixo 100% idêntico ao PPL_NIARA_FIXED_SYSTEM em site-agent.js para garantir 100% de acerto no KV-Cache Prefix Reuse!
        const warmSys = '<|im_start|>system\nVocê é a Niara (Papaléguas PPL-AI), assistente nativa do navegador Papaléguas. Responda sempre em português do Brasil claro, preciso, direto e natural, sem repetir a pergunta nem inventar termos ou siglas. Use os fatos e a memória fornecida quando houver.<|im_end|>\n';
        aiMod.stream_start(warmSys, 1, 0.18, 0.84);
      } catch (e) {}
    });
  }

  parentPort.on('message', (msg) => {
    if (!msg || typeof msg !== 'object') return;
    const id = msg.id;

    if (msg.type === 'set_profile') {
      try {
        const mode = VALID_MODES.has(String(msg.mode || '').toLowerCase()) ? String(msg.mode).toLowerCase() : 'balanced';
        let resObj = { ok: false, profile: mode };
        if (aiMod && aiMod.is_ready() && typeof aiMod.set_profile === 'function') {
          resObj = JSON.parse(String(aiMod.set_profile(mode) || '{"ok":false}'));
          try { status.info = JSON.parse(aiMod.get_model_info() || '{}'); } catch (e) {}
        }
        parentPort.postMessage({ type: 'profile_updated', id, result: resObj, info: status.info });
      } catch (err) {
        parentPort.postMessage({ type: 'profile_updated', id, result: { ok: false, error: err && err.message ? err.message : String(err) }, info: status.info });
      }
      return;
    }

    if (msg.type === 'spec_start') {
      try {
        if (!aiMod || !aiMod.is_ready() || typeof aiMod.stream_start !== 'function') {
          parentPort.postMessage({ type: 'spec_ack', id, ok: false });
          return;
        }
        const prompt = String(msg.prompt || '').slice(0, 14000);
        const maxTokens = typeof msg.maxTokens === 'number' ? msg.maxTokens : 0;
        const temp = typeof msg.temperature === 'number' ? msg.temperature : 0.2;
        const topP = typeof msg.topP === 'number' ? msg.topP : 0.85;
        if (typeof aiMod.set_sampling === 'function') {
          const rp = typeof msg.repeatPenalty === 'number' ? msg.repeatPenalty : 1.06;
          const fp = typeof msg.freqPenalty === 'number' ? msg.freqPenalty : 0.03;
          const pp = typeof msg.presencePenalty === 'number' ? msg.presencePenalty : 0.0;
          const mp = typeof msg.minP === 'number' ? msg.minP : 0.06;
          const tk = typeof msg.topK === 'number' ? msg.topK : 36;
          try { aiMod.set_sampling(rp, fp, pp, mp, tk); } catch (e) {}
        }
        const started = Boolean(aiMod.stream_start(prompt, maxTokens, temp, topP));
        parentPort.postMessage({ type: 'spec_ack', id, ok: started });
      } catch (err) {
        parentPort.postMessage({ type: 'spec_ack', id, ok: false });
      }
      return;
    }

    if (msg.type === 'draft_propose') {
      try {
        const drafts = (aiMod && typeof aiMod.draft_propose === 'function')
          ? String(aiMod.draft_propose(Number(msg.k) || 3) || '')
          : '';
        parentPort.postMessage({ type: 'spec_ack', id, ok: true, drafts });
      } catch (err) {
        parentPort.postMessage({ type: 'spec_ack', id, ok: false, drafts: '' });
      }
      return;
    }

    if (msg.type === 'draft_sync') {
      try {
        const ok = (aiMod && typeof aiMod.draft_sync === 'function')
          ? Boolean(aiMod.draft_sync(Number(msg.m) || 0, Number(msg.k) || 0, Number(msg.last) || 0))
          : false;
        parentPort.postMessage({ type: 'spec_ack', id, ok });
      } catch (err) {
        parentPort.postMessage({ type: 'spec_ack', id, ok: false });
      }
      return;
    }

    if (msg.type === 'verify_drafts') {
      try {
        const raw = (aiMod && typeof aiMod.verify_drafts === 'function')
          ? String(aiMod.verify_drafts(String(msg.drafts || '')) || '')
          : '';
        let info = null;
        let tps = 0;
        if (raw.includes('"done":true')) {
          tps = Number((aiMod && aiMod.last_speed_tps && aiMod.last_speed_tps()) || 0);
          try { info = JSON.parse(aiMod.get_model_info() || '{}'); status.info = info; } catch (e) {}
        }
        parentPort.postMessage({ type: 'spec_ack', id, ok: Boolean(raw), raw, tps, info });
      } catch (err) {
        parentPort.postMessage({ type: 'spec_ack', id, ok: false, raw: '' });
      }
      return;
    }

    if (msg.type === 'stream') {
      try {
        if (!aiMod || !aiMod.is_ready() || typeof aiMod.stream_start !== 'function') {
          parentPort.postMessage({ type: 'result', id, ok: false, text: '', tps: 0 });
          return;
        }
        if (isJobAborted(id)) {
          clearJobAbort(id);
          parentPort.postMessage({ type: 'result', id, ok: false, aborted: true, text: '', tps: 0 });
          return;
        }
        const prompt = String(msg.prompt || '').slice(0, 14000);
        const maxTokens = typeof msg.maxTokens === 'number' ? msg.maxTokens : 0;
        const temp = typeof msg.temperature === 'number' ? msg.temperature : 0.42;
        const topP = typeof msg.topP === 'number' ? msg.topP : 0.86;
        if (typeof aiMod.set_sampling === 'function') {
          const rp = typeof msg.repeatPenalty === 'number' ? msg.repeatPenalty : 1.06;
          const fp = typeof msg.freqPenalty === 'number' ? msg.freqPenalty : 0.03;
          const pp = typeof msg.presencePenalty === 'number' ? msg.presencePenalty : 0.0;
          const mp = typeof msg.minP === 'number' ? msg.minP : 0.06;
          const tk = typeof msg.topK === 'number' ? msg.topK : 36;
          try { aiMod.set_sampling(rp, fp, pp, mp, tk); } catch (e) {}
        }
        const started = Boolean(aiMod.stream_start(prompt, maxTokens, temp, topP));
        if (!started) {
          clearJobAbort(id);
          parentPort.postMessage({ type: 'result', id, ok: false, text: '', tps: 0 });
          return;
        }
        let full = '';
        let repeatBreak = false;
        let aborted = false;
        for (;;) {
          if (isJobAborted(id)) {
            aborted = true;
            break;
          }
          const tok = String(aiMod.stream_next() || '');
          if (!tok) break;
          full += tok;
          if (msg.stopOnCodeFence && full.length >= 24 && (/```[^\n]*\n[\s\S]+?```/.test(full) || (msg.fenceAlreadyOpen && full.includes('```')))) {
            parentPort.postMessage({ type: 'token', id, token: tok });
            break;
          }
          if (full.length >= 48) {
            const tail = full.slice(-160);
            if (/(.{8,48})\1{2,}/.test(tail)) {
              repeatBreak = true;
              break;
            }
          }
          parentPort.postMessage({ type: 'token', id, token: tok });
        }
        if (aborted) {
          clearJobAbort(id);
          parentPort.postMessage({
            type: 'result',
            id,
            ok: false,
            aborted: true,
            text: '',
            tps: Number((aiMod && aiMod.last_speed_tps && aiMod.last_speed_tps()) || 0)
          });
          return;
        }
        if (repeatBreak) {
          full = full.replace(/(.{8,48})\1{1,}[\s\S]*$/, '').trim();
          const lastEnd = Math.max(full.lastIndexOf('.'), full.lastIndexOf('!'), full.lastIndexOf('?'));
          if (lastEnd > 30) full = full.slice(0, lastEnd + 1).trim();
        }
        let info = status.info;
        if (typeof aiMod.telemetry_bin === 'function') {
          try {
            const b = aiMod.telemetry_bin();
            if (b && b.byteLength >= 80) {
              const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
              info = Object.assign({}, info, {
                loaded: dv.getFloat64(0, true) >= 0.5,
                threads: Math.round(dv.getFloat64(8, true)),
                phys_cores: Math.round(dv.getFloat64(16, true)),
                logical_cores: Math.round(dv.getFloat64(24, true)),
                last_tps: Number(dv.getFloat64(32, true).toFixed(2)),
                total_tokens: Math.round(dv.getFloat64(40, true)),
                qprune_hits: Math.round(dv.getFloat64(48, true)),
                spec_accepted: Math.round(dv.getFloat64(56, true)),
                spec_drafted: Math.round(dv.getFloat64(64, true)),
                batch_prefill_tokens: Math.round(dv.getFloat64(72, true)),
                binaryBridge: true
              });
              // telemetry_bin não carrega os contadores de reuso de KV-cache: lê do JSON (<0,1ms)
              try {
                const kj = JSON.parse(aiMod.get_model_info() || '{}');
                info.kv_snap_hits = Number(kj.kv_snap_hits) || 0;
                info.kv_reused_toks = Number(kj.kv_reused_toks) || 0;
              } catch (e) {}
            }
          } catch (e) {}
        } else {
          try { info = JSON.parse(aiMod.get_model_info() || '{}'); } catch (e) {}
        }
        status.info = info;
        const clean = full.split(/<\|im_end\|>|<\|endoftext\|>|<\|im_start\|>/)[0].trim();
        parentPort.postMessage({
          type: 'result',
          id,
          ok: Boolean(clean),
          text: clean,
          loopBroken: repeatBreak,
          tps: Number(aiMod.last_speed_tps() || 0),
          info
        });
      } catch (err) {
        parentPort.postMessage({
          type: 'result',
          id,
          ok: false,
          text: '',
          error: err && err.message ? err.message : String(err)
        });
      }
      return;
    }

    if (msg.type === 'chat' || msg.type === 'raw') {
      try {
        if (!aiMod || !aiMod.is_ready()) {
          parentPort.postMessage({ type: 'result', id, ok: false, text: '', tps: 0 });
          return;
        }
        if (isJobAborted(id)) {
          clearJobAbort(id);
          parentPort.postMessage({ type: 'result', id, ok: false, aborted: true, text: '', tps: 0 });
          return;
        }
        let text = '';
        if (msg.type === 'raw') {
          if (typeof aiMod.set_sampling === 'function') {
            const rp = typeof msg.repeatPenalty === 'number' ? msg.repeatPenalty : 1.06;
            const fp = typeof msg.freqPenalty === 'number' ? msg.freqPenalty : 0.03;
            const pp = typeof msg.presencePenalty === 'number' ? msg.presencePenalty : 0.0;
            const mp = typeof msg.minP === 'number' ? msg.minP : 0.06;
            const tk = typeof msg.topK === 'number' ? msg.topK : 36;
            try { aiMod.set_sampling(rp, fp, pp, mp, tk); } catch (e) {}
          }
          text = String(
            aiMod.generate_raw(
              String(msg.prompt || '').slice(0, 14000),
              typeof msg.maxTokens === 'number' ? msg.maxTokens : 0,
              typeof msg.temperature === 'number' ? msg.temperature : 0.42,
              typeof msg.topP === 'number' ? msg.topP : 0.86
            ) || ''
          );
        } else {
          text = String(
            aiMod.chat_with_rag(
              String(msg.message || '').slice(0, 600),
              String(msg.ragContext || '').slice(0, 1200),
              typeof msg.maxTokens === 'number' ? msg.maxTokens : 0,
              typeof msg.temperature === 'number' ? msg.temperature : 0.65
            ) || ''
          );
        }
        text = text.split(/<\|im_end\|>|<\|endoftext\|>|<\|im_start\|>/)[0].trim();
        let info = status.info;
        if (typeof aiMod.telemetry_bin === 'function') {
          try {
            const b = aiMod.telemetry_bin();
            if (b && b.byteLength >= 80) {
              const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
              info = Object.assign({}, info, {
                loaded: dv.getFloat64(0, true) >= 0.5,
                threads: Math.round(dv.getFloat64(8, true)),
                phys_cores: Math.round(dv.getFloat64(16, true)),
                logical_cores: Math.round(dv.getFloat64(24, true)),
                last_tps: Number(dv.getFloat64(32, true).toFixed(2)),
                total_tokens: Math.round(dv.getFloat64(40, true)),
                qprune_hits: Math.round(dv.getFloat64(48, true)),
                spec_accepted: Math.round(dv.getFloat64(56, true)),
                spec_drafted: Math.round(dv.getFloat64(64, true)),
                batch_prefill_tokens: Math.round(dv.getFloat64(72, true)),
                binaryBridge: true
              });
              // telemetry_bin não carrega os contadores de reuso de KV-cache: lê do JSON (<0,1ms)
              try {
                const kj = JSON.parse(aiMod.get_model_info() || '{}');
                info.kv_snap_hits = Number(kj.kv_snap_hits) || 0;
                info.kv_reused_toks = Number(kj.kv_reused_toks) || 0;
              } catch (e) {}
            }
          } catch (e) {}
        } else {
          try { info = JSON.parse(aiMod.get_model_info() || '{}'); } catch (e) {}
        }
        status.info = info;
        parentPort.postMessage({
          type: 'result',
          id,
          ok: Boolean(text),
          text,
          tps: Number(aiMod.last_speed_tps() || 0),
          info
        });
      } catch (err) {
        parentPort.postMessage({
          type: 'result',
          id,
          ok: false,
          text: '',
          error: err && err.message ? err.message : String(err)
        });
      }
    }
  });
} else {
  let worker = null;
  let fastWorker = null;
  let currentComputeMode = readSavedComputeMode();
  let cachedStatus = { moduleLoaded: false, modelLoaded: false, info: { loaded: false } };
  let fastStatus = { moduleLoaded: false, modelLoaded: false, info: { loaded: false } };
  let reqSeq = 0;
  let lastUserChatAt = 0;
  let activeUserQuestions = 0;
  const pending = new Map();
  const abortSab = typeof SharedArrayBuffer === 'function' ? new SharedArrayBuffer(64) : null;
  const abortView = abortSab ? new Int32Array(abortSab) : null;
  let fastAbortPath = '';
  let fastAbortFd = null;
  const fastAbortWriteBuf = Buffer.allocUnsafe(4);

  function ensureFastAbortFile() {
    if (fastAbortFd !== null && fastAbortPath) return fastAbortPath;
    try {
      fastAbortPath = path.join(os.tmpdir(), `ppl_fast_abort_${process.pid}.bin`);
      fs.writeFileSync(fastAbortPath, Buffer.alloc(64));
      fastAbortFd = fs.openSync(fastAbortPath, 'r+');
      return fastAbortPath;
    } catch (e) {
      fastAbortPath = '';
      fastAbortFd = null;
      return '';
    }
  }

  function signalWorkerAbort(jobId, isFast) {
    if (!(jobId > 0)) return;
    if (!isFast && abortView) {
      Atomics.store(abortView, jobId & 15, jobId);
    } else if (isFast && fastAbortFd !== null) {
      try {
        fastAbortWriteBuf.writeInt32LE(jobId, 0);
        fs.writeSync(fastAbortFd, fastAbortWriteBuf, 0, 4, (jobId & 15) * 4);
      } catch (e) {}
    }
  }

  function finishPendingEntry(id, entry, resObj) {
    if (!entry || entry.done) return;
    entry.done = true;
    pending.delete(id);
    if (entry.timer) clearTimeout(entry.timer);
    if (typeof entry.cleanup === 'function') {
      try { entry.cleanup(); } catch (e) {}
    }
    entry.resolve(resObj);
  }

  function attachWorkerHandlers(w, isFast) {
    w.on('message', (msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'ready' && msg.status) {
        if (isFast) {
          fastStatus = msg.status;
        } else {
          cachedStatus = msg.status;
          // Sobe o cérebro rápido 0.5B logo após o 3B ficar pronto (Dual-Brain MoE sem disputar boot!)
          const tFast = setTimeout(() => ensureFastWorker(), 600);
          if (typeof tFast.unref === 'function') tFast.unref();
        }
        return;
      }
      if (msg.type === 'profile_updated') {
        if (msg.info) {
          if (isFast) fastStatus.info = msg.info;
          else cachedStatus.info = msg.info;
        }
        const entry = pending.get(msg.id);
        if (entry) {
          pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (typeof entry.cleanup === 'function') { try { entry.cleanup(); } catch (e) {} }
          entry.resolve(msg.result || { ok: true, profile: currentComputeMode });
        }
        return;
      }
      if (msg.type === 'token') {
        const entry = pending.get(msg.id);
        if (entry && !entry.done) {
          entry.partialText = (entry.partialText || '') + String(msg.token || '');
          if (entry.timer) clearTimeout(entry.timer);
          entry.timer = setTimeout(() => {
            signalWorkerAbort(msg.id, isFast);
            const partial = String(entry.partialText || '').split(/<\|im_end\|>|<\|endoftext\|>|<\|im_start\|>/)[0].trim();
            finishPendingEntry(msg.id, entry, { ok: Boolean(partial), text: partial, timeout: true, partial: Boolean(partial), brainUsed: entry.brainUsed || 'deep' });
          }, 25000);
          if (typeof entry.timer.unref === 'function') entry.timer.unref();
          if (typeof entry.onToken === 'function') {
            try { entry.onToken(msg.token); } catch (e) {}
          }
        }
        return;
      }
      if (msg.type === 'spec_ack') {
        if (msg.info && !isFast) cachedStatus.info = msg.info;
        const entry = pending.get(msg.id);
        if (entry) {
          finishPendingEntry(msg.id, entry, msg);
        }
        return;
      }
      if (msg.type === 'result') {
        if (msg.info) {
          if (isFast) fastStatus.info = msg.info;
          else cachedStatus.info = msg.info;
        }
        const entry = pending.get(msg.id);
        if (entry) {
          finishPendingEntry(msg.id, entry, Object.assign({}, msg, { brainUsed: entry.brainUsed || (isFast ? 'fast' : 'deep') }));
        }
      }
    });
    function resetWorkerRuntime(isFast) {
      if (isFast) {
        const prevFast = fastWorker;
        fastStatus = { moduleLoaded: false, modelLoaded: false, info: { loaded: false } };
        fastWorker = null;
        if (prevFast && typeof prevFast.kill === 'function') {
          try { prevFast.kill('SIGTERM'); } catch (e) {}
        }
      } else {
        cachedStatus = { moduleLoaded: false, modelLoaded: false, info: { loaded: false } };
        worker = null;
      }
      for (const [id, entry] of pending.entries()) {
        if ((isFast && entry.brainUsed === 'fast') || (!isFast && entry.brainUsed !== 'fast')) {
          finishPendingEntry(id, entry, { ok: false, text: '', brainUsed: entry.brainUsed || 'deep' });
        }
      }
    }
    w.on('error', () => resetWorkerRuntime(isFast));
    w.on('exit', () => resetWorkerRuntime(isFast));
  }

  function ensureFastWorker() {
    // Dual-Brain automático quando o cérebro profundo é o 3B (1.5B rápido); desligue com PPL_AI_DUAL_BRAIN=0
    if (isLlmDisabled() || isFastChild || !DUAL_BRAIN_ENABLED) return null;
    if (fastWorker) return fastWorker;
    try {
      if (!fs.existsSync(FAST_MODEL_FILE)) return null;
      // Evita duplicar se o arquivo rápido apontar para o mesmo modelo principal
      if (fs.existsSync(DEFAULT_MODEL_FILE) && fs.realpathSync(FAST_MODEL_FILE) === fs.realpathSync(DEFAULT_MODEL_FILE)) {
        return null;
      }
      // Processo filho isolado (fork): impede colisão do singleton C11 g_ppl_ai entre 0.5B e 3B!
      const abortFile = ensureFastAbortFile();
      fastWorker = fork(__filename, ['--fast-child'], {
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        env: Object.assign({}, process.env, {
          PPL_AI_DUAL_BRAIN: '0',
          PPL_FAST_ABORT_FILE: abortFile
        })
      });
      if (typeof fastWorker.unref === 'function') fastWorker.unref();
      attachWorkerHandlers(fastWorker, true);
    } catch (e) {
      fastWorker = null;
    }
    return fastWorker;
  }

  process.on('exit', () => {
    try { if (fastWorker) fastWorker.kill('SIGTERM'); } catch (e) {}
    try { if (fastAbortFd !== null) fs.closeSync(fastAbortFd); } catch (e) {}
    try { if (fastAbortPath) fs.unlinkSync(fastAbortPath); } catch (e) {}
  });

  function ensureWorker() {
    if (isLlmDisabled()) {
      cachedStatus = {
        moduleLoaded: true,
        modelLoaded: false,
        llmDisabled: true,
        info: { loaded: false, name: 'PPL + Quantum (Auto-Aprendizado Puro)', mode: 'ppl-pure' }
      };
      return null;
    }
    if (worker) return worker;
    try {
      worker = new Worker(__filename, {
        workerData: { modelPath: DEFAULT_MODEL_FILE, computeMode: currentComputeMode, abortSab }
      });
      if (typeof worker.unref === 'function') worker.unref();
      attachWorkerHandlers(worker, false);
    } catch (e) {
      worker = null;
    }
    return worker;
  }

  ensureWorker();

  function getComputeMode() {
    return currentComputeMode;
  }

  function setComputeMode(mode) {
    const clean = String(mode || '').toLowerCase().trim();
    const valid = VALID_MODES.has(clean) ? clean : 'balanced';
    currentComputeMode = valid;
    saveComputeModeToDisk(valid);
    const w = ensureWorker();
    if (!w) return Promise.resolve({ ok: true, profile: valid, pendingModel: true });
    const id = ++reqSeq;
    return new Promise((resolve) => {
      const entry = { resolve, timer: null, done: false, brainUsed: 'deep' };
      entry.timer = setTimeout(() => {
        finishPendingEntry(id, entry, { ok: true, profile: valid, queued: true });
      }, 4000);
      if (typeof entry.timer.unref === 'function') entry.timer.unref();
      pending.set(id, entry);
      w.postMessage({ type: 'set_profile', id, mode: valid });
    });
  }

  function hasFastBrain() {
    if (!fastWorker) ensureFastWorker();
    return Boolean(fastWorker && fastStatus && fastStatus.modelLoaded);
  }

  function isDeepGenerating() {
    for (const entry of pending.values()) {
      if (entry && entry.brainUsed !== 'fast') return true;
    }
    return false;
  }

  function getStatus() {
    ensureWorker();
    return Object.assign({}, cachedStatus, {
      computeMode: currentComputeMode,
      priorityPrimary: process.env.PPL_AI_PRIORITY !== '0',
      asyncWorker: true,
      streaming: true,
      dualBrain: Boolean(cachedStatus.modelLoaded && fastStatus.modelLoaded),
      fastBrain: {
        ready: Boolean(fastStatus && fastStatus.modelLoaded),
        info: (fastStatus && fastStatus.info) || { loaded: false }
      }
    });
  }

  function beginUserQuestion() {
    activeUserQuestions += 1;
    lastUserChatAt = Date.now();
  }

  function endUserQuestion() {
    activeUserQuestions = Math.max(0, activeUserQuestions - 1);
    lastUserChatAt = Date.now();
  }

  function hasActiveUserQuestion() {
    return activeUserQuestions > 0 || pending.size > 0;
  }

  function isBusy() {
    return pending.size > 0 || activeUserQuestions > 0;
  }

  function isUserRecentlyActive(windowMs = 30000) {
    if (activeUserQuestions > 0 || pending.size > 0) return true;
    return lastUserChatAt > 0 && (Date.now() - lastUserChatAt) < windowMs;
  }

  function dispatchJob(payload, options = {}) {
    const wantFast = options && options.brain === 'fast';
    const useFast = Boolean(wantFast && fastWorker && fastStatus && fastStatus.modelLoaded);
    const w = useFast ? fastWorker : ensureWorker();
    const isReady = useFast ? fastStatus.modelLoaded : cachedStatus.modelLoaded;
    const brainUsed = useFast ? 'fast' : 'deep';
    if (!w || !isReady) {
      return Promise.resolve({ ok: false, text: '', brainUsed });
    }
    const signal = options && options.signal;
    if (signal && signal.aborted) {
      return Promise.resolve({ ok: false, text: '', aborted: true, brainUsed });
    }
    if (options.source === 'learner') {
      if (activeUserQuestions > 0 || pending.size > 0 || isUserRecentlyActive(30000)) {
        return Promise.resolve({ ok: false, text: '', busy: true, brainUsed });
      }
    } else {
      lastUserChatAt = Date.now();
    }
    if (pending.size >= 6) {
      return Promise.resolve({ ok: false, text: '', busy: true, brainUsed });
    }
    const id = ++reqSeq;
    const timeoutMs = Number(options.timeoutMs) || 60000;
    return new Promise((resolve) => {
      const entry = { resolve, timer: null, onToken: options.onToken || null, partialText: '', brainUsed, done: false, cleanup: null };
      if (signal && typeof signal.addEventListener === 'function') {
        const onAbort = () => {
          signalWorkerAbort(id, useFast);
          const partial = String(entry.partialText || '').split(/<\|im_end\|>|<\|endoftext\|>|<\|im_start\|>/)[0].trim();
          finishPendingEntry(id, entry, { ok: false, text: partial, aborted: true, partial: Boolean(partial), brainUsed });
        };
        signal.addEventListener('abort', onAbort, { once: true });
        entry.cleanup = () => {
          try { signal.removeEventListener('abort', onAbort); } catch (e) {}
        };
      }
      entry.timer = setTimeout(() => {
        signalWorkerAbort(id, useFast);
        const partial = String(entry.partialText || '').split(/<\|im_end\|>|<\|endoftext\|>|<\|im_start\|>/)[0].trim();
        finishPendingEntry(id, entry, { ok: Boolean(partial), text: partial, timeout: true, partial: Boolean(partial), brainUsed });
      }, timeoutMs);
      if (typeof entry.timer.unref === 'function') entry.timer.unref();
      pending.set(id, entry);
      const jobMsg = Object.assign({}, payload, { id });
      if (useFast && typeof w.send === 'function') w.send(jobMsg);
      else w.postMessage(jobMsg);
    });
  }

  function generateChat(message, ragContext, options = {}) {
    return dispatchJob({
      type: 'chat',
      message: String(message || ''),
      ragContext: String(ragContext || ''),
      maxTokens: typeof options.maxTokens === 'number' ? options.maxTokens : 0,
      temperature: typeof options.temperature === 'number' ? options.temperature : 0.65
    }, options);
  }

  function generateRawPrompt(prompt, options = {}) {
    return dispatchJob({
      type: 'raw',
      prompt: String(prompt || ''),
      maxTokens: typeof options.maxTokens === 'number' ? options.maxTokens : 0,
      temperature: typeof options.temperature === 'number' ? options.temperature : 0.18,
      topP: typeof options.topP === 'number' ? options.topP : 0.84,
      repeatPenalty: typeof options.repeatPenalty === 'number' ? options.repeatPenalty : 1.06,
      freqPenalty: typeof options.freqPenalty === 'number' ? options.freqPenalty : 0.03,
      presencePenalty: typeof options.presencePenalty === 'number' ? options.presencePenalty : 0.0,
      minP: typeof options.minP === 'number' ? options.minP : 0.06,
      topK: typeof options.topK === 'number' ? options.topK : 36
    }, options);
  }

  function sendSpecRpc(w, isFast, msg, timeoutMs = 25000) {
    if (!w) return Promise.resolve({ ok: false });
    const id = ++reqSeq;
    return new Promise((resolve) => {
      const entry = { resolve, timer: null, brainUsed: isFast ? 'fast' : 'deep' };
      entry.timer = setTimeout(() => {
        pending.delete(id);
        resolve({ ok: false, timeout: true });
      }, timeoutMs);
      if (typeof entry.timer.unref === 'function') entry.timer.unref();
      pending.set(id, entry);
      const jobMsg = Object.assign({}, msg, { id });
      if (isFast && typeof w.send === 'function') w.send(jobMsg);
      else w.postMessage(jobMsg);
    });
  }

  let neuralSpecInFlight = false;

  async function streamSpeculative(payload, options = {}) {
    const deepW = ensureWorker();
    const fastW = fastWorker;
    if (!deepW || !fastW || !cachedStatus.modelLoaded || !fastStatus.modelLoaded) {
      return null;
    }
    neuralSpecInFlight = true;
    const t0 = Date.now();
    const deadline = t0 + (Number(options.timeoutMs) || 60000);
    const K = 3; // B = K+1 = 4 -> kernel AVX2 2-row x 4-batch sem spill de registrador!
    let full = '';
    let repeatBreak = false;
    let totalAccepted = 0;
    let totalDrafted = 0;
    let totalTokens = 0;
    let lastInfo = cachedStatus.info;
    let lastTps = 0;

    try {
      const [deepStart, fastStart] = await Promise.all([
        sendSpecRpc(deepW, false, Object.assign({}, payload, { type: 'spec_start' }), 35000),
        sendSpecRpc(fastW, true, Object.assign({}, payload, { type: 'spec_start', temperature: 0.0 }), 15000)
      ]);
      if (!deepStart || !deepStart.ok) return null;

      let useDraft = Boolean(fastStart && fastStart.ok);
      let rounds = 0;

      while (Date.now() < deadline) {
        if (options && options.signal && options.signal.aborted) break;
        let draftsCsv = '';
        let kDrafted = 0;
        if (useDraft) {
          const prop = await sendSpecRpc(fastW, true, { type: 'draft_propose', k: K }, 8000);
          if (prop && prop.ok && prop.drafts) {
            draftsCsv = prop.drafts;
            kDrafted = draftsCsv.split(',').filter(Boolean).length;
          } else {
            useDraft = false;
          }
        }

        const ver = await sendSpecRpc(deepW, false, { type: 'verify_drafts', drafts: draftsCsv }, 25000);
        if (!ver || !ver.ok || !ver.raw) break;
        let parsed = null;
        try { parsed = JSON.parse(ver.raw); } catch (e) { break; }
        if (!parsed) break;

        if (ver.info) lastInfo = ver.info;
        if (ver.tps) lastTps = ver.tps;

        const m = Number(parsed.m) || 0;
        const acc = Number(parsed.accepted) || 0;
        const dr = Number(parsed.drafted) || 0;
        totalTokens += m;
        totalAccepted += acc;
        totalDrafted += dr;
        rounds++;

        const chunk = String(parsed.text || '');
        if (chunk) {
          full += chunk;
          if (typeof options.onToken === 'function') {
            try { options.onToken(chunk); } catch (e) {}
          }
        }

        if (payload.stopOnCodeFence && full.length >= 24 && (/```[^\n]*\n[\s\S]+?```/.test(full) || (payload.fenceAlreadyOpen && full.includes('```')))) {
          break;
        }
        if (full.length >= 48) {
          const tail = full.slice(-160);
          if (/(.{8,48})\1{2,}/.test(tail)) {
            repeatBreak = true;
            break;
          }
        }
        if (parsed.done || m <= 0) break;

        // Guarda adaptativa: se 0.5B discordar demais do 3B (<25% após 4 rodadas), desliga draft nesse turno
        if (useDraft && rounds >= 4 && totalDrafted >= 12 && (totalAccepted / totalDrafted) < 0.25) {
          useDraft = false;
        }

        if (useDraft && parsed.last >= 0) {
          const synced = await sendSpecRpc(fastW, true, { type: 'draft_sync', m, k: kDrafted, last: parsed.last }, 5000);
          if (!synced || !synced.ok) useDraft = false;
        }
      }

      if (repeatBreak) {
        full = full.replace(/(.{8,48})\1{1,}[\s\S]*$/, '').trim();
        const lastEnd = Math.max(full.lastIndexOf('.'), full.lastIndexOf('!'), full.lastIndexOf('?'));
        if (lastEnd > 30) full = full.slice(0, lastEnd + 1).trim();
      }
      const clean = full.split(/<\|im_end\|>|<\|endoftext\|>|<\|im_start\|>/)[0].trim();
      const elapsedSec = Math.max(0.001, (Date.now() - t0) / 1000);
      const effectiveTps = lastTps || Number((totalTokens / elapsedSec).toFixed(2));
      return {
        ok: Boolean(clean),
        text: clean,
        loopBroken: repeatBreak,
        tps: effectiveTps,
        info: lastInfo,
        brainUsed: 'deep',
        neuralSpec: { accepted: totalAccepted, drafted: totalDrafted, rounds }
      };
    } catch (e) {
      return full ? { ok: true, text: full.trim(), brainUsed: 'deep' } : null;
    } finally {
      neuralSpecInFlight = false;
    }
  }

  function streamPrompt(prompt, options = {}) {
    const payload = {
      type: 'stream',
      prompt: String(prompt || ''),
      maxTokens: typeof options.maxTokens === 'number' ? options.maxTokens : 0,
      temperature: typeof options.temperature === 'number' ? options.temperature : 0.18,
      topP: typeof options.topP === 'number' ? options.topP : 0.84,
      repeatPenalty: typeof options.repeatPenalty === 'number' ? options.repeatPenalty : 1.06,
      freqPenalty: typeof options.freqPenalty === 'number' ? options.freqPenalty : 0.03,
      presencePenalty: typeof options.presencePenalty === 'number' ? options.presencePenalty : 0.0,
      minP: typeof options.minP === 'number' ? options.minP : 0.06,
      topK: typeof options.topK === 'number' ? options.topK : 36,
      stopOnCodeFence: Boolean(options.stopOnCodeFence),
      fenceAlreadyOpen: Boolean(options.fenceAlreadyOpen)
    };

    const wantDeep = !(options && options.brain === 'fast');
    // Neural SpecDec (0.5B draft + 3B batch) opt-in via PPL_AI_NEURAL_SPEC=1:
    // em CPUs 2C/4T o prefill duplo + batch B=4 empata com o 3B direto; fica pronto para CPUs 6C+ ou ativação manual.
    const canNeuralSpec = wantDeep
      && process.env.PPL_AI_NEURAL_SPEC === '1'
      && !neuralSpecInFlight
      && pending.size === 0
      && payload.temperature <= 0.45
      && cachedStatus && cachedStatus.modelLoaded
      && fastWorker && fastStatus && fastStatus.modelLoaded
      && options.source !== 'learner';

    if (canNeuralSpec) {
      lastUserChatAt = Date.now();
      return streamSpeculative(payload, options).then((res) => {
        if (res && res.ok) return res;
        return dispatchJob(payload, options);
      });
    }

    return dispatchJob(payload, options);
  }

  module.exports = {
    getStatus,
    hasFastBrain,
    isDeepGenerating,
    getComputeMode,
    setComputeMode,
    isBusy,
    beginUserQuestion,
    endUserQuestion,
    hasActiveUserQuestion,
    isUserRecentlyActive,
    generateChat,
    generateRawPrompt,
    streamPrompt
  };
}
