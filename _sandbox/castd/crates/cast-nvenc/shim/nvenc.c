#include "nvenc.h"

#include <stdlib.h>
#include <string.h>

#include "load.h"
#include "nvenc_api.h"

// The sizes of the original header's structs, on x86-64 and arm64 alike: the driver refuses one that is off.
_Static_assert(sizeof(GUID) == 16, "GUID");
_Static_assert(sizeof(NV_ENC_RC_PARAMS) == 128, "NV_ENC_RC_PARAMS");
_Static_assert(sizeof(NV_ENC_CONFIG_H264_VUI_PARAMETERS) == 112, "NV_ENC_CONFIG_H264_VUI_PARAMETERS");
_Static_assert(sizeof(NV_ENC_CONFIG_H264) == 1792, "NV_ENC_CONFIG_H264");
_Static_assert(sizeof(NV_ENC_CODEC_CONFIG) == 1792, "NV_ENC_CODEC_CONFIG");
_Static_assert(sizeof(NV_ENC_CONFIG) == 3584, "NV_ENC_CONFIG");
_Static_assert(sizeof(NV_ENC_PRESET_CONFIG) == 5128, "NV_ENC_PRESET_CONFIG");
_Static_assert(sizeof(NV_ENC_INITIALIZE_PARAMS) == 1808, "NV_ENC_INITIALIZE_PARAMS");
_Static_assert(sizeof(NV_ENC_RECONFIGURE_PARAMS) == 1824, "NV_ENC_RECONFIGURE_PARAMS");
_Static_assert(sizeof(NV_ENC_CREATE_INPUT_BUFFER) == 776, "NV_ENC_CREATE_INPUT_BUFFER");
_Static_assert(sizeof(NV_ENC_CREATE_BITSTREAM_BUFFER) == 776, "NV_ENC_CREATE_BITSTREAM_BUFFER");
_Static_assert(sizeof(NV_ENC_CODEC_PIC_PARAMS) == 1552, "NV_ENC_CODEC_PIC_PARAMS");
_Static_assert(sizeof(NV_ENC_PIC_PARAMS) == 3360, "NV_ENC_PIC_PARAMS");
_Static_assert(sizeof(NV_ENC_LOCK_BITSTREAM) == 1552, "NV_ENC_LOCK_BITSTREAM");
_Static_assert(sizeof(NV_ENC_LOCK_INPUT_BUFFER) == 1544, "NV_ENC_LOCK_INPUT_BUFFER");
_Static_assert(sizeof(NV_ENC_REGISTER_RESOURCE) == 1536, "NV_ENC_REGISTER_RESOURCE");
_Static_assert(sizeof(NV_ENC_MAP_INPUT_RESOURCE) == 1544, "NV_ENC_MAP_INPUT_RESOURCE");
_Static_assert(sizeof(NV_ENC_SEQUENCE_PARAM_PAYLOAD) == 1544, "NV_ENC_SEQUENCE_PARAM_PAYLOAD");
_Static_assert(sizeof(NV_ENC_OPEN_ENCODE_SESSION_EX_PARAMS) == 1552, "NV_ENC_OPEN_ENCODE_SESSION_EX_PARAMS");
_Static_assert(sizeof(NV_ENCODE_API_FUNCTION_LIST) == 2552, "NV_ENCODE_API_FUNCTION_LIST");
// Its version words, worked out by hand: the driver refuses one that is off by a bit.
_Static_assert(NV_ENC_CREATE_INPUT_BUFFER_VER == (12 | 1 << 24 | 1 << 16 | 0x7 << 28), "NV_ENC_CREATE_INPUT_BUFFER_VER");
_Static_assert(NV_ENC_REGISTER_RESOURCE_VER == (12 | 1 << 24 | 4 << 16 | 0x7 << 28), "NV_ENC_REGISTER_RESOURCE_VER");
_Static_assert(NV_ENC_CONFIG_VER == 0xf108000cu, "NV_ENC_CONFIG_VER");

// The pipeline's two frames take turns; more than this and the session is being misused.
#define ITN_MOST_SURFACES 8

struct itn_driver {
  void *encode_library;
  void *cuda_library;
  void *context;
  NV_ENCODE_API_FUNCTION_LIST functions;
};

