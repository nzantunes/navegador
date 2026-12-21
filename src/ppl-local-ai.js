/*
 * Papaléguas Universal Local AI Client (Linux, Windows, iOS & Web)
 * - Camada 1 (Linux/Windows Desktop): conecta automaticamente ao daemon nativo C11 (http://127.0.0.1:18080) -> 0% servidor
 * - Camada 2 (Todas as plataformas / iOS): base de conhecimento .pplmem em IndexedDB com sync automático via /api/local-ai/manifest + raciocínio simbólico (<1ms)
 * - Camada 3 (iOS Safari 18+ / Navegadores modernos): motor neural WebGPU/WASM sob demanda (Qwen2.5-0.5B Q4 em cache local)
 */
(function (global) {
  'use strict';

  const DAEMON_URL = 'http://127.0.0.1:18080';
  const API_ORIGIN = (typeof location !== 'undefined' && location && /^https?:\/\//i.test(location.origin || ''))
    ? location.origin
    : 'https://papaleguas.app';
  const IDB_NAME = 'papaleguas_local_ai_v1';
  const IDB_STORE = 'kv';
  const PREF_KEY = 'papaleguas_universal_local_ai_v1';
  const LAST_SYNC_KEY = 'papaleguas_local_ai_last_sync_v1';
  const NEURON_PREF_KEY = 'papaleguas_mini_neuron_v1';
  const DEVICE_ID_KEY = 'papaleguas_neuron_device_id_v1';

  const ua = (navigator.userAgent || '').toLowerCase();
  const isIos = /iphone|ipad|ipod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isWindows = /windows/.test(ua);
  const isLinux = /linux/.test(ua) && !/android/.test(ua);
  const isMac = /macintosh|mac os/.test(ua) && !isIos;
  const isAppMode = /[?&](?:app=(?:desktop|ios)|localai=1)\b/i.test((location && location.search) || '') ||
    (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);

  const state = {
    platform: isIos ? 'ios' : (isWindows ? 'windows' : (isLinux ? 'linux' : (isMac ? 'macos' : 'web'))),
    daemonOnline: false,
    daemonReady: false,
    daemonInfo: null,
    manifest: null,
    knowledgeVersion: null,
    knowledgeEntries: [],
    webLlmSupported: typeof WebAssembly === 'object',
    hasWebGpu: Boolean(navigator && navigator.gpu),
    webLlmReady: false,
    webLlmLoading: false,
    webLlmProgress: 0,
    webLlmStatusText: '',
    webLlmError: '',
    preferLocal: true,
    syncing: false,
    lastSyncAt: 0,
    neuronEnabled: true,
    neuronBusy: false,
    neuronContribs: 0,
    neuronLastKind: '',
    personalProfile: {
      onboarded: false,
      topics: [],
      links: [],
      lastStudyAt: 0
    },
    personalKnowledge: [],
    studyingNow: false,
    lastStudySummary: ''
  };

  let deviceId = '';
  let lastUserActivityAt = Date.now();
  let neuronTimer = null;

  function resolveNeuronDeviceId() {
    if (deviceId) return deviceId;
    try {
      let id = localStorage.getItem(DEVICE_ID_KEY) || '';
      if (!id) {
        const rand = (global.crypto && typeof global.crypto.randomUUID === 'function')
          ? global.crypto.randomUUID().replace(/-/g, '').slice(0, 12)
          : Math.random().toString(36).slice(2, 14);
        id = `${state.platform}_${rand}`;
        localStorage.setItem(DEVICE_ID_KEY, id);
      }
      deviceId = id;
    } catch (e) {
      deviceId = `${state.platform}_ephemeral`;
    }
    return deviceId;
  }

  let webLlmGenerator = null;
  let webLlmAbort = false;
  const listeners = new Set();

  function emitChange() {
    const snap = getStatus();
    listeners.forEach((fn) => {
      try { fn(snap); } catch (e) {}
    });
  }

  function loadPref() {
    try {
      const v = localStorage.getItem(PREF_KEY);
      if (v === '0') state.preferLocal = false;
      else if (v === '1') state.preferLocal = true;
      else state.preferLocal = Boolean(isAppMode || isIos || isWindows || isLinux);
      state.lastSyncAt = Number(localStorage.getItem(LAST_SYNC_KEY) || 0) || 0;
      const np = localStorage.getItem(NEURON_PREF_KEY);
      if (np === '0') state.neuronEnabled = false;
      else state.neuronEnabled = true;
    } catch (e) {}
  }
  loadPref();

  function setNeuronEnabled(val) {
    state.neuronEnabled = Boolean(val);
    try { localStorage.setItem(NEURON_PREF_KEY, state.neuronEnabled ? '1' : '0'); } catch (e) {}
    emitChange();
  }

  function setPreferLocal(val) {
    state.preferLocal = Boolean(val);
    try { localStorage.setItem(PREF_KEY, state.preferLocal ? '1' : '0'); } catch (e) {}
    emitChange();
  }

  /* ---- IndexedDB minimalista para knowledge-pack.json e manifest ---- */
  function openDb() {
    return new Promise((resolve, reject) => {
      if (!global.indexedDB) { reject(new Error('no_idb')); return; }
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('idb_open_err'));
    });
  }

  async function idbGet(key) {
    try {
      const db = await openDb();
      return await new Promise((resolve) => {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const r = tx.objectStore(IDB_STORE).get(key);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => resolve(null);
      });
    } catch (e) { return null; }
  }

  async function idbSet(key, val) {
    try {
      const db = await openDb();
      await new Promise((resolve) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(val, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch (e) {}
  }

  /* ---- Busca local na base .pplmem (knowledge-pack.json) ---- */
  function normalizeText(s) {
    return String(s || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  const STOPWORDS = new Set([
    'o', 'a', 'os', 'as', 'um', 'uma', 'de', 'do', 'da', 'dos', 'das', 'em', 'no', 'na', 'nos', 'nas',
    'por', 'para', 'com', 'sem', 'sobre', 'que', 'qual', 'quais', 'como', 'quando', 'onde', 'quem',
    'por', 'porque', 'pra', 'pro', 'me', 'te', 'se', 'eu', 'voce', 'ele', 'ela', 'isso', 'este', 'esta',
    'the', 'is', 'are', 'of', 'to', 'in', 'for', 'on', 'and', 'or', 'what', 'how', 'who', 'why', 'fale', 'explique', 'diga'
  ]);

  function tokenize(s) {
    return normalizeText(s).split(' ').filter((w) => w.length >= 2 && !STOPWORDS.has(w));
  }

  function searchLocalKnowledge(query, topK) {
    const k = topK || 4;
    const qNorm = normalizeText(query);
    const qTokens = tokenize(query);
    if (!qTokens.length) return [];

    const scored = [];
    const scorePool = (list, boost, isPersonal) => {
      if (!Array.isArray(list) || !list.length) return;
      for (let i = 0; i < list.length; i++) {
        const e = list[i];
        if (!e || !e.x) continue;
        const tNorm = e._tn || (e._tn = normalizeText(e.t));
        const xNorm = e._xn || (e._xn = normalizeText(e.x));
        const topNorm = e._topn || (e._topn = normalizeText(e.topic || ''));
        let score = 0;
        if (tNorm && qNorm.includes(tNorm) && tNorm.length >= 4) score += 8;
        let matched = 0;
        for (let j = 0; j < qTokens.length; j++) {
          const tok = qTokens[j];
          if (tNorm.includes(tok) || (topNorm && topNorm.includes(tok))) { score += 3.8; matched++; }
          else if (xNorm.includes(tok)) { score += 1.5; matched++; }
        }
        if (matched > 0) {
          score += (matched / qTokens.length) * 3 + boost;
          scored.push({ entry: e, score, ratio: matched / qTokens.length, isPersonal });
        }
      }
    };

    // Prioridade máxima: memória pessoal estudada neste dispositivo!
    scorePool(state.personalKnowledge, 4.5, true);
    scorePool(state.knowledgeEntries, 0, false);

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, k);
  }

  /* ---- Estudo Independente Pessoal por Temas & Links (100% salvo só neste dispositivo!) ---- */
  async function savePersonalState() {
    await idbSet('personal_profile', state.personalProfile);
    await idbSet('personal_knowledge', state.personalKnowledge.slice(0, 300));
    emitChange();
  }

  async function setPersonalOnboarded(val) {
    state.personalProfile.onboarded = Boolean(val);
    await savePersonalState();
  }

  async function addStudyTopic(rawTopic) {
    const t = String(rawTopic || '').replace(/\s+/g, ' ').trim().slice(0, 70);
    if (t.length < 2) return false;
    const exists = state.personalProfile.topics.some((x) => normalizeText(x) === normalizeText(t));
    if (!exists) {
      state.personalProfile.topics.push(t);
      if (state.personalProfile.topics.length > 12) state.personalProfile.topics = state.personalProfile.topics.slice(-12);
    }
    state.personalProfile.onboarded = true;
    await savePersonalState();
    return true;
  }

  async function removeStudyTopic(topic) {
    const nt = normalizeText(topic);
    state.personalProfile.topics = state.personalProfile.topics.filter((x) => normalizeText(x) !== nt);
    await savePersonalState();
  }

  async function addStudyLink(rawUrl, label) {
    let u = String(rawUrl || '').trim();
    if (!u) return null;
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    try {
      const parsed = new URL(u);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
      const cleanUrl = parsed.href;
      const host = parsed.hostname.replace(/^www\./i, '');
      if (!state.personalProfile.links.some((l) => l.url === cleanUrl)) {
        state.personalProfile.links.push({
          url: cleanUrl,
          label: String(label || host).slice(0, 80),
          addedAt: Date.now(),
          lastStudiedAt: 0
        });
        if (state.personalProfile.links.length > 20) state.personalProfile.links = state.personalProfile.links.slice(-20);
      }
      state.personalProfile.onboarded = true;
      await savePersonalState();
      return cleanUrl;
    } catch (e) { return null; }
  }

  async function removeStudyLink(url) {
    state.personalProfile.links = state.personalProfile.links.filter((l) => l.url !== url);
    await savePersonalState();
  }

  function upsertPersonalKnowledgeItem(item) {
    if (!item || !item.t || !item.x) return;
    const key = normalizeText(item.u || item.t);
    state.personalKnowledge = state.personalKnowledge.filter((e) => normalizeText(e.u || e.t) !== key);
    state.personalKnowledge.unshift({
      t: String(item.t).slice(0, 140),
      x: String(item.x).slice(0, 620),
      u: String(item.u || '').slice(0, 300),
      topic: String(item.topic || '').slice(0, 80),
      sourceType: item.sourceType || 'topic',
      learnedAt: Date.now()
    });
    if (state.personalKnowledge.length > 300) state.personalKnowledge = state.personalKnowledge.slice(0, 300);
  }

  async function distillLocallyIfPossible(topic, text) {
    if (!state.daemonOnline || !state.daemonReady) return text;
    try {
      const r = await fetch(DAEMON_URL + '/v1/neuron/distill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topic, text: String(text || '').slice(0, 1600) })
      });
      if (r.ok) {
        const j = await r.json();
        if (j && j.ok && j.summary && j.summary.length >= 40) return j.summary;
      }
    } catch (e) {}
    return text;
  }

  async function studyTopicOrLink(opts) {
    if (navigator.onLine === false) return { ok: false, error: 'offline', items: [] };
    const o = opts || {};
    state.studyingNow = true;
    emitChange();
    const learnedItems = [];
    try {
      // 1. Estudo de um link específico
      if (o.url) {
        const cleanUrl = await addStudyLink(o.url, o.label);
        if (!cleanUrl) return { ok: false, error: 'invalid_url', items: [] };
        const res = await fetch('/api/local-ai/study-fetch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: cleanUrl, topic: o.topic || '' })
        });
        const data = await res.json();
        if (data && data.ok && Array.isArray(data.items) && data.items.length) {
          for (const it of data.items) {
            const summary = await distillLocallyIfPossible(it.title || it.topic, it.text);
            const entry = { t: it.title, x: summary.slice(0, 560), u: it.url, topic: it.topic || it.host, sourceType: 'link' };
            upsertPersonalKnowledgeItem(entry);
            learnedItems.push(entry);
          }
          const lk = state.personalProfile.links.find((l) => l.url === cleanUrl);
          if (lk) lk.lastStudiedAt = Date.now();
        }
      }

      // 2. Estudo de um tema específico (ou todos os temas favoritos do usuário)
      const topicsToStudy = o.topic
        ? [o.topic]
        : (!o.url ? state.personalProfile.topics.slice(0, 4) : []);

      for (const tp of topicsToStudy) {
        await addStudyTopic(tp);
        const res = await fetch('/api/local-ai/study-fetch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ topic: tp, limit: o.limit || 4 })
        });
        const data = await res.json();
        if (data && data.ok && Array.isArray(data.items)) {
          for (const it of data.items) {
            const entry = { t: it.title, x: it.text.slice(0, 520), u: it.url, topic: tp, sourceType: 'topic' };
            upsertPersonalKnowledgeItem(entry);
            learnedItems.push(entry);
          }
        }
      }

      // 3. Se pediu estudo geral (sem tópico/link avulso), estuda também links pendentes do usuário
      if (!o.url && !o.topic && state.personalProfile.links.length) {
        const pendingLinks = state.personalProfile.links.slice(0, 3);
        for (const lk of pendingLinks) {
          try {
            const res = await fetch('/api/local-ai/study-fetch', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ url: lk.url })
            });
            const data = await res.json();
            if (data && data.ok && Array.isArray(data.items) && data.items[0]) {
              const it = data.items[0];
              const summary = await distillLocallyIfPossible(it.title, it.text);
              const entry = { t: it.title, x: summary.slice(0, 560), u: it.url, topic: lk.label || it.host, sourceType: 'link' };
              upsertPersonalKnowledgeItem(entry);
              learnedItems.push(entry);
              lk.lastStudiedAt = Date.now();
            }
          } catch (e) {}
        }
      }

      state.personalProfile.lastStudyAt = Date.now();
      state.lastStudySummary = learnedItems.length
        ? `Estudei ${learnedItems.length} fonte(s) novas na sua memória pessoal.`
        : 'Nenhuma fonte nova encontrada agora.';
      await savePersonalState();
      return { ok: true, learnedCount: learnedItems.length, items: learnedItems };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err), items: learnedItems };
    } finally {
      state.studyingNow = false;
      emitChange();
    }
  }

  /* ---- Motor Simbólico Instantâneo (<1ms, 0% servidor, 100% exato) ---- */
  function trySymbolicReasoning(rawMsg) {
    const msg = String(rawMsg || '').trim();
    const low = normalizeText(msg);

    // 1. Porcentagem e desconto ("15% de 240", "200 com 15% de desconto")
    const pctOf = msg.match(/(\d+(?:[.,]\d+)?)\s*%\s*(?:de|of)\s*(?:r\$\s*)?(\d+(?:[.,]\d+)?)/i);
    if (pctOf) {
      const p = parseFloat(pctOf[1].replace(',', '.'));
      const v = parseFloat(pctOf[2].replace(',', '.'));
      const res = (p / 100) * v;
      if (/desconto|menos|tirando/i.test(low)) {
        return `🧮 **Cálculo local exato:**\n• ${p}% de ${v} = **${res.toLocaleString('pt-BR', { maximumFractionDigits: 4 })}**\n• Valor com desconto: **${(v - res).toLocaleString('pt-BR', { maximumFractionDigits: 4 })}**`;
      }
      if (/acrescimo|aumento|juros|mais/i.test(low)) {
        return `🧮 **Cálculo local exato:**\n• ${p}% de ${v} = **${res.toLocaleString('pt-BR', { maximumFractionDigits: 4 })}**\n• Valor com acréscimo: **${(v + res).toLocaleString('pt-BR', { maximumFractionDigits: 4 })}**`;
      }
      return `🧮 **Cálculo local exato:** ${p}% de ${v} = **${res.toLocaleString('pt-BR', { maximumFractionDigits: 4 })}**`;
    }

    // 2. Expressão matemática direta ("quanto e 125 * 48", "(10 + 5) * 3")
    const exprClean = msg
      .replace(/^(?:quanto\s+(?:e|é|da|dá|vale)|calcule|calcular|resultado\s+de)\s*/i, '')
      .replace(/\?+$/, '')
      .replace(/,/g, '.')
      .replace(/[x×]/gi, '*')
      .replace(/[÷]/g, '/')
      .trim();
    if (/^[0-9+\-*/().\s^%]+$/.test(exprClean) && /[+\-*/^]/.test(exprClean) && exprClean.length <= 64) {
      try {
        const jsExpr = exprClean.replace(/\^/g, '**');
        // Validação estrita antes de avaliar apenas números e operadores aritméticos
        if (/^[0-9+\-*/().\s%]+$/.test(jsExpr)) {
          const val = Function('"use strict"; return (' + jsExpr + ');')();
          if (typeof val === 'number' && Number.isFinite(val)) {
            return `🧮 **Cálculo local exato:** \`${exprClean}\` = **${val.toLocaleString('pt-BR', { maximumFractionDigits: 6 })}**`;
          }
        }
      } catch (e) {}
    }

    // 3. Conversão rápida de temperatura / distância / dados
    const tempM = msg.match(/(-?\d+(?:[.,]\d+)?)\s*(?:°|graus?)?\s*([cf])\s+(?:para|em|to)\s+(?:°|graus?)?\s*([cf])/i);
    if (tempM && tempM[2].toLowerCase() !== tempM[3].toLowerCase()) {
      const n = parseFloat(tempM[1].replace(',', '.'));
      if (tempM[2].toLowerCase() === 'c') {
        const f = (n * 9) / 5 + 32;
        return `🌡️ **Conversão local:** ${n} °C = **${f.toFixed(2)} °F**`;
      }
      const c = ((n - 32) * 5) / 9;
      return `🌡️ **Conversão local:** ${n} °F = **${c.toFixed(2)} °C**`;
    }

    // 4. Data e hora locais
    if (/^(?:que\s+horas?\s+(?:sao|são|e|é)|qual\s+(?:e|é)\s+a\s+hora|que\s+dia\s+(?:e|é)\s+hoje|qual\s+a\s+data\s+de\s+hoje)/i.test(msg)) {
      const now = new Date();
      return `🕒 **Relógio local do dispositivo:** ${now.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' })} — **${now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}**`;
    }

    return null;
  }

  /* ---- Sonda do Daemon C11 Local (Linux / Windows Desktop em 127.0.0.1:18080) ---- */
  async function probeDaemon() {
    if (isIos) return false;
    try {
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      const t = ctrl ? setTimeout(() => ctrl.abort(), 1400) : null;
      const res = await fetch(DAEMON_URL + '/health', {
        method: 'GET',
        cache: 'no-store',
        signal: ctrl ? ctrl.signal : undefined
      });
      if (t) clearTimeout(t);
      if (!res.ok) throw new Error('status_' + res.status);
      const data = await res.json();
      if (data && data.ok) {
        state.daemonOnline = true;
        state.daemonReady = Boolean(data.ready);
        state.daemonInfo = data;
        emitChange();
        return true;
      }
    } catch (e) {
      state.daemonOnline = false;
      state.daemonReady = false;
    }
    emitChange();
    return false;
  }

  /* ---- Sync programado com /api/local-ai/manifest e knowledge-pack.json ---- */
  async function loadCachedKnowledge() {
    const cachedPack = await idbGet('knowledge_pack');
    const cachedManifest = await idbGet('manifest');
    const cachedProfile = await idbGet('personal_profile');
    const cachedPersonalKb = await idbGet('personal_knowledge');
    if (cachedManifest) state.manifest = cachedManifest;
    if (cachedProfile && typeof cachedProfile === 'object') {
      state.personalProfile = Object.assign({ onboarded: false, topics: [], links: [], lastStudyAt: 0 }, cachedProfile);
      if (!Array.isArray(state.personalProfile.topics)) state.personalProfile.topics = [];
      if (!Array.isArray(state.personalProfile.links)) state.personalProfile.links = [];
    }
    if (Array.isArray(cachedPersonalKb)) {
      state.personalKnowledge = cachedPersonalKb;
    }
    if (cachedPack && Array.isArray(cachedPack.entries)) {
      state.knowledgeEntries = cachedPack.entries;
      state.knowledgeVersion = cachedPack.version || null;
    }
    emitChange();
  }

  async function syncFromServer(force) {
    if (state.syncing || navigator.onLine === false) return false;
    const now = Date.now();
    if (!force && state.knowledgeEntries.length > 0 && (now - state.lastSyncAt) < 30 * 60 * 1000) {
      return false;
    }
    state.syncing = true;
    emitChange();
    try {
      const mRes = await fetch('/api/local-ai/manifest', { cache: 'no-store' });
      if (!mRes.ok) return false;
      const manifest = await mRes.json();
      if (!manifest || !manifest.ok) return false;
      state.manifest = manifest;
      await idbSet('manifest', manifest);

      const remoteVer = manifest.knowledgePack && manifest.knowledgePack.version;
      if (force || !state.knowledgeEntries.length || (remoteVer && remoteVer !== state.knowledgeVersion)) {
        const kUrl = (manifest.knowledgePack && manifest.knowledgePack.url) || '/api/local-ai/knowledge-pack';
        const kRes = await fetch(kUrl, { cache: 'no-store' });
        if (kRes.ok) {
          const pack = await kRes.json();
          if (pack && Array.isArray(pack.entries)) {
            state.knowledgeEntries = pack.entries;
            state.knowledgeVersion = pack.version || remoteVer || 'local';
            await idbSet('knowledge_pack', pack);
          }
        }
      }
      state.lastSyncAt = Date.now();
      try { localStorage.setItem(LAST_SYNC_KEY, String(state.lastSyncAt)); } catch (e) {}
      return true;
    } catch (e) {
      return false;
    } finally {
      state.syncing = false;
      emitChange();
    }
  }

  /* ---- Motor Neural WebGPU / WASM no Navegador (iOS Safari 18+ e Web) ---- */
  async function loadWebLlmModel(onProgress) {
    if (state.webLlmReady && webLlmGenerator) return true;
    if (state.webLlmLoading) return false;
    state.webLlmLoading = true;
    state.webLlmError = '';
    state.webLlmProgress = 2;
    state.webLlmStatusText = 'Preparando motor WebGPU/WASM no dispositivo...';
    emitChange();
    try {
      const modelId = (state.manifest && state.manifest.iosWebLlm && state.manifest.iosWebLlm.modelId) || 'onnx-community/Qwen2.5-0.5B-Instruct';
      const dtype = (state.manifest && state.manifest.iosWebLlm && state.manifest.iosWebLlm.dtype) || 'q4';
      const device = state.hasWebGpu ? 'webgpu' : 'wasm';

      const tf = await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.4.0');
      if (tf.env) {
        tf.env.allowLocalModels = false;
        tf.env.useBrowserCache = true;
      }
      webLlmGenerator = await tf.pipeline('text-generation', modelId, {
        dtype,
        device,
        progress_callback: (p) => {
          if (p && typeof p.progress === 'number') {
            state.webLlmProgress = Math.max(2, Math.min(99, Math.round(p.progress)));
            state.webLlmStatusText = `Baixando modelo local (${device.toUpperCase()}): ${state.webLlmProgress}%`;
            if (typeof onProgress === 'function') onProgress(state.webLlmProgress, state.webLlmStatusText);
            emitChange();
          }
        }
      });
      state.webLlmReady = true;
      state.webLlmProgress = 100;
      state.webLlmStatusText = `IA Local ${device.toUpperCase()} pronta no aparelho!`;
      emitChange();
      return true;
    } catch (err) {
      state.webLlmError = String((err && err.message) || err || 'Falha ao carregar WebGPU/WASM');
      state.webLlmStatusText = 'Erro ao iniciar motor neural no navegador (camada .pplmem continua ativa).';
      emitChange();
      return false;
    } finally {
      state.webLlmLoading = false;
      emitChange();
    }
  }

  function unloadWebLlmModel() {
    webLlmGenerator = null;
    state.webLlmReady = false;
    state.webLlmProgress = 0;
    state.webLlmStatusText = '';
    emitChange();
  }

  /* ---- Inferência Local Unificada (Streaming) ---- */
  function buildKnowledgeContext(query) {
    const hits = searchLocalKnowledge(query, 4);
    const parts = [];
    if (state.personalProfile.topics.length > 0) {
      parts.push(`Interesses pessoais configurados neste dispositivo: ${state.personalProfile.topics.join(', ')}.`);
    }
    if (hits.length) {
      hits.forEach((h) => {
        const tag = h.isPersonal ? '[Estudo Pessoal] ' : '';
        parts.push(`- ${tag}${h.entry.t}: ${h.entry.x}`);
      });
    }
    return { context: parts.join('\n'), hits };
  }

  function formatHistoryText(history) {
    if (!Array.isArray(history) || !history.length) return '';
    return history.slice(-6).map((m) => {
      const role = m.role === 'user' ? 'user' : 'assistant';
      return `<|im_start|>${role}\n${String(m.content || '').slice(0, 600)}<|im_end|>\n`;
    }).join('');
  }

  /* ---- Acesso à Internet em Tempo Real (Stateless / 0% CPU de IA no servidor) ---- */
  function needsLiveInternet(rawMsg, forceWeb) {
    if (navigator.onLine === false) return false;
    if (forceWeb) return true;
    const msg = String(rawMsg || '').trim();
    if (msg.length < 4) return false;
    const low = normalizeText(msg);
    // Saudações, conversas sociais curtas e identidade da IA não precisam de busca web
    if (/^(?:oi|ola|bom dia|boa tarde|boa noite|tudo bem|tudo bom|como vai|e ai|eae|opa|obrigad[oa]|valeu|vlw|tchau|ate mais|quem e voce|qual seu nome|o que voce faz|ok|beleza|blz|sim|nao|legal|show|top)(?:\s+.*)?$/i.test(low) && low.length <= 32) {
      return false;
    }
    // Se o motor simbólico resolve exato (<1ms), não precisa de internet
    if (trySymbolicReasoning(msg)) return false;
    // Pedidos puramente criativos/de reescrita/código sem referência temporal dispensam web
    if (/^(?:escreva um poema|crie uma historia|conte uma piada|traduza|corrija este texto|reescreva)\b/i.test(low)) {
      return false;
    }
    const toks = tokenize(msg);
    return toks.length >= 1;
  }

  async function fetchLiveWebContext(query, opts) {
    if (navigator.onLine === false) return { context: '', compactContext: '', sources: [] };
    const o = opts || {};
    const limit = Math.max(1, Math.min(5, Number(o.limit) || 3));
    const timeoutMs = Math.max(2500, Math.min(9000, Number(o.timeoutMs) || 6500));
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const tmr = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, timeoutMs) : null;
    try {
      const res = await fetch(API_ORIGIN + '/api/local-ai/study-fetch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl ? ctrl.signal : undefined,
        body: JSON.stringify({ topic: String(query || '').slice(0, 140), limit })
      });
      if (!res.ok) return { context: '', compactContext: '', sources: [] };
      const data = await res.json();
      const items = (data && data.ok && Array.isArray(data.items)) ? data.items : [];
      if (!items.length) return { context: '', compactContext: '', sources: [] };

      const fullLines = [];
      const compactLines = [];
      const sources = [];
      items.slice(0, limit).forEach((it, idx) => {
        const title = String(it.title || it.host || '').trim().slice(0, 100);
        const text = String(it.text || '').replace(/\s+/g, ' ').trim();
        const url = String(it.url || '').trim();
        const host = String(it.host || '').trim();
        if (!title && !text) return;
        fullLines.push(`${idx + 1}. ${title} (${host}): ${text.slice(0, 280)}`);
        if (idx < 3) {
          compactLines.push(`- ${title}: ${text.slice(0, 170)}`);
        }
        if (url) sources.push({ title: title || host, url, host });
      });
      return {
        context: fullLines.join('\n').slice(0, 1400),
        compactContext: compactLines.join('\n').slice(0, 620),
        sources
      };
    } catch (e) {
      return { context: '', compactContext: '', sources: [] };
    } finally {
      if (tmr) clearTimeout(tmr);
    }
  }

  async function streamChat({ message, history, lang, forceWeb, onStatus, onToken, onDone, onError }) {
    const msg = String(message || '').trim();
    if (!msg) return false;

    // 1. Raciocínio simbólico instantâneo (<1ms, 0% servidor)
    if (!forceWeb) {
      const sym = trySymbolicReasoning(msg);
      if (sym) {
        if (onToken) onToken(sym);
        if (onDone) onDone({ engine: 'local-symbolic', text: sym });
        return true;
      }
    }

    const kb = buildKnowledgeContext(msg);
    let webData = { context: '', compactContext: '', sources: [] };
    if (needsLiveInternet(msg, Boolean(forceWeb))) {
      if (onStatus) onStatus('🌐 Buscando na internet para sua IA local...');
      webData = await fetchLiveWebContext(msg, { limit: forceWeb ? 4 : 3 });
    }
    const mergedContext = [
      webData.context ? `[Internet ao vivo — use estas informações atuais para responder]\n${webData.context}` : '',
      kb.context
    ].filter(Boolean).join('\n\n');
    const sourcesMd = webData.sources.length
      ? '\n\n🔗 **Fontes consultadas na internet:**\n' + webData.sources.slice(0, 3).map((s) => `• [${s.title}](${s.url})`).join('\n')
      : '';

    // 2. Daemon nativo C11 no Linux / Windows (http://127.0.0.1:18080) -> 0% CPU de IA no servidor!
    if (state.daemonOnline) {
      try {
        const res = await fetch(DAEMON_URL + '/v1/chat/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: msg,
            historyText: formatHistoryText(history),
            knowledge: mergedContext,
            lang: lang || 'pt',
            maxTokens: 220,
            temperature: 0.35,
            topP: 0.90
          })
        });
        if (!res.ok || !res.body) throw new Error('daemon_http_' + res.status);
        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buf = '';
        let fullText = '';
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          buf += decoder.decode(chunk.value, { stream: true });
          const parts = buf.split('\n\n');
          buf = parts.pop() || '';
          for (let i = 0; i < parts.length; i++) {
            const line = parts[i].trim();
            if (!line.startsWith('data:')) continue;
            try {
              const ev = JSON.parse(line.slice(5).trim());
              if (ev.token) {
                fullText += ev.token;
                if (onToken) onToken(ev.token);
              }
              if (ev.error) throw new Error(ev.error);
              if (ev.done) {
                if (sourcesMd && onToken) onToken(sourcesMd);
                if (onDone) onDone({ engine: ev.engine || ('local-c11-' + state.platform), tps: ev.tps, text: fullText + sourcesMd, sources: webData.sources });
                return true;
              }
            } catch (parseErr) {}
          }
        }
        if (sourcesMd && onToken) onToken(sourcesMd);
        if (onDone) onDone({ engine: 'local-c11-' + state.platform, text: fullText + sourcesMd, sources: webData.sources });
        return true;
      } catch (err) {
        state.daemonOnline = false;
        emitChange();
      }
    }

    // 3. Motor Neural WebGPU / WASM carregado no iOS Safari ou navegador
    if (state.webLlmReady && webLlmGenerator) {
      try {
        webLlmAbort = false;
        const sysPrompt = (lang && lang.startsWith('en'))
          ? 'You are Papaleguas AI running locally on this device. Use the live internet facts when provided. Be clear, direct and honest.'
          : 'Você é a Papaléguas IA rodando localmente neste dispositivo (sem usar CPU do servidor). Use as informações da internet ao vivo quando fornecidas. Seja clara, direta e honesta.';
        const msgs = [{ role: 'system', content: mergedContext ? `${sysPrompt}\n\n${mergedContext}` : sysPrompt }];
        if (Array.isArray(history)) {
          history.slice(-4).forEach((m) => {
            if (m && m.content) msgs.push({ role: m.role === 'user' ? 'user' : 'assistant', content: String(m.content).slice(0, 500) });
          });
        }
        msgs.push({ role: 'user', content: msg });

        const out = await webLlmGenerator(msgs, {
          max_new_tokens: 180,
          temperature: 0.40,
          do_sample: true
        });
        let text = '';
        if (Array.isArray(out) && out[0] && out[0].generated_text) {
          const gt = out[0].generated_text;
          text = Array.isArray(gt) ? String((gt[gt.length - 1] && gt[gt.length - 1].content) || '') : String(gt);
        }
        text = text.trim();
        if (text) {
          const fullOut = text + sourcesMd;
          if (onToken) onToken(fullOut);
          if (onDone) onDone({ engine: state.hasWebGpu ? 'local-webgpu' : 'local-wasm', text: fullOut, sources: webData.sources });
          return true;
        }
      } catch (err) {
        if (onError) onError(String((err && err.message) || err));
        return false;
      }
    }

    // 4. Se não há modelo neural carregado (ex: iOS leve), mas há resultados ao vivo da internet
    if (webData.sources.length > 0 && (state.preferLocal || forceWeb)) {
      const bullets = webData.context.split('\n').map((l) => `• ${l}`).join('\n');
      const ans = `🌐 **Resultados da internet sobre "${msg}":**\n\n${bullets}${sourcesMd}`;
      if (onToken) onToken(ans);
      if (onDone) onDone({ engine: 'local-web-direct', text: ans, sources: webData.sources });
      return true;
    }

    // 4. Resposta instantânea da Base Local .pplmem em IndexedDB (offline ou correspondência forte em iOS/Web)
    if (kb.hits.length > 0 && (kb.hits[0].score >= 6.5 || navigator.onLine === false)) {
      const top = kb.hits[0].entry;
      const ans = `📚 **${top.t}** *(Base Local .pplmem v${state.knowledgeVersion || '1'})*\n\n${top.x}` +
        (top.u ? `\n\n🔗 Fonte: ${top.u}` : '');
      if (onToken) onToken(ans);
      if (onDone) onDone({ engine: 'local-pplmem', text: ans });
      return true;
    }

    if (navigator.onLine === false) {
      const offlineMsg = '⚠️ Você está offline. Posso responder cálculos exatos e temas da base local `.pplmem` (' +
        state.knowledgeEntries.length + ' tópicos em cache). Para conversa livre offline no navegador, ative o modelo neural no botão **💻 IA Local**.';
      if (onToken) onToken(offlineMsg);
      if (onDone) onDone({ engine: 'local-offline-hint', text: offlineMsg });
      return true;
    }

    return false;
  }

  function shouldHandleLocally() {
    if (!state.preferLocal) return navigator.onLine === false;
    return Boolean(state.daemonOnline || state.webLlmReady || navigator.onLine === false);
  }

  /* ---- Modo Mini Neurônio (só com app aberto, visível e ocioso — zero background!) ---- */
  function computeSimHash64Hex(text) {
    const tokens = tokenize(text);
    const v = new Int32Array(64);
    for (let i = 0; i < tokens.length; i++) {
      let h1 = 0x811c9dc5;
      let h2 = 0x9e3779b9;
      const tok = tokens[i];
      for (let j = 0; j < tok.length; j++) {
        const c = tok.charCodeAt(j);
        h1 = Math.imul(h1 ^ c, 0x01000193);
        h2 = Math.imul(h2 ^ (c + j), 0x85ebca6b);
      }
      for (let b = 0; b < 32; b++) {
        v[b] += ((h1 >>> b) & 1) ? 1 : -1;
        v[b + 32] += ((h2 >>> b) & 1) ? 1 : -1;
      }
    }
    let hi = 0;
    let lo = 0;
    for (let b = 0; b < 32; b++) {
      if (v[b] > 0) lo = (lo | (1 << b)) >>> 0;
      if (v[b + 32] > 0) hi = (hi | (1 << b)) >>> 0;
    }
    return hi.toString(16).padStart(8, '0') + lo.toString(16).padStart(8, '0');
  }

  function processCleanExtractItem(item) {
    const raw = String(item.text || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const sentences = raw.split(/(?<=[.!?])\s+/).filter((s) => s.length >= 25 && s.length <= 320);
    const freq = {};
    const toks = tokenize(raw);
    for (let i = 0; i < toks.length; i++) freq[toks[i]] = (freq[toks[i]] || 0) + 1;
    const keywords = Object.entries(freq).sort((a, b) => b[1] - a[1]).slice(0, 6).map((x) => x[0]);
    const scored = sentences.map((s) => {
      const st = tokenize(s);
      let sc = 0;
      for (let i = 0; i < st.length; i++) sc += (freq[st[i]] || 0);
      return { s, sc: st.length ? sc / st.length : 0 };
    }).sort((a, b) => b.sc - a.sc);
    const summary = (scored.slice(0, 2).map((x) => x.s).join(' ') || raw.slice(0, 320)).slice(0, 460);
    return { key: item.key, topic: item.topic, url: item.url, cleanSummary: summary, keywords };
  }

  function processScoreSftItem(item) {
    const q = String(item.question || '').trim();
    const a = String(item.answer || '').replace(/\s+/g, ' ').trim();
    let score = 0.55;
    if (a.length >= 60 && a.length <= 900) score += 0.15;
    if (/[áéíóúãõçêô]/i.test(a)) score += 0.10;
    if (!/<script|undefined|null\b|error:/i.test(a)) score += 0.10;
    const qToks = tokenize(q);
    const aNorm = normalizeText(a);
    let overlap = 0;
    for (let i = 0; i < qToks.length; i++) if (aNorm.includes(qToks[i])) overlap++;
    if (qToks.length > 0 && (overlap / qToks.length) >= 0.35) score += 0.10;
    return { key: item.key, question: q, cleanAnswer: a, qualityScore: Math.min(0.99, Number(score.toFixed(2))) };
  }

  async function runMiniNeuronCycle() {
    if (!state.neuronEnabled || state.neuronBusy || navigator.onLine === false) return;
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
    // Nunca concorre com usuário ativo no chat (aguarda >= 45s de ociosidade)
    if (Date.now() - lastUserActivityAt < 45000) return;

    state.neuronBusy = true;
    const t0 = performance.now();
    try {
      const id = resolveNeuronDeviceId();
      const hasLlm = Boolean(state.daemonOnline && state.daemonReady);
      const cores = (navigator && navigator.hardwareConcurrency) || 4;
      const url = `/api/ai-grid/task?deviceId=${encodeURIComponent(id)}&platform=${encodeURIComponent(state.platform)}&hasLlm=${hasLlm ? '1' : '0'}&cores=${cores}&model=${encodeURIComponent('Papaleguas-' + state.platform)}`;
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) return;
      const task = await res.json();
      if (!task || !task.hasTask || !Array.isArray(task.items) || !task.items.length) return;

      const results = [];
      if (task.kind === 'neural_distill' && hasLlm) {
        for (let i = 0; i < task.items.length; i++) {
          if (Date.now() - lastUserActivityAt < 10000) break; // cede na hora se usuário voltar a digitar
          const it = task.items[i];
          const dr = await fetch(DAEMON_URL + '/v1/neuron/distill', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ topic: it.topic, text: it.text })
          });
          if (!dr.ok) continue;
          const dj = await dr.json();
          if (dj && dj.ok && dj.summary && dj.summary.length >= 40) {
            results.push({
              key: it.key,
              summary: dj.summary,
              question: `O que é ${it.topic}?`,
              answer: dj.summary
            });
          }
        }
      } else if (task.kind === 'clean_extract') {
        for (let i = 0; i < task.items.length; i++) results.push(processCleanExtractItem(task.items[i]));
      } else if (task.kind === 'score_sft') {
        for (let i = 0; i < task.items.length; i++) results.push(processScoreSftItem(task.items[i]));
      } else if (task.kind === 'simhash_dedup') {
        for (let i = 0; i < task.items.length; i++) {
          const it = task.items[i];
          results.push({ key: it.key, topic: it.topic, simhash64: computeSimHash64Hex(it.text || '') });
        }
      }

      if (results.length > 0) {
        const cpuMs = Math.max(1, Math.round(performance.now() - t0));
        await fetch('/api/ai-grid/result', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            taskId: task.taskId,
            deviceId: id,
            platform: state.platform,
            hasLlm,
            deviceModel: `Papaleguas-${state.platform}`,
            cores,
            cpuMs,
            results
          })
        });
        state.neuronContribs += 1;
        state.neuronLastKind = task.kind;
        emitChange();
      }
    } catch (e) {
    } finally {
      state.neuronBusy = false;
    }
  }

  function detectGpuRenderer() {
    try {
      const c = document.createElement('canvas');
      const gl = c.getContext('webgl') || c.getContext('experimental-webgl');
      if (!gl) return '';
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      if (!ext) return '';
      return String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '').trim().slice(0, 80);
    } catch (e) { return ''; }
  }

  function detectDeviceProfile() {
    const cores = (state.daemonInfo && state.daemonInfo.cpuCores) || (navigator && navigator.hardwareConcurrency) || 4;
    const daemonRamGb = (state.daemonInfo && state.daemonInfo.totalRamMb) ? Number((state.daemonInfo.totalRamMb / 1024).toFixed(1)) : 0;
    const browserRamGb = Number((navigator && navigator.deviceMemory) || 0);
    const ramGb = daemonRamGb || browserRamGb || 0;
    const gpu = detectGpuRenderer();

    if (isIos) {
      const iosVerM = (navigator.userAgent || '').match(/OS\s+(\d+)[._](\d+)/i);
      const iosMajor = iosVerM ? Number(iosVerM[1]) : 0;
      const isIpad = /ipad/i.test(navigator.userAgent || '') || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
      const minSide = Math.min(screen.width || 0, screen.height || 0);
      const dpr = window.devicePixelRatio || 2;
      const likelyHighEnd = Boolean(state.hasWebGpu || (iosMajor >= 18 && dpr >= 3 && minSide >= 390) || isIpad);
      const deviceLabel = `${isIpad ? 'iPad' : 'iPhone'}${iosMajor ? ` (iOS ${iosMajor})` : ''}${state.hasWebGpu ? ' • WebGPU' : ''}`;
      if (likelyHighEnd) {
        return {
          deviceLabel,
          ramGb: ramGb || null,
          cores,
          gpu,
          recommendedTier: 'webgpu-0.5b',
          recommendedLabel: '⚡ Leve 0.5B (WebGPU/WASM) + Base .pplmem',
          reason: 'Aparelho iOS recente com bom suporte gráfico — consegue rodar o modelo 0.5B Q4 local + base .pplmem.'
        };
      }
      return {
        deviceLabel,
        ramGb: ramGb || null,
        cores,
        gpu,
        recommendedTier: 'pplmem-only',
        recommendedLabel: '📚 Base .pplmem + Motor Simbólico (Ultra Leve)',
        reason: 'Para evitar recarga de aba por limite de RAM do Safari em iPhones mais antigos, recomendamos usar a base .pplmem local.'
      };
    }

    const osLabel = isWindows ? 'PC Windows' : (isLinux ? 'PC Linux' : (isMac ? 'Mac' : 'Dispositivo Web'));
    const modelParts = [osLabel];
    if (ramGb > 0) modelParts.push(`${ramGb} GB RAM`);
    if (cores > 0) modelParts.push(`${cores} threads`);
    const deviceLabel = modelParts.join(' • ');

    if ((daemonRamGb >= 11.5 || browserRamGb >= 8) && cores >= 4) {
      const isSureMax = daemonRamGb >= 11.5 || (browserRamGb >= 8 && cores >= 8);
      if (isSureMax) {
        return {
          deviceLabel,
          ramGb,
          cores,
          gpu,
          recommendedTier: 'max',
          recommendedLabel: '🚀 Completa 3B (Q8_4)',
          reason: `Hardware forte (${deviceLabel}) — aguenta a versão Completa 3B com máxima qualidade local.`
        };
      }
      return {
        deviceLabel,
        ramGb,
        cores,
        gpu,
        recommendedTier: 'pro',
        recommendedLabel: '🧠 Pro 1.5B (Q8_4)',
        reason: `Ótimo equilíbrio entre velocidade e inteligência para ${deviceLabel}.`
      };
    }
    if ((daemonRamGb >= 6.5 || browserRamGb >= 6) && cores >= 4) {
      return {
        deviceLabel,
        ramGb,
        cores,
        gpu,
        recommendedTier: 'pro',
        recommendedLabel: '🧠 Pro 1.5B (Q8_4)',
        reason: `Equilíbrio ideal de velocidade e qualidade para ${deviceLabel}.`
      };
    }
    return {
      deviceLabel,
      ramGb,
      cores,
      gpu,
      recommendedTier: 'lite',
      recommendedLabel: '⚡ Leve 0.5B (Q4_0)',
      reason: `Mais rápida e econômica de RAM para ${deviceLabel}.`
    };
  }

  function getStatus() {
    const profile = detectDeviceProfile();
    return {
      platform: state.platform,
      isIos,
      isWindows,
      isLinux,
      isAppMode,
      daemonOnline: state.daemonOnline,
      daemonReady: state.daemonReady,
      daemonInfo: state.daemonInfo,
      deviceProfile: profile,
      knowledgeVersion: state.knowledgeVersion,
      knowledgeCount: state.knowledgeEntries.length,
      manifestVersion: state.manifest ? state.manifest.version : null,
      updateSchedule: (state.manifest && state.manifest.updateSchedule) || 'daily@03:00',
      webLlmSupported: state.webLlmSupported,
      hasWebGpu: state.hasWebGpu,
      webLlmReady: state.webLlmReady,
      webLlmLoading: state.webLlmLoading,
      webLlmProgress: state.webLlmProgress,
      webLlmStatusText: state.webLlmStatusText,
      webLlmError: state.webLlmError,
      preferLocal: state.preferLocal,
      syncing: state.syncing,
      neuronEnabled: state.neuronEnabled,
      neuronContribs: state.neuronContribs,
      neuronLastKind: state.neuronLastKind,
      personalProfile: state.personalProfile,
      personalKnowledgeCount: state.personalKnowledge.length,
      studyingNow: state.studyingNow,
      lastStudySummary: state.lastStudySummary
    };
  }

  async function init() {
    await loadCachedKnowledge();
    await probeDaemon();
    syncFromServer(false);
    // Rastreia atividade do usuário para o Mini Neurônio só rodar quando ocioso e visível
    const markActive = () => { lastUserActivityAt = Date.now(); };
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', markActive, { passive: true });
      window.addEventListener('pointerdown', markActive, { passive: true });
    }
    // Re-checa periodicamente (a cada 6h) se houve nova atualização programada publicada
    setInterval(() => { syncFromServer(false); }, 6 * 60 * 60 * 1000);
    // Mini Neurônio cooperativo (zero background): 1 ciclo leve a cada 2-3 min apenas com app aberto e ocioso
    if (!neuronTimer) {
      const intervalMs = isIos ? 180000 : 120000;
      neuronTimer = setInterval(() => { runMiniNeuronCycle(); }, intervalMs);
      setTimeout(() => { runMiniNeuronCycle(); }, 55000);
    }
    // Se estiver em desktop sem daemon ainda, re-sonda uma vez após 6s (caso o daemon estivesse subindo)
    if (!isIos && !state.daemonOnline) {
      setTimeout(() => { probeDaemon(); }, 6000);
    }
  }

  global.PplLocalAi = {
    init,
    probeDaemon,
    syncFromServer,
    loadWebLlmModel,
    unloadWebLlmModel,
    streamChat,
    needsLiveInternet,
    fetchLiveWebContext,
    trySymbolicReasoning,
    searchLocalKnowledge,
    shouldHandleLocally,
    setPreferLocal,
    setNeuronEnabled,
    runMiniNeuronCycle,
    setPersonalOnboarded,
    addStudyTopic,
    removeStudyTopic,
    addStudyLink,
    removeStudyLink,
    studyTopicOrLink,
    getPersonalKnowledge: () => state.personalKnowledge.slice(0, 60),
    getStatus,
    detectDeviceProfile,
    onChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); }
  };
})(window);
