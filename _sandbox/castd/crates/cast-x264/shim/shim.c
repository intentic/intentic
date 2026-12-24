#include "shim.h"

#include <limits.h>
#include <stdlib.h>
#include <string.h>

#include <x264.h>

struct cast_x264 {
  x264_t *encoder;
  x264_param_t param;
  uint64_t macroblocks;
  // What the last call that made some NAL units left, x264's until the next.
  const uint8_t *made;
  uint64_t made_len;
};

// x264's own limit (X264_THREAD_MAX), which its header does not tell.
enum { MOST_THREADS = 128 };

static int int_of(uint32_t value) { return value > INT_MAX ? INT_MAX : (int)value; }

// Whether x264 takes `config`, into `param`.
static int32_t set_up(x264_param_t *param, const char *preset, const cast_x264_config *config) {
  if (x264_param_default_preset(param, preset, "zerolatency") < 0) return CAST_X264_BAD_PRESET;
  param->i_width = (int)config->width;
  param->i_height = (int)config->height;
  param->i_csp = X264_CSP_I420;
  param->i_fps_num = config->fps;
  param->i_fps_den = 1;
  param->i_timebase_num = 1;
  param->i_timebase_den = 1000;
  // VFR input costs a frame of encoder delay (duration estimation).
  param->b_vfr_input = 0;
  param->i_threads = (int)config->threads;
  param->b_sliced_threads = config->threads > 1;
  param->i_slice_count = (int)config->threads;
  param->i_keyint_max = X264_KEYINT_MAX_INFINITE;
  param->i_keyint_min = 1;
  param->i_scenecut_threshold = 0;
  param->b_intra_refresh = 0;
  param->i_bframe = 0;
  param->b_annexb = 1;
  param->b_repeat_headers = 1;
  param->b_aud = 0;
  param->i_log_level = config->log == 0 ? X264_LOG_WARNING : config->log == 1 ? X264_LOG_INFO : X264_LOG_DEBUG;
  param->rc.i_rc_method = X264_RC_CRF;
  param->rc.f_rf_constant = config->crf;
  param->rc.i_lookahead = 0;
  // ultrafast's diamond search only follows motion of a few pixels, so a dragged window or a fast scroll would be coded as
  // new pixels every frame. UMH finds those shifts (a third of the bits for a window drag) for about the same CPU.
  param->analyse.i_me_method = X264_ME_UMH;
  param->analyse.i_me_range = 64;
  param->analyse.b_mb_info = config->mb_info != 0;
  param->i_sync_lookahead = 0;
  param->rc.b_mb_tree = 0;
  if (config->max_kbps > 0) {
    param->rc.i_vbv_max_bitrate = int_of(config->max_kbps);
    param->rc.i_vbv_buffer_size = int_of(config->buffer_kbit);
  }
  // sRGB content (BT.709 primaries, sRGB transfer) in BT.601 limited range, as cast.convert makes it.
  param->vui.i_colorprim = 1;
  param->vui.i_transfer = 13;  // IEC 61966-2-1: every capture path delivers sRGB
  param->vui.i_colmatrix = 6;
  param->vui.b_fullrange = 0;
  return x264_param_apply_profile(param, "high") < 0 ? CAST_X264_REFUSED : 0;
}

cast_x264 *cast_x264_open(const uint8_t *preset, size_t preset_len, const cast_x264_config *config, int32_t *status) {
  // x264's names are short ("ultrafast", or a digit).
  char name[32] = {0};
  if (preset_len == 0 || preset_len >= sizeof name || memchr(preset, 0, preset_len) != NULL) {
    *status = CAST_X264_BAD_PRESET;
    return NULL;
  }
  memcpy(name, preset, preset_len);
  if (config->width == 0 || config->height == 0 || config->width > INT_MAX / 2 || config->height > INT_MAX / 2 ||
      config->threads == 0 || config->threads > MOST_THREADS) {
    *status = CAST_X264_BAD_ARGUMENT;
    return NULL;
  }
  cast_x264 *coder = calloc(1, sizeof *coder);
  if (coder == NULL) {
    *status = CAST_X264_REFUSED;
    return NULL;
  }
  *status = set_up(&coder->param, name, config);
  if (*status == 0) {
    coder->encoder = x264_encoder_open(&coder->param);
    if (coder->encoder == NULL) *status = CAST_X264_REFUSED;
  }
  if (*status != 0) {
    free(coder);
    return NULL;
  }
  coder->macroblocks = (((uint64_t)config->width + 15) / 16) * (((uint64_t)config->height + 15) / 16);
  return coder;
}

