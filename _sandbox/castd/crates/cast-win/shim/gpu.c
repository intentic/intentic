// Direct3D 11 devices, the textures frames live in, and the mirror one device copies into and another reads.
//
// The pipeline and its encoder share a device (`cwin_gpu`); each duplication has one of its own (dup.c), because
// AcquireNextFrame holds its device's lock while it waits. A keyed mutex orders the two devices' copies.
#include "win.h"
#ifdef _WIN32

struct cwin_gpu {
  ID3D11Device *device;
  ID3D11DeviceContext *context;
};

struct cwin_mirror {
  cwin_gpu *gpu;
  ID3D11Texture2D *texture;
  IDXGIKeyedMutex *mutex;
  uint32_t w, h;
  ID3D11Texture2D *staging;  // made at the first read
};

static int fault_at(cwin_fault *f, int32_t step, HRESULT hr) {
  f->step = step;
  f->code = (uint32_t)hr;
  return 0;
}

HRESULT cwin_adapter_of(int64_t luid, IDXGIAdapter1 **out, int32_t *step) {
  IDXGIFactory1 *f = NULL;
  *out = NULL;
  *step = CWIN_STEP_FACTORY;
  HRESULT hr = CreateDXGIFactory1(&IID_IDXGIFactory1, (void **)&f);
  if (FAILED(hr)) return hr;
  *step = CWIN_STEP_ADAPTER;
  IDXGIAdapter1 *a = NULL;
  hr = DXGI_ERROR_NOT_FOUND;
  for (UINT i = 0; IDXGIFactory1_EnumAdapters1(f, i, &a) == S_OK; i++) {
    DXGI_ADAPTER_DESC1 d;
    if (SUCCEEDED(IDXGIAdapter1_GetDesc1(a, &d)) && ((int64_t)d.AdapterLuid.HighPart << 32 | d.AdapterLuid.LowPart) == luid) {
      *out = a;
      hr = S_OK;
      break;
    }
    RELEASE(a);
  }
  RELEASE(f);
  return hr;
}

HRESULT cwin_device_on(IDXGIAdapter1 *adapter, ID3D11Device **device, ID3D11DeviceContext **context) {
  static const D3D_FEATURE_LEVEL levels[] = {D3D_FEATURE_LEVEL_11_1, D3D_FEATURE_LEVEL_11_0, D3D_FEATURE_LEVEL_10_1,
                                             D3D_FEATURE_LEVEL_10_0};
  // Named with its adapter, so the driver type must be UNKNOWN. BGRA support is what duplication asks for.
  HRESULT hr = D3D11CreateDevice((IDXGIAdapter *)adapter, D3D_DRIVER_TYPE_UNKNOWN, NULL,
                                 D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT, levels, 4,
                                 D3D11_SDK_VERSION, device, NULL, context);
  if (FAILED(hr)) return hr;
  ID3D11Multithread *mt = NULL;
  if (SUCCEEDED(ID3D11Device_QueryInterface(*device, &IID_ID3D11Multithread, (void **)&mt))) {
    ID3D11Multithread_SetMultithreadProtected(mt, TRUE);
    RELEASE(mt);
  }
  return S_OK;
}

HRESULT cwin_output_of(IDXGIAdapter1 *adapter, const WCHAR *name, IDXGIOutput **out) {
  IDXGIOutput *o = NULL;
  *out = NULL;
  for (UINT i = 0; IDXGIAdapter1_EnumOutputs(adapter, i, &o) == S_OK; i++) {
    DXGI_OUTPUT_DESC d;
    if (SUCCEEDED(IDXGIOutput_GetDesc(o, &d)) && !wcsncmp(d.DeviceName, name, 32)) {
      *out = o;
      return S_OK;
    }
    RELEASE(o);
  }
  return DXGI_ERROR_NOT_FOUND;
}

HRESULT cwin_texture_on(ID3D11Device *device, uint32_t w, uint32_t h, D3D11_USAGE usage, UINT bind, UINT cpu, UINT misc,
                        ID3D11Texture2D **out) {
  D3D11_TEXTURE2D_DESC d = {.Width = w, .Height = h, .MipLevels = 1, .ArraySize = 1, .Format = DXGI_FORMAT_B8G8R8A8_UNORM,
                            .SampleDesc = {1, 0}, .Usage = usage, .BindFlags = bind, .CPUAccessFlags = cpu, .MiscFlags = misc};
  *out = NULL;
  return ID3D11Device_CreateTexture2D(device, &d, NULL, out);
}

