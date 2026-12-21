/*
 * Papaléguas Local AI Daemon (C11 Nativo — Linux x86-64 & Windows x86-64)
 * Motor Transformer local sem dependências externas rodando em http://127.0.0.1:18080
 * para que apps Linux e Windows rodem sua própria IA sem usar CPU/RAM do servidor.
 */
#define _POSIX_C_SOURCE 200809L

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0601
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
typedef SOCKET ppl_sock_t;
#define PPL_INVALID_SOCK INVALID_SOCKET
#define ppl_sock_close closesocket
#define PPL_OS_NAME "windows"
#else
#include <sys/types.h>
#include <sys/socket.h>
#include <netinet/in.h>
#include <arpa/inet.h>
#include <signal.h>
#include <errno.h>
#include <unistd.h>
typedef int ppl_sock_t;
#define PPL_INVALID_SOCK (-1)
#define ppl_sock_close close
#define PPL_OS_NAME "linux"
#endif

#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <stdbool.h>
#include <string.h>
#include <ctype.h>
#include <stdatomic.h>
#include <sys/stat.h>

#include "ppl-ai-engine.h"

#define PPL_LOCAL_AI_VERSION "1.2.0"
#define PPL_DEFAULT_PORT 18080
#define PPL_MAX_REQ_BYTES (256 * 1024)
#define PPL_PROMPT_CAP (32 * 1024)

static char g_model_path[1024] = {0};
static char g_profile_mode[32] = "balanced";
static char g_last_error[256] = {0};
static int64_t g_model_mtime = 0;
static int64_t g_model_size = 0;

static atomic_int g_loading = 0;
static atomic_int g_busy = 0;
static atomic_int g_abort_gen = 0;
static atomic_uint_fast64_t g_requests_served = 0;
static pthread_mutex_t g_gen_mtx = PTHREAD_MUTEX_INITIALIZER;

static int64_t get_file_stat_info(const char* path, int64_t* out_size) {
  if (!path || !*path) return 0;
#ifdef _WIN32
  struct _stat64 st;
  if (_stat64(path, &st) != 0) return 0;
  if (out_size) *out_size = (int64_t)st.st_size;
  return (int64_t)st.st_mtime;
#else
  struct stat st;
  if (stat(path, &st) != 0) return 0;
  if (out_size) *out_size = (int64_t)st.st_size;
  return (int64_t)st.st_mtime;
#endif
}

static bool load_or_reload_model(bool force) {
  if (!g_model_path[0]) {
    snprintf(g_last_error, sizeof(g_last_error), "model_path_empty");
    return false;
  }
  int64_t sz = 0;
  int64_t mt = get_file_stat_info(g_model_path, &sz);
  if (mt == 0 || sz < 1024) {
    snprintf(g_last_error, sizeof(g_last_error), "model_not_found");
    return false;
  }
  if (!force && ppl_ai_is_loaded() && mt == g_model_mtime && sz == g_model_size) {
    return true;
  }

  atomic_store(&g_loading, 1);
  bool ok = ppl_ai_load_model(g_model_path);
  if (ok) {
    ppl_ai_set_profile(g_profile_mode[0] ? g_profile_mode : "balanced");
    g_model_mtime = mt;
    g_model_size = sz;
    g_last_error[0] = '\0';
    fprintf(stderr, "[ppl-local-ai] Modelo carregado: %s (%lld MB)\n", g_model_path, (long long)(sz / (1024 * 1024)));
  } else {
    snprintf(g_last_error, sizeof(g_last_error), "load_model_failed");
    fprintf(stderr, "[ppl-local-ai] Falha ao carregar modelo: %s\n", g_model_path);
  }
  atomic_store(&g_loading, 0);
  return ok;
}

static void* bg_loader_thread(void* arg) {
  (void)arg;
  pthread_mutex_lock(&g_gen_mtx);
  load_or_reload_model(true);
  pthread_mutex_unlock(&g_gen_mtx);
  return NULL;
}

/* --- Utilidades HTTP / JSON --- */
static bool sock_send_all(ppl_sock_t fd, const char* data, size_t len) {
  size_t sent = 0;
  while (sent < len) {
    int n = (int)send(fd, data + sent, (int)(len - sent), 0);
    if (n <= 0) return false;
    sent += (size_t)n;
  }
  return true;
}

