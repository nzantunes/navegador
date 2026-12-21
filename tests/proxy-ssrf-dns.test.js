'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const nativeCore = require('../main/native-core');

test('isSafeProxyHost bloqueia aliases de loopback/privados e libera domínios públicos', () => {
  assert.equal(nativeCore.isSafeProxyHost('127.0.0.1.nip.io'), false);
  assert.equal(nativeCore.isSafeProxyHost('192-168-1-10.sslip.io'), false);
  assert.equal(nativeCore.isSafeProxyHost('7f000001.nip.io'), false);
  assert.equal(nativeCore.isSafeProxyHost('169.254.169.254.xip.io'), false);
  assert.equal(nativeCore.isSafeProxyHost('localtest.me'), false);
  assert.equal(nativeCore.isSafeProxyHost('api.localtest.me'), false);
  assert.equal(nativeCore.isSafeProxyHost('lvh.me'), false);
  assert.equal(nativeCore.isSafeProxyHost('vcap.me'), false);
  assert.equal(nativeCore.isSafeProxyHost('localh.st'), false);
  assert.equal(nativeCore.isSafeProxyHost('[::]'), false);
  assert.equal(nativeCore.isSafeProxyHost('[::ffff:7f00:1]'), false);

  assert.equal(nativeCore.isSafeProxyHost('fdroid.org'), true);
  assert.equal(nativeCore.isSafeProxyHost('fcbarcelona.com'), true);
  assert.equal(nativeCore.isSafeProxyHost('8.8.8.8.nip.io'), true);
  assert.equal(nativeCore.isSafeProxyHost('example.com'), true);
});

test('resolveAndValidateProxyHost bloqueia DNS que resolve para IP privado/loopback/link-local', async () => {
  const cases = [
    [{ address: '127.0.0.1', family: 4 }],
    [{ address: '::1', family: 6 }],
    [{ address: '169.254.169.254', family: 4 }],
    [{ address: '192.168.1.1', family: 4 }],
    [{ address: 'fc00::1', family: 6 }],
    [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.5', family: 4 }]
  ];

  for (const addrs of cases) {
    const res = await nativeCore.resolveAndValidateProxyHost('rebind.example.com', {
      lookup: (_h, _o, cb) => cb(null, addrs)
    });
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'private_dns_ip');
  }

  const okRes = await nativeCore.resolveAndValidateProxyHost('example.com', {
    lookup: (_h, _o, cb) => cb(null, [{ address: '93.184.216.34', family: 4 }])
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.addresses[0].address, '93.184.216.34');
});

test('resolveAndValidateProxyHost respeita skipDns (Tor) sem vazar DNS local', async () => {
  let called = false;
  const res = await nativeCore.resolveAndValidateProxyHost('example.com', {
    skipDns: true,
    lookup: () => {
      called = true;
    }
  });
  assert.equal(called, false);
  assert.equal(res.ok, true);
  assert.equal(res.dnsSkipped, true);
});

test('createSafeSocketLookup protege socket direto contra DNS rebinding em single e all', async () => {
  const blockedLookup = nativeCore.createSafeSocketLookup((_h, _o, cb) => {
    cb(null, [{ address: '127.0.0.1', family: 4 }]);
  });
  await assert.rejects(
    () => new Promise((resolve, reject) => {
      blockedLookup('evil.example.com', {}, (err, addr) => (err ? reject(err) : resolve(addr)));
    }),
    (err) => err && err.code === 'ERR_SSRF_BLOCKED'
  );

  const okLookup = nativeCore.createSafeSocketLookup((_h, _o, cb) => {
    cb(null, [{ address: '93.184.216.34', family: 4 }]);
  });
  const single = await new Promise((resolve, reject) => {
    okLookup('example.com', {}, (err, address, family) => (err ? reject(err) : resolve({ address, family })));
  });
  assert.deepEqual(single, { address: '93.184.216.34', family: 4 });

  const all = await new Promise((resolve, reject) => {
    okLookup('example.com', { all: true }, (err, list) => (err ? reject(err) : resolve(list)));
  });
  assert.deepEqual(all, [{ address: '93.184.216.34', family: 4 }]);
});
