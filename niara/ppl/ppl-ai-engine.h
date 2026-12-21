/*
 * Papaléguas Generative AI Engine (PPL-AI v1)
 * Motor Transformer nativo em C11 (zero dependências externas) para módulos .ppl.
 * Suporta arquitetura Llama / Qwen2 / SmolLM2:
 *   - RMSNorm, RoPE, Grouped-Query Attention (GQA), SwiGLU, KV-Cache
 *   - Pesos F32 (quant=0) e Q8_0 (quant=1, blocos de 32) mapeados via mmap()
 *   - Multiplicação de matrizes multi-thread (pthread) + vetorização (-O3 -march=native)
 *   - Tokenizador BPE/vocab embutido no arquivo .pplmodel
 *   - Amostragem por Temperatura + Top-P (Nucleus Sampling)
 */
#ifndef PPL_AI_ENGINE_H
#define PPL_AI_ENGINE_H

#include <stdint.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <stdatomic.h>
#include <time.h>
#ifdef _WIN32
#include "ppl-win32-compat.h"
#else
#include <fcntl.h>
#include <unistd.h>
#include <sys/stat.h>
#include <sys/mman.h>
#include <pthread.h>
#include <sched.h>
#endif
#ifdef __linux__
#include <dirent.h>
#endif
#ifdef __AVX2__
#include <immintrin.h>
#endif
#if defined(__ARM_NEON) || defined(__aarch64__)
#include <arm_neon.h>
#endif

#define PPL_AI_MAGIC 0x4D4C5050U /* "PPLM" em little-endian */
#define PPL_AI_VERSION 1U
#define PPL_AI_QUANT_F32 0U
#define PPL_AI_QUANT_Q8_0 1U
#define PPL_AI_QUANT_Q4_0 2U
#define PPL_AI_QUANT_MIXED 3U            /* Q8_4: emb/wcls/atenção/camadas 0 e N-1 em Q8_0; FFNs intermediárias em Q4_0 */
#define PPL_AI_QUANT_Q8_ACTIVE_BATCH 93U /* Batched 2..8 tokens Q8_0 no Subespaço Ativo PPL-QuantumLM */
#define PPL_AI_QUANT_Q8_BATCH 94U        /* Batched 2..8 tokens Q8_0 AVX2 int8xint8 (8x menos banda DDR!) */
#define PPL_AI_QUANT_Q8_ACTIVE 95U       /* Subespaço Ativo Exato PPL-QuantumLM para Q8_0 (pula tokens CJK/não-latinos!) */
#define PPL_AI_QUANT_Q4_BATCH 96U        /* Batched 2..4 tokens Q4_0 AVX2 (4x menos banda DDR3L!) */
#define PPL_AI_QUANT_Q4_ACTIVE_BATCH 97U /* Batched 2..4 tokens no Subespaço Ativo PPL-QuantumLM */
#define PPL_AI_QUANT_Q4_ACTIVE 98U       /* Subespaço Ativo Exato PPL-QuantumLM (100% exato PT-BR/EN, pula 51.904 tokens CJK/não-latinos!) */
#define PPL_AI_Q8_BLOCK 32
#define PPL_AI_Q4_BLOCK 32
#define PPL_AI_MAX_BATCH 8
#define PPL_AI_RECENT_CAP 96
#define PPL_NGRAM_TABLE_SIZE 4096
#define PPL_AI_SNAP_SLOTS 2
#define PPL_AI_SNAP_MAX_TOK 192
#define PPL_AI_FLAG_QKV_BIAS 1U
#define PPL_AI_FLAG_ROPE_NEOX 2U
#define PPL_AI_FLAG_NO_BOS 4U
#define PPL_AI_MAX_THREADS 8

typedef struct __attribute__((packed)) {
  uint32_t magic;
  uint32_t version;
  uint32_t quant_type;
  uint32_t dim;
  uint32_t hidden_dim;
  uint32_t n_layers;
  uint32_t n_heads;
  uint32_t n_kv_heads;
  uint32_t vocab_size;
  uint32_t seq_len;
  uint32_t bos_id;
  uint32_t eos_id;
  float rope_theta;
  float rms_eps;
  uint32_t shared_classifier;
  uint32_t flags;
  uint64_t vocab_offset;
  uint64_t weights_offset;
  char name[32];
  uint8_t reserved[16];
} PplAiHeader;

typedef struct {
  float scale;
  int8_t qs[PPL_AI_Q8_BLOCK];
} PplQ8Block;

typedef struct __attribute__((packed)) {
  float scale;
  uint8_t qs[PPL_AI_Q4_BLOCK / 2]; /* 16 bytes = 32 valores de 4 bits (nibble - 8) */
} PplQ4Block;

typedef struct {
  const float* rms_att;
  const void* wq;
  const void* wk;
  const void* wv;
  const void* wo;
  const float* bq;
  const float* bk;
  const float* bv;
  const float* rms_ffn;
  const void* w1;
  const void* w2;
  const void* w3;
} PplAiLayerWeights;

typedef struct {
  int32_t prev2;
  int32_t prev1;
  int32_t pred;
  uint16_t hits;
  uint16_t used;
} PplNgramSlot;

typedef struct {
  float* x;
  float* xb;
  float* xb2;
  float* hb;
  float* hb2;
  float* q;
  float* k;
  float* v;
  float* att;
  float* logits;
  uint16_t* key_cache;   /* KV-Cache em FP16 (F16C AVX2): 50% menos RAM e 2x menos banda na atenção! */
  uint16_t* value_cache;
  /* Buffers de inferência em lote (B=2..4: Prefill 3x mais rápido + PPL-SpecDec!) */
  float* bx;
  float* bxb;
  float* bxb2;
  float* bhb;
  float* bhb2;
  float* bq;
  float* bk;
  float* bv;
  float* blogits;
} PplAiRunState;

typedef struct {
  bool loaded;
  int fd;
  size_t file_size;
  uint8_t* mmap_ptr;
  PplAiHeader hdr;

  /* Vocabulário + tabela hash O(1) */
  char** vocab;
  uint16_t* vocab_lens;
  float* vocab_scores;
  uint32_t max_token_len;
  uint32_t bpe_max_id;
  bool has_vocab_scores;
  int32_t* vocab_hash;
  uint32_t vocab_hash_cap;

  /* Pesos */
  const void* token_emb;
  PplAiLayerWeights* layers;
  const float* rms_final;
  const void* wcls;

  /* Estado de execução */
  PplAiRunState state;
  int n_threads;
  int phys_cores;
  int logical_cores;
  int inter_token_sleep_us;
  char profile_name[24];
  uint64_t rng_state;
  double last_tps;
  uint64_t total_tokens_gen;

  /* PPL-QuantumLM: Colapso Exato de Subespaço Ativo para wcls (100% fiel PT-BR/EN, -34,2% banda RAM!) */
  bool quantum_prune;
  bool prompt_has_non_latin;
  bool last_wcls_sparse;
  uint32_t* active_vocab_ids;
  uint32_t active_vocab_count;
  uint8_t* active_vocab_mask;
  uint64_t qprune_hits;
  uint64_t qprune_fallbacks;
  bool integrity_verified;

  /* PPL-SpecDec: Decodificação Especulativa Neural (0.5B Draft + 3B Batch) & N-Gram */
  bool spec_enabled;
  int spec_queue[PPL_AI_MAX_BATCH];
  int spec_qpos;
  int spec_qlen;
  uint64_t spec_accepted;
  uint64_t spec_drafted;
  uint64_t batch_prefill_tokens;
  PplNgramSlot* ngram_tab;
  char spec_utf8_carry[8];
  int spec_utf8_carry_len;
  int draft_base_pos;
  int draft_last_ids[PPL_AI_MAX_BATCH];
  char spec_json_buf[2048];

  /* Buffer de saída */
  char* out_buf;
  size_t out_cap;
  char info_buf[768];

  /* Parâmetros dinâmicos de amostragem e anti-repetição (ajustáveis em tempo real) */
  float cfg_repeat_penalty;
  float cfg_freq_penalty;
  float cfg_presence_penalty;
  float cfg_min_p;
  int cfg_top_k;

  /* Estado de streaming token-a-token */
  bool stream_active;
  int stream_pos;
  int stream_total_steps;
  int stream_token;
  int stream_generated;
  float stream_temp;
  float stream_top_p;
  struct timespec stream_t0;
  char stream_tok_buf[256];
  int recent_tokens[PPL_AI_RECENT_CAP];
  int recent_count;

  /* KV-Cache Prefix Reuse + System-Prompt Snapshots FP16 (pula prefill em <0.5ms!) */
  int* cached_tokens;
  int cached_len;
  int snap_tokens[PPL_AI_SNAP_SLOTS][PPL_AI_SNAP_MAX_TOK];
  int snap_len[PPL_AI_SNAP_SLOTS];
  uint64_t snap_used_seq[PPL_AI_SNAP_SLOTS];
  uint16_t* snap_k[PPL_AI_SNAP_SLOTS];
  uint16_t* snap_v[PPL_AI_SNAP_SLOTS];
  uint64_t snap_clock;
  uint64_t kv_snap_hits;
  uint64_t kv_prefix_reused_tokens;

  /* Tabelas pré-computadas de RoPE (elimina 25.000+ powf/cosf/sinf por token!) */
  float* rope_inv_freq;
  float* rope_cos;
  float* rope_sin;
  int rope_half;
} PplAiCtx;

static PplAiCtx g_ppl_ai = {0};
static pthread_mutex_t g_ppl_ai_mtx = PTHREAD_MUTEX_INITIALIZER;

static inline uint32_t ppl_ai_rand_u32(uint64_t* state) {
  *state ^= *state >> 12;
  *state ^= *state << 25;
  *state ^= *state >> 27;
  return (uint32_t)((*state * 0x2545F4914F6CDD1DULL) >> 32);
}

static inline float ppl_ai_rand_f32(uint64_t* state) {
  return (ppl_ai_rand_u32(state) >> 8) / 16777216.0f;
}

static inline bool ppl_ai_is_quantized(uint32_t qt) {
  return qt == PPL_AI_QUANT_Q8_0 || qt == PPL_AI_QUANT_Q4_0 || qt == PPL_AI_QUANT_MIXED;
}

static inline uint32_t ppl_ai_base_qt(uint32_t qt) {
  return (qt == PPL_AI_QUANT_MIXED) ? PPL_AI_QUANT_Q8_0 : qt;
}

static inline uint32_t ppl_ai_ffn_qt(uint32_t qt, uint32_t layer, uint32_t n_layers) {
  if (qt == PPL_AI_QUANT_MIXED) {
    return (n_layers >= 4 && layer > 0 && layer + 1 < n_layers) ? PPL_AI_QUANT_Q4_0 : PPL_AI_QUANT_Q8_0;
  }
  return qt;
}

static inline uint16_t ppl_f32_to_f16_scalar(float f) {
  uint32_t x;
  memcpy(&x, &f, 4);
  uint32_t sign = (x >> 16) & 0x8000U;
  int32_t exp = (int32_t)((x >> 23) & 0xFFU) - 127 + 15;
  uint32_t mant = x & 0x007FFFFFU;
  if (exp <= 0) return (uint16_t)sign;
  if (exp >= 31) return (uint16_t)(sign | 0x7C00U);
  return (uint16_t)(sign | ((uint32_t)exp << 10) | ((mant + 0x1000U) >> 13));
}

static inline float ppl_f16_to_f32_scalar(uint16_t h) {
  uint32_t sign = ((uint32_t)h & 0x8000U) << 16;
  uint32_t exp = ((uint32_t)h >> 10) & 0x1FU;
  uint32_t mant = (uint32_t)h & 0x03FFU;
  uint32_t x;
  if (exp == 0) {
    if (mant == 0) {
      x = sign;
    } else {
      exp = 1;
      while ((mant & 0x0400U) == 0) { mant <<= 1; exp--; }
      mant &= 0x03FFU;
      x = sign | ((exp + 127 - 15) << 23) | (mant << 13);
    }
  } else if (exp == 31) {
    x = sign | 0x7F800000U | (mant << 13);
  } else {
    x = sign | ((exp + 127 - 15) << 23) | (mant << 13);
  }
  float f;
  memcpy(&f, &x, 4);
  return f;
}

static inline void ppl_kv_store_f16(uint16_t* dst, const float* src, int n) {
  int i = 0;
#if defined(__AVX2__) && defined(__F16C__)
  for (; i + 7 < n; i += 8) {
    __m256 v = _mm256_loadu_ps(src + i);
    __m128i h8 = _mm256_cvtps_ph(v, _MM_FROUND_TO_NEAREST_INT);
    _mm_storeu_si128((__m128i*)(dst + i), h8);
  }
#endif
  for (; i < n; i++) dst[i] = ppl_f32_to_f16_scalar(src[i]);
}

static inline size_t ppl_ai_weight_bytes(size_t n_elems, uint32_t quant_type) {
  if (quant_type == PPL_AI_QUANT_Q4_0) {
    return (n_elems / PPL_AI_Q4_BLOCK) * sizeof(PplQ4Block);
  }
  if (quant_type == PPL_AI_QUANT_Q8_0 || quant_type == PPL_AI_QUANT_MIXED) {
    return (n_elems / PPL_AI_Q8_BLOCK) * sizeof(PplQ8Block);
  }
  return n_elems * sizeof(float);
}

static void ppl_ai_rmsnorm(float* o, const float* x, const float* w, int size, float eps) {
  float ss = 0.0f;
  int j = 0;
#ifdef __AVX2__
  __m256 vs0 = _mm256_setzero_ps();
  __m256 vs1 = _mm256_setzero_ps();
  for (; j + 15 < size; j += 16) {
    __m256 x0 = _mm256_loadu_ps(x + j);
    __m256 x1 = _mm256_loadu_ps(x + j + 8);
    vs0 = _mm256_fmadd_ps(x0, x0, vs0);
    vs1 = _mm256_fmadd_ps(x1, x1, vs1);
  }
  vs0 = _mm256_add_ps(vs0, vs1);
  for (; j + 7 < size; j += 8) {
    __m256 x0 = _mm256_loadu_ps(x + j);
    vs0 = _mm256_fmadd_ps(x0, x0, vs0);
  }
  __m128 s4 = _mm_add_ps(_mm256_castps256_ps128(vs0), _mm256_extractf128_ps(vs0, 1));
  s4 = _mm_hadd_ps(s4, s4);
  s4 = _mm_hadd_ps(s4, s4);
  ss = _mm_cvtss_f32(s4);
#endif
  for (; j < size; j++) ss += x[j] * x[j];
  ss /= (float)size;
  ss += eps;
  ss = 1.0f / sqrtf(ss);
  j = 0;
#ifdef __AVX2__
  __m256 vss = _mm256_set1_ps(ss);
  for (; j + 15 < size; j += 16) {
    __m256 r0 = _mm256_mul_ps(_mm256_loadu_ps(w + j), _mm256_mul_ps(vss, _mm256_loadu_ps(x + j)));
    __m256 r1 = _mm256_mul_ps(_mm256_loadu_ps(w + j + 8), _mm256_mul_ps(vss, _mm256_loadu_ps(x + j + 8)));
    _mm256_storeu_ps(o + j, r0);
    _mm256_storeu_ps(o + j + 8, r1);
  }
  for (; j + 7 < size; j += 8) {
    _mm256_storeu_ps(o + j, _mm256_mul_ps(_mm256_loadu_ps(w + j), _mm256_mul_ps(vss, _mm256_loadu_ps(x + j))));
  }
#endif
  for (; j < size; j++) o[j] = w[j] * (ss * x[j]);
}

static void ppl_ai_softmax(float* x, int size) {
  float max_val = x[0];
  for (int i = 1; i < size; i++) {
    if (x[i] > max_val) max_val = x[i];
  }
  float sum = 0.0f;
  for (int i = 0; i < size; i++) {
    x[i] = expf(x[i] - max_val);
    sum += x[i];
  }
  if (sum <= 0.0f) return;
  float inv = 1.0f / sum;
  for (int i = 0; i < size; i++) x[i] *= inv;
}

/* Vetor de ativação x quantizado em Q8_0 uma única vez por matmul */
typedef struct {
  float scale;
  int32_t sum8; /* 8 * sum(qs[0..31]) pré-calculado para subtração do offset Q4_0 */
  int8_t qs[32];
} PplXQuantBlock;

static inline void ppl_ai_quantize_x(const float* x, int n, PplXQuantBlock* out) {
  int nb = n / 32;
#ifdef __AVX2__
  const __m256 sign_mask = _mm256_set1_ps(-0.0f);
  const __m128i vmin16 = _mm_set1_epi16(-127);
  const __m128i vmax16 = _mm_set1_epi16(127);
  for (int b = 0; b < nb; b++) {
    const float* xb = x + b * 32;
    __m256 v0 = _mm256_loadu_ps(xb);
    __m256 v1 = _mm256_loadu_ps(xb + 8);
    __m256 v2 = _mm256_loadu_ps(xb + 16);
    __m256 v3 = _mm256_loadu_ps(xb + 24);
    __m256 m01 = _mm256_max_ps(_mm256_andnot_ps(sign_mask, v0), _mm256_andnot_ps(sign_mask, v1));
    __m256 m23 = _mm256_max_ps(_mm256_andnot_ps(sign_mask, v2), _mm256_andnot_ps(sign_mask, v3));
    __m256 m = _mm256_max_ps(m01, m23);
    __m128 m4 = _mm_max_ps(_mm256_castps256_ps128(m), _mm256_extractf128_ps(m, 1));
    m4 = _mm_max_ps(m4, _mm_movehl_ps(m4, m4));
    m4 = _mm_max_ss(m4, _mm_shuffle_ps(m4, m4, 1));
    float amax = _mm_cvtss_f32(m4);
    float sc = (amax > 1e-12f) ? (amax / 127.0f) : 1.0f;
    float inv = (amax > 1e-12f) ? (127.0f / amax) : 0.0f;
    __m256 vinv = _mm256_set1_ps(inv);

    __m256i i0 = _mm256_cvtps_epi32(_mm256_mul_ps(v0, vinv));
    __m256i i1 = _mm256_cvtps_epi32(_mm256_mul_ps(v1, vinv));
    __m256i i2 = _mm256_cvtps_epi32(_mm256_mul_ps(v2, vinv));
    __m256i i3 = _mm256_cvtps_epi32(_mm256_mul_ps(v3, vinv));

    __m128i p0 = _mm_min_epi16(_mm_max_epi16(_mm_packs_epi32(_mm256_castsi256_si128(i0), _mm256_extracti128_si256(i0, 1)), vmin16), vmax16);
    __m128i p1 = _mm_min_epi16(_mm_max_epi16(_mm_packs_epi32(_mm256_castsi256_si128(i1), _mm256_extracti128_si256(i1, 1)), vmin16), vmax16);
    __m128i p2 = _mm_min_epi16(_mm_max_epi16(_mm_packs_epi32(_mm256_castsi256_si128(i2), _mm256_extracti128_si256(i2, 1)), vmin16), vmax16);
    __m128i p3 = _mm_min_epi16(_mm_max_epi16(_mm_packs_epi32(_mm256_castsi256_si128(i3), _mm256_extracti128_si256(i3, 1)), vmin16), vmax16);

    _mm_storeu_si128((__m128i*)(out[b].qs), _mm_packs_epi16(p0, p1));
    _mm_storeu_si128((__m128i*)(out[b].qs + 16), _mm_packs_epi16(p2, p3));

    __m128i s16 = _mm_add_epi16(_mm_add_epi16(p0, p1), _mm_add_epi16(p2, p3));
    __m128i s32 = _mm_madd_epi16(s16, _mm_set1_epi16(1));
    s32 = _mm_add_epi32(s32, _mm_srli_si128(s32, 8));
    s32 = _mm_add_epi32(s32, _mm_srli_si128(s32, 4));
    out[b].scale = sc;
    out[b].sum8 = _mm_cvtsi128_si32(s32) * 8;
  }
#else
  for (int b = 0; b < nb; b++) {
    const float* xb = x + b * 32;
    float amax = 0.0f;
    for (int k = 0; k < 32; k++) {
      float v = fabsf(xb[k]);
      if (v > amax) amax = v;
    }
    float sc = (amax > 1e-12f) ? (amax / 127.0f) : 1.0f;
    float inv = (amax > 1e-12f) ? (127.0f / amax) : 0.0f;
    int32_t s = 0;
    for (int k = 0; k < 32; k++) {
      int q = (int)lrintf(xb[k] * inv);
      if (q > 127) q = 127;
      else if (q < -127) q = -127;
      out[b].qs[k] = (int8_t)q;
      s += q;
    }
    out[b].scale = sc;
    out[b].sum8 = s * 8;
  }
#endif
}

/* SwiGLU FFN vetorizado em AVX2 (8 ativações SiLU por ciclo — elimina 250.880 expf escalares/token!) */
static inline void ppl_ai_swiglu_fast(float* hb, const float* hb2, int hdim) {
  int i = 0;
#ifdef __AVX2__
  const __m256 v_min = _mm256_set1_ps(-80.0f);
  const __m256 v_max = _mm256_set1_ps(80.0f);
  const __m256 v_log2e = _mm256_set1_ps(1.4426950408889634f);
  const __m256 v_one = _mm256_set1_ps(1.0f);
  const __m256 c4 = _mm256_set1_ps(0.0096181291f);
  const __m256 c3 = _mm256_set1_ps(0.0555041086f);
  const __m256 c2 = _mm256_set1_ps(0.2402265069f);
  const __m256 c1 = _mm256_set1_ps(0.6931471805f);
  const __m256i i_127 = _mm256_set1_epi32(127);
  for (; i + 7 < hdim; i += 8) {
    __m256 x = _mm256_loadu_ps(hb + i);
    __m256 g = _mm256_loadu_ps(hb2 + i);
    __m256 negx = _mm256_sub_ps(_mm256_setzero_ps(), x);
    negx = _mm256_min_ps(v_max, _mm256_max_ps(v_min, negx));
    __m256 t = _mm256_mul_ps(negx, v_log2e);
    __m256 kf = _mm256_floor_ps(t);
    __m256 f = _mm256_sub_ps(t, kf);
    __m256i ki = _mm256_cvtps_epi32(kf);
    __m256 pow2k = _mm256_castsi256_ps(_mm256_slli_epi32(_mm256_add_epi32(ki, i_127), 23));
    __m256 p = _mm256_fmadd_ps(c4, f, c3);
    p = _mm256_fmadd_ps(p, f, c2);
    p = _mm256_fmadd_ps(p, f, c1);
    p = _mm256_fmadd_ps(p, f, v_one);
    __m256 ex = _mm256_mul_ps(pow2k, p);
    __m256 silu = _mm256_div_ps(x, _mm256_add_ps(v_one, ex));
    _mm256_storeu_ps(hb + i, _mm256_mul_ps(silu, g));
  }
#endif
  for (; i < hdim; i++) {
    float val = hb[i];
    val *= (1.0f / (1.0f + expf(-val)));
    hb[i] = val * hb2[i];
  }
}

/* Matmul multi-thread (F32, Q8_0, Q4_0 AVX2 INT8, Q4_ACTIVE e Batched 2..4 tokens!) */
typedef struct {
  float* xout;
  const float* x;
  const PplXQuantBlock* xq;
  const void* w;
  const uint32_t* active_ids;
  int n;
  int d;
  int start_row;
  int end_row;
  int batch_size;
  int out_stride;
  uint32_t quant_type;
} PplMatmulJob;

#ifdef __AVX2__
static inline float ppl_hsum256_ps(__m256 v) {
  __m128 lo = _mm256_castps256_ps128(v);
  __m128 hi = _mm256_extractf128_ps(v, 1);
  __m128 s4 = _mm_add_ps(lo, hi);
  __m128 shuf = _mm_movehdup_ps(s4);
  __m128 sums = _mm_add_ps(s4, shuf);
  shuf = _mm_movehl_ps(shuf, sums);
  sums = _mm_add_ss(sums, shuf);
  return _mm_cvtss_f32(sums);
}
#endif

#if defined(__ARM_NEON) || defined(__aarch64__)
/* Produto escalar int8xint8 de 32 elementos em ARM64 NEON (compatível com todos ARMv8-A API 24+) */
static inline int32_t ppl_neon_dot_i8x32(const int8_t* a, const int8_t* b) {
  int8x16_t a0 = vld1q_s8(a);
  int8x16_t b0 = vld1q_s8(b);
  int8x16_t a1 = vld1q_s8(a + 16);
  int8x16_t b1 = vld1q_s8(b + 16);
  int16x8_t p0 = vmull_s8(vget_low_s8(a0), vget_low_s8(b0));
  p0 = vmlal_s8(p0, vget_high_s8(a0), vget_high_s8(b0));
  int16x8_t p1 = vmull_s8(vget_low_s8(a1), vget_low_s8(b1));
  p1 = vmlal_s8(p1, vget_high_s8(a1), vget_high_s8(b1));
  int32x4_t s32 = vaddq_s32(vpaddlq_s16(p0), vpaddlq_s16(p1));
#if defined(__aarch64__)
  return vaddvq_s32(s32);
#else
  int32x2_t s2 = vadd_s32(vget_low_s32(s32), vget_high_s32(s32));
  return vget_lane_s32(vpadd_s32(s2, s2), 0);
#endif
}

/* Produto escalar Q4_0 (32 nibbles signed -8..+7) x int8x32 em ARM64 NEON (acelera 6-8x FFNs do Q8_4/Q4_0 no Android!) */
static inline int32_t ppl_neon_dot_q4x32(const uint8_t* qs4, const int8_t* x8) {
  uint8x16_t packed = vld1q_u8(qs4);
  int8x16_t mask0f = vdupq_n_s8(0x0F);
  int8x16_t eight  = vdupq_n_s8(8);
  int8x16_t lo = vsubq_s8(vandq_s8(vreinterpretq_s8_u8(packed), mask0f), eight);
  int8x16_t hi = vsubq_s8(vreinterpretq_s8_u8(vshrq_n_u8(packed, 4)), eight);
  int8x16_t x0 = vld1q_s8(x8);
  int8x16_t x1 = vld1q_s8(x8 + 16);
  int16x8_t p0 = vmull_s8(vget_low_s8(lo), vget_low_s8(x0));
  p0 = vmlal_s8(p0, vget_high_s8(lo), vget_high_s8(x0));
  int16x8_t p1 = vmull_s8(vget_low_s8(hi), vget_low_s8(x1));
  p1 = vmlal_s8(p1, vget_high_s8(hi), vget_high_s8(x1));
  int32x4_t s32 = vaddq_s32(vpaddlq_s16(p0), vpaddlq_s16(p1));
#if defined(__aarch64__)
  return vaddvq_s32(s32);
#else
  int32x2_t s2 = vadd_s32(vget_low_s32(s32), vget_high_s32(s32));
  return vget_lane_s32(vpadd_s32(s2, s2), 0);
#endif
}
#endif

static void* ppl_ai_matmul_worker(void* arg) {
  PplMatmulJob* job = (PplMatmulJob*)arg;
  const float* x = job->x;
  int n = job->n;
  if (job->quant_type == PPL_AI_QUANT_Q8_BATCH || job->quant_type == PPL_AI_QUANT_Q8_ACTIVE_BATCH) {
    /* Micro-kernel AVX2 Batched Q8_0 (B=2..8 tokens): lê cada bloco Q8_0 da RAM 1 ÚNICA VEZ para até 8 tokens! */
    const bool is_active = (job->quant_type == PPL_AI_QUANT_Q8_ACTIVE_BATCH);
    const int blocks_per_row = n / PPL_AI_Q8_BLOCK;
    const PplQ8Block* wb = (const PplQ8Block*)job->w;
    const uint32_t* aids = job->active_ids;
    const int B = job->batch_size;
    const int stride = job->out_stride;
#ifdef __AVX2__
    if (job->xq) {
      const __m256i ones16 = _mm256_set1_epi16(1);
      const PplXQuantBlock* xq0 = job->xq + 0 * 512;
      const PplXQuantBlock* xq1 = job->xq + 1 * 512;
      const PplXQuantBlock* xq2 = job->xq + 2 * 512;
      const PplXQuantBlock* xq3 = job->xq + 3 * 512;
      int idx = job->start_row;
      if (B == 8) {
        const PplXQuantBlock* xq4 = job->xq + 4 * 512;
        const PplXQuantBlock* xq5 = job->xq + 5 * 512;
        const PplXQuantBlock* xq6 = job->xq + 6 * 512;
        const PplXQuantBlock* xq7 = job->xq + 7 * 512;
        for (; idx < job->end_row; idx++) {
          uint32_t id0 = is_active ? aids[idx] : (uint32_t)idx;
          const PplQ8Block* r0 = wb + (size_t)id0 * (size_t)blocks_per_row;
          __m256 a0 = _mm256_setzero_ps(), a1 = _mm256_setzero_ps(), a2 = _mm256_setzero_ps(), a3 = _mm256_setzero_ps();
          __m256 a4 = _mm256_setzero_ps(), a5 = _mm256_setzero_ps(), a6 = _mm256_setzero_ps(), a7 = _mm256_setzero_ps();
          for (int b = 0; b < blocks_per_row; b++) {
            if (b + 4 < blocks_per_row) __builtin_prefetch(&r0[b + 4], 0, 1);
            __m256i w0 = _mm256_loadu_si256((const __m256i*)r0[b].qs);
            __m256i aw = _mm256_sign_epi8(w0, w0);
            float wsc = r0[b].scale;
            a0 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(aw, _mm256_sign_epi8(_mm256_loadu_si256((const __m256i*)xq0[b].qs), w0)), ones16)), _mm256_set1_ps(wsc * xq0[b].scale), a0);
            a1 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(aw, _mm256_sign_epi8(_mm256_loadu_si256((const __m256i*)xq1[b].qs), w0)), ones16)), _mm256_set1_ps(wsc * xq1[b].scale), a1);
            a2 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(aw, _mm256_sign_epi8(_mm256_loadu_si256((const __m256i*)xq2[b].qs), w0)), ones16)), _mm256_set1_ps(wsc * xq2[b].scale), a2);
            a3 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(aw, _mm256_sign_epi8(_mm256_loadu_si256((const __m256i*)xq3[b].qs), w0)), ones16)), _mm256_set1_ps(wsc * xq3[b].scale), a3);
            a4 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(aw, _mm256_sign_epi8(_mm256_loadu_si256((const __m256i*)xq4[b].qs), w0)), ones16)), _mm256_set1_ps(wsc * xq4[b].scale), a4);
            a5 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(aw, _mm256_sign_epi8(_mm256_loadu_si256((const __m256i*)xq5[b].qs), w0)), ones16)), _mm256_set1_ps(wsc * xq5[b].scale), a5);
            a6 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(aw, _mm256_sign_epi8(_mm256_loadu_si256((const __m256i*)xq6[b].qs), w0)), ones16)), _mm256_set1_ps(wsc * xq6[b].scale), a6);
            a7 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(aw, _mm256_sign_epi8(_mm256_loadu_si256((const __m256i*)xq7[b].qs), w0)), ones16)), _mm256_set1_ps(wsc * xq7[b].scale), a7);
          }
          job->xout[0 * stride + id0] = ppl_hsum256_ps(a0);
          job->xout[1 * stride + id0] = ppl_hsum256_ps(a1);
          job->xout[2 * stride + id0] = ppl_hsum256_ps(a2);
          job->xout[3 * stride + id0] = ppl_hsum256_ps(a3);
          job->xout[4 * stride + id0] = ppl_hsum256_ps(a4);
          job->xout[5 * stride + id0] = ppl_hsum256_ps(a5);
          job->xout[6 * stride + id0] = ppl_hsum256_ps(a6);
          job->xout[7 * stride + id0] = ppl_hsum256_ps(a7);
        }
        return NULL;
      }
      if (B == 4) {
        for (; idx + 1 < job->end_row; idx += 2) {
          uint32_t id0 = is_active ? aids[idx] : (uint32_t)idx;
          uint32_t id1 = is_active ? aids[idx + 1] : (uint32_t)(idx + 1);
          const PplQ8Block* r0 = wb + (size_t)id0 * (size_t)blocks_per_row;
          const PplQ8Block* r1 = wb + (size_t)id1 * (size_t)blocks_per_row;
          __m256 a0 = _mm256_setzero_ps(), a1 = _mm256_setzero_ps(), a2 = _mm256_setzero_ps(), a3 = _mm256_setzero_ps();
          __m256 c0 = _mm256_setzero_ps(), c1 = _mm256_setzero_ps(), c2 = _mm256_setzero_ps(), c3 = _mm256_setzero_ps();
          for (int b = 0; b < blocks_per_row; b++) {
            if (b + 4 < blocks_per_row) {
              __builtin_prefetch(&r0[b + 4], 0, 1);
              __builtin_prefetch(&r1[b + 4], 0, 1);
            }
            __m256i q0 = _mm256_loadu_si256((const __m256i*)xq0[b].qs);
            __m256i q1 = _mm256_loadu_si256((const __m256i*)xq1[b].qs);
            __m256i q2 = _mm256_loadu_si256((const __m256i*)xq2[b].qs);
            __m256i q3 = _mm256_loadu_si256((const __m256i*)xq3[b].qs);
            float xs0 = xq0[b].scale, xs1 = xq1[b].scale, xs2 = xq2[b].scale, xs3 = xq3[b].scale;
            __m256i w0 = _mm256_loadu_si256((const __m256i*)r0[b].qs);
            __m256i aw0 = _mm256_sign_epi8(w0, w0);
            float ws0 = r0[b].scale;
            a0 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(aw0, _mm256_sign_epi8(q0, w0)), ones16)), _mm256_set1_ps(ws0 * xs0), a0);
            a1 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(aw0, _mm256_sign_epi8(q1, w0)), ones16)), _mm256_set1_ps(ws0 * xs1), a1);
            a2 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(aw0, _mm256_sign_epi8(q2, w0)), ones16)), _mm256_set1_ps(ws0 * xs2), a2);
            a3 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(aw0, _mm256_sign_epi8(q3, w0)), ones16)), _mm256_set1_ps(ws0 * xs3), a3);
            __m256i w1 = _mm256_loadu_si256((const __m256i*)r1[b].qs);
            __m256i aw1 = _mm256_sign_epi8(w1, w1);
            float ws1 = r1[b].scale;
            c0 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(aw1, _mm256_sign_epi8(q0, w1)), ones16)), _mm256_set1_ps(ws1 * xs0), c0);
            c1 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(aw1, _mm256_sign_epi8(q1, w1)), ones16)), _mm256_set1_ps(ws1 * xs1), c1);
            c2 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(aw1, _mm256_sign_epi8(q2, w1)), ones16)), _mm256_set1_ps(ws1 * xs2), c2);
            c3 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(aw1, _mm256_sign_epi8(q3, w1)), ones16)), _mm256_set1_ps(ws1 * xs3), c3);
          }
          job->xout[0 * stride + id0] = ppl_hsum256_ps(a0);
          job->xout[1 * stride + id0] = ppl_hsum256_ps(a1);
          job->xout[2 * stride + id0] = ppl_hsum256_ps(a2);
          job->xout[3 * stride + id0] = ppl_hsum256_ps(a3);
          job->xout[0 * stride + id1] = ppl_hsum256_ps(c0);
          job->xout[1 * stride + id1] = ppl_hsum256_ps(c1);
          job->xout[2 * stride + id1] = ppl_hsum256_ps(c2);
          job->xout[3 * stride + id1] = ppl_hsum256_ps(c3);
        }
      }
      for (; idx < job->end_row; idx++) {
        uint32_t id0 = is_active ? aids[idx] : (uint32_t)idx;
        const PplQ8Block* r0 = wb + (size_t)id0 * (size_t)blocks_per_row;
        __m256 acc[PPL_AI_MAX_BATCH];
        for (int k = 0; k < B; k++) acc[k] = _mm256_setzero_ps();
        for (int b = 0; b < blocks_per_row; b++) {
          if (b + 4 < blocks_per_row) __builtin_prefetch(&r0[b + 4], 0, 1);
          __m256i w0 = _mm256_loadu_si256((const __m256i*)r0[b].qs);
          __m256i aw = _mm256_sign_epi8(w0, w0);
          float wsc = r0[b].scale;
          for (int k = 0; k < B; k++) {
            const PplXQuantBlock* xqk = job->xq + (size_t)k * 512;
            __m256i qx = _mm256_loadu_si256((const __m256i*)xqk[b].qs);
            acc[k] = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(aw, _mm256_sign_epi8(qx, w0)), ones16)), _mm256_set1_ps(wsc * xqk[b].scale), acc[k]);
          }
        }
        for (int k = 0; k < B; k++) {
          job->xout[(size_t)k * (size_t)stride + id0] = ppl_hsum256_ps(acc[k]);
        }
      }
      return NULL;
    }
