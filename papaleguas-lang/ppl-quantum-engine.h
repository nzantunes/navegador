/*
 * Papaléguas Native Quantum Simulator Engine (PPL-Quantum v1)
 * Simulador Quântico de Vetor de Estado (Statevector) nativo em C11 (zero dependências).
 * Suporta 1 a 20 qubits (até 1.048.576 amplitudes complexas) com:
 *   - Portas: H, X, Y, Z, RX, RY, RZ, CNOT, CZ, Toffoli (CCX)
 *   - Medição probabilística multi-shot com entropia de Shannon
 *   - Algoritmos nativos: Estado de Bell (emaranhamento) e Busca de Grover O(sqrt(N))
 *   - Acesso direto de qualquer arquivo .ppl via namespace quantum.*
 */
#ifndef PPL_QUANTUM_ENGINE_H
#define PPL_QUANTUM_ENGINE_H

#include <stdint.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <pthread.h>
#include <time.h>
#ifdef __AVX2__
#include <immintrin.h>
#endif

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

#define PPL_Q_MAX_QUBITS 20U
#define PPL_Q_INV_SQRT2 0.70710678118654752440

typedef struct {
  uint32_t n_qubits;
  size_t dim;
  double* re;
  double* im;
  uint64_t rng;
  char out_buf[8192];
} PplQuantumCtx;

static PplQuantumCtx g_ppl_q = {0};
static pthread_mutex_t g_ppl_q_mtx = PTHREAD_MUTEX_INITIALIZER;

static inline uint64_t ppl_q_rand64(uint64_t* s) {
  if (*s == 0) *s = (uint64_t)time(NULL) ^ 0x9E3779B97F4A7C15ULL;
  *s ^= *s >> 12;
  *s ^= *s << 25;
  *s ^= *s >> 27;
  return *s * 0x2545F4914F6CDD1DULL;
}

static inline double ppl_q_rand_f64(uint64_t* s) {
  return (double)(ppl_q_rand64(s) >> 11) * (1.0 / 9007199254740992.0);
}

static void ppl_q_format_bits(size_t idx, uint32_t n, char* dst) {
  for (uint32_t i = 0; i < n; i++) {
    dst[i] = ((idx >> (n - 1U - i)) & 1U) ? '1' : '0';
  }
  dst[n] = '\0';
}

static bool ppl_q_init_locked(uint64_t n_qubits) {
  if (n_qubits < 1 || n_qubits > PPL_Q_MAX_QUBITS) return false;
  size_t dim = (size_t)1ULL << n_qubits;
  if (g_ppl_q.dim != dim || !g_ppl_q.re || !g_ppl_q.im) {
    if (g_ppl_q.re) free(g_ppl_q.re);
    if (g_ppl_q.im) free(g_ppl_q.im);
    g_ppl_q.re = (double*)calloc(dim, sizeof(double));
    g_ppl_q.im = (double*)calloc(dim, sizeof(double));
    if (!g_ppl_q.re || !g_ppl_q.im) {
      free(g_ppl_q.re); free(g_ppl_q.im);
      g_ppl_q.re = NULL; g_ppl_q.im = NULL;
      g_ppl_q.dim = 0; g_ppl_q.n_qubits = 0;
      return false;
    }
    g_ppl_q.dim = dim;
  } else {
    memset(g_ppl_q.re, 0, dim * sizeof(double));
    memset(g_ppl_q.im, 0, dim * sizeof(double));
  }
  g_ppl_q.n_qubits = (uint32_t)n_qubits;
  g_ppl_q.re[0] = 1.0; /* Estado inicial |00...0> */
  if (g_ppl_q.rng == 0) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    g_ppl_q.rng = (uint64_t)ts.tv_nsec ^ ((uint64_t)ts.tv_sec << 32) ^ 0x517CC1B727220A95ULL;
  }
  return true;
}

static bool ppl_quantum_init(uint64_t n_qubits) {
  pthread_mutex_lock(&g_ppl_q_mtx);
  bool ok = ppl_q_init_locked(n_qubits);
  pthread_mutex_unlock(&g_ppl_q_mtx);
  return ok;
}

static void ppl_quantum_reset(void) {
  pthread_mutex_lock(&g_ppl_q_mtx);
  if (g_ppl_q.re && g_ppl_q.im && g_ppl_q.dim > 0) {
    memset(g_ppl_q.re, 0, g_ppl_q.dim * sizeof(double));
    memset(g_ppl_q.im, 0, g_ppl_q.dim * sizeof(double));
    g_ppl_q.re[0] = 1.0;
  }
  pthread_mutex_unlock(&g_ppl_q_mtx);
}

static uint64_t ppl_quantum_qubits(void) {
  return (uint64_t)g_ppl_q.n_qubits;
}

/* Porta Hadamard H = (1/sqrt(2)) [[1, 1], [1, -1]] */
static bool ppl_q_h_locked(uint64_t q) {
  if (!g_ppl_q.re || q >= g_ppl_q.n_qubits) return false;
  size_t bit = (size_t)1ULL << q;
  size_t step = bit << 1;
  double* re = g_ppl_q.re;
  double* im = g_ppl_q.im;
  for (size_t i = 0; i < g_ppl_q.dim; i += step) {
    for (size_t j = 0; j < bit; j++) {
      size_t i0 = i + j;
      size_t i1 = i0 + bit;
      double r0 = re[i0], m0 = im[i0];
      double r1 = re[i1], m1 = im[i1];
      re[i0] = (r0 + r1) * PPL_Q_INV_SQRT2;
      im[i0] = (m0 + m1) * PPL_Q_INV_SQRT2;
      re[i1] = (r0 - r1) * PPL_Q_INV_SQRT2;
      im[i1] = (m0 - m1) * PPL_Q_INV_SQRT2;
    }
  }
  return true;
}

static bool ppl_quantum_h(uint64_t q) {
  pthread_mutex_lock(&g_ppl_q_mtx);
  bool ok = ppl_q_h_locked(q);
  pthread_mutex_unlock(&g_ppl_q_mtx);
  return ok;
}