void cast_x264_close(cast_x264 *coder) {
  if (coder == NULL) return;
  x264_encoder_close(coder->encoder);
  free(coder);
}

// Keeps what x264 made. The payloads of a call's NAL units lie back to back in memory, `size` bytes in all (x264.h).
static uint64_t keep(cast_x264 *coder, const x264_nal_t *nals, int count, int size) {
  int some = size > 0 && nals != NULL && count > 0;
  coder->made = some ? nals[0].p_payload : NULL;
  coder->made_len = some ? (uint64_t)size : 0;
  return coder->made_len;
}

uint64_t cast_x264_headers(cast_x264 *coder) {
  x264_nal_t *nals = NULL;
  int count = 0;
  int size = x264_encoder_headers(coder->encoder, &nals, &count);
  return keep(coder, nals, count, size);
}

int32_t cast_x264_rate(cast_x264 *coder, float crf, uint32_t max_kbps, uint32_t buffer_kbit, float fill) {
  coder->param.rc.f_rf_constant = crf;
  if (max_kbps > 0) {
    coder->param.rc.i_vbv_max_bitrate = int_of(max_kbps);
    coder->param.rc.i_vbv_buffer_size = buffer_kbit == 0 ? 1 : int_of(buffer_kbit);
    coder->param.rc.f_vbv_buffer_init = fill;
  }
  return x264_encoder_reconfig(coder->encoder, &coder->param) < 0 ? CAST_X264_REFUSED : 0;
}

// Whether `rows` rows of `row` bytes, `stride` apart, lie in a buffer of `len` bytes from `at` on.
static int holds(uint64_t len, uint64_t at, uint64_t stride, uint64_t row, uint64_t rows) {
  if (rows == 0 || row == 0 || stride < row || stride > INT_MAX || at > len || row > len - at) return 0;
  return rows - 1 <= (len - at - row) / stride;
}

int32_t cast_x264_encode(cast_x264 *coder, const uint8_t *data, size_t data_len, const cast_x264_planes *planes,
                         const uint8_t *still, size_t still_len, int64_t pts, uint32_t idr, cast_x264_encoded *encoded) {
  memset(encoded, 0, sizeof *encoded);
  uint64_t width = (uint64_t)coder->param.i_width, height = (uint64_t)coder->param.i_height;
  if (!holds(data_len, planes->y, planes->luma_stride, width, height) ||
      !holds(data_len, planes->u, planes->chroma_stride, (width + 1) / 2, (height + 1) / 2) ||
      !holds(data_len, planes->v, planes->chroma_stride, (width + 1) / 2, (height + 1) / 2) ||
      (still_len != 0 && still_len != coder->macroblocks))
    return CAST_X264_BAD_ARGUMENT;
  x264_picture_t in, out;
  x264_picture_init(&in);
  x264_picture_init(&out);
  in.img.i_csp = X264_CSP_I420;
  in.img.i_plane = 3;
  // x264 only reads the picture and, as long as it is not told to update it, the map.
  in.img.plane[0] = (uint8_t *)data + planes->y;
  in.img.plane[1] = (uint8_t *)data + planes->u;
  in.img.plane[2] = (uint8_t *)data + planes->v;
  in.img.i_stride[0] = (int)planes->luma_stride;
  in.img.i_stride[1] = in.img.i_stride[2] = (int)planes->chroma_stride;
  in.i_type = idr ? X264_TYPE_IDR : X264_TYPE_AUTO;
  in.i_pts = pts;
  in.prop.mb_info = still_len == 0 ? NULL : (uint8_t *)still;
  x264_nal_t *nals = NULL;
  int count = 0;
  int size = x264_encoder_encode(coder->encoder, &nals, &count, &in, &out);
  encoded->len = keep(coder, nals, count, size);
  if (size < 0) return CAST_X264_REFUSED;
  encoded->pts = out.i_pts;
  encoded->delayed = (uint32_t)x264_encoder_delayed_frames(coder->encoder);
  encoded->keyframe = out.b_keyframe != 0;
  // x264.h does not say it is an output, but x264 has filled it in for years and FFmpeg's wrapper reads it the same way.
  encoded->qp = out.i_qpplus1 > 0 ? out.i_qpplus1 - 1 : -1;
  encoded->crf_avg = (float)out.prop.f_crf_avg;
  return 0;
}

uint64_t cast_x264_take(cast_x264 *coder, uint8_t *out, size_t out_len) {
  if (coder->made_len == 0 || coder->made_len > out_len) return 0;
  memcpy(out, coder->made, coder->made_len);
  return coder->made_len;
}
