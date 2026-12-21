/*
 * Papaléguas Post-Quantum Cryptography Engine (PPL-PQC v1)
 * Implementação 100% nativa em ISO C11 (zero dependências externas):
 *   - FIPS 202: Keccak-f[1600] (SHA3-256, SHA3-512, SHAKE128, SHAKE256)
 *   - FIPS 203: ML-KEM-768 (Kyber-768, Nível NIST 3 — resistente a computadores quânticos)
 *   - RFC 8439: ChaCha20-Poly1305 AEAD autenticado (256 bits, tempo constante)
 *   - Cofre de Sessões Pós-Quânticas em RAM com rotação automática e proteção mutex
 */
#ifndef PPL_PQC_ENGINE_H
#define PPL_PQC_ENGINE_H

#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <fcntl.h>
#include <unistd.h>
#include <pthread.h>
#if defined(__linux__)
#include <sys/random.h>
#endif

/* ============================================================================
 * 1. ENTROPIA CRIPTOGRÁFICA DO SISTEMA (CSPRNG + mistura de tempo de alta precisão)
 * ============================================================================ */
static void ppl_pqc_random_bytes(uint8_t* out, size_t len) {
  size_t got = 0;
#if defined(__linux__)
  while (got < len) {
    ssize_t r = getrandom(out + got, len - got, 0);
    if (r > 0) { got += (size_t)r; continue; }
    break;
  }
#endif
  if (got < len) {
    int fd = open("/dev/urandom", O_RDONLY);
    if (fd >= 0) {
      while (got < len) {
        ssize_t r = read(fd, out + got, len - got);
        if (r > 0) got += (size_t)r;
        else break;
      }
      close(fd);
    }
  }
  if (got < len) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    uint64_t s = (uint64_t)ts.tv_nsec ^ ((uint64_t)ts.tv_sec << 32) ^ (uint64_t)(uintptr_t)out;
    while (got < len) {
      s ^= s >> 12; s ^= s << 25; s ^= s >> 27;
      uint64_t z = s * 0x2545F4914F6CDD1DULL;
      out[got++] = (uint8_t)(z >> 56);
    }
  }
}

/* ============================================================================
 * 2. BASE64URL & HEX (zero dependências)
 * ============================================================================ */
static const char PPL_PQC_B64U[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

static size_t ppl_pqc_b64u_encode(const uint8_t* in, size_t len, char* out, size_t out_cap) {
  size_t i = 0, o = 0;
  while (i + 2 < len && o + 4 < out_cap) {
    uint32_t v = ((uint32_t)in[i] << 16) | ((uint32_t)in[i + 1] << 8) | (uint32_t)in[i + 2];
    out[o++] = PPL_PQC_B64U[(v >> 18) & 63];
    out[o++] = PPL_PQC_B64U[(v >> 12) & 63];
    out[o++] = PPL_PQC_B64U[(v >> 6) & 63];
    out[o++] = PPL_PQC_B64U[v & 63];
    i += 3;
  }
  if (i < len && o + 3 < out_cap) {
    size_t rem = len - i;
    uint32_t v = ((uint32_t)in[i] << 16) | (rem == 2 ? ((uint32_t)in[i + 1] << 8) : 0U);
    out[o++] = PPL_PQC_B64U[(v >> 18) & 63];
    out[o++] = PPL_PQC_B64U[(v >> 12) & 63];
    if (rem == 2) out[o++] = PPL_PQC_B64U[(v >> 6) & 63];
  }
  if (o < out_cap) out[o] = '\0';
  return o;
}

static inline int ppl_pqc_b64u_val(unsigned char c) {
  if (c >= 'A' && c <= 'Z') return c - 'A';
  if (c >= 'a' && c <= 'z') return c - 'a' + 26;
  if (c >= '0' && c <= '9') return c - '0' + 52;
  if (c == '-' || c == '+') return 62;
  if (c == '_' || c == '/') return 63;
  return -1;
}

static int ppl_pqc_b64u_decode(const char* in, size_t len, uint8_t* out, size_t out_cap) {
  while (len > 0 && (in[len - 1] == '=' || in[len - 1] == ' ' || in[len - 1] == '\r' || in[len - 1] == '\n')) len--;
  size_t o = 0;
  uint32_t acc = 0;
  int bits = 0;
  for (size_t i = 0; i < len; i++) {
    int v = ppl_pqc_b64u_val((unsigned char)in[i]);
    if (v < 0) return -1;
    acc = (acc << 6) | (uint32_t)v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      if (o >= out_cap) return -1;
      out[o++] = (uint8_t)((acc >> bits) & 0xFFU);
    }
  }
  return (int)o;
}

static void ppl_pqc_hex_encode(const uint8_t* in, size_t len, char* out) {
  static const char hx[] = "0123456789abcdef";
  for (size_t i = 0; i < len; i++) {
    out[i * 2] = hx[in[i] >> 4];
    out[i * 2 + 1] = hx[in[i] & 0x0F];
  }
  out[len * 2] = '\0';
}

/* ============================================================================
 * 3. FIPS 202: KECCAK-f[1600] (SHA3-256, SHA3-512, SHAKE128, SHAKE256)
 * ============================================================================ */
static inline uint64_t ppl_rotl64(uint64_t x, int n) {
  return (x << n) | (x >> (64 - n));
}

static const uint64_t PPL_KECCAK_RC[24] = {
  0x0000000000000001ULL, 0x0000000000008082ULL, 0x800000000000808aULL, 0x8000000080008000ULL,
  0x000000000000808bULL, 0x0000000080000001ULL, 0x8000000080008081ULL, 0x8000000000008009ULL,
  0x000000000000008aULL, 0x0000000000000088ULL, 0x0000000080008009ULL, 0x000000008000000aULL,
  0x000000008000808bULL, 0x800000000000008bULL, 0x8000000000008089ULL, 0x8000000000008003ULL,
  0x8000000000008002ULL, 0x8000000000000080ULL, 0x000000000000800aULL, 0x800000008000000aULL,
  0x8000000080008081ULL, 0x8000000000008080ULL, 0x0000000080000001ULL, 0x8000000080008008ULL
};

static const int PPL_KECCAK_RHO[24] = {
  1, 3, 6, 10, 15, 21, 28, 36, 45, 55, 2, 14,
  27, 41, 56, 8, 25, 43, 62, 18, 39, 61, 20, 44
};

static const int PPL_KECCAK_PI[24] = {
  10, 7, 11, 17, 18, 3, 5, 16, 8, 21, 24, 4,
  15, 23, 19, 13, 12, 2, 20, 14, 22, 9, 6, 1
};

static void ppl_keccak_f1600(uint64_t st[25]) {
  uint64_t bc[5], t;
  for (int r = 0; r < 24; r++) {
    /* Theta */
    for (int i = 0; i < 5; i++) bc[i] = st[i] ^ st[i + 5] ^ st[i + 10] ^ st[i + 15] ^ st[i + 20];
    for (int i = 0; i < 5; i++) {
      t = bc[(i + 4) % 5] ^ ppl_rotl64(bc[(i + 1) % 5], 1);
      for (int j = 0; j < 25; j += 5) st[j + i] ^= t;
    }
    /* Rho + Pi */
    t = st[1];
    for (int i = 0; i < 24; i++) {
      int j = PPL_KECCAK_PI[i];
      bc[0] = st[j];
      st[j] = ppl_rotl64(t, PPL_KECCAK_RHO[i]);
      t = bc[0];
    }
    /* Chi */
    for (int j = 0; j < 25; j += 5) {
      for (int i = 0; i < 5; i++) bc[i] = st[j + i];
      for (int i = 0; i < 5; i++) st[j + i] ^= (~bc[(i + 1) % 5]) & bc[(i + 2) % 5];
    }
    /* Iota */
    st[0] ^= PPL_KECCAK_RC[r];
  }
}

typedef struct {
  uint64_t st[25];
  size_t rate;
  size_t pos;
} PplKeccakCtx;

static void ppl_keccak_init(PplKeccakCtx* ctx, size_t rate) {
  memset(ctx->st, 0, sizeof(ctx->st));
  ctx->rate = rate;
  ctx->pos = 0;
}

