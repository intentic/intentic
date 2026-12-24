#include "stage.h"
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <mmsystem.h>
#include <stdlib.h>
#include <string.h>

enum { MOST_TYPED = 4096, SHOW = WM_APP + 1, LEAVE };

struct cwp_window {
  HANDLE thread, ready;
  HWND w;
  int32_t left, top;
  uint32_t width, height, takes_focus;
  CRITICAL_SECTION lock;
  uint32_t count;
  uint16_t typed[MOST_TYPED];
  uint8_t *picture;
};

static BITMAPINFO described(uint32_t w, uint32_t h) {
  return (BITMAPINFO){.bmiHeader = {.biSize = sizeof(BITMAPINFOHEADER), .biWidth = (LONG)w, .biHeight = -(LONG)h, .biPlanes = 1,
                                    .biBitCount = 32, .biCompression = BI_RGB}};
}

static void paint(const cwp_window *win, HDC dc) {
  if (!win->picture) return;
  BITMAPINFO of = described(win->width, win->height);
  SetDIBitsToDevice(dc, 0, 0, win->width, win->height, 0, 0, 0, win->height, win->picture, &of, DIB_RGB_COLORS);
}

static LRESULT CALLBACK on_message(HWND w, UINT msg, WPARAM wp, LPARAM lp) {
  if (msg == WM_NCCREATE) SetWindowLongPtrW(w, GWLP_USERDATA, (LONG_PTR)((const CREATESTRUCTW *)lp)->lpCreateParams);
  cwp_window *win = (cwp_window *)GetWindowLongPtrW(w, GWLP_USERDATA);
  if (!win) return DefWindowProcW(w, msg, wp, lp);
  switch (msg) {
    case WM_PAINT: {
      PAINTSTRUCT ps;
      paint(win, BeginPaint(w, &ps));
      EndPaint(w, &ps);
      return 0;
    }
    case SHOW: {
      memcpy(win->picture, (const void *)lp, (size_t)win->width * win->height * 4);
      HDC dc = GetDC(w);
      paint(win, dc);
      ReleaseDC(w, dc);
      GdiFlush();
      return 1;
    }
    case WM_CHAR:
      EnterCriticalSection(&win->lock);
      if (win->count < MOST_TYPED) win->typed[win->count++] = (uint16_t)wp;
      LeaveCriticalSection(&win->lock);
      return 0;
    case LEAVE:
      DestroyWindow(w);
      return 0;
    case WM_DESTROY:
      PostQuitMessage(0);
      return 0;
  }
  return DefWindowProcW(w, msg, wp, lp);
}

static DWORD WINAPI live(void *of) {
  cwp_window *win = of;
  HINSTANCE own = GetModuleHandleW(NULL);
  WNDCLASSW c = {.lpfnWndProc = on_message, .hInstance = own, .lpszClassName = L"cast-win-stage",
                 .hCursor = LoadCursorW(NULL, (LPCWSTR)IDC_IBEAM)};
  RegisterClassW(&c);
  DWORD style = WS_EX_TOPMOST | WS_EX_TOOLWINDOW | (win->takes_focus ? 0 : WS_EX_NOACTIVATE);
  win->w = CreateWindowExW(style, c.lpszClassName, L"cast-win", WS_POPUP, win->left, win->top, (int)win->width,
                           (int)win->height, NULL, NULL, own, win);
  if (win->w) {
    ShowWindow(win->w, win->takes_focus ? SW_SHOW : SW_SHOWNOACTIVATE);
    if (win->takes_focus) SetForegroundWindow(win->w), SetFocus(win->w);
  }
  SetEvent(win->ready);
  MSG m;
  while (win->w && GetMessageW(&m, NULL, 0, 0) > 0) {
    TranslateMessage(&m);
    DispatchMessageW(&m);
  }
  return 0;
}

