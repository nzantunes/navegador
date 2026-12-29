'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');

test.after(() => {
  setImmediate(() => process.exit(0));
});

function makeMockRes() {
  const res = new EventEmitter();
  res.writableEnded = false;
  res.headersSent = false;
  res.statusCode = 200;
  res.chunks = [];
  res.setHeader = () => {};
  res.writeHead = (code) => {
    res.statusCode = code;
    res.headersSent = true;
  };
  res.write = (chunk) => {
    res.chunks.push(String(chunk || ''));
    return true;
  };
  res.end = (chunk) => {
    if (chunk !== undefined) res.chunks.push(String(chunk || ''));
    res.writableEnded = true;
    res.emit('close');
  };
  return res;
}

function makeMockReq() {
  return { headers: { 'cf-ipcountry': 'BR', host: '127.0.0.1:8080' } };
}

async function waitFor(pred, timeoutMs = 2000) {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > timeoutMs) return false;
    await new Promise((r) => setTimeout(r, 15));
  }
  return true;
}

test('ppl-ai-worker abort signal e SharedArrayBuffer 16 slots sem colisao', async () => {
  const sab = new SharedArrayBuffer(64);
  const view = new Int32Array(sab);
  for (let id = 1; id <= 16; id++) {
    Atomics.store(view, id & 15, id);
  }
  for (let id = 1; id <= 16; id++) {
    assert.equal(Atomics.load(view, id & 15), id);
    assert.equal(Atomics.compareExchange(view, id & 15, id, 0), id);
    assert.equal(Atomics.load(view, id & 15), 0);
  }

  process.env.PPL_AI_DISABLE_LLM = '1';
  const workerPath = require.resolve('../niara/core/ppl-ai-worker');
  delete require.cache[workerPath];
  const workerMod = require(workerPath);
  const ac = new AbortController();
  ac.abort();
  const r = await workerMod.streamPrompt('teste', { signal: ac.signal });
  assert.equal(r.ok, false);
  assert.equal(r.aborted, undefined); // worker desativado retorna early por modelLoaded=false
});

test('site-agent aborta streamPrompt quando cliente desconecta antes do fim e preserva conclusao normal', async () => {
  process.env.PPL_AI_DISABLE_LLM = '1';
  const workerPath = require.resolve('../niara/core/ppl-ai-worker');
  const agentPath = require.resolve('../niara/core/site-agent');
  delete require.cache[workerPath];
  delete require.cache[agentPath];

  let endCalls = 0;
  let lastSignal = null;
  let resolvePendingGen = null;

  const stubWorker = {
    getStatus: () => ({ moduleLoaded: true, modelLoaded: true, info: { loaded: true, dim: 2048, quant: 'Q8_4' } }),
    hasFastBrain: () => false,
    isDeepGenerating: () => false,
    beginUserQuestion: () => {},
    endUserQuestion: () => { endCalls++; },
    generateRawPrompt: async () => ({ ok: true, text: 'ok' }),
    streamPrompt: (prompt, opts = {}) => new Promise((resolve) => {
      lastSignal = opts.signal || null;
      resolvePendingGen = resolve;
      if (opts.signal) {
        opts.signal.addEventListener('abort', () => {
          resolve({ ok: false, text: '', aborted: true, brainUsed: 'deep' });
        }, { once: true });
      }
    })
  };

  require.cache[workerPath] = {
    id: workerPath,
    filename: workerPath,
    loaded: true,
    exports: stubWorker
  };

  const siteAgent = require(agentPath);

  // 1) Desconexão prematura em /api/site-agent/stream deve abortar streamPrompt
  const resAbort = makeMockRes();
  const streamPromise = siteAgent.handleSiteAgentStream(makeMockReq(), resAbort, {
    message: 'Me de 3 dicas praticas para manter o foco nos estudos.',
    skipCache: true
  });
  assert.equal(await waitFor(() => Boolean(lastSignal)), true, 'streamPrompt deve receber AbortSignal');
  assert.equal(lastSignal.aborted, false);
  resAbort.emit('close');
  await streamPromise;
  assert.equal(lastSignal.aborted, true);
  assert.equal(endCalls, 1);
  assert.equal(resAbort.chunks.join('').includes('event: done'), false);

  // 2) Desconexão prematura em /api/site-agent (chat JSON) deve abortar runner
  endCalls = 0;
  lastSignal = null;
  const resChatAbort = makeMockRes();
  const chatPromise = siteAgent.handleSiteAgentChat(makeMockReq(), resChatAbort, {
    message: 'Me de 2 dicas praticas para manter a concentracao no trabalho.',
    skipCache: true
  });
  assert.equal(await waitFor(() => Boolean(lastSignal)), true, 'chat runner deve receber AbortSignal');
  assert.equal(lastSignal.aborted, false);
  resChatAbort.emit('close');
  await chatPromise;
  assert.equal(lastSignal.aborted, true);
  assert.equal(endCalls, 1);
  assert.equal(resChatAbort.writableEnded, false);

  // 3) Conclusão normal NÃO deve marcar signal.aborted=true
  endCalls = 0;
  lastSignal = null;
  resolvePendingGen = null;
  const resOk = makeMockRes();
  const okPromise = siteAgent.handleSiteAgentStream(makeMockReq(), resOk, {
    message: 'Me de 2 ideias simples para economizar energia em casa.',
    skipCache: true
  });
  assert.equal(await waitFor(() => Boolean(lastSignal && resolvePendingGen)), true);
  resolvePendingGen({ ok: true, text: 'Desligue aparelhos em standby e aproveite a luz natural durante o dia.', tps: 12.5, brainUsed: 'deep' });
  await okPromise;
  assert.equal(lastSignal.aborted, false);
  assert.equal(resOk.writableEnded, true);
  assert.equal(resOk.chunks.join('').includes('event: done'), true);
  assert.equal(endCalls, 1);
});