#elif defined(__ARM_NEON) || defined(__aarch64__)
    if (job->xq) {
      for (int idx = job->start_row; idx < job->end_row; idx++) {
        uint32_t id0 = is_active ? aids[idx] : (uint32_t)idx;
        const PplQ8Block* r0 = wb + (size_t)id0 * (size_t)blocks_per_row;
        float acc[PPL_AI_MAX_BATCH];
        for (int k = 0; k < B; k++) acc[k] = 0.0f;
        for (int b = 0; b < blocks_per_row; b++) {
          if (b + 4 < blocks_per_row) __builtin_prefetch(&r0[b + 4], 0, 1);
          const int8_t* wq = r0[b].qs;
          float wsc = r0[b].scale;
          for (int k = 0; k < B; k++) {
            const PplXQuantBlock* xqk = job->xq + (size_t)k * 512;
            acc[k] += (float)ppl_neon_dot_i8x32(wq, xqk[b].qs) * (wsc * xqk[b].scale);
          }
        }
        for (int k = 0; k < B; k++) {
          job->xout[(size_t)k * (size_t)stride + id0] = acc[k];
        }
      }
      return NULL;
    }
#endif
    for (int idx = job->start_row; idx < job->end_row; idx++) {
      uint32_t id0 = is_active ? aids[idx] : (uint32_t)idx;
      const PplQ8Block* row = wb + (size_t)id0 * (size_t)blocks_per_row;
      for (int k = 0; k < B; k++) {
        const float* xk = x + (size_t)k * (size_t)n;
        float acc = 0.0f;
        for (int b = 0; b < blocks_per_row; b++) {
          const int8_t* qs = row[b].qs;
          const float* xb = xk + b * PPL_AI_Q8_BLOCK;
          float bsum = 0.0f;
          for (int j = 0; j < PPL_AI_Q8_BLOCK; j++) bsum += xb[j] * (float)qs[j];
          acc += bsum * row[b].scale;
        }
        job->xout[(size_t)k * (size_t)stride + id0] = acc;
      }
    }
    return NULL;
  }
  if (job->quant_type == PPL_AI_QUANT_Q4_BATCH || job->quant_type == PPL_AI_QUANT_Q4_ACTIVE_BATCH) {
    /* Micro-kernel AVX2 Batched (B=2..4 tokens): lê cada bloco Q4_0 da RAM 1 ÚNICA VEZ para até 4 tokens! */
    const bool is_active = (job->quant_type == PPL_AI_QUANT_Q4_ACTIVE_BATCH);
    const int blocks_per_row = n / PPL_AI_Q4_BLOCK;
    const PplQ4Block* wb = (const PplQ4Block*)job->w;
    const uint32_t* aids = job->active_ids;
    const int B = job->batch_size;
    const int stride = job->out_stride;
    const PplXQuantBlock* xq0 = job->xq + 0 * 512;
    const PplXQuantBlock* xq1 = job->xq + 1 * 512;
    const PplXQuantBlock* xq2 = job->xq + 2 * 512;
    const PplXQuantBlock* xq3 = job->xq + 3 * 512;
#ifdef __AVX2__
    if (job->xq) {
      const __m128i mask0f = _mm_set1_epi8(0x0F);
      const __m256i ones16 = _mm256_set1_epi16(1);
      int idx = job->start_row;
      if (B == 8) {
        /* 1-row x 8-batch AVX2 (ZERO spill!): 8 acumuladores YMM + 1 único __m256 vsa para os 8 offsets sum8 */
        const PplXQuantBlock* xq4 = job->xq + 4 * 512;
        const PplXQuantBlock* xq5 = job->xq + 5 * 512;
        const PplXQuantBlock* xq6 = job->xq + 6 * 512;
        const PplXQuantBlock* xq7 = job->xq + 7 * 512;
        for (; idx < job->end_row; idx++) {
          uint32_t id0 = is_active ? aids[idx] : (uint32_t)idx;
          const PplQ4Block* r0 = wb + (size_t)id0 * (size_t)blocks_per_row;
          __m256 a0 = _mm256_setzero_ps(), a1 = _mm256_setzero_ps(), a2 = _mm256_setzero_ps(), a3 = _mm256_setzero_ps();
          __m256 a4 = _mm256_setzero_ps(), a5 = _mm256_setzero_ps(), a6 = _mm256_setzero_ps(), a7 = _mm256_setzero_ps();
          __m256 vsa = _mm256_setzero_ps();
          for (int b = 0; b < blocks_per_row; b++) {
            if (b + 4 < blocks_per_row) __builtin_prefetch(&r0[b + 4], 0, 1);
            __m128i p0 = _mm_loadu_si128((const __m128i*)r0[b].qs);
            __m256i u0 = _mm256_inserti128_si256(_mm256_castsi128_si256(_mm_and_si128(p0, mask0f)),
                                                 _mm_and_si128(_mm_srli_epi16(p0, 4), mask0f), 1);
            float wsc0 = r0[b].scale;
            a0 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(u0, _mm256_loadu_si256((const __m256i*)xq0[b].qs)), ones16)), _mm256_set1_ps(wsc0 * xq0[b].scale), a0);
            a1 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(u0, _mm256_loadu_si256((const __m256i*)xq1[b].qs)), ones16)), _mm256_set1_ps(wsc0 * xq1[b].scale), a1);
            a2 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(u0, _mm256_loadu_si256((const __m256i*)xq2[b].qs)), ones16)), _mm256_set1_ps(wsc0 * xq2[b].scale), a2);
            a3 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(u0, _mm256_loadu_si256((const __m256i*)xq3[b].qs)), ones16)), _mm256_set1_ps(wsc0 * xq3[b].scale), a3);
            a4 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(u0, _mm256_loadu_si256((const __m256i*)xq4[b].qs)), ones16)), _mm256_set1_ps(wsc0 * xq4[b].scale), a4);
            a5 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(u0, _mm256_loadu_si256((const __m256i*)xq5[b].qs)), ones16)), _mm256_set1_ps(wsc0 * xq5[b].scale), a5);
            a6 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(u0, _mm256_loadu_si256((const __m256i*)xq6[b].qs)), ones16)), _mm256_set1_ps(wsc0 * xq6[b].scale), a6);
            a7 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(u0, _mm256_loadu_si256((const __m256i*)xq7[b].qs)), ones16)), _mm256_set1_ps(wsc0 * xq7[b].scale), a7);
            __m256 vsub = _mm256_set_ps(
              (float)xq7[b].sum8 * xq7[b].scale, (float)xq6[b].sum8 * xq6[b].scale,
              (float)xq5[b].sum8 * xq5[b].scale, (float)xq4[b].sum8 * xq4[b].scale,
              (float)xq3[b].sum8 * xq3[b].scale, (float)xq2[b].sum8 * xq2[b].scale,
              (float)xq1[b].sum8 * xq1[b].scale, (float)xq0[b].sum8 * xq0[b].scale
            );
            vsa = _mm256_fmadd_ps(_mm256_set1_ps(wsc0), vsub, vsa);
          }
          float sa[8];
          _mm256_storeu_ps(sa, vsa);
          job->xout[0 * stride + id0] = ppl_hsum256_ps(a0) - sa[0];
          job->xout[1 * stride + id0] = ppl_hsum256_ps(a1) - sa[1];
          job->xout[2 * stride + id0] = ppl_hsum256_ps(a2) - sa[2];
          job->xout[3 * stride + id0] = ppl_hsum256_ps(a3) - sa[3];
          job->xout[4 * stride + id0] = ppl_hsum256_ps(a4) - sa[4];
          job->xout[5 * stride + id0] = ppl_hsum256_ps(a5) - sa[5];
          job->xout[6 * stride + id0] = ppl_hsum256_ps(a6) - sa[6];
          job->xout[7 * stride + id0] = ppl_hsum256_ps(a7) - sa[7];
        }
        return NULL;
      }
      if (B == 4) {
        /* 2-row x 4-batch: 8 acumuladores YMM travados em registradores (ZERO spill na stack!) */
        for (; idx + 1 < job->end_row; idx += 2) {
          uint32_t id0 = is_active ? aids[idx] : (uint32_t)idx;
          uint32_t id1 = is_active ? aids[idx + 1] : (uint32_t)(idx + 1);
          const PplQ4Block* r0 = wb + (size_t)id0 * (size_t)blocks_per_row;
          const PplQ4Block* r1 = wb + (size_t)id1 * (size_t)blocks_per_row;
          __m256 a0 = _mm256_setzero_ps(), a1 = _mm256_setzero_ps(), a2 = _mm256_setzero_ps(), a3 = _mm256_setzero_ps();
          __m256 c0 = _mm256_setzero_ps(), c1 = _mm256_setzero_ps(), c2 = _mm256_setzero_ps(), c3 = _mm256_setzero_ps();
          float sa0 = 0.0f, sa1 = 0.0f, sa2 = 0.0f, sa3 = 0.0f;
          float sc0 = 0.0f, sc1 = 0.0f, sc2 = 0.0f, sc3 = 0.0f;
          for (int b = 0; b < blocks_per_row; b++) {
            if (b + 4 < blocks_per_row) {
              __builtin_prefetch(&r0[b + 4], 0, 1);
              __builtin_prefetch(&r1[b + 4], 0, 1);
            }
            __m128i p0 = _mm_loadu_si128((const __m128i*)r0[b].qs);
            __m256i u0 = _mm256_inserti128_si256(_mm256_castsi128_si256(_mm_and_si128(p0, mask0f)),
                                                 _mm_and_si128(_mm_srli_epi16(p0, 4), mask0f), 1);
            __m128i p1 = _mm_loadu_si128((const __m128i*)r1[b].qs);
            __m256i u1 = _mm256_inserti128_si256(_mm256_castsi128_si256(_mm_and_si128(p1, mask0f)),
                                                 _mm_and_si128(_mm_srli_epi16(p1, 4), mask0f), 1);
            float wsc0 = r0[b].scale;
            float wsc1 = r1[b].scale;

            __m256i sx0 = _mm256_loadu_si256((const __m256i*)xq0[b].qs);
            float k00 = wsc0 * xq0[b].scale, k10 = wsc1 * xq0[b].scale, f0 = (float)xq0[b].sum8;
            a0 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(u0, sx0), ones16)), _mm256_set1_ps(k00), a0);
            c0 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(u1, sx0), ones16)), _mm256_set1_ps(k10), c0);
            sa0 += f0 * k00; sc0 += f0 * k10;

            __m256i sx1 = _mm256_loadu_si256((const __m256i*)xq1[b].qs);
            float k01 = wsc0 * xq1[b].scale, k11 = wsc1 * xq1[b].scale, f1 = (float)xq1[b].sum8;
            a1 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(u0, sx1), ones16)), _mm256_set1_ps(k01), a1);
            c1 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(u1, sx1), ones16)), _mm256_set1_ps(k11), c1);
            sa1 += f1 * k01; sc1 += f1 * k11;

            __m256i sx2 = _mm256_loadu_si256((const __m256i*)xq2[b].qs);
            float k02 = wsc0 * xq2[b].scale, k12 = wsc1 * xq2[b].scale, f2 = (float)xq2[b].sum8;
            a2 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(u0, sx2), ones16)), _mm256_set1_ps(k02), a2);
            c2 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(u1, sx2), ones16)), _mm256_set1_ps(k12), c2);
            sa2 += f2 * k02; sc2 += f2 * k12;

            __m256i sx3 = _mm256_loadu_si256((const __m256i*)xq3[b].qs);
            float k03 = wsc0 * xq3[b].scale, k13 = wsc1 * xq3[b].scale, f3 = (float)xq3[b].sum8;
            a3 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(u0, sx3), ones16)), _mm256_set1_ps(k03), a3);
            c3 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(u1, sx3), ones16)), _mm256_set1_ps(k13), c3);
            sa3 += f3 * k03; sc3 += f3 * k13;
          }
          job->xout[0 * stride + id0] = ppl_hsum256_ps(a0) - sa0;
          job->xout[1 * stride + id0] = ppl_hsum256_ps(a1) - sa1;
          job->xout[2 * stride + id0] = ppl_hsum256_ps(a2) - sa2;
          job->xout[3 * stride + id0] = ppl_hsum256_ps(a3) - sa3;
          job->xout[0 * stride + id1] = ppl_hsum256_ps(c0) - sc0;
          job->xout[1 * stride + id1] = ppl_hsum256_ps(c1) - sc1;
          job->xout[2 * stride + id1] = ppl_hsum256_ps(c2) - sc2;
          job->xout[3 * stride + id1] = ppl_hsum256_ps(c3) - sc3;
        }
      }
      for (; idx < job->end_row; idx++) {
        uint32_t vid = is_active ? aids[idx] : (uint32_t)idx;
        const PplQ4Block* r0 = wb + (size_t)vid * (size_t)blocks_per_row;
        __m256 acc[PPL_AI_MAX_BATCH];
        float sub[PPL_AI_MAX_BATCH];
        for (int k = 0; k < B; k++) { acc[k] = _mm256_setzero_ps(); sub[k] = 0.0f; }
        for (int b = 0; b < blocks_per_row; b++) {
          if (b + 4 < blocks_per_row) __builtin_prefetch(&r0[b + 4], 0, 1);
          __m128i p0 = _mm_loadu_si128((const __m128i*)r0[b].qs);
          __m256i u0 = _mm256_inserti128_si256(_mm256_castsi128_si256(_mm_and_si128(p0, mask0f)),
                                               _mm_and_si128(_mm_srli_epi16(p0, 4), mask0f), 1);
          float wsc = r0[b].scale;
          for (int k = 0; k < B; k++) {
            const PplXQuantBlock* xqk = job->xq + k * 512;
            __m256i sx = _mm256_loadu_si256((const __m256i*)xqk[b].qs);
            float sck = wsc * xqk[b].scale;
            acc[k] = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(u0, sx), ones16)), _mm256_set1_ps(sck), acc[k]);
            sub[k] += (float)xqk[b].sum8 * sck;
          }
        }
        for (int k = 0; k < B; k++) {
          job->xout[k * stride + vid] = ppl_hsum256_ps(acc[k]) - sub[k];
        }
      }
      return NULL;
    }
#elif defined(__ARM_NEON) || defined(__aarch64__)
    if (job->xq) {
      for (int idx = job->start_row; idx < job->end_row; idx++) {
        uint32_t vid = is_active ? aids[idx] : (uint32_t)idx;
        const PplQ4Block* row = wb + (size_t)vid * (size_t)blocks_per_row;
        float acc[PPL_AI_MAX_BATCH];
        for (int k = 0; k < B; k++) acc[k] = 0.0f;
        for (int b = 0; b < blocks_per_row; b++) {
          if (b + 4 < blocks_per_row) __builtin_prefetch(&row[b + 4], 0, 1);
          const uint8_t* qs4 = row[b].qs;
          float wsc = row[b].scale;
          for (int k = 0; k < B; k++) {
            const PplXQuantBlock* xqk = job->xq + k * 512;
            acc[k] += (float)ppl_neon_dot_q4x32(qs4, xqk[b].qs) * (wsc * xqk[b].scale);
          }
        }
        for (int k = 0; k < B; k++) job->xout[k * stride + vid] = acc[k];
      }
      return NULL;
    }
#endif
    for (int idx = job->start_row; idx < job->end_row; idx++) {
      uint32_t vid = is_active ? aids[idx] : (uint32_t)idx;
      const PplQ4Block* row = wb + (size_t)vid * (size_t)blocks_per_row;
      for (int k = 0; k < B; k++) {
        const float* xk = x + (size_t)k * (size_t)n;
        float acc = 0.0f;
        for (int b = 0; b < blocks_per_row; b++) {
          const uint8_t* qs = row[b].qs;
          const float* xb = xk + b * PPL_AI_Q4_BLOCK;
          float bsum = 0.0f;
          for (int j = 0; j < 16; j++) {
            bsum += xb[j] * (float)((int)(qs[j] & 0x0F) - 8) + xb[j + 16] * (float)((int)(qs[j] >> 4) - 8);
          }
          acc += bsum * row[b].scale;
        }
        job->xout[k * stride + vid] = acc;
      }
    }
    return NULL;
  }
  if (job->quant_type == PPL_AI_QUANT_Q4_ACTIVE) {
    /* Subespaço Ativo Exato PPL-QuantumLM: 4-row unrolled AVX2 INT8 Q4_0 apenas nos tokens PT-BR/EN/código! */
    int blocks_per_row = n / PPL_AI_Q4_BLOCK;
    const PplQ4Block* wb = (const PplQ4Block*)job->w;
    const PplXQuantBlock* xq = job->xq;
    const uint32_t* aids = job->active_ids;
#ifdef __AVX2__
    if (xq) {
      const __m128i mask0f = _mm_set1_epi8(0x0F);
      const __m256i ones16 = _mm256_set1_epi16(1);
      int idx = job->start_row;
      for (; idx + 3 < job->end_row; idx += 4) {
        uint32_t id0 = aids[idx], id1 = aids[idx + 1], id2 = aids[idx + 2], id3 = aids[idx + 3];
        const PplQ4Block* r0 = wb + (size_t)id0 * (size_t)blocks_per_row;
        const PplQ4Block* r1 = wb + (size_t)id1 * (size_t)blocks_per_row;
        const PplQ4Block* r2 = wb + (size_t)id2 * (size_t)blocks_per_row;
        const PplQ4Block* r3 = wb + (size_t)id3 * (size_t)blocks_per_row;
        __m256 v0 = _mm256_setzero_ps(), v1 = _mm256_setzero_ps(), v2 = _mm256_setzero_ps(), v3 = _mm256_setzero_ps();
        float sub0 = 0.0f, sub1 = 0.0f, sub2 = 0.0f, sub3 = 0.0f;
        for (int b = 0; b < blocks_per_row; b++) {
          if (b + 4 < blocks_per_row) {
            __builtin_prefetch(&r0[b + 4], 0, 1);
            __builtin_prefetch(&r1[b + 4], 0, 1);
            __builtin_prefetch(&r2[b + 4], 0, 1);
            __builtin_prefetch(&r3[b + 4], 0, 1);
          }
          __m256i s_x = _mm256_loadu_si256((const __m256i*)xq[b].qs);
          float fsum8 = (float)xq[b].sum8;
          float xsc = xq[b].scale;

          __m128i p0 = _mm_loadu_si128((const __m128i*)r0[b].qs);
          __m256i u0 = _mm256_inserti128_si256(_mm256_castsi128_si256(_mm_and_si128(p0, mask0f)),
                                               _mm_and_si128(_mm_srli_epi16(p0, 4), mask0f), 1);
          float sc0 = r0[b].scale * xsc;
          v0 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(u0, s_x), ones16)), _mm256_set1_ps(sc0), v0);
          sub0 += fsum8 * sc0;

          __m128i p1 = _mm_loadu_si128((const __m128i*)r1[b].qs);
          __m256i u1 = _mm256_inserti128_si256(_mm256_castsi128_si256(_mm_and_si128(p1, mask0f)),
                                               _mm_and_si128(_mm_srli_epi16(p1, 4), mask0f), 1);
          float sc1 = r1[b].scale * xsc;
          v1 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(u1, s_x), ones16)), _mm256_set1_ps(sc1), v1);
          sub1 += fsum8 * sc1;

          __m128i p2 = _mm_loadu_si128((const __m128i*)r2[b].qs);
          __m256i u2 = _mm256_inserti128_si256(_mm256_castsi128_si256(_mm_and_si128(p2, mask0f)),
                                               _mm_and_si128(_mm_srli_epi16(p2, 4), mask0f), 1);
          float sc2 = r2[b].scale * xsc;
          v2 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(u2, s_x), ones16)), _mm256_set1_ps(sc2), v2);
          sub2 += fsum8 * sc2;

          __m128i p3 = _mm_loadu_si128((const __m128i*)r3[b].qs);
          __m256i u3 = _mm256_inserti128_si256(_mm256_castsi128_si256(_mm_and_si128(p3, mask0f)),
                                               _mm_and_si128(_mm_srli_epi16(p3, 4), mask0f), 1);
          float sc3 = r3[b].scale * xsc;
          v3 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(u3, s_x), ones16)), _mm256_set1_ps(sc3), v3);
          sub3 += fsum8 * sc3;
        }
        job->xout[id0] = ppl_hsum256_ps(v0) - sub0;
        job->xout[id1] = ppl_hsum256_ps(v1) - sub1;
        job->xout[id2] = ppl_hsum256_ps(v2) - sub2;
        job->xout[id3] = ppl_hsum256_ps(v3) - sub3;
      }
      for (; idx < job->end_row; idx++) {
        uint32_t vid = aids[idx];
        const PplQ4Block* row = wb + (size_t)vid * (size_t)blocks_per_row;
        __m256 v0 = _mm256_setzero_ps();
        float sub0 = 0.0f;
        for (int b = 0; b < blocks_per_row; b++) {
          __m128i packed = _mm_loadu_si128((const __m128i*)row[b].qs);
          __m256i u_q = _mm256_inserti128_si256(_mm256_castsi128_si256(_mm_and_si128(packed, mask0f)),
                                                _mm_and_si128(_mm_srli_epi16(packed, 4), mask0f), 1);
          __m256i s_x = _mm256_loadu_si256((const __m256i*)xq[b].qs);
          float sc = row[b].scale * xq[b].scale;
          v0 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(u_q, s_x), ones16)), _mm256_set1_ps(sc), v0);
          sub0 += (float)xq[b].sum8 * sc;
        }
        job->xout[vid] = ppl_hsum256_ps(v0) - sub0;
      }
      return NULL;
    }
#elif defined(__ARM_NEON) || defined(__aarch64__)
    if (xq) {
      int idx = job->start_row;
      for (; idx + 3 < job->end_row; idx += 4) {
        uint32_t id0 = aids[idx], id1 = aids[idx + 1], id2 = aids[idx + 2], id3 = aids[idx + 3];
        const PplQ4Block* r0 = wb + (size_t)id0 * (size_t)blocks_per_row;
        const PplQ4Block* r1 = wb + (size_t)id1 * (size_t)blocks_per_row;
        const PplQ4Block* r2 = wb + (size_t)id2 * (size_t)blocks_per_row;
        const PplQ4Block* r3 = wb + (size_t)id3 * (size_t)blocks_per_row;
        float s0 = 0.0f, s1 = 0.0f, s2 = 0.0f, s3 = 0.0f;
        for (int b = 0; b < blocks_per_row; b++) {
          if (b + 4 < blocks_per_row) {
            __builtin_prefetch(&r0[b + 4], 0, 1);
            __builtin_prefetch(&r1[b + 4], 0, 1);
            __builtin_prefetch(&r2[b + 4], 0, 1);
            __builtin_prefetch(&r3[b + 4], 0, 1);
          }
          const int8_t* qx = xq[b].qs;
          float xsc = xq[b].scale;
          s0 += (float)ppl_neon_dot_q4x32(r0[b].qs, qx) * (r0[b].scale * xsc);
          s1 += (float)ppl_neon_dot_q4x32(r1[b].qs, qx) * (r1[b].scale * xsc);
          s2 += (float)ppl_neon_dot_q4x32(r2[b].qs, qx) * (r2[b].scale * xsc);
          s3 += (float)ppl_neon_dot_q4x32(r3[b].qs, qx) * (r3[b].scale * xsc);
        }
        job->xout[id0] = s0;
        job->xout[id1] = s1;
        job->xout[id2] = s2;
        job->xout[id3] = s3;
      }
      for (; idx < job->end_row; idx++) {
        uint32_t vid = aids[idx];
        const PplQ4Block* row = wb + (size_t)vid * (size_t)blocks_per_row;
        float s0 = 0.0f;
        for (int b = 0; b < blocks_per_row; b++) {
          s0 += (float)ppl_neon_dot_q4x32(row[b].qs, xq[b].qs) * (row[b].scale * xq[b].scale);
        }
        job->xout[vid] = s0;
      }
      return NULL;
    }
#endif
    for (int idx = job->start_row; idx < job->end_row; idx++) {
      uint32_t vid = aids[idx];
      const PplQ4Block* row = wb + (size_t)vid * (size_t)blocks_per_row;
      float acc = 0.0f;
      for (int b = 0; b < blocks_per_row; b++) {
        const uint8_t* qs = row[b].qs;
        const float* xb = x + b * PPL_AI_Q4_BLOCK;
        float bsum = 0.0f;
        for (int k = 0; k < 16; k++) {
          bsum += xb[k] * (float)((int)(qs[k] & 0x0F) - 8) + xb[k + 16] * (float)((int)(qs[k] >> 4) - 8);
        }
        acc += bsum * row[b].scale;
      }
      job->xout[vid] = acc;
    }
    return NULL;
  }
  if (job->quant_type == PPL_AI_QUANT_Q4_0) {
    int blocks_per_row = n / PPL_AI_Q4_BLOCK;
    const PplQ4Block* wb = (const PplQ4Block*)job->w;
    const PplXQuantBlock* xq = job->xq;
#ifdef __AVX2__
    if (xq) {
      const __m128i mask0f = _mm_set1_epi8(0x0F);
      const __m256i ones16 = _mm256_set1_epi16(1);
      int i = job->start_row;
      /* AVX2 v2: 4-row unrolling + acumulação vetorial __m256 (ZERO hadd no loop interno!) */
      for (; i + 3 < job->end_row; i += 4) {
        const PplQ4Block* r0 = wb + (size_t)i * (size_t)blocks_per_row;
        const PplQ4Block* r1 = r0 + blocks_per_row;
        const PplQ4Block* r2 = r1 + blocks_per_row;
        const PplQ4Block* r3 = r2 + blocks_per_row;
        __m256 v0 = _mm256_setzero_ps();
        __m256 v1 = _mm256_setzero_ps();
        __m256 v2 = _mm256_setzero_ps();
        __m256 v3 = _mm256_setzero_ps();
        float sub0 = 0.0f, sub1 = 0.0f, sub2 = 0.0f, sub3 = 0.0f;
        for (int b = 0; b < blocks_per_row; b++) {
          if (b + 4 < blocks_per_row) {
            __builtin_prefetch(&r0[b + 4], 0, 1);
            __builtin_prefetch(&r1[b + 4], 0, 1);
            __builtin_prefetch(&r2[b + 4], 0, 1);
            __builtin_prefetch(&r3[b + 4], 0, 1);
          }
          __m256i s_x = _mm256_loadu_si256((const __m256i*)xq[b].qs);
          float fsum8 = (float)xq[b].sum8;
          float xsc = xq[b].scale;

          __m128i p0 = _mm_loadu_si128((const __m128i*)r0[b].qs);
          __m256i u0 = _mm256_inserti128_si256(_mm256_castsi128_si256(_mm_and_si128(p0, mask0f)),
                                               _mm_and_si128(_mm_srli_epi16(p0, 4), mask0f), 1);
          float sc0 = r0[b].scale * xsc;
          v0 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(u0, s_x), ones16)), _mm256_set1_ps(sc0), v0);
          sub0 += fsum8 * sc0;

          __m128i p1 = _mm_loadu_si128((const __m128i*)r1[b].qs);
          __m256i u1 = _mm256_inserti128_si256(_mm256_castsi128_si256(_mm_and_si128(p1, mask0f)),
                                               _mm_and_si128(_mm_srli_epi16(p1, 4), mask0f), 1);
          float sc1 = r1[b].scale * xsc;
          v1 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(u1, s_x), ones16)), _mm256_set1_ps(sc1), v1);
          sub1 += fsum8 * sc1;

          __m128i p2 = _mm_loadu_si128((const __m128i*)r2[b].qs);
          __m256i u2 = _mm256_inserti128_si256(_mm256_castsi128_si256(_mm_and_si128(p2, mask0f)),
                                               _mm_and_si128(_mm_srli_epi16(p2, 4), mask0f), 1);
          float sc2 = r2[b].scale * xsc;
          v2 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(u2, s_x), ones16)), _mm256_set1_ps(sc2), v2);
          sub2 += fsum8 * sc2;

          __m128i p3 = _mm_loadu_si128((const __m128i*)r3[b].qs);
          __m256i u3 = _mm256_inserti128_si256(_mm256_castsi128_si256(_mm_and_si128(p3, mask0f)),
                                               _mm_and_si128(_mm_srli_epi16(p3, 4), mask0f), 1);
          float sc3 = r3[b].scale * xsc;
          v3 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(u3, s_x), ones16)), _mm256_set1_ps(sc3), v3);
          sub3 += fsum8 * sc3;
        }
        job->xout[i]     = ppl_hsum256_ps(v0) - sub0;
        job->xout[i + 1] = ppl_hsum256_ps(v1) - sub1;
        job->xout[i + 2] = ppl_hsum256_ps(v2) - sub2;
        job->xout[i + 3] = ppl_hsum256_ps(v3) - sub3;
      }
      for (; i < job->end_row; i++) {
        const PplQ4Block* row = wb + (size_t)i * (size_t)blocks_per_row;
        __m256 v0 = _mm256_setzero_ps();
        float sub0 = 0.0f;
        for (int b = 0; b < blocks_per_row; b++) {
          if (b + 4 < blocks_per_row) __builtin_prefetch(&row[b + 4], 0, 1);
          __m128i packed = _mm_loadu_si128((const __m128i*)row[b].qs);
          __m256i u_q = _mm256_inserti128_si256(_mm256_castsi128_si256(_mm_and_si128(packed, mask0f)),
                                                _mm_and_si128(_mm_srli_epi16(packed, 4), mask0f), 1);
          __m256i s_x = _mm256_loadu_si256((const __m256i*)xq[b].qs);
          float sc = row[b].scale * xq[b].scale;
          v0 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(u_q, s_x), ones16)), _mm256_set1_ps(sc), v0);
          sub0 += (float)xq[b].sum8 * sc;
        }
        job->xout[i] = ppl_hsum256_ps(v0) - sub0;
      }
      return NULL;
    }
