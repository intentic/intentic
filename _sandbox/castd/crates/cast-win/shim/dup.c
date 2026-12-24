// A thread that duplicates one output (cast.win.duplicate). It does one thing at a time: duplicate, take pictures, wait a
// while; what came of it is kept under `lock`, and the bell rings.
//
// The duplication, the images and the thread's own device are the thread's. The mirror is made by the caller while the thread
// has nothing to do, and so is what is painted into it.
#include "win.h"
#ifdef _WIN32

enum { IDLE, DUPLICATE, TAKE, NAP };
// More rectangles than this and the whole image is copied: one copy costs less than as many calls.
enum { FEW_RECTS = 24, MOST_AREAS = 1024 };

struct cwin_dup {
  LONG refs;  // the owner's and the thread's
  IDXGIAdapter1 *adapter;
  ID3D11Device *device;
  ID3D11DeviceContext *context;
  ID3D11Texture2D *mirror;
  IDXGIKeyedMutex *mutex;
  uint32_t w, h;  // the mirror's
  uint32_t follows;
  HANDLE go;    // something was given
  HANDLE stop;  // the owner has gone
  HANDLE thread;
  SOCKET bell;

  CRITICAL_SECTION lock;
  int task;
  uint32_t nap_ms;
  WCHAR output[33];
  int halted;
  int has_answer;
  cwin_answer answer;
  cwin_rect areas[MOST_AREAS];
  uint32_t area_count;
  int is_whole;  // more than fit changed: all of it
  int has_look;
  cwin_look look;
  uint8_t *shape;
  uint32_t shape_room;

  // The thread's own.
  IDXGIOutputDuplication *dup;
  uint8_t *meta;
  uint32_t meta_room;
  cwin_rect rects[MOST_AREAS];
};

static void drop_ref(cwin_dup *d) {
  if (InterlockedDecrement(&d->refs)) return;
  RELEASE(d->dup);
  RELEASE(d->mutex);
  RELEASE(d->mirror);
  if (d->context) ID3D11DeviceContext_ClearState(d->context);
  RELEASE(d->context);
  RELEASE(d->device);
  RELEASE(d->adapter);
  if (d->go) CloseHandle(d->go);
  if (d->stop) CloseHandle(d->stop);
  if (d->bell != INVALID_SOCKET) closesocket(d->bell);
  DeleteCriticalSection(&d->lock);
  free(d->shape);
  free(d->meta);
  free(d);
}

static int is_stopped(cwin_dup *d) { return WaitForSingleObject(d->stop, 0) == WAIT_OBJECT_0; }

// The thread's task is done.
static void answered(cwin_dup *d, HRESULT code, uint32_t w, uint32_t h) {
  EnterCriticalSection(&d->lock);
  d->task = IDLE;
  d->answer = (cwin_answer){(uint32_t)code, w, h};
  d->has_answer = 1;
  LeaveCriticalSection(&d->lock);
  cwin_ring(d->bell);
}

// BGRA from DuplicateOutput1 (Windows converts an HDR desktop), else the original DuplicateOutput.
static HRESULT duplicate_on(ID3D11Device *device, IDXGIOutput *o, IDXGIOutputDuplication **out) {
  IDXGIOutput5 *o5 = NULL;
  IDXGIOutput1 *o1 = NULL;
  *out = NULL;
  HRESULT hr = IDXGIOutput_QueryInterface(o, &IID_IDXGIOutput5, (void **)&o5);
  if (SUCCEEDED(hr)) {
    static const DXGI_FORMAT formats[] = {DXGI_FORMAT_B8G8R8A8_UNORM};
    hr = IDXGIOutput5_DuplicateOutput1(o5, (IUnknown *)device, 0, 1, formats, out);
    RELEASE(o5);
    if (SUCCEEDED(hr)) return hr;
  }
  hr = IDXGIOutput_QueryInterface(o, &IID_IDXGIOutput1, (void **)&o1);
  if (FAILED(hr)) return hr;
  hr = IDXGIOutput1_DuplicateOutput(o1, (IUnknown *)device, out);
  RELEASE(o1);
  return hr;
}