static bool is_allowed_origin(const char* origin) {
  if (!origin || !*origin) return true;
  if (strcmp(origin, "null") == 0) return true;
  if (strncmp(origin, "https://papaleguas.app", 22) == 0) return true;
  if (strncmp(origin, "https://www.papaleguas.app", 26) == 0) return true;
  if (strncmp(origin, "http://127.0.0.1", 16) == 0) return true;
  if (strncmp(origin, "http://localhost", 16) == 0) return true;
  if (strncmp(origin, "https://127.0.0.1", 17) == 0) return true;
  if (strncmp(origin, "https://localhost", 17) == 0) return true;
  return false;
}

static void build_cors_headers(const char* origin, char* out, size_t out_cap) {
  const char* allow = (origin && *origin && is_allowed_origin(origin)) ? origin : "https://papaleguas.app";
  snprintf(out, out_cap,
           "Access-Control-Allow-Origin: %s\r\n"
           "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n"
           "Access-Control-Allow-Headers: Content-Type, Accept\r\n"
           "Access-Control-Allow-Private-Network: true\r\n"
           "Vary: Origin\r\n",
           allow);
}

static size_t json_escape_str(const char* src, char* dst, size_t dst_cap) {
  size_t o = 0;
  if (!src) src = "";
  for (size_t i = 0; src[i] && o + 8 < dst_cap; i++) {
    unsigned char c = (unsigned char)src[i];
    if (c == '"') { dst[o++] = '\\'; dst[o++] = '"'; }
    else if (c == '\\') { dst[o++] = '\\'; dst[o++] = '\\'; }
    else if (c == '\n') { dst[o++] = '\\'; dst[o++] = 'n'; }
    else if (c == '\r') { dst[o++] = '\\'; dst[o++] = 'r'; }
    else if (c == '\t') { dst[o++] = '\\'; dst[o++] = 't'; }
    else if (c < 0x20) {
      int w = snprintf(dst + o, dst_cap - o, "\\u%04x", (unsigned)c);
      if (w > 0) o += (size_t)w;
    } else {
      dst[o++] = (char)c;
    }
  }
  dst[o] = '\0';
  return o;
}

