#pragma once

#include <stddef.h>
#include <stdint.h>

// One connection to the sound server of the person's session: PulseAudio, or PipeWire's server that answers the same.
// One thread at a time uses it, and no call waits: `itr_pulse_step` does what there is to do, and `itr_pulse_fd` is ready
// to read when there is more.
typedef struct itr_pulse itr_pulse;

// What is recorded, and how.
typedef struct {
  uint32_t rate;
  uint32_t channels;
  // The bytes handed over at a time, and what the server holds while nobody reads.
  uint32_t fragment;
  uint32_t held;
  // The sink input that alone is heard. UINT32_MAX: everything on the source.
  uint32_t program;
  // The source is the default output's monitor (1) or the default source (2), and is given up once that is another one.
  uint32_t follows;
} itr_pulse_format;

// Opens libpulse. 0, or 1 and why not.
int32_t itr_pulse_load(const uint8_t *name, size_t name_len, uint8_t *why, size_t why_len, uint64_t *why_used);
// Starts to connect as `client`, to the server libpulse finds unless one is named.
itr_pulse *itr_pulse_connect(const uint8_t *client, size_t client_len, const uint8_t *server, size_t server_len);
int32_t itr_pulse_fd(itr_pulse *at);
// Goes on with what was begun last. 1 when that is done, 0 when it is not yet, -1 when it failed, and why. `pause` is after
// how many milliseconds there is something to do whatever comes.
int32_t itr_pulse_step(itr_pulse *at, uint32_t *pause, uint8_t *why, size_t why_len, uint64_t *why_used);
// Asks what the server knows. `what`: 1 the defaults, the sinks and the sources, 2 the programs playing sound.
void itr_pulse_ask(itr_pulse *at, uint32_t what);
// What it answered, a record each (see `remoted.audio.pulse`): how many bytes, of which `out` gets as many as fit.
uint64_t itr_pulse_answer(itr_pulse *at, uint8_t *out, size_t out_len);
// Starts to record `source`. `expected` is the default sink's or source's name it stands for.
void itr_pulse_record(itr_pulse *at, const uint8_t *source, size_t source_len, const uint8_t *expected, size_t expected_len,
                      const itr_pulse_format *format);
// 1 when `pcm` is filled, 0 when there is not enough yet, -1 when the recording ended, and why, -2 when the default is another
// one now. `pcm` is as long every time.
int32_t itr_pulse_read(itr_pulse *at, int16_t *pcm, size_t pcm_len, uint8_t *why, size_t why_len, uint64_t *why_used);
void itr_pulse_close(itr_pulse *at);
