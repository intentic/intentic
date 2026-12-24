// WASAPI in shared mode: what an output plays, a microphone, or one process tree's sound (or all but it), as 48 kHz 16-bit that
// Windows converts to.
//
// Every call here may come from any thread: the process keeps a multithreaded apartment, which a thread that joined none is in.
#include "win.h"
#ifdef _WIN32
#include <audioclient.h>
#include <audioclientactivationparams.h>
#include <audiopolicy.h>
#include <mmdeviceapi.h>
#include <propsys.h>
#include <winver.h>
#include <wchar.h>

enum { HZ = 48000 };

// No import library has these for C.
const IID IID_IAudioClient = {0x1cb9ad4c, 0xdbfa, 0x4c32, {0xb1, 0x78, 0xc2, 0xf5, 0x68, 0xa7, 0x03, 0xb2}};
const IID IID_IAudioCaptureClient = {0xc8adbd64, 0xe71e, 0x48a0, {0xa4, 0xde, 0x18, 0x5c, 0x39, 0x5c, 0xd3, 0x17}};
const IID IID_IAudioSessionManager2 = {0x77aa99a0, 0x1bd6, 0x484f, {0x8b, 0xc7, 0x2c, 0x65, 0x4c, 0x9a, 0x9b, 0x6f}};
const IID IID_IAudioSessionControl2 = {0xbfb7ff88, 0x7239, 0x4fc9, {0x8f, 0xa2, 0x07, 0xc9, 0x50, 0xbe, 0x9c, 0x6d}};
const IID IID_IMMDeviceEnumerator = {0xa95664d2, 0x9614, 0x4f35, {0xa7, 0x46, 0xde, 0x8d, 0xb6, 0x36, 0x17, 0xe6}};
const IID IID_IMMNotificationClient = {0x7991eec9, 0x7e89, 0x4d85, {0x83, 0x90, 0x6c, 0x70, 0x3c, 0xec, 0x60, 0xc0}};
const IID IID_IActivateAudioInterfaceCompletionHandler = {
    0x41d949ab, 0x9862, 0x444a, {0x80, 0xf6, 0xc2, 0x61, 0x33, 0x4d, 0xa5, 0xeb}};
const CLSID CLSID_MMDeviceEnumerator = {0xbcde0395, 0xe52f, 0x467c, {0x8e, 0x3d, 0xc4, 0x57, 0x92, 0x91, 0x69, 0x2e}};

// PKEY_Device_FriendlyName.
static const PROPERTYKEY friendly_name = {
    {0xa45c254e, 0xdf1c, 0x4efd, {0x80, 0x20, 0x67, 0xd1, 0x46, 0xa8, 0x50, 0xe0}}, 14};

static INIT_ONCE mta_once = INIT_ONCE_STATIC_INIT;

static BOOL CALLBACK keep_mta(PINIT_ONCE once, PVOID param, PVOID *context) {
  (void)once;
  (void)param;
  (void)context;
  CO_MTA_USAGE_COOKIE cookie;
  CoIncrementMTAUsage(&cookie);
  return TRUE;
}

static void join(void) { InitOnceExecuteOnce(&mta_once, keep_mta, NULL, NULL); }

// ---- which device is the default, or whether the held one is there ----

typedef struct {
  IMMNotificationClient client;
  LONG refs;
  EDataFlow flow;
  LONG changed;
  WCHAR held[256];  // empty to follow the default
} watcher;

