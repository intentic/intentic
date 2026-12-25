#include "shim.h"

#include <limits.h>
#include <stdlib.h>
#include <string.h>

#include <aom/aom_encoder.h>
#include <aom/aomcx.h>

struct cast_aom {
  aom_codec_ctx_t codec;
  uint32_t width;
  uint32_t height;
  // The 16x16 blocks, and libaom's map of them: 1 for one to encode, where Blood's says 1 for one to leave.
  uint32_t columns;
  uint32_t rows;
  uint8_t *active;
  int64_t pts;
  // What the last call that made some units left, libaom's until the next, and the headers when they are this one's to free.
  const uint8_t *made;
  uint64_t made_len;
  aom_fixed_buf_t *headers;
};

// AV1's own limits (a side takes 16 bits), and libaom's most threads.
enum { MOST_SIDE = 65535, MOST_THREADS = 64 };

// Times are in ms, and every picture is said to last as long: libaom's rate control, which would use it, is off.
enum { PICTURE_MS = 16 };

// cpu-used 10 of libaom's 7 to 12 for live streams: 9 takes a quarter longer for a few percent fewer bits, and 11 spends a
// third more bits on a game.
enum { SPEED = 10 };

static int set_controls(aom_codec_ctx_t *codec) {
  struct {
    int id, value;
  } const all[] = {
      {AOME_SET_CPUUSED, SPEED},
      // Text and flat colour: palettes, and motion search that finds a scroll however far it went. A game or a film loses
      // half a dB against libaom's default.
      {AV1E_SET_TUNE_CONTENT, AOM_CONTENT_SCREEN},
      {AV1E_SET_ENABLE_PALETTE, 1},
      // Copies from elsewhere in a keyframe halve it, and take 100 ms of one thread at 1080p to find.
      {AV1E_SET_ENABLE_INTRABC, 0},
      {AV1E_SET_ROW_MT, 1},
      {AV1E_SET_TILE_COLUMNS, 2},
      {AV1E_SET_TILE_ROWS, 0},
      {AV1E_SET_AQ_MODE, 0},
      {AV1E_SET_DELTAQ_MODE, 0},
      {AV1E_SET_ENABLE_CDEF, 1},
      // Tools a live encoder has no time for; WebRTC's turns the same ones off.
      {AV1E_SET_ENABLE_RESTORATION, 0},
      {AV1E_SET_ENABLE_OBMC, 0},
      {AV1E_SET_ENABLE_GLOBAL_MOTION, 0},
      {AV1E_SET_ENABLE_WARPED_MOTION, 0},
      {AV1E_SET_ENABLE_REF_FRAME_MVS, 0},
      {AV1E_SET_ENABLE_ORDER_HINT, 0},
      {AV1E_SET_ENABLE_CFL_INTRA, 0},
      {AV1E_SET_ENABLE_SMOOTH_INTRA, 0},
      {AV1E_SET_ENABLE_ANGLE_DELTA, 0},
      {AV1E_SET_ENABLE_FILTER_INTRA, 0},
      {AV1E_SET_INTRA_DEFAULT_TX_ONLY, 1},
      {AV1E_SET_CDF_UPDATE_MODE, 1},
      {AV1E_SET_COEFF_COST_UPD_FREQ, 3},
      {AV1E_SET_MODE_COST_UPD_FREQ, 3},
      {AV1E_SET_MV_COST_UPD_FREQ, 3},
      // sRGB content (BT.709 primaries, sRGB transfer) in BT.601 full range, as cast.convert makes it.
      {AV1E_SET_COLOR_RANGE, AOM_CR_FULL_RANGE},
      {AV1E_SET_COLOR_PRIMARIES, AOM_CICP_CP_BT_709},
      {AV1E_SET_TRANSFER_CHARACTERISTICS, AOM_CICP_TC_SRGB},
      {AV1E_SET_MATRIX_COEFFICIENTS, AOM_CICP_MC_BT_601},
  };
  for (size_t i = 0; i < sizeof all / sizeof *all; i++)
    if (aom_codec_control(codec, all[i].id, all[i].value) != AOM_CODEC_OK) return 0;
  return 1;
}

static int32_t start(aom_codec_ctx_t *codec, const cast_aom_config *config) {
  aom_codec_iface_t *av1 = aom_codec_av1_cx();
  aom_codec_enc_cfg_t cfg;
  if (aom_codec_enc_config_default(av1, &cfg, AOM_USAGE_REALTIME) != AOM_CODEC_OK) return CAST_AOM_REFUSED;
  cfg.g_profile = 1;  // High: 4:4:4
  cfg.g_w = config->width;
  cfg.g_h = config->height;
  cfg.g_threads = config->threads;
  cfg.g_timebase.num = 1;
  cfg.g_timebase.den = 1000;
  cfg.g_lag_in_frames = 0;
  cfg.g_pass = AOM_RC_ONE_PASS;
  // Each picture says its own quantizer (AV1E_SET_QUANTIZER_ONE_PASS), which goes around libaom's rate control.
  cfg.rc_end_usage = AOM_CBR;
  cfg.rc_target_bitrate = config->max_kbps == 0 ? 30000 : config->max_kbps;
  cfg.rc_dropframe_thresh = 0;
  cfg.rc_resize_mode = 0;
  cfg.kf_mode = AOM_KF_DISABLED;
  if (aom_codec_enc_init(codec, av1, &cfg, 0) != AOM_CODEC_OK) return CAST_AOM_REFUSED;
  if (set_controls(codec)) return 0;
  aom_codec_destroy(codec);
  return CAST_AOM_REFUSED;
}