test('ppl-ai-worker reseta modelLoaded e drena pending quando worker emite exit inesperado', async () => {
  const EventEmitter2 = require('node:events');
  const workerThreads = require('node:worker_threads');
  const workerPath = require.resolve('../niara/core/ppl-ai-worker');
  const prevDisable = process.env.PPL_AI_DISABLE_LLM;
  const prevDual = process.env.PPL_AI_DUAL_BRAIN;
  const OrigWorker = workerThreads.Worker;

  const spawned = [];
  class FakeWorker extends EventEmitter2 {
    constructor() {
      super();
      this.posted = [];
      spawned.push(this);
    }
    postMessage(m) { this.posted.push(m); }
    unref() {}
  }

  try {
    delete process.env.PPL_AI_DISABLE_LLM;
    process.env.PPL_AI_DUAL_BRAIN = '0';
    workerThreads.Worker = FakeWorker;
    delete require.cache[workerPath];
    const mod = require(workerPath);
    assert.equal(spawned.length, 1);

    // Simula worker pronto e requisição em andamento
    spawned[0].emit('message', {
      type: 'ready',
      status: { moduleLoaded: true, modelLoaded: true, info: { loaded: true, dim: 2048 } }
    });
    assert.equal(mod.getStatus().modelLoaded, true);

    const pendingJob = mod.streamPrompt('Olá teste', { timeoutMs: 5000 });
    spawned[0].emit('exit', 137);
    const jobRes = await pendingJob;
    assert.equal(jobRes.ok, false);

    // getStatus() deve refletir modelLoaded=false enquanto o novo worker ainda está carregando
    assert.equal(mod.getStatus().modelLoaded, false);
    assert.equal(spawned.length, 2);
  } finally {
    workerThreads.Worker = OrigWorker;
    if (prevDisable === undefined) delete process.env.PPL_AI_DISABLE_LLM;
    else process.env.PPL_AI_DISABLE_LLM = prevDisable;
    if (prevDual === undefined) delete process.env.PPL_AI_DUAL_BRAIN;
    else process.env.PPL_AI_DUAL_BRAIN = prevDual;
    delete require.cache[workerPath];
  }
});

test('ppl-ai-worker --fast-child encerra ao desconectar do processo pai sem virar órfão', async () => {
  const { fork } = require('node:child_process');
  const path = require('node:path');
  const workerScript = path.resolve(__dirname, '../niara/core/ppl-ai-worker.js');
  const child = fork(workerScript, ['--fast-child'], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: Object.assign({}, process.env, { PPL_AI_DISABLE_LLM: '1', PPL_AI_DUAL_BRAIN: '0' })
  });

  const gotReady = await new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), 3000);
    child.once('message', (m) => {
      clearTimeout(t);
      resolve(Boolean(m && m.type === 'ready'));
    });
  });
  assert.equal(gotReady, true);

  const exited = new Promise((resolve) => {
    const t = setTimeout(() => resolve({ timedOut: true }), 3000);
    child.once('exit', (code, signal) => {
      clearTimeout(t);
      resolve({ timedOut: false, code, signal });
    });
  });
  child.disconnect();
  const exitRes = await exited;
  if (exitRes.timedOut) {
    try { child.kill('SIGKILL'); } catch (e) {}
  }
  assert.equal(exitRes.timedOut, false);
  assert.equal(exitRes.code, 0);
});
