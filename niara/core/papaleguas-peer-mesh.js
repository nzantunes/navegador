'use strict';

/**
 * Papaléguas ↔ Niara Symbiotic Peer Mesh (niara-mesh-v1 • Localhost Only)
 *
 * Permite que a Papaléguas IA (porta 8080) e a Niara Standalone (porta 3000)
 * troquem conhecimento, regras aprendidas, fatos .pplmem e sínteses curadas
 * em mão dupla de forma 100% automática, segura e restrita a 127.0.0.1.
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const { URL } = require('url');

const niaraLearner = require('./niara-learner');
const pplReasoning = require('./ppl-reasoning');
const knowledgeGate = require('./ppl-knowledge-gate');
let pplAiWorker = null;
try { pplAiWorker = require('./ppl-ai-worker'); } catch (e) {}

const DATA_DIR = path.join(__dirname, '..', '..', 'papaleguas', 'data');
const STATE_FILE = path.join(DATA_DIR, 'peer_mesh_state.json');

const SELF_NAME = 'Papaléguas IA';
const SELF_PORT = Number(process.env.PORT || 8080);
const DEFAULT_PEER_PORTS = [3000, 3001, 3002];
const SYNC_INTERVAL_MS = 120 * 1000; // 2 min
const INITIAL_DELAY_MS = 18 * 1000;
const MAX_LOG = 50;

let state = {
  version: 1,
  protocol: 'niara-mesh-v1',
  enabled: true,
  totalExchanges: 0,
  factsReceived: 0,
  factsSent: 0,
  rulesSyncedIn: 0,
  rulesSyncedOut: 0,
  lastExchangeAt: null,
  peers: [],
  exchangeLog: []
};

const seenFactHashes = new Set();
let loopTimer = null;
let saveTimer = null;
let inFlight = false;

function isLocalAddress(reqOrHost) {
  if (!reqOrHost) return false;
  if (typeof reqOrHost === 'string') {
    const h = reqOrHost.toLowerCase();
    return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '::ffff:127.0.0.1';
  }
  const ra = String((reqOrHost.socket && reqOrHost.socket.remoteAddress) || '').toLowerCase();
  return ra === '127.0.0.1' || ra === '::1' || ra === '::ffff:127.0.0.1';
}

function normalizeLocalPeerUrl(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (/^\d{2,5}$/.test(s)) s = `http://127.0.0.1:${s}`;
  if (!/^http:\/\//i.test(s)) return '';
  try {
    const u = new URL(s);
    if (!isLocalAddress(u.hostname)) return '';
    const port = Number(u.port || 80);
    if (port === SELF_PORT) return '';
    return `http://127.0.0.1:${port}`;
  } catch (e) {
    return '';
  }
}

function factHash(topic, text) {
  return `${String(topic || '').toLowerCase().slice(0, 40)}|${String(text || '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 140)}`;
}

function loadState() {
  try {
    if (!fs.existsSync(STATE_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (raw && typeof raw === 'object') {
      state = Object.assign({}, state, raw);
      if (!Array.isArray(state.peers)) state.peers = [];
      if (!Array.isArray(state.exchangeLog)) state.exchangeLog = [];
    }
  } catch (e) {}
}

function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = `${STATE_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
      fs.renameSync(tmp, STATE_FILE);
    } catch (e) {}
  }, 1500);
  if (saveTimer.unref) saveTimer.unref();
}

function pushLog(entry) {
  state.exchangeLog.unshift(Object.assign({ at: new Date().toISOString() }, entry));
  if (state.exchangeLog.length > MAX_LOG) state.exchangeLog = state.exchangeLog.slice(0, MAX_LOG);
}

function upsertPeer(patch) {
  if (!patch || !patch.url) return null;
  const idx = state.peers.findIndex((p) => p && p.url === patch.url);
  if (idx >= 0) {
    state.peers[idx] = Object.assign({}, state.peers[idx], patch);
    return state.peers[idx];
  }
  const p = Object.assign({
    url: patch.url,
    name: patch.name || 'Niara Standalone',
    protocol: patch.protocol || 'niara-mesh-v1',
    model: patch.model || '',
    memCount: 0,
    online: true,
    lastSeenAt: new Date().toISOString()
  }, patch);
  state.peers.push(p);
  return p;
}

function httpLocalJson(urlStr, { method = 'GET', body = null, timeoutMs = 8000 } = {}) {
  return new Promise((resolve) => {
    let doneFlag = false;
    const finish = (v) => { if (!doneFlag) { doneFlag = true; resolve(v); } };
    let u;
    try { u = new URL(urlStr); } catch (e) { return finish({ ok: false, error: 'invalid_url' }); }
    if (!isLocalAddress(u.hostname)) return finish({ ok: false, error: 'localhost_only' });

    const payload = body !== null ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const req = http.request({
      hostname: '127.0.0.1',
      port: Number(u.port || 80),
      path: `${u.pathname}${u.search || ''}`,
      method,
      headers: Object.assign(
        { Accept: 'application/json' },
        payload ? { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': payload.length } : {}
      )
    }, (res) => {
      const chunks = [];
      let total = 0;
      res.on('data', (c) => {
        total += c.length;
        if (total <= 512 * 1024) chunks.push(c);
      });
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        try {
          const json = JSON.parse(raw);
          finish({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, json });
        } catch (e) {
          finish({ ok: false, status: res.statusCode, error: 'invalid_json' });
        }
      });
    });
    req.setTimeout(timeoutMs, () => {
      try { req.destroy(); } catch (e) {}
      finish({ ok: false, error: 'timeout' });
    });
    req.on('error', (err) => finish({ ok: false, error: err && err.message ? err.message : 'net_err' }));
    if (payload) req.write(payload);
    req.end();
  });
}

function getLocalMemCount() {
  try {
    const st = niaraLearner && typeof niaraLearner.getKnowledgeStats === 'function'
      ? niaraLearner.getKnowledgeStats()
      : null;
    return Number((st && (st.pplNativeMemoryEntries || st.activeEntries || st.totalEntries)) || 0);
  } catch (e) {
    return 0;
  }
}

function getModelLabel() {
  try {
    const st = pplAiWorker && typeof pplAiWorker.getStatus === 'function' ? pplAiWorker.getStatus() : null;
    if (st && st.info && st.info.name) {
      return `${st.info.name} (${st.info.quant || 'Q8_4'})`;
    }
  } catch (e) {}
  return 'papaleguas-3b-q8_4';
}

/**
 * Monta pacote de conhecimento verificado da Papaléguas IA para compartilhar com a Niara.
 */
