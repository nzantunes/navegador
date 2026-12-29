const { Client: SSDPClient } = require('node-ssdp');
const http = require('http');
const https = require('https');
const net = require('net');
const tls = require('tls');
const os = require('os');
const fs = require('fs');
const { execFile } = require('child_process');

let pplRuntime = null;
try { pplRuntime = require('../papaleguas-lang/runtime'); } catch (e) {}

function getCastEnginePpl() {
  try { return pplRuntime ? pplRuntime.loadNativeModule('cast_engine') : null; } catch (e) { return null; }
}

function getMediaGuardPpl() {
  try { return pplRuntime ? pplRuntime.loadNativeModule('media_guard') : null; } catch (e) { return null; }
}

function mapDeviceTypeCode(dev) {
  const id = String((dev && dev.id) || '').toLowerCase();
  const type = String((dev && dev.type) || '').toLowerCase();
  if (id.startsWith('samsung-') || type === 'samsung') return 4;
  if (id.startsWith('lg-') || type === 'lg') return 5;
  if (id.startsWith('airplay-') || type === 'airplay') return 6;
  if (type === 'roku') return 1;
  if (type === 'dlna') return 2;
  if (type === 'chromecast') return 3;
  return 0;
}

class CastManager {
  constructor() {
    this.devices = new Map();
    this.ssdpClient = null;
    this.isScanning = false;
    this.lastSubnetScan = 0;
    this.lastFullScan = 0;
    this.bgScanPromise = null;
    this._activeDiscoveryPromise = null;
    this._loungeBindGen = new Map();
  }

  isValidLanIp(ip) {
    const clean = String(ip || '').trim();
    if (!clean) return false;
    const mod = getCastEnginePpl();
    if (mod && typeof mod.is_valid_lan_tv_ip === 'function') {
      try { return Boolean(mod.is_valid_lan_tv_ip(clean)); } catch (e) {}
    }
    return /^(?:192\.168\.|10\.|172\.(?:1[6-9]|2\d|3[0-1])\.)\d{1,3}\.\d{1,3}$/.test(clean);
  }

  getArpIps() {
    const ips = [];
    const own = this.getOwnIpv4s();
    try {
      if (fs.existsSync('/proc/net/arp')) {
        const lines = fs.readFileSync('/proc/net/arp', 'utf8').split('\n').slice(1);
        for (const line of lines) {
          const cols = line.trim().split(/\s+/);
          const ip = cols[0];
          const mac = cols[3];
          if (ip && this.isValidLanIp(ip) && !own.has(ip) && mac && mac !== '00:00:00:00:00:00') {
            if (!ips.includes(ip)) ips.push(ip);
          }
        }
      }
    } catch (e) {}
    return ips;
  }

  /**
   * Lê resposta HTTP/HTTPS com limite de bytes e proteção contra streams truncados/fechados sem 'end'.
   */
  _readHttpResponse(target, opts = {}) {
    const inferredHttps = typeof target === 'string' && /^https:/i.test(target.trim());
    const useHttps = opts.useHttps !== undefined ? Boolean(opts.useHttps) : inferredHttps;
    const mod = useHttps ? https : http;
    const timeoutMs = Math.max(250, Number(opts.timeoutMs) || 1200);
    const maxBytes = Math.max(512, Number(opts.maxBytes) || 24000);
    const checkStatus = opts.checkStatus !== false;
    return new Promise((resolve) => {
      let done = false;
      let req = null;
      let hardTimer = null;
      const finish = (resObj) => {
        if (done) return;
        done = true;
        if (hardTimer) { clearTimeout(hardTimer); hardTimer = null; }
        resolve(resObj);
      };
      hardTimer = setTimeout(() => {
        try { if (req) req.destroy(); } catch (e) {}
        finish({ ok: false, statusCode: 0, headers: {}, data: '', timeout: true });
      }, timeoutMs + 800);
      if (typeof hardTimer.unref === 'function') hardTimer.unref();

      const onRes = (res) => {
        const statusCode = Number(res.statusCode) || 0;
        const headers = res.headers || {};
        if (checkStatus && (statusCode === 0 || statusCode >= 400)) {
          try { res.resume(); } catch (e) {}
          return finish({ ok: false, statusCode, headers, data: '' });
        }
        let data = '';
        res.on('data', (chunk) => {
          if (done) return;
          data += chunk;
          if (data.length >= maxBytes) {
            const sliced = data.slice(0, maxBytes);
            finish({ ok: true, statusCode, headers, data: sliced, truncated: true });
            try { res.destroy(); } catch (e) {}
          }
        });
        res.on('end', () => finish({ ok: true, statusCode, headers, data, truncated: false }));
        res.on('close', () => finish({ ok: !checkStatus || statusCode < 400, statusCode, headers, data, truncated: false }));
        res.on('error', () => finish({ ok: false, statusCode, headers, data }));
      };

      try {
        const reqOpts = { timeout: timeoutMs };
        if (opts.headers) reqOpts.headers = opts.headers;
        if (opts.agent) reqOpts.agent = opts.agent;
        if (opts.rejectUnauthorized !== undefined) reqOpts.rejectUnauthorized = opts.rejectUnauthorized;
        req = typeof target === 'string'
          ? mod.get(target, reqOpts, onRes)
          : mod.get(Object.assign({}, target, reqOpts), onRes);
        req.on('error', () => finish({ ok: false, statusCode: 0, headers: {}, data: '' }));
        req.on('timeout', () => {
          try { req.destroy(); } catch (e) {}
          finish({ ok: false, statusCode: 0, headers: {}, data: '', timeout: true });
        });
      } catch (e) {
        finish({ ok: false, statusCode: 0, headers: {}, data: '' });
      }
    });
  }

  /**
   * Envia requisição HTTP/HTTPS curta (POST/DELETE) sem leitura de corpo,
   * com hardTimer, close e timeout garantidos para evitar sockets presos em TVs.
   */
  _sendHttpAction(reqOpts, body = null, opts = {}) {
    const mod = opts.useHttps ? https : http;
    const timeoutMs = Math.max(250, Number(opts.timeoutMs) || 3500);
    return new Promise((resolve) => {
      let done = false;
      let req = null;
      let hardTimer = null;
      const finish = (resObj) => {
        if (done) return;
        done = true;
        if (hardTimer) { clearTimeout(hardTimer); hardTimer = null; }
        resolve(resObj);
      };
      hardTimer = setTimeout(() => {
        try { if (req) req.destroy(); } catch (e) {}
        finish({ ok: false, statusCode: 0, timeout: true });
      }, timeoutMs + 800);
      if (typeof hardTimer.unref === 'function') hardTimer.unref();

      try {
        const finalOpts = Object.assign({}, reqOpts, { timeout: timeoutMs });
        req = mod.request(finalOpts, (res) => {
          const statusCode = Number(res.statusCode) || 0;
          const ok = statusCode >= 200 && statusCode < 300;
          const finalize = () => finish({ ok, statusCode });
          res.on('error', () => finish({ ok: false, statusCode }));
          res.on('end', finalize);
          res.on('close', finalize);
          try { res.resume(); } catch (e) { finalize(); }
        });
        req.on('error', (err) => finish({ ok: false, statusCode: 0, error: err && err.message }));
        req.on('timeout', () => {
          try { req.destroy(); } catch (e) {}
          finish({ ok: false, statusCode: 0, timeout: true });
        });
        if (body !== null && body !== undefined) req.write(body);
        req.end();
      } catch (e) {
        finish({ ok: false, statusCode: 0, error: e && e.message });
      }
    });
  }

  _isAllowedSsdpLocation(locationUrl, senderIp) {
    if (!locationUrl) return false;
    try {
      const u = new URL(String(locationUrl).trim());
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
      const host = String(u.hostname || '').replace(/^\[|\]$/g, '');
      return Boolean(host && (host === senderIp || this.isValidLanIp(host)));
    } catch (e) {
      return false;
    }
  }

  async fetchDialFriendlyName(ip, port, timeoutMs) {
    const pathStr = port === 8001 ? '/api/v2/' : '/ssdp/device-desc.xml';
    const res = await this._readHttpResponse(`http://${ip}:${port}${pathStr}`, {
      timeoutMs: timeoutMs || 900,
      maxBytes: 12000
    });
    if (!res.ok || !res.data) return '';
    if (port === 8001) {
      try {
        const j = JSON.parse(res.data);
        const n = j && j.device && (j.device.name || j.device.modelName);
        if (n) return String(n).trim();
      } catch (e) {}
    }
    const m = res.data.match(/<friendlyName>(.*?)<\/friendlyName>/i);
    return m && m[1] ? String(m[1]).replace(/<[^>]+>/g, '').trim() : '';
  }

  getLocalSubnets() {
    const subnets = new Set();
    try {
      const ifaces = os.networkInterfaces();
      for (const name of Object.keys(ifaces || {})) {
        for (const iface of ifaces[name] || []) {
          if ((iface.family === 'IPv4' || iface.family === 4) && !iface.internal && iface.address) {
            const parts = String(iface.address).split('.');
            if (parts.length === 4) subnets.add(parts.slice(0, 3).join('.'));
          }
        }
      }
    } catch (e) {}
    if (subnets.size === 0) {
      ['192.168.1', '192.168.0', '192.168.15', '10.0.0'].forEach((s) => subnets.add(s));
    }
    return Array.from(subnets);
  }

  getOwnIpv4s() {
    const ips = new Set();
    try {
      const ifaces = os.networkInterfaces();
      for (const name of Object.keys(ifaces || {})) {
        for (const iface of ifaces[name] || []) {
          if ((iface.family === 'IPv4' || iface.family === 4) && iface.address) {
            ips.add(iface.address);
          }
        }
      }
    } catch (e) {}
    return ips;
  }

  getPrimaryLanIpv4() {
    try {
      const ifaces = os.networkInterfaces();
      const candidates = [];
      for (const name of Object.keys(ifaces || {})) {
        for (const iface of ifaces[name] || []) {
          if ((iface.family === 'IPv4' || iface.family === 4) && !iface.internal && iface.address && this.isValidLanIp(iface.address)) {
            const score = /^192\.168\./.test(iface.address) ? 3 : (/^10\./.test(iface.address) ? 2 : 1);
            candidates.push({ ip: iface.address, score });
          }
        }
      }
      candidates.sort((a, b) => b.score - a.score);
      if (candidates.length > 0) return candidates[0].ip;
    } catch (e) {}
    return '';
  }