// A texture of the session's device, registered with it at first use.
typedef struct {
  void *texture;
  void *resource;
} itn_surface;

struct itn_session {
  itn_driver *driver;
  void *encoder;
  void *device;  // the Direct3D device whose textures it encodes; NULL for pictures in memory
  itn_surface surfaces[ITN_MOST_SURFACES];
  uint32_t surface_count;
  void *input;   // the driver's buffer, or the texture mapped for the next picture
  uint32_t input_format;
  void *output;
  // The access unit the driver holds between itn_session_encode and itn_session_take.
  const uint8_t *coded;
  uint32_t coded_size;
  uint32_t locked;
  uint32_t width;
  uint32_t height;
  NV_ENC_CONFIG config;
  NV_ENC_INITIALIZE_PARAMS params;
};

static int32_t refuse(itn_fault *fault, int32_t step, int32_t code) {
  if (fault != NULL) {
    fault->step = step;
    fault->code = code;
    fault->why[0] = 0;
  }
  return -1;
}

// The same with what the loader said, which is in `why` by now.
static int32_t refuse_loading(itn_fault *fault, int32_t step, const uint8_t *why) {
  refuse(fault, step, 0);
  if (fault != NULL) memcpy(fault->why, why, sizeof(fault->why));
  return -1;
}

static void *open_library(const char *name, int32_t step, itn_fault *fault) {
  uint8_t why[sizeof(fault->why)] = {0};
  void *library = itn_library_open(name, why, sizeof(why));
  if (library == NULL) refuse_loading(fault, step, why);
  return library;
}

static void *find(void *library, const char *name, itn_fault *fault) {
  uint8_t why[sizeof(fault->why)] = {0};
  void *symbol = itn_library_find(library, name, why, sizeof(why));
  if (symbol == NULL) refuse_loading(fault, ITN_STEP_SYMBOL, why);
  return symbol;
}

uint32_t itn_api_version(void) { return NVENCAPI_MAJOR_VERSION << 4 | NVENCAPI_MINOR_VERSION; }

static int32_t load_encoder(itn_driver *d, itn_fault *fault) {
  d->encode_library = open_library(ITN_ENCODE_LIBRARY, ITN_STEP_LIBRARY, fault);
  if (d->encode_library == NULL) return -1;
  uint32_t (*max_version)(uint32_t *) =
      (uint32_t(*)(uint32_t *))find(d->encode_library, "NvEncodeAPIGetMaxSupportedVersion", fault);
  if (max_version == NULL) return -1;
  uint32_t version = 0;
  uint32_t status = max_version(&version);
  if (status != NV_ENC_SUCCESS) return refuse(fault, ITN_STEP_MAX_VERSION, (int32_t)status);
  if (version < itn_api_version()) return refuse(fault, ITN_STEP_TOO_OLD, (int32_t)version);
  uint32_t (*create)(NV_ENCODE_API_FUNCTION_LIST *) =
      (uint32_t(*)(NV_ENCODE_API_FUNCTION_LIST *))find(d->encode_library, "NvEncodeAPICreateInstance", fault);
  if (create == NULL) return -1;
  d->functions.version = NV_ENCODE_API_FUNCTION_LIST_VER;
  status = create(&d->functions);
  if (status != NV_ENC_SUCCESS) return refuse(fault, ITN_STEP_CREATE_INSTANCE, (int32_t)status);
  return 0;
}

