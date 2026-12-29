'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const MUSICA_JS_PATH = path.join(__dirname, '..', 'src', 'musica.js');

function loadWatchdogHelper(navigatorOverride = { onLine: true }) {
  const src = fs.readFileSync(MUSICA_JS_PATH, 'utf8');
  const startMarker = 'function shouldTriggerStreamOpenWatchdog(';
  const endMarker = 'let consecutiveTrackErrorCount = 0;';
  const startIdx = src.indexOf(startMarker);
  assert.ok(startIdx !== -1, 'shouldTriggerStreamOpenWatchdog não encontrada em src/musica.js');
  const endIdx = src.indexOf(endMarker, startIdx);
  assert.ok(endIdx !== -1, 'Marcador final não encontrado em src/musica.js');

  const slice = src.slice(startIdx, endIdx);
  const ctx = { navigator: navigatorOverride };
  vm.runInNewContext(slice, ctx);
  return { src, fn: ctx.shouldTriggerStreamOpenWatchdog };
}

test('musica.js watchdog dispara quando play() foi iniciado mas stream travou antes de readyState >= 2', () => {
  const { src, fn } = loadWatchdogHelper({ onLine: true });

  // Caso crítico que falhava antes: após chamar play(), audio.paused é false enquanto readyState continua < 2
  const loadingAudio = { readyState: 0, paused: false, ended: false };
  assert.equal(fn(loadingAudio, false, false, 7, 7), true);
  assert.equal(fn({ readyState: 1, paused: false, ended: false }, false, false, 7, 7), true);

  // Já abriu frames suficientes (HAVE_CURRENT_DATA): não deve disparar
  assert.equal(fn({ readyState: 2, paused: false, ended: false }, false, false, 7, 7), false);

  // Garante que o bloco de playTrackAtIndex usa shouldTriggerStreamOpenWatchdog e limita skips consecutivos
  assert.match(src, /shouldTriggerStreamOpenWatchdog\(spotifyPreviewAudio,\s*awaitingUserGesture/);
  assert.match(src, /spotifyPreviewAudio\._retriedForSession !== sessionId/);
});

test('musica.js watchdog respeita NotAllowedError (awaitingUserGesture), pausa, sessão antiga e offline', () => {
  const { fn } = loadWatchdogHelper({ onLine: true });
  const stuckAudio = { readyState: 0, paused: true, ended: false };

  // Aguardando toque do usuário após NotAllowedError: não pode renovar nem pular faixa
  assert.equal(fn(stuckAudio, true, false, 3, 3), false);
  // Usuário pausou manualmente
  assert.equal(fn(stuckAudio, false, true, 3, 3), false);
  // Sessão obsoleta (usuário já trocou de faixa)
  assert.equal(fn(stuckAudio, false, false, 3, 4), false);
  // Faixa já finalizada
  assert.equal(fn({ readyState: 0, paused: false, ended: true }, false, false, 3, 3), false);

  // Offline: não deve tentar retry/skip de rede
  const { fn: fnOffline } = loadWatchdogHelper({ onLine: false });
  assert.equal(fnOffline({ readyState: 0, paused: false, ended: false }, false, false, 3, 3), false);
});

test('musica.js playNextTrack ignora retorno tardio de fetchMoreAiRecommendations se sessão mudou ou pausou', async () => {
  const src = fs.readFileSync(MUSICA_JS_PATH, 'utf8');
  const startIdx = src.indexOf('async function playNextTrack()');
  const endIdx = src.indexOf('function playPrevTrack()', startIdx);
  assert.ok(startIdx !== -1 && endIdx !== -1, 'playNextTrack não encontrada em src/musica.js');

  let resolveFetch;
  const playCalls = [];
  const ctx = {
    isShuffle: false,
    isRepeat: false,
    isCurrentPlaylistFavorite: false,
    currentTrackIndex: 0,
    currentPlaybackSessionId: 10,
    currentInfiniteQuery: 'rock',
    currentTracksList: [{ id: 1, title: 'Faixa 1', artist: 'A1' }],
    window: { playingTracksList: null, playingPlaylistName: 'Mix', isUserIntentionallyPaused: false },
    isPlayableMusicTrack: () => true,
    findNextPlayableTrackIndex: (_list, idx) => idx,
    playTrackAtIndex: (idx, fromClick) => playCalls.push({ idx, fromClick }),
    fetchMoreAiRecommendations: () => new Promise((r) => { resolveFetch = r; })
  };
  vm.runInNewContext(src.slice(startIdx, endIdx), ctx);

  const pending = ctx.playNextTrack();
  // Usuário troca de música manualmente enquanto fetchMoreAiRecommendations ainda está na rede
  ctx.currentPlaybackSessionId = 11;
  ctx.currentTracksList.push({ id: 2, title: 'Faixa 2', artist: 'A2' });
  resolveFetch([{ id: 2, title: 'Faixa 2', artist: 'A2' }]);
  await pending;

  assert.equal(playCalls.length, 0, 'playNextTrack obsoleto não deve sequestrar a sessão atual');
  assert.match(src, /spotifyPreviewAudio\.play\(\)\.catch\(\(\) => \{\}\)/);
});

test('server.js getAiMusicRecommendations usa cachePool limpo sem excludeSet para não envenenar musicRecCache', () => {
  const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'main', 'server.js'), 'utf8');
  const fnStart = serverSrc.indexOf('async function getAiMusicRecommendations(');
  const fnEnd = serverSrc.indexOf('function normalizeDjText(', fnStart);
  assert.ok(fnStart !== -1 && fnEnd !== -1);
  const slice = serverSrc.slice(fnStart, fnEnd);
  assert.match(slice, /let cachePool = mergeMusicTracks\(trackGroups, q, new Set\(\), 48\)/);
  assert.match(slice, /musicRecCache\.set\(cacheKey,\s*\{\s*timestamp:\s*Date\.now\(\),\s*results:\s*cachePool,\s*summary\s*\}\)/);
});

test('musica.js playNextTrack em shuffle reaproveita faixa pre-planejada e spHeroSub usa setHeroArtistStatus seguro', async () => {
  const src = fs.readFileSync(MUSICA_JS_PATH, 'utf8');
  assert.match(src, /function setHeroArtistStatus\(/);
  assert.doesNotMatch(src, /spHeroSub\.innerHTML\s*=[^\n]*track\.artist/);

  const startIdx = src.indexOf('async function playNextTrack()');
  const endIdx = src.indexOf('function playPrevTrack()', startIdx);
  const playCalls = [];
  const ctx = {
    isShuffle: true,
    isRepeat: false,
    isCurrentPlaylistFavorite: false,
    currentTrackIndex: 0,
    currentPlaybackSessionId: 5,
    currentTracksList: [
      { id: 1, title: 'T1', artist: 'A1' },
      { id: 2, title: 'T2', artist: 'A2' },
      { id: 3, title: 'T3', artist: 'A3' }
    ],
    window: { playingTracksList: null },
    isPlayableMusicTrack: () => true,
    pickNextTrackIndexForAutoTransition: (reuse) => (reuse ? 2 : 1),
    playTrackAtIndex: (idx, fromClick) => playCalls.push({ idx, fromClick })
  };
  vm.runInNewContext(src.slice(startIdx, endIdx), ctx);
  await ctx.playNextTrack();
  assert.deepEqual(playCalls, [{ idx: 2, fromClick: false }]);
});
