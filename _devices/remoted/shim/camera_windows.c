#include "camera_windows.h"
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#define COBJMACROS
#define CINTERFACE
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#endif
#include <winsock2.h>
#include <windows.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mfobjects.h>
#include <mfreadwrite.h>
#include <mferror.h>
#include <strmif.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

_Static_assert(sizeof(itr_camera_found) == 2564 && sizeof(itr_camera_type) == 24 && sizeof(itr_camera_property) == 16 &&
                   sizeof(itr_camera_control) == 32 && sizeof(itr_camera_frame) == 32,
               "remoted.camera.media_foundation's sizes");
_Static_assert((uint32_t)MF_E_VIDEO_RECORDING_DEVICE_INVALIDATED == 0xC00D3EA2 &&
                   (uint32_t)MF_E_VIDEO_RECORDING_DEVICE_PREEMPTED == 0xC00D3EA3 &&
                   (uint32_t)MF_E_HW_MFT_FAILED_START_STREAMING == 0xC00D3704 && MF_SOURCE_READERF_ERROR == 1 &&
                   MF_SOURCE_READERF_ENDOFSTREAM == 2,
               "remoted.camera.media_foundation's numbers");

#define RELEASE(p) \
  do { \
    if (p) { (p)->lpVtbl->Release(p); (p) = NULL; } \
  } while (0)

// No import library has these for C.
static const GUID iid_reader_callback = {0xdeec8d99, 0xfa1d, 0x4d82, {0x84, 0xc2, 0x2c, 0x89, 0x69, 0x94, 0x48, 0x67}};
static const GUID iid_media_source = {0x279a808d, 0xaec7, 0x40c8, {0x9c, 0x6b, 0xa6, 0xb4, 0x92, 0xc7, 0x8a, 0x66}};
static const GUID iid_2d = {0x7dc9d5f9, 0x9ed9, 0x44ec, {0x9b, 0xbf, 0x06, 0x00, 0xbb, 0x58, 0x9f, 0xbb}};
static const GUID iid_2d2 = {0x33ae5ea6, 0x4316, 0x436f, {0x8d, 0xdd, 0xd7, 0x3d, 0x22, 0xf8, 0x29, 0xec}};
static const GUID iid_proc_amp = {0xc6e13360, 0x30ac, 0x11d0, {0xa1, 0x8c, 0x00, 0xa0, 0xc9, 0x11, 0x89, 0x56}};
static const GUID iid_camera_control = {0xc6e13370, 0x30ac, 0x11d0, {0xa1, 0x8c, 0x00, 0xa0, 0xc9, 0x11, 0x89, 0x56}};
static const GUID sensor_cameras = {0x24e552d7, 0x6523, 0x47f7, {0xa6, 0x47, 0xd3, 0x46, 0x5b, 0xf1, 0xf5, 0xca}};
static const GUID iid_unknown = {0, 0, 0, {0xc0, 0, 0, 0, 0, 0, 0, 0x46}};

// The most of anything a driver may list.
enum { MOST_CAMERAS = 64, MOST_TYPES = 4096, MOST_PROPERTIES = 64 };
enum { FIRST_VIDEO = (int)MF_SOURCE_READER_FIRST_VIDEO_STREAM };

// Media Foundation. An edition of Windows without the media features does not have it, so it is opened at run time.
static struct {
  HRESULT why;
  HRESULT(WINAPI *startup)(ULONG, DWORD);
  HRESULT(WINAPI *attributes)(IMFAttributes **, UINT32);
  HRESULT(WINAPI *enumerate)(IMFAttributes *, IMFActivate ***, UINT32 *);
  HRESULT(WINAPI *reader)(IMFMediaSource *, IMFAttributes *, IMFSourceReader **);
} mf;
static INIT_ONCE mf_once = INIT_ONCE_STATIC_INIT;

