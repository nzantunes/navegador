'use strict';

/**
 * Agente Autônomo Anti-Scanner & Robôs Maliciosos — Papaléguas Shield Agent
 *
 * - Inspeciona requisições em tempo real usando o motor nativo C11 `shield_guard.ppl`
 *   (`is_scanner_path` + `classify_threat_level`) combinado com detecção comportamental.
 * - Bloqueia automaticamente IPs de scanners de vulnerabilidades (/.env, /.git, /wp-admin,
 *   /phpmyadmin, Log4Shell, SQLi/XSS), ferramentas de ataque (sqlmap, nikto, nuclei, zgrab,
 *   masscan, shodan, censys) e scrapers agressivos (meta-externalagent, bytespider, etc.).
 * - Detecta dirbusting / rajadas de 404/403 sem sessão válida.
 * - Escala automaticamente para bloqueio de sub-rede IPv6 /48 quando >= 3 IPs diferentes
 *   do mesmo bloco rotacionam ataques/scraping na janela de 10 minutos.
 * - Protege 100% usuários reais, rede local, Cloudflare, motores de busca legítimos e
 *   prévias de link (Googlebot, Bingbot, facebookexternalhit, WhatsApp, Telegram, etc.).
 */

const fs = require('fs');
const path = require('path');
const { decodePathForGuard, cleanIpToken, extractIpv6Prefix64 } = require('./security/request-guard');

const DATA_DIR = path.join(__dirname, '..', 'papaleguas', 'data');
const AGENT_STATE_FILE = path.join(DATA_DIR, 'scanner_agent.json');

let pplRuntime = null;
try { pplRuntime = require('../papaleguas-lang/runtime'); } catch (e) {}

function getShieldGuardPpl() {
  try {
    return pplRuntime ? pplRuntime.loadNativeModule('shield_guard') : null;
  } catch (e) {
    return null;
  }
}

// Bots legítimos que NUNCA devem ser bloqueados automaticamente (SEO + Busca por IA + prévias de links sociais)
const GOOD_BOT_UA_REGEX = /googlebot|google-extended|google-inspectiontool|googleother|adsbot-google|mediapartners-google|storebot-google|oai-searchbot|chatgpt-user|perplexitybot|bingbot|duckduckbot|applebot|facebookexternalhit|whatsapp|telegrambot|twitterbot|discordbot|slackbot|linkedinbot|sitewatch|uptimerobot/i;

// Scrapers pesados de treinamento de IA (bloqueados em fast-path 403 sem inflar blocked_ips.json)
const AI_SCRAPER_UA_REGEX = /gptbot|claudebot|anthropic-ai|amazonbot|ccbot|omgili|diffbot|cohere-ai|youbot|ai2bot|friendlycrawler|imagesiftbot|timpibot|turnitin|webz\.io/i;

// Blocos IPv4 conhecidos da Oracle Cloud (AS31898 — muito usados por scrapers distribuídos com UA falsificado)
const ORACLE_CLOUD_PREFIX_RE = /^(?:129\.146\.|129\.148\.|129\.151\.|129\.153\.|129\.158\.|129\.159\.|129\.213\.|130\.61\.|130\.162\.|132\.145\.|132\.226\.|138\.2\.|140\.238\.|141\.147\.|141\.148\.|144\.22\.|144\.24\.|146\.235\.|147\.154\.|150\.136\.|150\.230\.|152\.67\.|152\.70\.|155\.248\.|158\.101\.|161\.153\.|163\.192\.|168\.138\.|192\.9\.|193\.122\.|193\.123\.|207\.211\.)/;
const SCRAPER_HTML_PAGE_RE = /^\/(?:$|baixatube(?:\/|$)|youtube(?:\/|$)|baixar-video-youtube(?:\/|$)|youtube-sem-propaganda(?:\/|$)|musica(?:\/|$)|filmes(?:\/|$))/i;
const BROWSER_ASSET_OR_API_RE = /(?:\.(?:js|css|png|jpg|jpeg|webp|svg|ico|woff2?|wasm|json)$|^\/(?:sw\.js|manifest\.json|api\/))/i;