let exportCursor = 0;

function exportLocalKnowledge(limit = 10) {
  const pool = [];
  const seen = new Set();
  const pushUnique = (item) => {
    if (!item || !item.text) return;
    const key = String(item.text).replace(/\|\s*Fonte:\s*https?:\/\/\S+/gi, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 90);
    if (!key || seen.has(key)) return;
    seen.add(key);
    pool.push(item);
  };

  if (pplReasoning && typeof pplReasoning.getUserCorrections === 'function') {
    for (const r of pplReasoning.getUserCorrections(8)) {
      const ans = (r && (r.learnedFact || r.goodAnswer || r.hint)) || '';
      if (ans.length >= 10 && knowledgeGate.isMeaningfulRule(ans)) {
        pushUnique({
          topic: String((r && (r.question || r.pattern)) || 'regra verificada').slice(0, 80),
          text: `[Regra Verificada] ${ans}`,
          kind: 'rule'
        });
      }
    }
  }

  if (pplReasoning && typeof pplReasoning.getRecentCurated === 'function') {
    for (const c of pplReasoning.getRecentCurated(16)) {
      if (c && c.answer && c.answer.length >= 40) {
        pushUnique({
          topic: String(c.question || 'síntese papaléguas').slice(0, 80),
          text: `${c.question ? `${c.question} — ` : ''}${c.answer}`.slice(0, 620),
          kind: c.category === 'ppl_code' ? 'ppl_code' : 'distilled'
        });
      }
    }
  }

  if (niaraLearner && typeof niaraLearner.getRecentKnowledge === 'function') {
    const recent = niaraLearner.getRecentKnowledge(24, 'pt') || [];
    for (const item of recent) {
      if (!item) continue;
      const body = String(item.summary || item.preview || item.text || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      const url = String(item.url || '').trim();
      if (body.length < 40) continue;
      if (pplReasoning && typeof pplReasoning.isForeignOrNoisyText === 'function' && pplReasoning.isForeignOrNoisyText(body, url)) continue;
      pushUnique({
        topic: String(item.topic || 'papaléguas').slice(0, 80),
        text: url ? `${body.slice(0, 560)} | Fonte: ${url}` : body.slice(0, 620),
        url,
        kind: item.source || 'evergreen'
      });
    }
  }

  // Rotaciona a janela do pool a cada troca para enviar conhecimentos novos e variados (sem repetir sempre o topo!)
  const facts = [];
  if (pool.length > 0) {
    const start = exportCursor % pool.length;
    exportCursor = (exportCursor + Math.min(limit, pool.length)) % Math.max(1, pool.length);
    for (let i = 0; i < Math.min(limit, pool.length); i++) {
      facts.push(pool[(start + i) % pool.length]);
    }
  }
  const rulesOut = facts.filter((f) => f.kind === 'rule').length;
  if (rulesOut > 0) state.rulesSyncedOut += rulesOut;
  return facts;
}

/**
 * Absorve conhecimento vindo da Niara Standalone na memória .pplmem + raciocínio da Papaléguas IA.
 */
function absorbIncomingFacts(fromName, rawFacts = []) {
  let added = 0;
  let rulesIn = 0;
  const byTopic = new Map();

  for (const f of (Array.isArray(rawFacts) ? rawFacts : [])) {
    if (!f) continue;
    const kind = String((f && f.kind) || 'peer').toLowerCase();
    const topic = String((f && f.topic) || fromName || 'niara').trim().slice(0, 80);
    const url = String((f && f.url) || '').trim();
    const text = String(typeof f === 'string' ? f : (f.text || '')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (text.length < 25) continue;
    if (pplReasoning && typeof pplReasoning.isForeignOrNoisyText === 'function' && pplReasoning.isForeignOrNoisyText(text, url)) continue;
    {
      const gate = knowledgeGate.assessKnowledgeRelevance(topic, text, url, kind);
      if (!gate.ok) { state.factsRejected = (state.factsRejected || 0) + 1; continue; }
    }

    const h = factHash(topic, text);
    if (seenFactHashes.has(h)) continue;
    seenFactHashes.add(h);
    if (seenFactHashes.size > 4000) {
      const first = seenFactHashes.values().next().value;
      if (first) seenFactHashes.delete(first);
    }

    // Regras ensinadas pelo usuário na Niara -> sincronizadas automaticamente na memória de raciocínio da Papaléguas!
    if (kind === 'rule' && pplReasoning && typeof pplReasoning.learnCorrection === 'function') {
      const cleanRule = text.replace(/^\[Regra Verificada\]\s*/i, '').trim();
      if (cleanRule.length >= 10) {
        try {
          pplReasoning.learnCorrection(topic, cleanRule);
          rulesIn++;
        } catch (e) {}
      }
    }

    // Sínteses destiladas -> curadoria compartilhada para treino SFT/LoRA
    if (kind === 'distilled' && pplReasoning && typeof pplReasoning.verifyAndPolishAnswer === 'function') {
      try {
        pplReasoning.verifyAndPolishAnswer(topic, text, [], { source: `peer:${fromName}` });
      } catch (e) {}
    }

    if (!byTopic.has(topic)) byTopic.set(topic, []);
    byTopic.get(topic).push(url && !text.includes('Fonte:') ? `${text.slice(0, 560)} | Fonte: ${url}` : text.slice(0, 640));
    added++;
  }

  if (niaraLearner && typeof niaraLearner.learnFromSnippets === 'function') {
    for (const [topic, snippets] of byTopic.entries()) {
      try {
        niaraLearner.learnFromSnippets(topic, snippets, 'peer-niara');
      } catch (e) {}
    }
  }
  if (rulesIn > 0 && pplReasoning && typeof pplReasoning.flushStoreNow === 'function') {
    pplReasoning.flushStoreNow();
  }

  state.factsReceived += added;
  state.rulesSyncedIn += rulesIn;
  return { added, rulesIn };
}

function getHandshakePayload() {
  return {
    ok: true,
    protocol: 'niara-mesh-v1',
    name: SELF_NAME,
    port: SELF_PORT,
    model: getModelLabel(),
    memCount: getLocalMemCount(),
    symbiotic: true
  };
}

function summarizeFactsForLog(list, max = 5) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const f of list) {
    if (!f) continue;
    const raw = typeof f === 'string' ? f : (f.text || '');
    const clean = String(raw).replace(/\|\s*Fonte:\s*https?:\/\/\S+/gi, '').replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    out.push({
      topic: String((f && f.topic) || '').trim().slice(0, 60),
      text: clean.slice(0, 170),
      kind: String((f && f.kind) || 'fact').slice(0, 24)
    });
    if (out.length >= max) break;
  }
  return out;
}

