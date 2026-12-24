// The whole C surface Blood sees of NVIDIA's encoder, through the driver's own libraries, which are opened here at run time:
// H.264 sessions on a CUDA context that encode pictures in memory (libcuda.so.1 and libnvidia-encode.so.1), or, on Windows, on
// a Direct3D 11 device, that encode its textures in place (nvEncodeAPI64.dll). Nothing NVIDIA's is linked.
//
// A pointer returned here is a handle Blood cannot look inside. Every buffer comes with its length, every function checks
// what it is given, and a refusal fills in an itn_fault, whose text is Blood's to write.
#ifndef INTENTIC_NVENC_SHIM_H
#define INTENTIC_NVENC_SHIM_H
#include <stddef.h>
#include <stdint.h>

typedef struct itn_driver itn_driver;
typedef struct itn_session itn_session;

// Which call failed. The order is Blood's too (cast.nvenc.Step).
enum {
  ITN_STEP_ENCODE_LIBRARY = 1,  // libnvidia-encode.so.1 did not open
  ITN_STEP_SYMBOL,              // a library opened and lacks a function
  ITN_STEP_MAX_VERSION,
  ITN_STEP_TOO_OLD,             // `code` is the API version the driver has, itn_api_version() the one asked for
  ITN_STEP_CREATE_INSTANCE,
  ITN_STEP_CUDA_LIBRARY,        // libcuda.so.1 did not open
  ITN_STEP_CUDA_INIT,           // `code` is a CUresult in these three
  ITN_STEP_CUDA_DEVICE,
  ITN_STEP_CUDA_CONTEXT,
  ITN_STEP_OPEN_SESSION,        // `code` is an NVENCSTATUS from here on, or ITN_ABSENT
  ITN_STEP_PRESET_CONFIG,
  ITN_STEP_INITIALIZE,
  ITN_STEP_CREATE_INPUT,
  ITN_STEP_CREATE_OUTPUT,
  ITN_STEP_SEQUENCE_PARAMS,
  ITN_STEP_RECONFIGURE,
  ITN_STEP_PICTURE_SIZE,        // the picture given is smaller than the session's
  ITN_STEP_LOCK_INPUT,
  ITN_STEP_UNLOCK_INPUT,
  ITN_STEP_ENCODE,
  ITN_STEP_LOCK_OUTPUT,
  ITN_STEP_UNLOCK_OUTPUT,
  ITN_STEP_REGISTER,
  ITN_STEP_MAP,
  ITN_STEP_UNMAP,
  ITN_STEP_OTHER_GPU,           // the texture given is not of the session's device
  ITN_STEP_ENCODE_DLL,          // nvEncodeAPI64.dll did not open
};

// The driver's function table has no such function.
#define ITN_ABSENT (-1)

typedef struct {
  int32_t step;
  int32_t code;
  uint8_t why[504];  // the loader's own words where a library or a function was not found, NUL-terminated
} itn_fault;

// Opens the driver's libraries and makes a CUDA context on device `ordinal`, which every session is opened on and which
// is kept as long as the process. Writes the device's name to `name`, NUL-terminated. On Windows there is no context and no
// name: a session brings its own device.
itn_driver *itn_driver_open(int32_t ordinal, uint8_t *name, size_t name_size, itn_fault *fault);
// The API version asked of the driver: major << 4 | minor.
uint32_t itn_api_version(void);

typedef struct {
  uint32_t width;
  uint32_t height;
  uint32_t fps;
  uint32_t preset;  // 1, the fastest, to 7, the most thorough
} itn_setup;

typedef struct {
  uint32_t average_bps;     // 0 is none
  uint32_t max_bps;
  uint32_t buffer_bits;     // the VBV buffer, which starts full; 0 is the driver's own choice
  uint32_t target_quality;  // constant quality on the 0-51 scale; 0 is none
  uint32_t floor_qp;        // the lowest QP a P picture may go to; 0 is no floor for either
  uint32_t floor_intra_qp;
} itn_rate;

// An H.264 session of castd's contract: no B pictures, no lookahead, an IDR only when asked, SPS and PPS with each.
itn_session *itn_session_open(itn_driver *driver, const itn_setup *setup, const itn_rate *rate, itn_fault *fault);
// The same on a Direct3D 11 device (an ID3D11Device, which it keeps), for pictures that are BGRA textures of it.
itn_session *itn_session_open_on(itn_driver *driver, uint64_t device, const itn_setup *setup, const itn_rate *rate,
                                 itn_fault *fault);
void itn_session_close(itn_session *session);

// The SPS and PPS, Annex B: `used` bytes of `out`. 0 on success, as every function below.
int32_t itn_session_headers(itn_session *session, uint8_t *out, size_t size, uint32_t *used, itn_fault *fault);

// Moves rate control without resetting the encoder: the next picture is a P picture like any other.
int32_t itn_session_rate(itn_session *session, const itn_rate *rate, itn_fault *fault);

// Where a 4:2:0 picture's planes begin in a buffer, and the bytes from one row to the next.
typedef struct {
  uint64_t y;
  uint64_t u;
  uint64_t v;
  uint64_t stride_y;
  uint64_t stride_uv;
} itn_planes;

// Copies a picture into the driver's input buffer.
int32_t itn_session_upload(itn_session *session, const uint8_t *data, size_t size, const itn_planes *planes,
                           itn_fault *fault);

// Has the next picture read from a texture (an ID3D11Texture2D) of the session's device. It is the driver's until
// itn_session_take.
int32_t itn_session_show(itn_session *session, uint64_t texture, itn_fault *fault);

typedef struct {
  uint64_t timestamp;
  uint32_t frame;
  uint32_t idr;
} itn_picture;

typedef struct {
  uint32_t size;
  uint32_t type;  // an NV_ENC_PIC_TYPE: 3 is an IDR
  uint32_t average_qp;
} itn_coded;

// Encodes what itn_session_upload copied or itn_session_show named. The access unit stays with the driver until itn_session_take, which must follow.
int32_t itn_session_encode(itn_session *session, const itn_picture *picture, itn_coded *coded, itn_fault *fault);
// Copies the access unit out: `size` is at least the `itn_coded`'s.
int32_t itn_session_take(itn_session *session, uint8_t *out, size_t size, itn_fault *fault);

// Replaces this program with `exe`, run with `args` and with `env` over the environment it has: strings one after the
// other, each ended by a NUL. Returns only when that failed: the errno, and the system's words for it in `why`.
int32_t itn_exec(const uint8_t *exe, size_t exe_size, const uint8_t *args, size_t args_size, const uint8_t *env,
                 size_t env_size, uint8_t *why, size_t why_size);

#endif
