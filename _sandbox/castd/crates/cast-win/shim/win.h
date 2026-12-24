// What the Windows files of the shim share.
#ifndef INTENTIC_CWIN_WIN_H
#define INTENTIC_CWIN_WIN_H
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#define COBJMACROS
#define CINTERFACE
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#endif
#include <winsock2.h>
#include <windows.h>
#include <d3d11_4.h>
#include <dxgi1_6.h>
#include <stdlib.h>
#include <string.h>
#include "cwin.h"

#define RELEASE(p) \
  do { \
    if (p) { (p)->lpVtbl->Release(p); (p) = NULL; } \
  } while (0)

// A socket that sends to that port of this computer; INVALID_SOCKET when it cannot be made, and then nothing is rung.
SOCKET cwin_bell(uint16_t port);
void cwin_ring(SOCKET bell);

// The desktop a thread came from, and the one it was put on.
typedef struct { HDESK own, held; } cwin_seat;
// Puts this thread on the desktop that takes input (a lock screen, a UAC prompt), where it may: only SYSTEM may open those.
void cwin_follow(cwin_seat *s);
// Back to its own, so that the other can be closed.
void cwin_unfollow(cwin_seat *s);

// The adapter with this LUID.
HRESULT cwin_adapter_of(int64_t luid, IDXGIAdapter1 **out, int32_t *step);
// A device on it whose calls may come from any thread.
HRESULT cwin_device_on(IDXGIAdapter1 *adapter, ID3D11Device **device, ID3D11DeviceContext **context);
// The output GDI calls `name`, on this adapter.
HRESULT cwin_output_of(IDXGIAdapter1 *adapter, const WCHAR *name, IDXGIOutput **out);
HRESULT cwin_texture_on(ID3D11Device *device, uint32_t w, uint32_t h, D3D11_USAGE usage, UINT bind, UINT cpu, UINT misc,
                        ID3D11Texture2D **out);

// The keyed mutex of a shared texture, held while it is copied. Key 0 both ways: whoever holds it copies, the other waits.
HRESULT cwin_sync(IDXGIKeyedMutex *m);

// The CSS number of the cursor showing (cast.win.cursor.css), 0 for an application's own.
uint32_t cwin_css_now(HCURSOR showing);

// The sleep of a thread that can be told to stop: 1 when it was.
static inline int cwin_rest(HANDLE stop, DWORD ms) { return WaitForSingleObject(stop, ms) == WAIT_OBJECT_0; }

#endif
#endif
