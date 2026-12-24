// The whole C surface Blood sees of libpulse-simple: one recording stream behind a handle Blood cannot look inside, and the
// library itself, opened by name at run time.
#ifndef INTENTIC_CAST_PULSE_H
#define INTENTIC_CAST_PULSE_H
#include <stddef.h>
#include <stdint.h>

typedef struct {
  uint32_t rate;
  uint32_t channels;
  uint32_t fragment;  // bytes the server hands over at once
  uint32_t held;      // bytes it holds while nobody reads, the oldest dropped past them
} cast_pulse_format;

// Opens the library `name` and finds the functions of <pulse/simple.h> in it, for every stream after: 0 for well, 1 when
// it did not open, 2 when it lacks one. What the loader said then goes to `why`, `why_used` bytes of it. It is never closed
// again; asking twice is cheap.
int32_t cast_pulse_load(const uint8_t *name, size_t name_len, uint8_t *why, size_t why_len, uint64_t *why_used);

// Starts recording signed 16-bit sound from the source named `source`, as the client `client`. NULL with PulseAudio's
// error in `error` (PA_ERR_INVALID for a name that holds a NUL byte, or before cast_pulse_load).
typedef struct cast_pulse_stream cast_pulse_stream;
cast_pulse_stream *cast_pulse_open(const uint8_t *source, size_t source_len, const uint8_t *client, size_t client_len,
                                   const cast_pulse_format *format, int32_t *error);
void cast_pulse_close(cast_pulse_stream *stream);

// Blocks until `pcm` is full: 0, or -1 with PulseAudio's error in `error`.
int32_t cast_pulse_read(cast_pulse_stream *stream, int16_t *pcm, size_t len, int32_t *error);
#endif
