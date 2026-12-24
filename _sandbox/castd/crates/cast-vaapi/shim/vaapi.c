#include "vaapi.h"

#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include "va_api.h"

// The sizes of the original header's structs and the offsets that matter, on x86-64 and arm64 alike.
#define SIZE(type, bytes) _Static_assert(sizeof(type) == (bytes), #type)
#define AT(type, field, offset) _Static_assert(offsetof(type, field) == (offset), #type "." #field)
SIZE(VAConfigAttrib, 8);
SIZE(VASurfaceAttrib, 24);
SIZE(VAImageFormat, 48);
SIZE(VAImage, 120);
SIZE(VACodedBufferSegment, 48);
SIZE(VAPictureH264, 36);
SIZE(VAEncSequenceParameterBufferH264, 1132);
SIZE(VAEncPictureParameterBufferH264, 648);
SIZE(VAEncSliceParameterBufferH264, 3140);
SIZE(VAEncMiscParameterRateControl, 60);
SIZE(VAEncMiscParameterHRD, 24);
SIZE(VAEncMiscParameterFrameRate, 24);
SIZE(VAEncPackedHeaderParameterBuffer, 28);
SIZE(VAProcPipelineParameterBuffer, 224);
AT(VAEncSequenceParameterBufferH264, seq_fields, 28);
AT(VAEncSequenceParameterBufferH264, offset_for_ref_frame, 44);
AT(VAEncSequenceParameterBufferH264, vui_fields, 1092);
AT(VAEncSequenceParameterBufferH264, time_scale, 1112);
AT(VAEncPictureParameterBufferH264, coded_buf, 612);
AT(VAEncPictureParameterBufferH264, frame_num, 620);
AT(VAEncPictureParameterBufferH264, pic_init_qp, 622);
AT(VAEncPictureParameterBufferH264, pic_fields, 628);
AT(VAEncSliceParameterBufferH264, idr_pic_id, 14);
AT(VAEncSliceParameterBufferH264, RefPicList0, 36);
AT(VAEncSliceParameterBufferH264, luma_weight_l0, 2344);
AT(VAEncSliceParameterBufferH264, cabac_init_idc, 3118);
AT(VAEncPackedHeaderParameterBuffer, has_emulation_bytes, 8);
AT(VAProcPipelineParameterBuffer, input_color_properties, 132);
AT(VAProcPipelineParameterBuffer, processing_mode, 148);
AT(VAProcPipelineParameterBuffer, output_hdr_metadata, 152);
AT(VAImage, pitches, 68);

typedef void *VADisplay;

// libva's functions this file calls, in the order they are looked for.
#define LIBVA_FUNCTIONS(X)                                                                                            \
  X(int, vaInitialize, (VADisplay, int *, int *))                                                                     \
  X(int, vaTerminate, (VADisplay))                                                                                    \
  X(const char *, vaErrorStr, (int))                                                                                  \
  X(const char *, vaQueryVendorString, (VADisplay))                                                                   \
  X(int, vaMaxNumEntrypoints, (VADisplay))                                                                            \
  X(int, vaQueryConfigEntrypoints, (VADisplay, int, int *, int *))                                                    \
  X(int, vaGetConfigAttributes, (VADisplay, int, int, VAConfigAttrib *, int))                                         \
  X(int, vaCreateConfig, (VADisplay, int, int, VAConfigAttrib *, int, uint32_t *))                                    \
  X(int, vaDestroyConfig, (VADisplay, uint32_t))                                                                      \
  X(int, vaCreateSurfaces,                                                                                            \
    (VADisplay, unsigned, unsigned, unsigned, uint32_t *, unsigned, VASurfaceAttrib *, unsigned))                     \
  X(int, vaDestroySurfaces, (VADisplay, uint32_t *, int))                                                             \
  X(int, vaCreateContext, (VADisplay, uint32_t, int, int, int, uint32_t *, int, uint32_t *))                          \
  X(int, vaDestroyContext, (VADisplay, uint32_t))                                                                     \
  X(int, vaCreateBuffer, (VADisplay, uint32_t, int, unsigned, unsigned, void *, uint32_t *))                          \
  X(int, vaDestroyBuffer, (VADisplay, uint32_t))                                                                      \
  X(int, vaMapBuffer, (VADisplay, uint32_t, void **))                                                                 \
  X(int, vaUnmapBuffer, (VADisplay, uint32_t))                                                                        \
  X(int, vaBeginPicture, (VADisplay, uint32_t, uint32_t))                                                             \
  X(int, vaRenderPicture, (VADisplay, uint32_t, uint32_t *, int))                                                     \
  X(int, vaEndPicture, (VADisplay, uint32_t))                                                                         \
  X(int, vaSyncSurface, (VADisplay, uint32_t))                                                                        \
  X(int, vaDeriveImage, (VADisplay, uint32_t, VAImage *))                                                             \
  X(int, vaCreateImage, (VADisplay, VAImageFormat *, int, int, VAImage *))                                            \
  X(int, vaPutImage, (VADisplay, uint32_t, uint32_t, int, int, unsigned, unsigned, int, int, unsigned, unsigned))     \
  X(int, vaDestroyImage, (VADisplay, uint32_t))

