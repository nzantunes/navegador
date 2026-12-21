// =========================================================================
// PAPALÉGUAS - RECONHECIMENTO DE VOZ LOCAL (100% GRATUITO / ZERO API KEY)
// =========================================================================
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const WORKER_SCRIPT = path.join(__dirname, 'local-stt-worker.py');
const VENV_PYTHON = process.env.PPL_STT_PYTHON
  || path.join(os.homedir(), '.local', 'share', 'papaleguas-stt', 'bin', 'python');

let workerProc = null;
let workerReadyPromise = null;
let stdoutBuf = '';
let nextReqId = 1;
const pendingJobs = new Map();

function isAvailable() {
  try {
    return fs.existsSync(WORKER_SCRIPT) && fs.existsSync(VENV_PYTHON);
  } catch (e) {
    return false;
  }
}

function resetWorker(reason) {
  const errMsg = reason || 'Worker local STT encerrado';
  for (const [id, job] of pendingJobs.entries()) {
    clearTimeout(job.timer);
    try { job.resolve({ ok: false, error: errMsg }); } catch (e) {}
    pendingJobs.delete(id);
  }
  workerProc = null;
  workerReadyPromise = null;
  stdoutBuf = '';
}

function ensureWorkerReady() {
  if (workerProc && !workerProc.killed && workerReadyPromise) {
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

    const proc = spawn(VENV_PYTHON, [WORKER_SCRIPT], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: Object.assign({}, process.env, {
        PYTHONUNBUFFERED: '1',
        OMP_NUM_THREADS: '4'
      })
    });
    workerProc = proc;
    stdoutBuf = '';

    const bootTimer = setTimeout(() => {
      doneReady({ ok: false, error: 'Timeout ao inicializar motor local STT' });
    }, 45000);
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
          doneReady(msg.ready ? { ok: true, model: msg.model } : { ok: false, error: msg.error || 'Falha ao iniciar STT' });
          continue;
        }
        if (msg.id && pendingJobs.has(msg.id)) {
          const job = pendingJobs.get(msg.id);
          pendingJobs.delete(msg.id);
          clearTimeout(job.timer);
          job.resolve(msg);
        }
      }
    });

    proc.stderr.on('data', () => {
      // Silencia logs verbosos do ctranslate2/faster-whisper
    });

    proc.on('error', (err) => {
      clearTimeout(bootTimer);
      doneReady({ ok: false, error: err.message });
      if (workerProc === proc) resetWorker(err.message);
    });

    proc.on('exit', (code) => {
      clearTimeout(bootTimer);
      doneReady({ ok: false, error: `Worker STT saiu (${code})` });
      if (workerProc === proc) resetWorker(`Worker STT saiu (${code})`);
    });
  });

  return workerReadyPromise;
}

async function transcribe(audioBuffer, audioExt = 'webm', context = 'navegador') {
  if (!Buffer.isBuffer(audioBuffer) || audioBuffer.length < 300) {
    return { ok: true, text: '' };
  }
  const ready = await ensureWorkerReady();
  if (!ready || !ready.ok || !workerProc || !workerProc.stdin || workerProc.stdin.destroyed) {
    return { ok: false, error: (ready && ready.error) || 'Worker local STT indisponível' };
  }

  const safeExt = String(audioExt || 'webm').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'webm';
  const tmpFile = path.join(os.tmpdir(), `ppl_stt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${safeExt}`);
  try {
    fs.writeFileSync(tmpFile, audioBuffer);
  } catch (e) {
    return { ok: false, error: e.message };
  }

  const id = nextReqId++;
  try {
    return await new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingJobs.delete(id);
        resolve({ ok: false, error: 'Timeout na transcrição local' });
      }, 25000);
      if (timer.unref) timer.unref();
      pendingJobs.set(id, { resolve, timer });
      try {
        workerProc.stdin.write(JSON.stringify({ id, path: tmpFile, context: String(context || 'navegador') }) + '\n');
      } catch (writeErr) {
        clearTimeout(timer);
        pendingJobs.delete(id);
        resolve({ ok: false, error: writeErr.message });
      }
    });
  } finally {
    try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch (e) {}
  }
}

module.exports = {
  isAvailable,
  transcribe
};
