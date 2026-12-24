#include "shim.h"

#include <dlfcn.h>
#include <pthread.h>
#include <sched.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#ifdef __ANDROID__
// liblog is asked for by name when a line is first written: the package's links are per system, and Blood counts Android
// as Linux, where there is no such library.
static void write_line(int32_t level, const char *line) {
  static _Atomic(void *) held;
  int (*write)(int, const char *, const char *) = (int (*)(int, const char *, const char *))atomic_load(&held);
  if (write == NULL) {
    void *library = dlopen("liblog.so", RTLD_NOW);
    write = library == NULL ? NULL : (int (*)(int, const char *, const char *))dlsym(library, "__android_log_write");
    atomic_store(&held, (void *)write);
  }
  if (write != NULL) write(level, "IntenticCore", line);
}
#else
static void write_line(int32_t level, const char *line) { fprintf(stderr, "IntenticCore %d: %s\n", level, line); }
#endif

void itm_log(int32_t level, const uint8_t *text, size_t text_len) {
  char line[1024];
  size_t len = text_len < sizeof line - 1 ? text_len : sizeof line - 1;
  if (len > 0) memcpy(line, text, len);
  line[len] = 0;
  write_line(level, line);
}

// Once loaded, the library stays: Blood frees a thread's memory from a hook that runs as the thread exits, and the event
// thread never ends, so code unmapped under either would take the process with it. A JVM unloads a library with its
// class loader; Android never does.
__attribute__((constructor)) static void stay(void) {
  Dl_info self;
  if (dladdr((void *)&itm_core, &self) != 0 && self.dli_fname != NULL) dlopen(self.dli_fname, RTLD_NOW | RTLD_NODELETE);
}

// Blood's own, in a library. Weak, for a test's program, which has none.
extern int32_t blood_cdylib_last_trap(void) __attribute__((weak));
extern const char *blood_last_trap_msg(void) __attribute__((weak));

void itm_ended(const char *call) {
  if (blood_cdylib_last_trap == NULL || blood_cdylib_last_trap() == 0) return;
  char line[1100];
  int len = snprintf(line, sizeof line, "%s trapped: %s", call, blood_last_trap_msg());
  if (len > 0) itm_log(6, (const uint8_t *)line, (size_t)len < sizeof line ? (size_t)len : sizeof line - 1);
}

// src/app.blood. Weak, for a test's program that holds only what the test reaches.
extern void mobile_task(uint64_t task) __attribute__((weak));

// The core's threads. One that has nothing to do waits a while for the next task, which it then takes up sooner than a new
// thread would. More are started while tasks come, up to a number the app comes nowhere near; past it tasks wait for one.
enum { MOST_THREADS = 64, MOST_WAITING = 256, SECONDS_IDLE = 20 };

static pthread_mutex_t crew = PTHREAD_MUTEX_INITIALIZER;
static pthread_once_t crew_made = PTHREAD_ONCE_INIT;
static pthread_cond_t more;
static uint64_t waiting[MOST_WAITING];
static uint32_t first, waits, idle, threads;

#ifdef __linux__
enum { CREW_CLOCK = CLOCK_MONOTONIC };
#else
enum { CREW_CLOCK = CLOCK_REALTIME };
#endif

static void make_crew(void) {
  pthread_condattr_t how;
  pthread_condattr_init(&how);
#ifdef __linux__
  pthread_condattr_setclock(&how, CREW_CLOCK);
#endif
  pthread_cond_init(&more, &how);
  pthread_condattr_destroy(&how);
}

static void put(uint64_t task) {
  waiting[(first + waits) % MOST_WAITING] = task;
  waits++;
  pthread_cond_signal(&more);
}

// The next task; 0 once this thread has waited long enough for one. The lock is held.
static uint64_t next_task(void) {
  struct timespec until;
  clock_gettime(CREW_CLOCK, &until);
  until.tv_sec += SECONDS_IDLE;
  idle++;
  int late = 0;
  while (waits == 0 && !late) late = pthread_cond_timedwait(&more, &crew, &until) != 0;
  idle--;
  if (waits == 0) return 0;
  uint64_t task = waiting[first];
  first = (first + 1) % MOST_WAITING;
  waits--;
  return task;
}

static void *run(void *given) {
  uint64_t task = (uint64_t)(uintptr_t)given;
  while (task != 0) {
    if (mobile_task != NULL) mobile_task(task);
    itm_ended("a task");
    pthread_mutex_lock(&crew);
    task = next_task();
    if (task == 0) threads--;
    pthread_mutex_unlock(&crew);
  }
  return NULL;
}

int32_t itm_spawn(uint64_t task) {
  pthread_once(&crew_made, make_crew);
  pthread_mutex_lock(&crew);
  int hired = idle <= waits && threads < MOST_THREADS;
  if (hired) {
    threads++;
  } else if (waits < MOST_WAITING) {
    put(task);
    task = 0;
  }
  pthread_mutex_unlock(&crew);
  if (!hired) return task == 0;
  pthread_t thread;
  if (pthread_create(&thread, NULL, run, (void *)(uintptr_t)task) == 0) {
#ifdef __linux__
    pthread_setname_np(thread, "core");
#endif
    pthread_detach(thread);
    return 1;
  }
  // The system has no thread to give: one of those there are takes it.
  pthread_mutex_lock(&crew);
  threads--;
  int taken = threads > 0 && waits < MOST_WAITING;
  if (taken) put(task);
  pthread_mutex_unlock(&crew);
  return taken;
}

static _Atomic uint64_t core;

uint64_t itm_core_claim(uint64_t made) {
  uint64_t none = 0;
  return atomic_compare_exchange_strong(&core, &none, made) ? made : none;
}

uint64_t itm_core(void) { return atomic_load(&core); }

static pthread_mutex_t starting = PTHREAD_MUTEX_INITIALIZER;

int32_t itm_start_begin(void) {
  struct timespec until;
  clock_gettime(CLOCK_REALTIME, &until);
  until.tv_sec += 10;
  return pthread_mutex_timedlock(&starting, &until) == 0;
}

void itm_start_end(void) { pthread_mutex_unlock(&starting); }

static _Atomic uint32_t calls;

int32_t itm_call_next(void) { return (int32_t)(atomic_fetch_add_explicit(&calls, 1, memory_order_relaxed) + 1); }

void itm_pause(uint32_t turn) {
  if (turn < 64) {
    sched_yield();
    return;
  }
  const struct timespec moment = {0, 100000};
  nanosleep(&moment, NULL);
}
