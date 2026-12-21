// =========================================================================
// PAPALÉGUAS - MÓDULO MODULAR DE ROTAS: CURATOR & RECOMENDAÇÕES
// =========================================================================
// Responsável pelas rotas de curadoria inteligente de conteúdo,
// detecção de país, preferências (curtidas / descurtidas por dispositivo)
// e tendências (trending / recent) para o BaixaTube e Home.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { swallowed } = require('../logger');
const { createLruCache } = require('../lru-cache');
const { sendCompressed } = require('../compression');
let pplRuntime = null;
try { pplRuntime = require('../../papaleguas-lang/runtime'); } catch (e) {}

function sendJsonCompressed(req, res, headers, payloadObj) {
  sendCompressed(req, res, 200, headers, JSON.stringify(payloadObj));
}

const COUNTRY_NAMES = {
  BR: 'Brasil', US: 'Estados Unidos', GB: 'Reino Unido', AR: 'Argentina',
  MX: 'México', PT: 'Portugal', ES: 'Espanha', FR: 'França', DE: 'Alemanha',
  IT: 'Itália', JP: 'Japão', KR: 'Coreia do Sul', CN: 'China', RU: 'Rússia',
  CA: 'Canadá', AU: 'Austrália', IN: 'Índia', NG: 'Nigéria', ZA: 'África do Sul',
  TR: 'Turquia', PL: 'Polônia', NL: 'Países Baixos', SE: 'Suécia', NO: 'Noruega'
};

const COUNTRY_FLAGS = {
  BR: '🇧🇷', US: '🇺🇸', GB: '🇬🇧', AR: '🇦🇷', MX: '🇲🇽', PT: '🇵🇹',
  ES: '🇪🇸', FR: '🇫🇷', DE: '🇩🇪', IT: '🇮🇹', JP: '🇯🇵', KR: '🇰🇷',
  CN: '🇨🇳', RU: '🇷🇺', CA: '🇨🇦', AU: '🇦🇺', IN: '🇮🇳', NG: '🇳🇬',
  ZA: '🇿🇦', TR: '🇹🇷', PL: '🇵🇱', NL: '🇳🇱', SE: '🇸🇪', NO: '🇳🇴'
};

// =========================================================================
// PERSISTÊNCIA DE PREFERÊNCIAS DE VÍDEO POR DISPOSITIVO (CURTIR / DESCURTIR)
// =========================================================================
const PREFS_SAFE_DIR = path.join(os.homedir(), '.config', 'papaleguas_prefs');
const PREFS_SAFE_FILE = path.join(PREFS_SAFE_DIR, 'device_video_prefs.json');
const PREFS_DIR = path.join(os.homedir(), '.papaleguas_downloads');
const PREFS_FILE = path.join(PREFS_DIR, 'device_video_prefs.json');
const PREFS_BACKUP_DIR = path.join(__dirname, '../../data');
const PREFS_BACKUP_FILE = path.join(PREFS_BACKUP_DIR, 'device_video_prefs.json');

const TOPIC_STOPWORDS = new Set([
  'para', 'como', 'mais', 'menos', 'muito', 'tudo', 'todos', 'todas', 'sobre',
  'esse', 'essa', 'este', 'esta', 'isso', 'aquilo', 'entre', 'depois', 'antes',
  'hoje', 'ontem', 'agora', 'novo', 'nova', 'novos', 'novas', 'video', 'videos',
  'oficial', 'official', 'canal', 'live', 'vivo', 'completo', 'completa', 'parte',
  'melhor', 'melhores', 'top', 'brasil', 'mundo', '2024', '2025', '2026', 'clipe',
  'audio', 'hd', '4k', 'full', 'with', 'from', 'that', 'this', 'what', 'when',
  'where', 'quais', 'qual', 'quem', 'porque', 'sera', 'voce', 'voces', 'pelo',
  'pela', 'pelos', 'pelas', 'numa', 'numas', 'nuns', 'dele', 'dela', 'deles',
  'acaba', 'acabou', 'explodir', 'explodiu', 'entrou', 'entra', 'fase', 'tiram',
  'tirou', 'muda', 'mudou', 'ameaca', 'vida', 'coisa', 'coisas', 'forma', 'jeito',
  'vezes', 'hora', 'horas', 'dias', 'semana', 'meses', 'anos', 'veja', 'olha',
  'urgente', 'bomba', 'chocante', 'incrivel', 'nunca', 'sempre', 'fazer', 'feito',
  'disse', 'falou', 'pode', 'podem', 'estao', 'fomos', 'foram', 'toda', 'todo',
  'cada', 'outro', 'outra', 'mesmo', 'mesma', 'grande', 'grandes', 'pequeno',
  'primeiro', 'primeira', 'ultimo', 'ultima', 'bilhoes', 'trilhoes', 'milhoes',
  'reais', 'dolar', 'dolares', 'portugues', 'news'
]);

const IMPORTANT_SHORT_TOKENS = new Set([
  'ia', 'ai', 'ti', 'tv', 'f1', 'pc', 'vr', '5g', '6g', 'agi', 'gpt', 'llm',
  'php', 'sql', 'css', 'api', 'cpu', 'gpu', 'ram', 'ssd', 'ufc', 'nba', 'nfl',
  'ps5', 'gta', 'stf', 'cpi', 'pib', 'onu', 'eua', 'sus', 'pix', 'btc', 'eth'
]);

function normalizeTokenText(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractVideoTopicKeywords(title, channel = '') {
  const normTitle = normalizeTokenText(title);
  const normChannel = normalizeTokenText(channel);
  const words = normTitle
    .split(' ')
    .filter((w) => (IMPORTANT_SHORT_TOKENS.has(w) || w.length >= 4) && !TOPIC_STOPWORDS.has(w) && !/^\d+$/.test(w));
  const unique = [];
  for (const w of words) {
    if (!unique.includes(w)) unique.push(w);
    if (unique.length >= 6) break;
  }
  if (normChannel && normChannel.length >= 3 && normChannel !== 'baixatube') {
    const chWords = normChannel.split(' ').filter((w) => (IMPORTANT_SHORT_TOKENS.has(w) || w.length >= 4) && !TOPIC_STOPWORDS.has(w));
    for (const cw of chWords) {
      if (!unique.includes(cw) && unique.length < 8) unique.push(cw);
    }
  }
  return unique;
}

let devicePrefsStore = {
  devices: {},
  aliases: {}
};

function mergeProfilesInto(target, source) {
  if (!target || !source) return false;
  if (!Array.isArray(target.likes)) target.likes = [];
  if (!Array.isArray(target.dislikes)) target.dislikes = [];
  let changed = false;

  const dislikedSet = new Set(target.dislikes.map((d) => d && d.id).filter(Boolean));
  const likedSet = new Set(target.likes.map((l) => l && l.id).filter(Boolean));

  if (Array.isArray(source.likes)) {
    for (const lk of source.likes) {
      if (!lk || !lk.id) continue;
      if (!likedSet.has(lk.id) && !dislikedSet.has(lk.id)) {
        target.likes.push(lk);
        likedSet.add(lk.id);
        changed = true;
      }
    }
  }
  if (Array.isArray(source.dislikes)) {
    for (const dk of source.dislikes) {
      if (!dk || !dk.id) continue;
      if (!dislikedSet.has(dk.id) && !likedSet.has(dk.id)) {
        target.dislikes.push(dk);
        dislikedSet.add(dk.id);
        changed = true;
      }
    }
  }
  if (changed) {
    target.likes.sort((a, b) => (b.likedAt || 0) - (a.likedAt || 0));
    target.dislikes.sort((a, b) => (b.dislikedAt || 0) - (a.dislikedAt || 0));
    if (target.likes.length > 120) target.likes = target.likes.slice(0, 120);
    if (target.dislikes.length > 200) target.dislikes = target.dislikes.slice(0, 200);
    target.updatedAt = Math.max(target.updatedAt || 0, source.updatedAt || Date.now());
  }
  return changed;
}

function loadDevicePrefsStore() {
  const filesToRead = [PREFS_SAFE_FILE, PREFS_BACKUP_FILE, PREFS_FILE];
  for (const file of filesToRead) {
    try {
      if (!fs.existsSync(file)) continue;
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!parsed || typeof parsed !== 'object') continue;
      if (parsed.devices && typeof parsed.devices === 'object') {
        for (const [k, prof] of Object.entries(parsed.devices)) {
          if (!prof || typeof prof !== 'object') continue;
          // Ignora dispositivos globais legados para manter o isolamento absoluto por aparelho
          if (k === 'dev_global_sync' || k === 'device_local_pc' || k.startsWith('ip_')) continue;
          if (!devicePrefsStore.devices[k]) {
            devicePrefsStore.devices[k] = {
              likes: Array.isArray(prof.likes) ? prof.likes : [],
              dislikes: Array.isArray(prof.dislikes) ? prof.dislikes : [],
              updatedAt: prof.updatedAt || Date.now()
            };
          } else {
            mergeProfilesInto(devicePrefsStore.devices[k], prof);
          }
        }
      }
      if (parsed.aliases && typeof parsed.aliases === 'object') {
        for (const [aliasK, aliasV] of Object.entries(parsed.aliases)) {
          if (aliasK === 'dev_global_sync' || aliasV === 'dev_global_sync' || aliasK.startsWith('ip_') || aliasK === 'device_local_pc') continue;
          devicePrefsStore.aliases[aliasK] = aliasV;
        }
      }
    } catch (e) { swallowed(e, 'curator:loadDevicePrefsStore@166'); }
  }
  // Exclui completamente resquícios globais
  delete devicePrefsStore.global;
  delete devicePrefsStore.devices['dev_global_sync'];
  delete devicePrefsStore.devices['device_local_pc'];

  // Atualiza as palavras-chave salvas com o extrator limpo (mantendo IA/GPT/AGI e removendo verbos genéricos)
  const refreshListKws = (list) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (item && item.title) {
        item.keywords = extractVideoTopicKeywords(item.title, item.channel);
      }
    }
  };
  for (const prof of Object.values(devicePrefsStore.devices)) {
    if (prof) {
      refreshListKws(prof.likes);
      refreshListKws(prof.dislikes);
    }
  }
}

function writeAtomicJsonSync(dirPath, filePath, dataStr) {
  try {
    fs.mkdirSync(dirPath, { recursive: true });
    const tmpFile = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpFile, dataStr, 'utf8');
    fs.renameSync(tmpFile, filePath);
  } catch (e) { swallowed(e, 'curator:writeAtomicJsonSync@202'); }
}

async function writeAtomicJsonAsync(dirPath, filePath, dataStr) {
  try {
    await fs.promises.mkdir(dirPath, { recursive: true });
    const tmpFile = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    await fs.promises.writeFile(tmpFile, dataStr, 'utf8');
    await fs.promises.rename(tmpFile, filePath);
  } catch (e) { swallowed(e, 'curator:writeAtomicJsonAsync@212'); }
}

let prefsSaveTimer = null;
let prefsSavingInProgress = false;
let prefsPendingResave = false;

function serializeDevicePrefsStore() {
  delete devicePrefsStore.global;
  delete devicePrefsStore.devices['dev_global_sync'];
  delete devicePrefsStore.devices['device_local_pc'];
  return JSON.stringify(devicePrefsStore, null, 2);
}

function saveDevicePrefsStoreSync() {
  if (prefsSaveTimer) {
    clearTimeout(prefsSaveTimer);
    prefsSaveTimer = null;
  }
  try {
    const serialized = serializeDevicePrefsStore();
    writeAtomicJsonSync(PREFS_SAFE_DIR, PREFS_SAFE_FILE, serialized);
    writeAtomicJsonSync(PREFS_BACKUP_DIR, PREFS_BACKUP_FILE, serialized);
    writeAtomicJsonSync(PREFS_DIR, PREFS_FILE, serialized);
  } catch (e) { swallowed(e, 'curator:saveDevicePrefsStoreSync@236'); }
}

async function flushDevicePrefsStoreAsync() {
  if (prefsSavingInProgress) {
    prefsPendingResave = true;
    return;
  }
  prefsSavingInProgress = true;
  try {
    const serialized = serializeDevicePrefsStore();
    await Promise.all([
      writeAtomicJsonAsync(PREFS_SAFE_DIR, PREFS_SAFE_FILE, serialized),
      writeAtomicJsonAsync(PREFS_BACKUP_DIR, PREFS_BACKUP_FILE, serialized),
      writeAtomicJsonAsync(PREFS_DIR, PREFS_FILE, serialized)
    ]);
  } catch (e) {
    swallowed(e, 'curator:flushDevicePrefsStoreAsync@253');
  } finally {
    prefsSavingInProgress = false;
    if (prefsPendingResave) {
      prefsPendingResave = false;
      saveDevicePrefsStore();
    }
  }
}

// Gravação assíncrona com debounce (350ms): elimina bloqueio síncrono do event loop sob múltiplos usuários
function saveDevicePrefsStore() {
  if (prefsSaveTimer) return;
  prefsSaveTimer = setTimeout(() => {
    prefsSaveTimer = null;
    flushDevicePrefsStoreAsync();
  }, 350);
  if (prefsSaveTimer && typeof prefsSaveTimer.unref === 'function') {
    prefsSaveTimer.unref();
  }
}

loadDevicePrefsStore();
try {
  process.on('beforeExit', () => { if (prefsSaveTimer || prefsPendingResave) saveDevicePrefsStoreSync(); });
  process.on('SIGINT', () => { if (prefsSaveTimer || prefsPendingResave) saveDevicePrefsStoreSync(); });
} catch (e) {}

function resolveDeviceSignature(req, reqUrl, body, ctx) {
  let explicitDeviceId = String(
    (body && body.deviceId) ||
    (reqUrl && reqUrl.searchParams.get('deviceId')) ||
    (req && req.headers && (req.headers['x-device-id'] || req.headers['x-client-id'])) ||
    ''
  ).trim().replace(/[^a-zA-Z0-9._:-]/g, '').slice(0, 96);

  if ((!explicitDeviceId || explicitDeviceId === 'client_default' || explicitDeviceId === 'dev_global_sync') && req && req.headers && req.headers.cookie) {
    const m = String(req.headers.cookie).match(/(?:^|;\s*)papaleguas_device_id=([^;]+)/);
    if (m && m[1]) {
      try {
        const parsed = decodeURIComponent(m[1]).trim().replace(/[^a-zA-Z0-9._:-]/g, '').slice(0, 96);
        if (parsed && parsed !== 'client_default' && parsed !== 'dev_global_sync') {
          explicitDeviceId = parsed;
        }
      } catch (e) { swallowed(e, 'curator:resolveDeviceSignature@236'); }
    }
  }

  if (explicitDeviceId === 'dev_global_sync' || explicitDeviceId === 'client_default') {
    explicitDeviceId = '';
  }

  const devKey = explicitDeviceId
    ? (explicitDeviceId.startsWith('dev_') ? explicitDeviceId : `dev_${explicitDeviceId}`)
    : '';

  // Se o aparelho envia seu identificador de dispositivo, ele é único e exclusivo deste aparelho
  if (devKey) {
    return { primaryKey: devKey, candidateKeys: [devKey] };
  }

  const deviceFp = String(
    (body && body.deviceFp) ||
    (reqUrl && reqUrl.searchParams.get('deviceFp')) ||
    (req && req.headers && req.headers['x-device-fp']) ||
    ''
  ).trim().replace(/[^a-zA-Z0-9._:-]/g, '').slice(0, 80);

  if (deviceFp) {
    const hwKey = `dev_fp_${deviceFp.replace(/^fp_/, '')}`;
    return { primaryKey: hwKey, candidateKeys: [hwKey] };
  }

  const clientIpParam = (reqUrl && reqUrl.searchParams.get('deviceIp')) || (body && body.deviceIp) || (req && req.headers && (req.headers['x-device-ip'] || req.headers['x-client-ip'])) || '';
  const rawIp = (ctx && typeof ctx.extractRequestDeviceIp === 'function')
    ? ctx.extractRequestDeviceIp(req, clientIpParam)
    : String(clientIpParam || (req && req.socket && req.socket.remoteAddress) || 'local').replace(/^::ffff:/, '');
  const cleanIp = String(rawIp || 'local').replace(/^::ffff:/, '').trim();

  const ua = String((req && req.headers && req.headers['user-agent']) || 'browser')
    .replace(/\s+/g, ' ')
    .slice(0, 120);

  const ipUaKey = 'ipua_' + Buffer.from(`${cleanIp}__${ua}`).toString('base64').replace(/[^a-zA-Z0-9]/g, '').slice(0, 48);
  return { primaryKey: ipUaKey, candidateKeys: [ipUaKey] };
}

