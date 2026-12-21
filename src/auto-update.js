// Papaléguas PWA Updater (Modo Manual — Sem Atualização/Reload Automático da Página)
// Mantém o Service Worker registrado para cache/offline, mas NUNCA recarrega a página automaticamente.
(function () {
  'use strict';

  // 1. SE ESTIVER DENTRO DE UM IFRAME: NUNCA EXECUTAR.
  try {
    if (window.parent && window.parent !== window) return;
    if (window.top && window.top !== window) return;
  } catch (e) {
    return;
  }

  var hasServiceWorker = (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && navigator.serviceWorker);

  function getApiBaseUrl() {
    try {
      if (window.torBrowserAPI && window.torBrowserAPI.isElectron && window.location && window.location.protocol === 'file:') {
        return 'http://localhost:8080';
      }
    } catch (e) {}
    return '';
  }

  function showUpdateToast(msg) {
    try {
      var id = 'pl-update-toast-banner';
      var el = document.getElementById(id);
      if (!el) {
        el = document.createElement('div');
        el.id = id;
        el.style.cssText = 'position:fixed;top:16px;left:50%;transform:translateX(-50%);'
          + 'background:rgba(10,15,26,0.96);color:#00f0ff;border:1px solid rgba(0,240,255,0.7);'
          + 'border-radius:30px;padding:9px 20px;font-size:13px;font-weight:700;'
          + 'box-shadow:0 10px 30px rgba(0,0,0,0.85),0 0 18px rgba(0,240,255,0.45);'
          + 'z-index:9999999;display:flex;align-items:center;gap:8px;'
          + 'font-family:Outfit,system-ui,sans-serif;pointer-events:none;transition:all 0.3s ease;';
        if (document.body) {
          document.body.appendChild(el);
        } else {
          document.addEventListener('DOMContentLoaded', function () {
            if (!document.getElementById(id)) document.body.appendChild(el);
          });
        }
      }
      el.textContent = '';
      var icon = document.createElement('span');
      icon.style.fontSize = '15px';
      icon.textContent = '⚡';
      el.appendChild(icon);
      el.appendChild(document.createTextNode(' ' + String(msg || '')));
      setTimeout(function () {
        try { if (el && el.parentNode) el.parentNode.removeChild(el); } catch (e) {}
      }, 4000);
    } catch (e) {}
  }

  function clearObsoleteCaches() {
    if (!window.caches || typeof window.caches.keys !== 'function') {
      return Promise.resolve();
    }
    return window.caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        if (String(k).indexOf('papaleguas-pwa-') === 0) {
          return window.caches.delete(k);
        }
        return Promise.resolve(false);
      }));
    }).catch(function () {});
  }

  function showClickableUpdateBanner(serverVer) {
    try {
      var id = 'pl-update-ready-pill';
      if (document.getElementById(id)) return;
      var shortVer = String(serverVer || '').replace(/^2026\.\d{2}\.\d{2}-/, '');
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.id = id;
      btn.style.cssText = 'position:fixed;top:max(12px,env(safe-area-inset-top));left:50%;transform:translateX(-50%);'
        + 'background:linear-gradient(135deg,#0284c7,#10b981);color:#fff;border:1px solid rgba(255,255,255,0.35);'
        + 'border-radius:999px;padding:9px 18px;font-size:12.5px;font-weight:800;cursor:pointer;'
        + 'box-shadow:0 10px 28px rgba(0,0,0,0.65),0 0 18px rgba(16,185,129,0.45);'
        + 'z-index:9999999;display:inline-flex;align-items:center;gap:8px;white-space:nowrap;'
        + 'font-family:Outfit,system-ui,sans-serif;';
      var label = document.createElement('span');
      label.textContent = '⚡ Nova versão ' + shortVer + ' disponível • Toque para atualizar';
      btn.appendChild(label);
      btn.addEventListener('click', function () {
        try { if (btn.parentNode) btn.parentNode.removeChild(btn); } catch (e) {}
        triggerManualUpdate();
      });
      var mount = function () {
        if (document.body && !document.getElementById(id)) document.body.appendChild(btn);
      };
      if (document.body) mount();
      else document.addEventListener('DOMContentLoaded', mount);
    } catch (e) {}
  }

  var lastVerCheckMs = 0;

  // Consulta a versão do servidor (sem nunca recarregar automaticamente enquanto o usuário usa o app)
  function checkServerVersion(force) {
    var now = Date.now();
    if (!force && now - lastVerCheckMs < 15000) return Promise.resolve(null);
    lastVerCheckMs = now;
    return fetch(getApiBaseUrl() + '/api/session-info?_pl_upd=' + now, { cache: 'no-store' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (data) {
        if (!data || !data.serverVersion) return null;
        var serverVer = String(data.serverVersion).trim();
        var prevVer = '';
        try { prevVer = localStorage.getItem('pl_app_version') || ''; } catch (e) {}
        var modalVerEl = document.getElementById('install-modal-app-version');
        if (modalVerEl) {
          modalVerEl.textContent = 'Versão ' + serverVer;
        }
        if (prevVer && prevVer !== serverVer) {
          showClickableUpdateBanner(serverVer);
          if (hasServiceWorker) {
            try {
              navigator.serviceWorker.getRegistration().then(function (reg) {
                if (reg && typeof reg.update === 'function') reg.update().catch(function () {});
              }).catch(function () {});
            } catch (e) {}
          }
        } else {
          try { localStorage.setItem('pl_app_version', serverVer); } catch (e) {}
        }
        return serverVer;
      })
      .catch(function () { return null; });
  }

  // Registra o Service Worker normalmente (quando suportado) e dispara verificação de nova versão
  if (hasServiceWorker && typeof navigator.serviceWorker.register === 'function') {
    navigator.serviceWorker.register('/sw.js', {
      scope: '/',
      updateViaCache: 'none'
    }).then(function (reg) {
      if (reg && typeof reg.update === 'function') {
        reg.update().catch(function () {});
      }
    }).catch(function (err) {
      console.warn('[PWA] Falha no registro do Service Worker:', err);
    });
  }

  setTimeout(checkServerVersion, 1200);
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) checkServerVersion();
    });
  }

  var isUpdating = false;

  // Atualização manual acionada somente quando o usuário clicar explicitamente em "Atualizar Agora"
  function triggerManualUpdate() {
    if (isUpdating) return Promise.resolve();
    isUpdating = true;
    showUpdateToast('Verificando e atualizando app...');
    try {
      localStorage.removeItem('pl_last_attempted_ver');
      localStorage.removeItem('pl_last_attempt_ts');
      localStorage.removeItem('pl_app_version');
    } catch (e) {}

    var cacheClearedPromise = clearObsoleteCaches();

    return new Promise(function (resolve) {
      var reloaded = false;
      var fallbackTimer = null;

      function onControllerChange() {
        finishReload();
      }

      function finishReload() {
        if (reloaded) return;
        reloaded = true;
        if (fallbackTimer) {
          clearTimeout(fallbackTimer);
          fallbackTimer = null;
        }
        if (hasServiceWorker && typeof navigator.serviceWorker.removeEventListener === 'function') {
          try { navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange); } catch (e) {}
        }
        try { window.location.reload(); } catch (e) {}
        resolve();
      }

      fallbackTimer = setTimeout(finishReload, 3500);

      if (!hasServiceWorker || typeof navigator.serviceWorker.getRegistration !== 'function') {
        cacheClearedPromise.then(finishReload).catch(finishReload);
        return;
      }

      if (typeof navigator.serviceWorker.addEventListener === 'function') {
        navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);
      }

      function activateWorker(worker) {
        if (!worker) return false;
        try {
          if (worker.state === 'installed' && typeof worker.postMessage === 'function') {
            worker.postMessage({ type: 'SKIP_WAITING' });
            return true;
          }
          if (typeof worker.addEventListener === 'function') {
            var onState = function () {
              if (worker.state === 'installed' && typeof worker.postMessage === 'function') {
                try { worker.removeEventListener('statechange', onState); } catch (e) {}
                worker.postMessage({ type: 'SKIP_WAITING' });
              }
            };
            worker.addEventListener('statechange', onState);
            return true;
          }
        } catch (e) {}
        return false;
      }

      var swReadyPromise = navigator.serviceWorker.getRegistration().then(function (reg) {
        if (!reg) return false;
        var waitingActivated = false;
        if (typeof reg.addEventListener === 'function') {
          reg.addEventListener('updatefound', function () {
            if (reg.installing) waitingActivated = activateWorker(reg.installing) || waitingActivated;
          });
        }
        if (typeof reg.update !== 'function') {
          if (reg.waiting) waitingActivated = activateWorker(reg.waiting) || waitingActivated;
          if (reg.installing) waitingActivated = activateWorker(reg.installing) || waitingActivated;
          return waitingActivated;
        }
        return reg.update().then(function () {
          if (reg.waiting) waitingActivated = activateWorker(reg.waiting) || waitingActivated;
          if (reg.installing) waitingActivated = activateWorker(reg.installing) || waitingActivated;
          return waitingActivated;
        }).catch(function () {
          if (reg.waiting) waitingActivated = activateWorker(reg.waiting) || waitingActivated;
          if (reg.installing) waitingActivated = activateWorker(reg.installing) || waitingActivated;
          return waitingActivated;
        });
      }).catch(function () { return false; });

      Promise.all([cacheClearedPromise, swReadyPromise]).then(function (results) {
        var hasPendingActivation = Boolean(results && results[1]);
        if (!hasPendingActivation) {
          finishReload();
        } else {
          setTimeout(finishReload, 900);
        }
      }).catch(finishReload);
    });
  }

  window.papaleguasCheckUpdate = checkServerVersion;
  window.papaleguasForceUpdate = triggerManualUpdate;
})();
