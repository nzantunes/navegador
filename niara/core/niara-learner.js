'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const { swallowed } = require('../../main/logger');

let pplRuntime = null;
try { pplRuntime = require('../../papaleguas-lang/runtime'); } catch (e) {}
let pplAiWorker = null;
try { pplAiWorker = require('./ppl-ai-worker'); } catch (e) {}
let niaraConcepts = null;
try { niaraConcepts = require('./niara-concepts'); } catch (e) {}
let niaraI18n = null;
try { niaraI18n = require('./niara-i18n'); } catch (e) {}
let pplSearchWorker = null;
try { pplSearchWorker = require('../../main/ppl-search-worker'); } catch (e) {}
let externalStorage = null;
try { externalStorage = require('../../main/external-storage'); } catch (e) {}
let nativeCore = null;
try { nativeCore = require('../../main/native-core'); } catch (e) {}
let pplReasoning = null;
try { pplReasoning = require('./ppl-reasoning'); } catch (e) {}

const DATA_DIR = path.join(__dirname, '../../papaleguas/data');
const MEMORY_FILE = path.join(DATA_DIR, 'niara_memory.json');
const MEMORY_PPLZ_FILE = path.join(DATA_DIR, 'niara_memory.pplz');
const ARCHIVE_FILE = path.join(DATA_DIR, 'niara_memory_archive.ndjson');
const PPL_MEM_FILE = path.join(DATA_DIR, 'papaleguas_memory.pplmem');
const HOT_RAM_ENTRIES = 50000;                // Janela quente em RAM (50k); excedente vai para arquivo ilimitado em disco sem perda!
const MAX_CRAWL_DEPTH = 4;                    // Evita loops infinitos em sites de estatísticas (ex: depth 58)
const WINDOW_24H_MS = 24 * 60 * 60 * 1000;    // Janela estrita de 24 horas para conteúdo recente
const CONTINUOUS_GAP_MS = 5 * 60 * 1000;      // 5 min entre ciclos (leve 24/7, sem aquecer CPU nem desperdiçar rede)
const USER_PRIORITY_PAUSE_MS = 20000;         // Se houver usuário conversando no chat, aguarda 20s para nunca travar o chat

// Trilha priorizada de auto-estudo: queries concisas (2-3 palavras) que rendem notícias reais 24h
// e títulos exatos da Wikipédia PT para evergreen (IA, PLN, Segurança, Privacidade, Ciência e Economia).
const STUDY_TOPICS = [
  { topic: 'inteligência artificial', kind: 'news' },
  { topic: 'Processamento de linguagem natural', kind: 'evergreen' },
  { topic: 'cibersegurança privacidade', kind: 'news' },
  { topic: 'Aprendizado de máquina', kind: 'evergreen' },
  { topic: 'Segurança de computadores', kind: 'evergreen' },
  { topic: 'Linux open source', kind: 'news' },
  { topic: 'Criptografia', kind: 'evergreen' },
  { topic: 'ciência tecnologia', kind: 'news' },
  { topic: 'Rede neural artificial', kind: 'evergreen' },
  { topic: 'robótica chips', kind: 'news' },
  { topic: 'Tor (rede de anonimato)', kind: 'evergreen' },
  { topic: 'economia Brasil inflação', kind: 'news' },
  { topic: 'saúde medicina pesquisa', kind: 'news' },
  { topic: 'Computação quântica', kind: 'evergreen' },
  { topic: 'principais notícias Brasil', kind: 'news' }
];

// Domínios de agregadores de PDF/SEO/redes sociais bloqueados antes de entrar na memória .pplmem
const SEO_JUNK_HOST_RE = /(?:scribd\.com|studocu\.com|passeidireto\.com|brainly\.|docplayer\.|slideplayer\.|slideshare\.net|coursehero\.com|academia\.edu|pinterest\.|tiktok\.com|instagram\.com|facebook\.com|kwai\.com|issuu\.com|calameo\.com)/i;
const SEO_PIPE_SPAM_RE = /\|\s*(?:PDF|Download|Baixar|Scribd|PPTX?|DOCX?|Slides?)\b/i;

let memory = {
  version: 1,
  totalLearned: 0,
  archivedCount: 0,
  studyCycles: 0,
  lastStudiedAt: null,
  lastTopic: null,
  lastChoice24h: null,
  entries: [],
  activityLog: [],
  crawlFrontier: [],
  visitedUrls: [],
  webNavStats: {
    pagesCrawled: 0,
    sublinksDiscovered: 0,
    sublinksFollowed: 0,
    lastCrawledAt: null,
    lastUrl: null,
    recentTrail: []
  }
};

const AUTONOMOUS_WEB_SEEDS = [
  // Notícias e jornalismo aberto (sem paywall)
  { url: 'https://g1.globo.com/', topic: 'notícias Brasil hoje' },
  { url: 'https://g1.globo.com/tecnologia/', topic: 'tecnologia e inovação' },
  { url: 'https://g1.globo.com/ciencia/', topic: 'ciência e descobertas' },
  { url: 'https://g1.globo.com/economia/', topic: 'economia Brasil' },
  { url: 'https://g1.globo.com/saude/', topic: 'saúde e medicina' },
  { url: 'https://agenciabrasil.ebc.com.br/geral', topic: 'notícias Brasil hoje' },
  { url: 'https://agenciabrasil.ebc.com.br/economia', topic: 'economia Brasil' },
  { url: 'https://www.bbc.com/portuguese', topic: 'mundo e análises' },
  { url: 'https://www.bbc.com/portuguese/topics/c340q430z4vt', topic: 'ciência e saúde' },
  { url: 'https://www.cnnbrasil.com.br/', topic: 'notícias Brasil hoje' },
  // Dados oficiais & Ciência brasileira
  { url: 'https://agenciadenoticias.ibge.gov.br/', topic: 'dados IBGE e economia Brasil' },
  { url: 'https://revistapesquisa.fapesp.br/', topic: 'ciência e pesquisa Brasil' },
  // Enciclopédia & Educação PT-BR (conhecimento duradouro de alta qualidade)
  { url: 'https://pt.wikipedia.org/wiki/Portal:Eventos_atuais', topic: 'eventos atuais mundo' },
  { url: 'https://pt.wikipedia.org/wiki/Wikip%C3%A9dia:Artigos_destacados', topic: 'enciclopédia conhecimento geral' },
  { url: 'https://www.todamateria.com.br/', topic: 'educação ciência e história' },
  { url: 'https://brasilescola.uol.com.br/', topic: 'educação ciência e história' },
  // Tecnologia, IA, PLN, Segurança Cibernética & Programação confiável
  { url: 'https://tecnoblog.net/', topic: 'tecnologia e inovação' },
  { url: 'https://canaltech.com.br/', topic: 'tecnologia inteligência artificial' },
  { url: 'https://developer.mozilla.org/pt-BR/docs/Web', topic: 'programação e desenvolvimento web' },
  { url: 'https://www.cert.br/', topic: 'segurança cibernética Brasil CERT' },
  { url: 'https://pt.wikipedia.org/wiki/Processamento_de_linguagem_natural', topic: 'processamento de linguagem natural PLN' },
  { url: 'https://pt.wikipedia.org/wiki/Seguran%C3%A7a_de_computadores', topic: 'segurança cibernética defensiva' },
  { url: 'https://pt.wikipedia.org/wiki/Transformador_(modelo_de_aprendizado_de_m%C3%A1quina)', topic: 'arquitetura transformer e LLMs' },
  { url: 'https://owasp.org/www-project-top-ten/', topic: 'segurança web OWASP', lang: 'en' },
  { url: 'https://huggingface.co/blog', topic: 'open source AI and NLP research', lang: 'en' },
  { url: 'https://www.bleepingcomputer.com/', topic: 'cybersecurity news and defense', lang: 'en' },
  { url: 'https://drauziovarella.uol.com.br/', topic: 'saúde e medicina' },
  // Fontes internacionais abertas para aprendizado multilíngue contínuo (EN, ES, DE, FR, IT)
  // English (US / UK / Global)
  { url: 'https://www.bbc.com/news', topic: 'world news today', lang: 'en' },
  { url: 'https://www.bbc.com/news/technology', topic: 'technology and AI', lang: 'en' },
  { url: 'https://www.bbc.com/news/science_and_environment', topic: 'science and space', lang: 'en' },
  { url: 'https://apnews.com/', topic: 'world news today', lang: 'en' },
  { url: 'https://www.npr.org/sections/news/', topic: 'world news today', lang: 'en' },
  { url: 'https://www.theguardian.com/international', topic: 'world news analysis', lang: 'en' },
  { url: 'https://arstechnica.com/', topic: 'technology and science', lang: 'en' },
  { url: 'https://techcrunch.com/', topic: 'startups and AI technology', lang: 'en' },
  { url: 'https://www.nasa.gov/news/all-news/', topic: 'space and astronomy', lang: 'en' },
  { url: 'https://en.wikipedia.org/wiki/Portal:Current_events', topic: 'current world events', lang: 'en' },
  // Español (España / Latinoamérica)
  { url: 'https://www.bbc.com/mundo', topic: 'noticias del mundo hoy', lang: 'es' },
  { url: 'https://www.dw.com/es/temas/s-30684', topic: 'noticias internacionales', lang: 'es' },
  { url: 'https://www.france24.com/es/', topic: 'actualidad mundial', lang: 'es' },
  { url: 'https://www.xataka.com/', topic: 'tecnología e inteligencia artificial', lang: 'es' },
  { url: 'https://es.wikipedia.org/wiki/Portal:Actualidad', topic: 'actualidad enciclopedia', lang: 'es' },
  // Deutsch (Deutschland / DACH)
  { url: 'https://www.dw.com/de/themen/s-9077', topic: 'nachrichten heute', lang: 'de' },
  { url: 'https://www.tagesschau.de/', topic: 'aktuelle nachrichten deutschland', lang: 'de' },
  { url: 'https://www.heise.de/', topic: 'technologie und ki', lang: 'de' },
  { url: 'https://de.wikipedia.org/wiki/Wikipedia:Hauptseite', topic: 'wissen enzyklopädie', lang: 'de' },
  // Français (France / Francophonie)
  { url: 'https://www.france24.com/fr/', topic: 'actualités monde', lang: 'fr' },
  { url: 'https://www.rfi.fr/fr/', topic: 'actualités internationales', lang: 'fr' },
  { url: 'https://www.futura-sciences.com/', topic: 'sciences et technologie', lang: 'fr' },
  { url: 'https://fr.wikipedia.org/wiki/Portail:Actualit%C3%A9', topic: 'actualités encyclopédie', lang: 'fr' },
  // Italiano (Italia)
  { url: 'https://www.ansa.it/', topic: 'notizie oggi italia', lang: 'it' },
  { url: 'https://www.rainews.it/', topic: 'ultime notizie mondo', lang: 'it' },
  { url: 'https://www.ilpost.it/', topic: 'approfondimenti e notizie', lang: 'it' },
  { url: 'https://it.wikipedia.org/wiki/Portale:Attualit%C3%A0', topic: 'attualità enciclopedia', lang: 'it' }
];
const MAX_FRONTIER_URLS = 320;
const MAX_VISITED_URLS = 600;
const MAX_RECENT_TRAIL = 30;

function pushActivityLog(entry) {
  if (!Array.isArray(memory.activityLog)) memory.activityLog = [];
  memory.activityLog.push(Object.assign({ at: new Date().toISOString() }, entry));
  if (memory.activityLog.length > 40) {
    memory.activityLog = memory.activityLog.slice(-40);
  }
}

let saveTimer = null;
let pplMemSaveTimer = null;
let pplMemDirty = false;
let saveInFlight = false;
let saveQueued = false;
let studyTimer = null;
let studyIndex = 0;
let isStudying = false;
let existingKeysCache = null;
let qualityMapCache = null;
let qualityMapBuiltAt = 0;

function invalidateQualityMap() {
  qualityMapCache = null;
  qualityMapBuiltAt = 0;
}

function buildMemoryDedupeKey(rawText) {
  const body = decodeHtmlEntities(String(rawText || '').replace(/\|\s*Fonte:\s*https?:\/\/\S+/gi, ''));
  return normalizeText(body).slice(0, 96);
}

function rebuildExistingKeysCache() {
  existingKeysCache = new Set();
  for (const e of memory.entries) {
    if (!e || !e.text) continue;
    const k = buildMemoryDedupeKey(e.text);
    if (k) existingKeysCache.add(k);
  }
}

function getBm25Ppl() {
  try { return pplRuntime ? pplRuntime.loadNativeModule('bm25_engine') : null; } catch (e) { return null; }
}

function getAiMemPpl() {
  try {
    const mod = pplRuntime ? pplRuntime.loadNativeModule('papaleguas_ai') : null;
    return (mod && typeof mod.mem_add === 'function' && typeof mod.mem_recall === 'function') ? mod : null;
  } catch (e) { return null; }
}

function getPplCompressPpl() {
  try {
    const mod = pplRuntime ? pplRuntime.loadNativeModule('ppl_compress') : null;
    return (mod && typeof mod.write_file === 'function' && typeof mod.read_file === 'function') ? mod : null;
  } catch (e) { return null; }
}

let pplMemSynced = false;
function syncToNativePplMemory() {
  const aiMem = getAiMemPpl();
  if (!aiMem) return;
  try {
    if (!pplMemSynced) {
      pplMemSynced = true;
      const hasFile = fs.existsSync(PPL_MEM_FILE);
      if (hasFile) {
        aiMem.mem_load(PPL_MEM_FILE);
      }
      // Reconcilia entradas ativas de memory.entries com a memória nativa .pplmem (dedupe FNV1a em C11 ~1ms/100 itens)
      if (Array.isArray(memory.entries) && memory.entries.length > 0) {
        let addedFromEntries = 0;
        for (const e of memory.entries) {
          if (!e || !e.text || isNoiseEntryCached(e)) continue;
          if (aiMem.mem_add(e.topic || '', e.text)) {
            addedFromEntries++;
          }
        }
        if (addedFromEntries > 0) {
          pplMemDirty = true;
          schedulePplMemSave(15000);
        }
      }
    }
  } catch (e) {}
}

