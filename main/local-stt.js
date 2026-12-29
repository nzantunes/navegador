// =========================================================================
// PAPALÉGUAS - RECONHECIMENTO DE VOZ LOCAL (100% GRATUITO / ZERO API KEY)
// =========================================================================
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const DEFAULT_WORKER_SCRIPT = path.join(__dirname, 'local-stt-worker.py');
const DEFAULT_VENV_PYTHON = path.join(os.homedir(), '.local', 'share', 'papaleguas-stt', 'bin', 'python');
const MAX_STDOUT_BUF_BYTES = 262144;
const MAX_QUEUED_JOBS = 8;

let workerProc = null;
let workerReadyPromise = null;
let stdoutBuf = '';
let nextReqId = 1;
let consecutiveTimeouts = 0;
let queuedJobs = 0;
let jobQueue = Promise.resolve();
const pendingJobs = new Map();

function getWorkerScript() {
  return process.env.PPL_STT_WORKER_SCRIPT || DEFAULT_WORKER_SCRIPT;
}

function getPythonBin() {
  return process.env.PPL_STT_PYTHON || DEFAULT_VENV_PYTHON;
}

function getBootTimeoutMs() {
  const n = Number(process.env.PPL_STT_BOOT_TIMEOUT_MS);
  return Number.isFinite(n) && n >= 50 ? n : 45000;
}

function getJobTimeoutMs() {
  const n = Number(process.env.PPL_STT_JOB_TIMEOUT_MS);
  return Number.isFinite(n) && n >= 50 ? n : 25000;
}

function isAvailable() {
  try {
    return fs.existsSync(getWorkerScript()) && fs.existsSync(getPythonBin());
  } catch (e) {
    return false;
  }
}

function resetWorker(reason, targetProc = null) {
  if (targetProc && workerProc !== targetProc) return;
  const procToKill = workerProc;
  const errMsg = reason || 'Worker local STT encerrado';
  for (const [id, job] of pendingJobs.entries()) {
    clearTimeout(job.timer);
    try { job.resolve({ ok: false, error: errMsg }); } catch (e) {}
    pendingJobs.delete(id);
  }
  workerProc = null;
  workerReadyPromise = null;
  stdoutBuf = '';
  consecutiveTimeouts = 0;
  if (procToKill && procToKill.exitCode === null && procToKill.signalCode === null && !procToKill.killed) {
    try { procToKill.kill('SIGKILL'); } catch (e) {}
  }
}

function ensureWorkerReady() {
  if (
    workerProc &&
    workerProc.exitCode === null &&
    workerProc.signalCode === null &&
    !workerProc.killed &&
    workerReadyPromise
  ) {
    return workerReadyPromise;
  }
  if (!isAvailable()) {
    return Promise.resolve({ ok: false, error: 'Motor local STT não instalado' });
  }

  workerReadyPromise = new Promise((resolveReady) => {
    let settled = false;
    const doneReady = (res) => {
      if (settled) return;
      settled = true;
      resolveReady(res);
    };

    const proc = spawn(getPythonBin(), [getWorkerScript()], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: Object.assign({}, process.env, {
        PYTHONUNBUFFERED: '1',
        OMP_NUM_THREADS: '4'
      })
    });
    workerProc = proc;
    stdoutBuf = '';

    const bootTimer = setTimeout(() => {
      const msg = 'Timeout ao inicializar motor local STT';
      doneReady({ ok: false, error: msg });
      resetWorker(msg, proc);
    }, getBootTimeoutMs());
    if (bootTimer.unref) bootTimer.unref();

    proc.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      let nlIdx;
      while ((nlIdx = stdoutBuf.indexOf('\n')) !== -1) {
        const line = stdoutBuf.slice(0, nlIdx).trim();
        stdoutBuf = stdoutBuf.slice(nlIdx + 1);
        if (!line) continue;
        let msg = null;
        try { msg = JSON.parse(line); } catch (e) { continue; }
        if (typeof msg.ready === 'boolean') {
          clearTimeout(bootTimer);
          if (msg.ready) {
            doneReady({ ok: true, model: msg.model });
          } else {
            const errMsg = msg.error || 'Falha ao iniciar STT';
            doneReady({ ok: false, error: errMsg });
            resetWorker(errMsg, proc);
          }
          continue;
        }
        if (msg.id && pendingJobs.has(msg.id)) {
          const job = pendingJobs.get(msg.id);
          pendingJobs.delete(msg.id);
          clearTimeout(job.timer);
          consecutiveTimeouts = 0;
          job.resolve(msg);
        }
      }
      if (stdoutBuf.length > MAX_STDOUT_BUF_BYTES) {
        stdoutBuf = '';
      }
    });

    proc.stderr.on('data', () => {
      // Silencia logs verbosos do ctranslate2/faster-whisper
    });

    proc.on('error', (err) => {
      clearTimeout(bootTimer);
      doneReady({ ok: false, error: err.message });
      resetWorker(err.message, proc);
    });

    proc.on('exit', (code) => {
      clearTimeout(bootTimer);
      const errMsg = `Worker STT saiu (${code})`;
      doneReady({ ok: false, error: errMsg });
      resetWorker(errMsg, proc);
    });
  });

  return workerReadyPromise;
}