static void duplicate(cwin_dup *d, cwin_seat *seat) {
  IDXGIAdapter1 *a = NULL;
  IDXGIOutput *o = NULL;
  DXGI_OUTDUPL_DESC desc;
  int32_t step;
  memset(&desc, 0, sizeof desc);
  // Windows duplicates an output once per device: the old one goes first.
  RELEASE(d->dup);
  if (d->follows) cwin_follow(seat);
  DXGI_ADAPTER_DESC1 own;
  HRESULT hr = IDXGIAdapter1_GetDesc1(d->adapter, &own);
  // On a factory of now: one from before a mode change lists the outputs of then.
  if (SUCCEEDED(hr)) hr = cwin_adapter_of((int64_t)own.AdapterLuid.HighPart << 32 | own.AdapterLuid.LowPart, &a, &step);
  if (SUCCEEDED(hr)) hr = cwin_output_of(a, d->output, &o);
  if (SUCCEEDED(hr)) hr = duplicate_on(d->device, o, &d->dup);
  if (SUCCEEDED(hr)) IDXGIOutputDuplication_GetDesc(d->dup, &desc);
  RELEASE(o);
  RELEASE(a);
  if (SUCCEEDED(hr) && desc.Rotation > DXGI_MODE_ROTATION_IDENTITY) {
    RELEASE(d->dup);
    answered(d, (HRESULT)CWIN_TURNED, 0, 0);
    return;
  }
  answered(d, FAILED(hr) ? hr : S_OK, desc.ModeDesc.Width, desc.ModeDesc.Height);
}

// The pointer's place and, when it is another, its shape.
static void note_pointer(cwin_dup *d, const DXGI_OUTDUPL_FRAME_INFO *info) {
  uint8_t *shape = NULL;
  UINT need = 0;
  DXGI_OUTDUPL_POINTER_SHAPE_INFO s;
  memset(&s, 0, sizeof s);
  if (info->PointerShapeBufferSize && info->PointerShapeBufferSize <= 1 << 24) shape = malloc(info->PointerShapeBufferSize);
  if (shape && FAILED(IDXGIOutputDuplication_GetFramePointerShape(d->dup, info->PointerShapeBufferSize, shape, &need, &s))) {
    free(shape);
    shape = NULL;
  }
  CURSORINFO ci = {.cbSize = sizeof ci};
  uint32_t css = shape && GetCursorInfo(&ci) ? cwin_css_now(ci.hCursor) : 0;
  EnterCriticalSection(&d->lock);
  d->has_look = 1;
  d->look.is_visible = info->PointerPosition.Visible != 0;
  d->look.x = info->PointerPosition.Position.x;
  d->look.y = info->PointerPosition.Position.y;
  if (shape) {
    free(d->shape);
    d->shape = shape;
    d->shape_room = info->PointerShapeBufferSize;
    d->look.css = css;
    d->look.bytes = info->PointerShapeBufferSize;
    d->look.form = (cwin_form){s.Type, s.Width, s.Height, s.Pitch, s.HotSpot.x, s.HotSpot.y};
  }
  LeaveCriticalSection(&d->lock);
}

// Where moves landed and what was drawn, clipped to the mirror. How many; -1 for more than fit, or a refusal: all of it.
static int changed(cwin_dup *d, const DXGI_OUTDUPL_FRAME_INFO *info, cwin_rect *out, int room) {
  UINT size = info->TotalMetadataBufferSize, used = 0;
  int n = 0;
  if (!size) return 0;
  if (size > d->meta_room) {
    free(d->meta);
    d->meta = malloc(size);
    d->meta_room = d->meta ? size : 0;
    if (!d->meta) return -1;
  }
  if (FAILED(IDXGIOutputDuplication_GetFrameMoveRects(d->dup, d->meta_room, (DXGI_OUTDUPL_MOVE_RECT *)d->meta, &used))) return -1;
  for (UINT i = 0; i < used / sizeof(DXGI_OUTDUPL_MOVE_RECT); i++) {
    RECT r = ((const DXGI_OUTDUPL_MOVE_RECT *)d->meta)[i].DestinationRect;
    if (n == room) return -1;
    n += cwin_clip(&(cwin_rect){r.left, r.top, r.right, r.bottom}, d->w, d->h, &out[n]);
  }
  if (FAILED(IDXGIOutputDuplication_GetFrameDirtyRects(d->dup, d->meta_room, (RECT *)d->meta, &used))) return -1;
  for (UINT i = 0; i < used / sizeof(RECT); i++) {
    RECT r = ((const RECT *)d->meta)[i];
    if (n == room) return -1;
    n += cwin_clip(&(cwin_rect){r.left, r.top, r.right, r.bottom}, d->w, d->h, &out[n]);
  }
  return n;
}

