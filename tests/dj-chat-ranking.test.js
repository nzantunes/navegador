'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SERVER_PATH = path.join(__dirname, '..', 'main', 'server.js');

function extractSlice(src, startMarker, endMarker) {
  const startIdx = src.indexOf(startMarker);
  assert.ok(startIdx !== -1, `Marcador inicial não encontrado: ${startMarker}`);
  const endIdx = src.indexOf(endMarker, startIdx);
  assert.ok(endIdx !== -1, `Marcador final não encontrado: ${endMarker}`);
  return src.slice(startIdx, endIdx);
}

function buildDjHarness(overrides = {}) {
  const src = fs.readFileSync(SERVER_PATH, 'utf8');
  const djBlock = extractSlice(
    src,
    'function mergeMusicTracks(',
    '// Agente Papaléguas AI (Grok) para pesquisa inteligente'
  );

  const calls = {
    openAi: 0,
    searchDeezer: [],
    searchDeezerPlaylists: [],
    searchDeezerArtistTop: [],
    getDeezerPlaylistTracks: []
  };

  const mockTracks = {
    believerSpam: { id: 101, title: 'imagine dragons believer', artist: 'Aiden Yoo', duration: 204, rank: 1200 },
    believerSwapped: { id: 102, title: 'Imagine Dragons', artist: 'Believer', duration: 195, rank: 800 },
    believerReal: { id: 103, title: 'Believer', artist: 'Imagine Dragons', duration: 204, rank: 946141 },
    bohemianCover: { id: 201, title: 'Queen Bohemian Rhapsody', artist: 'Astiyan', duration: 210, rank: 500 },
    bohemianLive: { id: 202, title: 'Bohemian Rhapsody (Live at Wembley Stadium)', artist: 'Queen', duration: 360, rank: 610000 },
    bohemianReal: { id: 203, title: 'Bohemian Rhapsody', artist: 'Queen', duration: 354, rank: 958949 },
    nothingTribute: { id: 301, title: 'Nothing Else Matters', artist: 'Metallica Tribute Band', duration: 388, rank: 4000 },
    nothingReal: { id: 302, title: 'Nothing Else Matters (Remastered 2021)', artist: 'Metallica', duration: 388, rank: 949142 }
  };

  const createLruCache = () => {
    const m = new Map();
    return {
      get: (k) => m.get(k),
      set: (k, v) => m.set(k, v),
      has: (k) => m.has(k),
      delete: (k) => m.delete(k)
    };
  };

  const ctx = {
    pplRuntime: null,
    niaraLearner: null,
    createLruCache,
    swallowed: () => {},
    getFullAudioStream: null,
    httpsGetJson: async () => null,
    callOpenAi: async (payload) => {
      calls.openAi += 1;
      if (typeof overrides.callOpenAi === 'function') return overrides.callOpenAi(payload);
      return {
        choices: [{ message: { content: JSON.stringify({ reply: 'Conversando sobre música!', understood: false, playMusic: false }) } }]
      };
    },
    searchDeezer: async (q) => {
      calls.searchDeezer.push(q);
      if (typeof overrides.searchDeezer === 'function') return overrides.searchDeezer(q);
      const low = String(q || '').toLowerCase();
      if (low.includes('believer')) {
        return { success: true, results: [mockTracks.believerSpam, mockTracks.believerSwapped, mockTracks.believerReal] };
      }
      if (low.includes('bohemian')) {
        return { success: true, results: [mockTracks.bohemianCover, mockTracks.bohemianLive, mockTracks.bohemianReal] };
      }
      if (low.includes('nothing else')) {
        return { success: true, results: [mockTracks.nothingTribute, mockTracks.nothingReal] };
      }
      if (low.includes('rock') || low.includes('sertanej')) {
        return { success: true, results: [mockTracks.bohemianReal, mockTracks.nothingReal] };
      }
      return { success: true, results: [] };
    },
    searchDeezerPlaylists: async (q) => {
      calls.searchDeezerPlaylists.push(q);
      if (typeof overrides.searchDeezerPlaylists === 'function') return overrides.searchDeezerPlaylists(q);
      return {
        success: true,
        results: [{ id: 999, title: `${q} playlist`, nb_tracks: 20 }]
      };
    },
    getDeezerPlaylistTracks: async (id) => {
      calls.getDeezerPlaylistTracks.push(id);
      if (typeof overrides.getDeezerPlaylistTracks === 'function') return overrides.getDeezerPlaylistTracks(id);
      return {
        success: true,
        tracks: [
          mockTracks.believerSpam,
          mockTracks.bohemianCover,
          mockTracks.bohemianLive,
          mockTracks.nothingTribute,
          mockTracks.bohemianReal
        ]
      };
    },
    searchDeezerArtistTop: async (q) => {
      calls.searchDeezerArtistTop.push(q);
      return [];
    },
    searchDeezerGenreChart: async () => [],
    Set,
    Map,
    Math,
    Date,
    RegExp,
    Promise,
    JSON,
    Number,
    String,
    Array,
    Object,
    Boolean,
    Error,
    parseInt,
    isFinite,
    encodeURIComponent,
    setTimeout,
    clearTimeout
  };

  vm.createContext(ctx);
  vm.runInContext(djBlock, ctx);
  return { ctx, calls, mockTracks };
}