static BOOL CALLBACK open_mf(PINIT_ONCE once, PVOID param, PVOID *context) {
  (void)once;
  (void)param;
  (void)context;
  WSADATA data;
  WSAStartup(MAKEWORD(2, 2), &data);
  CO_MTA_USAGE_COOKIE cookie;
  // Every thread of this process is in the multithreaded apartment, one that joined none too.
  CoIncrementMTAUsage(&cookie);
  struct { const wchar_t *lib; const char *name; void **to; } all[] = {
      {L"mfplat.dll", "MFStartup", (void **)&mf.startup},
      {L"mfplat.dll", "MFCreateAttributes", (void **)&mf.attributes},
      {L"mf.dll", "MFEnumDeviceSources", (void **)&mf.enumerate},
      {L"mfreadwrite.dll", "MFCreateSourceReaderFromMediaSource", (void **)&mf.reader},
  };
  for (size_t i = 0; i < sizeof all / sizeof *all; i++) {
    HMODULE lib = LoadLibraryExW(all[i].lib, NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
    *all[i].to = lib ? (void *)GetProcAddress(lib, all[i].name) : NULL;
    if (!*all[i].to) {
      mf.why = HRESULT_FROM_WIN32(GetLastError());
      return TRUE;
    }
  }
  // Never shut down: the process ends first.
  mf.why = mf.startup(MF_VERSION, MFSTARTUP_FULL);
  return TRUE;
}

static SOCKET bell_to(uint16_t port) {
  struct sockaddr_in at = {.sin_family = AF_INET, .sin_port = htons(port), .sin_addr.s_addr = htonl(INADDR_LOOPBACK)};
  SOCKET s = WSASocketW(AF_INET, SOCK_DGRAM, IPPROTO_UDP, NULL, 0, WSA_FLAG_OVERLAPPED | WSA_FLAG_NO_HANDLE_INHERIT);
  if (s != INVALID_SOCKET && connect(s, (struct sockaddr *)&at, sizeof at)) {
    closesocket(s);
    s = INVALID_SOCKET;
  }
  return s;
}

static void ring_once(uint16_t port) {
  SOCKET s = bell_to(port);
  if (s == INVALID_SOCKET) return;
  send(s, "!", 1, 0);
  closesocket(s);
}

// ---- where frames come ----

// It outlives the reader for as long as Media Foundation holds on to it.
typedef struct {
  IMFSourceReaderCallback callback;
  LONG refs;
  SRWLOCK lock;
  uint16_t port;
  int is_asked, is_there, is_over;
  itr_camera_frame said;
  IMFSample *sample;
} inbox;

static HRESULT STDMETHODCALLTYPE i_query(IMFSourceReaderCallback *c, REFIID id, void **out) {
  *out = NULL;
  if (!IsEqualGUID(id, &iid_unknown) && !IsEqualGUID(id, &iid_reader_callback)) return E_NOINTERFACE;
  *out = c;
  InterlockedIncrement(&((inbox *)c)->refs);
  return S_OK;
}
static ULONG STDMETHODCALLTYPE i_add(IMFSourceReaderCallback *c) { return (ULONG)InterlockedIncrement(&((inbox *)c)->refs); }
static ULONG STDMETHODCALLTYPE i_release(IMFSourceReaderCallback *c) {
  inbox *i = (inbox *)c;
  LONG left = InterlockedDecrement(&i->refs);
  if (!left) {
    RELEASE(i->sample);
    free(i);
  }
  return (ULONG)left;
}
static HRESULT STDMETHODCALLTYPE i_sample(IMFSourceReaderCallback *c, HRESULT code, DWORD stream, DWORD flags, LONGLONG time,
                                          IMFSample *sample) {
  (void)stream;
  inbox *i = (inbox *)c;
  uint16_t port = 0;
  AcquireSRWLockExclusive(&i->lock);
  i->is_asked = 0;
  if (!i->is_over) {
    RELEASE(i->sample);
    i->said = (itr_camera_frame){.time = time, .code = (uint32_t)code, .flags = flags};
    i->sample = sample;
    if (sample) IMFSample_AddRef(sample);
    i->is_there = 1;
    port = i->port;
  }
  ReleaseSRWLockExclusive(&i->lock);
  if (port) ring_once(port);
  return S_OK;
}
static HRESULT STDMETHODCALLTYPE i_flush(IMFSourceReaderCallback *c, DWORD stream) {
  (void)c;
  (void)stream;
  return S_OK;
}
static HRESULT STDMETHODCALLTYPE i_event(IMFSourceReaderCallback *c, DWORD stream, IMFMediaEvent *event) {
  (void)c;
  (void)stream;
  (void)event;
  return S_OK;
}
static IMFSourceReaderCallbackVtbl i_table = {i_query, i_add, i_release, i_sample, i_flush, i_event};

// ---- a camera ----

typedef struct {
  LONG refs;
  // Of the job.
  volatile LONG is_running;
  uint32_t job;
  uint8_t *in;
  size_t in_len;
  uint16_t port;
  HRESULT code;
  uint32_t is_opening;
  uint8_t *out;
  size_t out_len;
  // Used by the job while one runs, else by whoever holds the handle.
  IMFActivate *activate;
  IMFMediaSource *source;
  IMFSourceReader *reader;
  inbox *inbox;
  IMFMediaBuffer *frame;
} camera;

static void let_go(camera *c) {
  RELEASE(c->frame);
  if (c->inbox) {
    AcquireSRWLockExclusive(&c->inbox->lock);
    c->inbox->is_over = 1;
    IMFSample *last = c->inbox->sample;
    c->inbox->sample = NULL;
    ReleaseSRWLockExclusive(&c->inbox->lock);
    RELEASE(last);
    i_release(&c->inbox->callback);
    c->inbox = NULL;
  }
  RELEASE(c->reader);
  if (c->source) {
    IMFMediaSource_Shutdown(c->source);
    RELEASE(c->source);
    IMFActivate_ShutdownObject(c->activate);
  }
}

static void release(camera *c) {
  if (InterlockedDecrement(&c->refs)) return;
  let_go(c);
  RELEASE(c->activate);
  free(c->in);
  free(c->out);
  free(c);
}

static HRESULT need_source(camera *c) {
  if (c->source) return S_OK;
  if (!c->activate) return E_UNEXPECTED;
  HRESULT hr = IMFActivate_ActivateObject(c->activate, &iid_media_source, (void **)&c->source);
  c->is_opening = FAILED(hr);
  return hr;
}

// Room for `count` more things of `size` in the answer.
static void *more(camera *c, size_t size, size_t count) {
  uint8_t *grown = realloc(c->out, c->out_len + size * count);
  if (!grown) return NULL;
  void *at = grown + c->out_len;
  memset(at, 0, size * count);
  c->out = grown;
  c->out_len += size * count;
  return at;
}

// The cameras of one category; of the default one, webcams, without.
static HRESULT cameras_of(const GUID *category, IMFActivate ***all, UINT32 *count) {
  IMFAttributes *a = NULL;
  *all = NULL;
  *count = 0;
  HRESULT hr = mf.attributes(&a, 2);
  if (SUCCEEDED(hr))
    hr = IMFAttributes_SetGUID(a, &MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE, &MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE_VIDCAP_GUID);
  if (SUCCEEDED(hr) && category) hr = IMFAttributes_SetGUID(a, &MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE_VIDCAP_CATEGORY, category);
  if (SUCCEEDED(hr)) hr = mf.enumerate(a, all, count);
  RELEASE(a);
  return hr;
}

static void drop_all(IMFActivate **all, UINT32 count) {
  for (UINT32 i = 0; all && i < count; i++) RELEASE(all[i]);
  CoTaskMemFree(all);
}

static void text_of(IMFActivate *a, const GUID *key, uint16_t *out, size_t room) {
  WCHAR *value = NULL;
  UINT32 len = 0;
  if (FAILED(IMFActivate_GetAllocatedString(a, key, &value, &len)) || !value) return;
  size_t n = wcsnlen(value, room - 1);
  memcpy(out, value, n * sizeof *out);
  CoTaskMemFree(value);
}

static HRESULT list(camera *c) {
  for (int sensor = 0; sensor < 2; sensor++) {
    IMFActivate **all;
    UINT32 count;
    // A category Windows does not list is one without cameras.
    if (FAILED(cameras_of(sensor ? &sensor_cameras : NULL, &all, &count))) continue;
    for (UINT32 i = 0; all && i < count && i < MOST_CAMERAS; i++) {
      itr_camera_found *one = all[i] ? more(c, sizeof *one, 1) : NULL;
      if (!one) continue;
      one->is_sensor = (uint32_t)sensor;
      text_of(all[i], &MF_DEVSOURCE_ATTRIBUTE_FRIENDLY_NAME, one->name, 256);
      text_of(all[i], &MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE_VIDCAP_SYMBOLIC_LINK, one->link, 1024);
    }
    drop_all(all, count);
  }
  return S_OK;
}

static HRESULT open_one(camera *c) {
  uint16_t want[1024] = {0};
  if (c->in_len >= sizeof want) return S_FALSE;
  memcpy(want, c->in, c->in_len);
  for (int sensor = 0; sensor < 2 && !c->activate; sensor++) {
    IMFActivate **all;
    UINT32 count;
    if (FAILED(cameras_of(sensor ? &sensor_cameras : NULL, &all, &count))) continue;
    for (UINT32 i = 0; all && i < count && !c->activate; i++) {
      uint16_t link[1024] = {0};
      if (all[i]) text_of(all[i], &MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE_VIDCAP_SYMBOLIC_LINK, link, 1024);
      if (!all[i] || memcmp(link, want, sizeof link)) continue;
      c->activate = all[i];
      all[i] = NULL;
    }
    drop_all(all, count);
  }
  return c->activate ? S_OK : S_FALSE;
}

static int type_of(IMFMediaType *type, itr_camera_type *out) {
  GUID sub;
  UINT64 size, rate;
  if (FAILED(IMFMediaType_GetGUID(type, &MF_MT_SUBTYPE, &sub)) || FAILED(IMFMediaType_GetUINT64(type, &MF_MT_FRAME_SIZE, &size)) ||
      FAILED(IMFMediaType_GetUINT64(type, &MF_MT_FRAME_RATE, &rate)))
    return 0;
  GUID fourcc = MFVideoFormat_Base;
  fourcc.Data1 = sub.Data1;
  if (!IsEqualGUID(&sub, &fourcc)) return 0;
  *out = (itr_camera_type){(uint32_t)(size >> 32), (uint32_t)size, (uint32_t)(rate >> 32), (uint32_t)rate, sub.Data1, 0};
  return 1;
}

// Of the first video stream, from the source's own description: no capture for it.
static HRESULT formats(camera *c) {
  IMFPresentationDescriptor *all = NULL;
  DWORD streams = 0;
  HRESULT hr = need_source(c);
  if (SUCCEEDED(hr)) hr = IMFMediaSource_CreatePresentationDescriptor(c->source, &all);
  if (SUCCEEDED(hr)) hr = IMFPresentationDescriptor_GetStreamDescriptorCount(all, &streams);
  int is_found = 0;
  for (DWORD i = 0; SUCCEEDED(hr) && i < streams && !is_found; i++) {
    BOOL selected;
    IMFStreamDescriptor *stream = NULL;
    IMFMediaTypeHandler *types = NULL;
    GUID major;
    DWORD count = 0;
    hr = IMFPresentationDescriptor_GetStreamDescriptorByIndex(all, i, &selected, &stream);
    if (SUCCEEDED(hr) && stream) hr = IMFStreamDescriptor_GetMediaTypeHandler(stream, &types);
    if (SUCCEEDED(hr) && types && SUCCEEDED(IMFMediaTypeHandler_GetMajorType(types, &major)) &&
        IsEqualGUID(&major, &MFMediaType_Video)) {
      is_found = 1;
      hr = IMFMediaTypeHandler_GetMediaTypeCount(types, &count);
      for (DWORD at = 0; SUCCEEDED(hr) && at <= count && at < MOST_TYPES; at++) {
        IMFMediaType *type = NULL;
        itr_camera_type found;
        // The current one comes last.
        HRESULT got = at < count ? IMFMediaTypeHandler_GetMediaTypeByIndex(types, at, &type)
                                 : IMFMediaTypeHandler_GetCurrentMediaType(types, &type);
        if (SUCCEEDED(got) && type && type_of(type, &found)) {
          found.is_current = at == count;
          itr_camera_type *one = more(c, sizeof *one, 1);
          if (one) *one = found;
        }
        RELEASE(type);
      }
    }
    RELEASE(types);
    RELEASE(stream);
  }
  RELEASE(all);
  return hr;
}

static HRESULT controls(camera *c) {
  HRESULT hr = need_source(c);
  if (FAILED(hr)) return hr;
  size_t count = c->in_len / sizeof(itr_camera_property);
  if (count > MOST_PROPERTIES) return E_INVALIDARG;
  itr_camera_control *out = more(c, sizeof *out, count);
  if (count && !out) return E_OUTOFMEMORY;
  IAMVideoProcAmp *amp = NULL;
  IAMCameraControl *control = NULL;
  IMFMediaSource_QueryInterface(c->source, &iid_proc_amp, (void **)&amp);
  IMFMediaSource_QueryInterface(c->source, &iid_camera_control, (void **)&control);
  for (size_t i = 0; i < count; i++) {
    itr_camera_property p;
    memcpy(&p, c->in + i * sizeof p, sizeof p);
    long min = 0, max = 0, step = 0, most_used = 0, caps = 0, value = 0, flags = 0;
    HRESULT got = E_NOINTERFACE;
    if (p.is_camera_control && control) {
      got = control->lpVtbl->GetRange(control, p.property, &min, &max, &step, &most_used, &caps);
      if (SUCCEEDED(got)) got = control->lpVtbl->Get(control, p.property, &value, &flags);
    } else if (!p.is_camera_control && amp) {
      got = amp->lpVtbl->GetRange(amp, p.property, &min, &max, &step, &most_used, &caps);
      if (SUCCEEDED(got)) got = amp->lpVtbl->Get(amp, p.property, &value, &flags);
    }
    if (SUCCEEDED(got)) out[i] = (itr_camera_control){1, min, max, step, most_used, caps, value, flags};
  }
  RELEASE(amp);
  RELEASE(control);
  return S_OK;
}

static HRESULT set(camera *c) {
  itr_camera_property p;
  if (c->in_len != sizeof p) return E_INVALIDARG;
  memcpy(&p, c->in, sizeof p);
  HRESULT hr = need_source(c);
  if (FAILED(hr)) return hr;
  IUnknown *on = NULL;
  hr = IMFMediaSource_QueryInterface(c->source, p.is_camera_control ? &iid_camera_control : &iid_proc_amp, (void **)&on);
  if (FAILED(hr)) return hr;
  if (p.is_camera_control) {
    IAMCameraControl *control = (IAMCameraControl *)on;
    hr = control->lpVtbl->Set(control, p.property, p.value, p.flags);
  } else {
    IAMVideoProcAmp *amp = (IAMVideoProcAmp *)on;
    hr = amp->lpVtbl->Set(amp, p.property, p.value, p.flags);
  }
  RELEASE(on);
  return hr;
}

static HRESULT start(camera *c) {
  itr_camera_type want, found;
  if (c->in_len != sizeof want) return E_INVALIDARG;
  memcpy(&want, c->in, sizeof want);
  // A reader takes its source along when it goes.
  if (c->reader) let_go(c);
  HRESULT hr = need_source(c);
  if (FAILED(hr)) return hr;
  IMFAttributes *a = NULL;
  IMFMediaType *type = NULL;
  c->inbox = calloc(1, sizeof *c->inbox);
  if (!c->inbox) return E_OUTOFMEMORY;
  c->inbox->callback.lpVtbl = &i_table;
  c->inbox->refs = 1;
  InitializeSRWLock(&c->inbox->lock);
  hr = mf.attributes(&a, 2);
  // The camera's own types alone, as they are.
  if (SUCCEEDED(hr)) hr = IMFAttributes_SetUINT32(a, &MF_READWRITE_DISABLE_CONVERTERS, 1);
  if (SUCCEEDED(hr)) hr = IMFAttributes_SetUnknown(a, &MF_SOURCE_READER_ASYNC_CALLBACK, (IUnknown *)&c->inbox->callback);
  if (SUCCEEDED(hr)) hr = mf.reader(c->source, a, &c->reader);
  for (DWORD at = 0; SUCCEEDED(hr) && at < MOST_TYPES; at++) {
    hr = IMFSourceReader_GetNativeMediaType(c->reader, (DWORD)FIRST_VIDEO, at, &type);
    if (SUCCEEDED(hr) && type_of(type, &found) && found.width == want.width && found.height == want.height &&
        found.numerator == want.numerator && found.denominator == want.denominator && found.subtype == want.subtype)
      break;
    RELEASE(type);
  }
  if (hr == MF_E_NO_MORE_TYPES || (SUCCEEDED(hr) && !type)) hr = S_FALSE;
  if (hr == S_OK) hr = IMFSourceReader_SetStreamSelection(c->reader, (DWORD)MF_SOURCE_READER_ALL_STREAMS, FALSE);
  if (hr == S_OK) hr = IMFSourceReader_SetStreamSelection(c->reader, (DWORD)FIRST_VIDEO, TRUE);
  if (type && SUCCEEDED(hr) && hr != S_FALSE) hr = IMFSourceReader_SetCurrentMediaType(c->reader, (DWORD)FIRST_VIDEO, NULL, type);
  RELEASE(type);
  RELEASE(a);
  if (hr != S_OK) let_go(c);
  return hr;
}

static DWORD WINAPI work(void *param) {
  camera *c = param;
  HRESULT joined = CoInitializeEx(NULL, COINIT_MULTITHREADED);
  InitOnceExecuteOnce(&mf_once, open_mf, NULL, NULL);
  HRESULT hr = mf.why;
  if (SUCCEEDED(hr)) switch (c->job) {
      case ITR_CAMERA_LIST: hr = list(c); break;
      case ITR_CAMERA_OPEN: hr = open_one(c); break;
      case ITR_CAMERA_FORMATS: hr = formats(c); break;
      case ITR_CAMERA_CONTROLS: hr = controls(c); break;
      case ITR_CAMERA_SET: hr = set(c); break;
      case ITR_CAMERA_START: hr = start(c); break;
      case ITR_CAMERA_STOP: let_go(c); break;
      default: hr = E_INVALIDARG;
    }
  if (SUCCEEDED(joined)) CoUninitialize();
  uint16_t port = c->port;
  c->code = hr;
  InterlockedExchange(&c->is_running, 0);
  ring_once(port);
  release(c);
  return 0;
}

// ---- the calls from Blood ----

static camera *at(uint64_t handle) { return (camera *)(uintptr_t)handle; }

uint64_t itr_camera_new(void) {
  camera *c = calloc(1, sizeof *c);
  if (c) c->refs = 1;
  return (uint64_t)(uintptr_t)c;
}

uint32_t itr_camera_begin(uint64_t handle, uint32_t job, const uint8_t *in, size_t len, uint16_t port) {
  camera *c = at(handle);
  if (InterlockedCompareExchange(&c->is_running, 1, 0)) return ERROR_BUSY;
  uint8_t *own = malloc(len + 1);
  if (own) {
    memcpy(own, in, len);
    free(c->in);
    free(c->out);
    c->in = own;
    c->in_len = len;
    c->out = NULL;
    c->out_len = 0;
    c->job = job;
    c->is_opening = 0;
    c->port = port;
    InterlockedIncrement(&c->refs);
    HANDLE thread = CreateThread(NULL, 0, work, c, 0, NULL);
    if (thread) return CloseHandle(thread), 0;
    InterlockedDecrement(&c->refs);
  }
  uint32_t why = own ? GetLastError() : ERROR_NOT_ENOUGH_MEMORY;
  InterlockedExchange(&c->is_running, 0);
  return why ? why : ERROR_GEN_FAILURE;
}

uint32_t itr_camera_done(uint64_t handle, uint32_t *code, uint32_t *is_opening, uint64_t *len) {
  camera *c = at(handle);
  if (InterlockedCompareExchange(&c->is_running, 0, 0)) return 0;
  *code = (uint32_t)c->code;
  *is_opening = c->is_opening;
  *len = c->out_len;
  return 1;
}

void itr_camera_answer(uint64_t handle, uint8_t *out, size_t len) {
  camera *c = at(handle);
  if (InterlockedCompareExchange(&c->is_running, 0, 0)) return;
  if (c->out_len) memcpy(out, c->out, len < c->out_len ? len : c->out_len);
}

uint32_t itr_camera_take(uint64_t handle, uint16_t port, itr_camera_frame *out) {
  camera *c = at(handle);
  if (InterlockedCompareExchange(&c->is_running, 0, 0) || !c->reader || !c->inbox) {
    *out = (itr_camera_frame){.code = (uint32_t)E_UNEXPECTED};
    return 1;
  }
  inbox *i = c->inbox;
  RELEASE(c->frame);
  AcquireSRWLockExclusive(&i->lock);
  int is_there = i->is_there;
  IMFSample *sample = i->sample;
  *out = i->said;
  i->is_there = 0;
  i->sample = NULL;
  i->port = port;
  int is_well = !is_there || (SUCCEEDED((HRESULT)out->code) && !(out->flags & (MF_SOURCE_READERF_ERROR | MF_SOURCE_READERF_ENDOFSTREAM)));
  int ask = is_well && !i->is_asked;
  if (ask) i->is_asked = 1;
  ReleaseSRWLockExclusive(&i->lock);
  if (is_there && (out->flags & MF_SOURCE_READERF_CURRENTMEDIATYPECHANGED)) {
    IMFMediaType *now = NULL;
    itr_camera_type type;
    if (SUCCEEDED(IMFSourceReader_GetCurrentMediaType(c->reader, (DWORD)FIRST_VIDEO, &now)) && type_of(now, &type)) {
      out->width = type.width;
      out->height = type.height;
      out->subtype = type.subtype;
    }
    RELEASE(now);
  }
  if (sample) {
    HRESULT hr = IMFSample_ConvertToContiguousBuffer(sample, &c->frame);
    DWORD length = 0;
    if (SUCCEEDED(hr)) hr = IMFMediaBuffer_GetCurrentLength(c->frame, &length);
    if (FAILED(hr)) out->code = (uint32_t)hr;
    out->length = length;
    RELEASE(sample);
  }
  if (!ask) return (uint32_t)is_there;
  // It comes to the inbox, on a thread of Media Foundation's.
  HRESULT hr = IMFSourceReader_ReadSample(c->reader, (DWORD)FIRST_VIDEO, 0, NULL, NULL, NULL, NULL);
  if (SUCCEEDED(hr)) return (uint32_t)is_there;
  AcquireSRWLockExclusive(&i->lock);
  i->is_asked = 0;
  if (is_there) {
    // Said after this one.
    i->said = (itr_camera_frame){.code = (uint32_t)hr};
    i->is_there = 1;
  } else {
    *out = (itr_camera_frame){.code = (uint32_t)hr};
  }
  ReleaseSRWLockExclusive(&i->lock);
  return 1;
}

static void copy_rows(uint8_t *out, const uint8_t *from, int64_t pitch, uint32_t row, uint32_t rows) {
  for (uint32_t y = 0; y < rows; y++) memcpy(out + (size_t)y * row, from + (int64_t)y * pitch, row);
}

uint32_t itr_camera_copy(uint64_t handle, uint8_t *out, size_t len, uint32_t row, uint32_t rows, uint32_t *code) {
  camera *c = at(handle);
  *code = 0;
  if (InterlockedCompareExchange(&c->is_running, 0, 0) || !c->frame) return 0;
  uint64_t need = rows ? (uint64_t)row * rows : len;
  if (!need || need > len) return 0;
  IMF2DBuffer2 *sized = NULL;
  IMF2DBuffer *plain = NULL;
  BYTE *from = NULL, *start = NULL;
  LONG pitch = 0;
  DWORD have = 0;
  uint32_t is_copied = 0;
  HRESULT hr;
  if (rows && SUCCEEDED(IMFMediaBuffer_QueryInterface(c->frame, &iid_2d2, (void **)&sized))) {
    hr = IMF2DBuffer2_Lock2DSize(sized, MF2DBuffer_LockFlags_Read, &from, &pitch, &start, &have);
    if (SUCCEEDED(hr)) {
      // Rows may lie bottom up.
      int64_t first = from - start, last = first + (int64_t)pitch * (rows - 1);
      int64_t low = first < last ? first : last, high = first < last ? last : first;
      is_copied = low >= 0 && high + row <= have && (rows == 1 || pitch >= (int64_t)row || -(int64_t)pitch >= (int64_t)row);
      if (is_copied) copy_rows(out, from, pitch, row, rows);
      IMF2DBuffer2_Unlock2D(sized);
    }
  } else if (rows && SUCCEEDED(IMFMediaBuffer_QueryInterface(c->frame, &iid_2d, (void **)&plain))) {
    // How much there is, this one says without its pitch.
    hr = IMF2DBuffer_GetContiguousLength(plain, &have);
    if (SUCCEEDED(hr) && have >= need) hr = IMF2DBuffer_Lock2D(plain, &from, &pitch);
    if (SUCCEEDED(hr) && from) {
      is_copied = rows == 1 || pitch >= (int64_t)row || -(int64_t)pitch >= (int64_t)row;
      if (is_copied) copy_rows(out, from, pitch, row, rows);
      IMF2DBuffer_Unlock2D(plain);
    }
  } else {
    hr = IMFMediaBuffer_Lock(c->frame, &from, NULL, &have);
    if (SUCCEEDED(hr)) {
      is_copied = have >= need;
      if (is_copied) memcpy(out, from, (size_t)need);
      IMFMediaBuffer_Unlock(c->frame);
    }
  }
  RELEASE(sized);
  RELEASE(plain);
  if (FAILED(hr)) *code = (uint32_t)hr;
  return is_copied;
}

void itr_camera_free(uint64_t handle) { release(at(handle)); }

uint32_t itr_camera_consent(uint32_t which, uint16_t *out, size_t len) {
  static const WCHAR store[] = L"Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\webcam";
  static const WCHAR desktop[] =
      L"Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\webcam\\NonPackaged";
  WCHAR value[64] = {0};
  DWORD size = sizeof value;
  if (RegGetValueW(which ? HKEY_CURRENT_USER : HKEY_LOCAL_MACHINE, which == 2 ? desktop : store, L"Value", RRF_RT_REG_SZ, NULL, value,
                   &size))
    return 0;
  size_t n = wcsnlen(value, 64);
  if (n > len) n = len;
  memcpy(out, value, n * sizeof *out);
  return (uint32_t)n;
}