function normalizeText(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeWords(s) {
  const stop = new Set(['de', 'da', 'do', 'das', 'dos', 'em', 'no', 'na', 'nos', 'nas', 'um', 'uma', 'os', 'as', 'o', 'a', 'e', 'ou', 'que', 'para', 'com', 'por', 'como', 'qual', 'quais', 'quem', 'onde', 'quando', 'sobre', 'mais', 'muito', 'seu', 'sua', 'voce', 'niara', 'me', 'te', 'se']);
  return normalizeText(s)
    .split(' ')
    .filter((w) => w.length >= 3 && !stop.has(w));
}

function loadMemory() {
  try {
    let rawJson = '';
    const zMod = getPplCompressPpl();
    if (zMod && fs.existsSync(MEMORY_PPLZ_FILE)) {
      try {
        rawJson = String(zMod.read_file(MEMORY_PPLZ_FILE) || '');
      } catch (e) { rawJson = ''; }
    }
    if (!rawJson && fs.existsSync(MEMORY_FILE)) {
      rawJson = fs.readFileSync(MEMORY_FILE, 'utf8');
    }
    if (rawJson) {
      const parsed = JSON.parse(rawJson);
      if (parsed && Array.isArray(parsed.entries)) {
        memory = Object.assign(memory, parsed);
        if (!Array.isArray(memory.crawlFrontier)) memory.crawlFrontier = [];
        if (!Array.isArray(memory.visitedUrls)) memory.visitedUrls = [];
        if (!memory.webNavStats || typeof memory.webNavStats !== 'object') {
          memory.webNavStats = { pagesCrawled: 0, sublinksDiscovered: 0, sublinksFollowed: 0, lastCrawledAt: null, lastUrl: null, recentTrail: [] };
        }
        if (!Array.isArray(memory.webNavStats.recentTrail)) memory.webNavStats.recentTrail = [];
        // Sincroniza contagem exata do arquivo histórico ilimitado em disco (niara_memory_archive.ndjson)
        try {
          if (fs.existsSync(ARCHIVE_FILE)) {
            const rawArc = fs.readFileSync(ARCHIVE_FILE, 'utf8');
            const arcLines = rawArc ? rawArc.split('\n').filter(Boolean).length : 0;
            if (arcLines > Number(memory.archivedCount || 0)) {
              memory.archivedCount = arcLines;
            }
          }
        } catch (e) {}
        if (pruneMemory() > 0) scheduleSave();
        invalidateQualityMap();
      }
    }
  } catch (e) {
    swallowed(e, 'niaraLearner:loadMemory');
  }
}

const { Worker } = require('worker_threads');

// Proteção térmica automática 24/7 para o learner leve (RSS/Wikipédia): pausa se CPU >= 80°C
// e retoma quando esfriar para <= 76°C (histerese), reservando 100% da CPU sob carga crítica.
const THERMAL_PAUSE_C = Number(process.env.PPL_THERMAL_PAUSE_C) || 80;
const THERMAL_RESUME_C = THERMAL_PAUSE_C - 4;
let _thermalCache = { ts: 0, tempC: 0, paused: false };

function readCpuTempC() {
  const now = Date.now();
  if ((now - _thermalCache.ts) < 15000) return _thermalCache.tempC;
  let maxC = 0;
  try {
    for (let i = 0; i < 6; i++) {
      const p = `/sys/class/thermal/thermal_zone${i}/temp`;
      if (!fs.existsSync(p)) continue;
      const raw = Number(fs.readFileSync(p, 'utf8').trim());
      const c = raw > 1000 ? raw / 1000 : raw;
      if (Number.isFinite(c) && c > 15 && c < 120 && c > maxC) maxC = c;
    }
  } catch (e) {}
  _thermalCache.ts = now;
  _thermalCache.tempC = Math.round(maxC * 10) / 10;
  if (_thermalCache.tempC >= THERMAL_PAUSE_C) _thermalCache.paused = true;
  else if (_thermalCache.tempC > 0 && _thermalCache.tempC <= THERMAL_RESUME_C) _thermalCache.paused = false;
  return _thermalCache.tempC;
}

function isThermalThrottleActive() {
  readCpuTempC();
  return Boolean(_thermalCache.paused);
}

function isUserChatPriorityActive() {
  if (isThermalThrottleActive()) return true;
  if (global.__plLastHttpActivityAt && (Date.now() - global.__plLastHttpActivityAt) < 90000) return true;
  if (!pplAiWorker) return false;
  if (typeof pplAiWorker.hasActiveUserQuestion === 'function' && pplAiWorker.hasActiveUserQuestion()) return true;
  if (typeof pplAiWorker.isUserRecentlyActive === 'function' && pplAiWorker.isUserRecentlyActive(60000)) return true;
  return false;
}

function writePplzInWorker(filePath, payloadStr) {
  return new Promise((resolve) => {
    try {
      const runtimePath = path.resolve(__dirname, '../../papaleguas-lang/runtime');
      const workerCode = `
        const { parentPort, workerData } = require('worker_threads');
        try {
          const rt = require(workerData.runtimePath);
          const zMod = rt && typeof rt.loadNativeModule === 'function' ? rt.loadNativeModule('ppl_compress') : null;
          if (zMod && typeof zMod.write_file === 'function') {
            const zr = JSON.parse(String(zMod.write_file(workerData.filePath, workerData.payloadStr) || '{}'));
            parentPort.postMessage({ ok: Boolean(zr && zr.ok) });
          } else {
            parentPort.postMessage({ ok: false });
          }
        } catch (e) {
          parentPort.postMessage({ ok: false, err: String(e && e.message || e) });
        }
      `;
      const w = new Worker(workerCode, {
        eval: true,
        workerData: { runtimePath, filePath, payloadStr }
      });
      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(t);
        resolve(val);
      };
      const t = setTimeout(() => {
        try { w.terminate(); } catch (e) {}
        done(false);
      }, 45000);
      if (t.unref) t.unref();
      w.on('message', (msg) => done(Boolean(msg && msg.ok)));
      w.on('error', () => done(false));
      w.on('exit', () => done(false));
    } catch (e) {
      resolve(false);
    }
  });
}

function schedulePplMemSave(delayMs = 180000) {
  if (pplMemSaveTimer) return;
  const wait = Math.max(5000, Number(delayMs) || 180000);
  pplMemSaveTimer = setTimeout(() => {
    pplMemSaveTimer = null;
    if (isUserChatPriorityActive()) {
      schedulePplMemSave(60000);
      return;
    }
    const aiMem = getAiMemPpl();
    if (aiMem) {
      try {
        if (aiMem.mem_save(PPL_MEM_FILE)) {
          pplMemDirty = false;
          if (externalStorage) externalStorage.mirrorFileToExternal(PPL_MEM_FILE, 'memory');
        }
      } catch (e) {}
    }
  }, wait);
  if (pplMemSaveTimer.unref) pplMemSaveTimer.unref();
}

function flushMemorySync() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const payload = JSON.stringify(memory);
    const zMod = getPplCompressPpl();
    let wrotePplz = false;
    if (zMod) {
      try {
        const zr = JSON.parse(String(zMod.write_file(MEMORY_PPLZ_FILE, payload) || '{}'));
        wrotePplz = Boolean(zr && zr.ok);
      } catch (e) {}
    }
    if (wrotePplz) {
      if (externalStorage) externalStorage.mirrorFileToExternal(MEMORY_PPLZ_FILE, 'memory');
    } else {
      const tmp = `${MEMORY_FILE}.tmp`;
      fs.writeFileSync(tmp, payload, 'utf8');
      fs.renameSync(tmp, MEMORY_FILE);
    }
  } catch (e) {}
  try {
    const aiMem = getAiMemPpl();
    if (aiMem) {
      aiMem.mem_save(PPL_MEM_FILE);
      if (externalStorage) externalStorage.mirrorFileToExternal(PPL_MEM_FILE, 'memory');
    }
  } catch (e) {}
}

// Serializa a memória em fatias de 2000 entradas cedendo o event loop entre elas
// (JSON.stringify de 50k entradas ≈ 2,4s de bloqueio contínuo -> várias fatias de ~100ms)
async function stringifyMemoryChunked() {
  const entries = Array.isArray(memory.entries) ? memory.entries : [];
  const rest = Object.assign({}, memory);
  delete rest.entries;
  const parts = [];
  const CHUNK = 2000;
  for (let i = 0; i < entries.length; i += CHUNK) {
    const slice = entries.slice(i, i + CHUNK);
    const s = JSON.stringify(slice);
    if (s.length > 2) parts.push(s.slice(1, -1));
    await new Promise((r) => setImmediate(r));
  }
  const restJson = JSON.stringify(rest);
  const entriesJson = `"entries":[${parts.join(',')}]`;
  return restJson === '{}' ? `{${entriesJson}}` : `${restJson.slice(0, -1)},${entriesJson}}`;
}

let saveDeferrals = 0;
const MAX_SAVE_DEFERRALS = 3; // com o save fatiado, não precisa adiar indefinidamente (arquivo estava parado desde 09/dez)

function scheduleSave() {
  if (saveTimer) return;
  const waitMs = isUserChatPriorityActive() ? 600000 : 480000;
  saveTimer = setTimeout(async () => {
    saveTimer = null;
    if (isUserChatPriorityActive() && saveDeferrals < MAX_SAVE_DEFERRALS) {
      saveDeferrals += 1;
      scheduleSave();
      return;
    }
    if (saveInFlight) {
      saveQueued = true;
      return;
    }
    saveInFlight = true;
    saveDeferrals = 0;
    try {
      await fs.promises.mkdir(DATA_DIR, { recursive: true });
      const payload = await stringifyMemoryChunked();
      // Executa compressão C11 PPLZ em Worker Thread isolada (0ms de bloqueio no event loop HTTP!)
      const wrotePplz = await writePplzInWorker(MEMORY_PPLZ_FILE, payload);
      if (wrotePplz) {
        if (externalStorage) externalStorage.mirrorFileToExternal(MEMORY_PPLZ_FILE, 'memory');
      } else {
        const tmp = `${MEMORY_FILE}.tmp`;
        await fs.promises.writeFile(tmp, payload, 'utf8');
        await fs.promises.rename(tmp, MEMORY_FILE);
      }
      if (pplMemDirty) {
        const aiMem = getAiMemPpl();
        if (aiMem) {
          try {
            if (aiMem.mem_save(PPL_MEM_FILE)) {
              pplMemDirty = false;
              if (externalStorage) externalStorage.mirrorFileToExternal(PPL_MEM_FILE, 'memory');
            }
          } catch (e) {}
        }
      }
    } catch (e) {
      swallowed(e, 'niaraLearner:saveMemory');
    } finally {
      saveInFlight = false;
      if (saveQueued) {
        saveQueued = false;
        scheduleSave();
      }
    }
  }, waitMs);
  if (saveTimer.unref) saveTimer.unref();
}

process.once('SIGTERM', flushMemorySync);
process.once('SIGINT', flushMemorySync);

function parsePubDateMs(rawDate) {
  const s = String(rawDate || '').trim();
  if (!s) return 0;
  const ms = Date.parse(s);
  return Number.isFinite(ms) && ms > 1577836800000 ? ms : 0;
}

function isWithinLast24Hours(pubMs, nowMs = Date.now()) {
  if (!pubMs || !Number.isFinite(pubMs)) return false;
  const age = nowMs - pubMs;
  // Permite pequena folga futura (+3h) por fuso de servidores RSS, e exige idade máxima estrita de 24h
  return age >= (-3 * 60 * 60 * 1000) && age <= WINDOW_24H_MS;
}

function formatRelativeAgePt(pubMs, nowMs = Date.now()) {
  if (!pubMs || !Number.isFinite(pubMs)) return 'últimas 24h';
  const diffMin = Math.max(0, Math.round((nowMs - pubMs) / 60000));
  if (diffMin < 2) return 'agora';
  if (diffMin < 60) return `há ${diffMin} min`;
  const diffH = Math.round(diffMin / 60);
  if (diffH <= 24) return `há ${diffH}h`;
  return 'últimas 24h';
}

