#ifdef __linux__

#define _GNU_SOURCE
#include "sound_linux.h"

#include "pulse_abi.h"

#include <dlfcn.h>
#include <pthread.h>
#include <stdbool.h>
#include <stdlib.h>
#include <string.h>
#include <sys/epoll.h>
#include <unistd.h>

#define FIELD(result, name, args) result(*name) args;
static struct {
  PULSE_FUNCTIONS(FIELD)
} pulse;
static void *library;
static pthread_mutex_t loading = PTHREAD_MUTEX_INITIALIZER;

// Samples in the longest read: 10 ms at 48 kHz, stereo.
enum { READ_MAX = 960 };

// The records of one listing, the most text one of them holds, and all of them.
enum { RECORDS_MAX = 1024, TEXT_MAX = 1024, ANSWER_MAX = 1 << 20 };

// Descriptors libpulse waits for: its connection and a pipe of its own.
enum { FDS_MAX = 16 };

// Questions asked at once.
enum { QUESTIONS_MAX = 4 };

struct itr_pulse {
  pa_mainloop *loop;
  pa_context *context;
  pa_stream *stream;
  // Ready whenever one of the descriptors libpulse waits for is.
  int epoll;
  int fds[FDS_MAX];
  size_t fds_len;
  // The last look found nothing to do before `pause` milliseconds (-1: before something comes).
  bool is_idle;
  int pause;
  pa_operation *asked[QUESTIONS_MAX];
  uint8_t *answer;
  size_t answer_len;
  uint32_t records;
  // Of the fragment the stream is at, what was taken.
  size_t taken;
  int16_t held[READ_MAX];
  size_t held_len;
  // The default this follows, by the name it had when it was opened.
  uint32_t follows;
  char *expected;
  bool is_elsewhere, is_followed, is_refused;
};

static void say(const char *text, uint8_t *why, size_t why_len, uint64_t *why_used) {
  size_t len = text == NULL ? 0 : strnlen(text, why_len);
  if (len > 0) memcpy(why, text, len);
  *why_used = len;
}

// A copy of `text` that ends in a NUL byte. NULL when it holds one.
static char *c_string(const uint8_t *text, size_t len) {
  if (len > 0 && memchr(text, 0, len) != NULL) return NULL;
  char *copy = malloc(len + 1);
  if (copy == NULL) return NULL;
  if (len > 0) memcpy(copy, text, len);
  copy[len] = 0;
  return copy;
}

int32_t itr_pulse_load(const uint8_t *name, size_t name_len, uint8_t *why, size_t why_len, uint64_t *why_used) {
#define ENTRY(result, name, args) {"pa_" #name, (void **)(void *)&pulse.name},
  static const struct {
    const char *name;
    void **at;
  } needed[] = {PULSE_FUNCTIONS(ENTRY)};
  *why_used = 0;
  char *file = c_string(name, name_len);
  if (file == NULL) return 1;
  pthread_mutex_lock(&loading);
  if (library == NULL) {
    void *opened = dlopen(file, RTLD_NOW | RTLD_LOCAL);
    if (opened == NULL) say(dlerror(), why, why_len, why_used);
    for (size_t i = 0; opened != NULL && i < sizeof needed / sizeof *needed; i++) {
      *needed[i].at = dlsym(opened, needed[i].name);
      if (*needed[i].at != NULL) continue;
      say(dlerror(), why, why_len, why_used);
      dlclose(opened);
      opened = NULL;
    }
    library = opened;
  }
  int32_t status = library == NULL ? 1 : 0;
  pthread_mutex_unlock(&loading);
  free(file);
  return status;
}