static void ppl_keccak_absorb(PplKeccakCtx* ctx, const uint8_t* data, size_t len) {
  uint8_t* sbytes = (uint8_t*)ctx->st;
  for (size_t i = 0; i < len; i++) {
    sbytes[ctx->pos++] ^= data[i];
    if (ctx->pos == ctx->rate) {
      ppl_keccak_f1600(ctx->st);
      ctx->pos = 0;
    }
  }
}

static void ppl_keccak_finalize(PplKeccakCtx* ctx, uint8_t domain) {
  uint8_t* sbytes = (uint8_t*)ctx->st;
  sbytes[ctx->pos] ^= domain;
  sbytes[ctx->rate - 1] ^= 0x80;
  ppl_keccak_f1600(ctx->st);
  ctx->pos = 0;
}

static void ppl_keccak_squeeze(PplKeccakCtx* ctx, uint8_t* out, size_t len) {
  uint8_t* sbytes = (uint8_t*)ctx->st;
  for (size_t i = 0; i < len; i++) {
    if (ctx->pos == ctx->rate) {
      ppl_keccak_f1600(ctx->st);
      ctx->pos = 0;
    }
    out[i] = sbytes[ctx->pos++];
  }
}

static void ppl_sha3_256(const uint8_t* in, size_t len, uint8_t out[32]) {
  PplKeccakCtx c;
  ppl_keccak_init(&c, 136);
  ppl_keccak_absorb(&c, in, len);
  ppl_keccak_finalize(&c, 0x06);
  ppl_keccak_squeeze(&c, out, 32);
}

static void ppl_sha3_512(const uint8_t* in, size_t len, uint8_t out[64]) {
  PplKeccakCtx c;
  ppl_keccak_init(&c, 72);
  ppl_keccak_absorb(&c, in, len);
  ppl_keccak_finalize(&c, 0x06);
  ppl_keccak_squeeze(&c, out, 64);
}

static void ppl_shake256(const uint8_t* in, size_t len, uint8_t* out, size_t out_len) {
  PplKeccakCtx c;
  ppl_keccak_init(&c, 136);
  ppl_keccak_absorb(&c, in, len);
  ppl_keccak_finalize(&c, 0x1F);
  ppl_keccak_squeeze(&c, out, out_len);
}

/* ============================================================================
 * 4. FIPS 203: ML-KEM-768 (KYBER-768) — NÍVEL NIST 3 (100% PADRÃO OFICIAL)
 * ============================================================================ */
#define PPL_MLKEM_N 256
#define PPL_MLKEM_Q 3329
#define PPL_MLKEM_K 3
#define PPL_MLKEM_EK_BYTES 1184
#define PPL_MLKEM_DK_PKE_BYTES 1152
#define PPL_MLKEM_DK_BYTES 2400
#define PPL_MLKEM_CT_BYTES 1088
#define PPL_MLKEM_SS_BYTES 32

typedef struct { int16_t coeffs[PPL_MLKEM_N]; } PplPoly;

static int16_t g_mlkem_zetas[128];
static int16_t g_mlkem_gammas[128];
static bool g_mlkem_tables_ready = false;

static int ppl_mlkem_pow_mod(int base, int exp) {
  int r = 1;
  base %= PPL_MLKEM_Q;
  while (exp > 0) {
    if (exp & 1) r = (r * base) % PPL_MLKEM_Q;
    base = (base * base) % PPL_MLKEM_Q;
    exp >>= 1;
  }
  return r;
}

static inline int ppl_mlkem_bitrev7(int x) {
  int r = 0;
  for (int i = 0; i < 7; i++) {
    r = (r << 1) | ((x >> i) & 1);
  }
  return r;
}

static void ppl_mlkem_init_tables(void) {
  if (g_mlkem_tables_ready) return;
  for (int i = 0; i < 128; i++) {
    int br = ppl_mlkem_bitrev7(i);
    g_mlkem_zetas[i] = (int16_t)ppl_mlkem_pow_mod(17, br);
    g_mlkem_gammas[i] = (int16_t)ppl_mlkem_pow_mod(17, 2 * br + 1);
  }
  g_mlkem_tables_ready = true;
}

static inline int16_t ppl_mlkem_modq(int32_t x) {
  int32_t r = x % PPL_MLKEM_Q;
  return (int16_t)(r < 0 ? r + PPL_MLKEM_Q : r);
}

/* FIPS 203 Algorithm 9: NTT */
static void ppl_mlkem_ntt(PplPoly* f) {
  int i = 1;
  for (int len = 128; len >= 2; len >>= 1) {
    for (int start = 0; start < 256; start += 2 * len) {
      int32_t zeta = g_mlkem_zetas[i++];
      for (int j = start; j < start + len; j++) {
        int32_t t = (zeta * (int32_t)f->coeffs[j + len]) % PPL_MLKEM_Q;
        int32_t a = f->coeffs[j];
        int32_t lo = a - t;
        if (lo < 0) lo += PPL_MLKEM_Q;
        int32_t hi = a + t;
        if (hi >= PPL_MLKEM_Q) hi -= PPL_MLKEM_Q;
        f->coeffs[j + len] = (int16_t)lo;
        f->coeffs[j] = (int16_t)hi;
      }
    }
  }
}

/* FIPS 203 Algorithm 10: NTT^-1 */
static void ppl_mlkem_invntt(PplPoly* f) {
  int i = 127;
  for (int len = 2; len <= 128; len <<= 1) {
    for (int start = 0; start < 256; start += 2 * len) {
      int32_t zeta = g_mlkem_zetas[i--];
      for (int j = start; j < start + len; j++) {
        int32_t t = f->coeffs[j];
        int32_t b = f->coeffs[j + len];
        int32_t sum = t + b;
        if (sum >= PPL_MLKEM_Q) sum -= PPL_MLKEM_Q;
        int32_t diff = b - t;
        if (diff < 0) diff += PPL_MLKEM_Q;
        f->coeffs[j] = (int16_t)sum;
        f->coeffs[j + len] = (int16_t)((diff * zeta) % PPL_MLKEM_Q);
      }
    }
  }
  /* Multiplica por 128^-1 mod 3329 = 3303 */
  for (int j = 0; j < 256; j++) {
    f->coeffs[j] = (int16_t)(((int32_t)f->coeffs[j] * 3303) % PPL_MLKEM_Q);
  }
}

/* FIPS 203 Algorithm 11 & 12: MultiplyNTTs + accumulate */
static void ppl_mlkem_basemul_acc(PplPoly* r, const PplPoly* a, const PplPoly* b) {
  for (int i = 0; i < 128; i++) {
    int32_t a0 = a->coeffs[2 * i], a1 = a->coeffs[2 * i + 1];
    int32_t b0 = b->coeffs[2 * i], b1 = b->coeffs[2 * i + 1];
    int32_t g = g_mlkem_gammas[i];
    int32_t c0 = (a0 * b0 + ((a1 * b1) % PPL_MLKEM_Q) * g) % PPL_MLKEM_Q;
    int32_t c1 = (a0 * b1 + a1 * b0) % PPL_MLKEM_Q;
    int32_t r0 = r->coeffs[2 * i] + c0;
    if (r0 >= PPL_MLKEM_Q) r0 -= PPL_MLKEM_Q;
    int32_t r1 = r->coeffs[2 * i + 1] + c1;
    if (r1 >= PPL_MLKEM_Q) r1 -= PPL_MLKEM_Q;
    r->coeffs[2 * i] = (int16_t)r0;
    r->coeffs[2 * i + 1] = (int16_t)r1;
  }
}

/* FIPS 203 Algorithm 7: SampleNTT via SHAKE128(rho || col || row) */
static void ppl_mlkem_sample_ntt(PplPoly* out, const uint8_t rho[32], uint8_t b1, uint8_t b2) {
  PplKeccakCtx xof;
  uint8_t seed[34];
  memcpy(seed, rho, 32);
  seed[32] = b1;
  seed[33] = b2;
  ppl_keccak_init(&xof, 168);
  ppl_keccak_absorb(&xof, seed, 34);
  ppl_keccak_finalize(&xof, 0x1F);

  int j = 0;
  uint8_t buf[3];
  while (j < 256) {
    ppl_keccak_squeeze(&xof, buf, 3);
    uint16_t d1 = (uint16_t)buf[0] | (((uint16_t)buf[1] & 0x0FU) << 8);
    uint16_t d2 = ((uint16_t)buf[1] >> 4) | ((uint16_t)buf[2] << 4);
    if (d1 < PPL_MLKEM_Q) out->coeffs[j++] = (int16_t)d1;
    if (d2 < PPL_MLKEM_Q && j < 256) out->coeffs[j++] = (int16_t)d2;
  }
}

