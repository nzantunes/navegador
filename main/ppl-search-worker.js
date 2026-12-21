'use strict';

/**
 * Worker dedicado para o Motor de Busca Nativo PPL (papaleguas_search.ppl.node)
 * Executa buscas HTTPS (C11 + OpenSSL), ranking UTF-8 e Wikipédia PT fora do event loop principal.
 */
const { Worker, isMainThread, parentPort } = require('worker_threads');

if (!isMainThread) {
  let searchMod = null;
  try {
    const pplRuntime = require('../papaleguas-lang/runtime');
    searchMod = pplRuntime.loadNativeModule('papaleguas_search');
  } catch (e) {}

  parentPort.on('message', (msg) => {
    if (!msg || typeof msg !== 'object') return;
    const { id, op } = msg;
    try {
      if (!searchMod) {
        parentPort.postMessage({ id, ok: false, error: 'papaleguas_search_unavailable' });
        return;
      }
      if (op === 'search_news') {
        const raw = String(searchMod.search_news(String(msg.query || 'Brasil'), Number(msg.limit || 4)) || '{}');
        parentPort.postMessage({ id, ok: true, raw });
      } else if (op === 'search_wiki_pt') {
        const raw = String(searchMod.search_wiki_pt(String(msg.query || ''), Number(msg.maxChars || 4000)) || '{}');
        parentPort.postMessage({ id, ok: true, raw });
      } else if (op === 'search_rss_feed') {
        const raw = String(searchMod.search_rss_feed(String(msg.url || ''), Number(msg.limit || 5)) || '{}');
        parentPort.postMessage({ id, ok: true, raw });
      } else if (op === 'scrape_page') {
        const raw = String(searchMod.scrape_page(String(msg.url || '')) || '');
        parentPort.postMessage({ id, ok: true, raw });
      } else if (op === 'crawl_page') {
        const raw = String(searchMod.crawl_page(String(msg.url || ''), Number(msg.maxLinks || 18)) || '{}');
        parentPort.postMessage({ id, ok: true, raw });
      } else {
        parentPort.postMessage({ id, ok: false, error: 'unknown_op' });
      }
    } catch (err) {
      parentPort.postMessage({ id, ok: false, error: err && err.message ? err.message : String(err) });
    }
  });
} else {
  let worker = null;
  let seq = 0;
  const pending = new Map();

  function ensureWorker() {
    if (worker) return worker;
    try {
      worker = new Worker(__filename);
      if (typeof worker.unref === 'function') worker.unref();
      worker.on('message', (msg) => {
        if (!msg || typeof msg !== 'object') return;
        const entry = pending.get(msg.id);
        if (!entry) return;
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        entry.resolve(msg);
      });
      const resetAll = () => {
        for (const [id, entry] of pending.entries()) {
          clearTimeout(entry.timer);
          entry.resolve({ ok: false, error: 'worker_exit' });
          pending.delete(id);
        }
        worker = null;
      };
      worker.on('error', resetAll);
      worker.on('exit', resetAll);
    } catch (e) {
      worker = null;
    }
    return worker;
  }

  function callWorker(payload, timeoutMs = 4500) {
    const w = ensureWorker();
    if (!w) return Promise.resolve({ ok: false, error: 'no_worker' });
    const id = ++seq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({ ok: false, timeout: true });
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      pending.set(id, { resolve, timer });
      w.postMessage(Object.assign({}, payload, { id }));
    });
  }

  async function searchNewsPpl(query, limit = 4, timeoutMs = 4500) {
    const res = await callWorker({ op: 'search_news', query: String(query || ''), limit }, timeoutMs);
    if (!res || !res.ok || !res.raw) return null;
    try {
      return JSON.parse(res.raw);
    } catch (e) {
      return null;
    }
  }

  async function searchWikiPtPpl(query, maxChars = 4000, timeoutMs = 5000) {
    const res = await callWorker({ op: 'search_wiki_pt', query: String(query || ''), maxChars }, timeoutMs);
    if (!res || !res.ok || !res.raw) return null;
    try {
      return JSON.parse(res.raw);
    } catch (e) {
      return null;
    }
  }

  async function searchRssPpl(url, limit = 5, timeoutMs = 4500) {
    const res = await callWorker({ op: 'search_rss_feed', url: String(url || ''), limit }, timeoutMs);
    if (!res || !res.ok || !res.raw) return null;
    try {
      return JSON.parse(res.raw);
    } catch (e) {
      return null;
    }
  }

  async function scrapePagePpl(url, timeoutMs = 5500) {
    const res = await callWorker({ op: 'scrape_page', url: String(url || '') }, timeoutMs);
    return (res && res.ok && res.raw) ? String(res.raw) : '';
  }

  async function crawlPagePpl(url, maxLinks = 18, timeoutMs = 6000) {
    const res = await callWorker({ op: 'crawl_page', url: String(url || ''), maxLinks }, timeoutMs);
    if (!res || !res.ok || !res.raw) return null;
    try {
      return JSON.parse(res.raw);
    } catch (e) {
      return null;
    }
  }

  module.exports = { searchNewsPpl, searchWikiPtPpl, searchRssPpl, scrapePagePpl, crawlPagePpl };
}