struct itv_library {
  VADisplay (*vaGetDisplayDRM)(int);
#define X(result, name, arguments) result(*name) arguments;
  LIBVA_FUNCTIONS(X)
#undef X
  // Absent from an older libva.
  VAMessageCallback (*vaSetInfoCallback)(VADisplay, VAMessageCallback, void *);
  VAMessageCallback (*vaSetErrorCallback)(VADisplay, VAMessageCallback, void *);
  int (*vaSetDriverName)(VADisplay, char *);
};

struct itv_display {
  const itv_library *va;
  VADisplay display;
  int node;
  // What libva said and nobody took yet; it may say it on any thread.
  pthread_mutex_t lock;
  size_t said_size;
  uint8_t said[8192];
};

// The video processor that turns a BGRX picture into the encoder's NV12.
typedef struct {
  uint32_t config;
  uint32_t context;
  uint32_t rgb;
  uint32_t width;
  uint32_t height;
  int derive;
} converter;

// A sequence, three of rate control, a picture, two of headers and a slice.
#define PARAMETERS 8

struct itv_encoder {
  const itv_display *on;
  itv_setup setup;
  uint32_t config;
  uint32_t context;
  uint32_t input;
  uint32_t reconstructed[2];
  uint32_t coded;
  int derive;
  converter vpp;
  // The picture's parameters, which are the driver's to read until its access unit is taken.
  uint32_t parameters[PARAMETERS];
  int parameter_count;
  // The access unit, mapped, between itv_encoder_encode and itv_encoder_take.
  const VACodedBufferSegment *segments;
  uint64_t coded_size;
  int mapped;
};

static int32_t refuse(itv_fault *fault, int32_t step, int32_t code, const char *why) {
  if (fault == NULL) return -1;
  size_t length = why == NULL ? 0 : strnlen(why, sizeof(fault->why) - 1);
  fault->step = step;
  fault->code = code;
  if (length != 0) memcpy(fault->why, why, length);
  fault->why[length] = 0;
  return -1;
}

static int32_t refuse_status(const itv_library *va, itv_fault *fault, int32_t step, int status) {
  return refuse(fault, step, status, va->vaErrorStr(status));
}

// Whether `text` is a string that ends within `size` bytes.
static int is_string(const uint8_t *text, size_t size) { return text != NULL && size != 0 && text[size - 1] == 0; }

// What the loader said of the dlopen or dlsym that just failed.
static const char *loader_words(void) {
  const char *said = dlerror();
  return said != NULL ? said : "the system did not report the error";
}

static int32_t find(void *library, const char *name, void *slot, itv_fault *fault) {
  (void)dlerror();
  void *symbol = dlsym(library, name);
  memcpy(slot, &symbol, sizeof(symbol));
  if (symbol != NULL) return 0;
  char why[sizeof(fault->why)];
  size_t length = strlen(name);
  memcpy(why, name, length);
  memcpy(why + length, ": ", 3);
  strncat(why, loader_words(), sizeof(why) - length - 3);
  return refuse(fault, ITV_STEP_SYMBOL, 0, why);
}

