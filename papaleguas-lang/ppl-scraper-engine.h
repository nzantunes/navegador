/*
 * Papaléguas Native Web Scraper & Search Engine (ppl-scraper-engine.h)
 * Motor HTTP/HTTPS + OpenSSL + Parser RSS/HTML + Ranqueador UTF-8 nativo em C11 para módulos .ppl.
 * Suporta:
 *   - Transfer-Encoding: chunked e redirecionamentos HTTP 301/302/307/308
 *   - Scraping limpo removendo <script>, <style>, <svg>, comentários, tags e entidades HTML/UTF-8
 *   - Busca nativa RSS (G1, Bing News PT-BR com extração de URL direta real) + Wikipédia PT
 *   - Ranqueamento léxico UTF-8 nativo em C11 (zero dependência de https.get do Node.js)
 */
#ifndef PPL_SCRAPER_ENGINE_H
#define PPL_SCRAPER_ENGINE_H

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdbool.h>
#include <stdint.h>
#include <ctype.h>
#include <unistd.h>
#include <netdb.h>
#include <time.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <pthread.h>
#include <openssl/ssl.h>
#include <openssl/err.h>

#define PPL_NET_RAW_CAP 229376  /* 224 KB para RSS/Wikipédia/HTML */
#define PPL_NET_JSON_CAP 65536

static char g_ppl_scrape_raw[PPL_NET_RAW_CAP];
static char g_ppl_scrape_body[PPL_NET_RAW_CAP];
static char g_ppl_scrape_clean[8192];
static char g_ppl_search_json[PPL_NET_JSON_CAP];
static pthread_mutex_t g_ppl_net_mtx = PTHREAD_MUTEX_INITIALIZER;

static bool ppl_scrape_parse_url(const char* url, bool* is_https, char* host, size_t hcap, char* port, size_t pcap, char* path, size_t pathcap) {
  if (!url || !*url) return false;
  const char* p = url;
  if (strncmp(p, "https://", 8) == 0) {
    *is_https = true;
    p += 8;
    snprintf(port, pcap, "443");
  } else if (strncmp(p, "http://", 7) == 0) {
    *is_https = false;
    p += 7;
    snprintf(port, pcap, "80");
  } else {
    return false;
  }
  const char* slash = strchr(p, '/');
  size_t host_len = slash ? (size_t)(slash - p) : strlen(p);
  if (host_len == 0 || host_len >= hcap) return false;
  memcpy(host, p, host_len);
  host[host_len] = '\0';
  char* colon = strchr(host, ':');
  if (colon) {
    *colon = '\0';
    snprintf(port, pcap, "%s", colon + 1);
  }
  if (slash) snprintf(path, pathcap, "%s", slash);
  else snprintf(path, pathcap, "/");
  return true;
}

static bool ppl_scrape_tag_starts_ci(const char* p, const char* tag) {
  while (*tag) {
    if (tolower((unsigned char)*p) != tolower((unsigned char)*tag)) return false;
    p++; tag++;
  }
  return true;
}

static const char* ppl_scrape_strstr_ci(const char* hay, const char* needle) {
  if (!hay || !needle || !*needle) return hay;
  size_t nlen = strlen(needle);
  for (const char* p = hay; *p; p++) {
    size_t i = 0;
    while (i < nlen && p[i] && tolower((unsigned char)p[i]) == tolower((unsigned char)needle[i])) i++;
    if (i == nlen) return p;
  }
  return NULL;
}

static size_t ppl_net_decode_chunked(const char* src, size_t src_len, char* dst, size_t dst_cap) {
  size_t pos = 0, out = 0;
  while (pos < src_len && out + 1 < dst_cap) {
    while (pos < src_len && (src[pos] == '\r' || src[pos] == '\n' || src[pos] == ' ')) pos++;
    size_t chunk_sz = 0;
    bool has_hex = false;
    while (pos < src_len) {
      char c = src[pos];
      int d = -1;
      if (c >= '0' && c <= '9') d = c - '0';
      else if (c >= 'a' && c <= 'f') d = 10 + (c - 'a');
      else if (c >= 'A' && c <= 'F') d = 10 + (c - 'A');
      else break;
      has_hex = true;
      chunk_sz = (chunk_sz << 4) | (size_t)d;
      pos++;
    }
    if (!has_hex) break;
    while (pos < src_len && src[pos] != '\n') pos++;
    if (pos < src_len && src[pos] == '\n') pos++;
    if (chunk_sz == 0) break;
    size_t avail = src_len - pos;
    size_t to_copy = chunk_sz < avail ? chunk_sz : avail;
    if (out + to_copy >= dst_cap) to_copy = dst_cap - 1 - out;
    memcpy(dst + out, src + pos, to_copy);
    out += to_copy;
    pos += chunk_sz;
  }
  dst[out] = '\0';
  return out;
}

