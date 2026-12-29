(function () {
  'use strict';

  function getDeferredPrompt() {
    var candidates = [];
    try { candidates.push(window.__plDeferredInstallPrompt, window.deferredInstallPrompt); } catch (e) {}
    try {
      if (window.parent && window.parent !== window) {
        candidates.push(window.parent.__plDeferredInstallPrompt, window.parent.deferredInstallPrompt);
      }
    } catch (e) {}
    try {
      if (window.top && window.top !== window && window.top !== window.parent) {
        candidates.push(window.top.__plDeferredInstallPrompt, window.top.deferredInstallPrompt);
      }
    } catch (e) {}
    for (var i = 0; i < candidates.length; i++) {
      var ev = candidates[i];
      if (ev && typeof ev.prompt === 'function') return ev;
    }
    return null;
  }

  function clearDeferredPrompt() {
    try { window.__plDeferredInstallPrompt = null; window.deferredInstallPrompt = null; } catch (e) {}
    try {
      if (window.parent && window.parent !== window) {
        window.parent.__plDeferredInstallPrompt = null;
        window.parent.deferredInstallPrompt = null;
      }
    } catch (e) {}
    try {
      if (window.top && window.top !== window && window.top !== window.parent) {
        window.top.__plDeferredInstallPrompt = null;
        window.top.deferredInstallPrompt = null;
      }
    } catch (e) {}
  }

  async function tryOneClickPwa(onOutcome) {
    var promptEvent = getDeferredPrompt();
    if (!promptEvent || typeof promptEvent.prompt !== 'function') {
      return { supported: false, accepted: false };
    }
    try {
      await promptEvent.prompt();
      var choice = null;
      try { choice = await promptEvent.userChoice; } catch (e) {}
      clearDeferredPrompt();
      if (typeof onOutcome === 'function') {
        try { onOutcome(choice); } catch (e) {}
      }
      var outcome = choice && choice.outcome ? choice.outcome : '';
      return {
        supported: true,
        accepted: outcome === 'accepted',
        outcome: outcome
      };
    } catch (err) {
      clearDeferredPrompt();
      return { supported: false, accepted: false };
    }
  }

  function getGuideContent(osId) {
    var id = String(osId || '').toLowerCase();
    if (id === 'ios') {
      return {
        title: '🍎 Como instalar no iPhone / iPad',
        subtitle: 'Siga um dos jeitos abaixo (leva menos de 30 segundos):',
        steps: [
          '<strong>Mais fácil (pelo Safari):</strong> toque no ícone <strong>Compartilhar (⎋)</strong> na barra inferior → <strong>"Adicionar à Tela de Início"</strong> → <strong>"Adicionar"</strong>.',
          '<strong>Pelo Perfil baixado:</strong> se o Safari mostrar <em>"Este site está tentando baixar um perfil"</em>, toque em <strong>"Permitir"</strong>.',
          'Abra o app <strong>Ajustes</strong> do iPhone → toque em <strong>"Perfil Baixado"</strong> (no topo) → <strong>"Instalar"</strong>.'
        ]
      };
    }
    if (id === 'windows') {
      return {
        title: '🪟 Instalador baixando! Siga os 3 passos:',
        subtitle: 'O navegador não instala sozinho por segurança — é só confirmar:',
        steps: [
          'Clique no ícone de <strong>Downloads</strong> no topo direito do navegador (ou aperte <code>Ctrl + J</code>).',
          'Clique em <strong><code>Instalar-Papaleguas-Windows.cmd</code></strong> (se aparecer aviso do Windows, clique em <em>"Mais informações"</em> → <em>"Executar assim mesmo"</em>).',
          'O ícone oficial do <strong>Papaléguas</strong> será criado na sua Área de Trabalho e abrirá em janela própria!'
        ]
      };
    }
    if (id === 'linux') {
      return {
        title: '🐧 Instalador baixando! Siga os 3 passos:',
        subtitle: 'Leva menos de 1 minuto para criar o ícone no seu menu:',
        steps: [
          'Abra sua pasta <strong>Downloads</strong> e localize <strong><code>instalar-papaleguas-linux.sh</code></strong>.',
          'Abra o Terminal na pasta e execute: <code>bash ~/Downloads/instalar-papaleguas-linux.sh</code>.',
          'O <strong>Papaléguas</strong> aparecerá no Menu de Aplicativos e na Área de Trabalho!'
        ]
      };
    }
    return {
      title: '⬇️ APK baixando! Siga os 3 passos:',
      subtitle: 'O Android pede sua confirmação para instalar o aplicativo:',
      steps: [
        'Puxe a barra de notificações no topo do celular e toque em <strong><code>Papaleguas-Android.apk</code></strong> (ou abra a pasta <strong>Downloads</strong>).',
        'Se o Android pedir permissão de segurança, toque em <strong>Configurações</strong> → ative <strong>"Permitir desta fonte"</strong> → volte.',
        'Toque em <strong>"Instalar"</strong> e depois em <strong>"Abrir"</strong>. O ícone do Papaléguas vai aparecer na sua tela inicial!'
      ]
    };
  }

  function closeGuide() {
    var existing = document.getElementById('pl-install-guide-overlay');
    if (existing) existing.remove();
  }

  var escBound = false;
  function bindEscOnce() {
    if (escBound) return;
    escBound = true;
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') closeGuide();
    });
  }

  function show(osId, opts) {
    if (!document || !document.body) return;
    opts = opts || {};
    bindEscOnce();
    closeGuide();

    var data = getGuideContent(osId);

    var overlay = document.createElement('div');
    overlay.id = 'pl-install-guide-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483640;background:rgba(2,6,23,0.82);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;padding:16px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;box-sizing:border-box;';

    var card = document.createElement('div');
    card.style.cssText = 'max-width:440px;width:100%;border-radius:18px;background:#0f172a;border:1px solid rgba(56,189,248,0.4);color:#f8fafc;box-shadow:0 24px 60px rgba(0,0,0,0.6);overflow:hidden;box-sizing:border-box;';

    var header = document.createElement('div');
    header.style.cssText = 'padding:18px 20px 12px 20px;border-bottom:1px solid rgba(148,163,184,0.16);display:flex;align-items:flex-start;justify-content:space-between;gap:12px;';

    var titleWrap = document.createElement('div');
    var titleEl = document.createElement('h3');
    titleEl.style.cssText = 'margin:0 0 4px 0;font-size:17px;font-weight:800;color:#f8fafc;line-height:1.3;';
    titleEl.textContent = data.title;
    var subEl = document.createElement('p');
    subEl.style.cssText = 'margin:0;font-size:12.5px;color:#94a3b8;line-height:1.4;';
    subEl.textContent = data.subtitle;
    titleWrap.appendChild(titleEl);
    titleWrap.appendChild(subEl);

    var closeX = document.createElement('button');
    closeX.type = 'button';
    closeX.setAttribute('aria-label', 'Fechar');
    closeX.textContent = '✕';
    closeX.style.cssText = 'background:rgba(148,163,184,0.12);border:1px solid rgba(148,163,184,0.25);color:#cbd5e1;width:30px;height:30px;border-radius:8px;cursor:pointer;font-size:14px;font-weight:700;flex-shrink:0;display:flex;align-items:center;justify-content:center;';
    closeX.addEventListener('click', closeGuide);

    header.appendChild(titleWrap);
    header.appendChild(closeX);

    var body = document.createElement('div');
    body.style.cssText = 'padding:16px 20px;display:flex;flex-direction:column;gap:12px;';

    for (var i = 0; i < data.steps.length; i++) {
      var row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:flex-start;gap:12px;background:rgba(255,255,255,0.03);border:1px solid rgba(148,163,184,0.14);border-radius:12px;padding:11px 12px;';

      var badge = document.createElement('span');
      badge.textContent = String(i + 1);
      badge.style.cssText = 'width:26px;height:26px;min-width:26px;border-radius:50%;background:linear-gradient(135deg,#0ea5e9,#10b981);color:#041017;font-weight:900;font-size:13px;display:flex;align-items:center;justify-content:center;margin-top:1px;';

      var text = document.createElement('div');
      text.style.cssText = 'font-size:13.5px;color:#e2e8f0;line-height:1.45;word-break:break-word;';
      text.innerHTML = data.steps[i];

      var codes = text.querySelectorAll('code');
      for (var c = 0; c < codes.length; c++) {
        codes[c].style.cssText = 'background:rgba(56,189,248,0.14);color:#7dd3fc;padding:1px 6px;border-radius:5px;font-size:12px;border:1px solid rgba(56,189,248,0.28);';
      }

      row.appendChild(badge);
      row.appendChild(text);
      body.appendChild(row);
    }

    var footer = document.createElement('div');
    footer.style.cssText = 'padding:12px 20px 18px 20px;display:flex;align-items:center;justify-content:flex-end;gap:10px;flex-wrap:wrap;';

    if (opts.downloadUrl) {
      var retryBtn = document.createElement('button');
      retryBtn.type = 'button';
      retryBtn.textContent = '⬇️ Baixar novamente';
      retryBtn.style.cssText = 'padding:10px 14px;border-radius:10px;background:rgba(255,255,255,0.06);border:1px solid rgba(148,163,184,0.3);color:#e2e8f0;font-size:13px;font-weight:700;cursor:pointer;';
      retryBtn.addEventListener('click', function () {
        try {
          window.location.href = opts.downloadUrl;
        } catch (e) {}
      });
      footer.appendChild(retryBtn);
    }

    var okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.textContent = '✅ Entendi';
    okBtn.style.cssText = 'padding:10px 20px;border-radius:10px;background:linear-gradient(135deg,#10b981,#06b6d4);border:none;color:#041017;font-size:13.5px;font-weight:800;cursor:pointer;box-shadow:0 6px 18px rgba(16,185,129,0.32);';
    okBtn.addEventListener('click', closeGuide);
    footer.appendChild(okBtn);

    card.appendChild(header);
    card.appendChild(body);
    card.appendChild(footer);
    overlay.appendChild(card);

    overlay.addEventListener('click', function (ev) {
      if (ev.target === overlay) closeGuide();
    });

    document.body.appendChild(overlay);
  }

  window.PapaleguasInstallGuide = {
    getDeferredPrompt: getDeferredPrompt,
    clearDeferredPrompt: clearDeferredPrompt,
    tryOneClickPwa: tryOneClickPwa,
    show: show,
    close: closeGuide
  };
})();