#elif defined(__ARM_NEON) || defined(__aarch64__)
    if (xq) {
      int i = job->start_row;
      for (; i + 3 < job->end_row; i += 4) {
        const PplQ4Block* r0 = wb + (size_t)i * (size_t)blocks_per_row;
        const PplQ4Block* r1 = r0 + blocks_per_row;
        const PplQ4Block* r2 = r1 + blocks_per_row;
        const PplQ4Block* r3 = r2 + blocks_per_row;
        float s0 = 0.0f, s1 = 0.0f, s2 = 0.0f, s3 = 0.0f;
        for (int b = 0; b < blocks_per_row; b++) {
          if (b + 4 < blocks_per_row) {
            __builtin_prefetch(&r0[b + 4], 0, 1);
            __builtin_prefetch(&r1[b + 4], 0, 1);
            __builtin_prefetch(&r2[b + 4], 0, 1);
            __builtin_prefetch(&r3[b + 4], 0, 1);
          }
          const int8_t* qx = xq[b].qs;
          float xsc = xq[b].scale;
          s0 += (float)ppl_neon_dot_q4x32(r0[b].qs, qx) * (r0[b].scale * xsc);
          s1 += (float)ppl_neon_dot_q4x32(r1[b].qs, qx) * (r1[b].scale * xsc);
          s2 += (float)ppl_neon_dot_q4x32(r2[b].qs, qx) * (r2[b].scale * xsc);
          s3 += (float)ppl_neon_dot_q4x32(r3[b].qs, qx) * (r3[b].scale * xsc);
        }
        job->xout[i]     = s0;
        job->xout[i + 1] = s1;
        job->xout[i + 2] = s2;
        job->xout[i + 3] = s3;
      }
      for (; i < job->end_row; i++) {
        const PplQ4Block* row = wb + (size_t)i * (size_t)blocks_per_row;
        float s0 = 0.0f;
        for (int b = 0; b < blocks_per_row; b++) {
          s0 += (float)ppl_neon_dot_q4x32(row[b].qs, xq[b].qs) * (row[b].scale * xq[b].scale);
        }
        job->xout[i] = s0;
      }
      return NULL;
    }
#endif
    for (int i = job->start_row; i < job->end_row; i++) {
      const PplQ4Block* row = wb + (size_t)i * (size_t)blocks_per_row;
#ifdef __AVX2__
      __m256 acc_v = _mm256_setzero_ps();
      const __m128i mask0f = _mm_set1_epi8(0x0F);
      const __m128i off8 = _mm_set1_epi8(8);
      for (int b = 0; b < blocks_per_row; b++) {
        const float* xb = x + b * PPL_AI_Q4_BLOCK;
        __m128i packed = _mm_loadu_si128((const __m128i*)row[b].qs);
        __m128i lo16 = _mm_sub_epi8(_mm_and_si128(packed, mask0f), off8);
        __m128i hi16 = _mm_sub_epi8(_mm_and_si128(_mm_srli_epi16(packed, 4), mask0f), off8);

        __m256 q0 = _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(lo16));
        __m256 q1 = _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(_mm_srli_si128(lo16, 8)));
        __m256 q2 = _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(hi16));
        __m256 q3 = _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(_mm_srli_si128(hi16, 8)));

        __m256 bsum = _mm256_mul_ps(_mm256_loadu_ps(xb), q0);
        bsum = _mm256_fmadd_ps(_mm256_loadu_ps(xb + 8), q1, bsum);
        bsum = _mm256_fmadd_ps(_mm256_loadu_ps(xb + 16), q2, bsum);
        bsum = _mm256_fmadd_ps(_mm256_loadu_ps(xb + 24), q3, bsum);

        acc_v = _mm256_fmadd_ps(bsum, _mm256_set1_ps(row[b].scale), acc_v);
      }
      __m128 lo = _mm256_castps256_ps128(acc_v);
      __m128 hi = _mm256_extractf128_ps(acc_v, 1);
      __m128 s4 = _mm_add_ps(lo, hi);
      s4 = _mm_hadd_ps(s4, s4);
      s4 = _mm_hadd_ps(s4, s4);
      job->xout[i] = _mm_cvtss_f32(s4);
#else
      float acc = 0.0f;
      for (int b = 0; b < blocks_per_row; b++) {
        const uint8_t* qs = row[b].qs;
        const float* xb = x + b * PPL_AI_Q4_BLOCK;
        float bsum = 0.0f;
        for (int k = 0; k < 16; k++) {
          int v0 = (int)(qs[k] & 0x0F) - 8;
          int v1 = (int)(qs[k] >> 4) - 8;
          bsum += xb[k] * (float)v0 + xb[k + 16] * (float)v1;
        }
        acc += bsum * row[b].scale;
      }
      job->xout[i] = acc;
#endif
    }
  } else if (job->quant_type == PPL_AI_QUANT_Q8_ACTIVE && job->active_ids) {
    int blocks_per_row = n / PPL_AI_Q8_BLOCK;
    const PplQ8Block* wb = (const PplQ8Block*)job->w;
    const uint32_t* aids = job->active_ids;
#ifdef __AVX2__
    if (job->xq) {
      const PplXQuantBlock* xq = job->xq;
      const __m256i ones16 = _mm256_set1_epi16(1);
      int i = job->start_row;
      for (; i + 3 < job->end_row; i += 4) {
        uint32_t id0 = aids[i], id1 = aids[i + 1], id2 = aids[i + 2], id3 = aids[i + 3];
        const PplQ8Block* r0 = wb + (size_t)id0 * (size_t)blocks_per_row;
        const PplQ8Block* r1 = wb + (size_t)id1 * (size_t)blocks_per_row;
        const PplQ8Block* r2 = wb + (size_t)id2 * (size_t)blocks_per_row;
        const PplQ8Block* r3 = wb + (size_t)id3 * (size_t)blocks_per_row;
        __m256 v0 = _mm256_setzero_ps(), v1 = _mm256_setzero_ps(), v2 = _mm256_setzero_ps(), v3 = _mm256_setzero_ps();
        for (int b = 0; b < blocks_per_row; b++) {
          if (b + 4 < blocks_per_row) {
            __builtin_prefetch(&r0[b + 4], 0, 1);
            __builtin_prefetch(&r1[b + 4], 0, 1);
            __builtin_prefetch(&r2[b + 4], 0, 1);
            __builtin_prefetch(&r3[b + 4], 0, 1);
          }
          __m256i qx = _mm256_loadu_si256((const __m256i*)xq[b].qs);
          float xsc = xq[b].scale;
          __m256i w0 = _mm256_loadu_si256((const __m256i*)r0[b].qs);
          v0 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(_mm256_sign_epi8(w0, w0), _mm256_sign_epi8(qx, w0)), ones16)), _mm256_set1_ps(r0[b].scale * xsc), v0);
          __m256i w1 = _mm256_loadu_si256((const __m256i*)r1[b].qs);
          v1 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(_mm256_sign_epi8(w1, w1), _mm256_sign_epi8(qx, w1)), ones16)), _mm256_set1_ps(r1[b].scale * xsc), v1);
          __m256i w2 = _mm256_loadu_si256((const __m256i*)r2[b].qs);
          v2 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(_mm256_sign_epi8(w2, w2), _mm256_sign_epi8(qx, w2)), ones16)), _mm256_set1_ps(r2[b].scale * xsc), v2);
          __m256i w3 = _mm256_loadu_si256((const __m256i*)r3[b].qs);
          v3 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(_mm256_sign_epi8(w3, w3), _mm256_sign_epi8(qx, w3)), ones16)), _mm256_set1_ps(r3[b].scale * xsc), v3);
        }
        job->xout[id0] = ppl_hsum256_ps(v0);
        job->xout[id1] = ppl_hsum256_ps(v1);
        job->xout[id2] = ppl_hsum256_ps(v2);
        job->xout[id3] = ppl_hsum256_ps(v3);
      }
      for (; i < job->end_row; i++) {
        uint32_t vid = aids[i];
        const PplQ8Block* row = wb + (size_t)vid * (size_t)blocks_per_row;
        __m256 v0 = _mm256_setzero_ps();
        for (int b = 0; b < blocks_per_row; b++) {
          __m256i qx = _mm256_loadu_si256((const __m256i*)xq[b].qs);
          __m256i w0 = _mm256_loadu_si256((const __m256i*)row[b].qs);
          v0 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(_mm256_sign_epi8(w0, w0), _mm256_sign_epi8(qx, w0)), ones16)), _mm256_set1_ps(row[b].scale * xq[b].scale), v0);
        }
        job->xout[vid] = ppl_hsum256_ps(v0);
      }
      return NULL;
    }
#elif defined(__ARM_NEON) || defined(__aarch64__)
    if (job->xq) {
      const PplXQuantBlock* xq = job->xq;
      int i = job->start_row;
      for (; i + 3 < job->end_row; i += 4) {
        uint32_t id0 = aids[i], id1 = aids[i + 1], id2 = aids[i + 2], id3 = aids[i + 3];
        const PplQ8Block* r0 = wb + (size_t)id0 * (size_t)blocks_per_row;
        const PplQ8Block* r1 = wb + (size_t)id1 * (size_t)blocks_per_row;
        const PplQ8Block* r2 = wb + (size_t)id2 * (size_t)blocks_per_row;
        const PplQ8Block* r3 = wb + (size_t)id3 * (size_t)blocks_per_row;
        float s0 = 0.0f, s1 = 0.0f, s2 = 0.0f, s3 = 0.0f;
        for (int b = 0; b < blocks_per_row; b++) {
          if (b + 4 < blocks_per_row) {
            __builtin_prefetch(&r0[b + 4], 0, 1);
            __builtin_prefetch(&r1[b + 4], 0, 1);
            __builtin_prefetch(&r2[b + 4], 0, 1);
            __builtin_prefetch(&r3[b + 4], 0, 1);
          }
          const int8_t* qx = xq[b].qs;
          float xsc = xq[b].scale;
          s0 += (float)ppl_neon_dot_i8x32(r0[b].qs, qx) * (r0[b].scale * xsc);
          s1 += (float)ppl_neon_dot_i8x32(r1[b].qs, qx) * (r1[b].scale * xsc);
          s2 += (float)ppl_neon_dot_i8x32(r2[b].qs, qx) * (r2[b].scale * xsc);
          s3 += (float)ppl_neon_dot_i8x32(r3[b].qs, qx) * (r3[b].scale * xsc);
        }
        job->xout[id0] = s0; job->xout[id1] = s1; job->xout[id2] = s2; job->xout[id3] = s3;
      }
      for (; i < job->end_row; i++) {
        uint32_t vid = aids[i];
        const PplQ8Block* row = wb + (size_t)vid * (size_t)blocks_per_row;
        float s0 = 0.0f;
        for (int b = 0; b < blocks_per_row; b++) {
          s0 += (float)ppl_neon_dot_i8x32(row[b].qs, xq[b].qs) * (row[b].scale * xq[b].scale);
        }
        job->xout[vid] = s0;
      }
      return NULL;
    }
#endif
    for (int i = job->start_row; i < job->end_row; i++) {
      uint32_t vid = aids[i];
      const PplQ8Block* row = wb + (size_t)vid * (size_t)blocks_per_row;
      float acc = 0.0f;
      for (int b = 0; b < blocks_per_row; b++) {
        const int8_t* qs = row[b].qs;
        const float* xb = x + b * PPL_AI_Q8_BLOCK;
        float bsum = 0.0f;
        for (int k = 0; k < PPL_AI_Q8_BLOCK; k++) {
          bsum += xb[k] * (float)qs[k];
        }
        acc += bsum * row[b].scale;
      }
      job->xout[vid] = acc;
    }
  } else if (job->quant_type == PPL_AI_QUANT_Q8_0) {
    int blocks_per_row = n / PPL_AI_Q8_BLOCK;
    const PplQ8Block* wb = (const PplQ8Block*)job->w;
#ifdef __AVX2__
    if (job->xq) {
      const PplXQuantBlock* xq = job->xq;
      const __m256i ones16 = _mm256_set1_epi16(1);
      int i = job->start_row;
      for (; i + 3 < job->end_row; i += 4) {
        const PplQ8Block* r0 = wb + (size_t)i * (size_t)blocks_per_row;
        const PplQ8Block* r1 = wb + (size_t)(i + 1) * (size_t)blocks_per_row;
        const PplQ8Block* r2 = wb + (size_t)(i + 2) * (size_t)blocks_per_row;
        const PplQ8Block* r3 = wb + (size_t)(i + 3) * (size_t)blocks_per_row;
        __m256 v0 = _mm256_setzero_ps(), v1 = _mm256_setzero_ps(), v2 = _mm256_setzero_ps(), v3 = _mm256_setzero_ps();
        for (int b = 0; b < blocks_per_row; b++) {
          if (b + 4 < blocks_per_row) {
            __builtin_prefetch(&r0[b + 4], 0, 1);
            __builtin_prefetch(&r1[b + 4], 0, 1);
            __builtin_prefetch(&r2[b + 4], 0, 1);
            __builtin_prefetch(&r3[b + 4], 0, 1);
          }
          __m256i qx = _mm256_loadu_si256((const __m256i*)xq[b].qs);
          float xsc = xq[b].scale;
          __m256i w0 = _mm256_loadu_si256((const __m256i*)r0[b].qs);
          v0 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(_mm256_sign_epi8(w0, w0), _mm256_sign_epi8(qx, w0)), ones16)), _mm256_set1_ps(r0[b].scale * xsc), v0);
          __m256i w1 = _mm256_loadu_si256((const __m256i*)r1[b].qs);
          v1 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(_mm256_sign_epi8(w1, w1), _mm256_sign_epi8(qx, w1)), ones16)), _mm256_set1_ps(r1[b].scale * xsc), v1);
          __m256i w2 = _mm256_loadu_si256((const __m256i*)r2[b].qs);
          v2 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(_mm256_sign_epi8(w2, w2), _mm256_sign_epi8(qx, w2)), ones16)), _mm256_set1_ps(r2[b].scale * xsc), v2);
          __m256i w3 = _mm256_loadu_si256((const __m256i*)r3[b].qs);
          v3 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(_mm256_sign_epi8(w3, w3), _mm256_sign_epi8(qx, w3)), ones16)), _mm256_set1_ps(r3[b].scale * xsc), v3);
        }
        job->xout[i]     = ppl_hsum256_ps(v0);
        job->xout[i + 1] = ppl_hsum256_ps(v1);
        job->xout[i + 2] = ppl_hsum256_ps(v2);
        job->xout[i + 3] = ppl_hsum256_ps(v3);
      }
      for (; i < job->end_row; i++) {
        const PplQ8Block* row = wb + (size_t)i * (size_t)blocks_per_row;
        __m256 v0 = _mm256_setzero_ps();
        for (int b = 0; b < blocks_per_row; b++) {
          __m256i qx = _mm256_loadu_si256((const __m256i*)xq[b].qs);
          __m256i w0 = _mm256_loadu_si256((const __m256i*)row[b].qs);
          v0 = _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(_mm256_maddubs_epi16(_mm256_sign_epi8(w0, w0), _mm256_sign_epi8(qx, w0)), ones16)), _mm256_set1_ps(row[b].scale * xq[b].scale), v0);
        }
        job->xout[i] = ppl_hsum256_ps(v0);
      }
      return NULL;
    }
#elif defined(__ARM_NEON) || defined(__aarch64__)
    if (job->xq) {
      const PplXQuantBlock* xq = job->xq;
      int i = job->start_row;
      for (; i + 3 < job->end_row; i += 4) {
        const PplQ8Block* r0 = wb + (size_t)i * (size_t)blocks_per_row;
        const PplQ8Block* r1 = r0 + blocks_per_row;
        const PplQ8Block* r2 = r1 + blocks_per_row;
        const PplQ8Block* r3 = r2 + blocks_per_row;
        float s0 = 0.0f, s1 = 0.0f, s2 = 0.0f, s3 = 0.0f;
        for (int b = 0; b < blocks_per_row; b++) {
          if (b + 4 < blocks_per_row) {
            __builtin_prefetch(&r0[b + 4], 0, 1);
            __builtin_prefetch(&r1[b + 4], 0, 1);
            __builtin_prefetch(&r2[b + 4], 0, 1);
            __builtin_prefetch(&r3[b + 4], 0, 1);
          }
          const int8_t* qx = xq[b].qs;
          float xsc = xq[b].scale;
          s0 += (float)ppl_neon_dot_i8x32(r0[b].qs, qx) * (r0[b].scale * xsc);
          s1 += (float)ppl_neon_dot_i8x32(r1[b].qs, qx) * (r1[b].scale * xsc);
          s2 += (float)ppl_neon_dot_i8x32(r2[b].qs, qx) * (r2[b].scale * xsc);
          s3 += (float)ppl_neon_dot_i8x32(r3[b].qs, qx) * (r3[b].scale * xsc);
        }
        job->xout[i] = s0; job->xout[i + 1] = s1; job->xout[i + 2] = s2; job->xout[i + 3] = s3;
      }
      for (; i < job->end_row; i++) {
        const PplQ8Block* row = wb + (size_t)i * (size_t)blocks_per_row;
        float s0 = 0.0f;
        for (int b = 0; b < blocks_per_row; b++) {
          s0 += (float)ppl_neon_dot_i8x32(row[b].qs, xq[b].qs) * (row[b].scale * xq[b].scale);
        }
        job->xout[i] = s0;
      }
      return NULL;
    }
#endif
    for (int i = job->start_row; i < job->end_row; i++) {
      const PplQ8Block* row = wb + (size_t)i * (size_t)blocks_per_row;
      float acc = 0.0f;
      for (int b = 0; b < blocks_per_row; b++) {
        const int8_t* qs = row[b].qs;
        const float* xb = x + b * PPL_AI_Q8_BLOCK;
        float bsum = 0.0f;
        for (int k = 0; k < PPL_AI_Q8_BLOCK; k++) {
          bsum += xb[k] * (float)qs[k];
        }
        acc += bsum * row[b].scale;
      }
      job->xout[i] = acc;
    }
  } else {
    const float* wf = (const float*)job->w;
    for (int i = job->start_row; i < job->end_row; i++) {
      const float* row = wf + (size_t)i * (size_t)n;
      float acc = 0.0f;
      for (int j = 0; j < n; j++) {
        acc += row[j] * x[j];
      }
      job->xout[i] = acc;
    }
  }
  return NULL;
}

/* Pool persistente híbrido por-worker (0% CPU em workers ociosos, <2us latência ativo, troca dinâmica de threads!) */
typedef struct {
  atomic_bool stop;
  int n_workers; /* workers criados (1..PPL_AI_MAX_THREADS-1) */
  pthread_t tids[PPL_AI_MAX_THREADS];
  PplMatmulJob jobs[PPL_AI_MAX_THREADS];
  pthread_mutex_t mtx[PPL_AI_MAX_THREADS];
  pthread_cond_t cv[PPL_AI_MAX_THREADS];
  atomic_uint_fast64_t epoch[PPL_AI_MAX_THREADS];
  atomic_int sleeping[PPL_AI_MAX_THREADS];
  atomic_int remaining;
} PplAiThreadPool;

static PplAiThreadPool g_ppl_pool = {
  .stop = false,
  .n_workers = 0,
  .remaining = 0
};

static inline void ppl_cpu_pause(void) {
#if defined(__x86_64__) || defined(__i386__)
  __asm__ volatile("pause" ::: "memory");
#elif defined(__aarch64__)
  __asm__ volatile("yield" ::: "memory");
#endif
}

static void* ppl_ai_pool_loop(void* arg) {
  int wid = (int)(intptr_t)arg; /* 1 .. PPL_AI_MAX_THREADS - 1 */
  uint64_t my_epoch = 0;
  for (;;) {
    /* Spin curtíssimo (~2us) para zero overhead entre matmuls seguidos, depois dorme 0% CPU */
    int spins = 0;
    while (!atomic_load_explicit(&g_ppl_pool.stop, memory_order_acquire) &&
           atomic_load_explicit(&g_ppl_pool.epoch[wid], memory_order_acquire) == my_epoch) {
      if (spins < 350) {
        ppl_cpu_pause();
        spins++;
      } else {
        pthread_mutex_lock(&g_ppl_pool.mtx[wid]);
        /* seq_cst garante barreira StoreLoad (impede lost-wakeup Dekker em x86-64!) */
        atomic_store_explicit(&g_ppl_pool.sleeping[wid], 1, memory_order_seq_cst);
        while (!atomic_load_explicit(&g_ppl_pool.stop, memory_order_acquire) &&
               atomic_load_explicit(&g_ppl_pool.epoch[wid], memory_order_seq_cst) == my_epoch) {
          pthread_cond_wait(&g_ppl_pool.cv[wid], &g_ppl_pool.mtx[wid]);
        }
        atomic_store_explicit(&g_ppl_pool.sleeping[wid], 0, memory_order_release);
        pthread_mutex_unlock(&g_ppl_pool.mtx[wid]);
        spins = 0;
      }
    }
    if (atomic_load_explicit(&g_ppl_pool.stop, memory_order_acquire)) break;
    my_epoch = atomic_load_explicit(&g_ppl_pool.epoch[wid], memory_order_acquire);
    PplMatmulJob job = g_ppl_pool.jobs[wid];
    ppl_ai_matmul_worker(&job);
    atomic_fetch_sub_explicit(&g_ppl_pool.remaining, 1, memory_order_release);
  }
  return NULL;
}

static void ppl_ai_pool_ensure(int n_threads) {
  if (n_threads <= 1) return;
  if (n_threads > PPL_AI_MAX_THREADS) n_threads = PPL_AI_MAX_THREADS;
  int need = n_threads - 1;
  if (g_ppl_pool.n_workers >= need) return;
  atomic_store(&g_ppl_pool.stop, false);
  for (int t = g_ppl_pool.n_workers + 1; t <= need; t++) {
    pthread_mutex_init(&g_ppl_pool.mtx[t], NULL);
    pthread_cond_init(&g_ppl_pool.cv[t], NULL);
    atomic_store(&g_ppl_pool.epoch[t], 0);
    atomic_store(&g_ppl_pool.sleeping[t], 0);
    pthread_create(&g_ppl_pool.tids[t], NULL, ppl_ai_pool_loop, (void*)(intptr_t)t);
  }
  g_ppl_pool.n_workers = need;
}

static PplXQuantBlock g_ppl_xq_buf[512]; /* suporta dim/hidden_dim até 16384 */
static PplXQuantBlock g_ppl_xq_batch[PPL_AI_MAX_BATCH][512];

static void ppl_ai_matmul_core_batch(float* xout, const float* x, const PplXQuantBlock* xq_ptr, const void* w, const uint32_t* active_ids, int n, int d, int batch_size, int out_stride, uint32_t quant_type, int n_threads) {
  if (n_threads <= 1 || d < 64 || ((size_t)n * (size_t)d < 16384 && quant_type != PPL_AI_QUANT_Q4_ACTIVE && quant_type != PPL_AI_QUANT_Q8_ACTIVE && quant_type != PPL_AI_QUANT_Q4_BATCH && quant_type != PPL_AI_QUANT_Q4_ACTIVE_BATCH && quant_type != PPL_AI_QUANT_Q8_BATCH && quant_type != PPL_AI_QUANT_Q8_ACTIVE_BATCH)) {
    PplMatmulJob job = { xout, x, xq_ptr, w, active_ids, n, d, 0, d, batch_size, out_stride, quant_type };
    ppl_ai_matmul_worker(&job);
    return;
  }
  if (n_threads > PPL_AI_MAX_THREADS) n_threads = PPL_AI_MAX_THREADS;
  if (n_threads > d) n_threads = d;
  ppl_ai_pool_ensure(n_threads);

  int total_t = g_ppl_pool.n_workers + 1;
  if (total_t > n_threads) total_t = n_threads;
  int chunk = (d + total_t - 1) / total_t;

  PplMatmulJob main_job = { xout, x, xq_ptr, w, active_ids, n, d, 0, chunk < d ? chunk : d, batch_size, out_stride, quant_type };
  int bg_count = 0;

  for (int t = 1; t < total_t; t++) {
    int s = t * chunk;
    if (s >= d) break;
    int e = s + chunk;
    if (e > d) e = d;
    g_ppl_pool.jobs[t].xout = xout;
    g_ppl_pool.jobs[t].x = x;
    g_ppl_pool.jobs[t].xq = xq_ptr;
    g_ppl_pool.jobs[t].w = w;
    g_ppl_pool.jobs[t].active_ids = active_ids;
    g_ppl_pool.jobs[t].n = n;
    g_ppl_pool.jobs[t].d = d;
    g_ppl_pool.jobs[t].start_row = s;
    g_ppl_pool.jobs[t].end_row = e;
    g_ppl_pool.jobs[t].batch_size = batch_size;
    g_ppl_pool.jobs[t].out_stride = out_stride;
    g_ppl_pool.jobs[t].quant_type = quant_type;
    bg_count++;
  }
  atomic_store_explicit(&g_ppl_pool.remaining, bg_count, memory_order_release);
  for (int t = 1; t <= bg_count; t++) {
    /* seq_cst garante barreira StoreLoad antes de checar sleeping[t] */
    atomic_fetch_add_explicit(&g_ppl_pool.epoch[t], 1, memory_order_seq_cst);
    if (atomic_load_explicit(&g_ppl_pool.sleeping[t], memory_order_seq_cst)) {
      pthread_mutex_lock(&g_ppl_pool.mtx[t]);
      pthread_cond_signal(&g_ppl_pool.cv[t]);
      pthread_mutex_unlock(&g_ppl_pool.mtx[t]);
    }
  }

  ppl_ai_matmul_worker(&main_job);

  int wait_spins = 0;
  while (atomic_load_explicit(&g_ppl_pool.remaining, memory_order_acquire) > 0) {
    if (wait_spins < 400) {
      ppl_cpu_pause();
      wait_spins++;
    } else {
      for (int t = 1; t <= bg_count; t++) {
        if (atomic_load_explicit(&g_ppl_pool.sleeping[t], memory_order_seq_cst)) {
          pthread_mutex_lock(&g_ppl_pool.mtx[t]);
          pthread_cond_signal(&g_ppl_pool.cv[t]);
          pthread_mutex_unlock(&g_ppl_pool.mtx[t]);
        }
      }
      sched_yield();
      wait_spins = 0;
    }
  }
}

static void ppl_ai_matmul_core_ex(float* xout, const float* x, const PplXQuantBlock* xq_ptr, const void* w, const uint32_t* active_ids, int n, int d, uint32_t quant_type, int n_threads) {
  ppl_ai_matmul_core_batch(xout, x, xq_ptr, w, active_ids, n, d, 1, d, quant_type, n_threads);
}

static inline const PplXQuantBlock* ppl_ai_prepare_xq_batch(const float* bx, int n, int B, uint32_t quant_type) {
#if defined(__AVX2__) || defined(__ARM_NEON) || defined(__aarch64__)
  if (ppl_ai_is_quantized(quant_type) && (n / 32) <= 512 && (n % 32) == 0 && B >= 1 && B <= PPL_AI_MAX_BATCH) {
    for (int k = 0; k < B; k++) {
      ppl_ai_quantize_x(bx + (size_t)k * (size_t)n, n, g_ppl_xq_batch[k]);
    }
    return &g_ppl_xq_batch[0][0];
  }
#else
  (void)bx; (void)n; (void)B; (void)quant_type;
#endif
  return NULL;
}

static void ppl_ai_matmul_core(float* xout, const float* x, const PplXQuantBlock* xq_ptr, const void* w, int n, int d, uint32_t quant_type, int n_threads) {
  ppl_ai_matmul_core_ex(xout, x, xq_ptr, w, NULL, n, d, quant_type, n_threads);
}

static inline const PplXQuantBlock* ppl_ai_prepare_xq(const float* x, int n, uint32_t quant_type) {
#if defined(__AVX2__) || defined(__ARM_NEON) || defined(__aarch64__)
  if (ppl_ai_is_quantized(quant_type) && (n / 32) <= 512 && (n % 32) == 0) {
    ppl_ai_quantize_x(x, n, g_ppl_xq_buf);
    return g_ppl_xq_buf;
  }
#else
  (void)x; (void)n; (void)quant_type;
#endif
  return NULL;
}

static void ppl_ai_matmul(float* xout, const float* x, const void* w, int n, int d, uint32_t quant_type, int n_threads) {
  const PplXQuantBlock* xq_ptr = ppl_ai_prepare_xq(x, n, quant_type);
  ppl_ai_matmul_core(xout, x, xq_ptr, w, n, d, quant_type, n_threads);
}

static void ppl_ai_dequant_row(float* out, const void* table, int row_idx, int dim, uint32_t quant_type) {
  if (quant_type == PPL_AI_QUANT_Q4_0) {
    int blocks_per_row = dim / PPL_AI_Q4_BLOCK;
    const PplQ4Block* row = ((const PplQ4Block*)table) + (size_t)row_idx * (size_t)blocks_per_row;
    for (int b = 0; b < blocks_per_row; b++) {
      float sc = row[b].scale;
      const uint8_t* qs = row[b].qs;
      float* dst = out + b * PPL_AI_Q4_BLOCK;
      for (int k = 0; k < 16; k++) {
        dst[k] = (float)((int)(qs[k] & 0x0F) - 8) * sc;
        dst[k + 16] = (float)((int)(qs[k] >> 4) - 8) * sc;
      }
    }
  } else if (quant_type == PPL_AI_QUANT_Q8_0 || quant_type == PPL_AI_QUANT_MIXED) {
    int blocks_per_row = dim / PPL_AI_Q8_BLOCK;
    const PplQ8Block* row = ((const PplQ8Block*)table) + (size_t)row_idx * (size_t)blocks_per_row;
    for (int b = 0; b < blocks_per_row; b++) {
      float sc = row[b].scale;
      const int8_t* qs = row[b].qs;
      float* dst = out + b * PPL_AI_Q8_BLOCK;
      for (int k = 0; k < PPL_AI_Q8_BLOCK; k++) {
        dst[k] = (float)qs[k] * sc;
      }
    }
  } else {
    const float* src = ((const float*)table) + (size_t)row_idx * (size_t)dim;
    memcpy(out, src, (size_t)dim * sizeof(float));
  }
}