// Ferramentas ofensivas, scanners de rede/web e scrapers abusivos de IA/SEO
const MALICIOUS_SCANNER_UA_REGEX = /sqlmap|nikto|nmap|masscan|zgrab|zmap|nuclei|wpscan|gobuster|dirbuster|dirb|ffuf|feroxbuster|wfuzz|burpsuite|acunetix|nessus|openvas|qualys|censys|shodan|netcraft|internetmeasurement|palo alto networks|expanse|l9explore|l9tcpid|leakix|python-scrapy|scrapy\/|ahrefsbot|semrushbot|mj12bot|dotbot|blexbot|petalbot|bytespider|barkrowler|dataforseobot|meta-externalagent|meta-externalfetcher|meta-webindexer|facebookbot|headlesschrome.*bot/i;

// Paths clássicos de scanners de falhas, exploits, shells e backups (inspecionados apenas no pathname, nunca em query strings)
const SCANNER_PATH_TARGET_REGEX = /(?:^|\/)(?:\.env(?:\.|$)|\.git(?:\/|$)|\.svn(?:\/|$)|\.hg(?:\/|$)|\.aws(?:\/|$)|\.ssh(?:\/|$)|\.ds_store|wp-admin|wp-login|wp-content|wp-includes|xmlrpc\.php|phpmyadmin|pma|myadmin|adminer|actuator|vendor\/phpunit|eval-stdin\.php|boaform|cgi-bin|config\.php|configuration\.php|setup\.php|install\.php|shell\.php|cmd\.php|alfa\.php|wso\.php|backup\.(?:zip|sql|tar|gz)|dump\.sql|db\.sql|server-status|server-info|manager\/html|host-manager|solr\/admin|jenkins|autodiscover|owa\/|ecp\/|telescope\/requests|debug\/default\/view|_ignition\/execute-solution|console\/login)/i;

