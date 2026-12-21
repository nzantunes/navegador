/*
 * Papaléguas AI — Camada de compatibilidade Win32 (zero dependências externas / zero DLL)
 * Permite compilar niara/ppl/ppl-ai-engine.h nativamente para Windows x86-64 via MinGW/Zig cc.
 */
#ifndef PPL_WIN32_COMPAT_H
#define PPL_WIN32_COMPAT_H

#ifdef _WIN32

#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0601
#endif
#include <windows.h>
#include <io.h>
#include <fcntl.h>
#include <sys/types.h>
#include <sys/stat.h>
#include <stdint.h>
#include <stdlib.h>
#include <time.h>

#ifndef O_BINARY
#define O_BINARY _O_BINARY
#endif

/* --- Mutex & Condvar nativos Win32 (SRWLOCK + CONDITION_VARIABLE) --- */
typedef SRWLOCK pthread_mutex_t;
typedef CONDITION_VARIABLE pthread_cond_t;
typedef HANDLE pthread_t;

#define PTHREAD_MUTEX_INITIALIZER SRWLOCK_INIT

static inline int pthread_mutex_init(pthread_mutex_t* m, const void* attr) {
  (void)attr;
  InitializeSRWLock(m);
  return 0;
}
static inline int pthread_mutex_lock(pthread_mutex_t* m) {
  AcquireSRWLockExclusive(m);
  return 0;
}
static inline int pthread_mutex_unlock(pthread_mutex_t* m) {
  ReleaseSRWLockExclusive(m);
  return 0;
}
static inline int pthread_cond_init(pthread_cond_t* cv, const void* attr) {
  (void)attr;
  InitializeConditionVariable(cv);
  return 0;
}
static inline int pthread_cond_wait(pthread_cond_t* cv, pthread_mutex_t* m) {
  SleepConditionVariableSRW(cv, m, INFINITE, 0);
  return 0;
}
static inline int pthread_cond_signal(pthread_cond_t* cv) {
  WakeConditionVariable(cv);
  return 0;
}
static inline int pthread_cond_broadcast(pthread_cond_t* cv) {
  WakeAllConditionVariable(cv);
  return 0;
}

typedef struct {
  void* (*fn)(void*);
  void* arg;
} PplWinThreadStart;

static DWORD WINAPI ppl_win_thread_trampoline(LPVOID param) {
  PplWinThreadStart* st = (PplWinThreadStart*)param;
  void* (*fn)(void*) = st->fn;
  void* arg = st->arg;
  free(st);
  if (fn) fn(arg);
  return 0;
}

static inline int pthread_create(pthread_t* th, const void* attr, void* (*start_routine)(void*), void* arg) {
  (void)attr;
  PplWinThreadStart* st = (PplWinThreadStart*)malloc(sizeof(PplWinThreadStart));
  if (!st) return -1;
  st->fn = start_routine;
  st->arg = arg;
  HANDLE h = CreateThread(NULL, 0, ppl_win_thread_trampoline, st, 0, NULL);
  if (!h) {
    free(st);
    return -1;
  }
  if (th) *th = h;
  else CloseHandle(h);
  return 0;
}

static inline int pthread_detach(pthread_t th) {
  if (th) CloseHandle(th);
  return 0;
}

/* --- mmap / munmap via CreateFileMappingA + MapViewOfFile --- */
#ifndef PROT_READ
#define PROT_READ 1
#endif
#ifndef MAP_PRIVATE
#define MAP_PRIVATE 2
#endif
#ifndef MAP_FAILED
#define MAP_FAILED ((void*)-1)
#endif

static inline void* mmap(void* addr, size_t length, int prot, int flags, int fd, int64_t offset) {
  (void)addr; (void)prot; (void)flags; (void)offset;
  HANDLE fh = (HANDLE)_get_osfhandle(fd);
  if (fh == INVALID_HANDLE_VALUE) return MAP_FAILED;
  HANDLE mh = CreateFileMappingA(fh, NULL, PAGE_READONLY, 0, 0, NULL);
  if (!mh) return MAP_FAILED;
  void* ptr = MapViewOfFile(mh, FILE_MAP_READ, 0, 0, length);
  CloseHandle(mh); /* O kernel mantém o mapeamento válido até UnmapViewOfFile */
  return ptr ? ptr : MAP_FAILED;
}

static inline int munmap(void* addr, size_t length) {
  (void)length;
  if (!addr || addr == MAP_FAILED) return 0;
  return UnmapViewOfFile(addr) ? 0 : -1;
}

/* --- sysconf / sched_yield / clock_gettime / nanosleep --- */
#ifndef _SC_NPROCESSORS_ONLN
#define _SC_NPROCESSORS_ONLN 1
#endif

static inline long sysconf(int name) {
  if (name == _SC_NPROCESSORS_ONLN) {
    SYSTEM_INFO si;
    GetSystemInfo(&si);
    return (long)(si.dwNumberOfProcessors > 0 ? si.dwNumberOfProcessors : 1);
  }
  return 1;
}

static inline int sched_yield(void) {
  SwitchToThread();
  return 0;
}

#ifndef CLOCK_MONOTONIC
#define CLOCK_MONOTONIC 1
#endif

static inline int ppl_win_clock_gettime(int clk_id, struct timespec* ts) {
  (void)clk_id;
  if (!ts) return -1;
  static LARGE_INTEGER freq = {0};
  if (freq.QuadPart == 0) QueryPerformanceFrequency(&freq);
  LARGE_INTEGER cnt;
  QueryPerformanceCounter(&cnt);
  if (freq.QuadPart > 0) {
    ts->tv_sec = (time_t)(cnt.QuadPart / freq.QuadPart);
    ts->tv_nsec = (long)(((cnt.QuadPart % freq.QuadPart) * 1000000000LL) / freq.QuadPart);
  } else {
    ts->tv_sec = 0;
    ts->tv_nsec = 0;
  }
  return 0;
}
#define clock_gettime ppl_win_clock_gettime

static inline int ppl_win_nanosleep(const struct timespec* req, struct timespec* rem) {
  (void)rem;
  if (!req) return 0;
  DWORD ms = (DWORD)(req->tv_sec * 1000 + (req->tv_nsec + 999999L) / 1000000L);
  if (ms == 0 && req->tv_nsec > 0) ms = 1;
  Sleep(ms);
  return 0;
}
#define nanosleep ppl_win_nanosleep

#endif /* _WIN32 */
#endif /* PPL_WIN32_COMPAT_H */
