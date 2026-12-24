// The monitors and what the display configuration calls them, the session and the desktop that takes input, the display's
// power, and Windows' words for its errors.
#include "win.h"
#ifdef _WIN32
#include <initguid.h>
#include <powrprof.h>
#include <powersetting.h>
#include <shellscalingapi.h>
#include <wtsapi32.h>
#include <stdio.h>

// ---- bells ----

SOCKET cwin_bell(uint16_t port) {
  struct sockaddr_in at = {.sin_family = AF_INET, .sin_port = htons(port), .sin_addr.s_addr = htonl(INADDR_LOOPBACK)};
  SOCKET s = WSASocketW(AF_INET, SOCK_DGRAM, IPPROTO_UDP, NULL, 0, WSA_FLAG_OVERLAPPED | WSA_FLAG_NO_HANDLE_INHERIT);
  if (s != INVALID_SOCKET && connect(s, (struct sockaddr *)&at, sizeof at)) {
    closesocket(s);
    s = INVALID_SOCKET;
  }
  return s;
}

void cwin_ring(SOCKET bell) {
  if (bell != INVALID_SOCKET) send(bell, "!", 1, 0);
}

// ---- the process ----

static INIT_ONCE started = INIT_ONCE_STATIC_INIT;
static LONG aware = S_OK;
static volatile LONG display_state = 0xff;
static CRITICAL_SECTION display_lock;
enum { MOST_BELLS = 64 };
static struct { uint16_t port; SOCKET bell; } display_bells[MOST_BELLS];

static ULONG CALLBACK on_display(PVOID context, ULONG kind, PVOID setting) {
  (void)context;
  (void)kind;
  const POWERBROADCAST_SETTING *s = setting;
  if (s && s->DataLength >= 1) InterlockedExchange(&display_state, s->Data[0]);
  EnterCriticalSection(&display_lock);
  for (int i = 0; i < MOST_BELLS; i++)
    if (display_bells[i].port) cwin_ring(display_bells[i].bell);
  LeaveCriticalSection(&display_lock);
  return 0;
}

static BOOL CALLBACK start_once(PINIT_ONCE once, PVOID param, PVOID *context) {
  (void)once;
  (void)param;
  (void)context;
  WSADATA data;
  WSAStartup(MAKEWORD(2, 2), &data);
  InitializeCriticalSection(&display_lock);
  if (!SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)) {
    DWORD e = GetLastError();
    // Its manifest or its host said so already.
    aware = e == ERROR_ACCESS_DENIED ? S_OK : (LONG)HRESULT_FROM_WIN32(e);
  }
  // Both live as long as the process: Windows reads them whenever the state changes, and answers with the state now.
  static DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS params = {on_display, NULL};
  static HPOWERNOTIFY notify;
  PowerSettingRegisterNotification(&GUID_CONSOLE_DISPLAY_STATE, DEVICE_NOTIFY_CALLBACK, &params, &notify);
  return TRUE;
}

int32_t cwin_start(void) {
  InitOnceExecuteOnce(&started, start_once, NULL, NULL);
  return aware;
}

uint32_t cwin_display(void) { return (uint32_t)display_state; }

void cwin_display_ring(uint16_t port, uint32_t on) {
  if (!port) return;
  EnterCriticalSection(&display_lock);
  int at = -1;
  for (int i = 0; i < MOST_BELLS; i++) {
    if (display_bells[i].port == port) { at = i; break; }
    if (at < 0 && !display_bells[i].port) at = i;
  }
  if (at >= 0) {
    if (display_bells[at].port && !on) {
      closesocket(display_bells[at].bell);
      display_bells[at].port = 0;
    } else if (!display_bells[at].port && on) {
      display_bells[at].bell = cwin_bell(port);
      display_bells[at].port = port;
    }
  }
  LeaveCriticalSection(&display_lock);
}

uint64_t cwin_cpu_100ns(void) {
  FILETIME made, ended, kernel, user;
  if (!GetProcessTimes(GetCurrentProcess(), &made, &ended, &kernel, &user)) return 0;
  return ((uint64_t)kernel.dwHighDateTime << 32 | kernel.dwLowDateTime) +
         ((uint64_t)user.dwHighDateTime << 32 | user.dwLowDateTime);
}

uint32_t cwin_message(uint32_t code, uint16_t *out, size_t len) {
  if (len < 2) return 0;
  DWORD n = FormatMessageW(FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS, NULL, code, 0, (WCHAR *)out,
                           (DWORD)(len > 32000 ? 32000 : len), NULL);
  while (n && (out[n - 1] == '\r' || out[n - 1] == '\n' || out[n - 1] == ' ')) n--;
  return n;
}