void cwp_window_close(cwp_window *win) {
  if (!win) return;
  if (win->w) PostMessageW(win->w, LEAVE, 0, 0);
  if (win->thread) {
    WaitForSingleObject(win->thread, 2000);
    CloseHandle(win->thread);
  }
  if (win->ready) CloseHandle(win->ready);
  DeleteCriticalSection(&win->lock);
  free(win->picture);
  free(win);
}

cwp_window *cwp_window_open(int32_t left, int32_t top, uint32_t w, uint32_t h, uint32_t takes_focus) {
  if (!w || !h || w > 16384 || h > 16384) return NULL;
  cwp_window *win = calloc(1, sizeof *win);
  if (!win) return NULL;
  InitializeCriticalSection(&win->lock);
  win->left = left, win->top = top, win->width = w, win->height = h, win->takes_focus = takes_focus;
  win->picture = calloc((size_t)w * h, 4);
  win->ready = CreateEventW(NULL, TRUE, FALSE, NULL);
  if (win->picture && win->ready) win->thread = CreateThread(NULL, 0, live, win, 0, NULL);
  if (win->thread) WaitForSingleObject(win->ready, 5000);
  if (!win->w) {
    cwp_window_close(win);
    return NULL;
  }
  return win;
}

int32_t cwp_window_show(cwp_window *win, const uint8_t *pixels, size_t len) {
  if (len != (size_t)win->width * win->height * 4) return -1;
  return SendMessageW(win->w, SHOW, 0, (LPARAM)pixels) == 1 ? 0 : -1;
}

uint32_t cwp_window_typed(cwp_window *win, uint16_t *out, size_t len) {
  EnterCriticalSection(&win->lock);
  uint32_t n = win->count < len ? win->count : (uint32_t)len;
  memcpy(out, win->typed, n * sizeof *out);
  win->count = 0;
  LeaveCriticalSection(&win->lock);
  return n;
}

int32_t cwp_page(uint8_t *pixels, size_t len, uint32_t w, uint32_t h, uint32_t line) {
  void *bits = NULL;
  if (!w || !h || line < 8 || len != (size_t)w * h * 4) return -1;
  BITMAPINFO of = described(w, h);
  HDC dc = CreateCompatibleDC(NULL);
  HBITMAP page = dc ? CreateDIBSection(dc, &of, DIB_RGB_COLORS, &bits, NULL, 0) : NULL;
  if (page) {
    HGDIOBJ before = SelectObject(dc, page);
    HFONT font = CreateFontW((int)line - 6, 0, 0, 0, FW_NORMAL, 0, 0, 0, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS,
                             CLIP_DEFAULT_PRECIS, CLEARTYPE_QUALITY, FF_DONTCARE, L"Segoe UI");
    HGDIOBJ font_before = SelectObject(dc, font);
    memset(bits, 0xff, len);
    SetBkMode(dc, TRANSPARENT);
    for (uint32_t n = 0; 10 + n * line < h; n++) {
      WCHAR text[200];
      RECT r = {20, (LONG)(10 + n * line), (LONG)w, (LONG)(10 + (n + 1) * line)};
      wsprintfW(text, L"%04u  The quick brown fox jumps over the lazy dog; remote access streams this page at sixty frames a "
                      L"second, text sharp once still.", n);
      SetTextColor(dc, n % 7 ? RGB(0x20, 0x20, 0x20) : RGB(0x10, 0x40, 0xa0));
      DrawTextW(dc, text, -1, &r, DT_LEFT | DT_SINGLELINE | DT_NOPREFIX);
    }
    GdiFlush();
    memcpy(pixels, bits, len);
    SelectObject(dc, font_before);
    SelectObject(dc, before);
    DeleteObject(font);
    DeleteObject(page);
  }
  if (dc) DeleteDC(dc);
  return page ? 0 : -1;
}

static int named(WCHAR out[33], const uint16_t *gdi, size_t len) {
  if (!len || len > 32) return 0;
  memcpy(out, gdi, len * sizeof *out);
  out[len] = 0;
  return 1;
}