/* HTTPS/HTTP GET nativo em C11 + OpenSSL com suporte a chunked e até 3 redirects */
static const char* ppl_net_https_get_locked(const char* url, int max_hops) {
  g_ppl_scrape_raw[0] = '\0';
  g_ppl_scrape_body[0] = '\0';
  char cur_url[1536];
  snprintf(cur_url, sizeof(cur_url), "%s", url ? url : "");

  for (int hop = 0; hop <= max_hops; hop++) {
    bool is_https = true;
    char host[256], port[16], path[1280];
    if (!ppl_scrape_parse_url(cur_url, &is_https, host, sizeof(host), port, sizeof(port), path, sizeof(path))) {
      return g_ppl_scrape_body;
    }

    struct addrinfo hints, *res = NULL;
    memset(&hints, 0, sizeof(hints));
    hints.ai_family = AF_UNSPEC;
    hints.ai_socktype = SOCK_STREAM;
    if (getaddrinfo(host, port, &hints, &res) != 0 || !res) return g_ppl_scrape_body;

    int fd = socket(res->ai_family, res->ai_socktype, res->ai_protocol);
    if (fd < 0) { freeaddrinfo(res); return g_ppl_scrape_body; }

    struct timeval tv;
    tv.tv_sec = 4;
    tv.tv_usec = 500000;
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv));

    if (connect(fd, res->ai_addr, res->ai_addrlen) != 0) {
      close(fd);
      freeaddrinfo(res);
      return g_ppl_scrape_body;
    }
    freeaddrinfo(res);

    char req[2304];
    int req_len = snprintf(
      req, sizeof(req),
      "GET %s HTTP/1.1\r\nHost: %s\r\nUser-Agent: Mozilla/5.0 (X11; Linux x86_64) PapaleguasPPL/2.0 (https://papaleguas.app)\r\nAccept: application/rss+xml,application/xml,application/json,text/html;q=0.9,*/*;q=0.8\r\nAccept-Language: pt-BR,pt;q=0.9\r\nAccept-Encoding: identity\r\nConnection: close\r\n\r\n",
      path, host
    );

    size_t total = 0;
    if (is_https) {
      SSL_CTX* ctx = SSL_CTX_new(TLS_client_method());
      if (!ctx) { close(fd); return g_ppl_scrape_body; }
      SSL* ssl = SSL_new(ctx);
      SSL_set_fd(ssl, fd);
      SSL_set_tlsext_host_name(ssl, host);
      if (SSL_connect(ssl) == 1) {
        SSL_write(ssl, req, req_len);
        while (total + 1 < sizeof(g_ppl_scrape_raw)) {
          int n = SSL_read(ssl, g_ppl_scrape_raw + total, (int)(sizeof(g_ppl_scrape_raw) - 1 - total));
          if (n <= 0) break;
          total += (size_t)n;
        }
      }
      SSL_shutdown(ssl);
      SSL_free(ssl);
      SSL_CTX_free(ctx);
    } else {
      if (write(fd, req, (size_t)req_len) > 0) {
        while (total + 1 < sizeof(g_ppl_scrape_raw)) {
          ssize_t n = read(fd, g_ppl_scrape_raw + total, sizeof(g_ppl_scrape_raw) - 1 - total);
          if (n <= 0) break;
          total += (size_t)n;
        }
      }
    }
    close(fd);
    g_ppl_scrape_raw[total] = '\0';

    const char* sep = strstr(g_ppl_scrape_raw, "\r\n\r\n");
    if (!sep) {
      memcpy(g_ppl_scrape_body, g_ppl_scrape_raw, total + 1);
      return g_ppl_scrape_body;
    }

    /* Verifica código HTTP e redirecionamento 301/302/307/308 */
    int status_code = 0;
    const char* sp = strchr(g_ppl_scrape_raw, ' ');
    if (sp && sp < sep) status_code = atoi(sp + 1);
    if ((status_code == 301 || status_code == 302 || status_code == 303 || status_code == 307 || status_code == 308) && hop < max_hops) {
      const char* loc = ppl_scrape_strstr_ci(g_ppl_scrape_raw, "\r\nLocation:");
      if (loc && loc < sep) {
        loc += 11;
        while (loc < sep && (*loc == ' ' || *loc == '\t')) loc++;
        const char* eol = strstr(loc, "\r\n");
        if (!eol || eol > sep) eol = sep;
        size_t llen = (size_t)(eol - loc);
        if (llen > 0 && llen < sizeof(cur_url) - 1) {
          if (strncmp(loc, "http://", 7) == 0 || strncmp(loc, "https://", 8) == 0) {
            memcpy(cur_url, loc, llen);
            cur_url[llen] = '\0';
          } else if (loc[0] == '/') {
            snprintf(cur_url, sizeof(cur_url), "%s://%s%.*s", is_https ? "https" : "http", host, (int)llen, loc);
          }
          continue;
        }
      }
    }

    const char* body = sep + 4;
    size_t body_len = total - (size_t)(body - g_ppl_scrape_raw);
    bool is_chunked = false;
    const char* te = ppl_scrape_strstr_ci(g_ppl_scrape_raw, "transfer-encoding:");
    if (te && te < sep) {
      const char* ch = ppl_scrape_strstr_ci(te, "chunked");
      if (ch && ch < sep) is_chunked = true;
    }
    if (is_chunked) {
      ppl_net_decode_chunked(body, body_len, g_ppl_scrape_body, sizeof(g_ppl_scrape_body));
    } else {
      if (body_len >= sizeof(g_ppl_scrape_body)) body_len = sizeof(g_ppl_scrape_body) - 1;
      memcpy(g_ppl_scrape_body, body, body_len);
      g_ppl_scrape_body[body_len] = '\0';
    }
    return g_ppl_scrape_body;
  }
  return g_ppl_scrape_body;
}

static const char* ppl_net_https_get(const char* url) {
  pthread_mutex_lock(&g_ppl_net_mtx);
  const char* r = ppl_net_https_get_locked(url, 3);
  pthread_mutex_unlock(&g_ppl_net_mtx);
  return r;
}

/* Codifica codepoint Unicode em UTF-8 (suporta acentos PT-BR via &#233; etc.) */
static size_t ppl_emit_utf8(uint32_t cp, char* dst, size_t rem) {
  if (cp < 0x80 && rem >= 1) {
    dst[0] = (char)cp;
    return 1;
  } else if (cp < 0x800 && rem >= 2) {
    dst[0] = (char)(0xC0 | (cp >> 6));
    dst[1] = (char)(0x80 | (cp & 0x3F));
    return 2;
  } else if (cp < 0x10000 && rem >= 3) {
    dst[0] = (char)(0xE0 | (cp >> 12));
    dst[1] = (char)(0x80 | ((cp >> 6) & 0x3F));
    dst[2] = (char)(0x80 | (cp & 0x3F));
    return 3;
  }
  return 0;
}

static void ppl_clean_xml_text(const char* src, size_t slen, char* dst, size_t cap) {
  if (!dst || cap == 0) return;
  /* Passo 1: decodifica entidades HTML/XML e remove CDATA */
  char tmp[1200];
  size_t ti = 0;
  size_t i = 0;
  while (i < slen && ti + 4 < sizeof(tmp)) {
    if (i + 9 <= slen && strncmp(src + i, "<![CDATA[", 9) == 0) { i += 9; continue; }
    if (i + 3 <= slen && strncmp(src + i, "]]>", 3) == 0) { i += 3; continue; }
    if (src[i] == '&') {
      if (i + 5 <= slen && strncmp(src + i, "&amp;", 5) == 0) { tmp[ti++] = '&'; i += 5; continue; }
      if (i + 6 <= slen && strncmp(src + i, "&quot;", 6) == 0) { tmp[ti++] = '"'; i += 6; continue; }
      if (i + 5 <= slen && strncmp(src + i, "&#39;", 5) == 0) { tmp[ti++] = '\''; i += 5; continue; }
      if (i + 6 <= slen && strncmp(src + i, "&apos;", 6) == 0) { tmp[ti++] = '\''; i += 6; continue; }
      if (i + 4 <= slen && strncmp(src + i, "&lt;", 4) == 0) { tmp[ti++] = '<'; i += 4; continue; }
      if (i + 4 <= slen && strncmp(src + i, "&gt;", 4) == 0) { tmp[ti++] = '>'; i += 4; continue; }
      if (i + 6 <= slen && strncmp(src + i, "&nbsp;", 6) == 0) { tmp[ti++] = ' '; i += 6; continue; }
      if (i + 3 < slen && src[i + 1] == '#') {
        size_t j = i + 2;
        uint32_t cp = 0;
        if (src[j] == 'x' || src[j] == 'X') {
          j++;
          while (j < slen && isxdigit((unsigned char)src[j])) {
            char h = src[j++];
            cp = (cp << 4) | (uint32_t)(isdigit((unsigned char)h) ? (h - '0') : (tolower((unsigned char)h) - 'a' + 10));
          }
        } else {
          while (j < slen && isdigit((unsigned char)src[j])) {
            cp = cp * 10 + (uint32_t)(src[j++] - '0');
          }
        }
        if (j < slen && src[j] == ';' && cp > 0) {
          ti += ppl_emit_utf8(cp, tmp + ti, sizeof(tmp) - 1 - ti);
          i = j + 1;
          continue;
        }
      }
    }
    tmp[ti++] = src[i++];
  }
  tmp[ti] = '\0';

  /* Passo 2: remove tags HTML internas e normaliza espaços */
  size_t out = 0;
  bool in_tag = false;
  bool last_sp = true;
  for (size_t k = 0; k < ti && out + 1 < cap; k++) {
    unsigned char c = (unsigned char)tmp[k];
    if (c == '<') { in_tag = true; continue; }
    if (c == '>') {
      in_tag = false;
      if (!last_sp && out + 1 < cap) { dst[out++] = ' '; last_sp = true; }
      continue;
    }
    if (!in_tag) {
      if (c <= 32) {
        if (!last_sp) { dst[out++] = ' '; last_sp = true; }
      } else {
        dst[out++] = (char)c;
        last_sp = false;
      }
    }
  }
  while (out > 0 && dst[out - 1] == ' ') out--;
  dst[out] = '\0';
}