// ---- the monitors ----

static int64_t luid_of(LUID l) { return (int64_t)l.HighPart << 32 | l.LowPart; }

static void copy_wide(uint16_t *to, size_t room, const WCHAR *from, size_t len) {
  size_t n = 0;
  while (n + 1 < room && n < len && from[n]) { to[n] = from[n]; n++; }
  to[n] = 0;
}

static void describe(IDXGIAdapter1 *a, cwin_adapter *out) {
  DXGI_ADAPTER_DESC1 d;
  memset(out, 0, sizeof *out);
  if (FAILED(IDXGIAdapter1_GetDesc1(a, &d))) return;
  out->luid = luid_of(d.AdapterLuid);
  out->vendor = d.VendorId;
  out->software = (d.Flags & DXGI_ADAPTER_FLAG_SOFTWARE) != 0;
  copy_wide(out->name, 128, d.Description, 128);
}

static uint32_t dpi_of(HMONITOR m) {
  UINT x = 0, y = 0;
  return SUCCEEDED(GetDpiForMonitor(m, MDT_EFFECTIVE_DPI, &x, &y)) ? x : 0;
}

uint32_t cwin_outputs(uint8_t *out, size_t len) {
  IDXGIFactory1 *f = NULL;
  uint32_t count = 0;
  if (FAILED(CreateDXGIFactory1(&IID_IDXGIFactory1, (void **)&f))) return 0;
  IDXGIAdapter1 *a = NULL;
  for (UINT i = 0; IDXGIFactory1_EnumAdapters1(f, i, &a) == S_OK; i++) {
    IDXGIOutput *o = NULL;
    for (UINT j = 0; IDXGIAdapter1_EnumOutputs(a, j, &o) == S_OK; j++) {
      DXGI_OUTPUT_DESC d;
      if (SUCCEEDED(IDXGIOutput_GetDesc(o, &d)) && d.AttachedToDesktop) {
        if (((size_t)count + 1) * sizeof(cwin_output) <= len) {
          cwin_output to;
          memset(&to, 0, sizeof to);
          describe(a, &to.adapter);
          to.rect = (cwin_rect){d.DesktopCoordinates.left, d.DesktopCoordinates.top, d.DesktopCoordinates.right,
                                d.DesktopCoordinates.bottom};
          to.monitor = (uint64_t)(uintptr_t)d.Monitor;
          to.dpi = dpi_of(d.Monitor);
          copy_wide(to.gdi, 32, d.DeviceName, 32);
          memcpy(out + count * sizeof to, &to, sizeof to);
        }
        count++;
      }
      RELEASE(o);
    }
    RELEASE(a);
  }
  RELEASE(f);
  return count;
}

uint32_t cwin_adapters(uint8_t *out, size_t len) {
  IDXGIFactory1 *f = NULL;
  uint32_t count = 0;
  if (FAILED(CreateDXGIFactory1(&IID_IDXGIFactory1, (void **)&f))) return 0;
  IDXGIAdapter1 *a = NULL;
  for (UINT i = 0; IDXGIFactory1_EnumAdapters1(f, i, &a) == S_OK; i++) {
    if (((size_t)count + 1) * sizeof(cwin_adapter) <= len) {
      cwin_adapter to;
      describe(a, &to);
      memcpy(out + count * sizeof to, &to, sizeof to);
    }
    count++;
    RELEASE(a);
  }
  RELEASE(f);
  return count;
}