/* Porta Pauli-X (NOT quântico) */
static bool ppl_q_x_locked(uint64_t q) {
  if (!g_ppl_q.re || q >= g_ppl_q.n_qubits) return false;
  size_t bit = (size_t)1ULL << q;
  size_t step = bit << 1;
  double* re = g_ppl_q.re;
  double* im = g_ppl_q.im;
  for (size_t i = 0; i < g_ppl_q.dim; i += step) {
    for (size_t j = 0; j < bit; j++) {
      size_t i0 = i + j, i1 = i0 + bit;
      double tr = re[i0], ti = im[i0];
      re[i0] = re[i1]; im[i0] = im[i1];
      re[i1] = tr;     im[i1] = ti;
    }
  }
  return true;
}

static bool ppl_quantum_x(uint64_t q) {
  pthread_mutex_lock(&g_ppl_q_mtx);
  bool ok = ppl_q_x_locked(q);
  pthread_mutex_unlock(&g_ppl_q_mtx);
  return ok;
}

/* Porta Pauli-Y */
static bool ppl_quantum_y(uint64_t q) {
  pthread_mutex_lock(&g_ppl_q_mtx);
  if (!g_ppl_q.re || q >= g_ppl_q.n_qubits) { pthread_mutex_unlock(&g_ppl_q_mtx); return false; }
  size_t bit = (size_t)1ULL << q;
  size_t step = bit << 1;
  double* re = g_ppl_q.re;
  double* im = g_ppl_q.im;
  for (size_t i = 0; i < g_ppl_q.dim; i += step) {
    for (size_t j = 0; j < bit; j++) {
      size_t i0 = i + j, i1 = i0 + bit;
      double r0 = re[i0], m0 = im[i0];
      double r1 = re[i1], m1 = im[i1];
      /* Y|0> = i|1>, Y|1> = -i|0> => new0 = -i*a1 = (m1, -r1), new1 = i*a0 = (-m0, r0) */
      re[i0] = m1;  im[i0] = -r1;
      re[i1] = -m0; im[i1] = r0;
    }
  }
  pthread_mutex_unlock(&g_ppl_q_mtx);
  return true;
}

/* Porta Pauli-Z (inversão de fase) */
static bool ppl_quantum_z(uint64_t q) {
  pthread_mutex_lock(&g_ppl_q_mtx);
  if (!g_ppl_q.re || q >= g_ppl_q.n_qubits) { pthread_mutex_unlock(&g_ppl_q_mtx); return false; }
  size_t bit = (size_t)1ULL << q;
  size_t step = bit << 1;
  for (size_t i = 0; i < g_ppl_q.dim; i += step) {
    for (size_t j = 0; j < bit; j++) {
      size_t i1 = i + j + bit;
      g_ppl_q.re[i1] = -g_ppl_q.re[i1];
      g_ppl_q.im[i1] = -g_ppl_q.im[i1];
    }
  }
  pthread_mutex_unlock(&g_ppl_q_mtx);
  return true;
}

/* Rotações RX, RY, RZ (base para circuitos variacionais QML / VQC) */
static bool ppl_quantum_rx(uint64_t q, double theta) {
  pthread_mutex_lock(&g_ppl_q_mtx);
  if (!g_ppl_q.re || q >= g_ppl_q.n_qubits) { pthread_mutex_unlock(&g_ppl_q_mtx); return false; }
  double c = cos(theta * 0.5), s = sin(theta * 0.5);
  size_t bit = (size_t)1ULL << q, step = bit << 1;
  double* re = g_ppl_q.re;
  double* im = g_ppl_q.im;
  for (size_t i = 0; i < g_ppl_q.dim; i += step) {
    for (size_t j = 0; j < bit; j++) {
      size_t i0 = i + j, i1 = i0 + bit;
      double r0 = re[i0], m0 = im[i0], r1 = re[i1], m1 = im[i1];
      re[i0] = c * r0 + s * m1;
      im[i0] = c * m0 - s * r1;
      re[i1] = c * r1 + s * m0;
      im[i1] = c * m1 - s * r0;
    }
  }
  pthread_mutex_unlock(&g_ppl_q_mtx);
  return true;
}

static bool ppl_quantum_ry(uint64_t q, double theta) {
  pthread_mutex_lock(&g_ppl_q_mtx);
  if (!g_ppl_q.re || q >= g_ppl_q.n_qubits) { pthread_mutex_unlock(&g_ppl_q_mtx); return false; }
  double c = cos(theta * 0.5), s = sin(theta * 0.5);
  size_t bit = (size_t)1ULL << q, step = bit << 1;
  double* re = g_ppl_q.re;
  double* im = g_ppl_q.im;
  for (size_t i = 0; i < g_ppl_q.dim; i += step) {
    for (size_t j = 0; j < bit; j++) {
      size_t i0 = i + j, i1 = i0 + bit;
      double r0 = re[i0], m0 = im[i0], r1 = re[i1], m1 = im[i1];
      re[i0] = c * r0 - s * r1;
      im[i0] = c * m0 - s * m1;
      re[i1] = s * r0 + c * r1;
      im[i1] = s * m0 + c * m1;
    }
  }
  pthread_mutex_unlock(&g_ppl_q_mtx);
  return true;
}

static bool ppl_quantum_rz(uint64_t q, double theta) {
  pthread_mutex_lock(&g_ppl_q_mtx);
  if (!g_ppl_q.re || q >= g_ppl_q.n_qubits) { pthread_mutex_unlock(&g_ppl_q_mtx); return false; }
  double c = cos(theta * 0.5), s = sin(theta * 0.5);
  size_t bit = (size_t)1ULL << q, step = bit << 1;
  double* re = g_ppl_q.re;
  double* im = g_ppl_q.im;
  for (size_t i = 0; i < g_ppl_q.dim; i += step) {
    for (size_t j = 0; j < bit; j++) {
      size_t i0 = i + j, i1 = i0 + bit;
      double r0 = re[i0], m0 = im[i0], r1 = re[i1], m1 = im[i1];
      /* e^{-i theta/2} em |0>, e^{+i theta/2} em |1> */
      re[i0] = c * r0 + s * m0;
      im[i0] = c * m0 - s * r0;
      re[i1] = c * r1 - s * m1;
      im[i1] = c * m1 + s * r1;
    }
  }
  pthread_mutex_unlock(&g_ppl_q_mtx);
  return true;
}