/* Extrai string JSON de uma chave simples (suporta escapes básicos e \uXXXX -> UTF-8) */
static bool json_extract_string(const char* json, const char* key, char* out, size_t out_cap) {
  if (!json || !key || !out || out_cap < 2) return false;
  out[0] = '\0';
  char pat[96];
  snprintf(pat, sizeof(pat), "\"%s\"", key);
  const char* p = strstr(json, pat);
  if (!p) return false;
  p += strlen(pat);
  while (*p && (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n')) p++;
  if (*p != ':') return false;
  p++;
  while (*p && (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n')) p++;
  if (*p != '"') return false;
  p++;
  size_t o = 0;
  while (*p && *p != '"' && o + 4 < out_cap) {
    if (*p == '\\' && p[1]) {
      p++;
      if (*p == 'n') out[o++] = '\n';
      else if (*p == 'r') out[o++] = '\r';
      else if (*p == 't') out[o++] = '\t';
      else if (*p == '"' || *p == '\\' || *p == '/') out[o++] = *p;
      else if (*p == 'u' && isxdigit((unsigned char)p[1]) && isxdigit((unsigned char)p[2]) &&
               isxdigit((unsigned char)p[3]) && isxdigit((unsigned char)p[4])) {
        char hx[5] = { p[1], p[2], p[3], p[4], 0 };
        unsigned cp = (unsigned)strtoul(hx, NULL, 16);
        p += 4;
        if (cp < 0x80) {
          out[o++] = (char)cp;
        } else if (cp < 0x800) {
          out[o++] = (char)(0xC0 | (cp >> 6));
          out[o++] = (char)(0x80 | (cp & 0x3F));
        } else {
          out[o++] = (char)(0xE0 | (cp >> 12));
          out[o++] = (char)(0x80 | ((cp >> 6) & 0x3F));
          out[o++] = (char)(0x80 | (cp & 0x3F));
        }
      } else {
        out[o++] = *p;
      }
      p++;
    } else {
      out[o++] = *p++;
    }
  }
  out[o] = '\0';
  return true;
}

static double json_extract_number(const char* json, const char* key, double fallback) {
  if (!json || !key) return fallback;
  char pat[96];
  snprintf(pat, sizeof(pat), "\"%s\"", key);
  const char* p = strstr(json, pat);
  if (!p) return fallback;
  p += strlen(pat);
  while (*p && (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n')) p++;
  if (*p != ':') return fallback;
  p++;
  while (*p && (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n')) p++;
  char* endp = NULL;
  double v = strtod(p, &endp);
  if (endp == p) return fallback;
  return v;
}

static void send_json_response(ppl_sock_t fd, int status, const char* status_text, const char* origin, const char* body) {
  char cors[512];
  build_cors_headers(origin, cors, sizeof(cors));
  size_t blen = strlen(body);
  char hdr[1024];
  int hlen = snprintf(hdr, sizeof(hdr),
                      "HTTP/1.1 %d %s\r\n"
                      "Content-Type: application/json; charset=utf-8\r\n"
                      "Content-Length: %zu\r\n"
                      "Cache-Control: no-store\r\n"
                      "%s"
                      "Connection: close\r\n\r\n",
                      status, status_text, blen, cors);
  sock_send_all(fd, hdr, (size_t)hlen);
  sock_send_all(fd, body, blen);
}

static int64_t detect_total_ram_mb(void) {
#ifdef _WIN32
  MEMORYSTATUSEX ms;
  ms.dwLength = sizeof(ms);
  if (GlobalMemoryStatusEx(&ms)) {
    return (int64_t)(ms.ullTotalPhys / (1024ULL * 1024ULL));
  }
  return 4096;
#else
  FILE* f = fopen("/proc/meminfo", "r");
  if (!f) return 4096;
  char line[256];
  int64_t kb = 0;
  while (fgets(line, sizeof(line), f)) {
    if (strncmp(line, "MemTotal:", 9) == 0) {
      sscanf(line + 9, "%lld", (long long*)&kb);
      break;
    }
  }
  fclose(f);
  return kb > 0 ? (kb / 1024) : 4096;
#endif
}

static const char* recommend_desktop_tier(int64_t ram_mb, int cores) {
  if (ram_mb >= 11500 && cores >= 4) return "max";
  if (ram_mb >= 6500 && cores >= 4) return "pro";
  return "lite";
}

static void handle_health(ppl_sock_t fd, const char* origin) {
  char esc_path[1400], esc_info[1400], esc_err[512];
  json_escape_str(g_model_path, esc_path, sizeof(esc_path));
  const char* minfo = ppl_ai_is_loaded() ? ppl_ai_model_info() : "";
  json_escape_str(minfo, esc_info, sizeof(esc_info));
  json_escape_str(g_last_error, esc_err, sizeof(esc_err));
  int64_t total_ram_mb = detect_total_ram_mb();
  int cpu_cores = (int)sysconf(_SC_NPROCESSORS_ONLN);
  if (cpu_cores < 1) cpu_cores = 1;
  const char* rec_tier = recommend_desktop_tier(total_ram_mb, cpu_cores);
  const char* active_tier = strstr(g_model_path, "3b") ? "max" : (strstr(g_model_path, "lite") ? "lite" : "pro");

  char body[4600];
  snprintf(body, sizeof(body),
           "{\"ok\":true,\"engine\":\"papaleguas-local-ai-c11\",\"version\":\"%s\","
           "\"os\":\"%s\",\"ready\":%s,\"loading\":%s,\"busy\":%s,"
           "\"totalRamMb\":%lld,\"cpuCores\":%d,\"activeTier\":\"%s\",\"recommendedTier\":\"%s\","
           "\"modelPath\":\"%s\",\"modelBytes\":%lld,\"modelInfo\":\"%s\","
           "\"lastTps\":%.2f,\"requestsServed\":%llu,\"lastError\":\"%s\"}",
           PPL_LOCAL_AI_VERSION,
           PPL_OS_NAME,
           ppl_ai_is_loaded() ? "true" : "false",
           atomic_load(&g_loading) ? "true" : "false",
           atomic_load(&g_busy) ? "true" : "false",
           (long long)total_ram_mb,
           cpu_cores,
           active_tier,
           rec_tier,
           esc_path,
           (long long)g_model_size,
           esc_info,
           ppl_ai_is_loaded() ? ppl_ai_last_tps() : 0.0,
           (unsigned long long)atomic_load(&g_requests_served),
           esc_err);
  send_json_response(fd, 200, "OK", origin, body);
}

static void handle_chat_stream(ppl_sock_t fd, const char* origin, const char* body) {
  char* message = (char*)calloc(1, 8192);
  char* knowledge = (char*)calloc(1, 8192);
  char* history_text = (char*)calloc(1, 8192);
  char lang[16] = "pt";
  char* prompt = (char*)calloc(1, PPL_PROMPT_CAP);
  if (!message || !knowledge || !history_text || !prompt) {
    free(message); free(knowledge); free(history_text); free(prompt);
    send_json_response(fd, 500, "Internal Server Error", origin, "{\"ok\":false,\"error\":\"oom\"}");
    return;
  }

  json_extract_string(body, "message", message, 8192);
  json_extract_string(body, "knowledge", knowledge, 8192);
  json_extract_string(body, "historyText", history_text, 8192);
  json_extract_string(body, "lang", lang, sizeof(lang));
  int max_tokens = (int)json_extract_number(body, "maxTokens", 220);
  double temp = json_extract_number(body, "temperature", 0.42);
  double top_p = json_extract_number(body, "topP", 0.90);
  if (max_tokens < 16) max_tokens = 16;
  if (max_tokens > 512) max_tokens = 512;
  if (temp < 0.0) temp = 0.0;
  if (temp > 1.5) temp = 1.5;
  if (top_p < 0.1 || top_p > 1.0) top_p = 0.90;

  if (!message[0]) {
    free(message); free(knowledge); free(history_text); free(prompt);
    send_json_response(fd, 400, "Bad Request", origin, "{\"ok\":false,\"error\":\"missing_message\"}");
    return;
  }

  /* Monta prompt ChatML com conhecimento local (.pplmem / knowledge-pack) */
  const char* sys_pt =
    "Você é a Papaléguas IA rodando 100% localmente no dispositivo do usuário (sem usar servidor). "
    "Responda em português do Brasil de forma clara, direta, útil e honesta. Nunca invente fatos.";
  const char* sys_en =
    "You are Papaleguas AI running 100% locally on the user's device (zero server load). "
    "Reply clearly, concisely, and honestly. Never fabricate facts.";
  const char* sys = (strncmp(lang, "en", 2) == 0) ? sys_en : sys_pt;

  size_t pos = 0;
  pos += (size_t)snprintf(prompt + pos, PPL_PROMPT_CAP - pos, "<|im_start|>system\n%s", sys);
  if (knowledge[0] && pos + 64 < PPL_PROMPT_CAP) {
    pos += (size_t)snprintf(prompt + pos, PPL_PROMPT_CAP - pos,
                            "\n\nBase de conhecimento local verificada:\n%.3500s", knowledge);
  }
  pos += (size_t)snprintf(prompt + pos, PPL_PROMPT_CAP - pos, "<|im_end|>\n");
  if (history_text[0] && pos + 64 < PPL_PROMPT_CAP) {
    pos += (size_t)snprintf(prompt + pos, PPL_PROMPT_CAP - pos, "%.4000s", history_text);
  }
  snprintf(prompt + pos, PPL_PROMPT_CAP - pos,
           "<|im_start|>user\n%.4000s<|im_end|>\n<|im_start|>assistant\n", message);

  pthread_mutex_lock(&g_gen_mtx);
  if (!ppl_ai_is_loaded()) {
    if (!load_or_reload_model(false)) {
      pthread_mutex_unlock(&g_gen_mtx);
      free(message); free(knowledge); free(history_text); free(prompt);
      send_json_response(fd, 503, "Service Unavailable", origin,
                         "{\"ok\":false,\"error\":\"model_not_ready\"}");
      return;
    }
  } else {
    /* Recarrega automaticamente caso o agente de atualização tenha baixado modelo mais novo */
    int64_t sz = 0;
    int64_t mt = get_file_stat_info(g_model_path, &sz);
    if (mt > 0 && (mt != g_model_mtime || sz != g_model_size)) {
      load_or_reload_model(true);
    }
  }

  atomic_store(&g_busy, 1);
  atomic_store(&g_abort_gen, 0);

  char cors[512];
  build_cors_headers(origin, cors, sizeof(cors));
  char hdr[1024];
  int hlen = snprintf(hdr, sizeof(hdr),
                      "HTTP/1.1 200 OK\r\n"
                      "Content-Type: text/event-stream; charset=utf-8\r\n"
                      "Cache-Control: no-cache\r\n"
                      "X-Accel-Buffering: no\r\n"
                      "%s"
                      "Connection: close\r\n\r\n",
                      cors);
  if (!sock_send_all(fd, hdr, (size_t)hlen)) {
    atomic_store(&g_busy, 0);
    pthread_mutex_unlock(&g_gen_mtx);
    free(message); free(knowledge); free(history_text); free(prompt);
    return;
  }

  bool started = ppl_ai_gen_start(prompt, (uint64_t)max_tokens, temp, top_p);
  int generated = 0;
  char esc_tok[1024];
  char sse_line[1400];

  if (!started) {
    const char* err_ev = "data: {\"error\":\"gen_start_failed\",\"done\":true}\n\n";
    sock_send_all(fd, err_ev, strlen(err_ev));
  } else {
    for (int step = 0; step < max_tokens; step++) {
      if (atomic_load(&g_abort_gen)) break;
      const char* tok = ppl_ai_gen_next();
      if (!tok || !*tok) break;
      if (strstr(tok, "<|im_end|>") || strstr(tok, "<|endoftext|>") || strstr(tok, "<|im_start|>")) {
        break;
      }
      generated++;
      json_escape_str(tok, esc_tok, sizeof(esc_tok));
      int slen = snprintf(sse_line, sizeof(sse_line), "data: {\"token\":\"%s\"}\n\n", esc_tok);
      if (!sock_send_all(fd, sse_line, (size_t)slen)) {
        break; /* Cliente fechou conexão */
      }
    }
    atomic_fetch_add(&g_requests_served, 1);
    double tps = ppl_ai_last_tps();
    int dlen = snprintf(sse_line, sizeof(sse_line),
                        "data: {\"done\":true,\"tokens\":%d,\"tps\":%.2f,\"engine\":\"local-c11-%s\"}\n\n",
                        generated, tps, PPL_OS_NAME);
    sock_send_all(fd, sse_line, (size_t)dlen);
  }

  atomic_store(&g_busy, 0);
  pthread_mutex_unlock(&g_gen_mtx);
  free(message); free(knowledge); free(history_text); free(prompt);
}

static void handle_neuron_distill(ppl_sock_t fd, const char* origin, const char* body) {
  /* Só aceita tarefa de mini-neurônio se o usuário NÃO estiver conversando no chat */
  if (atomic_load(&g_busy)) {
    send_json_response(fd, 429, "Too Many Requests", origin, "{\"ok\":false,\"error\":\"chat_busy\"}");
    return;
  }
  char* topic = (char*)calloc(1, 512);
  char* text = (char*)calloc(1, 4096);
  char* prompt = (char*)calloc(1, 8192);
  if (!topic || !text || !prompt) {
    free(topic); free(text); free(prompt);
    send_json_response(fd, 500, "Internal Server Error", origin, "{\"ok\":false,\"error\":\"oom\"}");
    return;
  }
  json_extract_string(body, "topic", topic, 512);
  json_extract_string(body, "text", text, 4096);
  if (!text[0]) {
    free(topic); free(text); free(prompt);
    send_json_response(fd, 400, "Bad Request", origin, "{\"ok\":false,\"error\":\"missing_text\"}");
    return;
  }

  snprintf(prompt, 8192,
           "<|im_start|>system\n"
           "Você é um mini-neurônio de destilação factual da Papaléguas IA. "
           "Resuma o texto-fonte em português do Brasil em 2 a 3 frases objetivas e fiéis, sem inventar nada fora do texto.<|im_end|>\n"
           "<|im_start|>user\nTópico: %.120s\nTexto-fonte: %.1600s\n\nEscreva apenas o resumo limpo:<|im_end|>\n"
           "<|im_start|>assistant\n",
           topic[0] ? topic : "geral", text);

  pthread_mutex_lock(&g_gen_mtx);
  if (!ppl_ai_is_loaded()) load_or_reload_model(false);
  if (!ppl_ai_is_loaded()) {
    pthread_mutex_unlock(&g_gen_mtx);
    free(topic); free(text); free(prompt);
    send_json_response(fd, 503, "Service Unavailable", origin, "{\"ok\":false,\"error\":\"model_not_ready\"}");
    return;
  }

  atomic_store(&g_busy, 1);
  atomic_store(&g_abort_gen, 0);
  struct timespec t0, t1;
  clock_gettime(CLOCK_MONOTONIC, &t0);

  char out[2048] = {0};
  size_t olen = 0;
  int tokens = 0;
  if (ppl_ai_gen_start(prompt, 110, 0.25, 0.90)) {
    for (int i = 0; i < 110; i++) {
      if (atomic_load(&g_abort_gen)) break;
      const char* tok = ppl_ai_gen_next();
      if (!tok || !*tok) break;
      if (strstr(tok, "<|im_end|>") || strstr(tok, "<|endoftext|>") || strstr(tok, "<|im_start|>")) break;
      size_t tl = strlen(tok);
      if (olen + tl + 1 < sizeof(out)) {
        memcpy(out + olen, tok, tl);
        olen += tl;
        out[olen] = '\0';
      }
      tokens++;
    }
  }
  clock_gettime(CLOCK_MONOTONIC, &t1);
  long cpu_ms = (long)((t1.tv_sec - t0.tv_sec) * 1000L + (t1.tv_nsec - t0.tv_nsec) / 1000000L);
  atomic_store(&g_busy, 0);
  pthread_mutex_unlock(&g_gen_mtx);

  char esc_out[4200];
  json_escape_str(out, esc_out, sizeof(esc_out));
  char resp[4600];
  snprintf(resp, sizeof(resp),
           "{\"ok\":%s,\"summary\":\"%s\",\"tokens\":%d,\"cpuMs\":%ld,\"engine\":\"local-c11-%s\"}",
           tokens > 0 ? "true" : "false", esc_out, tokens, cpu_ms, PPL_OS_NAME);
  send_json_response(fd, 200, "OK", origin, resp);

  free(topic); free(text); free(prompt);
}

static void handle_client(ppl_sock_t fd) {
  char* req = (char*)calloc(1, PPL_MAX_REQ_BYTES + 1);
  if (!req) { ppl_sock_close(fd); return; }

  size_t total = 0;
  size_t header_end = 0;
  size_t content_length = 0;

  while (total < PPL_MAX_REQ_BYTES) {
    int n = (int)recv(fd, req + total, (int)(PPL_MAX_REQ_BYTES - total), 0);
    if (n <= 0) break;
    total += (size_t)n;
    req[total] = '\0';
    if (!header_end) {
      char* sep = strstr(req, "\r\n\r\n");
      if (sep) {
        header_end = (size_t)(sep - req) + 4;
        /* Procura Content-Length (case-insensitive simples) */
        for (char* h = req; h < sep; h++) {
          if ((h == req || h[-1] == '\n') &&
              (strncmp(h, "Content-Length:", 15) == 0 || strncmp(h, "content-length:", 15) == 0)) {
            content_length = (size_t)strtoull(h + 15, NULL, 10);
            break;
          }
        }
      }
    }
    if (header_end && total >= header_end + content_length) break;
  }

  if (total == 0) { free(req); ppl_sock_close(fd); return; }

  char method[16] = {0}, path[256] = {0};
  sscanf(req, "%15s %255s", method, path);

  /* Extrai Origin */
  char origin[256] = {0};
  char* oline = strstr(req, "\r\nOrigin:");
  if (!oline) oline = strstr(req, "\r\norigin:");
  if (oline) {
    oline += 9;
    while (*oline == ' ' || *oline == '\t') oline++;
    size_t oi = 0;
    while (oline[oi] && oline[oi] != '\r' && oline[oi] != '\n' && oi + 1 < sizeof(origin)) {
      origin[oi] = oline[oi];
      oi++;
    }
    origin[oi] = '\0';
  }

  if (!is_allowed_origin(origin)) {
    send_json_response(fd, 403, "Forbidden", "", "{\"ok\":false,\"error\":\"origin_not_allowed\"}");
    free(req);
    ppl_sock_close(fd);
    return;
  }

  if (strcmp(method, "OPTIONS") == 0) {
    char cors[512];
    build_cors_headers(origin, cors, sizeof(cors));
    char resp[768];
    int rlen = snprintf(resp, sizeof(resp),
                        "HTTP/1.1 204 No Content\r\n%sContent-Length: 0\r\nConnection: close\r\n\r\n", cors);
    sock_send_all(fd, resp, (size_t)rlen);
  } else if (strcmp(method, "GET") == 0 && (strcmp(path, "/health") == 0 || strncmp(path, "/health?", 8) == 0)) {
    handle_health(fd, origin);
  } else if (strcmp(method, "POST") == 0 && strcmp(path, "/v1/chat/abort") == 0) {
    atomic_store(&g_abort_gen, 1);
    send_json_response(fd, 200, "OK", origin, "{\"ok\":true,\"aborted\":true}");
  } else if (strcmp(method, "POST") == 0 && strcmp(path, "/v1/reload") == 0) {
    pthread_mutex_lock(&g_gen_mtx);
    bool ok = load_or_reload_model(true);
    pthread_mutex_unlock(&g_gen_mtx);
    send_json_response(fd, ok ? 200 : 500, ok ? "OK" : "Error", origin,
                       ok ? "{\"ok\":true,\"reloaded\":true}" : "{\"ok\":false,\"error\":\"reload_failed\"}");
  } else if (strcmp(method, "POST") == 0 && strcmp(path, "/v1/chat/stream") == 0) {
    const char* body = (header_end && header_end <= total) ? (req + header_end) : "";
    handle_chat_stream(fd, origin, body);
  } else if (strcmp(method, "POST") == 0 && strcmp(path, "/v1/neuron/distill") == 0) {
    const char* body = (header_end && header_end <= total) ? (req + header_end) : "";
    handle_neuron_distill(fd, origin, body);
  } else {
    send_json_response(fd, 404, "Not Found", origin, "{\"ok\":false,\"error\":\"not_found\"}");
  }

  free(req);
  ppl_sock_close(fd);
}

typedef struct { ppl_sock_t fd; } ClientArg;
static void* client_thread_fn(void* arg) {
  ClientArg* ca = (ClientArg*)arg;
  ppl_sock_t fd = ca->fd;
  free(ca);
  handle_client(fd);
  return NULL;
}

static int run_smoke_test(void) {
  if (!load_or_reload_model(true)) {
    printf("{\"ok\":false,\"error\":\"%s\"}\n", g_last_error);
    return 1;
  }
  const char* prompt = "<|im_start|>system\nResponda de forma muito curta em portugues.<|im_end|>\n"
                       "<|im_start|>user\nQuanto e 2 + 2?<|im_end|>\n<|im_start|>assistant\n";
  if (!ppl_ai_gen_start(prompt, 18, 0.0, 0.9)) {
    printf("{\"ok\":false,\"error\":\"gen_start_failed\"}\n");
    return 2;
  }
  char out[512] = {0};
  size_t olen = 0;
  int tokens = 0;
  for (int i = 0; i < 18; i++) {
    const char* tok = ppl_ai_gen_next();
    if (!tok || !*tok) break;
    if (strstr(tok, "<|im_end|>") || strstr(tok, "<|endoftext|>")) break;
    size_t tl = strlen(tok);
    if (olen + tl + 1 < sizeof(out)) {
      memcpy(out + olen, tok, tl);
      olen += tl;
      out[olen] = '\0';
    }
    tokens++;
  }
  char esc[1024];
  json_escape_str(out, esc, sizeof(esc));
  printf("{\"ok\":%s,\"tokens\":%d,\"tps\":%.2f,\"output\":\"%s\"}\n",
         tokens > 0 ? "true" : "false", tokens, ppl_ai_last_tps(), esc);
  return tokens > 0 ? 0 : 3;
}

int main(int argc, char** argv) {
  int port = PPL_DEFAULT_PORT;
  bool smoke_test = false;

  const char* env_model = getenv("PPL_AI_MODEL");
  if (env_model && *env_model) {
    snprintf(g_model_path, sizeof(g_model_path), "%s", env_model);
  } else {
    snprintf(g_model_path, sizeof(g_model_path), "papaleguas-lite-0.5b.pplmodel");
  }

  for (int i = 1; i < argc; i++) {
    if (strcmp(argv[i], "--port") == 0 && i + 1 < argc) {
      port = atoi(argv[++i]);
    } else if (strcmp(argv[i], "--model") == 0 && i + 1 < argc) {
      snprintf(g_model_path, sizeof(g_model_path), "%s", argv[++i]);
    } else if (strcmp(argv[i], "--profile") == 0 && i + 1 < argc) {
      snprintf(g_profile_mode, sizeof(g_profile_mode), "%s", argv[++i]);
    } else if (strcmp(argv[i], "--smoke-test") == 0) {
      smoke_test = true;
    } else if (strcmp(argv[i], "--version") == 0) {
      printf("papaleguas-local-ai %s (%s)\n", PPL_LOCAL_AI_VERSION, PPL_OS_NAME);
      return 0;
    }
  }

  if (smoke_test) return run_smoke_test();

#ifdef _WIN32
  WSADATA wsa;
  if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) {
    fprintf(stderr, "[ppl-local-ai] WSAStartup falhou\n");
    return 1;
  }
#else
  signal(SIGPIPE, SIG_IGN);
#endif

  ppl_sock_t srv = socket(AF_INET, SOCK_STREAM, 0);
  if (srv == PPL_INVALID_SOCK) {
    fprintf(stderr, "[ppl-local-ai] socket() falhou\n");
    return 1;
  }

  int opt = 1;
  setsockopt(srv, SOL_SOCKET, SO_REUSEADDR, (const char*)&opt, sizeof(opt));

  struct sockaddr_in addr;
  memset(&addr, 0, sizeof(addr));
  addr.sin_family = AF_INET;
  addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK); /* EXCLUSIVO 127.0.0.1 */
  addr.sin_port = htons((uint16_t)port);

  if (bind(srv, (struct sockaddr*)&addr, sizeof(addr)) != 0) {
    fprintf(stderr, "[ppl-local-ai] Porta 127.0.0.1:%d já em uso (daemon já pode estar ativo).\n", port);
    ppl_sock_close(srv);
    return 0;
  }
  if (listen(srv, 16) != 0) {
    fprintf(stderr, "[ppl-local-ai] listen() falhou\n");
    ppl_sock_close(srv);
    return 1;
  }

  /* Carrega o modelo em background para /health responder em < 1ms */
  pthread_t loader_th;
  if (pthread_create(&loader_th, NULL, bg_loader_thread, NULL) == 0) {
    pthread_detach(loader_th);
  }

  fprintf(stderr, "[ppl-local-ai] v%s (%s) ativo em http://127.0.0.1:%d (modelo: %s)\n",
          PPL_LOCAL_AI_VERSION, PPL_OS_NAME, port, g_model_path);

  for (;;) {
    ppl_sock_t cli = accept(srv, NULL, NULL);
    if (cli == PPL_INVALID_SOCK) continue;
    ClientArg* ca = (ClientArg*)malloc(sizeof(ClientArg));
    if (!ca) { ppl_sock_close(cli); continue; }
    ca->fd = cli;
    pthread_t cth;
    if (pthread_create(&cth, NULL, client_thread_fn, ca) == 0) {
      pthread_detach(cth);
    } else {
      free(ca);
      handle_client(cli);
    }
  }

  return 0;
}