// The image's changed parts into the mirror; all of it for a count below zero, or a large one.
static HRESULT copy_image(cwin_dup *d, IDXGIResource *image, const cwin_rect *rects, int count) {
  ID3D11Texture2D *from = NULL;
  HRESULT hr = IDXGIResource_QueryInterface(image, &IID_ID3D11Texture2D, (void **)&from);
  if (SUCCEEDED(hr)) hr = cwin_sync(d->mutex);
  if (SUCCEEDED(hr)) {
    if (count < 0 || count > FEW_RECTS) {
      ID3D11DeviceContext_CopyResource(d->context, (ID3D11Resource *)d->mirror, (ID3D11Resource *)from);
    } else {
      for (int i = 0; i < count; i++) {
        D3D11_BOX box = {(UINT)rects[i].left, (UINT)rects[i].top, 0, (UINT)rects[i].right, (UINT)rects[i].bottom, 1};
        ID3D11DeviceContext_CopySubresourceRegion(d->context, (ID3D11Resource *)d->mirror, 0, box.left, box.top, 0,
                                                  (ID3D11Resource *)from, 0, &box);
      }
    }
    IDXGIKeyedMutex_ReleaseSync(d->mutex, 0);
  }
  RELEASE(from);
  return hr;
}

static void note_areas(cwin_dup *d, const cwin_rect *rects, int count) {
  EnterCriticalSection(&d->lock);
  if (count < 0 || d->area_count + (uint32_t)count > MOST_AREAS) {
    d->is_whole = 1;
  } else {
    memcpy(d->areas + d->area_count, rects, (size_t)count * sizeof *rects);
    d->area_count += (uint32_t)count;
  }
  LeaveCriticalSection(&d->lock);
}

static void take(cwin_dup *d) {
  int whole = 1;
  // How many waits brought nothing since the bell last rang for that.
  int still = 0;
  HRESULT hr = d->dup && d->mirror ? S_OK : E_UNEXPECTED;
  while (SUCCEEDED(hr)) {
    EnterCriticalSection(&d->lock);
    int halted = d->halted;
    LeaveCriticalSection(&d->lock);
    if (halted) { hr = (HRESULT)CWIN_HALTED; break; }
    if (is_stopped(d)) return;
    DXGI_OUTDUPL_FRAME_INFO info;
    IDXGIResource *image = NULL;
    memset(&info, 0, sizeof info);
    // It cannot be woken: a tenth of a second is how late a stop is seen.
    hr = IDXGIOutputDuplication_AcquireNextFrame(d->dup, 100, &info, &image);
    if (hr == DXGI_ERROR_WAIT_TIMEOUT) {
      hr = S_OK;
      // A still screen, or a display Windows turned off: once a second it is asked which.
      if (++still >= 10) { still = 0; cwin_ring(d->bell); }
      continue;
    }
    if (FAILED(hr)) break;
    still = 0;
    int told = 0;
    if (info.LastMouseUpdateTime.QuadPart) { note_pointer(d, &info); told = 1; }
    // Only the pointer moved: no new desktop image.
    if ((info.LastPresentTime.QuadPart || whole) && image) {
      int count = whole ? -1 : changed(d, &info, d->rects, MOST_AREAS);
      if (count) {
        // Not copied, it is not told either; a new duplication starts with the whole desktop.
        if (FAILED(copy_image(d, image, d->rects, count))) hr = (HRESULT)CWIN_NOT_COPIED;
        else { note_areas(d, d->rects, count); whole = 0; told = 1; }
      }
    }
    RELEASE(image);
    IDXGIOutputDuplication_ReleaseFrame(d->dup);
    if (told) cwin_ring(d->bell);
    if (hr == (HRESULT)CWIN_NOT_COPIED) break;
  }
  RELEASE(d->dup);
  answered(d, hr, 0, 0);
}