static void ppl_ai_free_ctx_locked(void) {
  if (g_ppl_ai.state.x) free(g_ppl_ai.state.x);
  if (g_ppl_ai.state.xb) free(g_ppl_ai.state.xb);
  if (g_ppl_ai.state.xb2) free(g_ppl_ai.state.xb2);
  if (g_ppl_ai.state.hb) free(g_ppl_ai.state.hb);
  if (g_ppl_ai.state.hb2) free(g_ppl_ai.state.hb2);
  if (g_ppl_ai.state.q) free(g_ppl_ai.state.q);
  if (g_ppl_ai.state.k) free(g_ppl_ai.state.k);
  if (g_ppl_ai.state.v) free(g_ppl_ai.state.v);
  if (g_ppl_ai.state.att) free(g_ppl_ai.state.att);
  if (g_ppl_ai.state.logits) free(g_ppl_ai.state.logits);
  if (g_ppl_ai.state.key_cache) free(g_ppl_ai.state.key_cache);
  if (g_ppl_ai.state.value_cache) free(g_ppl_ai.state.value_cache);
  if (g_ppl_ai.state.bx) free(g_ppl_ai.state.bx);
  if (g_ppl_ai.state.bxb) free(g_ppl_ai.state.bxb);
  if (g_ppl_ai.state.bxb2) free(g_ppl_ai.state.bxb2);
  if (g_ppl_ai.state.bhb) free(g_ppl_ai.state.bhb);
  if (g_ppl_ai.state.bhb2) free(g_ppl_ai.state.bhb2);
  if (g_ppl_ai.state.bq) free(g_ppl_ai.state.bq);
  if (g_ppl_ai.state.bk) free(g_ppl_ai.state.bk);
  if (g_ppl_ai.state.bv) free(g_ppl_ai.state.bv);
  if (g_ppl_ai.state.blogits) free(g_ppl_ai.state.blogits);
  if (g_ppl_ai.ngram_tab) free(g_ppl_ai.ngram_tab);
  if (g_ppl_ai.layers) free(g_ppl_ai.layers);
  if (g_ppl_ai.vocab) {
    for (uint32_t i = 0; i < g_ppl_ai.hdr.vocab_size; i++) free(g_ppl_ai.vocab[i]);
    free(g_ppl_ai.vocab);
  }
  if (g_ppl_ai.vocab_lens) free(g_ppl_ai.vocab_lens);
  if (g_ppl_ai.vocab_scores) free(g_ppl_ai.vocab_scores);
  if (g_ppl_ai.vocab_hash) free(g_ppl_ai.vocab_hash);
  if (g_ppl_ai.out_buf) free(g_ppl_ai.out_buf);
  if (g_ppl_ai.cached_tokens) free(g_ppl_ai.cached_tokens);
  for (int si = 0; si < PPL_AI_SNAP_SLOTS; si++) {
    if (g_ppl_ai.snap_k[si]) free(g_ppl_ai.snap_k[si]);
    if (g_ppl_ai.snap_v[si]) free(g_ppl_ai.snap_v[si]);
  }
  if (g_ppl_ai.rope_inv_freq) free(g_ppl_ai.rope_inv_freq);
  if (g_ppl_ai.rope_cos) free(g_ppl_ai.rope_cos);
  if (g_ppl_ai.rope_sin) free(g_ppl_ai.rope_sin);
  if (g_ppl_ai.active_vocab_ids) free(g_ppl_ai.active_vocab_ids);
  if (g_ppl_ai.active_vocab_mask) free(g_ppl_ai.active_vocab_mask);
  if (g_ppl_ai.mmap_ptr && g_ppl_ai.mmap_ptr != MAP_FAILED) {
    munmap(g_ppl_ai.mmap_ptr, g_ppl_ai.file_size);
  }
  if (g_ppl_ai.fd >= 0 && g_ppl_ai.loaded) close(g_ppl_ai.fd);
  memset(&g_ppl_ai, 0, sizeof(g_ppl_ai));
  g_ppl_ai.fd = -1;
}

/* Detecta número REAL de núcleos físicos (evita saturação de HyperThreading 100% CPU!) */
static int ppl_ai_detect_physical_cores(int logical_cpus) {
#ifdef __ANDROID__
  /* Em SoCs Android ARM64 big.LITTLE (ex: 8 cores), 4 threads mantêm máxima velocidade nos núcleos grandes sem aquecer */
  if (logical_cpus >= 6) return 4;
  if (logical_cpus >= 4) return 3;
  return logical_cpus > 0 ? logical_cpus : 2;
#elif defined(__linux__)
  int seen_pkg[64];
  int seen_core[64];
  int unique = 0;
  DIR* d = opendir("/sys/devices/system/cpu");
  if (d) {
    struct dirent* ent;
    while ((ent = readdir(d)) != NULL) {
      if (strncmp(ent->d_name, "cpu", 3) != 0) continue;
      if (ent->d_name[3] < '0' || ent->d_name[3] > '9') continue;
      char p_core[160], p_pkg[160];
      snprintf(p_core, sizeof(p_core), "/sys/devices/system/cpu/%s/topology/core_id", ent->d_name);
      snprintf(p_pkg, sizeof(p_pkg), "/sys/devices/system/cpu/%s/topology/physical_package_id", ent->d_name);
      FILE* fc = fopen(p_core, "r");
      if (!fc) continue;
      int cid = -1, pid = 0;
      if (fscanf(fc, "%d", &cid) != 1) { fclose(fc); continue; }
      fclose(fc);
      FILE* fp = fopen(p_pkg, "r");
      if (fp) { if (fscanf(fp, "%d", &pid) != 1) pid = 0; fclose(fp); }
      bool dup = false;
      for (int i = 0; i < unique; i++) {
        if (seen_pkg[i] == pid && seen_core[i] == cid) { dup = true; break; }
      }
      if (!dup && unique < 64) {
        seen_pkg[unique] = pid;
        seen_core[unique] = cid;
        unique++;
      }
    }
    closedir(d);
  }
  if (unique >= 1) return unique;
#endif
  return logical_cpus >= 4 ? (logical_cpus / 2) : (logical_cpus > 0 ? logical_cpus : 1);
}

/* Leitura ultraleve da temperatura da CPU no Linux para governador térmico adaptativo */
static float ppl_ai_read_cpu_temp_c(void) {
#ifdef __linux__
  static char s_temp_path[128] = "";
  static int s_probed = 0;
  if (!s_probed) {
    s_probed = 1;
    DIR* d = opendir("/sys/class/thermal");
    if (d) {
      struct dirent* ent;
      char fallback[128] = "";
      while ((ent = readdir(d)) != NULL) {
        if (strncmp(ent->d_name, "thermal_zone", 12) != 0) continue;
        char tpath[160], vpath[160], tbuf[64] = "";
        snprintf(tpath, sizeof(tpath), "/sys/class/thermal/%s/type", ent->d_name);
        snprintf(vpath, sizeof(vpath), "/sys/class/thermal/%s/temp", ent->d_name);
        FILE* ft = fopen(tpath, "r");
        if (ft) { if (!fgets(tbuf, sizeof(tbuf), ft)) tbuf[0] = '\0'; fclose(ft); }
        FILE* fv = fopen(vpath, "r");
        if (!fv) continue;
        long raw = 0;
        if (fscanf(fv, "%ld", &raw) != 1) { fclose(fv); continue; }
        fclose(fv);
        float deg = raw > 1000 ? (float)raw / 1000.0f : (float)raw;
        if (deg < 5.0f || deg > 125.0f) continue;
        if (strstr(tbuf, "x86_pkg_temp") || strstr(tbuf, "coretemp") || strstr(tbuf, "k10temp") || strstr(tbuf, "cpu")) {
          snprintf(s_temp_path, sizeof(s_temp_path), "%s", vpath);
          break;
        }
        if (!fallback[0]) snprintf(fallback, sizeof(fallback), "%s", vpath);
      }
      closedir(d);
      if (!s_temp_path[0] && fallback[0]) snprintf(s_temp_path, sizeof(s_temp_path), "%s", fallback);
    }
  }
  if (s_temp_path[0]) {
    FILE* f = fopen(s_temp_path, "r");
    if (f) {
      long raw = 0;
      if (fscanf(f, "%ld", &raw) == 1) {
        fclose(f);
        return raw > 1000 ? (float)raw / 1000.0f : (float)raw;
      }
      fclose(f);
    }
  }
#endif
  return 0.0f;
}

/* Verifica se um token pertence ao subespaço ativo compacto Latin-1/PT-BR/EN/código (~36k-45k tokens = +30% tok/s!) */
static bool ppl_ai_token_is_latin_active_ex(const uint8_t* tok, uint16_t blen, bool* has_pt_accent_out) {
  if (has_pt_accent_out) *has_pt_accent_out = false;
  if (blen == 0) return false;
  if (blen == 1) return true; /* mantém todos os 256 bytes base (garante qualquer UTF-8 via byte-fallback) */
  if (blen >= 6 && tok[0] == '<' && tok[1] == '|' && tok[blen - 2] == '|' && tok[blen - 1] == '>') return true;
  uint16_t p = 0;
  while (p < blen) {
    uint8_t b0 = tok[p];
    if (b0 < 0x80) { p++; continue; }
    if ((b0 & 0xE0) == 0xC0 && p + 1 < blen && (tok[p + 1] & 0xC0) == 0x80) {
      uint32_t cp = ((uint32_t)(b0 & 0x1F) << 6) | (uint32_t)(tok[p + 1] & 0x3F);
      if (cp > 0x00FF) return false; /* Apenas Latin-1 (todos os acentos PT-BR/ES/FR: áàâãéêíóôõúüç) */
      if (cp >= 0x00C0 && has_pt_accent_out) *has_pt_accent_out = true;
      p += 2;
    } else if ((b0 & 0xF0) == 0xE0 && p + 2 < blen && (tok[p + 1] & 0xC0) == 0x80 && (tok[p + 2] & 0xC0) == 0x80) {
      uint32_t cp = ((uint32_t)(b0 & 0x0F) << 12) | ((uint32_t)(tok[p + 1] & 0x3F) << 6) | (uint32_t)(tok[p + 2] & 0x3F);
      if ((cp >= 0x2010 && cp <= 0x2026) || cp == 0x20AC) {
        p += 3;
      } else {
        return false;
      }
    } else {
      return false;
    }
  }
  return true;
}

static bool ppl_ai_token_is_latin_active(const uint8_t* tok, uint16_t blen) {
  return ppl_ai_token_is_latin_active_ex(tok, blen, NULL);
}

static bool ppl_ai_text_has_non_latin(const char* text) {
  if (!text) return false;
  const uint8_t* u = (const uint8_t*)text;
  size_t len = strlen(text);
  size_t p = 0;
  while (p < len) {
    uint8_t b0 = u[p];
    if (b0 < 0x80) { p++; continue; }
    if ((b0 & 0xE0) == 0xC0 && p + 1 < len && (u[p + 1] & 0xC0) == 0x80) {
      uint32_t cp = ((uint32_t)(b0 & 0x1F) << 6) | (uint32_t)(u[p + 1] & 0x3F);
      if (cp > 0x024F) return true;
      p += 2;
    } else if ((b0 & 0xF0) == 0xE0 && p + 2 < len && (u[p + 1] & 0xC0) == 0x80 && (u[p + 2] & 0xC0) == 0x80) {
      uint32_t cp = ((uint32_t)(b0 & 0x0F) << 12) | ((uint32_t)(u[p + 1] & 0x3F) << 6) | (uint32_t)(u[p + 2] & 0x3F);
      if ((cp >= 0x2000 && cp <= 0x206F) || cp == 0x20AC || (cp >= 0x2190 && cp <= 0x22FF)) { p += 3; }
      else return true;
    } else if ((b0 & 0xF8) == 0xF0 && p + 3 < len) {
      /* Emojis comuns no prompt não precisam desativar o subespaço Latin */
      p += 4;
    } else {
      p++;
    }
  }
  return false;
}

/* Constrói o Subespaço Ativo Exato PPL-QuantumLM (~3ms no boot, 400 KB RAM, 100% exato em PT-BR/EN!) */
static void ppl_ai_build_quantum_vocab_locked(void) {
  PplAiHeader* h = &g_ppl_ai.hdr;
  g_ppl_ai.cfg_repeat_penalty = 1.07f;
  g_ppl_ai.cfg_freq_penalty = 0.03f;
  g_ppl_ai.cfg_presence_penalty = 0.00f;
  g_ppl_ai.cfg_min_p = 0.06f;
  g_ppl_ai.cfg_top_k = 36;
  if (!ppl_ai_is_quantized(h->quant_type) || h->vocab_size < 8192) {
    g_ppl_ai.quantum_prune = false;
    return;
  }
  uint32_t V = h->vocab_size;
  g_ppl_ai.active_vocab_ids = (uint32_t*)malloc((size_t)V * sizeof(uint32_t));
  g_ppl_ai.active_vocab_mask = (uint8_t*)calloc(V, 1);
  if (!g_ppl_ai.active_vocab_ids || !g_ppl_ai.active_vocab_mask) {
    g_ppl_ai.quantum_prune = false;
    return;
  }
  uint32_t ac = 0;
  for (uint32_t i = 0; i < V; i++) {
    bool is_special = (i == h->eos_id || i == h->bos_id || i >= g_ppl_ai.bpe_max_id || g_ppl_ai.vocab_lens[i] == 1);
    bool keep = is_special || ppl_ai_token_is_latin_active((const uint8_t*)g_ppl_ai.vocab[i], g_ppl_ai.vocab_lens[i]);
    if (keep) {
      g_ppl_ai.active_vocab_ids[ac++] = i;
      g_ppl_ai.active_vocab_mask[i] = 1;
    }
  }
  g_ppl_ai.active_vocab_count = ac;
  g_ppl_ai.quantum_prune = (ac > 0 && ac < V);
}

static bool ppl_ai_load_model(const char* path) {
  if (!path || !*path) return false;
  pthread_mutex_lock(&g_ppl_ai_mtx);
  ppl_ai_free_ctx_locked();

#ifdef _WIN32
  int fd = _open(path, _O_RDONLY | _O_BINARY);
  if (fd < 0) {
    pthread_mutex_unlock(&g_ppl_ai_mtx);
    return false;
  }
  struct _stat64 st;
  if (_fstat64(fd, &st) != 0 || st.st_size < (int64_t)sizeof(PplAiHeader)) {
    _close(fd);
    pthread_mutex_unlock(&g_ppl_ai_mtx);
    return false;
  }
  size_t fsize = (size_t)st.st_size;
#else
  int fd = open(path, O_RDONLY);
  if (fd < 0) {
    pthread_mutex_unlock(&g_ppl_ai_mtx);
    return false;
  }
  struct stat st;
  if (fstat(fd, &st) != 0 || st.st_size < (off_t)sizeof(PplAiHeader)) {
    close(fd);
    pthread_mutex_unlock(&g_ppl_ai_mtx);
    return false;
  }
  size_t fsize = (size_t)st.st_size;
#endif
  uint8_t* ptr = (uint8_t*)mmap(NULL, fsize, PROT_READ, MAP_PRIVATE, fd, 0);
  if (ptr == MAP_FAILED) {
    close(fd);
    pthread_mutex_unlock(&g_ppl_ai_mtx);
    return false;
  }

  PplAiHeader hdr;
  memcpy(&hdr, ptr, sizeof(PplAiHeader));
  if (hdr.magic != PPL_AI_MAGIC || hdr.version != PPL_AI_VERSION ||
      hdr.quant_type > PPL_AI_QUANT_MIXED ||
      hdr.dim == 0 || hdr.hidden_dim == 0 || hdr.n_layers == 0 ||
      hdr.n_heads == 0 || hdr.n_kv_heads == 0 || hdr.vocab_size == 0 || hdr.seq_len == 0 ||
      (hdr.dim % hdr.n_heads) != 0 || (hdr.n_heads % hdr.n_kv_heads) != 0 ||
      (ppl_ai_is_quantized(hdr.quant_type) && ((hdr.dim % PPL_AI_Q8_BLOCK) != 0 || (hdr.hidden_dim % PPL_AI_Q8_BLOCK) != 0))) {
    munmap(ptr, fsize);
    close(fd);
    pthread_mutex_unlock(&g_ppl_ai_mtx);
    return false;
  }

  g_ppl_ai.fd = fd;
  g_ppl_ai.file_size = fsize;
  g_ppl_ai.mmap_ptr = ptr;
  g_ppl_ai.hdr = hdr;
  g_ppl_ai.loaded = true;

  /* Carrega vocabulário */
  g_ppl_ai.vocab = (char**)calloc(hdr.vocab_size, sizeof(char*));
  g_ppl_ai.vocab_lens = (uint16_t*)calloc(hdr.vocab_size, sizeof(uint16_t));
  g_ppl_ai.vocab_scores = (float*)calloc(hdr.vocab_size, sizeof(float));
  if (!g_ppl_ai.vocab || !g_ppl_ai.vocab_lens || !g_ppl_ai.vocab_scores) {
    ppl_ai_free_ctx_locked();
    pthread_mutex_unlock(&g_ppl_ai_mtx);
    return false;
  }

  size_t off = (size_t)hdr.vocab_offset;
  g_ppl_ai.max_token_len = 0;
  g_ppl_ai.bpe_max_id = hdr.vocab_size;
  g_ppl_ai.has_vocab_scores = false;
  for (uint32_t i = 0; i < hdr.vocab_size; i++) {
    if (off + sizeof(float) + sizeof(uint16_t) > fsize) {
      ppl_ai_free_ctx_locked();
      pthread_mutex_unlock(&g_ppl_ai_mtx);
      return false;
    }
    float sc = 0.0f;
    uint16_t blen = 0;
    memcpy(&sc, ptr + off, sizeof(float));
    off += sizeof(float);
    memcpy(&blen, ptr + off, sizeof(uint16_t));
    off += sizeof(uint16_t);
    if (off + blen > fsize) {
      ppl_ai_free_ctx_locked();
      pthread_mutex_unlock(&g_ppl_ai_mtx);
      return false;
    }
    char* tok = (char*)malloc((size_t)blen + 1);
    if (!tok) {
      ppl_ai_free_ctx_locked();
      pthread_mutex_unlock(&g_ppl_ai_mtx);
      return false;
    }
    if (blen > 0) memcpy(tok, ptr + off, blen);
    tok[blen] = '\0';
    off += blen;
    g_ppl_ai.vocab[i] = tok;
    g_ppl_ai.vocab_lens[i] = blen;
    g_ppl_ai.vocab_scores[i] = sc;
    if (sc != 0.0f) g_ppl_ai.has_vocab_scores = true;
    if (blen >= 6 && tok[0] == '<' && tok[1] == '|' && tok[blen - 2] == '|' && tok[blen - 1] == '>') {
      if (i < g_ppl_ai.bpe_max_id) g_ppl_ai.bpe_max_id = i;
    }
    if (blen > g_ppl_ai.max_token_len) g_ppl_ai.max_token_len = blen;
  }

  /* Constrói tabela hash O(1) para o vocabulário */
  uint32_t hcap = 1024;
  while (hcap < hdr.vocab_size * 2U) hcap <<= 1;
  g_ppl_ai.vocab_hash_cap = hcap;
  g_ppl_ai.vocab_hash = (int32_t*)malloc((size_t)hcap * sizeof(int32_t));
  if (!g_ppl_ai.vocab_hash) {
    ppl_ai_free_ctx_locked();
    pthread_mutex_unlock(&g_ppl_ai_mtx);
    return false;
  }
  for (uint32_t i = 0; i < hcap; i++) g_ppl_ai.vocab_hash[i] = -1;
  for (uint32_t i = 0; i < hdr.vocab_size; i++) {
    uint16_t blen = g_ppl_ai.vocab_lens[i];
    if (blen == 0) continue;
    uint64_t hv = 14695981039346656037ULL;
    const uint8_t* bp = (const uint8_t*)g_ppl_ai.vocab[i];
    for (uint16_t k = 0; k < blen; k++) { hv ^= bp[k]; hv *= 1099511628211ULL; }
    uint32_t slot = (uint32_t)(hv & (hcap - 1));
    while (g_ppl_ai.vocab_hash[slot] != -1) {
      int32_t ex = g_ppl_ai.vocab_hash[slot];
      if (g_ppl_ai.vocab_lens[ex] == blen && memcmp(g_ppl_ai.vocab[ex], bp, blen) == 0) break;
      slot = (slot + 1) & (hcap - 1);
    }
    if (g_ppl_ai.vocab_hash[slot] == -1) g_ppl_ai.vocab_hash[slot] = (int32_t)i;
  }

  /* Mapeia ponteiros de pesos (com suporte a precisão mista Q8_4 por camada) */
  size_t woff = (size_t)hdr.weights_offset;
  uint32_t q = hdr.quant_type;
  uint32_t base_q = ppl_ai_base_qt(q);
  uint32_t dim = hdr.dim;
  uint32_t hdim = hdr.hidden_dim;
  uint32_t head_size = dim / hdr.n_heads;
  uint32_t kv_dim = head_size * hdr.n_kv_heads;
  bool has_bias = (hdr.flags & PPL_AI_FLAG_QKV_BIAS) != 0;

  g_ppl_ai.token_emb = ptr + woff;
  woff += ppl_ai_weight_bytes((size_t)hdr.vocab_size * (size_t)dim, base_q);

  g_ppl_ai.layers = (PplAiLayerWeights*)calloc(hdr.n_layers, sizeof(PplAiLayerWeights));
  if (!g_ppl_ai.layers) {
    ppl_ai_free_ctx_locked();
    pthread_mutex_unlock(&g_ppl_ai_mtx);
    return false;
  }

  for (uint32_t l = 0; l < hdr.n_layers; l++) {
    uint32_t ffn_q = ppl_ai_ffn_qt(q, l, hdr.n_layers);
    PplAiLayerWeights* lw = &g_ppl_ai.layers[l];
    lw->rms_att = (const float*)(ptr + woff); woff += (size_t)dim * sizeof(float);
    lw->wq = ptr + woff; woff += ppl_ai_weight_bytes((size_t)dim * (size_t)dim, base_q);
    lw->wk = ptr + woff; woff += ppl_ai_weight_bytes((size_t)kv_dim * (size_t)dim, base_q);
    lw->wv = ptr + woff; woff += ppl_ai_weight_bytes((size_t)kv_dim * (size_t)dim, base_q);
    lw->wo = ptr + woff; woff += ppl_ai_weight_bytes((size_t)dim * (size_t)dim, base_q);
    if (has_bias) {
      lw->bq = (const float*)(ptr + woff); woff += (size_t)dim * sizeof(float);
      lw->bk = (const float*)(ptr + woff); woff += (size_t)kv_dim * sizeof(float);
      lw->bv = (const float*)(ptr + woff); woff += (size_t)kv_dim * sizeof(float);
    }
    lw->rms_ffn = (const float*)(ptr + woff); woff += (size_t)dim * sizeof(float);
    lw->w1 = ptr + woff; woff += ppl_ai_weight_bytes((size_t)hdim * (size_t)dim, ffn_q);
    lw->w2 = ptr + woff; woff += ppl_ai_weight_bytes((size_t)dim * (size_t)hdim, ffn_q);
    lw->w3 = ptr + woff; woff += ppl_ai_weight_bytes((size_t)hdim * (size_t)dim, ffn_q);
  }

  g_ppl_ai.rms_final = (const float*)(ptr + woff);
  woff += (size_t)dim * sizeof(float);

  if (hdr.shared_classifier) {
    g_ppl_ai.wcls = g_ppl_ai.token_emb;
  } else {
    g_ppl_ai.wcls = ptr + woff;
    woff += ppl_ai_weight_bytes((size_t)hdr.vocab_size * (size_t)dim, base_q);
  }

  if (woff > fsize) {
    ppl_ai_free_ctx_locked();
    pthread_mutex_unlock(&g_ppl_ai_mtx);
    return false;
  }

  /* Verificação rápida de integridade PPL2 (FNV-1a 64-bit em reserved[16], <0.5ms no boot) */
  g_ppl_ai.integrity_verified = false;
  if (hdr.reserved[0] == 'P' && hdr.reserved[1] == 'P' && hdr.reserved[2] == 'L' && hdr.reserved[3] == '2') {
    uint64_t stored_fp = 0;
    memcpy(&stored_fp, hdr.reserved + 8, sizeof(uint64_t));
    uint64_t h64 = 14695981039346656037ULL;
    PplAiHeader hdr_z = hdr;
    memset(hdr_z.reserved, 0, sizeof(hdr_z.reserved));
    const uint8_t* hb = (const uint8_t*)&hdr_z;
    for (size_t i = 0; i < sizeof(PplAiHeader); i++) { h64 ^= hb[i]; h64 *= 1099511628211ULL; }
    uint64_t fsz64 = (uint64_t)fsize;
    const uint8_t* sb = (const uint8_t*)&fsz64;
    for (size_t i = 0; i < 8; i++) { h64 ^= sb[i]; h64 *= 1099511628211ULL; }
    size_t v_sample = (hdr.weights_offset > hdr.vocab_offset) ? (size_t)(hdr.weights_offset - hdr.vocab_offset) : 0;
    if (v_sample > 4096) v_sample = 4096;
    for (size_t i = 0; i < v_sample; i++) { h64 ^= ptr[hdr.vocab_offset + i]; h64 *= 1099511628211ULL; }
    size_t w_len = (fsize > (size_t)hdr.weights_offset) ? (fsize - (size_t)hdr.weights_offset) : 0;
    if (w_len > 0) {
      size_t anchor_len = w_len < 4096 ? w_len : 4096;
      for (size_t a = 0; a < 8; a++) {
        size_t off = (size_t)hdr.weights_offset + ((w_len - anchor_len) * a) / 7;
        for (size_t i = 0; i < anchor_len && off + i < fsize; i++) {
          h64 ^= ptr[off + i];
          h64 *= 1099511628211ULL;
        }
      }
    }
    if (h64 != stored_fp) {
      ppl_ai_free_ctx_locked();
      pthread_mutex_unlock(&g_ppl_ai_mtx);
      return false;
    }
    g_ppl_ai.integrity_verified = true;
  }

  /* Aloca estado de execução e KV-cache */
  PplAiRunState* s = &g_ppl_ai.state;
  s->x = (float*)calloc(dim, sizeof(float));
  s->xb = (float*)calloc(dim, sizeof(float));
  s->xb2 = (float*)calloc(dim, sizeof(float));
  s->hb = (float*)calloc(hdim, sizeof(float));
  s->hb2 = (float*)calloc(hdim, sizeof(float));
  s->q = (float*)calloc(dim, sizeof(float));
  s->k = (float*)calloc(kv_dim, sizeof(float));
  s->v = (float*)calloc(kv_dim, sizeof(float));
  s->att = (float*)calloc((size_t)hdr.n_heads * (size_t)hdr.seq_len, sizeof(float));
  s->logits = (float*)calloc(hdr.vocab_size, sizeof(float));
  s->key_cache = (uint16_t*)calloc((size_t)hdr.n_layers * (size_t)hdr.seq_len * (size_t)kv_dim, sizeof(uint16_t));
  s->value_cache = (uint16_t*)calloc((size_t)hdr.n_layers * (size_t)hdr.seq_len * (size_t)kv_dim, sizeof(uint16_t));
  s->bx = (float*)calloc((size_t)PPL_AI_MAX_BATCH * (size_t)dim, sizeof(float));
  s->bxb = (float*)calloc((size_t)PPL_AI_MAX_BATCH * (size_t)dim, sizeof(float));
  s->bxb2 = (float*)calloc((size_t)PPL_AI_MAX_BATCH * (size_t)dim, sizeof(float));
  s->bhb = (float*)calloc((size_t)PPL_AI_MAX_BATCH * (size_t)hdim, sizeof(float));
  s->bhb2 = (float*)calloc((size_t)PPL_AI_MAX_BATCH * (size_t)hdim, sizeof(float));
  s->bq = (float*)calloc((size_t)PPL_AI_MAX_BATCH * (size_t)dim, sizeof(float));
  s->bk = (float*)calloc((size_t)PPL_AI_MAX_BATCH * (size_t)kv_dim, sizeof(float));
  s->bv = (float*)calloc((size_t)PPL_AI_MAX_BATCH * (size_t)kv_dim, sizeof(float));
  s->blogits = (float*)calloc((size_t)PPL_AI_MAX_BATCH * (size_t)hdr.vocab_size, sizeof(float));
  g_ppl_ai.ngram_tab = (PplNgramSlot*)calloc(PPL_NGRAM_TABLE_SIZE, sizeof(PplNgramSlot));
  g_ppl_ai.spec_enabled = ppl_ai_is_quantized(hdr.quant_type);
  g_ppl_ai.out_cap = 32768;
  g_ppl_ai.out_buf = (char*)malloc(g_ppl_ai.out_cap);
  g_ppl_ai.cached_tokens = (int*)calloc(hdr.seq_len, sizeof(int));
  g_ppl_ai.cached_len = 0;
  size_t snap_cap = (size_t)hdr.n_layers * (size_t)PPL_AI_SNAP_MAX_TOK * (size_t)kv_dim;
  for (int si = 0; si < PPL_AI_SNAP_SLOTS; si++) {
    g_ppl_ai.snap_len[si] = 0;
    g_ppl_ai.snap_used_seq[si] = 0;
    g_ppl_ai.snap_k[si] = (uint16_t*)calloc(snap_cap, sizeof(uint16_t));
    g_ppl_ai.snap_v[si] = (uint16_t*)calloc(snap_cap, sizeof(uint16_t));
  }
  g_ppl_ai.snap_clock = 0;
  g_ppl_ai.kv_snap_hits = 0;
  g_ppl_ai.kv_prefix_reused_tokens = 0;

  /* Pré-computa frequências inversas do RoPE uma única vez no load */
  int rope_half = (int)(head_size / 2);
  g_ppl_ai.rope_half = rope_half;
  g_ppl_ai.rope_inv_freq = (float*)malloc((size_t)rope_half * sizeof(float));
  g_ppl_ai.rope_cos = (float*)malloc((size_t)rope_half * sizeof(float));
  g_ppl_ai.rope_sin = (float*)malloc((size_t)rope_half * sizeof(float));
  if (g_ppl_ai.rope_inv_freq) {
    float rtheta = hdr.rope_theta > 0.0f ? hdr.rope_theta : 10000.0f;
    for (int i = 0; i < rope_half; i++) {
      g_ppl_ai.rope_inv_freq[i] = 1.0f / powf(rtheta, (float)(2 * i) / (float)head_size);
    }
  }

  if (!s->x || !s->xb || !s->xb2 || !s->hb || !s->hb2 || !s->q || !s->k || !s->v ||
      !s->att || !s->logits || !s->key_cache || !s->value_cache || !g_ppl_ai.out_buf) {
    ppl_ai_free_ctx_locked();
    pthread_mutex_unlock(&g_ppl_ai_mtx);
    return false;
  }

  long cpus = sysconf(_SC_NPROCESSORS_ONLN);
  int logical = (cpus > 1) ? (int)(cpus > PPL_AI_MAX_THREADS ? PPL_AI_MAX_THREADS : cpus) : 1;
  int phys = ppl_ai_detect_physical_cores(logical);
  if (phys > logical) phys = logical;
  if (phys < 1) phys = 1;
  g_ppl_ai.logical_cores = logical;
  g_ppl_ai.phys_cores = phys;
  /* Padrão Balanceado: usa núcleos FÍSICOS reais (elimina briga de HyperThreading 100% CPU!) */
  g_ppl_ai.n_threads = phys;
  g_ppl_ai.inter_token_sleep_us = 0;
  snprintf(g_ppl_ai.profile_name, sizeof(g_ppl_ai.profile_name), "balanced");
  g_ppl_ai.rng_state = (uint64_t)time(NULL) ^ 0x9E3779B97F4A7C15ULL;
  if (g_ppl_ai.rng_state == 0) g_ppl_ai.rng_state = 123456789ULL;

  ppl_ai_build_quantum_vocab_locked();

  pthread_mutex_unlock(&g_ppl_ai_mtx);
  return true;
}

static void ppl_ai_unload_model(void) {
  pthread_mutex_lock(&g_ppl_ai_mtx);
  ppl_ai_free_ctx_locked();
  pthread_mutex_unlock(&g_ppl_ai_mtx);
}

static bool ppl_ai_is_loaded(void) {
  return g_ppl_ai.loaded;
}

static double ppl_ai_last_tps(void) {
  return g_ppl_ai.last_tps;
}

static bool ppl_ai_set_threads(uint64_t n) {
  pthread_mutex_lock(&g_ppl_ai_mtx);
  if (!g_ppl_ai.loaded) { pthread_mutex_unlock(&g_ppl_ai_mtx); return false; }
  int nt = (int)n;
  if (nt < 1) nt = 1;
  int lim = g_ppl_ai.logical_cores > 0 ? g_ppl_ai.logical_cores : PPL_AI_MAX_THREADS;
  if (nt > lim) nt = lim;
  g_ppl_ai.n_threads = nt;
  pthread_mutex_unlock(&g_ppl_ai_mtx);
  return true;
}

static bool ppl_ai_set_quantum_prune(bool enabled) {
  pthread_mutex_lock(&g_ppl_ai_mtx);
  if (!g_ppl_ai.loaded) { pthread_mutex_unlock(&g_ppl_ai_mtx); return false; }
  g_ppl_ai.quantum_prune = enabled && (g_ppl_ai.active_vocab_ids != NULL && g_ppl_ai.active_vocab_count > 0);
  pthread_mutex_unlock(&g_ppl_ai_mtx);
  return g_ppl_ai.quantum_prune;
}

