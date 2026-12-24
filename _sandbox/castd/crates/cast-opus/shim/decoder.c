#include "shim.h"

#include <limits.h>
#include <opus.h>

int32_t cast_opus_decode_once(uint32_t channels, const uint8_t *packet, size_t packet_len, int16_t *pcm, size_t pcm_len) {
  if ((channels != 1 && channels != 2) || packet_len > INT_MAX || pcm_len > INT_MAX) return OPUS_BAD_ARG;
  int status = OPUS_ALLOC_FAIL;
  OpusDecoder *decoder = opus_decoder_create(48000, (int)channels, &status);
  if (decoder == NULL) return status;
  int samples = opus_decode(decoder, packet, (opus_int32)packet_len, pcm, (int)(pcm_len / channels), 0);
  opus_decoder_destroy(decoder);
  return samples;
}