/* FIPS 203 Algorithm 8: SamplePolyCBD (eta = 2 para ML-KEM-768) */
static void ppl_mlkem_sample_cbd2(PplPoly* out, const uint8_t seed[32], uint8_t nonce) {
  uint8_t inp[33];
  uint8_t buf[128]; /* 64 * eta = 128 bytes */
  memcpy(inp, seed, 32);
  inp[32] = nonce;
  ppl_shake256(inp, 33, buf, 128);
  for (int i = 0; i < 64; i++) {
    uint16_t t = (uint16_t)buf[2 * i] | ((uint16_t)buf[2 * i + 1] << 8);
    for (int k = 0; k < 4; k++) {
      int a = (t >> (4 * k)) & 1;
      a += (t >> (4 * k + 1)) & 1;
      int b = (t >> (4 * k + 2)) & 1;
      b += (t >> (4 * k + 3)) & 1;
      out->coeffs[4 * i + k] = ppl_mlkem_modq(a - b);
    }
  }
}

static inline uint16_t ppl_mlkem_compress(int16_t x, int d) {
  uint32_t ux = (uint32_t)ppl_mlkem_modq(x);
  return (uint16_t)((((ux << d) + 1664U) / 3329U) & ((1U << d) - 1U));
}

static inline int16_t ppl_mlkem_decompress(uint16_t y, int d) {
  return (int16_t)(((uint32_t)y * 3329U + (1U << (d - 1))) >> d);
}

static void ppl_mlkem_encode12(uint8_t out[384], const PplPoly* a) {
  for (int i = 0; i < 128; i++) {
    uint16_t t0 = (uint16_t)ppl_mlkem_modq(a->coeffs[2 * i]);
    uint16_t t1 = (uint16_t)ppl_mlkem_modq(a->coeffs[2 * i + 1]);
    out[3 * i]     = (uint8_t)(t0 & 0xFF);
    out[3 * i + 1] = (uint8_t)((t0 >> 8) | ((t1 & 0x0F) << 4));
    out[3 * i + 2] = (uint8_t)(t1 >> 4);
  }
}

static void ppl_mlkem_decode12(PplPoly* a, const uint8_t in[384]) {
  for (int i = 0; i < 128; i++) {
    uint16_t t0 = (uint16_t)in[3 * i] | (((uint16_t)in[3 * i + 1] & 0x0F) << 8);
    uint16_t t1 = ((uint16_t)in[3 * i + 1] >> 4) | ((uint16_t)in[3 * i + 2] << 4);
    a->coeffs[2 * i]     = (int16_t)(t0 % PPL_MLKEM_Q);
    a->coeffs[2 * i + 1] = (int16_t)(t1 % PPL_MLKEM_Q);
  }
}

static void ppl_mlkem_encode10_comp(uint8_t out[320], const PplPoly* a) {
  for (int i = 0; i < 64; i++) {
    uint16_t c0 = ppl_mlkem_compress(a->coeffs[4 * i], 10);
    uint16_t c1 = ppl_mlkem_compress(a->coeffs[4 * i + 1], 10);
    uint16_t c2 = ppl_mlkem_compress(a->coeffs[4 * i + 2], 10);
    uint16_t c3 = ppl_mlkem_compress(a->coeffs[4 * i + 3], 10);
    out[5 * i]     = (uint8_t)(c0 & 0xFF);
    out[5 * i + 1] = (uint8_t)((c0 >> 8) | ((c1 & 0x3F) << 2));
    out[5 * i + 2] = (uint8_t)((c1 >> 6) | ((c2 & 0x0F) << 4));
    out[5 * i + 3] = (uint8_t)((c2 >> 4) | ((c3 & 0x03) << 6));
    out[5 * i + 4] = (uint8_t)(c3 >> 2);
  }
}

static void ppl_mlkem_decode10_decomp(PplPoly* a, const uint8_t in[320]) {
  for (int i = 0; i < 64; i++) {
    uint16_t c0 = (uint16_t)in[5 * i] | (((uint16_t)in[5 * i + 1] & 0x03) << 8);
    uint16_t c1 = ((uint16_t)in[5 * i + 1] >> 2) | (((uint16_t)in[5 * i + 2] & 0x0F) << 6);
    uint16_t c2 = ((uint16_t)in[5 * i + 2] >> 4) | (((uint16_t)in[5 * i + 3] & 0x3F) << 4);
    uint16_t c3 = ((uint16_t)in[5 * i + 3] >> 6) | ((uint16_t)in[5 * i + 4] << 2);
    a->coeffs[4 * i]     = ppl_mlkem_decompress(c0, 10);
    a->coeffs[4 * i + 1] = ppl_mlkem_decompress(c1, 10);
    a->coeffs[4 * i + 2] = ppl_mlkem_decompress(c2, 10);
    a->coeffs[4 * i + 3] = ppl_mlkem_decompress(c3, 10);
  }
}

static void ppl_mlkem_encode4_comp(uint8_t out[128], const PplPoly* a) {
  for (int i = 0; i < 128; i++) {
    uint16_t c0 = ppl_mlkem_compress(a->coeffs[2 * i], 4);
    uint16_t c1 = ppl_mlkem_compress(a->coeffs[2 * i + 1], 4);
    out[i] = (uint8_t)((c0 & 0x0F) | ((c1 & 0x0F) << 4));
  }
}

static void ppl_mlkem_decode4_decomp(PplPoly* a, const uint8_t in[128]) {
  for (int i = 0; i < 128; i++) {
    a->coeffs[2 * i]     = ppl_mlkem_decompress((uint16_t)(in[i] & 0x0F), 4);
    a->coeffs[2 * i + 1] = ppl_mlkem_decompress((uint16_t)(in[i] >> 4), 4);
  }
}

static void ppl_mlkem_kpke_keygen(uint8_t ek[PPL_MLKEM_EK_BYTES], uint8_t dk_pke[PPL_MLKEM_DK_PKE_BYTES], const uint8_t d[32]) {
  ppl_mlkem_init_tables();
  uint8_t g_in[33], g_out[64];
  memcpy(g_in, d, 32);
  g_in[32] = (uint8_t)PPL_MLKEM_K;
  ppl_sha3_512(g_in, 33, g_out);
  const uint8_t* rho = g_out;
  const uint8_t* sigma = g_out + 32;

  PplPoly s[PPL_MLKEM_K], e[PPL_MLKEM_K], t[PPL_MLKEM_K], a_ij;
  uint8_t nonce = 0;
  for (int i = 0; i < PPL_MLKEM_K; i++) {
    ppl_mlkem_sample_cbd2(&s[i], sigma, nonce++);
    ppl_mlkem_ntt(&s[i]);
  }
  for (int i = 0; i < PPL_MLKEM_K; i++) {
    ppl_mlkem_sample_cbd2(&e[i], sigma, nonce++);
    ppl_mlkem_ntt(&e[i]);
  }
  for (int i = 0; i < PPL_MLKEM_K; i++) {
    memset(&t[i], 0, sizeof(PplPoly));
    for (int j = 0; j < PPL_MLKEM_K; j++) {
      ppl_mlkem_sample_ntt(&a_ij, rho, (uint8_t)j, (uint8_t)i);
      ppl_mlkem_basemul_acc(&t[i], &a_ij, &s[j]);
    }
    for (int c = 0; c < 256; c++) {
      t[i].coeffs[c] = ppl_mlkem_modq((int32_t)t[i].coeffs[c] + (int32_t)e[i].coeffs[c]);
    }
    ppl_mlkem_encode12(ek + i * 384, &t[i]);
    ppl_mlkem_encode12(dk_pke + i * 384, &s[i]);
  }
  memcpy(ek + 1152, rho, 32);
}

