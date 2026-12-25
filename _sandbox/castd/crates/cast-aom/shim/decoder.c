#include "shim.h"

#include <stdlib.h>
#include <string.h>

#include <aom/aom_decoder.h>
#include <aom/aomdx.h>

struct cast_aom_decoder {
  aom_codec_ctx_t codec;
};

cast_aom_decoder *cast_aom_decoder_open(void) {
  cast_aom_decoder *decoder = calloc(1, sizeof *decoder);
  if (decoder == NULL) return NULL;
  aom_codec_dec_cfg_t config = {.threads = 1, .allow_lowbitdepth = 1};
  if (aom_codec_dec_init(&decoder->codec, aom_codec_av1_dx(), &config, 0) != AOM_CODEC_OK) {
    free(decoder);
    return NULL;
  }
  return decoder;
}

void cast_aom_decoder_close(cast_aom_decoder *decoder) {
  if (decoder == NULL) return;
  aom_codec_destroy(&decoder->codec);
  free(decoder);
}

int32_t cast_aom_decode(cast_aom_decoder *decoder, const uint8_t *data, size_t data_len, uint32_t width, uint32_t height,
                        uint8_t *out, size_t out_len) {
  if (width == 0 || height == 0 || out_len / 3 / width < height) return CAST_AOM_BAD_ARGUMENT;
  if (aom_codec_decode(&decoder->codec, data, data_len, NULL) != AOM_CODEC_OK) return CAST_AOM_REFUSED;
  aom_codec_iter_t at = NULL;
  const aom_image_t *image = aom_codec_get_frame(&decoder->codec, &at);
  if (image == NULL || image->fmt != AOM_IMG_FMT_I444 || image->d_w != width || image->d_h != height) return CAST_AOM_REFUSED;
  for (uint32_t row = 0; row < height; row++)
    for (int plane = 0; plane < 3; plane++, out += width)
      memcpy(out, image->planes[plane] + (size_t)row * (size_t)image->stride[plane], width);
  return 0;
}