  // Testa handshake TLS real na porta 8009 (CastV2). Diferencia Chromecast real de Fire TV / outros serviços.
  probeCastV2(ip, timeoutMs = 1100) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        try { if (sock) sock.destroy(); } catch (e) {}
        resolve(!!ok);
      };
      let sock = null;
      try {
        sock = tls.connect({ host: ip, port: 8009, rejectUnauthorized: false }, () => finish(true));
        sock.setTimeout(Math.max(400, timeoutMs || 1100));
        sock.once('timeout', () => finish(false));
        sock.once('error', () => finish(false));
        sock.once('close', () => finish(false));
      } catch (e) {
        finish(false);
      }
    });
  }

  async fetchEurekaName(ip, timeoutMs = 900) {
    const tryUrl = async (useHttps, port) => {
      const res = await this._readHttpResponse({
        hostname: ip,
        port,
        path: '/setup/eureka_info?options=detail'
      }, { useHttps, timeoutMs, maxBytes: 16000, rejectUnauthorized: false });
      if (!res.ok || res.statusCode !== 200 || !res.data) return '';
      try {
        const j = JSON.parse(res.data);
        return (j && (j.name || (j.device_info && j.device_info.name))) ? String(j.name || j.device_info.name).trim() : '';
      } catch (e) {
        return '';
      }
    };
    const name = await tryUrl(false, 8008);
    return name || tryUrl(true, 8443);
  }

  async fetchDialDeviceInfo(ip, locationUrl, timeoutMs = 1100) {
    if (!locationUrl) return null;
    const res = await this._readHttpResponse(locationUrl, {
      timeoutMs,
      maxBytes: 24000,
      rejectUnauthorized: false
    });
    if (!res.ok) return null;
    const rawAppUrl = String(res.headers['application-url'] || res.headers['Application-URL'] || '').trim();
    const appUrl = (rawAppUrl && this._isAllowedSsdpLocation(rawAppUrl, ip)) ? rawAppUrl : '';
    const data = res.data || '';
    const friendly = ((data.match(/<friendlyName>([\s\S]*?)<\/friendlyName>/i) || [])[1] || '').replace(/<[^>]+>/g, '').trim();
    const manufacturer = ((data.match(/<manufacturer>([\s\S]*?)<\/manufacturer>/i) || [])[1] || '').replace(/<[^>]+>/g, '').trim();
    const modelName = ((data.match(/<modelName>([\s\S]*?)<\/modelName>/i) || [])[1] || '').replace(/<[^>]+>/g, '').trim();
    if (!friendly && !appUrl && !manufacturer) return null;
    const lowerMeta = `${friendly} ${manufacturer} ${modelName}`.toLowerCase();
    const isFireTv = lowerMeta.includes('amazon') || lowerMeta.includes('firetv') || lowerMeta.includes('fire tv') || /^aft[a-z0-9]/i.test(modelName);
    const normalizedDialUrl = appUrl ? (appUrl.endsWith('/') ? appUrl : `${appUrl}/`) : '';
    let dialPort = 8008;
    try { if (normalizedDialUrl) dialPort = parseInt(new URL(normalizedDialUrl).port, 10) || 8008; } catch (e) {}
    return {
      id: isFireTv ? `firetv-${ip}` : `cast-${ip}`,
      name: friendly
        ? (isFireTv ? `${friendly} (Amazon Fire TV)` : `${friendly} (${ip})`)
        : (isFireTv ? `Amazon Fire TV (${ip})` : `Smart TV DIAL (${ip})`),
      type: 'chromecast',
      protocol: isFireTv ? 'firetv-dial' : 'dial',
      ip,
      port: dialPort,
      dialUrl: normalizedDialUrl || `http://${ip}:${dialPort}/apps/`,
      location: locationUrl,
      lastSeen: Date.now()
    };
  }

  tcpOpen(ip, port, timeoutMs) {
    return new Promise((resolve) => {
      const socket = new net.Socket();
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        try { socket.destroy(); } catch (e) {}
        resolve(!!ok);
      };
      socket.setTimeout(Math.max(200, timeoutMs || 450));
      socket.once('connect', () => finish(true));
      socket.once('timeout', () => finish(false));
      socket.once('error', () => finish(false));
      try {
        socket.connect(port, ip);
      } catch (e) {
        finish(false);
      }
    });
  }

  async fetchRokuInfo(ip, timeoutMs) {
    const res = await this._readHttpResponse(`http://${ip}:8060/query/device-info`, {
      timeoutMs: timeoutMs || 1400,
      maxBytes: 12000
    });
    if (!res.ok) return null;
    const data = res.data || '';
    if (!data || (data.indexOf('device-info') === -1 && data.indexOf('<') === -1)) {
      return { id: `roku-${ip}`, name: `Smart TV (${ip})`, type: 'roku', ip, port: 8060 };
    }
    const friendly = (data.match(/<user-device-name>(.*?)<\/user-device-name>/) ||
      data.match(/<friendly-device-name>(.*?)<\/friendly-device-name>/) ||
      data.match(/<default-device-name>(.*?)<\/default-device-name>/) || [])[1];
    const model = (data.match(/<friendly-model-name>(.*?)<\/friendly-model-name>/) ||
      data.match(/<model-name>(.*?)<\/model-name>/) || [])[1];
    const name = [friendly, model].filter(Boolean).join(' • ') || `Smart TV (${ip})`;
    return {
      id: `roku-${ip}`,
      name: String(name).replace(/<[^>]+>/g, '').trim() || `Smart TV (${ip})`,
      type: 'roku',
      ip,
      port: 8060
    };
  }

  async discoverRokuOnThisMachine(options = {}) {
    this.startDiscovery();
    const now = Date.now();
    const force = Boolean(options && options.force);

    // Se já fizemos varredura recente (< 12s) e temos dispositivos, devolve já podado e ranqueado
    if (!force && this.devices.size > 0 && (now - this.lastFullScan) < 12000) {
      return this._pruneAndRankDevices();
    }

    // Coalesce chamadas simultâneas não-forçadas para evitar tempestade de sockets TCP na sub-rede
    if (!force && this._activeDiscoveryPromise) {
      return this._activeDiscoveryPromise;
    }

    const runDiscovery = async () => {
      const arpIps = this.getArpIps();
      const priorityHosts = [
        1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
        21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 32, 35, 40, 45, 50, 55, 60, 70,
        80, 90, 100, 101, 110, 120, 150, 200, 254
      ];
      const subnets = this.getLocalSubnets();
      const own = this.getOwnIpv4s();
      const seenAll = new Set(arpIps);
      const priorityIps = [];
      const extraIps = [];
      subnets.forEach((sub) => {
        priorityHosts.forEach((h) => {
          const ip = `${sub}.${h}`;
          if (!own.has(ip) && !seenAll.has(ip)) {
            seenAll.add(ip);
            priorityIps.push(ip);
          }
        });
        for (let h = 1; h <= 254; h++) {
          const ip = `${sub}.${h}`;
          if (!own.has(ip) && !seenAll.has(ip)) {
            seenAll.add(ip);
            extraIps.push(ip);
          }
        }
      });

      const found = new Map();
      for (const [, d] of this.devices.entries()) {
        if (d && d.ip) found.set(d.ip, d);
      }

      const probeOneIp = async (ip, isArpHit = false) => {
        if (!ip) return;
        let tcpTimeout = 280;
        const castMod = getCastEnginePpl();
        if (castMod && typeof castMod.optimal_cast_probe_timeout_ms === 'function') {
          try { tcpTimeout = Number(castMod.optimal_cast_probe_timeout_ms(Boolean(isArpHit), 0)) || 280; } catch (e) {}
        }
        const dev = await this._probeAndClassifyIp(ip, { tcpTimeout });
        if (dev && dev.ip) {
          found.set(dev.ip, dev);
          this.devices.set(dev.ip, dev);
        }
      };

      const run = async (ips, limit, isArp = false) => {
        let idx = 0;
        const worker = async () => {
          while (idx < ips.length) {
            const ip = ips[idx++];
            if (!ip) continue;
            if (!force && found.has(ip)) continue;
            await probeOneIp(ip, isArp);
          }
        };
        const n = Math.min(limit || 32, Math.max(4, ips.length));
        await Promise.all(Array.from({ length: n }, () => worker()));
      };

      // Fase 1 ultra-rápida: tabela ARP do kernel Linux (< 400ms)
      if (arpIps.length > 0) {
        await run(arpIps, 24, true);
      }

      // Se já encontramos TVs na tabela ARP, devolve rápido e completa o resto da sub-rede em segundo plano
      if (found.size > 0 && !options.deep) {
        this.lastFullScan = Date.now();
        if (!this.bgScanPromise) {
          this.bgScanPromise = (async () => {
            try {
              await run(priorityIps, 28);
              await run(extraIps, 32);
              this.lastFullScan = Date.now();
            } finally {
              this.bgScanPromise = null;
            }
          })();
        }
        return this._pruneAndRankDevices();
      }

      // Fase 2: IPs prioritários + resto da sub-rede
      await run(priorityIps, 32);
      if (found.size === 0 || options.deep) {
        await run(extraIps, 36);
      }
      this.lastFullScan = Date.now();
      return this._pruneAndRankDevices();
    };

    const discoveryPromise = runDiscovery();
    this._activeDiscoveryPromise = discoveryPromise;
    try {
      return await discoveryPromise;
    } finally {
      if (this._activeDiscoveryPromise === discoveryPromise) {
        this._activeDiscoveryPromise = null;
      }
    }
  }

  scanLocalSubnets() {
    const now = Date.now();
    if (now - this.lastSubnetScan < 8000) return;
    this.lastSubnetScan = now;

    const hosts = [
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
      21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 32, 35, 40, 45, 50, 55, 60, 70,
      80, 90, 100, 101, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200, 210,
      220, 230, 240, 250, 254
    ];
    for (const sub of this.getLocalSubnets()) {
      for (const h of hosts) {
        const ip = `${sub}.${h}`;
        const prev = this.devices.get(ip);
        if (prev && (now - (prev.lastSeen || 0)) < 60000) continue;
        this.probeRoku(ip);
      }
    }
  }

  ensureRokuDevice(ip, name = '') {
    const cleanIp = String(ip || '').trim();
    if (!cleanIp || !this.isValidLanIp(cleanIp)) return null;
    const existing = this.devices.get(cleanIp);
    if (existing) {
      existing.lastSeen = Date.now();
      existing.isManual = true;
      return existing;
    }
    const device = {
      id: `roku-${cleanIp}`,
      name: name || `Smart TV (${cleanIp})`,
      type: 'roku',
      ip: cleanIp,
      port: 8060,
      location: `http://${cleanIp}:8060/`,
      isManual: true,
      lastSeen: Date.now()
    };
    this.devices.set(cleanIp, device);
    this.probeRoku(cleanIp);
    return device;
  }

  // Sonda e classifica um IP de TV com ordem determinística de protocolos
  // (evita que Samsung/LG com porta DIAL 8008 aberta sejam rebaixadas para DIAL genérico).
  async _probeAndClassifyIp(ip, options = {}) {
    const tcpTimeout = Number(options.tcpTimeout) || 280;
    const manualName = String(options.name || '').trim();
    const isManual = Boolean(options.isManual);
    const existing = this.devices.get(ip);

    const [openRoku, openCast, openDial, openFireDial, openSamsung, openLg, openAirplay] = await Promise.all([
      this.tcpOpen(ip, 8060, tcpTimeout),
      this.tcpOpen(ip, 8009, tcpTimeout),
      this.tcpOpen(ip, 8008, tcpTimeout),
      this.tcpOpen(ip, 60000, tcpTimeout),
      this.tcpOpen(ip, 8001, tcpTimeout),
      this.tcpOpen(ip, 3000, tcpTimeout),
      this.tcpOpen(ip, 7000, tcpTimeout)
    ]);

    const keepExtras = (dev) => {
      if (existing && existing.dlnaLocation && !dev.dlnaLocation) dev.dlnaLocation = existing.dlnaLocation;
      if (existing && existing.dlnaControlUrl && !dev.dlnaControlUrl) dev.dlnaControlUrl = existing.dlnaControlUrl;
      if (isManual) dev.isManual = true;
      return dev;
    };

    if (openRoku) {
      const info = await this.fetchRokuInfo(ip, 900);
      if (info && info.ip) {
        info.lastSeen = Date.now();
        return keepExtras(info);
      }
    }

    if (openFireDial) {
      const fireInfo = await this.fetchDialDeviceInfo(ip, `http://${ip}:60000/dd.xml`, 900);
      if (fireInfo) {
        return keepExtras(fireInfo);
      }
    }

    const isRealCastV2 = openCast ? await this.probeCastV2(ip, options.castV2Timeout || 900) : false;
    if (isRealCastV2) {
      let friendly = await this.fetchEurekaName(ip, 800);
      if (!friendly && openDial) friendly = await this.fetchDialFriendlyName(ip, 8008, 700);
      if (!friendly && existing && existing.name && !/^Chromecast \/ (?:Google|Android) TV \(|^Smart TV DIAL \(/i.test(existing.name)) {
        friendly = existing.name;
      }
      return keepExtras({
        id: existing && existing.id && existing.id.startsWith('firetv-') ? existing.id : `cast-${ip}`,
        name: friendly
          ? (friendly.includes(ip) || friendly.includes('Fire TV') ? friendly : `${friendly} (${ip})`)
          : (manualName || `Chromecast / Google TV (${ip})`),
        type: 'chromecast',
        protocol: 'castv2',
        ip,
        port: 8009,
        dialUrl: (existing && existing.dialUrl) || (openDial ? `http://${ip}:8008/apps/` : `http://${ip}:8009/apps/`),
        lastSeen: Date.now()
      });
    }

    if (openSamsung) {
      const friendly = await this.fetchDialFriendlyName(ip, 8001, 800);
      return keepExtras({
        id: `samsung-${ip}`,
        name: friendly ? `${friendly} (${ip})` : (manualName || `Samsung Smart TV (${ip})`),
        type: 'samsung',
        protocol: 'samsung-tizen',
        ip,
        port: 8001,
        dialUrl: openDial ? `http://${ip}:8008/apps/` : `http://${ip}:8001/ws/apps/`,
        lastSeen: Date.now()
      });
    }

    if (openLg) {
      return keepExtras({
        id: `lg-${ip}`,
        name: manualName || `LG webOS Smart TV (${ip})`,
        type: 'lg',
        protocol: 'lg-webos',
        ip,
        port: 3000,
        dialUrl: openDial ? `http://${ip}:8008/apps/` : '',
        lastSeen: Date.now()
      });
    }

    if (openCast || openDial) {
      let friendly = openDial ? await this.fetchDialFriendlyName(ip, 8008, 800) : '';
      if (!friendly && existing && existing.name && !/^Chromecast \/ (?:Google|Android) TV \(|^Smart TV DIAL \(/i.test(existing.name)) {
        friendly = existing.name;
      }
      return keepExtras({
        id: existing && existing.id && existing.id.startsWith('firetv-') ? existing.id : `cast-${ip}`,
        name: friendly
          ? (friendly.includes(ip) || friendly.includes('Fire TV') ? friendly : `${friendly} (${ip})`)
          : (manualName || `Smart TV DIAL (${ip})`),
        type: 'chromecast',
        protocol: (existing && existing.protocol && existing.protocol !== 'castv2') ? existing.protocol : 'dial',
        ip,
        port: openDial ? 8008 : 8009,
        dialUrl: (existing && existing.dialUrl) || (openDial ? `http://${ip}:8008/apps/` : `http://${ip}:8009/apps/`),
        lastSeen: Date.now()
      });
    }

    if (openAirplay) {
      return keepExtras({
        id: `airplay-${ip}`,
        name: manualName || `Apple TV / AirPlay (${ip})`,
        type: 'airplay',
        protocol: 'airplay',
        ip,
        port: 7000,
        lastSeen: Date.now()
      });
    }

    return null;
  }

  // Identifica automaticamente se um IP digitado manualmente é Roku, Chromecast (CastV2), Fire TV, Samsung, LG, AirPlay ou Smart TV DIAL
  async ensureDeviceByIp(ip, name = '') {
    const cleanIp = String(ip || '').trim();
    if (!cleanIp || !this.isValidLanIp(cleanIp)) return null;
    const existing = this.devices.get(cleanIp);
    if (existing && existing.protocol && (Date.now() - (existing.lastSeen || 0)) < 120000) {
      existing.lastSeen = Date.now();
      return existing;
    }
    const dev = await this._probeAndClassifyIp(cleanIp, {
      tcpTimeout: 650,
      castV2Timeout: 1000,
      name,
      isManual: true
    });
    if (dev) {
      this.devices.set(cleanIp, dev);
      return dev;
    }
    return this.ensureRokuDevice(cleanIp, name);
  }

  // Processa resposta SSDP preservando dispositivos especializados (Fire TV, CastV2, Samsung, LG, Roku, AirPlay)
  _handleSsdpResponse(headers, ip) {
    if (!headers || !ip) return;
    const location = headers.LOCATION || headers.Location || '';
    const server = headers.SERVER || headers.Server || '';
    const st = headers.ST || headers.st || '';
    const usn = headers.USN || headers.usn || '';
    const blob = `${server} ${st} ${usn} ${location}`;

    let devCode = 0;
    const castMod = getCastEnginePpl();
    if (castMod && typeof castMod.classify_ssdp_device === 'function') {
      try { devCode = Number(castMod.classify_ssdp_device(blob, location)) || 0; } catch (e) {}
    } else {
      const lowerFallback = blob.toLowerCase();
      if (lowerFallback.includes('roku') || lowerFallback.includes('dial') || location.includes(':8060')) devCode = 1;
      else if (lowerFallback.includes('mediarenderer') || lowerFallback.includes('av-transport') || lowerFallback.includes('dlna')) devCode = 2;
      else if (lowerFallback.includes('chromecast') || lowerFallback.includes('googlecast')) devCode = 3;
    }

    const lowerBlob = blob.toLowerCase();
    const safeLocation = this._isAllowedSsdpLocation(location, ip) ? location : '';
    const isDialService = lowerBlob.includes('dial-multiscreen') || (safeLocation && !safeLocation.includes(':8060') && /dd\.xml|device-desc\.xml/i.test(safeLocation));
    if (isDialService && !lowerBlob.includes('roku')) {
      if (!safeLocation) return;
      this.fetchDialDeviceInfo(ip, safeLocation, 1200).then((dialDev) => {
        if (!dialDev) return;
        const prev = this.devices.get(ip);
        // Não sobrescreve Chromecast CastV2, Fire TV, Samsung, LG ou Roku já identificados
        if (prev && (prev.protocol === 'castv2' || prev.protocol === 'firetv-dial' || prev.type === 'samsung' || prev.type === 'lg' || prev.type === 'roku')) {
          prev.dialUrl = dialDev.dialUrl || prev.dialUrl;
          prev.lastSeen = Date.now();
        } else {
          if (prev && prev.dlnaLocation) dialDev.dlnaLocation = prev.dlnaLocation;
          this.devices.set(ip, dialDev);
        }
      }).catch(() => {});
    } else if (devCode === 1) {
      if (location && location.includes(':8060')) this.fetchRokuDeviceInfo(ip, location);
      else this.probeRoku(ip);
    } else if (devCode === 4) {
      const prev = this.devices.get(ip);
      if (!prev) {
        this.fetchDialFriendlyName(ip, 8001, 800).then((friendly) => {
          if (!this.devices.has(ip)) {
            this.devices.set(ip, {
              id: `samsung-${ip}`,
              name: friendly ? `${friendly} (${ip})` : `Samsung Smart TV (${ip})`,
              type: 'samsung',
              protocol: 'samsung-tizen',
              ip,
              port: 8001,
              location: safeLocation,
              lastSeen: Date.now()
            });
          }
        }).catch(() => {});
      } else {
        if (safeLocation && !prev.location) prev.location = safeLocation;
        prev.lastSeen = Date.now();
      }
    } else if (devCode === 5) {
      const prev = this.devices.get(ip);
      if (!prev) {
        this.devices.set(ip, {
          id: `lg-${ip}`,
          name: `LG webOS Smart TV (${ip})`,
          type: 'lg',
          protocol: 'lg-webos',
          ip,
          port: 3000,
          location: safeLocation,
          lastSeen: Date.now()
        });
      } else {
        if (safeLocation && !prev.location) prev.location = safeLocation;
        prev.lastSeen = Date.now();
      }
    } else if (devCode === 2) {
      if (safeLocation) this.fetchDlnaDeviceInfo(ip, safeLocation);
    } else if (devCode === 3 || devCode === 6) {
      const prev = this.devices.get(ip);
      const isProtected = prev && (
        prev.protocol === 'castv2' ||
        prev.protocol === 'firetv-dial' ||
        prev.type === 'samsung' ||
        prev.type === 'lg' ||
        prev.type === 'roku' ||
        (devCode === 3 && prev.type === 'airplay') ||
        (devCode === 6 && prev.type === 'chromecast')
      );
      if (isProtected) {
        prev.lastSeen = Date.now();
        return;
      }
      // SSDP sozinho não confirma TLS 8009 (CastV2): inicia como 'dial' e só promove após probeCastV2
      const nextDev = {
        id: devCode === 6 ? `airplay-${ip}` : `cast-${ip}`,
        name: devCode === 6 ? `Apple TV / AirPlay (${ip})` : `Chromecast / Android TV (${ip})`,
        type: devCode === 6 ? 'airplay' : 'chromecast',
        protocol: devCode === 6 ? 'airplay' : 'dial',
        ip,
        port: devCode === 6 ? 7000 : 8008,
        lastSeen: Date.now()
      };
      if (prev && prev.dlnaLocation) nextDev.dlnaLocation = prev.dlnaLocation;
      if (prev && prev.dialUrl) nextDev.dialUrl = prev.dialUrl;
      this.devices.set(ip, nextDev);
    } else if (location && location.includes(':8060')) {
      this.probeRoku(ip);
    }
  }

  startDiscovery() {
    if (this.isScanning) return;
    this.isScanning = true;
    this.scanLocalSubnets();

    try {
      this.ssdpClient = new SSDPClient();

      this.ssdpClient.on('response', (headers, statusCode, rinfo) => {
        const ip = rinfo && rinfo.address;
        if (!ip || this.getOwnIpv4s().has(ip) || !this.isValidLanIp(ip)) return;
        this._handleSsdpResponse(headers, ip);
      });

      this.scan();
      this.scanInterval = setInterval(() => {
        this.scan();
        this.scanLocalSubnets();
      }, 20000);
    } catch (err) {
      console.warn('[CastManager] Erro ao iniciar SSDP:', err.message);
    }
  }

  scan() {
    if (!this.ssdpClient) return;
    try {
      this.ssdpClient.search('ssdp:all');
      this.ssdpClient.search('roku:ecp');
      this.ssdpClient.search('urn:dial-multiscreen-org:service:dial:1');
      this.ssdpClient.search('urn:schemas-upnp-org:device:MediaRenderer:1');
    } catch (e) {}
  }

  parseRokuXmlDevice(ip, data, port = 8060) {
    if (!data || (!data.includes('device-info') && !data.includes('<'))) return null;
    const friendlyNameMatch = data.match(/<user-device-name>(.*?)<\/user-device-name>/) ||
                              data.match(/<friendly-device-name>(.*?)<\/friendly-device-name>/) ||
                              data.match(/<default-device-name>(.*?)<\/default-device-name>/);
    const modelMatch = data.match(/<friendly-model-name>(.*?)<\/friendly-model-name>/) ||
                       data.match(/<model-name>(.*?)<\/model-name>/);
    const cleanTag = (m) => (m && m[1] ? String(m[1]).replace(/<[^>]+>/g, '').trim() : '');
    const friendly = cleanTag(friendlyNameMatch);
    const model = cleanTag(modelMatch);
    const displayName = friendly && model ? `${friendly} (${model})` : (friendly || (model ? `${model} (${ip})` : `Smart TV Roku (${ip})`));
    return {
      id: `roku-${ip}`,
      name: displayName,
      type: 'roku',
      ip,
      port: Number(port) || 8060,
      location: `http://${ip}:${Number(port) || 8060}/`,
      lastSeen: Date.now()
    };
  }

  _mergeRokuDevice(ip, data) {
    const parsed = this.parseRokuXmlDevice(ip, data, 8060);
    if (!parsed) return;
    const prev = this.devices.get(ip);
    if (prev && (prev.type === 'samsung' || prev.type === 'lg' || prev.protocol === 'castv2' || prev.protocol === 'firetv-dial')) {
      prev.lastSeen = Date.now();
      return;
    }
    if (prev) {
      if (prev.dlnaLocation) parsed.dlnaLocation = prev.dlnaLocation;
      if (prev.dlnaControlUrl) parsed.dlnaControlUrl = prev.dlnaControlUrl;
      if (prev.dialUrl) parsed.dialUrl = prev.dialUrl;
      if (prev.isManual) parsed.isManual = true;
    }
    this.devices.set(ip, parsed);
  }

  fetchRokuDeviceInfo(ip, locationUrl) {
    try { if (locationUrl) new URL(locationUrl); } catch (e) {}
    this._readHttpResponse(`http://${ip}:8060/query/device-info`, { timeoutMs: 2800, maxBytes: 24000 })
      .then((res) => { if (res.ok && res.data) this._mergeRokuDevice(ip, res.data); })
      .catch(() => {});
  }

  fetchDlnaDeviceInfo(ip, locationUrl) {
    if (!locationUrl) return;
    this._readHttpResponse(locationUrl, { timeoutMs: 2800, maxBytes: 32768 }).then((res) => {
      if (!res.ok) return;
      const data = res.data || '';
      const friendlyNameMatch = data.match(/<friendlyName>([\s\S]*?)<\/friendlyName>/i);
      const name = friendlyNameMatch && friendlyNameMatch[1]
        ? String(friendlyNameMatch[1]).replace(/<[^>]+>/g, '').trim()
        : `Smart TV (${ip})`;

      const existing = this.devices.get(ip);
      // Preserva dispositivos especializados (Fire TV, Chromecast, Samsung, LG, Roku, AirPlay)
      // e anexa apenas o endpoint DLNA para fallback sem perder o protocolo principal.
      if (existing && existing.type && existing.type !== 'dlna') {
        existing.dlnaLocation = locationUrl;
        if (friendlyNameMatch && friendlyNameMatch[1] && !existing.name) {
          existing.name = name;
        }
        existing.lastSeen = Date.now();
        return;
      }

      this.devices.set(ip, {
        id: `dlna-${ip}`,
        name: name || `Smart TV (${ip})`,
        type: 'dlna',
        ip,
        location: locationUrl,
        dlnaLocation: locationUrl,
        lastSeen: Date.now()
      });
    }).catch(() => {});
  }

  _pruneAndRankDevices() {
    // Mantém dispositivos ativos por até 10 minutos
    const now = Date.now();
    for (const [ip, dev] of this.devices.entries()) {
      if (now - dev.lastSeen > 600000) {
        this.devices.delete(ip);
      }
    }
    const list = Array.from(this.devices.values());
    const castMod = getCastEnginePpl();
    if (castMod && typeof castMod.score_cast_device === 'function' && list.length > 1) {
      try {
        list.sort((a, b) => {
          const scoreDev = (d) => {
            const ageSec = Math.max(0, Math.floor((now - (d.lastSeen || now)) / 1000));
            const hasFriendly = Boolean(d.name && !/^Smart TV \(|^Chromecast \/ (?:Google|Android) TV \(/i.test(d.name));
            return Number(castMod.score_cast_device(mapDeviceTypeCode(d), hasFriendly, ageSec, Boolean(d.isManual))) || 0;
          };
          return scoreDev(b) - scoreDev(a);
        });
      } catch (e) {}
    }
    return list;
  }

  getDevices() {
    this.scanLocalSubnets();
    return this._pruneAndRankDevices();
  }

  async waitForDevices(timeoutMs = 2200) {
    this.scanLocalSubnets();
    this.scan();
    const wait = Math.max(0, Math.min(5000, Number(timeoutMs) || 0));
    if (wait > 0) {
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
    return this.getDevices();
  }

  probeRoku(ip) {
    this._readHttpResponse(`http://${ip}:8060/query/device-info`, { timeoutMs: 2000, maxBytes: 24000 })
      .then((res) => { if (res.ok && res.data) this._mergeRokuDevice(ip, res.data); })
      .catch(() => {});
  }

  // Extrai um ID de vídeo do YouTube (11 caracteres) de qualquer formato de URL/ID,
  // inclusive das rotas internas do app (/youtube?v=, /filmes?v=, /proxy?url=...).
  extractYouTubeId(raw) {
    let s = String(raw || '').trim();
    if (!s) return '';
    const mg = getMediaGuardPpl();
    if (mg && typeof mg.is_valid_youtube_id === 'function') {
      try { if (mg.is_valid_youtube_id(s)) return s; } catch (e) {}
    } else if (/^[a-zA-Z0-9_-]{11}$/.test(s)) {
      return s;
    }
    // Desembrulha URLs do proxy interno: /proxy?url=<url codificada>
    for (let i = 0; i < 3; i++) {
      const m = s.match(/[?&]url=([^&#]+)/);
      if (!m) break;
      try { s = decodeURIComponent(m[1]); } catch (e) { break; }
    }
    const patterns = [
      /[?&]v=([a-zA-Z0-9_-]{11})/,
      /embed\/([a-zA-Z0-9_-]{11})/,
      /shorts\/([a-zA-Z0-9_-]{11})/,
      /live\/([a-zA-Z0-9_-]{11})/,
      /youtu\.be\/([a-zA-Z0-9_-]{11})/,
      /[?&](?:videoId|video_id|vid)=([a-zA-Z0-9_-]{11})/
    ];
    for (const re of patterns) {
      const m = s.match(re);
      if (m) return m[1];
    }
    return '';
  }

  // Limpa o título capturado do navegador para virar uma busca no YouTube.
  cleanTitleForSearch(title) {
    let t = String(title || '').replace(/[🎬🌐🎵📺▶]/g, '').trim();
    if (!t) return '';
    const castMod = getCastEnginePpl();
    if (castMod && typeof castMod.is_placeholder_cast_title === 'function') {
      try { if (castMod.is_placeholder_cast_title(t)) return ''; } catch (e) {}
    } else if (/Carregue um vídeo|Aba Ativa|Nova aba|Vídeo em reprodução|Filmes Online$/i.test(t)) {
      return '';
    }
    t = t.replace(/grátis\s*\|\s*pluto.*$/i, '').replace(/\|\s*pluto.*$/i, '').trim();
    t = t.replace(/\s*[-|–]\s*(YouTube|Papaléguas|BaixaTube|Pluto TV)\s*$/i, '').trim();
    t = t.replace(/^(?:assistir|ver)\s+/i, '').trim();
    if (/^https?:\/\//i.test(t)) return '';
    return t;
  }

  async _resolveCastPayload(targetUrl, title = '', options = {}) {
    const url = String(targetUrl || '').trim();
    const rawTitle = String(title || '').replace(/[🎬🌐🎵📺▶]/g, '').trim() || 'Papaléguas';
    const serverPort = Number((options && options.serverPort) || process.env.PORT || 8080) || 8080;
    const lanIp = this.getPrimaryLanIpv4();
    const lanOrigin = lanIp ? `http://${lanIp}:${serverPort}` : 'https://papaleguas.app';

    const rewriteForLanTv = (candidateUrl) => {
      const s = String(candidateUrl || '').trim();
      if (!s || /^blob:/i.test(s)) return '';
      if (s.startsWith('/')) return lanOrigin + s;
      if (lanIp && /^https?:\/\/(?:www\.)?papaleguas\.app(?::\d+)?/i.test(s)) {
        return s.replace(/^https?:\/\/(?:www\.)?papaleguas\.app(?::\d+)?/i, lanOrigin);
      }
      return s.replace(/^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?/i, lanOrigin);
    };

    const inferContentType = (u, explicit) => {
      if (explicit) return String(explicit);
      const low = String(u || '').toLowerCase();
      if (low.includes('.m3u8')) return 'application/x-mpegurl';
      if (low.includes('/api/stream-audio') || low.includes('.mp3')) return 'audio/mpeg';
      if (low.includes('.m4a') || low.includes('.aac')) return 'audio/mp4';
      if (low.includes('.webm')) return 'video/webm';
      return 'video/mp4';
    };

    let directId = this.extractYouTubeId(url) || this.extractYouTubeId(title);
    const isDirectMediaUrl = /^https?:\/\/.+\.(?:mp4|m3u8|webm|mp3|m4a)(?:[?#]|$)|\/api\/stream-(?:video|audio)/i.test(url);
    let castStreamUrl = rewriteForLanTv(options && options.streamUrl) || rewriteForLanTv(isDirectMediaUrl ? url : '');

    if (!directId && !castStreamUrl) {
      const cleanTitle = this.cleanTitleForSearch(title);
      if (cleanTitle) directId = await this.resolveYouTubeVideoId(cleanTitle);
    }
    if (!castStreamUrl && directId) {
      castStreamUrl = `${lanOrigin}/api/stream-video?v=${encodeURIComponent(directId)}`;
    }
    const coverUrl = directId ? `https://i.ytimg.com/vi/${encodeURIComponent(directId)}/hqdefault.jpg` : '';
    const contentType = inferContentType(castStreamUrl, options && options.contentType);
    return { url, rawTitle, directId, castStreamUrl, contentType, coverUrl, lanOrigin };
  }

  // Inicia YouTube em TVs Samsung Tizen via REST API local (porta 8001)
  async castViaSamsungTizen(ip, port = 8001) {
    const res = await this._sendHttpAction({
      hostname: ip,
      port: Number(port) || 8001,
      path: '/api/v2/applications/111299001912',
      method: 'POST',
      headers: { 'Content-Length': 0 }
    }, null, { timeoutMs: 3000 });
    return { success: Boolean(res.ok), statusCode: res.statusCode, timeout: res.timeout, error: res.error };
  }

  // Transmissão direta HTTP AirPlay (/play) para mídia direta (MP4 / HLS / MP3)
  async castViaAirPlay(ip, mediaUrl, port = 7000) {
    if (!mediaUrl) return { success: false, error: 'URL de mídia ausente para AirPlay' };
    const buf = Buffer.from(`Content-Location: ${mediaUrl}\nStart-Position: 0\n`, 'utf8');
    const res = await this._sendHttpAction({
      hostname: ip,
      port: Number(port) || 7000,
      path: '/play',
      method: 'POST',
      headers: {
        'Content-Type': 'text/parameters',
        'User-Agent': 'MediaControl/1.0',
        'Content-Length': buf.length
      }
    }, buf, { timeoutMs: 4000 });
    return { success: Boolean(res.ok), statusCode: res.statusCode, timeout: res.timeout, error: res.error };
  }

  // Transmissão para a TV: Roku (837), Chromecast real via CastV2 TLS (porta 8009), Fire TV / DIAL, Samsung, LG, AirPlay e DLNA.
  async castToDevice(deviceId, targetUrl, title = '', options = {}) {
    const device = Array.from(this.devices.values()).find(d => d.id === deviceId || d.ip === deviceId);
    if (!device) return { success: false, error: 'Dispositivo não encontrado' };

    if (device.type === 'roku') {
      const YT = '837'; // 837 = YouTube no Roku
      const url = String(targetUrl || '');
      const lower = (url + ' ' + String(title || '')).toLowerCase();

      // 1) Já é um vídeo do YouTube (URL, embed, ID puro ou rota interna do app)
      const directId = this.extractYouTubeId(url) || this.extractYouTubeId(title);
      if (directId) {
        return this.launchRokuApp(device, YT, directId);
      }

      // 2) Temos um título legível: procura o vídeo correspondente no YouTube
      const cleanTitle = this.cleanTitleForSearch(title);
        if (cleanTitle) {
        const isMovie = lower.includes('/filmes') || lower.includes('pluto.tv') || lower.includes('filme');
        const query = isMovie ? `${cleanTitle} filme completo dublado` : cleanTitle;
        const videoId = await this.resolveYouTubeVideoId(query);
          if (videoId) {
          return this.launchRokuApp(device, YT, videoId);
        }
      }

      // 3) Canal ao vivo / stream: procura a transmissão oficial no YouTube
      const isHttp = /^https?:\/\//i.test(url);
      const isLiveStream = lower.includes('.m3u8') || lower.includes('live') || lower.includes('tv');
      if (isLiveStream || (url && !isHttp)) {
        let searchTitle = url.replace(/\(http[^)]+\)/gi, '').trim();
        let pplChannel = '';
        const castMod = getCastEnginePpl();
        if (castMod && typeof castMod.classify_live_tv_channel === 'function') {
          try { pplChannel = String(castMod.classify_live_tv_channel(lower) || '').trim(); } catch (e) {}
        }
        if (pplChannel) {
          searchTitle = pplChannel;
        } else if (lower.includes('ufc') || lower.includes('combate') || lower.includes('fight')) searchTitle = 'UFC Ao Vivo Combate';
        else if (lower.includes('sbt')) searchTitle = 'SBT Ao Vivo';
        else if (lower.includes('record')) searchTitle = 'Record News Ao Vivo';
        else if (lower.includes('band')) searchTitle = 'Band Ao Vivo';
        else if (lower.includes('jovem')) searchTitle = 'Jovem Pan News Ao Vivo';
        else if (lower.includes('cultura')) searchTitle = 'TV Cultura Ao Vivo';
        else if (lower.includes('globo')) searchTitle = 'Globo Ao Vivo';
        else if (lower.includes('tnt')) searchTitle = 'TNT Brasil Filmes';
        else if (lower.includes('space')) searchTitle = 'Space Filmes Acao';
        else if (lower.includes('sony')) searchTitle = 'Sony Movies Filmes';
        else if (lower.includes('woohoo')) searchTitle = 'Woohoo Esportes';
        else if (lower.includes('tim_bum') || lower.includes('ratimbum')) searchTitle = 'TV Ra Tim Bum';

        if (searchTitle && !/^https?:\/\//i.test(searchTitle)) {
        const videoId = await this.resolveYouTubeVideoId(searchTitle);
        if (videoId) {
            return this.launchRokuApp(device, YT, videoId);
          }
        }
      }

      // 4) Último recurso: abre o app do YouTube na TV (sem conteúdo específico)
      const res = await this.launchRokuApp(device, YT);
      if (res && res.success) {
        res.message = `YouTube aberto em ${device.name}. Não foi possível identificar o vídeo exato; escolha na TV ou transmita a partir do BaixaTube.`;
      }
      return res;
    }

    if (device.type === 'chromecast') {
      const { rawTitle, directId, castStreamUrl, contentType, coverUrl } = await this._resolveCastPayload(targetUrl, title, options);

      // 1) Verifica se o aparelho fala CastV2 TLS real (porta 8009: Chromecast, Google TV, Android TV, Mi Box)
      const isRealCastV2 = device.protocol === 'castv2'
        || (device.protocol !== 'firetv-dial' && await this.probeCastV2(device.ip, 1100));

      if (isRealCastV2) {
        device.protocol = 'castv2';
        let lastErr = '';
        if (castStreamUrl) {
          const v2Res = await this.castViaCastV2(device.ip, castStreamUrl, contentType, rawTitle, coverUrl);
          if (v2Res && v2Res.success) {
            return {
              success: true,
              protocol: 'castv2',
              message: `Transmitindo "${rawTitle}" no ${device.name} via Chromecast!`
            };
          }
          lastErr = (v2Res && v2Res.error) || '';
        }
        // Fallback: DIAL (app nativo do YouTube, respeitando dialUrl descoberto)
        if (directId) {
          const dialBases = Array.from(new Set([
            device.dialUrl,
            `http://${device.ip}:8008/apps/`
          ].filter(Boolean)));
          for (const base of dialBases) {
            const dialRes = await this.castViaDial(base, directId);
            if (dialRes && dialRes.success) {
              return { success: true, protocol: 'dial', message: `Transmitido para ${device.name}!` };
            }
          }
        }
        // Fallback DLNA caso CastV2/DIAL falhem e a TV anuncie AVTransport
        if (castStreamUrl && device.dlnaLocation) {
          const dlnaRes = await this.castViaDlna(device, castStreamUrl, contentType, rawTitle);
          if (dlnaRes && dlnaRes.success) return dlnaRes;
        }
        return {
          success: false,
          error: `Não foi possível iniciar a reprodução no ${device.name}${lastErr ? ` (${lastErr})` : ''}. Verifique se o Chromecast está ligado no mesmo Wi-Fi.`
        };
      }

      // 2) Dispositivos DIAL (Amazon Fire TV Stick porta 8009, Smart TVs DIAL porta 8008)
      let dialVideoId = directId;
      let triedDlna = false;
      if (!dialVideoId && castStreamUrl) {
        triedDlna = true;
        const dlnaDirect = await this.castViaDlna(device, castStreamUrl, contentType, rawTitle);
        if (dlnaDirect && dlnaDirect.success) return dlnaDirect;
      }
      if (!dialVideoId) {
        const cleanTitle = this.cleanTitleForSearch(rawTitle);
        if (cleanTitle) dialVideoId = await this.resolveYouTubeVideoId(cleanTitle);
      }
      const hasMediaIntent = Boolean(directId || castStreamUrl || this.cleanTitleForSearch(rawTitle));
      if (!dialVideoId && hasMediaIntent) {
        return {
          success: false,
          error: `${device.name} (DIAL) não suporta este formato diretamente sem vídeo YouTube ou serviço DLNA ativo.`
        };
      }
      const dialBases = Array.from(new Set([
        device.dialUrl,
        `http://${device.ip}:8009/apps/`,
        `http://${device.ip}:8008/apps/`
      ].filter(Boolean)));
      let saw403 = false;
      for (const base of dialBases) {
        const dialRes = await this.castViaDial(base, dialVideoId);
        if (dialRes && dialRes.success) {
          return {
            success: true,
            protocol: 'dial',
            message: `Transmitido para ${device.name}!`
          };
        }
        if (dialRes && dialRes.statusCode === 403) saw403 = true;
      }
      if (saw403 || device.protocol === 'firetv-dial') {
        // Tenta fallback UPnP / DLNA AVTransport antes de desistir
        if (castStreamUrl && !triedDlna) {
          const dlnaTry = await this.castViaDlna(device, castStreamUrl, contentType, rawTitle);
          if (dlnaTry && dlnaTry.success) return dlnaTry;
        }
        return {
          success: false,
          error: `${device.name} está com DIAL protegido (403). No APK toque em "Espelhamento de Tela (Smart View)" ou abra o YouTube na TV › Configurações › Vincular com código da TV (youtube.com/pair).`
        };
      }
      return {
        success: false,
        error: `Não foi possível conectar ao Chromecast em ${device.ip}. Confirme o IP nas configurações de Wi-Fi da TV.`
      };
    }

    if (device.type === 'samsung') {
      const { rawTitle, directId, castStreamUrl, contentType } = await this._resolveCastPayload(targetUrl, title, options);
      // 1) Tenta DIAL (porta 8008 ou ws/apps) se houver vídeo YouTube identificado
      if (directId) {
        const dialBases = Array.from(new Set([
          device.dialUrl,
          `http://${device.ip}:8008/apps/`,
          `http://${device.ip}:8001/ws/apps/`
        ].filter(Boolean)));
        for (const base of dialBases) {
          const dialRes = await this.castViaDial(base, directId);
          if (dialRes && dialRes.success) {
            return { success: true, protocol: 'samsung-dial', message: `Transmitindo "${rawTitle}" na ${device.name}!` };
          }
        }
      }
      // 2) Tenta DLNA AVTransport (Samsung Tizen expõe :9197/dmr e :7676/smp_2_)
      if (castStreamUrl) {
        const dlnaRes = await this.castViaDlna(device, castStreamUrl, contentType, rawTitle);
        if (dlnaRes && dlnaRes.success) return dlnaRes;
      }
      // 3) Tenta abrir o app YouTube via REST Tizen (:8001/api/v2/applications/111299001912)
      const tizenRes = await this.castViaSamsungTizen(device.ip, device.port || 8001);
      if (tizenRes && tizenRes.success) {
        return {
          success: true,
          protocol: 'samsung-tizen',
          message: `YouTube aberto na ${device.name}. Se o vídeo não iniciar sozinho, use "Código da TV (youtube.com/pair)".`
        };
      }
      return {
        success: false,
        error: `${device.name} exige pareamento ou bloqueou reprodução direta. Abra o YouTube na TV › Configurações › Vincular com código da TV (youtube.com/pair).`
      };
    }

    if (device.type === 'lg') {
      const { rawTitle, directId, castStreamUrl, contentType } = await this._resolveCastPayload(targetUrl, title, options);
      if (castStreamUrl) {
        const dlnaRes = await this.castViaDlna(device, castStreamUrl, contentType, rawTitle);
        if (dlnaRes && dlnaRes.success) return dlnaRes;
      }
      if (directId) {
        const dialBases = Array.from(new Set([device.dialUrl, `http://${device.ip}:8008/apps/`].filter(Boolean)));
        for (const base of dialBases) {
          const dialRes = await this.castViaDial(base, directId);
          if (dialRes && dialRes.success) {
            return { success: true, protocol: 'lg-dial', message: `Transmitindo "${rawTitle}" na ${device.name}!` };
          }
        }
      }
      return {
        success: false,
        error: `${device.name} exige pareamento webOS ou DLNA ativo. Abra o YouTube na TV › Configurações › Vincular com código da TV (youtube.com/pair).`
      };
    }

    if (device.type === 'airplay') {
      const { rawTitle, castStreamUrl } = await this._resolveCastPayload(targetUrl, title, options);
      if (castStreamUrl) {
        const apRes = await this.castViaAirPlay(device.ip, castStreamUrl, device.port || 7000);
        if (apRes && apRes.success) {
          return { success: true, protocol: 'airplay', message: `Transmitindo "${rawTitle}" via AirPlay em ${device.name}!` };
        }
        if (apRes && (apRes.statusCode === 401 || apRes.statusCode === 403)) {
          return {
            success: false,
            error: `${device.name} exige autenticação AirPlay 2 (PIN/Apple Home). Use o AirPlay do iPhone/Mac ou "Código da TV (youtube.com/pair)".`
          };
        }
      }
      return {
        success: false,
        error: `Não foi possível enviar mídia direta para ${device.name} via AirPlay. Use o botão Apple AirPlay no iOS/Mac ou "Código da TV (youtube.com/pair)".`
      };
    }

    if (device.type === 'dlna') {
      const { rawTitle, directId, castStreamUrl, contentType } = await this._resolveCastPayload(targetUrl, title, options);
      if (castStreamUrl) {
        const dlnaRes = await this.castViaDlna(device, castStreamUrl, contentType, rawTitle);
        if (dlnaRes && dlnaRes.success) return dlnaRes;
      }
      if (directId) {
        const dialRes = await this.castViaDial(`http://${device.ip}:8008/apps/`, directId);
        if (dialRes && dialRes.success) {
          return { success: true, protocol: 'dial', message: `Transmitido para ${device.name}!` };
        }
      }
      return {
        success: false,
        error: `Não foi possível iniciar reprodução DLNA em ${device.name}. Verifique se a TV está na tela inicial.`
      };
    }

    return { success: true, message: `Conectado ao dispositivo ${device.name}` };
  }

  castViaDlna(device, mediaUrl, contentType = 'video/mp4', title = 'Papaléguas') {
    const fetchXml = async (u) => {
      const res = await this._readHttpResponse(u, { timeoutMs: 2200, maxBytes: 65536 });
      return res.ok ? res.data : '';
    };

    const extractControlUrl = (xml, baseLoc) => {
      if (!xml) return null;
      let baseHost = '';
      try { baseHost = new URL(baseLoc).hostname; } catch (e) { return null; }
      const svcRegex = /<(?:\w+:)?service\b[^>]*>([\s\S]*?)<\/(?:\w+:)?service>/gi;
      let m;
      while ((m = svcRegex.exec(xml)) !== null) {
        const block = m[1];
        const verMatch = block.match(/urn:schemas-upnp-org:service:AVTransport:(1|2)\b/i);
        if (!verMatch) continue;
        const ctrlMatch = block.match(/<(?:\w+:)?controlURL\b[^>]*>([^<]+)<\/(?:\w+:)?controlURL>/i);
        if (!ctrlMatch || !ctrlMatch[1]) continue;
        const rawCtrl = ctrlMatch[1].trim().replace(/&amp;/g, '&');
        try {
          const resolved = new URL(rawCtrl, baseLoc);
          if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') continue;
          if (resolved.hostname !== baseHost && !this.isValidLanIp(resolved.hostname)) continue;
          return { url: resolved.href, serviceVersion: verMatch[1] };
        } catch (e) {}
      }
      return null;
    };

    const sendSoap = async (controlUrl, action, bodyXml, serviceVersion = '1') => {
      try {
        const parsed = new URL(controlUrl);
        const useHttps = parsed.protocol === 'https:';
        const buf = Buffer.from(bodyXml, 'utf8');
        const res = await this._sendHttpAction({
          hostname: parsed.hostname,
          port: parseInt(parsed.port, 10) || (useHttps ? 443 : 80),
          path: parsed.pathname + (parsed.search || ''),
          method: 'POST',
          headers: {
            'Content-Type': 'text/xml; charset="utf-8"',
            'SOAPAction': `"urn:schemas-upnp-org:service:AVTransport:${serviceVersion}#${action}"`,
            'Content-Length': buf.length
          }
        }, buf, { useHttps, timeoutMs: 3500 });
        return Boolean(res.ok);
      } catch (e) {
        return false;
      }
    };

    const escXml = (s) => String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

    const discoverControlUrl = async () => {
      const primary = Array.from(new Set([
        device && device.dlnaLocation,
        device && device.location
      ].filter(Boolean)));
      const fallbacks = (device && device.ip)
        ? Array.from(new Set([
            `http://${device.ip}:49152/description.xml`,
            `http://${device.ip}:7676/smp_2_`,
            `http://${device.ip}:9197/dmr`,
            `http://${device.ip}:1400/xml/device_description.xml`,
            `http://${device.ip}:60000/upnp/dev/dd.xml`
          ].filter((u) => !primary.includes(u))))
        : [];

      const probeBatch = async (locs) => {
        if (!locs.length) return null;
        const results = await Promise.all(locs.map(async (loc) => {
          const xml = await fetchXml(loc);
          const ctrlInfo = extractControlUrl(xml, loc);
          return ctrlInfo ? { loc, ctrl: ctrlInfo.url, serviceVersion: ctrlInfo.serviceVersion } : null;
        }));
        return results.find(Boolean) || null;
      };

      const found = (await probeBatch(primary)) || (await probeBatch(fallbacks));
      if (found && device && typeof device === 'object') {
        device.dlnaControlUrl = found.ctrl;
        device.dlnaServiceVersion = found.serviceVersion;
        if (!device.dlnaLocation) device.dlnaLocation = found.loc;
      }
      return found ? { ctrl: found.ctrl, serviceVersion: found.serviceVersion } : null;
    };

    return (async () => {
      let usedCachedControlUrl = Boolean(device && device.dlnaControlUrl);
      let controlUrl = usedCachedControlUrl ? String(device.dlnaControlUrl) : '';
      let serviceVersion = (device && device.dlnaServiceVersion) || '1';
      if (!controlUrl) {
        const discovered = await discoverControlUrl();
        if (discovered) {
          controlUrl = discovered.ctrl;
          serviceVersion = discovered.serviceVersion || '1';
        }
      }
      if (!controlUrl) return { success: false, error: 'Serviço DLNA AVTransport não encontrado' };

      const isAudio = String(contentType || '').startsWith('audio/');
      const upnpClass = isAudio ? 'object.item.audioItem.musicTrack' : 'object.item.videoItem';
      const didl = `<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/"><item id="0" parentID="-1" restricted="1"><dc:title>${escXml(title)}</dc:title><upnp:class>${upnpClass}</upnp:class><res protocolInfo="http-get:*:${escXml(contentType)}:*">${escXml(mediaUrl)}</res></item></DIDL-Lite>`;
      const buildSoapEnvelopes = (ver) => {
        const urn = `urn:schemas-upnp-org:service:AVTransport:${ver}`;
        return {
          stopXml: `<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:Stop xmlns:u="${urn}"><InstanceID>0</InstanceID></u:Stop></s:Body></s:Envelope>`,
          setUriXml: `<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:SetAVTransportURI xmlns:u="${urn}"><InstanceID>0</InstanceID><CurrentURI>${escXml(mediaUrl)}</CurrentURI><CurrentURIMetaData>${escXml(didl)}</CurrentURIMetaData></u:SetAVTransportURI></s:Body></s:Envelope>`,
          playXml: `<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:Play xmlns:u="${urn}"><InstanceID>0</InstanceID><Speed>1</Speed></u:Play></s:Body></s:Envelope>`
        };
      };

      let { stopXml, setUriXml, playXml } = buildSoapEnvelopes(serviceVersion);

      const sendStopAndSetUri = async (targetCtrl, ver, envelopes) => {
        // Muitas Smart TVs (Samsung/LG/TCL/Fire TV) recusam SetAVTransportURI enquanto outro vídeo está tocando.
        await sendSoap(targetCtrl, 'Stop', envelopes.stopXml, ver);
        let ok = await sendSoap(targetCtrl, 'SetAVTransportURI', envelopes.setUriXml, ver);
        if (!ok) {
          await new Promise((r) => setTimeout(r, 350));
          ok = await sendSoap(targetCtrl, 'SetAVTransportURI', envelopes.setUriXml, ver);
        }
        return ok;
      };

      let okSet = await sendStopAndSetUri(controlUrl, serviceVersion, { stopXml, setUriXml });
      if (!okSet && usedCachedControlUrl) {
        // Endpoint cacheado pode ter mudado após reboot da TV: invalida cache e re-descobre.
        if (device && typeof device === 'object') {
          delete device.dlnaControlUrl;
          delete device.dlnaServiceVersion;
        }
        const fresh = await discoverControlUrl();
        if (fresh && fresh.ctrl && fresh.ctrl !== controlUrl) {
          controlUrl = fresh.ctrl;
          serviceVersion = fresh.serviceVersion || '1';
          ({ stopXml, setUriXml, playXml } = buildSoapEnvelopes(serviceVersion));
          okSet = await sendStopAndSetUri(controlUrl, serviceVersion, { stopXml, setUriXml });
        }
      }
      if (!okSet) return { success: false, error: 'TV recusou SetAVTransportURI DLNA' };
      const okPlay = await sendSoap(controlUrl, 'Play', playXml, serviceVersion);
      if (!okPlay) return { success: false, error: 'TV recusou comando Play DLNA' };
      return {
        success: true,
        protocol: 'dlna',
        message: `Transmitindo "${title}" em ${device.name} via DLNA!`
      };
    })();
  }

  castViaCastV2(ip, mediaUrl, contentType = 'video/mp4', title = 'Papaléguas', coverUrl = '') {
    if (!this._activeCastClients) this._activeCastClients = new Map();
    const prevClient = this._activeCastClients.get(ip);
    if (prevClient) {
      try { prevClient.close(); } catch (e) {}
      this._activeCastClients.delete(ip);
    }
    return new Promise((resolve) => {
      let done = false;
      let client = null;
      const closeClient = () => {
        if (this._activeCastClients && this._activeCastClients.get(ip) === client) {
          this._activeCastClients.delete(ip);
        }
        try { if (client) client.close(); } catch (e) {}
      };
      const finish = (res) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(res);
      };
      const timer = setTimeout(() => {
        closeClient();
        finish({ success: false, error: 'Tempo esgotado conectando ao Chromecast (porta 8009)' });
      }, 11500);

      try {
        const { Client, DefaultMediaReceiver } = require('castv2-client');
        client = new Client();
        this._activeCastClients.set(ip, client);
        client.on('error', (err) => {
          closeClient();
          finish({ success: false, error: (err && err.message) || 'Erro CastV2' });
        });

        const isLive = String(contentType || '').toLowerCase().includes('mpegurl') && !String(mediaUrl || '').includes('/api/stream-video');
        const media = {
          contentId: mediaUrl,
          contentType: contentType || 'video/mp4',
          streamType: isLive ? 'LIVE' : 'BUFFERED',
          metadata: {
            type: 0,
            metadataType: 0,
            title: String(title || 'Papaléguas').slice(0, 120),
            images: coverUrl ? [{ url: coverUrl }] : []
          }
        };

        const loadOnPlayer = (player, onFail) => {
          player.load(media, { autoplay: true }, (loadErr) => {
            if (loadErr) {
              if (onFail) return onFail(loadErr);
              setTimeout(closeClient, 400);
              return finish({ success: false, error: (loadErr && loadErr.message) || 'Falha ao carregar mídia no Chromecast' });
            }
            // Fecha o socket de controle após o Chromecast confirmar carregamento (a TV continua reproduzindo normalmente)
            setTimeout(closeClient, 1200);
            finish({ success: true });
          });
        };

        const launchAndLoad = () => {
          if (done) return closeClient();
          client.launch(DefaultMediaReceiver, (launchErr, player) => {
            if (done) return closeClient();
            if (launchErr || !player) {
              closeClient();
              return finish({ success: false, error: (launchErr && launchErr.message) || 'Falha ao abrir DefaultMediaReceiver' });
            }
            loadOnPlayer(player);
          });
        };

        const stopThenLaunch = (session) => {
          if (typeof client.stop === 'function' && session) {
            try {
              client.stop(session, () => {
                setTimeout(() => { if (!done) launchAndLoad(); }, 350);
              });
              return;
            } catch (e) {}
          }
          launchAndLoad();
        };

        client.connect(ip, () => {
          if (done) return closeClient();
          if (typeof client.getSessions === 'function') {
            client.getSessions((sessErr, sessions) => {
              if (done) return;
              const list = (!sessErr && Array.isArray(sessions)) ? sessions : [];
              const activeMedia = list.find((s) => s && s.appId === DefaultMediaReceiver.APP_ID);
              if (activeMedia && typeof client.join === 'function') {
                // Troca instantânea reaproveitando a sessão já ativa do DefaultMediaReceiver!
                client.join(activeMedia, DefaultMediaReceiver, (joinErr, player) => {
                  if (done) return;
                  if (joinErr || !player) return stopThenLaunch(activeMedia);
                  loadOnPlayer(player, () => stopThenLaunch(activeMedia));
                });
                return;
              }
              const otherApp = list.find((s) => s && s.appId && s.appId !== 'E8C28D3C'); // ignora Backdrop
              if (otherApp) return stopThenLaunch(otherApp);
              launchAndLoad();
            });
            return;
          }
          launchAndLoad();
        });
      } catch (e) {
        closeClient();
        finish({ success: false, error: e && e.message ? e.message : 'Erro interno CastV2' });
      }
    });
  }

  bindYoutubeLoungeAndPlay(pairingCode, videoId, dialAppUrl = '') {
    if ((!pairingCode && !dialAppUrl) || !videoId) return Promise.resolve(false);
    if (!this._loungeBindGen) this._loungeBindGen = new Map();
    let bindKey = `pair:${pairingCode}`;
    if (dialAppUrl) {
      try { bindKey = `host:${new URL(dialAppUrl).host}`; } catch (e) { bindKey = `url:${dialAppUrl}`; }
    }
    const gen = (this._loungeBindGen.get(bindKey) || 0) + 1;
    this._loungeBindGen.set(bindKey, gen);
    const isSuperseded = () => Boolean(this._loungeBindGen && this._loungeBindGen.get(bindKey) !== gen);
    const deadline = Date.now() + 22000;
    const directAgent = new https.Agent({ keepAlive: false });
    const getJson = async (u) => {
      const res = await this._readHttpResponse(u, {
        useHttps: true,
        agent: directAgent,
        timeoutMs: 3500,
        maxBytes: 32768,
        checkStatus: false,
        headers: { 'User-Agent': 'Mozilla/5.0' }
      });
      if (!res.data) return null;
      try { return JSON.parse(res.data); } catch (e) { return null; }
    };
    const getDialScreenId = async (u) => {
      if (!u) return '';
      try {
        const parsed = new URL(u);
        const useHttps = parsed.protocol === 'https:';
        const res = await this._readHttpResponse({
          hostname: parsed.hostname,
          port: parseInt(parsed.port, 10) || (useHttps ? 443 : 8008),
          path: parsed.pathname + (parsed.search || '')
        }, {
          useHttps,
          rejectUnauthorized: false,
          timeoutMs: 2200,
          maxBytes: 16384,
          checkStatus: false,
          headers: { 'Origin': 'https://www.youtube.com' }
        });
        const m = (res.data || '').match(/<screenId>([^<]+)<\/screenId>/i);
        return m ? m[1].trim() : '';
      } catch (e) {
        return '';
      }
    };
    const postFormText = (u, bodyStr) => new Promise((resolve) => {
      let done = false;
      let rq = null;
      let hardTimer = null;
      const finish = (v) => {
        if (done) return;
        done = true;
        if (hardTimer) { clearTimeout(hardTimer); hardTimer = null; }
        resolve(v);
      };
      hardTimer = setTimeout(() => {
        try { if (rq) rq.destroy(); } catch (e) {}
        finish({ ok: false, status: 0, text: '' });
      }, 5500);
      if (typeof hardTimer.unref === 'function') hardTimer.unref();
      try {
        const parsed = new URL(u);
        const buf = Buffer.from(bodyStr, 'utf8');
        rq = https.request({
          hostname: parsed.hostname,
          port: 443,
          path: parsed.pathname + (parsed.search || ''),
          method: 'POST',
          agent: directAgent,
          timeout: 4500,
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8',
            'Origin': 'https://www.youtube.com',
            'User-Agent': 'Mozilla/5.0',
            'Content-Length': buf.length
          }
        }, (rs) => {
          let d = '';
          const ok = rs.statusCode >= 200 && rs.statusCode < 300;
          rs.on('data', (c) => {
            if (done) return;
            d += c;
            if (d.length >= 65536) {
              finish({ ok, status: rs.statusCode, text: d.slice(0, 65536) });
              try { rs.destroy(); } catch (e) {}
            }
          });
          rs.on('end', () => finish({ ok, status: rs.statusCode, text: d }));
          rs.on('close', () => finish({ ok, status: rs.statusCode, text: d }));
          rs.on('error', () => finish({ ok: false, status: rs.statusCode || 0, text: d }));
        });
        rq.on('error', () => finish({ ok: false, status: 0, text: '' }));
        rq.on('timeout', () => { try { rq.destroy(); } catch (e) {} finish({ ok: false, status: 0, text: '' }); });
        rq.write(buf);
        rq.end();
      } catch (e) { finish({ ok: false, status: 0, text: '' }); }
    });
    return (async () => {
      try {
        let loungeToken = '';
        for (let i = 0; i < 14; i++) {
          if (isSuperseded() || Date.now() >= deadline) return false;
          await new Promise((r) => setTimeout(r, i === 0 ? 1200 : 950));
          if (isSuperseded() || Date.now() >= deadline) return false;
          if (pairingCode) {
            const res = await getJson(`https://www.youtube.com/api/lounge/pairing/get_screen?pairing_code=${encodeURIComponent(pairingCode)}`);
            if (isSuperseded()) return false;
            if (res && res.screen && res.screen.loungeToken) {
              loungeToken = res.screen.loungeToken;
              break;
            }
          }
          if (dialAppUrl) {
            const sid = await getDialScreenId(dialAppUrl);
            if (isSuperseded()) return false;
            if (sid) {
              const batch = await postFormText('https://www.youtube.com/api/lounge/pairing/get_lounge_token_batch', `screen_ids=${encodeURIComponent(sid)}`);
              if (isSuperseded()) return false;
              if (batch && batch.ok && batch.text) {
                try {
                  const parsed = JSON.parse(batch.text);
                  const scr = parsed && Array.isArray(parsed.screens) && parsed.screens[0];
                  if (scr && scr.loungeToken) {
                    loungeToken = scr.loungeToken;
                    break;
                  }
                } catch (e) {}
              }
            }
          }
        }
        if (!loungeToken || isSuperseded()) return false;
        const baseQs = `device=REMOTE_CONTROL&id=papaleguas&name=Papaleguas&app=youtube-desktop&mdx-version=3&loungeIdToken=${encodeURIComponent(loungeToken)}&VER=8&v=2&CVER=1`;
        // Passo 1: Handshake Lounge MDX (obtém SID + gsessionid) e envia setPlaylist
        const cmdBody = `count=1&ofs=0&req0__sc=setPlaylist&req0_videoId=${encodeURIComponent(videoId)}&req0_currentTime=0&req0_currentIndex=0`;
        const step1 = await postFormText(`https://www.youtube.com/api/lounge/bc/bind?${baseQs}&RID=1`, cmdBody);
        if (isSuperseded()) return false;
        if (step1 && step1.text) {
          const sidMatch = step1.text.match(/\["c","([^"]+)"/);
          const gsessMatch = step1.text.match(/\["S","([^"]+)"/);
          if (sidMatch && sidMatch[1]) {
            const sid = sidMatch[1];
            const gsess = (gsessMatch && gsessMatch[1]) ? `&gsessionid=${encodeURIComponent(gsessMatch[1])}` : '';
            const step2 = await postFormText(
              `https://www.youtube.com/api/lounge/bc/bind?${baseQs}&SID=${encodeURIComponent(sid)}${gsess}&RID=2&AID=1`,
              cmdBody
            );
            if (step2 && step2.ok) return true;
          }
        }
        return Boolean(step1 && step1.ok);
      } finally {
        if (this._loungeBindGen && this._loungeBindGen.get(bindKey) === gen) {
          this._loungeBindGen.delete(bindKey);
        }
        try { directAgent.destroy(); } catch (e) {}
      }
    })().catch(() => false);
  }

  castViaDial(dialBaseUrl, videoId = '') {
    const getDialAppRunUrl = async (appUrl) => {
      try {
        const u = new URL(appUrl);
        const useHttps = u.protocol === 'https:';
        const res = await this._readHttpResponse({
          hostname: u.hostname,
          port: parseInt(u.port, 10) || (useHttps ? 443 : 8008),
          path: u.pathname + (u.search || '')
        }, {
          useHttps,
          rejectUnauthorized: false,
          timeoutMs: 1200,
          maxBytes: 16384,
          headers: { 'Origin': 'https://www.youtube.com' }
        });
        if (!res.ok || !res.data) return '';
        const xml = res.data;
        if (!/<state>\s*running\s*<\/state>/i.test(xml)) return '';
        const linkM = xml.match(/<link[^>]*rel=["']run["'][^>]*href=["']([^"']+)["']/i)
          || xml.match(/<link[^>]*href=["']([^"']+)["'][^>]*rel=["']run["']/i);
        if (!linkM || !linkM[1]) return `${appUrl.replace(/\/$/, '')}/run`;
        try { return new URL(linkM[1].trim(), appUrl).href; } catch (e) { return ''; }
      } catch (e) {
        return '';
      }
    };

    const deleteDialRun = async (runUrl, baseHost) => {
      if (!runUrl || !this._isAllowedSsdpLocation(runUrl, baseHost)) return false;
      try {
        const u = new URL(runUrl);
        const useHttps = u.protocol === 'https:';
        const reqOpts = {
          hostname: u.hostname,
          port: parseInt(u.port, 10) || (useHttps ? 443 : 8008),
          path: u.pathname + (u.search || ''),
          method: 'DELETE',
          headers: { 'Origin': 'https://www.youtube.com' }
        };
        if (useHttps) reqOpts.rejectUnauthorized = false;
        const res = await this._sendHttpAction(reqOpts, null, { useHttps, timeoutMs: 1800 });
        return Boolean(res.ok);
      } catch (e) { return false; }
    };

    return new Promise((resolve) => {
      let done = false;
      let hardTimer = null;
      const finish = (res) => {
        if (done) return;
        done = true;
        if (hardTimer) { clearTimeout(hardTimer); hardTimer = null; }
        resolve(res);
      };
      hardTimer = setTimeout(() => {
        finish({ success: false, timeout: true });
      }, 6000);
      if (typeof hardTimer.unref === 'function') hardTimer.unref();

      (async () => {
        try {
          const crypto = require('crypto');
          const cleanBase = String(dialBaseUrl || '').endsWith('/') ? String(dialBaseUrl) : `${dialBaseUrl}/`;
          const target = new URL('YouTube', cleanBase);
          const useHttps = target.protocol === 'https:';
          // Se o YouTube já estiver rodando na TV, encerra a instância anterior para o novo vídeo realmente abrir!
          if (videoId) {
            const runUrl = await getDialAppRunUrl(target.href);
            if (runUrl) {
              const stopped = await deleteDialRun(runUrl, target.hostname);
              if (stopped) await new Promise((r) => setTimeout(r, 450));
            }
          }
          if (done) return;
          const pairingCode = videoId ? (typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`) : '';
          const dialBody = videoId ? `pairingCode=${encodeURIComponent(pairingCode)}&v=${encodeURIComponent(videoId)}&t=0` : '';
          const reqOpts = {
            hostname: target.hostname,
            port: parseInt(target.port, 10) || (useHttps ? 443 : 8008),
            path: target.pathname + (target.search || ''),
            method: 'POST',
            headers: {
              'Origin': 'https://www.youtube.com',
              'Content-Type': 'text/plain; charset=utf-8',
              'Content-Length': Buffer.byteLength(dialBody)
            }
          };
          if (useHttps) reqOpts.rejectUnauthorized = false;
          const postRes = await this._sendHttpAction(reqOpts, dialBody || null, { useHttps, timeoutMs: 3500 });
          if (done) return;
          if (postRes.ok && videoId) {
            // Aciona também o YouTube Lounge MDX em segundo plano para TVs (Fire TV / Roku 16+) que ignoram apenas v=
            this.bindYoutubeLoungeAndPlay(pairingCode, videoId, target.href).catch(() => {});
          }
          if (postRes.timeout) return finish({ success: false, timeout: true });
          if (!postRes.ok && postRes.error && !postRes.statusCode) return finish({ success: false, error: postRes.error });
          finish({ success: Boolean(postRes.ok), statusCode: postRes.statusCode || 0 });
        } catch (e) {
          finish({ success: false, error: e && e.message });
        }
      })();
    });
  }

  resolveYouTubeVideoId(query) {
    const fs = require('fs');
    const ytdlpPath = process.platform === 'win32' ? 'yt-dlp' : (fs.existsSync('/home/nain/.local/bin/yt-dlp') ? '/home/nain/.local/bin/yt-dlp' : 'yt-dlp');
    return new Promise((resolve) => {
      execFile(ytdlpPath, [
        '--extractor-args', 'youtube:player_client=android,ios,web,mweb',
        '--get-id',
        '--no-warnings',
        `ytsearch1:${query}`
      ], { timeout: 15000 }, (err, stdout) => {
        if (stdout && stdout.trim()) {
          // Pega a última linha que tenha tamanho padrão de ID do YouTube (11 caracteres)
          const lines = stdout.trim().split('\n').map(l => l.trim()).filter(Boolean);
          const validId = lines.find(l => /^[a-zA-Z0-9_-]{11}$/.test(l)) || lines[lines.length - 1];
          resolve(validId || '');
        } else {
          resolve('');
        }
      });
    });
  }

  async getRokuActiveAppId(ip, port = 8060, timeoutMs = 800) {
    const res = await this._readHttpResponse({
      hostname: ip,
      port: Number(port) || 8060,
      path: '/query/active-app'
    }, { timeoutMs, maxBytes: 16384, checkStatus: false });
    const m = (res.data || '').match(/<app[^>]*\bid=["']([^"']+)["']/i);
    return m ? m[1].trim() : '';
  }

  postRokuEcp(ip, port, reqPath, timeoutMs = 4000) {
    const maxBytes = 32768;
    const waitMs = Math.max(400, Number(timeoutMs) || 4000);
    return new Promise((resolve) => {
      let done = false;
      let rq = null;
      let hardTimer = null;
      const finish = (v) => {
        if (done) return;
        done = true;
        if (hardTimer) { clearTimeout(hardTimer); hardTimer = null; }
        resolve(v);
      };
      hardTimer = setTimeout(() => {
        try { if (rq) rq.destroy(); } catch (e) {}
        finish({ ok: false, statusCode: 0, error: 'tempo esgotado (TV desligada ou inacessível)' });
      }, waitMs + 1000);
      if (typeof hardTimer.unref === 'function') hardTimer.unref();

      try {
        rq = http.request({
          hostname: ip,
          port: Number(port) || 8060,
          path: reqPath,
          method: 'POST',
          timeout: waitMs,
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Content-Length': 0
          }
        }, (rs) => {
          let body = '';
          const statusCode = Number(rs.statusCode) || 0;
          const ok = statusCode >= 200 && statusCode < 300;
          rs.on('data', (chunk) => {
            if (done) return;
            body += chunk;
            if (body.length >= maxBytes) {
              finish({ ok, statusCode, body: body.slice(0, maxBytes), truncated: true });
              try { rs.destroy(); } catch (e) {}
            }
          });
          rs.on('end', () => finish({ ok, statusCode, body }));
          rs.on('close', () => finish({ ok, statusCode, body }));
          rs.on('error', () => finish({ ok: false, statusCode, body }));
        });
        rq.on('error', (err) => finish({ ok: false, statusCode: 0, error: err && err.message ? err.message : 'erro de conexão' }));
        rq.on('timeout', () => { try { rq.destroy(); } catch (e) {} finish({ ok: false, statusCode: 0, error: 'tempo esgotado (TV desligada ou inacessível)' }); });
        rq.end();
      } catch (e) {
        finish({ ok: false, statusCode: 0, error: e && e.message ? e.message : 'erro interno' });
      }
    });
  }

  async launchRokuApp(device, channelId, contentUrl = '', mediaType = 'live') {
    const port = Number(device.port) || 8060;
    let extractedVidForDial = '';
    let contentQs = '';

    if (contentUrl) {
      let videoId = '';
      try {
        const embedMatch = contentUrl.match(/embed\/([a-zA-Z0-9_-]{11})/);
        const watchMatch = contentUrl.match(/[?&]v=([a-zA-Z0-9_-]{11})/);
        const shortMatch = contentUrl.match(/youtu\.be\/([a-zA-Z0-9_-]{11})/);
        const pureMatch = contentUrl.match(/^[a-zA-Z0-9_-]{11}$/);

        if (embedMatch) videoId = embedMatch[1];
        else if (watchMatch) videoId = watchMatch[1];
        else if (shortMatch) videoId = shortMatch[1];
        else if (pureMatch) videoId = contentUrl;
        else {
          const u = new URL(contentUrl.startsWith('http') ? contentUrl : 'https://' + contentUrl);
          videoId = u.searchParams.get('v') || u.pathname.split('/').filter(Boolean).pop() || '';
        }
      } catch (e) {}

      const idToSend = videoId || contentUrl;
      extractedVidForDial = idToSend;
      const encodedId = encodeURIComponent(idToSend);
      contentQs = `?contentId=${encodedId}&mediaType=${encodeURIComponent(mediaType || 'live')}`;
    }

    // Se o YouTube (837) JÁ estiver aberto na Roku TV, fecha rapidamente (Home) antes de relançar com o novo contentId
    // pois várias versões do Roku OS / app YouTube ignoram /input e /launch repetido enquanto o vídeo anterior toca.
    if (contentQs) {
      const activeAppId = await this.getRokuActiveAppId(device.ip, port, 700);
      if (String(activeAppId) === String(channelId)) {
        const inputRes = await this.postRokuEcp(device.ip, port, `/input${contentQs}`, 2500);
        if (inputRes && inputRes.ok && !(inputRes.body || '').includes('Limited mode')) {
          return {
            success: true,
            protocol: 'roku-ecp-input',
            message: `Transmitindo em ${device.name}! Vídeo atualizado no YouTube da TV.`
          };
        }
        await this.postRokuEcp(device.ip, port, '/keypress/Home', 1500);
        await new Promise((r) => setTimeout(r, 280));
      }
    }

    // Abre o aplicativo (837 = YouTube) via ECP /launch/837?contentId=...
    const launchRes = await this.postRokuEcp(device.ip, port, `/launch/${channelId}${contentQs}`, 4500);
    if (launchRes && launchRes.ok && !(launchRes.body || '').includes('Limited mode')) {
      return {
        success: true,
        protocol: 'roku-ecp-launch',
        message: `Transmitindo em ${device.name}! O YouTube foi acionado na TV.`
      };
    }

    if (launchRes && ((launchRes.body || '').includes('Limited mode') || launchRes.statusCode === 403 || launchRes.statusCode >= 400)) {
      // Roku OS 14.1+ / 16.x em Modo Limitado: tenta DIAL em :8060/dial/YouTube
      const rokuDial = await this.castViaDial(`http://${device.ip}:${port}/dial/`, extractedVidForDial);
      if (rokuDial && rokuDial.success) {
        return {
          success: true,
          protocol: 'roku-dial',
          message: `Transmitido para ${device.name} via Roku DIAL!`
        };
      }
      return {
        success: false,
        error: `A TV Roku (${device.name}) está com 'Controle por apps móveis' em Modo Limitado. Na TV, vá em: Configurações > Sistema > Configurações avançadas do sistema > Controle por apps móveis > Acesso de rede e mude para 'Permissivo' (ou 'Habilitado').`
      };
    }

    // Fallback DIAL (porta 8008) para TVs Android TV / Samsung / LG
    const dialRes = await this.castViaDial(`http://${device.ip}:8008/apps/`, extractedVidForDial);
    if (dialRes && dialRes.success) {
      return {
        success: true,
        protocol: 'dial',
        message: `Transmitido para ${device.name} via DIAL!`
      };
    }

    return {
      success: false,
      error: `Não foi possível iniciar o app diretamente na TV (${(launchRes && launchRes.error) || 'sem resposta'}). Certifique-se de que a TV está ligada no mesmo Wi-Fi.`
    };
  }
}

module.exports = new CastManager();
