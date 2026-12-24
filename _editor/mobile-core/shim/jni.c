// The JVM as the core uses it. Functions are called through the table every JNIEnv points at, by the numbers the JNI
// specification fixes, so no jni.h is needed: the NDK's and a JDK's differ only in wording.
#include "shim.h"

#include <pthread.h>
#include <stdlib.h>
#include <string.h>

typedef void *jobj;
typedef struct Env { void *const *fn; } Env;
typedef struct Vm { void *const *fn; } Vm;

// JNIEnv's table.
enum {
  FIND_CLASS = 6, THROW = 13, EXCEPTION_DESCRIBE = 16, EXCEPTION_CLEAR = 17, NEW_GLOBAL_REF = 21, DELETE_GLOBAL_REF = 22,
  DELETE_LOCAL_REF = 23, NEW_OBJECT_A = 30, GET_OBJECT_CLASS = 31, GET_METHOD_ID = 33, CALL_VOID_METHOD_A = 63,
  NEW_STRING = 163, GET_STRING_LENGTH = 164, SET_OBJECT_ARRAY_ELEMENT = 174, NEW_INT_ARRAY = 179,
  SET_INT_ARRAY_REGION = 211, REGISTER_NATIVES = 215, GET_JAVA_VM = 219, GET_STRING_REGION = 220, EXCEPTION_CHECK = 228,
};
// JavaVM's.
enum { DETACH_CURRENT_THREAD = 5, GET_ENV = 6, ATTACH_CURRENT_THREAD_AS_DAEMON = 7 };
enum { JNI_VERSION = 0x00010006 };

typedef struct { int32_t version; char *name; jobj group; } AttachArgs;
typedef union { uint8_t z; int32_t i; int64_t j; double d; jobj l; } Value;

#define CALL(env, slot, type) ((type)(env)->fn[slot])

static int32_t raised(Env *env) { return CALL(env, EXCEPTION_CHECK, uint8_t (*)(Env *))(env); }
static void clear(Env *env) { CALL(env, EXCEPTION_CLEAR, void (*)(Env *))(env); }
static void drop(Env *env, jobj ref) {
  if (ref != NULL) CALL(env, DELETE_LOCAL_REF, void (*)(Env *, jobj))(env, ref);
}

// UTF-16 to UTF-8, writing only what fits; answers the whole length.
static size_t narrow(const uint16_t *in, size_t in_len, uint8_t *out, size_t out_len) {
  size_t at = 0;
  for (size_t i = 0; i < in_len; i++) {
    uint32_t c = in[i];
    if (c < 0x80 && at < out_len) {
      out[at++] = (uint8_t)c;
      continue;
    }
    if (c >= 0xD800 && c < 0xE000) {
      if (c < 0xDC00 && i + 1 < in_len && in[i + 1] >= 0xDC00 && in[i + 1] < 0xE000) {
        c = 0x10000 + ((c - 0xD800) << 10) + (in[++i] - 0xDC00u);
      } else {
        c = 0xFFFD;
      }
    }
    uint8_t bytes[4];
    size_t n;
    if (c < 0x80) {
      bytes[0] = (uint8_t)c, n = 1;
    } else if (c < 0x800) {
      bytes[0] = (uint8_t)(0xC0 | c >> 6), bytes[1] = (uint8_t)(0x80 | (c & 0x3F)), n = 2;
    } else if (c < 0x10000) {
      bytes[0] = (uint8_t)(0xE0 | c >> 12), bytes[1] = (uint8_t)(0x80 | (c >> 6 & 0x3F)),
      bytes[2] = (uint8_t)(0x80 | (c & 0x3F)), n = 3;
    } else {
      bytes[0] = (uint8_t)(0xF0 | c >> 18), bytes[1] = (uint8_t)(0x80 | (c >> 12 & 0x3F)),
      bytes[2] = (uint8_t)(0x80 | (c >> 6 & 0x3F)), bytes[3] = (uint8_t)(0x80 | (c & 0x3F)), n = 4;
    }
    if (at + n <= out_len) memcpy(out + at, bytes, n);
    at += n;
  }
  return at;
}

