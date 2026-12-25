// The whole C surface Blood sees of libopus: encoders at 48 kHz behind handles Blood cannot look inside.
#ifndef INTENTIC_CAST_OPUS_H
#define INTENTIC_CAST_OPUS_H
#include <stddef.h>
#include <stdint.h>

typedef struct cast_opus cast_opus;

// An encoder of 1 or 2 channels for one of libopus's applications (OPUS_APPLICATION_*), at `bitrate` bits per second. NULL
// with libopus's error in `status`.
cast_opus *cast_opus_open(uint32_t channels, uint32_t application, int32_t bitrate, int32_t *status);
void cast_opus_close(cast_opus *coder);

// The bitrate of what is encoded from here on. One libopus does not take changes nothing.
void cast_opus_set_bitrate(cast_opus *coder, int32_t bitrate);

// Encodes `frame` samples per channel from `pcm`, interleaved, into `out`: the packet's length, or an error of libopus's
// below 0; OPUS_BAD_ARG when `pcm` is shorter than that.
int32_t cast_opus_encode(cast_opus *coder, const int16_t *pcm, size_t pcm_len, uint32_t frame, uint8_t *out, size_t out_len);

// For the tests: decodes one packet of `channels` into `pcm`, interleaved, with a decoder of its own; samples per channel, or
// an error below 0. In the archive (build.sh), so only a program that asks for it carries the decoder.
int32_t cast_opus_decode_once(uint32_t channels, const uint8_t *packet, size_t packet_len, int16_t *pcm, size_t pcm_len);
#endif