test('sortTracksByQuery prioriza faixa original popular sobre spam, cover e tribute', () => {
  const { ctx, mockTracks } = buildDjHarness();

  const believerSorted = ctx.sortTracksByQuery(
    [mockTracks.believerSpam, mockTracks.believerSwapped, mockTracks.believerReal],
    'imagine dragons believer'
  );
  assert.equal(believerSorted[0].id, mockTracks.believerReal.id);
  assert.equal(believerSorted[0].artist, 'Imagine Dragons');

  const queenSorted = ctx.sortTracksByQuery(
    [mockTracks.bohemianCover, mockTracks.bohemianLive, mockTracks.bohemianReal],
    'queen bohemian rhapsody'
  );
  assert.equal(queenSorted[0].id, mockTracks.bohemianReal.id);
  assert.equal(queenSorted[0].artist, 'Queen');
  assert.equal(queenSorted[0].title, 'Bohemian Rhapsody');

  const filtered = ctx.djFilterPlayableQualityTracks(
    [mockTracks.nothingTribute, mockTracks.nothingReal],
    'metallica nothing else matters'
  );
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].artist, 'Metallica');
});

test('searchRequestedMusic busca faixas diretas antes de playlists para pedido especifico de musica/artista', async () => {
  const { ctx, calls, mockTracks } = buildDjHarness();

  const tracks = await ctx.searchRequestedMusic(['imagine dragons believer'], 2);
  assert.ok(calls.searchDeezer.length > 0, 'Deve consultar searchDeezer diretamente');
  assert.equal(calls.searchDeezerPlaylists.length, 0, 'Não deve buscar playlists antes quando faixas diretas já atingem target');
  assert.equal(tracks[0].id, mockTracks.believerReal.id);
});

test('searchRequestedMusic mantem prioridade de playlists quando pedido e de genero ou playlist explicita', async () => {
  const { ctx, calls } = buildDjHarness();

  await ctx.searchRequestedMusic(['rock'], 3);
  assert.ok(calls.searchDeezerPlaylists.length > 0, 'Pedido de gênero deve continuar priorizando playlists temáticas');
});

test('chatDjPapaleguas nao desperdiça CPU com callOpenAi em pedido direto valido, mas usa fallback em conversa livre', async () => {
  const { ctx, calls, mockTracks } = buildDjHarness();

  const direct = await ctx.chatDjPapaleguas('toca imagine dragons believer', [], [], 3, 'BR', { lang: 'pt', country: 'BR' });
  assert.equal(direct.playMusic, true);
  assert.equal(direct.results[0].id, mockTracks.believerReal.id);
  assert.equal(calls.openAi, 0, 'Não deve chamar LLM quando o catálogo direto já resolveu');

  const typoGenre = await ctx.chatDjPapaleguas('sertaneju', [], [], 3, 'BR', { lang: 'pt', country: 'BR' });
  assert.equal(typoGenre.playMusic, true);
  assert.match(typoGenre.reply, /Sertanejo/i);
  assert.match(typoGenre.reply, /seleção especial/i);
  assert.equal(calls.openAi, 0);

  const chatOnly = await ctx.chatDjPapaleguas('como funciona a acustica?', [], [], 3, 'BR', { lang: 'pt', country: 'BR' });
  assert.equal(chatOnly.playMusic, false);
  assert.equal(calls.openAi, 1, 'Deve acionar LLM sob demanda apenas quando não é busca musical direta');
});