static HRESULT STDMETHODCALLTYPE w_query(IMMNotificationClient *c, REFIID id, void **out) {
  *out = NULL;
  if (!IsEqualGUID(id, &IID_IUnknown) && !IsEqualGUID(id, &IID_IMMNotificationClient)) return E_NOINTERFACE;
  *out = c;
  InterlockedIncrement(&((watcher *)c)->refs);
  return S_OK;
}
static ULONG STDMETHODCALLTYPE w_add(IMMNotificationClient *c) { return (ULONG)InterlockedIncrement(&((watcher *)c)->refs); }
static ULONG STDMETHODCALLTYPE w_release(IMMNotificationClient *c) {
  LONG left = InterlockedDecrement(&((watcher *)c)->refs);
  if (!left) free(c);
  return (ULONG)left;
}
static int is_held(watcher *w, LPCWSTR id) { return w->held[0] && id && !wcscmp(id, w->held); }
static HRESULT STDMETHODCALLTYPE w_state(IMMNotificationClient *c, LPCWSTR id, DWORD state) {
  watcher *w = (watcher *)c;
  if (state != DEVICE_STATE_ACTIVE && is_held(w, id)) InterlockedExchange(&w->changed, 1);
  return S_OK;
}
static HRESULT STDMETHODCALLTYPE w_added(IMMNotificationClient *c, LPCWSTR id) {
  (void)c;
  (void)id;
  return S_OK;
}
static HRESULT STDMETHODCALLTYPE w_removed(IMMNotificationClient *c, LPCWSTR id) { return w_state(c, id, 0); }
static HRESULT STDMETHODCALLTYPE w_default(IMMNotificationClient *c, EDataFlow flow, ERole role, LPCWSTR id) {
  watcher *w = (watcher *)c;
  (void)id;
  if (!w->held[0] && flow == w->flow && role == eConsole) InterlockedExchange(&w->changed, 1);
  return S_OK;
}
static HRESULT STDMETHODCALLTYPE w_property(IMMNotificationClient *c, LPCWSTR id, const PROPERTYKEY key) {
  (void)c;
  (void)id;
  (void)key;
  return S_OK;
}
static IMMNotificationClientVtbl w_table = {w_query, w_add, w_release, w_state, w_added, w_removed, w_default, w_property};

// ---- the activation of process loopback, on a thread of Windows' own ----

typedef struct {
  IActivateAudioInterfaceCompletionHandler handler;
  LONG refs;
  HANDLE done;
  IUnknown *agile;  // says that any thread may call it, which the activation asks for
} waiter;

static HRESULT STDMETHODCALLTYPE a_query(IActivateAudioInterfaceCompletionHandler *h, REFIID id, void **out) {
  waiter *w = (waiter *)h;
  *out = NULL;
  if (IsEqualGUID(id, &IID_IMarshal) && w->agile) return IUnknown_QueryInterface(w->agile, id, out);
  if (!IsEqualGUID(id, &IID_IUnknown) && !IsEqualGUID(id, &IID_IActivateAudioInterfaceCompletionHandler) &&
      !IsEqualGUID(id, &IID_IAgileObject))
    return E_NOINTERFACE;
  *out = h;
  InterlockedIncrement(&w->refs);
  return S_OK;
}
static ULONG STDMETHODCALLTYPE a_add(IActivateAudioInterfaceCompletionHandler *h) {
  return (ULONG)InterlockedIncrement(&((waiter *)h)->refs);
}
static ULONG STDMETHODCALLTYPE a_release(IActivateAudioInterfaceCompletionHandler *h) {
  waiter *w = (waiter *)h;
  LONG left = InterlockedDecrement(&w->refs);
  if (!left) {
    IUnknown *agile = w->agile;
    w->agile = NULL;
    RELEASE(agile);
    CloseHandle(w->done);
    free(w);
  }
  return (ULONG)left;
}
static HRESULT STDMETHODCALLTYPE a_completed(IActivateAudioInterfaceCompletionHandler *h,
                                             IActivateAudioInterfaceAsyncOperation *op) {
  (void)op;
  SetEvent(((waiter *)h)->done);
  return S_OK;
}
static IActivateAudioInterfaceCompletionHandlerVtbl a_table = {a_query, a_add, a_release, a_completed};

typedef HRESULT(WINAPI *activate_fn)(LPCWSTR, REFIID, PROPVARIANT *, IActivateAudioInterfaceCompletionHandler *,
                                     IActivateAudioInterfaceAsyncOperation **);