static int32_t find_all(itv_library *va, void *libva, void *drm, itv_fault *fault) {
  if (find(drm, "vaGetDisplayDRM", &va->vaGetDisplayDRM, fault) != 0) return -1;
#define X(result, name, arguments) \
  if (find(libva, #name, &va->name, fault) != 0) return -1;
  LIBVA_FUNCTIONS(X)
#undef X
  (void)find(libva, "vaSetInfoCallback", &va->vaSetInfoCallback, NULL);
  (void)find(libva, "vaSetErrorCallback", &va->vaSetErrorCallback, NULL);
  (void)find(libva, "vaSetDriverName", &va->vaSetDriverName, NULL);
  return 0;
}

itv_library *itv_load(itv_fault *fault) {
  itv_library *va = calloc(1, sizeof(*va));
  void *libva = NULL, *drm = NULL;
  if (va == NULL) {
    refuse(fault, ITV_STEP_LIBVA, 0, strerror(ENOMEM));
    return NULL;
  }
  if ((libva = dlopen("libva.so.2", RTLD_LAZY | RTLD_LOCAL)) == NULL) {
    refuse(fault, ITV_STEP_LIBVA, 0, loader_words());
  } else if ((drm = dlopen("libva-drm.so.2", RTLD_LAZY | RTLD_LOCAL)) == NULL) {
    refuse(fault, ITV_STEP_LIBVA_DRM, 0, loader_words());
  } else if (find_all(va, libva, drm, fault) == 0) {
    return va;
  }
  if (drm != NULL) dlclose(drm);
  if (libva != NULL) dlclose(libva);
  free(va);
  return NULL;
}

itv_display *itv_display_open(const itv_library *library, const uint8_t *path, size_t path_size, itv_fault *fault) {
  if (library == NULL || !is_string(path, path_size)) {
    refuse(fault, ITV_STEP_NODE, EINVAL, strerror(EINVAL));
    return NULL;
  }
  itv_display *d = calloc(1, sizeof(*d));
  if (d == NULL) {
    refuse(fault, ITV_STEP_NODE, ENOMEM, strerror(ENOMEM));
    return NULL;
  }
  do {
    d->node = open((const char *)path, O_RDWR | O_CLOEXEC);
  } while (d->node < 0 && errno == EINTR);
  if (d->node < 0) {
    refuse(fault, ITV_STEP_NODE, errno, strerror(errno));
    free(d);
    return NULL;
  }
  d->va = library;
  pthread_mutex_init(&d->lock, NULL);
  return d;
}

static void keep_message(void *context, const char *message) {
  itv_display *d = context;
  if (d == NULL || message == NULL) return;
  size_t length = strlen(message);
  while (length != 0 && strchr(" \t\r\n", message[length - 1]) != NULL) length--;
  pthread_mutex_lock(&d->lock);
  if (length != 0 && length < sizeof(d->said) - d->said_size) {
    memcpy(d->said + d->said_size, message, length);
    d->said[d->said_size + length] = '\n';
    d->said_size += length + 1;
  }
  pthread_mutex_unlock(&d->lock);
}

int32_t itv_display_start(itv_display *d, const uint8_t *driver, size_t driver_size, itv_fault *fault) {
  if (d == NULL || d->display != NULL || (driver_size != 0 && !is_string(driver, driver_size)))
    return refuse(fault, ITV_STEP_DISPLAY, 0, NULL);
  const itv_library *va = d->va;
  VADisplay display = va->vaGetDisplayDRM(d->node);
  if (display == NULL) return refuse(fault, ITV_STEP_DISPLAY, 0, NULL);
  if (va->vaSetInfoCallback != NULL) (void)va->vaSetInfoCallback(display, keep_message, d);
  if (va->vaSetErrorCallback != NULL) (void)va->vaSetErrorCallback(display, keep_message, d);
  if (driver_size != 0 && va->vaSetDriverName != NULL) (void)va->vaSetDriverName(display, (char *)driver);
  int major = 0, minor = 0;
  int status = va->vaInitialize(display, &major, &minor);
  if (status != VA_STATUS_SUCCESS) {
    refuse_status(va, fault, ITV_STEP_INITIALIZE, status);
    // One that did not start is ended all the same, to free it.
    (void)va->vaTerminate(display);
    return -1;
  }
  d->display = display;
  return 0;
}

void itv_display_close(itv_display *d) {
  if (d == NULL) return;
  if (d->display != NULL) (void)d->va->vaTerminate(d->display);
  close(d->node);
  pthread_mutex_destroy(&d->lock);
  free(d);
}

void itv_display_vendor(const itv_display *d, uint8_t *out, size_t size) {
  if (out == NULL || size == 0) return;
  const char *vendor = d == NULL || d->display == NULL ? NULL : d->va->vaQueryVendorString(d->display);
  size_t length = vendor == NULL ? 0 : strnlen(vendor, size - 1);
  if (length != 0) memcpy(out, vendor, length);
  out[length] = 0;
}

int32_t itv_display_entrypoints(const itv_display *d, int32_t profile, int32_t *out, size_t room) {
  if (d == NULL || d->display == NULL || out == NULL) return 0;
  int most = d->va->vaMaxNumEntrypoints(d->display);
  if (most < 1) most = 1;
  if (most > 4096) most = 4096;
  int *list = calloc((size_t)most, sizeof(*list));
  if (list == NULL) return 0;
  int count = 0;
  if (d->va->vaQueryConfigEntrypoints(d->display, profile, list, &count) != VA_STATUS_SUCCESS || count < 0) count = 0;
  if (count > most) count = most;
  if ((size_t)count > room) count = (int)room;
  for (int i = 0; i < count; i++) out[i] = list[i];
  free(list);
  return count;
}

int32_t itv_display_attribute(const itv_display *d, int32_t profile, int32_t entrypoint, int32_t kind,
                              uint32_t *value) {
  if (d == NULL || d->display == NULL || value == NULL) return 0;
  VAConfigAttrib attribute = {.type = kind};
  if (d->va->vaGetConfigAttributes(d->display, profile, entrypoint, &attribute, 1) != VA_STATUS_SUCCESS) return 0;
  if (attribute.value == VA_ATTRIB_NOT_SUPPORTED) return 0;
  *value = attribute.value;
  return 1;
}

size_t itv_display_messages(itv_display *d, uint8_t *out, size_t size) {
  if (d == NULL || out == NULL) return 0;
  pthread_mutex_lock(&d->lock);
  size_t taken = d->said_size < size ? d->said_size : size;
  if (taken != 0) memcpy(out, d->said, taken);
  d->said_size = 0;
  pthread_mutex_unlock(&d->lock);
  return taken;
}

// Calls a libva function on the encoder's display for one step, and returns from here with the fault when it fails.
#define CALL(step, function, ...)                                                          \
  do {                                                                                     \
    int status_ = e->on->va->function(e->on->display, __VA_ARGS__);                        \
    if (status_ != VA_STATUS_SUCCESS) return refuse_status(e->on->va, fault, step, status_); \
  } while (0)

static int32_t create_surfaces(itv_encoder *e, uint32_t format, uint32_t fourcc, uint32_t width, uint32_t height,
                               uint32_t *ids, uint32_t count, itv_fault *fault) {
  VASurfaceAttrib attribute;
  memset(&attribute, 0, sizeof(attribute));
  attribute.type = VASurfaceAttribPixelFormat;
  attribute.flags = VA_SURFACE_ATTRIB_SETTABLE;
  attribute.value.type = VAGenericValueTypeInteger;
  attribute.value.value.i = (int32_t)fourcc;
  uint32_t made[3] = {VA_INVALID_ID, VA_INVALID_ID, VA_INVALID_ID};
  CALL(ITV_STEP_CREATE_SURFACES, vaCreateSurfaces, format, width, height, made, count, &attribute, 1);
  memcpy(ids, made, count * sizeof(*ids));
  return 0;
}

static int32_t start(itv_encoder *e, itv_fault *fault) {
  const itv_setup *s = &e->setup;
  VAConfigAttrib attributes[3] = {
      {.type = VAConfigAttribRTFormat, .value = VA_RT_FORMAT_YUV420},
      {.type = VAConfigAttribRateControl, .value = s->rate_control},
      {.type = VAConfigAttribEncPackedHeaders, .value = VA_ENC_PACKED_HEADER_SEQUENCE},
  };
  CALL(ITV_STEP_CREATE_CONFIG, vaCreateConfig, s->profile, s->entrypoint, attributes, s->packed ? 3 : 2, &e->config);
  uint32_t width = s->mb_width * 16, height = s->mb_height * 16;
  uint32_t surfaces[3];
  if (create_surfaces(e, VA_RT_FORMAT_YUV420, VA_FOURCC_NV12, width, height, surfaces, 3, fault) != 0) return -1;
  e->input = surfaces[0];
  e->reconstructed[0] = surfaces[1];
  e->reconstructed[1] = surfaces[2];
  CALL(ITV_STEP_CREATE_CONTEXT, vaCreateContext, e->config, (int)width, (int)height, VA_PROGRESSIVE, surfaces, 3,
       &e->context);
  CALL(ITV_STEP_CREATE_BUFFER, vaCreateBuffer, e->context, VAEncCodedBufferType, s->coded_size, 1, NULL, &e->coded);
  return 0;
}

itv_encoder *itv_encoder_open(itv_display *display, const itv_setup *setup, itv_fault *fault) {
  if (display == NULL || display->display == NULL || setup == NULL || setup->mb_width == 0 || setup->mb_height == 0 ||
      setup->mb_width > 4096 || setup->mb_height > 4096 || setup->log2_max_frame_num < 4 ||
      setup->log2_max_frame_num > 16) {
    refuse(fault, ITV_STEP_CREATE_CONFIG, VA_STATUS_ERROR_INVALID_PARAMETER, "invalid parameter");
    return NULL;
  }
  itv_encoder *e = calloc(1, sizeof(*e));
  if (e == NULL) {
    refuse_status(display->va, fault, ITV_STEP_CREATE_CONFIG, VA_STATUS_ERROR_ALLOCATION_FAILED);
    return NULL;
  }
  e->on = display;
  e->setup = *setup;
  e->config = e->context = e->input = e->reconstructed[0] = e->reconstructed[1] = e->coded = VA_INVALID_ID;
  e->vpp.config = e->vpp.context = e->vpp.rgb = VA_INVALID_ID;
  e->derive = 1;
  if (start(e, fault) != 0) {
    itv_encoder_close(e);
    return NULL;
  }
  return e;
}

static void close_converter(itv_encoder *e) {
  const itv_library *va = e->on->va;
  VADisplay display = e->on->display;
  converter *c = &e->vpp;
  if (c->context != VA_INVALID_ID) (void)va->vaDestroyContext(display, c->context);
  if (c->config != VA_INVALID_ID) (void)va->vaDestroyConfig(display, c->config);
  if (c->rgb != VA_INVALID_ID) (void)va->vaDestroySurfaces(display, &c->rgb, 1);
  c->config = c->context = c->rgb = VA_INVALID_ID;
}

static int32_t start_converter(itv_encoder *e, itv_fault *fault) {
  converter *c = &e->vpp;
  CALL(ITV_STEP_CREATE_CONFIG, vaCreateConfig, VAProfileNone, VAEntrypointVideoProc, NULL, 0, &c->config);
  if (create_surfaces(e, VA_RT_FORMAT_RGB32, VA_FOURCC_BGRX, c->width, c->height, &c->rgb, 1, fault) != 0) return -1;
  uint32_t target = e->input;
  CALL(ITV_STEP_CREATE_CONTEXT, vaCreateContext, c->config, (int)c->width, (int)c->height, VA_PROGRESSIVE, &target, 1,
       &c->context);
  return 0;
}

int32_t itv_encoder_convert(itv_encoder *e, uint32_t width, uint32_t height, itv_fault *fault) {
  if (e == NULL || e->vpp.config != VA_INVALID_ID || width == 0 || height == 0 || width > e->setup.mb_width * 16 ||
      height > e->setup.mb_height * 16 || width > UINT16_MAX || height > UINT16_MAX)
    return refuse(fault, ITV_STEP_CREATE_CONFIG, VA_STATUS_ERROR_INVALID_PARAMETER, "invalid parameter");
  e->vpp.width = width;
  e->vpp.height = height;
  e->vpp.derive = 1;
  if (start_converter(e, fault) == 0) return 0;
  close_converter(e);
  return -1;
}

// Gives the access unit and the picture's parameters back to the driver.
static int release(itv_encoder *e) {
  const itv_library *va = e->on->va;
  int status = e->mapped ? va->vaUnmapBuffer(e->on->display, e->coded) : VA_STATUS_SUCCESS;
  for (int i = 0; i < e->parameter_count; i++) (void)va->vaDestroyBuffer(e->on->display, e->parameters[i]);
  e->mapped = 0;
  e->segments = NULL;
  e->coded_size = 0;
  e->parameter_count = 0;
  return status;
}

void itv_encoder_close(itv_encoder *e) {
  if (e == NULL) return;
  const itv_library *va = e->on->va;
  VADisplay display = e->on->display;
  (void)release(e);
  if (e->coded != VA_INVALID_ID) (void)va->vaDestroyBuffer(display, e->coded);
  if (e->context != VA_INVALID_ID) (void)va->vaDestroyContext(display, e->context);
  if (e->config != VA_INVALID_ID) (void)va->vaDestroyConfig(display, e->config);
  close_converter(e);
  uint32_t surfaces[3] = {e->input, e->reconstructed[0], e->reconstructed[1]};
  if (e->input != VA_INVALID_ID) (void)va->vaDestroySurfaces(display, surfaces, 3);
  free(e);
}

// An image of a surface, mapped to be written.
typedef struct {
  VAImage image;
  uint8_t *memory;
  uint32_t surface;
  uint32_t width;
  uint32_t height;
  int derived;
} canvas;

// Maps the surface in place where the driver derives an image of it, else an image of `format` that is put onto it
// afterwards. `derive` says whether to try the first, and remembers that the driver does not.
static int32_t map_surface(itv_encoder *e, canvas *c, VAImageFormat format, int *derive, itv_fault *fault) {
  const itv_library *va = e->on->va;
  VADisplay display = e->on->display;
  memset(&c->image, 0, sizeof(c->image));
  c->derived = *derive && va->vaDeriveImage(display, c->surface, &c->image) == VA_STATUS_SUCCESS;
  if (!c->derived) {
    *derive = 0;
    CALL(ITV_STEP_CREATE_IMAGE, vaCreateImage, &format, (int)c->width, (int)c->height, &c->image);
  }
  void *memory = NULL;
  int status = va->vaMapBuffer(display, c->image.buf, &memory);
  if (status != VA_STATUS_SUCCESS) {
    refuse_status(va, fault, ITV_STEP_MAP_BUFFER, status);
    (void)va->vaDestroyImage(display, c->image.image_id);
    return -1;
  }
  c->memory = memory;
  return 0;
}

// Ends what map_surface began: `drawn` says whether the picture was written.
static int32_t unmap_surface(itv_encoder *e, canvas *c, int drawn, itv_fault *fault) {
  const itv_library *va = e->on->va;
  VADisplay display = e->on->display;
  int32_t step = ITV_STEP_UNMAP_BUFFER;
  int status = va->vaUnmapBuffer(display, c->image.buf);
  if (status == VA_STATUS_SUCCESS && !drawn) {
    step = ITV_STEP_MAP_BUFFER;
    status = VA_STATUS_ERROR_INVALID_IMAGE;
  }
  if (status == VA_STATUS_SUCCESS && !c->derived) {
    step = ITV_STEP_PUT_IMAGE;
    status = va->vaPutImage(display, c->surface, c->image.image_id, 0, 0, c->width, c->height, 0, 0, c->width,
                            c->height);
  }
  if (status != VA_STATUS_SUCCESS) refuse_status(va, fault, step, status);
  (void)va->vaDestroyImage(display, c->image.image_id);
  return status == VA_STATUS_SUCCESS ? 0 : -1;
}

// Whether `rows` rows of `width` bytes, `stride` apart, lie within `size` bytes from `at` on.
static int fits(size_t size, uint64_t at, uint64_t stride, uint64_t rows, uint64_t width) {
  if (at > size || width > size - at) return 0;
  return rows <= 1 || stride <= (size - at - width) / (rows - 1);
}

int32_t itv_encoder_upload_i420(itv_encoder *e, const uint8_t *data, size_t size, const itv_planes *p, uint32_t width,
                                uint32_t height, itv_fault *fault) {
  if (e == NULL || p == NULL || (data == NULL && size != 0) || width == 0 || height == 0 || width % 2 != 0 ||
      height % 2 != 0 || width > e->setup.mb_width * 16 || height > e->setup.mb_height * 16)
    return refuse(fault, ITV_STEP_MAP_BUFFER, VA_STATUS_ERROR_INVALID_PARAMETER, "invalid parameter");
  if (!fits(size, p->y, p->stride_y, height, width) || !fits(size, p->u, p->stride_uv, height / 2, width / 2) ||
      !fits(size, p->v, p->stride_uv, height / 2, width / 2))
    return refuse(fault, ITV_STEP_PICTURE_SIZE, 0, NULL);
  VAImageFormat nv12 = {.fourcc = VA_FOURCC_NV12, .byte_order = VA_LSB_FIRST, .bits_per_pixel = 12};
  canvas c = {.surface = e->input, .width = width, .height = height};
  if (map_surface(e, &c, nv12, &e->derive, fault) != 0) return -1;
  int drawn = c.memory != NULL && c.image.pitches[0] >= width && c.image.pitches[1] >= width;
  if (drawn) {
    uint8_t *luma = c.memory + c.image.offsets[0], *chroma = c.memory + c.image.offsets[1];
    for (size_t y = 0; y < height; y++)
      memcpy(luma + y * c.image.pitches[0], data + p->y + y * p->stride_y, width);
    for (size_t y = 0; y < height / 2; y++) {
      uint8_t *to = chroma + y * c.image.pitches[1];
      const uint8_t *u = data + p->u + y * p->stride_uv, *v = data + p->v + y * p->stride_uv;
      for (size_t x = 0; x < width / 2; x++) {
        to[2 * x] = u[x];
        to[2 * x + 1] = v[x];
      }
    }
  }
  return unmap_surface(e, &c, drawn, fault);
}

static int32_t run_converter(itv_encoder *e, uint32_t *buffer, itv_fault *fault) {
  CALL(ITV_STEP_BEGIN_PICTURE, vaBeginPicture, e->vpp.context, e->input);
  CALL(ITV_STEP_RENDER_PICTURE, vaRenderPicture, e->vpp.context, buffer, 1);
  CALL(ITV_STEP_END_PICTURE, vaEndPicture, e->vpp.context);
  return 0;
}

int32_t itv_encoder_upload_bgrx(itv_encoder *e, const uint8_t *data, size_t size, uint64_t at, uint64_t stride,
                                itv_fault *fault) {
  if (e == NULL || e->vpp.context == VA_INVALID_ID || (data == NULL && size != 0))
    return refuse(fault, ITV_STEP_MAP_BUFFER, VA_STATUS_ERROR_INVALID_PARAMETER, "invalid parameter");
  uint32_t width = e->vpp.width, height = e->vpp.height;
  size_t row = (size_t)width * 4;
  if (!fits(size, at, stride, height, row)) return refuse(fault, ITV_STEP_PICTURE_SIZE, 0, NULL);
  VAImageFormat bgrx = {
      .fourcc = VA_FOURCC_BGRX,
      .byte_order = VA_LSB_FIRST,
      .bits_per_pixel = 32,
      .depth = 24,
      .red_mask = 0x00ff0000,
      .green_mask = 0x0000ff00,
      .blue_mask = 0x000000ff,
  };
  canvas c = {.surface = e->vpp.rgb, .width = width, .height = height};
  if (map_surface(e, &c, bgrx, &e->vpp.derive, fault) != 0) return -1;
  int drawn = c.memory != NULL && c.image.pitches[0] >= row;
  for (size_t y = 0; drawn && y < height; y++)
    memcpy(c.memory + c.image.offsets[0] + y * c.image.pitches[0], data + at + y * stride, row);
  if (unmap_surface(e, &c, drawn, fault) != 0) return -1;
  // sRGB in, BT.601 limited range out, as the pictures converted on the CPU are. The driver reads the region through the
  // pointer until vaEndPicture.
  VARectangle whole = {.width = (uint16_t)width, .height = (uint16_t)height};
  VAProcPipelineParameterBuffer pass;
  memset(&pass, 0, sizeof(pass));
  pass.surface = e->vpp.rgb;
  pass.surface_region = &whole;
  pass.output_region = &whole;
  pass.output_background_color = 0xff000000;
  pass.surface_color_standard = VAProcColorStandardSRGB;
  pass.output_color_standard = VAProcColorStandardBT601;
  pass.input_color_properties.color_range = VA_SOURCE_RANGE_FULL;
  pass.input_color_properties.matrix_coefficients = 0;  // RGB, in H.273's numbers as the four below
  pass.output_color_properties.color_range = VA_SOURCE_RANGE_REDUCED;
  pass.output_color_properties.matrix_coefficients = 6;        // SMPTE 170M
  pass.output_color_properties.colour_primaries = 1;           // BT.709, which are sRGB's
  pass.output_color_properties.transfer_characteristics = 13;  // sRGB
  uint32_t buffer = VA_INVALID_ID;
  CALL(ITV_STEP_CREATE_BUFFER, vaCreateBuffer, e->vpp.context, VAProcPipelineParameterBufferType, sizeof(pass), 1, &pass,
       &buffer);
  int32_t result = run_converter(e, &buffer, fault);
  (void)e->on->va->vaDestroyBuffer(e->on->display, buffer);
  return result;
}

// Hands the driver one parameter of the picture.
static int32_t give(itv_encoder *e, int type, const void *data, size_t size, itv_fault *fault) {
  uint32_t id = VA_INVALID_ID;
  CALL(ITV_STEP_CREATE_BUFFER, vaCreateBuffer, e->context, type, (unsigned)size, 1, (void *)data, &id);
  e->parameters[e->parameter_count++] = id;
  return 0;
}

// A miscellaneous parameter: its type, then its struct.
static int32_t give_misc(itv_encoder *e, uint32_t type, const void *data, size_t size, itv_fault *fault) {
  uint8_t both[4 + sizeof(VAEncMiscParameterRateControl)];
  if (size > sizeof(both) - 4) return refuse(fault, ITV_STEP_CREATE_BUFFER, VA_STATUS_ERROR_INVALID_PARAMETER, NULL);
  memcpy(both, &type, 4);
  memcpy(both + 4, data, size);
  return give(e, VAEncMiscParameterBufferType, both, 4 + size, fault);
}

static int32_t give_sequence(itv_encoder *e, const itv_picture *picture, itv_fault *fault) {
  const itv_setup *s = &e->setup;
  VAEncSequenceParameterBufferH264 sequence;
  memset(&sequence, 0, sizeof(sequence));
  sequence.level_idc = (uint8_t)s->level_idc;
  sequence.intra_period = s->gop;
  sequence.intra_idr_period = s->gop;
  sequence.ip_period = 1;
  sequence.bits_per_second = picture->bps;
  sequence.max_num_ref_frames = 1;
  sequence.picture_width_in_mbs = (uint16_t)s->mb_width;
  sequence.picture_height_in_mbs = (uint16_t)s->mb_height;
  sequence.seq_fields.bits.chroma_format_idc = 1;
  sequence.seq_fields.bits.frame_mbs_only_flag = 1;
  sequence.seq_fields.bits.direct_8x8_inference_flag = 1;
  sequence.seq_fields.bits.log2_max_frame_num_minus4 = (s->log2_max_frame_num - 4) & 0xf;
  sequence.seq_fields.bits.pic_order_cnt_type = 2;
  if (s->crop_right != 0 || s->crop_bottom != 0) {
    sequence.frame_cropping_flag = 1;
    sequence.frame_crop_right_offset = s->crop_right;
    sequence.frame_crop_bottom_offset = s->crop_bottom;
  }
  // What the packed SPS says, for a driver that writes its own: the bitstream restriction with the largest vectors and
  // vectors over the edges allowed.
  sequence.vui_parameters_present_flag = 1;
  sequence.vui_fields.bits.bitstream_restriction_flag = 1;
  sequence.vui_fields.bits.log2_max_mv_length_horizontal = 15;
  sequence.vui_fields.bits.log2_max_mv_length_vertical = 15;
  sequence.vui_fields.bits.motion_vectors_over_pic_boundaries_flag = 1;
  sequence.num_units_in_tick = 1;
  sequence.time_scale = s->fps * 2;
  return give(e, VAEncSequenceParameterBufferType, &sequence, sizeof(sequence), fault);
}

static int32_t give_rate(itv_encoder *e, const itv_picture *picture, itv_fault *fault) {
  VAEncMiscParameterRateControl rate;
  memset(&rate, 0, sizeof(rate));
  rate.bits_per_second = picture->bps;
  rate.target_percentage = 100;
  rate.window_size = 1000;
  rate.min_qp = picture->min_qp;
  rate.max_qp = 51;
  rate.rc_flags.bits.disable_frame_skip = 1;
  rate.rc_flags.bits.disable_bit_stuffing = 1;
  VAEncMiscParameterHRD buffer = {.initial_buffer_fullness = picture->buffer_bits, .buffer_size = picture->buffer_bits};
  VAEncMiscParameterFrameRate frames = {.framerate = e->setup.fps};
  if (give_misc(e, VAEncMiscParameterTypeRateControl, &rate, sizeof(rate), fault) != 0) return -1;
  if (give_misc(e, VAEncMiscParameterTypeHRD, &buffer, sizeof(buffer), fault) != 0) return -1;
  return give_misc(e, VAEncMiscParameterTypeFrameRate, &frames, sizeof(frames), fault);
}

static int32_t give_parameters(itv_encoder *e, const itv_picture *picture, const uint8_t *headers, size_t headers_size,
                               itv_fault *fault) {
  static const VAPictureH264 none = {.picture_id = VA_INVALID_ID, .flags = VA_PICTURE_H264_INVALID};
  const itv_setup *s = &e->setup;
  int32_t before = (int32_t)((uint32_t)picture->order - 2u);
  VAPictureH264 previous = {
      .picture_id = e->reconstructed[1 - picture->current],
      .frame_idx = picture->previous_frame_num,
      .flags = VA_PICTURE_H264_SHORT_TERM_REFERENCE,
      .TopFieldOrderCnt = before,
      .BottomFieldOrderCnt = before,
  };
  if (picture->idr && give_sequence(e, picture, fault) != 0) return -1;
  if (picture->send_rate && give_rate(e, picture, fault) != 0) return -1;

  VAEncPictureParameterBufferH264 pic;
  memset(&pic, 0, sizeof(pic));
  pic.CurrPic.picture_id = e->reconstructed[picture->current];
  pic.CurrPic.frame_idx = picture->frame_num;
  pic.CurrPic.TopFieldOrderCnt = picture->order;
  pic.CurrPic.BottomFieldOrderCnt = picture->order;
  for (int i = 0; i < 16; i++) pic.ReferenceFrames[i] = none;
  if (!picture->idr) pic.ReferenceFrames[0] = previous;
  pic.coded_buf = e->coded;
  pic.frame_num = (uint16_t)picture->frame_num;
  pic.pic_init_qp = (uint8_t)s->pic_init_qp;
  pic.pic_fields.bits.idr_pic_flag = picture->idr != 0;
  pic.pic_fields.bits.reference_pic_flag = 1;
  pic.pic_fields.bits.entropy_coding_mode_flag = s->cabac != 0;
  pic.pic_fields.bits.transform_8x8_mode_flag = s->transform_8x8 != 0;
  pic.pic_fields.bits.deblocking_filter_control_present_flag = 1;
  if (give(e, VAEncPictureParameterBufferType, &pic, sizeof(pic), fault) != 0) return -1;

  if (picture->idr && s->packed) {
    VAEncPackedHeaderParameterBuffer described;
    memset(&described, 0, sizeof(described));
    described.type = VAEncPackedHeaderSequence;
    described.bit_length = (uint32_t)(headers_size * 8);
    described.has_emulation_bytes = 1;
    if (give(e, VAEncPackedHeaderParameterBufferType, &described, sizeof(described), fault) != 0) return -1;
    if (give(e, VAEncPackedHeaderDataBufferType, headers, headers_size, fault) != 0) return -1;
  }

  VAEncSliceParameterBufferH264 slice;
  memset(&slice, 0, sizeof(slice));
  slice.num_macroblocks = s->mb_width * s->mb_height;
  slice.macroblock_info = VA_INVALID_ID;
  slice.slice_type = picture->idr ? 2 : 0;  // I or P, in H.264's numbers
  slice.idr_pic_id = (uint16_t)picture->idr_pic_id;
  slice.direct_spatial_mv_pred_flag = 1;
  for (int i = 0; i < 32; i++) slice.RefPicList0[i] = slice.RefPicList1[i] = none;
  if (!picture->idr) slice.RefPicList0[0] = previous;
  return give(e, VAEncSliceParameterBufferType, &slice, sizeof(slice), fault);
}

static int32_t encode(itv_encoder *e, const itv_picture *picture, const uint8_t *headers, size_t headers_size,
                      itv_fault *fault) {
  if (give_parameters(e, picture, headers, headers_size, fault) != 0) return -1;
  CALL(ITV_STEP_BEGIN_PICTURE, vaBeginPicture, e->context, e->input);
  CALL(ITV_STEP_RENDER_PICTURE, vaRenderPicture, e->context, e->parameters, e->parameter_count);
  CALL(ITV_STEP_END_PICTURE, vaEndPicture, e->context);
  CALL(ITV_STEP_SYNC_SURFACE, vaSyncSurface, e->input);
  void *segments = NULL;
  CALL(ITV_STEP_MAP_BUFFER, vaMapBuffer, e->coded, &segments);
  e->mapped = 1;
  e->segments = segments;
  return 0;
}

int32_t itv_encoder_encode(itv_encoder *e, const itv_picture *picture, const uint8_t *headers, size_t headers_size,
                           uint64_t *coded, itv_fault *fault) {
  if (e == NULL || picture == NULL || coded == NULL || e->mapped || picture->current > 1 || headers_size > 4096 ||
      (e->setup.packed && picture->idr && (headers == NULL || headers_size == 0)))
    return refuse(fault, ITV_STEP_CREATE_BUFFER, VA_STATUS_ERROR_INVALID_PARAMETER, "invalid parameter");
  *coded = 0;
  if (encode(e, picture, headers, headers_size, fault) != 0) {
    (void)release(e);
    return -1;
  }
  for (const VACodedBufferSegment *s = e->segments; s != NULL; s = s->next)
    if (s->buf != NULL) e->coded_size += s->size;
  *coded = e->coded_size;
  return 0;
}

int32_t itv_encoder_take(itv_encoder *e, uint8_t *out, size_t size, itv_fault *fault) {
  if (e == NULL || !e->mapped || (size != 0 && (out == NULL || size != e->coded_size)))
    return refuse(fault, ITV_STEP_UNMAP_BUFFER, VA_STATUS_ERROR_INVALID_PARAMETER, "invalid parameter");
  size_t at = 0;
  for (const VACodedBufferSegment *s = e->segments; size != 0 && s != NULL; s = s->next) {
    if (s->buf == NULL || s->size == 0) continue;
    memcpy(out + at, s->buf, s->size);
    at += s->size;
  }
  int status = release(e);
  return status == VA_STATUS_SUCCESS ? 0 : refuse_status(e->on->va, fault, ITV_STEP_UNMAP_BUFFER, status);
}
