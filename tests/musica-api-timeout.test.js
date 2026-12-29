'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const MUSICA_JS_PATH = path.join(__dirname, '..', 'src', 'musica.js');

function loadTorBrowserApi({ fetchImpl, lang = 'pt-BR', uiLang = 'pt', forced = false, country = 'BR' } = {}) {
  const src = fs.readFileSync(MUSICA_JS_PATH, 'utf8');
  const startMarker = 'function getMusicLocaleRequestParams()';
  const endMarker = 'const btnSpotify = document.getElementById';
  const startIdx = src.indexOf(startMarker);
  const endIdx = src.indexOf(endMarker, startIdx);
  assert.ok(startIdx !== -1 && endIdx !== -1, 'Bloco torBrowserAPI não encontrado em src/musica.js');

  const slice = src.slice(startIdx, endIdx);
  const windowObj = {
    __pplUiLang: uiLang,
    __pplUiLangForced: forced
  };
  const ctx = {
    CLIENT_ID: 'cli_test_1',
    swallowed: () => {},
    window: windowObj,
    navigator: { language: lang, languages: [lang] },
    localStorage: {
      getItem: (k) => (k === 'papaleguas_music_country' ? country : null)
    },
    AbortController,
    setTimeout,
    clearTimeout,
    fetch: fetchImpl
  };
  vm.runInNewContext(slice, ctx);
  return { api: windowObj.torBrowserAPI, fetchMusicJson: ctx.fetchMusicJson };
}

test('musica.js fetchMusicJson aborta requisição travada via AbortController e retorna fallback seguro', async () => {
  let aborted = false;
  const { fetchMusicJson } = loadTorBrowserApi({
    fetchImpl: (_url, opts) => new Promise((_resolve, reject) => {
      assert.ok(opts && opts.signal, 'fetch deve receber AbortSignal');
      assert.equal(opts.headers['X-Client-Id'], 'cli_test_1');
      opts.signal.addEventListener('abort', () => {
        aborted = true;
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        reject(err);
      });
    })
  });

  const out = await fetchMusicJson('/api/search?q=teste', {}, 25, (isTimeout) => ({
    success: false,
    timedOut: isTimeout,
    results: []
  }));

  assert.equal(aborted, true);
  assert.deepEqual(JSON.parse(JSON.stringify(out)), { success: false, timedOut: true, results: [] });
});

test('musica.js torBrowserAPI trata HTTP 502 HTML inválido sem quebrar JSON.parse e localiza erro do DJ', async () => {
  const seenCalls = [];
  const { api } = loadTorBrowserApi({
    uiLang: 'pt',
    lang: 'pt-BR',
    country: 'BR',
    fetchImpl: async (url, opts) => {
      seenCalls.push({ url, opts });
      return {
        ok: false,
        status: 502,
        json: async () => { throw new SyntaxError('Unexpected token <'); }
      };
    }
  });

  const searchRes = await api.searchMusic('rock', 10, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(searchRes)), { success: false, results: [] });

  const djRes = await api.chatDjPapaleguas('toca samba', [], [], 10, ['samba']);
  assert.equal(djRes.success, false);
  assert.deepEqual(JSON.parse(JSON.stringify(djRes.results)), []);
  assert.match(djRes.reply, /Erro de conexão com o DJ/i);
  assert.equal(seenCalls[1].opts.headers['X-Client-Id'], 'cli_test_1');

  // Timeout específico no DJ respeita idioma inglês quando UI está em en
  const { api: apiEn } = loadTorBrowserApi({
    uiLang: 'en',
    lang: 'en-US',
    forced: true,
    country: 'US',
    fetchImpl: async () => {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    }
  });
  const djTimeoutEn = await apiEn.chatDjPapaleguas('play pop');
  assert.equal(djTimeoutEn.success, false);
  assert.match(djTimeoutEn.reply, /timed out/i);
});