HRESULT cwin_sync(IDXGIKeyedMutex *m) {
  // A mutex not had in time, or left by a device that went away, is a success code of its own: not one to copy under.
  HRESULT hr = IDXGIKeyedMutex_AcquireSync(m, 0, 1000);
  return hr == S_OK ? S_OK : FAILED(hr) ? hr : HRESULT_FROM_WIN32(hr == WAIT_ABANDONED ? ERROR_ABANDONED_WAIT_0 : ERROR_TIMEOUT);
}

cwin_gpu *cwin_gpu_open(int64_t luid, cwin_fault *fault) {
  IDXGIAdapter1 *a = NULL;
  int32_t step = 0;
  *fault = (cwin_fault){0, 0};
  HRESULT hr = cwin_adapter_of(luid, &a, &step);
  if (FAILED(hr)) return fault_at(fault, step, hr), NULL;
  cwin_gpu *g = calloc(1, sizeof *g);
  hr = g ? cwin_device_on(a, &g->device, &g->context) : E_OUTOFMEMORY;
  RELEASE(a);
  if (FAILED(hr)) {
    free(g);
    return fault_at(fault, CWIN_STEP_DEVICE, hr), NULL;
  }
  return g;
}

void cwin_gpu_close(cwin_gpu *g) {
  if (!g) return;
  RELEASE(g->context);
  RELEASE(g->device);
  free(g);
}

uint32_t cwin_gpu_removed(cwin_gpu *g) { return (uint32_t)ID3D11Device_GetDeviceRemovedReason(g->device); }

uint64_t cwin_gpu_device(cwin_gpu *g) { return (uint64_t)(uintptr_t)g->device; }

uint64_t cwin_texture(cwin_gpu *g, uint32_t w, uint32_t h, cwin_fault *fault) {
  ID3D11Texture2D *t = NULL;
  *fault = (cwin_fault){0, 0};
  HRESULT hr = cwin_texture_on(g->device, w, h, D3D11_USAGE_DEFAULT, D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE, 0, 0, &t);
  if (FAILED(hr)) return fault_at(fault, CWIN_STEP_TEXTURE, hr);
  return (uint64_t)(uintptr_t)t;
}

void cwin_texture_free(uint64_t texture) {
  ID3D11Texture2D *t = (ID3D11Texture2D *)(uintptr_t)texture;
  RELEASE(t);
}

int32_t cwin_upload(cwin_gpu *g, uint64_t texture, const uint8_t *pixels, size_t len, uint32_t stride, uint32_t w, uint32_t y0,
                    uint32_t y1) {
  ID3D11Texture2D *t = (ID3D11Texture2D *)(uintptr_t)texture;
  if (!t || y1 <= y0) return 0;
  D3D11_TEXTURE2D_DESC d;
  ID3D11Texture2D_GetDesc(t, &d);
  if (w > d.Width || y1 > d.Height || (uint64_t)w * 4 > stride || (uint64_t)stride * (y1 - y0 - 1) + (uint64_t)w * 4 > len) return -1;
  D3D11_BOX box = {0, y0, 0, w, y1, 1};
  ID3D11DeviceContext_UpdateSubresource(g->context, (ID3D11Resource *)t, 0, &box, pixels, stride, 0);
  // So that the upload starts before the encoder waits on it.
  ID3D11DeviceContext_Flush(g->context);
  return 0;
}

