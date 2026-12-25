// The whole C surface Blood sees of libaom: an AV1 encoder of the screen in full colour, behind a handle Blood cannot look
// inside, and a decoder for the tests to look at what it made.
//
// Every buffer comes with its length and is checked against the picture before libaom reads it. A function that can fail
// answers 0 for well, else one of the reasons below.
#ifndef INTENTIC_CAST_AOM_H
#define INTENTIC_CAST_AOM_H
#include <stddef.h>
#include <stdint.h>

enum {
  CAST_AOM_BAD_ARGUMENT = -1,
  CAST_AOM_REFUSED = -2,  // libaom did
};

typedef struct {
  uint32_t width;
  uint32_t height;
  uint32_t fps;
  uint32_t threads;
  uint32_t max_kbps;  // about what the pictures come to, which some of libaom's shortcuts look at
} cast_aom_config;

// Where the planes of a picture begin in its buffer, all of them `width` by `height`, and how far apart their rows are.
typedef struct {
  uint64_t y;
  uint64_t u;
  uint64_t v;
  uint64_t stride;
} cast_aom_planes;

typedef struct {
  uint64_t len;  // bytes cast_aom_take has
  uint32_t keyframe;
  uint32_t reserved;
} cast_aom_encoded;

typedef struct cast_aom cast_aom;

// NULL with the reason in `status` for a configuration libaom does not take.
cast_aom *cast_aom_open(const cast_aom_config *config, int32_t *status);
void cast_aom_close(cast_aom *coder);
// Makes the sequence header, for cast_aom_take, and answers its length.
uint64_t cast_aom_headers(cast_aom *coder);
// Encodes the picture `planes` describes in `data` at `quantizer` (0, the finest, to 63), as a keyframe when `key`. `still`
// has a byte for each 16x16 block, 1 for one to leave as it is, or is empty. `pts` is in ms and only ever rises.
int32_t cast_aom_encode(cast_aom *coder, const uint8_t *data, size_t data_len, const cast_aom_planes *planes,
                        const uint8_t *still, size_t still_len, int64_t pts, uint32_t quantizer, uint32_t key,
                        cast_aom_encoded *encoded);
// Copies the OBUs of the last picture or headers to `out` and answers their length; 0 when `out` is shorter than that. They
// are gone after the next call that makes some.
uint64_t cast_aom_take(cast_aom *coder, uint8_t *out, size_t out_len);

typedef struct cast_aom_decoder cast_aom_decoder;

cast_aom_decoder *cast_aom_decoder_open(void);
void cast_aom_decoder_close(cast_aom_decoder *decoder);
// Decodes a picture's OBUs into `out`, as cast.frame.I444 lays it out: rows of `width` bytes each of Y, U and V.
int32_t cast_aom_decode(cast_aom_decoder *decoder, const uint8_t *data, size_t data_len, uint32_t width, uint32_t height,
                        uint8_t *out, size_t out_len);
#endif