// libpulse's wait: it does not, and leaves what it would wait for in the epoll descriptor.
static int look(struct pollfd *fds, unsigned long count, int timeout, void *data) {
  itr_pulse *at = data;
  int kept[FDS_MAX];
  size_t kept_len = 0;
  for (unsigned long i = 0; i < count && kept_len < FDS_MAX; i++) {
    struct epoll_event event = {.events = ((fds[i].events & POLLIN) != 0 ? (uint32_t)EPOLLIN : 0) |
                                          ((fds[i].events & POLLOUT) != 0 ? (uint32_t)EPOLLOUT : 0)};
    // One of this number that was closed meanwhile has left it.
    if (epoll_ctl(at->epoll, EPOLL_CTL_MOD, fds[i].fd, &event) < 0) epoll_ctl(at->epoll, EPOLL_CTL_ADD, fds[i].fd, &event);
    kept[kept_len++] = fds[i].fd;
  }
  for (size_t k = 0; k < at->fds_len; k++) {
    bool is_kept = false;
    for (size_t i = 0; i < kept_len; i++) is_kept |= kept[i] == at->fds[k];
    if (!is_kept) epoll_ctl(at->epoll, EPOLL_CTL_DEL, at->fds[k], NULL);
  }
  memcpy(at->fds, kept, kept_len * sizeof *kept);
  at->fds_len = kept_len;
  int ready = poll(fds, count, 0);
  at->is_idle = ready == 0 && timeout != 0;
  at->pause = timeout;
  return ready;
}

// Does everything there is to do now. False when the loop broke.
static bool go_on(itr_pulse *at) {
  at->is_idle = false;
  at->pause = 0;
  for (int i = 0; i < 1000 && !at->is_idle; i++) {
    if (pulse.mainloop_prepare(at->loop, -1) < 0 || pulse.mainloop_poll(at->loop) < 0 || pulse.mainloop_dispatch(at->loop) < 0)
      return false;
  }
  return true;
}

static bool is_connected(itr_pulse *at) { return pulse.context_get_state(at->context) == PA_CONTEXT_READY; }

itr_pulse *itr_pulse_connect(const uint8_t *client, size_t client_len, const uint8_t *server, size_t server_len) {
  char *name = c_string(client, client_len), *address = c_string(server, server_len);
  itr_pulse *at = calloc(1, sizeof *at);
  if (name != NULL && address != NULL && at != NULL) {
    at->epoll = epoll_create1(EPOLL_CLOEXEC);
    at->loop = pulse.mainloop_new();
    if (at->loop != NULL) {
      pulse.mainloop_set_poll_func(at->loop, look, at);
      at->context = pulse.context_new(pulse.mainloop_get_api(at->loop), name);
    }
    // A failure is the context's state.
    if (at->epoll >= 0 && at->context != NULL) {
      pulse.context_connect(at->context, server_len == 0 ? NULL : address, 0, NULL);
      free(name);
      free(address);
      return at;
    }
  }
  free(name);
  free(address);
  itr_pulse_close(at);
  return NULL;
}

int32_t itr_pulse_fd(itr_pulse *at) { return at->epoll; }

static void forget_questions(itr_pulse *at) {
  for (size_t i = 0; i < QUESTIONS_MAX; i++) {
    if (at->asked[i] == NULL) continue;
    if (pulse.operation_get_state(at->asked[i]) == PA_OPERATION_RUNNING) pulse.operation_cancel(at->asked[i]);
    pulse.operation_unref(at->asked[i]);
    at->asked[i] = NULL;
  }
}

void itr_pulse_close(itr_pulse *at) {
  if (at == NULL) return;
  forget_questions(at);
  if (at->stream != NULL) {
    pulse.stream_disconnect(at->stream);
    pulse.stream_unref(at->stream);
  }
  if (at->context != NULL) {
    // What was asked of the server last is on its way before the connection closes: that the recording ends.
    if (is_connected(at)) go_on(at);
    pulse.context_disconnect(at->context);
    pulse.context_unref(at->context);
  }
  if (at->loop != NULL) pulse.mainloop_free(at->loop);
  if (at->epoll > 0) close(at->epoll);
  free(at->answer);
  free(at->expected);
  free(at);
}

static void look_at_default(itr_pulse *at);
static void on_event(pa_context *context, int event, uint32_t index, void *data);

