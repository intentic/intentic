#define _GNU_SOURCE
#include "cast_linux.h"

#include <dlfcn.h>
#include <errno.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/eventfd.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

// --- PipeWire's and SPA's own ------------------------------------------------------------------------------------------

struct spa_hook {
  void *words[6];
};

struct pw_stream_events {
  uint32_t version;
  void (*destroy)(void *data);
  void (*state_changed)(void *data, int before, int state, const char *error);
  void (*control_info)(void *data, uint32_t id, const void *control);
  void (*io_changed)(void *data, uint32_t id, void *area, uint32_t size);
  void (*param_changed)(void *data, uint32_t id, const void *param);
  void (*add_buffer)(void *data, void *buffer);
  void (*remove_buffer)(void *data, void *buffer);
  void (*process)(void *data);
  void (*drained)(void *data);
  void (*command)(void *data, const void *command);
  void (*trigger_done)(void *data);
};

struct spa_meta {
  uint32_t type;
  uint32_t size;
  void *data;
};

struct spa_chunk {
  uint32_t offset;
  uint32_t size;
  int32_t stride;
  int32_t flags;
};

struct spa_data {
  uint32_t type;
  uint32_t flags;
  int64_t fd;
  uint32_t mapoffset;
  uint32_t maxsize;
  void *data;
  struct spa_chunk *chunk;
};

struct spa_buffer {
  uint32_t n_metas;
  uint32_t n_datas;
  struct spa_meta *metas;
  struct spa_data *datas;
};

struct pw_buffer {
  struct spa_buffer *buffer;
  void *user_data;
  uint64_t size;
  uint64_t requested;
};

struct region {
  int32_t x;
  int32_t y;
  uint32_t w;
  uint32_t h;
};

struct cursor {
  uint32_t id;
  uint32_t flags;
  int32_t x;
  int32_t y;
  int32_t hot_x;
  int32_t hot_y;
  uint32_t bitmap_offset;
};

_Static_assert(sizeof(struct spa_hook) == 48, "spa_hook");
_Static_assert(offsetof(struct pw_stream_events, process) == 64, "pw_stream_events");
_Static_assert(sizeof(struct spa_meta) == 16, "spa_meta");
_Static_assert(sizeof(struct spa_chunk) == 16, "spa_chunk");
_Static_assert(sizeof(struct spa_data) == 40, "spa_data");
_Static_assert(sizeof(struct spa_buffer) == 24, "spa_buffer");
_Static_assert(sizeof(struct region) == 16, "spa_meta_region");
_Static_assert(sizeof(struct cursor) == 28, "spa_meta_cursor");

enum {
  CHUNK_CORRUPTED = 1,
  FLAG_AUTOCONNECT = 1,
  FLAG_MAP_BUFFERS = 1 << 2,
  DIRECTION_INPUT = 0,
  STATE_ERROR = -1,
  STATE_UNCONNECTED = 0,
  STATE_STREAMING = 3,
  PARAM_FORMAT = 4,
  META_VIDEO_DAMAGE = 3,
  META_CURSOR = 5,
  DATA_MEM_FD = 2,
  DATA_DMA_BUF = 3,
};

static struct {
  void *lib;
  void (*init)(int *argc, char ***argv);
  const char *(*get_library_version)(void);
  void *(*thread_loop_new)(const char *name, const void *props);
  int (*thread_loop_start)(void *loop);
  void (*thread_loop_stop)(void *loop);
  void (*thread_loop_destroy)(void *loop);
  void (*thread_loop_lock)(void *loop);
  void (*thread_loop_unlock)(void *loop);
  void *(*thread_loop_get_loop)(void *loop);
  void *(*context_new)(void *loop, void *props, size_t user_data);
  void *(*context_connect_fd)(void *context, int fd, void *props, size_t user_data);
  void (*context_destroy)(void *context);
  int (*core_disconnect)(void *core);
  void *(*properties_new_string)(const char *text);
  void *(*stream_new)(void *core, const char *name, void *props);
  void (*stream_add_listener)(void *stream, struct spa_hook *hook, const struct pw_stream_events *events, void *data);
  int (*stream_connect)(void *stream, uint32_t direction, uint32_t target, uint32_t flags, const void **params, uint32_t n);
  int (*stream_disconnect)(void *stream);
  void (*stream_destroy)(void *stream);
  struct pw_buffer *(*stream_dequeue_buffer)(void *stream);
  int (*stream_queue_buffer)(void *stream, struct pw_buffer *buffer);
  int (*stream_update_params)(void *stream, const void **params, uint32_t n);
} pw;