struct cwin_sound {
  cwin_sound_setup setup;
  IMMDeviceEnumerator *all;
  IMMDevice *device;
  watcher *watch;
  uint32_t unwatched;
  HANDLE process;  // open while it is heard: its exit is seen, and its id is nobody else's
  waiter *waiter;
  IActivateAudioInterfaceAsyncOperation *activating;
  IAudioClient *client;
  IAudioCaptureClient *capture;
  uint32_t channels;
  HANDLE event;  // set at each packet
  HANDLE timer;  // or, for a stream that sets none, when to look
};

// ---- opening ----

static HRESULT open_device(cwin_sound *s, const uint16_t *id, size_t len, int32_t *step) {
  EDataFlow flow = s->setup.kind == CWIN_SOUND_MICROPHONE ? eCapture : eRender;
  HRESULT hr = CoCreateInstance(&CLSID_MMDeviceEnumerator, NULL, CLSCTX_ALL, &IID_IMMDeviceEnumerator, (void **)&s->all);
  if (FAILED(hr)) return hr;
  watcher *w = calloc(1, sizeof *w);
  if (!w || len > 255) return free(w), E_INVALIDARG;
  w->client.lpVtbl = &w_table;
  w->refs = 1;
  w->flow = flow;
  memcpy(w->held, id, len * sizeof *id);
  // Before the device is looked up: a change between the two is not missed.
  hr = IMMDeviceEnumerator_RegisterEndpointNotificationCallback(s->all, &w->client);
  if (SUCCEEDED(hr)) {
    s->watch = w;
  } else {
    s->unwatched = (uint32_t)hr;
    w_release(&w->client);
  }
  if (!len) return IMMDeviceEnumerator_GetDefaultAudioEndpoint(s->all, flow, eConsole, &s->device);
  WCHAR name[256] = {0};
  DWORD state = 0;
  memcpy(name, id, len * sizeof *id);
  *step = CWIN_SOUND_NOT_CONNECTED;
  if (FAILED(hr = IMMDeviceEnumerator_GetDevice(s->all, name, &s->device))) return hr;
  *step = CWIN_SOUND_FAILED;
  if (FAILED(hr = IMMDevice_GetState(s->device, &state))) return hr;
  // Windows keeps a device it has seen, unplugged or disabled: only an active one opens.
  if (state == DEVICE_STATE_ACTIVE) return S_OK;
  *step = CWIN_SOUND_NOT_CONNECTED;
  return E_FAIL;
}

static HRESULT open_process(cwin_sound *s, int32_t *step) {
  s->process = OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, FALSE, s->setup.pid);
  // Running, but not ours to open (a protected process, another session's): heard without watching it.
  if (!s->process && GetLastError() != ERROR_ACCESS_DENIED) {
    *step = GetLastError() == ERROR_INVALID_PARAMETER ? CWIN_SOUND_NO_PROCESS : CWIN_SOUND_PROCESS;
    return HRESULT_FROM_WIN32(GetLastError());
  }
  HMODULE lib = LoadLibraryExW(L"mmdevapi.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
  activate_fn activate = lib ? (activate_fn)(void *)GetProcAddress(lib, "ActivateAudioInterfaceAsync") : NULL;
  if (!activate) return HRESULT_FROM_WIN32(GetLastError());
  waiter *w = calloc(1, sizeof *w);
  if (!w) return E_OUTOFMEMORY;
  w->handler.lpVtbl = &a_table;
  w->refs = 1;
  s->waiter = w;
  w->done = CreateEventW(NULL, TRUE, FALSE, NULL);
  if (!w->done) return HRESULT_FROM_WIN32(GetLastError());
  HRESULT hr = CoCreateFreeThreadedMarshaler((IUnknown *)&w->handler, &w->agile);
  if (FAILED(hr)) return hr;
  AUDIOCLIENT_ACTIVATION_PARAMS p = {
      .ActivationType = AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
      .ProcessLoopbackParams = {s->setup.pid, s->setup.kind == CWIN_SOUND_TREE
                                                  ? PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE
                                                  : PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE}};
  PROPVARIANT v;
  memset(&v, 0, sizeof v);
  v.vt = VT_BLOB;
  v.blob.cbSize = sizeof p;
  v.blob.pBlobData = (BYTE *)&p;
  return activate(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, &IID_IAudioClient, &v, &w->handler, &s->activating);
}