#ifndef _WIN32
static int32_t load_cuda(itn_driver *d, int32_t ordinal, uint8_t *name, size_t name_size, itn_fault *fault) {
  d->cuda_library = open_library("libcuda.so.1", ITN_STEP_CUDA_LIBRARY, fault);
  if (d->cuda_library == NULL) return -1;
  int (*init)(unsigned) = (int (*)(unsigned))find(d->cuda_library, "cuInit", fault);
  if (init == NULL) return -1;
  int (*device_get)(int *, int) = (int (*)(int *, int))find(d->cuda_library, "cuDeviceGet", fault);
  if (device_get == NULL) return -1;
  int (*device_name)(char *, int, int) = (int (*)(char *, int, int))find(d->cuda_library, "cuDeviceGetName", fault);
  if (device_name == NULL) return -1;
  int (*context_create)(void **, unsigned, int) =
      (int (*)(void **, unsigned, int))find(d->cuda_library, "cuCtxCreate_v2", fault);
  if (context_create == NULL) return -1;
  int result = init(0);
  if (result != 0) return refuse(fault, ITN_STEP_CUDA_INIT, result);
  int device = 0;
  result = device_get(&device, ordinal);
  if (result != 0) return refuse(fault, ITN_STEP_CUDA_DEVICE, result);
  (void)device_name((char *)name, (int)name_size, device);
  name[name_size - 1] = 0;
  result = context_create(&d->context, 0, device);
  if (result != 0 || d->context == NULL) return refuse(fault, ITN_STEP_CUDA_CONTEXT, result);
  // cuCtxCreate makes the context current on this thread; NVENC is given it explicitly, so pop it to leave this thread as
  // it was.
  uint8_t unsaid[64];
  int (*pop)(void **) = (int (*)(void **))itn_library_find(d->cuda_library, "cuCtxPopCurrent_v2", unsaid, sizeof(unsaid));
  void *popped = NULL;
  if (pop != NULL) (void)pop(&popped);
  return 0;
}
#endif

// What the encoder's pictures are on: CUDA's device here; on Windows a Direct3D one, which each session names.
static int32_t load_device(itn_driver *d, int32_t ordinal, uint8_t *name, size_t name_size, itn_fault *fault) {
#ifdef _WIN32
  (void)d, (void)ordinal, (void)name, (void)name_size, (void)fault;
  return 0;
#else
  return load_cuda(d, ordinal, name, name_size, fault);
#endif
}

itn_driver *itn_driver_open(int32_t ordinal, uint8_t *name, size_t name_size, itn_fault *fault) {
  if (name == NULL || name_size == 0 || name_size > 4096) {
    refuse(fault, ITN_STEP_CUDA_DEVICE, NV_ENC_ERR_INVALID_PARAM);
    return NULL;
  }
  memset(name, 0, name_size);
  itn_driver *d = calloc(1, sizeof(*d));
  if (d == NULL) {
    refuse(fault, ITN_STEP_CREATE_INSTANCE, NV_ENC_ERR_OUT_OF_MEMORY);
    return NULL;
  }
  if (load_encoder(d, fault) != 0 || load_device(d, ordinal, name, name_size, fault) != 0) {
    if (d->cuda_library != NULL) itn_library_close(d->cuda_library);
    if (d->encode_library != NULL) itn_library_close(d->encode_library);
    free(d);
    return NULL;
  }
  return d;
}

// Calls a function of the driver's table for one step, and returns from here with the fault when it is not there or
// does not succeed.
#define CALL(step, function, ...)                                                     \
  do {                                                                                \
    if (s->driver->functions.function == NULL) return refuse(fault, step, ITN_ABSENT); \
    uint32_t status_ = s->driver->functions.function(__VA_ARGS__);                    \
    if (status_ != NV_ENC_SUCCESS) return refuse(fault, step, (int32_t)status_);      \
  } while (0)

static void apply_rate(NV_ENC_RC_PARAMS *rc, const itn_rate *rate) {
  rc->rateControlMode = NV_ENC_PARAMS_RC_VBR;
  rc->averageBitRate = rate->average_bps;
  rc->maxBitRate = rate->max_bps;
  rc->vbvBufferSize = rate->buffer_bits;
  rc->vbvInitialDelay = rate->buffer_bits;
  rc->targetQuality = (uint8_t)rate->target_quality;
  rc->enableMinQP = rate->floor_qp != 0;
  if (rate->floor_qp != 0) rc->minQP = (NV_ENC_QP){rate->floor_qp, rate->floor_qp, rate->floor_intra_qp};
}

static int32_t create_input(itn_session *s, itn_fault *fault) {
  NV_ENC_CREATE_INPUT_BUFFER input = {
      .version = NV_ENC_CREATE_INPUT_BUFFER_VER,
      .width = s->width,
      .height = s->height,
      .bufferFmt = NV_ENC_BUFFER_FORMAT_IYUV,
  };
  CALL(ITN_STEP_CREATE_INPUT, nvEncCreateInputBuffer, s->encoder, &input);
  s->input = input.inputBuffer;
  s->input_format = NV_ENC_BUFFER_FORMAT_IYUV;
  return 0;
}