static pthread_mutex_t loading = PTHREAD_MUTEX_INITIALIZER;

static int load(uint8_t *said, size_t cap) {
  if (pw.lib != NULL) return 1;
  void *lib = dlopen("libpipewire-0.3.so.0", RTLD_NOW | RTLD_LOCAL);
  if (lib == NULL) {
    snprintf((char *)said, cap, "libpipewire-0.3.so.0 not found (%s): PipeWire is not installed", dlerror());
    return 0;
  }
  const struct {
    const char *name;
    void *at;
  } names[] = {
      {"pw_init", &pw.init},
      {"pw_get_library_version", &pw.get_library_version},
      {"pw_thread_loop_new", &pw.thread_loop_new},
      {"pw_thread_loop_start", &pw.thread_loop_start},
      {"pw_thread_loop_stop", &pw.thread_loop_stop},
      {"pw_thread_loop_destroy", &pw.thread_loop_destroy},
      {"pw_thread_loop_lock", &pw.thread_loop_lock},
      {"pw_thread_loop_unlock", &pw.thread_loop_unlock},
      {"pw_thread_loop_get_loop", &pw.thread_loop_get_loop},
      {"pw_context_new", &pw.context_new},
      {"pw_context_connect_fd", &pw.context_connect_fd},
      {"pw_context_destroy", &pw.context_destroy},
      {"pw_core_disconnect", &pw.core_disconnect},
      {"pw_properties_new_string", &pw.properties_new_string},
      {"pw_stream_new", &pw.stream_new},
      {"pw_stream_add_listener", &pw.stream_add_listener},
      {"pw_stream_connect", &pw.stream_connect},
      {"pw_stream_disconnect", &pw.stream_disconnect},
      {"pw_stream_destroy", &pw.stream_destroy},
      {"pw_stream_dequeue_buffer", &pw.stream_dequeue_buffer},
      {"pw_stream_queue_buffer", &pw.stream_queue_buffer},
      {"pw_stream_update_params", &pw.stream_update_params},
  };
  for (size_t i = 0; i < sizeof names / sizeof *names; i++) {
    void *symbol = dlsym(lib, names[i].name);
    if (symbol == NULL) {
      snprintf((char *)said, cap, "libpipewire lacks %s: %s", names[i].name, dlerror());
      dlclose(lib);
      return 0;
    }
    memcpy(names[i].at, &symbol, sizeof symbol);
  }
  pw.init(NULL, NULL);
  pw.lib = lib;
  return 1;
}

int32_t itr_cast_load(uint8_t *said, size_t cap) {
  pthread_mutex_lock(&loading);
  int is_there = load(said, cap);
  if (is_there) snprintf((char *)said, cap, "%s", pw.get_library_version());
  pthread_mutex_unlock(&loading);
  return is_there;
}

// --- A stream ----------------------------------------------------------------------------------------------------------

enum {
  DAMAGE_MOST = 64,
  PODS_MOST = 8,
  POD_BYTES = 8192,
  // A cursor of 1024x1024 pixels, which is more than is asked for, and what goes before it.
  CURSOR_MOST = 1024 * 1024 * 4 + 4096,
  // How long PipeWire's thread waits for an answer to a format.
  ANSWER_SECONDS = 15,
};

struct itr_cast {
  void *loop, *context, *core, *stream;
  struct spa_hook hook;
  struct pw_stream_events events;
  int bell;

  // What follows is under `lock`.
  pthread_mutex_t lock;
  pthread_cond_t answered;
  int is_up, is_over, is_closing;
  char why[512];

  uint64_t format[POD_BYTES / 8];
  size_t format_len;
  int is_asked, is_answered;
  uint64_t answer[POD_BYTES / 8];
  uint32_t answer_sizes[PODS_MOST];
  size_t answer_count;

  // The newest buffer that has a picture, and what of it is the picture; `pixels` is NULL when it must not be read.
  struct pw_buffer *held;
  const uint8_t *pixels;
  size_t pixels_len, stride;

