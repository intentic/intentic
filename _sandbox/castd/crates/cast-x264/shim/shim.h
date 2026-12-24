// The whole C surface Blood sees of x264: an encoder of one stripe of the screen, behind a handle Blood cannot look inside.
//
// Every buffer comes with its length and is checked against the picture before x264 reads it. A function that can fail
// answers 0 for well, else one of the reasons below.
#ifndef INTENTIC_CAST_X264_H
#define INTENTIC_CAST_X264_H
#include <stddef.h>
#include <stdint.h>

enum {
  CAST_X264_BAD_ARGUMENT = -1,
  CAST_X264_BAD_PRESET = -2,
  CAST_X264_REFUSED = -3,  // x264 did
};

typedef struct {
  uint32_t width;
  uint32_t height;
  uint32_t fps;
  uint32_t threads;      // more than one: that many slices, a thread each
  float crf;
  uint32_t max_kbps;     // 0 for no cap
  uint32_t buffer_kbit;  // the cap's VBV buffer
  uint32_t log;          // what x264 tells stderr: 0 warnings, 1 a summary too, 2 every frame
  uint32_t mb_info;      // 1 when encode may be given a map of unchanged macroblocks
  uint32_t reserved;
} cast_x264_config;

// Where the planes of a picture begin in its buffer, and how far apart their rows are.
typedef struct {
  uint64_t y;
  uint64_t u;
  uint64_t v;
  uint64_t luma_stride;
  uint64_t chroma_stride;
} cast_x264_planes;

typedef struct {
  uint64_t len;      // bytes cast_x264_take has
  int64_t pts;       // of the picture that came out
  uint32_t delayed;  // pictures x264 holds back
  uint32_t keyframe;
  int32_t qp;        // the QP the picture started at, -1 when x264 names none
  float crf_avg;     // the CRF it came out at
} cast_x264_encoded;

typedef struct cast_x264 cast_x264;

cast_x264 *cast_x264_open(const uint8_t *preset, size_t preset_len, const cast_x264_config *config, int32_t *status);
void cast_x264_close(cast_x264 *coder);

// The stream's SPS and PPS, which cast_x264_take has then: their length, 0 for none.
uint64_t cast_x264_headers(cast_x264 *coder);

// Quality and, when `max_kbps` is not 0, the cap and its buffer, from the next picture on. `fill` above 0 is how full the
// buffer is then, as a part of 1 (a patch of castd's); 0 leaves it as it is.
int32_t cast_x264_rate(cast_x264 *coder, float crf, uint32_t max_kbps, uint32_t buffer_kbit, float fill);

// `still` has a byte for each macroblock of the picture, 1 where nothing changed, or is empty.
int32_t cast_x264_encode(cast_x264 *coder, const uint8_t *data, size_t data_len, const cast_x264_planes *planes,
                         const uint8_t *still, size_t still_len, int64_t pts, uint32_t idr, cast_x264_encoded *encoded);
// Copies the NAL units of the last picture or headers, Annex B, to `out` and answers their length; 0 when `out` is
// shorter than that. They are gone after the next call that makes some.
uint64_t cast_x264_take(cast_x264 *coder, uint8_t *out, size_t out_len);
#endif