int32_t itr_pulse_step(itr_pulse *at, uint32_t *pause, uint8_t *why, size_t why_len, uint64_t *why_used) {
  *pause = 1000;
  *why_used = 0;
  if (!go_on(at)) return -1;
  if (at->pause >= 0 && at->pause < 1000) *pause = (uint32_t)at->pause;
  int state = pulse.context_get_state(at->context);
  if (state == PA_CONTEXT_FAILED || state == PA_CONTEXT_TERMINATED) {
    say(pulse.strerror(pulse.context_errno(at->context)), why, why_len, why_used);
    return -1;
  }
  if (state != PA_CONTEXT_READY) return 0;
  for (size_t i = 0; i < QUESTIONS_MAX; i++)
    if (at->asked[i] != NULL && pulse.operation_get_state(at->asked[i]) == PA_OPERATION_RUNNING) return 0;
  if (at->is_refused) {
    say(pulse.strerror(pulse.context_errno(at->context)), why, why_len, why_used);
    return -1;
  }
  if (at->stream == NULL) return 1;
  state = pulse.stream_get_state(at->stream);
  if (state == PA_STREAM_FAILED || state == PA_STREAM_TERMINATED) {
    say(pulse.strerror(pulse.context_errno(at->context)), why, why_len, why_used);
    return -1;
  }
  if (state != PA_STREAM_READY) return 0;
  if (at->follows != 0 && !at->is_followed) {
    at->is_followed = true;
    pulse.context_set_subscribe_callback(at->context, on_event, at);
    pa_operation *asked = pulse.context_subscribe(at->context, PA_SUBSCRIPTION_MASK_SERVER, NULL, NULL);
    if (asked != NULL) pulse.operation_unref(asked);
    // It may have changed since it was asked for.
    look_at_default(at);
  }
  return 1;
}

// A record is its kind, how many texts, then each text's length (2 bytes, low first) and bytes. What there is no room for is
// left out.
static void record(itr_pulse *at, uint8_t kind, const char *const *texts, uint8_t count) {
  if (at->records >= RECORDS_MAX) return;
  size_t need = 2;
  for (uint8_t i = 0; i < count; i++) need += 2 + (texts[i] == NULL ? 0 : strnlen(texts[i], TEXT_MAX));
  if (need > ANSWER_MAX - at->answer_len) return;
  uint8_t *grown = realloc(at->answer, at->answer_len + need);
  if (grown == NULL) return;
  at->answer = grown;
  uint8_t *to = grown + at->answer_len;
  *to++ = kind;
  *to++ = count;
  for (uint8_t i = 0; i < count; i++) {
    size_t len = texts[i] == NULL ? 0 : strnlen(texts[i], TEXT_MAX);
    *to++ = (uint8_t)len;
    *to++ = (uint8_t)(len >> 8);
    if (len > 0) memcpy(to, texts[i], len);
    to += len;
  }
  at->answer_len += need;
  at->records++;
}

static void on_server(pa_context *context, const pa_server_info *info, void *data) {
  (void)context;
  if (info == NULL) return;
  record(data, 'd', (const char *const[]){info->default_sink_name, info->default_source_name}, 2);
}

static void on_sink(pa_context *context, const pa_sink_info *info, int eol, void *data) {
  (void)context;
  if (eol != 0 || info == NULL) return;
  record(data, 'o', (const char *const[]){info->name, info->description, info->monitor_source_name}, 3);
}

static void on_source(pa_context *context, const pa_source_info *info, int eol, void *data) {
  (void)context;
  if (eol != 0 || info == NULL) return;
  record(data, 'i', (const char *const[]){info->name, info->description, info->monitor_of_sink == UINT32_MAX ? "" : "monitor"}, 3);
}

static void on_program(pa_context *context, const pa_sink_input_info *info, int eol, void *data) {
  (void)context;
  if (eol != 0 || info == NULL || info->proplist == NULL) return;
  char index[11], *digit = index + sizeof index - 1;
  *digit = 0;
  uint32_t left = info->index;
  do {
    *--digit = (char)('0' + left % 10);
    left /= 10;
  } while (left > 0);
  record(data, 'p',
         (const char *const[]){digit, pulse.proplist_gets(info->proplist, "application.process.id"),
                               pulse.proplist_gets(info->proplist, "application.name"),
                               pulse.proplist_gets(info->proplist, "application.process.binary")},
         4);
}

void itr_pulse_ask(itr_pulse *at, uint32_t what) {
  forget_questions(at);
  at->answer_len = 0;
  at->records = 0;
  if (!is_connected(at)) return;
  if ((what & 1) != 0) {
    at->asked[0] = pulse.context_get_server_info(at->context, on_server, at);
    at->asked[1] = pulse.context_get_sink_info_list(at->context, on_sink, at);
    at->asked[2] = pulse.context_get_source_info_list(at->context, on_source, at);
  }
  if ((what & 2) != 0) at->asked[3] = pulse.context_get_sink_input_info_list(at->context, on_program, at);
}