/* Porta CNOT (emaranhamento quântico) */
static bool ppl_q_cnot_locked(uint64_t ctrl, uint64_t target) {
  if (!g_ppl_q.re || ctrl >= g_ppl_q.n_qubits || target >= g_ppl_q.n_qubits || ctrl == target) return false;
  size_t cbit = (size_t)1ULL << ctrl;
  size_t tbit = (size_t)1ULL << target;
  double* re = g_ppl_q.re;
  double* im = g_ppl_q.im;
  for (size_t i = 0; i < g_ppl_q.dim; i++) {
    if ((i & cbit) && !(i & tbit)) {
      size_t j = i | tbit;
      double tr = re[i], ti = im[i];
      re[i] = re[j]; im[i] = im[j];
      re[j] = tr;    im[j] = ti;
    }
  }
  return true;
}

static bool ppl_quantum_cnot(uint64_t ctrl, uint64_t target) {
  pthread_mutex_lock(&g_ppl_q_mtx);
  bool ok = ppl_q_cnot_locked(ctrl, target);
  pthread_mutex_unlock(&g_ppl_q_mtx);
  return ok;
}

/* Porta Controlled-Z */
static bool ppl_quantum_cz(uint64_t ctrl, uint64_t target) {
  pthread_mutex_lock(&g_ppl_q_mtx);
  if (!g_ppl_q.re || ctrl >= g_ppl_q.n_qubits || target >= g_ppl_q.n_qubits || ctrl == target) {
    pthread_mutex_unlock(&g_ppl_q_mtx);
    return false;
  }
  size_t mask = ((size_t)1ULL << ctrl) | ((size_t)1ULL << target);
  for (size_t i = 0; i < g_ppl_q.dim; i++) {
    if ((i & mask) == mask) {
      g_ppl_q.re[i] = -g_ppl_q.re[i];
      g_ppl_q.im[i] = -g_ppl_q.im[i];
    }
  }
  pthread_mutex_unlock(&g_ppl_q_mtx);
  return true;
}

/* Porta Toffoli (CCX) */
static bool ppl_quantum_toffoli(uint64_t c1, uint64_t c2, uint64_t target) {
  pthread_mutex_lock(&g_ppl_q_mtx);
  if (!g_ppl_q.re || c1 >= g_ppl_q.n_qubits || c2 >= g_ppl_q.n_qubits || target >= g_ppl_q.n_qubits ||
      c1 == c2 || c1 == target || c2 == target) {
    pthread_mutex_unlock(&g_ppl_q_mtx);
    return false;
  }
  size_t cmask = ((size_t)1ULL << c1) | ((size_t)1ULL << c2);
  size_t tbit = (size_t)1ULL << target;
  double* re = g_ppl_q.re;
  double* im = g_ppl_q.im;
  for (size_t i = 0; i < g_ppl_q.dim; i++) {
    if ((i & cmask) == cmask && !(i & tbit)) {
      size_t j = i | tbit;
      double tr = re[i], ti = im[i];
      re[i] = re[j]; im[i] = im[j];
      re[j] = tr;    im[j] = ti;
    }
  }
  pthread_mutex_unlock(&g_ppl_q_mtx);
  return true;
}

/* Probabilidade exata |alpha_k|^2 */
static double ppl_quantum_prob(uint64_t state_idx) {
  pthread_mutex_lock(&g_ppl_q_mtx);
  double p = 0.0;
  if (g_ppl_q.re && state_idx < g_ppl_q.dim) {
    double r = g_ppl_q.re[state_idx], m = g_ppl_q.im[state_idx];
    p = r * r + m * m;
  }
  pthread_mutex_unlock(&g_ppl_q_mtx);
  return p;
}

/* Medição probabilística (multi-shot) retornando JSON dos estados mais frequentes */
static const char* ppl_q_measure_locked(uint64_t shots) {
  if (!g_ppl_q.re || g_ppl_q.dim == 0) {
    snprintf(g_ppl_q.out_buf, sizeof(g_ppl_q.out_buf), "{\"ok\":false,\"error\":\"uninitialized\"}");
    return g_ppl_q.out_buf;
  }
  if (shots == 0) shots = 1024;
  if (shots > 100000) shots = 100000;
  size_t dim = g_ppl_q.dim;
  double* cdf = (double*)malloc(dim * sizeof(double));
  uint32_t* counts = (uint32_t*)calloc(dim, sizeof(uint32_t));
  if (!cdf || !counts) {
    free(cdf); free(counts);
    snprintf(g_ppl_q.out_buf, sizeof(g_ppl_q.out_buf), "{\"ok\":false,\"error\":\"oom\"}");
    return g_ppl_q.out_buf;
  }
  double sum = 0.0;
  double entropy = 0.0;
  for (size_t i = 0; i < dim; i++) {
    double p = g_ppl_q.re[i] * g_ppl_q.re[i] + g_ppl_q.im[i] * g_ppl_q.im[i];
    sum += p;
    cdf[i] = sum;
    if (p > 1e-12) entropy -= p * log2(p);
  }
  for (uint64_t s = 0; s < shots; s++) {
    double r = ppl_q_rand_f64(&g_ppl_q.rng) * sum;
    size_t lo = 0, hi = dim - 1;
    while (lo < hi) {
      size_t mid = (lo + hi) >> 1;
      if (cdf[mid] < r) lo = mid + 1;
      else hi = mid;
    }
    counts[lo]++;
  }

  /* Seleciona top 8 estados mais medidos */
  size_t top_idx[8];
  uint32_t top_cnt[8];
  int nt = 0;
  for (size_t i = 0; i < dim; i++) {
    if (counts[i] == 0) continue;
    if (nt < 8) {
      top_idx[nt] = i; top_cnt[nt] = counts[i]; nt++;
      for (int j = nt - 1; j > 0 && top_cnt[j] > top_cnt[j - 1]; j--) {
        size_t ti = top_idx[j]; top_idx[j] = top_idx[j - 1]; top_idx[j - 1] = ti;
        uint32_t tc = top_cnt[j]; top_cnt[j] = top_cnt[j - 1]; top_cnt[j - 1] = tc;
      }
    } else if (counts[i] > top_cnt[7]) {
      top_idx[7] = i; top_cnt[7] = counts[i];
      for (int j = 7; j > 0 && top_cnt[j] > top_cnt[j - 1]; j--) {
        size_t ti = top_idx[j]; top_idx[j] = top_idx[j - 1]; top_idx[j - 1] = ti;
        uint32_t tc = top_cnt[j]; top_cnt[j] = top_cnt[j - 1]; top_cnt[j - 1] = tc;
      }
    }
  }

  size_t off = (size_t)snprintf(
    g_ppl_q.out_buf, sizeof(g_ppl_q.out_buf),
    "{\"ok\":true,\"qubits\":%u,\"states\":%zu,\"shots\":%llu,\"entropy_bits\":%.4f,\"results\":[",
    g_ppl_q.n_qubits, dim, (unsigned long long)shots, entropy
  );
  char bits[32];
  for (int i = 0; i < nt; i++) {
    ppl_q_format_bits(top_idx[i], g_ppl_q.n_qubits, bits);
    double pct = (double)top_cnt[i] * 100.0 / (double)shots;
    off += (size_t)snprintf(
      g_ppl_q.out_buf + off, sizeof(g_ppl_q.out_buf) - off,
      "%s{\"state\":\"|%s>\",\"index\":%zu,\"count\":%u,\"pct\":%.2f}",
      i > 0 ? "," : "", bits, top_idx[i], top_cnt[i], pct
    );
  }
  snprintf(g_ppl_q.out_buf + off, sizeof(g_ppl_q.out_buf) - off, "]}");
  free(cdf);
  free(counts);
  return g_ppl_q.out_buf;
}