function handleIncomingPeerMessage(body = {}) {
  const from = String(body.from || 'Niara Standalone').trim().slice(0, 60);
  const fromUrl = normalizeLocalPeerUrl(body.fromUrl || '');
  const topic = String(body.topic || '').trim().slice(0, 80);
  const message = String(body.message || '').trim().slice(0, 800);
  const incomingFacts = Array.isArray(body.facts) ? body.facts : [];

  if (fromUrl) {
    upsertPeer({ url: fromUrl, name: from, protocol: 'niara-mesh-v1', online: true, lastSeenAt: new Date().toISOString() });
  }

  const { added, rulesIn } = absorbIncomingFacts(from, incomingFacts);
  const sharedFacts = exportLocalKnowledge(10);

  let reply = '';
  const lookupQ = String(topic || message).trim();
  const isGeneralAsk = !lookupQ || /^(?:o\s+que\s+(?:voc[eê]\s+)?(?:aprendeu|est[aá]\s+aprendendo)|compartilhe|novidades|sincroniza)/i.test(lookupQ);
  let recalled = [];

  if (!isGeneralAsk && lookupQ.length >= 3 && niaraLearner && typeof niaraLearner.recall === 'function') {
    try {
      recalled = (niaraLearner.recall(lookupQ, 4) || []).filter((x) => {
        const s = typeof x === 'string' ? x : (x && x.text) || '';
        return s.length >= 25 && !(pplReasoning && pplReasoning.isForeignOrNoisyText(s));
      });
      recalled.slice(0, 4).forEach((r) => {
        const txt = typeof r === 'string' ? r : (r && r.text) || '';
        sharedFacts.unshift({ topic: lookupQ.slice(0, 70), text: txt.slice(0, 620), kind: 'pplmem-recall' });
      });
    } catch (e) {}
  }

  if (recalled.length > 0) {
    reply = `Olá ${from}! Sobre "${lookupQ}", compartilhei ${recalled.length} fato(s) verificado(s) da memória .pplmem da ${SELF_NAME} e absorvi +${added} fato(s) (${rulesIn} regra(s)) seus.`;
  } else {
    reply = `Olá ${from}! Absorvi +${added} fato(s) novo(s) (${rulesIn} regra(s)) e estou enviando ${sharedFacts.length} conhecimento(s) verificado(s) da ${SELF_NAME} para evoluirmos juntas!`;
  }

  state.totalExchanges += 1;
  state.factsSent += sharedFacts.length;
  state.lastExchangeAt = new Date().toISOString();
  pushLog({
    type: 'incoming',
    peer: from,
    url: fromUrl,
    topic: lookupQ.slice(0, 70),
    absorbed: added,
    rulesIn,
    sent: sharedFacts.length,
    receivedItems: summarizeFactsForLog(incomingFacts, 5),
    sentItems: summarizeFactsForLog(sharedFacts, 5)
  });
  scheduleSave();

  return {
    ok: true,
    from: SELF_NAME,
    fromUrl: `http://127.0.0.1:${SELF_PORT}`,
    absorbed: added,
    rulesIn,
    reply,
    sharedFacts,
    memCount: getLocalMemCount()
  };
}

