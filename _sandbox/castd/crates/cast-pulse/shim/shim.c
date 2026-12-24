#include "shim.h"

#include <dlfcn.h>
#include <stdatomic.h>
#include <stdlib.h>
#include <string.h>

// <pulse/simple.h>, as far as it is used: the version every distribution has shipped since PulseAudio 0.9.
typedef struct {
  int format;
  uint32_t rate;
  uint8_t channels;
} pa_sample_spec;
typedef struct {
  uint32_t maxlength, tlength, prebuf, minreq, fragsize;
} pa_buffer_attr;
typedef struct pa_simple pa_simple;
enum { PA_SAMPLE_S16LE = 3, PA_STREAM_RECORD = 2, PA_ERR_INVALID = 3 };

typedef pa_simple *(*simple_new)(const char *server, const char *name, int direction, const char *device,
                                 const char *stream, const pa_sample_spec *spec, const void *map,
                                 const pa_buffer_attr *attr, int *error);
typedef int (*simple_read)(pa_simple *stream, void *data, size_t bytes, int *error);
typedef void (*simple_free)(pa_simple *stream);

// A stream keeps the functions of the library it was made by.
struct cast_pulse_stream {
  pa_simple *simple;
  simple_read read;
  simple_free free;
};

static _Atomic(void *) library;

static void say(const char *text, uint8_t *why, size_t why_len, uint64_t *why_used) {
  size_t len = text == NULL ? 0 : strlen(text);
  if (len > why_len) len = why_len;
  if (len > 0) memcpy(why, text, len);
  *why_used = len;
}

// A copy of `text` that ends in a NUL byte; NULL when it holds one.
static char *c_string(const uint8_t *text, size_t len) {
  if (len > 0 && memchr(text, 0, len) != NULL) return NULL;
  char *copy = malloc(len + 1);
  if (copy == NULL) return NULL;
  if (len > 0) memcpy(copy, text, len);
  copy[len] = 0;
  return copy;
}

int32_t cast_pulse_load(const uint8_t *name, size_t name_len, uint8_t *why, size_t why_len, uint64_t *why_used) {
  static const char *const needed[] = {"pa_simple_new", "pa_simple_read", "pa_simple_free"};
  *why_used = 0;
  char *file = c_string(name, name_len);
  if (file == NULL) return 1;
  void *opened = dlopen(file, RTLD_LAZY | RTLD_LOCAL);
  free(file);
  if (opened == NULL) {
    say(dlerror(), why, why_len, why_used);
    return 1;
  }
  for (size_t i = 0; i < sizeof needed / sizeof *needed; i++) {
    if (dlsym(opened, needed[i]) != NULL) continue;
    say(dlerror(), why, why_len, why_used);
    dlclose(opened);
    return 2;
  }
  // The first one stays, with the reference it has; another reference to the same is given back.
  void *none = NULL;
  if (!atomic_compare_exchange_strong(&library, &none, opened)) dlclose(opened);
  return 0;
}

cast_pulse_stream *cast_pulse_open(const uint8_t *source, size_t source_len, const uint8_t *client, size_t client_len,
                                   const cast_pulse_format *format, int32_t *error) {
  *error = PA_ERR_INVALID;
  void *opened = atomic_load(&library);
  if (opened == NULL || format->channels == 0 || format->channels > 32) return NULL;
  simple_new new = (simple_new)dlsym(opened, "pa_simple_new");
  char *device = c_string(source, source_len), *name = c_string(client, client_len);
  cast_pulse_stream *stream = malloc(sizeof *stream);
  if (device != NULL && name != NULL && stream != NULL) {
    stream->read = (simple_read)dlsym(opened, "pa_simple_read");
    stream->free = (simple_free)dlsym(opened, "pa_simple_free");
    pa_sample_spec spec = {.format = PA_SAMPLE_S16LE, .rate = format->rate, .channels = (uint8_t)format->channels};
    pa_buffer_attr attr = {.maxlength = format->held,
                           .tlength = UINT32_MAX,
                           .prebuf = UINT32_MAX,
                           .minreq = UINT32_MAX,
                           .fragsize = format->fragment};
    int failed = 0;
    stream->simple = new(NULL, name, PA_STREAM_RECORD, device, name, &spec, NULL, &attr, &failed);
    *error = failed;
    if (stream->simple == NULL) {
      free(stream);
      stream = NULL;
    }
  } else {
    free(stream);
    stream = NULL;
  }
  free(device);
  free(name);
  return stream;
}

void cast_pulse_close(cast_pulse_stream *stream) {
  if (stream == NULL) return;
  stream->free(stream->simple);
  free(stream);
}

int32_t cast_pulse_read(cast_pulse_stream *stream, int16_t *pcm, size_t len, int32_t *error) {
  *error = 0;
  return stream->read(stream->simple, pcm, len * sizeof *pcm, error) < 0 ? -1 : 0;
}
