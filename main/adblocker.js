// Módulo Adblocker nativo para Papaléguas Tor Browser
// Bloqueia anúncios, rastreadores, scripts invasivos e popups via WebRequest, PPL nativo e injeção de CSS
let urlFilterPpl = null;
let adblockEnginePpl = null;
try {
  const pplRuntime = require('../papaleguas-lang/runtime');
  urlFilterPpl = pplRuntime.loadNativeModule('url_filter');
  adblockEnginePpl = pplRuntime.loadNativeModule('adblock_engine');
} catch (e) {
  try { urlFilterPpl = require('../papaleguas-lang/active/url_filter.ppl.node'); } catch (e2) {}
}

const adBlockPatterns = [
  // Google Ads & DoubleClick
  '*://*.doubleclick.net/*',
  '*://*.googlesyndication.com/*',
  '*://*.googleadservices.com/*',
  '*://*.google-analytics.com/*',
  '*://pagead2.googlesyndication.com/*',
  '*://adservice.google.com/*',
  '*://adservice.google.com.*/*',
  '*://*.admob.com/*',
  '*://*.adsafeprotected.com/*',
  
  // Principais redes de anúncios mundiais e brasileiras
  '*://*.adnxs.com/*',
  '*://*.criteo.com/*',
  '*://*.criteo.net/*',
  '*://*.rubiconproject.com/*',
  '*://*.pubmatic.com/*',
  '*://*.taboola.com/*',
  '*://*.outbrain.com/*',
  '*://*.openx.net/*',
  '*://*.adroll.com/*',
  '*://*.zergnet.com/*',
  '*://*.revcontent.com/*',
  '*://*.smartadserver.com/*',
  '*://*.advertising.com/*',
  '*://*.adblade.com/*',
  '*://*.popads.net/*',
  '*://*.propellerads.com/*',
  '*://*.clickadu.com/*',
  '*://*.exoclick.com/*',
  '*://*.trafficjunky.net/*',
  '*://*.ad-delivery.net/*',
  '*://*.amazon-adsystem.com/*',
  '*://*.scorecardresearch.com/*',
  '*://*.hotjar.com/*',
  '*://*.quantserve.com/*',
  '*://*.moatads.com/*',
  '*://*.casalemedia.com/*',
  '*://*.adsystem.com/*',
  '*://*.adform.net/*',
  '*://*.adtrue.com/*',
  '*://*.mgid.com/*',
  '*://*.adsterra.com/*',
  '*://*.trafficfactory.biz/*',
  '*://*.infolinks.com/*',
  '*://*.media.net/*',
  '*://*.serving-sys.com/*',
  '*://*.lijit.com/*',
  '*://*.yieldmo.com/*',
  '*://*.bidswitch.net/*',
  '*://*.gumgum.com/*',
  '*://*.teads.tv/*',
  '*://*.unruly.co/*',
  '*://*.appnexus.com/*',
  '*://*.uncoverrumour.com/*',
  '*://*.syndication.exoclick.com/*',
  '*://*.monetag.com/*',
  '*://*.hilltopads.com/*',
  '*://*.adcash.com/*',
  '*://*.yandex.ru/ads/*',
  '*://*.alwingulla.com/*',
  '*://*.deloplen.com/*',
  '*://*.coinhive.com/*',
  // Redes de anti-bot/popunder/redirect de anúncios que sequestram abas com JS (ex.: AdscoreInit)
  '*://*.adsco.re/*',
  '*://*.adscore.com/*',
  '*://*.popcash.net/*',
  '*://*.juicyads.com/*',
  '*://*.acscdn.com/*',
  '*://*.onclickalgo.com/*',
  '*://*.highperformanceformat.com/*',
  '*://*.profitablegatecpm.com/*',
  '*://*.effectivegatecpm.com/*',
  '*://*.doublepimp.com/*',
  '*://*.realsrv.com/*',
  '*://*.magsrv.com/*',
  '*://*.tsyndicate.com/*'
];

// Palavras-chave no caminho da URL que indicam publicidade/tracking
const adKeywords = [
  '/ads.js',
  '/ad.js',
  '/advert.js',
  '/ads/ad',
  '/ads_min.js',
  '/adserver',
  '/ad-banner',
  '/banner_ads',
  '/pagead/',
  '/wp-content/plugins/adrotate',
  '/wp-content/plugins/ad-inserter',
  '/gpt.js',
  '/prebid.js',
  '/analytics.js',
  'banner-ad',
  'popup-ad'
];

let adblockEnabled = true;
let blockedCount = 0;