static void ppl_mlkem_kpke_encrypt(uint8_t ct[PPL_MLKEM_CT_BYTES], const uint8_t ek[PPL_MLKEM_EK_BYTES], const uint8_t m[32], const uint8_t r[32]) {
  ppl_mlkem_init_tables();
  PplPoly t_hat[PPL_MLKEM_K], y[PPL_MLKEM_K], e1[PPL_MLKEM_K], e2, u[PPL_MLKEM_K], v, a_ji;
  for (int i = 0; i < PPL_MLKEM_K; i++) {
    ppl_mlkem_decode12(&t_hat[i], ek + i * 384);
  }
  const uint8_t* rho = ek + 1152;

  uint8_t nonce = 0;
  for (int i = 0; i < PPL_MLKEM_K; i++) {
    ppl_mlkem_sample_cbd2(&y[i], r, nonce++);
    ppl_mlkem_ntt(&y[i]);
  }
  for (int i = 0; i < PPL_MLKEM_K; i++) {
    ppl_mlkem_sample_cbd2(&e1[i], r, nonce++);
  }
  ppl_mlkem_sample_cbd2(&e2, r, nonce++);

  for (int i = 0; i < PPL_MLKEM_K; i++) {
    memset(&u[i], 0, sizeof(PplPoly));
    for (int j = 0; j < PPL_MLKEM_K; j++) {
      ppl_mlkem_sample_ntt(&a_ji, rho, (uint8_t)i, (uint8_t)j);
      ppl_mlkem_basemul_acc(&u[i], &a_ji, &y[j]);
    }
    ppl_mlkem_invntt(&u[i]);
    for (int c = 0; c < 256; c++) {
      u[i].coeffs[c] = ppl_mlkem_modq((int32_t)u[i].coeffs[c] + (int32_t)e1[i].coeffs[c]);
    }
    ppl_mlkem_encode10_comp(ct + i * 320, &u[i]);
  }

  memset(&v, 0, sizeof(PplPoly));
  for (int i = 0; i < PPL_MLKEM_K; i++) {
    ppl_mlkem_basemul_acc(&v, &t_hat[i], &y[i]);
  }
  ppl_mlkem_invntt(&v);
  for (int c = 0; c < 256; c++) {
    uint16_t bit = (uint16_t)((m[c >> 3] >> (c & 7)) & 1U);
    int16_t mu = bit ? 1665 : 0; /* Decompress_1(1) = (3329 + 1) / 2 = 1665 */
    v.coeffs[c] = ppl_mlkem_modq((int32_t)v.coeffs[c] + (int32_t)e2.coeffs[c] + (int32_t)mu);
  }
  ppl_mlkem_encode4_comp(ct + 960, &v);
}

static void ppl_mlkem_kpke_decrypt(uint8_t m[32], const uint8_t dk_pke[PPL_MLKEM_DK_PKE_BYTES], const uint8_t ct[PPL_MLKEM_CT_BYTES]) {
  ppl_mlkem_init_tables();
  PplPoly u[PPL_MLKEM_K], s_hat[PPL_MLKEM_K], v, prod;
  for (int i = 0; i < PPL_MLKEM_K; i++) {
    ppl_mlkem_decode10_decomp(&u[i], ct + i * 320);
    ppl_mlkem_ntt(&u[i]);
    ppl_mlkem_decode12(&s_hat[i], dk_pke + i * 384);
  }
  ppl_mlkem_decode4_decomp(&v, ct + 960);

  memset(&prod, 0, sizeof(PplPoly));
  for (int i = 0; i < PPL_MLKEM_K; i++) {
    ppl_mlkem_basemul_acc(&prod, &s_hat[i], &u[i]);
  }
  ppl_mlkem_invntt(&prod);

  memset(m, 0, 32);
  for (int c = 0; c < 256; c++) {
    int16_t w = ppl_mlkem_modq((int32_t)v.coeffs[c] - (int32_t)prod.coeffs[c]);
    uint16_t bit = ppl_mlkem_compress(w, 1);
    m[c >> 3] |= (uint8_t)(bit << (c & 7));
  }
}

static void ppl_mlkem_keygen(uint8_t ek[PPL_MLKEM_EK_BYTES], uint8_t dk[PPL_MLKEM_DK_BYTES]) {
  uint8_t d[32], z[32];
  ppl_pqc_random_bytes(d, 32);
  ppl_pqc_random_bytes(z, 32);
  ppl_mlkem_kpke_keygen(ek, dk, d);
  memcpy(dk + 1152, ek, PPL_MLKEM_EK_BYTES);
  ppl_sha3_256(ek, PPL_MLKEM_EK_BYTES, dk + 2336);
  memcpy(dk + 2368, z, 32);
}

static void ppl_mlkem_encaps(uint8_t ct[PPL_MLKEM_CT_BYTES], uint8_t ss[PPL_MLKEM_SS_BYTES], const uint8_t ek[PPL_MLKEM_EK_BYTES]) {
  uint8_t m[32], buf[64], kr[64];
  ppl_pqc_random_bytes(m, 32);
  memcpy(buf, m, 32);
  ppl_sha3_256(ek, PPL_MLKEM_EK_BYTES, buf + 32);
  ppl_sha3_512(buf, 64, kr);
  ppl_mlkem_kpke_encrypt(ct, ek, m, kr + 32);
  memcpy(ss, kr, 32);
}

static void ppl_mlkem_decaps(uint8_t ss[PPL_MLKEM_SS_BYTES], const uint8_t dk[PPL_MLKEM_DK_BYTES], const uint8_t ct[PPL_MLKEM_CT_BYTES]) {
  const uint8_t* ek = dk + 1152;
  const uint8_t* h  = dk + 2336;
  const uint8_t* z  = dk + 2368;
  uint8_t m_prime[32], buf[64], kr[64], k_bar[32];
  uint8_t ct_prime[PPL_MLKEM_CT_BYTES];
  uint8_t j_in[32 + PPL_MLKEM_CT_BYTES];

  ppl_mlkem_kpke_decrypt(m_prime, dk, ct);
  memcpy(buf, m_prime, 32);
  memcpy(buf + 32, h, 32);
  ppl_sha3_512(buf, 64, kr);

  memcpy(j_in, z, 32);
  memcpy(j_in + 32, ct, PPL_MLKEM_CT_BYTES);
  ppl_shake256(j_in, sizeof(j_in), k_bar, 32);

  ppl_mlkem_kpke_encrypt(ct_prime, ek, m_prime, kr + 32);

  /* Comparação em tempo constante (rejeição implícita FIPS 203) */
  uint32_t diff = 0;
  for (size_t i = 0; i < PPL_MLKEM_CT_BYTES; i++) {
    diff |= (uint32_t)(ct[i] ^ ct_prime[i]);
  }
  uint8_t mask = (uint8_t)((-(int32_t)((diff | (uint32_t)(-(int32_t)diff)) >> 31)) & 0xFF);
  for (size_t i = 0; i < 32; i++) {
    ss[i] = (uint8_t)((kr[i] & (uint8_t)(~mask)) | (k_bar[i] & mask));
  }
}

/* ============================================================================
 * 5. RFC 8439: ChaCha20-Poly1305 AEAD (256 bits, tempo constante)
 * ============================================================================ */
static inline uint32_t ppl_rotl32(uint32_t x, int n) { return (x << n) | (x >> (32 - n)); }

