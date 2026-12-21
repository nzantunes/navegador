// Criptografia Pós-Quântica Universal PPL (PPL-PQC v1: FIPS 203 ML-KEM-768 + RFC 8439 ChaCha20-Poly1305 + WASM fallback)
(function installUniversalPplCrypto() {
  if (typeof window === 'undefined' || window.__pplUniversalCryptoInstalled) return;
  window.__pplUniversalCryptoInstalled = true;

  const _origFetch = window.fetch;
  const MASK_64 = (1n << 64n) - 1n;
  const PQC_STORE_KEY = 'ppl_pqc_session_v1';
  const PQC_SESSION_MAX_AGE_MS = 4 * 60 * 60 * 1000;
  window.__pplClientWasm = window.__pplClientWasm || null;
  const bundledWasmCache = window.__pplBundledWasmCache || (window.__pplBundledWasmCache = Object.create(null));

  /* ==========================================================================
   * 1. BASE64URL, HEX & CSPRNG
   * ========================================================================== */
  const te = new TextEncoder();
  const td = new TextDecoder();

  function b64uEncode(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  }

  function b64uDecode(str) {
    const s = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
    const pad = s.length % 4 ? '='.repeat(4 - (s.length % 4)) : '';
    const bin = atob(s + pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function hexEncode(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += bytes[i].toString(16).padStart(2, '0');
    return s;
  }

  function randomBytes(n) {
    const out = new Uint8Array(n);
    if (window.crypto && window.crypto.getRandomValues) {
      window.crypto.getRandomValues(out);
    } else {
      for (let i = 0; i < n; i++) out[i] = (Math.random() * 256) | 0;
    }
    return out;
  }

  /* ==========================================================================
   * 2. FIPS 202: KECCAK-f[1600] (SHA3-256, SHA3-512, SHAKE128, SHAKE256)
   * ========================================================================== */
  const KECCAK_RC = [
    0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
    0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
    0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
    0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
    0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
    0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n
  ];
  const KECCAK_RHO = [
    1n, 3n, 6n, 10n, 15n, 21n, 28n, 36n, 45n, 55n, 2n, 14n,
    27n, 41n, 56n, 8n, 25n, 43n, 62n, 18n, 39n, 61n, 20n, 44n
  ];
  const KECCAK_PI = [
    10, 7, 11, 17, 18, 3, 5, 16, 8, 21, 24, 4,
    15, 23, 19, 13, 12, 2, 20, 14, 22, 9, 6, 1
  ];

  function rotl64(x, n) {
    return ((x << n) | (x >> (64n - n))) & MASK_64;
  }

  function keccakF1600(st) {
    const bc = new BigUint64Array(5);
    for (let r = 0; r < 24; r++) {
      for (let i = 0; i < 5; i++) bc[i] = st[i] ^ st[i + 5] ^ st[i + 10] ^ st[i + 15] ^ st[i + 20];
      for (let i = 0; i < 5; i++) {
        const t = bc[(i + 4) % 5] ^ rotl64(bc[(i + 1) % 5], 1n);
        for (let j = 0; j < 25; j += 5) st[j + i] ^= t;
      }
      let t = st[1];
      for (let i = 0; i < 24; i++) {
        const j = KECCAK_PI[i];
        bc[0] = st[j];
        st[j] = rotl64(t, KECCAK_RHO[i]);
        t = bc[0];
      }
      for (let j = 0; j < 25; j += 5) {
        for (let i = 0; i < 5; i++) bc[i] = st[j + i];
        for (let i = 0; i < 5; i++) st[j + i] ^= (~bc[(i + 1) % 5] & MASK_64) & bc[(i + 2) % 5];
      }
      st[0] ^= KECCAK_RC[r];
    }
  }

  function createKeccak(rate) {
    const st = new BigUint64Array(25);
    const bytes = new Uint8Array(st.buffer);
    let pos = 0;
    return {
      absorb(data) {
        for (let i = 0; i < data.length; i++) {
          bytes[pos++] ^= data[i];
          if (pos === rate) { keccakF1600(st); pos = 0; }
        }
      },
      finalize(domain) {
        bytes[pos] ^= domain;
        bytes[rate - 1] ^= 0x80;
        keccakF1600(st);
        pos = 0;
      },
      squeeze(outLen) {
        const out = new Uint8Array(outLen);
        for (let i = 0; i < outLen; i++) {
          if (pos === rate) { keccakF1600(st); pos = 0; }
          out[i] = bytes[pos++];
        }
        return out;
      },
      squeezeInto(out) {
        for (let i = 0; i < out.length; i++) {
          if (pos === rate) { keccakF1600(st); pos = 0; }
          out[i] = bytes[pos++];
        }
      }
    };
  }

  function sha3_256(data) {
    const k = createKeccak(136);
    k.absorb(data);
    k.finalize(0x06);
    return k.squeeze(32);
  }

  function sha3_512(data) {
    const k = createKeccak(72);
    k.absorb(data);
    k.finalize(0x06);
    return k.squeeze(64);
  }

  function shake256(data, outLen) {
    const k = createKeccak(136);
    k.absorb(data);
    k.finalize(0x1F);
    return k.squeeze(outLen);
  }

  /* ==========================================================================
   * 3. FIPS 203: ML-KEM-768 ENCAPSULATION (bit-a-bit compatível com C11 PPL!)
   * ========================================================================== */
  const MLKEM_Q = 3329;
  const MLKEM_K = 3;
  const MLKEM_ZETAS = new Int16Array(128);
  const MLKEM_GAMMAS = new Int16Array(128);
  (function initMlKemTables() {
    function powMod(b, e) {
      let r = 1;
      b %= MLKEM_Q;
      while (e > 0) {
        if (e & 1) r = (r * b) % MLKEM_Q;
        b = (b * b) % MLKEM_Q;
        e >>= 1;
      }
      return r;
    }
    for (let i = 0; i < 128; i++) {
      let br = 0;
      for (let b = 0; b < 7; b++) br = (br << 1) | ((i >> b) & 1);
      MLKEM_ZETAS[i] = powMod(17, br);
      MLKEM_GAMMAS[i] = powMod(17, 2 * br + 1);
    }
  })();

  function modQ(x) {
    const r = x % MLKEM_Q;
    return r < 0 ? r + MLKEM_Q : r;
  }

  function mlkemNtt(f) {
    let idx = 1;
    for (let len = 128; len >= 2; len >>= 1) {
      for (let start = 0; start < 256; start += 2 * len) {
        const zeta = MLKEM_ZETAS[idx++];
        for (let j = start; j < start + len; j++) {
          const t = (zeta * f[j + len]) % MLKEM_Q;
          const a = f[j];
          let lo = a - t; if (lo < 0) lo += MLKEM_Q;
          let hi = a + t; if (hi >= MLKEM_Q) hi -= MLKEM_Q;
          f[j + len] = lo;
          f[j] = hi;
        }
      }
    }
  }

  function mlkemInvNtt(f) {
    let idx = 127;
    for (let len = 2; len <= 128; len <<= 1) {
      for (let start = 0; start < 256; start += 2 * len) {
        const zeta = MLKEM_ZETAS[idx--];
        for (let j = start; j < start + len; j++) {
          const t = f[j];
          const b = f[j + len];
          let sum = t + b; if (sum >= MLKEM_Q) sum -= MLKEM_Q;
          let diff = b - t; if (diff < 0) diff += MLKEM_Q;
          f[j] = sum;
          f[j + len] = (diff * zeta) % MLKEM_Q;
        }
      }
    }
    for (let j = 0; j < 256; j++) f[j] = (f[j] * 3303) % MLKEM_Q;
  }

  function mlkemBasemulAcc(r, a, b) {
    for (let i = 0; i < 128; i++) {
      const a0 = a[2 * i], a1 = a[2 * i + 1];
      const b0 = b[2 * i], b1 = b[2 * i + 1];
      const g = MLKEM_GAMMAS[i];
      const c0 = (a0 * b0 + ((a1 * b1) % MLKEM_Q) * g) % MLKEM_Q;
      const c1 = (a0 * b1 + a1 * b0) % MLKEM_Q;
      let r0 = r[2 * i] + c0; if (r0 >= MLKEM_Q) r0 -= MLKEM_Q;
      let r1 = r[2 * i + 1] + c1; if (r1 >= MLKEM_Q) r1 -= MLKEM_Q;
      r[2 * i] = r0;
      r[2 * i + 1] = r1;
    }
  }

  function mlkemSampleNtt(rho, b1, b2) {
    const out = new Int16Array(256);
    const seed = new Uint8Array(34);
    seed.set(rho, 0);
    seed[32] = b1;
    seed[33] = b2;
    const xof = createKeccak(168);
    xof.absorb(seed);
    xof.finalize(0x1F);
    const buf = new Uint8Array(3);
    let j = 0;
    while (j < 256) {
      xof.squeezeInto(buf);
      const d1 = buf[0] | ((buf[1] & 0x0F) << 8);
      const d2 = (buf[1] >> 4) | (buf[2] << 4);
      if (d1 < MLKEM_Q) out[j++] = d1;
      if (d2 < MLKEM_Q && j < 256) out[j++] = d2;
    }
    return out;
  }

  function mlkemSampleCbd2(seed, nonce) {
    const inp = new Uint8Array(33);
    inp.set(seed, 0);
    inp[32] = nonce;
    const buf = shake256(inp, 128);
    const out = new Int16Array(256);
    for (let i = 0; i < 64; i++) {
      const t = buf[2 * i] | (buf[2 * i + 1] << 8);
      for (let k = 0; k < 4; k++) {
        const a = ((t >> (4 * k)) & 1) + ((t >> (4 * k + 1)) & 1);
        const b = ((t >> (4 * k + 2)) & 1) + ((t >> (4 * k + 3)) & 1);
        out[4 * i + k] = modQ(a - b);
      }
    }
    return out;
  }

  function mlkemCompress(x, d) {
    const ux = modQ(x);
    return Math.floor(((ux << d) + 1664) / 3329) & ((1 << d) - 1);
  }

  function mlkemDecode12(inp, off) {
    const a = new Int16Array(256);
    for (let i = 0; i < 128; i++) {
      const t0 = inp[off + 3 * i] | ((inp[off + 3 * i + 1] & 0x0F) << 8);
      const t1 = (inp[off + 3 * i + 1] >> 4) | (inp[off + 3 * i + 2] << 4);
      a[2 * i] = t0 % MLKEM_Q;
      a[2 * i + 1] = t1 % MLKEM_Q;
    }
    return a;
  }

  function mlkemEncode10Comp(out, off, a) {
    for (let i = 0; i < 64; i++) {
      const c0 = mlkemCompress(a[4 * i], 10);
      const c1 = mlkemCompress(a[4 * i + 1], 10);
      const c2 = mlkemCompress(a[4 * i + 2], 10);
      const c3 = mlkemCompress(a[4 * i + 3], 10);
      out[off + 5 * i]     = c0 & 0xFF;
      out[off + 5 * i + 1] = (c0 >> 8) | ((c1 & 0x3F) << 2);
      out[off + 5 * i + 2] = (c1 >> 6) | ((c2 & 0x0F) << 4);
      out[off + 5 * i + 3] = (c2 >> 4) | ((c3 & 0x03) << 6);
      out[off + 5 * i + 4] = c3 >> 2;
    }
  }

  function mlkemEncode4Comp(out, off, a) {
    for (let i = 0; i < 128; i++) {
      const c0 = mlkemCompress(a[2 * i], 4);
      const c1 = mlkemCompress(a[2 * i + 1], 4);
      out[off + i] = (c0 & 0x0F) | ((c1 & 0x0F) << 4);
    }
  }

  function mlkem768Encaps(ek) {
    if (!ek || ek.length !== 1184) throw new Error('Invalid ML-KEM-768 ek length');
    const m = randomBytes(32);
    const hEk = sha3_256(ek);
    const gIn = new Uint8Array(64);
    gIn.set(m, 0);
    gIn.set(hEk, 32);
    const kr = sha3_512(gIn);
    const ss = kr.slice(0, 32);
    const r = kr.slice(32, 64);

    const tHat = [mlkemDecode12(ek, 0), mlkemDecode12(ek, 384), mlkemDecode12(ek, 768)];
    const rho = ek.subarray(1152, 1184);

    let nonce = 0;
    const y = [];
    for (let i = 0; i < MLKEM_K; i++) {
      const yi = mlkemSampleCbd2(r, nonce++);
      mlkemNtt(yi);
      y.push(yi);
    }
    const e1 = [];
    for (let i = 0; i < MLKEM_K; i++) e1.push(mlkemSampleCbd2(r, nonce++));
    const e2 = mlkemSampleCbd2(r, nonce++);

    const ct = new Uint8Array(1088);
    for (let i = 0; i < MLKEM_K; i++) {
      const ui = new Int16Array(256);
      for (let j = 0; j < MLKEM_K; j++) {
        const aJi = mlkemSampleNtt(rho, i, j);
        mlkemBasemulAcc(ui, aJi, y[j]);
      }
      mlkemInvNtt(ui);
      for (let c = 0; c < 256; c++) ui[c] = modQ(ui[c] + e1[i][c]);
      mlkemEncode10Comp(ct, i * 320, ui);
    }

    const v = new Int16Array(256);
    for (let i = 0; i < MLKEM_K; i++) mlkemBasemulAcc(v, tHat[i], y[i]);
    mlkemInvNtt(v);
    for (let c = 0; c < 256; c++) {
      const bit = (m[c >> 3] >> (c & 7)) & 1;
      v[c] = modQ(v[c] + e2[c] + (bit ? 1665 : 0));
    }
    mlkemEncode4Comp(ct, 960, v);
    return { ct, ss };
  }

  /* ==========================================================================
   * 4. RFC 8439: ChaCha20-Poly1305 AEAD (256 bits, bit-a-bit com C11 PPL!)
   * ========================================================================== */
  function le32(b, o) {
    return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  }

  function storeLe32(b, o, v) {
    b[o] = v & 0xFF;
    b[o + 1] = (v >>> 8) & 0xFF;
    b[o + 2] = (v >>> 16) & 0xFF;
    b[o + 3] = (v >>> 24) & 0xFF;
  }

  function rotl32(x, n) {
    return ((x << n) | (x >>> (32 - n))) >>> 0;
  }

  function chacha20Block(key, counter, nonce) {
    const st = new Uint32Array([
      0x61707865, 0x3320646e, 0x79622d32, 0x6b206574,
      le32(key, 0), le32(key, 4), le32(key, 8), le32(key, 12),
      le32(key, 16), le32(key, 20), le32(key, 24), le32(key, 28),
      counter >>> 0, le32(nonce, 0), le32(nonce, 4), le32(nonce, 8)
    ]);
    const w = new Uint32Array(st);
    const qr = (a, b, c, d) => {
      w[a] = (w[a] + w[b]) >>> 0; w[d] = rotl32(w[d] ^ w[a], 16);
      w[c] = (w[c] + w[d]) >>> 0; w[b] = rotl32(w[b] ^ w[c], 12);
      w[a] = (w[a] + w[b]) >>> 0; w[d] = rotl32(w[d] ^ w[a], 8);
      w[c] = (w[c] + w[d]) >>> 0; w[b] = rotl32(w[b] ^ w[c], 7);
    };
    for (let i = 0; i < 10; i++) {
      qr(0, 4, 8, 12); qr(1, 5, 9, 13); qr(2, 6, 10, 14); qr(3, 7, 11, 15);
      qr(0, 5, 10, 15); qr(1, 6, 11, 12); qr(2, 7, 8, 13); qr(3, 4, 9, 14);
    }
    const out = new Uint8Array(64);
    for (let i = 0; i < 16; i++) storeLe32(out, i * 4, (w[i] + st[i]) >>> 0);
    return out;
  }

  function chacha20Xor(key, counter, nonce, data) {
    const out = new Uint8Array(data.length);
    for (let off = 0; off < data.length; off += 64) {
      const blk = chacha20Block(key, counter++, nonce);
      const n = Math.min(64, data.length - off);
      for (let i = 0; i < n; i++) out[off + i] = data[off + i] ^ blk[i];
    }
    return out;
  }

  function poly1305Mac(otk, msg) {
    const P = (1n << 130n) - 5n;
    const clamp = 0x0ffffffc0ffffffc0ffffffc0fffffffn;
    let r = 0n, s = 0n;
    for (let i = 15; i >= 0; i--) r = (r << 8n) | BigInt(otk[i]);
    r &= clamp;
    for (let i = 31; i >= 16; i--) s = (s << 8n) | BigInt(otk[i]);
    let acc = 0n;
    for (let off = 0; off < msg.length; off += 16) {
      const len = Math.min(16, msg.length - off);
      let n = 1n;
      for (let i = len - 1; i >= 0; i--) n = (n << 8n) | BigInt(msg[off + i]);
      acc = ((acc + n) * r) % P;
    }
    acc = (acc + s) & ((1n << 128n) - 1n);
    const tag = new Uint8Array(16);
    for (let i = 0; i < 16; i++) {
      tag[i] = Number((acc >> BigInt(8 * i)) & 0xFFn);
    }
    return tag;
  }

  function aeadComputeTag(key, nonce, aad, ct) {
    const otk = chacha20Block(key, 0, nonce);
    const padA = (16 - (aad.length % 16)) % 16;
    const padC = (16 - (ct.length % 16)) % 16;
    const macData = new Uint8Array(aad.length + padA + ct.length + padC + 16);
    let pos = 0;
    macData.set(aad, pos); pos += aad.length + padA;
    macData.set(ct, pos); pos += ct.length + padC;
    storeLe32(macData, pos, aad.length >>> 0);
    storeLe32(macData, pos + 4, Math.floor(aad.length / 0x100000000) >>> 0);
    storeLe32(macData, pos + 8, ct.length >>> 0);
    storeLe32(macData, pos + 12, Math.floor(ct.length / 0x100000000) >>> 0);
    return poly1305Mac(otk, macData);
  }

  function aeadSeal(key, nonce, aad, pt) {
    const ct = chacha20Xor(key, 1, nonce, pt);
    const tag = aeadComputeTag(key, nonce, aad, ct);
    const out = new Uint8Array(ct.length + 16);
    out.set(ct, 0);
    out.set(tag, ct.length);
    return out;
  }

  function aeadOpen(key, nonce, aad, ctAndTag) {
    if (!ctAndTag || ctAndTag.length < 16) return null;
    const ct = ctAndTag.subarray(0, ctAndTag.length - 16);
    const tag = ctAndTag.subarray(ctAndTag.length - 16);
    const expected = aeadComputeTag(key, nonce, aad, ct);
    let diff = 0;
    for (let i = 0; i < 16; i++) diff |= (expected[i] ^ tag[i]);
    if (diff !== 0) return null;
    return chacha20Xor(key, 1, nonce, ct);
  }

  /* ==========================================================================
   * 5. GERENCIADOR DE SESSÃO PÓS-QUÂNTICA PPL-PQC (HANDSHAKE AUTOMÁTICO)
   * ========================================================================== */
  let activePqcSession = null;
  let pqcHandshakePromise = null;

  function getApiOrigin() {
    const isFile = window.location && window.location.protocol === 'file:';
    if (!isFile && window.location && window.location.origin && window.location.origin !== 'null') return '';
    return 'http://localhost:8080';
  }

  function loadStoredPqcSession() {
    try {
      const raw = sessionStorage.getItem(PQC_STORE_KEY);
      if (!raw) return null;
      const obj = JSON.parse(raw);
      if (!obj || !obj.sid || !obj.keyB64 || !obj.kid) return null;
      if ((Date.now() - (obj.ts || 0)) > PQC_SESSION_MAX_AGE_MS) return null;
      const key = b64uDecode(obj.keyB64);
      if (key.length !== 32) return null;
      return {
        sid: String(obj.sid),
        kid: String(obj.kid),
        key,
        algo: obj.algo || 'ML-KEM-768+ChaCha20-Poly1305',
        handshakeMs: Number(obj.handshakeMs || 0),
        decapsUs: Number(obj.decapsUs || 0),
        ts: obj.ts
      };
    } catch (e) {
      return null;
    }
  }

  function saveStoredPqcSession(sess) {
    try {
      sessionStorage.setItem(PQC_STORE_KEY, JSON.stringify({
        sid: sess.sid,
        kid: sess.kid,
        keyB64: b64uEncode(sess.key),
        algo: sess.algo,
        handshakeMs: sess.handshakeMs,
        decapsUs: sess.decapsUs,
        ts: sess.ts
      }));
    } catch (e) {}
  }

  function clearStoredPqcSession() {
    activePqcSession = null;
    try { sessionStorage.removeItem(PQC_STORE_KEY); } catch (e) {}
  }

  async function performPqcHandshake(forceRekey) {
    if (pqcHandshakePromise && !forceRekey) return pqcHandshakePromise;
    pqcHandshakePromise = (async () => {
      try {
        const t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        const origin = getApiOrigin();
        const pkRes = await _origFetch.call(window, origin + '/api/pqc/pubkey', { cache: 'no-store' });
        if (!pkRes.ok) return null;
        const pkData = await pkRes.json();
        if (!pkData || !pkData.ok || !pkData.ek || !pkData.kid) return null;

        // Se já temos sessão válida em cache para o mesmo kid do servidor, mantém 0ms!
        if (!forceRekey && activePqcSession && activePqcSession.kid === pkData.kid) {
          return activePqcSession;
        }

        const ekBytes = b64uDecode(pkData.ek);
        const { ct, ss } = mlkem768Encaps(ekBytes);
        const sid = 'q' + hexEncode(randomBytes(8));

        // Derivação de chave idêntica ao C11: SHA3-256(ss || "PPL-PQC-v1:" || sid)
        const domBytes = te.encode('PPL-PQC-v1:' + sid);
        const kdfIn = new Uint8Array(32 + domBytes.length);
        kdfIn.set(ss, 0);
        kdfIn.set(domBytes, 32);
        const sessKey = sha3_256(kdfIn);

        const cIn = new Uint8Array(35);
        cIn.set(sessKey, 0);
        cIn.set(te.encode(':ok'), 32);
        const expectedConfirm = hexEncode(sha3_256(cIn).subarray(0, 8));

        const hsRes = await _origFetch.call(window, origin + '/api/pqc/handshake', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sid, ct: b64uEncode(ct) })
        });
        if (!hsRes.ok) return null;
        const hsData = await hsRes.json();
        if (!hsData || !hsData.ok || hsData.confirm !== expectedConfirm) return null;

        const t1 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        activePqcSession = {
          sid,
          kid: pkData.kid,
          key: sessKey,
          algo: hsData.algo || 'ML-KEM-768+ChaCha20-Poly1305',
          handshakeMs: Math.round((t1 - t0) * 10) / 10,
          decapsUs: Number(hsData.decapsUs || 0),
          ts: Date.now()
        };
        saveStoredPqcSession(activePqcSession);
        try {
          window.dispatchEvent(new CustomEvent('ppl-pqc-ready', { detail: getPqcStatus() }));
        } catch (e) {}
        return activePqcSession;
      } catch (e) {
        return null;
      } finally {
        pqcHandshakePromise = null;
      }
    })();
    return pqcHandshakePromise;
  }

  function getPqcStatus() {
    if (activePqcSession) {
      return {
        active: true,
        algo: activePqcSession.algo,
        standard: 'FIPS-203/RFC-8439',
        nistLevel: 3,
        sid: activePqcSession.sid,
        kid: activePqcSession.kid,
        handshakeMs: activePqcSession.handshakeMs,
        decapsUs: activePqcSession.decapsUs
      };
    }
    return { active: false, algo: 'PPL-Stream-64 (handshake em andamento)', nistLevel: 0 };
  }

  // Restaura imediatamente da sessão do navegador (0ms em iframes!) e valida/renova em background
  activePqcSession = loadStoredPqcSession();
  performPqcHandshake(false).catch(() => {});

  /* ==========================================================================
   * 6. WASM / FALLBACK STREAM CIPHER + INTEGRACAO UNIVERSAL GET/POST
   * ========================================================================== */
  function getNativeAndroidBridge() {
    try {
      if (window.PapaleguasAndroid && typeof window.PapaleguasAndroid.getBundledWasmBase64 === 'function') {
        return window.PapaleguasAndroid;
      }
      if (window.parent && window.parent !== window && window.parent.PapaleguasAndroid && typeof window.parent.PapaleguasAndroid.getBundledWasmBase64 === 'function') {
        return window.parent.PapaleguasAndroid;
      }
    } catch (e) {}
    return null;
  }

  function loadBundledWasmSync(moduleName) {
    const clean = String(moduleName || '').trim();
    if (!clean || typeof WebAssembly === 'undefined') return null;
    if (bundledWasmCache[clean]) return bundledWasmCache[clean];
    const bridge = getNativeAndroidBridge();
    if (!bridge) return null;
    try {
      const b64 = bridge.getBundledWasmBase64(clean);
      if (!b64) return null;
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const mod = new WebAssembly.Module(bytes);
      const inst = new WebAssembly.Instance(mod, {});
      if (inst && inst.exports) {
        bundledWasmCache[clean] = inst.exports;
        return inst.exports;
      }
    } catch (e) {}
    return null;
  }

  window.__pplLoadBundledWasmSync = loadBundledWasmSync;

  if (!window.__pplClientWasm) {
    const syncExports = loadBundledWasmSync('client_guard');
    if (syncExports) {
      window.__pplClientWasm = syncExports;
      window.__pplWasmSource = 'apk-bundled';
    }
  }

  (async function loadWasm() {
    if (window.__pplClientWasm) return;
    try {
      if (typeof WebAssembly === 'undefined') return;
      const res = await _origFetch.call(window, getApiOrigin() + '/api/ppl-wasm?module=client_guard');
      if (!res.ok) return;
      const inst = await WebAssembly.instantiate(await res.arrayBuffer(), {});
      if (inst && inst.instance && inst.instance.exports) {
        window.__pplClientWasm = inst.instance.exports;
        bundledWasmCache.client_guard = inst.instance.exports;
        window.__pplWasmSource = res.headers && res.headers.get('X-PPL-Source') === 'apk-bundled' ? 'apk-bundled' : 'network';
      }
    } catch (e) {}
  })();

  function pplKeystreamByte(nonce, idx) {
    const w = window.__pplClientWasm;
    if (w && typeof w.ppl_keystream_byte === 'function') {
      try { return Number(w.ppl_keystream_byte(BigInt(nonce >>> 0), BigInt(idx))) & 0xFF; } catch (e) {}
    }
    const seed = (BigInt(nonce >>> 0) ^ 0x50504C5F32303236n) & MASK_64;
    let z = (seed + (((BigInt(idx) + 1n) * 0x9E3779B97F4A7C15n) & MASK_64)) & MASK_64;
    z = ((z ^ (z >> 30n)) * 0xBF58476D1CE4E5B9n) & MASK_64;
    z = ((z ^ (z >> 27n)) * 0x94D049BB133111EBn) & MASK_64;
    z = (z ^ (z >> 31n)) & MASK_64;
    return Number(z & 0xFFn);
  }

  function encryptPplObj(obj) {
    const jsonStr = JSON.stringify(obj || {});
    // Caminho Principal: Túnel Pós-Quântico PPL-PQC v1 (ML-KEM-768 + ChaCha20-Poly1305 AEAD 256-bit!)
    if (activePqcSession && activePqcSession.key && activePqcSession.sid) {
      try {
        const nonce = randomBytes(12);
        const aad = te.encode(activePqcSession.sid);
        const pt = te.encode(jsonStr);
        const sealed = aeadSeal(activePqcSession.key, nonce, aad, pt);
        return 'q1.' + activePqcSession.sid + '.' + b64uEncode(nonce) + '.' + b64uEncode(sealed);
      } catch (e) {}
    }
    // Fallback imediato durante os primeiros milissegundos antes do handshake PQC concluir
    const arr = new Uint32Array(1);
    if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(arr);
    else arr[0] = (Math.random() * 0xFFFFFFFF) >>> 0;
    const nonce = arr[0] >>> 0;
    const plain = te.encode(jsonStr);
    const out = new Uint8Array(plain.length);
    for (let i = 0; i < plain.length; i++) out[i] = plain[i] ^ pplKeystreamByte(nonce, i);
    return nonce.toString(16).padStart(8, '0') + '.' + b64uEncode(out);
  }

  function decryptPplObj(token) {
    try {
      const raw = String(token || '').trim();
      if (!raw) return null;
      if (raw.startsWith('q1.')) {
        if (!activePqcSession || !activePqcSession.key) return null;
        const parts = raw.split('.');
        if (parts.length !== 4 || parts[1] !== activePqcSession.sid) return null;
        const nonce = b64uDecode(parts[2]);
        const ctAndTag = b64uDecode(parts[3]);
        if (nonce.length !== 12) return null;
        const pt = aeadOpen(activePqcSession.key, nonce, te.encode(parts[1]), ctAndTag);
        if (!pt) return null;
        const parsed = JSON.parse(td.decode(pt));
        return (parsed && typeof parsed === 'object') ? parsed : null;
      }
      const dot = raw.indexOf('.');
      if (dot <= 0) return null;
      const nonceHex = raw.slice(0, dot);
      if (!/^[0-9a-fA-F]{1,8}$/.test(nonceHex)) return null;
      const nonce = parseInt(nonceHex, 16) >>> 0;
      const bytes = b64uDecode(raw.slice(dot + 1));
      const out = new Uint8Array(bytes.length);
      for (let i = 0; i < bytes.length; i++) out[i] = bytes[i] ^ pplKeystreamByte(nonce, i);
      const parsed = JSON.parse(td.decode(out));
      return (parsed && typeof parsed === 'object') ? parsed : null;
    } catch (e) {
      return null;
    }
  }

  function isSameAppOrigin(parsed) {
    if (!parsed) return false;
    if (window.location && window.location.protocol === 'file:') {
      return parsed.origin === 'http://localhost:8080' || parsed.origin === 'http://127.0.0.1:8080';
    }
    if (window.location && window.location.origin && window.location.origin !== 'null') {
      return parsed.origin === window.location.origin;
    }
    return /^(?:localhost|127\.0\.0\.1):8080$/i.test(parsed.host);
  }

  function encryptPplStateless(obj) {
    const jsonStr = JSON.stringify(obj || {});
    const arr = new Uint32Array(1);
    if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(arr);
    else arr[0] = (Math.random() * 0xFFFFFFFF) >>> 0;
    const nonce = arr[0] >>> 0;
    const plain = te.encode(jsonStr);
    const out = new Uint8Array(plain.length);
    for (let i = 0; i < plain.length; i++) out[i] = plain[i] ^ pplKeystreamByte(nonce, i);
    return nonce.toString(16).padStart(8, '0') + '.' + b64uEncode(out);
  }

  function shouldEncryptPathname(pathname) {
    if (!pathname || pathname === '/api/ppl-wasm' || pathname.indexOf('/api/pqc/') === 0) return false;
    if (/\.(?:css|js|png|jpg|jpeg|gif|webp|svg|ico|woff2?|ttf|wasm|json|map|html)$/i.test(pathname)) return false;
    if (/^\/(?:watch|v|musica|musica-online|filmes|assistir-filmes-online|baixar-video-youtube|youtube-sem-propaganda|chat|ia)(?:\/|$)/i.test(pathname)) return false;
    return true;
  }

  function encryptPplUrl(rawUrl) {
    try {
      const isFile = window.location && window.location.protocol === 'file:';
      const base = (!isFile && window.location && window.location.origin && window.location.origin !== 'null')
        ? window.location.origin
        : 'http://localhost:8080';
      const u = new URL(rawUrl, base);
      if (!isSameAppOrigin(u) || !shouldEncryptPathname(u.pathname)) {
        if (isFile && typeof rawUrl === 'string' && rawUrl.startsWith('/')) return 'http://localhost:8080' + rawUrl;
        return rawUrl;
      }
      if (u.search && !u.searchParams.has('ppl')) {
        const payload = {};
        u.searchParams.forEach((v, k) => { payload[k] = v; });
        const useStateless = /^\/(?:baixatube|youtube|video-watch|proxy|search)(?:\/|$)/i.test(u.pathname);
        const token = useStateless ? encryptPplStateless(payload) : encryptPplObj(payload);
        const prefix = (typeof rawUrl === 'string' && /^https?:\/\//i.test(rawUrl)) ? u.origin : (isFile ? 'http://localhost:8080' : '');
        return prefix + u.pathname + '?ppl=' + encodeURIComponent(token);
      }
      if (isFile && typeof rawUrl === 'string' && rawUrl.startsWith('/')) return 'http://localhost:8080' + rawUrl;
    } catch (e) {}
    return rawUrl;
  }

  function selectBestEndpointPpl(lanRttMs, tunnelRttMs, consecutiveErrors) {
    const w = window.__pplClientWasm;
    if (w && typeof w.select_best_endpoint === 'function') {
      try {
        return Number(w.select_best_endpoint(
          BigInt(Math.max(0, Math.floor(Number(lanRttMs) || 0))),
          BigInt(Math.max(0, Math.floor(Number(tunnelRttMs) || 0))),
          BigInt(Math.max(0, Math.floor(Number(consecutiveErrors) || 0)))
        ));
      } catch (e) {}
    }
    if ((Number(consecutiveErrors) || 0) >= 2) return 2;
    const lan = Math.max(0, Math.floor(Number(lanRttMs) || 0));
    const tun = Math.max(0, Math.floor(Number(tunnelRttMs) || 0));
    if (lan > 0 && (tun === 0 || lan + 15 < tun)) return 1;
    return 2;
  }

  function computeAdaptiveBackoffMsPpl(attempt, rttMs, isMobileNet) {
    const w = window.__pplClientWasm;
    if (w && typeof w.compute_adaptive_backoff_ms === 'function') {
      try {
        return Number(w.compute_adaptive_backoff_ms(
          BigInt(Math.max(1, Math.floor(Number(attempt) || 1))),
          BigInt(Math.max(0, Math.floor(Number(rttMs) || 0))),
          isMobileNet ? 1 : 0
        ));
      } catch (e) {}
    }
    const step = Math.min(6, Math.max(1, Math.floor(Number(attempt) || 1)));
    const base = step * 350 + (isMobileNet ? 250 : 0);
    const bonus = Math.min(2000, Math.max(0, Math.floor(Number(rttMs) || 0)));
    return Math.min(8000, Math.max(250, base + Math.floor(bonus / 2)));
  }

  window.__pplEncryptPayload = encryptPplObj;
  window.__pplEncryptStateless = encryptPplStateless;
  window.__pplDecryptPayload = decryptPplObj;
  window.__pplEncryptUrl = encryptPplUrl;
  window.__pplSelectBestEndpoint = selectBestEndpointPpl;
  window.__pplAdaptiveBackoffMs = computeAdaptiveBackoffMsPpl;
  window.encryptPplSearchUrl = encryptPplUrl;
  window.__pplPqcStatus = getPqcStatus;
  window.__pplPqcHandshake = performPqcHandshake;
  window.__pplPqcPrimitives = { sha3_256, sha3_512, mlkem768Encaps, aeadSeal, aeadOpen, b64uEncode, b64uDecode, hexEncode };

  function buildEncryptedFetchArgs(origInput, origInit) {
    let input = origInput;
    let init = origInit;
    try {
      const isFile = window.location && window.location.protocol === 'file:';
      const base = (!isFile && window.location && window.location.origin && window.location.origin !== 'null')
        ? window.location.origin
        : 'http://localhost:8080';
      const urlStr = typeof input === 'string' ? input : (input && input.url ? input.url : '');
      const parsed = new URL(urlStr, base);
      if (isSameAppOrigin(parsed) && shouldEncryptPathname(parsed.pathname)) {
        if (parsed.search && !parsed.searchParams.has('ppl')) {
          const encUrl = encryptPplUrl(typeof input === 'string' ? urlStr : parsed.href);
          input = (typeof input === 'string') ? encUrl : new Request(encUrl, input);
        } else if (isFile && typeof input === 'string' && input.startsWith('/')) {
          input = 'http://localhost:8080' + input;
        }
        if (init && typeof init.body === 'string') {
          const trimmed = init.body.trim();
          if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
            const bodyObj = JSON.parse(trimmed);
            if (bodyObj && typeof bodyObj === 'object' && !bodyObj.ppl) {
              init = Object.assign({}, init, { body: JSON.stringify({ ppl: encryptPplObj(bodyObj) }) });
            }
          }
        }
      }
    } catch (e) {}
    return { input, init };
  }

  window.fetch = function(origInput, origInit) {
    const first = buildEncryptedFetchArgs(origInput, origInit);
    return _origFetch.call(this, first.input, first.init).then(async (res) => {
      // Se o servidor reiniciou e pediu renovação da chave pós-quântica (X-PPL-PQC-Rekey: 1), refaz o ML-KEM-768 e repete!
      try {
        if (res && res.headers && res.headers.get('X-PPL-PQC-Rekey') === '1') {
          clearStoredPqcSession();
          const renewed = await performPqcHandshake(true);
          if (renewed) {
            const retry = buildEncryptedFetchArgs(origInput, origInit);
            return _origFetch.call(window, retry.input, retry.init);
          }
        }
      } catch (e) {}
      return res;
    });
  };

  if (typeof XMLHttpRequest !== 'undefined' && XMLHttpRequest.prototype) {
    const _origOpen = XMLHttpRequest.prototype.open;
    const _origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function(method, url) {
      let nextUrl = url;
      try {
        const isFile = window.location && window.location.protocol === 'file:';
        const base = (!isFile && window.location && window.location.origin && window.location.origin !== 'null')
          ? window.location.origin
          : 'http://localhost:8080';
        const parsed = new URL(String(url || ''), base);
        this.__pplEncryptedTarget = isSameAppOrigin(parsed) && shouldEncryptPathname(parsed.pathname);
        if (this.__pplEncryptedTarget && parsed.search && !parsed.searchParams.has('ppl')) {
          nextUrl = encryptPplUrl(String(url));
        }
      } catch (e) {}
      const args = Array.prototype.slice.call(arguments);
      args[1] = nextUrl;
      return _origOpen.apply(this, args);
    };
    XMLHttpRequest.prototype.send = function(body) {
      try {
        if (this.__pplEncryptedTarget && typeof body === 'string') {
          const trimmed = body.trim();
          if (trimmed.startsWith('{')) {
            const obj = JSON.parse(trimmed);
            if (obj && !obj.ppl) body = JSON.stringify({ ppl: encryptPplObj(obj) });
          }
        }
      } catch (e) {}
      return _origSend.call(this, body);
    };
  }

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('submit', function(ev) {
      if (ev.defaultPrevented) return;
      const form = ev.target;
      if (!form || form.tagName !== 'FORM' || form.hasAttribute('data-no-ppl')) return;
      const rawAction = String(form.getAttribute('action') || '').trim();
      if (!rawAction) return;
      try {
        const u = new URL(rawAction, window.location.origin || 'http://localhost:8080');
        if (!isSameAppOrigin(u) || !shouldEncryptPathname(u.pathname)) return;
        const method = String(form.getAttribute('method') || 'GET').toUpperCase();
        if (method === 'GET') {
          ev.preventDefault();
          const payload = {};
          new FormData(form).forEach((v, k) => { payload[k] = String(v); });
          window.location.href = u.pathname + '?ppl=' + encodeURIComponent(encryptPplObj(payload));
        }
      } catch (e) {}
    }, false);
  }
})();
