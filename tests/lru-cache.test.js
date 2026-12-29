'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createLruCache } = require('../main/lru-cache');

test('createLruCache: chaves longas (>220 chars) com mesmo prefixo não colidem no PPLZ', () => {
  const cache = createLruCache({ maxEntries: 10, ttlMs: 60_000, compress: true });
  const sharedPrefix = 'https://exemplo.papaleguas.test/search?' + 'a=1&'.repeat(60); // > 240 chars
  const k1 = sharedPrefix + 'page=1&token=alpha';
  const k2 = sharedPrefix + 'page=2&token=beta';

  const bigPayload1 = { id: 1, body: 'x'.repeat(3000) };
  const bigPayload2 = { id: 2, body: 'y'.repeat(3000) };

  cache.set(k1, bigPayload1);
  cache.set(k2, bigPayload2);

  assert.equal(cache.get(k1).id, 1);
  assert.equal(cache.get(k1).body.slice(0, 8), 'xxxxxxxx');
  assert.equal(cache.get(k2).id, 2);
  assert.equal(cache.get(k2).body.slice(0, 8), 'yyyyyyyy');

  // Deletar k1 não deve apagar os dados comprimidos de k2
  assert.equal(cache.delete(k1), true);
  assert.equal(cache.get(k1), undefined);
  assert.equal(cache.get(k2).id, 2);
});

test('createLruCache: TTL expira strings, arrays e objetos sem campo .t (compress true e false)', async () => {
  const cachePlain = createLruCache({ maxEntries: 10, ttlMs: 40, compress: false });
  const cacheSmall = createLruCache({ maxEntries: 10, ttlMs: 40, compress: true });

  cachePlain.set('str', 'valor-texto');
  cacheSmall.set('obj', { url: 'https://papaleguas.test/stream' });
  cacheSmall.set('arr', [1, 2, 3]);

  assert.equal(cachePlain.get('str'), 'valor-texto');
  assert.deepEqual(cacheSmall.get('obj'), { url: 'https://papaleguas.test/stream' });

  await new Promise((r) => setTimeout(r, 70));

  assert.equal(cachePlain.has('str'), false);
  assert.equal(cachePlain.get('str'), undefined);
  assert.equal(cachePlain.size, 0);

  assert.deepEqual(Array.from(cacheSmall.values()), []);
  assert.deepEqual(Array.from(cacheSmall.entries()), []);
  let seen = 0;
  cacheSmall.forEach(() => { seen += 1; });
  assert.equal(seen, 0);
  assert.equal(cacheSmall.size, 0);
});

test('createLruCache: set() remove entradas expiradas antes de evictar entradas válidas', async () => {
  const cache = createLruCache({ maxEntries: 2, ttlMs: 40, compress: false });
  cache.set('expiring', 'velho');
  await new Promise((r) => setTimeout(r, 60));

  cache.set('fresh1', 'novo1');
  assert.equal(cache.size, 2);
  // Ao inserir 'fresh2', 'expiring' já expirou e deve sair antes de 'fresh1'
  cache.set('fresh2', 'novo2');

  assert.equal(cache.size, 2);
  assert.equal(cache.get('expiring'), undefined);
  assert.equal(cache.get('fresh1'), 'novo1');
  assert.equal(cache.get('fresh2'), 'novo2');
});
