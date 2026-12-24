#include "shim.h"

#include <codec_api.h>
#include <limits.h>
#include <stdlib.h>
#include <string.h>

struct cast_openh264 {
  ISVCEncoder *encoder;
  int width, height;
  SEncParamExt param;
  SFrameBSInfo info;
};

// The bytes of every NAL unit in `info`. openh264 lays a layer's units back to back in pBsBuf, their lengths in
// pNalLengthInByte.
static uint64_t length_of(const SFrameBSInfo *info) {
  uint64_t len = 0;
  for (int i = 0; i < info->iLayerNum && i < MAX_LAYER_NUM_OF_FRAME; i++) {
    const SLayerBSInfo *layer = &info->sLayerInfo[i];
    if (layer->pBsBuf == NULL || layer->pNalLengthInByte == NULL) continue;
    for (int n = 0; n < layer->iNalCount; n++)
      if (layer->pNalLengthInByte[n] > 0) len += (uint64_t)layer->pNalLengthInByte[n];
  }
  return len;
}

cast_openh264 *cast_openh264_create(int32_t *status) {
  cast_openh264 *coder = calloc(1, sizeof *coder);
  if (coder == NULL) {
    *status = cmMallocMemeError;
    return NULL;
  }
  *status = WelsCreateSVCEncoder(&coder->encoder);
  if (*status == 0 && coder->encoder != NULL) return coder;
  if (coder->encoder != NULL) WelsDestroySVCEncoder(coder->encoder);
  free(coder);
  return NULL;
}

void cast_openh264_destroy(cast_openh264 *coder) {
  if (coder == NULL) return;
  (*coder->encoder)->Uninitialize(coder->encoder);
  WelsDestroySVCEncoder(coder->encoder);
  free(coder);
}

int32_t cast_openh264_quiet(cast_openh264 *coder) {
  int level = WELS_LOG_ERROR;
  return (*coder->encoder)->SetOption(coder->encoder, ENCODER_OPTION_TRACE_LEVEL, &level);
}

int32_t cast_openh264_defaults(cast_openh264 *coder) {
  memset(&coder->param, 0, sizeof coder->param);
  return (*coder->encoder)->GetDefaultParams(coder->encoder, &coder->param);
}

int32_t cast_openh264_initialize(cast_openh264 *coder, const cast_openh264_config *config) {
  if (config->width == 0 || config->height == 0 || config->width > INT_MAX || config->height > INT_MAX ||
      config->bitrate > INT_MAX || config->threads == 0 || config->threads > 8)
    return CAST_OPENH264_BAD_ARGUMENT;
  coder->width = (int)config->width;
  coder->height = (int)config->height;
  SEncParamExt *p = &coder->param;
  p->iUsageType = SCREEN_CONTENT_REAL_TIME;
  p->iPicWidth = coder->width;
  p->iPicHeight = coder->height;
  p->iRCMode = RC_BITRATE_MODE;
  p->iTargetBitrate = (int)config->bitrate;
  p->iMaxBitrate = (int)config->bitrate;
  p->fMaxFrameRate = (float)config->fps;
  p->iTemporalLayerNum = 1;
  p->iSpatialLayerNum = 1;
  p->iComplexityMode = LOW_COMPLEXITY;
  p->uiIntraPeriod = 0;
  p->iNumRefFrame = 1;
  p->eSpsPpsIdStrategy = CONSTANT_ID;
  p->bEnableFrameSkip = false;
  p->bEnableSceneChangeDetect = false;
  // Neither is supported for screen content: openh264 turns them off itself, and says so.
  p->bEnableBackgroundDetection = false;
  p->bEnableAdaptiveQuant = false;
  p->bEnableDenoise = false;
  p->bEnableLongTermReference = false;
  p->iLoopFilterDisableIdc = 0;
  p->iMinQp = (int)config->least_qp;
  p->iMaxQp = (int)config->most_qp;
  p->iMultipleThreadIdc = (unsigned short)config->threads;
  SSpatialLayerConfig *layer = &p->sSpatialLayers[0];
  layer->iVideoWidth = coder->width;
  layer->iVideoHeight = coder->height;
  layer->fFrameRate = (float)config->fps;
  layer->iSpatialBitrate = (int)config->bitrate;
  layer->iMaxSpatialBitrate = (int)config->bitrate;
  layer->uiProfileIdc = PRO_BASELINE;
  layer->sSliceArgument.uiSliceMode = config->threads > 1 ? SM_FIXEDSLCNUM_SLICE : SM_SINGLE_SLICE;
  layer->sSliceArgument.uiSliceNum = config->threads;
  // What castd's other encoders say: sRGB content in BT.601 limited range, as cast.convert makes it.
  layer->bVideoSignalTypePresent = true;
  layer->uiVideoFormat = 5;
  layer->bFullRange = false;
  layer->bColorDescriptionPresent = true;
  layer->uiColorPrimaries = 1;
  layer->uiTransferCharacteristics = 13;
  layer->uiColorMatrix = 6;
  return (*coder->encoder)->InitializeExt(coder->encoder, p);
}

int32_t cast_openh264_takes_i420(cast_openh264 *coder) {
  int format = videoFormatI420;
  return (*coder->encoder)->SetOption(coder->encoder, ENCODER_OPTION_DATAFORMAT, &format);
}