static const char* ppl_ai_set_sampling(double repeat_penalty, double freq_penalty, double presence_penalty, double min_p, uint64_t top_k) {
  pthread_mutex_lock(&g_ppl_ai_mtx);
  float rp = (float)repeat_penalty;
  float fp = (float)freq_penalty;
  float pp = (float)presence_penalty;
  float mp = (float)min_p;
  int tk = (int)top_k;
  if (rp < 1.0f) rp = 1.0f;
  if (rp > 1.5f) rp = 1.5f;
  if (fp < 0.0f) fp = 0.0f;
  if (fp > 1.0f) fp = 1.0f;
  if (pp < 0.0f) pp = 0.0f;
  if (pp > 1.0f) pp = 1.0f;
  if (mp < 0.0f) mp = 0.0f;
  if (mp > 0.5f) mp = 0.5f;
  if (tk < 1) tk = 1;
  if (tk > 64) tk = 64;
  g_ppl_ai.cfg_repeat_penalty = rp;
  g_ppl_ai.cfg_freq_penalty = fp;
  g_ppl_ai.cfg_presence_penalty = pp;
  g_ppl_ai.cfg_min_p = mp;
  g_ppl_ai.cfg_top_k = tk;
  snprintf(
    g_ppl_ai.info_buf, sizeof(g_ppl_ai.info_buf),
    "{\"ok\":true,\"repeat_penalty\":%.3f,\"freq_penalty\":%.3f,\"presence_penalty\":%.3f,\"min_p\":%.3f,\"top_k\":%d,\"window\":%d}",
    rp, fp, pp, mp, tk, PPL_AI_RECENT_CAP
  );
  pthread_mutex_unlock(&g_ppl_ai_mtx);
  return g_ppl_ai.info_buf;
}

static const char* ppl_ai_set_profile(const char* mode) {
  pthread_mutex_lock(&g_ppl_ai_mtx);
  if (!g_ppl_ai.loaded) {
    pthread_mutex_unlock(&g_ppl_ai_mtx);
    return "{\"ok\":false,\"error\":\"not_loaded\"}";
  }
  const char* m = (mode && *mode) ? mode : "balanced";
  int phys = g_ppl_ai.phys_cores > 0 ? g_ppl_ai.phys_cores : 2;
  int logical = g_ppl_ai.logical_cores > 0 ? g_ppl_ai.logical_cores : phys;
  bool can_prune = (g_ppl_ai.active_vocab_ids != NULL && g_ppl_ai.active_vocab_count > 0);

  if (strcmp(m, "eco") == 0) {
    g_ppl_ai.n_threads = 1;
    g_ppl_ai.inter_token_sleep_us = 18000;
    g_ppl_ai.quantum_prune = can_prune;
    snprintf(g_ppl_ai.profile_name, sizeof(g_ppl_ai.profile_name), "eco");
  } else if (strcmp(m, "turbo") == 0) {
#ifdef __ANDROID__
    /* Em SoCs ARM64 big.LITTLE, usar apenas os núcleos físicos grandes (phys=4) evita barreira travada nos cores LITTLE! */
    g_ppl_ai.n_threads = phys;
#else
    /* Benchmark real em Broadwell AVX2 (i5-5200U 2C/4T): usar todas as threads lógicas (4T) rendeu +18.8% TPS em Q8_4 */
    g_ppl_ai.n_threads = logical;
#endif
    g_ppl_ai.inter_token_sleep_us = 0;
    g_ppl_ai.quantum_prune = can_prune;
    snprintf(g_ppl_ai.profile_name, sizeof(g_ppl_ai.profile_name), "turbo");
  } else if (strcmp(m, "hybrid") == 0) {
    g_ppl_ai.n_threads = phys;
    g_ppl_ai.inter_token_sleep_us = 4000;
    g_ppl_ai.quantum_prune = can_prune;
    snprintf(g_ppl_ai.profile_name, sizeof(g_ppl_ai.profile_name), "hybrid");
  } else {
    g_ppl_ai.n_threads = phys;
    g_ppl_ai.inter_token_sleep_us = 0;
    g_ppl_ai.quantum_prune = can_prune;
    snprintf(g_ppl_ai.profile_name, sizeof(g_ppl_ai.profile_name), "balanced");
  }
  snprintf(
    g_ppl_ai.info_buf, sizeof(g_ppl_ai.info_buf),
    "{\"ok\":true,\"profile\":\"%s\",\"threads\":%d,\"phys_cores\":%d,\"logical_cores\":%d,\"inter_token_sleep_us\":%d,\"quantum_prune\":%s,\"active_vocab\":%u,\"vocab\":%u}",
    g_ppl_ai.profile_name, g_ppl_ai.n_threads, g_ppl_ai.phys_cores, g_ppl_ai.logical_cores,
    g_ppl_ai.inter_token_sleep_us, g_ppl_ai.quantum_prune ? "true" : "false",
    g_ppl_ai.active_vocab_count, g_ppl_ai.hdr.vocab_size
  );
  pthread_mutex_unlock(&g_ppl_ai_mtx);
  return g_ppl_ai.info_buf;
}

/* Telemetria binária zero-copy (10 x float64 = 80 bytes sem JSON.stringify/parse!) */
static void ppl_ai_fill_telemetry_bin(double out[10]) {
  out[0] = g_ppl_ai.loaded ? 1.0 : 0.0;
  out[1] = (double)g_ppl_ai.n_threads;
  out[2] = (double)g_ppl_ai.phys_cores;
  out[3] = (double)g_ppl_ai.logical_cores;
  out[4] = g_ppl_ai.last_tps;
  out[5] = (double)g_ppl_ai.total_tokens_gen;
  out[6] = (double)g_ppl_ai.qprune_hits;
  out[7] = (double)g_ppl_ai.spec_accepted;
  out[8] = (double)g_ppl_ai.spec_drafted;
  out[9] = (double)g_ppl_ai.batch_prefill_tokens;
}

static const char* ppl_ai_model_info(void) {
  pthread_mutex_lock(&g_ppl_ai_mtx);
  if (!g_ppl_ai.loaded) {
    snprintf(g_ppl_ai.info_buf, sizeof(g_ppl_ai.info_buf), "{\"loaded\":false}");
    pthread_mutex_unlock(&g_ppl_ai_mtx);
    return g_ppl_ai.info_buf;
  }
  PplAiHeader* h = &g_ppl_ai.hdr;
  char safe_name[33];
  memcpy(safe_name, h->name, 32);
  safe_name[32] = '\0';
  for (int i = 0; safe_name[i]; i++) {
    if (safe_name[i] == '"' || safe_name[i] == '\\') safe_name[i] = '_';
  }
  snprintf(
    g_ppl_ai.info_buf,
    sizeof(g_ppl_ai.info_buf),
    "{\"loaded\":true,\"name\":\"%s\",\"quant\":\"%s\",\"dim\":%u,\"hidden_dim\":%u,\"layers\":%u,\"heads\":%u,\"kv_heads\":%u,\"vocab\":%u,\"active_vocab\":%u,\"seq_len\":%u,\"shared_cls\":%s,\"verified\":%s,\"kv_fp16\":true,\"kv_snap_hits\":%llu,\"kv_reused_toks\":%llu,\"file_mb\":%.2f,\"threads\":%d,\"phys_cores\":%d,\"logical_cores\":%d,\"profile\":\"%s\",\"quantum_prune\":%s,\"qprune_hits\":%llu,\"qprune_fallbacks\":%llu,\"spec_enabled\":%s,\"spec_accepted\":%llu,\"spec_drafted\":%llu,\"batch_prefill_tokens\":%llu,\"last_tps\":%.2f,\"total_tokens\":%llu}",
    safe_name,
    h->quant_type == PPL_AI_QUANT_MIXED ? "Q8_4" : (h->quant_type == PPL_AI_QUANT_Q4_0 ? "Q4_0" : (h->quant_type == PPL_AI_QUANT_Q8_0 ? "Q8_0" : "F32")),
    h->dim, h->hidden_dim, h->n_layers, h->n_heads, h->n_kv_heads, h->vocab_size,
    g_ppl_ai.active_vocab_count,
    h->seq_len,
    h->shared_classifier ? "true" : "false",
    g_ppl_ai.integrity_verified ? "true" : "false",
    (unsigned long long)g_ppl_ai.kv_snap_hits,
    (unsigned long long)g_ppl_ai.kv_prefix_reused_tokens,
    (double)g_ppl_ai.file_size / (1024.0 * 1024.0),
    g_ppl_ai.n_threads,
    g_ppl_ai.phys_cores,
    g_ppl_ai.logical_cores,
    g_ppl_ai.profile_name[0] ? g_ppl_ai.profile_name : "balanced",
    g_ppl_ai.quantum_prune ? "true" : "false",
    (unsigned long long)g_ppl_ai.qprune_hits,
    (unsigned long long)g_ppl_ai.qprune_fallbacks,
    g_ppl_ai.spec_enabled ? "true" : "false",
    (unsigned long long)g_ppl_ai.spec_accepted,
    (unsigned long long)g_ppl_ai.spec_drafted,
    (unsigned long long)g_ppl_ai.batch_prefill_tokens,
    g_ppl_ai.last_tps,
    (unsigned long long)g_ppl_ai.total_tokens_gen
  );
  pthread_mutex_unlock(&g_ppl_ai_mtx);
  return g_ppl_ai.info_buf;
}

/* PPL-QuantumLM Subespaço Ativo Exato: pula tokens CJK/não-latinos com 100% de precisão em PT-BR/EN/ES/DE/FR/IT (Q4_0, Q8_0 e Q8_4)! */
static bool ppl_ai_wcls_quantum_forward(PplAiRunState* s, int dim, uint32_t qt, int nt) {
  uint32_t base_qt = ppl_ai_base_qt(qt);
  if (!g_ppl_ai.quantum_prune || !g_ppl_ai.active_vocab_ids || g_ppl_ai.active_vocab_count < 256 ||
      g_ppl_ai.prompt_has_non_latin || (base_qt != PPL_AI_QUANT_Q4_0 && base_qt != PPL_AI_QUANT_Q8_0)) {
    return false;
  }
  const PplXQuantBlock* xq = ppl_ai_prepare_xq(s->x, dim, base_qt);
  uint32_t active_qt = (base_qt == PPL_AI_QUANT_Q4_0) ? PPL_AI_QUANT_Q4_ACTIVE : PPL_AI_QUANT_Q8_ACTIVE;
  ppl_ai_matmul_core_ex(
    s->logits, s->x, xq, g_ppl_ai.wcls, g_ppl_ai.active_vocab_ids,
    dim, (int)g_ppl_ai.active_vocab_count, active_qt, nt
  );
  g_ppl_ai.last_wcls_sparse = true;
  g_ppl_ai.qprune_hits++;
  return true;
}

/* Forward pass de 1 token no Transformer (compute_logits=false pula wcls durante prefill!) */
static float* ppl_ai_forward(int token, int pos, bool compute_logits) {
  PplAiHeader* h = &g_ppl_ai.hdr;
  PplAiRunState* s = &g_ppl_ai.state;
  int dim = (int)h->dim;
  int hdim = (int)h->hidden_dim;
  int n_heads = (int)h->n_heads;
  int n_kv_heads = (int)h->n_kv_heads;
  int head_size = dim / n_heads;
  int kv_dim = head_size * n_kv_heads;
  int kv_mul = n_heads / n_kv_heads;
  int seq_len = (int)h->seq_len;
  uint32_t qt = h->quant_type;
  uint32_t att_qt = ppl_ai_base_qt(qt);
  int nt = g_ppl_ai.n_threads;
  bool has_bias = (h->flags & PPL_AI_FLAG_QKV_BIAS) != 0;
  float eps = h->rms_eps > 0.0f ? h->rms_eps : 1e-5f;

  if (token < 0 || (uint32_t)token >= h->vocab_size) token = 0;
  ppl_ai_dequant_row(s->x, g_ppl_ai.token_emb, token, dim, att_qt);

  /* Calcula cos/sin do RoPE UMA única vez para este pos (392x menos chamadas!) */
  int half = head_size / 2;
  float* rcos = g_ppl_ai.rope_cos;
  float* rsin = g_ppl_ai.rope_sin;
  if (rcos && rsin && g_ppl_ai.rope_inv_freq && g_ppl_ai.rope_half == half) {
    float fpos = (float)pos;
    for (int i = 0; i < half; i++) {
      float val = fpos * g_ppl_ai.rope_inv_freq[i];
      rcos[i] = cosf(val);
      rsin[i] = sinf(val);
    }
  }

  bool rope_neox = (h->flags & PPL_AI_FLAG_ROPE_NEOX) != 0;
  float inv_sqrt_hs = 1.0f / sqrtf((float)head_size);

  for (uint32_t l = 0; l < h->n_layers; l++) {
    uint32_t ffn_qt = ppl_ai_ffn_qt(qt, l, h->n_layers);
    PplAiLayerWeights* lw = &g_ppl_ai.layers[l];
    ppl_ai_rmsnorm(s->xb, s->x, lw->rms_att, dim, eps);

    /* Quantiza s->xb UMA única vez e reutiliza em Q, K e V! */
    const PplXQuantBlock* xq_att = ppl_ai_prepare_xq(s->xb, dim, att_qt);
    ppl_ai_matmul_core(s->q, s->xb, xq_att, lw->wq, dim, dim, att_qt, nt);
    ppl_ai_matmul_core(s->k, s->xb, xq_att, lw->wk, dim, kv_dim, att_qt, nt);
    ppl_ai_matmul_core(s->v, s->xb, xq_att, lw->wv, dim, kv_dim, att_qt, nt);

    if (has_bias) {
      for (int i = 0; i < dim; i++) s->q[i] += lw->bq[i];
      for (int i = 0; i < kv_dim; i++) s->k[i] += lw->bk[i];
      for (int i = 0; i < kv_dim; i++) s->v[i] += lw->bv[i];
    }

    /* RoPE usando tabela cos/sin pré-calculada para pos */
    if (rope_neox) {
      for (int hd = 0; hd < n_heads; hd++) {
        float* qh = s->q + hd * head_size;
        for (int i = 0; i < half; i++) {
          float fcr = rcos[i], fci = rsin[i];
          float v0 = qh[i], v1 = qh[i + half];
          qh[i] = v0 * fcr - v1 * fci;
          qh[i + half] = v0 * fci + v1 * fcr;
        }
      }
      for (int hd = 0; hd < n_kv_heads; hd++) {
        float* kh = s->k + hd * head_size;
        for (int i = 0; i < half; i++) {
          float fcr = rcos[i], fci = rsin[i];
          float k0 = kh[i], k1 = kh[i + half];
          kh[i] = k0 * fcr - k1 * fci;
          kh[i + half] = k0 * fci + k1 * fcr;
        }
      }
    } else {
      for (int i = 0; i < dim; i += 2) {
        int hi = (i % head_size) >> 1;
        float fcr = rcos[hi], fci = rsin[hi];
        float v0 = s->q[i], v1 = s->q[i + 1];
        s->q[i] = v0 * fcr - v1 * fci;
        s->q[i + 1] = v0 * fci + v1 * fcr;
        if (i < kv_dim) {
          float k0 = s->k[i], k1 = s->k[i + 1];
          s->k[i] = k0 * fcr - k1 * fci;
          s->k[i + 1] = k0 * fci + k1 * fcr;
        }
      }
    }

    /* Salva K, V no KV-cache FP16 (F16C AVX2) */
    size_t loff = (size_t)l * (size_t)seq_len * (size_t)kv_dim;
    uint16_t* kcache_row = s->key_cache + loff + (size_t)pos * (size_t)kv_dim;
    uint16_t* vcache_row = s->value_cache + loff + (size_t)pos * (size_t)kv_dim;
    ppl_kv_store_f16(kcache_row, s->k, kv_dim);
    ppl_kv_store_f16(vcache_row, s->v, kv_dim);

    /* Multi-head / Grouped-Query Attention FP16 com AVX2 + F16C FMA */
    for (int hd = 0; hd < n_heads; hd++) {
      float* qh = s->q + hd * head_size;
      float* att = s->att + (size_t)hd * (size_t)seq_len;
      int kv_h = hd / kv_mul;
      for (int t = 0; t <= pos; t++) {
        const uint16_t* kh = s->key_cache + loff + (size_t)t * (size_t)kv_dim + kv_h * head_size;
        float score = 0.0f;
#if defined(__AVX2__) && defined(__F16C__)
        __m256 vsum = _mm256_setzero_ps();
        int i = 0;
        for (; i + 7 < head_size; i += 8) {
          __m256 vk = _mm256_cvtph_ps(_mm_loadu_si128((const __m128i*)(kh + i)));
          vsum = _mm256_fmadd_ps(_mm256_loadu_ps(qh + i), vk, vsum);
        }
        score = ppl_hsum256_ps(vsum);
        for (; i < head_size; i++) score += qh[i] * ppl_f16_to_f32_scalar(kh[i]);
#else
        for (int i = 0; i < head_size; i++) score += qh[i] * ppl_f16_to_f32_scalar(kh[i]);
#endif
        att[t] = score * inv_sqrt_hs;
      }
      ppl_ai_softmax(att, pos + 1);
      float* xbh = s->xb + hd * head_size;
      memset(xbh, 0, (size_t)head_size * sizeof(float));
      for (int t = 0; t <= pos; t++) {
        const uint16_t* vh = s->value_cache + loff + (size_t)t * (size_t)kv_dim + kv_h * head_size;
        float a = att[t];
#if defined(__AVX2__) && defined(__F16C__)
        __m256 va = _mm256_set1_ps(a);
        int i = 0;
        for (; i + 7 < head_size; i += 8) {
          __m256 vv = _mm256_cvtph_ps(_mm_loadu_si128((const __m128i*)(vh + i)));
          __m256 cur = _mm256_loadu_ps(xbh + i);
          cur = _mm256_fmadd_ps(va, vv, cur);
          _mm256_storeu_ps(xbh + i, cur);
        }
        for (; i < head_size; i++) xbh[i] += a * ppl_f16_to_f32_scalar(vh[i]);
#else
        for (int i = 0; i < head_size; i++) xbh[i] += a * ppl_f16_to_f32_scalar(vh[i]);
#endif
      }
    }

    /* Projeção de saída + conexão residual */
    ppl_ai_matmul(s->xb2, s->xb, lw->wo, dim, dim, att_qt, nt);
    for (int i = 0; i < dim; i++) s->x[i] += s->xb2[i];

    /* FFN SwiGLU: quantiza s->xb UMA única vez e reutiliza em W1 e W3 + SiLU AVX2! */
    ppl_ai_rmsnorm(s->xb, s->x, lw->rms_ffn, dim, eps);
    const PplXQuantBlock* xq_ffn = ppl_ai_prepare_xq(s->xb, dim, ffn_qt);
    ppl_ai_matmul_core(s->hb, s->xb, xq_ffn, lw->w1, dim, hdim, ffn_qt, nt);
    ppl_ai_matmul_core(s->hb2, s->xb, xq_ffn, lw->w3, dim, hdim, ffn_qt, nt);
    ppl_ai_swiglu_fast(s->hb, s->hb2, hdim);
    ppl_ai_matmul(s->xb, s->hb, lw->w2, hdim, dim, ffn_qt, nt);
    for (int i = 0; i < dim; i++) s->x[i] += s->xb[i];
  }

  if (!compute_logits) {
    return NULL;
  }
  ppl_ai_rmsnorm(s->x, s->x, g_ppl_ai.rms_final, dim, eps);
  g_ppl_ai.last_wcls_sparse = false;
  if (!ppl_ai_wcls_quantum_forward(s, dim, att_qt, nt)) {
    ppl_ai_matmul(s->logits, s->x, g_ppl_ai.wcls, dim, (int)h->vocab_size, att_qt, nt);
  }
  return s->logits;
}

/* Forward pass em LOTE (B=2..8 tokens simultâneos — lê cada peso Q4_0, Q8_0 ou Q8_4 1 ÚNICA VEZ da RAM!)
 * Acelera o Prefill em ~3x-5x e verifica 1..3 tokens especulativos (PPL-SpecDec) em 1 passada! */
static float* ppl_ai_forward_batch(const int* tokens, int start_pos, int B, bool compute_logits) {
  PplAiHeader* h = &g_ppl_ai.hdr;
  PplAiRunState* s = &g_ppl_ai.state;
  if (B <= 1 || B > PPL_AI_MAX_BATCH || !ppl_ai_is_quantized(h->quant_type) || !s->bx || !s->blogits) {
    float* last_l = NULL;
    for (int k = 0; k < B; k++) {
      last_l = ppl_ai_forward(tokens[k], start_pos + k, compute_logits);
      if (compute_logits && last_l && s->blogits) {
        memcpy(s->blogits + (size_t)k * (size_t)h->vocab_size, last_l, (size_t)h->vocab_size * sizeof(float));
      }
    }
    return compute_logits ? s->blogits : NULL;
  }

  int dim = (int)h->dim;
  int hdim = (int)h->hidden_dim;
  int n_heads = (int)h->n_heads;
  int n_kv_heads = (int)h->n_kv_heads;
  int head_size = dim / n_heads;
  int kv_dim = head_size * n_kv_heads;
  int kv_mul = n_heads / n_kv_heads;
  int seq_len = (int)h->seq_len;
  uint32_t qt = h->quant_type;
  uint32_t att_qt = ppl_ai_base_qt(qt);
  uint32_t att_batch_qt = (att_qt == PPL_AI_QUANT_Q4_0) ? PPL_AI_QUANT_Q4_BATCH : PPL_AI_QUANT_Q8_BATCH;
  uint32_t active_batch_qt = (att_qt == PPL_AI_QUANT_Q4_0) ? PPL_AI_QUANT_Q4_ACTIVE_BATCH : PPL_AI_QUANT_Q8_ACTIVE_BATCH;
  int nt = g_ppl_ai.n_threads;
  bool has_bias = (h->flags & PPL_AI_FLAG_QKV_BIAS) != 0;
  bool rope_neox = (h->flags & PPL_AI_FLAG_ROPE_NEOX) != 0;
  float eps = h->rms_eps > 0.0f ? h->rms_eps : 1e-5f;
  float inv_sqrt_hs = 1.0f / sqrtf((float)head_size);
  int half = head_size / 2;

  /* 1. Dequantiza embeddings dos B tokens e pré-calcula cos/sin do RoPE para start_pos..start_pos+B-1 */
  float b_rcos[PPL_AI_MAX_BATCH][128];
  float b_rsin[PPL_AI_MAX_BATCH][128];
  for (int k = 0; k < B; k++) {
    int tok = tokens[k];
    if (tok < 0 || (uint32_t)tok >= h->vocab_size) tok = 0;
    ppl_ai_dequant_row(s->bx + (size_t)k * (size_t)dim, g_ppl_ai.token_emb, tok, dim, att_qt);
    if (g_ppl_ai.rope_inv_freq && half <= 128) {
      float fpos = (float)(start_pos + k);
      for (int i = 0; i < half; i++) {
        float val = fpos * g_ppl_ai.rope_inv_freq[i];
        b_rcos[k][i] = cosf(val);
        b_rsin[k][i] = sinf(val);
      }
    }
  }

  for (uint32_t l = 0; l < h->n_layers; l++) {
    uint32_t ffn_qt = ppl_ai_ffn_qt(qt, l, h->n_layers);
    uint32_t ffn_batch_qt = (ffn_qt == PPL_AI_QUANT_Q4_0) ? PPL_AI_QUANT_Q4_BATCH : PPL_AI_QUANT_Q8_BATCH;
    PplAiLayerWeights* lw = &g_ppl_ai.layers[l];
    for (int k = 0; k < B; k++) {
      ppl_ai_rmsnorm(s->bxb + (size_t)k * (size_t)dim, s->bx + (size_t)k * (size_t)dim, lw->rms_att, dim, eps);
    }

    const PplXQuantBlock* xq_att = ppl_ai_prepare_xq_batch(s->bxb, dim, B, att_qt);
    ppl_ai_matmul_core_batch(s->bq, s->bxb, xq_att, lw->wq, NULL, dim, dim, B, dim, att_batch_qt, nt);
    ppl_ai_matmul_core_batch(s->bk, s->bxb, xq_att, lw->wk, NULL, dim, kv_dim, B, kv_dim, att_batch_qt, nt);
    ppl_ai_matmul_core_batch(s->bv, s->bxb, xq_att, lw->wv, NULL, dim, kv_dim, B, kv_dim, att_batch_qt, nt);

    size_t loff = (size_t)l * (size_t)seq_len * (size_t)kv_dim;
    for (int k = 0; k < B; k++) {
      int pos = start_pos + k;
      float* qk = s->bq + (size_t)k * (size_t)dim;
      float* kk = s->bk + (size_t)k * (size_t)kv_dim;
      float* vk = s->bv + (size_t)k * (size_t)kv_dim;
      if (has_bias) {
        for (int i = 0; i < dim; i++) qk[i] += lw->bq[i];
        for (int i = 0; i < kv_dim; i++) kk[i] += lw->bk[i];
        for (int i = 0; i < kv_dim; i++) vk[i] += lw->bv[i];
      }
      if (rope_neox) {
        for (int hd = 0; hd < n_heads; hd++) {
          float* qh = qk + hd * head_size;
          for (int i = 0; i < half; i++) {
            float fcr = b_rcos[k][i], fci = b_rsin[k][i];
            float v0 = qh[i], v1 = qh[i + half];
            qh[i] = v0 * fcr - v1 * fci;
            qh[i + half] = v0 * fci + v1 * fcr;
          }
        }
        for (int hd = 0; hd < n_kv_heads; hd++) {
          float* kh = kk + hd * head_size;
          for (int i = 0; i < half; i++) {
            float fcr = b_rcos[k][i], fci = b_rsin[k][i];
            float k0 = kh[i], k1 = kh[i + half];
            kh[i] = k0 * fcr - k1 * fci;
            kh[i + half] = k0 * fci + k1 * fcr;
          }
        }
      } else {
        for (int i = 0; i < dim; i += 2) {
          int hi = (i % head_size) >> 1;
          float fcr = b_rcos[k][hi], fci = b_rsin[k][hi];
          float v0 = qk[i], v1 = qk[i + 1];
          qk[i] = v0 * fcr - v1 * fci;
          qk[i + 1] = v0 * fci + v1 * fcr;
          if (i < kv_dim) {
            float k0 = kk[i], k1 = kk[i + 1];
            kk[i] = k0 * fcr - k1 * fci;
            kk[i + 1] = k0 * fci + k1 * fcr;
          }
        }
      }
      /* Grava K, V no KV-cache FP16 na posição causal pos */
      ppl_kv_store_f16(s->key_cache + loff + (size_t)pos * (size_t)kv_dim, kk, kv_dim);
      ppl_kv_store_f16(s->value_cache + loff + (size_t)pos * (size_t)kv_dim, vk, kv_dim);

      /* Atenção causal (posições 0 .. pos) FP16 com AVX2 + F16C FMA */
      float* xbk = s->bxb + (size_t)k * (size_t)dim;
      for (int hd = 0; hd < n_heads; hd++) {
        float* qh = qk + hd * head_size;
        float* att = s->att + (size_t)hd * (size_t)seq_len;
        int kv_h = hd / kv_mul;
        for (int t = 0; t <= pos; t++) {
          const uint16_t* kh = s->key_cache + loff + (size_t)t * (size_t)kv_dim + kv_h * head_size;
          float score = 0.0f;
#if defined(__AVX2__) && defined(__F16C__)
          __m256 vsum = _mm256_setzero_ps();
          int i = 0;
          for (; i + 7 < head_size; i += 8) {
            __m256 vk = _mm256_cvtph_ps(_mm_loadu_si128((const __m128i*)(kh + i)));
            vsum = _mm256_fmadd_ps(_mm256_loadu_ps(qh + i), vk, vsum);
          }
          score = ppl_hsum256_ps(vsum);
          for (; i < head_size; i++) score += qh[i] * ppl_f16_to_f32_scalar(kh[i]);
#else
          for (int i = 0; i < head_size; i++) score += qh[i] * ppl_f16_to_f32_scalar(kh[i]);
#endif
          att[t] = score * inv_sqrt_hs;
        }
        ppl_ai_softmax(att, pos + 1);
        float* xbh = xbk + hd * head_size;
        memset(xbh, 0, (size_t)head_size * sizeof(float));
        for (int t = 0; t <= pos; t++) {
          const uint16_t* vh = s->value_cache + loff + (size_t)t * (size_t)kv_dim + kv_h * head_size;
          float a = att[t];
#if defined(__AVX2__) && defined(__F16C__)
          __m256 va = _mm256_set1_ps(a);
          int i = 0;
          for (; i + 7 < head_size; i += 8) {
            __m256 vv = _mm256_cvtph_ps(_mm_loadu_si128((const __m128i*)(vh + i)));
            __m256 cur = _mm256_loadu_ps(xbh + i);
            cur = _mm256_fmadd_ps(va, vv, cur);
            _mm256_storeu_ps(xbh + i, cur);
          }
          for (; i < head_size; i++) xbh[i] += a * ppl_f16_to_f32_scalar(vh[i]);
#else
          for (int i = 0; i < head_size; i++) xbh[i] += a * ppl_f16_to_f32_scalar(vh[i]);
#endif
        }
      }
    }

    /* Projeção de saída Wo em lote + residual */
    const PplXQuantBlock* xq_wo = ppl_ai_prepare_xq_batch(s->bxb, dim, B, att_qt);
    ppl_ai_matmul_core_batch(s->bxb2, s->bxb, xq_wo, lw->wo, NULL, dim, dim, B, dim, att_batch_qt, nt);
    for (int i = 0; i < B * dim; i++) s->bx[i] += s->bxb2[i];

    /* FFN SwiGLU em lote: W1, W3, SiLU AVX2 e W2 lendo pesos 1 ÚNICA VEZ para os B tokens! */
    for (int k = 0; k < B; k++) {
      ppl_ai_rmsnorm(s->bxb + (size_t)k * (size_t)dim, s->bx + (size_t)k * (size_t)dim, lw->rms_ffn, dim, eps);
    }
    const PplXQuantBlock* xq_ffn = ppl_ai_prepare_xq_batch(s->bxb, dim, B, ffn_qt);
    ppl_ai_matmul_core_batch(s->bhb, s->bxb, xq_ffn, lw->w1, NULL, dim, hdim, B, hdim, ffn_batch_qt, nt);
    ppl_ai_matmul_core_batch(s->bhb2, s->bxb, xq_ffn, lw->w3, NULL, dim, hdim, B, hdim, ffn_batch_qt, nt);
    ppl_ai_swiglu_fast(s->bhb, s->bhb2, B * hdim);
    const PplXQuantBlock* xq_w2 = ppl_ai_prepare_xq_batch(s->bhb, hdim, B, ffn_qt);
    ppl_ai_matmul_core_batch(s->bxb, s->bhb, xq_w2, lw->w2, NULL, hdim, dim, B, dim, ffn_batch_qt, nt);
    for (int i = 0; i < B * dim; i++) s->bx[i] += s->bxb[i];
  }

  if (!compute_logits) return NULL;

  for (int k = 0; k < B; k++) {
    ppl_ai_rmsnorm(s->bx + (size_t)k * (size_t)dim, s->bx + (size_t)k * (size_t)dim, g_ppl_ai.rms_final, dim, eps);
  }
  const PplXQuantBlock* xq_cls = ppl_ai_prepare_xq_batch(s->bx, dim, B, att_qt);
  if (g_ppl_ai.quantum_prune && g_ppl_ai.active_vocab_ids && g_ppl_ai.active_vocab_count >= 256 && !g_ppl_ai.prompt_has_non_latin) {
    ppl_ai_matmul_core_batch(
      s->blogits, s->bx, xq_cls, g_ppl_ai.wcls, g_ppl_ai.active_vocab_ids,
      dim, (int)g_ppl_ai.active_vocab_count, B, (int)h->vocab_size, active_batch_qt, nt
    );
    g_ppl_ai.last_wcls_sparse = true;
    g_ppl_ai.qprune_hits += (uint64_t)B;
  } else {
    g_ppl_ai.last_wcls_sparse = false;
    ppl_ai_matmul_core_batch(
      s->blogits, s->bx, xq_cls, g_ppl_ai.wcls, NULL,
      dim, (int)h->vocab_size, B, (int)h->vocab_size, att_batch_qt, nt
    );
  }
  return s->blogits;
}

/* Tokenizador BPE / Greedy Longest-Match com lookup O(1) */
static int ppl_ai_lookup_token(const char* bytes, size_t len) {
  if (!g_ppl_ai.vocab_hash || len == 0) return -1;
  uint64_t hv = 14695981039346656037ULL;
  const uint8_t* bp = (const uint8_t*)bytes;
  for (size_t k = 0; k < len; k++) { hv ^= bp[k]; hv *= 1099511628211ULL; }
  uint32_t mask = g_ppl_ai.vocab_hash_cap - 1;
  uint32_t slot = (uint32_t)(hv & mask);
  while (g_ppl_ai.vocab_hash[slot] != -1) {
    int32_t id = g_ppl_ai.vocab_hash[slot];
    if (g_ppl_ai.vocab_lens[id] == len && memcmp(g_ppl_ai.vocab[id], bp, len) == 0) {
      return (int)id;
    }
    slot = (slot + 1) & mask;
  }
  return -1;
}