cwin_sound *cwin_sound_open(const cwin_sound_setup *setup, const uint16_t *device, size_t len, cwin_fault *fault) {
  join();
  cwin_sound *s = calloc(1, sizeof *s);
  *fault = (cwin_fault){CWIN_SOUND_FAILED, (uint32_t)E_OUTOFMEMORY};
  if (!s) return NULL;
  s->setup = *setup;
  int is_device = setup->kind == CWIN_SOUND_LOOPBACK || setup->kind == CWIN_SOUND_MICROPHONE;
  HRESULT hr = is_device ? open_device(s, device, len, &fault->step) : open_process(s, &fault->step);
  fault->code = (uint32_t)hr;
  if (SUCCEEDED(hr)) return s;
  cwin_sound_close(s);
  return NULL;
}

static HRESULT start(cwin_sound *s, uint32_t channels) {
  WAVEFORMATEX f = {WAVE_FORMAT_PCM, (WORD)channels, HZ, HZ * channels * 2, (WORD)(channels * 2), 16, 0};
  DWORD flags = AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
  if (s->setup.kind != CWIN_SOUND_MICROPHONE) flags |= AUDCLNT_STREAMFLAGS_LOOPBACK;
  if (!s->device) flags |= AUDCLNT_STREAMFLAGS_EVENTCALLBACK;
  HRESULT hr = S_OK;
  if (s->device) hr = IMMDevice_Activate(s->device, &IID_IAudioClient, CLSCTX_ALL, NULL, (void **)&s->client);
  if (SUCCEEDED(hr))
    hr = IAudioClient_Initialize(s->client, AUDCLNT_SHAREMODE_SHARED, flags, (REFERENCE_TIME)s->setup.backlog_ms * 10000, 0, &f,
                                 NULL);
  if (SUCCEEDED(hr) && !s->device) {
    s->event = CreateEventW(NULL, FALSE, FALSE, NULL);
    hr = s->event ? IAudioClient_SetEventHandle(s->client, s->event) : HRESULT_FROM_WIN32(GetLastError());
  }
  if (SUCCEEDED(hr)) hr = IAudioClient_GetService(s->client, &IID_IAudioCaptureClient, (void **)&s->capture);
  if (SUCCEEDED(hr)) hr = IAudioClient_Start(s->client);
  s->channels = channels;
  if (FAILED(hr)) {
    RELEASE(s->capture);
    RELEASE(s->client);
  }
  return hr;
}

int32_t cwin_sound_start(cwin_sound *s, uint32_t ms, cwin_sound_info *info, cwin_fault *fault) {
  HRESULT hr = S_OK;
  UINT32 frames = 0;
  memset(info, 0, sizeof *info);
  *fault = (cwin_fault){0, 0};
  if (s->waiter) {
    HRESULT how = S_OK;
    IUnknown *made = NULL;
    if (WaitForSingleObject(s->waiter->done, ms) != WAIT_OBJECT_0) return 0;
    hr = IActivateAudioInterfaceAsyncOperation_GetActivateResult(s->activating, &how, &made);
    if (SUCCEEDED(hr)) hr = how;
    if (SUCCEEDED(hr) && !made) return fault->step = CWIN_SOUND_NO_CLIENT, -1;
    if (SUCCEEDED(hr)) hr = IUnknown_QueryInterface(made, &IID_IAudioClient, (void **)&s->client);
    RELEASE(made);
  } else {
    s->timer = CreateWaitableTimerExW(NULL, NULL, CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, TIMER_ALL_ACCESS);
    if (!s->timer) s->timer = CreateWaitableTimerExW(NULL, NULL, 0, TIMER_ALL_ACCESS);
  }
  if (SUCCEEDED(hr)) {
    hr = start(s, 2);
    // A microphone whose one channel the conversion would not widen: as it is.
    if (FAILED(hr) && s->setup.kind == CWIN_SOUND_MICROPHONE && SUCCEEDED(start(s, 1))) hr = S_OK;
  }
  if (FAILED(hr)) return *fault = (cwin_fault){CWIN_SOUND_FAILED, (uint32_t)hr}, -1;
  info->channels = s->channels;
  info->unwatched = s->unwatched;
  if (SUCCEEDED(IAudioClient_GetBufferSize(s->client, &frames))) info->buffer_frames = frames;
  return 1;
}