static int32_t start(itn_session *s, const itn_setup *setup, const itn_rate *rate, itn_fault *fault) {
  GUID preset_guid = NV_ENC_PRESET_GUIDS[setup->preset - 1];
  NV_ENC_PRESET_CONFIG preset = {.version = NV_ENC_PRESET_CONFIG_VER, .presetCfg.version = NV_ENC_CONFIG_VER};
  CALL(ITN_STEP_PRESET_CONFIG, nvEncGetEncodePresetConfigEx, s->encoder, NV_ENC_CODEC_H264_GUID, preset_guid,
       NV_ENC_TUNING_INFO_ULTRA_LOW_LATENCY, &preset);
  NV_ENC_CONFIG *c = &s->config;
  *c = preset.presetCfg;
  c->version = NV_ENC_CONFIG_VER;
  c->profileGUID = NV_ENC_H264_PROFILE_HIGH_GUID;
  c->gopLength = NVENC_INFINITE_GOPLENGTH;
  c->frameIntervalP = 1;
  apply_rate(&c->rcParams, rate);
  c->rcParams.enableLookahead = 0;
  c->rcParams.zeroReorderDelay = 1;
  NV_ENC_CONFIG_H264 *h264 = &c->encodeCodecConfig.h264Config;
  h264->idrPeriod = NVENC_INFINITE_GOPLENGTH;
  h264->repeatSPSPPS = 1;
  h264->outputAUD = 0;
  h264->enableIntraRefresh = 0;
  h264->chromaFormatIDC = 1;
  h264->sliceMode = 0;
  h264->sliceModeData = 0;
  // What x264's VUI says too: sRGB content in BT.601 limited range, as the picture was converted.
  NV_ENC_CONFIG_H264_VUI_PARAMETERS *vui = &h264->h264VUIParameters;
  vui->videoSignalTypePresentFlag = 1;
  vui->videoFormat = NV_ENC_VUI_VIDEO_FORMAT_UNSPECIFIED;
  vui->videoFullRangeFlag = 0;
  vui->colourDescriptionPresentFlag = 1;
  vui->colourPrimaries = NV_ENC_VUI_COLOR_PRIMARIES_BT709;
  vui->transferCharacteristics = NV_ENC_VUI_TRANSFER_CHARACTERISTIC_SRGB;
  vui->colourMatrix = NV_ENC_VUI_MATRIX_COEFFS_SMPTE170M;
  s->params = (NV_ENC_INITIALIZE_PARAMS){
      .version = NV_ENC_INITIALIZE_PARAMS_VER,
      .encodeGUID = NV_ENC_CODEC_H264_GUID,
      .presetGUID = preset_guid,
      .encodeWidth = s->width,
      .encodeHeight = s->height,
      .darWidth = s->width,
      .darHeight = s->height,
      .frameRateNum = setup->fps,
      .frameRateDen = 1,
      .enablePTD = 1,
      .encodeConfig = c,
      .maxEncodeWidth = s->width,
      .maxEncodeHeight = s->height,
      .tuningInfo = NV_ENC_TUNING_INFO_ULTRA_LOW_LATENCY,
  };
  CALL(ITN_STEP_INITIALIZE, nvEncInitializeEncoder, s->encoder, &s->params);
  if (s->device == NULL && create_input(s, fault) != 0) return -1;
  NV_ENC_CREATE_BITSTREAM_BUFFER output = {.version = NV_ENC_CREATE_BITSTREAM_BUFFER_VER};
  CALL(ITN_STEP_CREATE_OUTPUT, nvEncCreateBitstreamBuffer, s->encoder, &output);
  s->output = output.bitstreamBuffer;
  return 0;
}

static int32_t open_session(itn_session *s, itn_fault *fault) {
  NV_ENC_OPEN_ENCODE_SESSION_EX_PARAMS params = {
      .version = NV_ENC_OPEN_ENCODE_SESSION_EX_PARAMS_VER,
      .deviceType = s->device != NULL ? NV_ENC_DEVICE_TYPE_DIRECTX : NV_ENC_DEVICE_TYPE_CUDA,
      .device = s->device != NULL ? s->device : s->driver->context,
      .apiVersion = NVENCAPI_VERSION,
  };
  CALL(ITN_STEP_OPEN_SESSION, nvEncOpenEncodeSessionEx, &params, &s->encoder);
  return 0;
}