uint32_t cwin_named_sources(uint8_t *out, size_t len) {
  DISPLAYCONFIG_PATH_INFO *paths = NULL;
  DISPLAYCONFIG_MODE_INFO *modes = NULL;
  UINT32 path_count = 0, mode_count = 0, count = 0;
  LONG r;
  // Asked again when a monitor came between the two calls.
  for (int tries = 0; tries < 4; tries++) {
    free(paths);
    free(modes);
    paths = NULL;
    modes = NULL;
    path_count = mode_count = 0;
    if (GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &path_count, &mode_count) != ERROR_SUCCESS || !path_count) return 0;
    paths = calloc(path_count, sizeof *paths);
    modes = calloc(mode_count ? mode_count : 1, sizeof *modes);
    if (!paths || !modes) { path_count = 0; break; }
    r = QueryDisplayConfig(QDC_ONLY_ACTIVE_PATHS, &path_count, paths, &mode_count, modes, NULL);
    if (r == ERROR_SUCCESS) break;
    path_count = 0;
    if (r != ERROR_INSUFFICIENT_BUFFER) break;
  }
  for (UINT32 i = 0; i < path_count; i++) {
    DISPLAYCONFIG_SOURCE_DEVICE_NAME source = {.header = {DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME, sizeof source,
                                                          paths[i].sourceInfo.adapterId, paths[i].sourceInfo.id}};
    if (DisplayConfigGetDeviceInfo(&source.header) != ERROR_SUCCESS) continue;
    DISPLAYCONFIG_TARGET_DEVICE_NAME target = {.header = {DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME, sizeof target,
                                                          paths[i].targetInfo.adapterId, paths[i].targetInfo.id}};
    if (DisplayConfigGetDeviceInfo(&target.header) != ERROR_SUCCESS) continue;
    if (((size_t)count + 1) * sizeof(cwin_named) <= len) {
      cwin_named to;
      memset(&to, 0, sizeof to);
      copy_wide(to.gdi, 32, source.viewGdiDeviceName, 32);
      copy_wide(to.friendly, 64, target.monitorFriendlyDeviceName, 64);
      copy_wide(to.path, 128, target.monitorDevicePath, 128);
      to.edid_manufacturer = target.edidManufactureId;
      to.edid_product = target.edidProductCodeId;
      to.technology = (int32_t)target.outputTechnology;
      to.connector = target.connectorInstance;
      to.target = paths[i].targetInfo.id;
      memcpy(out + count * sizeof to, &to, sizeof to);
    }
    count++;
  }
  free(paths);
  free(modes);
  return count;
}

uint32_t cwin_monitor_rect(uint64_t monitor, cwin_rect *out) {
  MONITORINFO mi = {.cbSize = sizeof mi};
  if (!GetMonitorInfoW((HMONITOR)(uintptr_t)monitor, &mi)) return 0;
  *out = (cwin_rect){mi.rcMonitor.left, mi.rcMonitor.top, mi.rcMonitor.right, mi.rcMonitor.bottom};
  return 1;
}

// ---- the session ----

void cwin_follow(cwin_seat *s) {
  HDESK d = OpenInputDesktop(0, FALSE, GENERIC_ALL);
  if (!d) return;
  if (!s->own) s->own = GetThreadDesktop(GetCurrentThreadId());
  if (!SetThreadDesktop(d)) {
    CloseDesktop(d);
    return;
  }
  if (s->held) CloseDesktop(s->held);
  s->held = d;
}

void cwin_unfollow(cwin_seat *s) {
  if (s->held && SetThreadDesktop(s->own)) CloseDesktop(s->held);
  s->held = NULL;
}

static uint32_t desktop_name(uint16_t *out, size_t len) {
  HDESK d = OpenInputDesktop(0, FALSE, DESKTOP_READOBJECTS);
  DWORD need = 0;
  if (!d) return 0;
  BOOL ok = GetUserObjectInformationW(d, UOI_NAME, out, (DWORD)(len * 2), &need);
  CloseDesktop(d);
  out[len - 1] = 0;
  return ok != 0;
}

void cwin_session_now(cwin_session *out) {
  memset(out, 0, sizeof *out);
  DWORD own = 0;
  ProcessIdToSessionId(GetCurrentProcessId(), &own);
  out->session = own;
  out->console = WTSGetActiveConsoleSessionId();
  out->remote = GetSystemMetrics(SM_REMOTESESSION) != 0;
  out->connected = 1;
  out->locked = -1;
  WCHAR *info = NULL;
  DWORD bytes = 0;
  if (WTSQuerySessionInformationW(WTS_CURRENT_SERVER_HANDLE, own, WTSSessionInfoEx, &info, &bytes) && info) {
    const WTSINFOEXW *x = (const WTSINFOEXW *)info;
    if (bytes >= sizeof *x && x->Level == 1) {
      const WTSINFOEX_LEVEL1_W *l = &x->Data.WTSInfoExLevel1;
      out->connected = l->SessionState != WTSDisconnected;
      // The flag reads backwards on Windows 7 alone, which this does not run on.
      out->locked = l->SessionFlags == WTS_SESSIONSTATE_LOCK ? 1 : l->SessionFlags == WTS_SESSIONSTATE_UNLOCK ? 0 : -1;
    }
    WTSFreeMemory(info);
  }
  out->display = cwin_display();
  LASTINPUTINFO last = {.cbSize = sizeof last};
  if (GetLastInputInfo(&last)) out->idle_ms = GetTickCount() - last.dwTime;
  out->has_desktop = desktop_name(out->desktop, 64);
}
#endif