uint32_t cwp_mode_now(const uint16_t *gdi, size_t len, uint32_t *w, uint32_t *h, uint32_t *turn) {
  WCHAR name[33];
  DEVMODEW m = {.dmSize = sizeof m};
  if (!named(name, gdi, len) || !EnumDisplaySettingsW(name, ENUM_CURRENT_SETTINGS, &m)) return 0;
  *w = m.dmPelsWidth;
  *h = m.dmPelsHeight;
  *turn = m.dmDisplayOrientation;
  return 1;
}

int32_t cwp_mode(const uint16_t *gdi, size_t len, uint32_t w, uint32_t h, uint32_t turn) {
  WCHAR name[33];
  DEVMODEW m = {.dmSize = sizeof m};
  if (!named(name, gdi, len)) return -1;
  // Not written to the registry: Windows goes back to the person's own mode when this says so, or the program ends.
  if (!w || !h) return ChangeDisplaySettingsExW(name, NULL, NULL, 0, NULL);
  if (!EnumDisplaySettingsW(name, ENUM_CURRENT_SETTINGS, &m)) return -1;
  m.dmPelsWidth = w;
  m.dmPelsHeight = h;
  m.dmDisplayOrientation = turn & 3;
  m.dmFields = DM_PELSWIDTH | DM_PELSHEIGHT | DM_DISPLAYORIENTATION;
  return ChangeDisplaySettingsExW(name, &m, NULL, CDS_FULLSCREEN, NULL);
}

void cwp_display_off(void) {
  DWORD_PTR said;
  SendMessageTimeoutW(HWND_BROADCAST, WM_SYSCOMMAND, SC_MONITORPOWER, 2, SMTO_ABORTIFHUNG, 1000, &said);
}

static int opened(void) {
  for (int i = 0; i < 50; i++, Sleep(10))
    if (OpenClipboard(NULL)) return 1;
  return 0;
}

int32_t cwp_copy(const uint16_t *text, size_t len) {
  HGLOBAL m = GlobalAlloc(GMEM_MOVEABLE, (len + 1) * 2);
  if (!m) return -1;
  uint16_t *to = GlobalLock(m);
  memcpy(to, text, len * 2);
  to[len] = 0;
  GlobalUnlock(m);
  HANDLE put = NULL;
  if (opened()) {
    EmptyClipboard();
    put = SetClipboardData(CF_UNICODETEXT, m);
    CloseClipboard();
  }
  if (!put) GlobalFree(m);
  return put ? 0 : -1;
}

uint32_t cwp_pasted(uint16_t *out, size_t len) {
  uint32_t n = 0;
  if (!opened()) return 0;
  HANDLE m = GetClipboardData(CF_UNICODETEXT);
  const uint16_t *from = m ? GlobalLock(m) : NULL;
  if (from) {
    size_t most = GlobalSize(m) / 2;
    while (n < len && n < most && from[n]) out[n] = from[n], n++;
    GlobalUnlock(m);
  }
  CloseClipboard();
  return n;
}

uint32_t cwp_held(void) {
  uint32_t down = 0;
  for (int vk = 1; vk < 255; vk++) down += (GetAsyncKeyState(vk) & 0x8000) != 0;
  return down;
}

uint32_t cwp_pid(void) { return GetCurrentProcessId(); }

int32_t cwp_play(const uint8_t *wav, size_t len) {
  static uint8_t *held;
  PlaySoundW(NULL, NULL, 0);
  free(held);
  held = NULL;
  if (!len) return 0;
  held = malloc(len);
  if (!held) return -1;
  memcpy(held, wav, len);
  return PlaySoundW((LPCWSTR)held, NULL, SND_MEMORY | SND_ASYNC | SND_LOOP | SND_NODEFAULT) ? 0 : -1;
}

#endif