function hasCodeOrHtmlNoise(text) {
  const t = String(text || '');
  if (!t) return true;
  // Detecta JavaScript, CSS, JSON-LD ou código vazado de páginas HTML
  if (/(?:document\.(?:addEventListener|getElementById|querySelector|createElement|write|cookie)|window\.(?:addEventListener|location|dataLayer|__NEXT_DATA__|gtag)|function\s*\([^)]{0,40}\)\s*\{|\b(?:var|const|let)\s+[a-zA-Z_$][\w$]*\s*=|=>\s*\{|dataLayer\.push|gtag\s*\(|fbq\s*\(|__NEXT_DATA__|"@context"\s*:|"@type"\s*:|application\/ld\+json|@media\s*\(|font-family\s*:|background-color\s*:|z-index\s*:|display\s*:\s*(?:none|flex|block|grid)|Just a moment|__cf_chl_|Enable JavaScript|verify you are human)/i.test(t)) {
    return true;
  }
  const withoutUrls = t.replace(/https?:\/\/\S+/gi, ' ');
  // Muitos caracteres de código ({ } ; = < >) em relação ao tamanho do texto
  const codeChars = (withoutUrls.match(/[{}<>;=\\]/g) || []).length;
  if (withoutUrls.length >= 40 && (codeChars / withoutUrls.length) > 0.04) return true;
  // Tokens sem espaço muito longos que não são URLs (hashes, base64, JS minificado)
  if (/[A-Za-z0-9_$./-]{48,}/.test(withoutUrls)) return true;
  // Proporção de letras e espaços muito baixa
  const proseChars = (withoutUrls.match(/[a-zA-ZÀ-ÿ\s]/g) || []).length;
  if (withoutUrls.length >= 45 && (proseChars / withoutUrls.length) < 0.72) return true;
  return false;
}

function stripEncodedAndRawHtml(raw) {
  let s = String(raw || '');
  if (niaraI18n && typeof niaraI18n.decodeAndStripHtml === 'function') {
    // Preserva o sufixo "| Fonte: https://..." se existir
    const srcMatch = s.match(/(\|\s*Fonte:\s*https?:\/\/\S+)\s*$/i);
    const core = srcMatch ? s.slice(0, srcMatch.index).trim() : s;
    let cleaned = niaraI18n.decodeAndStripHtml(core);
    // Se a descrição pós " — " ficou duplicando exatamente o título ou vazia, remove o " — " sobrando
    const dashIdx = cleaned.indexOf(' — ');
    if (dashIdx > 10) {
      const head = cleaned.slice(0, dashIdx).trim();
      const tail = cleaned.slice(dashIdx + 3).trim();
      const normA = head.replace(/\s+[-–—|]\s+[^-–—|]{2,40}$/, '').toLowerCase().replace(/[^a-z0-9\u00c0-\u024f]+/g, ' ').trim();
      const normB = tail.toLowerCase().replace(/[^a-z0-9\u00c0-\u024f]+/g, ' ').trim();
      if (!tail || tail.length < 18 || normB === normA || normB.startsWith(normA) || normA.startsWith(normB)) {
        cleaned = head;
      }
    }
    return srcMatch ? `${cleaned} ${srcMatch[1]}` : cleaned;
  }
  return s.replace(/&lt;[^&]{1,400}&gt;/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim();
}

function sanitizeExtractedText(raw, title = '') {
  let s = stripEncodedAndRawHtml(raw)
    .replace(/\r\n/g, '\n')
    // Remove blocos de script/style/JSON inline que escaparam do parser C
    .replace(/(?:document|window)\.[a-zA-Z_$][\w$.]*\s*\([^;\n]{0,400}\)\s*;?/g, ' ')
    .replace(/function\s*[a-zA-Z0-9_$]*\s*\([^)]{0,80}\)\s*\{[^}]{0,600}\}/g, ' ')
    .replace(/\{[^{}]{0,400}"@(?:context|type)"[^{}]{0,400}\}/g, ' ')
    // Remove boilerplate de sites (copyright, cookies, privacidade, menus)
    .replace(/[@©]\s*\d{4}\s*[-–—]?\s*(?:all\s+rights?\s+reserved|todos\s+os\s+direitos\s+reservados)[^.\n]*\.?/gi, ' ')
    .replace(/designed\s+and\s+developed\s+by\s+[A-Za-z0-9_.-]+\.?/gi, ' ')
    .replace(/(?:pol[ií]tica\s+de\s+privacidade|termos\s+de\s+uso|aceitar\s+(?:todos\s+os\s+)?cookies|gerenciar\s+cookies|assine\s+para\s+continuar|fa[cç]a\s+login|compartilhe\s+esta\s+not[ií]cia|leia\s+tamb[eé]m\s*:?)/gi, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  // Remove repetição imediata do título no início do corpo
  if (title && title.length >= 12) {
    const tClean = title.trim();
    if (s.toLowerCase().startsWith(tClean.toLowerCase())) {
      const rest = s.slice(tClean.length).replace(/^[\s\-–—:|]+/, '').trim();
      if (rest.length >= 40) s = rest;
    }
  }

  // Filtra sentenças/linhas individuais que ainda contenham código JS/CSS
  const lines = s.split(/\n+/).map((l) => l.trim()).filter((l) => l.length >= 15 && !hasCodeOrHtmlNoise(l));
  return lines.join(' ').replace(/\s+/g, ' ').trim();
}

const PPLMEM_HTML_ENTITIES = {
  aacute: 'á', Aacute: 'Á', agrave: 'à', Agrave: 'À', acirc: 'â', Acirc: 'Â', atilde: 'ã', Atilde: 'Ã',
  eacute: 'é', Eacute: 'É', ecirc: 'ê', Ecirc: 'Ê', iacute: 'í', Iacute: 'Í',
  oacute: 'ó', Oacute: 'Ó', ocirc: 'ô', Ocirc: 'Ô', otilde: 'õ', Otilde: 'Õ',
  uacute: 'ú', Uacute: 'Ú', uuml: 'ü', Uuml: 'Ü', ccedil: 'ç', Ccedil: 'Ç',
  amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', ndash: '–', mdash: '—',
  laquo: '«', raquo: '»', ordm: 'º', ordf: 'ª', copy: '©', reg: '®'
};

function decodeHtmlEntities(txt) {
  return String(txt || '')
    .replace(/&#(\d+);/g, (_, n) => { const c = Number(n); return (c >= 32 && c <= 0x10ffff) ? String.fromCodePoint(c) : ' '; })
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => { const c = parseInt(h, 16); return (c >= 32 && c <= 0x10ffff) ? String.fromCodePoint(c) : ' '; })
    .replace(/&([a-zA-Z]+);/g, (m, name) => (Object.prototype.hasOwnProperty.call(PPLMEM_HTML_ENTITIES, name) ? PPLMEM_HTML_ENTITIES[name] : m))
    .replace(/\s+/g, ' ')
    .trim();
}

const TRUSTED_KNOWLEDGE_HOST_RE = /(?:wikipedia\.org|todamateria\.com|brasilescola\.uol|mundoeducacao\.uol|infoescola\.com|developer\.mozilla\.org|fapesp\.br|drauziovarella\.uol|nasa\.gov|ibge\.gov\.br|agenciabrasil\.ebc|bbc\.com|arxiv\.org|github\.com|scielo\.br|fiocruz\.br|gov\.br|cert\.br|owasp\.org|huggingface\.co|bleepingcomputer\.com|tecnoblog\.net|canaltech\.com\.br|pytorch\.org)/i;
const PORTAL_BOILERPLATE_RE = /(?:^\s*[uú]ltimas not[ií]cias\s*[-–—]\s*(?:g1|uol|terra|r7|cnn|folha|estad[aã]o|metr[oó]poles|poder360)\b|[uú]ltimas not[ií]cias de hoje do brasil e do mundo,\s*de economia,\s*pol[ií]tica|acompanhe as principais not[ií]cias do brasil e do mundo|portal de not[ií]cias,\s*v[ií]deos,\s*esportes|veja as [uú]ltimas not[ií]cias de hoje|not[ií]cias de hoje no brasil e no mundo em tempo real|tudo sobre tecnologia,\s*ci[eê]ncia e inova[cç][aã]o no\b)/i;
const LOW_VALUE_NOISE_RE = /(?:window\.[a-zA-Z_$]|dataLayer\.push|oidcSettings|__NEXT_DATA__|__INITIAL_STATE__|"clientId"\s*:|gtag\(|fbq\(|function\s*\(|document\.getElement|addEventListener|@media\s*\(|background-color:|font-family:|pol[ií]tica de privacidade|aceitar cookies|op[cç][aã]o dark mode|poupar at[eé] \d+% de bateria|pegada ecol[oó]gica|todos os direitos reservados|fa[cç]a login|cadastre-se gr[aá]tis|assine j[aá]|inscreva-se na newsletter|adicionar ao carrinho|frete gr[aá]tis|parcele em \d+x|n[aã]o vai acreditar|confira as fotos|saiba como assistir ao vivo|onde assistir ao vivo|hor[oó]scopo do dia|previs[aã]o dos signos|resultado da mega-sena|palpite do jogo|casa de apostas|cassino online|big brother brasil|\bbbb\s*2\d\b|brasileir[aã]o s[eé]rie [ab]|campeonato paulista|campeonato carioca|final da libertadores|tabela do brasileir[aã]o|escala[cç][aã]o prov[aá]vel|goleada d[eo]|cap[ií]tulo da novela|resumo da novela)/i;
const SYNTHETIC_Q_ECHO_RE = /^(?:\[Regra\/Corre[cç][aã]o Verificada\]\s*)?(?:O que (?:voc[eê] sabe|h[aá] de mais relevante)|Quais s[aã]o os detalhes mais importantes|Resuma as principais informa[cç][oõ]es)/i;

function isPortalHomepageUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    const p = (u.pathname || '/').replace(/\/+$/, '');
    if (p === '' || /^\/(?:geral|brasil|mundo|economia|tecnologia|ciencia|saude|ultimas-noticias|noticias|news|portuguese)$/i.test(p)) {
      return /(?:g1\.globo\.com|uol\.com\.br|terra\.com\.br|r7\.com|cnnbrasil\.com\.br|metropoles\.com|folha\.uol\.com\.br|estadao\.com\.br|exame\.com|infomoney\.com\.br|agenciabrasil\.ebc\.com\.br|bbc\.com|poder360\.com\.br|tecnoblog\.net|canaltech\.com\.br)/i.test(u.hostname);
    }
  } catch (e) {}
  return false;
}

function isNoiseOrAncientEntry(text, url = '') {
  const t = decodeHtmlEntities(text);
  const u = String(url || '');
  const low = t.toLowerCase();
  if (low.includes('datalayer') || low.includes('aceitar cookies') || low.includes('window.') || t.trim().length < 20) return true;
  if (hasCodeOrHtmlNoise(t)) return true;
  if (/wgRequestId|wgPageName|RLCONF|RLSTATE|mediawiki\.page|"outubro","novembro","dezembro"/i.test(t)) return true;
  if (PORTAL_BOILERPLATE_RE.test(t)) return true;
  if (LOW_VALUE_NOISE_RE.test(t)) return true;
  if (SYNTHETIC_Q_ECHO_RE.test(t)) return true;
  if (SEO_JUNK_HOST_RE.test(u) || SEO_JUNK_HOST_RE.test(t) || SEO_PIPE_SPAM_RE.test(t)) return true;
  if (/Jogos[_ ]Pan-Americanos[_ ]de[_ ](?:19\d\d|20[01]\d|202[0-4])|Belize[_ ]nos[_ ]Jogos/i.test(t + ' ' + u)) return true;
  if (/pt\.wikipedia\.org\/wiki\/[^?#]*(?:_de_)(?:18\d\d|19\d\d|20[01]\d|202[0-4])(?:[_/?#]|$)/i.test(u + ' ' + t)) return true;
  return false;
}

// Memoiza o resultado do filtro de ruído por objeto (o texto de uma entrada não muda depois de aprendida)
const noiseCheckCache = new WeakMap();
function isNoiseEntryCached(e) {
  if (!e || !e.text) return true;
  let v = noiseCheckCache.get(e);
  if (v === undefined) {
    v = isNoiseOrAncientEntry(e.text, e.sourceUrl || '');
    noiseCheckCache.set(e, v);
  }
  return v;
}

/**
 * Portão de Relevância e Qualidade da Memória .pplmem:
 * Só permite absorver conhecimento limpo, completo, informativo e pertinente ao tópico.
 */
function assessKnowledgeRelevance(topic, rawText, url = '', kind = 'web') {
  const cleanText = decodeHtmlEntities(String(rawText || ''));
  const body = cleanText.replace(/\|\s*Fonte:\s*https?:\/\/\S+/gi, '').trim();
  const cleanTopic = decodeHtmlEntities(String(topic || ''));
  const u = String(url || '').trim();

  // Regras/correções genuínas do usuário (desde que não sejam auto-eco sintético ou lixo) têm prioridade máxima
  const isGenuineRule = (kind === 'rule' || /^\[Regra\/Corre[cç][aã]o Verificada\]/i.test(body)) && !SYNTHETIC_Q_ECHO_RE.test(body);
  if (isGenuineRule) {
    if (body.length < 28 || LOW_VALUE_NOISE_RE.test(body) || hasCodeOrHtmlNoise(body)) {
      return { ok: false, reason: 'noisy_rule', score: 0 };
    }
    return { ok: true, reason: 'verified_rule', score: 1.0, tier: 'core' };
  }

  if (body.length < 65) return { ok: false, reason: 'too_short', score: 0 };
  if (isNoiseOrAncientEntry(body, u)) return { ok: false, reason: 'noise_or_low_value', score: 0 };
  // Capas genéricas de portal (ex: g1.globo.com/) servem só para descobrir links de matérias, nunca como fato na memória
  if (u && isPortalHomepageUrl(u) && body.length < 260) {
    return { ok: false, reason: 'portal_homepage_boilerplate', score: 0 };
  }

  // Rejeita fragmentos soltos [parte 3..9] ou texto cortado no meio de frase ("in. Entenda...")
  if (/\[parte\s+[3-9]\d*\]/i.test(body)) return { ok: false, reason: 'deep_chunk', score: 0 };
  const afterColon = body.includes(':') ? body.slice(body.indexOf(':') + 1).trim() : body;
  if (/^[a-z]{1,4}\.\s+[A-ZÁÉÍÓÚÂÊÔÃÕÇ]/.test(afterColon)) return { ok: false, reason: 'broken_fragment', score: 0 };

  // Rejeita manchetes rasas do redirecionador RSS do Google News sem corpo informativo
  if (/news\.google\.com\/rss\/articles\//i.test(u) && body.length < 130) {
    return { ok: false, reason: 'thin_rss_headline', score: 0 };
  }

  // Verifica densidade alfabética saudável (evita tabelas numéricas, JSON, CSS, URLs puras)
  const letters = (body.match(/[a-zA-ZÀ-ÿ]/g) || []).length;
  const letterRatio = letters / Math.max(1, body.length);
  if (letterRatio < 0.62) return { ok: false, reason: 'low_text_density', score: 0 };

  const codeChars = (body.match(/[{};=<>\[\]]/g) || []).length;
  if (codeChars >= 8 && codeChars / Math.max(1, body.length) > 0.04) {
    return { ok: false, reason: 'code_punctuation', score: 0 };
  }

  // Exige no mínimo 10 palavras reais com variedade (evita menus/listas repetitivas)
  const words = normalizeText(body).split(' ').filter((w) => w.length >= 2);
  if (words.length < 10) return { ok: false, reason: 'too_few_words', score: 0 };
  const uniqueRatio = new Set(words).size / words.length;
  if (uniqueRatio < 0.42) return { ok: false, reason: 'repetitive_spam', score: 0 };

  let score = 0.50;
  if (TRUSTED_KNOWLEDGE_HOST_RE.test(u) || TRUSTED_KNOWLEDGE_HOST_RE.test(cleanText)) score += 0.25;
  if (/[.!?]/.test(body)) score += 0.10;
  if (body.length >= 140) score += 0.10;
  if (kind === 'evergreen' || kind === 'wiki' || kind === 'link' || kind === 'user') score += 0.12;
  if (/\[parte\s+2\]/i.test(body)) score -= 0.15;

  // Para ingestão automática web/news/crawler, exige aderência real ao tópico (evita snippets fora do assunto)
  const topicTerms = extractMeaningfulTerms(cleanTopic).filter((w) => w.length >= 4);
  if ((kind === 'web' || kind === 'news' || kind === 'crawler' || kind === 'web-crawl') && topicTerms.length > 0) {
    const bodyNorm = normalizeText(body);
    let topicHits = 0;
    for (const t of topicTerms) {
      if (bodyNorm.includes(t)) topicHits++;
    }
    if (topicHits === 0) {
      return { ok: false, reason: 'off_topic', score: 0 };
    }
    score += Math.min(0.15, topicHits * 0.06);
  }

  const tier = (kind === 'evergreen' || kind === 'wiki' || TRUSTED_KNOWLEDGE_HOST_RE.test(u))
    ? 'evergreen'
    : (kind === 'link' || kind === 'user' ? 'core' : 'general');
  return { ok: score >= 0.58, reason: score >= 0.58 ? 'relevant' : 'below_threshold', score: Number(score.toFixed(2)), tier };
}

function pruneMemory() {
  const prevLen = memory.entries.length;
  // Memória livre sem limite de capacidade e sem expiração por idade: apenas filtra ruído técnico quebrado, limpa HTML escapado antigo e deduplica
  const filtered = [];
  for (const e of memory.entries) {
    if (!e || !e.text) continue;
    if (/&lt;[a-z/]|&amp;nbsp;|<a\s+href=|<font\s+color=/i.test(e.text)) {
      e.text = stripEncodedAndRawHtml(e.text);
    }
    if (isNoiseOrAncientEntry(e.text, e.sourceUrl || '')) continue;
    filtered.push(e);
  }
  const dedupMap = new Map();
  const dedupedReversed = [];
  for (let i = filtered.length - 1; i >= 0; i--) {
    const e = filtered[i];
    const k = buildMemoryDedupeKey(e.text);
    if (!k) {
      dedupedReversed.push(e);
      continue;
    }
    const existing = dedupMap.get(k);
    if (existing) {
      if (typeof e.qualityScore === 'number' && (typeof existing.qualityScore !== 'number' || e.qualityScore > existing.qualityScore)) {
        existing.qualityScore = e.qualityScore;
      }
      if (e.useCount) existing.useCount = Math.max(Number(existing.useCount || 0), Number(e.useCount || 0));
      continue;
    }
    dedupMap.set(k, e);
    dedupedReversed.push(e);
  }
  dedupedReversed.reverse();
  memory.entries = dedupedReversed;
  if (Array.isArray(memory.crawlFrontier)) {
    memory.crawlFrontier = memory.crawlFrontier.filter((x) => (
      x && x.url &&
      Number(x.depth || 0) <= MAX_CRAWL_DEPTH &&
      !isNoiseOrAncientEntry(x.topic || '', x.url) &&
      !/google\.com\/(?:custom|search)|gioscore\.com|sofascore\.|flashscore\.|livescore\./i.test(x.url)
    ));
  }
  if (memory.entries.length > HOT_RAM_ENTRIES) {
    // Consolida excedente em 1 arquivo diário (archive_YYYY-MM-DD.jsonl) com rotação automática de 7 dias
    const overflowCount = memory.entries.length - HOT_RAM_ENTRIES;
    const overflow = memory.entries.slice(0, overflowCount);
    memory.entries = memory.entries.slice(overflowCount);
    memory.archivedCount = Number(memory.archivedCount || 0) + overflow.length;
    try {
      const lines = overflow.map((e) => JSON.stringify(e)).join('\n') + '\n';
      const arcDir = externalStorage ? externalStorage.getArchiveDir() : path.join(DATA_DIR, 'archive');
      fs.mkdirSync(arcDir, { recursive: true });
      const dayTag = new Date().toISOString().slice(0, 10);
      const dailyFile = path.join(arcDir, `archive_${dayTag}.jsonl`);
      fs.promises.appendFile(dailyFile, lines, 'utf8').catch(() => {});
      // Rotação assíncrona esporádica: remove arquivos de arquivo com mais de 7 dias
      if (!global.__plArchivePrunedAt || (Date.now() - global.__plArchivePrunedAt) > 6 * 3600 * 1000) {
        global.__plArchivePrunedAt = Date.now();
        fs.promises.readdir(arcDir).then((files) => {
          const cutoff = Date.now() - 7 * 24 * 3600 * 1000;
          for (const fname of files) {
            if (!/^archive_/.test(fname)) continue;
            const fp = path.join(arcDir, fname);
            fs.promises.stat(fp).then((st) => {
              if (st.mtimeMs < cutoff) fs.promises.unlink(fp).catch(() => {});
            }).catch(() => {});
          }
        }).catch(() => {});
      }
    } catch (e) {}
  }
  if (memory.entries.length !== prevLen || !existingKeysCache) {
    rebuildExistingKeysCache();
    invalidateQualityMap();
  }
  return Math.max(0, prevLen - memory.entries.length);
}

function learnFromSnippets(topic, snippets, kind = 'web', extraMeta = null) {
  if (!Array.isArray(snippets) || snippets.length === 0) return 0;
  const bm25 = getBm25Ppl();
  let added = 0;
  const now = Date.now();
  if (!existingKeysCache) rebuildExistingKeysCache();

  for (const raw of snippets) {
    const isObj = raw && typeof raw === 'object';
    let text = String(isObj ? (raw.text || '') : (raw || '')).trim();
    const embeddedSrcM = text.match(/\|\s*Fonte:\s*(https?:\/\/\S+)/i);
    const itemUrl = (isObj ? String(raw.url || '').trim() : '') || (embeddedSrcM ? embeddedSrcM[1].replace(/[.,;!?)]+$/, '') : '');
    const itemPubAt = (isObj && raw.publishedAt) ? String(raw.publishedAt) : ((extraMeta && extraMeta.publishedAt) || '');
    const itemPubMs = (isObj && raw.pubMs) ? Number(raw.pubMs) : parsePubDateMs(itemPubAt);
    const itemFresh24h = Boolean(
      (isObj && raw.fresh24h) ||
      (extraMeta && extraMeta.fresh24h) ||
      (itemPubMs > 0 && isWithinLast24Hours(itemPubMs, now))
    );

    const bodyWithoutSrc = decodeHtmlEntities(text.replace(/\|\s*Fonte:\s*https?:\/\/\S+/gi, ''));
    let cleanBody = bodyWithoutSrc;
    if (bm25 && typeof bm25.clean_search_snippet === 'function') {
      try { cleanBody = String(bm25.clean_search_snippet(cleanBody) || cleanBody); } catch (e) {}
    }
    cleanBody = decodeHtmlEntities(cleanBody)
      .replace(/^\s*(?:Foto|Crédito|Imagem|Divulgação|Reprodução|Por\s+Reda[cç][aã]o|Da\s+Reda[cç][aã]o)\s*[:\-–—]\s*[^.]{0,80}\.?\s*/i, '')
      .replace(/\b(?:Leia\s+(?:mais|tamb[eé]m)|Continue\s+lendo|Veja\s+tamb[eé]m)\s*:?[\s\S]*$/i, '')
      .replace(/\b(?:The\s+post|O\s+post)\s+[\s\S]*?(?:appeared\s+first\s+on|apareceu\s+primeiro\s+em)[\s\S]*$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (itemUrl) {
      const srcSuffix = ` | Fonte: ${itemUrl}`;
      const maxBodyLen = Math.max(120, 760 - srcSuffix.length);
      text = `${cleanBody.slice(0, maxBodyLen)}${srcSuffix}`;
    } else {
      text = cleanBody.slice(0, 760);
    }
    const relevance = assessKnowledgeRelevance(topic, text, itemUrl, kind);
    if (!relevance.ok) continue;
    const key = buildMemoryDedupeKey(cleanBody);
    if (!key || existingKeysCache.has(key)) continue;
    existingKeysCache.add(key);

    const words = tokenizeWords(`${topic} ${text}`);
    const itemLang = (isObj && raw.lang)
      ? String(raw.lang).slice(0, 5).toLowerCase()
      : (extraMeta && extraMeta.lang)
        ? String(extraMeta.lang).slice(0, 5).toLowerCase()
        : (niaraI18n ? niaraI18n.detectTextLanguage(text, itemUrl) : 'pt');
    const entry = {
      id: `nm_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      topic: String(topic || '').slice(0, 100),
      text,
      kind,
      lang: itemLang,
      ts: itemPubMs && isWithinLast24Hours(itemPubMs, now) ? itemPubMs : now,
      learnedAt: now,
      len: Math.max(1, words.length)
    };
    if (itemPubAt) entry.publishedAt = itemPubAt;
    if (itemUrl) entry.sourceUrl = itemUrl;
    if (itemFresh24h) entry.fresh24h = true;

    memory.entries.push(entry);
    const aiMem = getAiMemPpl();
    if (aiMem) {
      const memTopic = String(topic || '').slice(0, 90);
      const memText = text;
      pplMemDirty = true;
      setImmediate(() => {
        try { aiMem.mem_add(memTopic, memText); } catch (e) {}
      });
    }
    memory.totalLearned += 1;
    added += 1;
  }

  if (added > 0) {
    invalidateQualityMap();
    if (memory.entries.length > HOT_RAM_ENTRIES) pruneMemory();
    scheduleSave();
    schedulePplMemSave();
  }
  return added;
}

// Busca na memória própria da Papaléguas IA: prioriza memória semântica nativa em PPL (.pplmem) com match por palavra inteira, idioma e reranking de relevância
const RECALL_STOPWORDS = new Set([
  'quem', 'qual', 'quais', 'como', 'onde', 'quando', 'porque', 'por', 'para', 'com', 'sem',
  'sobre', 'que', 'foi', 'era', 'sao', 'esta', 'estao', 'tem', 'tinha', 'ter', 'ser', 'fazer',
  'uma', 'uns', 'umas', 'dos', 'das', 'nos', 'nas', 'pelo', 'pela', 'pelos', 'pelas', 'isso',
  'esse', 'essa', 'este', 'esta', 'aquele', 'aquela', 'voce', 'voces', 'meu', 'minha', 'seu',
  'sua', 'fale', 'conte', 'diga', 'explique', 'explica', 'sabe', 'sabem', 'hoje', 'agora', 'aqui',
  'funciona', 'funcionam', 'funcionar', 'significa', 'diferenca', 'melhor', 'melhores',
  'serve', 'servem', 'usando', 'usar', 'alguns', 'algumas', 'tambem', 'ainda', 'muitos',
  'muitas', 'forma', 'formas', 'tipos', 'exemplos', 'resumo', 'detalhes', 'principais'
]);

function extractMeaningfulTerms(query) {
  const all = tokenizeWords(query);
  const filtered = all.filter((w) => w.length >= 3 && !RECALL_STOPWORDS.has(w));
  return filtered.length > 0 ? filtered : all;
}

function buildWholeWordRegex(term) {
  const esc = String(term || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^a-z0-9])${esc}${term.length >= 5 ? '(?:s|es)?' : ''}(?=$|[^a-z0-9])`);
}

// Radicalizador leve para PT-BR (casa flexões: economia/economico, aprender/aprendizado, investir/investimento)
function stemPtWord(word) {
  const w = normalizeText(word).replace(/[^a-z0-9]/g, '');
  if (w.length < 6) return '';
  const stripped = w.replace(/(?:amentos?|imentos?|acoes|icoes|acao|icao|mente|idades?|ismos?|istas?|ando|endo|indo|ados?|idos?|ivas?|ivos?|avel|ivel|ais|eis|ois|es|s)$/, '');
  if (stripped.length >= 5 && stripped.length < w.length) return stripped;
  return w.length >= 7 ? w.slice(0, 6) : '';
}

function buildStemRegex(term) {
  const stem = stemPtWord(term);
  if (!stem || stem.length < 5) return null;
  const esc = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^a-z0-9])${esc}[a-z0-9]{0,8}(?=$|[^a-z0-9])`);
}

// Mapa rápido de qualidade por prefixo normalizado (alimentado por reforço 👍/👎 e uso real)
function getQualityMap() {
  const now = Date.now();
  if (qualityMapCache && (now - qualityMapBuiltAt) < 120000) {
    return qualityMapCache;
  }
  const map = new Map();
  const entries = Array.isArray(memory.entries) ? memory.entries : [];
  const start = Math.max(0, entries.length - 8000);
  for (let i = entries.length - 1; i >= start; i--) {
    const e = entries[i];
    if (!e || !e.text) continue;
    const key = normalizeText(String(e.text).replace(/\|\s*Fonte:\s*https?:\/\/\S+/gi, '')).slice(0, 64);
    if (!key || map.has(key)) continue;
    map.set(key, {
      q: typeof e.qualityScore === 'number' ? e.qualityScore : 1.0,
      ts: Number(e.ts || e.learnedAt || 0),
      fresh24h: Boolean(e.fresh24h),
      topic: String(e.topic || '')
    });
  }
  qualityMapCache = map;
  qualityMapBuiltAt = now;
  return map;
}

// Auto-reforço semântico em tempo real: feedback 👍 sobe qualityScore e fortalece o grafo; 👎 derruba e poda entradas fracas
function reinforceMemory(question, answer = '', delta = 0.35) {
  const d = Number(delta) || 0;
  if (!d) return { updated: 0, pruned: 0 };
  const terms = extractMeaningfulTerms(`${question || ''} ${String(answer || '').slice(0, 260)}`).slice(0, 8);
  if (terms.length === 0) return { updated: 0, pruned: 0 };
  const termRes = terms.map((t) => ({ re: buildWholeWordRegex(t), stemRe: buildStemRegex(t) }));
  let updated = 0;
  let pruned = 0;
  const minMatch = terms.length <= 2 ? 1 : 2;
  const kept = [];
  for (const e of (memory.entries || [])) {
    if (!e || !e.text) continue;
    const hay = normalizeText(`${e.topic || ''} ${e.text}`);
    let hits = 0;
    for (const r of termRes) {
      if (r.re.test(hay) || (r.stemRe && r.stemRe.test(hay))) hits++;
    }
    if (hits >= minMatch) {
      const prev = typeof e.qualityScore === 'number' ? e.qualityScore : 1.0;
      const next = Math.max(0.15, Math.min(3.0, Number((prev + d).toFixed(2))));
      e.qualityScore = next;
      e.useCount = Number(e.useCount || 0) + 1;
      updated++;
      if (d < 0 && next <= 0.25 && e.kind !== 'rule') {
        pruned++;
        continue;
      }
    }
    kept.push(e);
  }
  if (pruned > 0) {
    memory.entries = kept;
    rebuildExistingKeysCache();
  }
  if (updated > 0 || pruned > 0) {
    invalidateQualityMap();
    scheduleSave();
  }
  return { updated, pruned };
}

function inferQueryLang(query, preferredLang = '') {
  const pref = String(preferredLang || '').trim().toLowerCase().slice(0, 2);
  if (pref) return pref;
  const q = String(query || '').trim();
  if (niaraI18n && typeof niaraI18n.detectTextLanguage === 'function') {
    const det = String(niaraI18n.detectTextLanguage(q, '') || '').toLowerCase().slice(0, 2);
    if (det) return det;
  }
  if (/\b(o que|como|qual|quais|quem|onde|historia|brasil|funciona|por que|porque|para|voce|sobre|energia|internet)\b/i.test(normalizeText(q))) {
    return 'pt';
  }
  return '';
}

function recall(query, topK = 3, preferredLang = '') {
  syncToNativePplMemory();
  const targetLang = inferQueryLang(query, preferredLang);
  const contentTerms = Array.from(new Set(extractMeaningfulTerms(query)));
  const termRegexes = contentTerms.map((t) => ({ term: t, re: buildWholeWordRegex(t), stemRe: buildStemRegex(t) }));

  // Expansão semântica controlada pelo Grafo de Conceitos (apenas associações fortes >= 0.25)
  let conceptSynonyms = [];
  if (niaraConcepts && typeof niaraConcepts.expandQueryTerms === 'function' && contentTerms.length > 0) {
    try {
      const rawExp = niaraConcepts.expandQueryTerms(contentTerms, 4) || [];
      conceptSynonyms = rawExp
        .filter((x) => x && x.term && Number(x.weight || 0) >= 0.25 && !contentTerms.includes(x.term))
        .slice(0, 4)
        .map((x) => ({ term: x.term, weight: Number(x.weight || 0.25), re: buildWholeWordRegex(x.term) }));
    } catch (e) {}
  }

  const cleanPhrase = normalizeText(query)
    .replace(/^(?:o que e (?:a |o |um |uma )?|como funciona(?:m)? (?:a |o |os |as )?|fale sobre (?:a |o )?|me fale sobre |explique (?:a |o )?|qual e (?:a |o )?|quem (?:foi|e) )/, '')
    .trim();
  const phraseKey = (cleanPhrase.includes(' ') && cleanPhrase.length >= 6)
    ? cleanPhrase
    : (contentTerms.length >= 2 ? `${contentTerms[0]} ${contentTerms[1]}` : '');
  const minRequiredHits = contentTerms.length <= 1 ? 1 : (contentTerms.length === 2 ? 1.5 : Math.ceil(contentTerms.length * 0.55));
  const aiMem = getAiMemPpl();
  if (aiMem) {
    try {
      const fetchK = Math.min(16, Math.max(topK * 4, 12));
      const rawPrimary = String(aiMem.mem_recall(String(query || ''), fetchK) || '').trim();
      let rawExpanded = '';
      if (conceptSynonyms.length > 0 && rawPrimary.split('\n').filter(Boolean).length < topK * 2) {
        const synQuery = `${query} ${conceptSynonyms.slice(0, 2).map((s) => s.term).join(' ')}`.trim();
        rawExpanded = String(aiMem.mem_recall(synQuery, Math.min(8, fetchK)) || '').trim();
      }
      const combinedLines = Array.from(new Set(
        `${rawPrimary}\n${rawExpanded}`.split('\n').map((l) => l.trim()).filter(Boolean)
      ));
      if (combinedLines.length > 0) {
        const qualityMap = getQualityMap();
        const now = Date.now();
        const filtered = [];
        for (const line of combinedLines) {
          const srcM = line.match(/\|\s*Fonte:\s*(https?:\/\/\S+)/i);
          const url = srcM ? srcM[1] : '';
          const cleanLine = decodeHtmlEntities(line);
          const bodyOnly = cleanLine.replace(/\|\s*Fonte:\s*https?:\/\/\S+/gi, '').trim();
          if (isNoiseOrAncientEntry(cleanLine, url)) continue;
          if (bodyOnly.length < 45) continue;

          // Filtra pelo idioma da pergunta (evita notícias em alemão/inglês em perguntas PT-BR!)
          if (targetLang && niaraI18n && typeof niaraI18n.detectTextLanguage === 'function') {
            const lineLang = niaraI18n.detectTextLanguage(bodyOnly, url);
            if (lineLang && lineLang !== targetLang) continue;
          }

          const lNorm = normalizeText(bodyOnly);
          const lNormNoPortal = lNorm.replace(/\bbrasil escola\b/g, ' ');
          const qMeta = qualityMap.get(lNorm.slice(0, 64));
          const topicNorm = (qMeta && qMeta.topic) ? normalizeText(qMeta.topic) : '';
          const headNorm = lNormNoPortal.slice(0, 95);
          let exactHits = 0;
          let stemHits = 0;
          let topicHits = 0;
          let headHits = 0;
          for (const item of termRegexes) {
            if (item.re.test(lNormNoPortal)) {
              exactHits += 1;
              if (item.re.test(headNorm)) headHits += 1;
            } else if (item.stemRe && item.stemRe.test(lNormNoPortal)) {
              stemHits += 1;
              if (item.stemRe.test(headNorm)) headHits += 0.6;
            } else if (topicNorm && (item.re.test(topicNorm) || (item.stemRe && item.stemRe.test(topicNorm)))) {
              topicHits += 1;
            }
          }
          let conceptHits = 0;
          let conceptBonus = 0;
          for (const syn of conceptSynonyms) {
            if (syn.re.test(lNormNoPortal)) {
              conceptHits += 1;
              conceptBonus += 2.2 * Math.min(1.0, syn.weight + 0.35);
            }
          }
          const effectiveHits = exactHits + stemHits * 0.75 + topicHits * 0.8 + Math.min(1.2, conceptHits * 0.6);
          const hasGenuineRule = /^\[Regra\/Corre[cç][aã]o Verificada\]/i.test(bodyOnly) && !SYNTHETIC_Q_ECHO_RE.test(bodyOnly);
          if (contentTerms.length > 0 && effectiveHits < minRequiredHits && !(hasGenuineRule && effectiveHits >= 0.75)) continue;
          // Evita falso positivo puramente por sinônimo sem nenhum termo/radical da pergunta quando há >= 2 termos
          if (contentTerms.length >= 2 && exactHits === 0 && stemHits === 0 && topicHits < 2 && conceptHits < 2) continue;

          const qualityScore = qMeta ? qMeta.q : 1.0;
          if (qualityScore <= 0.25 && !hasGenuineRule) continue;

          let score = exactHits * 3.5 + stemHits * 2.4 + topicHits * 1.8 + conceptBonus + headHits * 2.0 + (url ? 0.8 : 0);
          const normLen = 25 + Math.floor((75 * Math.max(20, bodyOnly.length)) / 240);
          const bm25Denom = Math.max(1, exactHits + stemHits) * 100 + Math.floor((120 * normLen) / 100);
          if ((exactHits + stemHits) > 0 && bm25Denom > 0) score += Math.min(4.0, Math.floor(((exactHits + stemHits) * 2200) / bm25Denom) * 0.15);
          if (phraseKey && (lNorm.includes(phraseKey) || (topicNorm && topicNorm.includes(phraseKey)))) score += 7.5;
          if (hasGenuineRule) score += 10.0;
          if (TRUSTED_KNOWLEDGE_HOST_RE.test(url) || TRUSTED_KNOWLEDGE_HOST_RE.test(cleanLine)) score += 3.0;
          if (contentTerms.length >= 1 && headNorm.startsWith(contentTerms[0])) score += 2.5;
          if (qMeta && (qMeta.fresh24h || (qMeta.ts > 0 && (now - qMeta.ts) < 48 * 3600 * 1000))) score += 1.8;
          if (/\[parte\s+[2-9]\d*\]/i.test(bodyOnly)) score -= 3.5;
          if (/news\.google\.com\/rss\/articles\//i.test(url) && bodyOnly.length < 150) score -= 2.5;
          score *= (0.7 + 0.3 * qualityScore);

          if (score >= 3.0) {
            filtered.push({ line: cleanLine, normPrefix: lNorm.slice(0, 72), score });
          }
        }
        filtered.sort((a, b) => b.score - a.score);
        // Deduplicação semântica para não retornar 3 trechos do mesmo texto
        const out = [];
        const seenPrefixes = new Set();
        for (const item of filtered) {
          if (seenPrefixes.has(item.normPrefix)) continue;
          seenPrefixes.add(item.normPrefix);
          out.push(item.line);
          if (out.length >= topK) break;
        }
        if (out.length > 0) return out;
      }
    } catch (e) {}
  }
  const qTerms = contentTerms;
  if (qTerms.length === 0 || memory.entries.length === 0) return [];
  const bm25 = getBm25Ppl();
  const candidates = [];
  for (const e of memory.entries) {
    if (!e || !e.text || isNoiseEntryCached(e)) continue;
    if (targetLang && e.lang && String(e.lang).toLowerCase().slice(0, 2) !== targetLang) continue;
    candidates.push(e);
  }
  if (candidates.length === 0) return [];
  const totalDocs = candidates.length;
  let totalLen = 0;
  for (const e of candidates) totalLen += (e.len || 15);
  const avgDocLen = Math.max(1, Math.round(totalLen / totalDocs));

  // Frequência de documento por termo da consulta
  const docFreqs = new Map();
  for (const term of qTerms) {
    let df = 0;
    for (const e of candidates) {
      const hay = normalizeText(`${e.topic} ${e.text}`);
      if (hay.includes(term)) df++;
    }
    docFreqs.set(term, Math.max(1, df));
  }

  const scored = [];
  for (const e of candidates) {
    const hay = normalizeText(`${e.topic} ${e.text}`);
    let score = 0;
    let matched = 0;
    for (const term of qTerms) {
      let tf = 0;
      let idx = hay.indexOf(term);
      while (idx !== -1) {
        tf++;
        idx = hay.indexOf(term, idx + term.length);
      }
      if (tf > 0) {
        matched++;
        const df = docFreqs.get(term) || 1;
        if (bm25 && typeof bm25.bm25_term_score === 'function') {
          try {
            score += Number(bm25.bm25_term_score(tf, e.len || 15, avgDocLen, df, totalDocs)) || 0;
          } catch (err) {
            score += tf;
          }
        } else {
          score += tf * (1 + Math.log((totalDocs + 1) / (df + 0.5)));
        }
      }
    }
    if (matched >= minRequiredHits && score >= 1.2) {
      // Pequeno bônus para conhecimento mais recente
      const ageHours = Math.max(0, (Date.now() - (e.ts || 0)) / 3600000);
      const recencyBonus = ageHours < 24 ? 0.5 : (ageHours < 168 ? 0.2 : 0);
      scored.push({ entry: e, score: score + recencyBonus, matched });
    }
  }

  scored.sort((a, b) => (b.matched - a.matched) || (b.score - a.score));
  return scored.slice(0, topK).map((s) => s.entry.text);
}

function extractDirectNewsUrl(rawLink) {
  const s = String(rawLink || '').replace(/&amp;/g, '&').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.hostname.includes('bing.com') && u.searchParams.get('url')) {
      return decodeURIComponent(u.searchParams.get('url'));
    }
    return s;
  } catch (e) {
    return s;
  }
}

function parseRssXml24h(xml, maxItems = 6, allowUndated = false) {
  const now = Date.now();
  const items = [];
  const re = /<item>([\s\S]*?)<\/item>/gi;
  const dec = (s) => String(s || '')
    .replace(/<!\[CDATA\[|\]\]>/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
    .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  let m;
  while ((m = re.exec(String(xml || ''))) !== null && items.length < maxItems * 2) {
    const blk = m[1];
    const tMatch = blk.match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i);
    const dMatch = blk.match(/<description>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/description>/i);
    const lMatch = blk.match(/<link>([\s\S]*?)<\/link>/i);
    const sMatch = blk.match(/<source(?:\s+url=["']([^"']+)["'])?[^>]*>([\s\S]*?)<\/source>/i);
    const pMatch = blk.match(/<pubDate>([\s\S]*?)<\/pubDate>/i);
    if (!tMatch || !tMatch[1]) continue;
    const title = dec(tMatch[1]);
    if (title.length < 15) continue;
    const pubMs = pMatch ? parsePubDateMs(dec(pMatch[1])) : 0;
    if (pubMs > 0) {
      if (!isWithinLast24Hours(pubMs, now)) continue;
    } else if (!allowUndated) {
      continue;
    }
    const desc = dMatch ? dec(dMatch[1]).slice(0, 350) : '';
    const sourceUrlFallback = sMatch && sMatch[1] ? extractDirectNewsUrl(sMatch[1]) : '';
    const link = extractDirectNewsUrl(lMatch ? lMatch[1] : '') || sourceUrlFallback;
    let host = '';
    if (link) {
      try { host = new URL(link).hostname.replace(/^www\./, ''); } catch (e) {}
    }
    let body = title;
    if (desc && desc.length > title.length + 15 && !desc.toLowerCase().startsWith(title.toLowerCase().slice(0, 28))) {
      body += ' — ' + desc;
    }
    body = body.slice(0, 580);
    const publishedAt = pubMs ? new Date(pubMs).toISOString() : new Date(now).toISOString();
    items.push({
      title,
      summary: desc && desc.length > 20 ? desc : title,
      url: link,
      host,
      pubMs: pubMs || now,
      publishedAt,
      ageLabel: formatRelativeAgePt(pubMs || now, now),
      fresh24h: true,
      text: link ? `${body} | Fonte: ${link}` : body
    });
  }
  items.sort((a, b) => (b.pubMs || 0) - (a.pubMs || 0));
  return items.slice(0, maxItems);
}

function fetchHttpsRss24h(hostname, reqPath, timeoutMs = 3200, maxItems = 6, allowUndated = false) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (items) => { if (!settled) { settled = true; resolve(items); } };
    const timer = setTimeout(() => done([]), timeoutMs);
    if (timer.unref) timer.unref();
    try {
      const req = https.get({
        hostname,
        path: reqPath,
        headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) Chrome/124.0.0.0 Safari/537.36' }
      }, (res) => {
        let xml = '';
        res.on('data', (c) => { if (xml.length < 180000) xml += c.toString('utf8'); });
        res.on('end', () => {
          clearTimeout(timer);
          done(parseRssXml24h(xml, maxItems, allowUndated));
        });
      });
      req.on('error', () => { clearTimeout(timer); done([]); });
      req.end();
    } catch (e) { clearTimeout(timer); done([]); }
  });
}

async function fetchFreshNews24h(query, timeoutMs = 4000) {
  const now = Date.now();
  const cleanQ = String(query || '').trim().slice(0, 120);
  const collected = [];
  const seen = new Set();

  const pushUnique = (item) => {
    if (!item || !item.title || item.title.length < 15) return;
    if (item.pubMs && !isWithinLast24Hours(item.pubMs, now)) return;
    const k = normalizeText(item.title).slice(0, 60);
    if (!k || seen.has(k)) return;
    seen.add(k);
    collected.push(item);
  };

  // 1. Motor de Busca Nativo PPL C11 (já filtra Bing News últimas 24h interval="7" + G1 + Google News when:1d)
  if (pplSearchWorker && typeof pplSearchWorker.searchNewsPpl === 'function') {
    try {
      const pplRes = await pplSearchWorker.searchNewsPpl(cleanQ || 'Brasil', 8, timeoutMs);
      if (pplRes && pplRes.ok && Array.isArray(pplRes.results)) {
        for (const r of pplRes.results) {
          const title = String(r.title || '').trim();
          const desc = String(r.desc || '').trim();
          const url = String(r.url || '').trim();
          const pubMs = parsePubDateMs(r.date || '');
          // Rejeita estritamente qualquer matéria publicada há mais de 24 horas!
          if (!pubMs || !isWithinLast24Hours(pubMs, now)) continue;
          let host = '';
          if (url) {
            try { host = new URL(url).hostname.replace(/^www\./, ''); } catch (e) {}
          }
          let body = title;
          if (desc && desc.length > title.length + 15) body += ' — ' + desc;
          body = body.slice(0, 580);
          pushUnique({
            title,
            summary: desc && desc.length > 20 ? desc : title,
            url,
            host,
            pubMs,
            publishedAt: new Date(pubMs).toISOString(),
            ageLabel: formatRelativeAgePt(pubMs, now),
            fresh24h: true,
            text: url ? `${body} | Fonte: ${url}` : body
          });
        }
      }
    } catch (e) {}
  }

  // 2. Se o motor C11 trouxe poucos itens nas últimas 24h, complementa em paralelo com Bing 24h + Google News when:1d
  if (collected.length < 4 && cleanQ) {
    const [bing24, gnews24] = await Promise.all([
      fetchHttpsRss24h('www.bing.com', `/news/search?q=${encodeURIComponent(cleanQ)}&format=rss&mkt=pt-BR&qft=interval%3d%227%22`, timeoutMs, 6, false),
      fetchHttpsRss24h('news.google.com', `/rss/search?q=${encodeURIComponent(cleanQ + ' when:1d')}&hl=pt-BR&gl=BR&ceid=BR:pt-419`, timeoutMs, 6, false)
    ]);
    for (const it of [...bing24, ...gnews24]) pushUnique(it);
  }

  // Ordena pelas notícias mais recentes (últimas horas no topo!)
  collected.sort((a, b) => (b.pubMs || 0) - (a.pubMs || 0));
  return collected.slice(0, 6);
}

async function fetchGoogleNewsTopic(query, timeoutMs = 3500) {
  const fresh = await fetchFreshNews24h(query, timeoutMs);
  return fresh.map((it) => it.text);
}

function fetchLocalSearchRich(query, timeoutMs = 3500) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (items) => { if (!settled) { settled = true; resolve(items); } };
    const timer = setTimeout(() => done([]), timeoutMs);
    if (timer.unref) timer.unref();
    try {
      const req = http.get({
        hostname: '127.0.0.1',
        port: Number(process.env.PORT) || 8080,
        path: `/api/search-rich?q=${encodeURIComponent(query)}`,
        headers: { 'Accept': 'application/json' }
      }, (res) => {
        let body = '';
        res.on('data', (c) => { if (body.length < 180000) body += c.toString('utf8'); });
        res.on('end', () => {
          clearTimeout(timer);
          try {
            const j = JSON.parse(body);
            const items = [];
            if (j && j.wiki && j.wiki.extract) {
              items.push(`${j.wiki.title || query}: ${String(j.wiki.extract).slice(0, 750)}${j.wiki.url ? ' | Fonte: ' + j.wiki.url : ''}`);
            }
            const webList = (j && Array.isArray(j.web)) ? j.web : [];
            for (const r of webList.slice(0, 4)) {
              const txt = `${r.title || ''}${r.snippet ? ' — ' + r.snippet : ''}`.replace(/\s+/g, ' ').trim();
              if (txt.length > 20) items.push(`${txt.slice(0, 600)}${r.url ? ' | Fonte: ' + r.url : ''}`);
            }
            done(items);
          } catch (e) { done([]); }
        });
      });
      req.on('error', () => { clearTimeout(timer); done([]); });
      req.end();
    } catch (e) { clearTimeout(timer); done([]); }
  });
}

// Divide artigos longos (até 4.000+ caracteres) em blocos semânticos limpos de ~750 chars para aprendizado profundo
function chunkLongText(title, fullText, url = '', chunkSize = 750, maxChunks = 6) {
  const clean = String(fullText || '').replace(/\s+/g, ' ').trim();
  if (clean.length < 80) return [];
  const chunks = [];
  let pos = 0;
  let part = 1;
  while (pos < clean.length && chunks.length < maxChunks) {
    let end = Math.min(clean.length, pos + chunkSize);
    if (end < clean.length) {
      const lastDot = clean.lastIndexOf('. ', end);
      if (lastDot > pos + Math.floor(chunkSize * 0.55)) end = lastDot + 1;
    }
    const piece = clean.slice(pos, end).trim();
    if (piece.length >= 60) {
      const prefix = title ? `${title}${maxChunks > 1 && clean.length > chunkSize ? ` [parte ${part}]` : ''}: ` : '';
      const suffix = url ? ` | Fonte: ${url}` : '';
      chunks.push(`${prefix}${piece}${suffix}`.slice(0, 900));
      part++;
    }
    pos = end;
    while (pos < clean.length && clean[pos] === ' ') pos++;
  }
  return chunks;
}

// Busca artigos enciclopédicos completos na Wikipédia PT (até 4.000 chars por artigo fatiados em blocos!)
async function fetchWikipediaPtDeep(query, timeoutMs = 4500) {
  const cleanQ = String(query || '').trim().slice(0, 100);
  if (!cleanQ) return [];

  // Motor de Busca Wikipédia PT Nativo PPL (C11 + OpenSSL em papaleguas_search.ppl)
  if (pplSearchWorker && typeof pplSearchWorker.searchWikiPtPpl === 'function') {
    try {
      const j = await pplSearchWorker.searchWikiPtPpl(cleanQ, 4000, timeoutMs);
      const pages = (j && j.query && j.query.pages) ? Object.values(j.query.pages) : [];
      if (pages.length > 0) {
        const items = [];
        for (const pg of pages) {
          const ext = String(pg && pg.extract || '').replace(/\s+/g, ' ').trim();
          const title = String(pg && pg.title || '').trim();
          const url = String(pg && pg.fullurl || '').trim();
          if (ext.length >= 80) {
            const parts = chunkLongText(title, ext, url, 750, 5);
            for (const p of parts) items.push(p);
          }
        }
        if (items.length > 0) return items;
      }
    } catch (e) {}
  }

  return new Promise((resolve) => {
    let settled = false;
    const done = (items) => { if (!settled) { settled = true; resolve(items); } };
    const timer = setTimeout(() => done([]), timeoutMs);
    if (timer.unref) timer.unref();
    try {
      const apiPath = `/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(cleanQ)}&gsrlimit=2&prop=extracts|info&explaintext=1&exchars=4000&inprop=url&format=json`;
      const req = https.get({
        hostname: 'pt.wikipedia.org',
        path: apiPath,
        headers: { 'User-Agent': 'PapaleguasIA/1.0 (https://papaleguas.app)' }
      }, (res) => {
        let body = '';
        res.on('data', (c) => { if (body.length < 220000) body += c.toString('utf8'); });
        res.on('end', () => {
          clearTimeout(timer);
          try {
            const j = JSON.parse(body);
            const pages = (j && j.query && j.query.pages) ? Object.values(j.query.pages) : [];
            const items = [];
            for (const pg of pages) {
              const ext = String(pg && pg.extract || '').replace(/\s+/g, ' ').trim();
              const title = String(pg && pg.title || '').trim();
              const url = String(pg && pg.fullurl || '').trim();
              if (ext.length >= 80) {
                const parts = chunkLongText(title, ext, url, 750, 5);
                for (const p of parts) items.push(p);
              }
            }
            done(items);
          } catch (e) { done([]); }
        });
      });
      req.on('error', () => { clearTimeout(timer); done([]); });
      req.end();
    } catch (e) { clearTimeout(timer); done([]); }
  });
}

function fetchLiveTrendTopic(recentNormSet, timeoutMs = 2200) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    const timer = setTimeout(() => done(null), timeoutMs);
    if (timer.unref) timer.unref();
    try {
      const req = http.get({
        hostname: '127.0.0.1',
        port: Number(process.env.PORT) || 8080,
        path: '/api/google-trends?country=BR&limit=20',
        headers: { 'Accept': 'application/json' }
      }, (res) => {
        let body = '';
        res.on('data', (c) => { if (body.length < 90000) body += c.toString('utf8'); });
        res.on('end', () => {
          clearTimeout(timer);
          try {
            const j = JSON.parse(body);
            const list = (j && Array.isArray(j.trends)) ? j.trends : [];
            for (const item of list) {
              const title = String((item && item.title) || '').replace(/\s+/g, ' ').trim();
              if (!title || title.length < 4 || title.length > 52) continue;
              const n = normalizeText(title);
              if (n && !recentNormSet.has(n)) {
                return done({ topic: title, kind: 'news', chosenByAi: true });
              }
            }
            done(null);
          } catch (e) { done(null); }
        });
      });
      req.on('error', () => { clearTimeout(timer); done(null); });
      req.end();
    } catch (e) { clearTimeout(timer); done(null); }
  });
}

async function chooseNextTopicAutonomously() {
  // 100% focado em atualidades recentes (Trends 24h úteis + temas quentes de ciência/tecnologia/economia/saúde)
  const recentTopics = Array.from(
    new Set(memory.entries.slice(-40).map((e) => e && e.topic).filter(Boolean))
  ).slice(-12);
  const recentNormSet = new Set(recentTopics.map((t) => normalizeText(t)));

  // Metade dos ciclos consulta Trends 24h filtrando fofoca, esportes, apostas e novelas
  if ((studyIndex % 2) === 0) {
    try {
      const trendPick = await fetchLiveTrendTopic(recentNormSet, 2400);
      const isUsefulTrend = trendPick && trendPick.topic &&
        !LOW_VALUE_NOISE_RE.test(trendPick.topic) &&
        !/\b(vs|x|fc|futebol|gol|placar|campeonato|brasileir[aã]o|libertadores|champions|copa|flamengo|palmeiras|corinthians|vasco|gr[eê]mio|santos|s[aã]o paulo|barcelona|real madrid|neymar|messi|ronaldo|novela|bbb|reality|famosos|celebridade|bet|aposta|lotof[aá]cil|mega-sena|quina|hor[oó]scopo|signo)\b/i.test(trendPick.topic) &&
        /\b(ia|intelig[eê]ncia|llm|nlp|pln|transformer|ciberseguran[cç]a|cyber|vulnerabilidade|cve|owasp|criptografia|ransomware|privacidade|ci[eê]ncia|tecnologia|economia|sa[uú]de|medicina|espa[cç]o|nasa|clima|energia|educa[cç][aã]o|seguran[cç]a|direito|infla[cç][aã]o|selic|d[oó]lar|vacina|f[ií]sica|qu[ií]mica|linux|software|open source|python|rust|webassembly|chip|sat[eé]lite)\b/i.test(trendPick.topic);
      if (isUsefulTrend) {
        studyIndex += 1;
        return trendPick;
      }
    } catch (e) {}
  }

  for (let tries = 0; tries < STUDY_TOPICS.length; tries++) {
    const item = STUDY_TOPICS[studyIndex % STUDY_TOPICS.length];
    studyIndex += 1;
    if (!recentNormSet.has(normalizeText(item.topic))) {
      return { topic: item.topic, kind: item.kind || 'news', chosenByAi: true };
    }
  }
  const item = STUDY_TOPICS[studyIndex % STUDY_TOPICS.length];
  studyIndex += 1;
  return { topic: item.topic, kind: item.kind || 'news', chosenByAi: true };
}

async function studyTopicNow(topic, kind = 'evergreen', chosenByAi = false) {
  let cleanTopic = String(topic || '').trim();
  if (!cleanTopic) return { ok: false, added: 0 };

  let fresh24h = [];
  let extracted = [];
  let effectiveKind = kind === 'news' ? 'news' : 'evergreen';

  if (effectiveKind === 'evergreen') {
    // Conhecimento estrutural duradouro: prioriza Wikipédia PT limpa + busca enriquecida educacional
    const [wiki, rich] = await Promise.all([
      fetchWikipediaPtDeep(cleanTopic, 4500),
      fetchLocalSearchRich(cleanTopic, 3500)
    ]);
    extracted = [...wiki, ...rich];
  } else {
    // Atualidades relevantes (últimas 24h)
    fresh24h = await fetchFreshNews24h(cleanTopic, 4200);
    if (fresh24h.length === 0) {
      const words = tokenizeWords(cleanTopic).sort((a, b) => b.length - a.length).slice(0, 2);
      if (words.length > 0) {
        const broader = words.join(' ');
        const freshBroad = await fetchFreshNews24h(broader, 4000);
        if (freshBroad.length > 0) {
          fresh24h = freshBroad;
          cleanTopic = `${cleanTopic} (${broader})`;
        }
      }
    }
    if (fresh24h.length > 0) {
      extracted = fresh24h;
    } else {
      // Fallback para Wikipédia PT de qualidade em vez de inundar com manchetes aleatórias do G1
      const wikiFallback = await fetchWikipediaPtDeep(cleanTopic, 4000);
      if (wikiFallback.length > 0) {
        extracted = wikiFallback;
        effectiveKind = 'evergreen';
      }
    }
  }

  const added = learnFromSnippets(cleanTopic, extracted, effectiveKind, { fresh24h: fresh24h.length > 0 });
  const snippetTexts = extracted.map((x) => (x && typeof x === 'object' ? (x.text || '') : String(x || ''))).filter(Boolean);
  // Alimenta a fila de navegação autônoma com os links reais de hoje encontrados nas notícias das últimas 24h!
  seedFrontierFromSnippets(cleanTopic, snippetTexts);

  memory.studyCycles += 1;
  memory.lastStudiedAt = new Date().toISOString();
  memory.lastTopic = cleanTopic;
  memory.lastChosenByAi = Boolean(chosenByAi);
  memory.lastChoice24h = {
    topic: cleanTopic,
    at: memory.lastStudiedAt,
    chosenByAi: Boolean(chosenByAi),
    windowHours: 24,
    items: fresh24h.slice(0, 6).map((it) => ({
      title: it.title,
      summary: it.summary,
      url: it.url,
      host: it.host,
      publishedAt: it.publishedAt,
      pubMs: it.pubMs,
      ageLabel: it.ageLabel
    }))
  };
  pushActivityLog({
    source: chosenByAi ? 'autonomo-ia' : (kind === 'scraper' ? 'scraper-ppl' : 'estudo'),
    topic: cleanTopic,
    windowHours: 24,
    foundCount: extracted.length,
    addedCount: added,
    samples: snippetTexts.slice(0, 4).map((s) => String(s).slice(0, 850))
  });
  scheduleSave();
  return {
    ok: true,
    topic: cleanTopic,
    chosenByAi: Boolean(chosenByAi),
    windowHours: 24,
    fresh24hCount: fresh24h.length,
    found: extracted.length,
    added,
    totalMemory: memory.entries.length
  };
}

function runAutonomousQuantumExperiment() {
  if (!pplRuntime) return null;
  try {
    const qMod = pplRuntime.loadNativeModule('papaleguas_quantum');
    if (!qMod) return null;
    const mode = memory.studyCycles % 4;
    let topic = 'Experimento Quântico PPL';
    let fact = '';
    if (mode === 0 && typeof qMod.run_grover === 'function') {
      const nq = 10 + (memory.studyCycles % 3); // 10..12 qubits
      const tgt = ((memory.studyCycles * 137) + 42) % (1 << nq);
      const r = JSON.parse(String(qMod.run_grover(nq, tgt) || '{}'));
      if (r && r.ok) {
        topic = `Experimento Quântico Grover (${r.qubits} qubits)`;
        fact = `Experimento Quântico PPL (Grover ${r.qubits} qubits, ${r.search_space} estados): encontrou alvo ${r.target_state} (índice ${r.target_index}) em ${r.grover_iterations} iterações quânticas vs ${r.classical_avg_steps} passos clássicos, com ${r.success_prob_pct.toFixed(2)}% de probabilidade de acerto em ${r.elapsed_us.toFixed(1)} us.`;
      }
    } else if (mode === 1 && typeof qMod.run_bb84 === 'function') {
      const eve = (memory.studyCycles % 2) === 1;
      const r = JSON.parse(String(qMod.run_bb84(128, eve) || '{}'));
      if (r && r.ok) {
        topic = eve ? 'Criptografia Quântica BB84 (com espião)' : 'Criptografia Quântica BB84 (canal seguro)';
        fact = `Experimento Quântico PPL (BB84 ${r.qubits_sent} qubits, espião Eve=${r.eve_present ? 'sim' : 'não'}): ${r.sifted_bits} bits peneirados, QBER=${r.qber_pct.toFixed(2)}%, espionagem detectada=${r.eve_detected ? 'sim' : 'não'}, tempo=${r.elapsed_us.toFixed(1)} us.`;
      }
    } else if (mode === 2 && typeof qMod.run_ghz === 'function') {
      const nq = 4 + (memory.studyCycles % 4);
      const r = JSON.parse(String(qMod.run_ghz(nq, 1024) || '{}'));
      if (r && r.ok) {
        topic = `Emaranhamento Quântico GHZ (${r.qubits} qubits)`;
        const top = (r.results || []).slice(0, 2).map((x) => `${x.state}=${x.pct.toFixed(1)}%`).join(', ');
        fact = `Experimento Quântico PPL (GHZ ${r.qubits} qubits, 1024 medições): emaranhamento multi-qubit verificado (${top}), entropia de Shannon=${r.entropy_bits.toFixed(3)} bits.`;
      }
    } else if (typeof qMod.run_vqc_2q === 'function') {
      const th0 = 0.5 + ((memory.studyCycles % 5) * 0.45);
      const th1 = 0.4 + ((memory.studyCycles % 3) * 0.6);
      const r = JSON.parse(String(qMod.run_vqc_2q(th0, th1, 1024) || '{}'));
      if (r && r.ok) {
        topic = 'Quantum Machine Learning (VQC 2 qubits)';
        const top = (r.results || []).slice(0, 3).map((x) => `${x.state}=${x.pct.toFixed(1)}%`).join(', ');
        fact = `Experimento Quântico PPL (VQC/QML theta0=${th0.toFixed(2)}, theta1=${th1.toFixed(2)}): medições ${top}, entropia=${r.entropy_bits.toFixed(3)} bits.`;
      }
    }
    if (fact) {
      const added = learnFromSnippets(topic, [fact], 'evergreen');
      pushActivityLog({
        source: 'quantico-ppl',
        topic,
        foundCount: 1,
        addedCount: added,
        samples: [fact]
      });
      return { topic, fact, added };
    }
  } catch (e) {}
  return null;
}

// =========================================================================
// NAVEGAÇÃO AUTÔNOMA NA WEB & DESCOBERTA DE SUBLINKS (Motor C11 PPL)
// =========================================================================
function normalizeCrawlUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    u.hash = '';
    ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'fbclid', 'gclid'].forEach((k) => u.searchParams.delete(k));
    let out = u.toString();
    if (out.endsWith('/') && u.pathname.length > 1) out = out.slice(0, -1);
    return out;
  } catch (e) {
    return '';
  }
}

function isUrlVisited(normUrl) {
  if (!normUrl) return true;
  return Array.isArray(memory.visitedUrls) && memory.visitedUrls.includes(normUrl);
}

function markUrlVisited(normUrl) {
  if (!normUrl) return;
  if (!Array.isArray(memory.visitedUrls)) memory.visitedUrls = [];
  if (!memory.visitedUrls.includes(normUrl)) {
    memory.visitedUrls.push(normUrl);
    if (memory.visitedUrls.length > MAX_VISITED_URLS) {
      memory.visitedUrls = memory.visitedUrls.slice(-MAX_VISITED_URLS);
    }
  }
}

function recordDomainQuality(url, addedChunks, extractedChars) {
  try {
    const host = new URL(url).hostname.replace(/^www\./, '').toLowerCase();
    if (!host) return;
    if (!memory.domainQuality || typeof memory.domainQuality !== 'object') memory.domainQuality = {};
    const cur = memory.domainQuality[host] || { ok: 0, fail: 0, avgLen: 0 };
    if (addedChunks > 0 && extractedChars >= 180) {
      cur.ok += 1;
      cur.avgLen = Math.round(((cur.avgLen * (cur.ok - 1)) + extractedChars) / cur.ok);
    } else {
      cur.fail += 1;
    }
    memory.domainQuality[host] = cur;
    const keys = Object.keys(memory.domainQuality);
    if (keys.length > 400) {
      delete memory.domainQuality[keys[0]];
    }
  } catch (e) {}
}

function getDomainQualityBonus(host) {
  if (!host || !memory.domainQuality || !memory.domainQuality[host]) return 0;
  const q = memory.domainQuality[host];
  const total = (q.ok || 0) + (q.fail || 0);
  if (total < 2) return 0;
  const ratio = (q.ok || 0) / total;
  if (ratio >= 0.75 && (q.avgLen || 0) >= 350) return 22;
  if (ratio >= 0.5) return 8;
  if (ratio <= 0.2 && total >= 3) return -35;
  return -10;
}

function scoreDiscoveredSublink(sublink, parentHost, topicKeywords = []) {
  const url = normalizeCrawlUrl(sublink && sublink.url);
  if (!url || isUrlVisited(url)) return -999;
  const anchor = String((sublink && sublink.anchor) || '').trim();
  const loUrl = url.toLowerCase();
  const loAnchor = normalizeText(anchor);

  // Ignora páginas de desambiguação, navegação, paywall, login, tags, livros/citações vazias ou arquivos antigos (pré-2025)
  if (isNoiseOrAncientEntry(anchor, url)) return -999;
  if (/desambiguac|disambiguation|editar|imprimir|compartilh|inscreva|cadastre|assine|proxima materia|materia anterior|leia mais|ver mais|saiba mais|politica de privacidade|termos de uso|cookies|fale conosco|anuncie|expediente|newsletter|minha conta|entrar|login/i.test(loAnchor)) return -999;
  if (/(?:especial-publicitario|\/video\/|\/videos\/|\/ao-vivo\/|\/podcasts\/|\/login|\/signin|\/cadastro|\/assine|\/checkout|\/carrinho|\/tag\/|\/tags\/|\/autor\/|\/author\/|\/politica-de-privacidade|\/termos-de-uso|youtube\.com|youtu\.be|books\.google\.|scholar\.google\.|google\.com\/(?:custom|search)|bing\.com\/search|web\.archive\.org|worldcat\.org|doi\.org|issn\.org|isbn|gioscore\.com|sofascore\.|flashscore\.|livescore\.|folha\.uol\.com\.br|estadao\.com\.br|oglobo\.globo\.com|valor\.globo\.com)/i.test(loUrl)) return -999;
  if (/(?:_de_|\/)(?:18\d\d|19\d\d|20[01]\d|202[0-4])(?:[_/?#]|$)/i.test(loUrl)) return -999;
  if (/jogos[_ ]pan-american|belize[_ ]nos/i.test(loUrl + ' ' + loAnchor)) return -999;

  let score = 20;
  let host = '';
  let pathname = '';
  try {
    const u = new URL(url);
    host = u.hostname.replace(/^www\./, '').toLowerCase();
    pathname = u.pathname;
  } catch (e) {
    return -999;
  }

  const currentYear = new Date().getUTCFullYear();
  const yearRe = new RegExp(`\\/(?:${currentYear}|${currentYear + 1})\\/`);

  // Conteúdo editorial atual e fontes abertas de alto conhecimento em PT-BR
  if (/\/(?:noticia|noticias|ciencia|tecnologia|economia|saude|mundo|brasil|artigo|materia|geral|esportes|wiki\/|docs\/)/i.test(pathname)) score += 28;
  if (yearRe.test(pathname)) score += 32;
  if (/agenciabrasil|ibge\.gov\.br|revistapesquisa\.fapesp|bbc\.com|todamateria|brasilescola|tecnoblog|canaltech|developer\.mozilla\.org|drauziovarella|g1\.globo\.com|cnnbrasil|olhardigital|infomoney|metropoles|uol\.com|terra\.com|r7\.com|apnews\.com|npr\.org|theguardian\.com|arstechnica\.com|techcrunch\.com|nasa\.gov|dw\.com|tagesschau\.de|heise\.de|france24\.com|rfi\.fr|futura-sciences\.com|ansa\.it|rainews\.it|ilpost\.it|xataka\.com/i.test(host)) score += 26;
  if (/^(?:pt|en|es|de|fr|it)\.wikipedia\.org$/i.test(host)) score += 18;
  score += getDomainQualityBonus(host);

  // Qualidade da âncora (títulos descritivos de matérias ou conceitos)
  if (anchor.length >= 16 && anchor.length <= 120) score += 20;
  else if (anchor.length >= 8) score += 8;

  // Relevância semântica com o tema atual
  for (const kw of topicKeywords) {
    if (kw.length >= 3 && (loAnchor.includes(kw) || loUrl.includes(kw))) {
      score += 18;
    }
  }

  // Diversidade: pequeno bônus se o sublink leva para outro domínio editorial ou novo subtópico profundo
  if (parentHost && host && host !== parentHost) score += 10;
  if (pathname.split('/').filter(Boolean).length >= 2) score += 6;

  return score;
}

function enqueueFrontierUrl(item) {
  const norm = normalizeCrawlUrl(item && item.url);
  if (!norm || isUrlVisited(norm)) return false;
  const nextDepth = Number((item && item.depth) || 0);
  if (nextDepth > MAX_CRAWL_DEPTH) return false;
  if (/gioscore\.com|sofascore\.|flashscore\.|livescore\.|news\.google\.com\/rss\/articles/i.test(norm)) return false;
  if (pplReasoning && typeof pplReasoning.isForeignOrNoisyText === 'function' && pplReasoning.isForeignOrNoisyText(String((item && item.anchor) || ''), norm)) return false;
  if (!Array.isArray(memory.crawlFrontier)) memory.crawlFrontier = [];
  if (memory.crawlFrontier.some((x) => x && x.url === norm)) return false;
  // Limita a 4 links por domínio na fronteira para evitar que a IA fique presa num único site
  try {
    const targetHost = new URL(norm).hostname.replace(/^www\./, '').toLowerCase();
    let sameHostCount = 0;
    for (const x of memory.crawlFrontier) {
      if (!x || !x.url) continue;
      try {
        if (new URL(x.url).hostname.replace(/^www\./, '').toLowerCase() === targetHost) sameHostCount++;
      } catch (e) {}
    }
    if (sameHostCount >= 4) return false;
  } catch (e) {}
  memory.crawlFrontier.push({
    url: norm,
    topic: String((item && item.topic) || '').trim().slice(0, 60),
    anchor: String((item && item.anchor) || '').trim().slice(0, 120),
    fromUrl: String((item && item.fromUrl) || '').trim().slice(0, 260),
    depth: nextDepth,
    score: Number((item && item.score) || 30),
    queuedAt: Date.now()
  });
  // Mantém a fronteira ordenada pelos melhores sublinks e limitada em RAM
  memory.crawlFrontier.sort((a, b) => (b.score || 0) - (a.score || 0));
  if (memory.crawlFrontier.length > MAX_FRONTIER_URLS) {
    memory.crawlFrontier = memory.crawlFrontier.slice(0, MAX_FRONTIER_URLS);
  }
  return true;
}

function seedFrontierFromSnippets(topic, snippets = []) {
  if (!Array.isArray(snippets) || snippets.length === 0) return 0;
  let queued = 0;
  for (const s of snippets.slice(0, 6)) {
    const m = String(s || '').match(/https?:\/\/[^\s"'<>]+/i);
    if (!m) continue;
    const rawUrl = m[0].replace(/[.,;!?)]+$/, '');
    if (enqueueFrontierUrl({ url: rawUrl, topic, depth: 0, score: 65 })) {
      queued += 1;
    }
  }
  return queued;
}

const ZERO_YIELD_COOLDOWN_MS = 72 * 60 * 60 * 1000; // 72h sem revisitar URL que rendeu 0 fatos novos

function isUrlInZeroYieldCooldown(rawUrl) {
  const norm = normalizeCrawlUrl(rawUrl);
  if (!norm) return false;
  const now = Date.now();
  if (memory.zeroYieldUrls && typeof memory.zeroYieldUrls === 'object') {
    const until = Number(memory.zeroYieldUrls[norm] || 0);
    if (until > now) return true;
  }
  const trail = (memory.webNavStats && Array.isArray(memory.webNavStats.recentTrail)) ? memory.webNavStats.recentTrail : [];
  for (let i = trail.length - 1; i >= 0; i--) {
    const tr = trail[i];
    if (!tr || normalizeCrawlUrl(tr.url) !== norm) continue;
    const ageMs = now - Date.parse(tr.at || 0);
    if (Number.isFinite(ageMs) && ageMs < ZERO_YIELD_COOLDOWN_MS && Number(tr.added || 0) === 0) {
      return true;
    }
  }
  return false;
}

function recordZeroYieldUrl(rawUrl) {
  const norm = normalizeCrawlUrl(rawUrl);
  if (!norm) return;
  if (!memory.zeroYieldUrls || typeof memory.zeroYieldUrls !== 'object') memory.zeroYieldUrls = {};
  memory.zeroYieldUrls[norm] = Date.now() + ZERO_YIELD_COOLDOWN_MS;
  const keys = Object.keys(memory.zeroYieldUrls);
  if (keys.length > 400) {
    const now = Date.now();
    for (const k of keys) {
      if (Number(memory.zeroYieldUrls[k] || 0) <= now) delete memory.zeroYieldUrls[k];
    }
  }
}

function pickNextFrontierItem() {
  if (!Array.isArray(memory.crawlFrontier)) memory.crawlFrontier = [];
  // Remove já visitados e URLs em cooldown por renderem 0 fatos novos
  memory.crawlFrontier = memory.crawlFrontier.filter((x) => x && x.url && !isUrlVisited(x.url) && !isUrlInZeroYieldCooldown(x.url));
  if (memory.crawlFrontier.length === 0) {
    // Recarrega sementes editoriais e técnicas confiáveis (IA, PLN, Segurança, Ciência e Notícias)
    let seeded = 0;
    for (const s of AUTONOMOUS_WEB_SEEDS) {
      if (isUrlInZeroYieldCooldown(s.url)) continue;
      if (enqueueFrontierUrl({ url: s.url, topic: s.topic, depth: 0, score: 50 })) seeded++;
    }
    if (seeded === 0 && AUTONOMOUS_WEB_SEEDS.length > 0) {
      // Rotaciona por TODOS os seeds (não apenas os 4 primeiros do G1) para descobrir novas páginas técnicas e matérias
      const dynamicPortal = AUTONOMOUS_WEB_SEEDS[Math.floor(Date.now() / 60000) % AUTONOMOUS_WEB_SEEDS.length];
      const norm = normalizeCrawlUrl(dynamicPortal.url);
      memory.visitedUrls = (memory.visitedUrls || []).filter((u) => u !== norm);
      enqueueFrontierUrl({ url: norm, topic: dynamicPortal.topic, depth: 0, score: 55 });
    }
  }
  return memory.crawlFrontier.shift() || null;
}

async function exploreWebAutonomously({ startUrl = '', topicHint = '', maxPages = 2, respectUserPriority = true, force = false } = {}) {
  if (!pplSearchWorker || typeof pplSearchWorker.crawlPagePpl !== 'function') {
    return { ok: false, error: 'crawl_worker_unavailable', visited: [], totalAdded: 0 };
  }
  const limitPages = Math.max(1, Math.min(4, Number(maxPages) || 2));
  const visitedRun = [];
  let totalAdded = 0;
  let totalSublinksFound = 0;

  let current = null;
  if (startUrl) {
    const normStart = normalizeCrawlUrl(startUrl);
    if (!normStart) return { ok: false, error: 'invalid_url', visited: [], totalAdded: 0 };
    if (!force && isUrlInZeroYieldCooldown(normStart)) {
      current = pickNextFrontierItem();
    } else {
      // Se o usuário pediu explicitamente uma URL (ou fora de cooldown), permite visitar
      memory.visitedUrls = (memory.visitedUrls || []).filter((u) => u !== normStart);
      current = { url: normStart, topic: String(topicHint || '').trim(), anchor: '', fromUrl: '', depth: 0 };
    }
  } else {
    current = pickNextFrontierItem();
  }

  for (let hop = 0; hop < limitPages && current && current.url; hop++) {
    if (respectUserPriority && isUserChatPriorityActive()) break;

    const normUrl = normalizeCrawlUrl(current.url);
    if (!normUrl) break;
    markUrlVisited(normUrl);

    const crawlRes = await pplSearchWorker.crawlPagePpl(normUrl, 22, 6000);
    if (!crawlRes || !crawlRes.ok) {
      current = pickNextFrontierItem();
      continue;
    }

    const pageTitle = String(crawlRes.title || '').replace(/\s*[-–—|]\s*(?:Wikip[eé]dia.*|g1|G1|UOL|Terra|Folha|Estad[aã]o)$/i, '').trim();
    const rawPageText = String(crawlRes.text || '').trim();
    const pageText = sanitizeExtractedText(rawPageText, pageTitle);
    const rawLinks = Array.isArray(crawlRes.links) ? crawlRes.links : [];
    // Tema herdado da fronteira só vale se a página realmente fala dele; senão usa o título real da página
    // (evita rotular quadrinhos da Marvel como "ciência e espaço descobertas")
    const inheritedTopic = (current.topic && current.topic.length >= 4 && !/^https?:\/\//i.test(current.topic)) ? current.topic : '';
    let inheritedFits = false;
    if (inheritedTopic) {
      const tTerms = extractMeaningfulTerms(inheritedTopic).filter((w) => w.length >= 4);
      const pageNorm = normalizeText(`${pageTitle} ${pageText.slice(0, 1500)}`);
      inheritedFits = tTerms.length === 0 || tTerms.some((t) => pageNorm.includes(t));
    }
    const effectiveTopic = inheritedFits
      ? inheritedTopic
      : (pageTitle.slice(0, 48) || inheritedTopic || 'navegação web autônoma');

    let addedHere = 0;
    let firstChunkSample = '';
    if (pageText.length >= 60 && !isPortalHomepageUrl(normUrl) && !isNoiseOrAncientEntry(pageText, normUrl)) {
      const formatted = chunkLongText(pageTitle || effectiveTopic, pageText, normUrl, 620, 3);
      if (formatted.length === 0) {
        const lead = pageTitle ? `${pageTitle} — ` : '';
        formatted.push(`${(lead + pageText).slice(0, 650)} | Fonte: ${normUrl}`);
      }
      firstChunkSample = formatted[0] || '';
      addedHere = learnFromSnippets(effectiveTopic, formatted, 'web-crawl', { fresh24h: false });
      totalAdded += addedHere;
      // Alimenta diretamente o índice próprio de busca Papaléguas (BM25 + PPLZ + HD Externo)!
      if (nativeCore && typeof nativeCore.indexDocumentsBatch === 'function' && /^https?:\/\//i.test(normUrl)) {
        try {
          nativeCore.indexDocumentsBatch([{
            url: typeof nativeCore.stripTrackingParams === 'function' ? nativeCore.stripTrackingParams(normUrl) : normUrl,
            title: (pageTitle || effectiveTopic || normUrl).slice(0, 140),
            snippet: pageText.replace(/\s+/g, ' ').slice(0, 320),
            source: 'ppl-crawler'
          }]);
        } catch (e) {}
      }
    }
    if (addedHere === 0 && !isPortalHomepageUrl(normUrl)) {
      recordZeroYieldUrl(normUrl);
    }
    recordDomainQuality(normUrl, addedHere, (pageText || '').length);

    // Pontua e enfileira os sublinks descobertos nesta página
    let parentHost = '';
    try { parentHost = new URL(normUrl).hostname.replace(/^www\./, '').toLowerCase(); } catch (e) {}
    const topicKws = tokenizeWords(`${effectiveTopic} ${pageTitle}`).slice(0, 6);
    const scoredLinks = [];
    for (const ln of rawLinks) {
      const sc = scoreDiscoveredSublink(ln, parentHost, topicKws);
      if (sc > 0) {
        const cleanSubUrl = normalizeCrawlUrl(ln.url);
        scoredLinks.push({
          url: cleanSubUrl,
          anchor: String(ln.anchor || '').trim(),
          score: sc
        });
      }
    }
    scoredLinks.sort((a, b) => b.score - a.score);
    totalSublinksFound += scoredLinks.length;

    // Salva os melhores sublinks na fronteira persistente para continuar navegando sozinha!
    for (const sl of scoredLinks.slice(0, 10)) {
      const subTopic = sl.anchor.length >= 8 && sl.anchor.length <= 52 ? sl.anchor : effectiveTopic;
      enqueueFrontierUrl({
        url: sl.url,
        topic: subTopic,
        anchor: sl.anchor,
        fromUrl: normUrl,
        depth: (current.depth || 0) + 1,
        score: sl.score
      });
    }

    // Atualiza estatísticas persistentes e trilha de navegação
    if (!memory.webNavStats) {
      memory.webNavStats = { pagesCrawled: 0, sublinksDiscovered: 0, sublinksFollowed: 0, lastCrawledAt: null, lastUrl: null, recentTrail: [] };
    }
    memory.webNavStats.pagesCrawled += 1;
    memory.webNavStats.sublinksDiscovered += scoredLinks.length;
    if (hop > 0 || (current.depth || 0) > 0) {
      memory.webNavStats.sublinksFollowed += 1;
    }
    memory.webNavStats.lastCrawledAt = new Date().toISOString();
    memory.webNavStats.lastUrl = normUrl;

    const hopRecord = {
      url: normUrl,
      fromUrl: current.fromUrl || '',
      title: pageTitle || normUrl,
      topic: effectiveTopic,
      depth: current.depth || 0,
      added: addedHere,
      sublinksFound: scoredLinks.length,
      elapsedMs: Number(crawlRes.elapsed_ms || 0),
      sample: firstChunkSample.slice(0, 260),
      topSublinks: scoredLinks.slice(0, 5),
      at: new Date().toISOString()
    };
    memory.webNavStats.recentTrail.push({
      url: hopRecord.url,
      fromUrl: hopRecord.fromUrl,
      title: hopRecord.title.slice(0, 110),
      topic: hopRecord.topic,
      depth: hopRecord.depth,
      added: hopRecord.added,
      sublinksFound: hopRecord.sublinksFound,
      at: hopRecord.at
    });
    if (memory.webNavStats.recentTrail.length > MAX_RECENT_TRAIL) {
      memory.webNavStats.recentTrail = memory.webNavStats.recentTrail.slice(-MAX_RECENT_TRAIL);
    }
    visitedRun.push(hopRecord);

    // Escolhe o MELHOR sublink recém-descoberto desta página para seguir imediatamente no próximo salto (navegação real!)
    const nextDirectSublink = scoredLinks.find((sl) => !isUrlVisited(sl.url));
    if (nextDirectSublink) {
      // Remove da fronteira para não visitar 2x
      memory.crawlFrontier = (memory.crawlFrontier || []).filter((x) => x && x.url !== nextDirectSublink.url);
      current = {
        url: nextDirectSublink.url,
        topic: (nextDirectSublink.anchor.length >= 6 && nextDirectSublink.anchor.length <= 52) ? nextDirectSublink.anchor : effectiveTopic,
        anchor: nextDirectSublink.anchor,
        fromUrl: normUrl,
        depth: (current.depth || 0) + 1
      };
    } else {
      current = pickNextFrontierItem();
    }
  }

  if (visitedRun.length > 0) {
    const mainHop = visitedRun[0];
    pushActivityLog({
      source: 'navegacao-web',
      topic: mainHop.topic,
      foundCount: totalSublinksFound,
      addedCount: totalAdded,
      samples: visitedRun.map((v) => v.sample).filter(Boolean).slice(0, 4)
    });
    scheduleSave();
  }

  return {
    ok: visitedRun.length > 0,
    pagesVisited: visitedRun.length,
    totalAdded,
    totalSublinksFound,
    frontierSize: (memory.crawlFrontier || []).length,
    visited: visitedRun
  };
}

function getWebNavigationStats() {
  const st = memory.webNavStats || { pagesCrawled: 0, sublinksDiscovered: 0, sublinksFollowed: 0, lastCrawledAt: null, lastUrl: null, recentTrail: [] };
  return {
    pagesCrawled: st.pagesCrawled || 0,
    sublinksDiscovered: st.sublinksDiscovered || 0,
    sublinksFollowed: st.sublinksFollowed || 0,
    frontierSize: Array.isArray(memory.crawlFrontier) ? memory.crawlFrontier.length : 0,
    visitedCount: Array.isArray(memory.visitedUrls) ? memory.visitedUrls.length : 0,
    lastCrawledAt: st.lastCrawledAt || null,
    lastUrl: st.lastUrl || null,
    recentTrail: (Array.isArray(st.recentTrail) ? st.recentTrail : []).slice(-10).reverse()
  };
}

function postLocalPeerJson(peerUrl, reqPath, bodyObj, timeoutMs = 4500) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    const timer = setTimeout(() => done(null), timeoutMs);
    if (timer.unref) timer.unref();
    try {
      const u = new URL(reqPath, peerUrl);
      const h = u.hostname.toLowerCase();
      if (u.protocol !== 'http:' || (h !== '127.0.0.1' && h !== 'localhost' && h !== '::1' && h !== '[::1]')) {
        clearTimeout(timer);
        return done(null);
      }
      const payload = JSON.stringify(bodyObj || {});
      const req = http.request({
        hostname: u.hostname,
        port: u.port || 80,
        path: u.pathname + u.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(payload),
          'Accept': 'application/json'
        }
      }, (res) => {
        let data = '';
        res.on('data', (c) => { if (data.length < 250000) data += c.toString('utf8'); });
        res.on('end', () => {
          clearTimeout(timer);
          if ((res.statusCode || 0) < 200 || (res.statusCode || 0) >= 300) return done(null);
          try { done(JSON.parse(data)); } catch (e) { done(null); }
        });
      });
      req.on('error', () => { clearTimeout(timer); done(null); });
      req.write(payload);
      req.end();
    } catch (e) {
      clearTimeout(timer);
      done(null);
    }
  });
}

async function talkToNiaraPeer(topicOrMessage = '') {
  const peerBase = process.env.NIARA_PEER_URL || 'http://127.0.0.1:3000';
  const cleanTopic = String(topicOrMessage || '').trim().slice(0, 120);
  const myRecent = getRecentKnowledge(5)
    .filter((e) => e && e.text && e.text.length >= 30)
    .map((e) => ({ topic: e.topic || 'Papaléguas IA', text: String(e.text).slice(0, 620), url: e.sourceUrl || '' }));

  const res = await postLocalPeerJson(peerBase, '/api/peer/message', {
    from: 'Papaléguas IA',
    fromUrl: `http://127.0.0.1:${Number(process.env.PORT) || 8080}`,
    topic: cleanTopic,
    message: cleanTopic || 'Compartilhe seus conhecimentos e aprendizados recentes',
    facts: myRecent
  }, 5000);

  if (!res || !res.ok) {
    return { ok: false, peerUrl: peerBase, added: 0, reply: '' };
  }

  let totalAdded = 0;
  const incoming = Array.isArray(res.sharedFacts) ? res.sharedFacts : [];
  for (const fact of incoming.slice(0, 8)) {
    if (!fact || !fact.text) continue;
    const t = String(fact.topic || cleanTopic || 'Niara IA').trim().slice(0, 70);
    const txt = String(fact.text).trim();
    if (txt.length >= 25) {
      totalAdded += learnFromSnippets(t, [txt], 'peer-niara', { fresh24h: false });
    }
  }

  if (totalAdded > 0) {
    pushActivityLog({
      source: 'peer-niara',
      topic: cleanTopic || 'Troca com Niara IA (localhost:3000)',
      foundCount: incoming.length,
      addedCount: totalAdded,
      samples: incoming.slice(0, 3).map((x) => String(x.text || '').slice(0, 180))
    });
  }

  return {
    ok: true,
    peerName: res.from || 'Niara',
    peerUrl: peerBase,
    added: totalAdded,
    sent: myRecent.length,
    absorbedByPeer: Number(res.absorbed || 0),
    reply: String(res.reply || '').trim(),
    sharedFacts: incoming
  };
}

const INTL_AUTO_STUDY_ROTATION = [
  { locale: { lang: 'en', country: 'US', hl: 'en-US', gl: 'US' }, queries: ['world technology AI news', 'science space discoveries', 'global economy markets'] },
  { locale: { lang: 'es', country: 'ES', hl: 'es', gl: 'ES' }, queries: ['noticias tecnología inteligencia artificial', 'ciencia espacio descubrimientos', 'economía mundial hoy'] },
  { locale: { lang: 'de', country: 'DE', hl: 'de', gl: 'DE' }, queries: ['Technologie KI Nachrichten heute', 'Wissenschaft Raumfahrt Entdeckungen', 'Wirtschaft Deutschland heute'] },
  { locale: { lang: 'fr', country: 'FR', hl: 'fr', gl: 'FR' }, queries: ['actualités technologie intelligence artificielle', 'sciences espace découvertes', 'économie monde aujourd hui'] },
  { locale: { lang: 'it', country: 'IT', hl: 'it', gl: 'IT' }, queries: ['notizie tecnologia intelligenza artificiale', 'scienza spazio scoperte', 'economia Italia oggi'] }
];

async function runInternationalStudyStep() {
  if (!niaraI18n || typeof niaraI18n.fetchLocalizedNewsRss !== 'function') return 0;
  const idx = (memory.studyCycles || 0) % INTL_AUTO_STUDY_ROTATION.length;
  const slot = INTL_AUTO_STUDY_ROTATION[idx];
  const q = slot.queries[Math.floor((memory.studyCycles || 0) / INTL_AUTO_STUDY_ROTATION.length) % slot.queries.length];
  try {
    const items = await niaraI18n.fetchLocalizedNewsRss(q, slot.locale, 4, 4200);
    if (!items || items.length === 0) return 0;
    const added = learnFromSnippets(
      q,
      items.map((it) => ({ text: it.text, url: it.url, publishedAt: it.publishedAt, lang: slot.locale.lang, fresh24h: true })),
      'news',
      { lang: slot.locale.lang, fresh24h: true }
    );
    seedFrontierFromSnippets(q, items.map((it) => `${it.text} | Fonte: ${it.url}`));
    return added;
  } catch (e) {
    return 0;
  }
}

async function runAutonomousStudyCycle(force = false) {
  if (isStudying) return;
  // Prioridade absoluta para perguntas de usuários no chat e proteção automática de CPU!
  if (!force && isUserChatPriorityActive()) return;
  if (!force) {
    try {
      const load1m = (require('os').loadavg && require('os').loadavg()[0]) || 0;
      if (load1m > 4.5) return;
    } catch (e) {}
  }
  isStudying = true;
  try {
    // Ciclo leve (1 tema atual PT-BR a cada 5 min + 1 idioma internacional a cada 3 ciclos): mantém CPU fria e memória fresca!
    const pick1 = await chooseNextTopicAutonomously();
    if (!force && isUserChatPriorityActive()) return;
    const tasks = [
      studyTopicNow(pick1.topic, pick1.kind || 'news', pick1.chosenByAi)
    ];
    if ((memory.studyCycles % 3) === 0) {
      tasks.push(runInternationalStudyStep());
    }
    if ((process.env.PPL_AUTO_CRAWL === '1' || ((memory.studyCycles % 2) === 0 && readCpuTempC() > 0 && readCpuTempC() <= 70)) && !isUserChatPriorityActive()) {
      tasks.push(exploreWebAutonomously({ maxPages: 1, respectUserPriority: true }));
    }
    await Promise.allSettled(tasks);
  } catch (e) {
    swallowed(e, 'niaraLearner:studyCycle');
  } finally {
    isStudying = false;
  }
}

let continuousStarted = false;

function scheduleNextContinuousCycle() {
  if (!continuousStarted) return;
  const delayMs = isUserChatPriorityActive() ? 5000 : CONTINUOUS_GAP_MS;
  studyTimer = setTimeout(async () => {
    try {
      await runAutonomousStudyCycle(false);
    } catch (e) {
      swallowed(e, 'niaraLearner:continuousLoop');
    } finally {
      scheduleNextContinuousCycle();
    }
  }, delayMs);
  if (studyTimer.unref) studyTimer.unref();
}

function startAutonomousLearning() {
  loadMemory();
  if (continuousStarted) return;
  continuousStarted = true;
  const hasFreshChoice = Boolean(
    memory.lastChoice24h &&
    Array.isArray(memory.lastChoice24h.items) &&
    memory.lastChoice24h.items.some((it) => isWithinLast24Hours(it.pubMs || parsePubDateMs(it.publishedAt)))
  );
  const bootDelayMs = hasFreshChoice ? 20000 : 8000;
  // Inicia o estudo contínuo logo após o boot (sem espera de 10 minutos)
  studyTimer = setTimeout(async () => {
    try {
      await runAutonomousStudyCycle(false);
    } catch (e) {
      swallowed(e, 'niaraLearner:bootCycle');
    } finally {
      scheduleNextContinuousCycle();
    }
  }, bootDelayMs);
  if (studyTimer.unref) studyTimer.unref();
}

function getLastChoice24h() {
  const now = Date.now();
  const saved = memory.lastChoice24h;
  if (saved && Array.isArray(saved.items) && saved.items.length > 0) {
    const freshItems = saved.items
      .map((it) => {
        const pubMs = Number(it.pubMs || parsePubDateMs(it.publishedAt) || 0);
        return Object.assign({}, it, {
          pubMs,
          ageLabel: formatRelativeAgePt(pubMs, now)
        });
      })
      .filter((it) => isWithinLast24Hours(it.pubMs, now) && !isNoiseOrAncientEntry(it.title || it.summary || '', it.url || ''))
      .sort((a, b) => (b.pubMs || 0) - (a.pubMs || 0));

    if (freshItems.length > 0) {
      return {
        topic: saved.topic || memory.lastTopic || 'notícias últimas 24h',
        at: saved.at || memory.lastStudiedAt || new Date(now).toISOString(),
        chosenByAi: Boolean(saved.chosenByAi),
        windowHours: 24,
        items: freshItems.slice(0, 6)
      };
    }
  }

  // Fallback: reconstrói a partir das entradas mais frescas (<24h) já salvas na memória
  const freshEntries = memory.entries
    .filter((e) => e && e.text && e.fresh24h && e.kind === 'news' && isWithinLast24Hours(e.ts, now) && !isNoiseOrAncientEntry(e.text, e.sourceUrl || ''))
    .sort((a, b) => (b.ts || 0) - (a.ts || 0));

  if (freshEntries.length > 0) {
    const topTopic = memory.lastTopic || freshEntries[0].topic || 'notícias últimas 24h';
    const matching = freshEntries.filter((e) => normalizeText(e.topic) === normalizeText(topTopic));
    const chosen = (matching.length > 0 ? matching : freshEntries).slice(0, 6);
    return {
      topic: topTopic,
      at: memory.lastStudiedAt || new Date(chosen[0].ts || now).toISOString(),
      chosenByAi: Boolean(memory.lastChosenByAi),
      windowHours: 24,
      items: chosen.map((e) => {
        const rawUrl = e.sourceUrl || ((String(e.text || '').match(/https?:\/\/[^\s<>"']+/) || [])[0] || '');
        const cleanUrl = rawUrl.replace(/[.,;!?)]+$/, '');
        let host = '';
        try { host = cleanUrl ? new URL(cleanUrl).hostname.replace(/^www\./, '') : ''; } catch (err) {}
        const cleanBody = String(e.text || '').replace(/\|\s*Fonte:\s*https?:\/\/\S+/gi, '').trim();
        const dashIdx = cleanBody.indexOf(' — ');
        const title = dashIdx > 6 && dashIdx < 160 ? cleanBody.slice(0, dashIdx) : cleanBody.slice(0, 140);
        const summary = dashIdx > 6 && dashIdx < 160 ? cleanBody.slice(dashIdx + 3) : '';
        return {
          title,
          summary,
          url: cleanUrl,
          host,
          publishedAt: e.publishedAt || new Date(e.ts).toISOString(),
          pubMs: e.ts,
          ageLabel: formatRelativeAgePt(e.ts, now)
        };
      })
    };
  }

  return {
    topic: memory.lastTopic || null,
    at: memory.lastStudiedAt || null,
    chosenByAi: Boolean(memory.lastChosenByAi),
    windowHours: 24,
    items: []
  };
}

function getKnowledgeStats() {
  syncToNativePplMemory();
  const now = Date.now();
  const aiMem = getAiMemPpl();
  let pplNativeCount = 0;
  if (aiMem) {
    try { pplNativeCount = Number(aiMem.mem_count() || 0); } catch (e) {}
  }
  let fresh24hCount = 0;
  for (const e of memory.entries) {
    if (e && e.text && e.fresh24h && isWithinLast24Hours(e.ts, now) && !isNoiseOrAncientEntry(e.text, e.sourceUrl || '')) {
      fresh24hCount += 1;
    }
  }
  return {
    activeEntries: memory.entries.length,
    unlimited: true,
    maxEntries: null,
    hotRamWindow: HOT_RAM_ENTRIES,
    archivedCount: Number(memory.archivedCount || 0),
    totalStored: memory.entries.length + Number(memory.archivedCount || 0),
    fresh24hCount,
    windowHours: 24,
    pplNativeMemoryEntries: pplNativeCount,
    totalLearned: memory.totalLearned,
    studyCycles: memory.studyCycles,
    lastStudiedAt: memory.lastStudiedAt,
    lastTopic: memory.lastTopic,
    lastChosenByAi: Boolean(memory.lastChosenByAi),
    autonomousChoice: true,
    semanticPplMemory: Boolean(aiMem),
    bm25NativePpl: Boolean(getBm25Ppl()),
    webExplorer: getWebNavigationStats()
  };
}

// Corpus amplo e barato (sem dedupe pesado) para o grafo de conceitos e o Edge Grid.
// Varre do fim (mais recente) para o início e para ao atingir o limite.
function getKnowledgeCorpus(limit = 2000) {
  const n = Math.max(1, Math.min(10000, Number(limit) || 2000));
  const out = [];
  const list = memory.entries;
  for (let i = list.length - 1; i >= 0 && out.length < n; i--) {
    const e = list[i];
    if (!e || !e.text || isNoiseEntryCached(e)) continue;
    out.push({ topic: e.topic || '', text: e.text, url: e.sourceUrl || '', lang: e.lang || '', kind: e.kind || '' });
  }
  return out;
}

// Janela de varredura de getRecentKnowledge: entradas são anexadas em ordem cronológica,
// então as últimas 24h ficam no fim do array (evita filtrar 50k itens com regex a cada chamada: ~10s -> ms)
const RECENT_SCAN_WINDOW = 6000;

function getRecentKnowledge(limit = 30, preferredLang = '') {
  const n = Math.max(1, Math.min(100, Number(limit) || 30));
  const targetLang = String(preferredLang || '').trim().toLowerCase().slice(0, 2);
  const now = Date.now();
  const matchesLang = (e) => {
    if (!targetLang || !niaraI18n) return true;
    const entryLang = e.lang || niaraI18n.detectTextLanguage(`${e.topic || ''} ${e.text || ''}`, e.sourceUrl || '');
    return entryLang === targetLang;
  };

  const enrich = (e) => Object.assign({}, e, {
    text: (/&lt;[a-z/]|&amp;nbsp;|<a\s+href=|<font\s+color=/i.test(String(e.text || ''))) ? stripEncodedAndRawHtml(e.text) : e.text,
    lang: e.lang || (niaraI18n ? niaraI18n.detectTextLanguage(`${e.topic || ''} ${e.text || ''}`, e.sourceUrl || '') : 'pt'),
    within24h: isWithinLast24Hours(e.ts, now),
    ageLabel: formatRelativeAgePt(e.ts, now)
  });

  const normTopicKey = (s) => String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

  const titleTokenSet = (e) => {
    const head = String((e && e.text) || '').split(/\s+[—–|-]\s+/)[0] || String((e && e.text) || '').slice(0, 90);
    return new Set(normTopicKey(head).split(' ').filter((w) => w.length >= 4));
  };

  // Deduplica por URL/título similar e garante diversidade de assuntos (1 card por tópico na 1ª passada)
  const diversifyAndDedupe = (list, maxItems) => {
    const seenUrls = new Set();
    const seenTitleSets = [];
    const seenHeadKeys = new Set();
    const uniqueClean = [];

    for (const e of list) {
      if (!e || !e.text) continue;
      const uKey = String(e.sourceUrl || '').trim().toLowerCase().replace(/#.*$/, '').replace(/[?&]utm_[^&]+/g, '');
      if (uKey && seenUrls.has(uKey)) continue;

      const headNorm = normTopicKey(String(e.text).slice(0, 65));
      if (headNorm.length >= 16 && seenHeadKeys.has(headNorm)) continue;

      const tSet = titleTokenSet(e);
      let tooSimilar = false;
      if (tSet.size >= 3) {
        for (const prev of seenTitleSets) {
          let inter = 0;
          for (const w of tSet) { if (prev.has(w)) inter++; }
          const minSz = Math.min(tSet.size, prev.size);
          if (minSz >= 3 && (inter / minSz) >= 0.62) { tooSimilar = true; break; }
        }
      }
      if (tooSimilar) continue;

      if (uKey) seenUrls.add(uKey);
      if (headNorm.length >= 16) seenHeadKeys.add(headNorm);
      if (tSet.size >= 3) seenTitleSets.push(tSet);
      uniqueClean.push(e);
    }

    // Passada 1: no máximo 1 card por tópico (evita 3 cards seguidos de "michael caine")
    const picked = [];
    const pickedIds = new Set();
    const topicCounts = new Map();
    for (const e of uniqueClean) {
      if (picked.length >= maxItems) break;
      const tk = normTopicKey(e.topic || '') || normTopicKey(String(e.text).slice(0, 32));
      if ((topicCounts.get(tk) || 0) >= 1) continue;
      topicCounts.set(tk, 1);
      picked.push(e);
      pickedIds.add(e);
    }

    // Passada 2 (fallback se houver poucos tópicos distintos): permite até 2 por tópico sem repetir lado a lado
    if (picked.length < maxItems) {
      for (const e of uniqueClean) {
        if (picked.length >= maxItems) break;
        if (pickedIds.has(e)) continue;
        const tk = normTopicKey(e.topic || '') || normTopicKey(String(e.text).slice(0, 32));
        if ((topicCounts.get(tk) || 0) >= 2) continue;
        const lastTk = picked.length > 0 ? (normTopicKey(picked[picked.length - 1].topic || '') || '') : '';
        if (tk && tk === lastTk) continue;
        topicCounts.set(tk, (topicCounts.get(tk) || 0) + 1);
        picked.push(e);
        pickedIds.add(e);
      }
    }

    return picked;
  };

  // 1) Prioridade máxima: notícias verificadas publicadas nas ÚLTIMAS 24 HORAS (fresh24h) no idioma do aparelho
  const scanList = memory.entries.length > RECENT_SCAN_WINDOW
    ? memory.entries.slice(-RECENT_SCAN_WINDOW)
    : memory.entries;
  const freshNews24h = scanList
    .filter((e) => (
      e && e.text &&
      e.fresh24h &&
      e.kind === 'news' &&
      isWithinLast24Hours(e.ts, now) &&
      matchesLang(e) &&
      !isNoiseEntryCached(e)
    ))
    .sort((a, b) => (b.ts || 0) - (a.ts || 0));

  const diversifiedFresh = diversifyAndDedupe(freshNews24h, n);
  if (diversifiedFresh.length >= Math.min(n, 6)) {
    return diversifiedFresh.map(enrich);
  }

  // 2) Complementa com outras entradas limpas aprendidas nas últimas 24h NO MESMO IDIOMA (nunca mistura PT em idiomas estrangeiros!)
  const other24h = scanList
    .filter((e) => (
      e && e.text &&
      !e.fresh24h &&
      e.kind !== 'web-crawl' &&
      isWithinLast24Hours(e.ts, now) &&
      matchesLang(e) &&
      !/\[parte\s+[2-9]\d*\]/i.test(e.text) &&
      !isNoiseEntryCached(e)
    ))
    .sort((a, b) => (b.ts || 0) - (a.ts || 0));

  const combined24h = diversifyAndDedupe(freshNews24h.concat(other24h), n);
  if (combined24h.length > 0) {
    return combined24h.map(enrich);
  }

  // 3) Fallback extremo mantendo estritamente o idioma solicitado (varre do fim e para cedo)
  const fallbackList = [];
  for (let i = memory.entries.length - 1; i >= 0 && fallbackList.length < n * 3; i--) {
    const e = memory.entries[i];
    if (e && e.text && matchesLang(e) && !isNoiseEntryCached(e)) fallbackList.push(e);
  }
  return diversifyAndDedupe(fallbackList, n).map(enrich);
}

function getActivityLog(limit = 25) {
  const n = Math.max(1, Math.min(40, Number(limit) || 25));
  return (Array.isArray(memory.activityLog) ? memory.activityLog : []).slice(-n).reverse();
}

loadMemory();

module.exports = {
  startAutonomousLearning,
  runAutonomousStudyCycle,
  studyTopicNow,
  exploreWebAutonomously,
  getWebNavigationStats,
  chunkLongText,
  learnFromSnippets,
  assessKnowledgeRelevance,
  decodeHtmlEntities,
  pushActivityLog,
  recall,
  reinforceMemory,
  stemPtWord,
  getLastChoice24h,
  getKnowledgeStats,
  getRecentKnowledge,
  getKnowledgeCorpus,
  getActivityLog,
  talkToNiaraPeer
};