static itn_session *open_on(itn_driver *driver, void *device, const itn_setup *setup, const itn_rate *rate, itn_fault *fault) {
  if (driver == NULL || setup == NULL || rate == NULL || setup->width == 0 || setup->height == 0 || setup->fps == 0 ||
      setup->preset < 1 || setup->preset > 7) {
    refuse(fault, ITN_STEP_OPEN_SESSION, NV_ENC_ERR_INVALID_PARAM);
    return NULL;
  }
  itn_session *s = calloc(1, sizeof(*s));
  if (s == NULL) {
    refuse(fault, ITN_STEP_OPEN_SESSION, NV_ENC_ERR_OUT_OF_MEMORY);
    return NULL;
  }
  s->driver = driver;
  s->device = device;
#ifdef _WIN32
  if (device != NULL) itn_object_keep(device);
#endif
  s->width = setup->width;
  s->height = setup->height;
  // A session that failed to open is destroyed too where the driver gave one: nvEncodeAPI.h asks for it.
  if (open_session(s, fault) != 0 || start(s, setup, rate, fault) != 0) {
    itn_session_close(s);
    return NULL;
  }
  return s;
}

itn_session *itn_session_open(itn_driver *driver, const itn_setup *setup, const itn_rate *rate, itn_fault *fault) {
  return open_on(driver, NULL, setup, rate, fault);
}

itn_session *itn_session_open_on(itn_driver *driver, uint64_t device, const itn_setup *setup, const itn_rate *rate,
                                 itn_fault *fault) {
#ifdef _WIN32
  int has_device = device != 0;
#else
  int has_device = 0;
#endif
  if (!has_device) {
    refuse(fault, ITN_STEP_OPEN_SESSION, NV_ENC_ERR_INVALID_PARAM);
    return NULL;
  }
  return open_on(driver, (void *)(uintptr_t)device, setup, rate, fault);
}

// Lets go of the texture the last picture was read from.
static int32_t unmap(itn_session *s, itn_fault *fault) {
  void *input = s->input;
  if (s->device == NULL || input == NULL) return 0;
  s->input = NULL;
  CALL(ITN_STEP_UNMAP, nvEncUnmapInputResource, s->encoder, input);
  return 0;
}

void itn_session_close(itn_session *s) {
  if (s == NULL) return;
  const NV_ENCODE_API_FUNCTION_LIST *f = &s->driver->functions;
  if (s->locked && f->nvEncUnlockBitstream != NULL) (void)f->nvEncUnlockBitstream(s->encoder, s->output);
  (void)unmap(s, NULL);
  if (s->input != NULL && f->nvEncDestroyInputBuffer != NULL) (void)f->nvEncDestroyInputBuffer(s->encoder, s->input);
  for (uint32_t i = 0; i < s->surface_count && f->nvEncUnregisterResource != NULL; i++)
    (void)f->nvEncUnregisterResource(s->encoder, s->surfaces[i].resource);
  if (s->output != NULL && f->nvEncDestroyBitstreamBuffer != NULL)
    (void)f->nvEncDestroyBitstreamBuffer(s->encoder, s->output);
  if (s->encoder != NULL && f->nvEncDestroyEncoder != NULL) (void)f->nvEncDestroyEncoder(s->encoder);
#ifdef _WIN32
  for (uint32_t i = 0; i < s->surface_count; i++) itn_object_free(s->surfaces[i].texture);
  if (s->device != NULL) itn_object_free(s->device);
#endif
  free(s);
}