async function runTranscribeJob(audioBuffer, audioExt, context) {
  const ready = await ensureWorkerReady();
  if (!ready || !ready.ok || !workerProc || !workerProc.stdin || workerProc.stdin.destroyed) {
    return { ok: false, error: (ready && ready.error) || 'Worker local STT indisponível' };
  }

  const safeExt = String(audioExt || 'webm').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'webm';
  const tmpFile = path.join(os.tmpdir(), `ppl_stt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${safeExt}`);
  try {
    await fs.promises.writeFile(tmpFile, audioBuffer);
  } catch (e) {
    return { ok: false, error: e.message };
  }

  const activeProc = workerProc;
  const id = nextReqId++;
  try {
    return await new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingJobs.delete(id);
        consecutiveTimeouts += 1;
        if (consecutiveTimeouts >= 2) {
          resetWorker('Worker local STT travado (timeouts consecutivos)', activeProc);
        }
        resolve({ ok: false, error: 'Timeout na transcrição local' });
      }, getJobTimeoutMs());
      if (timer.unref) timer.unref();
      pendingJobs.set(id, { resolve, timer });
      try {
        if (!activeProc || activeProc !== workerProc || !activeProc.stdin || activeProc.stdin.destroyed) {
          clearTimeout(timer);
          pendingJobs.delete(id);
          resolve({ ok: false, error: 'Worker local STT indisponível' });
          return;
        }
        activeProc.stdin.write(JSON.stringify({ id, path: tmpFile, context: String(context || 'navegador') }) + '\n');
      } catch (writeErr) {
        clearTimeout(timer);
        pendingJobs.delete(id);
        resetWorker(writeErr.message, activeProc);
        resolve({ ok: false, error: writeErr.message });
      }
    });
  } finally {
    await fs.promises.unlink(tmpFile).catch(() => {});
  }
}

async function transcribe(audioBuffer, audioExt = 'webm', context = 'navegador') {
  if (!Buffer.isBuffer(audioBuffer) || audioBuffer.length < 300) {
    return { ok: true, text: '' };
  }
  if (queuedJobs >= MAX_QUEUED_JOBS) {
    return { ok: false, error: 'Fila de transcrição local cheia, tente novamente em instantes' };
  }
  queuedJobs += 1;
  const task = jobQueue.then(() => runTranscribeJob(audioBuffer, audioExt, context));
  jobQueue = task.catch(() => {});
  try {
    return await task;
  } finally {
    queuedJobs = Math.max(0, queuedJobs - 1);
  }
}

module.exports = {
  isAvailable,
  transcribe,
  resetWorker
};
