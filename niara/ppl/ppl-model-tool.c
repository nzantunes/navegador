/*
 * Papaléguas Model Tool (ppl-model-tool.c) — Zero Python!
 * Ferramenta nativa C11 para inspecionar e quantizar modelos .pplmodel (Q8_0 -> Q4_0)
 * diretamente na linha de comando via `node bin/ppl ai inspect|quantize-q4`.
 */
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <stdbool.h>
#include <string.h>
#include <math.h>

#define PPL_MAGIC 0x4D4C5050U
#define QUANT_F32 0U
#define QUANT_Q8_0 1U
#define QUANT_Q4_0 2U
#define BLOCK 32
#define FLAG_QKV_BIAS 1U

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
} PplHeader;

typedef struct __attribute__((packed)) {
  float scale;
  int8_t qs[BLOCK];
} Q8Block;

typedef struct __attribute__((packed)) {
  float scale;
  uint8_t qs[BLOCK / 2];
} Q4Block;

static int cmd_inspect(const char* path) {
  FILE* f = fopen(path, "rb");
  if (!f) { fprintf(stderr, "Erro ao abrir %s\n", path); return 1; }
  PplHeader h;
  if (fread(&h, sizeof(h), 1, f) != 1 || h.magic != PPL_MAGIC) {
    fclose(f);
    fprintf(stderr, "Arquivo não é um .pplmodel válido\n");
    return 1;
  }
  fseek(f, 0, SEEK_END);
  long sz = ftell(f);
  fclose(f);
  char name[33];
  memcpy(name, h.name, 32);
  name[32] = '\0';
  const char* qstr = h.quant_type == QUANT_Q4_0 ? "Q4_0" : (h.quant_type == QUANT_Q8_0 ? "Q8_0" : "F32");
  printf("{\"ok\":true,\"name\":\"%s\",\"version\":%u,\"quant\":\"%s\",\"dim\":%u,\"hidden_dim\":%u,\"layers\":%u,\"heads\":%u,\"kv_heads\":%u,\"vocab\":%u,\"seq_len\":%u,\"flags\":%u,\"size_mb\":%.2f}\n",
    name, h.version, qstr, h.dim, h.hidden_dim, h.n_layers, h.n_heads, h.n_kv_heads, h.vocab_size, h.seq_len, h.flags, (double)sz / (1024.0 * 1024.0));
  return 0;
}

static bool convert_mat_q8_to_q4(FILE* fin, FILE* fout, size_t n_elems) {
  size_t n_blocks = n_elems / BLOCK;
  Q8Block in_buf[4096];
  Q4Block out_buf[4096];
  size_t done = 0;
  while (done < n_blocks) {
    size_t chunk = (n_blocks - done > 4096) ? 4096 : (n_blocks - done);
    if (fread(in_buf, sizeof(Q8Block), chunk, fin) != chunk) return false;
    for (size_t b = 0; b < chunk; b++) {
      float f32[BLOCK];
      float amax = 0.0f;
      for (int k = 0; k < BLOCK; k++) {
        f32[k] = (float)in_buf[b].qs[k] * in_buf[b].scale;
        float a = fabsf(f32[k]);
        if (a > amax) amax = a;
      }
      float sc = (amax > 1e-12f) ? (amax / 7.0f) : 1.0f;
      float inv = (amax > 1e-12f) ? (7.0f / amax) : 0.0f;
      out_buf[b].scale = sc;
      for (int k = 0; k < 16; k++) {
        int q0 = (int)lrintf(f32[k] * inv);
        int q1 = (int)lrintf(f32[k + 16] * inv);
        if (q0 < -8) q0 = -8; else if (q0 > 7) q0 = 7;
        if (q1 < -8) q1 = -8; else if (q1 > 7) q1 = 7;
        out_buf[b].qs[k] = (uint8_t)(((q0 + 8) & 0x0F) | (((q1 + 8) & 0x0F) << 4));
      }
    }
    if (fwrite(out_buf, sizeof(Q4Block), chunk, fout) != chunk) return false;
    done += chunk;
  }
  return true;
}

