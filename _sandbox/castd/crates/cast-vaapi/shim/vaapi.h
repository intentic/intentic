// The whole C surface Blood sees of VA-API: an H.264 encoder and a video processor on a GPU's render node, through the
// libva.so.2 and libva-drm.so.2 of the machine, which are opened here at run time. Nothing of libva's is linked.
//
// A pointer returned here is a handle Blood cannot look inside. Every buffer comes with its length, every function checks
// what it is given, and a refusal fills in an itv_fault, whose text is Blood's to write. What to encode with which numbers
// is Blood's too: this file only puts them where libva wants them.
#ifndef INTENTIC_VAAPI_SHIM_H
#define INTENTIC_VAAPI_SHIM_H
#include <stddef.h>
#include <stdint.h>

typedef struct itv_library itv_library;
typedef struct itv_display itv_display;
typedef struct itv_encoder itv_encoder;

// Which call failed. The order is Blood's too (cast.vaapi's driver.blood).
enum {
  ITV_STEP_LIBVA = 1,       // libva.so.2 did not open
  ITV_STEP_LIBVA_DRM,       // libva-drm.so.2 did not open
  ITV_STEP_SYMBOL,          // one of them lacks a function: `why` is "name: the loader's words"
  ITV_STEP_NODE,            // the render node did not open: `code` is the errno
  ITV_STEP_DISPLAY,         // vaGetDisplayDRM gave none
  ITV_STEP_INITIALIZE,      // `code` is a VAStatus from here on
  ITV_STEP_CREATE_CONFIG,
  ITV_STEP_CREATE_SURFACES,
  ITV_STEP_CREATE_CONTEXT,
  ITV_STEP_CREATE_BUFFER,
  ITV_STEP_CREATE_IMAGE,
  ITV_STEP_MAP_BUFFER,
  ITV_STEP_UNMAP_BUFFER,
  ITV_STEP_PUT_IMAGE,
  ITV_STEP_BEGIN_PICTURE,
  ITV_STEP_RENDER_PICTURE,
  ITV_STEP_END_PICTURE,
  ITV_STEP_SYNC_SURFACE,
  ITV_STEP_PICTURE_SIZE,    // the picture given is smaller than the encoder's
};

typedef struct {
  int32_t step;
  int32_t code;
  uint8_t why[504];  // the words of the loader, the system or libva for it, NUL-terminated; empty when they have none
} itv_fault;

// Opens libva, once per process: it is never closed.
itv_library *itv_load(itv_fault *fault);

// Opens the render node at `path` (NUL-terminated).
itv_display *itv_display_open(const itv_library *library, const uint8_t *path, size_t path_size, itv_fault *fault);
// Starts libva on it with the driver libva picks, or the one named `driver` (NUL-terminated) when that is not empty. 0 on
// success, as every int32_t function below that does not say otherwise. One that failed can be tried again.
int32_t itv_display_start(itv_display *display, const uint8_t *driver, size_t driver_size, itv_fault *fault);
void itv_display_close(itv_display *display);
// The driver's name for itself, NUL-terminated; empty when it has none.
void itv_display_vendor(const itv_display *display, uint8_t *out, size_t size);
// The entry points the driver has for a VAProfile: how many of `out` were filled.
int32_t itv_display_entrypoints(const itv_display *display, int32_t profile, int32_t *out, size_t room);
// A configuration attribute (a VAConfigAttribType): 1 and `value`, or 0 when the driver does not say.
int32_t itv_display_attribute(const itv_display *display, int32_t profile, int32_t entrypoint, int32_t kind,
                              uint32_t *value);
// Takes what libva and the driver had to say since the last call, a message a line: the bytes written. Past a few
// kilobytes the rest is dropped.
size_t itv_display_messages(itv_display *display, uint8_t *out, size_t size);

typedef struct {
  int32_t profile;
  int32_t entrypoint;
  uint32_t rate_control;  // one VA_RC_* bit
  uint32_t packed;        // 1: the SPS and PPS are handed over with each IDR
  uint32_t mb_width;      // the coded size, in macroblocks
  uint32_t mb_height;
  uint32_t coded_size;    // bytes of the largest access unit
  uint32_t level_idc;
  uint32_t crop_right;    // in units of 2 pixels
  uint32_t crop_bottom;
  uint32_t fps;
  uint32_t gop;           // pictures from an IDR to the one the driver would make by itself
  uint32_t log2_max_frame_num;
  uint32_t cabac;
  uint32_t transform_8x8;
  uint32_t pic_init_qp;
} itv_setup;

// An encoder with one NV12 surface pictures are put into and two for the reconstructed ones.
itv_encoder *itv_encoder_open(itv_display *display, const itv_setup *setup, itv_fault *fault);
// Gives it the driver's video processor, which makes the NV12 out of BGRX pictures of `width` x `height`.
int32_t itv_encoder_convert(itv_encoder *encoder, uint32_t width, uint32_t height, itv_fault *fault);
void itv_encoder_close(itv_encoder *encoder);

// Where a 4:2:0 picture's planes begin in a buffer, and the bytes from one row to the next.
typedef struct {
  uint64_t y;
  uint64_t u;
  uint64_t v;
  uint64_t stride_y;
  uint64_t stride_uv;
} itv_planes;

// Puts a 4:2:0 picture of `width` x `height`, both even, into the input surface.
int32_t itv_encoder_upload_i420(itv_encoder *encoder, const uint8_t *data, size_t size, const itv_planes *planes,
                                uint32_t width, uint32_t height, itv_fault *fault);
// Has the video processor put a BGRX picture into it: rows of `stride` bytes from `at` on, of the converter's size.
int32_t itv_encoder_upload_bgrx(itv_encoder *encoder, const uint8_t *data, size_t size, uint64_t at, uint64_t stride,
                                itv_fault *fault);

typedef struct {
  uint32_t idr;
  uint32_t send_rate;   // 1: bps, buffer_bits and min_qp are new
  uint32_t current;     // which of the two reconstructed pictures this one becomes; a P picture predicts from the other
  uint32_t frame_num;
  uint32_t previous_frame_num;
  int32_t order;        // its picture order count; the picture before has two less
  uint32_t idr_pic_id;
  uint32_t bps;
  uint32_t buffer_bits;  // starts full
  uint32_t min_qp;
} itv_picture;

// Encodes the input surface: `coded` is the access unit's size. It stays with the driver until itv_encoder_take, which
// must follow. `headers`, the SPS and PPS in Annex B, go to the driver with an IDR when the encoder is packed.
int32_t itv_encoder_encode(itv_encoder *encoder, const itv_picture *picture, const uint8_t *headers, size_t headers_size,
                           uint64_t *coded, itv_fault *fault);
// Copies the access unit out: `size` is what itv_encoder_encode said, or 0 to drop it.
int32_t itv_encoder_take(itv_encoder *encoder, uint8_t *out, size_t size, itv_fault *fault);

#endif