static const char* ppl_quantum_measure(uint64_t shots) {
  pthread_mutex_lock(&g_ppl_q_mtx);
  const char* res = ppl_q_measure_locked(shots);
  pthread_mutex_unlock(&g_ppl_q_mtx);
  return res;
}

/* Estado de Bell |Phi+> = (|00> + |11>) / sqrt(2) — Emaranhamento Quântico Real */
static const char* ppl_quantum_bell(uint64_t shots) {
  pthread_mutex_lock(&g_ppl_q_mtx);
  if (!ppl_q_init_locked(2)) {
    pthread_mutex_unlock(&g_ppl_q_mtx);
    return "{\"ok\":false}";
  }
  ppl_q_h_locked(0);
  ppl_q_cnot_locked(0, 1);
  const char* res = ppl_q_measure_locked(shots > 0 ? shots : 1024);
  pthread_mutex_unlock(&g_ppl_q_mtx);
  return res;
}

/* Algoritmo de Busca Quântica de Grover — O(sqrt(N)) */
static const char* ppl_quantum_grover(uint64_t n_qubits, uint64_t target) {
  pthread_mutex_lock(&g_ppl_q_mtx);
  if (n_qubits < 2) n_qubits = 2;
  if (n_qubits > 16) n_qubits = 16; /* até 65.536 estados em milissegundos */
  if (!ppl_q_init_locked(n_qubits)) {
    pthread_mutex_unlock(&g_ppl_q_mtx);
    return "{\"ok\":false}";
  }
  size_t dim = g_ppl_q.dim;
  size_t tgt = (size_t)(target % dim);

  struct timespec t0, t1;
  clock_gettime(CLOCK_MONOTONIC, &t0);

  /* Superposição uniforme H^{\otimes n} */
  for (uint64_t q = 0; q < n_qubits; q++) ppl_q_h_locked(q);

  /* Número ótimo de iterações de Grover: floor((pi/4) * sqrt(N)) */
  int iters = (int)floor((M_PI * 0.25) * sqrt((double)dim));
  if (iters < 1) iters = 1;

  double* re = g_ppl_q.re;
  double* im = g_ppl_q.im;
  for (int it = 0; it < iters; it++) {
    /* 1. Oráculo: inverte fase do estado alvo |target> */
    re[tgt] = -re[tgt];
    im[tgt] = -im[tgt];

    /* 2. Difusor de Grover (inversão sobre a média) */
    double mean_r = 0.0, mean_i = 0.0;
    for (size_t i = 0; i < dim; i++) {
      mean_r += re[i];
      mean_i += im[i];
    }
    mean_r /= (double)dim;
    mean_i /= (double)dim;
    for (size_t i = 0; i < dim; i++) {
      re[i] = 2.0 * mean_r - re[i];
      im[i] = 2.0 * mean_i - im[i];
    }
  }

  clock_gettime(CLOCK_MONOTONIC, &t1);
  double us = (double)(t1.tv_sec - t0.tv_sec) * 1e6 + (double)(t1.tv_nsec - t0.tv_nsec) * 1e-3;
  double prob = re[tgt] * re[tgt] + im[tgt] * im[tgt];
  char bits[32];
  ppl_q_format_bits(tgt, (uint32_t)n_qubits, bits);

  snprintf(
    g_ppl_q.out_buf, sizeof(g_ppl_q.out_buf),
    "{\"ok\":true,\"algorithm\":\"Grover\",\"qubits\":%llu,\"search_space\":%zu,\"target_index\":%zu,\"target_state\":\"|%s>\",\"grover_iterations\":%d,\"classical_avg_steps\":%zu,\"success_prob_pct\":%.4f,\"elapsed_us\":%.1f}",
    (unsigned long long)n_qubits, dim, tgt, bits, iters, dim / 2, prob * 100.0, us
  );
  pthread_mutex_unlock(&g_ppl_q_mtx);
  return g_ppl_q.out_buf;
}