/* Classificação UTF-8 para pré-tokenização compatível com Qwen2 / cl100k BPE */
static inline bool ppl_ai_is_special_start(const char* text, size_t len, size_t pos, size_t* out_sp_len, int* out_sp_id) {
  if (pos + 5 >= len || text[pos] != '<' || text[pos + 1] != '|') return false;
  size_t limit = pos + 32;
  if (limit > len) limit = len;
  for (size_t q = pos + 3; q + 1 < limit; q++) {
    if (text[q] == '|' && text[q + 1] == '>') {
      size_t slen = (q + 2) - pos;
      int sid = ppl_ai_lookup_token(text + pos, slen);
      if (sid >= 0) {
        if (out_sp_len) *out_sp_len = slen;
        if (out_sp_id) *out_sp_id = sid;
        return true;
      }
      return false;
    }
  }
  return false;
}

static inline size_t ppl_ai_utf8_char_len(const uint8_t* s, size_t len, size_t pos, uint32_t* out_cp) {
  uint8_t b0 = s[pos];
  if (b0 < 0x80) {
    if (out_cp) *out_cp = b0;
    return 1;
  }
  if ((b0 & 0xE0) == 0xC0 && pos + 1 < len && (s[pos + 1] & 0xC0) == 0x80) {
    if (out_cp) *out_cp = ((uint32_t)(b0 & 0x1F) << 6) | (uint32_t)(s[pos + 1] & 0x3F);
    return 2;
  }
  if ((b0 & 0xF0) == 0xE0 && pos + 2 < len && (s[pos + 1] & 0xC0) == 0x80 && (s[pos + 2] & 0xC0) == 0x80) {
    if (out_cp) *out_cp = ((uint32_t)(b0 & 0x0F) << 12) | ((uint32_t)(s[pos + 1] & 0x3F) << 6) | (uint32_t)(s[pos + 2] & 0x3F);
    return 3;
  }
  if ((b0 & 0xF8) == 0xF0 && pos + 3 < len && (s[pos + 1] & 0xC0) == 0x80 && (s[pos + 2] & 0xC0) == 0x80 && (s[pos + 3] & 0xC0) == 0x80) {
    if (out_cp) *out_cp = ((uint32_t)(b0 & 0x07) << 18) | ((uint32_t)(s[pos + 1] & 0x3F) << 12) | ((uint32_t)(s[pos + 2] & 0x3F) << 6) | (uint32_t)(s[pos + 3] & 0x3F);
    return 4;
  }
  if (out_cp) *out_cp = b0;
  return 1;
}

static inline bool ppl_ai_is_letter_cp(uint32_t cp) {
  if ((cp >= 'A' && cp <= 'Z') || (cp >= 'a' && cp <= 'z')) return true;
  if (cp >= 0x00C0 && cp <= 0x00FF) return (cp != 0x00D7 && cp != 0x00F7);
  if (cp >= 0x0100 && cp <= 0x024F) return true;
  if (cp >= 0x0370 && cp <= 0x1FFF) return true;
  if (cp >= 0x3040 && cp <= 0xD7AF) return true;
  return false;
}

static inline bool ppl_ai_is_ascii_digit(uint8_t b) {
  return (b >= '0' && b <= '9');
}

static inline bool ppl_ai_is_nl(uint8_t b) {
  return (b == '\n' || b == '\r');
}

static inline bool ppl_ai_is_hws(uint8_t b) {
  return (b == ' ' || b == '\t');
}

/* BPE verdadeiro dentro de um pré-token (ordem de merge exata do Qwen2/GPT-2 por menor ID de token) */
static int ppl_ai_bpe_encode_chunk(const char* chunk, size_t clen, int* out_tokens, int n, int max_tokens) {
  if (clen == 0 || n >= max_tokens) return n;
  uint32_t bpe_lim = g_ppl_ai.bpe_max_id;
  bool use_scores = g_ppl_ai.has_vocab_scores;

  /* Fast-path: pré-token inteiro já existe como token regular no vocabulário */
  if (clen <= g_ppl_ai.max_token_len) {
    int direct_id = ppl_ai_lookup_token(chunk, clen);
    if (direct_id >= 0 && (uint32_t)direct_id < bpe_lim) {
      out_tokens[n++] = direct_id;
      return n;
    }
  }

  /* Processa em fatias de até 256 bytes na stack (zero malloc) */
  size_t slice_pos = 0;
  while (slice_pos < clen && n < max_tokens) {
    size_t slen = clen - slice_pos;
    if (slen > 256) slen = 256;
    const char* sptr = chunk + slice_pos;

    uint16_t sym_off[256];
    uint16_t sym_len[256];
    int nsym = (int)slen;
    for (int i = 0; i < nsym; i++) {
      sym_off[i] = (uint16_t)i;
      sym_len[i] = 1;
    }

    while (nsym > 1) {
      int best_i = -1;
      int best_id = 0x7FFFFFFF;
      float best_score = -1e30f;
      for (int i = 0; i < nsym - 1; i++) {
        size_t mlen = (size_t)sym_len[i] + (size_t)sym_len[i + 1];
        if (mlen > g_ppl_ai.max_token_len) continue;
        int mid = ppl_ai_lookup_token(sptr + sym_off[i], mlen);
        if (mid >= 0 && (uint32_t)mid < bpe_lim) {
          if (use_scores) {
            float sc = g_ppl_ai.vocab_scores[mid];
            if (best_i == -1 || sc > best_score) {
              best_i = i;
              best_id = mid;
              best_score = sc;
            }
          } else {
            if (mid < best_id) {
              best_i = i;
              best_id = mid;
            }
          }
        }
      }
      if (best_i < 0) break;
      sym_len[best_i] = (uint16_t)(sym_len[best_i] + sym_len[best_i + 1]);
      for (int j = best_i + 1; j < nsym - 1; j++) {
        sym_off[j] = sym_off[j + 1];
        sym_len[j] = sym_len[j + 1];
      }
      nsym--;
    }

    for (int i = 0; i < nsym && n < max_tokens; i++) {
      int tid = ppl_ai_lookup_token(sptr + sym_off[i], sym_len[i]);
      if (tid >= 0) {
        out_tokens[n++] = tid;
      }
    }
    slice_pos += slen;
  }
  return n;
}

static int ppl_ai_encode(const char* text, int* out_tokens, int max_tokens, bool add_bos) {
  int n = 0;
  if (add_bos && n < max_tokens) {
    out_tokens[n++] = (int)g_ppl_ai.hdr.bos_id;
  }
  if (!text || !*text) return n;
  const uint8_t* u = (const uint8_t*)text;
  size_t len = strlen(text);
  size_t pos = 0;

  while (pos < len && n < max_tokens) {
    /* 1. Tokens especiais (<|im_start|>, <|im_end|>, <|endoftext|>, etc.) SEMPRE intactos! */
    size_t sp_len = 0;
    int sp_id = -1;
    if (ppl_ai_is_special_start(text, len, pos, &sp_len, &sp_id)) {
      out_tokens[n++] = sp_id;
      pos += sp_len;
      continue;
    }

    /* 2. Quebras de linha (\r, \n) — nunca mesclam com palavras seguintes */
    if (ppl_ai_is_nl(u[pos])) {
      size_t end = pos;
      while (end < len && (end - pos) < 8 && ppl_ai_is_nl(u[end])) end++;
      n = ppl_ai_bpe_encode_chunk(text + pos, end - pos, out_tokens, n, max_tokens);
      pos = end;
      continue;
    }

    /* 3. Dígitos individuais (regra \p{N} do Qwen2.5: cada dígito é 1 token próprio) */
    if (ppl_ai_is_ascii_digit(u[pos])) {
      n = ppl_ai_bpe_encode_chunk(text + pos, 1, out_tokens, n, max_tokens);
      pos += 1;
      continue;
    }

    /* 4. Contrações inglesas curtas ('s, 't, 'm, 'd, 're, 've, 'll) */
    if (text[pos] == '\'' && pos + 1 < len) {
      char c1 = text[pos + 1];
      char c1l = (c1 >= 'A' && c1 <= 'Z') ? (char)(c1 + 32) : c1;
      if (c1l == 's' || c1l == 't' || c1l == 'm' || c1l == 'd') {
        n = ppl_ai_bpe_encode_chunk(text + pos, 2, out_tokens, n, max_tokens);
        pos += 2;
        continue;
      }
      if (pos + 2 < len) {
        char c2 = text[pos + 2];
        char c2l = (c2 >= 'A' && c2 <= 'Z') ? (char)(c2 + 32) : c2;
        if ((c1l == 'r' && c2l == 'e') || (c1l == 'v' && c2l == 'e') || (c1l == 'l' && c2l == 'l')) {
          n = ppl_ai_bpe_encode_chunk(text + pos, 3, out_tokens, n, max_tokens);
          pos += 3;
          continue;
        }
      }
    }

    /* 5. Espaço único seguido de palavra ou pontuação, OU sequência de espaços */
    if (ppl_ai_is_hws(u[pos])) {
      if (u[pos] == ' ' && pos + 1 < len && !ppl_ai_is_hws(u[pos + 1]) && !ppl_ai_is_nl(u[pos + 1]) &&
          !ppl_ai_is_ascii_digit(u[pos + 1]) && !ppl_ai_is_special_start(text, len, pos + 1, NULL, NULL)) {
        uint32_t next_cp = 0;
        size_t next_cl = ppl_ai_utf8_char_len(u, len, pos + 1, &next_cp);
        if (ppl_ai_is_letter_cp(next_cp)) {
          /* " " + palavra (ex: " gravidade", " fotossintese", " Brasil") */
          size_t end = pos + 1 + next_cl;
          while (end < len && !ppl_ai_is_special_start(text, len, end, NULL, NULL)) {
            uint32_t cp = 0;
            size_t cl = ppl_ai_utf8_char_len(u, len, end, &cp);
            if (!ppl_ai_is_letter_cp(cp)) break;
            end += cl;
          }
          n = ppl_ai_bpe_encode_chunk(text + pos, end - pos, out_tokens, n, max_tokens);
          pos = end;
          continue;
        } else {
          /* " " + pontuação/símbolos (ex: " (", " —", " ?") */
          size_t end = pos + 1 + next_cl;
          while (end < len && !ppl_ai_is_special_start(text, len, end, NULL, NULL)) {
            if (ppl_ai_is_hws(u[end]) || ppl_ai_is_nl(u[end]) || ppl_ai_is_ascii_digit(u[end])) break;
            uint32_t cp = 0;
            size_t cl = ppl_ai_utf8_char_len(u, len, end, &cp);
            if (ppl_ai_is_letter_cp(cp)) break;
            end += cl;
          }
          n = ppl_ai_bpe_encode_chunk(text + pos, end - pos, out_tokens, n, max_tokens);
          pos = end;
          continue;
        }
      }
      /* Múltiplos espaços/tabs: deixa o último espaço para colar na próxima palavra (regra \s+(?!\S)) */
      size_t end = pos + 1;
      while (end < len && ppl_ai_is_hws(u[end])) end++;
      if (end - pos > 1 && end < len && u[end - 1] == ' ' && !ppl_ai_is_nl(u[end]) &&
          !ppl_ai_is_ascii_digit(u[end]) && !ppl_ai_is_special_start(text, len, end, NULL, NULL)) {
        end--;
      }
      n = ppl_ai_bpe_encode_chunk(text + pos, end - pos, out_tokens, n, max_tokens);
      pos = end;
      continue;
    }

    /* 6. Palavra começando direto em letra (sem espaço anterior) */
    uint32_t cur_cp = 0;
    size_t cur_cl = ppl_ai_utf8_char_len(u, len, pos, &cur_cp);
    if (ppl_ai_is_letter_cp(cur_cp)) {
      size_t end = pos + cur_cl;
      while (end < len && !ppl_ai_is_special_start(text, len, end, NULL, NULL)) {
        uint32_t cp = 0;
        size_t cl = ppl_ai_utf8_char_len(u, len, end, &cp);
        if (!ppl_ai_is_letter_cp(cp)) break;
        end += cl;
      }
      n = ppl_ai_bpe_encode_chunk(text + pos, end - pos, out_tokens, n, max_tokens);
      pos = end;
      continue;
    }

    /* 7. Pontuação / símbolos contíguos (para antes de <|...|>, espaço, letra, dígito ou quebra de linha) */
    size_t end = pos + cur_cl;
    while (end < len && !ppl_ai_is_special_start(text, len, end, NULL, NULL)) {
      if (ppl_ai_is_hws(u[end]) || ppl_ai_is_nl(u[end]) || ppl_ai_is_ascii_digit(u[end])) break;
      uint32_t cp = 0;
      size_t cl = ppl_ai_utf8_char_len(u, len, end, &cp);
      if (ppl_ai_is_letter_cp(cp)) break;
      end += cl;
    }
    n = ppl_ai_bpe_encode_chunk(text + pos, end - pos, out_tokens, n, max_tokens);
    pos = end;
  }
  return n;
}

static uint64_t ppl_ai_token_count(const char* text) {
  pthread_mutex_lock(&g_ppl_ai_mtx);
  if (!g_ppl_ai.loaded || !text) {
    pthread_mutex_unlock(&g_ppl_ai_mtx);
    return 0ULL;
  }
  int cap = (int)g_ppl_ai.hdr.seq_len;
  int* tmp = (int*)malloc((size_t)cap * sizeof(int));
  if (!tmp) {
    pthread_mutex_unlock(&g_ppl_ai_mtx);
    return 0ULL;
  }
  int n = ppl_ai_encode(text, tmp, cap, false);
  free(tmp);
  pthread_mutex_unlock(&g_ppl_ai_mtx);
  return (uint64_t)(n > 0 ? n : 0);
}

typedef struct {
  float prob;
  int index;
} PplProbIdx;

static int ppl_ai_cmp_prob(const void* a, const void* b) {
  float pa = ((const PplProbIdx*)a)->prob;
  float pb = ((const PplProbIdx*)b)->prob;
  return (pa > pb) ? -1 : ((pa < pb) ? 1 : 0);
}

/* Sampler Top-K=40 Zero-Malloc na Stack (3.800x menos expf(), suporta modo esparso PPL-QuantumLM!) */
static int ppl_ai_sample_logits(float* logits, int vocab_size, float temperature, float top_p, uint64_t* rng) {
  const bool sparse = g_ppl_ai.last_wcls_sparse && g_ppl_ai.active_vocab_ids && g_ppl_ai.active_vocab_count > 0;
  const uint32_t* cids = g_ppl_ai.active_vocab_ids;
  const int count = sparse ? (int)g_ppl_ai.active_vocab_count : vocab_size;
  if (count <= 0) return 0;

  if (temperature <= 0.001f) {
    int best = sparse ? (int)cids[0] : 0;
    float best_v = logits[best];
    for (int i = 1; i < count; i++) {
      int vid = sparse ? (int)cids[i] : i;
      if (logits[vid] > best_v) { best_v = logits[vid]; best = vid; }
    }
    return best;
  }

  /* Mantém Top-K dinâmico (até 64) ordenados direto na stack (ZERO malloc, ZERO qsort em 151.936 itens!) */
  enum { PPL_SAMPLE_TOPK_MAX = 64 };
  int topk_lim = g_ppl_ai.cfg_top_k > 0 ? g_ppl_ai.cfg_top_k : 40;
  if (topk_lim > PPL_SAMPLE_TOPK_MAX) topk_lim = PPL_SAMPLE_TOPK_MAX;
  PplProbIdx topk[PPL_SAMPLE_TOPK_MAX];
  int k = 0;
  float min_in_k = -1e30f;
  int min_pos = 0;

  for (int i = 0; i < count; i++) {
    int vid = sparse ? (int)cids[i] : i;
    float val = logits[vid];
    if (k < topk_lim) {
      topk[k].index = vid;
      topk[k].prob = val;
      if (k == 0 || val < min_in_k) { min_in_k = val; min_pos = k; }
      k++;
    } else if (val > min_in_k) {
      topk[min_pos].index = vid;
      topk[min_pos].prob = val;
      min_in_k = topk[0].prob;
      min_pos = 0;
      for (int j = 1; j < topk_lim; j++) {
        if (topk[j].prob < min_in_k) { min_in_k = topk[j].prob; min_pos = j; }
      }
    }
  }

  /* Insertion sort decrescente nos 40 elementos na stack (<1us) */
  for (int i = 1; i < k; i++) {
    PplProbIdx key = topk[i];
    int j = i - 1;
    while (j >= 0 && topk[j].prob < key.prob) {
      topk[j + 1] = topk[j];
      j--;
    }
    topk[j + 1] = key;
  }

  /* Softmax estável apenas nos 40 candidatos Top-K */
  float max_l = topk[0].prob;
  float inv_t = 1.0f / temperature;
  float sum = 0.0f;
  for (int i = 0; i < k; i++) {
    float p = expf((topk[i].prob - max_l) * inv_t);
    topk[i].prob = p;
    sum += p;
  }
  if (sum <= 0.0f) return topk[0].index;
  float inv_sum = 1.0f / sum;
  for (int i = 0; i < k; i++) topk[i].prob *= inv_sum;

  /* Min-P dinâmico + Nucleus Top-P sobre o Top-K: elimina tokens fracos/alucinados mantendo fluidez */
  float eff_top_p = (top_p > 0.0f && top_p < 1.0f) ? top_p : 1.0f;
  float cfg_mp = (g_ppl_ai.cfg_min_p >= 0.0f && g_ppl_ai.cfg_min_p <= 0.5f) ? g_ppl_ai.cfg_min_p : 0.07f;
  float min_p_thresh = topk[0].prob * cfg_mp;
  float cum = 0.0f;
  int last_idx = 0;
  for (int i = 0; i < k; i++) {
    if (i > 0 && topk[i].prob < min_p_thresh) {
      break;
    }
    cum += topk[i].prob;
    last_idx = i;
    if (cum >= eff_top_p) {
      break;
    }
  }
  float r = ppl_ai_rand_f32(rng) * cum;
  float cdf = 0.0f;
  for (int i = 0; i <= last_idx; i++) {
    cdf += topk[i].prob;
    if (r < cdf) return topk[i].index;
  }
  return topk[last_idx].index;
}

/* Detecta se o prompt contém alfabetos não-latinos (chinês/russo/árabe) para ativar vocabulário completo */
static void ppl_ai_capture_prompt_tokens(const char* prompt, const int* prompt_tokens, int n_prompt) {
  (void)prompt_tokens; (void)n_prompt;
  g_ppl_ai.prompt_has_non_latin = ppl_ai_text_has_non_latin(prompt);
}

/* Pausa térmica adaptativa com freio de emergência ativo inclusive no modo turbo:
 * - turbo: < 82°C -> 0 ms (velocidade total); >= 82°C -> 10 ms/token; >= 88°C -> 30 ms/token
 * - outros perfis: respeita inter_token_sleep_us e reforça >= 8 ms (78°C), >= 12 ms (82°C), >= 30 ms (88°C)
 * Amostra /sys/class/thermal (x86_pkg_temp) a cada 4 tokens para overhead desprezível. */
static void ppl_ai_thermal_yield(void) {
  static float s_last_temp_c = 0.0f;
  static uint64_t s_yield_ticks = 0ULL;
  if ((s_yield_ticks & 3ULL) == 0ULL || s_last_temp_c <= 0.0f) {
    float tc = ppl_ai_read_cpu_temp_c();
    if (tc > 0.0f) s_last_temp_c = tc;
  }
  s_yield_ticks++;

  int sleep_us = g_ppl_ai.inter_token_sleep_us;
  int is_turbo = (strcmp(g_ppl_ai.profile_name, "turbo") == 0);
  if (s_last_temp_c >= 88.0f) {
    if (sleep_us < 30000) sleep_us = 30000;
  } else if (s_last_temp_c >= 82.0f) {
    int target_us = is_turbo ? 10000 : 12000;
    if (sleep_us < target_us) sleep_us = target_us;
  } else if (!is_turbo && s_last_temp_c >= 78.0f) {
    if (sleep_us < 8000) sleep_us = 8000;
  }

  if (sleep_us > 0) {
    struct timespec ts_slp;
    ts_slp.tv_sec = sleep_us / 1000000;
    ts_slp.tv_nsec = (long)(sleep_us % 1000000) * 1000L;
    nanosleep(&ts_slp, NULL);
  }
}

/* Penalidade de repetição inteligente e deduplicada:
 * Na 1ª aparição aplica penalidade branda para não distorcer palavras comuns em PT-BR;
 * a partir da 2ª ocorrência (freq >= 2) aplica a penalidade integral para travar loops! */
static void ppl_ai_apply_repeat_penalty(float* logits, const int* recent, int recent_count, float penalty) {
  if (!logits || !recent || recent_count <= 0) return;
  PplAiHeader* h = &g_ppl_ai.hdr;
  uint32_t lim = g_ppl_ai.bpe_max_id < h->vocab_size ? g_ppl_ai.bpe_max_id : h->vocab_size;
  float eff_pen = (g_ppl_ai.cfg_repeat_penalty >= 1.0f) ? g_ppl_ai.cfg_repeat_penalty : penalty;
  float eff_freq = (g_ppl_ai.cfg_freq_penalty >= 0.0f) ? g_ppl_ai.cfg_freq_penalty : 0.03f;
  float eff_pres = (g_ppl_ai.cfg_presence_penalty >= 0.0f) ? g_ppl_ai.cfg_presence_penalty : 0.0f;
  if (eff_pen <= 1.0f && eff_freq <= 0.0f && eff_pres <= 0.0f) return;

  for (int r = 0; r < recent_count; r++) {
    int tid = recent[r];
    if (tid < 0 || (uint32_t)tid >= lim || (uint32_t)tid == h->eos_id) continue;
    bool dup = false;
    for (int prev = 0; prev < r; prev++) {
      if (recent[prev] == tid) { dup = true; break; }
    }
    if (dup) continue;
    uint16_t tlen = g_ppl_ai.vocab_lens[tid];
    /* Preserva pontuação, espaço, quebra de linha e bytes UTF-8 parciais */
    if (tlen == 1) {
      unsigned char c = (unsigned char)g_ppl_ai.vocab[tid][0];
      if (c >= 0x80 || c == ' ' || c == '\n' || c == '\r' || c == ',' || c == '.' || c == ':' || c == ';' || c == '-' || c == '(' || c == ')' || c == '*' || c == '`') {
        continue;
      }
    }
    int freq = 1;
    for (int nxt = r + 1; nxt < recent_count; nxt++) {
      if (recent[nxt] == tid) freq++;
    }
    /* Na 1ª aparição (especialmente em conectivos curtos <=4 bytes), atenua repeat_penalty para evitar trocas bizarras de vocabulário */
    float step_pen = eff_pen;
    if (freq == 1 && eff_pen > 1.0f) {
      float factor = (tlen <= 4) ? 0.15f : 0.35f;
      step_pen = 1.0f + (eff_pen - 1.0f) * factor;
    }
    if (step_pen > 1.0f) {
      if (logits[tid] > 0.0f) logits[tid] /= step_pen;
      else logits[tid] *= step_pen;
    }
    if (eff_pres > 0.0f && (freq >= 2 || tlen >= 5)) {
      logits[tid] -= eff_pres;
    }
    if (freq >= 2 && eff_freq > 0.0f) {
      logits[tid] -= eff_freq * (float)(freq - 1);
    }
  }
}

/* Verifica se os últimos bytes do buffer formam uma sequência UTF-8 multi-byte ainda incompleta */
static bool ppl_ai_utf8_has_incomplete_tail(const uint8_t* buf, size_t len) {
  if (len == 0) return false;
  size_t back = 1;
  while (back <= 4 && back <= len) {
    uint8_t b = buf[len - back];
    if ((b & 0x80) == 0x00) return false; /* ASCII completo */
    if ((b & 0xC0) != 0x80) {
      size_t expected = 1;
      if ((b & 0xE0) == 0xC0) expected = 2;
      else if ((b & 0xF0) == 0xE0) expected = 3;
      else if ((b & 0xF8) == 0xF0) expected = 4;
      else return false;
      return back < expected;
    }
    back++;
  }
  return false;
}

/* Prefill unificado com Prefix Reuse + System-Prompt KV-Cache Snapshot FP16 (2 slots LRU) */
static int ppl_ai_find_system_snap_len(const int* prompt_tokens, int prefill_end) {
  int cap = prefill_end < PPL_AI_SNAP_MAX_TOK ? prefill_end : PPL_AI_SNAP_MAX_TOK;
  if (cap < 16) return 0;
  for (int i = 8; i < cap; i++) {
    int tid = prompt_tokens[i];
    if (tid >= 0 && (uint32_t)tid < g_ppl_ai.hdr.vocab_size && g_ppl_ai.vocab[tid]) {
      if (g_ppl_ai.vocab_lens[tid] == 10 && memcmp(g_ppl_ai.vocab[tid], "<|im_end|>", 10) == 0) {
        int end_idx = i + 1;
        if (end_idx < cap && g_ppl_ai.vocab_lens[prompt_tokens[end_idx]] == 1 && g_ppl_ai.vocab[prompt_tokens[end_idx]][0] == '\n') {
          end_idx++;
        }
        return end_idx;
      }
    }
  }
  return cap >= 32 ? (cap < 128 ? cap : 128) : 0;
}

static void ppl_ai_prefill_with_cache(const int* prompt_tokens, int n_prompt) {
  PplAiHeader* h = &g_ppl_ai.hdr;
  PplAiRunState* s = &g_ppl_ai.state;
  int prefill_end = n_prompt - 1;
  if (prefill_end <= 0) {
    g_ppl_ai.cached_len = 0;
    return;
  }
  uint32_t head_size = h->dim / h->n_heads;
  uint32_t kv_dim = head_size * h->n_kv_heads;
  int seq_len = (int)h->seq_len;

  /* 1. Prefixo comum com o turno imediatamente anterior */
  int reuse = 0;
  if (g_ppl_ai.cached_tokens && g_ppl_ai.cached_len > 0) {
    int max_check = (prefill_end < g_ppl_ai.cached_len) ? prefill_end : g_ppl_ai.cached_len;
    while (reuse < max_check && g_ppl_ai.cached_tokens[reuse] == prompt_tokens[reuse]) {
      reuse++;
    }
  }

  /* 2. Restaura Snapshot FP16 de System Prompt (<0.3ms via memcpy) se bater mais tokens que reuse */
  int best_slot = -1;
  int best_snap_reuse = reuse;
  for (int si = 0; si < PPL_AI_SNAP_SLOTS; si++) {
    int slen = g_ppl_ai.snap_len[si];
    if (slen <= best_snap_reuse || !g_ppl_ai.snap_k[si] || !g_ppl_ai.snap_v[si]) continue;
    int lim = prefill_end < slen ? prefill_end : slen;
    int m = 0;
    while (m < lim && g_ppl_ai.snap_tokens[si][m] == prompt_tokens[m]) m++;
    if (m > best_snap_reuse) {
      best_snap_reuse = m;
      best_slot = si;
    }
  }

  if (best_slot >= 0 && best_snap_reuse > reuse) {
    size_t copy_bytes = (size_t)best_snap_reuse * (size_t)kv_dim * sizeof(uint16_t);
    for (uint32_t l = 0; l < h->n_layers; l++) {
      size_t dst_off = (size_t)l * (size_t)seq_len * (size_t)kv_dim;
      size_t src_off = (size_t)l * (size_t)PPL_AI_SNAP_MAX_TOK * (size_t)kv_dim;
      memcpy(s->key_cache + dst_off, g_ppl_ai.snap_k[best_slot] + src_off, copy_bytes);
      memcpy(s->value_cache + dst_off, g_ppl_ai.snap_v[best_slot] + src_off, copy_bytes);
    }
    reuse = best_snap_reuse;
    g_ppl_ai.snap_used_seq[best_slot] = ++g_ppl_ai.snap_clock;
    g_ppl_ai.kv_snap_hits++;
  }

  if (reuse > 0) {
    g_ppl_ai.kv_prefix_reused_tokens += (uint64_t)reuse;
  }

  /* 3. Prefill em lote apenas para os tokens novos */
  int pos = reuse;
  while (pos + PPL_AI_MAX_BATCH <= prefill_end) {
    ppl_ai_forward_batch(prompt_tokens + pos, pos, PPL_AI_MAX_BATCH, false);
    g_ppl_ai.batch_prefill_tokens += (uint64_t)PPL_AI_MAX_BATCH;
    pos += PPL_AI_MAX_BATCH;
  }
  if (pos < prefill_end) {
    int rem = prefill_end - pos;
    if (rem >= 2) {
      ppl_ai_forward_batch(prompt_tokens + pos, pos, rem, false);
      g_ppl_ai.batch_prefill_tokens += (uint64_t)rem;
    } else {
      ppl_ai_forward(prompt_tokens[pos], pos, false);
    }
  }

  /* 4. Atualiza cache de tokens ativos */
  if (g_ppl_ai.cached_tokens) {
    memcpy(g_ppl_ai.cached_tokens, prompt_tokens, (size_t)prefill_end * sizeof(int));
    g_ppl_ai.cached_len = prefill_end;
  }

  /* 5. Salva Snapshot FP16 do System Prompt no slot LRU */
  int snap_len = ppl_ai_find_system_snap_len(prompt_tokens, prefill_end);
  if (snap_len >= 16) {
    bool already_saved = false;
    int lru_slot = 0;
    uint64_t min_seq = UINT64_MAX;
    for (int si = 0; si < PPL_AI_SNAP_SLOTS; si++) {
      if (g_ppl_ai.snap_len[si] == snap_len &&
          memcmp(g_ppl_ai.snap_tokens[si], prompt_tokens, (size_t)snap_len * sizeof(int)) == 0) {
        g_ppl_ai.snap_used_seq[si] = ++g_ppl_ai.snap_clock;
        already_saved = true;
        break;
      }
      if (g_ppl_ai.snap_used_seq[si] < min_seq) {
        min_seq = g_ppl_ai.snap_used_seq[si];
        lru_slot = si;
      }
    }
    if (!already_saved && g_ppl_ai.snap_k[lru_slot] && g_ppl_ai.snap_v[lru_slot]) {
      size_t copy_bytes = (size_t)snap_len * (size_t)kv_dim * sizeof(uint16_t);
      for (uint32_t l = 0; l < h->n_layers; l++) {
        size_t src_off = (size_t)l * (size_t)seq_len * (size_t)kv_dim;
        size_t dst_off = (size_t)l * (size_t)PPL_AI_SNAP_MAX_TOK * (size_t)kv_dim;
        memcpy(g_ppl_ai.snap_k[lru_slot] + dst_off, s->key_cache + src_off, copy_bytes);
        memcpy(g_ppl_ai.snap_v[lru_slot] + dst_off, s->value_cache + src_off, copy_bytes);
      }
      memcpy(g_ppl_ai.snap_tokens[lru_slot], prompt_tokens, (size_t)snap_len * sizeof(int));
      g_ppl_ai.snap_len[lru_slot] = snap_len;
      g_ppl_ai.snap_used_seq[lru_slot] = ++g_ppl_ai.snap_clock;
    }
  }
}