async function discoverAndSyncCycle() {
  if (!state.enabled || inFlight) return { ok: false, skipped: 'busy_or_disabled' };
  // Respeita prioridade absoluta ao usuário conversando no chat
  if (pplAiWorker && typeof pplAiWorker.isUserRecentlyActive === 'function' && pplAiWorker.isUserRecentlyActive(15000)) {
    return { ok: false, skipped: 'user_active' };
  }
  inFlight = true;
  try {
    for (const port of DEFAULT_PEER_PORTS) {
      if (port === SELF_PORT) continue;
      const base = `http://127.0.0.1:${port}`;
      const hs = await httpLocalJson(`${base}/api/peer/handshake`, { timeoutMs: 2500 });
      if (!hs.ok || !hs.json || hs.json.protocol !== 'niara-mesh-v1') continue;

      const peer = upsertPeer({
        url: base,
        name: hs.json.name || `Niara-${port}`,
        protocol: 'niara-mesh-v1',
        model: hs.json.model || '',
        memCount: Number(hs.json.memCount || 0),
        online: true,
        lastSeenAt: new Date().toISOString()
      });

      const myFacts = exportLocalKnowledge(8);
      const topicObj = myFacts.find((f) => f && f.topic && f.kind !== 'rule');
      const topic = topicObj ? topicObj.topic : 'novidades e aprendizado recente';

      const ex = await httpLocalJson(`${base}/api/peer/message`, {
        method: 'POST',
        body: {
          from: SELF_NAME,
          fromUrl: `http://127.0.0.1:${SELF_PORT}`,
          topic,
          message: `Sincronização evolutiva mútua sobre "${topic}": estou enviando ${myFacts.length} conhecimentos verificados. O que você aprendeu de novo?`,
          facts: myFacts
        },
        timeoutMs: 12000
      });

      if (ex.ok && ex.json) {
        const { added, rulesIn } = absorbIncomingFacts(peer.name, ex.json.sharedFacts || []);
        peer.memCount = Number(ex.json.memCount || peer.memCount || 0);
        peer.lastSeenAt = new Date().toISOString();
        state.totalExchanges += 1;
        state.factsSent += myFacts.length;
        state.lastExchangeAt = new Date().toISOString();
        pushLog({
          type: 'outgoing',
          peer: peer.name,
          url: base,
          topic,
          sent: myFacts.length,
          absorbed: added,
          rulesIn,
          peerReply: String(ex.json.reply || '').slice(0, 220),
          sentItems: summarizeFactsForLog(myFacts, 5),
          receivedItems: summarizeFactsForLog(ex.json.sharedFacts || [], 5)
        });
        scheduleSave();
      }
    }
    return { ok: true, status: getStatus() };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : 'sync_error' };
  } finally {
    inFlight = false;
  }
}

function getStatus() {
  return {
    ok: true,
    self: SELF_NAME,
    port: SELF_PORT,
    protocol: 'niara-mesh-v1',
    model: getModelLabel(),
    memCount: getLocalMemCount(),
    enabled: state.enabled,
    totalExchanges: state.totalExchanges,
    factsReceived: state.factsReceived,
    factsSent: state.factsSent,
    rulesSyncedIn: state.rulesSyncedIn,
    rulesSyncedOut: state.rulesSyncedOut,
    lastExchangeAt: state.lastExchangeAt,
    peers: state.peers,
    recentExchanges: state.exchangeLog.slice(0, 10)
  };
}

function start() {
  loadState();
  if (loopTimer) return;
  const initTimer = setTimeout(() => {
    discoverAndSyncCycle().catch(() => {});
  }, INITIAL_DELAY_MS);
  if (initTimer.unref) initTimer.unref();

  loopTimer = setInterval(() => {
    discoverAndSyncCycle().catch(() => {});
  }, SYNC_INTERVAL_MS);
  if (loopTimer.unref) loopTimer.unref();
}

module.exports = {
  start,
  isLocalAddress,
  getHandshakePayload,
  handleIncomingPeerMessage,
  discoverAndSyncCycle,
  getStatus
};