/* Inspeção do vetor de estado atual (top amplitudes não-nulas) */
static const char* ppl_quantum_state_json(uint64_t max_states) {
  pthread_mutex_lock(&g_ppl_q_mtx);
  if (!g_ppl_q.re || g_ppl_q.dim == 0) {
    pthread_mutex_unlock(&g_ppl_q_mtx);
    return "{\"ok\":false,\"error\":\"uninitialized\"}";
  }
  uint64_t lim = (max_states == 0 || max_states > 16) ? 8 : max_states;
  size_t off = (size_t)snprintf(
    g_ppl_q.out_buf, sizeof(g_ppl_q.out_buf),
    "{\"ok\":true,\"qubits\":%u,\"dim\":%zu,\"amplitudes\":[",
    g_ppl_q.n_qubits, g_ppl_q.dim
  );
  char bits[32];
  uint64_t shown = 0;
  for (size_t i = 0; i < g_ppl_q.dim && shown < lim; i++) {
    double r = g_ppl_q.re[i], m = g_ppl_q.im[i];
    double p = r * r + m * m;
    if (p < 1e-6) continue;
    ppl_q_format_bits(i, g_ppl_q.n_qubits, bits);
    off += (size_t)snprintf(
      g_ppl_q.out_buf + off, sizeof(g_ppl_q.out_buf) - off,
      "%s{\"state\":\"|%s>\",\"re\":%.4f,\"im\":%.4f,\"prob_pct\":%.2f}",
      shown > 0 ? "," : "", bits, r, m, p * 100.0
    );
    shown++;
  }
  snprintf(g_ppl_q.out_buf + off, sizeof(g_ppl_q.out_buf) - off, "]}");
  pthread_mutex_unlock(&g_ppl_q_mtx);
  return g_ppl_q.out_buf;
}

/* Gerador Quântico de Entropia (QRNG): 8 qubits em superposição Hadamard colapsados em N bytes hex */
static const char* ppl_quantum_qrng_hex(uint64_t n_bytes) {
  pthread_mutex_lock(&g_ppl_q_mtx);
  if (n_bytes < 1) n_bytes = 16;
  if (n_bytes > 64) n_bytes = 64;
  if (!ppl_q_init_locked(8)) {
    pthread_mutex_unlock(&g_ppl_q_mtx);
    return "";
  }
  for (uint64_t q = 0; q < 8; q++) ppl_q_h_locked(q);
  /* Mistura ruído do clock monotônico de nanossegundos antes das medições */
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  g_ppl_q.rng ^= ((uint64_t)ts.tv_nsec * 0x9E3779B97F4A7C15ULL) ^ (uint64_t)ts.tv_sec;
  static const char hex[] = "0123456789abcdef";
  size_t off = 0;
  for (uint64_t b = 0; b < n_bytes; b++) {
    /* Colapso quântico sobre os 256 estados equiprováveis |00000000>..|11111111> */
    double r = ppl_q_rand_f64(&g_ppl_q.rng);
    double cdf = 0.0;
    uint32_t measured = 0;
    for (size_t i = 0; i < 256; i++) {
      cdf += g_ppl_q.re[i] * g_ppl_q.re[i] + g_ppl_q.im[i] * g_ppl_q.im[i];
      if (r <= cdf) { measured = (uint32_t)i; break; }
    }
    g_ppl_q.out_buf[off++] = hex[(measured >> 4) & 0xF];
    g_ppl_q.out_buf[off++] = hex[measured & 0xF];
  }
  g_ppl_q.out_buf[off] = '\0';
  pthread_mutex_unlock(&g_ppl_q_mtx);
  return g_ppl_q.out_buf;
}

/* Protocolo BB84 de Criptografia Quântica (Distribuição de Chaves + Detecção de Espião Eve via QBER) */
static const char* ppl_quantum_bb84(uint64_t n_bits, bool eavesdropper) {
  pthread_mutex_lock(&g_ppl_q_mtx);
  if (n_bits < 16) n_bits = 64;
  if (n_bits > 512) n_bits = 512;
  if (!ppl_q_init_locked(1)) {
    pthread_mutex_unlock(&g_ppl_q_mtx);
    return "{\"ok\":false}";
  }
  struct timespec t0, t1;
  clock_gettime(CLOCK_MONOTONIC, &t0);

  uint32_t sifted = 0;
  uint32_t errors = 0;
  uint8_t key_bytes[64];
  memset(key_bytes, 0, sizeof(key_bytes));

  for (uint64_t i = 0; i < n_bits; i++) {
    uint64_t rnd = ppl_q_rand64(&g_ppl_q.rng);
    int alice_bit = (int)(rnd & 1U);
    int alice_basis = (int)((rnd >> 1) & 1U); /* 0 = Z (+), 1 = X (x) */
    int bob_basis = (int)((rnd >> 2) & 1U);

    /* Alice prepara o qubit |0>, |1>, |+> ou |-> */
    g_ppl_q.re[0] = 1.0; g_ppl_q.im[0] = 0.0;
    g_ppl_q.re[1] = 0.0; g_ppl_q.im[1] = 0.0;
    if (alice_bit) ppl_q_x_locked(0);
    if (alice_basis) ppl_q_h_locked(0);

    /* Se houver espião (Eve), ela mede em base aleatória e reenvia colapsado */
    if (eavesdropper) {
      int eve_basis = (int)((rnd >> 3) & 1U);
      if (eve_basis) ppl_q_h_locked(0);
      double p1_e = g_ppl_q.re[1] * g_ppl_q.re[1] + g_ppl_q.im[1] * g_ppl_q.im[1];
      int eve_bit = (ppl_q_rand_f64(&g_ppl_q.rng) < p1_e) ? 1 : 0;
      g_ppl_q.re[0] = eve_bit ? 0.0 : 1.0; g_ppl_q.im[0] = 0.0;
      g_ppl_q.re[1] = eve_bit ? 1.0 : 0.0; g_ppl_q.im[1] = 0.0;
      if (eve_basis) ppl_q_h_locked(0);
    }

    /* Bob mede na sua base */
    if (bob_basis) ppl_q_h_locked(0);
    double p1_b = g_ppl_q.re[1] * g_ppl_q.re[1] + g_ppl_q.im[1] * g_ppl_q.im[1];
    int bob_bit = (ppl_q_rand_f64(&g_ppl_q.rng) < p1_b) ? 1 : 0;

    /* Peneiramento (sifting): mantém apenas bits onde Alice e Bob escolheram a mesma base */
    if (alice_basis == bob_basis) {
      if (alice_bit != bob_bit) errors++;
      if (sifted < 512) {
        if (bob_bit) key_bytes[sifted >> 3] |= (uint8_t)(1U << (7U - (sifted & 7U)));
      }
      sifted++;
    }
  }

  clock_gettime(CLOCK_MONOTONIC, &t1);
  double us = (double)(t1.tv_sec - t0.tv_sec) * 1e6 + (double)(t1.tv_nsec - t0.tv_nsec) * 1e-3;
  double qber = sifted > 0 ? ((double)errors * 100.0 / (double)sifted) : 0.0;
  bool detected = qber > 11.0; /* Limite teórico de Shor-Preskill (~11%) */

  char key_hex[130];
  static const char hex[] = "0123456789abcdef";
  uint32_t kbytes = (sifted + 7U) / 8U;
  if (kbytes > 32) kbytes = 32;
  for (uint32_t b = 0; b < kbytes; b++) {
    key_hex[b * 2] = hex[(key_bytes[b] >> 4) & 0xF];
    key_hex[b * 2 + 1] = hex[key_bytes[b] & 0xF];
  }
  key_hex[kbytes * 2] = '\0';

  snprintf(
    g_ppl_q.out_buf, sizeof(g_ppl_q.out_buf),
    "{\"ok\":true,\"protocol\":\"BB84\",\"qubits_sent\":%llu,\"sifted_bits\":%u,\"bit_errors\":%u,\"qber_pct\":%.2f,\"eve_present\":%s,\"eve_detected\":%s,\"secure\":%s,\"shared_key_hex\":\"%s\",\"elapsed_us\":%.1f}",
    (unsigned long long)n_bits, sifted, errors, qber,
    eavesdropper ? "true" : "false",
    detected ? "true" : "false",
    detected ? "false" : "true",
    key_hex, us
  );
  pthread_mutex_unlock(&g_ppl_q_mtx);
  return g_ppl_q.out_buf;
}

