#include "shim.h"

#include <codec_api.h>
#include <limits.h>
#include <stdlib.h>
#include <string.h>

struct cast_openh264_decoder {
  ISVCDecoder *decoder;
};

cast_openh264_decoder *cast_openh264_decoder_create(void) {
  cast_openh264_decoder *decoder = calloc(1, sizeof *decoder);
  if (decoder == NULL) return NULL;
  SDecodingParam param;
  memset(&param, 0, sizeof param);
  param.eEcActiveIdc = ERROR_CON_DISABLE;
  param.sVideoProperty.size = sizeof param.sVideoProperty;
  param.sVideoProperty.eVideoBsType = VIDEO_BITSTREAM_AVC;
  if (WelsCreateDecoder(&decoder->decoder) != 0 || decoder->decoder == NULL) {
    free(decoder);
    return NULL;
  }
  if ((*decoder->decoder)->Initialize(decoder->decoder, &param) != 0) {
    WelsDestroyDecoder(decoder->decoder);
    free(decoder);
    return NULL;
  }
  return decoder;
}

void cast_openh264_decoder_destroy(cast_openh264_decoder *decoder) {
  if (decoder == NULL) return;
  (*decoder->decoder)->Uninitialize(decoder->decoder);
  WelsDestroyDecoder(decoder->decoder);
  free(decoder);
}

int32_t cast_openh264_decoder_decode(cast_openh264_decoder *decoder, const uint8_t *au, size_t au_len, uint32_t width,
                                     uint32_t height, uint8_t *out, size_t out_len) {
  size_t half = (size_t)width / 2, luma = (size_t)width * height, chroma = half * (height / 2);
  if (au_len > INT_MAX || out_len < luma + 2 * chroma) return CAST_OPENH264_BAD_ARGUMENT;
  unsigned char *planes[3] = {NULL, NULL, NULL};
  SBufferInfo info;
  memset(&info, 0, sizeof info);
  DECODING_STATE state = (*decoder->decoder)->DecodeFrameNoDelay(decoder->decoder, au, (int)au_len, planes, &info);
  if (state != dsErrorFree) return (int32_t)state;
  const SSysMEMBuffer *buffer = &info.UsrData.sSystemBuffer;
  if (info.iBufferStatus != 1 || planes[0] == NULL || buffer->iWidth < (int)width || buffer->iHeight < (int)height)
    return CAST_OPENH264_BAD_ARGUMENT;
  for (uint32_t row = 0; row < height; row++) memcpy(out + row * (size_t)width, planes[0] + row * (ptrdiff_t)buffer->iStride[0], width);
  for (int plane = 1; plane < 3; plane++)
    for (uint32_t row = 0; row < height / 2; row++)
      memcpy(out + luma + (plane - 1) * chroma + row * half, planes[plane] + row * (ptrdiff_t)buffer->iStride[1], half);
  return 0;
}