  struct region damage[DAMAGE_MOST];
  size_t damage_count;
  int is_all;
  uint64_t since;

  // The metadata that last had a bitmap, and the newest that came after it.
  uint8_t *shape;
  size_t shape_room, shape_len;
  struct cursor place;
  int has_shape, has_place;
};

static void ring(itr_cast *c) {
  ssize_t n = write(c->bell, &(uint64_t){1}, sizeof(uint64_t));
  (void)n;
}

static void is_over(itr_cast *c, const char *why) {
  if (c->is_over) return;
  c->is_over = 1;
  snprintf(c->why, sizeof c->why, "%s", why);
}

static uint64_t now(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return (uint64_t)t.tv_sec * 1000000000 + (uint64_t)t.tv_nsec;
}

static void on_state(void *data, int before, int state, const char *error) {
  (void)before;
  itr_cast *c = data;
  if (state != STATE_ERROR && state != STATE_UNCONNECTED && state != STATE_STREAMING) return;
  char why[sizeof c->why] = "the screen cast ended";
  if (error != NULL) snprintf(why, sizeof why, "the screen cast failed: %s", error);
  pthread_mutex_lock(&c->lock);
  if (state == STATE_STREAMING) c->is_up = 1;
  else is_over(c, why);
  pthread_mutex_unlock(&c->lock);
  ring(c);
}

static void on_param(void *data, uint32_t id, const void *param) {
  if (id != PARAM_FORMAT || param == NULL) return;
  itr_cast *c = data;
  // A POD is the size of its body, its type and the body.
  size_t len = (size_t) * (const uint32_t *)param + 8;
  uint64_t pods[POD_BYTES / 8];
  const void *at[PODS_MOST];
  uint32_t count = 0;
  pthread_mutex_lock(&c->lock);
  // What is held is of the format before.
  c->pixels = NULL;
  if (len > sizeof c->format) {
    is_over(c, "the compositor's format is too long to be read");
  } else if (!c->is_closing) {
    memcpy(c->format, param, len);
    c->format_len = len;
    c->is_asked = 1;
    c->is_answered = 0;
    ring(c);
    struct timespec until;
    clock_gettime(CLOCK_MONOTONIC, &until);
    until.tv_sec += ANSWER_SECONDS;
    int late = 0;
    while (!c->is_answered && !c->is_closing && late == 0) late = pthread_cond_timedwait(&c->answered, &c->lock, &until);
    c->is_asked = 0;
    if (c->is_answered) {
      memcpy(pods, c->answer, sizeof pods);
      count = (uint32_t)c->answer_count;
      size_t from = 0;
      for (uint32_t i = 0; i < count; i++) {
        at[i] = (const uint8_t *)pods + from;
        from += c->answer_sizes[i];
      }
    } else if (!c->is_closing) {
      is_over(c, "the compositor's format was not looked at in time");
    }
  }
  pthread_mutex_unlock(&c->lock);
  ring(c);
  // The buffers are settled as this returns, so what is asked of them has to be said before.
  if (count > 0) pw.stream_update_params(c->stream, at, count);
}

static const struct spa_meta *meta_of(const struct spa_buffer *b, uint32_t type) {
  for (uint32_t i = 0; b->metas != NULL && i < b->n_metas; i++)
    if (b->metas[i].type == type && b->metas[i].data != NULL) return &b->metas[i];
  return NULL;
}

static void take_cursor(itr_cast *c, const struct spa_meta *m) {
  if (m->size < sizeof(struct cursor)) return;
  struct cursor is;
  memcpy(&is, m->data, sizeof is);
  if (is.bitmap_offset == 0) {
    c->place = is;
    c->has_place = 1;
    return;
  }
  if (m->size > CURSOR_MOST) return;
  if (m->size > c->shape_room) {
    uint8_t *room = realloc(c->shape, m->size);
    if (room == NULL) return;
    c->shape = room;
    c->shape_room = m->size;
  }
  memcpy(c->shape, m->data, m->size);
  c->shape_len = m->size;
  c->has_shape = 1;
  c->has_place = 0;
}

