// hybrid-bridge.js - Ponte Híbrida: Injeção de cabeçalhos anti-aviso ngrok e conectividade
(function () {
  const NGROK_SKIP_HEADER = 'ngrok-skip-browser-warning';
  const NGROK_SKIP_VALUE = '1';

  // Garante que o cookie anti-aviso do ngrok seja gravado no cliente permanentemente
  function applyAntiWarningCookie() {
    try {
      document.cookie = 'ngrok-skip-browser-warning=1; path=/; max-age=31536000; SameSite=Lax';
      document.cookie = 'ngrok-skip-browser-warning=true; path=/; max-age=31536000; SameSite=Lax';
    } catch (e) {}
  }
  applyAntiWarningCookie();

  // Só injeta o cabeçalho em requisições para o PRÓPRIO servidor. Em domínios de terceiros
  // (ipify, Google etc.) um cabeçalho customizado força preflight CORS e a requisição falha.
  function isSameOriginUrl(u) {
    try {
      if (!u) return true;
      const parsed = new URL(u, window.location.href);
      return parsed.origin === window.location.origin || parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    } catch (e) {
      return true;
    }
  }

  function copyHeadersInto(src, dest) {
    if (!src) return;
    if (typeof src.forEach === 'function') {
      src.forEach((v, k) => { dest[String(k).toLowerCase()] = v; });
    } else if (Array.isArray(src)) {
      src.forEach(([k, v]) => { dest[String(k).toLowerCase()] = v; });
    } else if (typeof src === 'object') {
      Object.keys(src).forEach((k) => { dest[String(k).toLowerCase()] = src[k]; });
    }
  }

  // Intercepta todas as chamadas 'fetch' para injetar cabeçalho anti-aviso do ngrok
  const originalFetch = window.fetch;
  window.fetch = function (resource, init) {
    const isUrlObj = typeof URL !== 'undefined' && resource instanceof URL;
    const isReqObj = Boolean(
      resource && typeof resource === 'object' && !isUrlObj
      && ((typeof Request !== 'undefined' && resource instanceof Request) || typeof resource.url === 'string')
    );
    const url = (typeof resource === 'string')
      ? resource
      : (isUrlObj ? resource.href : (isReqObj ? resource.url : ''));
    if (!isSameOriginUrl(url)) {
      return originalFetch.call(this, resource, init);
    }

    const headersObj = {};
    if (isReqObj) copyHeadersInto(resource.headers, headersObj);
    if (init && init.headers) copyHeadersInto(init.headers, headersObj);

    // Injeta sempre o cabeçalho que pula a tela 'Visit Site' do ngrok
    headersObj[NGROK_SKIP_HEADER] = NGROK_SKIP_VALUE;
    const reqInit = Object.assign({}, init || {}, { headers: headersObj });
    const reqMethod = String((init && init.method) || (isReqObj && resource.method) || 'GET').toUpperCase();
    const reqSignal = (init && init.signal) || (isReqObj ? resource.signal : undefined);

    const t0 = Date.now();
    const doCall = () => {
      if (typeof resource === 'string' || isUrlObj) {
        return originalFetch.call(this, url, reqInit);
      }
      try {
        const req = new Request(resource, reqInit);
        return originalFetch.call(this, req);
      } catch (e) {
        return originalFetch.call(this, url, reqInit);
      }
    };

    return doCall().then((res) => {
      window.__pplLastRttMs = Math.max(1, Date.now() - t0);
      window.__pplConnErrorStreak = 0;
      return res;
    }).catch((err) => {
      window.__pplConnErrorStreak = (window.__pplConnErrorStreak || 0) + 1;
      const isGet = reqMethod === 'GET';
      if (!isGet || (reqSignal && reqSignal.aborted) || (isReqObj && resource.bodyUsed)) throw err;
      const isMobile = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent || '');
      const waitMs = (typeof window.__pplAdaptiveBackoffMs === 'function')
        ? window.__pplAdaptiveBackoffMs(window.__pplConnErrorStreak, window.__pplLastRttMs || 120, isMobile)
        : 350;
      return new Promise((resolve, reject) => {
        setTimeout(() => {
          doCall().then(resolve).catch(reject);
        }, waitMs);
      });
    });
  };

  // Intercepta XMLHttpRequest para injetar o cabeçalho anti-aviso
  if (typeof window.XMLHttpRequest !== 'undefined') {
    const origOpen = window.XMLHttpRequest.prototype.open;
    const origSend = window.XMLHttpRequest.prototype.send;
    window.XMLHttpRequest.prototype.open = function () {
      this._plUrl = arguments[1];
      return origOpen.apply(this, arguments);
    };
    window.XMLHttpRequest.prototype.send = function () {
      try {
        if (isSameOriginUrl(this._plUrl)) this.setRequestHeader(NGROK_SKIP_HEADER, NGROK_SKIP_VALUE);
      } catch (e) {}
      return origSend.apply(this, arguments);
    };
  }

  // Atalho global para manter sessão de mídia e áudio mudo anti-suspensão em segundo plano
  window.__papaCreateKeepAlive = function (durationSec) {
      let el = null;
      let timer = null;
      let active = false;
      let wavUrl = '';
      const sec = Math.min(4, Math.max(1, Number(durationSec) || 2));
      function getUrl() {
        if (wavUrl) return wavUrl;
        // Silêncio 44.1kHz Estéreo 16-bit PCM (perfil padrão de música — evita modo voz 8kHz / ducking de volume no Android)
        const sr = 44100;
        const channels = 2;
        const bytesPerSample = 2;
        const byteRate = sr * channels * bytesPerSample;
        const blockAlign = channels * bytesPerSample;
        const dataBytes = sr * sec * blockAlign;
        const buf = new ArrayBuffer(44 + dataBytes);
        const v = new DataView(buf);
        const ws = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
        ws(0, 'RIFF'); v.setUint32(4, 36 + dataBytes, true); ws(8, 'WAVE'); ws(12, 'fmt ');
        v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, channels, true);
        v.setUint32(24, sr, true); v.setUint32(28, byteRate, true); v.setUint16(32, blockAlign, true);
        v.setUint16(34, 16, true); ws(36, 'data'); v.setUint32(40, dataBytes, true);
        wavUrl = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
        return wavUrl;
      }
      return {
        isActive: () => active,
        start: (maxMs) => {
          try {
            if (!el) {
              el = new Audio(getUrl());
              el.loop = true;
              el.volume = 0.001;
              el.preload = 'auto';
              el.setAttribute('playsinline', '');
            }
            active = true;
            el.volume = 0.001;
            const playPromise = el.play();
            if (playPromise && typeof playPromise.then === 'function') {
              playPromise.then(() => {
                // Evita race condition: se stop() rodou antes do play() resolver, pausa na hora para não fazer ducking
                if (!active) {
                  try { el.pause(); } catch (e) {}
                }
              }).catch(() => {});
            }
            if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing';
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => { active = false; try { if (el) el.pause(); } catch (e) {} }, maxMs || 30000);
          } catch (e) {}
        },
        stop: () => {
          active = false;
          if (timer) { clearTimeout(timer); timer = null; }
          try {
            if (el) {
              el.pause();
              el.currentTime = 0;
            }
          } catch (e) {}
        }
      };
    };

    // Relator leve de erros dos aparelhos para /api/client-log (com deduplicação e fila em lote)
    const errQueue = [];
    const errSeen = new Map();
    let flushTimer = null;
    const pageName = (location.pathname || '/').slice(0, 60);
    const metaVer = document.querySelector('meta[name="papaleguas-version"]');
    const appVer = (metaVer && metaVer.content) || '';

    function flushClientErrors() {
      flushTimer = null;
      if (!errQueue.length) return;
      const batch = errQueue.splice(0, 15);
      const body = JSON.stringify({ errors: batch });
      try {
        if (navigator.sendBeacon) {
          const blob = new Blob([body], { type: 'application/json' });
          if (navigator.sendBeacon('/api/client-log', blob)) return;
        }
        originalFetch('/api/client-log', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body,
          keepalive: true
        }).catch(() => {});
      } catch (e) {}
    }

    function enqueueClientError(item) {
      if (!item || !item.message) return;
      const msg = String(item.message);
      // Ignora ruídos comuns de extensões, resize observer e cancelamentos normais de mídia
      if (/ResizeObserver loop|AbortError|NotAllowedError|The play\(\) request was interrupted/i.test(msg)) return;
      const key = `${item.kind}|${msg.slice(0, 120)}|${item.source || ''}:${item.line || 0}`;
      const prev = errSeen.get(key);
      const now = Date.now();
      if (prev && now - prev.t < 60000) {
        prev.count++;
        return;
      }
      if (errSeen.size > 200) errSeen.clear();
      errSeen.set(key, { t: now, count: 1 });
      errQueue.push({
        kind: item.kind || 'error',
        page: pageName,
        version: appVer,
        message: msg.slice(0, 400),
        source: String(item.source || '').slice(0, 140),
        line: item.line || 0,
        col: item.col || 0,
        stack: String(item.stack || '').slice(0, 900),
        count: 1
      });
      if (!flushTimer) flushTimer = setTimeout(flushClientErrors, 2500);
    }

    window.__papaReportError = enqueueClientError;
    window.__papaSwallowed = function (err, where) {
      try {
        if (localStorage.getItem('PAPALEGUAS_DEBUG') === '1') {
          console.debug('[swallowed]', where, err);
        }
      } catch (e) {}
    };
    window.addEventListener('error', (ev) => {
      if (!ev) return;
      enqueueClientError({
        kind: 'onerror',
        message: ev.message || (ev.error && ev.error.message) || 'Runtime error',
        source: ev.filename || '',
        line: ev.lineno || 0,
        col: ev.colno || 0,
        stack: (ev.error && ev.error.stack) || ''
      });
    });
    window.addEventListener('unhandledrejection', (ev) => {
      const r = ev && ev.reason;
      enqueueClientError({
        kind: 'unhandledrejection',
        message: (r && (r.message || String(r))) || 'Unhandled promise rejection',
        stack: (r && r.stack) || ''
      });
    });

    // =========================================================================
    // MOTOR UNIVERSAL DE VOZ PAPALÉGUAS (APK Android Nativo + Web Speech + Whisper)
    // =========================================================================
    let pendingTopNativeVoice = null;
    const iframeVoiceWaiters = new Map();

    function getLocalAndroidVoiceBridge() {
      try {
        if (window.PapaleguasAndroid && typeof window.PapaleguasAndroid.startVoiceRecognition === 'function') {
          if (typeof window.PapaleguasAndroid.supportsNativeVoice === 'function' && !window.PapaleguasAndroid.supportsNativeVoice()) {
            return null;
          }
          return window.PapaleguasAndroid;
        }
      } catch (e) {}
      return null;
    }

    function canUseAndroidNativeVoice() {
      if (getLocalAndroidVoiceBridge()) return true;
      try {
        if (window.parent && window.parent !== window && window.parent.PapaleguasAndroid
            && typeof window.parent.PapaleguasAndroid.startVoiceRecognition === 'function') {
          if (typeof window.parent.PapaleguasAndroid.supportsNativeVoice === 'function'
              && !window.parent.PapaleguasAndroid.supportsNativeVoice()) {
            return false;
          }
          return true;
        }
      } catch (e) {}
      return false;
    }

    // Recebe resposta do RecognizerIntent nativo do Android na janela principal (MainActivity.java)
    window.__pplDeliverNativeVoiceResult = function (transcript, errorCode) {
      const target = pendingTopNativeVoice;
      pendingTopNativeVoice = null;
      const text = String(transcript || '').trim();
      const err = String(errorCode || '').trim();
      if (!target) return;
      if (typeof target.callback === 'function') {
        try { target.callback(text, err); } catch (e) {}
        return;
      }
      if (target.sourceWindow && target.reqId) {
        try {
          target.sourceWindow.postMessage({
            type: 'ppl-native-voice-response',
            reqId: target.reqId,
            transcript: text,
            errorCode: err
          }, '*');
        } catch (e) {}
      }
    };

    window.addEventListener('message', (ev) => {
      const d = ev && ev.data;
      if (!d || typeof d !== 'object') return;
      if (d.type === 'ppl-native-voice-request' && d.reqId) {
        const bridge = getLocalAndroidVoiceBridge();
        if (!bridge) {
          try {
            if (ev.source) {
              ev.source.postMessage({
                type: 'ppl-native-voice-response',
                reqId: d.reqId,
                transcript: '',
                errorCode: 'unavailable'
              }, '*');
            }
          } catch (e) {}
          return;
        }
        pendingTopNativeVoice = {
          sourceWindow: ev.source,
          reqId: String(d.reqId)
        };
        try {
          bridge.startVoiceRecognition(String(d.lang || 'pt-BR'), String(d.prompt || ''));
        } catch (e) {
          pendingTopNativeVoice = null;
          try {
            if (ev.source) {
              ev.source.postMessage({
                type: 'ppl-native-voice-response',
                reqId: d.reqId,
                transcript: '',
                errorCode: 'unavailable'
              }, '*');
            }
          } catch (err2) {}
        }
      } else if (d.type === 'ppl-native-voice-response' && d.reqId) {
        const waiter = iframeVoiceWaiters.get(String(d.reqId));
        if (waiter) {
          iframeVoiceWaiters.delete(String(d.reqId));
          try { waiter(String(d.transcript || '').trim(), String(d.errorCode || '').trim()); } catch (e) {}
        }
      }
    });

    function requestAndroidNativeVoice(lang, promptText) {
      return new Promise((resolve) => {
        let settled = false;
        const finish = (txt, err) => {
          if (settled) return;
          settled = true;
          resolve({ transcript: String(txt || '').trim(), errorCode: String(err || '').trim() });
        };
        const timer = setTimeout(() => finish('', 'timeout'), 30000);
        const done = (txt, err) => {
          clearTimeout(timer);
          finish(txt, err);
        };

        const localBridge = getLocalAndroidVoiceBridge();
        if (localBridge) {
          pendingTopNativeVoice = { callback: done };
          try {
            localBridge.startVoiceRecognition(String(lang || 'pt-BR'), String(promptText || ''));
          } catch (e) {
            pendingTopNativeVoice = null;
            done('', 'unavailable');
          }
          return;
        }

        if (window.parent && window.parent !== window) {
          const reqId = 'v_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
          iframeVoiceWaiters.set(reqId, done);
          try {
            window.parent.postMessage({
              type: 'ppl-native-voice-request',
              reqId,
              lang: String(lang || 'pt-BR'),
              prompt: String(promptText || '')
            }, '*');
            return;
          } catch (e) {
            iframeVoiceWaiters.delete(reqId);
          }
        }
        done('', 'unavailable');
      });
    }

    function pickBestRecorderMimeType() {
      if (typeof MediaRecorder === 'undefined') return '';
      if (typeof MediaRecorder.isTypeSupported !== 'function') return '';
      const candidates = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/mp4',
        'audio/ogg;codecs=opus',
        'audio/ogg'
      ];
      for (let i = 0; i < candidates.length; i++) {
        try {
          if (MediaRecorder.isTypeSupported(candidates[i])) return candidates[i];
        } catch (e) {}
      }
      return '';
    }

    function ensureUniversalVoiceStyles() {
      if (typeof document === 'undefined' || document.getElementById('ppl-universal-voice-css')) return;
      const st = document.createElement('style');
      st.id = 'ppl-universal-voice-css';
      st.textContent = [
        '.ppl-voice-mic-btn{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;min-width:32px;border-radius:50%;border:1px solid rgba(56,189,248,0.28);background:rgba(15,23,42,0.72);color:#bae6fd;cursor:pointer;padding:0;margin:0 4px;transition:all .18s ease;flex-shrink:0;}',
        '.ppl-voice-mic-btn:hover{background:rgba(56,189,248,0.2);color:#fff;border-color:#38bdf8;}',
        '.ppl-voice-mic-btn.listening,.ppl-voice-mic-btn.is-listening,.yt-search-mic-btn.listening{background:linear-gradient(135deg,#ef4444,#ec4899)!important;color:#fff!important;border-color:#fda4af!important;box-shadow:0 0 0 4px rgba(239,68,68,0.28),0 0 16px rgba(236,72,153,0.65)!important;animation:pplVoicePulse 1.15s infinite ease-in-out!important;}',
        '@keyframes pplVoicePulse{0%,100%{transform:scale(1);}50%{transform:scale(1.1);}}'
      ].join('\n');
      // Insere antes dos estilos da página para preservar dimensões customizadas de botões (ex.: #pl-agent-mic no /chat)
      const container = document.head || document.documentElement;
      if (container.firstChild) container.insertBefore(st, container.firstChild);
      else container.appendChild(st);
    }

    let currentUniversalVoiceSession = null;

    async function startUniversalVoice(opts) {
      opts = opts || {};
      const buttonEl = opts.buttonEl || null;
      const inputEl = opts.inputEl || null;
      const lang = opts.lang || 'pt-BR';
      const placeholderMsg = opts.placeholderMsg || '🎙️ Ouvindo... Fale agora!';
      const promptText = opts.prompt || placeholderMsg.replace(/^🎙️\s*/, '');

      ensureUniversalVoiceStyles();

      if (currentUniversalVoiceSession) {
        if (buttonEl && currentUniversalVoiceSession.buttonEl === buttonEl) {
          currentUniversalVoiceSession.stop();
          return;
        }
        currentUniversalVoiceSession.cancel();
      }

      if (document.activeElement && typeof document.activeElement.blur === 'function') {
        try { document.activeElement.blur(); } catch (e) {}
      }
      if (inputEl && typeof inputEl.blur === 'function') {
        try { inputEl.blur(); } catch (e) {}
      }

      const prevPlaceholder = inputEl ? (inputEl.getAttribute('placeholder') || '') : '';
      const prevTitle = buttonEl ? (buttonEl.getAttribute('title') || '') : '';

      const setUiListening = (active, customPlaceholder) => {
        if (buttonEl) {
          buttonEl.classList.toggle('listening', !!active);
          buttonEl.classList.toggle('is-listening', !!active);
          buttonEl.title = active ? '🎙️ Ouvindo... Toque para concluir' : prevTitle;
        }
        if (inputEl) {
          inputEl.placeholder = active ? (customPlaceholder || placeholderMsg) : prevPlaceholder;
        }
        if (typeof opts.onStateChange === 'function') {
          try { opts.onStateChange(active ? 'listening' : 'idle'); } catch (e) {}
        }
      };

      const deliverFinalText = (rawText) => {
        const clean = String(rawText || '').trim();
        setUiListening(false);
        currentUniversalVoiceSession = null;
        if (!clean) {
          if (typeof opts.onEnd === 'function') {
            try { opts.onEnd(false, ''); } catch (e) {}
          }
          return false;
        }
        if (inputEl) {
          inputEl.value = clean;
          inputEl.placeholder = prevPlaceholder;
          try { inputEl.dispatchEvent(new Event('input', { bubbles: true })); } catch (e) {}
        }
        if (typeof opts.onResult === 'function') {
          try { opts.onResult(clean); } catch (e) {}
        }
        if (typeof opts.onEnd === 'function') {
          try { opts.onEnd(true, clean); } catch (e) {}
        }
        return true;
      };

      if (typeof opts.onBeforeStart === 'function') {
        try { opts.onBeforeStart(); } catch (e) {}
      }

      // 1. APK Android Nativo (RecognizerIntent oficial do sistema Android)
      if (canUseAndroidNativeVoice()) {
        let cancelled = false;
        currentUniversalVoiceSession = {
          buttonEl,
          inputEl,
          stop: () => {},
          cancel: () => {
            cancelled = true;
            setUiListening(false);
            currentUniversalVoiceSession = null;
            if (typeof opts.onEnd === 'function') {
              try { opts.onEnd(false, ''); } catch (e) {}
            }
          }
        };
        setUiListening(true);
        const nativeRes = await requestAndroidNativeVoice(lang, promptText);
        if (cancelled) return;
        if (nativeRes.transcript) {
          deliverFinalText(nativeRes.transcript);
          return;
        }
        if (nativeRes.errorCode === 'cancelled' || nativeRes.errorCode === 'no-match') {
          if (nativeRes.errorCode === 'no-match' && inputEl) {
            inputEl.placeholder = '⚠️ Não entendi. Toque no microfone e fale novamente.';
            setTimeout(() => {
              if (inputEl && inputEl.placeholder.indexOf('Não entendi') !== -1) inputEl.placeholder = prevPlaceholder;
            }, 2400);
          } else {
            setUiListening(false);
          }
          if (buttonEl) {
            buttonEl.classList.remove('listening', 'is-listening');
            buttonEl.title = prevTitle;
          }
          currentUniversalVoiceSession = null;
          if (typeof opts.onEnd === 'function') {
            try { opts.onEnd(false, ''); } catch (e) {}
          }
          return;
        }
        // Se retornou 'unavailable' ou 'timeout', cai automaticamente para captura via WebView (Whisper / SpeechRecognition)
        currentUniversalVoiceSession = null;
      }

      // 2. Captura via MediaRecorder + /api/whisper (com fallback bidirecional para Web Speech API)
      const startWhisperCapture = async (allowSpeechFallback) => {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
          return false;
        }
        try {
          const stream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: true },
            video: false
          });
          const mimeType = pickBestRecorderMimeType();
          const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
          const chunks = [];
          recorder.ondataavailable = (ev) => {
            if (ev.data && ev.data.size > 0) chunks.push(ev.data);
          };

          let audioCtx = null;
          let analyser = null;
          let rafId = null;
          let silenceTimer = null;
          let maxTimer = null;
          let stopping = false;
          let cancelling = false;
          let hasSpoken = false;

          try {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if (Ctx) {
              audioCtx = new Ctx();
              if (audioCtx.state === 'suspended') {
                await audioCtx.resume().catch(() => {});
              }
              const srcNode = audioCtx.createMediaStreamSource(stream);
              analyser = audioCtx.createAnalyser();
              analyser.fftSize = 512;
              srcNode.connect(analyser);
            }
          } catch (e) {}

          const cleanupStream = () => {
            if (rafId) cancelAnimationFrame(rafId);
            if (silenceTimer) clearTimeout(silenceTimer);
            if (maxTimer) clearTimeout(maxTimer);
            try { stream.getTracks().forEach((t) => t.stop()); } catch (e) {}
            if (audioCtx && audioCtx.state !== 'closed') {
              try { audioCtx.close(); } catch (e) {}
            }
          };

          const finishRecording = () => {
            if (stopping) return;
            stopping = true;
            if (inputEl && !cancelling) {
              inputEl.placeholder = '⏳ Transcrevendo voz...';
            }
            if (typeof opts.onStateChange === 'function' && !cancelling) {
              try { opts.onStateChange('working'); } catch (e) {}
            }
            recorder.onstop = async () => {
              cleanupStream();
              if (cancelling) {
                setUiListening(false);
                currentUniversalVoiceSession = null;
                if (typeof opts.onEnd === 'function') {
                  try { opts.onEnd(false, ''); } catch (e) {}
                }
                return;
              }
              const blobType = mimeType || recorder.mimeType || 'audio/webm';
              const blob = new Blob(chunks, { type: blobType });
              if (!chunks.length || blob.size < 600) {
                setUiListening(false);
                currentUniversalVoiceSession = null;
                if (inputEl) {
                  inputEl.placeholder = '⚠️ Áudio muito curto. Fale novamente.';
                  setTimeout(() => {
                    if (inputEl && inputEl.placeholder.indexOf('muito curto') !== -1) inputEl.placeholder = prevPlaceholder;
                  }, 2400);
                }
                if (typeof opts.onEnd === 'function') {
                  try { opts.onEnd(false, ''); } catch (e) {}
                }
                return;
              }

              try {
                const isElectronFile = !!(window.torBrowserAPI && window.torBrowserAPI.isElectron && window.location.protocol === 'file:');
                const baseUrl = isElectronFile ? 'http://localhost:8080' : '';
                const res = await window.fetch(baseUrl + '/api/whisper', {
                  method: 'POST',
                  headers: { 'Content-Type': blobType },
                  body: blob
                });
                const data = await res.json().catch(() => ({}));
                if (res.ok && data && typeof data.text === 'string' && data.text.trim()) {
                  deliverFinalText(data.text.trim());
                  return;
                }
                if (allowSpeechFallback && startWebSpeechCapture(false)) {
                  return;
                }
                setUiListening(false);
                currentUniversalVoiceSession = null;
                if (inputEl) {
                  inputEl.placeholder = '⚠️ Não entendi. Tente falar mais perto.';
                  setTimeout(() => {
                    if (inputEl && inputEl.placeholder.indexOf('Não entendi') !== -1) inputEl.placeholder = prevPlaceholder;
                  }, 2600);
                }
                if (typeof opts.onEnd === 'function') {
                  try { opts.onEnd(false, ''); } catch (e) {}
                }
              } catch (err) {
                if (allowSpeechFallback && startWebSpeechCapture(false)) {
                  return;
                }
                setUiListening(false);
                currentUniversalVoiceSession = null;
                if (typeof opts.onError === 'function') {
                  try { opts.onError(err); } catch (e) {}
                }
                if (typeof opts.onEnd === 'function') {
                  try { opts.onEnd(false, ''); } catch (e) {}
                }
              }
            };
            try {
              recorder.stop();
            } catch (e) {
              cleanupStream();
              setUiListening(false);
              currentUniversalVoiceSession = null;
            }
          };

          currentUniversalVoiceSession = {
            buttonEl,
            inputEl,
            stop: () => finishRecording(),
            cancel: () => {
              cancelling = true;
              finishRecording();
            }
          };

          setUiListening(true);
          recorder.start(120);

          if (analyser) {
            const buf = new Uint8Array(analyser.fftSize);
            const monitor = () => {
              if (stopping) return;
              analyser.getByteTimeDomainData(buf);
              let sum = 0;
              for (let i = 0; i < buf.length; i++) sum += Math.abs(buf[i] - 128);
              const vol = sum / buf.length;
              if (typeof opts.onVolume === 'function') {
                try { opts.onVolume(vol, hasSpoken); } catch (e) {}
              }
              if (vol > 1.75) {
                hasSpoken = true;
                if (silenceTimer) {
                  clearTimeout(silenceTimer);
                  silenceTimer = null;
                }
              } else if (hasSpoken && !silenceTimer) {
                silenceTimer = setTimeout(() => finishRecording(), 1300);
              }
              rafId = requestAnimationFrame(monitor);
            };
            rafId = requestAnimationFrame(monitor);
          }

          maxTimer = setTimeout(() => {
            if (!stopping) finishRecording();
          }, 8500);
          return true;
        } catch (err) {
          return false;
        }
      };

      const startWebSpeechCapture = (allowWhisperFallback) => {
        const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SpeechRec) return false;
        const isElectron = !!(window.torBrowserAPI && window.torBrowserAPI.isElectron);
        if (isElectron && allowWhisperFallback) return false;
        try {
          const rec = new SpeechRec();
          rec.lang = lang;
          rec.continuous = false;
          rec.interimResults = true;
          rec.maxAlternatives = 1;
          let gotFinal = false;
          let lastInterim = '';
          let fellBack = false;

          rec.onresult = (ev) => {
            let interim = '';
            let finalTxt = '';
            for (let i = ev.resultIndex || 0; i < ev.results.length; i++) {
              const r = ev.results[i];
              if (!r || !r[0]) continue;
              if (r.isFinal) finalTxt += r[0].transcript;
              else interim += r[0].transcript;
            }
            const shown = (finalTxt || interim || '').trim();
            if (shown) {
              lastInterim = shown;
              if (inputEl) inputEl.value = shown;
              if (typeof opts.onInterim === 'function') {
                try { opts.onInterim(shown); } catch (e) {}
              }
            }
            if (finalTxt && finalTxt.trim()) {
              gotFinal = true;
              deliverFinalText(finalTxt.trim());
            }
          };

          rec.onerror = (ev) => {
            const code = String((ev && ev.error) || '');
            if (!gotFinal && allowWhisperFallback && code !== 'aborted') {
              fellBack = true;
              currentUniversalVoiceSession = null;
              startWhisperCapture(false).then((ok) => {
                if (!ok) {
                  setUiListening(false);
                  if (typeof opts.onEnd === 'function') {
                    try { opts.onEnd(false, ''); } catch (e) {}
                  }
                }
              });
              return;
            }
            if (!gotFinal) {
              setUiListening(false);
              currentUniversalVoiceSession = null;
              if (typeof opts.onEnd === 'function') {
                try { opts.onEnd(false, ''); } catch (e) {}
              }
            }
          };

          rec.onend = () => {
            if (fellBack || gotFinal) return;
            if (lastInterim) {
              gotFinal = true;
              deliverFinalText(lastInterim);
              return;
            }
            setUiListening(false);
            currentUniversalVoiceSession = null;
            if (typeof opts.onEnd === 'function') {
              try { opts.onEnd(false, ''); } catch (e) {}
            }
          };

          currentUniversalVoiceSession = {
            buttonEl,
            inputEl,
            stop: () => { try { rec.stop(); } catch (e) {} },
            cancel: () => {
              gotFinal = true;
              try { rec.abort(); } catch (e) {}
              setUiListening(false);
              currentUniversalVoiceSession = null;
              if (typeof opts.onEnd === 'function') {
                try { opts.onEnd(false, ''); } catch (e) {}
              }
            }
          };

          setUiListening(true);
          rec.start();
          return true;
        } catch (e) {
          return false;
        }
      };

      // Prioriza captura direta via microfone -> /api/whisper (Motor Local Whisper 100% gratuito no servidor),
      // funcionando em todos os navegadores/iframes/Electron/WebView, com fallback automático para Web Speech API!
      if (await startWhisperCapture(true)) return;
      if (startWebSpeechCapture(false)) return;

      setUiListening(false);
      currentUniversalVoiceSession = null;
      if (typeof opts.onError === 'function') {
        try { opts.onError(new Error('Microfone indisponível')); } catch (e) {}
      } else {
        alert('Não foi possível acessar o microfone. Verifique a permissão de áudio do aparelho ou navegador.');
      }
      if (typeof opts.onEnd === 'function') {
        try { opts.onEnd(false, ''); } catch (e) {}
      }
    }

    window.PapaleguasVoice = {
      start: startUniversalVoice,
      stop: function () {
        if (currentUniversalVoiceSession) currentUniversalVoiceSession.stop();
      },
      cancel: function () {
        if (currentUniversalVoiceSession) currentUniversalVoiceSession.cancel();
      },
      isActive: function () {
        return Boolean(currentUniversalVoiceSession);
      },
      canUseAndroidNativeVoice: canUseAndroidNativeVoice,
      pickBestRecorderMimeType: pickBestRecorderMimeType,
      attachButton: function (buttonEl, inputEl, submitFn, placeholderMsg) {
        if (!buttonEl || buttonEl.dataset.pplVoiceBound === '1') return;
        buttonEl.dataset.pplVoiceBound = '1';
        ensureUniversalVoiceStyles();
        buttonEl.addEventListener('click', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          startUniversalVoice({
            buttonEl,
            inputEl,
            placeholderMsg: placeholderMsg || '🎙️ Ouvindo... Fale sua pesquisa!',
            onResult: (spoken) => {
              if (typeof submitFn === 'function') submitFn(spoken);
            }
          });
        });
      }
    };
})();