cwin_mirror *cwin_mirror_open(cwin_gpu *g, uint64_t handle, cwin_fault *fault) {
  ID3D11Device1 *d1 = NULL;
  *fault = (cwin_fault){0, 0};
  cwin_mirror *m = calloc(1, sizeof *m);
  if (!m) return fault_at(fault, CWIN_STEP_OPEN_SHARED, E_OUTOFMEMORY), NULL;
  m->gpu = g;
  HRESULT hr = ID3D11Device_QueryInterface(g->device, &IID_ID3D11Device1, (void **)&d1);
  if (SUCCEEDED(hr))
    hr = ID3D11Device1_OpenSharedResource1(d1, (HANDLE)(uintptr_t)handle, &IID_ID3D11Texture2D, (void **)&m->texture);
  RELEASE(d1);
  if (SUCCEEDED(hr)) hr = ID3D11Texture2D_QueryInterface(m->texture, &IID_IDXGIKeyedMutex, (void **)&m->mutex);
  if (FAILED(hr)) {
    cwin_mirror_close(m);
    return fault_at(fault, CWIN_STEP_OPEN_SHARED, hr), NULL;
  }
  D3D11_TEXTURE2D_DESC d;
  ID3D11Texture2D_GetDesc(m->texture, &d);
  m->w = d.Width;
  m->h = d.Height;
  return m;
}

void cwin_mirror_close(cwin_mirror *m) {
  if (!m) return;
  RELEASE(m->staging);
  RELEASE(m->mutex);
  RELEASE(m->texture);
  free(m);
}

void cwin_handle_close(uint64_t handle) {
  if (handle) CloseHandle((HANDLE)(uintptr_t)handle);
}

// Rows [y0, y1) of the mirror into the same rows of `to`, a texture of the same device.
static int copy_rows(cwin_mirror *m, ID3D11Texture2D *to, uint32_t w, uint32_t y0, uint32_t y1, cwin_fault *fault) {
  HRESULT hr = cwin_sync(m->mutex);
  if (FAILED(hr)) return fault_at(fault, CWIN_STEP_SYNC, hr);
  D3D11_BOX box = {0, y0, 0, w, y1, 1};
  ID3D11DeviceContext_CopySubresourceRegion(m->gpu->context, (ID3D11Resource *)to, 0, 0, y0, 0, (ID3D11Resource *)m->texture, 0, &box);
  IDXGIKeyedMutex_ReleaseSync(m->mutex, 0);
  return 1;
}

int32_t cwin_mirror_copy(cwin_mirror *m, uint64_t texture, uint32_t w, uint32_t y0, uint32_t y1, cwin_fault *fault) {
  ID3D11Texture2D *t = (ID3D11Texture2D *)(uintptr_t)texture;
  D3D11_TEXTURE2D_DESC d;
  *fault = (cwin_fault){0, 0};
  if (y1 <= y0) return 0;
  ID3D11Texture2D_GetDesc(t, &d);
  if (w > m->w || y1 > m->h || w > d.Width || y1 > d.Height) return fault_at(fault, CWIN_STEP_TEXTURE, E_INVALIDARG), -1;
  return copy_rows(m, t, w, y0, y1, fault) ? 0 : -1;
}

int32_t cwin_mirror_read(cwin_mirror *m, uint8_t *out, size_t len, uint32_t stride, uint32_t w, uint32_t y0, uint32_t y1,
                         cwin_fault *fault) {
  *fault = (cwin_fault){0, 0};
  if (y1 <= y0) return 0;
  if (w > m->w || y1 > m->h || (uint64_t)w * 4 > stride || (uint64_t)stride * (y1 - y0 - 1) + (uint64_t)w * 4 > len)
    return fault_at(fault, CWIN_STEP_STAGING, E_INVALIDARG), -1;
  if (!m->staging) {
    HRESULT hr = cwin_texture_on(m->gpu->device, m->w, m->h, D3D11_USAGE_STAGING, 0, D3D11_CPU_ACCESS_READ, 0, &m->staging);
    if (FAILED(hr)) return fault_at(fault, CWIN_STEP_STAGING, hr), -1;
  }
  if (!copy_rows(m, m->staging, w, y0, y1, fault)) return -1;
  D3D11_MAPPED_SUBRESOURCE map;
  HRESULT hr = ID3D11DeviceContext_Map(m->gpu->context, (ID3D11Resource *)m->staging, 0, D3D11_MAP_READ, 0, &map);
  if (FAILED(hr)) return fault_at(fault, CWIN_STEP_MAP, hr), -1;
  for (uint32_t y = y0; y < y1; y++)
    memcpy(out + (size_t)(y - y0) * stride, (const uint8_t *)map.pData + (size_t)y * map.RowPitch, (size_t)w * 4);
  ID3D11DeviceContext_Unmap(m->gpu->context, (ID3D11Resource *)m->staging, 0);
  return 0;
}
#endif