static void take_damage(itr_cast *c, const struct spa_meta *m) {
  size_t before = c->damage_count, n = m == NULL ? 0 : m->size / sizeof(struct region);
  for (size_t i = 0; i < n; i++) {
    struct region one;
    memcpy(&one, (const uint8_t *)m->data + i * sizeof one, sizeof one);
    if (one.w == 0 || one.h == 0) break;
    if (c->damage_count == DAMAGE_MOST) {
      c->is_all = 1;
      return;
    }
    c->damage[c->damage_count++] = one;
  }
  // A picture that says of nothing that it changed may have changed anywhere.
  if (c->damage_count == before) c->is_all = 1;
}

// Whether the memory behind the buffer is as long as it says. A shorter file would end this program when it is read.
static int is_whole(const struct spa_data *d) {
  struct stat is;
  if (d->type != DATA_MEM_FD || d->fd < 0 || fstat((int)d->fd, &is) != 0) return 1;
  return (uint64_t)is.st_size >= (uint64_t)d->mapoffset + d->maxsize;
}

// Puts aside what came with the buffer. The one to give back: this one, or the one held until now.
static struct pw_buffer *take(itr_cast *c, struct pw_buffer *b) {
  const struct spa_buffer *s = b->buffer;
  if (s == NULL) return b;
  const struct spa_meta *cursor = meta_of(s, META_CURSOR);
  if (cursor != NULL) take_cursor(c, cursor);
  if (s->n_datas == 0 || s->datas == NULL) return b;
  const struct spa_data *d = &s->datas[0];
  if (d->chunk == NULL || d->data == NULL) {
    if (d->type == DATA_DMA_BUF) is_over(c, "the compositor sent DMA-BUF frames, which this remoted cannot read yet");
    return b;
  }
  struct spa_chunk chunk = *d->chunk;
  // A buffer with only the cursor in it has no picture.
  if (chunk.size == 0 || (chunk.flags & CHUNK_CORRUPTED) != 0 || d->maxsize == 0 || !is_whole(d)) return b;
  size_t offset = chunk.offset % d->maxsize;
  struct pw_buffer *before = c->held;
  c->held = b;
  c->pixels = (const uint8_t *)d->data + offset;
  c->pixels_len = d->maxsize - offset;
  c->stride = chunk.stride > 0 ? (size_t)chunk.stride : 0;
  if (c->since == 0) c->since = now();
  take_damage(c, meta_of(s, META_VIDEO_DAMAGE));
  return before;
}

static void on_process(void *data) {
  itr_cast *c = data;
  struct pw_buffer *b;
  while ((b = pw.stream_dequeue_buffer(c->stream)) != NULL) {
    pthread_mutex_lock(&c->lock);
    struct pw_buffer *back = take(c, b);
    pthread_mutex_unlock(&c->lock);
    if (back != NULL) pw.stream_queue_buffer(c->stream, back);
  }
  ring(c);
}

static void on_remove_buffer(void *data, void *buffer) {
  itr_cast *c = data;
  pthread_mutex_lock(&c->lock);
  if (c->held == buffer) {
    c->held = NULL;
    c->pixels = NULL;
  }
  pthread_mutex_unlock(&c->lock);
}

static const char *connect_to(itr_cast *c, int fd, uint32_t node, const void *formats) {
  static _Thread_local char said[64];
  c->core = pw.context_connect_fd(c->context, fd, NULL, 0);
  if (c->core == NULL) return "cannot connect to the portal's PipeWire remote";
  void *props = pw.properties_new_string("media.type=Video media.category=Capture media.role=Screen node.name=intentic-remoted");
  c->stream = pw.stream_new(c->core, "intentic-remoted", props);
  if (c->stream == NULL) return "pw_stream_new failed";
  pw.stream_add_listener(c->stream, &c->hook, &c->events, c);
  const void *params[] = {formats};
  int is = pw.stream_connect(c->stream, DIRECTION_INPUT, node, FLAG_AUTOCONNECT | FLAG_MAP_BUFFERS, params, 1);
  if (is >= 0) return NULL;
  snprintf(said, sizeof said, "pw_stream_connect failed (%d)", is);
  return said;
}