function getDeviceProfile(req, reqUrl, body, ctx) {
  const { primaryKey, candidateKeys } = resolveDeviceSignature(req, reqUrl, body, ctx);
  let profile = devicePrefsStore.devices[primaryKey];
  if (!profile) {
    profile = { likes: [], dislikes: [], updatedAt: Date.now() };
    devicePrefsStore.devices[primaryKey] = profile;
  }
  if (!Array.isArray(profile.likes)) profile.likes = [];
  if (!Array.isArray(profile.dislikes)) profile.dislikes = [];

  // Cada dispositivo é 100% individual e estritamente isolado:
  // NÃO herda, NÃO sincroniza e NÃO mescla curtidas de outros aparelhos ou perfil global!
  return { key: primaryKey, candidateKeys, profile };
}

function filterAndRankVideosForDevice(videos, profile, options = {}) {
  if (!Array.isArray(videos) || videos.length === 0) return [];
  if (!profile) return videos;
  const preserveRelevanceOrder = Boolean(options && options.preserveRelevanceOrder);
  const likes = Array.isArray(profile.likes) ? profile.likes : [];
  const dislikes = Array.isArray(profile.dislikes) ? profile.dislikes : [];
  if (likes.length === 0 && dislikes.length === 0) return videos;

  const likedIds = new Set(likes.map((v) => String(v.id || '').trim()).filter(Boolean));
  const dislikedIds = new Set(dislikes.map((v) => String(v.id || '').trim()).filter(Boolean));

  const dislikedChannels = new Set(
    dislikes
      .map((v) => normalizeTokenText(v.channel))
      .filter((c) => c && c.length >= 3 && c !== 'baixatube')
  );

  // Tópicos de vídeos descurtidos (cada item descurtido guarda suas palavras-chave)
  const dislikedPatterns = dislikes.map((v) => {
    const kws = Array.isArray(v.keywords) && v.keywords.length > 0
      ? v.keywords
      : extractVideoTopicKeywords(v.title, v.channel);
    return kws;
  }).filter((kws) => kws.length > 0);

  const likedChannels = new Set(
    likes
      .map((v) => normalizeTokenText(v.channel))
      .filter((c) => c && c.length >= 3 && c !== 'baixatube')
  );
  const likedKeywordsWeight = new Map();
  likes.forEach((v, idx) => {
    const recencyWeight = Math.max(1, 10 - Math.floor(idx / 3));
    const kws = Array.isArray(v.keywords) && v.keywords.length > 0
      ? v.keywords
      : extractVideoTopicKeywords(v.title, v.channel);
    kws.forEach((kw) => {
      likedKeywordsWeight.set(kw, (likedKeywordsWeight.get(kw) || 0) + recencyWeight);
    });
  });

  const rankMod = pplRuntime ? pplRuntime.loadNativeModule('search_rank') : null;
  const hasCuratorPpl = Boolean(rankMod && typeof rankMod.score_curator_candidate === 'function');
  const topLikedKws = Array.from(likedKeywordsWeight.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map((e) => e[0]);
  const kw1 = topLikedKws[0] || '';
  const kw2 = topLikedKws[1] || '';
  const kw3 = topLikedKws[2] || '';
  const badKw = (dislikedPatterns[0] && dislikedPatterns[0][0]) ? String(dislikedPatterns[0][0]) : '';
  const topLike = likes[0] || null;
  const channelCounts = new Map();

  const filtered = [];
  for (const v of videos) {
    if (!v || !v.id) continue;
    const vid = String(v.id).trim();
    if (dislikedIds.has(vid)) continue;

    const normChannel = normalizeTokenText(v.channel);
    const normTitle = normalizeTokenText(v.title);
    const combinedText = `${normTitle} ${normChannel}`;

    // Se o canal foi descurtido (e não está explicitamente nos canais curtidos), evita mostrar
    if (normChannel && dislikedChannels.has(normChannel) && !likedChannels.has(normChannel) && !likedIds.has(vid)) {
      continue;
    }

    // Verifica se o vídeo bate com o assunto de algum vídeo descurtido
    // (apenas em feeds passivos; em busca explícita ou vídeo clicado bloqueia apenas ID/canal descurtido)
    let matchesDislikedTopic = false;
    if (!preserveRelevanceOrder && !likedIds.has(vid)) {
      for (const pattern of dislikedPatterns) {
        const minHits = pattern.length >= 2 ? 2 : 1;
        let hits = 0;
        for (const kw of pattern) {
          if (kw.length >= 4 && combinedText.includes(kw)) {
            hits++;
            if (hits >= minHits) break;
          }
        }
        if (hits >= minHits) {
          matchesDislikedTopic = true;
          break;
        }
      }
    }
    if (matchesDislikedTopic) continue;

    // Calcula afinidade com curtidas do dispositivo
    let likeScore = 0;
    if (likedIds.has(vid)) likeScore += 50;
    if (normChannel && likedChannels.has(normChannel)) likeScore += 25;
    for (const [kw, weight] of likedKeywordsWeight.entries()) {
      if (kw.length >= 4 && combinedText.includes(kw)) {
        likeScore += weight * 3;
      }
    }

    const chKey = normChannel || String(v.channel || '').toLowerCase();
    const seenChCount = chKey ? ((channelCounts.get(chKey) || 0) + 1) : 1;
    if (chKey) channelCounts.set(chKey, seenChCount);

    let pplScore = 0;
    if (hasCuratorPpl) {
      try {
        pplScore = Number(rankMod.score_curator_candidate(
          String(v.title || ''),
          String(v.channel || ''),
          String(topLike && topLike.channel || ''),
          String(kw1),
          String(kw2),
          String(kw3),
          String(badKw),
          -1,
          seenChCount,
          Boolean(v.isGoogleTrend)
        )) || 0;
      } catch (e) {}
    } else if (rankMod && typeof rankMod.score_baixatube_video === 'function') {
      try {
        pplScore = Number(rankMod.score_baixatube_video(
          String(v.title || ''),
          String(v.channel || ''),
          String(topLike && topLike.title || ''),
          String(topLike && topLike.channel || ''),
          String(kw1 || ''),
          -1
        )) || 0;
      } catch (e) {}
    }

    filtered.push({
      ...v,
      liked: likedIds.has(vid),
      relatedToLiked: !preserveRelevanceOrder && likeScore >= 12,
      _likeScore: likeScore + pplScore
    });
  }

  // Em buscas por tema específico e recomendações de um vídeo clicado, preserva a ordem de relevância
  // ao tema/vídeo atual (apenas filtrando os descurtidos), para que curtidas antigas de outros assuntos
  // não sequestrem o resultado.
  if (!preserveRelevanceOrder) {
    filtered.sort((a, b) => (b._likeScore || 0) - (a._likeScore || 0));
  }
  return filtered;
}

const likedRecsCache = createLruCache({ maxEntries: 200, ttlMs: 15 * 60 * 1000 });
const likedRecsInFlight = new Map();

async function fetchDeviceLikedRecommendations(profile, countryCode, clientIp, ctx, maxItems = 16, page = 1, forceRefresh = false, clientExcludeIds = []) {
  const effectiveLikes = (profile && Array.isArray(profile.likes) && profile.likes.length > 0)
    ? profile.likes
    : [];

  if (!effectiveLikes || effectiveLikes.length === 0) {
    return [];
  }

  const cCode = countryCode || 'BR';
  // Rotaciona a semente de acordo com a página/tempo para sempre trazer recomendações variadas e novas
  const pageIdx = Math.max(1, parseInt(page || '1', 10));
  const cacheSig = `${cCode}_p${pageIdx}_${effectiveLikes.slice(0, 5).map((x) => x && x.id).join(',')}`;
  const cached = !forceRefresh ? likedRecsCache.get(cacheSig) : null;

  const runRefresh = async () => {
    if (likedRecsInFlight.has(cacheSig) && !forceRefresh) {
      return likedRecsInFlight.get(cacheSig);
    }
    const promise = (async () => {
      try {
        const hl = ctx.getHlForCountry(cCode);
        const seeds = [];
        const usedChannels = new Set();
        // Alterna dinamicamente as sementes em blocos de acordo com a página/novidades (ex: página 1 pega curtidas 0, 1, 2; página 2 pega 2, 3, 4...)
        const totalLikes = effectiveLikes.length;
        const startOffset = (pageIdx - 1) % totalLikes;
        for (let i = 0; i < totalLikes; i++) {
          const lk = effectiveLikes[(startOffset + i) % totalLikes];
          if (!lk || !lk.id) continue;
          const chKey = normalizeTokenText(lk.channel);
          if (seeds.length < 4 && (!chKey || !usedChannels.has(chKey) || totalLikes <= 4)) {
            if (chKey) usedChannels.add(chKey);
            seeds.push(lk);
          }
          if (seeds.length >= 4) break;
        }
        if (seeds.length === 0 && effectiveLikes[0]) seeds.push(effectiveLikes[0]);

        const excludeIds = [
          ...effectiveLikes.map((x) => x.id),
          ...((profile && profile.dislikes) || []).map((x) => x.id),
          ...(Array.isArray(clientExcludeIds) ? clientExcludeIds : [])
        ].filter(Boolean);

        const tasks = seeds.map(async (seed) => {
          try {
            const kwArr = extractVideoTopicKeywords(seed.title, '');
            const cleanCh = (seed.channel && seed.channel !== 'BaixaTube' && seed.channel !== 'Papaléguas BaixaTube')
              ? String(seed.channel).trim()
              : '';
            const normSeedChannel = normalizeTokenText(cleanCh);
            const topicPart = kwArr.slice(0, 3).join(' ');
            const themePart = (seed.category && seed.category !== 'curtidos' && seed.category !== 'noticias') ? seed.category : '';

            // Prioridade 1: Canal exato da curtida + assunto do vídeo curtido
            // Rotação limpa sem termos que tragam ruído fora do tema (nunca cai em 'noticias')
            const timeSuffixList = ['', ' novos', ' recentes', ' completos'];
            const timeSuffix = timeSuffixList[(pageIdx - 1) % timeSuffixList.length];
            const channelAndTopicQuery = cleanCh
              ? `${cleanCh} ${topicPart}${timeSuffix}`.trim()
              : `${themePart} ${topicPart}${timeSuffix}`.trim();
            // Prioridade 2: Vídeos diretamente do mesmo canal (ou tema + assunto)
            const directChannelQuery = cleanCh || `${themePart} ${topicPart}`.trim();

            if (!channelAndTopicQuery && !directChannelQuery && !seed.id) {
              return [];
            }

            const [channelTopicVideos, directChannelVideos, nativeRelatedVideos] = await Promise.all([
              channelAndTopicQuery
                ? ctx.searchYoutubeVideos(channelAndTopicQuery, hl, false, '', false, '', cCode, clientIp || '').catch(() => [])
                : Promise.resolve([]),
              cleanCh
                ? ctx.searchYoutubeVideos(directChannelQuery, hl, false, '', false, '', cCode, clientIp || '').catch(() => [])
                : Promise.resolve([]),
              typeof ctx.fetchRelatedYoutubeVideos === 'function' && seed.id
                ? ctx.fetchRelatedYoutubeVideos(seed.id, false, hl, cCode).catch(() => [])
                : Promise.resolve([])
            ]);

            const combinedRaw = (pageIdx % 2 === 0)
              ? [
                  ...(Array.isArray(channelTopicVideos) ? channelTopicVideos : []),
                  ...(Array.isArray(nativeRelatedVideos) ? nativeRelatedVideos : []),
                  ...(Array.isArray(directChannelVideos) ? directChannelVideos : [])
                ]
              : [
                  ...(Array.isArray(directChannelVideos) ? directChannelVideos : []),
                  ...(Array.isArray(channelTopicVideos) ? channelTopicVideos : []),
                  ...(Array.isArray(nativeRelatedVideos) ? nativeRelatedVideos : [])
                ];

            const matchesTokenWord = (kw, text) => {
              if (!kw || !text) return false;
              const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
              if (new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i').test(text)) return true;
              return kw.length >= 5 && text.includes(kw);
            };

            // Filtra estritamente para manter APENAS vídeos do MESMO CANAL ou do MESMO TEMA/ASSUNTO da curtida
            const strictlyRelated = [];
            for (const v of combinedRaw) {
              if (!v || !v.id || v.id === seed.id) continue;
              const vCh = normalizeTokenText(v.channel);
              const vTitle = normalizeTokenText(v.title);
              const isSameChannel = Boolean(normSeedChannel.length >= 3 && vCh.length >= 3 && (vCh === normSeedChannel || vCh.includes(normSeedChannel) || normSeedChannel.includes(vCh)));
              let matchedKws = 0;
              for (const kw of kwArr) {
                if (matchesTokenWord(kw, vTitle) || matchesTokenWord(kw, vCh)) matchedKws++;
              }
              const isSameTopic = kwArr.length > 0 && matchedKws >= (kwArr.length >= 2 ? 2 : 1);
              if (!isSameChannel && !isSameTopic) continue;
              strictlyRelated.push({
                video: v,
                isSameChannel,
                matchedKws,
                score: (isSameChannel ? 100 : 0) + matchedKws * 30
              });
            }

            // Ordena dando prioridade máxima aos vídeos do mesmo canal + tema da curtida
            strictlyRelated.sort((a, b) => (b.score - a.score) || (b.matchedKws - a.matchedKws));

            return strictlyRelated.map(({ video: v, isSameChannel }) => ({
              ...v,
              relatedToLiked: true,
              likedMatchType: isSameChannel ? 'channel' : 'topic',
              basedOnLikedTitle: isSameChannel ? (cleanCh || seed.title || 'canal curtido') : (seed.title || cleanCh || 'sua curtida')
            }));
          } catch (e) {
            return [];
          }
        });

        const lists = await Promise.all(tasks);
        const merged = [];
        const seen = new Set(excludeIds.map((id) => String(id).toLowerCase()));
        const maxLen = Math.max(0, ...lists.map((l) => l.length));
        for (let i = 0; i < maxLen; i++) {
          for (const list of lists) {
            const item = list[i];
            if (!item || !item.id) continue;
            const idLow = String(item.id).toLowerCase();
            if (seen.has(idLow)) continue;
            seen.add(idLow);
            merged.push(item);
            if (merged.length >= maxItems * 2) break;
          }
          if (merged.length >= maxItems * 2) break;
        }

        if (merged.length > 0) {
          const entry = { ts: Date.now(), items: merged };
          likedRecsCache.set(cacheSig, entry);
        }
        return merged;
      } finally {
        likedRecsInFlight.delete(cacheSig);
      }
    })();

    likedRecsInFlight.set(cacheSig, promise);
    return promise;
  };

  // Stale-while-revalidate: retorna em 0ms do cache e atualiza em background se tiver > 2 min
  if (cached && Array.isArray(cached.items) && cached.items.length > 0) {
    if (Date.now() - cached.ts > 2 * 60 * 1000) {
      runRefresh().catch(() => {});
    }
    return filterAndRankVideosForDevice(cached.items, profile, { preserveRelevanceOrder: true }).slice(0, maxItems);
  }

  const fresh = await runRefresh();
  return filterAndRankVideosForDevice(fresh, profile, { preserveRelevanceOrder: true }).slice(0, maxItems);
}

let _cachesPurgedOnModuleLoad = false;

/**
 * Manipulador principal do módulo de Curadoria.
 * Retorna true se a requisição foi tratada, ou false caso pertença a outro módulo.
 */
async function handle(req, res, ctx) {
  const { reqUrl, pathname, body = {} } = ctx;
  if (!_cachesPurgedOnModuleLoad) {
    _cachesPurgedOnModuleLoad = true;
    try {
      if (global.__plRecentFeedFastCache) global.__plRecentFeedFastCache.clear();
      if (ctx && typeof ctx.clearYoutubeCaches === 'function') ctx.clearYoutubeCaches();
    } catch (e) { swallowed(e, 'curator:handle@572'); }
  }

  // -----------------------------------------------------------------------
  // 0. PREFERÊNCIAS E JOINHA (CURTIR / DESCURTIR) POR DISPOSITIVO
  // -----------------------------------------------------------------------
  if (pathname === '/api/video-preferences') {
    const { key, profile } = getDeviceProfile(req, reqUrl, body, ctx);
    // Permite sincronizar curtidas/descurtidas salvas localmente no navegador do dispositivo
    if (req.method === 'POST' && body) {
      let changed = false;
      if (Array.isArray(body.likes)) {
        for (const lk of body.likes.slice(0, 60)) {
          if (!lk || !lk.id) continue;
          if (!profile.likes.some((x) => x.id === lk.id) && !profile.dislikes.some((x) => x.id === lk.id)) {
            profile.likes.push({
              id: String(lk.id).trim(),
              title: String(lk.title || '').trim(),
              channel: String(lk.channel || '').trim(),
              thumbnail: String(lk.thumbnail || '').trim(),
              duration: String(lk.duration || '').trim(),
              views: String(lk.views || '').trim(),
              publishedAt: String(lk.publishedAt || '').trim(),
              category: String(lk.category || '').trim(),
              keywords: Array.isArray(lk.keywords) && lk.keywords.length
                ? lk.keywords
                : extractVideoTopicKeywords(lk.title, lk.channel),
              likedAt: lk.likedAt || Date.now()
            });
            changed = true;
          }
        }
      }
      if (Array.isArray(body.dislikes)) {
        for (const dk of body.dislikes.slice(0, 100)) {
          if (!dk || !dk.id) continue;
          if (!profile.dislikes.some((x) => x.id === dk.id)) {
            profile.dislikes.push({
              id: String(dk.id).trim(),
              title: String(dk.title || '').trim(),
              channel: String(dk.channel || '').trim(),
              keywords: Array.isArray(dk.keywords) && dk.keywords.length
                ? dk.keywords
                : extractVideoTopicKeywords(dk.title, dk.channel),
              dislikedAt: dk.dislikedAt || Date.now()
            });
            changed = true;
          }
        }
      }
      if (changed) {
        profile.updatedAt = Date.now();
        saveDevicePrefsStore();
      }
    }
    // Pré-aquece em background as recomendações das curtidas assim que o dispositivo sincroniza preferências
    if (profile.likes && profile.likes.length > 0) {
      fetchDeviceLikedRecommendations(profile, 'BR', '', ctx, 20).catch(() => {});
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({
      success: true,
      deviceKey: key,
      likes: profile.likes.slice(0, 100),
      dislikes: profile.dislikes.slice(0, 150)
    }));
    return true;
  }

  if (pathname === '/api/video-feedback' && req.method === 'POST') {
    const { key, candidateKeys, profile } = getDeviceProfile(req, reqUrl, body, ctx);
    const action = String(body.action || '').toLowerCase().trim();
    const video = body.video || {};
    const videoId = String(video.id || body.videoId || '').trim();
    if (!videoId) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: false, error: 'ID do vídeo ausente' }));
      return true;
    }

    const title = String(video.title || body.title || '').trim();
    const channel = String(video.channel || body.channel || '').trim();
    const keywords = extractVideoTopicKeywords(title, channel);

    // Remove estado anterior desse vídeo apenas no perfil individual deste dispositivo
    const removeVideoFromProfile = (prof) => {
      if (!prof) return;
      if (Array.isArray(prof.likes)) prof.likes = prof.likes.filter((x) => x && x.id !== videoId);
      if (Array.isArray(prof.dislikes)) prof.dislikes = prof.dislikes.filter((x) => x && x.id !== videoId);
    };
    removeVideoFromProfile(profile);

    let relatedVideos = [];
    if (action === 'like') {
      const likeEntry = {
        id: videoId,
        title,
        channel,
        thumbnail: String(video.thumbnail || `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`).trim(),
        duration: String(video.duration || '').trim(),
        views: String(video.views || '').trim(),
        publishedAt: String(video.publishedAt || '').trim(),
        description: String(video.description || '').trim(),
        category: String(body.category || '').trim(),
        keywords,
        likedAt: Date.now()
      };
      profile.likes.unshift(likeEntry);
      if (profile.likes.length > 100) profile.likes = profile.likes.slice(0, 100);
      profile.updatedAt = Date.now();
      saveDevicePrefsStore();

      // Busca imediatamente vídeos relacionados ao vídeo curtido e já abastece o cache de Curtidos deste dispositivo
      try {
        const clientIpParam = (body && body.deviceIp) || req.headers['x-device-ip'] || '';
        const clientIp = ctx.extractRequestDeviceIp(req, clientIpParam);
        const isManualCountry = (body && (body.isManualCountry === true || body.manualCountry === true)) || false;
        const countryCode = (isManualCountry && body.country && /^[A-Z]{2}$/i.test(body.country) && body.country.toUpperCase() !== 'AUTO')
          ? body.country.toUpperCase()
          : await ctx.getClientCountryCode(req, clientIp, false).catch(() => 'BR');
        const excludeList = Array.isArray(body.excludeIds) ? body.excludeIds : [];
        const strictRelated = await fetchDeviceLikedRecommendations(
          { likes: [likeEntry], dislikes: profile.dislikes },
          countryCode,
          clientIp,
          ctx,
          8,
          1,
          true,
          [...excludeList, videoId]
        ).catch(() => []);
        if (Array.isArray(strictRelated) && strictRelated.length > 0) {
          relatedVideos = strictRelated.slice(0, 8);
          const cacheSig = `${countryCode}_p1_${profile.likes.slice(0, 5).map((x) => x && x.id).join(',')}`;
          likedRecsCache.set(cacheSig, { ts: Date.now(), items: relatedVideos.slice(0, 40) });
        }
        if (profile.likes.length > 1) {
          fetchDeviceLikedRecommendations(profile, countryCode, clientIp, ctx, 20).catch(() => {});
        }
      } catch (e) { swallowed(e, 'curator:handle@723'); }
    } else if (action === 'dislike') {
      const dislikeEntry = {
        id: videoId,
        title,
        channel,
        keywords,
        dislikedAt: Date.now()
      };
      profile.dislikes.unshift(dislikeEntry);
      if (profile.dislikes.length > 200) profile.dislikes = profile.dislikes.slice(0, 200);
      profile.updatedAt = Date.now();
      saveDevicePrefsStore();
    } else {
      profile.updatedAt = Date.now();
      saveDevicePrefsStore();
    }

    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({
      success: true,
      deviceKey: key,
      action,
      videoId,
      keywords,
      channel,
      likesCount: profile.likes.length,
      dislikesCount: profile.dislikes.length,
      relatedVideos
    }));
    return true;
  }

  if (pathname === '/api/youtube-liked-feed') {
    const { key, profile } = getDeviceProfile(req, reqUrl, body, ctx);
    const clientIpParam = reqUrl.searchParams.get('deviceIp') || (body && body.deviceIp) || req.headers['x-device-ip'] || '';
    const clientIp = ctx.extractRequestDeviceIp(req, clientIpParam);
    const clientCountryParam = reqUrl.searchParams.get('country') || (body && body.country) || '';
    const isManualCountry = reqUrl.searchParams.get('manual') === '1' || (body && (body.isManualCountry === true || body.manualCountry === true));

    // O país deve ser rigorosamente determinado pelo IP da conexão atual do visitante
    const detectedCountryFromIp = await ctx.getClientCountryCode(req, clientIp, false).catch(() => 'BR');

    const countryCode = (isManualCountry && clientCountryParam && /^[A-Z]{2}$/i.test(clientCountryParam) && clientCountryParam.toUpperCase() !== 'AUTO')
      ? clientCountryParam.toUpperCase()
      : detectedCountryFromIp;

    const pageParam = parseInt(reqUrl.searchParams.get('page') || (body && body.page) || '1', 10);
    const forceRefresh = reqUrl.searchParams.get('refresh') === '1' || (body && body.refresh === true);
    const excludeIdsRaw = reqUrl.searchParams.get('excludeIds') || (body && body.excludeIds) || '';
    const clientExcludeIds = (typeof excludeIdsRaw === 'string' ? excludeIdsRaw.split(',') : (Array.isArray(excludeIdsRaw) ? excludeIdsRaw : []))
      .map((x) => String(x).trim()).filter(Boolean);

    // Se este aparelho não tem curtidas, retorna vazio imediatamente
    if (!profile || !Array.isArray(profile.likes) || profile.likes.length === 0) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        success: true,
        deviceKey: key,
        likedCount: 0,
        likes: [],
        videos: []
      }));
      return true;
    }

    const relatedVideos = await Promise.race([
      fetchDeviceLikedRecommendations(profile, countryCode, clientIp, ctx, 24, pageParam, forceRefresh, clientExcludeIds).catch(() => []),
      new Promise((resolve) => setTimeout(() => resolve([]), 8500))
    ]);
    sendJsonCompressed(req, res, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, {
      success: true,
      deviceKey: key,
      countryCode,
      countryName: COUNTRY_NAMES[countryCode] || countryCode,
      countryFlag: COUNTRY_FLAGS[countryCode] || '🌍',
      clientIp,
      likedCount: profile.likes.length,
      likes: profile.likes.slice(0, 50),
      videos: relatedVideos
    });
    return true;
  }

  // -----------------------------------------------------------------------
  // 1. RECOMENDAÇÕES INTELIGENTES DO CURADOR (/api/curator-recommendations)
  // -----------------------------------------------------------------------
  if (pathname === '/api/curator-recommendations') {
    const sendCuratorJson = (payload) => {
      if (payload && Array.isArray(payload.items) && typeof ctx.prewarmVideoStreams === 'function') {
        const langShort = String(ctx.getHlForCountry ? ctx.getHlForCountry(payload.countryCode || 'BR') : 'pt').split('-')[0].toLowerCase();
        ctx.prewarmVideoStreams(payload.items, langShort, 1);
      }
      sendJsonCompressed(req, res, {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Curator-Engine': 'PPL-Native'
      }, payload);
    };
    const { profile } = getDeviceProfile(req, reqUrl, body, ctx);
    const type = body.type || reqUrl.searchParams.get('type') || 'youtube';
    const currentQuery = body.currentQuery || reqUrl.searchParams.get('q') || '';
    const currentTitle = body.currentTitle || reqUrl.searchParams.get('title') || '';
    const currentChannel = body.currentChannel || reqUrl.searchParams.get('channel') || '';
    const currentVideoId = body.currentVideoId || reqUrl.searchParams.get('videoId') || '';
    const rawExclude = (body && body.excludeTitles) || [];
    const excludeTitles = [
      ...(Array.isArray(rawExclude) ? rawExclude : []),
      ...(profile.dislikes || []).map((d) => d.id)
    ];
    const page = parseInt((body && body.page) || reqUrl.searchParams.get('page') || '1', 10) || 1;
    const stayOnTheme = (body && body.stayOnTheme === true) || reqUrl.searchParams.get('stayOnTheme') === 'true';
    const useAi = (body && body.useAi === true) || reqUrl.searchParams.get('useAi') === 'true';
    const clientId = req.headers['x-client-id'] || reqUrl.searchParams.get('clientId') || (body && body.clientId) || 'client_default';
    const clientSession = ctx.getOrCreateClientSession(clientId);
    // YouTube scraping e recomendações utilizam conexão direta ultrarrápida (sem proxy Tor para evitar lentidão e bloqueios do YouTube)
    const useTor = false;

    const clientIpParam = reqUrl.searchParams.get('deviceIp') || (body && body.deviceIp) || req.headers['x-device-ip'] || req.headers['x-client-ip'] || '';
    const clientIp = ctx.extractRequestDeviceIp(req, clientIpParam);

    const clientCountryParam = String((body && body.country) || reqUrl.searchParams.get('country') || '').trim().toUpperCase();
    const isManualCountry = (body && (body.isManualCountry === true || body.manualCountry === true))
      || reqUrl.searchParams.get('manual') === '1';

    let countryCode;
    if (clientCountryParam && /^[A-Z]{2}$/.test(clientCountryParam) && clientCountryParam !== 'AUTO') {
      // Já resolvido pelo feed inicial ou escolha manual: 0ms sem bloquear em GeoIP remoto durante o scroll!
      countryCode = clientCountryParam;
    } else {
      countryCode = await Promise.race([
        ctx.getClientCountryCode(req, clientIp, false).catch(() => 'BR'),
        new Promise((resolve) => setTimeout(() => resolve('BR'), 650))
      ]);
    }

    // Se o usuário estiver na aba "curtidos" (sem vídeo ativo no player):
    // - Se NÃO curtiu nenhum vídeo neste aparelho, retorna SEMPRE vazio (nunca traz vídeos aleatórios!)
    // - Se curtiu vídeos, traz estritamente mais vídeos dos canais curtidos ou relacionados aos temas curtidos
    const isLikedTab = currentQuery === 'curtidos';
    const effectiveLikes = (profile && Array.isArray(profile.likes) && profile.likes.length > 0)
      ? profile.likes
      : [];

    if (isLikedTab && !currentVideoId) {
      if (effectiveLikes.length === 0) {
        sendCuratorJson({
          success: true,
          countryCode,
          countryName: COUNTRY_NAMES[countryCode] || countryCode,
          countryFlag: COUNTRY_FLAGS[countryCode] || '🌍',
          clientIp,
          likedCount: 0,
          reason: 'Curta vídeos com 👍 para ver mais vídeos daquele canal ou relacionados ao tema.',
          items: []
        });
        return true;
      }
      const likedItems = await Promise.race([
        fetchDeviceLikedRecommendations(profile, countryCode, clientIp, ctx, 24, page, false, excludeTitles).catch(() => []),
        new Promise((resolve) => setTimeout(() => resolve([]), 8500))
      ]);
      sendCuratorJson({
        success: true,
        countryCode,
        countryName: COUNTRY_NAMES[countryCode] || countryCode,
        countryFlag: COUNTRY_FLAGS[countryCode] || '🌍',
        clientIp,
        likedCount: effectiveLikes.length,
        reason: 'Mais vídeos dos canais e temas que você curtiu neste aparelho.',
        items: Array.isArray(likedItems) ? likedItems.slice(0, 24) : []
      });
      return true;
    }

    let seedTitle = currentTitle;
    let seedChannel = currentChannel;
    let seedVideoId = currentVideoId;
    if (!seedVideoId && isLikedTab && effectiveLikes.length > 0) {
      const pick = effectiveLikes[(page - 1) % effectiveLikes.length];
      if (pick) {
        seedTitle = pick.title || seedTitle;
        seedChannel = pick.channel || seedChannel;
        seedVideoId = pick.id || seedVideoId;
      }
    }

    const reqTimeFilter = (body && body.timeFilter) || reqUrl.searchParams.get('time') || 'day';

    // Scroll infinito na página de Filmes (/filmes): busca filmes completos (>= 25 min) no idioma e catálogo do país do IP
    if (type === 'cinema' || type === 'filmes') {
      const hl = ctx.getHlForCountry(countryCode);
      const langPrefix = String(hl || 'pt').split('-')[0].toLowerCase();
      const catOrQ = String((body && body.currentCategory) || currentQuery || 'todos').trim().toLowerCase();
      const safePage = Math.max(1, page);
      const currentYear = new Date().getFullYear();

      const cinemaPoolsByLang = {
        pt: {
          todos: [
            `filme completo dublado ${currentYear} lançamento`,
            `filmes completos dublados em portugues hd`,
            `filme de ação completo dublado 4k`,
            `filme de suspense completo dublado`,
            `filme de comédia completo dublado`,
            `filme de aventura completo dublado`
          ],
          acao: [
            `filme de ação completo dublado ${currentYear}`,
            `filme de ação e tiro completo dublado hd`,
            `filme policial completo dublado em portugues`,
            `filme de ação explosiva completo dublado`
          ],
          comedia: [
            `filme de comédia completo dublado ${currentYear}`,
            `comédia engraçada filme completo dublado`,
            `filme de humor familia completo dublado`
          ],
          terror: [
            `filme de terror completo dublado ${currentYear}`,
            `filme de terror sobrenatural completo dublado`,
            `terror pesado filme completo dublado hd`
          ],
          suspense: [
            `filme de suspense completo dublado ${currentYear}`,
            `suspense policial filme completo dublado`,
            `thriller psicologico filme completo dublado`
          ],
          ficcao: [
            `filme de ficção científica completo dublado ${currentYear}`,
            `filme futurista espacial completo dublado`,
            `ficção científica ação filme completo dublado`
          ],
          aventura: [
            `filme de aventura completo dublado ${currentYear}`,
            `filme épico aventura completo dublado hd`,
            `aventura fantasia filme completo dublado`
          ],
          animacao: [
            `filme de animação completo dublado ${currentYear}`,
            `desenho animado filme completo dublado em portugues`,
            `animação infantil familia filme completo dublado`
          ],
          luta: [
            `filme de artes marciais completo dublado ${currentYear}`,
            `filme de luta ação completo dublado hd`,
            `artes marciais torneio filme completo dublado`
          ]
        },
        en: {
          todos: [
            `full movie english ${currentYear} new release hd`,
            `free full movies in english hd`,
            `action full movie english 4k`,
            `thriller full movie in english`,
            `comedy full movie english hd`,
            `adventure full movie in english`
          ],
          acao: [
            `action full movie in english ${currentYear} hd`,
            `action thriller full movie english`,
            `crime action full movie free english`
          ],
          comedia: [
            `comedy full movie in english ${currentYear} hd`,
            `funny comedy full movie english`,
            `family comedy full movie in english`
          ],
          terror: [
            `horror full movie in english ${currentYear} hd`,
            `scary supernatural horror full movie english`,
            `thriller horror full movie in english`
          ],
          suspense: [
            `thriller suspense full movie in english ${currentYear}`,
            `mystery crime thriller full movie english`,
            `psychological thriller full movie english hd`
          ],
          ficcao: [
            `sci-fi full movie in english ${currentYear} hd`,
            `science fiction space full movie english`,
            `futuristic sci fi action full movie english`
          ],
          aventura: [
            `adventure full movie in english ${currentYear} hd`,
            `epic fantasy adventure full movie english`,
            `survival adventure full movie in english`
          ],
          animacao: [
            `animated full movie in english ${currentYear} hd`,
            `family animation full movie english`,
            `cartoon movie full length english`
          ],
          luta: [
            `martial arts full movie in english ${currentYear} hd`,
            `kung fu fighting action full movie english`,
            `combat tournament full movie in english`
          ]
        },
        es: {
          todos: [
            `pelicula completa en español ${currentYear} estreno hd`,
            `peliculas completas en español latino hd`,
            `pelicula de accion completa en español`,
            `pelicula de suspenso completa en español`,
            `pelicula de comedia completa en español`
          ],
          acao: [
            `pelicula de accion completa en español ${currentYear} hd`,
            `accion y tiros pelicula completa en español latino`,
            `pelicula policial de accion completa en español`
          ],
          comedia: [
            `pelicula de comedia completa en español ${currentYear}`,
            `comedia divertida pelicula completa en español latino`
          ],
          terror: [
            `pelicula de terror completa en español ${currentYear} hd`,
            `terror paranormal pelicula completa en español`
          ],
          suspense: [
            `pelicula de suspenso completa en español ${currentYear}`,
            `thriller misterio pelicula completa en español`
          ],
          ficcao: [
            `pelicula de ciencia ficcion completa en español ${currentYear}`,
            `ciencia ficcion accion pelicula completa en español`
          ],
          aventura: [
            `pelicula de aventura completa en español ${currentYear} hd`,
            `aventura epica pelicula completa en español`
          ],
          animacao: [
            `pelicula animada completa en español ${currentYear}`,
            `animacion familiar pelicula completa en español latino`
          ],
          luta: [
            `pelicula de artes marciales completa en español ${currentYear}`,
            `peleas accion pelicula completa en español`
          ]
        },
        fr: {
          todos: [
            `film complet en français ${currentYear} nouveauté hd`,
            `films complets en français vf hd`,
            `film d'action complet en français`,
            `film thriller suspense complet en français`
          ],
          acao: [`film d'action complet en français ${currentYear} hd`, `film policier action complet vf`],
          comedia: [`film comédie complet en français ${currentYear}`, `comédie française film complet vf`],
          terror: [`film d'horreur complet en français ${currentYear}`, `film épouvante horreur complet vf`],
          suspense: [`film thriller suspense complet en français ${currentYear}`, `film mystère policier complet vf`],
          ficcao: [`film science fiction complet en français ${currentYear}`, `film fantastique sci-fi complet vf`],
          aventura: [`film d'aventure complet en français ${currentYear}`, `film aventure épique complet vf`],
          animacao: [`film d'animation complet en français ${currentYear}`, `dessin animé film complet vf`],
          luta: [`film arts martiaux complet en français ${currentYear}`, `film de combat action complet vf`]
        },
        de: {
          todos: [
            `ganzer film deutsch ${currentYear} neu hd`,
            `filme komplett auf deutsch in voller länge`,
            `actionfilm ganzer film deutsch hd`,
            `thriller ganzer film deutsch`
          ],
          acao: [`actionfilm ganzer film deutsch ${currentYear} hd`, `action krimi ganzer film auf deutsch`],
          comedia: [`komödie ganzer film deutsch ${currentYear}`, `lustiger familienfilm ganzer film deutsch`],
          terror: [`horrorfilm ganzer film deutsch ${currentYear}`, `gruselfilm komplett auf deutsch`],
          suspense: [`thriller spannung ganzer film deutsch ${currentYear}`, `krimi thriller ganzer film auf deutsch`],
          ficcao: [`science fiction ganzer film deutsch ${currentYear}`, `sci-fi film komplett auf deutsch`],
          aventura: [`abenteuerfilm ganzer film deutsch ${currentYear}`, `fantasy abenteuer film komplett deutsch`],
          animacao: [`animationsfilm ganzer film deutsch ${currentYear}`, `zeichentrickfilm komplett auf deutsch`],
          luta: [`martial arts kampffilm ganzer film deutsch ${currentYear}`, `kung fu action ganzer film deutsch`]
        },
        it: {
          todos: [
            `film completo in italiano ${currentYear} hd`,
            `film completi in italiano gratis`,
            `film d'azione completo in italiano`,
            `film thriller completo in italiano`
          ],
          acao: [`film d'azione completo in italiano ${currentYear} hd`, `film poliziesco azione completo italiano`],
          comedia: [`film commedia completo in italiano ${currentYear}`, `commedia divertente film completo italiano`],
          terror: [`film horror completo in italiano ${currentYear}`, `film paura horror completo italiano`],
          suspense: [`film thriller suspense completo in italiano ${currentYear}`, `film giallo mistero completo italiano`],
          ficcao: [`film fantascienza completo in italiano ${currentYear}`, `film sci-fi azione completo italiano`],
          aventura: [`film avventura completo in italiano ${currentYear}`, `film epico avventura completo italiano`],
          animacao: [`film d'animazione completo in italiano ${currentYear}`, `cartone animato film completo italiano`],
          luta: [`film arti marziali completo in italiano ${currentYear}`, `film combattimento azione completo italiano`]
        }
      };

      const langKey = (countryCode === 'BR' || countryCode === 'PT' || langPrefix === 'pt')
        ? 'pt'
        : (cinemaPoolsByLang[langPrefix] ? langPrefix : 'en');
      const poolMap = cinemaPoolsByLang[langKey] || cinemaPoolsByLang.en;
      const catPool = poolMap[catOrQ] || null;

      let queriesToRun = [];
      if (catPool && catPool.length > 0) {
        const q1 = catPool[(safePage - 1) % catPool.length];
        const q2 = catPool[safePage % catPool.length];
        queriesToRun = q1 === q2 ? [q1] : [q1, q2];
      } else {
        const suffixMap = {
          pt: 'filme completo dublado',
          en: 'full movie in english',
          es: 'pelicula completa en español',
          fr: 'film complet en français',
          de: 'ganzer film deutsch',
          it: 'film completo in italiano'
        };
        const suf = suffixMap[langKey] || suffixMap.en;
        queriesToRun = [`${currentQuery || catOrQ} ${suf}`, `${currentQuery || catOrQ} ${suf} ${currentYear}`];
      }

      const excludeSet = new Set(excludeTitles.map((x) => String(x || '').toLowerCase()));
      const searchLists = await Promise.all(
        queriesToRun.map((qStr) => ctx.searchYoutubeVideos(qStr, hl, false, '', false, '', countryCode, clientIp).catch(() => []))
      );

      const parseDur = typeof ctx.parseDurationToSeconds === 'function'
        ? ctx.parseDurationToSeconds
        : (dur) => {
            if (!dur) return 0;
            const p = String(dur).trim().split(':').map(Number);
            if (p.length === 3) return p[0] * 3600 + p[1] * 60 + p[2];
            if (p.length === 2) return p[0] * 60 + p[1];
            return p[0] || 0;
          };

      const movies = [];
      for (const list of searchLists) {
        for (const v of list || []) {
          if (!v || !v.id) continue;
          const idLow = String(v.id).toLowerCase();
          if (excludeSet.has(idLow)) continue;
          const secs = parseDur(v.duration);
          if (secs >= 1500) {
            excludeSet.add(idLow);
            movies.push(v);
          }
        }
      }
      if (movies.length < 8) {
        for (const list of searchLists) {
          for (const v of list || []) {
            if (!v || !v.id) continue;
            const idLow = String(v.id).toLowerCase();
            if (excludeSet.has(idLow)) continue;
            const secs = parseDur(v.duration);
            if (secs >= 600 || !v.duration) {
              excludeSet.add(idLow);
              movies.push(v);
            }
          }
        }
      }

      const reasonByLang = {
        pt: '🍿 Mais filmes completos dublados selecionados para você',
        en: '🍿 More full-length movies selected for your region',
        es: '🍿 Más películas completas en español seleccionadas para ti',
        fr: '🍿 Plus de films complets en français sélectionnés pour vous',
        de: '🍿 Weitere ganze Filme auf Deutsch für Sie ausgewählt',
        it: '🍿 Altri film completi in italiano selezionati per te'
      };

      const rankModCinema = pplRuntime ? pplRuntime.loadNativeModule('search_rank') : null;
      if (rankModCinema && typeof rankModCinema.score_filme_candidate === 'function' && movies.length > 1) {
        movies.sort((a, b) => {
          const sa = Number(rankModCinema.score_filme_candidate(String(a && a.title || ''), String(a && a.channel || ''), String(catOrQ || 'todos'), String(currentQuery || ''), Math.floor(parseDur(a && a.duration) / 60) || -1, -1)) || 0;
          const sb = Number(rankModCinema.score_filme_candidate(String(b && b.title || ''), String(b && b.channel || ''), String(catOrQ || 'todos'), String(currentQuery || ''), Math.floor(parseDur(b && b.duration) / 60) || -1, -1)) || 0;
          return sb - sa;
        });
      }

      sendCuratorJson({
        success: true,
        countryCode,
        countryName: COUNTRY_NAMES[countryCode] || countryCode,
        countryFlag: COUNTRY_FLAGS[countryCode] || '🌍',
        clientIp,
        reason: `${COUNTRY_FLAGS[countryCode] || '🌍'} ${reasonByLang[langKey] || reasonByLang.en}`,
        items: movies.slice(0, 24)
      });
      return true;
    }

    if (!global.__plScrollBatchCache) global.__plScrollBatchCache = new Map();
    if (!global.__plScrollBatchInFlight) global.__plScrollBatchInFlight = new Map();
    const scrollBatchCache = global.__plScrollBatchCache;
    const scrollBatchInFlight = global.__plScrollBatchInFlight;
    const SCROLL_BATCH_TTL_MS = 2 * 60 * 1000;
    const raceScrollTimeout = (promise, ms, fallback = []) => new Promise((resolve) => {
      let settled = false;
      const done = (v) => { if (!settled) { settled = true; clearTimeout(t); resolve(v); } };
      const t = setTimeout(() => done(fallback), ms);
      Promise.resolve(promise).then(done, () => done(fallback));
    });
    const saveScrollBatchCache = (key, items) => {
      if (!Array.isArray(items) || items.length === 0) return;
      if (scrollBatchCache.size > 120) {
        const oldest = scrollBatchCache.keys().next().value;
        if (oldest) scrollBatchCache.delete(oldest);
      }
      scrollBatchCache.set(key, { ts: Date.now(), items });
    };
    const buildNewsScrollBatch = async (targetPage) => {
      const cacheKey = `news:${countryCode}:${reqTimeFilter}:${targetPage}`;
      const hit = scrollBatchCache.get(cacheKey);
      if (hit && (Date.now() - hit.ts) < SCROLL_BATCH_TTL_MS && hit.items.length >= 8) {
        return hit.items;
      }
      if (scrollBatchInFlight.has(cacheKey)) {
        return scrollBatchInFlight.get(cacheKey);
      }
      const job = (async () => {
        const hl = ctx.getHlForCountry(countryCode);
        const rotated = typeof ctx.rotateThemeSearchQueries === 'function'
          ? ctx.rotateThemeSearchQueries('noticias', targetPage, countryCode)
          : { queries: [] };
        const extraTerms = (rotated.queries || []).filter(Boolean).slice(0, 2);
        const cachedTrends = typeof ctx.getCachedGoogleTrends === 'function'
          ? (ctx.getCachedGoogleTrends(countryCode) || [])
          : [];
        const trendPick = cachedTrends.length > 0
          ? cachedTrends.slice(((targetPage - 1) * 2) % cachedTrends.length, (((targetPage - 1) * 2) % cachedTrends.length) + 2)
          : [];

        // Roda TODAS as fontes em paralelo com prazo rígido de 2.6s (zero cascata sequencial de 14s!)
        const [newsVideos, extraLists, trendLists] = await Promise.all([
          raceScrollTimeout(ctx.fetchMixedNewsVideos({
            timeFilter: reqTimeFilter,
            country: countryCode,
            clientIp,
            page: targetPage,
            timeoutMs: 2400
          }).catch(() => []), 2600, []),
          Promise.all(extraTerms.map((term) =>
            raceScrollTimeout(ctx.searchYoutubeVideos(term, hl, true, 'day', false, 'news', countryCode, clientIp).catch(() => []), 2400, [])
          )),
          Promise.all(trendPick.map((t) =>
            raceScrollTimeout(ctx.searchYoutubeVideos(t.title, hl, true, 'day', false, 'news', countryCode, clientIp).catch(() => []), 2200, [])
              .then((list) => (list || []).slice(0, 3).map((v) => ({
                ...v,
                isGoogleTrend: true,
                trendTopic: t.title,
                trendTraffic: t.traffic,
                trendHeadline: t.newsTitle
              })))
          ))
        ]);

        const merged = [];
        const seen = new Set();
        const pushUnique = (list) => {
          for (const v of list || []) {
            if (!v || !v.id) continue;
            const idLow = String(v.id).toLowerCase();
            if (seen.has(idLow)) continue;
            seen.add(idLow);
            merged.push(v);
            if (merged.length >= 48) return;
          }
        };
        pushUnique(newsVideos);
        for (const el of extraLists) pushUnique(el);
        for (const tl of trendLists) pushUnique(tl);
        saveScrollBatchCache(cacheKey, merged);
        return merged;
      })();
      scrollBatchInFlight.set(cacheKey, job);
      job.finally(() => { if (scrollBatchInFlight.get(cacheKey) === job) scrollBatchInFlight.delete(cacheKey); });
      return job;
    };

    // Scroll infinito no tema Notícias (sem vídeo em reprodução): rápido em paralelo + pré-aquecimento da próxima página
    const isNewsScroll = !isLikedTab && !currentVideoId && !currentTitle
      && typeof ctx.isNewsYoutubeCategory === 'function' && ctx.isNewsYoutubeCategory(currentQuery || 'noticias')
      && typeof ctx.fetchMixedNewsVideos === 'function';
    if (isNewsScroll) {
      const excludeLow = new Set(excludeTitles.map((x) => String(x || '').toLowerCase()));
      const safePage = Math.max(1, page);
      let poolItems = await buildNewsScrollBatch(safePage);
      let fresh = (poolItems || []).filter((v) => v && v.id && !excludeLow.has(String(v.id).toLowerCase()));

      // Se a página atual tiver poucos inéditos (< 10), já puxa a página seguinte em paralelo
      if (fresh.length < 10) {
        const nextItems = await raceScrollTimeout(buildNewsScrollBatch(safePage + 1), 2400, []);
        const seenNow = new Set([...excludeLow, ...fresh.map((v) => String(v.id).toLowerCase())]);
        for (const v of nextItems || []) {
          if (v && v.id && !seenNow.has(String(v.id).toLowerCase())) {
            seenNow.add(String(v.id).toLowerCase());
            fresh.push(v);
            if (fresh.length >= 24) break;
          }
        }
      }

      // Pré-aquece a próxima página em segundo plano para o próximo scroll ser instantâneo (< 5ms)
      setTimeout(() => {
        buildNewsScrollBatch(safePage + 1).catch(() => {});
      }, 120);

      sendCuratorJson({
        success: true,
        countryCode,
        countryName: COUNTRY_NAMES[countryCode] || countryCode,
        countryFlag: COUNTRY_FLAGS[countryCode] || '🌍',
        clientIp,
        reason: 'Mais notícias dos principais canais de jornalismo e temas em alta',
        items: filterAndRankVideosForDevice(fresh, profile).slice(0, 24)
      });
      return true;
    }

    // Se for na aba Curtidos, aproveita a rotação rica de recomendações baseadas nas curtidas
    if (isLikedTab) {
      const likedRel = await fetchDeviceLikedRecommendations(profile, countryCode, clientIp, ctx, 24, page, false);
      const excludeLow = new Set(excludeTitles.map((x) => String(x || '').toLowerCase()));
      const fresh = (likedRel || []).filter((v) => v && v.id && !excludeLow.has(String(v.id).toLowerCase()));
      sendCuratorJson({
        success: true,
        countryCode,
        countryName: COUNTRY_NAMES[countryCode] || countryCode,
        countryFlag: COUNTRY_FLAGS[countryCode] || '🌍',
        clientIp,
        reason: 'Mais recomendações personalizadas com base nas suas curtidas',
        items: filterAndRankVideosForDevice(fresh, profile).slice(0, 24)
      });
      return true;
    }

    // Scroll infinito para qualquer categoria/tema (financeiro, criptomoedas, esportes, etc.) com cache + pré-aquecimento
    const isThemeScroll = !isLikedTab && !currentVideoId && !currentTitle && currentQuery;
    if (isThemeScroll) {
      const excludeLow = new Set(excludeTitles.map((x) => String(x || '').toLowerCase()));
      const safePage = Math.max(1, page);
      const hl = ctx.getHlForCountry(countryCode);
      const normThemeKey = String(currentQuery || '').trim().toLowerCase();

      const buildThemeScrollBatch = async (targetPage) => {
        const cacheKey = `theme:${countryCode}:${normThemeKey}:${reqTimeFilter}:${targetPage}`;
        const hit = scrollBatchCache.get(cacheKey);
        if (hit && (Date.now() - hit.ts) < SCROLL_BATCH_TTL_MS && hit.items.length >= 8) {
          return { items: hit.items, isCustomThemeScroll: Boolean(hit.isCustom) };
        }
        if (scrollBatchInFlight.has(cacheKey)) {
          return scrollBatchInFlight.get(cacheKey);
        }
        const job = (async () => {
          const rotated = (typeof ctx.rotateThemeSearchQueries === 'function')
            ? ctx.rotateThemeSearchQueries(currentQuery, targetPage, countryCode)
            : { queries: [currentQuery], searchMode: '' };
          const searchTerms = (rotated.queries || []).filter(Boolean).slice(0, 2);
          const isCustomThemeScroll = Boolean(rotated.isCustomQuery || (typeof ctx.isGenericHomeCategory === 'function' && !ctx.isGenericHomeCategory(currentQuery)));
          const effectiveTimeFilter = isCustomThemeScroll
            ? (reqTimeFilter === 'none' ? '' : (reqTimeFilter === 'hour' ? '' : reqTimeFilter))
            : (reqTimeFilter === 'hour' ? 'day' : reqTimeFilter);
          const sortScrollRecent = Boolean(effectiveTimeFilter && effectiveTimeFilter !== 'none');

          const seenIds = new Set();
          let batch = [];
          const pushBatch = (list) => {
            for (const v of list || []) {
              if (v && v.id && !seenIds.has(String(v.id).toLowerCase())) {
                seenIds.add(String(v.id).toLowerCase());
                batch.push(v);
                if (batch.length >= 42) return;
              }
            }
          };

          // 1. Caminho primário ultrarrápido (~450-650ms): continuação nativa do YouTube InnerTube para o tema pesquisado!
          if (typeof ctx.searchYoutubeContinuationPage === 'function' && targetPage >= 2) {
            const contSeedQuery = isCustomThemeScroll ? currentQuery : ((rotated.queries && rotated.queries[0]) || currentQuery);
            const contRes = await raceScrollTimeout(
              ctx.searchYoutubeContinuationPage(contSeedQuery, targetPage, {
                hl,
                sortByRecent: sortScrollRecent,
                timeFilter: effectiveTimeFilter,
                searchMode: rotated.searchMode,
                country: countryCode,
                timeoutMs: 2400
              }).catch(() => ({ videos: [] })),
              2500,
              { videos: [] }
            );
            if (contRes && Array.isArray(contRes.videos) && contRes.videos.length > 0) {
              pushBatch(contRes.videos);
            }
          }

          // 2. Fallback / complemento fiel ao tema pesquisado se a continuação nativa trouxe poucos vídeos
          if (batch.length < 10) {
            const results = await Promise.all(searchTerms.map((term) =>
              raceScrollTimeout(ctx.searchYoutubeVideos(term, hl, sortScrollRecent, effectiveTimeFilter, false, rotated.searchMode, countryCode, clientIp).catch(() => []), 2200, [])
            ));
            for (const list of results) pushBatch(list);
          }
          if (batch.length < 8) {
            const extraList = await raceScrollTimeout(ctx.searchYoutubeVideos(currentQuery, hl, false, '', false, rotated.searchMode, countryCode, clientIp).catch(() => []), 1800, []);
            pushBatch(extraList);
          }
          if (isCustomThemeScroll && typeof ctx.keepThemeVideos === 'function') {
            const strictMatched = ctx.keepThemeVideos(batch, currentQuery, { strict: true });
            if (strictMatched.length > 0) batch = strictMatched;
          }
          if (batch.length > 0) {
            if (scrollBatchCache.size > 120) {
              const oldest = scrollBatchCache.keys().next().value;
              if (oldest) scrollBatchCache.delete(oldest);
            }
            scrollBatchCache.set(cacheKey, { ts: Date.now(), items: batch, isCustom: isCustomThemeScroll });
          }
          return { items: batch, isCustomThemeScroll };
        })();
        scrollBatchInFlight.set(cacheKey, job);
        job.finally(() => { if (scrollBatchInFlight.get(cacheKey) === job) scrollBatchInFlight.delete(cacheKey); });
        return job;
      };

      const batchRes = await buildThemeScrollBatch(safePage);
      const isCustomThemeScroll = Boolean(batchRes && batchRes.isCustomThemeScroll);
      let fresh = ((batchRes && batchRes.items) || []).filter((v) => v && v.id && !excludeLow.has(String(v.id).toLowerCase()));

      let nextPrewarmPage = safePage + 1;
      if (fresh.length < 8) {
        const nextRes = await raceScrollTimeout(buildThemeScrollBatch(safePage + 1), 2200, { items: [] });
        nextPrewarmPage = safePage + 2;
        const seenNow = new Set([...excludeLow, ...fresh.map((v) => String(v.id).toLowerCase())]);
        for (const v of (nextRes && nextRes.items) || []) {
          if (v && v.id && !seenNow.has(String(v.id).toLowerCase())) {
            seenNow.add(String(v.id).toLowerCase());
            fresh.push(v);
            if (fresh.length >= 24) break;
          }
        }
      }

      // Resgate garantido: se ainda houver menos de 8 inéditos (ex.: usuário passou de 100+ vídeos ou cache repetido),
      // rotaciona sub-cadeias temáticas do próprio assunto pesquisado (incluindo paginação nativa da variação!) para NUNCA secar!
      if (fresh.length < 8) {
        const seenNow = new Set([...excludeLow, ...fresh.map((v) => String(v.id).toLowerCase())]);
        const depthStep = safePage + Math.floor(excludeLow.size / 14);
        const isPtRescue = countryCode === 'BR' || countryCode === 'PT';
        const subSuffixes = isPtRescue
          ? ['aula', 'completo', 'na pratica', 'tutorial', 'dicas', 'explicacao', 'avancado', 'exercicios', 'analise', 'melhores', 'novidades', '2026', 'documentario', 'entrevista', 'curiosidades', 'guia', 'resumo', 'review']
          : ['tutorial', 'full', 'guide', 'tips', 'explained', 'advanced', 'examples', 'analysis', 'best', 'latest', '2026', 'documentary', 'interview', 'review', 'highlights', 'overview'];
        const s1 = subSuffixes[depthStep % subSuffixes.length];
        const s2 = subSuffixes[(depthStep + 5) % subSuffixes.length];
        const baseWords = String(currentQuery || '').trim().split(/\s+/).filter((w) => w.length >= 2);
        const coreTheme = baseWords.slice(0, 4).join(' ') || currentQuery;
        const rescueTerms = [
          `${coreTheme} ${s1}`,
          `${coreTheme} ${s2}`
        ].filter((q, idx, arr) => q && arr.indexOf(q) === idx);

        const rescueSubPage = Math.max(2, Math.floor(depthStep / subSuffixes.length) + 2);
        const rescueJobs = rescueTerms.map((term) =>
          raceScrollTimeout((async () => {
            let list = await ctx.searchYoutubeVideos(term, hl, false, '', false, '', countryCode, clientIp).catch(() => []);
            const hasFresh = (list || []).some((v) => v && v.id && !seenNow.has(String(v.id).toLowerCase()));
            if (!hasFresh && typeof ctx.searchYoutubeContinuationPage === 'function') {
              const cont = await ctx.searchYoutubeContinuationPage(term, rescueSubPage, {
                hl, sortByRecent: false, timeFilter: '', searchMode: '', country: countryCode, timeoutMs: 2200
              }).catch(() => ({ videos: [] }));
              if (cont && Array.isArray(cont.videos) && cont.videos.length > 0) list = cont.videos;
            }
            return list || [];
          })(), 2600, [])
        );
        const rescueLists = await Promise.all(rescueJobs);
        for (const rawList of rescueLists) {
          const filteredList = (isCustomThemeScroll && typeof ctx.keepThemeVideos === 'function')
            ? ctx.keepThemeVideos(rawList || [], currentQuery, { strict: true })
            : (rawList || []);
          for (const v of filteredList) {
            if (!v || !v.id) continue;
            const idLow = String(v.id).toLowerCase();
            if (seenNow.has(idLow)) continue;
            seenNow.add(idLow);
            fresh.push(v);
            if (fresh.length >= 24) break;
          }
          if (fresh.length >= 24) break;
        }
      }

      // Pré-aquece a próxima página em segundo plano para scroll instantâneo
      const prewarmTimer = setTimeout(() => {
        buildThemeScrollBatch(nextPrewarmPage).catch(() => {});
      }, 120);
      if (prewarmTimer && prewarmTimer.unref) prewarmTimer.unref();

      sendCuratorJson({
        success: true,
        countryCode,
        countryName: COUNTRY_NAMES[countryCode] || countryCode,
        countryFlag: COUNTRY_FLAGS[countryCode] || '🌍',
        clientIp,
        reason: `Mais vídeos sobre "${currentQuery}"`,
        items: filterAndRankVideosForDevice(fresh, profile, { preserveRelevanceOrder: isCustomThemeScroll }).slice(0, 24)
      });
      return true;
    }

    const hasActiveVideo = Boolean(seedVideoId || (seedTitle && seedTitle.trim().length > 0));
    const isCustomTheme = Boolean(currentQuery && (typeof ctx.isGenericHomeCategory === 'function' ? !ctx.isGenericHomeCategory(currentQuery) : !/^(noticias|em alta|alta|tudo|curtidos)$/i.test(currentQuery.trim())));

    // Só mistura segunda semente das curtidas quando o usuário está na aba Curtidos (NUNCA ao assistir um vídeo específico!)
    const secondSeedPromise = (isLikedTab && !hasActiveVideo && effectiveLikes.length > 1)
      ? (() => {
          const pick2 = effectiveLikes[page % effectiveLikes.length];
          if (!pick2 || pick2.id === seedVideoId) return Promise.resolve(null);
          return ctx.getAiCuratorSuggestions({
            type,
            currentQuery: '',
            currentTitle: pick2.title || '',
            currentChannel: pick2.channel || '',
            currentVideoId: pick2.id || '',
            excludeTitles,
            page,
            stayOnTheme: true,
            useAi: false,
            useTor: false,
            country: countryCode,
            clientIp,
            timeFilter: reqTimeFilter
          }).catch(() => null);
        })()
      : Promise.resolve(null);

    const [result, secondResult] = await Promise.all([
      ctx.getAiCuratorSuggestions({
        type,
        currentQuery: isLikedTab ? '' : currentQuery,
        currentTitle: seedTitle,
        currentChannel: seedChannel,
        currentVideoId: seedVideoId,
        excludeTitles,
        page,
        stayOnTheme: true,
        useAi,
        useTor: false,
        country: countryCode,
        clientIp,
        timeFilter: hasActiveVideo ? 'none' : reqTimeFilter
      }),
      secondSeedPromise
    ]);

    let combinedItems = (result && Array.isArray(result.items)) ? result.items.slice() : [];
    if (secondResult && Array.isArray(secondResult.items)) {
      const seenSet = new Set(combinedItems.map((v) => v && v.id).filter(Boolean));
      for (const item of secondResult.items) {
        if (item && item.id && !seenSet.has(item.id)) {
          seenSet.add(item.id);
          combinedItems.push(item);
        }
      }
    }

    // Só complementa com recomendações de curtidas se estiver na aba Curtidos (nunca mistura curtidas de outro assunto num vídeo clicado!)
    if (isLikedTab && !hasActiveVideo && combinedItems.length < 16 && effectiveLikes.length > 0) {
      const cacheSig = `${countryCode}_p1_${effectiveLikes.slice(0, 5).map((x) => x && x.id).join(',')}`;
      const devCached = likedRecsCache.get(cacheSig);
      if (devCached && Array.isArray(devCached.items)) {
        const excludeIdsSet = new Set([...excludeTitles.map((x) => String(x).toLowerCase()), ...combinedItems.map((v) => String(v && v.id).toLowerCase())]);
        for (const item of devCached.items) {
          if (item && item.id && !excludeIdsSet.has(String(item.id).toLowerCase())) {
            excludeIdsSet.add(String(item.id).toLowerCase());
            combinedItems.push(item);
            if (combinedItems.length >= 24) break;
          }
        }
      }
    }

    // Se vierem menos de 10 vídeos ao reproduzir vídeo, complementa com busca limpa pelo assunto do vídeo/tema (sem "2026" forçado)
    if (combinedItems.length < 10) {
      const excludeLow = new Set([...excludeTitles.map((x) => String(x || '').toLowerCase()), ...combinedItems.map((v) => String(v && v.id).toLowerCase())]);
      const hl = ctx.getHlForCountry(countryCode);
      const backupKeywords = seedTitle ? (typeof ctx.extractRelatedKeywords === 'function' ? ctx.extractRelatedKeywords(seedTitle, '') : seedTitle) : '';
      const backupQuery = (isCustomTheme ? currentQuery : (backupKeywords || seedChannel || currentQuery || 'noticias')).trim();
      const extraList = await ctx.searchYoutubeVideos(backupQuery, hl, false, '', false, '', countryCode, clientIp).catch(() => []);
      const onTopicExtra = (hasActiveVideo && typeof ctx.filterRelatedVideosOnTopic === 'function')
        ? ctx.filterRelatedVideosOnTopic(extraList || [], { title: seedTitle, channel: seedChannel, query: isCustomTheme ? currentQuery : '' })
        : (extraList || []);
      const extraCandidates = hasActiveVideo
        ? (onTopicExtra.length > 0 ? onTopicExtra : (combinedItems.length === 0 ? (extraList || []).slice(0, 6) : []))
        : (extraList || []);
      for (const v of extraCandidates) {
        if (v && v.id && !excludeLow.has(String(v.id).toLowerCase())) {
          excludeLow.add(String(v.id).toLowerCase());
          combinedItems.push(v);
          if (combinedItems.length >= 24) break;
        }
      }
    }

    if (combinedItems.length === 0 && !hasActiveVideo && !isCustomTheme && typeof ctx.fetchTrendingVideos === 'function') {
      const trend = await ctx.fetchTrendingVideos({ country: countryCode, clientIp }).catch(() => []);
      combinedItems = (trend || []).slice(0, 24);
    }

    if (combinedItems.length > 0) {
      combinedItems = filterAndRankVideosForDevice(combinedItems, profile, {
        preserveRelevanceOrder: hasActiveVideo || isCustomTheme
      }).slice(0, 24);
    }
    if (result) {
      result.items = combinedItems;
      result.countryCode = countryCode;
      result.countryName = COUNTRY_NAMES[countryCode] || countryCode;
      result.countryFlag = COUNTRY_FLAGS[countryCode] || '🌍';
      result.clientIp = clientIp;
    }

    // Pré-aquece a próxima página (page + 1) mantendo o MESMO vídeo/tema (nunca troca por curtida aleatória)
    const prewarmTimer = setTimeout(() => {
      const nextPick = (isLikedTab && !hasActiveVideo && effectiveLikes.length > 0) ? effectiveLikes[page % effectiveLikes.length] : null;
      ctx.getAiCuratorSuggestions({
        type,
        currentQuery: isLikedTab ? '' : currentQuery,
        currentTitle: (nextPick && nextPick.title) || seedTitle,
        currentChannel: (nextPick && nextPick.channel) || seedChannel,
        currentVideoId: (nextPick && nextPick.id) || seedVideoId,
        excludeTitles: [...excludeTitles, ...combinedItems.map((v) => v && v.id).filter(Boolean)],
        page: page + 1,
        stayOnTheme: true,
        useAi: false,
        useTor: false,
        country: countryCode,
        clientIp,
        timeFilter: hasActiveVideo ? 'none' : reqTimeFilter
      }).catch(() => {});
    }, 80);
    if (prewarmTimer && typeof prewarmTimer.unref === 'function') prewarmTimer.unref();

    sendCuratorJson(result);
    return true;
  }

  // -----------------------------------------------------------------------
  // 2. DETECÇÃO DE PAÍS DO CLIENTE (/api/country-detect)
  // -----------------------------------------------------------------------
  if (pathname === '/api/country-detect') {
    try {
      const clientId = req.headers['x-client-id'] || reqUrl.searchParams.get('clientId') || 'client_default';
      const clientSession = ctx.getOrCreateClientSession(clientId);
      const useTor = ctx.isTorRoutingEnabled(clientSession);
      const clientIpParam = reqUrl.searchParams.get('deviceIp') || req.headers['x-device-ip'] || req.headers['x-client-ip'] || '';
      const clientIp = ctx.extractRequestDeviceIp(req, clientIpParam);
      const country = await ctx.getClientCountryCode(req, clientIp, false);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        success: true,
        country,
        torActive: useTor,
        name: COUNTRY_NAMES[country] || country,
        flag: COUNTRY_FLAGS[country] || '🌍'
      }));
    } catch (err) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: false, country: 'BR', name: 'Brasil', flag: '🇧🇷', torActive: false }));
    }
    return true;
  }

  // -----------------------------------------------------------------------
  // 2.1 AUTOCOMPLETE & SUGESTÕES DE BUSCA DO YOUTUBE (/api/youtube-suggest)
  // -----------------------------------------------------------------------
  if (pathname === '/api/youtube-suggest' || pathname === '/api/suggest') {
    const rawQ = String(reqUrl.searchParams.get('q') || '').trim();
    const rankMod = pplRuntime ? pplRuntime.loadNativeModule('search_rank') : null;
    let q = rawQ;
    if (q && rankMod && typeof rankMod.sanitize_search_query === 'function') {
      try { q = String(rankMod.sanitize_search_query(q) || '').trim(); } catch (e) {}
    }
    if (!q || q.length < 2) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=300' });
      res.end(JSON.stringify({ success: true, q: '', suggestions: [] }));
      return true;
    }
    const country = (reqUrl.searchParams.get('country') || 'BR').toUpperCase();
    const hl = country === 'BR' ? 'pt-BR' : (country === 'PT' ? 'pt-PT' : 'en');

    if (!global.__plYtSuggestCache) {
      global.__plYtSuggestCache = new Map();
    }
    const cacheKey = `${country}:${q.toLowerCase()}`;
    const cached = global.__plYtSuggestCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < 5 * 60 * 1000) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=300' });
      res.end(JSON.stringify({ success: true, q, suggestions: cached.suggestions }));
      return true;
    }

    try {
      const suggestUrl = `https://suggestqueries.google.com/complete/search?client=firefox&hl=${encodeURIComponent(hl)}&gl=${encodeURIComponent(country)}&ds=yt&q=${encodeURIComponent(q)}`;
      const suggestRes = await fetch(suggestUrl, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
        signal: AbortSignal.timeout(2500)
      }).catch(() => null);

      let suggestions = [];
      if (suggestRes && suggestRes.ok) {
        const rawJson = await suggestRes.json().catch(() => null);
        if (Array.isArray(rawJson) && Array.isArray(rawJson[1])) {
          suggestions = rawJson[1].slice(0, 8);
        }
      }

      // Se vier vazio, tenta complementar com tópicos do Google Trends com match parcial
      if (suggestions.length === 0 && typeof ctx.getCachedGoogleTrends === 'function') {
        const trends = ctx.getCachedGoogleTrends(country) || [];
        const qLow = q.toLowerCase();
        for (const t of trends) {
          if (t && t.title && t.title.toLowerCase().includes(qLow)) {
            suggestions.push(t.title);
            if (suggestions.length >= 6) break;
          }
        }
      }

      if (suggestions.length > 0 && rankMod && typeof rankMod.score_search_phrase === 'function') {
        suggestions = suggestions
          .map((s) => ({ s, score: Number(rankMod.score_search_phrase(String(s), q)) || 0 }))
          .filter((x) => x.score > -50)
          .sort((a, b) => b.score - a.score)
          .map((x) => x.s);
      }

      if (global.__plYtSuggestCache.size > 200) {
        const firstKey = global.__plYtSuggestCache.keys().next().value;
        if (firstKey) global.__plYtSuggestCache.delete(firstKey);
      }
      global.__plYtSuggestCache.set(cacheKey, { ts: Date.now(), suggestions });

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=300' });
      res.end(JSON.stringify({ success: true, q, suggestions }));
    } catch (e) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: true, q, suggestions: [] }));
    }
    return true;
  }

  // -----------------------------------------------------------------------
  // 3. VÍDEOS EM ALTA & RECENTES (/api/youtube-trending, /api/youtube-recent)
  // -----------------------------------------------------------------------
  if (pathname === '/api/youtube-trending' || pathname === '/api/youtube-recent') {
    const { profile } = getDeviceProfile(req, reqUrl, body, ctx);
    const clientId = req.headers['x-client-id'] || reqUrl.searchParams.get('clientId') || 'client_default';
    const clientSession = ctx.getOrCreateClientSession(clientId);
    // Buscas e recomendações do YouTube saem direto (sem Tor) na velocidade máxima da internet
    const useTor = false;
    const qParam = reqUrl.searchParams.get('q') || '';
    const clientCountryParam = reqUrl.searchParams.get('country') || '';
    const clientIpParam = reqUrl.searchParams.get('deviceIp') || req.headers['x-device-ip'] || req.headers['x-client-ip'] || '';
    const clientIp = ctx.extractRequestDeviceIp(req, clientIpParam);

    const reqStartTs = Date.now();
    const isManualCountry = reqUrl.searchParams.get('manual') === '1';

    let countryCode;
    if (isManualCountry && clientCountryParam && /^[A-Z]{2}$/i.test(clientCountryParam) && clientCountryParam.toUpperCase() !== 'AUTO') {
      countryCode = clientCountryParam.toUpperCase();
    } else {
      // O país é determinado pelo IP da conexão atual, com teto rígido para nunca travar o feed
      countryCode = await Promise.race([
        ctx.getClientCountryCode(req, clientIp, false).catch(() => 'BR'),
        new Promise((resolve) => setTimeout(() => resolve('BR'), 450))
      ]);
    }

    const hl = ctx.getHlForCountry(countryCode);
    const effectiveClientIp = useTor ? '' : clientIp;

    // Se a categoria selecionada for "curtidos" / "para voce", traz o feed focado exclusivamente nas curtidas do dispositivo
    if (/^(curtidos|para\s*voce|para\s*você)$/i.test(qParam.trim())) {
      if (!profile || !Array.isArray(profile.likes) || profile.likes.length === 0) {
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate'
        });
        res.end(JSON.stringify({
          success: true,
          countryCode,
          countryName: COUNTRY_NAMES[countryCode] || countryCode,
          countryFlag: COUNTRY_FLAGS[countryCode] || '🌍',
          clientIp: effectiveClientIp,
          query: 'curtidos',
          likedCount: 0,
          videos: []
        }));
        return true;
      }
      let likedRel = await fetchDeviceLikedRecommendations(profile, countryCode, effectiveClientIp, ctx, 24, parseInt(reqUrl.searchParams.get('page') || '1', 10), reqUrl.searchParams.get('refresh') === '1');
      const seenL = new Set(likedRel.map((v) => v && v.id));
      for (const lk of (profile.likes || [])) {
        if (lk && lk.id && !seenL.has(lk.id)) {
          seenL.add(lk.id);
          likedRel.push({ ...lk, liked: true, relatedToLiked: true });
        }
      }
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate'
      });
      res.end(JSON.stringify({
        success: true,
        countryCode,
        countryName: COUNTRY_NAMES[countryCode] || countryCode,
        countryFlag: COUNTRY_FLAGS[countryCode] || '🌍',
        clientIp: effectiveClientIp,
        query: 'curtidos',
        likedCount: (profile.likes || []).length,
        videos: likedRel.slice(0, 30)
      }));
      return true;
    }

    const forceCustom = reqUrl.searchParams.get('custom') === '1' || (qParam && qParam.trim().split(/\s+/).length > 2);
    // Dispara em paralelo recomendações baseadas nas curtidas deste dispositivo apenas no feed geral (não em busca personalizada)
    const shouldIncludeLiked = !forceCustom && profile && Array.isArray(profile.likes) && profile.likes.length > 0 && reqUrl.searchParams.get('includeLiked') !== '0';
    const likedRecommendationsPromise = shouldIncludeLiked
      ? Promise.race([
          fetchDeviceLikedRecommendations(profile, countryCode, effectiveClientIp, ctx, 8).catch(() => []),
          new Promise((resolve) => setTimeout(() => resolve([]), 450))
        ])
      : Promise.resolve([]);
    const pageParam = parseInt(reqUrl.searchParams.get('page') || '1', 10);
    const isForceRefresh = reqUrl.searchParams.get('refresh') === '1';
    if (!global.__plFeedRefreshCounter) global.__plFeedRefreshCounter = new Map();
    if (!global.__plLastServedFeedIds) global.__plLastServedFeedIds = new Map();

    const rawExclude = String(reqUrl.searchParams.get('exclude') || '');
    const excludeSet = new Set(
      rawExclude.split(',').map((s) => s.trim()).filter((s) => s.length >= 6 && s.length <= 20).slice(0, 350)
    );
    const serverSeqKey = `${clientId}:${countryCode}:${(qParam || 'noticias').trim().toLowerCase()}`;
    const prevSeq = global.__plFeedRefreshCounter.get(serverSeqKey) || 0;
    const reqRseq = parseInt(reqUrl.searchParams.get('rseq') || '0', 10) || 0;
    const refreshSeq = isForceRefresh ? (reqRseq > 0 ? reqRseq : (prevSeq + 1)) : prevSeq;
    if (isForceRefresh) {
      global.__plFeedRefreshCounter.set(serverSeqKey, refreshSeq);
      const lastIds = global.__plLastServedFeedIds.get(serverSeqKey);
      if (Array.isArray(lastIds)) lastIds.forEach((id) => excludeSet.add(id));
    }

    let effectivePage = (pageParam > 1)
      ? pageParam
      : (isForceRefresh ? ((refreshSeq % 6) + 2) : 1);
    try {
      const mgPpl = require('../../papaleguas-lang/runtime').loadNativeModule('media_guard');
      if (mgPpl && typeof mgPpl.compute_feed_rotation_page === 'function') {
        effectivePage = Number(mgPpl.compute_feed_rotation_page(Math.max(1, pageParam || 1), Boolean(isForceRefresh), Math.max(0, refreshSeq || 0)));
      }
    } catch (e) {}

    let { query: dynamicQuery, sortByRecent, isCustomQuery, searchMode } = ctx.getDynamicRecentYoutubeQuery(qParam || 'noticias', forceCustom, countryCode);
    if (effectivePage > 1 && typeof ctx.rotateThemeSearchQueries === 'function') {
      const rotated = ctx.rotateThemeSearchQueries(qParam || 'noticias', effectivePage, countryCode);
      if (rotated && rotated.queries && rotated.queries.length > 0) {
        const pickIdx = isForceRefresh ? (refreshSeq % rotated.queries.length) : 0;
        dynamicQuery = rotated.queries[pickIdx] || rotated.queries[0];
      }
      if (rotated && rotated.searchMode) searchMode = rotated.searchMode;
      sortByRecent = true;
    }
    // Por padrão, buscas personalizadas usam relevância ('none'); categorias de notícias/home usam 'day' (24h)
    let timeFilter = reqUrl.searchParams.get('time') || (isCustomQuery || forceCustom ? 'none' : 'day');
    if (timeFilter !== 'none') {
      sortByRecent = !(isCustomQuery || forceCustom);
    } else {
      sortByRecent = false;
    }

    if (!global.__plRecentFeedFastCache) {
      global.__plRecentFeedFastCache = new Map();
    }
    const recentFeedFastCache = global.__plRecentFeedFastCache;
    const fastCacheKey = `${countryCode}:${(qParam || 'noticias').trim().toLowerCase()}:${timeFilter}:${pageParam}${forceCustom ? ':custom' : ''}`;
    // Guarda o feed anterior: se a atualização forçada demorar demais, ele é devolvido na hora
    // (e o feed novo continua sendo buscado em segundo plano, populando o cache para o próximo toque).
    const staleFeedBeforeRefresh = isForceRefresh ? recentFeedFastCache.get(fastCacheKey) : null;
    if (isForceRefresh) {
      recentFeedFastCache.delete(fastCacheKey);
      // Limpar TODOS os caches do YouTube é caro (deixa as próximas buscas de todos os usuários lentas):
      // limita a no máximo uma limpeza global a cada 60s.
      const nowTs = Date.now();
      if (typeof ctx.clearYoutubeCaches === 'function' && nowTs - (global.__plLastYtCacheClear || 0) > 60000) {
        global.__plLastYtCacheClear = nowTs;
        try { ctx.clearYoutubeCaches(); } catch (e) { swallowed(e, 'curator:handle@1684'); }
      }
    }

    const countryRelevanceFilter = (typeof ctx.filterVideosByCountryRelevance === 'function')
      ? ctx.filterVideosByCountryRelevance
      : (vList, cCode) => {
          if (!Array.isArray(vList) || vList.length === 0) return [];
          const c = String(cCode || 'BR').toUpperCase();
          if (c === 'BR' || c === 'PT') {
            const foreignSpanishRegex = /(?:[¿¡]|\ben España\b|\ben espana\b|\bmerece la pena\b|\bcuánto cuesta\b|\bcuanto cuesta\b|\blo que hace\b|\blo que falla\b|\bte contamos qué es\b|\bsuscríbete\b|\ben directo\b|\bde la jornada\b|\bel resumen\b|\blos goles de\b|\ben vivo noticias\b|\bprobamos\b|\bpara qué sirve\b)/i;
            const localVideos = [];
            const foreignVideos = [];
            for (const v of vList) {
              if (!v) continue;
              const text = `${v.title || ''} ${v.description || ''} ${v.channel || ''}`;
              if (foreignSpanishRegex.test(text)) {
                foreignVideos.push(v);
              } else {
                localVideos.push(v);
              }
            }
            return localVideos.length >= 4 ? localVideos : [...localVideos, ...foreignVideos];
          }
          return vList;
        };

    const checkOldVideo = typeof ctx.isOldYoutubeVideo === 'function'
      ? ctx.isOldYoutubeVideo
      : (v) => /\b\d+\s*(?:y|yr|yrs|year|years|ano|anos|a[ñn]o|a[ñn]os|mo|mos|month|months|m[eê]s|meses|mois|monat|monate|monaten|mese|mesi)\b/i.test(String(v && v.publishedAt || ''));

    const searchFreshTrendVideos = async (trendItem, mode = 'news') => {
      const effectiveMode = mode === 'trending' ? 'news' : mode;
      // Cada tópico do Google Trends tem tempo limite curto para nunca travar o feed inteiro
      const withDeadline = (p, ms) => new Promise((resolve) => {
        let settled = false;
        const done = (val) => { if (!settled) { settled = true; clearTimeout(t); resolve(val); } };
        const t = setTimeout(() => done([]), ms);
        Promise.resolve(p).then((val) => done(val), () => done([]));
      });
      let resList = await withDeadline(ctx.searchYoutubeVideos(trendItem.title, hl, true, 'hour', useTor, effectiveMode, countryCode, effectiveClientIp).catch(() => []), 2600);
      resList = (resList || []).filter((v) => !checkOldVideo(v, 7));
      if (resList.length === 0) {
        const retry = await withDeadline(ctx.searchYoutubeVideos(trendItem.title, hl, true, 'week', useTor, effectiveMode, countryCode, effectiveClientIp).catch(() => []), 1600);
        resList = (retry || []).filter((v) => !checkOldVideo(v, 14));
      }
      return resList.slice(0, 2).map((v) => ({
        ...v,
        isGoogleTrend: true,
        trendTopic: trendItem.title,
        trendTraffic: trendItem.traffic,
        trendHeadline: trendItem.newsTitle
      }));
    };

    const fetchFreshFeedVideos = async () => {
      const feedStartTs = Date.now();
      const feedBudgetMs = useTor ? 18000 : 5200;
      const hasBudget = (minNeededMs = 600) => (Date.now() - feedStartTs + minNeededMs) < feedBudgetMs;
      let freshVideos = [];
      const feedWait = useTor ? 12000 : 3000;
      const extraWait = useTor ? 6000 : 1800;
      const withTimeLimit = (p, ms, fallbackVal = []) => new Promise((resolve) => {
        let settled = false;
        const done = (val) => { if (!settled) { settled = true; clearTimeout(t); resolve(val); } };
        const t = setTimeout(() => done(fallbackVal), ms);
        Promise.resolve(p).then((val) => done(val), () => done(fallbackVal));
      });
      try {
        const isNewsTheme = !isCustomQuery && typeof ctx.isNewsYoutubeCategory === 'function' && ctx.isNewsYoutubeCategory(qParam || 'noticias') && typeof ctx.fetchMixedNewsVideos === 'function';
        if (isNewsTheme) {
          // Tema Notícias: roda canais de jornalismo (RSS + 2 buscas rápidas) e Google Trends EM PARALELO com prazo rígido (sempre < 3s)
          const newsPromise = withTimeLimit(ctx.fetchMixedNewsVideos({
            timeFilter,
            country: countryCode,
            clientIp: effectiveClientIp,
            page: effectivePage,
            timeoutMs: 2400,
            forceRefresh: isForceRefresh
          }), feedWait, []);

          const trendsPipelinePromise = withTimeLimit((async () => {
            if (typeof ctx.fetchGoogleTrends !== 'function') return [];
            const cachedT = typeof ctx.getCachedGoogleTrends === 'function' ? ctx.getCachedGoogleTrends(countryCode) : [];
            let googleTrendsList = (Array.isArray(cachedT) && cachedT.length > 0 && !isForceRefresh)
              ? cachedT
              : await withTimeLimit(ctx.fetchGoogleTrends(countryCode, isForceRefresh), 1200, cachedT || []);
            if (!Array.isArray(googleTrendsList) || googleTrendsList.length === 0) return [];
            const rotStart = isForceRefresh && googleTrendsList.length > 2 ? ((refreshSeq * 2) % googleTrendsList.length) : 0;
            const rotatedTrends = [...googleTrendsList.slice(rotStart), ...googleTrendsList.slice(0, rotStart)];
            const topQueries = rotatedTrends.slice(0, 2);
            const trendResults = await withTimeLimit(
              Promise.all(topQueries.map((t) => searchFreshTrendVideos(t, 'news'))),
              2200,
              []
            );
            return Array.isArray(trendResults) ? trendResults.flat() : [];
          })(), 2600, []);

          const [newsVideos, trendVideos] = await Promise.all([
            newsPromise,
            trendsPipelinePromise
          ]);

          // Intercala os vídeos em alta do Google Trends harmonicamente junto com as notícias
          const seen = new Set();
          const combined = [];
          let baseNews = Array.isArray(newsVideos) ? newsVideos.slice() : [];
          if (baseNews.length < 6) {
            const isBr = countryCode === 'BR' || countryCode === 'PT';
            const fallbackQuery = isBr
              ? 'noticias brasil hoje jornalismo g1 record sbt jovem pan cnn'
              : 'breaking news today world latest headlines live stream';
            const extra = await withTimeLimit(
              ctx.searchYoutubeVideos(fallbackQuery, hl, true, 'day', useTor, 'news', countryCode, effectiveClientIp),
              extraWait,
              []
            );
            const seenNewsIds = new Set(baseNews.map(x => x && x.id));
            for (const v of extra || []) {
              if (v && v.id && !seenNewsIds.has(v.id)) {
                seenNewsIds.add(v.id);
                baseNews.push(v);
              }
            }
          }
          let tIdx = 0;
          let nIdx = 0;

          while (nIdx < baseNews.length || tIdx < trendVideos.length) {
            // 2 notícias de canais de jornalismo
            for (let k = 0; k < 2 && nIdx < baseNews.length; k++) {
              const nv = baseNews[nIdx++];
              if (nv && nv.id && !seen.has(nv.id)) {
                seen.add(nv.id);
                combined.push(nv);
              }
            }
            // 1 vídeo em alta do Google Trends
            if (tIdx < trendVideos.length) {
              const tv = trendVideos[tIdx++];
              if (tv && tv.id && !seen.has(tv.id)) {
                seen.add(tv.id);
                combined.push(tv);
              }
            }
          }

          freshVideos = combined.length > 0 ? combined : baseNews;
        } else if (!isCustomQuery && (searchMode === 'trending' || /^(em\s*alta|alta|tudo)$/i.test(String(qParam || '').trim()))) {
          // Busca em paralelo o Trending do YouTube e o pipeline do Google Trends com teto rígido (sempre < 5s)
          const ytTrendingPromise = withTimeLimit(
            ctx.fetchTrendingVideos({ useTor, country: countryCode, clientIp: effectiveClientIp }),
            feedWait,
            []
          );

          const trendsPipelinePromise = withTimeLimit((async () => {
            if (typeof ctx.fetchGoogleTrends !== 'function') return [];
            const googleTrendsList = await withTimeLimit(ctx.fetchGoogleTrends(countryCode, isForceRefresh), 2000, []);
            if (!Array.isArray(googleTrendsList) || googleTrendsList.length === 0) return [];
            const topQueries = googleTrendsList.slice(0, 4);
            const trendResults = await withTimeLimit(
              Promise.all(topQueries.map((t) => searchFreshTrendVideos(t, 'trending'))),
              3000,
              []
            );
            return Array.isArray(trendResults) ? trendResults.flat() : [];
          })(), 4600, []);

          const [trendVideos, ytTrending] = await Promise.all([
            trendsPipelinePromise,
            ytTrendingPromise
          ]);

          const seen = new Set();
          const combined = [];
          for (const v of [...(trendVideos || []), ...(ytTrending || [])]) {
            if (v && v.id && !seen.has(v.id)) {
              seen.add(v.id);
              combined.push(v);
            }
          }

          if (combined.length < 12) {
            const extra = await withTimeLimit(
              ctx.searchYoutubeVideos(dynamicQuery, hl, false, timeFilter, useTor, 'trending', countryCode, effectiveClientIp),
              extraWait,
              []
            );
            for (const v of extra || []) {
              if (v && v.id && !seen.has(v.id)) {
                seen.add(v.id);
                combined.push(v);
              }
            }
          }

          freshVideos = ctx.filterYoutubeModeResults(combined, 'trending');
        } else {
          freshVideos = await withTimeLimit(
            ctx.searchYoutubeVideos(dynamicQuery, hl, sortByRecent, timeFilter, useTor, searchMode, countryCode, effectiveClientIp),
            feedWait,
            []
          );
        }
      } catch (errFeed) {
        freshVideos = [];
      }

      freshVideos = countryRelevanceFilter(freshVideos, countryCode);

      // AUTO-EXPANSÃO / AUTO-PREENCHIMENTO:
      // No máximo 2 saltos rápidos (em vez de 4 loops sequenciais) respeitando o orçamento de tempo do feed
      if ((!freshVideos || freshVideos.length < 6) && hasBudget(800)) {
        const seenIds = new Set((freshVideos || []).map(v => v && v.id));
        const widerFilters = [];
        if (timeFilter === 'hour') widerFilters.push('day', 'none');
        else if (timeFilter === 'day') widerFilters.push('week', 'none');
        else if (timeFilter === 'week') widerFilters.push('none');
        else if (timeFilter === 'month') widerFilters.push('none');

        const isStrictCustomTopic = Boolean(isCustomQuery || forceCustom);
        for (const wider of widerFilters) {
          if (freshVideos.length >= 10 || !hasBudget(700)) break;
          const widerParam = wider === 'none' ? '' : wider;
          const stepWait = Math.max(600, Math.min(extraWait, feedBudgetMs - (Date.now() - feedStartTs)));
          const extra = await Promise.race([
            ctx.searchYoutubeVideos(dynamicQuery, hl, !isStrictCustomTopic && wider !== 'none', widerParam, useTor, searchMode, countryCode, effectiveClientIp).catch(() => []),
            new Promise((resolve) => setTimeout(() => resolve([]), stepWait))
          ]);
          const filteredExtra = countryRelevanceFilter(extra || [], countryCode).filter((v) => isStrictCustomTopic || wider === 'none' || !checkOldVideo(v, 30));
          for (const v of filteredExtra) {
            if (v && v.id && !seenIds.has(v.id)) {
              seenIds.add(v.id);
              freshVideos.push(v);
            }
          }
        }
      }

      // Se ainda tiver menos de 4 vídeos em categoria genérica, tenta com nome do país; em busca personalizada, tenta relevância pura sem filtro de tempo
      if ((!freshVideos || freshVideos.length < 4) && hasBudget(700)) {
        const seenIds = new Set((freshVideos || []).map(v => v && v.id));
        const isStrictCustomTopic = Boolean(isCustomQuery || forceCustom);
        const countryKeyword = countryCode === 'BR' ? 'brasil' : (countryCode === 'PT' ? 'portugal' : (COUNTRY_NAMES[countryCode] || countryCode));
        const fallbackQuery = isStrictCustomTopic ? String(qParam || dynamicQuery).trim() : `${qParam || 'noticias'} ${countryKeyword}`;
        const stepWait = Math.max(600, Math.min(extraWait, feedBudgetMs - (Date.now() - feedStartTs)));
        const fallback = await Promise.race([
          ctx.searchYoutubeVideos(fallbackQuery, hl, !isStrictCustomTopic, isStrictCustomTopic ? '' : 'week', useTor, searchMode, countryCode, effectiveClientIp).catch(() => []),
          new Promise((resolve) => setTimeout(() => resolve([]), stepWait))
        ]);
        const filteredFallback = countryRelevanceFilter(fallback || [], countryCode).filter((v) => isStrictCustomTopic || !checkOldVideo(v, 30));
        for (const f of filteredFallback) {
          if (f && f.id && !seenIds.has(f.id)) {
            seenIds.add(f.id);
            freshVideos.push(f);
          }
        }
      }

      // Garante rigorosamente aderência ao tema pesquisado em buscas personalizadas
      if ((isCustomQuery || forceCustom) && qParam && typeof ctx.keepThemeVideos === 'function') {
        const strictTopicList = ctx.keepThemeVideos(freshVideos || [], qParam, { strict: true });
        if (strictTopicList.length > 0) {
          freshVideos = strictTopicList;
        }
      }

      if (Array.isArray(freshVideos) && freshVideos.length > 0) {
        if (recentFeedFastCache.size > 150) {
          const firstK = recentFeedFastCache.keys().next().value;
          if (firstK) recentFeedFastCache.delete(firstK);
        }
        recentFeedFastCache.set(fastCacheKey, { ts: Date.now(), videos: freshVideos });
      }
      return freshVideos || [];
    };

    if (!global.__plRecentFeedInFlight) {
      global.__plRecentFeedInFlight = new Map();
    }
    const recentFeedInFlight = global.__plRecentFeedInFlight;
    const getOrStartFreshFeed = () => {
      if (!isForceRefresh && recentFeedInFlight.has(fastCacheKey)) {
        return recentFeedInFlight.get(fastCacheKey);
      }
      const p = fetchFreshFeedVideos();
      if (!isForceRefresh) {
        recentFeedInFlight.set(fastCacheKey, p);
        p.finally(() => {
          if (recentFeedInFlight.get(fastCacheKey) === p) recentFeedInFlight.delete(fastCacheKey);
        });
      }
      return p;
    };

    let videos = [];
    const FAST_FEED_FRESH_MS = (timeFilter === 'hour') ? (90 * 1000) : (3 * 60 * 1000);
    const FAST_FEED_MAX_STALE_MS = (timeFilter === 'hour') ? (4 * 60 * 1000) : (8 * 60 * 1000);
    const cachedFeed = !isForceRefresh ? recentFeedFastCache.get(fastCacheKey) : null;
    const cachedAgeMs = cachedFeed ? (Date.now() - (cachedFeed.ts || 0)) : Infinity;
    let cachedOverlapRatio = 0;
    if (cachedFeed && Array.isArray(cachedFeed.videos) && cachedFeed.videos.length > 0 && excludeSet.size > 0) {
      const sample = cachedFeed.videos.slice(0, 12);
      const seenHits = sample.filter((v) => v && v.id && excludeSet.has(String(v.id))).length;
      cachedOverlapRatio = seenHits / Math.max(1, sample.length);
    }
    const canServeFastCache = Boolean(
      cachedFeed
      && Array.isArray(cachedFeed.videos)
      && cachedFeed.videos.length > 0
      && cachedAgeMs < FAST_FEED_MAX_STALE_MS
      && cachedOverlapRatio < 0.65
    );
    if (canServeFastCache) {
      videos = cachedFeed.videos.slice();
      if (cachedAgeMs >= FAST_FEED_FRESH_MS) {
        getOrStartFreshFeed().catch(() => {});
      }
    } else {
      const freshPromise = getOrStartFreshFeed();
      const hasStale = staleFeedBeforeRefresh && Array.isArray(staleFeedBeforeRefresh.videos) && staleFeedBeforeRefresh.videos.length > 0;
      if (hasStale) {
        // Atualização forçada: espera no máximo ~7s; se passar disso, devolve o feed anterior embaralhado
        const raced = await Promise.race([
          freshPromise.catch(() => []),
          new Promise((resolve) => setTimeout(() => resolve(null), 7000))
        ]);
        if (Array.isArray(raced) && raced.length > 0) {
          videos = raced;
        } else {
          videos = staleFeedBeforeRefresh.videos.slice().sort(() => Math.random() - 0.5);
          freshPromise.catch(() => {});
        }
      } else {
        videos = await freshPromise;
      }
    }

    // Filtra conteúdos descurtidos pelo dispositivo; em buscas personalizadas preserva rigorosamente a relevância do tema
    const preserveSearchOrder = Boolean(isCustomQuery || forceCustom);
    videos = filterAndRankVideosForDevice(videos || [], profile, { preserveRelevanceOrder: preserveSearchOrder });

    // Quando há filtro de tempo ativo (Últimas Horas, Hoje, Semana, Mês), ordena pelos mais novos no topo
    // (Em Notícias das últimas horas/hoje, preserva a intercalação 2 notícias + 1 Google Trend já ordenada por novidade)
    const isNewsResultTheme = !isCustomQuery && typeof ctx.isNewsYoutubeCategory === 'function' && ctx.isNewsYoutubeCategory(qParam || 'noticias');
    const isActiveTimeFilter = Boolean(timeFilter && timeFilter !== 'none');
    if (Array.isArray(videos) && videos.length > 1 && !preserveSearchOrder && (!isNewsResultTheme || (timeFilter !== 'hour' && timeFilter !== 'day')) && isActiveTimeFilter && typeof ctx.sortYoutubeVideosByRecency === 'function') {
      videos = ctx.sortYoutubeVideosByRecency(videos);
    }

    // Garante variedade real a cada atualização: prioriza vídeos ainda não exibidos (sem embaralhar busca por tema)
    if (Array.isArray(videos) && videos.length > 0 && !preserveSearchOrder && (isForceRefresh || excludeSet.size > 0)) {
      const shuffleInPlace = (arr) => {
        for (let i = arr.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          const tmp = arr[i];
          arr[i] = arr[j];
          arr[j] = tmp;
        }
        return arr;
      };
      const unseen = [];
      const alreadySeen = [];
      for (const v of videos) {
        if (!v || !v.id) continue;
        if (excludeSet.has(String(v.id))) alreadySeen.push(v);
        else unseen.push(v);
      }
      if (isForceRefresh) {
        if (isActiveTimeFilter && typeof ctx.sortYoutubeVideosByRecency === 'function') {
          videos = [...ctx.sortYoutubeVideosByRecency(unseen), ...shuffleInPlace(alreadySeen)];
        } else {
          shuffleInPlace(unseen);
          shuffleInPlace(alreadySeen);
          videos = [...unseen, ...alreadySeen];
        }
      } else {
        videos = [...unseen, ...alreadySeen];
      }
    }

    if (Array.isArray(videos) && videos.length > 0) {
      if (global.__plLastServedFeedIds.size > 300) {
        const firstK = global.__plLastServedFeedIds.keys().next().value;
        if (firstK) global.__plLastServedFeedIds.delete(firstK);
      }
      const prevList = global.__plLastServedFeedIds.get(serverSeqKey) || [];
      const nextIds = [...videos.slice(0, 20).map((v) => v && v.id).filter(Boolean), ...prevList].slice(0, 60);
      global.__plLastServedFeedIds.set(serverSeqKey, Array.from(new Set(nextIds)));
    }
    const likedRelatedVideos = canServeFastCache
      ? []
      : await likedRecommendationsPromise;

    let countryGoogleTrends = (typeof ctx.getCachedGoogleTrends === 'function') ? ctx.getCachedGoogleTrends(countryCode) : [];
    if ((!Array.isArray(countryGoogleTrends) || countryGoogleTrends.length === 0) && typeof ctx.fetchGoogleTrends === 'function') {
      if (canServeFastCache) {
        // Nunca bloqueia um cache hit esperando Google Trends: aquece em background para a próxima requisição
        ctx.fetchGoogleTrends(countryCode, false).catch(() => {});
      } else if ((Date.now() - reqStartTs) < 2600) {
        countryGoogleTrends = await Promise.race([
          ctx.fetchGoogleTrends(countryCode, false).catch(() => []),
          new Promise((resolve) => setTimeout(() => resolve([]), 550))
        ]);
      } else {
        ctx.fetchGoogleTrends(countryCode, false).catch(() => {});
      }
    }

    const headingQuery = searchMode === 'trending'
      ? (countryCode === 'BR' ? 'em alta' : 'trending')
      : (searchMode === 'live'
        ? (countryCode === 'BR' ? 'ao vivo' : 'live')
        : (searchMode === 'podcast' ? 'podcast' : (qParam || 'noticias')));

    if (typeof ctx.prewarmVideoStreams === 'function' && Array.isArray(videos) && videos.length > 0) {
      const langShort = String(hl || 'pt').split('-')[0].toLowerCase();
      ctx.prewarmVideoStreams(videos, langShort, 2);
    }

    // Pré-aquece a página 2 do scroll infinito em segundo plano logo após entregar a página 1
    if (pageParam <= 1 && Array.isArray(videos) && videos.length > 0) {
      const prewarmQ = String(qParam || 'noticias').trim().toLowerCase();
      const prewarmIsNews = !isCustomQuery && typeof ctx.isNewsYoutubeCategory === 'function' && ctx.isNewsYoutubeCategory(prewarmQ);
      setTimeout(() => {
        try {
          if (!global.__plScrollBatchCache) global.__plScrollBatchCache = new Map();
          const key = prewarmIsNews
            ? `news:${countryCode}:${timeFilter}:2`
            : `theme:${countryCode}:${prewarmQ}:${timeFilter}:2`;
          const cur = global.__plScrollBatchCache.get(key);
          if (cur && (Date.now() - cur.ts) < 110000) return;
          if (prewarmIsNews && typeof ctx.fetchMixedNewsVideos === 'function') {
            ctx.fetchMixedNewsVideos({ timeFilter, country: countryCode, clientIp: effectiveClientIp, page: 2, timeoutMs: 2200 })
              .then((list) => {
                if (Array.isArray(list) && list.length >= 6) {
                  global.__plScrollBatchCache.set(key, { ts: Date.now(), items: list });
                }
              }).catch(() => {});
          } else if (typeof ctx.searchYoutubeContinuationPage === 'function') {
            const effTf = (isCustomQuery || forceCustom) ? (timeFilter === 'none' ? '' : timeFilter) : (timeFilter === 'hour' ? 'day' : timeFilter);
            const contSeed = (isCustomQuery || forceCustom) ? (qParam || dynamicQuery) : (dynamicQuery || qParam || 'noticias');
            ctx.searchYoutubeContinuationPage(contSeed, 2, {
              hl,
              sortByRecent: Boolean(effTf && effTf !== 'none'),
              timeFilter: effTf,
              searchMode,
              country: countryCode,
              timeoutMs: 2400
            }).then((contRes) => {
              const items = (contRes && Array.isArray(contRes.videos)) ? contRes.videos : [];
              if (items.length >= 6) {
                global.__plScrollBatchCache.set(key, { ts: Date.now(), items, isCustom: Boolean(isCustomQuery || forceCustom) });
              }
            }).catch(() => {});
          }
        } catch (e) {}
      }, 150);
    }

    sendJsonCompressed(req, res, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
      'Pragma': 'no-cache',
      'Expires': '0'
    }, {
      success: true,
      countryCode,
      countryName: COUNTRY_NAMES[countryCode] || countryCode,
      countryFlag: COUNTRY_FLAGS[countryCode] || '🌍',
      clientIp: effectiveClientIp,
      query: headingQuery,
      likedCount: (profile && Array.isArray(profile.likes)) ? profile.likes.length : 0,
      likedRelatedVideos: (likedRelatedVideos || []).slice(0, 10),
      googleTrends: (countryGoogleTrends || []).slice(0, 10),
      videos: (videos || []).slice(0, 30)
    });
    return true;
  }

  return false;
}

module.exports = {
  handle,
  COUNTRY_NAMES,
  COUNTRY_FLAGS
};