#ifdef _WIN32
static int32_t registered(itn_session *s, void *texture, void **resource, itn_fault *fault) {
  for (uint32_t i = 0; i < s->surface_count; i++) {
    if (s->surfaces[i].texture != texture) continue;
    *resource = s->surfaces[i].resource;
    return 0;
  }
  uint32_t width = 0, height = 0;
  if (!itn_texture_on(texture, s->device, &width, &height)) return refuse(fault, ITN_STEP_OTHER_GPU, 0);
  if (width < s->width || height < s->height) return refuse(fault, ITN_STEP_PICTURE_SIZE, 0);
  if (s->surface_count == ITN_MOST_SURFACES) return refuse(fault, ITN_STEP_REGISTER, NV_ENC_ERR_OUT_OF_MEMORY);
  NV_ENC_REGISTER_RESOURCE params = {
      .version = NV_ENC_REGISTER_RESOURCE_VER,
      .resourceType = NV_ENC_INPUT_RESOURCE_TYPE_DIRECTX,
      .width = width,
      .height = height,
      .resourceToRegister = texture,
      .bufferFormat = NV_ENC_BUFFER_FORMAT_ARGB,
      .bufferUsage = NV_ENC_INPUT_IMAGE,
  };
  CALL(ITN_STEP_REGISTER, nvEncRegisterResource, s->encoder, &params);
  // Held, so that no other texture gets its address while the registration stands.
  itn_object_keep(texture);
  s->surfaces[s->surface_count++] = (itn_surface){texture, params.registeredResource};
  *resource = params.registeredResource;
  return 0;
}

int32_t itn_session_show(itn_session *s, uint64_t texture, itn_fault *fault) {
  if (s == NULL || s->device == NULL || texture == 0 || s->locked)
    return refuse(fault, ITN_STEP_MAP, NV_ENC_ERR_INVALID_PARAM);
  if (unmap(s, fault) != 0) return -1;
  NV_ENC_MAP_INPUT_RESOURCE params = {.version = NV_ENC_MAP_INPUT_RESOURCE_VER};
  if (registered(s, (void *)(uintptr_t)texture, &params.registeredResource, fault) != 0) return -1;
  CALL(ITN_STEP_MAP, nvEncMapInputResource, s->encoder, &params);
  s->input = params.mappedResource;
  s->input_format = params.mappedBufferFmt;
  return 0;
}
#else
int32_t itn_session_show(itn_session *s, uint64_t texture, itn_fault *fault) {
  (void)s, (void)texture;
  return refuse(fault, ITN_STEP_MAP, NV_ENC_ERR_INVALID_PARAM);
}
#endif

int32_t itn_session_headers(itn_session *s, uint8_t *out, size_t size, uint32_t *used, itn_fault *fault) {
  if (s == NULL || out == NULL || used == NULL || size > UINT32_MAX)
    return refuse(fault, ITN_STEP_SEQUENCE_PARAMS, NV_ENC_ERR_INVALID_PARAM);
  *used = 0;
  uint32_t written = 0;
  NV_ENC_SEQUENCE_PARAM_PAYLOAD payload = {
      .version = NV_ENC_SEQUENCE_PARAM_PAYLOAD_VER,
      .inBufferSize = (uint32_t)size,
      .spsppsBuffer = out,
      .outSPSPPSPayloadSize = &written,
  };
  CALL(ITN_STEP_SEQUENCE_PARAMS, nvEncGetSequenceParams, s->encoder, &payload);
  *used = written < size ? written : (uint32_t)size;
  return 0;
}

int32_t itn_session_rate(itn_session *s, const itn_rate *rate, itn_fault *fault) {
  if (s == NULL || rate == NULL) return refuse(fault, ITN_STEP_RECONFIGURE, NV_ENC_ERR_INVALID_PARAM);
  apply_rate(&s->config.rcParams, rate);
  NV_ENC_RECONFIGURE_PARAMS params = {.version = NV_ENC_RECONFIGURE_PARAMS_VER, .reInitEncodeParams = s->params};
  CALL(ITN_STEP_RECONFIGURE, nvEncReconfigureEncoder, s->encoder, &params);
  return 0;
}

// Whether `rows` rows of `width` bytes, `stride` apart, lie within `size` bytes from `at` on.
static int fits(size_t size, uint64_t at, uint64_t stride, uint64_t rows, uint64_t width) {
  if (at > size || width > size - at) return 0;
  return rows <= 1 || stride <= (size - at - width) / (rows - 1);
}

static void copy_rows(uint8_t *to, size_t pitch, const uint8_t *from, size_t stride, uint32_t rows, size_t width) {
  for (uint32_t r = 0; r < rows; r++) memcpy(to + r * pitch, from + r * stride, width);
}