itr_cast *itr_cast_open(int32_t fd, uint32_t node, const uint8_t *formats, size_t formats_len, uint8_t *said, size_t cap) {
  uint64_t pod[POD_BYTES / 8];
  const char *why = NULL;
  itr_cast *c = NULL;
  if (itr_cast_load(said, cap) == 0) goto unused;
  why = "the formats are too long";
  if (formats_len > sizeof pod) goto unused;
  memcpy(pod, formats, formats_len);
  why = "out of memory";
  if ((c = calloc(1, sizeof *c)) == NULL) goto unused;
  c->events = (struct pw_stream_events){.version = 2, .state_changed = on_state, .param_changed = on_param,
                                        .remove_buffer = on_remove_buffer, .process = on_process};
  pthread_mutex_init(&c->lock, NULL);
  pthread_condattr_t clock;
  pthread_condattr_init(&clock);
  pthread_condattr_setclock(&clock, CLOCK_MONOTONIC);
  pthread_cond_init(&c->answered, &clock);
  pthread_condattr_destroy(&clock);
  why = "no event descriptor";
  if ((c->bell = eventfd(0, EFD_CLOEXEC | EFD_NONBLOCK)) < 0) goto unused;
  why = "pw_thread_loop_new failed";
  if ((c->loop = pw.thread_loop_new("intentic-remoted", NULL)) == NULL) goto unused;
  why = "pw_context_new failed";
  if ((c->context = pw.context_new(pw.thread_loop_get_loop(c->loop), NULL, 0)) == NULL) goto unused;
  why = "pw_thread_loop_start failed";
  if (pw.thread_loop_start(c->loop) < 0) goto unused;
  pw.thread_loop_lock(c->loop);
  // The descriptor is PipeWire's from here on, whether it connects or not.
  why = connect_to(c, fd, node, pod);
  pw.thread_loop_unlock(c->loop);
  if (why == NULL) return c;
  fd = -1;
unused:
  if (why != NULL) snprintf((char *)said, cap, "%s", why);
  if (fd >= 0) close(fd);
  if (c != NULL) itr_cast_free(c);
  return NULL;
}

void itr_cast_free(itr_cast *c) {
  pthread_mutex_lock(&c->lock);
  c->is_closing = 1;
  c->pixels = NULL;
  pthread_cond_broadcast(&c->answered);
  pthread_mutex_unlock(&c->lock);
  if (c->loop != NULL) {
    pw.thread_loop_lock(c->loop);
    if (c->stream != NULL) {
      pw.stream_disconnect(c->stream);
      pw.stream_destroy(c->stream);
    }
    if (c->core != NULL) pw.core_disconnect(c->core);
    pw.thread_loop_unlock(c->loop);
    pw.thread_loop_stop(c->loop);
    if (c->context != NULL) pw.context_destroy(c->context);
    pw.thread_loop_destroy(c->loop);
  }
  if (c->bell >= 0) close(c->bell);
  pthread_cond_destroy(&c->answered);
  pthread_mutex_destroy(&c->lock);
  free(c->shape);
  free(c);
}

// --- What the task that captures asks ----------------------------------------------------------------------------------

int32_t itr_cast_bell(const itr_cast *c) { return c->bell; }

void itr_cast_heard(itr_cast *c) {
  uint64_t times;
  ssize_t n = read(c->bell, &times, sizeof times);
  (void)n;
}

int32_t itr_cast_state(itr_cast *c, uint8_t *said, size_t cap) {
  pthread_mutex_lock(&c->lock);
  int32_t is = c->is_over ? -1 : c->is_up;
  snprintf((char *)said, cap, "%s", c->why);
  pthread_mutex_unlock(&c->lock);
  return is;
}

int64_t itr_cast_format(itr_cast *c, uint8_t *pod, size_t cap) {
  int64_t len = 0;
  pthread_mutex_lock(&c->lock);
  if (c->is_asked && !c->is_answered) {
    len = c->format_len <= cap ? (int64_t)c->format_len : -1;
    if (len > 0) memcpy(pod, c->format, c->format_len);
  }
  pthread_mutex_unlock(&c->lock);
  return len;
}

