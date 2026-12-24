// SendInput and what it depends on: the focused window's keyboard layout, Caps Lock, the virtual desktop.
#include "win.h"
#ifdef _WIN32

void cwin_surroundings_now(uint32_t follows, cwin_surroundings *out) {
  cwin_seat seat = {NULL, NULL};
  MSG none;
  if (follows) cwin_follow(&seat);
  // GetKeyState answers from the thread's own queue, which is brought up to date when messages are looked for.
  PeekMessageW(&none, NULL, WM_NULL, WM_NULL, PM_NOREMOVE);
  *out = (cwin_surroundings){
      .layout = (uint64_t)(uintptr_t)GetKeyboardLayout(GetWindowThreadProcessId(GetForegroundWindow(), NULL)),
      .caps = GetKeyState(VK_CAPITAL) & 1,
      .left = GetSystemMetrics(SM_XVIRTUALSCREEN),
      .top = GetSystemMetrics(SM_YVIRTUALSCREEN),
      .width = GetSystemMetrics(SM_CXVIRTUALSCREEN),
      .height = GetSystemMetrics(SM_CYVIRTUALSCREEN),
  };
  cwin_unfollow(&seat);
}

int32_t cwin_key_of(uint16_t unit, uint64_t layout) { return VkKeyScanExW(unit, (HKL)(uintptr_t)layout); }

uint32_t cwin_scan_of(uint16_t vk, uint64_t layout) { return MapVirtualKeyExW(vk, MAPVK_VK_TO_VSC_EX, (HKL)(uintptr_t)layout); }

uint32_t cwin_vk_of(uint32_t scan, uint64_t layout) { return MapVirtualKeyExW(scan, MAPVK_VSC_TO_VK_EX, (HKL)(uintptr_t)layout); }

uint32_t cwin_send(const uint8_t *strokes, size_t len, uint32_t *code) {
  enum { MOST = 512 };
  INPUT in[MOST];
  size_t n = len / sizeof(cwin_stroke);
  *code = 0;
  if (!n || n > MOST) return 0;
  for (size_t i = 0; i < n; i++) {
    cwin_stroke s;
    memcpy(&s, strokes + i * sizeof s, sizeof s);
    memset(&in[i], 0, sizeof in[i]);
    if (s.is_key) {
      in[i].type = INPUT_KEYBOARD;
      in[i].ki = (KEYBDINPUT){.wVk = s.vk, .wScan = s.scan, .dwFlags = s.flags};
    } else {
      in[i].type = INPUT_MOUSE;
      in[i].mi = (MOUSEINPUT){.dx = s.dx, .dy = s.dy, .mouseData = (DWORD)s.data, .dwFlags = s.flags};
    }
  }
  UINT sent = SendInput((UINT)n, in, sizeof *in);
  if (sent < n) {
    // Another desktop took input (a UAC prompt), or an elevated window has focus. This thread goes where input goes, where it
    // may, for as long as the call lasts: the thread is one of many that run Blood's tasks.
    cwin_seat seat = {NULL, NULL};
    cwin_follow(&seat);
    SetLastError(0);
    sent += SendInput((UINT)n - sent, in + sent, sizeof *in);
    if (sent < n) *code = GetLastError();
    cwin_unfollow(&seat);
  }
  return sent;
}
#endif