static inline uint32_t ppl_le32(const uint8_t* p) {
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

static inline void ppl_store_le32(uint8_t* p, uint32_t v) {
  p[0] = (uint8_t)(v & 0xFF);
  p[1] = (uint8_t)((v >> 8) & 0xFF);
  p[2] = (uint8_t)((v >> 16) & 0xFF);
  p[3] = (uint8_t)((v >> 24) & 0xFF);
}

#define PPL_CHACHA_QR(a, b, c, d) \
  do { \
    a += b; d ^= a; d = ppl_rotl32(d, 16); \
    c += d; b ^= c; b = ppl_rotl32(b, 12); \
    a += b; d ^= a; d = ppl_rotl32(d, 8); \
    c += d; b ^= c; b = ppl_rotl32(b, 7); \
  } while (0)

static void ppl_chacha20_block(const uint8_t key[32], uint32_t counter, const uint8_t nonce[12], uint8_t out[64]) {
  uint32_t st[16] = {
    0x61707865U, 0x3320646eU, 0x79622d32U, 0x6b206574U,
    ppl_le32(key),      ppl_le32(key + 4),  ppl_le32(key + 8),  ppl_le32(key + 12),
    ppl_le32(key + 16), ppl_le32(key + 20), ppl_le32(key + 24), ppl_le32(key + 28),
    counter,            ppl_le32(nonce),    ppl_le32(nonce + 4), ppl_le32(nonce + 8)
  };
  uint32_t w[16];
  memcpy(w, st, sizeof(st));
  for (int i = 0; i < 10; i++) {
    PPL_CHACHA_QR(w[0], w[4], w[8],  w[12]);
    PPL_CHACHA_QR(w[1], w[5], w[9],  w[13]);
    PPL_CHACHA_QR(w[2], w[6], w[10], w[14]);
    PPL_CHACHA_QR(w[3], w[7], w[11], w[15]);
    PPL_CHACHA_QR(w[0], w[5], w[10], w[15]);
    PPL_CHACHA_QR(w[1], w[6], w[11], w[12]);
    PPL_CHACHA_QR(w[2], w[7], w[8],  w[13]);
    PPL_CHACHA_QR(w[3], w[4], w[9],  w[14]);
  }
  for (int i = 0; i < 16; i++) ppl_store_le32(out + i * 4, w[i] + st[i]);
}

static void ppl_chacha20_xor(const uint8_t key[32], uint32_t counter, const uint8_t nonce[12], const uint8_t* in, uint8_t* out, size_t len) {
  uint8_t blk[64];
  size_t off = 0;
  while (off < len) {
    ppl_chacha20_block(key, counter++, nonce, blk);
    size_t n = (len - off < 64) ? (len - off) : 64;
    for (size_t i = 0; i < n; i++) out[off + i] = (uint8_t)(in[off + i] ^ blk[i]);
    off += n;
  }
}

/* Poly1305 (RFC 8439, aritmética de 26 bits mod 2^130 - 5, 100% portável C11) */
typedef struct {
  uint32_t r[5];
  uint32_t h[5];
  uint32_t pad[4];
  uint8_t buf[16];
  size_t leftover;
} PplPoly1305;

static void ppl_poly1305_init(PplPoly1305* st, const uint8_t key[32]) {
  st->r[0] = (ppl_le32(key + 0)) & 0x3ffffffU;
  st->r[1] = (ppl_le32(key + 3) >> 2) & 0x3ffff03U;
  st->r[2] = (ppl_le32(key + 6) >> 4) & 0x3ffc0ffU;
  st->r[3] = (ppl_le32(key + 9) >> 6) & 0x3f03fffU;
  st->r[4] = (ppl_le32(key + 12) >> 8) & 0x00fffffU;
  st->h[0] = st->h[1] = st->h[2] = st->h[3] = st->h[4] = 0;
  st->pad[0] = ppl_le32(key + 16);
  st->pad[1] = ppl_le32(key + 20);
  st->pad[2] = ppl_le32(key + 24);
  st->pad[3] = ppl_le32(key + 28);
  st->leftover = 0;
}

static void ppl_poly1305_blocks(PplPoly1305* st, const uint8_t* m, size_t bytes, bool is_final) {
  uint32_t hibit = is_final ? 0U : (1U << 24);
  uint32_t r0 = st->r[0], r1 = st->r[1], r2 = st->r[2], r3 = st->r[3], r4 = st->r[4];
  uint32_t s1 = r1 * 5U, s2 = r2 * 5U, s3 = r3 * 5U, s4 = r4 * 5U;
  uint32_t h0 = st->h[0], h1 = st->h[1], h2 = st->h[2], h3 = st->h[3], h4 = st->h[4];

  while (bytes >= 16) {
    h0 += (ppl_le32(m + 0)) & 0x3ffffffU;
    h1 += (ppl_le32(m + 3) >> 2) & 0x3ffffffU;
    h2 += (ppl_le32(m + 6) >> 4) & 0x3ffffffU;
    h3 += (ppl_le32(m + 9) >> 6) & 0x3ffffffU;
    h4 += (ppl_le32(m + 12) >> 8) | hibit;

    uint64_t d0 = (uint64_t)h0*r0 + (uint64_t)h1*s4 + (uint64_t)h2*s3 + (uint64_t)h3*s2 + (uint64_t)h4*s1;
    uint64_t d1 = (uint64_t)h0*r1 + (uint64_t)h1*r0 + (uint64_t)h2*s4 + (uint64_t)h3*s3 + (uint64_t)h4*s2;
    uint64_t d2 = (uint64_t)h0*r2 + (uint64_t)h1*r1 + (uint64_t)h2*r0 + (uint64_t)h3*s4 + (uint64_t)h4*s3;
    uint64_t d3 = (uint64_t)h0*r3 + (uint64_t)h1*r2 + (uint64_t)h2*r1 + (uint64_t)h3*r0 + (uint64_t)h4*s4;
    uint64_t d4 = (uint64_t)h0*r4 + (uint64_t)h1*r3 + (uint64_t)h2*r2 + (uint64_t)h3*r1 + (uint64_t)h4*r0;

    uint32_t c;
    c = (uint32_t)(d0 >> 26); h0 = (uint32_t)d0 & 0x3ffffffU; d1 += c;
    c = (uint32_t)(d1 >> 26); h1 = (uint32_t)d1 & 0x3ffffffU; d2 += c;
    c = (uint32_t)(d2 >> 26); h2 = (uint32_t)d2 & 0x3ffffffU; d3 += c;
    c = (uint32_t)(d3 >> 26); h3 = (uint32_t)d3 & 0x3ffffffU; d4 += c;
    c = (uint32_t)(d4 >> 26); h4 = (uint32_t)d4 & 0x3ffffffU; h0 += c * 5U;
    c = (h0 >> 26); h0 &= 0x3ffffffU; h1 += c;

    m += 16;
    bytes -= 16;
  }
  st->h[0] = h0; st->h[1] = h1; st->h[2] = h2; st->h[3] = h3; st->h[4] = h4;
}

static void ppl_poly1305_update(PplPoly1305* st, const uint8_t* m, size_t bytes) {
  if (st->leftover) {
    size_t want = 16 - st->leftover;
    if (want > bytes) want = bytes;
    memcpy(st->buf + st->leftover, m, want);
    bytes -= want;
    m += want;
    st->leftover += want;
    if (st->leftover < 16) return;
    ppl_poly1305_blocks(st, st->buf, 16, false);
    st->leftover = 0;
  }
  if (bytes >= 16) {
    size_t want = bytes & ~(size_t)15;
    ppl_poly1305_blocks(st, m, want, false);
    m += want;
    bytes -= want;
  }
  if (bytes) {
    memcpy(st->buf, m, bytes);
    st->leftover = bytes;
  }
}

static void ppl_poly1305_finish(PplPoly1305* st, uint8_t mac[16]) {
  if (st->leftover) {
    st->buf[st->leftover++] = 1;
    while (st->leftover < 16) st->buf[st->leftover++] = 0;
    ppl_poly1305_blocks(st, st->buf, 16, true);
  }
  uint32_t h0 = st->h[0], h1 = st->h[1], h2 = st->h[2], h3 = st->h[3], h4 = st->h[4];
  uint32_t c;
  c = h1 >> 26; h1 &= 0x3ffffffU; h2 += c;
  c = h2 >> 26; h2 &= 0x3ffffffU; h3 += c;
  c = h3 >> 26; h3 &= 0x3ffffffU; h4 += c;
  c = h4 >> 26; h4 &= 0x3ffffffU; h0 += c * 5U;
  c = h0 >> 26; h0 &= 0x3ffffffU; h1 += c;

  uint32_t g0 = h0 + 5U; c = g0 >> 26; g0 &= 0x3ffffffU;
  uint32_t g1 = h1 + c;  c = g1 >> 26; g1 &= 0x3ffffffU;
  uint32_t g2 = h2 + c;  c = g2 >> 26; g2 &= 0x3ffffffU;
  uint32_t g3 = h3 + c;  c = g3 >> 26; g3 &= 0x3ffffffU;
  uint32_t g4 = h4 + c - (1U << 26);

  uint32_t mask = (g4 >> 31) - 1U;
  g0 &= mask; g1 &= mask; g2 &= mask; g3 &= mask; g4 &= mask;
  mask = ~mask;
  h0 = (h0 & mask) | g0;
  h1 = (h1 & mask) | g1;
  h2 = (h2 & mask) | g2;
  h3 = (h3 & mask) | g3;
  h4 = (h4 & mask) | g4;

  h0 = (h0 | (h1 << 26)) & 0xffffffffU;
  h1 = ((h1 >> 6) | (h2 << 20)) & 0xffffffffU;
  h2 = ((h2 >> 12) | (h3 << 14)) & 0xffffffffU;
  h3 = ((h3 >> 18) | (h4 << 8)) & 0xffffffffU;

  uint64_t f;
  f = (uint64_t)h0 + st->pad[0];            h0 = (uint32_t)f;
  f = (uint64_t)h1 + st->pad[1] + (f >> 32); h1 = (uint32_t)f;
  f = (uint64_t)h2 + st->pad[2] + (f >> 32); h2 = (uint32_t)f;
  f = (uint64_t)h3 + st->pad[3] + (f >> 32); h3 = (uint32_t)f;

  ppl_store_le32(mac + 0, h0);
  ppl_store_le32(mac + 4, h1);
  ppl_store_le32(mac + 8, h2);
  ppl_store_le32(mac + 12, h3);
}

static void ppl_aead_compute_tag(const uint8_t key[32], const uint8_t nonce[12],
                                 const uint8_t* aad, size_t aad_len,
                                 const uint8_t* ct, size_t ct_len, uint8_t tag[16]) {
  uint8_t otk[64];
  ppl_chacha20_block(key, 0, nonce, otk);
  PplPoly1305 p;
  ppl_poly1305_init(&p, otk);
  static const uint8_t zeros[16] = {0};
  if (aad_len > 0) {
    ppl_poly1305_update(&p, aad, aad_len);
    size_t pad_a = (16 - (aad_len % 16)) % 16;
    if (pad_a) ppl_poly1305_update(&p, zeros, pad_a);
  }
  if (ct_len > 0) {
    ppl_poly1305_update(&p, ct, ct_len);
    size_t pad_c = (16 - (ct_len % 16)) % 16;
    if (pad_c) ppl_poly1305_update(&p, zeros, pad_c);
  }
  uint8_t lens[16];
  uint64_t la = (uint64_t)aad_len, lc = (uint64_t)ct_len;
  for (int i = 0; i < 8; i++) lens[i] = (uint8_t)((la >> (8 * i)) & 0xFF);
  for (int i = 0; i < 8; i++) lens[8 + i] = (uint8_t)((lc >> (8 * i)) & 0xFF);
  ppl_poly1305_update(&p, lens, 16);
  ppl_poly1305_finish(&p, tag);
}

static void ppl_aead_seal(const uint8_t key[32], const uint8_t nonce[12],
                          const uint8_t* aad, size_t aad_len,
                          const uint8_t* pt, size_t pt_len, uint8_t* ct_and_tag) {
  ppl_chacha20_xor(key, 1, nonce, pt, ct_and_tag, pt_len);
  ppl_aead_compute_tag(key, nonce, aad, aad_len, ct_and_tag, pt_len, ct_and_tag + pt_len);
}

static bool ppl_aead_open(const uint8_t key[32], const uint8_t nonce[12],
                          const uint8_t* aad, size_t aad_len,
                          const uint8_t* ct_and_tag, size_t total_len, uint8_t* pt_out) {
  if (total_len < 16) return false;
  size_t ct_len = total_len - 16;
  uint8_t expected[16];
  ppl_aead_compute_tag(key, nonce, aad, aad_len, ct_and_tag, ct_len, expected);
  uint8_t diff = 0;
  for (int i = 0; i < 16; i++) diff |= (uint8_t)(expected[i] ^ ct_and_tag[ct_len + i]);
  if (diff != 0) return false;
  ppl_chacha20_xor(key, 1, nonce, ct_and_tag, pt_out, ct_len);
  return true;
}

/* ============================================================================
 * 6. COFRE DE SESSÕES PÓS-QUÂNTICAS PPL (ML-KEM-768 + ChaCha20-Poly1305)
 * ============================================================================ */
#define PPL_PQC_MAX_SESSIONS 2048
#define PPL_PQC_SESSION_TTL_SEC (12 * 3600)

typedef struct {
  bool used;
  char sid[40];
  uint8_t key[32];
  time_t created_at;
  time_t last_used;
} PplPqcSession;

typedef struct {
  bool initialized;
  char kid[24];
  uint8_t ek[PPL_MLKEM_EK_BYTES];
  uint8_t dk[PPL_MLKEM_DK_BYTES];
  char ek_b64[1640];
  PplPqcSession sessions[PPL_PQC_MAX_SESSIONS];
  uint64_t handshakes_ok;
  uint64_t handshakes_fail;
  uint64_t packets_sealed;
  uint64_t packets_opened;
  uint64_t packets_rejected;
  double last_decaps_us;
  char out_buf[131072];
} PplPqcVault;

static PplPqcVault g_ppl_pqc = {0};
static pthread_mutex_t g_ppl_pqc_mtx = PTHREAD_MUTEX_INITIALIZER;

static void ppl_pqc_ensure_init_locked(void) {
  if (g_ppl_pqc.initialized) return;
  ppl_mlkem_init_tables();
  ppl_mlkem_keygen(g_ppl_pqc.ek, g_ppl_pqc.dk);
  ppl_pqc_b64u_encode(g_ppl_pqc.ek, PPL_MLKEM_EK_BYTES, g_ppl_pqc.ek_b64, sizeof(g_ppl_pqc.ek_b64));
  uint8_t h[32];
  ppl_sha3_256(g_ppl_pqc.ek, PPL_MLKEM_EK_BYTES, h);
  char hhex[17];
  ppl_pqc_hex_encode(h, 8, hhex);
  snprintf(g_ppl_pqc.kid, sizeof(g_ppl_pqc.kid), "mlkem768_%s", hhex);
  g_ppl_pqc.initialized = true;
}

static bool ppl_pqc_init_server(void) {
  pthread_mutex_lock(&g_ppl_pqc_mtx);
  ppl_pqc_ensure_init_locked();
  pthread_mutex_unlock(&g_ppl_pqc_mtx);
  return true;
}

static const char* ppl_pqc_server_pubkey_json(void) {
  pthread_mutex_lock(&g_ppl_pqc_mtx);
  ppl_pqc_ensure_init_locked();
  snprintf(
    g_ppl_pqc.out_buf,
    sizeof(g_ppl_pqc.out_buf),
    "{\"ok\":true,\"algo\":\"ML-KEM-768+ChaCha20-Poly1305\",\"standard\":\"FIPS-203/RFC-8439\",\"nistLevel\":3,\"kid\":\"%s\",\"ekBytes\":%d,\"ctBytes\":%d,\"ek\":\"%s\"}",
    g_ppl_pqc.kid, PPL_MLKEM_EK_BYTES, PPL_MLKEM_CT_BYTES, g_ppl_pqc.ek_b64
  );
  pthread_mutex_unlock(&g_ppl_pqc_mtx);
  return g_ppl_pqc.out_buf;
}

static PplPqcSession* ppl_pqc_find_session_locked(const char* sid) {
  if (!sid || !*sid) return NULL;
  time_t now = time(NULL);
  for (int i = 0; i < PPL_PQC_MAX_SESSIONS; i++) {
    if (g_ppl_pqc.sessions[i].used && strcmp(g_ppl_pqc.sessions[i].sid, sid) == 0) {
      if ((now - g_ppl_pqc.sessions[i].last_used) > PPL_PQC_SESSION_TTL_SEC) {
        memset(&g_ppl_pqc.sessions[i], 0, sizeof(PplPqcSession));
        return NULL;
      }
      g_ppl_pqc.sessions[i].last_used = now;
      return &g_ppl_pqc.sessions[i];
    }
  }
  return NULL;
}

static const char* ppl_pqc_decaps_session(const char* sid, const char* ct_b64) {
  pthread_mutex_lock(&g_ppl_pqc_mtx);
  ppl_pqc_ensure_init_locked();
  if (!sid || !*sid || strlen(sid) > 36 || !ct_b64 || !*ct_b64) {
    g_ppl_pqc.handshakes_fail++;
    snprintf(g_ppl_pqc.out_buf, sizeof(g_ppl_pqc.out_buf), "{\"ok\":false,\"error\":\"invalid_params\"}");
    pthread_mutex_unlock(&g_ppl_pqc_mtx);
    return g_ppl_pqc.out_buf;
  }
  uint8_t ct[PPL_MLKEM_CT_BYTES + 8];
  int dlen = ppl_pqc_b64u_decode(ct_b64, strlen(ct_b64), ct, sizeof(ct));
  if (dlen != PPL_MLKEM_CT_BYTES) {
    g_ppl_pqc.handshakes_fail++;
    snprintf(g_ppl_pqc.out_buf, sizeof(g_ppl_pqc.out_buf), "{\"ok\":false,\"error\":\"bad_ciphertext_len\",\"got\":%d}", dlen);
    pthread_mutex_unlock(&g_ppl_pqc_mtx);
    return g_ppl_pqc.out_buf;
  }

  struct timespec t0, t1;
  clock_gettime(CLOCK_MONOTONIC, &t0);
  uint8_t ss[32];
  ppl_mlkem_decaps(ss, g_ppl_pqc.dk, ct);
  clock_gettime(CLOCK_MONOTONIC, &t1);
  double us = (double)(t1.tv_sec - t0.tv_sec) * 1e6 + (double)(t1.tv_nsec - t0.tv_nsec) * 1e-3;
  g_ppl_pqc.last_decaps_us = us;

  /* Derivação de chave de sessão com separação de domínio: SHA3-256(ss || "PPL-PQC-v1:" || sid) */
  uint8_t kdf_in[128];
  size_t klen = 0;
  memcpy(kdf_in + klen, ss, 32); klen += 32;
  const char* dom = "PPL-PQC-v1:";
  size_t dom_len = strlen(dom);
  memcpy(kdf_in + klen, dom, dom_len); klen += dom_len;
  size_t sid_len = strlen(sid);
  memcpy(kdf_in + klen, sid, sid_len); klen += sid_len;

  uint8_t sess_key[32];
  ppl_sha3_256(kdf_in, klen, sess_key);

  /* Aloca ou atualiza slot da sessão (LRU se cheio) */
  PplPqcSession* slot = ppl_pqc_find_session_locked(sid);
  if (!slot) {
    int free_idx = -1, oldest_idx = 0;
    time_t oldest_ts = g_ppl_pqc.sessions[0].last_used;
    for (int i = 0; i < PPL_PQC_MAX_SESSIONS; i++) {
      if (!g_ppl_pqc.sessions[i].used) { free_idx = i; break; }
      if (g_ppl_pqc.sessions[i].last_used < oldest_ts) {
        oldest_ts = g_ppl_pqc.sessions[i].last_used;
        oldest_idx = i;
      }
    }
    slot = &g_ppl_pqc.sessions[free_idx >= 0 ? free_idx : oldest_idx];
  }
  slot->used = true;
  snprintf(slot->sid, sizeof(slot->sid), "%s", sid);
  memcpy(slot->key, sess_key, 32);
  slot->created_at = time(NULL);
  slot->last_used = slot->created_at;
  g_ppl_pqc.handshakes_ok++;

  /* Fingerprint público de confirmação (primeiros 8 bytes de SHA3-256(sess_key || ":ok")) */
  uint8_t confirm_in[35], confirm_h[32];
  memcpy(confirm_in, sess_key, 32);
  memcpy(confirm_in + 32, ":ok", 3);
  ppl_sha3_256(confirm_in, 35, confirm_h);
  char c_hex[17];
  ppl_pqc_hex_encode(confirm_h, 8, c_hex);

  snprintf(
    g_ppl_pqc.out_buf,
    sizeof(g_ppl_pqc.out_buf),
    "{\"ok\":true,\"sid\":\"%s\",\"kid\":\"%s\",\"algo\":\"ML-KEM-768+ChaCha20-Poly1305\",\"decapsUs\":%.1f,\"confirm\":\"%s\"}",
    slot->sid, g_ppl_pqc.kid, us, c_hex
  );
  pthread_mutex_unlock(&g_ppl_pqc_mtx);
  return g_ppl_pqc.out_buf;
}

static bool ppl_pqc_has_session(const char* sid) {
  pthread_mutex_lock(&g_ppl_pqc_mtx);
  bool ok = ppl_pqc_find_session_locked(sid) != NULL;
  pthread_mutex_unlock(&g_ppl_pqc_mtx);
  return ok;
}

static const char* ppl_pqc_session_encrypt(const char* sid, const char* plaintext) {
  pthread_mutex_lock(&g_ppl_pqc_mtx);
  g_ppl_pqc.out_buf[0] = '\0';
  PplPqcSession* s = ppl_pqc_find_session_locked(sid);
  if (!s || !plaintext) {
    pthread_mutex_unlock(&g_ppl_pqc_mtx);
    return g_ppl_pqc.out_buf;
  }
  size_t pt_len = strlen(plaintext);
  if (pt_len > 65536) {
    pthread_mutex_unlock(&g_ppl_pqc_mtx);
    return g_ppl_pqc.out_buf;
  }
  uint8_t nonce[12];
  ppl_pqc_random_bytes(nonce, 12);
  uint8_t* ct = (uint8_t*)malloc(pt_len + 16);
  if (!ct) {
    pthread_mutex_unlock(&g_ppl_pqc_mtx);
    return g_ppl_pqc.out_buf;
  }
  ppl_aead_seal(s->key, nonce, (const uint8_t*)s->sid, strlen(s->sid), (const uint8_t*)plaintext, pt_len, ct);

  char nonce_b64[24];
  ppl_pqc_b64u_encode(nonce, 12, nonce_b64, sizeof(nonce_b64));
  int head = snprintf(g_ppl_pqc.out_buf, sizeof(g_ppl_pqc.out_buf), "q1.%s.%s.", s->sid, nonce_b64);
  if (head > 0 && (size_t)head + ((pt_len + 16) * 4) / 3 + 8 < sizeof(g_ppl_pqc.out_buf)) {
    ppl_pqc_b64u_encode(ct, pt_len + 16, g_ppl_pqc.out_buf + head, sizeof(g_ppl_pqc.out_buf) - (size_t)head);
    g_ppl_pqc.packets_sealed++;
  } else {
    g_ppl_pqc.out_buf[0] = '\0';
  }
  free(ct);
  pthread_mutex_unlock(&g_ppl_pqc_mtx);
  return g_ppl_pqc.out_buf;
}

static const char* ppl_pqc_session_decrypt(const char* token) {
  pthread_mutex_lock(&g_ppl_pqc_mtx);
  g_ppl_pqc.out_buf[0] = '\0';
  if (!token || strncmp(token, "q1.", 3) != 0) {
    pthread_mutex_unlock(&g_ppl_pqc_mtx);
    return g_ppl_pqc.out_buf;
  }
  const char* p1 = token + 3;
  const char* d1 = strchr(p1, '.');
  if (!d1 || d1 == p1 || (size_t)(d1 - p1) >= 40) {
    g_ppl_pqc.packets_rejected++;
    pthread_mutex_unlock(&g_ppl_pqc_mtx);
    return g_ppl_pqc.out_buf;
  }
  char sid[40];
  memcpy(sid, p1, (size_t)(d1 - p1));
  sid[d1 - p1] = '\0';

  const char* p2 = d1 + 1;
  const char* d2 = strchr(p2, '.');
  if (!d2 || d2 == p2 || (size_t)(d2 - p2) > 24) {
    g_ppl_pqc.packets_rejected++;
    pthread_mutex_unlock(&g_ppl_pqc_mtx);
    return g_ppl_pqc.out_buf;
  }
  uint8_t nonce[16];
  int nlen = ppl_pqc_b64u_decode(p2, (size_t)(d2 - p2), nonce, sizeof(nonce));
  if (nlen != 12) {
    g_ppl_pqc.packets_rejected++;
    pthread_mutex_unlock(&g_ppl_pqc_mtx);
    return g_ppl_pqc.out_buf;
  }

  PplPqcSession* s = ppl_pqc_find_session_locked(sid);
  if (!s) {
    g_ppl_pqc.packets_rejected++;
    pthread_mutex_unlock(&g_ppl_pqc_mtx);
    return g_ppl_pqc.out_buf;
  }

  const char* p3 = d2 + 1;
  size_t b64_len = strlen(p3);
  if (b64_len < 20 || b64_len > 120000) {
    g_ppl_pqc.packets_rejected++;
    pthread_mutex_unlock(&g_ppl_pqc_mtx);
    return g_ppl_pqc.out_buf;
  }
  size_t max_ct = (b64_len * 3) / 4 + 4;
  uint8_t* ct = (uint8_t*)malloc(max_ct);
  if (!ct) {
    pthread_mutex_unlock(&g_ppl_pqc_mtx);
    return g_ppl_pqc.out_buf;
  }
  int ct_len = ppl_pqc_b64u_decode(p3, b64_len, ct, max_ct);
  if (ct_len < 16 || (size_t)(ct_len - 16) >= sizeof(g_ppl_pqc.out_buf)) {
    free(ct);
    g_ppl_pqc.packets_rejected++;
    pthread_mutex_unlock(&g_ppl_pqc_mtx);
    return g_ppl_pqc.out_buf;
  }
  bool ok = ppl_aead_open(s->key, nonce, (const uint8_t*)s->sid, strlen(s->sid), ct, (size_t)ct_len, (uint8_t*)g_ppl_pqc.out_buf);
  free(ct);
  if (!ok) {
    g_ppl_pqc.out_buf[0] = '\0';
    g_ppl_pqc.packets_rejected++;
  } else {
    g_ppl_pqc.out_buf[ct_len - 16] = '\0';
    g_ppl_pqc.packets_opened++;
  }
  pthread_mutex_unlock(&g_ppl_pqc_mtx);
  return g_ppl_pqc.out_buf;
}

static const char* ppl_pqc_stats_json(void) {
  pthread_mutex_lock(&g_ppl_pqc_mtx);
  ppl_pqc_ensure_init_locked();
  int active = 0;
  time_t now = time(NULL);
  for (int i = 0; i < PPL_PQC_MAX_SESSIONS; i++) {
    if (g_ppl_pqc.sessions[i].used && (now - g_ppl_pqc.sessions[i].last_used) <= PPL_PQC_SESSION_TTL_SEC) active++;
  }
  snprintf(
    g_ppl_pqc.out_buf,
    sizeof(g_ppl_pqc.out_buf),
    "{\"ok\":true,\"algo\":\"ML-KEM-768+ChaCha20-Poly1305\",\"standard\":\"FIPS-203/RFC-8439\",\"nistLevel\":3,\"kid\":\"%s\",\"activeSessions\":%d,\"handshakesOk\":%llu,\"handshakesFail\":%llu,\"packetsSealed\":%llu,\"packetsOpened\":%llu,\"packetsRejected\":%llu,\"lastDecapsUs\":%.1f}",
    g_ppl_pqc.kid, active,
    (unsigned long long)g_ppl_pqc.handshakes_ok,
    (unsigned long long)g_ppl_pqc.handshakes_fail,
    (unsigned long long)g_ppl_pqc.packets_sealed,
    (unsigned long long)g_ppl_pqc.packets_opened,
    (unsigned long long)g_ppl_pqc.packets_rejected,
    g_ppl_pqc.last_decaps_us
  );
  pthread_mutex_unlock(&g_ppl_pqc_mtx);
  return g_ppl_pqc.out_buf;
}

/* Autoteste completo: ML-KEM-768 KeyGen/Encaps/Decaps + Rejeição Implícita + Vetor Oficial RFC 8439 */
static const char* ppl_pqc_self_test(void) {
  pthread_mutex_lock(&g_ppl_pqc_mtx);
  ppl_mlkem_init_tables();
  struct timespec t0, t1, t2, t3;
  uint8_t ek[PPL_MLKEM_EK_BYTES], dk[PPL_MLKEM_DK_BYTES], ct[PPL_MLKEM_CT_BYTES];
  uint8_t ss1[32], ss2[32], ss_bad[32];

  clock_gettime(CLOCK_MONOTONIC, &t0);
  ppl_mlkem_keygen(ek, dk);
  clock_gettime(CLOCK_MONOTONIC, &t1);
  ppl_mlkem_encaps(ct, ss1, ek);
  clock_gettime(CLOCK_MONOTONIC, &t2);
  ppl_mlkem_decaps(ss2, dk, ct);
  clock_gettime(CLOCK_MONOTONIC, &t3);

  bool kem_ok = (memcmp(ss1, ss2, 32) == 0);
  ct[0] ^= 0x5A;
  ppl_mlkem_decaps(ss_bad, dk, ct);
  bool reject_ok = (memcmp(ss1, ss_bad, 32) != 0);

  /* Vetor oficial RFC 8439 Seção 2.8.2 (Sunscreen) */
  static const uint8_t rfc_key[32] = {
    0x80,0x81,0x82,0x83,0x84,0x85,0x86,0x87,0x88,0x89,0x8a,0x8b,0x8c,0x8d,0x8e,0x8f,
    0x90,0x91,0x92,0x93,0x94,0x95,0x96,0x97,0x98,0x99,0x9a,0x9b,0x9c,0x9d,0x9e,0x9f
  };
  static const uint8_t rfc_nonce[12] = { 0x07,0x00,0x00,0x00,0x40,0x41,0x42,0x43,0x44,0x45,0x46,0x47 };
  static const uint8_t rfc_aad[12]   = { 0x50,0x51,0x52,0x53,0xc0,0xc1,0xc2,0xc3,0xc4,0xc5,0xc6,0xc7 };
  static const char rfc_pt[] = "Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.";
  static const uint8_t rfc_tag[16] = {
    0x1a,0xe1,0x0b,0x59,0x4f,0x09,0xe2,0x6a,0x7e,0x90,0x2e,0xcb,0xd0,0x60,0x06,0x91
  };
  uint8_t sealed[140], opened[140];
  size_t pt_len = strlen(rfc_pt);
  ppl_aead_seal(rfc_key, rfc_nonce, rfc_aad, 12, (const uint8_t*)rfc_pt, pt_len, sealed);
  bool tag_ok = (memcmp(sealed + pt_len, rfc_tag, 16) == 0);
  bool open_ok = ppl_aead_open(rfc_key, rfc_nonce, rfc_aad, 12, sealed, pt_len + 16, opened) &&
                 (memcmp(opened, rfc_pt, pt_len) == 0);
  sealed[pt_len] ^= 1;
  bool tamper_ok = !ppl_aead_open(rfc_key, rfc_nonce, rfc_aad, 12, sealed, pt_len + 16, opened);

  double kg_us = (double)(t1.tv_sec - t0.tv_sec) * 1e6 + (double)(t1.tv_nsec - t0.tv_nsec) * 1e-3;
  double en_us = (double)(t2.tv_sec - t1.tv_sec) * 1e6 + (double)(t2.tv_nsec - t1.tv_nsec) * 1e-3;
  double de_us = (double)(t3.tv_sec - t2.tv_sec) * 1e6 + (double)(t3.tv_nsec - t2.tv_nsec) * 1e-3;

  snprintf(
    g_ppl_pqc.out_buf,
    sizeof(g_ppl_pqc.out_buf),
    "{\"ok\":%s,\"mlkem768Match\":%s,\"implicitReject\":%s,\"rfc8439TagExact\":%s,\"aeadRoundtrip\":%s,\"tamperRejected\":%s,\"keygenUs\":%.1f,\"encapsUs\":%.1f,\"decapsUs\":%.1f}",
    (kem_ok && reject_ok && tag_ok && open_ok && tamper_ok) ? "true" : "false",
    kem_ok ? "true" : "false",
    reject_ok ? "true" : "false",
    tag_ok ? "true" : "false",
    open_ok ? "true" : "false",
    tamper_ok ? "true" : "false",
    kg_us, en_us, de_us
  );
  pthread_mutex_unlock(&g_ppl_pqc_mtx);
  return g_ppl_pqc.out_buf;
}

#endif /* PPL_PQC_ENGINE_H */