// Payloads de traversal / Log4Shell / SQLi / XSS
const URL_INJECTION_PAYLOAD_REGEX = /(?:\.\.[\/\\]|%2e%2e|%252e|\$\{jndi:|union(?:\+|%20|\s)+select|<script|%3cscript)/i;
const JNDI_PAYLOAD_REGEX = /\$\{jndi:|%24%7bjndi:/i;

// Rotas legítimas que recebem URLs externas ou consultas de busca/IA em query string
const SAFE_QUERY_ROUTES_REGEX = /^\/(?:proxy(?:\/|$)|search(?:\/|$)|baixatube(?:\/|$)|youtube(?:\/|$)|video-watch(?:\/|$)|musica(?:\/|$)|chat(?:\/|$)|api\/(?:search|site-agent|niara\/|preview-img|yt-thumb|cover|external-video-stream|media\/|translate|stream-|audio-))/i;

function decodePathForInspection(rawPath) {
  return decodePathForGuard(rawPath);
}

// Paths estáticos, proxy ou APIs de mídia onde 404/403 de sites terceiros NÃO contam como dirbusting
const BENIGN_MISSING_PATH_REGEX = /^\/(?:favicon\.ico|apple-touch-icon|robots\.txt|sitemap\.xml|manifest\.json|sw\.js|\.well-known\/|proxy(?:\/|$)|api\/(?:preview-img|yt-thumb|cover|external-video-stream|niara\/|site-agent|stream-|audio-))/i;

const OWNER_WHITELIST_FILE = path.join(DATA_DIR, 'owner_whitelist.json');

function loadPermanentOwnerWhitelist() {
  const out = [];
  try {
    const envIps = String(process.env.PAPALEGUAS_OWNER_IPS || '').split(',').map((s) => s.trim()).filter(Boolean);
    out.push(...envIps);
    if (fs.existsSync(OWNER_WHITELIST_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(OWNER_WHITELIST_FILE, 'utf8'));
      if (parsed && Array.isArray(parsed.whitelist)) {
        out.push(...parsed.whitelist.map((x) => String(x || '').trim()).filter(Boolean));
      }
    }
  } catch (e) {}
  return Array.from(new Set(out));
}

const PERMANENT_OWNER_WHITELIST = loadPermanentOwnerWhitelist();

const WINDOW_MS = 60 * 1000;
const SUBNET_WINDOW_MS = 10 * 60 * 1000;
const MAX_TRACKED_IPS = 2000;
const MAX_EVENTS = 80;

class ScannerShieldAgent {
  constructor() {
    this.tracker = null;
    this.requestGuard = null;
    this.patrolTimer = null;
    this.saveTimer = null;
    this.started = false;

    this.config = {
      enabled: true,
      autoBlockSubnet: true,
      sensitivity: 'normal', // 'normal' | 'strict'
      whitelist: []
    };

    this.stats = {
      startedAt: new Date().toISOString(),
      totalInspected: 0,
      totalAutoBlocked: 0,
      totalSubnetsBlocked: 0,
      totalRequestsStopped: 0,
      lastPatrolAt: null
    };

    this.recentEvents = []; // Últimos 80 bloqueios/alertas automáticos
    this.ipWindows = new Map(); // ip -> { startTs, reqs, err4xx, pathHits, paths404: Set, ua, lastTs }
    this.subnetOffenders = new Map(); // ipv6/48 -> Map<ip, ts>
    this.manualUnblockGrace = new Map(); // ip -> expiryTs (30 min de trégua após desbloqueio manual)

    this.loadState();
  }

  normalizeIp(ip) {
    return cleanIpToken(ip).toLowerCase();
  }

  getIpv6Prefix48(ip) {
    const clean = this.normalizeIp(ip);
    if (!clean.includes(':')) return '';
    // Expande grupos básicos para extrair os 3 primeiros hextets (/48)
    const parts = clean.split('::');
    if (parts.length > 2) return '';
    const left = parts[0] ? parts[0].split(':').filter(Boolean) : [];
    const right = parts[1] ? parts[1].split(':').filter(Boolean) : [];
    const missing = 8 - (left.length + right.length);
    if (missing < 0 || (parts.length === 1 && missing !== 0)) return '';
    const groups = [...left, ...Array(missing).fill('0'), ...right];
    if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/i.test(g))) return '';
    const g0 = parseInt(groups[0], 16).toString(16);
    const g1 = parseInt(groups[1], 16).toString(16);
    const g2 = parseInt(groups[2], 16).toString(16);
    return `${g0}:${g1}:${g2}::/48`;
  }

  loadState() {
    try {
      if (!fs.existsSync(AGENT_STATE_FILE)) return;
      const raw = JSON.parse(fs.readFileSync(AGENT_STATE_FILE, 'utf8'));
      if (raw && raw.config) {
        this.config = {
          enabled: raw.config.enabled !== false,
          autoBlockSubnet: raw.config.autoBlockSubnet !== false,
          sensitivity: raw.config.sensitivity === 'strict' ? 'strict' : 'normal',
          whitelist: Array.from(new Set(
            PERMANENT_OWNER_WHITELIST.concat(Array.isArray(raw.config.whitelist) ? raw.config.whitelist : [])
              .map((x) => this.normalizeIp(x))
              .filter(Boolean)
          )).slice(0, 200)
        };
      }
      if (raw && raw.stats) {
        this.stats = { ...this.stats, ...raw.stats };
      }
      if (raw && Array.isArray(raw.recentEvents)) {
        this.recentEvents = raw.recentEvents.slice(0, MAX_EVENTS);
      }
    } catch (e) {}
  }

  queueSaveState() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      try {
        fs.mkdirSync(DATA_DIR, { recursive: true });
        const storeEvents = process.env.PAPALEGUAS_STORE_IP_HISTORY === '1';
        const payload = JSON.stringify({
          config: this.config,
          stats: this.stats,
          recentEvents: storeEvents ? this.recentEvents.slice(0, MAX_EVENTS) : []
        }, null, 2);
        fs.promises.writeFile(AGENT_STATE_FILE, payload, 'utf8').catch(() => {});
      } catch (e) {}
    }, 1200);
    if (this.saveTimer.unref) this.saveTimer.unref();
  }

  start({ tracker, requestGuard } = {}) {
    if (tracker) this.tracker = tracker;
    if (requestGuard) this.requestGuard = requestGuard;
    if (this.started) return;
    this.started = true;
    this.stats.startedAt = new Date().toISOString();
    this.patrolTimer = setInterval(() => {
      try { this.patrolTick(); } catch (e) {}
    }, 20000);
    if (this.patrolTimer.unref) this.patrolTimer.unref();
    // Primeira limpeza/patrulha suave após 5s do boot
    const bootT = setTimeout(() => {
      try { this.patrolTick(); } catch (e) {}
    }, 5000);
    if (bootT.unref) bootT.unref();
  }

  stop() {
    if (this.patrolTimer) {
      clearInterval(this.patrolTimer);
      this.patrolTimer = null;
    }
    this.started = false;
  }

  isWhitelistedIp(cleanIp) {
    if (!cleanIp) return false;
    const list = Array.isArray(this.config.whitelist) ? this.config.whitelist : [];
    for (let i = 0; i < list.length; i++) {
      const entry = list[i];
      if (!entry) continue;
      if (entry === cleanIp) return true;
      if (this.tracker && typeof this.tracker.ipMatchesBlockedRule === 'function') {
        if (this.tracker.ipMatchesBlockedRule(cleanIp, entry)) return true;
      } else if (entry.endsWith('/64') && typeof extractIpv6Prefix64 === 'function') {
        const cleanP64 = extractIpv6Prefix64(cleanIp);
        const entryP64 = extractIpv6Prefix64(entry);
        if (cleanP64 && entryP64 && cleanP64 === entryP64) return true;
      }
    }
    return false;
  }

  isProtectedIp(ip, ua = '', req = null) {
    const clean = this.normalizeIp(ip);
    if (!clean) return true;
    if (this.tracker && typeof this.tracker.isPrivateIp === 'function' && this.tracker.isPrivateIp(clean)) return true;
    if (this.tracker && typeof this.tracker.isCloudflareInfraIp === 'function' && this.tracker.isCloudflareInfraIp(clean)) return true;
    if (this.tracker && typeof this.tracker.isOwnerProtectedIp === 'function' && this.tracker.isOwnerProtectedIp(clean)) return true;
    if (/^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|::1$|fc|fd|fe80:)/i.test(clean)) return true;
    if (this.isWhitelistedIp(clean)) return true;
    const graceUntil = this.manualUnblockGrace.get(clean) || 0;
    if (graceUntil > Date.now()) return true;
    if (ua && GOOD_BOT_UA_REGEX.test(ua) && !MALICIOUS_SCANNER_UA_REGEX.test(ua)) return 'good_bot';
    // Se o usuário já possui cookie de sessão pl_sid assinado (HMAC válido), não aplica heurística comportamental
    if (req && this.requestGuard && typeof this.requestGuard.hasValidSession === 'function' && this.requestGuard.hasValidSession(req)) {
      return 'has_session';
    }
    return false;
  }

  isScannerPath(pathname, rawUrl = '') {
    const p = String(pathname || '');
    const decodedP = decodePathForInspection(p);
    const full = String(rawUrl || p);
    const sg = getShieldGuardPpl();
    if (sg && typeof sg.is_scanner_path === 'function') {
      try {
        if (sg.is_scanner_path(p.toLowerCase()) || (decodedP !== p && sg.is_scanner_path(decodedP.toLowerCase()))) {
          return true;
        }
      } catch (e) {}
    }
    if (SCANNER_PATH_TARGET_REGEX.test(p) || SCANNER_PATH_TARGET_REGEX.test(decodedP)) return true;
    if (URL_INJECTION_PAYLOAD_REGEX.test(p) || URL_INJECTION_PAYLOAD_REGEX.test(decodedP)) return true;
    if (JNDI_PAYLOAD_REGEX.test(full)) return true;
    const isSafeQueryRoute = SAFE_QUERY_ROUTES_REGEX.test(decodedP) || (decodedP === '/' && /[?&](?:q|url)=/i.test(full));
    if (!isSafeQueryRoute && URL_INJECTION_PAYLOAD_REGEX.test(full)) return true;
    return false;
  }

  isMaliciousScannerUa(ua) {
    const s = String(ua || '');
    if (!s) return false;
    if (GOOD_BOT_UA_REGEX.test(s) && !MALICIOUS_SCANNER_UA_REGEX.test(s)) return false;
    return MALICIOUS_SCANNER_UA_REGEX.test(s);
  }

  getOrCreateWindow(cleanIp, now) {
    let win = this.ipWindows.get(cleanIp);
    if (!win || (now - win.startTs) > WINDOW_MS) {
      if (this.ipWindows.size >= MAX_TRACKED_IPS) {
        const oldestKey = this.ipWindows.keys().next().value;
        if (oldestKey) this.ipWindows.delete(oldestKey);
      }
      win = {
        startTs: now,
        lastTs: now,
        reqs: 0,
        err4xx: 0,
        pathHits: 0,
        htmlPageHits: 0,
        assetHits: 0,
        paths404: new Set(),
        ua: ''
      };
      this.ipWindows.set(cleanIp, win);
    }
    win.lastTs = now;
    return win;
  }

  recordEvent(ev) {
    this.recentEvents.unshift({
      id: `sev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
      ...ev
    });
    if (this.recentEvents.length > MAX_EVENTS) {
      this.recentEvents = this.recentEvents.slice(0, MAX_EVENTS);
    }
    this.queueSaveState();
  }

  trackSubnetEscalation(cleanIp, rule, reason) {
    if (!this.config.autoBlockSubnet) return null;
    const prefix48 = this.getIpv6Prefix48(cleanIp);
    if (!prefix48) return null;
    // Nunca escala bloqueio /48 se cobrir qualquer IP/rede do administrador ou whitelist
    if (this.tracker && typeof this.tracker.getOwnerProtectedRules === 'function' && typeof this.tracker.ipMatchesBlockedRule === 'function') {
      const ownerRules = this.tracker.getOwnerProtectedRules();
      if (ownerRules.some((r) => this.tracker.ipMatchesBlockedRule(String(r).split('/')[0], prefix48))) {
        return null;
      }
      if (this.config.whitelist.some((w) => this.tracker.ipMatchesBlockedRule(String(w).split('/')[0], prefix48))) {
        return null;
      }
    }
    const now = Date.now();
    let offenders = this.subnetOffenders.get(prefix48);
    if (!offenders) {
      offenders = new Map();
      this.subnetOffenders.set(prefix48, offenders);
    }
    for (const [k, ts] of offenders.entries()) {
      if (now - ts > SUBNET_WINDOW_MS) offenders.delete(k);
    }
    offenders.set(cleanIp, now);
    const threshold = this.config.sensitivity === 'strict' ? 2 : 3;
    if (offenders.size >= threshold && this.tracker && typeof this.tracker.blockIp === 'function') {
      const alreadyBlocked = typeof this.tracker.getBlockedIps === 'function'
        && this.tracker.getBlockedIps().some((b) => this.normalizeIp(b.ip) === prefix48);
      if (!alreadyBlocked) {
        const subReason = `Agente Anti-Scanner: rotação IPv6 detectada (${offenders.size} IPs em ${prefix48} • ${rule})`;
        const res = this.tracker.blockIp(prefix48, subReason);
        if (res && res.success) {
          this.stats.totalSubnetsBlocked += 1;
          this.recordEvent({
            ip: prefix48,
            kind: 'subnet_auto_block',
            rule: 'ipv6_subnet_rotation',
            reason: subReason,
            threatLevel: 3,
            path: '',
            ua: ''
          });
          return prefix48;
        }
      }
    }
    return null;
  }

  autoBlockIp(cleanIp, { rule, reason, path: reqPath = '', ua = '', threatLevel = 3 }) {
    if (!this.tracker || typeof this.tracker.blockIp !== 'function') return false;
    const already = typeof this.tracker.isIpBlocked === 'function' && this.tracker.isIpBlocked(cleanIp);
    const fullReason = `Agente Anti-Scanner (${rule}): ${reason}`;
    let ok = true;
    if (!already) {
      const res = this.tracker.blockIp(cleanIp, fullReason);
      ok = Boolean(res && res.success);
      if (ok) {
        this.stats.totalAutoBlocked += 1;
        this.recordEvent({
          ip: cleanIp,
          kind: 'auto_block',
          rule,
          reason: fullReason,
          threatLevel,
          path: String(reqPath || '').slice(0, 120),
          ua: String(ua || '').slice(0, 160)
        });
      }
    }
    this.stats.totalRequestsStopped += 1;
    this.trackSubnetEscalation(cleanIp, rule, reason);
    this.queueSaveState();
    return ok;
  }

  /**
   * Inspeção rápida na entrada de cada requisição HTTP (fast-path em < 0.2ms).
   * Retorna { blocked: boolean, rule?: string, reason?: string, threatLevel?: number }.
   */
  inspectRequest(req, pathname, rawIp) {
    if (!this.config.enabled) return { blocked: false };
    const cleanIp = this.normalizeIp(rawIp);
    const ua = String((req && req.headers && req.headers['user-agent']) || '');
    const rawUrl = String((req && req.url) || pathname || '');
    this.stats.totalInspected += 1;

    // Nunca bloqueia /robots.txt para que bots respeitem Disallow: /
    if (pathname === '/robots.txt') return { blocked: false };

    const prot = this.isProtectedIp(cleanIp, ua, req);
    if (prot === true) return { blocked: false };
    const hasSession = prot === 'has_session' || prot === 'good_bot';

    const now = Date.now();
    const win = this.getOrCreateWindow(cleanIp, now);
    win.reqs += 1;
    if (ua) win.ua = ua;

    // 1. Armadilha de vulnerabilidades / exploit paths (mesmo com cookie forjado!)
    if (this.isScannerPath(pathname, rawUrl)) {
      win.pathHits += 1;
      this.autoBlockIp(cleanIp, {
        rule: 'scanner_path',
        reason: `Tentativa de exploração/varredura em ${String(pathname || '').slice(0, 80)}`,
        path: pathname,
        ua,
        threatLevel: 3
      });
      return { blocked: true, rule: 'scanner_path', reason: 'Caminho de scanner de vulnerabilidades bloqueado.', threatLevel: 3 };
    }

    // 2. Assinatura de ferramenta ofensiva ou scraper abusivo (sqlmap, nikto, nuclei, meta-externalagent, bytespider...)
    if (this.isMaliciousScannerUa(ua)) {
      this.autoBlockIp(cleanIp, {
        rule: 'scanner_ua',
        reason: `Robô scanner/scraper bloqueado (${ua.slice(0, 80)})`,
        path: pathname,
        ua,
        threatLevel: 3
      });
      return { blocked: true, rule: 'scanner_ua', reason: 'Robô scanner/scraper não autorizado.', threatLevel: 3 };
    }

    // 2b. Scrapers pesados de treinamento de IA (fast-path 403 leve, sem gastar CPU/banda nem inflar blocked_ips.json)
    if (ua && AI_SCRAPER_UA_REGEX.test(ua)) {
      this.stats.totalRequestsStopped += 1;
      this.queueSaveState();
      return { blocked: true, rule: 'ai_scraper_ua', reason: 'Crawler de treinamento de IA bloqueado.', threatLevel: 2 };
    }

    // 2c. Contagem de páginas HTML vs assets reais de navegador (detecta scrapers de cloud/headless com UA falsificado)
    const pStr = String(pathname || '/');
    if (BROWSER_ASSET_OR_API_RE.test(pStr)) {
      win.assetHits = (win.assetHits || 0) + 1;
    } else if (SCRAPER_HTML_PAGE_RE.test(pStr)) {
      win.htmlPageHits = (win.htmlPageHits || 0) + 1;
    }

    if (!hasSession && (win.assetHits || 0) === 0 && SCRAPER_HTML_PAGE_RE.test(pStr)) {
      const isOracleCloud = ORACLE_CLOUD_PREFIX_RE.test(cleanIp);
      if (isOracleCloud || win.htmlPageHits >= 10) {
        const ruleName = isOracleCloud ? 'datacenter_html_scraper' : 'headless_html_scraper';
        this.autoBlockIp(cleanIp, {
          rule: ruleName,
          reason: isOracleCloud
            ? `Scraper Oracle Cloud (AS31898) bloqueado na 1ª requisição em ${pStr.slice(0, 60)}`
            : `Scraping HTML repetitivo sem sessão/assets (${win.htmlPageHits}x em ${pStr.slice(0, 60)})`,
          path: pStr,
          ua,
          threatLevel: 3
        });
        return { blocked: true, rule: ruleName, reason: 'Scraper automatizado de datacenter bloqueado.', threatLevel: 3 };
      }
    }

    // 3. Avaliação comportamental via motor C11 `shield_guard.ppl` (somente por erros 4xx/404 ou scanner paths,
    //    nunca apenas por volume de requisições de um dispositivo)
    if (!hasSession) {
      let threatLevel = 0;
      const sg = getShieldGuardPpl();
      if (sg && typeof sg.classify_threat_level === 'function') {
        try {
          threatLevel = Number(sg.classify_threat_level(0, win.err4xx, win.pathHits, false)) || 0;
        } catch (e) {}
      }
      const isPageOrApi = !/\.(?:js|css|png|jpg|jpeg|webp|svg|ico|woff2?|wasm|mp3|mp4|m4a)$/i.test(String(pathname || ''));
      if ((threatLevel >= 3 && (win.err4xx >= 5 || win.pathHits >= 1)) || (isPageOrApi && win.err4xx >= 8 && win.paths404.size >= 4)) {
        this.autoBlockIp(cleanIp, {
          rule: 'ppl_threat_level_3',
          reason: `Varredura automatizada sem sessão (${win.err4xx} erros 4xx, ${win.paths404.size} rotas 404, PPL nível ${threatLevel})`,
          path: pathname,
          ua,
          threatLevel: Math.max(3, threatLevel)
        });
        return { blocked: true, rule: 'ppl_threat_level_3', reason: 'Tráfego automatizado abusivo bloqueado pelo escudo PPL.', threatLevel: 3 };
      }
    }

    return { blocked: false };
  }

  /**
   * Alimenta o motor comportamental com respostas 404/403 (detecta dirbusting / enumeração de rotas).
   */
  recordResponse(rawIp, pathname, statusCode, req = null) {
    if (!this.config.enabled) return;
    if (statusCode !== 404 && statusCode !== 403 && statusCode !== 400) return;
    if (BENIGN_MISSING_PATH_REGEX.test(String(pathname || ''))) return;

    const cleanIp = this.normalizeIp(rawIp);
    const ua = String((req && req.headers && req.headers['user-agent']) || '');
    const prot = this.isProtectedIp(cleanIp, ua, req);
    if (prot === true || prot === 'has_session' || prot === 'good_bot') return;

    const now = Date.now();
    const win = this.getOrCreateWindow(cleanIp, now);
    win.err4xx += 1;
    if (statusCode === 404 && pathname) {
      win.paths404.add(String(pathname).slice(0, 80));
    }

    const distinct404Threshold = this.config.sensitivity === 'strict' ? 4 : 6;
    const total4xxThreshold = this.config.sensitivity === 'strict' ? 8 : 12;

    if (win.paths404.size >= distinct404Threshold || win.err4xx >= total4xxThreshold) {
      this.autoBlockIp(cleanIp, {
        rule: 'dirbust_404_burst',
        reason: `Varredura de rotas inexistentes (${win.paths404.size} caminhos 404 distintos / ${win.err4xx} erros 4xx em 60s)`,
        path: pathname,
        ua: ua || win.ua,
        threatLevel: 3
      });
    }
  }

  /**
   * Patrulha periódica: limpa janelas antigas em RAM e varre `ipStats` recentes
   * para identificar scanners ou sub-redes IPv6 rotativas ainda não bloqueadas.
   */
  patrolTick() {
    const now = Date.now();
    for (const [ip, win] of this.ipWindows.entries()) {
      if (now - win.lastTs > WINDOW_MS * 2) {
        this.ipWindows.delete(ip);
      }
    }
    for (const [prefix, offenders] of this.subnetOffenders.entries()) {
      for (const [ip, ts] of offenders.entries()) {
        if (now - ts > SUBNET_WINDOW_MS) offenders.delete(ip);
      }
      if (offenders.size === 0) this.subnetOffenders.delete(prefix);
    }
    for (const [ip, exp] of this.manualUnblockGrace.entries()) {
      if (exp <= now) this.manualUnblockGrace.delete(ip);
    }

    let newlyBlocked = 0;
    let newlyBlockedSubnets = 0;

    if (this.config.enabled && this.tracker && typeof this.tracker.getAnalyticsMetrics === 'function') {
      try {
        const metrics = this.tracker.getAnalyticsMetrics();
        const ipList = (metrics && Array.isArray(metrics.ipList)) ? metrics.ipList : [];
        for (const item of ipList) {
          if (!item || !item.ip) continue;
          const cleanIp = this.normalizeIp(item.ip);
          const ua = String(item.userAgent || '');
          const prot = this.isProtectedIp(cleanIp, ua, null);
          if (prot === true) continue;

          const pages = Object.keys(item.pages || {});
          const scannerPage = pages.find((p) => this.isScannerPath(p));
          const badUa = prot !== 'good_bot' && this.isMaliciousScannerUa(ua);

          if (scannerPage || badUa) {
            const already = typeof this.tracker.isIpBlocked === 'function' && this.tracker.isIpBlocked(cleanIp);
            if (!already) {
              const ok = this.autoBlockIp(cleanIp, {
                rule: scannerPage ? 'patrol_scanner_path' : 'patrol_scanner_ua',
                reason: scannerPage
                  ? `Detectado na patrulha varrendo ${scannerPage}`
                  : `Detectado na patrulha como scraper (${ua.slice(0, 70)})`,
                path: scannerPage || pages[0] || '/',
                ua,
                threatLevel: 3
              });
              if (ok) newlyBlocked += 1;
            } else {
              // Mesmo que o IP individual já esteja bloqueado, registra no detector de rotação /48 IPv6
              const sub = this.trackSubnetEscalation(cleanIp, 'patrol_ipv6_cluster', 'Múltiplos IPs bloqueados na mesma sub-rede');
              if (sub) newlyBlockedSubnets += 1;
            }
          }
        }
      } catch (e) {}
    }

    this.stats.lastPatrolAt = new Date().toISOString();
    this.queueSaveState();
    return {
      ok: true,
      patrolledAt: this.stats.lastPatrolAt,
      newlyBlocked,
      newlyBlockedSubnets,
      activeMonitoredIps: this.ipWindows.size
    };
  }

  onManualUnblock(ip) {
    const clean = this.normalizeIp(ip);
    if (!clean) return;
    this.ipWindows.delete(clean);
    this.manualUnblockGrace.set(clean, Date.now() + 30 * 60 * 1000);
    // Se desbloqueou uma sub-rede /48, limpa o contador dela
    if (clean.includes('/')) {
      this.subnetOffenders.delete(clean);
    }
  }

  updateConfig(patch = {}) {
    if (typeof patch.enabled === 'boolean') this.config.enabled = patch.enabled;
    if (typeof patch.autoBlockSubnet === 'boolean') this.config.autoBlockSubnet = patch.autoBlockSubnet;
    if (patch.sensitivity === 'strict' || patch.sensitivity === 'normal') {
      this.config.sensitivity = patch.sensitivity;
    }
    this.queueSaveState();
    return this.getStatus();
  }

  addToWhitelist(ip) {
    const clean = this.normalizeIp(ip);
    if (!clean) return { success: false, error: 'IP inválido.' };
    if (!this.config.whitelist.includes(clean)) {
      this.config.whitelist.push(clean);
      if (this.config.whitelist.length > 200) this.config.whitelist.shift();
    }
    this.ipWindows.delete(clean);
    if (this.tracker && typeof this.tracker.unblockIp === 'function') {
      try { this.tracker.unblockIp(clean); } catch (e) {}
    }
    this.queueSaveState();
    return { success: true, ip: clean, whitelist: this.config.whitelist };
  }

  removeFromWhitelist(ip) {
    const clean = this.normalizeIp(ip);
    this.config.whitelist = this.config.whitelist.filter((x) => x !== clean);
    this.queueSaveState();
    return { success: true, ip: clean, whitelist: this.config.whitelist };
  }

  clearEvents() {
    this.recentEvents = [];
    this.queueSaveState();
    return { success: true };
  }

  getStatus() {
    const now = Date.now();
    let activeSuspicious = 0;
    for (const win of this.ipWindows.values()) {
      if ((now - win.lastTs) <= WINDOW_MS && (win.err4xx >= 2 || win.pathHits > 0 || win.reqs >= 20)) {
        activeSuspicious += 1;
      }
    }
    const pplLoaded = Boolean(getShieldGuardPpl());
    return {
      success: true,
      pplAccelerated: pplLoaded,
      config: { ...this.config },
      stats: {
        ...this.stats,
        activeMonitoredIps: this.ipWindows.size,
        activeSuspicious,
        trackedIpv6Subnets: this.subnetOffenders.size
      },
      recentEvents: this.recentEvents.slice(0, 40)
    };
  }
}

module.exports = new ScannerShieldAgent();