// CSS para remover containers e espaços em branco de anúncios nas páginas
const adHideCSS = `
  /* Ocultar containers de anúncios comuns */
  ins.adsbygoogle,
  div[id^="google_ads_iframe"],
  iframe[id^="google_ads_iframe"],
  div[class*="ad-container"],
  div[class*="ad_container"],
  div[class*="ad-banner"],
  div[class*="ad_banner"],
  div[class*="ad-slot"],
  div[class*="ad_slot"],
  div[class*="advertisement"],
  div[class*="advertising"],
  div[id*="advertisement"],
  div[id*="advertising"],
  div[class*="taboola"],
  div[id*="taboola"],
  div[class*="outbrain"],
  div[id*="outbrain"],
  .ad-wrapper,
  .advert-wrapper,
  .sponsor-post,
  .sponsored-content,
  .sponsored-links,
  [data-ad-client],
  [data-ad-slot],
  [data-google-query-id],
  [id^="ad_unit"],
  [class^="ad_unit"] {
    display: none !important;
    visibility: hidden !important;
    height: 0 !important;
    width: 0 !important;
    opacity: 0 !important;
    pointer-events: none !important;
  }
`;

const SAFE_ALLOWLIST_DOMAINS = [
  'youtube.com',
  'googlevideo.com',
  'youtu.be',
  'ytimg.com',
  'gstatic.com',
  'googleapis.com',
  'googleusercontent.com',
  'spotify.com',
  'scdn.co',
  'spoti.fi',
  'maistocadas.mus.br',
  'pluto.tv',
  'plex.tv',
  'plex.direct',
  'plex.services',
  'instagram.com',
  'cdninstagram.com',
  'facebook.com',
  'fbcdn.net',
  'tiktok.com',
  'twitter.com',
  'x.com',
  'threads.net',
  'whatsapp.com'
];

const EMBED_HOST_PREFIXES = [
  'vidsrc',
  'vidlink',
  'autoembed',
  '123embed',
  'embedder',
  'embedplayer',
  'cloudorchestranova',
  'embed69',
  'superflix',
  'brasilstream',
  'jmvstream'
];

function parseUrlParts(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return {
      host: String(u.hostname || '').toLowerCase().replace(/\.+$/, ''),
      pathname: String(u.pathname || '').toLowerCase(),
      pathAndQuery: (String(u.pathname || '') + String(u.search || '')).toLowerCase()
    };
  } catch (e) {
    return { host: '', pathname: '', pathAndQuery: String(rawUrl || '').toLowerCase() };
  }
}

function hostMatchesDomain(host, domain) {
  return Boolean(host && (host === domain || host.endsWith('.' + domain)));
}

function extractUrlHost(rawUrl) {
  if (!rawUrl) return '';
  try {
    return String(new URL(String(rawUrl)).hostname || '').toLowerCase().replace(/\.+$/, '');
  } catch (e) {
    return '';
  }
}