void cwin_sound_close(cwin_sound *s) {
  if (!s) return;
  if (s->client) IAudioClient_Stop(s->client);
  RELEASE(s->capture);
  RELEASE(s->client);
  RELEASE(s->activating);
  if (s->waiter) a_release(&s->waiter->handler);
  if (s->watch) {
    IMMDeviceEnumerator_UnregisterEndpointNotificationCallback(s->all, &s->watch->client);
    w_release(&s->watch->client);
  }
  RELEASE(s->device);
  RELEASE(s->all);
  if (s->process) CloseHandle(s->process);
  if (s->event) CloseHandle(s->event);
  if (s->timer) CloseHandle(s->timer);
  free(s);
}

// ---- hearing ----

uint32_t cwin_sound_gone(cwin_sound *s) {
  uint32_t gone = 0;
  if (s->watch && InterlockedCompareExchange(&s->watch->changed, 0, 0)) gone |= CWIN_SOUND_DEVICE_GONE;
  if (s->process && WaitForSingleObject(s->process, 0) == WAIT_OBJECT_0) gone |= CWIN_SOUND_PROCESS_GONE;
  return gone;
}

int32_t cwin_sound_packet(cwin_sound *s, int16_t *pcm, size_t len, cwin_packet *out, uint32_t *code) {
  UINT32 next = 0, frames = 0;
  BYTE *data = NULL;
  DWORD flags = 0;
  UINT64 at = 0;
  memset(out, 0, sizeof *out);
  *code = 0;
  if (!s->capture) return *code = (uint32_t)AUDCLNT_E_NOT_INITIALIZED, -1;
  HRESULT hr = IAudioCaptureClient_GetNextPacketSize(s->capture, &next);
  if (FAILED(hr)) return *code = (uint32_t)hr, -1;
  if (!next) return 0;
  hr = IAudioCaptureClient_GetBuffer(s->capture, &data, &frames, &flags, NULL, &at);
  if (FAILED(hr)) return *code = (uint32_t)hr, -1;
  size_t samples = (size_t)frames * s->channels;
  out->frames = frames;
  if (!frames || samples > len) {
    // Given back whole; it is there again at the next try.
    IAudioCaptureClient_ReleaseBuffer(s->capture, 0);
    return frames ? -2 : 0;
  }
  out->is_silent = (flags & AUDCLNT_BUFFERFLAGS_SILENT) || !data;
  out->is_discontinuity = (flags & AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY) != 0;
  out->start_100ns = at;
  if (out->is_silent) memset(pcm, 0, samples * sizeof *pcm);
  else memcpy(pcm, data, samples * sizeof *pcm);
  IAudioCaptureClient_ReleaseBuffer(s->capture, frames);
  return 1;
}

void cwin_sound_wait(cwin_sound *s, uint32_t ms) {
  if (ms > 10) ms = 10;
  if (s->event) {
    WaitForSingleObject(s->event, ms);
    return;
  }
  LARGE_INTEGER due = {.QuadPart = -20000};
  if (s->timer && SetWaitableTimer(s->timer, &due, 0, NULL, NULL, FALSE)) WaitForSingleObject(s->timer, ms);
  else Sleep(2);
}

// ---- what there is to hear ----

