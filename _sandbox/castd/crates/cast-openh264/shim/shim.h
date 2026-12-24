// The whole C surface Blood sees of openh264: an encoder of one stripe of the screen, behind a handle Blood cannot look
// inside. What to ask of it, and when, is Blood's (src/encoder.blood).
//
// Every buffer comes with its length and is checked against the picture before openh264 reads it. A function that can
// fail answers what openh264 did, 0 for well.
#ifndef INTENTIC_CAST_OPENH264_H
#define INTENTIC_CAST_OPENH264_H
#include <stddef.h>
#include <stdint.h>

enum { CAST_OPENH264_BAD_ARGUMENT = -1 };

typedef struct {
  uint32_t width;
  uint32_t height;
  uint32_t fps;
  uint32_t threads;
  uint32_t bitrate;  // bits per second, the target and the most
  uint32_t least_qp;
  uint32_t most_qp;
  uint32_t reserved;
} cast_openh264_config;

// Where the planes of a picture begin in its buffer, and how far apart their rows are.
typedef struct {
  uint64_t y;
  uint64_t u;
  uint64_t v;
  uint64_t luma_stride;
  uint64_t chroma_stride;
} cast_openh264_planes;

typedef struct {
  uint64_t len;       // bytes cast_openh264_take has
  uint32_t keyframe;  // 1 for an IDR
  uint32_t reserved;
} cast_openh264_encoded;

typedef struct cast_openh264 cast_openh264;

// An encoder openh264 has made and not set up. NULL with `status` 0 when it made none and named no reason.
cast_openh264 *cast_openh264_create(int32_t *status);
void cast_openh264_destroy(cast_openh264 *coder);

// The steps of setting one up, in the order they are called in.
int32_t cast_openh264_quiet(cast_openh264 *coder);  // errors only in its log
int32_t cast_openh264_defaults(cast_openh264 *coder);
int32_t cast_openh264_initialize(cast_openh264 *coder, const cast_openh264_config *config);
int32_t cast_openh264_takes_i420(cast_openh264 *coder);
// The stream's SPS and PPS, which cast_openh264_take has then; their length goes to `len`.
int32_t cast_openh264_parameter_sets(cast_openh264 *coder, uint64_t *len);

// Between pictures. None of them starts an IDR.
int32_t cast_openh264_target(cast_openh264 *coder, int32_t bits_per_second);
int32_t cast_openh264_most(cast_openh264 *coder, uint32_t every_layer, int32_t bits_per_second);
int32_t cast_openh264_read_settings(cast_openh264 *coder);           // reads what the next one writes back
int32_t cast_openh264_write_qp(cast_openh264 *coder, int32_t qp);    // the QP while rate control is off
int32_t cast_openh264_rate_control(cast_openh264 *coder, uint32_t on);
int32_t cast_openh264_average_qp(cast_openh264 *coder, uint32_t *qp);  // of the picture encoded last

int32_t cast_openh264_force_idr(cast_openh264 *coder);
// CAST_OPENH264_BAD_ARGUMENT when a plane does not hold a picture of the encoder's size.
int32_t cast_openh264_encode(cast_openh264 *coder, const uint8_t *data, size_t data_len, const cast_openh264_planes *planes,
                             int64_t ts_ms, cast_openh264_encoded *encoded);
// Copies the NAL units of the last picture or parameter sets, Annex B, to `out` and answers their length; 0 when `out` is
// shorter than that. They are gone after the next call that makes some.
uint64_t cast_openh264_take(cast_openh264 *coder, uint8_t *out, size_t out_len);

// openh264's decoder, for the tests: what a viewer would show. In the archive (build.sh) rather than beside this file's
// other functions, so only a program that asks for it carries it.
typedef struct cast_openh264_decoder cast_openh264_decoder;
cast_openh264_decoder *cast_openh264_decoder_create(void);
void cast_openh264_decoder_destroy(cast_openh264_decoder *decoder);
// Decodes one access unit and copies the picture's planes to `out`, `width` x `height` of brightness, then U and V at
// half each way. 0 for well.
int32_t cast_openh264_decoder_decode(cast_openh264_decoder *decoder, const uint8_t *au, size_t au_len, uint32_t width,
                                     uint32_t height, uint8_t *out, size_t out_len);
#endif
