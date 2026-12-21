'use strict';

/**
 * Papaléguas IA — Telemetria e Curadoria de Coleta do APK Android
 *
 * Registra (de forma anônima e segura) o que o APK Android está coletando e enviando
 * para evoluir a Papaléguas IA: conversas, links 🔗 extraídos, correções ensinadas
 * e contribuições voluntárias (opt-in) com fila de quarentena/aprovação no Admin.
 */

const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '../../papaleguas/data');
const STORE_FILE = path.join(DATA_DIR, 'apk_ai_contributions.json');
const MAX_ITEMS = 200;

let store = {
  version: 1,
  updatedAt: new Date().toISOString(),
  totals: {
    events: 0,
    learnedBlocks: 0,
    linksExtracted: 0,
    teachings: 0,
    optInSubmitted: 0,
    optInApproved: 0
  },
  byCountry: {},
  byLang: {},
  items: []
};

let saveTimer = null;

function loadStore() {
  try {
    if (!fs.existsSync(STORE_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
    if (raw && typeof raw === 'object') {
      store.totals = Object.assign({}, store.totals, raw.totals || {});
      store.byCountry = (raw.byCountry && typeof raw.byCountry === 'object') ? raw.byCountry : {};
      store.byLang = (raw.byLang && typeof raw.byLang === 'object') ? raw.byLang : {};
      store.items = Array.isArray(raw.items) ? raw.items.slice(0, MAX_ITEMS) : [];
      store.updatedAt = raw.updatedAt || store.updatedAt;
    }
  } catch (e) {}
}

function saveNow() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    store.updatedAt = new Date().toISOString();
    const tmp = `${STORE_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
    fs.renameSync(tmp, STORE_FILE);
  } catch (e) {}
}

function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    saveNow();
  }, 2000);
  if (saveTimer.unref) saveTimer.unref();
}

function isApkRequest(req, body = null) {
  if (body && (body.fromApk === true || body.nativeApk === true || String(body.client || '').toLowerCase() === 'android-apk')) {
    return true;
  }
  if (!req || !req.headers) return false;
  const h = req.headers;
  if (String(h['x-papaleguas-apk'] || '') === '1') return true;
  const ref = String(h.referer || h.referrer || '');
  if (/[?&](?:native_apk=1|app=android)\b/i.test(ref)) return true;
  const ua = String(h['user-agent'] || '');
  if (/PapaleguasAndroid|;\s*wv\)/i.test(ua)) return true;
  return false;
}

function sanitizeText(s, maxLen = 240) {
  return String(s || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function isSpamOrNoisy(s) {
  const txt = String(s || '').trim();
  if (txt.length < 6) return true;
  if (/(?:<script|javascript:|onerror=|onload=|window\.cdaaas|RLCONF)/i.test(txt)) return true;
  if (/(.{8,40})\1{3,}/.test(txt)) return true;
  return false;
}

function recordApkAiEvent({
  type = 'chat',
  topic = '',
  preview = '',
  engine = '',
  lang = 'pt',
  country = 'BR',
  learnedBlocks = 0,
  latencyMs = 0,
  sourceUrl = '',
  status = 'saved'
} = {}) {
  const cleanTopic = sanitizeText(topic, 120);
  const cleanPreview = sanitizeText(preview, 220);
  const cleanLang = String(lang || 'pt').toLowerCase().slice(0, 8);
  const cleanCountry = String(country || 'BR').toUpperCase().slice(0, 4);
  const blocks = Math.max(0, Math.round(Number(learnedBlocks) || 0));

  const item = {
    id: `apk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    at: new Date().toISOString(),
    type: String(type || 'chat'),
    topic: cleanTopic || '(sem tema)',
    preview: cleanPreview,
    engine: sanitizeText(engine, 60),
    lang: cleanLang,
    country: cleanCountry,
    learnedBlocks: blocks,
    latencyMs: Math.max(0, Math.round(Number(latencyMs) || 0)),
    sourceUrl: sanitizeText(sourceUrl, 220),
    status: String(status || 'saved')
  };

  store.totals.events = (store.totals.events || 0) + 1;
  store.totals.learnedBlocks = (store.totals.learnedBlocks || 0) + blocks;
  if (item.type === 'link_learn') store.totals.linksExtracted = (store.totals.linksExtracted || 0) + 1;
  if (item.type === 'teaching') store.totals.teachings = (store.totals.teachings || 0) + 1;
  if (item.type === 'contribute') store.totals.optInSubmitted = (store.totals.optInSubmitted || 0) + 1;

  store.byLang[cleanLang] = (store.byLang[cleanLang] || 0) + 1;
  store.byCountry[cleanCountry] = (store.byCountry[cleanCountry] || 0) + 1;

  store.items.unshift(item);
  if (store.items.length > MAX_ITEMS) store.items.length = MAX_ITEMS;
  scheduleSave();
  return item;
}

function submitApkContribution({ topic = '', content = '', sourceUrl = '', lang = 'pt', country = 'BR' } = {}) {
  const cleanContent = sanitizeText(content, 480);
  if (isSpamOrNoisy(cleanContent)) {
    return { ok: false, error: 'content_rejected_noise' };
  }
  const cleanTopic = sanitizeText(topic || cleanContent.slice(0, 80), 100);
  const item = recordApkAiEvent({
    type: 'contribute',
    topic: cleanTopic,
    preview: cleanContent,
    engine: 'APK Opt-in (Quarentena)',
    lang,
    country,
    learnedBlocks: 0,
    sourceUrl,
    status: 'quarantine'
  });
  saveNow();
  return { ok: true, item };
}

function approveContribution(id, niaraLearner = null) {
  const target = store.items.find((it) => it && it.id === id);
  if (!target) return { ok: false, error: 'not_found' };
  if (target.status === 'approved') return { ok: true, alreadyApproved: true, item: target };

  let added = 0;
  if (niaraLearner && typeof niaraLearner.learnFromSnippets === 'function') {
    try {
      const txt = target.sourceUrl ? `${target.preview} | Fonte: ${target.sourceUrl}` : target.preview;
      const res = niaraLearner.learnFromSnippets(target.topic || 'apk', [txt], 'evergreen', { lang: target.lang || 'pt' });
      added = (res && typeof res.added === 'number') ? res.added : 1;
    } catch (e) {}
  }
  target.status = 'approved';
  target.learnedBlocks = Math.max(target.learnedBlocks || 0, added || 1);
  store.totals.optInApproved = (store.totals.optInApproved || 0) + 1;
  store.totals.learnedBlocks = (store.totals.learnedBlocks || 0) + (added || 1);
  saveNow();
  return { ok: true, added: added || 1, item: target };
}

function clearEvents() {
  store.items = [];
  store.totals = {
    events: 0,
    learnedBlocks: 0,
    linksExtracted: 0,
    teachings: 0,
    optInSubmitted: 0,
    optInApproved: 0
  };
  store.byCountry = {};
  store.byLang = {};
  saveNow();
  return { ok: true };
}

function getSnapshot(limit = 60) {
  const quarantineCount = store.items.filter((it) => it && it.status === 'quarantine').length;
  return {
    ok: true,
    updatedAt: store.updatedAt,
    totals: Object.assign({}, store.totals, { quarantineCount }),
    byCountry: store.byCountry,
    byLang: store.byLang,
    items: store.items.slice(0, Math.max(1, Math.min(MAX_ITEMS, Number(limit) || 60)))
  };
}

loadStore();

module.exports = {
  isApkRequest,
  recordApkAiEvent,
  submitApkContribution,
  approveContribution,
  clearEvents,
  getSnapshot
};