void itr_cast_answer(itr_cast *c, const uint8_t *pods, size_t pods_len, const uint32_t *sizes, size_t count) {
  size_t all = 0;
  int is_well = count <= PODS_MOST && pods_len <= sizeof c->answer;
  for (size_t i = 0; is_well && i < count; i++) {
    all += sizes[i];
    is_well = sizes[i] % 8 == 0 && all <= pods_len;
  }
  pthread_mutex_lock(&c->lock);
  c->answer_count = is_well ? count : 0;
  if (is_well && count > 0) {
    memcpy(c->answer, pods, pods_len);
    memcpy(c->answer_sizes, sizes, count * sizeof *sizes);
  }
  c->is_answered = 1;
  pthread_cond_broadcast(&c->answered);
  pthread_mutex_unlock(&c->lock);
}

uint64_t itr_cast_since(itr_cast *c) {
  pthread_mutex_lock(&c->lock);
  uint64_t since = c->since;
  pthread_mutex_unlock(&c->lock);
  return since;
}

int64_t itr_cast_damage(itr_cast *c, int32_t *regions, size_t cap) {
  pthread_mutex_lock(&c->lock);
  int64_t n = c->is_all || c->damage_count * 4 > cap ? -1 : (int64_t)c->damage_count;
  if (n > 0) memcpy(regions, c->damage, (size_t)n * sizeof *c->damage);
  c->damage_count = 0;
  c->is_all = 0;
  c->since = 0;
  pthread_mutex_unlock(&c->lock);
  return n;
}

size_t itr_cast_cursor(itr_cast *c, uint8_t *to, size_t cap) {
  size_t len = 0;
  pthread_mutex_lock(&c->lock);
  if (c->has_shape) {
    len = c->shape_len;
    if (len <= cap) {
      memcpy(to, c->shape, len);
      c->has_shape = 0;
    }
  } else if (c->has_place) {
    c->has_place = 0;
    if (sizeof c->place <= cap) memcpy(to, &c->place, len = sizeof c->place);
  }
  pthread_mutex_unlock(&c->lock);
  return len;
}

static int row(const uint8_t *from, uint32_t order, uint8_t *to, size_t pixels) {
  if (order == 0x020100) {
    if (memcmp(from, to, pixels * 4) == 0) return 0;
    memcpy(to, from, pixels * 4);
    return 1;
  }
  uint32_t blue = order & 3, green = order >> 8 & 3, red = order >> 16 & 3, changed = 0;
  for (size_t i = 0; i < pixels * 4; i += 4) {
    uint8_t is[4] = {from[i + blue], from[i + green], from[i + red], 0xff};
    uint32_t a, b;
    memcpy(&a, is, 4);
    memcpy(&b, to + i, 4);
    changed |= a ^ b;
    memcpy(to + i, is, 4);
  }
  return changed != 0;
}

int32_t itr_cast_row(const uint8_t *from, size_t from_len, uint32_t order, uint8_t *to, size_t to_len) {
  return row(from, order, to, (from_len < to_len ? from_len : to_len) / 4);
}

int64_t itr_cast_rows(itr_cast *c, uint32_t width, uint32_t height, const uint32_t *area, size_t area_len, uint32_t order,
                      uint8_t *picture, size_t picture_len, uint32_t *runs, size_t runs_cap) {
  if (area_len < 4 || runs_cap < 2 || width == 0 || height == 0) return 0;
  size_t w = width, h = height, x0 = area[0], y0 = area[1], x1 = area[2], y1 = area[3];
  if (x0 >= x1 || x1 > w || y1 > h || picture_len / 4 / w < h) return 0;
  int64_t count = 0;
  int is_running = 0;
  pthread_mutex_lock(&c->lock);
  size_t stride = c->stride > 0 ? c->stride : w * 4;
  if (c->pixels == NULL || stride < w * 4 || c->pixels_len / stride < h - 1 || c->pixels_len - stride * (h - 1) < w * 4) count = -1;
  for (size_t y = y0; count >= 0 && y < y1; y++) {
    if (!row(c->pixels + y * stride + x0 * 4, order, picture + (y * w + x0) * 4, x1 - x0)) {
      is_running = 0;
      continue;
    }
    if (!is_running && (size_t)count < runs_cap / 2) runs[2 * count++] = (uint32_t)y;
    runs[2 * count - 1] = (uint32_t)y + 1;
    is_running = 1;
  }
  pthread_mutex_unlock(&c->lock);
  return count;
}