static DWORD WINAPI work(void *of) {
  cwin_dup *d = of;
  cwin_seat seat = {NULL, NULL};
  HANDLE until[] = {d->stop, d->go};
  // The computer and its display stay awake for as long as this thread lives: a screen somebody watches does not go dark under
  // them (duplication is refused then). Nothing is changed in the power settings.
  SetThreadExecutionState(ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED);
  while (WaitForMultipleObjects(2, until, FALSE, INFINITE) == WAIT_OBJECT_0 + 1) {
    EnterCriticalSection(&d->lock);
    int task = d->task;
    uint32_t ms = d->nap_ms;
    LeaveCriticalSection(&d->lock);
    if (task == DUPLICATE) duplicate(d, &seat);
    if (task == TAKE) take(d);
    if (task == NAP) {
      if (cwin_rest(d->stop, ms)) break;
      answered(d, S_OK, 0, 0);
    }
  }
  SetThreadExecutionState(ES_CONTINUOUS);
  cwin_unfollow(&seat);
  drop_ref(d);
  return 0;
}

static void give(cwin_dup *d, int task) {
  d->task = task;
  d->halted = 0;
  d->has_answer = 0;
  LeaveCriticalSection(&d->lock);
  SetEvent(d->go);
}

cwin_dup *cwin_dup_open(int64_t luid, uint32_t follows, uint16_t port, cwin_fault *fault) {
  cwin_dup *d = calloc(1, sizeof *d);
  *fault = (cwin_fault){CWIN_STEP_THREAD, (uint32_t)E_OUTOFMEMORY};
  if (!d) return NULL;
  InitializeCriticalSection(&d->lock);
  d->refs = 1;
  d->follows = follows;
  d->bell = cwin_bell(port);
  d->go = CreateEventW(NULL, FALSE, FALSE, NULL);
  d->stop = CreateEventW(NULL, TRUE, FALSE, NULL);
  HRESULT hr = d->go && d->stop && d->bell != INVALID_SOCKET ? S_OK : E_OUTOFMEMORY;
  if (SUCCEEDED(hr)) hr = cwin_adapter_of(luid, &d->adapter, &fault->step);
  if (SUCCEEDED(hr)) {
    fault->step = CWIN_STEP_DEVICE;
    hr = cwin_device_on(d->adapter, &d->device, &d->context);
  }
  if (SUCCEEDED(hr)) {
    fault->step = CWIN_STEP_THREAD;
    d->refs = 2;
    d->thread = CreateThread(NULL, 0, work, d, 0, NULL);
    if (!d->thread) { d->refs = 1; hr = HRESULT_FROM_WIN32(GetLastError()); }
  }
  fault->code = (uint32_t)hr;
  if (SUCCEEDED(hr)) return d;
  drop_ref(d);
  return NULL;
}

void cwin_dup_duplicate(cwin_dup *d, const uint16_t *gdi, size_t len) {
  EnterCriticalSection(&d->lock);
  size_t n = len < 32 ? len : 32;
  memcpy(d->output, gdi, n * 2);
  d->output[n] = 0;
  give(d, DUPLICATE);
}

void cwin_dup_take(cwin_dup *d) {
  EnterCriticalSection(&d->lock);
  give(d, TAKE);
}

void cwin_dup_nap(cwin_dup *d, uint32_t ms) {
  EnterCriticalSection(&d->lock);
  d->nap_ms = ms;
  give(d, NAP);
}

void cwin_dup_halt(cwin_dup *d) {
  EnterCriticalSection(&d->lock);
  d->halted = 1;
  LeaveCriticalSection(&d->lock);
}

uint32_t cwin_dup_answer(cwin_dup *d, cwin_answer *out) {
  EnterCriticalSection(&d->lock);
  uint32_t has = d->has_answer;
  *out = d->answer;
  d->has_answer = 0;
  LeaveCriticalSection(&d->lock);
  return has;
}

uint32_t cwin_dup_areas(cwin_dup *d, uint8_t *out, size_t len) {
  uint32_t n = 0;
  EnterCriticalSection(&d->lock);
  if (d->is_whole || (size_t)d->area_count * sizeof(cwin_rect) > len) {
    cwin_rect all = {0, 0, (int32_t)d->w, (int32_t)d->h};
    if (len >= sizeof all) { memcpy(out, &all, sizeof all); n = 1; }
  } else {
    n = d->area_count;
    memcpy(out, d->areas, n * sizeof(cwin_rect));
  }
  d->is_whole = 0;
  d->area_count = 0;
  LeaveCriticalSection(&d->lock);
  return n;
}