// UTF-8 to UTF-16. `out` holds `in_len` units, which is always enough. Text from Blood is valid; anything else is
// answered with U+FFFD rather than read past its end.
static size_t widen(const uint8_t *in, size_t in_len, uint16_t *out) {
  size_t at = 0, i = 0;
  while (i < in_len) {
    // Most of a row is ASCII, taken eight bytes at a time.
    uint64_t eight;
    while (i + 8 <= in_len && (memcpy(&eight, in + i, 8), (eight & 0x8080808080808080u) == 0)) {
      for (size_t k = 0; k < 8; k++) out[at + k] = in[i + k];
      at += 8, i += 8;
    }
    if (i == in_len) break;
    uint32_t c = in[i];
    if (c < 0x80) {
      out[at++] = (uint16_t)c, i++;
      continue;
    }
    size_t n = c >= 0xF0 ? 4 : c >= 0xE0 ? 3 : 2;
    if (c < 0xC2 || c > 0xF4 || i + n > in_len) {
      out[at++] = 0xFFFD, i++;
      continue;
    }
    c &= 0x7Fu >> n;
    for (size_t k = 1; k < n; k++) c = c << 6 | (in[i + k] & 0x3F);
    i += n;
    if (c >= 0x10000) {
      out[at++] = (uint16_t)(0xD7C0 + (c >> 10));
      out[at++] = (uint16_t)(0xDC00 | (c & 0x3FF));
    } else {
      out[at++] = (uint16_t)c;
    }
  }
  return at;
}

// Most strings that cross are ids and rows: these fit on the stack, and only a longer one costs an allocation.
enum { ON_STACK = 2048 };

int64_t itm_jni_text(uint64_t raw, uint64_t string, uint8_t *out, size_t out_len) {
  Env *env = (Env *)raw;
  jobj text = (jobj)string;
  if (env == NULL || text == NULL) return -1;
  int32_t units = CALL(env, GET_STRING_LENGTH, int32_t (*)(Env *, jobj))(env, text);
  if (units < 0) return -1;
  uint16_t held[ON_STACK];
  uint16_t *wide = units <= ON_STACK ? held : malloc((size_t)units * sizeof *wide);
  if (wide == NULL) return -1;
  CALL(env, GET_STRING_REGION, void (*)(Env *, jobj, int32_t, int32_t, uint16_t *))(env, text, 0, units, wide);
  int64_t len = raised(env) ? -1 : (int64_t)narrow(wide, (size_t)units, out, out_len);
  if (len < 0) clear(env);
  if (wide != held) free(wide);
  return len;
}

static jobj string_of(Env *env, const uint8_t *text, size_t len) {
  if (len > INT32_MAX) return NULL;
  uint16_t held[ON_STACK];
  uint16_t *wide = len <= ON_STACK ? held : malloc(len * sizeof *wide);
  if (wide == NULL) return NULL;
  size_t units = widen(text, len, wide);
  jobj made = CALL(env, NEW_STRING, jobj (*)(Env *, const uint16_t *, int32_t))(env, wide, (int32_t)units);
  if (wide != held) free(wide);
  return made;
}

uint64_t itm_jni_string(uint64_t env, const uint8_t *text, size_t text_len) {
  return env == 0 ? 0 : (uint64_t)string_of((Env *)env, text, text_len);
}

uint64_t itm_jni_row(uint64_t raw, uint64_t out, const uint8_t *text, size_t text_len, int32_t kind,
                     const int32_t *spans, size_t spans_len) {
  Env *env = (Env *)raw;
  if (env == NULL || out == 0 || spans_len >= INT32_MAX) return 0;
  jobj string = string_of(env, text, text_len);
  if (string == NULL) return 0;
  CALL(env, SET_OBJECT_ARRAY_ELEMENT, void (*)(Env *, jobj, int32_t, jobj))(env, (jobj)out, 0, string);
  drop(env, string);
  if (raised(env)) return 0;
  jobj ints = CALL(env, NEW_INT_ARRAY, jobj (*)(Env *, int32_t))(env, (int32_t)spans_len + 1);
  if (ints == NULL) return 0;
  void (*set)(Env *, jobj, int32_t, int32_t, const int32_t *) =
      CALL(env, SET_INT_ARRAY_REGION, void (*)(Env *, jobj, int32_t, int32_t, const int32_t *));
  set(env, ints, 0, 1, &kind);
  if (spans_len > 0) set(env, ints, 1, (int32_t)spans_len, spans);
  return raised(env) ? 0 : (uint64_t)ints;
}

void itm_jni_throw(uint64_t raw, const uint8_t *message, size_t message_len) {
  Env *env = (Env *)raw;
  if (env == NULL || raised(env)) return;
  jobj class = CALL(env, FIND_CLASS, jobj (*)(Env *, const char *))(env, "java/lang/IllegalStateException");
  if (class == NULL) return;
  jobj make = CALL(env, GET_METHOD_ID, jobj (*)(Env *, jobj, const char *, const char *))(env, class, "<init>",
                                                                                        "(Ljava/lang/String;)V");
  Value args[1] = {{.l = make == NULL ? NULL : string_of(env, message, message_len)}};
  if (make != NULL && args[0].l != NULL) {
    jobj thrown = CALL(env, NEW_OBJECT_A, jobj (*)(Env *, jobj, jobj, const Value *))(env, class, make, args);
    if (thrown != NULL) CALL(env, THROW, int32_t (*)(Env *, jobj))(env, thrown);
    drop(env, thrown);
  }
  drop(env, args[0].l);
  drop(env, class);
}