int32_t cast_openh264_parameter_sets(cast_openh264 *coder, uint64_t *len) {
  int status = (*coder->encoder)->EncodeParameterSets(coder->encoder, &coder->info);
  *len = status == 0 ? length_of(&coder->info) : 0;
  return status;
}

int32_t cast_openh264_target(cast_openh264 *coder, int32_t bits_per_second) {
  SBitrateInfo info = {.iLayer = SPATIAL_LAYER_ALL, .iBitrate = bits_per_second};
  return (*coder->encoder)->SetOption(coder->encoder, ENCODER_OPTION_BITRATE, &info);
}

int32_t cast_openh264_most(cast_openh264 *coder, uint32_t every_layer, int32_t bits_per_second) {
  SBitrateInfo info = {.iLayer = every_layer ? SPATIAL_LAYER_ALL : SPATIAL_LAYER_0, .iBitrate = bits_per_second};
  return (*coder->encoder)->SetOption(coder->encoder, ENCODER_OPTION_MAX_BITRATE, &info);
}

int32_t cast_openh264_read_settings(cast_openh264 *coder) {
  memset(&coder->param, 0, sizeof coder->param);
  return (*coder->encoder)->GetOption(coder->encoder, ENCODER_OPTION_SVC_ENCODE_PARAM_EXT, &coder->param);
}

int32_t cast_openh264_write_qp(cast_openh264 *coder, int32_t qp) {
  coder->param.sSpatialLayers[0].iDLayerQp = qp;
  return (*coder->encoder)->SetOption(coder->encoder, ENCODER_OPTION_SVC_ENCODE_PARAM_EXT, &coder->param);
}

int32_t cast_openh264_rate_control(cast_openh264 *coder, uint32_t on) {
  int mode = on ? RC_BITRATE_MODE : RC_OFF_MODE;
  return (*coder->encoder)->SetOption(coder->encoder, ENCODER_OPTION_RC_MODE, &mode);
}

int32_t cast_openh264_average_qp(cast_openh264 *coder, uint32_t *qp) {
  SEncoderStatistics statistics = {0};
  int status = (*coder->encoder)->GetOption(coder->encoder, ENCODER_OPTION_GET_STATISTICS, &statistics);
  *qp = statistics.uiAverageFrameQP;
  return status;
}

int32_t cast_openh264_force_idr(cast_openh264 *coder) {
  // The function takes a layer too, which codec_api.h leaves out for C: called as declared, openh264 reads whatever the
  // register held. -1 is every layer, C++'s default.
  int (*force)(ISVCEncoder *, bool, int) =
      (int (*)(ISVCEncoder *, bool, int))(void (*)(void))(*coder->encoder)->ForceIntraFrame;
  return force(coder->encoder, true, -1);
}

// Whether `rows` rows of `row` bytes, `stride` apart, lie in a buffer of `len` bytes from `at` on.
static int holds(uint64_t len, uint64_t at, uint64_t stride, uint64_t row, uint64_t rows) {
  if (rows == 0 || row == 0 || stride < row || stride > INT_MAX || at > len || row > len - at) return 0;
  return rows - 1 <= (len - at - row) / stride;
}

int32_t cast_openh264_encode(cast_openh264 *coder, const uint8_t *data, size_t data_len, const cast_openh264_planes *planes,
                             int64_t ts_ms, cast_openh264_encoded *encoded) {
  memset(encoded, 0, sizeof *encoded);
  uint64_t width = (uint64_t)coder->width, height = (uint64_t)coder->height;
  // Of U and V openh264 reads half the picture each way, rounded down.
  if (!holds(data_len, planes->y, planes->luma_stride, width, height) ||
      !holds(data_len, planes->u, planes->chroma_stride, width / 2, height / 2) ||
      !holds(data_len, planes->v, planes->chroma_stride, width / 2, height / 2))
    return CAST_OPENH264_BAD_ARGUMENT;
  SSourcePicture picture = {
      .iColorFormat = videoFormatI420,
      .iStride = {(int)planes->luma_stride, (int)planes->chroma_stride, (int)planes->chroma_stride, 0},
      // openh264 only reads the source picture.
      .pData = {(unsigned char *)data + planes->y, (unsigned char *)data + planes->u, (unsigned char *)data + planes->v, NULL},
      .iPicWidth = coder->width,
      .iPicHeight = coder->height,
      .uiTimeStamp = ts_ms,
  };
  int status = (*coder->encoder)->EncodeFrame(coder->encoder, &picture, &coder->info);
  if (status != 0) return status;
  encoded->len = length_of(&coder->info);
  encoded->keyframe = coder->info.eFrameType == videoFrameTypeIDR;
  return 0;
}

uint64_t cast_openh264_take(cast_openh264 *coder, uint8_t *out, size_t out_len) {
  uint64_t len = length_of(&coder->info), at = 0;
  if (len > out_len) return 0;
  for (int i = 0; i < coder->info.iLayerNum && i < MAX_LAYER_NUM_OF_FRAME; i++) {
    const SLayerBSInfo *layer = &coder->info.sLayerInfo[i];
    if (layer->pBsBuf == NULL || layer->pNalLengthInByte == NULL) continue;
    uint64_t size = 0;
    for (int n = 0; n < layer->iNalCount; n++)
      if (layer->pNalLengthInByte[n] > 0) size += (uint64_t)layer->pNalLengthInByte[n];
    if (size > 0) memcpy(out + at, layer->pBsBuf, size);
    at += size;
  }
  return at;
}