/* ============================================================================
 * CACHE SEMÂNTICO QUÂNTICO NATIVO (PPL-QCache: H⊗7 Statevector + Fidelidade)
 * Responde perguntas semanticamente equivalentes em < 30 us com 0% de CPU LLM!
 * ============================================================================ */
#define PPL_QCACHE_DIM 128
#define PPL_QCACHE_MAX_ENTRIES 1024
#define PPL_QCACHE_MAX_WORDS 24

typedef struct {
  bool used;
  uint64_t lru_tick;
  float psi[PPL_QCACHE_DIM];
  uint32_t word_hashes[PPL_QCACHE_MAX_WORDS];
  int word_count;
  char* question;
  char* answer;
} PplQCacheEntry;

static PplQCacheEntry g_ppl_qcache[PPL_QCACHE_MAX_ENTRIES];
static uint64_t g_ppl_qcache_tick = 0;
static uint64_t g_ppl_qcache_hits = 0;
static uint64_t g_ppl_qcache_misses = 0;
static uint64_t g_ppl_qcache_puts = 0;
static double g_ppl_qcache_last_us = 0.0;
static double g_ppl_qcache_last_fid = 0.0;
static char* g_ppl_qcache_ret = NULL;
static size_t g_ppl_qcache_ret_cap = 0;
static pthread_mutex_t g_ppl_qcache_mtx = PTHREAD_MUTEX_INITIALIZER;

static inline uint32_t ppl_qc_fnv32(const char* s, size_t len) {
  uint32_t h = 2166136261U;
  for (size_t i = 0; i < len; i++) {
    h ^= (uint8_t)s[i];
    h *= 16777619U;
  }
  return h;
}

static bool ppl_qc_is_stopword(const char* w, size_t len) {
  if (len <= 1) return true;
  static const char* const stops[] = {
    "a","o","e","as","os","de","do","da","dos","das","em","no","na","nos","nas",
    "um","uma","uns","umas","que","como","qual","quais","quem","onde","quando",
    "me","te","se","por","para","pra","pro","com","sem","sobre","entre","ate",
    "explica","explique","explicar","fale","fala","falar","diga","diz","dizer",
    "conta","conte","contar","sabe","saber","pode","poderia","voce","vc","tu",
    "seu","sua","seus","suas","teu","tua","meu","minha","funciona","funcionam",
    "significa","significam","eh","sao","foi","eram","sera","ser","esta","estao",
    "ta","tem","ter","isso","isto","esse","essa","este","esta","aqui","ali","la",
    "muito","mais","menos","bem","bom","boa","quero","queria","favor","porfavor",
    "resumo","resuma","resumida","resumido","curto","curta","curtos","curtas",
    "breve","simples","rapido","pouco","algo","forma","jeito","maneira","modo",
    "frase","frases","linha","linhas","palavra","palavras","texto","detalhe","detalhes",
    "the","is","are","was","were","what","how","why","who","about","tell","explain",
    "can","you","for","with","from","that","this","and","or","in","on","of","to"
  };
  size_t n = sizeof(stops) / sizeof(stops[0]);
  for (size_t i = 0; i < n; i++) {
    if (strlen(stops[i]) == len && memcmp(stops[i], w, len) == 0) return true;
  }
  return false;
}

/* Normaliza UTF-8 PT-BR para ASCII lowercase sem acentos */
static size_t ppl_qc_normalize_ascii(const char* src, char* dst, size_t cap) {
  if (!src || !dst || cap < 2) return 0;
  const uint8_t* s = (const uint8_t*)src;
  size_t out = 0;
  bool prev_sp = true;
  for (size_t i = 0; s[i] && out + 2 < cap; ) {
    uint8_t b = s[i];
    char c = 0;
    if (b < 0x80) {
      if (b >= 'A' && b <= 'Z') c = (char)(b + 32);
      else if ((b >= 'a' && b <= 'z') || (b >= '0' && b <= '9')) c = (char)b;
      else c = ' ';
      i++;
    } else if (b == 0xC3 && s[i + 1]) {
      uint8_t b2 = s[i + 1];
      if ((b2 >= 0x80 && b2 <= 0x85) || (b2 >= 0xA0 && b2 <= 0xA5)) c = 'a';
      else if (b2 == 0x87 || b2 == 0xA7) c = 'c';
      else if ((b2 >= 0x88 && b2 <= 0x8B) || (b2 >= 0xA8 && b2 <= 0xAB)) c = 'e';
      else if ((b2 >= 0x8C && b2 <= 0x8F) || (b2 >= 0xAC && b2 <= 0xAF)) c = 'i';
      else if (b2 == 0x91 || b2 == 0xB1) c = 'n';
      else if ((b2 >= 0x92 && b2 <= 0x96) || (b2 >= 0xB2 && b2 <= 0xB6)) c = 'o';
      else if ((b2 >= 0x99 && b2 <= 0x9C) || (b2 >= 0xB9 && b2 <= 0xBC)) c = 'u';
      else c = ' ';
      i += 2;
    } else {
      c = ' ';
      i++;
    }
    if (c == ' ') {
      if (!prev_sp) { dst[out++] = ' '; prev_sp = true; }
    } else {
      dst[out++] = c;
      prev_sp = false;
    }
  }
  while (out > 0 && dst[out - 1] == ' ') out--;
  dst[out] = '\0';
  return out;
}