// ---- Events. The app's listener is called from one thread attached to the JVM once, so a core thread never waits on
// Kotlin and never attaches per event.

typedef struct Item { struct Item *next; size_t len; uint8_t json[]; } Item;

static struct {
  pthread_mutex_t lock;
  pthread_cond_t rung;
  Item *first, **last;
  uint64_t waiting;
  int listening;
  Vm *vm;
  jobj listener, on_event;
} events = {.lock = PTHREAD_MUTEX_INITIALIZER, .rung = PTHREAD_COND_INITIALIZER, .last = &events.first};

static Item *next_event(void) {
  pthread_mutex_lock(&events.lock);
  while (events.first == NULL) pthread_cond_wait(&events.rung, &events.lock);
  Item *item = events.first;
  events.first = item->next;
  if (events.first == NULL) events.last = &events.first;
  events.waiting--;
  pthread_mutex_unlock(&events.lock);
  return item;
}

static void *deliver(void *unused) {
  (void)unused;
  Env *env = NULL;
  AttachArgs args = {JNI_VERSION, (char *)"core-events", NULL};
  int32_t (*attach)(Vm *, Env **, void *) =
      (int32_t (*)(Vm *, Env **, void *))events.vm->fn[ATTACH_CURRENT_THREAD_AS_DAEMON];
  if (attach(events.vm, &env, &args) != 0 || env == NULL) {
    static const char said[] = "the event thread could not attach to the JVM";
    itm_log(6, (const uint8_t *)said, sizeof said - 1);
    pthread_mutex_lock(&events.lock);
    events.listening = 0;
    pthread_mutex_unlock(&events.lock);
    return NULL;
  }
  for (;;) {
    Item *item = next_event();
    Value json[1] = {{.l = string_of(env, item->json, item->len)}};
    free(item);
    if (json[0].l != NULL) {
      CALL(env, CALL_VOID_METHOD_A, void (*)(Env *, jobj, jobj, const Value *))(env, events.listener, events.on_event, json);
    }
    // A listener that threw is the app's bug: log it and keep the core's events flowing.
    if (raised(env)) {
      CALL(env, EXCEPTION_DESCRIBE, void (*)(Env *))(env);
      clear(env);
    }
    drop(env, json[0].l);
  }
}

int32_t itm_events_listen(uint64_t raw, uint64_t listener) {
  Env *env = (Env *)raw;
  if (env == NULL || listener == 0) return 0;
  pthread_mutex_lock(&events.lock);
  int32_t ok = events.listening;
  if (!ok) {
    jobj class = CALL(env, GET_OBJECT_CLASS, jobj (*)(Env *, jobj))(env, (jobj)listener);
    events.on_event = CALL(env, GET_METHOD_ID, jobj (*)(Env *, jobj, const char *, const char *))(env, class, "onEvent",
                                                                                             "(Ljava/lang/String;)V");
    drop(env, class);
    int32_t found = CALL(env, GET_JAVA_VM, int32_t (*)(Env *, Vm **))(env, &events.vm) == 0 && events.on_event != NULL;
    events.listener = found ? CALL(env, NEW_GLOBAL_REF, jobj (*)(Env *, jobj))(env, (jobj)listener) : NULL;
    pthread_t thread;
    if (events.listener != NULL && pthread_create(&thread, NULL, deliver, NULL) == 0) {
      pthread_detach(thread);
      ok = events.listening = 1;
    } else if (events.listener != NULL) {
      CALL(env, DELETE_GLOBAL_REF, void (*)(Env *, jobj))(env, events.listener);
      events.listener = NULL;
    }
  }
  pthread_mutex_unlock(&events.lock);
  return ok;
}

int32_t itm_events_push(const uint8_t *json, size_t json_len) {
  if (json_len > SIZE_MAX - sizeof(Item)) return 0;
  Item *item = malloc(sizeof(Item) + json_len);
  if (item == NULL) return 0;
  item->next = NULL, item->len = json_len;
  if (json_len > 0) memcpy(item->json, json, json_len);
  pthread_mutex_lock(&events.lock);
  int32_t ok = events.listening;
  if (ok) {
    *events.last = item;
    events.last = &item->next;
    events.waiting++;
    pthread_cond_signal(&events.rung);
  }
  pthread_mutex_unlock(&events.lock);
  if (!ok) free(item);
  return ok;
}

uint64_t itm_events_waiting(void) {
  pthread_mutex_lock(&events.lock);
  uint64_t waiting = events.waiting;
  pthread_mutex_unlock(&events.lock);
  return waiting;
}