uint64_t itr_pulse_answer(itr_pulse *at, uint8_t *out, size_t out_len) {
  size_t len = at->answer_len < out_len ? at->answer_len : out_len;
  if (len > 0) memcpy(out, at->answer, len);
  return at->answer_len;
}

static void on_default(pa_context *context, const pa_server_info *info, void *data) {
  (void)context;
  itr_pulse *at = data;
  if (info == NULL || at->expected == NULL) return;
  const char *now = at->follows == 1 ? info->default_sink_name : info->default_source_name;
  if (now == NULL || strcmp(now, at->expected) != 0) at->is_elsewhere = true;
}

static void look_at_default(itr_pulse *at) {
  pa_operation *asked = pulse.context_get_server_info(at->context, on_default, at);
  if (asked != NULL) pulse.operation_unref(asked);
}

static void on_event(pa_context *context, int event, uint32_t index, void *data) {
  (void)context;
  (void)event;
  (void)index;
  look_at_default(data);
}

void itr_pulse_record(itr_pulse *at, const uint8_t *source, size_t source_len, const uint8_t *expected, size_t expected_len,
                      const itr_pulse_format *format) {
  at->is_refused = true;
  if (at->stream != NULL || format->channels == 0 || format->channels > 32 || !is_connected(at)) return;
  char *device = c_string(source, source_len);
  at->expected = c_string(expected, expected_len);
  at->follows = at->expected == NULL ? 0 : format->follows;
  pa_sample_spec spec = {.format = PA_SAMPLE_S16LE, .rate = format->rate, .channels = (uint8_t)format->channels};
  pa_buffer_attr attr = {
      .maxlength = format->held, .tlength = UINT32_MAX, .prebuf = UINT32_MAX, .minreq = UINT32_MAX, .fragsize = format->fragment};
  at->stream = pulse.stream_new(at->context, "Intentic", &spec, NULL);
  if (device != NULL && at->stream != NULL) {
    bool is_one_program = format->program != UINT32_MAX;
    if (is_one_program) pulse.stream_set_monitor_stream(at->stream, format->program);
    // Never moved to another device: whose sound it is would not be known.
    at->is_refused = pulse.stream_connect_record(at->stream, is_one_program ? NULL : device, &attr,
                                                 PA_STREAM_DONT_MOVE | PA_STREAM_ADJUST_LATENCY) < 0;
  }
  free(device);
}

// Takes what the stream has, up to a whole read. False when the stream broke.
static bool take(itr_pulse *at, size_t wanted) {
  while (at->held_len < wanted) {
    const void *data = NULL;
    size_t bytes = 0;
    if (pulse.stream_peek(at->stream, &data, &bytes) < 0) return false;
    if (bytes == 0) return true;
    size_t left = bytes > at->taken ? (bytes - at->taken) / sizeof(int16_t) : 0;
    size_t count = left < wanted - at->held_len ? left : wanted - at->held_len;
    // A hole in what was recorded has a length and no data: that long was silent.
    if (count > 0 && data == NULL) memset(at->held + at->held_len, 0, count * sizeof(int16_t));
    if (count > 0 && data != NULL) memcpy(at->held + at->held_len, (const uint8_t *)data + at->taken, count * sizeof(int16_t));
    at->held_len += count;
    at->taken += count * sizeof(int16_t);
    if (bytes - at->taken >= sizeof(int16_t) && count > 0) continue;
    at->taken = 0;
    if (pulse.stream_drop(at->stream) < 0) return false;
  }
  return true;
}

int32_t itr_pulse_read(itr_pulse *at, int16_t *pcm, size_t pcm_len, uint8_t *why, size_t why_len, uint64_t *why_used) {
  *why_used = 0;
  if (at->stream == NULL || pcm_len == 0 || pcm_len > READ_MAX) return -1;
  bool is_well = go_on(at);
  if (at->is_elsewhere) return -2;
  if (!is_well || !is_connected(at) || pulse.stream_get_state(at->stream) != PA_STREAM_READY || !take(at, pcm_len)) {
    int error = pulse.context_errno(at->context);
    say(error == 0 ? "it was removed" : pulse.strerror(error), why, why_len, why_used);
    return -1;
  }
  if (at->held_len < pcm_len) return 0;
  memcpy(pcm, at->held, pcm_len * sizeof *pcm);
  at->held_len = 0;
  return 1;
}

#endif
