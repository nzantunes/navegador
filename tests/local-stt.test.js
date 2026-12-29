'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const localStt = require('../main/local-stt');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ppl-stt-test-'));
}

test('local-stt recupera automaticamente apos timeout de boot e recicla worker travado apos 2 timeouts', async (t) => {
  const dir = makeTempDir();
  const stateFile = path.join(dir, 'boot-count.txt');
  const mockWorker = path.join(dir, 'mock-worker.js');

  fs.writeFileSync(mockWorker, `
const fs = require('fs');
const readline = require('readline');
const stateFile = ${JSON.stringify(stateFile)};
let count = 0;
try { count = Number(fs.readFileSync(stateFile, 'utf8')) || 0; } catch (e) {}
count += 1;
fs.writeFileSync(stateFile, String(count));

if (count === 1) {
  // Simula boot travado na 1a tentativa (nao emite ready)
  setInterval(() => {}, 1000);
} else {
  process.stdout.write(JSON.stringify({ ready: true, model: 'mock-base' }) + '\\n');
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const req = JSON.parse(line);
    if (count === 2) {
      // Simula worker travando durante transcricoes na 2a instancia
      return;
    }
    process.stdout.write(JSON.stringify({ id: req.id, ok: true, text: 'ola mundo ' + req.context }) + '\\n');
  });
}
`, 'utf8');

  const prevPython = process.env.PPL_STT_PYTHON;
  const prevScript = process.env.PPL_STT_WORKER_SCRIPT;
  const prevBootMs = process.env.PPL_STT_BOOT_TIMEOUT_MS;
  const prevJobMs = process.env.PPL_STT_JOB_TIMEOUT_MS;

  process.env.PPL_STT_PYTHON = process.execPath;
  process.env.PPL_STT_WORKER_SCRIPT = mockWorker;
  process.env.PPL_STT_BOOT_TIMEOUT_MS = '2500';
  process.env.PPL_STT_JOB_TIMEOUT_MS = '350';

  t.after(() => {
    localStt.resetWorker('test cleanup');
    if (prevPython === undefined) delete process.env.PPL_STT_PYTHON; else process.env.PPL_STT_PYTHON = prevPython;
    if (prevScript === undefined) delete process.env.PPL_STT_WORKER_SCRIPT; else process.env.PPL_STT_WORKER_SCRIPT = prevScript;
    if (prevBootMs === undefined) delete process.env.PPL_STT_BOOT_TIMEOUT_MS; else process.env.PPL_STT_BOOT_TIMEOUT_MS = prevBootMs;
    if (prevJobMs === undefined) delete process.env.PPL_STT_JOB_TIMEOUT_MS; else process.env.PPL_STT_JOB_TIMEOUT_MS = prevJobMs;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const sampleAudio = Buffer.alloc(512, 1);

  // 1a tentativa: boot trava -> timeout -> worker deve ser encerrado e resetado
  const r1 = await localStt.transcribe(sampleAudio, 'webm', 'navegador');
  assert.equal(r1.ok, false);
  assert.match(r1.error, /Timeout/);

  // 2a e 3a tentativas: 2a instancia inicia, mas trava nos 2 jobs -> apos 2 timeouts consecutivos deve reciclar
  const r2 = await localStt.transcribe(sampleAudio, 'webm', 'navegador');
  assert.equal(r2.ok, false);
  assert.match(r2.error, /Timeout/);

  const r3 = await localStt.transcribe(sampleAudio, 'webm', 'navegador');
  assert.equal(r3.ok, false);
  assert.match(r3.error, /Timeout/);

  // 4a tentativa: nova instancia sobe limpa e responde com sucesso
  const r4 = await localStt.transcribe(sampleAudio, 'webm', 'musica');
  assert.equal(r4.ok, true);
  assert.equal(r4.text, 'ola mundo musica');
});

test('local-stt serializa chamadas concorrentes sem falso timeout e preserva arquivo ate resposta', async (t) => {
  const dir = makeTempDir();
  const mockWorker = path.join(dir, 'mock-serial-worker.js');

  fs.writeFileSync(mockWorker, `
const fs = require('fs');
const readline = require('readline');
process.stdout.write(JSON.stringify({ ready: true, model: 'mock-serial' }) + '\\n');
let queue = Promise.resolve();
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const req = JSON.parse(line);
  queue = queue.then(() => new Promise((resolve) => {
    setTimeout(() => {
      const exists = fs.existsSync(req.path);
      process.stdout.write(JSON.stringify({ id: req.id, ok: exists, text: exists ? ('ok:' + req.context) : 'missing_file' }) + '\\n');
      resolve();
    }, 180);
  }));
});
`, 'utf8');

  const prevPython = process.env.PPL_STT_PYTHON;
  const prevScript = process.env.PPL_STT_WORKER_SCRIPT;
  const prevBootMs = process.env.PPL_STT_BOOT_TIMEOUT_MS;
  const prevJobMs = process.env.PPL_STT_JOB_TIMEOUT_MS;

  process.env.PPL_STT_PYTHON = process.execPath;
  process.env.PPL_STT_WORKER_SCRIPT = mockWorker;
  process.env.PPL_STT_BOOT_TIMEOUT_MS = '2500';
  process.env.PPL_STT_JOB_TIMEOUT_MS = '300';

  t.after(() => {
    localStt.resetWorker('test cleanup');
    if (prevPython === undefined) delete process.env.PPL_STT_PYTHON; else process.env.PPL_STT_PYTHON = prevPython;
    if (prevScript === undefined) delete process.env.PPL_STT_WORKER_SCRIPT; else process.env.PPL_STT_WORKER_SCRIPT = prevScript;
    if (prevBootMs === undefined) delete process.env.PPL_STT_BOOT_TIMEOUT_MS; else process.env.PPL_STT_BOOT_TIMEOUT_MS = prevBootMs;
    if (prevJobMs === undefined) delete process.env.PPL_STT_JOB_TIMEOUT_MS; else process.env.PPL_STT_JOB_TIMEOUT_MS = prevJobMs;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const sampleAudio = Buffer.alloc(512, 2);
  // 3 chamadas de 180ms concorrentes somariam 540ms (>300ms) sem fila; serializadas todas passam com arquivo presente
  const [a, b, c] = await Promise.all([
    localStt.transcribe(sampleAudio, 'webm', 'c1'),
    localStt.transcribe(sampleAudio, 'webm', 'c2'),
    localStt.transcribe(sampleAudio, 'webm', 'c3')
  ]);
  assert.equal(a.ok, true);
  assert.equal(a.text, 'ok:c1');
  assert.equal(b.ok, true);
  assert.equal(b.text, 'ok:c2');
  assert.equal(c.ok, true);
  assert.equal(c.text, 'ok:c3');
});
