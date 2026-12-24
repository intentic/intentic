// Media Foundation's hardware H.264 encoder (an MFT: Intel Quick Sync, AMD's, NVIDIA's own) on the device the frames are
// textures of. mfplat.dll is opened at run time: an edition of Windows without the media features does not have it.
//
// An asynchronous encoder says when it wants input and has output by events, which are counted here as they come; what is done
// about them, and for how long they are waited for, is Blood's.
#include "win.h"
#ifdef _WIN32
#include <mfapi.h>
#include <mfidl.h>
#include <mftransform.h>
#include <mferror.h>
#include <strmif.h>
#include <codecapi.h>

// The SDK's macros list a GUID's fields without the inner braces.
#define CODEC_GUID(a, b, c, ...) {a, b, c, {__VA_ARGS__}}
#define GUID_OF(fields) CODEC_GUID(fields)
static const GUID low_latency = GUID_OF(STATIC_CODECAPI_AVLowLatencyMode);
static const GUID rate_control = GUID_OF(STATIC_CODECAPI_AVEncCommonRateControlMode);
static const GUID mean_bps = GUID_OF(STATIC_CODECAPI_AVEncCommonMeanBitRate);
static const GUID max_bps = GUID_OF(STATIC_CODECAPI_AVEncCommonMaxBitRate);
static const GUID b_pictures = GUID_OF(STATIC_CODECAPI_AVEncMPVDefaultBPictureCount);
static const GUID gop_size = GUID_OF(STATIC_CODECAPI_AVEncMPVGOPSize);
static const GUID cabac = GUID_OF(STATIC_CODECAPI_AVEncH264CABACEnable);
static const GUID min_qp = GUID_OF(STATIC_CODECAPI_AVEncVideoMinQP);
static const GUID force_key = GUID_OF(STATIC_CODECAPI_AVEncVideoForceKeyFrame);

static struct {
  HRESULT why;
  int32_t step;
  HRESULT(WINAPI *startup)(ULONG, DWORD);
  HRESULT(WINAPI *attributes)(IMFAttributes **, UINT32);
  HRESULT(WINAPI *enumerate)(GUID, UINT32, const MFT_REGISTER_TYPE_INFO *, const MFT_REGISTER_TYPE_INFO *, IMFAttributes *,
                             IMFActivate ***, UINT32 *);
  HRESULT(WINAPI *manager)(UINT *, IMFDXGIDeviceManager **);
  HRESULT(WINAPI *type)(IMFMediaType **);
  HRESULT(WINAPI *sample)(IMFSample **);
  HRESULT(WINAPI *memory)(DWORD, IMFMediaBuffer **);
  HRESULT(WINAPI *surface)(REFIID, IUnknown *, UINT, BOOL, IMFMediaBuffer **);
} mf;
static INIT_ONCE mf_once = INIT_ONCE_STATIC_INIT;