static const char* ppl_ai_generate(const char* prompt, uint64_t max_tokens, double temperature, double top_p) {
  pthread_mutex_lock(&g_ppl_ai_mtx);
  if (!g_ppl_ai.loaded) {
    pthread_mutex_unlock(&g_ppl_ai_mtx);
    return "";
  }
  PplAiHeader* h = &g_ppl_ai.hdr;
  int seq_len = (int)h->seq_len;
  int* prompt_tokens = (int*)malloc((size_t)seq_len * sizeof(int));
  if (!prompt_tokens) {
    pthread_mutex_unlock(&g_ppl_ai_mtx);
    return "";
  }
  bool use_bos = (h->flags & PPL_AI_FLAG_NO_BOS) == 0;
  int n_prompt = ppl_ai_encode(prompt ? prompt : "", prompt_tokens, seq_len - 1, use_bos);
  if (n_prompt <= 0) {
    prompt_tokens[0] = (int)h->bos_id;
    n_prompt = 1;
  }
  ppl_ai_capture_prompt_tokens(prompt, prompt_tokens, n_prompt);

  int steps = (max_tokens == 0) ? (seq_len - n_prompt) : (int)max_tokens;
  if (n_prompt + steps > seq_len) steps = seq_len - n_prompt;
  if (steps <= 0) {
    free(prompt_tokens);
    pthread_mutex_unlock(&g_ppl_ai_mtx);
    return "";
  }

  size_t out_len = 0;
  g_ppl_ai.out_buf[0] = '\0';

  struct timespec t0, t1;
  clock_gettime(CLOCK_MONOTONIC, &t0);

  int recent[PPL_AI_RECENT_CAP];
  int recent_count = 0;
  int generated = 0;
  int total_steps = n_prompt + steps - 1;
  ppl_ai_prefill_with_cache(prompt_tokens, n_prompt);
  int pos = n_prompt - 1;
  int token = prompt_tokens[n_prompt - 1];
  for (; pos < total_steps; pos++) {
    bool need_logits = true;
    float* logits = ppl_ai_forward(token, pos, need_logits);
    int next;
    if (!need_logits) {
      next = prompt_tokens[pos + 1];
    } else {
      ppl_ai_apply_repeat_penalty(logits, recent, recent_count, 1.12f);
      next = ppl_ai_sample_logits(logits, (int)h->vocab_size, (float)temperature, (float)top_p, &g_ppl_ai.rng_state);
      if (recent_count < PPL_AI_RECENT_CAP) {
        recent[recent_count++] = next;
      } else {
        memmove(&recent[0], &recent[1], (PPL_AI_RECENT_CAP - 1) * sizeof(int));
        recent[PPL_AI_RECENT_CAP - 1] = next;
      }
      generated++;
      if ((uint32_t)next == h->eos_id) break;
      if (next >= 0 && (uint32_t)next < h->vocab_size) {
        const char* tok_str = g_ppl_ai.vocab[next];
        uint16_t blen = g_ppl_ai.vocab_lens[next];
        if (blen >= 10 && (strcmp(tok_str, "<|im_end|>") == 0 || strcmp(tok_str, "<|endoftext|>") == 0 || strcmp(tok_str, "<|im_start|>") == 0)) {
          break;
        }
        if (blen > 0 && out_len + blen + 1 < g_ppl_ai.out_cap) {
          memcpy(g_ppl_ai.out_buf + out_len, tok_str, blen);
          out_len += blen;
          g_ppl_ai.out_buf[out_len] = '\0';
        }
      }
      ppl_ai_thermal_yield();
    }
    token = next;
  }

  clock_gettime(CLOCK_MONOTONIC, &t1);
  double elapsed = (double)(t1.tv_sec - t0.tv_sec) + (double)(t1.tv_nsec - t0.tv_nsec) * 1e-9;
  if (elapsed > 1e-6 && generated > 0) {
    g_ppl_ai.last_tps = (double)generated / elapsed;
  }
  g_ppl_ai.total_tokens_gen += (uint64_t)generated;

  free(prompt_tokens);
  pthread_mutex_unlock(&g_ppl_ai_mtx);
  return g_ppl_ai.out_buf;
}

/* Tabela N-grama + Prompt Lookup para Decodificação Especulativa (PPL-SpecDec) */
static inline void ppl_ai_ngram_learn(int prev2, int prev1, int next) {
  if (!g_ppl_ai.ngram_tab || prev2 < 0 || prev1 < 0 || next < 0) return;
  uint32_t hv = ((uint32_t)prev2 * 2654435761U) ^ ((uint32_t)prev1 * 2246822519U);
  PplNgramSlot* sl = &g_ppl_ai.ngram_tab[hv & (PPL_NGRAM_TABLE_SIZE - 1)];
  if (sl->used && sl->prev2 == prev2 && sl->prev1 == prev1 && sl->pred == next) {
    if (sl->hits < 60000) sl->hits++;
  } else if (!sl->used || sl->hits <= 2 || (sl->prev2 == prev2 && sl->prev1 == prev1)) {
    sl->prev2 = prev2;
    sl->prev1 = prev1;
    sl->pred = next;
    sl->hits = 1;
    sl->used = 1;
  }
}

static int ppl_ai_ngram_lookup(int prev2, int prev1) {
  /* 1. Prompt-Lookup exato no contexto atual (cached_tokens): altíssima taxa de acerto em RAG e PT-BR! */
  if (g_ppl_ai.cached_tokens && g_ppl_ai.cached_len >= 3) {
    int lim = g_ppl_ai.cached_len - 2;
    for (int i = lim - 1; i >= 0; i--) {
      if (g_ppl_ai.cached_tokens[i] == prev2 && g_ppl_ai.cached_tokens[i + 1] == prev1) {
        return g_ppl_ai.cached_tokens[i + 2];
      }
    }
  }
  /* 2. Tabela global de trigramas PT-BR/técnicos aprendidos pela IA (exige >= 2 confirmações) */
  if (g_ppl_ai.ngram_tab) {
    uint32_t hv = ((uint32_t)prev2 * 2654435761U) ^ ((uint32_t)prev1 * 2246822519U);
    PplNgramSlot* sl = &g_ppl_ai.ngram_tab[hv & (PPL_NGRAM_TABLE_SIZE - 1)];
    if (sl->used && sl->prev2 == prev2 && sl->prev1 == prev1 && sl->hits >= 2) {
      return sl->pred;
    }
  }
  return -1;
}

static int ppl_ai_propose_drafts(int cur_tok, int* out_drafts, int max_k) {
  if (!g_ppl_ai.spec_enabled || max_k <= 0 || !g_ppl_ai.cached_tokens || g_ppl_ai.cached_len < 2) return 0;
  int p2 = g_ppl_ai.cached_tokens[g_ppl_ai.cached_len - 1];
  int p1 = cur_tok;
  int k = 0;
  while (k < max_k) {
    int cand = ppl_ai_ngram_lookup(p2, p1);
    if (cand < 0 || (uint32_t)cand >= g_ppl_ai.hdr.vocab_size || (uint32_t)cand == g_ppl_ai.hdr.eos_id) break;
    if ((uint32_t)cand >= g_ppl_ai.bpe_max_id) break;
    out_drafts[k++] = cand;
    p2 = p1;
    p1 = cand;
  }
  return k;
}

static bool ppl_ai_gen_start(const char* prompt, uint64_t max_tokens, double temperature, double top_p) {
  pthread_mutex_lock(&g_ppl_ai_mtx);
  g_ppl_ai.stream_active = false;
  g_ppl_ai.spec_qpos = 0;
  g_ppl_ai.spec_qlen = 0;
  g_ppl_ai.spec_utf8_carry_len = 0;
  g_ppl_ai.draft_base_pos = 0;
  if (!g_ppl_ai.loaded) {
    pthread_mutex_unlock(&g_ppl_ai_mtx);
    return false;
  }
  PplAiHeader* h = &g_ppl_ai.hdr;
  int seq_len = (int)h->seq_len;
  int* prompt_tokens = (int*)malloc((size_t)seq_len * sizeof(int));
  if (!prompt_tokens) {
    pthread_mutex_unlock(&g_ppl_ai_mtx);
    return false;
  }
  bool use_bos = (h->flags & PPL_AI_FLAG_NO_BOS) == 0;
  int n_prompt = ppl_ai_encode(prompt ? prompt : "", prompt_tokens, seq_len - 1, use_bos);
  if (n_prompt <= 0) {
    prompt_tokens[0] = (int)h->bos_id;
    n_prompt = 1;
  }
  ppl_ai_capture_prompt_tokens(prompt, prompt_tokens, n_prompt);
  int steps = (max_tokens == 0) ? (seq_len - n_prompt) : (int)max_tokens;
  if (n_prompt + steps > seq_len) steps = seq_len - n_prompt;
  if (steps <= 0) {
    free(prompt_tokens);
    pthread_mutex_unlock(&g_ppl_ai_mtx);
    return false;
  }

  /* KV-Cache Prefix Reuse + System-Prompt Snapshot FP16 (pula prefill em <0.3ms!) */
  ppl_ai_prefill_with_cache(prompt_tokens, n_prompt);

  g_ppl_ai.stream_pos = n_prompt - 1;
  g_ppl_ai.stream_total_steps = n_prompt + steps - 1;
  g_ppl_ai.stream_token = prompt_tokens[n_prompt - 1];
  g_ppl_ai.stream_generated = 0;
  g_ppl_ai.recent_count = 0;
  g_ppl_ai.stream_temp = (float)temperature;
  g_ppl_ai.stream_top_p = (float)top_p;
  g_ppl_ai.stream_active = true;
  clock_gettime(CLOCK_MONOTONIC, &g_ppl_ai.stream_t0);

  free(prompt_tokens);
  pthread_mutex_unlock(&g_ppl_ai_mtx);
  return true;
}

static inline void ppl_ai_push_recent(int tok) {
  if (g_ppl_ai.recent_count < PPL_AI_RECENT_CAP) {
    g_ppl_ai.recent_tokens[g_ppl_ai.recent_count++] = tok;
  } else {
    memmove(&g_ppl_ai.recent_tokens[0], &g_ppl_ai.recent_tokens[1], (PPL_AI_RECENT_CAP - 1) * sizeof(int));
    g_ppl_ai.recent_tokens[PPL_AI_RECENT_CAP - 1] = tok;
  }
}

static const char* ppl_ai_gen_next(void) {
  pthread_mutex_lock(&g_ppl_ai_mtx);
  if (!g_ppl_ai.loaded || !g_ppl_ai.stream_active ||
      (g_ppl_ai.spec_qpos >= g_ppl_ai.spec_qlen && g_ppl_ai.stream_pos >= g_ppl_ai.stream_total_steps)) {
    g_ppl_ai.stream_active = false;
    pthread_mutex_unlock(&g_ppl_ai_mtx);
    return "";
  }
  PplAiHeader* h = &g_ppl_ai.hdr;
  size_t acc_len = 0;
  g_ppl_ai.stream_tok_buf[0] = '\0';
  bool did_compute = false;

  /* Agrupa até 4 tokens se o último byte for parte de um caractere UTF-8 multi-byte incompleto (acentos/emojis) */
  for (int utf8_try = 0; utf8_try < 4; utf8_try++) {
    if (!g_ppl_ai.stream_active ||
        (g_ppl_ai.spec_qpos >= g_ppl_ai.spec_qlen && g_ppl_ai.stream_pos >= g_ppl_ai.stream_total_steps)) {
      g_ppl_ai.stream_active = false;
      break;
    }

    int next = -1;
    if (g_ppl_ai.spec_qpos < g_ppl_ai.spec_qlen) {
      /* Token já verificado matematicamente pelo lote especulativo (< 1 us, 0% CPU!) */
      next = g_ppl_ai.spec_queue[g_ppl_ai.spec_qpos++];
    } else {
      did_compute = true;
      int rem_steps = g_ppl_ai.stream_total_steps - g_ppl_ai.stream_pos;
      int max_k = rem_steps - 1;
      if (max_k > 3) max_k = 3;
      if (max_k > PPL_AI_MAX_BATCH - 1) max_k = PPL_AI_MAX_BATCH - 1;
      if (g_ppl_ai.stream_pos + max_k >= (int)h->seq_len) max_k = (int)h->seq_len - 1 - g_ppl_ai.stream_pos;

      int drafts[PPL_AI_MAX_BATCH - 1];
      int K = (g_ppl_ai.stream_temp <= 0.45f && max_k >= 1)
        ? ppl_ai_propose_drafts(g_ppl_ai.stream_token, drafts, max_k)
        : 0;

      if (K >= 1) {
        /* PPL-SpecDec: verifica [stream_token, d0..d_{K-1}] em UMA única leitura de pesos Q4_0! */
        int P = g_ppl_ai.stream_pos;
        int batch_in[PPL_AI_MAX_BATCH];
        batch_in[0] = g_ppl_ai.stream_token;
        for (int j = 0; j < K; j++) batch_in[j + 1] = drafts[j];
        int B = K + 1;
        float* blogits = ppl_ai_forward_batch(batch_in, P, B, true);

        g_ppl_ai.spec_qpos = 0;
        g_ppl_ai.spec_qlen = 0;
        int prev2 = (g_ppl_ai.cached_tokens && P >= 1) ? g_ppl_ai.cached_tokens[P - 1] : -1;
        int prev1 = batch_in[0];

        for (int b = 0; b < B; b++) {
          float* lb = blogits + (size_t)b * (size_t)h->vocab_size;
          ppl_ai_apply_repeat_penalty(lb, g_ppl_ai.recent_tokens, g_ppl_ai.recent_count, 1.12f);
          int t_b = ppl_ai_sample_logits(lb, (int)h->vocab_size, g_ppl_ai.stream_temp, g_ppl_ai.stream_top_p, &g_ppl_ai.rng_state);
          ppl_ai_push_recent(t_b);
          ppl_ai_ngram_learn(prev2, prev1, t_b);
          if (g_ppl_ai.cached_tokens && (P + b) < (int)h->seq_len) {
            g_ppl_ai.cached_tokens[P + b] = batch_in[b];
            g_ppl_ai.cached_len = P + b + 1;
          }
          g_ppl_ai.spec_queue[g_ppl_ai.spec_qlen++] = t_b;
          prev2 = prev1;
          prev1 = t_b;

          bool is_stop = ((uint32_t)t_b == h->eos_id || t_b < 0 || (uint32_t)t_b >= h->vocab_size);
          if (!is_stop && g_ppl_ai.vocab_lens[t_b] >= 10) {
            const char* ts = g_ppl_ai.vocab[t_b];
            if (strcmp(ts, "<|im_end|>") == 0 || strcmp(ts, "<|endoftext|>") == 0 || strcmp(ts, "<|im_start|>") == 0) is_stop = true;
          }
          if (is_stop) break;
          if (b < K) {
            g_ppl_ai.spec_drafted++;
            if (t_b == drafts[b]) {
              g_ppl_ai.spec_accepted++;
            } else {
              break; /* Mismatch: t_b é o token verdadeiro; KV-cache [P..P+b] permanece 100% exato! */
            }
          }
        }
        g_ppl_ai.stream_pos = P + g_ppl_ai.spec_qlen;
        g_ppl_ai.stream_token = g_ppl_ai.spec_queue[g_ppl_ai.spec_qlen - 1];
        next = g_ppl_ai.spec_queue[g_ppl_ai.spec_qpos++];
      } else {
        /* Caminho normal 1-token (sem rascunho confiável: zero overhead extra!) */
        int P = g_ppl_ai.stream_pos;
        int prev2 = (g_ppl_ai.cached_tokens && P >= 1) ? g_ppl_ai.cached_tokens[P - 1] : -1;
        int prev1 = g_ppl_ai.stream_token;
        float* logits = ppl_ai_forward(g_ppl_ai.stream_token, P, true);
        ppl_ai_apply_repeat_penalty(logits, g_ppl_ai.recent_tokens, g_ppl_ai.recent_count, 1.12f);
        next = ppl_ai_sample_logits(logits, (int)h->vocab_size, g_ppl_ai.stream_temp, g_ppl_ai.stream_top_p, &g_ppl_ai.rng_state);
        ppl_ai_push_recent(next);
        ppl_ai_ngram_learn(prev2, prev1, next);
        if (g_ppl_ai.cached_tokens && P < (int)h->seq_len) {
          g_ppl_ai.cached_tokens[P] = g_ppl_ai.stream_token;
          g_ppl_ai.cached_len = P + 1;
        }
        g_ppl_ai.stream_pos++;
        g_ppl_ai.stream_token = next;
      }
    }

    g_ppl_ai.stream_generated++;
    g_ppl_ai.total_tokens_gen++;

    struct timespec t1;
    clock_gettime(CLOCK_MONOTONIC, &t1);
    double elapsed = (double)(t1.tv_sec - g_ppl_ai.stream_t0.tv_sec) + (double)(t1.tv_nsec - g_ppl_ai.stream_t0.tv_nsec) * 1e-9;
    if (elapsed > 1e-6 && g_ppl_ai.stream_generated > 0) {
      g_ppl_ai.last_tps = (double)g_ppl_ai.stream_generated / elapsed;
    }

    if ((uint32_t)next == h->eos_id || next < 0 || (uint32_t)next >= h->vocab_size) {
      g_ppl_ai.stream_active = false;
      g_ppl_ai.spec_qpos = g_ppl_ai.spec_qlen;
      break;
    }
    const char* tok_str = g_ppl_ai.vocab[next];
    uint16_t blen = g_ppl_ai.vocab_lens[next];
    if (blen >= 10 && (strcmp(tok_str, "<|im_end|>") == 0 || strcmp(tok_str, "<|endoftext|>") == 0 || strcmp(tok_str, "<|im_start|>") == 0)) {
      g_ppl_ai.stream_active = false;
      g_ppl_ai.spec_qpos = g_ppl_ai.spec_qlen;
      break;
    }
    if (blen > 0) {
      size_t avail = sizeof(g_ppl_ai.stream_tok_buf) - 1 - acc_len;
      size_t copy_n = blen < avail ? blen : avail;
      if (copy_n > 0) {
        memcpy(g_ppl_ai.stream_tok_buf + acc_len, tok_str, copy_n);
        acc_len += copy_n;
        g_ppl_ai.stream_tok_buf[acc_len] = '\0';
      }
    }
    if (!ppl_ai_utf8_has_incomplete_tail((const uint8_t*)g_ppl_ai.stream_tok_buf, acc_len)) {
      break;
    }
  }

  pthread_mutex_unlock(&g_ppl_ai_mtx);
  if (did_compute) ppl_ai_thermal_yield();
  return g_ppl_ai.stream_tok_buf;
}

/* ============================================================================
 * SPECULATIVE DECODING NEURAL (0.5B Draft -> 3B Batched Verify em 1 passada!)
 * ============================================================================ */
static bool ppl_ai_is_stop_token_id(int tok) {
  PplAiHeader* h = &g_ppl_ai.hdr;
  if (tok < 0 || (uint32_t)tok >= h->vocab_size || (uint32_t)tok == h->eos_id) return true;
  if (g_ppl_ai.vocab_lens[tok] >= 10) {
    const char* ts = g_ppl_ai.vocab[tok];
    if (strcmp(ts, "<|im_end|>") == 0 || strcmp(ts, "<|endoftext|>") == 0 || strcmp(ts, "<|im_start|>") == 0) return true;
  }
  return false;
}

static size_t ppl_ai_utf8_complete_prefix_len(const uint8_t* buf, size_t len) {
  if (len == 0) return 0;
  size_t check = len < 4 ? len : 4;
  for (size_t back = 1; back <= check; back++) {
    uint8_t b = buf[len - back];
    if ((b & 0x80U) == 0) return len;
    if ((b & 0xC0U) != 0x80U) {
      size_t expected = 1;
      if ((b & 0xE0U) == 0xC0U) expected = 2;
      else if ((b & 0xF0U) == 0xE0U) expected = 3;
      else if ((b & 0xF8U) == 0xF0U) expected = 4;
      if (back < expected) return len - back;
      return len;
    }
  }
  return len;
}

static const char* ppl_ai_draft_propose(uint64_t k_req) {
  pthread_mutex_lock(&g_ppl_ai_mtx);
  g_ppl_ai.spec_json_buf[0] = '\0';
  if (!g_ppl_ai.loaded || !g_ppl_ai.stream_active) {
    pthread_mutex_unlock(&g_ppl_ai_mtx);
    return "";
  }
  PplAiHeader* h = &g_ppl_ai.hdr;
  int K = (int)k_req;
  if (K < 1) K = 1;
  if (K > PPL_AI_MAX_BATCH - 1) K = PPL_AI_MAX_BATCH - 1;
  int rem_steps = g_ppl_ai.stream_total_steps - g_ppl_ai.stream_pos;
  if (K > rem_steps) K = rem_steps;
  if (g_ppl_ai.stream_pos + K >= (int)h->seq_len) K = (int)h->seq_len - 1 - g_ppl_ai.stream_pos;
  if (K <= 0) {
    pthread_mutex_unlock(&g_ppl_ai_mtx);
    return "";
  }

  g_ppl_ai.draft_base_pos = g_ppl_ai.stream_pos;
  int count = 0;
  size_t out_off = 0;
  for (int i = 0; i < K; i++) {
    int P = g_ppl_ai.stream_pos;
    float* logits = ppl_ai_forward(g_ppl_ai.stream_token, P, true);
    ppl_ai_apply_repeat_penalty(logits, g_ppl_ai.recent_tokens, g_ppl_ai.recent_count, 1.08f);
    /* Draft usa argmax (temp=0) para máxima taxa de aceitação determinística no 3B */
    int tok = ppl_ai_sample_logits(logits, (int)h->vocab_size, 0.0f, 1.0f, &g_ppl_ai.rng_state);
    if (g_ppl_ai.cached_tokens && P < (int)h->seq_len) {
      g_ppl_ai.cached_tokens[P] = g_ppl_ai.stream_token;
      g_ppl_ai.cached_len = P + 1;
    }
    g_ppl_ai.stream_pos = P + 1;
    g_ppl_ai.stream_token = tok;
    g_ppl_ai.draft_last_ids[count] = tok;
    int wrote = snprintf(
      g_ppl_ai.spec_json_buf + out_off,
      sizeof(g_ppl_ai.spec_json_buf) - out_off,
      "%s%d",
      count > 0 ? "," : "",
      tok
    );
    if (wrote > 0 && out_off + (size_t)wrote < sizeof(g_ppl_ai.spec_json_buf)) {
      out_off += (size_t)wrote;
    }
    count++;
    if (ppl_ai_is_stop_token_id(tok)) break;
  }

  pthread_mutex_unlock(&g_ppl_ai_mtx);
  return g_ppl_ai.spec_json_buf;
}

static bool ppl_ai_draft_sync(uint64_t accepted_m, uint64_t k_drafted, uint64_t last_tok_u) {
  pthread_mutex_lock(&g_ppl_ai_mtx);
  if (!g_ppl_ai.loaded || !g_ppl_ai.stream_active) {
    pthread_mutex_unlock(&g_ppl_ai_mtx);
    return false;
  }
  PplAiHeader* h = &g_ppl_ai.hdr;
  int P = g_ppl_ai.draft_base_pos;
  int M = (int)accepted_m;
  int K = (int)k_drafted;
  int last_tok = (int)last_tok_u;

  if (M <= 0 || last_tok < 0 || (uint32_t)last_tok >= h->vocab_size) {
    g_ppl_ai.stream_active = false;
    pthread_mutex_unlock(&g_ppl_ai_mtx);
    return false;
  }

  /* Se todos os K rascunhos foram aceitos (M == K + 1), falta apenas gravar o KV-cache do último draft d_{K-1} na posição P+K (sem wcls!) */
  if (K > 0 && M == K + 1 && (P + K) < (int)h->seq_len) {
    int last_draft = g_ppl_ai.draft_last_ids[K - 1];
    ppl_ai_forward(last_draft, P + K, false);
    if (g_ppl_ai.cached_tokens) {
      g_ppl_ai.cached_tokens[P + K] = last_draft;
    }
  }

  int next_pos = P + M;
  if (next_pos >= (int)h->seq_len) {
    g_ppl_ai.stream_active = false;
    pthread_mutex_unlock(&g_ppl_ai_mtx);
    return false;
  }
  g_ppl_ai.stream_pos = next_pos;
  g_ppl_ai.cached_len = next_pos;
  g_ppl_ai.stream_token = last_tok;
  ppl_ai_push_recent(last_tok);

  pthread_mutex_unlock(&g_ppl_ai_mtx);
  return true;
}

static const char* ppl_ai_verify_drafts(const char* drafts_csv) {
  pthread_mutex_lock(&g_ppl_ai_mtx);
  if (!g_ppl_ai.loaded || !g_ppl_ai.stream_active || g_ppl_ai.stream_pos >= g_ppl_ai.stream_total_steps) {
    g_ppl_ai.stream_active = false;
    pthread_mutex_unlock(&g_ppl_ai_mtx);
    return "{\"m\":0,\"last\":-1,\"done\":true,\"accepted\":0,\"drafted\":0,\"text\":\"\"}";
  }

  PplAiHeader* h = &g_ppl_ai.hdr;
  int P = g_ppl_ai.stream_pos;
  int rem_steps = g_ppl_ai.stream_total_steps - P;
  int max_k = rem_steps - 1;
  if (max_k > PPL_AI_MAX_BATCH - 1) max_k = PPL_AI_MAX_BATCH - 1;
  if (P + max_k >= (int)h->seq_len) max_k = (int)h->seq_len - 1 - P;
  if (max_k < 0) max_k = 0;

  int drafts[PPL_AI_MAX_BATCH - 1];
  int K = 0;
  if (drafts_csv && *drafts_csv && max_k > 0) {
    const char* cur = drafts_csv;
    while (*cur && K < max_k) {
      while (*cur == ' ' || *cur == ',') cur++;
      if (!*cur) break;
      char* endp = NULL;
      long val = strtol(cur, &endp, 10);
      if (endp == cur) break;
      if (val >= 0 && (uint32_t)val < h->vocab_size) {
        drafts[K++] = (int)val;
      }
      cur = endp;
    }
  }

  int emitted[PPL_AI_MAX_BATCH];
  int M = 0;
  int acc = 0;
  bool done = false;

  if (K >= 1) {
    int batch_in[PPL_AI_MAX_BATCH];
    batch_in[0] = g_ppl_ai.stream_token;
    for (int j = 0; j < K; j++) batch_in[j + 1] = drafts[j];
    int B = K + 1;
    float* blogits = ppl_ai_forward_batch(batch_in, P, B, true);

    int prev2 = (g_ppl_ai.cached_tokens && P >= 1) ? g_ppl_ai.cached_tokens[P - 1] : -1;
    int prev1 = batch_in[0];

    for (int b = 0; b < B; b++) {
      float* lb = blogits + (size_t)b * (size_t)h->vocab_size;
      ppl_ai_apply_repeat_penalty(lb, g_ppl_ai.recent_tokens, g_ppl_ai.recent_count, 1.12f);
      int t_b = ppl_ai_sample_logits(lb, (int)h->vocab_size, g_ppl_ai.stream_temp, g_ppl_ai.stream_top_p, &g_ppl_ai.rng_state);
      ppl_ai_push_recent(t_b);
      ppl_ai_ngram_learn(prev2, prev1, t_b);
      if (g_ppl_ai.cached_tokens && (P + b) < (int)h->seq_len) {
        g_ppl_ai.cached_tokens[P + b] = batch_in[b];
        g_ppl_ai.cached_len = P + b + 1;
      }
      emitted[M++] = t_b;
      prev2 = prev1;
      prev1 = t_b;

      if (ppl_ai_is_stop_token_id(t_b)) {
        done = true;
        break;
      }
      if (b < K) {
        g_ppl_ai.spec_drafted++;
        if (t_b == drafts[b]) {
          g_ppl_ai.spec_accepted++;
          acc++;
        } else {
          break;
        }
      }
    }
    g_ppl_ai.stream_pos = P + M;
    g_ppl_ai.stream_token = emitted[M - 1];
  } else {
    float* logits = ppl_ai_forward(g_ppl_ai.stream_token, P, true);
    ppl_ai_apply_repeat_penalty(logits, g_ppl_ai.recent_tokens, g_ppl_ai.recent_count, 1.12f);
    int next = ppl_ai_sample_logits(logits, (int)h->vocab_size, g_ppl_ai.stream_temp, g_ppl_ai.stream_top_p, &g_ppl_ai.rng_state);
    ppl_ai_push_recent(next);
    if (g_ppl_ai.cached_tokens && P < (int)h->seq_len) {
      g_ppl_ai.cached_tokens[P] = g_ppl_ai.stream_token;
      g_ppl_ai.cached_len = P + 1;
    }
    emitted[M++] = next;
    g_ppl_ai.stream_pos = P + 1;
    g_ppl_ai.stream_token = next;
    if (ppl_ai_is_stop_token_id(next)) done = true;
  }

  g_ppl_ai.stream_generated += M;
  g_ppl_ai.total_tokens_gen += (uint64_t)M;
  if (g_ppl_ai.stream_pos >= g_ppl_ai.stream_total_steps) done = true;
  if (done) g_ppl_ai.stream_active = false;

  struct timespec t1;
  clock_gettime(CLOCK_MONOTONIC, &t1);
  double elapsed = (double)(t1.tv_sec - g_ppl_ai.stream_t0.tv_sec) + (double)(t1.tv_nsec - g_ppl_ai.stream_t0.tv_nsec) * 1e-9;
  if (elapsed > 1e-6 && g_ppl_ai.stream_generated > 0) {
    g_ppl_ai.last_tps = (double)g_ppl_ai.stream_generated / elapsed;
  }

  /* Monta bytes UTF-8 dos tokens não-stop emitidos + carry anterior */
  uint8_t raw_txt[512];
  size_t raw_len = 0;
  if (g_ppl_ai.spec_utf8_carry_len > 0) {
    memcpy(raw_txt, g_ppl_ai.spec_utf8_carry, (size_t)g_ppl_ai.spec_utf8_carry_len);
    raw_len = (size_t)g_ppl_ai.spec_utf8_carry_len;
    g_ppl_ai.spec_utf8_carry_len = 0;
  }
  for (int i = 0; i < M; i++) {
    int tid = emitted[i];
    if (ppl_ai_is_stop_token_id(tid)) break;
    uint16_t blen = g_ppl_ai.vocab_lens[tid];
    if (blen > 0 && raw_len + blen < sizeof(raw_txt)) {
      memcpy(raw_txt + raw_len, g_ppl_ai.vocab[tid], blen);
      raw_len += blen;
    }
  }

  size_t emit_len = done ? raw_len : ppl_ai_utf8_complete_prefix_len(raw_txt, raw_len);
  if (emit_len < raw_len && (raw_len - emit_len) <= sizeof(g_ppl_ai.spec_utf8_carry)) {
    g_ppl_ai.spec_utf8_carry_len = (int)(raw_len - emit_len);
    memcpy(g_ppl_ai.spec_utf8_carry, raw_txt + emit_len, (size_t)g_ppl_ai.spec_utf8_carry_len);
  }

  /* Escapa texto JSON seguramente em g_ppl_ai.spec_json_buf */
  int last_tok = M > 0 ? emitted[M - 1] : -1;
  size_t pos = (size_t)snprintf(
    g_ppl_ai.spec_json_buf, sizeof(g_ppl_ai.spec_json_buf),
    "{\"m\":%d,\"last\":%d,\"done\":%s,\"accepted\":%d,\"drafted\":%d,\"text\":\"",
    M, last_tok, done ? "true" : "false", acc, K
  );
  for (size_t i = 0; i < emit_len && pos + 8 < sizeof(g_ppl_ai.spec_json_buf); i++) {
    uint8_t c = raw_txt[i];
    if (c == '"' || c == '\\') {
      g_ppl_ai.spec_json_buf[pos++] = '\\';
      g_ppl_ai.spec_json_buf[pos++] = (char)c;
    } else if (c == '\n') {
      g_ppl_ai.spec_json_buf[pos++] = '\\';
      g_ppl_ai.spec_json_buf[pos++] = 'n';
    } else if (c == '\r') {
      g_ppl_ai.spec_json_buf[pos++] = '\\';
      g_ppl_ai.spec_json_buf[pos++] = 'r';
    } else if (c == '\t') {
      g_ppl_ai.spec_json_buf[pos++] = '\\';
      g_ppl_ai.spec_json_buf[pos++] = 't';
    } else if (c < 0x20) {
      pos += (size_t)snprintf(g_ppl_ai.spec_json_buf + pos, sizeof(g_ppl_ai.spec_json_buf) - pos, "\\u%04x", (unsigned)c);
    } else {
      g_ppl_ai.spec_json_buf[pos++] = (char)c;
    }
  }
  if (pos + 3 < sizeof(g_ppl_ai.spec_json_buf)) {
    g_ppl_ai.spec_json_buf[pos++] = '"';
    g_ppl_ai.spec_json_buf[pos++] = '}';
    g_ppl_ai.spec_json_buf[pos] = '\0';
  }

  pthread_mutex_unlock(&g_ppl_ai_mtx);
  ppl_ai_thermal_yield();
  return g_ppl_ai.spec_json_buf;
}

#include "ppl-compress-engine.h"

/* ============================================================================
 * MEMÓRIA SEMÂNTICA NATIVA EM PPL (BM25 Léxico + Embeddings do Transformer)
 * Persistida em formato binário compactado PPLZ (.pplmem v3 "PPMZ" — 4x-6x menor!)
 * ============================================================================ */
#define PPL_MEM_MAGIC_V1 0x4D4D5050U /* "PPMM" (v1: 320 chars) */
#define PPL_MEM_MAGIC    0x324D5050U /* "PPM2" (v2: 800 chars por bloco) */
#define PPL_MEM_MAGIC_Z  0x5A4D5050U /* "PPMZ" (v3: compactado com PPLZ-v1 + CRC32C!) */
#define PPL_MEM_MIN_FREE_RAM_MB 384ULL /* Sem limite fixo: cresce livremente enquanto houver >= 384 MB de RAM livre */
#define PPL_MEM_EMB_DIM 64

typedef struct {
  uint64_t hash;
  uint64_t ts;
  char topic[96];
  char text[320];
  float emb[PPL_MEM_EMB_DIM];
  bool has_emb;
} PplMemEntryV1;