int32_t itn_session_upload(itn_session *s, const uint8_t *data, size_t size, const itn_planes *p, itn_fault *fault) {
  if (s == NULL || p == NULL || s->device != NULL || (data == NULL && size != 0))
    return refuse(fault, ITN_STEP_LOCK_INPUT, NV_ENC_ERR_INVALID_PARAM);
  uint32_t width = s->width, height = s->height;
  uint32_t chroma_width = width / 2 + width % 2, chroma_height = height / 2 + height % 2;
  if (!fits(size, p->y, p->stride_y, height, width) || !fits(size, p->u, p->stride_uv, chroma_height, chroma_width) ||
      !fits(size, p->v, p->stride_uv, chroma_height, chroma_width))
    return refuse(fault, ITN_STEP_PICTURE_SIZE, 0);
  NV_ENC_LOCK_INPUT_BUFFER lock = {.version = NV_ENC_LOCK_INPUT_BUFFER_VER, .inputBuffer = s->input};
  CALL(ITN_STEP_LOCK_INPUT, nvEncLockInputBuffer, s->encoder, &lock);
  uint8_t *base = lock.bufferDataPtr;
  size_t pitch = lock.pitch, chroma_pitch = pitch / 2 + pitch % 2;
  int usable = base != NULL && pitch >= width;
  if (usable) {
    // The driver's buffer holds `pitch` bytes per row of brightness and half that per row of colour, planes in order.
    uint8_t *u = base + pitch * height;
    copy_rows(base, pitch, data + p->y, p->stride_y, height, width);
    copy_rows(u, chroma_pitch, data + p->u, p->stride_uv, chroma_height, chroma_width);
    copy_rows(u + chroma_pitch * chroma_height, chroma_pitch, data + p->v, p->stride_uv, chroma_height, chroma_width);
  }
  CALL(ITN_STEP_UNLOCK_INPUT, nvEncUnlockInputBuffer, s->encoder, s->input);
  return usable ? 0 : refuse(fault, ITN_STEP_LOCK_INPUT, NV_ENC_ERR_INVALID_PTR);
}

int32_t itn_session_encode(itn_session *s, const itn_picture *picture, itn_coded *coded, itn_fault *fault) {
  if (s == NULL || picture == NULL || coded == NULL || s->locked || s->input == NULL)
    return refuse(fault, ITN_STEP_ENCODE, NV_ENC_ERR_INVALID_PARAM);
  NV_ENC_PIC_PARAMS params = {
      .version = NV_ENC_PIC_PARAMS_VER,
      .inputWidth = s->width,
      .inputHeight = s->height,
      .inputPitch = s->device != NULL ? s->width : 0,
      .encodePicFlags = picture->idr ? NV_ENC_PIC_FLAG_FORCEIDR | NV_ENC_PIC_FLAG_OUTPUT_SPSPPS : 0,
      .frameIdx = picture->frame,
      .inputTimeStamp = picture->timestamp,
      .inputBuffer = s->input,
      .outputBitstream = s->output,
      .bufferFmt = s->input_format,
      .pictureStruct = NV_ENC_PIC_STRUCT_FRAME,
  };
  CALL(ITN_STEP_ENCODE, nvEncEncodePicture, s->encoder, &params);
  NV_ENC_LOCK_BITSTREAM lock = {.version = NV_ENC_LOCK_BITSTREAM_VER, .outputBitstream = s->output};
  CALL(ITN_STEP_LOCK_OUTPUT, nvEncLockBitstream, s->encoder, &lock);
  s->locked = 1;
  s->coded = lock.bitstreamBufferPtr;
  s->coded_size = s->coded != NULL ? lock.bitstreamSizeInBytes : 0;
  *coded = (itn_coded){.size = s->coded_size, .type = lock.pictureType, .average_qp = lock.frameAvgQP};
  return 0;
}

int32_t itn_session_take(itn_session *s, uint8_t *out, size_t size, itn_fault *fault) {
  if (s == NULL || !s->locked || (out == NULL && size != 0) || size < s->coded_size)
    return refuse(fault, ITN_STEP_UNLOCK_OUTPUT, NV_ENC_ERR_INVALID_PARAM);
  if (s->coded_size != 0) memcpy(out, s->coded, s->coded_size);
  s->locked = 0;
  s->coded = NULL;
  s->coded_size = 0;
  CALL(ITN_STEP_UNLOCK_OUTPUT, nvEncUnlockBitstream, s->encoder, s->output);
  return unmap(s, fault);
}