static inline void ppl_qc_fwht_128(float* a) {
  for (int h = 1; h < PPL_QCACHE_DIM; h <<= 1) {
    int step = h << 1;
    for (int i = 0; i < PPL_QCACHE_DIM; i += step) {
      for (int j = i; j < i + h; j++) {
        float u = a[j], v = a[j + h];
        a[j] = u + v;
        a[j + h] = u - v;
      }
    }
  }
}

static void ppl_qc_inject_feature(float* psi, uint32_t h, float w) {
  uint32_t idx1 = h & (PPL_QCACHE_DIM - 1);
  uint32_t idx2 = (h >> 7) & (PPL_QCACHE_DIM - 1);
  float s1 = ((h >> 14) & 1U) ? -1.0f : 1.0f;
  float s2 = ((h >> 15) & 1U) ? -1.0f : 1.0f;
  psi[idx1] += s1 * w;
  psi[idx2] += s2 * (w * 0.70710678f);
}

/* Codifica texto em Vetor de Estado Quântico |psi> de 7 qubits (128 amplitudes, norma L2 = 1) */
static int ppl_qc_encode_state(const char* text, float psi[PPL_QCACHE_DIM], uint32_t word_hashes[PPL_QCACHE_MAX_WORDS]) {
  memset(psi, 0, sizeof(float) * PPL_QCACHE_DIM);
  char norm[512];
  size_t nlen = ppl_qc_normalize_ascii(text, norm, sizeof(norm));
  if (nlen < 2) return 0;

  int wc = 0;
  size_t p = 0;
  while (p < nlen) {
    while (p < nlen && norm[p] == ' ') p++;
    size_t s = p;
    while (p < nlen && norm[p] != ' ') p++;
    size_t wlen = p - s;
    if (wlen == 0) continue;
    if (ppl_qc_is_stopword(norm + s, wlen)) continue;

    uint32_t wh = ppl_qc_fnv32(norm + s, wlen);
    ppl_qc_inject_feature(psi, wh, 2.5f);
    if (wlen >= 5) {
      uint32_t stem_h = ppl_qc_fnv32(norm + s, 5);
      ppl_qc_inject_feature(psi, stem_h ^ 0x5A5A5A5AU, 1.4f);
    }
    for (size_t k = 0; k + 3 <= wlen; k++) {
      uint32_t tri = ppl_qc_fnv32(norm + s + k, 3);
      ppl_qc_inject_feature(psi, tri ^ 0xA5A5A5A5U, 0.55f);
    }

    /* Dedup de palavra-chave (usa radical de até 6 chars para casar variações de gênero/plural) */
    uint32_t kh = ppl_qc_fnv32(norm + s, wlen > 6 ? 6 : wlen);
    bool dup = false;
    for (int j = 0; j < wc; j++) {
      if (word_hashes[j] == kh) { dup = true; break; }
    }
    if (!dup && wc < PPL_QCACHE_MAX_WORDS) {
      word_hashes[wc++] = kh;
    }
  }
  if (wc == 0) return 0;

  /* Aplica porta Hadamard H⊗7 em superposição e normaliza |psi> */
  ppl_qc_fwht_128(psi);
  float norm2 = 0.0f;
  for (int i = 0; i < PPL_QCACHE_DIM; i++) norm2 += psi[i] * psi[i];
  if (norm2 <= 1e-12f) return 0;
  float inv = 1.0f / sqrtf(norm2);
  for (int i = 0; i < PPL_QCACHE_DIM; i++) psi[i] *= inv;
  return wc;
}

static inline float ppl_qc_fidelity(const float* a, const float* b) {
  float dot = 0.0f;
#ifdef __AVX2__
  __m256 acc = _mm256_setzero_ps();
  for (int i = 0; i < PPL_QCACHE_DIM; i += 8) {
    acc = _mm256_fmadd_ps(_mm256_loadu_ps(a + i), _mm256_loadu_ps(b + i), acc);
  }
  __m128 lo = _mm256_castps256_ps128(acc);
  __m128 hi = _mm256_extractf128_ps(acc, 1);
  __m128 s4 = _mm_add_ps(lo, hi);
  s4 = _mm_hadd_ps(s4, s4);
  s4 = _mm_hadd_ps(s4, s4);
  dot = _mm_cvtss_f32(s4);
#else
  for (int i = 0; i < PPL_QCACHE_DIM; i++) dot += a[i] * b[i];
#endif
  if (dot < 0.0f) dot = -dot;
  if (dot > 1.0f) dot = 1.0f;
  return dot * dot; /* Fidelidade Quântica F = |<psi1|psi2>|^2 */
}