static int copy_text(const WCHAR *from, uint16_t *out, size_t len) {
  size_t n = from ? wcslen(from) : 0;
  if (!len) return 0;
  if (n > len - 1) n = len - 1;
  memcpy(out, from, n * sizeof *out);
  out[n] = 0;
  return n != 0;
}

static void name_device(IMMDevice *d, uint16_t *out, size_t len) {
  IPropertyStore *store = NULL;
  PROPVARIANT v;
  memset(&v, 0, sizeof v);
  if (len) out[0] = 0;
  if (FAILED(IMMDevice_OpenPropertyStore(d, STGM_READ, &store))) return;
  if (SUCCEEDED(IPropertyStore_GetValue(store, &friendly_name, &v)) && v.vt == VT_LPWSTR) copy_text(v.pwszVal, out, len);
  PropVariantClear(&v);
  RELEASE(store);
}

static IMMDeviceEnumerator *devices(void) {
  IMMDeviceEnumerator *all = NULL;
  join();
  if (FAILED(CoCreateInstance(&CLSID_MMDeviceEnumerator, NULL, CLSCTX_ALL, &IID_IMMDeviceEnumerator, (void **)&all))) return NULL;
  return all;
}

uint32_t cwin_default_name(uint32_t microphones, uint16_t *out, size_t len) {
  IMMDeviceEnumerator *all = devices();
  IMMDevice *d = NULL;
  if (len) out[0] = 0;
  if (!all) return 0;
  if (SUCCEEDED(IMMDeviceEnumerator_GetDefaultAudioEndpoint(all, microphones ? eCapture : eRender, eConsole, &d)))
    name_device(d, out, len);
  uint32_t is = d != NULL;
  RELEASE(d);
  RELEASE(all);
  return is;
}

uint32_t cwin_endpoints(uint32_t microphones, uint8_t *out, size_t len) {
  IMMDeviceEnumerator *all = devices();
  IMMDeviceCollection *found = NULL;
  IMMDevice *d = NULL;
  LPWSTR chosen = NULL;
  UINT n = 0;
  uint32_t count = 0;
  EDataFlow flow = microphones ? eCapture : eRender;
  if (!all) return 0;
  if (SUCCEEDED(IMMDeviceEnumerator_GetDefaultAudioEndpoint(all, flow, eConsole, &d)) && FAILED(IMMDevice_GetId(d, &chosen)))
    chosen = NULL;
  RELEASE(d);
  if (SUCCEEDED(IMMDeviceEnumerator_EnumAudioEndpoints(all, flow, DEVICE_STATE_ACTIVE, &found)))
    IMMDeviceCollection_GetCount(found, &n);
  for (UINT i = 0; i < n; i++) {
    LPWSTR id = NULL;
    if (FAILED(IMMDeviceCollection_Item(found, i, &d))) continue;
    if (SUCCEEDED(IMMDevice_GetId(d, &id)) && id && id[0]) {
      if (((size_t)count + 1) * sizeof(cwin_endpoint) <= len) {
        cwin_endpoint to;
        memset(&to, 0, sizeof to);
        to.is_default = chosen && !wcscmp(chosen, id);
        copy_text(id, to.id, 256);
        name_device(d, to.label, 256);
        memcpy(out + count * sizeof to, &to, sizeof to);
      }
      count++;
    }
    CoTaskMemFree(id);
    RELEASE(d);
  }
  CoTaskMemFree(chosen);
  RELEASE(found);
  RELEASE(all);
  return count;
}