function matchesAdPattern(url, host, pathname, pattern) {
  const withoutScheme = String(pattern || '').replace(/^\*:\/\//, '');
  const slashIdx = withoutScheme.indexOf('/');
  const hostPat = slashIdx === -1 ? withoutScheme : withoutScheme.slice(0, slashIdx);
  const pathPat = slashIdx === -1 ? '' : withoutScheme.slice(slashIdx).replace(/\*+$/g, '');

  let hostOk = false;
  if (host) {
    if (hostPat.startsWith('*.')) {
      hostOk = hostMatchesDomain(host, hostPat.slice(2));
    } else if (hostPat.endsWith('.*')) {
      hostOk = host.startsWith(hostPat.slice(0, -1));
    } else {
      hostOk = hostMatchesDomain(host, hostPat);
    }
  } else {
    const clean = pattern.replace(/\*/g, '').replace('://', '');
    hostOk = url.includes(clean);
  }
  if (!hostOk) return false;
  if (!pathPat || pathPat === '/') return true;
  return pathname.startsWith(pathPat);
}

function isKnownAdHost(url, host, pathname) {
  if (!host) return false;
  if (adblockEnginePpl && typeof adblockEnginePpl.should_block_ad_url === 'function' && adblockEnginePpl.should_block_ad_url(`https://${host}/`)) {
    return true;
  }
  return adBlockPatterns.some((pattern) => matchesAdPattern(url, host, pathname, pattern));
}

function evaluateAdblockRequest(details) {
  if (!adblockEnabled) {
    return { cancel: false };
  }

  const url = String((details && details.url) || '').toLowerCase();
  if (!url || url.startsWith('file://')) {
    return { cancel: false };
  }

  if (urlFilterPpl && typeof urlFilterPpl.is_ip_leak_or_stun_url === 'function' && urlFilterPpl.is_ip_leak_or_stun_url(url)) {
    blockedCount++;
    return { cancel: true };
  }

  const { host, pathname, pathAndQuery } = parseUrlParts(url);

  // Bloqueia anúncios, métricas e páginas de configurações/conta do Spotify por segurança (via PPL nativo quando disponível)
  if (hostMatchesDomain(host, 'spotify.com') || hostMatchesDomain(host, 'scdn.co') || hostMatchesDomain(host, 'spoti.fi')) {
    if (urlFilterPpl && typeof urlFilterPpl.is_spotify_restricted_url === 'function') {
      if (urlFilterPpl.is_spotify_restricted_url(url)) {
        blockedCount++;
        return { cancel: true };
      }
    } else if (
      pathname.includes('/account') ||
      pathname.includes('/preferences') ||
      pathname.includes('/settings') ||
      url.includes('accounts.spotify.com/status') ||
      url.includes('accounts.spotify.com/change-password') ||
      pathname.includes('/ad-logic/') ||
      pathname.includes('/ads/') ||
      pathname.includes('/ad/') ||
      (host === 'audio-ak-spotify-com.akamaized.net' && pathname.includes('/ad/')) ||
      host === 'heads-fa.spotify.com' ||
      (host === 'spclient.wg.spotify.com' && (pathname.startsWith('/ads/') || pathname.startsWith('/ad-logic/') || pathname.startsWith('/commercial-video/')))
    ) {
      blockedCount++;
      return { cancel: true };
    }
  }

  const isLocalHost = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  const isGoogleSafe = hostMatchesDomain(host, 'google.com')
    && !host.startsWith('adservice.google.')
    && !pathname.startsWith('/pagead/')
    && !pathname.startsWith('/aclk');
  const initHost = extractUrlHost(details && details.initiator);
  const refHost = extractUrlHost(details && details.referrer);
  const isPlexOrPlutoInitiator =
    hostMatchesDomain(initHost, 'plex.tv') ||
    hostMatchesDomain(refHost, 'plex.tv') ||
    hostMatchesDomain(initHost, 'pluto.tv') ||
    hostMatchesDomain(refHost, 'pluto.tv');
  const isEmbedHost = EMBED_HOST_PREFIXES.some((prefix) => host.startsWith(prefix) || host.includes('.' + prefix));
  const isMediaDrmOrEmbedAllow =
    pathname.endsWith('.m3u8') ||
    pathname.endsWith('.ts') ||
    isEmbedHost ||
    host.includes('widevine') ||
    pathname.includes('/license') ||
    pathname.includes('/drm/') ||
    isPlexOrPlutoInitiator;

  // Não bloqueia fluxos essenciais de autenticação Google, DRM, IPTV streams, Spotify, YouTube e Players de Filmes
  // (verificados por hostname/pathname reais e !isKnownAdHost para impedir bypass via /drm/, /license, widevine, embed substring ou Plex/Pluto)
  if (
    isLocalHost ||
    isGoogleSafe ||
    SAFE_ALLOWLIST_DOMAINS.some((domain) => hostMatchesDomain(host, domain)) ||
    (isMediaDrmOrEmbedAllow && !isKnownAdHost(url, host, pathname))
  ) {
    return { cancel: false };
  }

  // Verifica domínios de anúncios e trackers via Papaléguas Lang (.ppl.node) em C nativo primeiro
  if (adblockEnginePpl && typeof adblockEnginePpl.should_block_ad_url === 'function' && adblockEnginePpl.should_block_ad_url(url)) {
    blockedCount++;
    return { cancel: true };
  }
  if (urlFilterPpl && typeof urlFilterPpl.is_ad_domain_or_keyword === 'function' && urlFilterPpl.is_ad_domain_or_keyword(url)) {
    blockedCount++;
    return { cancel: true };
  }

  // Fallback JS para padrões complementares
  const isAdDomain = adBlockPatterns.some((pattern) => matchesAdPattern(url, host, pathname, pattern));
  const hasAdKeyword = adKeywords.some((kw) => pathAndQuery.includes(kw));

  if (isAdDomain || hasAdKeyword) {
    blockedCount++;
    return { cancel: true };
  }

  return { cancel: false };
}

function setupAdblocker(sessionInstance) {
  if (!sessionInstance || !sessionInstance.webRequest) return;

  sessionInstance.webRequest.onBeforeRequest({ urls: ['*://*/*'] }, (details, callback) => {
    callback(evaluateAdblockRequest(details));
  });
}

function getAdblockStatus() {
  return {
    enabled: adblockEnabled,
    blockedCount,
    pplActive: Boolean(urlFilterPpl)
  };
}

function toggleAdblock(enabled) {
  if (typeof enabled === 'boolean') {
    adblockEnabled = enabled;
  } else {
    adblockEnabled = !adblockEnabled;
  }
  return getAdblockStatus();
}

module.exports = {
  setupAdblocker,
  evaluateAdblockRequest,
  getAdblockStatus,
  toggleAdblock,
  adHideCSS
};
