'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const MUSICA_JS_PATH = path.join(__dirname, '..', 'src', 'musica.js');

function extractSlice(src, startMarker, endMarker) {
  const startIdx = src.indexOf(startMarker);
  assert.ok(startIdx !== -1, `Marcador inicial não encontrado: ${startMarker}`);
  const endIdx = src.indexOf(endMarker, startIdx);
  assert.ok(endIdx !== -1, `Marcador final não encontrado: ${endMarker}`);
  return src.slice(startIdx, endIdx);
}

function buildPreloadHarness() {
  const src = fs.readFileSync(MUSICA_JS_PATH, 'utf8');
  const preloadFnCode = extractSlice(
    src,
    'let lastStandbyPreloadToken = \'\';',
    '// Manda o servidor resolver a lista inteira em lote'
  );

  function makeDeck() {
    let _src = '';
    return {
      dataset: {},
      readyState: 0,
      networkState: 0,
      error: null,
      paused: true,
      currentTime: 0,
      preload: '',
      loadCalls: 0,
      pauseCalls: 0,
      srcHistory: [],
      get src() { return _src; },
      set src(v) {
        _src = String(v || '');
        this.srcHistory.push(_src);
      },
      pause() { this.pauseCalls += 1; this.paused = true; },
      load() {
        this.loadCalls += 1;
        this.networkState = 2; // NETWORK_LOADING (ainda buffering, readyState = 0)
      }
    };
  }

  const deckA = makeDeck();
  const deckB = makeDeck();
  const prewarmCalls = [];
  let offlineLookupCalls = 0;
  let pendingOfflineResolvers = [];

  const ctx = {
    isCrossfading: false,
    spotifyPreviewAudio: deckA,
    musicDeckA: deckA,
    musicDeckB: deckB,
    currentTrackIndex: 0,
    currentPlaybackSessionId: 1,
    currentTracksList: [
      { id: 1, title: 'Faixa 1', artist: 'Artista 1' },
      { id: 2, title: 'Faixa 2', artist: 'Artista 2' },
      { id: 3, title: 'Faixa 3', artist: 'Artista 3' }
    ],
    window: { playingTracksList: null },
    navigator: { onLine: true },
    encodeURIComponent,
    getStandbyMusicDeck() {
      return ctx.spotifyPreviewAudio === deckA ? deckB : deckA;
    },
    findNextPlayableTrackIndex(list, idx) {
      return idx >= 0 && idx < list.length ? idx : -1;
    },
    offlineTrackKey(t) {
      return `${String(t.title || '').toLowerCase()} - ${String(t.artist || '').toLowerCase()}`;
    },
    prewarmPlaylistOnServer(tracks) {
      prewarmCalls.push(tracks.map((t) => t.title));
    },
    setDeckOutputLevel() {},
    resolveMediaUrl(u) { return `https://papaleguas.app${u}`; },
    getOfflineTrackUrl(track) {
      offlineLookupCalls += 1;
      return new Promise((resolve) => {
        pendingOfflineResolvers.push({ track, resolve });
      });
    },
    flushOffline(url = '') {
      const batch = pendingOfflineResolvers.splice(0);
      batch.forEach((entry) => entry.resolve(url));
    }
  };
  ctx.window.playingTracksList = ctx.currentTracksList;

  vm.createContext(ctx);
  vm.runInContext(preloadFnCode, ctx);

  return {
    ctx,
    deckA,
    deckB,
    getPrewarmCount: () => prewarmCalls.length,
    getOfflineLookupCalls: () => offlineLookupCalls,
    flushOffline: ctx.flushOffline
  };
}

test('preloadNextTrackStream nao aborta stream nem consulta IndexedDB repetidamente durante timeupdate', async () => {
  const h = buildPreloadHarness();

  // Simula 20 ticks seguidos de timeupdate (~5s) enquanto standby ainda está em networkState=2, readyState=0
  for (let i = 0; i < 20; i++) {
    h.ctx.preloadNextTrackStream(1);
    if (i === 0) await Promise.resolve();
    if (i === 1) h.flushOffline('');
    await Promise.resolve();
  }

  assert.equal(h.getOfflineLookupCalls(), 1, 'Deve consultar getOfflineTrackUrl apenas 1 vez para a mesma faixa/sessão');
  assert.equal(h.getPrewarmCount(), 1, 'Deve chamar prewarmPlaylistOnServer apenas 1 vez');
  assert.equal(h.deckB.loadCalls, 1, 'Deve chamar standby.load() apenas 1 vez sem abortar a conexão em andamento');
  assert.equal(h.deckB.srcHistory.length, 1, 'Deve atribuir standby.src apenas 1 vez');
  assert.equal(h.deckB.dataset.preloadedKey, 'faixa 2 - artista 2');
});

test('preloadNextTrackStream ignora callback atrasado apos troca de sessao ou inicio de crossfade', async () => {
  const h = buildPreloadHarness();

  h.ctx.preloadNextTrackStream(1);
  // Usuário troca de música antes da resposta assíncrona do IndexedDB voltar
  h.ctx.currentPlaybackSessionId = 2;
  h.flushOffline('');
  await Promise.resolve();

  assert.equal(h.deckB.loadCalls, 0, 'Callback antigo não pode carregar áudio na sessão nova');

  // Nova sessão deve conseguir pré-carregar normalmente
  h.ctx.preloadNextTrackStream(2);
  h.flushOffline('');
  await Promise.resolve();
  assert.equal(h.deckB.loadCalls, 1);
  assert.equal(h.deckB.dataset.preloadedKey, 'faixa 3 - artista 3');

  // Se crossfade estiver ativo, não deve tocar no standby
  h.ctx.currentPlaybackSessionId = 3;
  h.ctx.isCrossfading = true;
  h.ctx.preloadNextTrackStream(1);
  assert.equal(h.deckB.loadCalls, 1);
});

test('playTrackAtIndex reaproveita deck pre-carregado com networkState=2 sem reiniciar stream', () => {
  const src = fs.readFileSync(MUSICA_JS_PATH, 'utf8');
  assert.match(
    src,
    /const deckAlreadyPreloaded = Boolean\([\s\S]*?spotifyPreviewAudio\.readyState >= 2 \|\| spotifyPreviewAudio\.networkState === 2/,
    'playTrackAtIndex deve reaproveitar stream ativo (readyState >= 2 ou networkState === 2)'
  );
  assert.match(
    src,
    /!spotifyPreviewAudio\.error/,
    'playTrackAtIndex não deve reaproveitar deck com erro'
  );
});