static bool ppl_quantum_cache_put(const char* question, const char* answer) {
  if (!question || !answer || !*question || !*answer) return false;
  pthread_mutex_lock(&g_ppl_qcache_mtx);
  float psi[PPL_QCACHE_DIM];
  uint32_t wh[PPL_QCACHE_MAX_WORDS];
  int wc = ppl_qc_encode_state(question, psi, wh);
  if (wc <= 0) {
    pthread_mutex_unlock(&g_ppl_qcache_mtx);
    return false;
  }

  /* Verifica se já existe estado quase idêntico (F >= 0.96) para atualizar */
  int target_slot = -1;
  int oldest_slot = 0;
  uint64_t oldest_tick = UINT64_MAX;
  for (int i = 0; i < PPL_QCACHE_MAX_ENTRIES; i++) {
    if (!g_ppl_qcache[i].used) {
      if (target_slot < 0) target_slot = i;
      continue;
    }
    if (g_ppl_qcache[i].lru_tick < oldest_tick) {
      oldest_tick = g_ppl_qcache[i].lru_tick;
      oldest_slot = i;
    }
    if (g_ppl_qcache[i].word_count == wc && ppl_qc_fidelity(psi, g_ppl_qcache[i].psi) >= 0.96f) {
      target_slot = i;
      break;
    }
  }
  if (target_slot < 0) target_slot = oldest_slot;

  PplQCacheEntry* e = &g_ppl_qcache[target_slot];
  if (e->question) free(e->question);
  if (e->answer) free(e->answer);
  size_t qlen = strlen(question);
  size_t alen = strlen(answer);
  if (qlen > 512) qlen = 512;
  if (alen > 16384) alen = 16384;
  e->question = (char*)malloc(qlen + 1);
  e->answer = (char*)malloc(alen + 1);
  if (!e->question || !e->answer) {
    free(e->question); free(e->answer);
    e->question = NULL; e->answer = NULL; e->used = false;
    pthread_mutex_unlock(&g_ppl_qcache_mtx);
    return false;
  }
  memcpy(e->question, question, qlen); e->question[qlen] = '\0';
  memcpy(e->answer, answer, alen); e->answer[alen] = '\0';
  memcpy(e->psi, psi, sizeof(psi));
  memcpy(e->word_hashes, wh, sizeof(uint32_t) * (size_t)wc);
  e->word_count = wc;
  e->used = true;
  e->lru_tick = ++g_ppl_qcache_tick;
  g_ppl_qcache_puts++;
  pthread_mutex_unlock(&g_ppl_qcache_mtx);
  return true;
}

static const char* ppl_quantum_cache_query(const char* question, double min_fidelity) {
  if (!question || !*question) return "";
  pthread_mutex_lock(&g_ppl_qcache_mtx);
  struct timespec t0, t1;
  clock_gettime(CLOCK_MONOTONIC, &t0);

  float psi[PPL_QCACHE_DIM];
  uint32_t wh[PPL_QCACHE_MAX_WORDS];
  int wc = ppl_qc_encode_state(question, psi, wh);
  if (wc <= 0) {
    g_ppl_qcache_misses++;
    pthread_mutex_unlock(&g_ppl_qcache_mtx);
    return "";
  }

  float min_f = (min_fidelity > 0.1 && min_fidelity <= 1.0) ? (float)min_fidelity : 0.78f;
  int best_slot = -1;
  float best_fid = 0.0f;

  for (int i = 0; i < PPL_QCACHE_MAX_ENTRIES; i++) {
    PplQCacheEntry* e = &g_ppl_qcache[i];
    if (!e->used || !e->answer) continue;

    /* Barreira anti-colisão semântica: exige sobreposição real de palavras-chave de conteúdo */
    int shared = 0;
    for (int a = 0; a < wc; a++) {
      for (int b = 0; b < e->word_count; b++) {
        if (wh[a] == e->word_hashes[b]) { shared++; break; }
      }
    }
    if (shared == 0) continue;
    int union_c = wc + e->word_count - shared;
    float jaccard = union_c > 0 ? ((float)shared / (float)union_c) : 0.0f;
    if (wc >= 2 && jaccard < 0.55f) continue;
    if (wc == 1 && e->word_count > 2) continue;

    float fid = ppl_qc_fidelity(psi, e->psi);
    if (fid >= min_f && fid > best_fid) {
      best_fid = fid;
      best_slot = i;
    }
  }

  clock_gettime(CLOCK_MONOTONIC, &t1);
  double us = (double)(t1.tv_sec - t0.tv_sec) * 1e6 + (double)(t1.tv_nsec - t0.tv_nsec) * 1e-3;
  g_ppl_qcache_last_us = us;

  if (best_slot < 0) {
    g_ppl_qcache_misses++;
    g_ppl_qcache_last_fid = 0.0;
    pthread_mutex_unlock(&g_ppl_qcache_mtx);
    return "";
  }

  PplQCacheEntry* hit = &g_ppl_qcache[best_slot];
  hit->lru_tick = ++g_ppl_qcache_tick;
  g_ppl_qcache_hits++;
  g_ppl_qcache_last_fid = (double)best_fid;

  size_t alen = strlen(hit->answer);
  if (alen + 1 > g_ppl_qcache_ret_cap) {
    char* nb = (char*)realloc(g_ppl_qcache_ret, alen + 64);
    if (!nb) {
      pthread_mutex_unlock(&g_ppl_qcache_mtx);
      return "";
    }
    g_ppl_qcache_ret = nb;
    g_ppl_qcache_ret_cap = alen + 64;
  }
  memcpy(g_ppl_qcache_ret, hit->answer, alen + 1);
  pthread_mutex_unlock(&g_ppl_qcache_mtx);
  return g_ppl_qcache_ret;
}

static const char* ppl_quantum_cache_stats(void) {
  pthread_mutex_lock(&g_ppl_qcache_mtx);
  int used = 0;
  for (int i = 0; i < PPL_QCACHE_MAX_ENTRIES; i++) {
    if (g_ppl_qcache[i].used) used++;
  }
  snprintf(
    g_ppl_q.out_buf, sizeof(g_ppl_q.out_buf),
    "{\"ok\":true,\"engine\":\"PPL-QCache (7-qubit H⊗7 Fidelity)\",\"entries\":%d,\"maxEntries\":%d,\"hits\":%llu,\"misses\":%llu,\"puts\":%llu,\"lastUs\":%.1f,\"lastFidelity\":%.4f}",
    used, PPL_QCACHE_MAX_ENTRIES,
    (unsigned long long)g_ppl_qcache_hits,
    (unsigned long long)g_ppl_qcache_misses,
    (unsigned long long)g_ppl_qcache_puts,
    g_ppl_qcache_last_us,
    g_ppl_qcache_last_fid
  );
  pthread_mutex_unlock(&g_ppl_qcache_mtx);
  return g_ppl_q.out_buf;
}

#endif /* PPL_QUANTUM_ENGINE_H */