cast_aom *cast_aom_open(const cast_aom_config *config, int32_t *status) {
  *status = CAST_AOM_BAD_ARGUMENT;
  if (config->width == 0 || config->height == 0 || config->width > MOST_SIDE || config->height > MOST_SIDE ||
      config->threads == 0 || config->threads > MOST_THREADS || config->fps == 0 || config->max_kbps > INT_MAX / 1000)
    return NULL;
  *status = CAST_AOM_REFUSED;
  cast_aom *coder = calloc(1, sizeof *coder);
  if (coder == NULL) return NULL;
  coder->width = config->width;
  coder->height = config->height;
  coder->columns = (config->width + 15) / 16;
  coder->rows = (config->height + 15) / 16;
  coder->pts = -1;
  coder->active = malloc((size_t)coder->columns * coder->rows);
  if (coder->active != NULL) *status = start(&coder->codec, config);
  if (*status == 0) return coder;
  free(coder->active);
  free(coder);
  return NULL;
}

// Forgets what the last call made.
static void forget(cast_aom *coder) {
  if (coder->headers != NULL) {
    free(coder->headers->buf);
    free(coder->headers);
  }
  coder->headers = NULL;
  coder->made = NULL;
  coder->made_len = 0;
}

void cast_aom_close(cast_aom *coder) {
  if (coder == NULL) return;
  forget(coder);
  aom_codec_destroy(&coder->codec);
  free(coder->active);
  free(coder);
}

uint64_t cast_aom_headers(cast_aom *coder) {
  forget(coder);
  coder->headers = aom_codec_get_global_headers(&coder->codec);
  if (coder->headers == NULL) return 0;
  coder->made = coder->headers->buf;
  coder->made_len = coder->headers->sz;
  return coder->made_len;
}

// Whether `rows` rows of `row` bytes, `stride` apart, lie in a buffer of `len` bytes from `at` on.
static int holds(uint64_t len, uint64_t at, uint64_t stride, uint64_t row, uint64_t rows) {
  if (stride < row || stride > INT_MAX || at > len || row > len - at) return 0;
  return rows - 1 <= (len - at - row) / stride;
}

// Tells libaom which blocks to leave. A map that leaves none is no map: libaom then looks at every block itself.
static aom_codec_err_t set_map(cast_aom *coder, const uint8_t *still, size_t still_len) {
  int leaves = 0;
  for (size_t i = 0; i < still_len; i++) {
    coder->active[i] = still[i] == 0;
    leaves |= still[i] != 0;
  }
  aom_active_map_t map = {leaves ? coder->active : NULL, coder->rows, coder->columns};
  return aom_codec_control(&coder->codec, AOME_SET_ACTIVEMAP, &map);
}

int32_t cast_aom_encode(cast_aom *coder, const uint8_t *data, size_t data_len, const cast_aom_planes *planes,
                        const uint8_t *still, size_t still_len, int64_t pts, uint32_t quantizer, uint32_t key,
                        cast_aom_encoded *encoded) {
  memset(encoded, 0, sizeof *encoded);
  forget(coder);
  if (!holds(data_len, planes->y, planes->stride, coder->width, coder->height) ||
      !holds(data_len, planes->u, planes->stride, coder->width, coder->height) ||
      !holds(data_len, planes->v, planes->stride, coder->width, coder->height) ||
      (still_len != 0 && still_len != (size_t)coder->columns * coder->rows) || quantizer > 63 || pts <= coder->pts ||
      pts > INT64_MAX / 100000)
    return CAST_AOM_BAD_ARGUMENT;
  coder->pts = pts;
  aom_image_t image;
  // libaom only reads the picture.
  if (aom_img_wrap(&image, AOM_IMG_FMT_I444, coder->width, coder->height, 1, (uint8_t *)data) == NULL) return CAST_AOM_REFUSED;
  image.planes[AOM_PLANE_Y] = (uint8_t *)data + planes->y;
  image.planes[AOM_PLANE_U] = (uint8_t *)data + planes->u;
  image.planes[AOM_PLANE_V] = (uint8_t *)data + planes->v;
  image.stride[AOM_PLANE_Y] = image.stride[AOM_PLANE_U] = image.stride[AOM_PLANE_V] = (int)planes->stride;
  image.range = AOM_CR_FULL_RANGE;
  if (set_map(coder, still, still_len) != AOM_CODEC_OK ||
      aom_codec_control(&coder->codec, AV1E_SET_QUANTIZER_ONE_PASS, (int)quantizer) != AOM_CODEC_OK ||
      aom_codec_encode(&coder->codec, &image, pts, PICTURE_MS, key ? AOM_EFLAG_FORCE_KF : 0) != AOM_CODEC_OK)
    return CAST_AOM_REFUSED;
  aom_codec_iter_t at = NULL;
  const aom_codec_cx_pkt_t *packet;
  while ((packet = aom_codec_get_cx_data(&coder->codec, &at)) != NULL) {
    if (packet->kind != AOM_CODEC_CX_FRAME_PKT) continue;
    // One packet a picture, which nothing here splits.
    if (coder->made != NULL) return CAST_AOM_REFUSED;
    coder->made = packet->data.frame.buf;
    coder->made_len = packet->data.frame.sz;
    encoded->keyframe = (packet->data.frame.flags & AOM_FRAME_IS_KEY) != 0;
  }
  encoded->len = coder->made_len;
  return coder->made_len > 0 ? 0 : CAST_AOM_REFUSED;
}

uint64_t cast_aom_take(cast_aom *coder, uint8_t *out, size_t out_len) {
  if (coder->made_len == 0 || coder->made_len > out_len) return 0;
  memcpy(out, coder->made, coder->made_len);
  return coder->made_len;
}
