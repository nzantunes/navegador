(function (root) {
  const PRIORITY_HOSTS = [
    1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
    21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40,
    45, 50, 55, 60, 70, 80, 90, 100, 101, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200, 210, 220, 230, 240, 250, 254
  ];
  const COMMON_THIRD = [
    0, 1, 2, 3, 4, 5, 6, 8, 10, 11, 12, 15, 16, 18, 20, 22, 25, 30, 31, 32,
    40, 43, 49, 50, 55, 62, 68, 72, 80, 86, 88, 100, 101, 108, 123, 137, 168, 200, 254
  ];
  const DEFAULT_SUBNETS = [
    '192.168.1', '192.168.0', '192.168.2', '192.168.3', '192.168.4', '192.168.5',
    '192.168.8', '192.168.10', '192.168.15', '192.168.18', '192.168.20', '192.168.25',
    '192.168.31', '192.168.43', '192.168.50', '192.168.68', '192.168.86', '192.168.88',
    '192.168.100', '192.168.137', '10.0.0', '10.0.1', '10.1.1', '10.42.0',
    '172.16.0', '172.20.10'
  ];

  const lastScanInfo = {
    subnets: [],
    localIps: [],
    remote: false,
    serverSameNetwork: false,
    serverLanOrigin: ''
  };

  function isPrivateIpv4(ip) {
    const m = String(ip || '').match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!m) return false;
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a === 10) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    return false;
  }

  function isLanIpv4(ip) {
    return isPrivateIpv4(ip) && !/^127\./.test(String(ip || ''));
  }

  function subnetOf(ip) {
    const parts = String(ip || '').split('.');
    if (parts.length !== 4) return '';
    return parts.slice(0, 3).join('.');
  }

  function subnetScore(sub) {
    if (/^192\.168\./.test(sub)) return 3;
    if (/^10\./.test(sub) && !/^10\.(8|9|10)\./.test(sub)) return 2;
    if (/^172\.20\.10$/.test(sub)) return 3;
    if (/^172\./.test(sub)) return 1;
    return 0;
  }

  function extractVideoId(urlOrId) {
    const raw = String(urlOrId || '').trim();
    if (/^[a-zA-Z0-9_-]{11}$/.test(raw)) return raw;
    const embed = raw.match(/embed\/([a-zA-Z0-9_-]{11})/);
    if (embed) return embed[1];
    const watch = raw.match(/[?&]v=([a-zA-Z0-9_-]{11})/);
    if (watch) return watch[1];
    const shortUrl = raw.match(/youtu\.be\/([a-zA-Z0-9_-]{11})/);
    if (shortUrl) return shortUrl[1];
    return '';
  }

  function extractIp(value) {
    const m = String(value || '').match(/(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})/);
    return m && isPrivateIpv4(m[1]) ? m[1] : '';
  }

  function privateIpsFromText(text) {
    const ips = [];
    const re = /\b((?:192\.168|10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3})\b/g;
    let m;
    while ((m = re.exec(String(text || ''))) !== null) {
      if (ips.indexOf(m[1]) === -1) ips.push(m[1]);
    }
    return ips;
  }

  function apiOrigin() {
    try {
      if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
        if (window.location.host) return '';
      }
    } catch (e) {}
    return 'http://localhost:8080';
  }

  function isRemotePublicOrigin() {
    try {
      const host = String(window.location.hostname || '');
      if (!host) return false;
      if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') return false;
      if (isLanIpv4(host)) return false;
      if (window.location.protocol === 'file:') return false;
      return true;
    } catch (e) {
      return true;
    }
  }

  function privateFetchOpts(extra) {
    const opts = Object.assign({
      method: 'GET',
      mode: 'no-cors',
      cache: 'reload',
      credentials: 'omit'
    }, extra || {});
    try { opts.targetAddressSpace = 'local'; } catch (e) {}
    return opts;
  }

  // Estado da permissão "acesso à rede local" (Chrome 142+): granted | prompt | denied | unsupported
  async function localNetworkPermissionState() {
    const names = ['local-network-access', 'local-network'];
    for (let i = 0; i < names.length; i++) {
      try {
        if (navigator.permissions && navigator.permissions.query) {
          const st = await navigator.permissions.query({ name: names[i] });
          if (st && st.state) return st.state;
        }
      } catch (e) {}
    }
    return 'unsupported';
  }

  async function requestLocalNetworkAccess() {
    const names = ['local-network-access', 'local-network'];
    for (let i = 0; i < names.length; i++) {
      try {
        if (navigator.permissions && navigator.permissions.query) {
          await navigator.permissions.query({ name: names[i] }).catch(() => {});
        }
      } catch (e) {}
      try {
        if (navigator.permissions && navigator.permissions.request) {
          await navigator.permissions.request({ name: names[i] }).catch(() => {});
        }
      } catch (e) {}
    }
    try {
      await fetch('http://127.0.0.1:9/', privateFetchOpts({ targetAddressSpace: 'loopback' }));
    } catch (e) {}
    try {
      await fetch('http://192.168.0.1/', privateFetchOpts());
    } catch (e) {}
    try {
      await fetch('http://192.168.1.1/', Object.assign(privateFetchOpts(), { targetAddressSpace: 'private' }));
    } catch (e) {}
  }

  function getAndroidNativeBridge() {
    try {
      if (root.PapaleguasAndroid && typeof root.PapaleguasAndroid.scanLanTvsAsync === 'function') {
        return root.PapaleguasAndroid;
      }
      if (root.top && root.top !== root && root.top.PapaleguasAndroid
          && typeof root.top.PapaleguasAndroid.scanLanTvsAsync === 'function') {
        return root.top.PapaleguasAndroid;
      }
    } catch (e) {}
    return null;
  }

  function androidApkDiscover(onFound) {
    const bridge = getAndroidNativeBridge();
    if (!bridge) return Promise.resolve([]);
    return new Promise((resolve) => {
      let settled = false;
      const topWin = (function () { try { return root.top || root; } catch (e) { return root; } })();
      const finish = (arr) => {
        if (settled) return;
        settled = true;
        resolve(Array.isArray(arr) ? arr : []);
      };
      const tm = setTimeout(() => finish([]), 6500);
      topWin.__pplDeliverNativeCastScan = function (jsonStr) {
        clearTimeout(tm);
        try {
          const parsed = typeof jsonStr === 'string' ? JSON.parse(jsonStr) : jsonStr;
          const list = Array.isArray(parsed) ? parsed : [];
          const out = [];
          list.forEach((dev) => {
            const ip = extractIp(dev && (dev.ip || dev.id));
            if (!ip) return;
            const item = {
              id: (dev && dev.id) || ('tv-' + ip),
              name: (dev && dev.name) || ('Smart TV (' + ip + ')'),
              type: (dev && dev.type) || 'roku',
              protocol: (dev && dev.protocol) || '',
              ip
            };
            out.push(item);
            if (typeof onFound === 'function') onFound(item);
          });
          finish(out);
        } catch (e) {
          finish([]);
        }
      };
      try {
        bridge.scanLanTvsAsync();
      } catch (e) {
        clearTimeout(tm);
        finish([]);
      }
    });
  }

  function androidApkCastToIp(ip, videoId, streamUrl, title) {
    const bridge = getAndroidNativeBridge();
    if (!bridge || typeof bridge.castToLanTvAsync !== 'function') return Promise.resolve(null);
    return new Promise((resolve) => {
      let settled = false;
      const topWin = (function () { try { return root.top || root; } catch (e) { return root; } })();
      const finish = (obj) => {
        if (settled) return;
        settled = true;
        resolve(obj);
      };
      const tm = setTimeout(() => finish({ success: false, error: 'Tempo esgotado comunicando com a TV.' }), 9000);
      topWin.__pplDeliverNativeCastResult = function (jsonStr) {
        clearTimeout(tm);
        try {
          const parsed = typeof jsonStr === 'string' ? JSON.parse(jsonStr) : jsonStr;
          finish(parsed);
        } catch (e) {
          finish(null);
        }
      };
      try {
        bridge.castToLanTvAsync(String(ip || ''), String(videoId || ''), String(streamUrl || ''), String(title || 'Papaléguas'));
      } catch (e) {
        clearTimeout(tm);
        finish(null);
      }
    });
  }

  function nativeScanApi() {
    try {
      if (root.torBrowserAPI && typeof root.torBrowserAPI.scanClientLan === 'function') {
        return root.torBrowserAPI.scanClientLan;
      }
    } catch (e) {}
    return null;
  }

  async function apiDiscover(onFound, force, signal) {
    let abortRelay = null;
    let tm = null;
    try {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      if (ctrl && signal) {
        if (signal.aborted) return [];
        abortRelay = () => { try { ctrl.abort(); } catch (e) {} };
        try { signal.addEventListener('abort', abortRelay, { once: true }); } catch (e) {}
      }
      tm = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, 9000) : null;
      const url = apiOrigin() + '/api/cast-devices' + (force ? '?force=1' : '');
      const res = await fetch(url, {
        cache: 'no-store',
        signal: ctrl ? ctrl.signal : undefined
      });
      const data = await res.json();
      if (data && data.sameNetwork) lastScanInfo.serverSameNetwork = true;
      if (data && data.serverLanOrigin) lastScanInfo.serverLanOrigin = String(data.serverLanOrigin);
      const list = (data && Array.isArray(data.devices)) ? data.devices : [];
      const out = [];
      list.forEach((dev) => {
        const ip = extractIp(dev && (dev.ip || dev.id || dev.name));
        if (!ip) return;
        const item = {
          id: (dev && dev.id) || ('roku-' + ip),
          name: (dev && dev.name) || ('Smart TV (' + ip + ')'),
          type: (dev && dev.type) || 'roku',
          protocol: (dev && dev.protocol) || '',
          dialUrl: (dev && dev.dialUrl) || '',
          port: (dev && dev.port) || 0,
          ip
        };
        out.push(item);
        if (typeof onFound === 'function') onFound(item);
      });
      return out;
    } catch (e) {
      return [];
    } finally {
      if (tm) clearTimeout(tm);
      if (abortRelay && signal) {
        try { signal.removeEventListener('abort', abortRelay); } catch (e) {}
      }
    }
  }

  function takeIpsFromCandidate(cand, bucket) {
    if (!cand) return;
    privateIpsFromText(cand.candidate || '').forEach((ip) => {
      if (bucket.indexOf(ip) === -1) bucket.push(ip);
    });
    if (cand.address && isLanIpv4(cand.address) && bucket.indexOf(cand.address) === -1) {
      bucket.push(cand.address);
    }
  }

  function gatherLocalIps(timeoutMs) {
    return new Promise((resolve) => {
      const found = [];
      const pcs = [];
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        pcs.forEach((pc) => { try { pc.close(); } catch (e) {} });
        found.sort((a, b) => subnetScore(subnetOf(b)) - subnetScore(subnetOf(a)));
        resolve(found);
      };

      const startPc = (iceServers) => {
        try {
          const PC = window.RTCPeerConnection || window.webkitRTCPeerConnection;
          if (!PC) return;
          const pc = new PC({ iceServers: iceServers || [], iceCandidatePoolSize: 2 });
          pcs.push(pc);
          try { pc.createDataChannel('papaleguas'); } catch (e) {}
          pc.onicecandidate = (e) => {
            if (e && e.candidate) takeIpsFromCandidate(e.candidate, found);
            try {
              if (pc.localDescription && pc.localDescription.sdp) {
                privateIpsFromText(pc.localDescription.sdp).forEach((ip) => {
                  if (found.indexOf(ip) === -1) found.push(ip);
                });
              }
            } catch (err) {}
          };
          pc.onicegatheringstatechange = () => {
            if (pc.iceGatheringState === 'complete' && found.length) {
              setTimeout(finish, 80);
            }
          };
          pc.createOffer({ offerToReceiveAudio: true }).then((o) => {
            privateIpsFromText(o && o.sdp).forEach((ip) => {
              if (found.indexOf(ip) === -1) found.push(ip);
            });
            return pc.setLocalDescription(o);
          }).catch(() => {});
        } catch (e) {}
      };

      startPc([]);
      startPc([{ urls: 'stun:stun.l.google.com:19302' }]);
      setTimeout(finish, timeoutMs || 3200);
    });
  }

  function probeUrl(url, timeoutMs) {
    return new Promise((resolve) => {
      let finished = false;
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const finish = (ok) => {
        if (finished) return;
        finished = true;
        clearTimeout(tm);
        resolve(!!ok);
      };
      const tm = setTimeout(() => {
        try { if (ctrl) ctrl.abort(); } catch (e) {}
        finish(false);
      }, timeoutMs || 700);
      const isTimedOut = () => finished || Boolean(ctrl && ctrl.signal && ctrl.signal.aborted);
      const tryFetch = (space) => {
        const opts = privateFetchOpts();
        if (ctrl) opts.signal = ctrl.signal;
        if (space) {
          try { opts.targetAddressSpace = space; } catch (e) {}
        } else {
          delete opts.targetAddressSpace;
        }
        return fetch(url, opts);
      };
      tryFetch('local').then(() => finish(true)).catch(() => {
        if (isTimedOut()) return finish(false);
        tryFetch('private').then(() => finish(true)).catch(() => {
          if (isTimedOut()) return finish(false);
          tryFetch('').then(() => finish(true)).catch(() => finish(false));
        });
      });
    });
  }

  function probeImage(url, timeoutMs) {
    return new Promise((resolve) => {
      let finished = false;
      const img = new Image();
      const finish = (ok) => {
        if (finished) return;
        finished = true;
        clearTimeout(tm);
        img.onload = img.onerror = null;
        if (!ok) {
          try { img.src = ''; } catch (e) {}
        }
        resolve(!!ok);
      };
      const tm = setTimeout(() => finish(false), timeoutMs || 600);
      img.onload = () => finish(true);
      img.onerror = () => finish(false);
      img.src = url;
    });
  }

  function firstTrue(promises) {
    return new Promise((resolve) => {
      let pending = promises.length;
      if (!pending) return resolve(false);
      let settled = false;
      promises.forEach((p) => {
        Promise.resolve(p).then((v) => {
          if (v && !settled) {
            settled = true;
            resolve(true);
            return;
          }
          pending -= 1;
          if (!settled && pending <= 0) resolve(false);
        }).catch(() => {
          pending -= 1;
          if (!settled && pending <= 0) resolve(false);
        });
      });
    });
  }

  async function probeRoku(ip) {
    if (!isPrivateIpv4(ip)) return null;
    const hit = await firstTrue([
      probeUrl('http://' + ip + ':8060/query/device-info', 700),
      probeUrl('http://' + ip + ':8060/', 700),
      probeImage('http://' + ip + ':8060/query/icon/12?t=' + Date.now(), 600),
      probeUrl('http://' + ip + ':8008/ssdp/device-desc.xml', 700),
      probeUrl('http://' + ip + ':8008/apps/YouTube', 700),
      probeUrl('http://' + ip + ':8001/api/v2/', 700)
    ]);
    return hit ? ip : null;
  }

  async function mapPool(items, limit, worker, signal) {
    let idx = 0;
    async function run() {
      while (idx < items.length) {
        if (signal && signal.aborted) break;
        const cur = items[idx++];
        await worker(cur);
      }
    }
    const n = Math.max(1, Math.min(limit || 48, items.length || 1));
    const workers = [];
    for (let i = 0; i < n; i++) workers.push(run());
    await Promise.all(workers);
  }

  async function detectLiveSubnets(signal) {
    if (signal && signal.aborted) return [];
    const live = [];
    const add = (sub) => {
      if (sub && live.indexOf(sub) === -1) live.push(sub);
    };
    const guesses = [];
    COMMON_THIRD.forEach((n) => {
      guesses.push('192.168.' + n + '.1');
      guesses.push('192.168.' + n + '.254');
    });
    ['10.0.0.1', '10.0.1.1', '10.1.1.1', '10.42.0.1', '172.16.0.1', '172.20.10.1'].forEach((ip) => guesses.push(ip));

    await mapPool(guesses, 50, async (ip) => {
      if (signal && signal.aborted) return;
      const ok = await firstTrue([
        probeUrl('http://' + ip + '/', 400),
        probeUrl('http://' + ip + ':80/', 400),
        probeUrl('http://' + ip + ':8060/', 400)
      ]);
      if (ok) add(subnetOf(ip));
    }, signal);
    live.sort((a, b) => subnetScore(b) - subnetScore(a));
    return live;
  }

  function pageHostSubnet() {
    try {
      const host = String(window.location.hostname || '');
      return isLanIpv4(host) ? subnetOf(host) : '';
    } catch (e) {
      return '';
    }
  }

  async function nativeDiscover(onFound) {
    const scan = nativeScanApi();
    if (!scan) return [];
    try {
      const list = await scan();
      const out = [];
      (Array.isArray(list) ? list : []).forEach((dev) => {
        const ip = extractIp(dev && (dev.ip || dev.id || dev.name));
        if (!ip) return;
        const item = {
          id: (dev && dev.id) || ('roku-' + ip),
          name: (dev && dev.name) || ('Smart TV no seu Wi-Fi (' + ip + ')'),
          type: (dev && dev.type) || 'roku',
          protocol: (dev && dev.protocol) || '',
          dialUrl: (dev && dev.dialUrl) || '',
          port: (dev && dev.port) || 0,
          ip
        };
        out.push(item);
        if (typeof onFound === 'function') onFound(item);
      });
      return out;
    } catch (e) {
      return [];
    }
  }

  function savedRokuIp() {
    try { return localStorage.getItem('papaleguas_client_roku_ip') || ''; } catch (e) { return ''; }
  }

  async function scanDevices(onFound, options) {
    if (typeof onFound === 'object' && onFound !== null && !options) {
      options = onFound;
      onFound = null;
    }
    const opts = (options && typeof options === 'object') ? options : {};
    const force = Boolean(opts.force);
    const signal = opts.signal || null;
    const isAborted = () => Boolean(signal && signal.aborted);

    const found = new Map();
    const report = (dev) => {
      if (isAborted() || !dev || !dev.ip || found.has(dev.ip)) return;
      found.set(dev.ip, dev);
      if (typeof onFound === 'function') onFound(dev);
    };

    lastScanInfo.remote = isRemotePublicOrigin();
    lastScanInfo.serverSameNetwork = !lastScanInfo.remote;
    lastScanInfo.localIps = [];
    lastScanInfo.subnets = [];

    // Sempre consulta descoberta nativa / API do servidor primeiro:
    // - Em modo local (Electron / localhost / LAN), retorna todas as TVs da rede.
    // - Via domínio público (https://papaleguas.app), se o aparelho estiver no mesmo Wi-Fi
    //   do servidor (mesmo IP WAN), o servidor reconhece e retorna as TVs sem bloqueio Mixed Content!
    try {
      if (getAndroidNativeBridge()) await androidApkDiscover(report);
      if (isAborted()) return Array.from(found.values());
      if (nativeScanApi()) await nativeDiscover(report);
      if (isAborted()) return Array.from(found.values());
      await apiDiscover(report, force, signal);
      if (found.size > 0 || isAborted()) return Array.from(found.values());
    } catch (e) {}

    if (isAborted()) return Array.from(found.values());
    const localIps = await gatherLocalIps(3200);
    if (isAborted()) return Array.from(found.values());
    lastScanInfo.localIps = localIps.slice();

    const subnets = [];
    const addSub = (sub) => {
      if (sub && subnets.indexOf(sub) === -1) subnets.push(sub);
    };
    localIps.forEach((ip) => addSub(subnetOf(ip)));
    addSub(pageHostSubnet());

    if (!localIps.length) {
      const live = await detectLiveSubnets(signal);
      live.forEach(addSub);
    }

    const saved = savedRokuIp();
    const savedSub = isLanIpv4(saved) ? subnetOf(saved) : '';
    const currentSubs = subnets.slice();
    if (savedSub && currentSubs.length && currentSubs.indexOf(savedSub) === -1) {
      try { localStorage.removeItem('papaleguas_client_roku_ip'); } catch (e) {}
    } else if (savedSub) {
      addSub(savedSub);
    }

    DEFAULT_SUBNETS.forEach(addSub);
    lastScanInfo.subnets = subnets.slice();

    const checkIp = async (ip) => {
      if (isAborted() || found.has(ip)) return;
      const hit = await probeRoku(ip);
      if (!hit || isAborted()) return;
      try { localStorage.setItem('papaleguas_client_roku_ip', hit); } catch (e) {}
      report({
        id: 'roku-' + hit,
        name: 'Smart TV no seu Wi-Fi (' + hit + ')',
        type: 'roku',
        ip: hit
      });
    };

    if (isPrivateIpv4(saved) && (!currentSubs.length || currentSubs.indexOf(savedSub) !== -1)) {
      await checkIp(saved);
    }

    const preferred = currentSubs.length ? currentSubs : subnets.slice(0, 4);
    for (let s = 0; s < subnets.length; s++) {
      if (isAborted()) break;
      const sub = subnets[s];
      const isPreferred = preferred.indexOf(sub) !== -1;
      const hosts = isPreferred
        ? PRIORITY_HOSTS.concat((function () {
          const extra = [];
          for (let h = 1; h <= 254; h++) {
            if (PRIORITY_HOSTS.indexOf(h) === -1) extra.push(h);
          }
          return extra;
        })())
        : PRIORITY_HOSTS;
      await mapPool(hosts.map((h) => sub + '.' + h), 48, checkIp, signal);
      if ((found.size > 0 && isPreferred) || isAborted()) break;
    }

    return Array.from(found.values());
  }

  // Disparo direto via formulário HTML em iframe oculto (sem bloqueio de CORS / mixed-content no navegador)
  function sendDirectPostToLocalDevice(url, params) {
    try {
      const iframeName = 'pcast_sink_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
      const iframe = document.createElement('iframe');
      iframe.name = iframeName;
      iframe.style.position = 'fixed';
      iframe.style.width = '1px';
      iframe.style.height = '1px';
      iframe.style.opacity = '0';
      iframe.style.pointerEvents = 'none';
      iframe.style.left = '-100px';
      iframe.style.bottom = '0';
      document.body.appendChild(iframe);

      const form = document.createElement('form');
      form.target = iframeName;
      form.method = 'POST';
      form.action = url;
      if (params && typeof params === 'object') {
        for (const k of Object.keys(params)) {
          const input = document.createElement('input');
          input.type = 'hidden';
          input.name = k;
          input.value = params[k];
          form.appendChild(input);
        }
      }
      document.body.appendChild(form);
      form.submit();
      setTimeout(() => {
        try { form.remove(); } catch (e) {}
        setTimeout(() => { try { iframe.remove(); } catch (e) {} }, 3000);
      }, 600);
      return true;
    } catch (e) {
      return false;
    }
  }

  // Transmissão direta para Smart TV / Chromecast / Fire TV no mesmo Wi-Fi do aparelho atual
  async function launchRoku(ip, urlOrId, title, extraOpts) {
    const cleanIp = extractIp(ip) || (isPrivateIpv4(ip) ? ip : '');
    if (!isPrivateIpv4(cleanIp)) {
      return { success: false, error: 'Informe o IP da TV no mesmo Wi-Fi deste celular/computador.' };
    }
    const opts = (extraOpts && typeof extraOpts === 'object') ? extraOpts : {};
    try { localStorage.setItem('papaleguas_client_roku_ip', cleanIp); } catch (e) {}
    const rawTarget = String(urlOrId || '');
    const extractedId = extractVideoId(rawTarget);
    const videoId = extractedId || rawTarget;
    const cleanTitle = String(title || '').replace('▶', '').trim() || 'Vídeo';
    const payload = {
      ip: cleanIp,
      deviceId: opts.deviceId || cleanIp,
      url: videoId,
      title: cleanTitle,
      streamUrl: opts.streamUrl || '',
      contentType: opts.contentType || ''
    };

    // 1) Se estiver no Electron desktop REAL (isElectron === true), transmite direto pela máquina local via IPC (CastV2 / Roku / DIAL).
    // IMPORTANTE: Nunca chamar o polyfill web window.torBrowserAPI.castToDevice (que causava loop/falha no navegador e no APK)!
    if (root.torBrowserAPI && root.torBrowserAPI.isElectron === true && typeof root.torBrowserAPI.castToDevice === 'function') {
      try {
        const ipcRes = await root.torBrowserAPI.castToDevice(payload);
        if (ipcRes && ipcRes.success) {
          return {
            success: true,
            reached: true,
            protocol: ipcRes.protocol || '',
            message: ipcRes.message || ('Transmitindo na TV (' + cleanIp + ').')
          };
        }
        if (ipcRes && ipcRes.error && !ipcRes.clientCastRequired) {
          return { success: false, error: ipcRes.error };
        }
      } catch (e) {}
    }

    // 2) Se estiver no APK Android nativo, transmite direto pela rede Wi-Fi do celular em Java (sem bloqueio Mixed Content / CORS!)
    if (getAndroidNativeBridge()) {
      try {
        const apkRes = await androidApkCastToIp(cleanIp, extractedId, opts.streamUrl || '', cleanTitle);
        if (apkRes && apkRes.success) {
          return {
            success: true,
            reached: true,
            protocol: apkRes.protocol || '',
            message: apkRes.message || ('Transmitindo na Smart TV (' + cleanIp + ')!')
          };
        }
        // Se o Java detectou erro explícito (ex: Modo Limitado Roku ou Fire TV protegido), ainda tenta via servidor se estiver na mesma rede, senão retorna o aviso claro
        if (apkRes && apkRes.error && isRemotePublicOrigin() && !lastScanInfo.serverSameNetwork) {
          return { success: false, error: apkRes.error };
        }
      } catch (e) {}
    }

    // 3) Se estiver na mesma rede do servidor (local ou mesmo Wi-Fi via domínio público IPv4/IPv6):
    const castTimeoutMs = Math.max(500, Math.min(30000, Number(opts.timeoutMs) || 16000));
    const castCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let castTimedOut = false;
    let castTimer = null;
    let remoteDifferentWifi = false;
    let serverHttpFailed = false;
    try {
      if (castCtrl) {
        castTimer = setTimeout(() => {
          castTimedOut = true;
          try { castCtrl.abort(); } catch (e) {}
        }, castTimeoutMs);
      }
      const res = await fetch(apiOrigin() + '/api/cast-to-device', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: castCtrl ? castCtrl.signal : undefined
      });
      if (res && res.ok === false) {
        serverHttpFailed = true;
      }
      let data = null;
      try {
        data = res && typeof res.json === 'function' ? await res.json() : null;
      } catch (e) {
        data = null;
      }
      if (data && data.success) {
        lastScanInfo.serverSameNetwork = true;
        return {
          success: true,
          reached: true,
          protocol: data.protocol || '',
          message: data.message || ('Sinal enviado para a Smart TV no seu Wi-Fi (' + cleanIp + ').')
        };
      }
      if (data && data.error) {
        if (/mesma rede Wi-Fi/i.test(data.error)) {
          remoteDifferentWifi = true;
        } else {
          return { success: false, error: data.error };
        }
      }
      if (serverHttpFailed && !isRemotePublicOrigin()) {
        return {
          success: false,
          error: 'O servidor local respondeu com erro ao conectar na TV (' + cleanIp + '). Tente novamente.'
        };
      }
    } catch (e) {
      if (castTimedOut || (e && e.name === 'AbortError')) {
        return {
          success: false,
          error: 'Tempo esgotado tentando conectar à TV (' + cleanIp + '). Verifique se a TV está ligada no mesmo Wi-Fi.'
        };
      }
      if (!isRemotePublicOrigin()) {
        return {
          success: false,
          error: 'Não foi possível comunicar com o servidor local para transmitir para ' + cleanIp + '.'
        };
      }
    } finally {
      if (castTimer) clearTimeout(castTimer);
    }

    // Browser direto via form/fetch não fala CastV2 TLS (8009) nem AirPlay /play (7000) em outra rede:
    if (opts.protocol === 'castv2' || opts.deviceType === 'airplay') {
      return {
        success: false,
        error: opts.deviceType === 'airplay'
          ? 'AirPlay direto exige estar no mesmo Wi-Fi do servidor ou usar o botão Apple AirPlay no iPhone/Mac.'
          : (remoteDifferentWifi
            ? 'Chromecast CastV2 exige estar no mesmo Wi-Fi do servidor ou usar o botão azul "Google Cast / Smart TV" acima.'
            : 'Use o botão azul "Google Cast / Smart TV" acima para conectar neste Chromecast.')
      };
    }

    // Envio direto do cliente para a TV na rede local Wi-Fi:
    // 1) Roku ECP (porta 8060): abre YouTube (837) + Roku DIAL (:8060/dial/YouTube)
    const encoded = extractedId ? encodeURIComponent(extractedId) : '';
    const contentQs = encoded ? ('?contentId=' + encoded + '&mediaType=live') : '';
    const rokuLaunchUrl = 'http://' + cleanIp + ':8060/launch/837' + contentQs;
    const rokuInputUrl = 'http://' + cleanIp + ':8060/input' + contentQs;

    // Dispara via formulário oculto (POST nativo para Roku)
    sendDirectPostToLocalDevice(rokuLaunchUrl);
    if (encoded) {
      setTimeout(() => sendDirectPostToLocalDevice(rokuInputUrl), 300);
    }

    // 2) DIAL (portas 8060/dial, 8008, 8009) para Roku OS 14+, Android TV, Fire TV, Samsung, LG, Philco, TCL:
    if (encoded) {
      sendDirectPostToLocalDevice('http://' + cleanIp + ':8060/dial/YouTube', { v: encoded });
      sendDirectPostToLocalDevice('http://' + cleanIp + ':8008/apps/YouTube', { v: encoded });
      sendDirectPostToLocalDevice('http://' + cleanIp + ':8009/apps/YouTube', { v: encoded });
      sendDirectPostToLocalDevice('http://' + cleanIp + ':8060/apps/YouTube', { v: encoded });
    }

    // 3) Requisições paralelas com no-cors e beacons
    try { await fetch(rokuLaunchUrl, privateFetchOpts({ method: 'POST' })); } catch (e) {}
    if (encoded) {
      try { fetch(rokuInputUrl, privateFetchOpts({ method: 'POST' })).catch(() => {}); } catch (e) {}
      try { fetch('http://' + cleanIp + ':8060/dial/YouTube', privateFetchOpts({ method: 'POST', body: 'v=' + encoded })).catch(() => {}); } catch (e) {}
      try { fetch('http://' + cleanIp + ':8008/apps/YouTube', privateFetchOpts({ method: 'POST', body: 'v=' + encoded })).catch(() => {}); } catch (e) {}
      try { fetch('http://' + cleanIp + ':8009/apps/YouTube', privateFetchOpts({ method: 'POST', body: 'v=' + encoded })).catch(() => {}); } catch (e) {}
    }
    try {
      const img = new Image();
      img.src = rokuLaunchUrl + (contentQs ? '&' : '?') + '_=' + Date.now();
    } catch (e) {}

    return {
      success: true,
      reached: true,
      message: 'Comando de transmissão enviado para a Smart TV (' + cleanIp + ') no seu Wi-Fi.'
    };
  }

  function networkLabel() {
    if (lastScanInfo.subnets && lastScanInfo.subnets.length) {
      return lastScanInfo.subnets[0] + '.x';
    }
    return '';
  }

  root.PapaleguasClientCast = {
    detectSubnet: function () {
      return gatherLocalIps(3200).then((ips) => ips.length ? subnetOf(ips[0]) : '');
    },
    scanDevices,
    launchRoku,
    extractVideoId,
    extractIp,
    isPrivateIpv4,
    subnetOf,
    isRemotePublicOrigin,
    lastScanInfo,
    networkLabel,
    requestLocalNetworkAccess,
    localNetworkPermissionState
  };
})(typeof window !== 'undefined' ? window : globalThis);