typedef struct {
  uint64_t hash;
  uint64_t ts;
  char topic[96];
  char text[800];
  float emb[PPL_MEM_EMB_DIM];
  bool has_emb;
} PplMemEntry;

static PplMemEntry* g_ppl_mem = NULL;
static uint64_t* g_ppl_mem_hashes = NULL;
static uint32_t g_ppl_mem_count = 0;
static uint32_t g_ppl_mem_cap = 0;
static char g_ppl_mem_out[16384];
static char g_ppl_mem_entry_out[1024];
static pthread_mutex_t g_ppl_mem_mtx = PTHREAD_MUTEX_INITIALIZER;

static bool ppl_mem_has_free_ram_mb(uint64_t min_mb) {
#ifdef __linux__
  FILE* f = fopen("/proc/meminfo", "r");
  if (!f) return true;
  char line[256];
  uint64_t avail_kb = 0;
  bool found = false;
  while (fgets(line, sizeof(line), f)) {
    if (strncmp(line, "MemAvailable:", 13) == 0) {
      unsigned long long kb = 0;
      if (sscanf(line + 13, "%llu", &kb) == 1) {
        avail_kb = (uint64_t)kb;
        found = true;
      }
      break;
    }
  }
  fclose(f);
  if (!found) return true;
  return (avail_kb / 1024ULL) >= min_mb;
#else
  (void)min_mb;
  return true;
#endif
}

static inline uint64_t ppl_mem_fnv1a_ci(const char* s) {
  uint64_t h = 14695981039346656037ULL;
  if (!s) return h;
  for (const unsigned char* p = (const unsigned char*)s; *p; p++) {
    unsigned char c = *p;
    if (c >= 'A' && c <= 'Z') c = (unsigned char)(c + 32);
    h ^= (uint64_t)c;
    h *= 1099511628211ULL;
  }
  return h;
}

static void ppl_mem_fold_utf8(const char* src, char* dst, size_t cap);
static inline bool ppl_mem_is_alnum(char c);

/* Gera vetor semântico multi-granularidade (64 floats normalizados):
 * combina palavras normalizadas (2 projeções assinadas) + radicais PT-BR (stem 5..6 chars) + 4-gramas,
 * funcionando em <0.1ms na CPU mesmo quando o Transformer está isolado no worker_thread! */
static void ppl_mem_compute_emb(const char* text, float out[PPL_MEM_EMB_DIM], bool* has_emb) {
  memset(out, 0, PPL_MEM_EMB_DIM * sizeof(float));
  if (!text || !*text) { *has_emb = false; return; }

  char folded[1024];
  ppl_mem_fold_utf8(text, folded, sizeof(folded));
  size_t len = strlen(folded);
  if (len < 3) { *has_emb = false; return; }

  /* 1) Projeção por palavras e radicais PT-BR (captura sinônimos morfológicos: economia/economico, aprender/aprendizado) */
  const char* p = folded;
  int word_count = 0;
  while (*p && word_count < 96) {
    while (*p && !ppl_mem_is_alnum(*p)) p++;
    const char* start = p;
    while (*p && ppl_mem_is_alnum(*p)) p++;
    size_t wl = (size_t)(p - start);
    if (wl < 4) continue;
    word_count++;

    /* Hash 1 e Hash 2 da palavra completa (peso maior para termos mais específicos/longos) */
    uint32_t h1 = 2166136261U;
    uint32_t h2 = 33554467U;
    for (size_t i = 0; i < wl; i++) {
      uint8_t c = (uint8_t)start[i];
      h1 = (h1 ^ c) * 16777619U;
      h2 = (h2 ^ (uint8_t)(c + 17U)) * 2654435761U;
    }
    float w_word = (wl >= 7) ? 2.8f : 2.2f;
    out[h1 & (PPL_MEM_EMB_DIM - 1)] += (h1 & 64U) ? w_word : -w_word;
    out[h2 & (PPL_MEM_EMB_DIM - 1)] += (h2 & 64U) ? (w_word * 0.75f) : -(w_word * 0.75f);

    /* Hash do radical (primeiros 5 chars para palavras >= 6 chars) */
    if (wl >= 6) {
      size_t sl = (wl >= 8) ? 6 : 5;
      uint32_t hs = 2166136261U;
      for (size_t i = 0; i < sl; i++) {
        hs = (hs ^ (uint8_t)start[i]) * 16777619U;
      }
      out[hs & (PPL_MEM_EMB_DIM - 1)] += (hs & 64U) ? 2.0f : -2.0f;
    }
  }

  /* 2) Projeção complementar de 4-gramas normalizados (resiliência a pequenos erros de digitação) */
  size_t lim = len < 512 ? len : 512;
  for (size_t i = 0; i + 3 < lim; i++) {
    if (folded[i] == ' ' && folded[i + 1] == ' ') continue;
    uint32_t h = 2166136261U;
    for (size_t k = 0; k < 4; k++) {
      h = (h ^ (uint8_t)folded[i + k]) * 16777619U;
    }
    out[h & (PPL_MEM_EMB_DIM - 1)] += (h & 64U) ? 0.45f : -0.45f;
  }

  float norm = 0.0f;
  for (int d = 0; d < PPL_MEM_EMB_DIM; d++) norm += out[d] * out[d];
  if (norm > 1e-12f) {
    float inv = 1.0f / sqrtf(norm);
    for (int d = 0; d < PPL_MEM_EMB_DIM; d++) out[d] *= inv;
    *has_emb = true;
  } else {
    *has_emb = false;
  }
}

static bool ppl_ai_mem_add(const char* topic, const char* text) {
  if (!text || strlen(text) < 12) return false;
  pthread_mutex_lock(&g_ppl_mem_mtx);
  uint64_t h = ppl_mem_fnv1a_ci(text);
  if (g_ppl_mem_hashes) {
    for (uint32_t i = 0; i < g_ppl_mem_count; i++) {
      if (g_ppl_mem_hashes[i] == h) {
        pthread_mutex_unlock(&g_ppl_mem_mtx);
        return false; /* já memorizado */
      }
    }
  } else {
    for (uint32_t i = 0; i < g_ppl_mem_count; i++) {
      if (g_ppl_mem[i].hash == h) {
        pthread_mutex_unlock(&g_ppl_mem_mtx);
        return false;
      }
    }
  }
  if (g_ppl_mem_count >= g_ppl_mem_cap) {
    /* Crescimento ilimitado sob demanda: dobra até 8192 e depois cresce em blocos de +4096 enquanto houver RAM livre */
    bool can_grow = ppl_mem_has_free_ram_mb(PPL_MEM_MIN_FREE_RAM_MB);
    if (can_grow) {
      uint32_t ncap = (g_ppl_mem_cap == 0) ? 512U : (g_ppl_mem_cap < 8192U ? g_ppl_mem_cap * 2U : g_ppl_mem_cap + 4096U);
      PplMemEntry* np = (PplMemEntry*)realloc(g_ppl_mem, (size_t)ncap * sizeof(PplMemEntry));
      uint64_t* nh = np ? (uint64_t*)realloc(g_ppl_mem_hashes, (size_t)ncap * sizeof(uint64_t)) : NULL;
      if (np && nh) {
        g_ppl_mem = np;
        g_ppl_mem_hashes = nh;
        g_ppl_mem_cap = ncap;
      } else {
        if (np) g_ppl_mem = np;
        if (nh) g_ppl_mem_hashes = nh;
        can_grow = false;
      }
    }
    if (!can_grow) {
      if (g_ppl_mem_count == 0) {
        pthread_mutex_unlock(&g_ppl_mem_mtx);
        return false;
      }
      /* Proteção anti-OOM somente se a RAM livre cair abaixo de 384 MB */
      memmove(&g_ppl_mem[0], &g_ppl_mem[1], (size_t)(g_ppl_mem_count - 1) * sizeof(PplMemEntry));
      if (g_ppl_mem_hashes) {
        memmove(&g_ppl_mem_hashes[0], &g_ppl_mem_hashes[1], (size_t)(g_ppl_mem_count - 1) * sizeof(uint64_t));
      }
      g_ppl_mem_count--;
    }
  }
  uint32_t idx = g_ppl_mem_count++;
  PplMemEntry* e = &g_ppl_mem[idx];
  memset(e, 0, sizeof(PplMemEntry));
  e->hash = h;
  if (g_ppl_mem_hashes) g_ppl_mem_hashes[idx] = h;
  e->ts = (uint64_t)time(NULL);
  snprintf(e->topic, sizeof(e->topic), "%s", topic ? topic : "");
  snprintf(e->text, sizeof(e->text), "%s", text);
  ppl_mem_compute_emb(e->text, e->emb, &e->has_emb);
  pthread_mutex_unlock(&g_ppl_mem_mtx);
  return true;
}

static bool ppl_ai_mem_save(const char* path) {
  if (!path || !*path) return false;
  pthread_mutex_lock(&g_ppl_mem_mtx);
  char tmp_path[1024];
  snprintf(tmp_path, sizeof(tmp_path), "%s.tmp", path);
  FILE* f = fopen(tmp_path, "wb");
  if (!f) {
    pthread_mutex_unlock(&g_ppl_mem_mtx);
    return false;
  }
  bool ok = false;
  if (g_ppl_mem_count > 0) {
    size_t raw_bytes = (size_t)g_ppl_mem_count * sizeof(PplMemEntry);
    size_t comp_bytes = 0;
    uint8_t* comp = pplz_compress_buf((const uint8_t*)g_ppl_mem, raw_bytes, &comp_bytes);
    if (comp && comp_bytes > 0) {
      uint32_t hdr[2] = { PPL_MEM_MAGIC_Z, g_ppl_mem_count };
      ok = (fwrite(hdr, sizeof(uint32_t), 2, f) == 2) &&
           (fwrite(comp, 1, comp_bytes, f) == comp_bytes);
      free(comp);
    } else {
      free(comp);
      uint32_t hdr[2] = { PPL_MEM_MAGIC, g_ppl_mem_count };
      ok = (fwrite(hdr, sizeof(uint32_t), 2, f) == 2) &&
           (fwrite(g_ppl_mem, sizeof(PplMemEntry), g_ppl_mem_count, f) == g_ppl_mem_count);
    }
  } else {
    uint32_t hdr[2] = { PPL_MEM_MAGIC, 0U };
    ok = (fwrite(hdr, sizeof(uint32_t), 2, f) == 2);
  }
  fclose(f);
  if (ok) rename(tmp_path, path);
  else unlink(tmp_path);
  pthread_mutex_unlock(&g_ppl_mem_mtx);
  return ok;
}

static uint64_t ppl_ai_mem_load(const char* path) {
  if (!path || !*path) return 0ULL;
  pthread_mutex_lock(&g_ppl_mem_mtx);
  FILE* f = fopen(path, "rb");
  if (!f) {
    pthread_mutex_unlock(&g_ppl_mem_mtx);
    return (uint64_t)g_ppl_mem_count;
  }
  uint32_t hdr[2] = {0, 0};
  if (fread(hdr, sizeof(uint32_t), 2, f) != 2 ||
      (hdr[0] != PPL_MEM_MAGIC_Z && hdr[0] != PPL_MEM_MAGIC && hdr[0] != PPL_MEM_MAGIC_V1)) {
    fclose(f);
    pthread_mutex_unlock(&g_ppl_mem_mtx);
    return 0ULL;
  }
  long fsize = 0;
  if (fseek(f, 0, SEEK_END) == 0) {
    fsize = ftell(f);
    fseek(f, (long)(2 * sizeof(uint32_t)), SEEK_SET);
  }
  uint32_t cnt = hdr[1];
  if (hdr[0] == PPL_MEM_MAGIC_Z) {
    /* Formato v3 compactado com PPLZ-v1 + CRC32C! */
    if (fsize <= (long)(2 * sizeof(uint32_t))) {
      fclose(f);
      pthread_mutex_unlock(&g_ppl_mem_mtx);
      return 0ULL;
    }
    size_t comp_len = (size_t)(fsize - (long)(2 * sizeof(uint32_t)));
    uint8_t* comp = (uint8_t*)malloc(comp_len);
    if (!comp || fread(comp, 1, comp_len, f) != comp_len) {
      free(comp);
      fclose(f);
      pthread_mutex_unlock(&g_ppl_mem_mtx);
      return 0ULL;
    }
    fclose(f);
    size_t raw_len = 0;
    uint8_t* raw = pplz_decompress_buf(comp, comp_len, &raw_len);
    free(comp);
    if (!raw || raw_len != (size_t)cnt * sizeof(PplMemEntry)) {
      free(raw);
      pthread_mutex_unlock(&g_ppl_mem_mtx);
      return 0ULL;
    }
    if (cnt > g_ppl_mem_cap) {
      PplMemEntry* np = (PplMemEntry*)realloc(g_ppl_mem, (size_t)cnt * sizeof(PplMemEntry));
      uint64_t* nh = np ? (uint64_t*)realloc(g_ppl_mem_hashes, (size_t)cnt * sizeof(uint64_t)) : NULL;
      if (!np || !nh) {
        if (np) g_ppl_mem = np;
        if (nh) g_ppl_mem_hashes = nh;
        free(raw);
        pthread_mutex_unlock(&g_ppl_mem_mtx);
        return 0ULL;
      }
      g_ppl_mem = np;
      g_ppl_mem_hashes = nh;
      g_ppl_mem_cap = cnt;
    }
    memcpy(g_ppl_mem, raw, raw_len);
    free(raw);
    g_ppl_mem_count = cnt;
    for (uint32_t i = 0; i < cnt; i++) {
      g_ppl_mem_hashes[i] = g_ppl_mem[i].hash;
      ppl_mem_compute_emb(g_ppl_mem[i].text, g_ppl_mem[i].emb, &g_ppl_mem[i].has_emb);
    }
    pthread_mutex_unlock(&g_ppl_mem_mtx);
    return (uint64_t)g_ppl_mem_count;
  }

  /* Formatos legados v1/v2 sem compressão: valida integridade pelo tamanho real do arquivo */
  size_t entry_sz = (hdr[0] == PPL_MEM_MAGIC) ? sizeof(PplMemEntry) : sizeof(PplMemEntryV1);
  if (fsize < (long)(2 * sizeof(uint32_t)) ||
      (uint64_t)cnt > ((uint64_t)(fsize - (long)(2 * sizeof(uint32_t))) / (uint64_t)entry_sz)) {
    fclose(f);
    pthread_mutex_unlock(&g_ppl_mem_mtx);
    return 0ULL;
  }
  if (cnt > g_ppl_mem_cap) {
    PplMemEntry* np = (PplMemEntry*)realloc(g_ppl_mem, (size_t)cnt * sizeof(PplMemEntry));
    uint64_t* nh = np ? (uint64_t*)realloc(g_ppl_mem_hashes, (size_t)cnt * sizeof(uint64_t)) : NULL;
    if (!np || !nh) {
      if (np) g_ppl_mem = np;
      if (nh) g_ppl_mem_hashes = nh;
      fclose(f);
      pthread_mutex_unlock(&g_ppl_mem_mtx);
      return 0ULL;
    }
    g_ppl_mem = np;
    g_ppl_mem_hashes = nh;
    g_ppl_mem_cap = cnt;
  }
  if (hdr[0] == PPL_MEM_MAGIC) {
    if (cnt > 0 && fread(g_ppl_mem, sizeof(PplMemEntry), cnt, f) == cnt) {
      g_ppl_mem_count = cnt;
      for (uint32_t i = 0; i < cnt; i++) g_ppl_mem_hashes[i] = g_ppl_mem[i].hash;
    }
  } else if (hdr[0] == PPL_MEM_MAGIC_V1 && cnt > 0) {
    /* Migração automática sem perda de v1 (320 bytes) para v2 (800 bytes) */
    PplMemEntryV1* old = (PplMemEntryV1*)malloc((size_t)cnt * sizeof(PplMemEntryV1));
    if (old && fread(old, sizeof(PplMemEntryV1), cnt, f) == cnt) {
      for (uint32_t i = 0; i < cnt; i++) {
        memset(&g_ppl_mem[i], 0, sizeof(PplMemEntry));
        g_ppl_mem[i].hash = old[i].hash;
        g_ppl_mem_hashes[i] = old[i].hash;
        g_ppl_mem[i].ts = old[i].ts;
        memcpy(g_ppl_mem[i].topic, old[i].topic, sizeof(old[i].topic));
        snprintf(g_ppl_mem[i].text, sizeof(g_ppl_mem[i].text), "%s", old[i].text);
        memcpy(g_ppl_mem[i].emb, old[i].emb, sizeof(old[i].emb));
        g_ppl_mem[i].has_emb = old[i].has_emb;
      }
      g_ppl_mem_count = cnt;
    }
    if (old) free(old);
  }
  fclose(f);
  pthread_mutex_unlock(&g_ppl_mem_mtx);
  return (uint64_t)g_ppl_mem_count;
}

static uint64_t ppl_ai_mem_count(void) {
  return (uint64_t)g_ppl_mem_count;
}

static bool ppl_ai_mem_clear(void) {
  pthread_mutex_lock(&g_ppl_mem_mtx);
  g_ppl_mem_count = 0;
  pthread_mutex_unlock(&g_ppl_mem_mtx);
  return true;
}

static const char* ppl_ai_mem_get(uint64_t idx) {
  pthread_mutex_lock(&g_ppl_mem_mtx);
  g_ppl_mem_entry_out[0] = '\0';
  if (idx < (uint64_t)g_ppl_mem_count && g_ppl_mem) {
    PplMemEntry* e = &g_ppl_mem[(uint32_t)idx];
    snprintf(g_ppl_mem_entry_out, sizeof(g_ppl_mem_entry_out), "%s\t%s", e->topic, e->text);
  }
  pthread_mutex_unlock(&g_ppl_mem_mtx);
  return g_ppl_mem_entry_out;
}

/* Normalização UTF-8 ultrarrápida em C11: minúsculas + remoção de acentos PT-BR (á/ã/ç/é/ó/ú -> a/a/c/e/o/u) */
static void ppl_mem_fold_utf8(const char* src, char* dst, size_t cap) {
  if (!dst || cap == 0) return;
  size_t o = 0;
  const unsigned char* p = (const unsigned char*)(src ? src : "");
  while (*p && o + 1 < cap) {
    unsigned char c = *p++;
    if (c < 128) {
      if (c >= 'A' && c <= 'Z') c = (unsigned char)(c + 32);
      dst[o++] = (char)c;
    } else if (c == 0xC3 && *p) {
      unsigned char c2 = *p++;
      char f = ' ';
      if ((c2 >= 0x80 && c2 <= 0x85) || (c2 >= 0xA0 && c2 <= 0xA5)) f = 'a';
      else if (c2 == 0x87 || c2 == 0xA7) f = 'c';
      else if ((c2 >= 0x88 && c2 <= 0x8B) || (c2 >= 0xA8 && c2 <= 0xAB)) f = 'e';
      else if ((c2 >= 0x8C && c2 <= 0x8F) || (c2 >= 0xAC && c2 <= 0xAF)) f = 'i';
      else if (c2 == 0x91 || c2 == 0xB1) f = 'n';
      else if ((c2 >= 0x92 && c2 <= 0x96) || (c2 >= 0xB2 && c2 <= 0xB6)) f = 'o';
      else if ((c2 >= 0x99 && c2 <= 0x9C) || (c2 >= 0xB9 && c2 <= 0xBC)) f = 'u';
      else if (c2 == 0x9D || c2 == 0xBD || c2 == 0xBF) f = 'y';
      dst[o++] = f;
    } else {
      dst[o++] = ' ';
    }
  }
  dst[o] = '\0';
}

static inline bool ppl_mem_is_alnum(char c) {
  return (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9');
}

/* Match por fronteira real de palavra (aceita plural simples s/es para palavras >= 5 letras; impede "brasil" casar com "brasileirao" ou "historia" com "historica") */
static bool ppl_mem_contains_word(const char* hay, const char* word, size_t wlen) {
  if (!hay || !word || wlen == 0) return false;
  const char* p = hay;
  while ((p = strstr(p, word)) != NULL) {
    bool left_ok = (p == hay) || !ppl_mem_is_alnum(p[-1]);
    if (left_ok) {
      char after = p[wlen];
      if (!ppl_mem_is_alnum(after)) return true;
      if (wlen >= 5 && after == 's' && !ppl_mem_is_alnum(p[wlen + 1])) return true;
      if (wlen >= 5 && after == 'e' && p[wlen + 1] == 's' && !ppl_mem_is_alnum(p[wlen + 2])) return true;
    }
    p += 1;
  }
  return false;
}

/* Match por radical PT-BR (primeiros 6 chars de palavras >= 7 letras, ex.: "economia" <-> "economico") */
static bool ppl_mem_contains_stem(const char* hay, const char* word, size_t wlen) {
  if (!hay || !word || wlen < 7) return false;
  size_t slen = 6;
  char stem[8];
  memcpy(stem, word, slen);
  stem[slen] = '\0';
  const char* p = hay;
  while ((p = strstr(p, stem)) != NULL) {
    bool left_ok = (p == hay) || !ppl_mem_is_alnum(p[-1]);
    if (left_ok) return true;
    p += 1;
  }
  return false;
}

/* Busca híbrida v3 ultrarrápida em C11: Palavra + Radical PT-BR + Frase Exata + Vetor Semântico Multi-Granularidade */
static const char* ppl_ai_mem_recall(const char* query, uint64_t top_k) {
  pthread_mutex_lock(&g_ppl_mem_mtx);
  g_ppl_mem_out[0] = '\0';
  if (!query || !*query || g_ppl_mem_count == 0) {
    pthread_mutex_unlock(&g_ppl_mem_mtx);
    return g_ppl_mem_out;
  }
  int k = (int)(top_k == 0 ? 4 : (top_k > 16 ? 16 : top_k));
  float qemb[PPL_MEM_EMB_DIM];
  bool qhas = false;
  ppl_mem_compute_emb(query, qemb, &qhas);

  static const char* mem_stop_clean[] = {
    "que", "com", "por", "nao", "sim", "uma", "uns", "dos", "das", "nos", "nas", "seu", "sua",
    "ele", "ela", "sao", "foi", "era", "ter", "ser", "tem", "vai", "mas", "nem", "sem", "ate",
    "sob", "dia", "mes", "ano", "ver", "voce", "voces", "fazer", "sabe", "sabes", "como", "para",
    "sobre", "quais", "qual", "mais", "muito", "isso", "aqui", "pode", "podem", "esta", "estao",
    "tudo", "hoje", "agora", "quero", "preciso", "onde", "quem", "quando", "porque", "coisa",
    "coisas", "falar", "fale", "diga", "ajudar", "ajuda", "explique", "explica", "frase", "frases",
    "tenho", "esse", "essa", "este", "pelo", "pela", "numa", "umas", "seus", "suas",
    "funciona", "funcionam", "funcionar", "significa", "diferenca", "melhor", "melhores",
    "serve", "servem", "usando", "usar", "alguns", "algumas", "tambem", "ainda", "muitos",
    "muitas", "forma", "formas", "entao", "depois", "antes", "mesmo", "mesma", "outro", "outra",
    "todos", "todas", "nosso", "nossa", "dessa", "desse", "nesta", "neste", "tipos", "exemplos",
    "resumo", "detalhes", "principais", "conte", "sobre", "the", "what", "how", "why", "and", "for", NULL
  };

  char qfold[512];
  ppl_mem_fold_utf8(query, qfold, sizeof(qfold));
  char words[8][32];
  size_t wlens[8];
  int nw = 0;
  const char* p = qfold;
  while (*p && nw < 8) {
    while (*p && !ppl_mem_is_alnum(*p)) p++;
    int wl = 0;
    while (*p && ppl_mem_is_alnum(*p)) {
      if (wl < 31) words[nw][wl++] = *p;
      p++;
    }
    words[nw][wl] = '\0';
    if (wl >= 3) {
      bool is_sw = false;
      for (int s = 0; mem_stop_clean[s]; s++) {
        if (strcmp(words[nw], mem_stop_clean[s]) == 0) { is_sw = true; break; }
      }
      if (!is_sw) {
        bool dup = false;
        for (int j = 0; j < nw; j++) {
          if (strcmp(words[j], words[nw]) == 0) { dup = true; break; }
        }
        if (!dup) {
          wlens[nw] = (size_t)wl;
          nw++;
        }
      }
    }
  }
  if (nw == 0) {
    pthread_mutex_unlock(&g_ppl_mem_mtx);
    return g_ppl_mem_out;
  }

  /* Monta frase exata limpa da consulta (removendo prefixos comuns "o que e ", "como funciona ", etc.) */
  const char* qclean = qfold;
  while (*qclean == ' ') qclean++;
  static const char* q_prefixes[] = {
    "o que e a ", "o que e o ", "o que e um ", "o que e uma ", "o que e ",
    "como funciona a ", "como funciona o ", "como funciona ", "como funcionam os ", "como funcionam as ",
    "fale sobre a ", "fale sobre o ", "fale sobre ", "me fale sobre ", "explique a ", "explique o ", "explique ",
    "qual e a ", "qual e o ", "qual e ", "quem foi ", "quem e ", NULL
  };
  for (int pi = 0; q_prefixes[pi]; pi++) {
    size_t pl = strlen(q_prefixes[pi]);
    if (strncmp(qclean, q_prefixes[pi], pl) == 0) { qclean += pl; break; }
  }
  char phrase[128];
  phrase[0] = '\0';
  size_t qcl = strlen(qclean);
  while (qcl > 0 && !ppl_mem_is_alnum(qclean[qcl - 1])) qcl--;
  if (qcl >= 6 && qcl < sizeof(phrase) - 1 && strchr(qclean, ' ') != NULL) {
    memcpy(phrase, qclean, qcl);
    phrase[qcl] = '\0';
  } else if (nw >= 2) {
    snprintf(phrase, sizeof(phrase), "%s %s", words[0], words[1]);
  }
  bool query_wants_sports_or_gossip =
    (strstr(qfold, "futebol") != NULL) || (strstr(qfold, "brasileir") != NULL) ||
    (strstr(qfold, "placar") != NULL) || (strstr(qfold, "novela") != NULL) ||
    (strstr(qfold, "bbb") != NULL) || (strstr(qfold, "fofoca") != NULL) ||
    (strstr(qfold, "cotacao") != NULL) || (strstr(qfold, "preco") != NULL);

  int best_idx[16];
  float best_sc[16];
  for (int i = 0; i < 16; i++) { best_idx[i] = -1; best_sc[i] = -999.0f; }

  int min_hits = (nw <= 1) ? 1 : (nw == 2 ? 2 : (int)((nw * 2 + 2) / 3));

  for (uint32_t i = 0; i < g_ppl_mem_count; i++) {
    PplMemEntry* e = &g_ppl_mem[i];
    char tfold[112];
    char bfold[804];
    ppl_mem_fold_utf8(e->topic, tfold, sizeof(tfold));
    ppl_mem_fold_utf8(e->text, bfold, sizeof(bfold));

    float lex_hits_f = 0.0f;
    float topic_lex = 0.0f;
    float head_lex = 0.0f;
    for (int w = 0; w < nw; w++) {
      bool in_t = ppl_mem_contains_word(tfold, words[w], wlens[w]);
      bool in_b = ppl_mem_contains_word(bfold, words[w], wlens[w]);
      if (in_t) topic_lex += 1.0f;
      if (in_t || in_b) {
        lex_hits_f += 1.0f;
        /* Bônus se a palavra-chave aparece logo nos primeiros 90 caracteres (título / definição!) */
        char head90[96];
        strncpy(head90, bfold, 90);
        head90[90] = '\0';
        if (ppl_mem_contains_word(head90, words[w], wlens[w])) head_lex += 1.0f;
      } else if (wlens[w] >= 7 && (ppl_mem_contains_stem(tfold, words[w], wlens[w]) || ppl_mem_contains_stem(bfold, words[w], wlens[w]))) {
        lex_hits_f += 0.75f;
      }
    }

    float cos_sim = 0.0f;
    if (qhas && e->has_emb) {
      for (int d = 0; d < PPL_MEM_EMB_DIM; d++) cos_sim += qemb[d] * e->emb[d];
    }

    /* Permite matches semânticos fortes (cosseno alto + radical/sinônimo) mesmo sem repetir todas as palavras exatas */
    bool passes_lex = (lex_hits_f + 0.01f) >= (float)min_hits;
    bool passes_sem = (cos_sim >= 0.42f && lex_hits_f >= 0.75f) || (cos_sim >= 0.56f);
    if (!passes_lex && !passes_sem) continue;

    float score = lex_hits_f * 3.0f + topic_lex * 2.2f + head_lex * 1.4f + (cos_sim > 0.0f ? cos_sim * 4.5f : 0.0f);

    /* Bônus forte de frase exata limpa (ex: "historia do brasil", "inteligencia artificial") */
    if (phrase[0] && (strstr(bfold, phrase) != NULL || strstr(tfold, phrase) != NULL)) {
      score += 8.0f;
    }

    /* Evita falso positivo de artigos genéricos do portal "Brasil Escola" quando o usuário perguntou sobre o Brasil */
    if (strstr(bfold, "brasil escola") != NULL && (!phrase[0] || strstr(bfold, phrase) == NULL)) {
      score -= 4.0f;
    }

    /* Bônus forte para regras verificadas do usuário */
    if (strstr(bfold, "regra/correcao verificada") != NULL) {
      score += 12.0f;
    }

    /* Bônus para fontes enciclopédicas, educacionais, científicas e técnicas */
    if (strstr(bfold, "wikipedia.org") != NULL || strstr(bfold, "todamateria.com") != NULL ||
        strstr(bfold, "brasilescola.uol") != NULL || strstr(bfold, "infoescola.com") != NULL ||
        strstr(bfold, "developer.mozilla.org") != NULL || strstr(bfold, "fapesp.br") != NULL ||
        strstr(bfold, "drauziovarella.uol") != NULL || strstr(bfold, "nasa.gov") != NULL ||
        strstr(bfold, "ibge.gov.br") != NULL) {
      score += 3.5f;
    }

    /* Bônus de definição direta no início do texto ("fotossintese e o processo...") */
    if (nw >= 1 && strncmp(bfold, words[0], wlens[0]) == 0) {
      score += 2.5f;
    }

    /* Penalidades severas contra lixo, fragmentos soltos e auto-eco de perguntas sintéticas */
    if (strncmp(bfold, "o que voce sabe sobre", 21) == 0 ||
        strncmp(bfold, "o que ha de mais relevante", 26) == 0 ||
        strncmp(bfold, "quais sao os detalhes", 21) == 0 ||
        strncmp(bfold, "resuma as principais", 20) == 0) {
      score -= 6.0f;
    }
    if (strstr(bfold, "[parte 2]") != NULL || strstr(bfold, "[parte 3]") != NULL ||
        strstr(bfold, "[parte 4]") != NULL || strstr(bfold, "[parte 5]") != NULL ||
        strstr(bfold, "[parte 6]") != NULL) {
      score -= 3.2f;
    }
    if (!query_wants_sports_or_gossip && (
        strstr(bfold, "brasileirao") != NULL || strstr(bfold, "serie a") != NULL ||
        strstr(bfold, "bbb ") != NULL || strstr(bfold, "novela") != NULL ||
        strstr(bfold, "horoscopo") != NULL || strstr(bfold, "fofoca") != NULL ||
        strstr(bfold, "palpite") != NULL || strstr(bfold, "cotacao ") != NULL ||
        strstr(bfold, "aposta") != NULL || strstr(bfold, "cassino") != NULL)) {
      score -= 5.0f;
    }

    if (score < 2.2f) continue;

    /* Insere no top-K ordenado (>= favorece registros mais recentes em caso de empate) */
    for (int slot = 0; slot < k; slot++) {
      if (score >= best_sc[slot]) {
        for (int mv = k - 1; mv > slot; mv--) {
          best_sc[mv] = best_sc[mv - 1];
          best_idx[mv] = best_idx[mv - 1];
        }
        best_sc[slot] = score;
        best_idx[slot] = (int)i;
        break;
      }
    }
  }

  size_t off = 0;
  for (int slot = 0; slot < k; slot++) {
    if (best_idx[slot] < 0) break;
    const char* txt = g_ppl_mem[best_idx[slot]].text;
    size_t tl = strlen(txt);
    if (off + tl + 2 < sizeof(g_ppl_mem_out)) {
      if (off > 0) g_ppl_mem_out[off++] = '\n';
      memcpy(g_ppl_mem_out + off, txt, tl);
      off += tl;
      g_ppl_mem_out[off] = '\0';
    }
  }

  pthread_mutex_unlock(&g_ppl_mem_mtx);
  return g_ppl_mem_out;
}

#endif /* PPL_AI_ENGINE_H */