static void ppl_url_decode(const char* src, char* dst, size_t cap) {
  size_t o = 0;
  for (const char* p = src; p && *p && o + 1 < cap; p++) {
    if (*p == '%' && isxdigit((unsigned char)p[1]) && isxdigit((unsigned char)p[2])) {
      char h1 = p[1], h2 = p[2];
      int v1 = isdigit((unsigned char)h1) ? (h1 - '0') : (tolower((unsigned char)h1) - 'a' + 10);
      int v2 = isdigit((unsigned char)h2) ? (h2 - '0') : (tolower((unsigned char)h2) - 'a' + 10);
      dst[o++] = (char)((v1 << 4) | v2);
      p += 2;
    } else if (*p == '+') {
      dst[o++] = ' ';
    } else {
      dst[o++] = *p;
    }
  }
  dst[o] = '\0';
}

static void ppl_url_encode(const char* src, char* dst, size_t cap) {
  static const char hex[] = "0123456789ABCDEF";
  size_t o = 0;
  for (const unsigned char* p = (const unsigned char*)(src ? src : ""); *p && o + 4 < cap; p++) {
    unsigned char c = *p;
    if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.' || c == '~') {
      dst[o++] = (char)c;
    } else {
      dst[o++] = '%';
      dst[o++] = hex[(c >> 4) & 0xF];
      dst[o++] = hex[c & 0xF];
    }
  }
  dst[o] = '\0';
}

static void ppl_extract_direct_url(const char* raw_link, char* out, size_t cap) {
  char clean[1024];
  /* Decodifica &amp; */
  size_t ci = 0;
  for (const char* p = raw_link ? raw_link : ""; *p && ci + 1 < sizeof(clean); ) {
    if (strncmp(p, "<![CDATA[", 9) == 0) { p += 9; continue; }
    if (strncmp(p, "]]>", 3) == 0) { p += 3; continue; }
    if (strncmp(p, "&amp;", 5) == 0) { clean[ci++] = '&'; p += 5; continue; }
    if ((unsigned char)*p <= 32) { p++; continue; }
    clean[ci++] = *p++;
  }
  clean[ci] = '\0';

  /* Se for wrapper do Bing News (apiclick.aspx?...&url=https%3a%2f%2f...), extrai a URL real do portal! */
  const char* up = strstr(clean, "url=http");
  if (up && strstr(clean, "bing.com")) {
    up += 4;
    const char* amp = strchr(up, '&');
    char enc[1024];
    size_t elen = amp ? (size_t)(amp - up) : strlen(up);
    if (elen >= sizeof(enc)) elen = sizeof(enc) - 1;
    memcpy(enc, up, elen);
    enc[elen] = '\0';
    ppl_url_decode(enc, out, cap);
    return;
  }
  snprintf(out, cap, "%s", clean);
}

static size_t ppl_json_escape_append(char* dst, size_t off, size_t cap, const char* s) {
  for (const unsigned char* p = (const unsigned char*)(s ? s : ""); *p && off + 6 < cap; p++) {
    unsigned char c = *p;
    if (c == '"') { dst[off++] = '\\'; dst[off++] = '"'; }
    else if (c == '\\') { dst[off++] = '\\'; dst[off++] = '\\'; }
    else if (c == '\n') { dst[off++] = '\\'; dst[off++] = 'n'; }
    else if (c == '\r') { dst[off++] = '\\'; dst[off++] = 'r'; }
    else if (c == '\t') { dst[off++] = ' '; }
    else if (c >= 32) { dst[off++] = (char)c; }
  }
  dst[off] = '\0';
  return off;
}

typedef struct {
  char title[260];
  char desc[300];
  char date[40];
  char url[640];
  int score;
} PplRssItem;

static bool ppl_extract_tag_between(const char* blk, const char* blk_end, const char* open_tag, const char* close_tag, const char** start_out, size_t* len_out) {
  const char* a = ppl_scrape_strstr_ci(blk, open_tag);
  if (!a || a >= blk_end) return false;
  a += strlen(open_tag);
  const char* b = ppl_scrape_strstr_ci(a, close_tag);
  if (!b || b > blk_end) return false;
  *start_out = a;
  *len_out = (size_t)(b - a);
  return true;
}

static int ppl_parse_rss_items_c(const char* xml, PplRssItem* items, int max_items) {
  if (!xml || !*xml || max_items <= 0) return 0;
  int count = 0;
  const char* p = xml;
  while (count < max_items) {
    const char* it = ppl_scrape_strstr_ci(p, "<item>");
    if (!it) it = ppl_scrape_strstr_ci(p, "<item ");
    if (!it) break;
    const char* it_end = ppl_scrape_strstr_ci(it + 5, "</item>");
    if (!it_end) break;

    const char* s = NULL;
    size_t slen = 0;
    PplRssItem* cur = &items[count];
    memset(cur, 0, sizeof(PplRssItem));
    if (ppl_extract_tag_between(it, it_end, "<title>", "</title>", &s, &slen)) {
      ppl_clean_xml_text(s, slen, cur->title, sizeof(cur->title));
    }
    if (ppl_extract_tag_between(it, it_end, "<description>", "</description>", &s, &slen)) {
      ppl_clean_xml_text(s, slen, cur->desc, sizeof(cur->desc));
    }
    if (ppl_extract_tag_between(it, it_end, "<link>", "</link>", &s, &slen)) {
      char raw_u[1024];
      size_t ulen = slen < sizeof(raw_u) - 1 ? slen : sizeof(raw_u) - 1;
      memcpy(raw_u, s, ulen);
      raw_u[ulen] = '\0';
      ppl_extract_direct_url(raw_u, cur->url, sizeof(cur->url));
    }
    if (ppl_extract_tag_between(it, it_end, "<pubDate>", "</pubDate>", &s, &slen)) {
      while (slen > 0 && (*s == ' ' || *s == '\t' || *s == '\r' || *s == '\n')) { s++; slen--; }
      while (slen > 0 && (s[slen - 1] == ' ' || s[slen - 1] == '\t' || s[slen - 1] == '\r' || s[slen - 1] == '\n')) slen--;
      size_t dlen = slen < (sizeof(cur->date) - 1) ? slen : (sizeof(cur->date) - 1);
      memcpy(cur->date, s, dlen);
      cur->date[dlen] = '\0';
    }
    if (strlen(cur->title) > 10) {
      count++;
    }
    p = it_end + 7;
  }
  return count;
}