// ---- The native functions of dev.intentic.app.core.Core. Blood does the work (src/bridge/jni.blood), and these say in the log why a call
// trapped, which Blood itself cannot: that call has ended, with 0 or null for its answer. They are registered as the library loads, since
// Blood's linker gives the library no other names than Blood's own.

#define BLOOD __attribute__((weak))
#define N(pointer) ((uint64_t)(uintptr_t)(pointer))
#define J(number) ((jobj)(uintptr_t)(number))

// Weak, for a test's program that holds only what the test reaches.
extern BLOOD void mobile_start(uint64_t env, uint64_t data_dir, uint64_t config, uint64_t listener);
extern BLOOD int32_t mobile_call(uint64_t env, uint64_t request);
extern BLOOD int32_t mobile_row_count(uint64_t env, uint64_t agent);
extern BLOOD uint64_t mobile_row(uint64_t env, uint64_t agent, int32_t index, uint64_t out);
extern BLOOD uint64_t mobile_row_target(uint64_t env, uint64_t agent, int32_t index, int32_t n);
extern BLOOD uint64_t mobile_card(uint64_t env, uint64_t agent, int32_t index);
extern BLOOD uint64_t mobile_page_id(uint64_t env, uint64_t agent, int32_t index);
extern BLOOD int32_t mobile_turn_start(uint64_t env, uint64_t agent, int32_t index);

static void core_start(Env *env, jobj class, jobj data_dir, jobj config, jobj listener) {
  (void)class;
  mobile_start(N(env), N(data_dir), N(config), N(listener));
  itm_ended("start");
}

static int32_t core_call(Env *env, jobj class, jobj request) {
  (void)class;
  int32_t answer = mobile_call(N(env), N(request));
  itm_ended("call");
  return answer;
}

static int32_t core_row_count(Env *env, jobj class, jobj agent) {
  (void)class;
  int32_t answer = mobile_row_count(N(env), N(agent));
  itm_ended("rowCount");
  return answer;
}

static jobj core_row(Env *env, jobj class, jobj agent, int32_t index, jobj out) {
  (void)class;
  uint64_t answer = mobile_row(N(env), N(agent), index, N(out));
  itm_ended("row");
  return J(answer);
}

static jobj core_row_target(Env *env, jobj class, jobj agent, int32_t index, int32_t n) {
  (void)class;
  uint64_t answer = mobile_row_target(N(env), N(agent), index, n);
  itm_ended("rowTarget");
  return J(answer);
}

static jobj core_card(Env *env, jobj class, jobj agent, int32_t index) {
  (void)class;
  uint64_t answer = mobile_card(N(env), N(agent), index);
  itm_ended("card");
  return J(answer);
}

static jobj core_page_id(Env *env, jobj class, jobj agent, int32_t index) {
  (void)class;
  uint64_t answer = mobile_page_id(N(env), N(agent), index);
  itm_ended("pageId");
  return J(answer);
}

static int32_t core_turn_start(Env *env, jobj class, jobj agent, int32_t index) {
  (void)class;
  int32_t answer = mobile_turn_start(N(env), N(agent), index);
  itm_ended("turnStart");
  return answer;
}

#define TEXT "Ljava/lang/String;"
typedef struct { const char *name, *signature; void *function; } Native;

int32_t itm_jni_load(uint64_t raw) {
  Vm *vm = (Vm *)raw;
  Env *env = NULL;
  if (CALL(vm, GET_ENV, int32_t (*)(Vm *, void **, int32_t))(vm, (void **)&env, JNI_VERSION) != 0 || env == NULL) return -1;
  jobj core = CALL(env, FIND_CLASS, jobj (*)(Env *, const char *))(env, "dev/intentic/app/core/Core");
  if (core == NULL) return -1;
  const Native natives[] = {
    {"start", "(" TEXT TEXT "Ldev/intentic/app/core/Core$Listener;)V", (void *)(uintptr_t)core_start},
    {"call", "(" TEXT ")I", (void *)(uintptr_t)core_call},
    {"rowCount", "(" TEXT ")I", (void *)(uintptr_t)core_row_count},
    {"row", "(" TEXT "I[" TEXT ")[I", (void *)(uintptr_t)core_row},
    {"rowTarget", "(" TEXT "II)" TEXT, (void *)(uintptr_t)core_row_target},
    {"card", "(" TEXT "I)" TEXT, (void *)(uintptr_t)core_card},
    {"pageId", "(" TEXT "I)" TEXT, (void *)(uintptr_t)core_page_id},
    {"turnStart", "(" TEXT "I)I", (void *)(uintptr_t)core_turn_start},
  };
  int32_t done = CALL(env, REGISTER_NATIVES, int32_t (*)(Env *, jobj, const Native *, int32_t))(env, core, natives, sizeof natives / sizeof natives[0]);
  drop(env, core);
  return done == 0 ? JNI_VERSION : -1;
}
