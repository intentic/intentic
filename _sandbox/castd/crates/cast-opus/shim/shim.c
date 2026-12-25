#include "shim.h"

#include <limits.h>
#include <opus.h>
#include <stdlib.h>

enum { RATE = 48000 };

struct cast_opus {
  OpusEncoder *encoder;
  uint32_t channels;
};

cast_opus *cast_opus_open(uint32_t channels, uint32_t application, int32_t bitrate, int32_t *status) {
  *status = OPUS_BAD_ARG;
  if (channels != 1 && channels != 2) return NULL;
  cast_opus *coder = malloc(sizeof *coder);
  *status = OPUS_ALLOC_FAIL;
  if (coder == NULL) return NULL;
  coder->channels = channels;
  coder->encoder = opus_encoder_create(RATE, (int)channels, (int)application, status);
  if (coder->encoder == NULL) {
    free(coder);
    return NULL;
  }
  // A bitrate libopus does not take leaves its own default.
  opus_encoder_ctl(coder->encoder, OPUS_SET_BITRATE(bitrate));
  opus_encoder_ctl(coder->encoder, OPUS_SET_COMPLEXITY(10));
  *status = OPUS_OK;
  return coder;
}

void cast_opus_set_bitrate(cast_opus *coder, int32_t bitrate) { opus_encoder_ctl(coder->encoder, OPUS_SET_BITRATE(bitrate)); }

void cast_opus_close(cast_opus *coder) {
  if (coder == NULL) return;
  opus_encoder_destroy(coder->encoder);
  free(coder);
}

int32_t cast_opus_encode(cast_opus *coder, const int16_t *pcm, size_t pcm_len, uint32_t frame, uint8_t *out, size_t out_len) {
  if (frame == 0 || frame > RATE || (uint64_t)frame * coder->channels > pcm_len) return OPUS_BAD_ARG;
  return opus_encode(coder->encoder, pcm, (int)frame, out, out_len > INT_MAX ? INT_MAX : (opus_int32)out_len);
}