static void ppl_search_fold_pt(const char* src, char* dst, size_t cap) {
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

static bool ppl_is_pt_stopword(const char* w) {
  static const char* sw[] = {
    "quais", "qual", "como", "onde", "quem", "sobre", "para", "com", "das", "dos",
    "nos", "nas", "hoje", "agora", "ultimas", "principais", "noticias", "noticia",
    "novidades", "fale", "diga", "mostre", "ver", "que", "esta", "estao", "isso",
    "uma", "uns", "umas", "pelo", "pela", "mais", "muito", NULL
  };
  for (int i = 0; sw[i]; i++) {
    if (strcmp(w, sw[i]) == 0) return true;
  }
  return false;
}

static size_t ppl_format_rss_json(const char* engine_name, const char* query, double elapsed_ms, PplRssItem* items, int count, char* out, size_t cap) {
  size_t off = (size_t)snprintf(out, cap, "{\"ok\":true,\"engine\":\"%s\",\"elapsed_ms\":%.1f,\"query\":\"", engine_name, elapsed_ms);
  off = ppl_json_escape_append(out, off, cap, query);
  off += (size_t)snprintf(out + off, cap - off, "\",\"results\":[");
  for (int i = 0; i < count; i++) {
    if (off + 120 >= cap) break;
    off += (size_t)snprintf(out + off, cap - off, "%s{\"title\":\"", i > 0 ? "," : "");
    off = ppl_json_escape_append(out, off, cap, items[i].title);
    off += (size_t)snprintf(out + off, cap - off, "\",\"desc\":\"");
    off = ppl_json_escape_append(out, off, cap, items[i].desc);
    off += (size_t)snprintf(out + off, cap - off, "\",\"date\":\"");
    off = ppl_json_escape_append(out, off, cap, items[i].date);
    off += (size_t)snprintf(out + off, cap - off, "\",\"url\":\"");
    off = ppl_json_escape_append(out, off, cap, items[i].url);
    off += (size_t)snprintf(out + off, cap - off, "\",\"score\":%d}", items[i].score);
  }
  off += (size_t)snprintf(out + off, cap - off, "]}");
  return off;
}

/* Builtin PPL: net.search_rss(feed_url, max_items) -> JSON */
static const char* ppl_net_search_rss(const char* feed_url, uint64_t max_items) {
  pthread_mutex_lock(&g_ppl_net_mtx);
  struct timespec t0, t1;
  clock_gettime(CLOCK_MONOTONIC, &t0);
  int lim = (int)(max_items == 0 ? 5 : (max_items > 12 ? 12 : max_items));
  const char* xml = ppl_net_https_get_locked(feed_url, 3);
  PplRssItem items[12];
  int cnt = ppl_parse_rss_items_c(xml, items, lim);
  clock_gettime(CLOCK_MONOTONIC, &t1);
  double ms = (double)(t1.tv_sec - t0.tv_sec) * 1000.0 + (double)(t1.tv_nsec - t0.tv_nsec) * 1e-6;
  ppl_format_rss_json("Papaleguas-RSS-PPL-C11", feed_url ? feed_url : "", ms, items, cnt, g_ppl_search_json, sizeof(g_ppl_search_json));
  pthread_mutex_unlock(&g_ppl_net_mtx);
  return g_ppl_search_json;
}

/* Builtin PPL: net.search_web_ppl(query, max_items) -> Motor de Busca Nativo PPL (C11+OpenSSL+Ranking UTF-8) */
static const char* ppl_net_search_web_ppl(const char* query, uint64_t max_items) {
  pthread_mutex_lock(&g_ppl_net_mtx);
  struct timespec t0, t1;
  clock_gettime(CLOCK_MONOTONIC, &t0);

  int lim = (int)(max_items == 0 ? 4 : (max_items > 10 ? 10 : max_items));
  char qfold[256];
  ppl_search_fold_pt(query ? query : "", qfold, sizeof(qfold));

  /* Extrai palavras-chave limpas (sem stopwords interrogativas PT-BR) */
  char words[6][32];
  int nw = 0;
  const char* p = qfold;
  while (*p && nw < 6) {
    while (*p && !((*p >= 'a' && *p <= 'z') || (*p >= '0' && *p <= '9'))) p++;
    int wl = 0;
    while (*p && ((*p >= 'a' && *p <= 'z') || (*p >= '0' && *p <= '9'))) {
      if (wl < 31) words[nw][wl++] = *p;
      p++;
    }
    words[nw][wl] = '\0';
    if (wl >= 3 && !ppl_is_pt_stopword(words[nw])) nw++;
  }

  char clean_q[200];
  clean_q[0] = '\0';
  for (int i = 0; i < nw && i < 4; i++) {
    if (i > 0) strncat(clean_q, " ", sizeof(clean_q) - strlen(clean_q) - 1);
    strncat(clean_q, words[i], sizeof(clean_q) - strlen(clean_q) - 1);
  }
  bool is_general_br = (nw == 0) || (nw == 1 && strcmp(words[0], "brasil") == 0);

  PplRssItem all_items[16];
  int total = 0;

  if (is_general_br) {
    /* Busca nativa em C11/OpenSSL nas últimas 24h: G1 RSS + Bing News Brasil (interval="7" = 24h) */
    const char* xml_g1 = ppl_net_https_get_locked("https://g1.globo.com/rss/g1/", 2);
    total += ppl_parse_rss_items_c(xml_g1, all_items + total, 5);
    const char* xml_bing = ppl_net_https_get_locked("https://www.bing.com/news/search?q=Brasil&format=rss&mkt=pt-BR&qft=interval%3d%227%22", 2);
    total += ppl_parse_rss_items_c(xml_bing, all_items + total, 5);
  } else {
    char enc_q[400], url[700];
    ppl_url_encode(clean_q, enc_q, sizeof(enc_q));
    /* Prioriza estritamente conteúdo das últimas 24 horas (Bing News interval="7") */
    snprintf(url, sizeof(url), "https://www.bing.com/news/search?q=%s&format=rss&mkt=pt-BR&qft=interval%%3d%%227%%22", enc_q);
    const char* xml = ppl_net_https_get_locked(url, 2);
    total += ppl_parse_rss_items_c(xml, all_items + total, 8);
    if (total == 0 && nw > 1) {
      char short_q[96];
      snprintf(short_q, sizeof(short_q), "%s %s", words[0], words[1]);
      ppl_url_encode(short_q, enc_q, sizeof(enc_q));
      snprintf(url, sizeof(url), "https://www.bing.com/news/search?q=%s&format=rss&mkt=pt-BR&qft=interval%%3d%%227%%22", enc_q);
      xml = ppl_net_https_get_locked(url, 2);
      total += ppl_parse_rss_items_c(xml, all_items + total, 8);
    }
    if (total == 0) {
      /* Fallback: Google News Brasil últimas 24h (when:1d) */
      char gq[256];
      snprintf(gq, sizeof(gq), "%s when:1d", clean_q);
      ppl_url_encode(gq, enc_q, sizeof(enc_q));
      snprintf(url, sizeof(url), "https://news.google.com/rss/search?q=%s&hl=pt-BR&gl=BR&ceid=BR:pt-419", enc_q);
      xml = ppl_net_https_get_locked(url, 2);
      total += ppl_parse_rss_items_c(xml, all_items + total, 6);
    }
    if (total == 0) {
      const char* xml_g1 = ppl_net_https_get_locked("https://g1.globo.com/rss/g1/", 2);
      total += ppl_parse_rss_items_c(xml_g1, all_items + total, 4);
    }
  }

  /* Ranqueamento nativo em C11 (título + descrição + HTTPS + bônus de domínio brasileiro) */
  for (int i = 0; i < total; i++) {
    int sc = 10;
    char tfold[300], dfold[320];
    ppl_search_fold_pt(all_items[i].title, tfold, sizeof(tfold));
    ppl_search_fold_pt(all_items[i].desc, dfold, sizeof(dfold));
    for (int w = 0; w < nw; w++) {
      if (strstr(tfold, words[w])) sc += 30;
      if (strstr(dfold, words[w])) sc += 12;
    }
    if (strncmp(all_items[i].url, "https://", 8) == 0) sc += 5;
    if (strstr(all_items[i].url, ".br/") || strstr(all_items[i].url, "globo.com")) sc += 6;
    if (strstr(all_items[i].date, "2026") || strstr(all_items[i].date, "2027")) sc += 18;
    if (strstr(all_items[i].url, "especial-publicitario")) sc -= 25; /* rebaixa publieditorial */
    all_items[i].score = sc;
  }

  /* Ordena por score desc (insertion sort estável) */
  for (int i = 1; i < total; i++) {
    PplRssItem key = all_items[i];
    int j = i - 1;
    while (j >= 0 && all_items[j].score < key.score) {
      all_items[j + 1] = all_items[j];
      j--;
    }
    all_items[j + 1] = key;
  }

  int out_cnt = total < lim ? total : lim;
  clock_gettime(CLOCK_MONOTONIC, &t1);
  double ms = (double)(t1.tv_sec - t0.tv_sec) * 1000.0 + (double)(t1.tv_nsec - t0.tv_nsec) * 1e-6;
  ppl_format_rss_json("Papaleguas-Search-PPL-C11", clean_q[0] ? clean_q : (query ? query : ""), ms, all_items, out_cnt, g_ppl_search_json, sizeof(g_ppl_search_json));
  pthread_mutex_unlock(&g_ppl_net_mtx);
  return g_ppl_search_json;
}

/* Builtin PPL: net.search_wiki_pt(query, max_chars) -> JSON da Wikipédia PT via C11+OpenSSL */
static const char* ppl_net_search_wiki_pt(const char* query, uint64_t max_chars) {
  pthread_mutex_lock(&g_ppl_net_mtx);
  g_ppl_search_json[0] = '\0';
  if (!query || !*query) {
    pthread_mutex_unlock(&g_ppl_net_mtx);
    return "{}";
  }
  uint64_t exchars = (max_chars < 400) ? 1200 : (max_chars > 4000 ? 4000 : max_chars);
  char enc_q[400], url[900];
  ppl_url_encode(query, enc_q, sizeof(enc_q));
  snprintf(
    url, sizeof(url),
    "https://pt.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=%s&gsrlimit=2&prop=extracts|info&explaintext=1&exlimit=2&exchars=%llu&inprop=url&format=json",
    enc_q, (unsigned long long)exchars
  );
  const char* body = ppl_net_https_get_locked(url, 2);
  if (body && *body) {
    snprintf(g_ppl_search_json, sizeof(g_ppl_search_json), "%s", body);
  } else {
    snprintf(g_ppl_search_json, sizeof(g_ppl_search_json), "{}");
  }
  pthread_mutex_unlock(&g_ppl_net_mtx);
  return g_ppl_search_json;
}

static const char* ppl_net_scrape_text(const char* url) {
  pthread_mutex_lock(&g_ppl_net_mtx);
  g_ppl_scrape_clean[0] = '\0';
  const char* html = ppl_net_https_get_locked(url, 3);
  if (!html || !*html) {
    pthread_mutex_unlock(&g_ppl_net_mtx);
    return g_ppl_scrape_clean;
  }

  size_t out = 0;
  const size_t cap = sizeof(g_ppl_scrape_clean) - 1;

  /* Extrai <title> primeiro se existir */
  const char* p = html;
  while (*p) {
    if (*p == '<' && ppl_scrape_tag_starts_ci(p, "<title")) {
      const char* gt = strchr(p, '>');
      if (gt) {
        gt++;
        const char* endt = gt;
        while (*endt && !(*endt == '<' && ppl_scrape_tag_starts_ci(endt, "</title"))) endt++;
        size_t tlen = (size_t)(endt - gt);
        if (tlen > 0 && tlen < 220 && out + tlen + 12 < cap) {
          memcpy(g_ppl_scrape_clean + out, "Titulo: ", 8); out += 8;
          for (size_t i = 0; i < tlen && out + 4 < cap; i++) {
            unsigned char c = (unsigned char)gt[i];
            g_ppl_scrape_clean[out++] = (c < 32) ? ' ' : (char)c;
          }
          memcpy(g_ppl_scrape_clean + out, " — ", 5); out += 5;
        }
      }
      break;
    }
    p++;
  }

  /* Limpa <script>, <style>, <svg>, comentários e tags HTML */
  bool in_tag = false;
  bool last_space = true;
  p = html;
  while (*p && out + 4 < cap) {
    if (*p == '<') {
      if (ppl_scrape_tag_starts_ci(p, "<script")) {
        const char* end = p + 7;
        while (*end && !(*end == '<' && ppl_scrape_tag_starts_ci(end, "</script"))) end++;
        p = (*end) ? (end + 9) : end;
        continue;
      }
      if (ppl_scrape_tag_starts_ci(p, "<style")) {
        const char* end = p + 6;
        while (*end && !(*end == '<' && ppl_scrape_tag_starts_ci(end, "</style"))) end++;
        p = (*end) ? (end + 8) : end;
        continue;
      }
      if (ppl_scrape_tag_starts_ci(p, "<svg")) {
        const char* end = p + 4;
        while (*end && !(*end == '<' && ppl_scrape_tag_starts_ci(end, "</svg"))) end++;
        p = (*end) ? (end + 6) : end;
        continue;
      }
      if (strncmp(p, "<!--", 4) == 0) {
        const char* end = strstr(p + 4, "-->");
        p = end ? (end + 3) : (p + strlen(p));
        continue;
      }
      in_tag = true;
      p++;
      continue;
    }
    if (*p == '>') {
      in_tag = false;
      if (!last_space && out + 1 < cap) {
        g_ppl_scrape_clean[out++] = ' ';
        last_space = true;
      }
      p++;
      continue;
    }
    if (!in_tag) {
      if (*p == '&') {
        if (strncmp(p, "&nbsp;", 6) == 0) { if (!last_space) { g_ppl_scrape_clean[out++] = ' '; last_space = true; } p += 6; continue; }
        if (strncmp(p, "&amp;", 5) == 0) { g_ppl_scrape_clean[out++] = '&'; last_space = false; p += 5; continue; }
        if (strncmp(p, "&quot;", 6) == 0) { g_ppl_scrape_clean[out++] = '"'; last_space = false; p += 6; continue; }
        if (strncmp(p, "&#39;", 5) == 0) { g_ppl_scrape_clean[out++] = '\''; last_space = false; p += 5; continue; }
      }
      unsigned char c = (unsigned char)*p;
      if (c <= 32) {
        if (!last_space) {
          g_ppl_scrape_clean[out++] = ' ';
          last_space = true;
        }
      } else {
        g_ppl_scrape_clean[out++] = (char)c;
        last_space = false;
      }
    }
    p++;
  }
  while (out > 0 && g_ppl_scrape_clean[out - 1] == ' ') out--;
  g_ppl_scrape_clean[out] = '\0';
  pthread_mutex_unlock(&g_ppl_net_mtx);
  return g_ppl_scrape_clean;
}

/* ============================================================================
 * CRAWLER AUTÔNOMO NATIVO C11 (net.crawl_page):
 * Extrai título, parágrafos limpos do artigo e sublinks resolvidos/filtrados!
 * ============================================================================ */

static bool ppl_crawl_is_safe_host(const char* host) {
  if (!host || !host[0]) return false;
  if (!strchr(host, '.')) return false;
  char lo[256];
  size_t i = 0;
  for (; host[i] && i + 1 < sizeof(lo); i++) lo[i] = (char)tolower((unsigned char)host[i]);
  lo[i] = '\0';
  if (strcmp(lo, "localhost") == 0) return false;
  if (strncmp(lo, "127.", 4) == 0 || strncmp(lo, "10.", 3) == 0 || strncmp(lo, "192.168.", 8) == 0 ||
      strncmp(lo, "169.254.", 8) == 0 || strncmp(lo, "0.", 2) == 0 || strncmp(lo, "fe80:", 5) == 0 ||
      strncmp(lo, "fc", 2) == 0 || strncmp(lo, "fd", 2) == 0) return false;
  if (strncmp(lo, "172.", 4) == 0) {
    int second = atoi(lo + 4);
    if (second >= 16 && second <= 31) return false;
  }
  if (strstr(lo, ".local") || strstr(lo, ".internal") || strstr(lo, "papaleguas.app")) return false;
  return true;
}

static bool ppl_crawl_is_junk_url(const char* u) {
  if (!u || strncmp(u, "http", 4) != 0) return true;
  char lo[600];
  size_t n = 0;
  for (; u[n] && n + 1 < sizeof(lo); n++) lo[n] = (char)tolower((unsigned char)u[n]);
  lo[n] = '\0';

  const char* qmark = strchr(lo, '?');
  size_t plen = qmark ? (size_t)(qmark - lo) : n;
  /* Ignora arquivos estáticos/mídia/binários */
  static const char* const BAD_EXTS[] = {
    ".jpg", ".jpeg", ".png", ".gif", ".webp", ".svg", ".ico", ".css", ".js",
    ".json", ".xml", ".pdf", ".zip", ".rar", ".mp4", ".mp3", ".m3u8", ".woff", ".woff2", ".ttf", ".apk", ".exe", NULL
  };
  for (int i = 0; BAD_EXTS[i]; i++) {
    size_t el = strlen(BAD_EXTS[i]);
    if (plen >= el && strncmp(lo + plen - el, BAD_EXTS[i], el) == 0) return true;
  }
  /* Ignora páginas de login, cadastro, redes de compartilhamento, cookies, admin e especiais da wiki */
  static const char* const BAD_PATTERNS[] = {
    "/login", "/signin", "/sign-in", "/signup", "/sign-up", "/cadastro", "/entrar",
    "/assine", "/assinatura", "/checkout", "/carrinho", "/cart", "/privacy", "/privacidade",
    "/termos", "/terms", "/cookies", "/politica-de-", "/contato", "/contact", "/anuncie",
    "/fale-conosco", "/sobre-nos", "/quem-somos", "/cdn-cgi/", "/wp-login", "/wp-admin",
    "/feed", "/rss", "/tag/", "/autor/", "/author/", "/search", "/busca",
    "facebook.com/", "twitter.com/", "x.com/", "instagram.com/", "tiktok.com/",
    "whatsapp.com/", "wa.me/", "t.me/", "linkedin.com/", "pinterest.com/",
    "accounts.google.", "play.google.", "apps.apple.", "mailto:", "javascript:", "tel:",
    "donate.wikimedia.", "/w/index.php", "commons.wikimedia.", "foundation.wikimedia.",
    "/wiki/especial:", "/wiki/ficheiro:", "/wiki/ajuda:", "/wiki/categoria:",
    "/wiki/discuss", "/wiki/wikip", "/wiki/portal:", "/wiki/predefini",
    "action=edit", "action=history", "oldid=", "printable=", "especial-publicitario", NULL
  };
  for (int i = 0; BAD_PATTERNS[i]; i++) {
    if (strstr(lo, BAD_PATTERNS[i])) return true;
  }
  /* Na Wikipédia, prioriza apenas artigos em português (descarta interwikis de outros idiomas) */
  if (strstr(lo, ".wikipedia.org/") && !strstr(lo, "pt.wikipedia.org/")) return true;
  return false;
}

static size_t ppl_crawl_clean_text_range(const char* src, size_t src_len, char* dst, size_t cap) {
  size_t out = 0;
  bool in_tag = false;
  bool last_sp = true;
  for (size_t i = 0; i < src_len && out + 4 < cap; i++) {
    char ch = src[i];
    if (ch == '<') { in_tag = true; continue; }
    if (ch == '>') {
      in_tag = false;
      if (!last_sp && out + 1 < cap) { dst[out++] = ' '; last_sp = true; }
      continue;
    }
    if (in_tag) continue;
    if (ch == '&') {
      const char* rem = src + i;
      size_t rlen = src_len - i;
      if (rlen >= 6 && strncmp(rem, "&nbsp;", 6) == 0) { if (!last_sp) { dst[out++] = ' '; last_sp = true; } i += 5; continue; }
      if (rlen >= 5 && strncmp(rem, "&amp;", 5) == 0) { dst[out++] = '&'; last_sp = false; i += 4; continue; }
      if (rlen >= 6 && strncmp(rem, "&quot;", 6) == 0) { dst[out++] = '"'; last_sp = false; i += 5; continue; }
      if (rlen >= 5 && strncmp(rem, "&#39;", 5) == 0) { dst[out++] = '\''; last_sp = false; i += 4; continue; }
      if (rlen >= 6 && strncmp(rem, "&apos;", 6) == 0) { dst[out++] = '\''; last_sp = false; i += 5; continue; }
      if (rlen >= 4 && strncmp(rem, "&lt;", 4) == 0) { dst[out++] = '<'; last_sp = false; i += 3; continue; }
      if (rlen >= 4 && strncmp(rem, "&gt;", 4) == 0) { dst[out++] = '>'; last_sp = false; i += 3; continue; }
      if (rlen >= 7 && strncmp(rem, "&mdash;", 7) == 0) { dst[out++] = '-'; last_sp = false; i += 6; continue; }
      if (rlen >= 7 && strncmp(rem, "&ndash;", 7) == 0) { dst[out++] = '-'; last_sp = false; i += 6; continue; }
      if (rlen >= 8 && strncmp(rem, "&hellip;", 8) == 0 && out + 3 < cap) { dst[out++] = '.'; dst[out++] = '.'; dst[out++] = '.'; last_sp = false; i += 7; continue; }
      if (rlen >= 5 && rem[1] == '#') {
        size_t j = 2;
        int code = 0;
        if (rem[2] == 'x' || rem[2] == 'X') {
          j = 3;
          while (j < rlen && j < 10 && rem[j] != ';') {
            char h = rem[j++];
            if (h >= '0' && h <= '9') code = code * 16 + (h - '0');
            else if (h >= 'a' && h <= 'f') code = code * 16 + (h - 'a' + 10);
            else if (h >= 'A' && h <= 'F') code = code * 16 + (h - 'A' + 10);
          }
        } else {
          while (j < rlen && j < 10 && rem[j] != ';') {
            if (rem[j] >= '0' && rem[j] <= '9') code = code * 10 + (rem[j] - '0');
            j++;
          }
        }
        if (j < rlen && rem[j] == ';' && code > 0) {
          if (code < 0x80) {
            if (code <= 32) { if (!last_sp) { dst[out++] = ' '; last_sp = true; } }
            else { dst[out++] = (char)code; last_sp = false; }
          } else if (code < 0x800 && out + 2 < cap) {
            dst[out++] = (char)(0xC0 | (code >> 6));
            dst[out++] = (char)(0x80 | (code & 0x3F));
            last_sp = false;
          } else if (code < 0x10000 && out + 3 < cap) {
            dst[out++] = (char)(0xE0 | (code >> 12));
            dst[out++] = (char)(0x80 | ((code >> 6) & 0x3F));
            dst[out++] = (char)(0x80 | (code & 0x3F));
            last_sp = false;
          }
          i += j;
          continue;
        }
      }
    }
    unsigned char uc = (unsigned char)ch;
    if (uc <= 32) {
      if (!last_sp) { dst[out++] = ' '; last_sp = true; }
    } else {
      dst[out++] = (char)uc;
      last_sp = false;
    }
  }
  while (out > 0 && dst[out - 1] == ' ') out--;
  dst[out] = '\0';
  return out;
}

static bool ppl_crawl_resolve_href(bool base_https, const char* base_host, const char* base_path,
                                   const char* raw_href, size_t raw_len, char* out, size_t cap) {
  out[0] = '\0';
  while (raw_len > 0 && (unsigned char)*raw_href <= 32) { raw_href++; raw_len--; }
  while (raw_len > 0 && (unsigned char)raw_href[raw_len - 1] <= 32) raw_len--;
  if (raw_len == 0 || raw_len >= 520) return false;
  if (raw_href[0] == '#') return false;

  /* Copia decodificando &amp; e cortando #fragment */
  char href[540];
  size_t hl = 0;
  for (size_t i = 0; i < raw_len && hl + 1 < sizeof(href); i++) {
    if (raw_href[i] == '#') break;
    if (raw_href[i] == '&' && i + 4 < raw_len && strncmp(raw_href + i, "&amp;", 5) == 0) {
      href[hl++] = '&';
      i += 4;
      continue;
    }
    if ((unsigned char)raw_href[i] <= 32) continue;
    href[hl++] = raw_href[i];
  }
  href[hl] = '\0';
  if (hl < 2) return false;
  if (ppl_scrape_tag_starts_ci(href, "javascript:") || ppl_scrape_tag_starts_ci(href, "mailto:") ||
      ppl_scrape_tag_starts_ci(href, "tel:") || ppl_scrape_tag_starts_ci(href, "data:")) return false;

  const char* scheme = base_https ? "https" : "http";
  if (ppl_scrape_tag_starts_ci(href, "https://") || ppl_scrape_tag_starts_ci(href, "http://")) {
    snprintf(out, cap, "%s", href);
  } else if (strncmp(href, "//", 2) == 0) {
    snprintf(out, cap, "https:%s", href);
  } else if (href[0] == '/') {
    snprintf(out, cap, "%s://%s%s", scheme, base_host, href);
  } else {
    /* Caminho relativo ao diretório atual */
    char dir[256];
    snprintf(dir, sizeof(dir), "%s", base_path && base_path[0] ? base_path : "/");
    char* qm = strchr(dir, '?');
    if (qm) *qm = '\0';
    char* slash = strrchr(dir, '/');
    if (slash) slash[1] = '\0';
    else snprintf(dir, sizeof(dir), "/");
    snprintf(out, cap, "%s://%s%s%s", scheme, base_host, dir, href);
  }

  /* Remove parâmetros de rastreamento utm_/fbclid/gclid se ficarem isolados */
  char* qpos = strchr(out, '?');
  if (qpos && (strstr(qpos, "utm_") || strstr(qpos, "fbclid=") || strstr(qpos, "gclid="))) {
    *qpos = '\0';
  }

  /* Valida host de destino (proteção SSRF) e filtra URLs de lixo */
  bool dst_https = false;
  char dst_host[256], dst_port[16], dst_path[512];
  if (!ppl_scrape_parse_url(out, &dst_https, dst_host, sizeof(dst_host), dst_port, sizeof(dst_port), dst_path, sizeof(dst_path))) {
    return false;
  }
  if (!ppl_crawl_is_safe_host(dst_host)) return false;
  if (ppl_crawl_is_junk_url(out)) return false;
  /* Evita apontar só para raiz "/" sem conteúdo editorial */
  if (strcmp(dst_path, "/") == 0) return false;
  return true;
}

typedef struct {
  char url[460];
  char anchor[160];
} PplSubLink;

/* Builtin PPL: net.crawl_page(url, max_links) -> JSON { ok, url, title, text, links_found, links: [...] } */
static const char* ppl_net_crawl_page(const char* url, uint64_t max_links) {
  pthread_mutex_lock(&g_ppl_net_mtx);
  struct timespec t0, t1;
  clock_gettime(CLOCK_MONOTONIC, &t0);

  bool base_https = true;
  char base_host[256], base_port[16], base_path[512];
  if (!url || !ppl_scrape_parse_url(url, &base_https, base_host, sizeof(base_host), base_port, sizeof(base_port), base_path, sizeof(base_path)) ||
      !ppl_crawl_is_safe_host(base_host)) {
    snprintf(g_ppl_search_json, sizeof(g_ppl_search_json), "{\"ok\":false,\"error\":\"invalid_or_blocked_url\",\"links\":[]}");
    pthread_mutex_unlock(&g_ppl_net_mtx);
    return g_ppl_search_json;
  }

  int lim = (int)(max_links == 0 ? 18 : (max_links > 28 ? 28 : max_links));
  const char* html = ppl_net_https_get_locked(url, 3);
  if (!html || !html[0]) {
    snprintf(g_ppl_search_json, sizeof(g_ppl_search_json), "{\"ok\":false,\"error\":\"empty_response\",\"links\":[]}");
    pthread_mutex_unlock(&g_ppl_net_mtx);
    return g_ppl_search_json;
  }

  /* 1. Extrai <title> */
  char page_title[260];
  page_title[0] = '\0';
  const char* tp = ppl_scrape_strstr_ci(html, "<title");
  if (tp) {
    const char* gt = strchr(tp, '>');
    if (gt) {
      gt++;
      const char* endt = ppl_scrape_strstr_ci(gt, "</title");
      if (endt && endt > gt) {
        ppl_crawl_clean_text_range(gt, (size_t)(endt - gt), page_title, sizeof(page_title));
      }
    }
  }

  /* 2. Extrai parágrafos limpos (<p>...</p>) ignorando <script>, <style>, <svg>, <nav>, <footer>, <header>, <aside> */
  char clean_text[2600];
  size_t c_out = 0;
  clean_text[0] = '\0';
  PplSubLink links[28];
  int link_cnt = 0;

  const char* p = html;
  while (*p) {
    if (*p == '<') {
      if (strncmp(p, "<!--", 4) == 0) {
        const char* e = strstr(p + 4, "-->");
        p = e ? (e + 3) : (p + strlen(p));
        continue;
      }
      if (ppl_scrape_tag_starts_ci(p, "<script")) {
        const char* e = ppl_scrape_strstr_ci(p + 7, "</script");
        p = e ? (e + 9) : (p + strlen(p));
        continue;
      }
      if (ppl_scrape_tag_starts_ci(p, "<style")) {
        const char* e = ppl_scrape_strstr_ci(p + 6, "</style");
        p = e ? (e + 8) : (p + strlen(p));
        continue;
      }
      if (ppl_scrape_tag_starts_ci(p, "<svg")) {
        const char* e = ppl_scrape_strstr_ci(p + 4, "</svg");
        p = e ? (e + 6) : (p + strlen(p));
        continue;
      }
      if (ppl_scrape_tag_starts_ci(p, "<noscript")) {
        const char* e = ppl_scrape_strstr_ci(p + 9, "</noscript");
        p = e ? (e + 11) : (p + strlen(p));
        continue;
      }
      if (ppl_scrape_tag_starts_ci(p, "<nav") && (p[4] == '>' || isspace((unsigned char)p[4]))) {
        const char* e = ppl_scrape_strstr_ci(p + 4, "</nav");
        p = e ? (e + 6) : (p + strlen(p));
        continue;
      }
      if (ppl_scrape_tag_starts_ci(p, "<header") && (p[7] == '>' || isspace((unsigned char)p[7]))) {
        const char* e = ppl_scrape_strstr_ci(p + 7, "</header");
        p = e ? (e + 9) : (p + strlen(p));
        continue;
      }
      if (ppl_scrape_tag_starts_ci(p, "<footer") && (p[7] == '>' || isspace((unsigned char)p[7]))) {
        const char* e = ppl_scrape_strstr_ci(p + 7, "</footer");
        p = e ? (e + 9) : (p + strlen(p));
        continue;
      }
      /* Extrai conteúdo de <p>...</p> (e também sublinks dentro do parágrafo!) */
      if (ppl_scrape_tag_starts_ci(p, "<p") && (p[2] == '>' || isspace((unsigned char)p[2]))) {
        const char* gt = strchr(p, '>');
        if (gt) {
          const char* endp = ppl_scrape_strstr_ci(gt + 1, "</p");
          if (endp && endp > gt + 1 && c_out + 80 < sizeof(clean_text)) {
            char pbuf[720];
            size_t plen = ppl_crawl_clean_text_range(gt + 1, (size_t)(endp - (gt + 1)), pbuf, sizeof(pbuf));
            if (plen >= 42 && !ppl_scrape_strstr_ci(pbuf, "cookie") && !ppl_scrape_strstr_ci(pbuf, "aceitar todos") &&
                !ppl_scrape_strstr_ci(pbuf, "política de privacidade")) {
              if (c_out > 0 && c_out + 2 < sizeof(clean_text)) {
                clean_text[c_out++] = ' ';
              }
              size_t copy_n = plen;
              if (c_out + copy_n + 2 >= sizeof(clean_text)) copy_n = sizeof(clean_text) - c_out - 2;
              memcpy(clean_text + c_out, pbuf, copy_n);
              c_out += copy_n;
              clean_text[c_out] = '\0';
            }
          }
        }
      }
      /* Extrai sublinks <a ... href="...">anchor</a> */
      if (link_cnt < lim && ppl_scrape_tag_starts_ci(p, "<a") && isspace((unsigned char)p[2])) {
        const char* gt = strchr(p, '>');
        if (gt && (size_t)(gt - p) < 1024) {
          /* Procura atributo href= dentro da tag <a ...> */
          const char* hp = p + 2;
          const char* href_val = NULL;
          size_t href_len = 0;
          while (hp < gt) {
            if ((hp[0] == 'h' || hp[0] == 'H') && ppl_scrape_tag_starts_ci(hp, "href") &&
                (hp == p + 2 || isspace((unsigned char)hp[-1]))) {
              const char* eq = hp + 4;
              while (eq < gt && isspace((unsigned char)*eq)) eq++;
              if (eq < gt && *eq == '=') {
                eq++;
                while (eq < gt && isspace((unsigned char)*eq)) eq++;
                if (eq < gt && (*eq == '"' || *eq == '\'')) {
                  char q = *eq++;
                  const char* endq = eq;
                  while (endq < gt && *endq != q) endq++;
                  href_val = eq;
                  href_len = (size_t)(endq - eq);
                  break;
                } else if (eq < gt) {
                  const char* endq = eq;
                  while (endq < gt && !isspace((unsigned char)*endq) && *endq != '>') endq++;
                  href_val = eq;
                  href_len = (size_t)(endq - eq);
                  break;
                }
              }
            }
            hp++;
          }
          if (href_val && href_len > 1) {
            char resolved[460];
            if (ppl_crawl_resolve_href(base_https, base_host, base_path, href_val, href_len, resolved, sizeof(resolved)) &&
                strcmp(resolved, url) != 0) {
              char anchor[160];
              anchor[0] = '\0';
              const char* enda = ppl_scrape_strstr_ci(gt + 1, "</a");
              if (enda && enda > gt + 1 && (size_t)(enda - (gt + 1)) < 1200) {
                ppl_crawl_clean_text_range(gt + 1, (size_t)(enda - (gt + 1)), anchor, sizeof(anchor));
              }
              size_t alen = strlen(anchor);
              if (alen >= 8 || strlen(resolved) >= 32) {
                bool dup = false;
                for (int k = 0; k < link_cnt; k++) {
                  if (strcmp(links[k].url, resolved) == 0) { dup = true; break; }
                }
                if (!dup) {
                  snprintf(links[link_cnt].url, sizeof(links[link_cnt].url), "%s", resolved);
                  snprintf(links[link_cnt].anchor, sizeof(links[link_cnt].anchor), "%s", anchor);
                  link_cnt++;
                }
              }
            }
          }
        }
      }
    }
    p++;
  }

  /* Fallback caso a página não use <p> tradicionais */
  if (c_out < 140) {
    ppl_crawl_clean_text_range(html, strlen(html) > 16000 ? 16000 : strlen(html), clean_text, sizeof(clean_text));
  }

  clock_gettime(CLOCK_MONOTONIC, &t1);
  double ms = (double)(t1.tv_sec - t0.tv_sec) * 1000.0 + (double)(t1.tv_nsec - t0.tv_nsec) * 1e-6;

  size_t off = (size_t)snprintf(g_ppl_search_json, sizeof(g_ppl_search_json),
    "{\"ok\":true,\"engine\":\"Papaleguas-Crawler-PPL-C11\",\"elapsed_ms\":%.1f,\"url\":\"", ms);
  off = ppl_json_escape_append(g_ppl_search_json, off, sizeof(g_ppl_search_json), url);
  off += (size_t)snprintf(g_ppl_search_json + off, sizeof(g_ppl_search_json) - off, "\",\"title\":\"");
  off = ppl_json_escape_append(g_ppl_search_json, off, sizeof(g_ppl_search_json), page_title);
  off += (size_t)snprintf(g_ppl_search_json + off, sizeof(g_ppl_search_json) - off, "\",\"text\":\"");
  off = ppl_json_escape_append(g_ppl_search_json, off, sizeof(g_ppl_search_json), clean_text);
  off += (size_t)snprintf(g_ppl_search_json + off, sizeof(g_ppl_search_json) - off, "\",\"links_found\":%d,\"links\":[", link_cnt);
  for (int i = 0; i < link_cnt; i++) {
    if (off + 640 >= sizeof(g_ppl_search_json)) break;
    off += (size_t)snprintf(g_ppl_search_json + off, sizeof(g_ppl_search_json) - off, "%s{\"url\":\"", i > 0 ? "," : "");
    off = ppl_json_escape_append(g_ppl_search_json, off, sizeof(g_ppl_search_json), links[i].url);
    off += (size_t)snprintf(g_ppl_search_json + off, sizeof(g_ppl_search_json) - off, "\",\"anchor\":\"");
    off = ppl_json_escape_append(g_ppl_search_json, off, sizeof(g_ppl_search_json), links[i].anchor);
    off += (size_t)snprintf(g_ppl_search_json + off, sizeof(g_ppl_search_json) - off, "\"}");
  }
  snprintf(g_ppl_search_json + off, sizeof(g_ppl_search_json) - off, "]}");

  pthread_mutex_unlock(&g_ppl_net_mtx);
  return g_ppl_search_json;
}

#endif /* PPL_SCRAPER_ENGINE_H */