static BOOL CALLBACK open_mf(PINIT_ONCE once, PVOID param, PVOID *context) {
  (void)once;
  (void)param;
  (void)context;
  HMODULE lib = LoadLibraryExW(L"mfplat.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
  mf.step = CWIN_MFT_LIBRARY;
  mf.why = lib ? S_OK : HRESULT_FROM_WIN32(GetLastError());
  if (!lib) return TRUE;
  struct { const char *name; void **to; } all[] = {
      {"MFStartup", (void **)&mf.startup},
      {"MFCreateAttributes", (void **)&mf.attributes},
      {"MFTEnum2", (void **)&mf.enumerate},
      {"MFCreateDXGIDeviceManager", (void **)&mf.manager},
      {"MFCreateMediaType", (void **)&mf.type},
      {"MFCreateSample", (void **)&mf.sample},
      {"MFCreateMemoryBuffer", (void **)&mf.memory},
      {"MFCreateDXGISurfaceBuffer", (void **)&mf.surface},
  };
  for (size_t i = 0; i < sizeof all / sizeof *all; i++)
    if (!(*all[i].to = (void *)GetProcAddress(lib, all[i].name))) mf.why = HRESULT_FROM_WIN32(ERROR_PROC_NOT_FOUND);
  if (FAILED(mf.why)) return TRUE;
  // Never shut down: the process ends first.
  mf.step = CWIN_MFT_STARTUP;
  mf.why = mf.startup(MF_VERSION, MFSTARTUP_FULL);
  return TRUE;
}

// The events of an asynchronous encoder, counted. It outlives the encoder for as long as Media Foundation holds on to it.
typedef struct {
  IMFAsyncCallback callback;
  LONG refs;
  IMFMediaEventGenerator *from;
  SRWLOCK lock;
  CONDITION_VARIABLE came;
  uint32_t need, have;
  HRESULT failed;
  uint32_t failed_kind;
} events;

struct cwin_mft {
  cwin_gpu *gpu;
  ID3D11Device *device;
  ID3D11DeviceContext *context;
  IMFTransform *transform;
  ICodecAPI *codec;
  IMFDXGIDeviceManager *manager;
  events *events;  // NULL for one that is not asynchronous
  int provides_samples;
  uint32_t out_size;
  IMFMediaBuffer *kept;  // the access unit to take
  DWORD kept_size;

  // BGRA to NV12 on the GPU's video processor, for an encoder that takes no BGRA.
  ID3D11VideoDevice *video;
  ID3D11VideoContext *video_context;
  ID3D11VideoProcessorEnumerator *enumerator;
  ID3D11VideoProcessor *processor;
  ID3D11Texture2D *nv12;
  ID3D11VideoProcessorOutputView *nv12_view;
  struct { ID3D11Texture2D *texture; ID3D11VideoProcessorInputView *view; } inputs[4];
};

// ---- events ----

static HRESULT STDMETHODCALLTYPE ev_query(IMFAsyncCallback *c, REFIID id, void **out) {
  *out = NULL;
  if (!IsEqualGUID(id, &IID_IUnknown) && !IsEqualGUID(id, &IID_IMFAsyncCallback)) return E_NOINTERFACE;
  *out = c;
  InterlockedIncrement(&((events *)c)->refs);
  return S_OK;
}

static ULONG STDMETHODCALLTYPE ev_add(IMFAsyncCallback *c) { return (ULONG)InterlockedIncrement(&((events *)c)->refs); }

static ULONG STDMETHODCALLTYPE ev_release(IMFAsyncCallback *c) {
  events *e = (events *)c;
  LONG left = InterlockedDecrement(&e->refs);
  if (!left) {
    RELEASE(e->from);
    free(e);
  }
  return (ULONG)left;
}

static HRESULT STDMETHODCALLTYPE ev_parameters(IMFAsyncCallback *c, DWORD *flags, DWORD *queue) {
  (void)c;
  (void)flags;
  (void)queue;
  return E_NOTIMPL;
}

static HRESULT STDMETHODCALLTYPE ev_invoke(IMFAsyncCallback *c, IMFAsyncResult *result) {
  events *e = (events *)c;
  IMFMediaEvent *ev = NULL;
  MediaEventType kind = MEUnknown;
  HRESULT status = S_OK, hr = IMFMediaEventGenerator_EndGetEvent(e->from, result, &ev);
  if (SUCCEEDED(hr)) {
    IMFMediaEvent_GetType(ev, &kind);
    IMFMediaEvent_GetStatus(ev, &status);
    RELEASE(ev);
  }
  AcquireSRWLockExclusive(&e->lock);
  if (FAILED(hr)) {
    e->failed = hr;
  } else if (kind == METransformNeedInput) {
    e->need++;
  } else if (kind == METransformHaveOutput) {
    e->have++;
  } else if (FAILED(status)) {
    e->failed = status;
    e->failed_kind = (uint32_t)kind;
  }
  WakeAllConditionVariable(&e->came);
  ReleaseSRWLockExclusive(&e->lock);
  if (SUCCEEDED(hr)) IMFMediaEventGenerator_BeginGetEvent(e->from, c, NULL);
  return S_OK;
}

static IMFAsyncCallbackVtbl ev_table = {ev_query, ev_add, ev_release, ev_parameters, ev_invoke};

static HRESULT events_open(IMFTransform *t, events **out) {
  events *e = calloc(1, sizeof *e);
  if (!e) return E_OUTOFMEMORY;
  e->callback.lpVtbl = &ev_table;
  e->refs = 1;
  InitializeSRWLock(&e->lock);
  InitializeConditionVariable(&e->came);
  HRESULT hr = IMFTransform_QueryInterface(t, &IID_IMFMediaEventGenerator, (void **)&e->from);
  if (SUCCEEDED(hr)) hr = IMFMediaEventGenerator_BeginGetEvent(e->from, &e->callback, NULL);
  if (SUCCEEDED(hr)) *out = e;
  else ev_release(&e->callback);
  return hr;
}

int32_t cwin_mft_wait(cwin_mft *m, uint32_t for_output, uint32_t ms, cwin_fault *fault) {
  events *e = m->events;
  *fault = (cwin_fault){0, 0};
  if (!e) return 1;
  ULONGLONG until = GetTickCount64() + ms;
  AcquireSRWLockExclusive(&e->lock);
  for (;;) {
    ULONGLONG now = GetTickCount64();
    if (FAILED(e->failed) || (for_output ? e->have : e->need) || now >= until) break;
    SleepConditionVariableSRW(&e->came, &e->lock, (DWORD)(until - now), 0);
  }
  int32_t is = (for_output ? e->have : e->need) != 0;
  if (!is && FAILED(e->failed)) {
    *fault = (cwin_fault){CWIN_MFT_EVENT, (uint32_t)e->failed};
    is = -1;
  }
  ReleaseSRWLockExclusive(&e->lock);
  return is;
}

static void count_down(events *e, int is_output) {
  if (!e) return;
  AcquireSRWLockExclusive(&e->lock);
  uint32_t *n = is_output ? &e->have : &e->need;
  if (*n) --*n;
  ReleaseSRWLockExclusive(&e->lock);
}

// ---- opening ----

static uint32_t activations(int64_t luid, IMFActivate ***all) {
  IMFAttributes *a = NULL;
  UINT32 n = 0;
  MFT_REGISTER_TYPE_INFO out = {MFMediaType_Video, MFVideoFormat_H264};
  LUID id = {(DWORD)luid, (LONG)(luid >> 32)};
  *all = NULL;
  // With the adapter's LUID: MFTEnumEx lists every adapter's encoders and says nothing of which is whose.
  if (FAILED(mf.attributes(&a, 1))) return 0;
  HRESULT hr = IMFAttributes_SetBlob(a, &MFT_ENUM_ADAPTER_LUID, (const UINT8 *)&id, sizeof id);
  if (SUCCEEDED(hr))
    hr = mf.enumerate(MFT_CATEGORY_VIDEO_ENCODER, MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_SORTANDFILTER, NULL, &out, a, all, &n);
  RELEASE(a);
  return SUCCEEDED(hr) && *all ? n : 0;
}

static void drop_activations(IMFActivate **all, uint32_t n) {
  for (uint32_t i = 0; i < n; i++) RELEASE(all[i]);
  CoTaskMemFree(all);
}

static void name_of(IMFActivate *a, uint16_t *out, size_t len) {
  UINT32 n = 0;
  out[0] = 0;
  if (FAILED(IMFActivate_GetString(a, &MFT_FRIENDLY_NAME_Attribute, (WCHAR *)out, (UINT32)len, &n))) out[0] = 0;
}

uint32_t cwin_mft_count(int64_t luid, uint16_t *name, size_t len) {
  IMFActivate **all;
  InitOnceExecuteOnce(&mf_once, open_mf, NULL, NULL);
  if (len) name[0] = 0;
  if (FAILED(mf.why)) return 0;
  uint32_t n = activations(luid, &all);
  if (n && len) name_of(all[0], name, len);
  drop_activations(all, n);
  return n;
}

static int set_value(cwin_mft *m, const GUID *what, VARTYPE type, uint32_t value) {
  VARIANT v = {.vt = type};
  if (!m->codec) return 0;
  if (type == VT_BOOL) v.boolVal = value ? VARIANT_TRUE : VARIANT_FALSE;
  else v.ulVal = value;
  return ICodecAPI_IsSupported(m->codec, what) == S_OK && SUCCEEDED(ICodecAPI_SetValue(m->codec, what, &v));
}

static HRESULT video_type(const cwin_mft_setup *s, const GUID *subtype, IMFMediaType **out) {
  HRESULT hr = mf.type(out);
  if (SUCCEEDED(hr)) hr = IMFMediaType_SetGUID(*out, &MF_MT_MAJOR_TYPE, &MFMediaType_Video);
  if (SUCCEEDED(hr)) hr = IMFMediaType_SetGUID(*out, &MF_MT_SUBTYPE, subtype);
  if (SUCCEEDED(hr)) hr = IMFMediaType_SetUINT64(*out, &MF_MT_FRAME_SIZE, (UINT64)s->width << 32 | s->height);
  if (SUCCEEDED(hr)) hr = IMFMediaType_SetUINT64(*out, &MF_MT_FRAME_RATE, (UINT64)s->fps << 32 | 1);
  if (SUCCEEDED(hr)) hr = IMFMediaType_SetUINT64(*out, &MF_MT_PIXEL_ASPECT_RATIO, (UINT64)1 << 32 | 1);
  if (SUCCEEDED(hr)) hr = IMFMediaType_SetUINT32(*out, &MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
  return hr;
}

static HRESULT set_output_type(cwin_mft *m, const cwin_mft_setup *s) {
  IMFMediaType *t = NULL;
  HRESULT hr = video_type(s, &MFVideoFormat_H264, &t);
  if (SUCCEEDED(hr)) hr = IMFMediaType_SetUINT32(t, &MF_MT_AVG_BITRATE, s->bps);
  if (SUCCEEDED(hr)) hr = IMFMediaType_SetUINT32(t, &MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_High);
  if (SUCCEEDED(hr)) {
    // sRGB in BT.601 limited range, as castd's other encoders signal.
    IMFMediaType_SetUINT32(t, &MF_MT_VIDEO_NOMINAL_RANGE, MFNominalRange_16_235);
    IMFMediaType_SetUINT32(t, &MF_MT_YUV_MATRIX, MFVideoTransferMatrix_BT601);
    IMFMediaType_SetUINT32(t, &MF_MT_VIDEO_PRIMARIES, MFVideoPrimaries_BT709);
    IMFMediaType_SetUINT32(t, &MF_MT_TRANSFER_FUNCTION, MFVideoTransFunc_sRGB);
    hr = IMFTransform_SetOutputType(m->transform, 0, t, 0);
  }
  RELEASE(t);
  return hr;
}

static int reads_bgra(cwin_mft *m) {
  IMFMediaType *t = NULL;
  int is = 0;
  for (DWORD i = 0; !is && i < 256 && SUCCEEDED(IMFTransform_GetInputAvailableType(m->transform, 0, i, &t)); i++) {
    GUID subtype;
    is = SUCCEEDED(IMFMediaType_GetGUID(t, &MF_MT_SUBTYPE, &subtype)) && IsEqualGUID(&subtype, &MFVideoFormat_ARGB32);
    RELEASE(t);
  }
  return is;
}

static HRESULT set_input_type(cwin_mft *m, const cwin_mft_setup *s, const GUID *subtype) {
  IMFMediaType *t = NULL;
  HRESULT hr = video_type(s, subtype, &t);
  if (SUCCEEDED(hr)) hr = IMFTransform_SetInputType(m->transform, 0, t, 0);
  RELEASE(t);
  return hr;
}

static HRESULT open_converter(cwin_mft *m, const cwin_mft_setup *s) {
  DXGI_RATIONAL rate = {s->fps, 1};
  D3D11_VIDEO_PROCESSOR_CONTENT_DESC d = {D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE, rate, s->width, s->height, rate, s->width,
                                          s->height, D3D11_VIDEO_USAGE_OPTIMAL_SPEED};
  D3D11_TEXTURE2D_DESC t = {.Width = s->width, .Height = s->height, .MipLevels = 1, .ArraySize = 1, .Format = DXGI_FORMAT_NV12,
                            .SampleDesc = {1, 0}, .Usage = D3D11_USAGE_DEFAULT, .BindFlags = D3D11_BIND_RENDER_TARGET};
  D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC v = {.ViewDimension = D3D11_VPOV_DIMENSION_TEXTURE2D};
  ID3D11VideoContext1 *c1 = NULL;
  HRESULT hr = ID3D11Device_QueryInterface(m->device, &IID_ID3D11VideoDevice, (void **)&m->video);
  if (SUCCEEDED(hr)) hr = ID3D11DeviceContext_QueryInterface(m->context, &IID_ID3D11VideoContext, (void **)&m->video_context);
  if (SUCCEEDED(hr)) hr = ID3D11VideoDevice_CreateVideoProcessorEnumerator(m->video, &d, &m->enumerator);
  if (SUCCEEDED(hr)) hr = ID3D11VideoDevice_CreateVideoProcessor(m->video, m->enumerator, 0, &m->processor);
  if (SUCCEEDED(hr)) hr = ID3D11Device_CreateTexture2D(m->device, &t, NULL, &m->nv12);
  if (SUCCEEDED(hr))
    hr = ID3D11VideoDevice_CreateVideoProcessorOutputView(m->video, (ID3D11Resource *)m->nv12, m->enumerator, &v, &m->nv12_view);
  if (FAILED(hr)) return hr;
  if (SUCCEEDED(ID3D11VideoContext_QueryInterface(m->video_context, &IID_ID3D11VideoContext1, (void **)&c1))) {
    ID3D11VideoContext1_VideoProcessorSetStreamColorSpace1(c1, m->processor, 0, DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709);
    ID3D11VideoContext1_VideoProcessorSetOutputColorSpace1(c1, m->processor, DXGI_COLOR_SPACE_YCBCR_STUDIO_G22_LEFT_P601);
    RELEASE(c1);
  }
  ID3D11VideoContext_VideoProcessorSetStreamAutoProcessingMode(m->video_context, m->processor, 0, FALSE);
  return S_OK;
}

// Everything up to the first picture; `step` says where it stopped.
static HRESULT open_transform(cwin_mft *m, int64_t luid, const cwin_mft_setup *s, cwin_mft_info *info, int32_t *step) {
  IMFActivate **all;
  IMFAttributes *a = NULL;
  UINT token = 0;
  UINT32 is_async = 0;
  MFT_OUTPUT_STREAM_INFO stream;
  uint32_t n = activations(luid, &all);
  *step = CWIN_MFT_NONE;
  HRESULT hr = n ? S_OK : MF_E_NOT_FOUND;
  if (n) {
    name_of(all[0], info->name, 128);
    *step = CWIN_MFT_ACTIVATE;
    hr = IMFActivate_ActivateObject(all[0], &IID_IMFTransform, (void **)&m->transform);
  }
  drop_activations(all, n);
  if (FAILED(hr)) return hr;
  *step = CWIN_MFT_ATTRIBUTES;
  if (FAILED(hr = IMFTransform_GetAttributes(m->transform, &a))) return hr;
  if (FAILED(IMFAttributes_GetUINT32(a, &MF_TRANSFORM_ASYNC, &is_async))) is_async = 0;
  *step = CWIN_MFT_UNLOCK;
  if (is_async) hr = IMFAttributes_SetUINT32(a, &MF_TRANSFORM_ASYNC_UNLOCK, TRUE);
  IMFAttributes_SetUINT32(a, &MF_LOW_LATENCY, TRUE);
  RELEASE(a);
  if (FAILED(hr)) return hr;
  *step = CWIN_MFT_MANAGER;
  if (FAILED(hr = mf.manager(&token, &m->manager))) return hr;
  *step = CWIN_MFT_DEVICE;
  if (FAILED(hr = IMFDXGIDeviceManager_ResetDevice(m->manager, (IUnknown *)m->device, token))) return hr;
  *step = CWIN_MFT_D3D;
  if (FAILED(hr = IMFTransform_ProcessMessage(m->transform, MFT_MESSAGE_SET_D3D_MANAGER, (ULONG_PTR)m->manager))) return hr;
  if (FAILED(IMFTransform_QueryInterface(m->transform, &IID_ICodecAPI, (void **)&m->codec))) m->codec = NULL;
  *step = CWIN_MFT_EVENT;
  if (is_async && FAILED(hr = events_open(m->transform, &m->events))) return hr;
  info->is_async = is_async != 0;

  // Rate control first: some encoders take its mode only before their media types.
  set_value(m, &low_latency, VT_BOOL, 1);
  info->is_low_delay = (uint32_t)set_value(m, &rate_control, VT_UI4, eAVEncCommonRateControlMode_LowDelayVBR);
  if (!info->is_low_delay) set_value(m, &rate_control, VT_UI4, eAVEncCommonRateControlMode_PeakConstrainedVBR);
  set_value(m, &mean_bps, VT_UI4, s->bps);
  set_value(m, &max_bps, VT_UI4, s->peak_bps);
  set_value(m, &b_pictures, VT_UI4, 0);
  // No periodic keyframes: castd asks for one when a viewer needs it.
  if (!set_value(m, &gop_size, VT_UI4, UINT32_MAX >> 1)) set_value(m, &gop_size, VT_UI4, 65535);
  set_value(m, &cabac, VT_BOOL, 1);
  info->has_min_qp = (uint32_t)set_value(m, &min_qp, VT_UI4, s->min_qp);

  *step = CWIN_MFT_OUTPUT_TYPE;
  if (FAILED(hr = set_output_type(m, s))) return hr;
  // BGRA straight in where the encoder takes it; else NV12, converted on the GPU.
  int is_bgra = !s->nv12 && reads_bgra(m) && SUCCEEDED(set_input_type(m, s, &MFVideoFormat_ARGB32));
  if (!is_bgra) {
    *step = CWIN_MFT_INPUT_TYPE;
    if (FAILED(hr = set_input_type(m, s, &MFVideoFormat_NV12))) return hr;
    *step = CWIN_MFT_CONVERTER;
    if (FAILED(hr = open_converter(m, s))) return hr;
  }
  info->is_nv12 = !is_bgra;
  memset(&stream, 0, sizeof stream);
  if (SUCCEEDED(IMFTransform_GetOutputStreamInfo(m->transform, 0, &stream)))
    m->provides_samples = (stream.dwFlags & MFT_OUTPUT_STREAM_PROVIDES_SAMPLES) != 0;
  m->out_size = stream.cbSize > 1 << 20 ? stream.cbSize : 1 << 20;
  *step = CWIN_MFT_BEGIN;
  if (FAILED(hr = IMFTransform_ProcessMessage(m->transform, MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0))) return hr;
  return IMFTransform_ProcessMessage(m->transform, MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0);
}

cwin_mft *cwin_mft_open(cwin_gpu *g, int64_t luid, const cwin_mft_setup *setup, cwin_mft_info *info, cwin_fault *fault) {
  InitOnceExecuteOnce(&mf_once, open_mf, NULL, NULL);
  memset(info, 0, sizeof *info);
  *fault = (cwin_fault){mf.step, (uint32_t)mf.why};
  if (FAILED(mf.why)) return NULL;
  cwin_mft *m = calloc(1, sizeof *m);
  *fault = (cwin_fault){CWIN_MFT_ACTIVATE, (uint32_t)E_OUTOFMEMORY};
  if (!m) return NULL;
  m->device = (ID3D11Device *)(uintptr_t)cwin_gpu_device(g);
  ID3D11Device_AddRef(m->device);
  ID3D11Device_GetImmediateContext(m->device, &m->context);
  HRESULT hr = open_transform(m, luid, setup, info, &fault->step);
  fault->code = (uint32_t)hr;
  if (SUCCEEDED(hr)) return m;
  cwin_mft_close(m);
  return NULL;
}

void cwin_mft_close(cwin_mft *m) {
  if (!m) return;
  RELEASE(m->kept);
  if (m->transform) {
    IMFShutdown *s = NULL;
    IMFTransform_ProcessMessage(m->transform, MFT_MESSAGE_NOTIFY_END_OF_STREAM, 0);
    IMFTransform_ProcessMessage(m->transform, MFT_MESSAGE_NOTIFY_END_STREAMING, 0);
    IMFTransform_ProcessMessage(m->transform, MFT_MESSAGE_COMMAND_FLUSH, 0);
    if (SUCCEEDED(IMFTransform_QueryInterface(m->transform, &IID_IMFShutdown, (void **)&s))) {
      IMFShutdown_Shutdown(s);
      RELEASE(s);
    }
  }
  for (int i = 0; i < 4; i++) {
    RELEASE(m->inputs[i].view);
    RELEASE(m->inputs[i].texture);
  }
  RELEASE(m->nv12_view);
  RELEASE(m->nv12);
  RELEASE(m->processor);
  RELEASE(m->enumerator);
  RELEASE(m->video_context);
  RELEASE(m->video);
  RELEASE(m->codec);
  RELEASE(m->transform);
  RELEASE(m->manager);
  if (m->events) ev_release(&m->events->callback);
  RELEASE(m->context);
  RELEASE(m->device);
  free(m);
}

uint32_t cwin_mft_header(cwin_mft *m, uint8_t *out, size_t len) {
  IMFMediaType *t = NULL;
  UINT32 size = 0;
  if (FAILED(IMFTransform_GetOutputCurrentType(m->transform, 0, &t))) return 0;
  if (FAILED(IMFMediaType_GetBlobSize(t, &MF_MT_MPEG_SEQUENCE_HEADER, &size)) || size > len ||
      FAILED(IMFMediaType_GetBlob(t, &MF_MT_MPEG_SEQUENCE_HEADER, out, (UINT32)len, &size)))
    size = 0;
  RELEASE(t);
  return size;
}

uint32_t cwin_mft_set(cwin_mft *m, uint32_t what, uint32_t value) {
  const GUID *id = what == CWIN_MFT_SET_BITRATE ? &mean_bps : what == CWIN_MFT_SET_MIN_QP ? &min_qp : &force_key;
  return (uint32_t)set_value(m, id, VT_UI4, value);
}

// ---- pictures ----

// The frame as NV12, in the encoder's one texture for it.
static HRESULT convert(cwin_mft *m, ID3D11Texture2D *from) {
  ID3D11VideoProcessorInputView *view = NULL;
  for (int i = 0; i < 4; i++)
    if (m->inputs[i].texture == from) view = m->inputs[i].view;
  if (!view) {
    // The pipeline has two frames; the view of the oldest goes when there were ever more.
    D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC d = {.ViewDimension = D3D11_VPIV_DIMENSION_TEXTURE2D};
    HRESULT hr = ID3D11VideoDevice_CreateVideoProcessorInputView(m->video, (ID3D11Resource *)from, m->enumerator, &d, &view);
    if (FAILED(hr)) return hr;
    RELEASE(m->inputs[0].view);
    RELEASE(m->inputs[0].texture);
    memmove(m->inputs, m->inputs + 1, 3 * sizeof *m->inputs);
    ID3D11Texture2D_AddRef(from);
    m->inputs[3].texture = from;
    m->inputs[3].view = view;
  }
  D3D11_VIDEO_PROCESSOR_STREAM s = {.Enable = TRUE, .pInputSurface = view};
  return ID3D11VideoContext_VideoProcessorBlt(m->video_context, m->processor, m->nv12_view, 0, 1, &s);
}

int32_t cwin_mft_give(cwin_mft *m, uint64_t texture, int64_t time_100ns, int64_t length_100ns, cwin_fault *fault) {
  ID3D11Texture2D *t = (ID3D11Texture2D *)(uintptr_t)texture;
  ID3D11Device *of = NULL;
  IMFMediaBuffer *b = NULL;
  IMF2DBuffer *b2 = NULL;
  IMFSample *s = NULL;
  DWORD len = 0;
  *fault = (cwin_fault){CWIN_MFT_CONVERT, 0};
  ID3D11Texture2D_GetDevice(t, &of);
  int is_ours = of == m->device;
  RELEASE(of);
  // A frame of another GPU is refused rather than misread.
  if (!is_ours) return fault->code = (uint32_t)E_INVALIDARG, -1;
  HRESULT hr = m->processor ? convert(m, t) : S_OK;
  if (SUCCEEDED(hr)) {
    fault->step = CWIN_MFT_SAMPLE;
    hr = mf.surface(&IID_ID3D11Texture2D, (IUnknown *)(m->processor ? m->nv12 : t), 0, FALSE, &b);
  }
  if (SUCCEEDED(hr) && SUCCEEDED(IMFMediaBuffer_QueryInterface(b, &IID_IMF2DBuffer, (void **)&b2))) {
    if (SUCCEEDED(IMF2DBuffer_GetContiguousLength(b2, &len))) IMFMediaBuffer_SetCurrentLength(b, len);
    RELEASE(b2);
  }
  if (SUCCEEDED(hr)) hr = mf.sample(&s);
  if (SUCCEEDED(hr)) hr = IMFSample_AddBuffer(s, b);
  if (SUCCEEDED(hr)) hr = IMFSample_SetSampleTime(s, time_100ns);
  if (SUCCEEDED(hr)) hr = IMFSample_SetSampleDuration(s, length_100ns);
  if (SUCCEEDED(hr)) {
    fault->step = CWIN_MFT_INPUT;
    hr = IMFTransform_ProcessInput(m->transform, 0, s, 0);
    if (SUCCEEDED(hr)) count_down(m->events, 0);
  }
  RELEASE(s);
  RELEASE(b);
  fault->code = (uint32_t)hr;
  return SUCCEEDED(hr) ? 0 : -1;
}

int32_t cwin_mft_output(cwin_mft *m, uint32_t *size, uint32_t *is_key, cwin_fault *fault) {
  *size = *is_key = 0;
  *fault = (cwin_fault){0, 0};
  RELEASE(m->kept);
  count_down(m->events, 1);
  for (int tries = 0; tries < 8; tries++) {
    MFT_OUTPUT_DATA_BUFFER o;
    DWORD status = 0;
    memset(&o, 0, sizeof o);
    HRESULT hr = S_OK;
    if (!m->provides_samples) {
      IMFMediaBuffer *b = NULL;
      hr = mf.sample(&o.pSample);
      if (SUCCEEDED(hr)) hr = mf.memory(m->out_size, &b);
      if (SUCCEEDED(hr)) hr = IMFSample_AddBuffer(o.pSample, b);
      RELEASE(b);
      fault->step = CWIN_MFT_SAMPLE;
    }
    if (SUCCEEDED(hr)) {
      fault->step = CWIN_MFT_OUTPUT;
      hr = IMFTransform_ProcessOutput(m->transform, 0, 1, &o, &status);
    }
    if (o.pEvents) IMFCollection_Release(o.pEvents);
    if (SUCCEEDED(hr)) {
      if (!o.pSample) return 0;
      UINT32 clean = 0;
      fault->step = CWIN_MFT_READ;
      if (SUCCEEDED(IMFSample_GetUINT32(o.pSample, &MFSampleExtension_CleanPoint, &clean))) *is_key = clean != 0;
      hr = IMFSample_ConvertToContiguousBuffer(o.pSample, &m->kept);
      if (SUCCEEDED(hr)) hr = IMFMediaBuffer_GetCurrentLength(m->kept, &m->kept_size);
      RELEASE(o.pSample);
      fault->code = (uint32_t)hr;
      if (FAILED(hr)) return -1;
      *size = m->kept_size;
      return 1;
    }
    RELEASE(o.pSample);
    if (hr == MF_E_TRANSFORM_NEED_MORE_INPUT) return 0;
    if (hr != MF_E_TRANSFORM_STREAM_CHANGE) return fault->code = (uint32_t)hr, -1;
    // The encoder settled its output type: the one it offers is taken and it is asked again.
    IMFMediaType *t = NULL;
    fault->step = CWIN_MFT_OUTPUT_TYPE;
    hr = IMFTransform_GetOutputAvailableType(m->transform, 0, 0, &t);
    if (SUCCEEDED(hr)) hr = IMFTransform_SetOutputType(m->transform, 0, t, 0);
    RELEASE(t);
    if (FAILED(hr)) return fault->code = (uint32_t)hr, -1;
    // An asynchronous one says when the output is ready again.
    if (m->events) return 0;
  }
  return 0;
}

int32_t cwin_mft_take(cwin_mft *m, uint8_t *out, size_t len, cwin_fault *fault) {
  BYTE *from = NULL;
  *fault = (cwin_fault){CWIN_MFT_READ, (uint32_t)E_INVALIDARG};
  if (!m->kept || len != m->kept_size) return -1;
  HRESULT hr = IMFMediaBuffer_Lock(m->kept, &from, NULL, NULL);
  fault->code = (uint32_t)hr;
  if (SUCCEEDED(hr)) {
    memcpy(out, from, len);
    IMFMediaBuffer_Unlock(m->kept);
  }
  RELEASE(m->kept);
  return SUCCEEDED(hr) ? 0 : -1;
}
#endif