static bool copy_bytes(FILE* fin, FILE* fout, size_t n_bytes) {
  uint8_t buf[65536];
  size_t rem = n_bytes;
  while (rem > 0) {
    size_t c = rem > sizeof(buf) ? sizeof(buf) : rem;
    if (fread(buf, 1, c, fin) != c) return false;
    if (fwrite(buf, 1, c, fout) != c) return false;
    rem -= c;
  }
  return true;
}

static int cmd_quantize_q4(const char* in_path, const char* out_path) {
  FILE* fin = fopen(in_path, "rb");
  if (!fin) { fprintf(stderr, "Erro ao abrir %s\n", in_path); return 1; }
  PplHeader h;
  if (fread(&h, sizeof(h), 1, fin) != 1 || h.magic != PPL_MAGIC || h.quant_type != QUANT_Q8_0) {
    fclose(fin);
    fprintf(stderr, "Esperado .pplmodel Q8_0 válido\n");
    return 1;
  }
  FILE* fout = fopen(out_path, "wb");
  if (!fout) { fclose(fin); fprintf(stderr, "Erro ao criar %s\n", out_path); return 1; }

  PplHeader nh = h;
  nh.quant_type = QUANT_Q4_0;
  fwrite(&nh, sizeof(nh), 1, fout);
  if (!copy_bytes(fin, fout, (size_t)h.weights_offset - sizeof(h))) { fclose(fin); fclose(fout); return 1; }

  size_t dim = h.dim, hdim = h.hidden_dim;
  size_t kv_dim = (dim / h.n_heads) * h.n_kv_heads;
  bool has_bias = (h.flags & FLAG_QKV_BIAS) != 0;

  bool ok = convert_mat_q8_to_q4(fin, fout, (size_t)h.vocab_size * dim);
  for (uint32_t l = 0; ok && l < h.n_layers; l++) {
    ok = ok && copy_bytes(fin, fout, dim * 4);
    ok = ok && convert_mat_q8_to_q4(fin, fout, dim * dim);
    ok = ok && convert_mat_q8_to_q4(fin, fout, kv_dim * dim);
    ok = ok && convert_mat_q8_to_q4(fin, fout, kv_dim * dim);
    ok = ok && convert_mat_q8_to_q4(fin, fout, dim * dim);
    if (has_bias) {
      ok = ok && copy_bytes(fin, fout, dim * 4);
      ok = ok && copy_bytes(fin, fout, kv_dim * 4);
      ok = ok && copy_bytes(fin, fout, kv_dim * 4);
    }
    ok = ok && copy_bytes(fin, fout, dim * 4);
    ok = ok && convert_mat_q8_to_q4(fin, fout, hdim * dim);
    ok = ok && convert_mat_q8_to_q4(fin, fout, dim * hdim);
    ok = ok && convert_mat_q8_to_q4(fin, fout, hdim * dim);
  }
  ok = ok && copy_bytes(fin, fout, dim * 4);
  if (ok && !h.shared_classifier) ok = convert_mat_q8_to_q4(fin, fout, (size_t)h.vocab_size * dim);

  long out_sz = ftell(fout);
  fclose(fin);
  fclose(fout);
  if (!ok) { fprintf(stderr, "Falha durante quantização Q4_0\n"); return 1; }
  printf("{\"ok\":true,\"output\":\"%s\",\"quant\":\"Q4_0\",\"size_mb\":%.2f}\n", out_path, (double)out_sz / (1024.0 * 1024.0));
  return 0;
}

int main(int argc, char** argv) {
  if (argc < 3) {
    fprintf(stderr, "Uso:\n  ppl-model-tool inspect <modelo.pplmodel>\n  ppl-model-tool quantize-q4 <in_q8.pplmodel> <out_q4.pplmodel>\n");
    return 1;
  }
  if (strcmp(argv[1], "inspect") == 0) return cmd_inspect(argv[2]);
  if (strcmp(argv[1], "quantize-q4") == 0 && argc >= 4) return cmd_quantize_q4(argv[2], argv[3]);
  fprintf(stderr, "Subcomando desconhecido: %s\n", argv[1]);
  return 1;
}