uint32_t cwin_dup_pointer(cwin_dup *d, cwin_look *out) {
  EnterCriticalSection(&d->lock);
  uint32_t has = (uint32_t)d->has_look;
  *out = d->look;
  d->has_look = 0;
  // The shape stays for cwin_dup_shape; it is new once.
  d->look.bytes = 0;
  LeaveCriticalSection(&d->lock);
  return has;
}

uint32_t cwin_dup_shape(cwin_dup *d, uint8_t *out, size_t len) {
  EnterCriticalSection(&d->lock);
  uint32_t n = d->shape && d->shape_room <= len ? d->shape_room : 0;
  if (n) memcpy(out, d->shape, n);
  LeaveCriticalSection(&d->lock);
  return n;
}

uint64_t cwin_dup_mirror(cwin_dup *d, uint32_t w, uint32_t h, cwin_fault *fault) {
  IDXGIResource1 *r = NULL;
  HANDLE handle = NULL;
  *fault = (cwin_fault){CWIN_STEP_TEXTURE, (uint32_t)E_UNEXPECTED};
  if (d->mirror) return 0;
  HRESULT hr = cwin_texture_on(d->device, w, h, D3D11_USAGE_DEFAULT, D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE, 0,
                               D3D11_RESOURCE_MISC_SHARED_NTHANDLE | D3D11_RESOURCE_MISC_SHARED_KEYEDMUTEX, &d->mirror);
  if (SUCCEEDED(hr)) {
    fault->step = CWIN_STEP_SHARE;
    hr = ID3D11Texture2D_QueryInterface(d->mirror, &IID_IDXGIKeyedMutex, (void **)&d->mutex);
    if (SUCCEEDED(hr)) hr = ID3D11Texture2D_QueryInterface(d->mirror, &IID_IDXGIResource1, (void **)&r);
    if (SUCCEEDED(hr))
      hr = IDXGIResource1_CreateSharedHandle(r, NULL, DXGI_SHARED_RESOURCE_READ | DXGI_SHARED_RESOURCE_WRITE, NULL, &handle);
    RELEASE(r);
  }
  fault->code = (uint32_t)hr;
  if (FAILED(hr)) return 0;
  d->w = w;
  d->h = h;
  return (uint64_t)(uintptr_t)handle;
}

int32_t cwin_dup_paint(cwin_dup *d, const uint8_t *pixels, size_t len) {
  if (!d->mirror || len != (size_t)d->w * d->h * 4 || FAILED(cwin_sync(d->mutex))) return -1;
  ID3D11DeviceContext_UpdateSubresource(d->context, (ID3D11Resource *)d->mirror, 0, NULL, pixels, d->w * 4, 0);
  IDXGIKeyedMutex_ReleaseSync(d->mutex, 0);
  ID3D11DeviceContext_Flush(d->context);
  return 0;
}

uint32_t cwin_dup_removed(cwin_dup *d) { return (uint32_t)ID3D11Device_GetDeviceRemovedReason(d->device); }

void cwin_dup_close(cwin_dup *d) {
  if (!d) return;
  SetEvent(d->stop);
  // The output is free for the next duplication once this one is gone: a tenth of a second at most, unless the driver hangs.
  if (d->thread) {
    WaitForSingleObject(d->thread, 1000);
    CloseHandle(d->thread);
  }
  drop_ref(d);
}

uint32_t cwin_dup_works(int64_t luid, const uint16_t *gdi, size_t len) {
  WCHAR name[33] = {0};
  IDXGIAdapter1 *a = NULL;
  ID3D11Device *device = NULL;
  ID3D11DeviceContext *context = NULL;
  IDXGIOutput *o = NULL;
  IDXGIOutputDuplication *dup = NULL;
  int32_t step;
  memcpy(name, gdi, (len < 32 ? len : 32) * 2);
  HRESULT hr = cwin_adapter_of(luid, &a, &step);
  if (SUCCEEDED(hr)) hr = cwin_output_of(a, name, &o);
  if (SUCCEEDED(hr)) hr = cwin_device_on(a, &device, &context);
  if (SUCCEEDED(hr)) hr = duplicate_on(device, o, &dup);
  RELEASE(dup);
  RELEASE(o);
  RELEASE(context);
  RELEASE(device);
  RELEASE(a);
  return SUCCEEDED(hr);
}
#endif
