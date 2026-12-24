#pragma once

#include <poll.h>
#include <stddef.h>
#include <stdint.h>

// libpulse.so.0, as far as it is used. It is opened at run time, and a computer that builds remoted has no headers of it.
// These have not changed since PulseAudio 1.0: fields are only ever added behind the last.
typedef struct pa_mainloop pa_mainloop;
typedef struct pa_mainloop_api pa_mainloop_api;
typedef struct pa_context pa_context;
typedef struct pa_stream pa_stream;
typedef struct pa_operation pa_operation;
typedef struct pa_proplist pa_proplist;

typedef struct {
  int format;
  uint32_t rate;
  uint8_t channels;
} pa_sample_spec;

typedef struct {
  uint8_t channels;
  int map[32];
} pa_channel_map;

typedef struct {
  uint8_t channels;
  uint32_t values[32];
} pa_cvolume;

typedef struct {
  uint32_t maxlength, tlength, prebuf, minreq, fragsize;
} pa_buffer_attr;

typedef struct {
  const char *user_name, *host_name, *server_version, *server_name;
  pa_sample_spec sample_spec;
  const char *default_sink_name, *default_source_name;
} pa_server_info;

typedef struct {
  const char *name;
  uint32_t index;
  const char *description;
  pa_sample_spec sample_spec;
  pa_channel_map channel_map;
  uint32_t owner_module;
  pa_cvolume volume;
  int mute;
  uint32_t monitor_source;
  const char *monitor_source_name;
} pa_sink_info;

typedef struct {
  const char *name;
  uint32_t index;
  const char *description;
  pa_sample_spec sample_spec;
  pa_channel_map channel_map;
  uint32_t owner_module;
  pa_cvolume volume;
  int mute;
  uint32_t monitor_of_sink;
} pa_source_info;

typedef struct {
  uint32_t index;
  const char *name;
  uint32_t owner_module, client, sink;
  pa_sample_spec sample_spec;
  pa_channel_map channel_map;
  pa_cvolume volume;
  uint64_t buffer_usec, sink_usec;
  const char *resample_method, *driver;
  int mute;
  pa_proplist *proplist;
} pa_sink_input_info;

enum {
  PA_SAMPLE_S16LE = 3,
  PA_CONTEXT_READY = 4,
  PA_CONTEXT_FAILED = 5,
  PA_CONTEXT_TERMINATED = 6,
  PA_STREAM_READY = 2,
  PA_STREAM_FAILED = 3,
  PA_STREAM_TERMINATED = 4,
  PA_STREAM_DONT_MOVE = 0x0200,
  PA_STREAM_ADJUST_LATENCY = 0x2000,
  PA_OPERATION_RUNNING = 0,
  PA_SUBSCRIPTION_MASK_SERVER = 0x80,
};

typedef void (*pa_server_info_cb)(pa_context *, const pa_server_info *, void *);
typedef void (*pa_sink_info_cb)(pa_context *, const pa_sink_info *, int eol, void *);
typedef void (*pa_source_info_cb)(pa_context *, const pa_source_info *, int eol, void *);
typedef void (*pa_sink_input_info_cb)(pa_context *, const pa_sink_input_info *, int eol, void *);
typedef void (*pa_subscribe_cb)(pa_context *, int event, uint32_t index, void *);
typedef void (*pa_success_cb)(pa_context *, int success, void *);
typedef int (*pa_poll_func)(struct pollfd *, unsigned long count, int timeout, void *);

#define PULSE_FUNCTIONS(X)                                                                                  \
  X(pa_mainloop *, mainloop_new, (void))                                                                    \
  X(void, mainloop_free, (pa_mainloop *))                                                                   \
  X(pa_mainloop_api *, mainloop_get_api, (pa_mainloop *))                                                   \
  X(int, mainloop_prepare, (pa_mainloop *, int timeout))                                                    \
  X(int, mainloop_poll, (pa_mainloop *))                                                                    \
  X(int, mainloop_dispatch, (pa_mainloop *))                                                                \
  X(void, mainloop_set_poll_func, (pa_mainloop *, pa_poll_func, void *))                                    \
  X(pa_context *, context_new, (pa_mainloop_api *, const char *name))                                       \
  X(int, context_connect, (pa_context *, const char *server, int flags, const void *spawn))                 \
  X(void, context_disconnect, (pa_context *))                                                               \
  X(void, context_unref, (pa_context *))                                                                    \
  X(int, context_get_state, (const pa_context *))                                                           \
  X(int, context_errno, (const pa_context *))                                                               \
  X(pa_operation *, context_get_server_info, (pa_context *, pa_server_info_cb, void *))                     \
  X(pa_operation *, context_get_sink_info_list, (pa_context *, pa_sink_info_cb, void *))                    \
  X(pa_operation *, context_get_source_info_list, (pa_context *, pa_source_info_cb, void *))                \
  X(pa_operation *, context_get_sink_input_info_list, (pa_context *, pa_sink_input_info_cb, void *))        \
  X(void, context_set_subscribe_callback, (pa_context *, pa_subscribe_cb, void *))                          \
  X(pa_operation *, context_subscribe, (pa_context *, int mask, pa_success_cb, void *))                     \
  X(int, operation_get_state, (const pa_operation *))                                                       \
  X(void, operation_cancel, (pa_operation *))                                                               \
  X(void, operation_unref, (pa_operation *))                                                                \
  X(const char *, proplist_gets, (const pa_proplist *, const char *key))                                    \
  X(const char *, strerror, (int error))                                                                    \
  X(pa_stream *, stream_new, (pa_context *, const char *name, const pa_sample_spec *, const pa_channel_map *)) \
  X(int, stream_set_monitor_stream, (pa_stream *, uint32_t sink_input))                                     \
  X(int, stream_connect_record, (pa_stream *, const char *device, const pa_buffer_attr *, int flags))       \
  X(int, stream_get_state, (const pa_stream *))                                                             \
  X(int, stream_peek, (pa_stream *, const void **data, size_t *bytes))                                      \
  X(int, stream_drop, (pa_stream *))                                                                        \
  X(int, stream_disconnect, (pa_stream *))                                                                  \
  X(void, stream_unref, (pa_stream *))