uint32_t cwin_playings(uint8_t *out, size_t len) {
  IMMDeviceEnumerator *all = devices();
  IMMDevice *d = NULL;
  IAudioSessionManager2 *manager = NULL;
  IAudioSessionEnumerator *list = NULL;
  int n = 0;
  uint32_t count = 0;
  if (!all) return 0;
  if (SUCCEEDED(IMMDeviceEnumerator_GetDefaultAudioEndpoint(all, eRender, eConsole, &d)) &&
      SUCCEEDED(IMMDevice_Activate(d, &IID_IAudioSessionManager2, CLSCTX_ALL, NULL, (void **)&manager)) &&
      SUCCEEDED(IAudioSessionManager2_GetSessionEnumerator(manager, &list)))
    IAudioSessionEnumerator_GetCount(list, &n);
  for (int i = 0; i < n; i++) {
    IAudioSessionControl *c = NULL;
    IAudioSessionControl2 *c2 = NULL;
    AudioSessionState state = AudioSessionStateExpired;
    cwin_playing to;
    DWORD pid = 0;
    LPWSTR name = NULL;
    memset(&to, 0, sizeof to);
    if (FAILED(IAudioSessionEnumerator_GetSession(list, i, &c))) continue;
    if (SUCCEEDED(IAudioSessionControl_QueryInterface(c, &IID_IAudioSessionControl2, (void **)&c2))) {
      IAudioSessionControl2_GetProcessId(c2, &pid);
      if (FAILED(IAudioSessionControl2_GetState(c2, &state))) state = AudioSessionStateExpired;
      if (pid && IAudioSessionControl2_IsSystemSoundsSession(c2) != S_OK && state != AudioSessionStateExpired) {
        to.pid = pid;
        to.active = state == AudioSessionStateActive;
        if (SUCCEEDED(IAudioSessionControl2_GetDisplayName(c2, &name))) copy_text(name, to.name, 256);
        CoTaskMemFree(name);
        if (((size_t)count + 1) * sizeof to <= len) memcpy(out + count * sizeof to, &to, sizeof to);
        count++;
      }
    }
    RELEASE(c2);
    RELEASE(c);
  }
  RELEASE(list);
  RELEASE(manager);
  RELEASE(d);
  RELEASE(all);
  return count;
}

// The FileDescription in a program's version resource, in its first language.
static void describe(const WCHAR *path, uint16_t *out, size_t len) {
  DWORD size = GetFileVersionInfoSizeW(path, NULL);
  if (!size || size > 1 << 24) return;
  void *block = malloc(size);
  if (block && GetFileVersionInfoW(path, 0, size, block)) {
    // A language and a code page; US English in Unicode where none is listed.
    WORD *t = NULL, of[2] = {0x0409, 0x04b0};
    WCHAR *text = NULL, key[64];
    UINT n = 0;
    if (VerQueryValueW(block, L"\\VarFileInfo\\Translation", (void **)&t, &n) && t && n >= 4) memcpy(of, t, 4);
    _snwprintf_s(key, 64, _TRUNCATE, L"\\StringFileInfo\\%04x%04x\\FileDescription", of[0], of[1]);
    if (VerQueryValueW(block, key, (void **)&text, &n) && text && n) {
      if (n > len) n = (UINT)len;
      memcpy(out, text, (n - 1) * sizeof *out);
      out[n - 1] = 0;
    }
  }
  free(block);
}

int32_t cwin_program(uint32_t pid, uint16_t *path, size_t path_len, uint16_t *description, size_t description_len) {
  if (!path_len || !description_len) return 0;
  path[0] = description[0] = 0;
  HANDLE p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (!p) return GetLastError() == ERROR_INVALID_PARAMETER ? -1 : 0;
  DWORD n = (DWORD)path_len;
  BOOL is = QueryFullProcessImageNameW(p, 0, (WCHAR *)path, &n);
  CloseHandle(p);
  if (!is) return path[0] = 0, 0;
  describe((const WCHAR *)path, description, description_len);
  return 1;
}

uint32_t cwin_windows_build(void) {
  // RtlGetVersion is not lied to by a program's manifest, as GetVersionEx is.
  typedef LONG(WINAPI * version_fn)(OSVERSIONINFOW *);
  HMODULE nt = GetModuleHandleW(L"ntdll.dll");
  version_fn version = nt ? (version_fn)(void *)GetProcAddress(nt, "RtlGetVersion") : NULL;
  OSVERSIONINFOW v = {.dwOSVersionInfoSize = sizeof v};
  return version && version(&v) == 0 && v.dwMajorVersion >= 10 ? v.dwBuildNumber : 0;
}
#endif
