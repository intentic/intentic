// A strip at the top of the primary monitor, on the desktop that takes input. A window belongs to the desktop its thread is
// on, and a thread with a window cannot move to another, so each strip is a thread of its own, which ends with it.
#include "win.h"
#ifdef _WIN32

struct cwin_notice {
  LONG refs;
  HANDLE stop;
  WCHAR text[256];
};

static void drop_notice(cwin_notice *n) {
  if (InterlockedDecrement(&n->refs)) return;
  if (n->stop) CloseHandle(n->stop);
  free(n);
}

static LRESULT CALLBACK strip(HWND w, UINT msg, WPARAM wp, LPARAM lp) {
  if (msg == WM_NCCREATE) SetWindowLongPtrW(w, GWLP_USERDATA, (LONG_PTR)((const CREATESTRUCTW *)lp)->lpCreateParams);
  if (msg != WM_PAINT) return DefWindowProcW(w, msg, wp, lp);
  const cwin_notice *n = (const cwin_notice *)GetWindowLongPtrW(w, GWLP_USERDATA);
  PAINTSTRUCT ps;
  RECT all;
  HDC dc = BeginPaint(w, &ps);
  HBRUSH dark = CreateSolidBrush(RGB(0x20, 0x20, 0x20));
  // Laid out in the whole strip, however little of it is to be painted.
  GetClientRect(w, &all);
  FillRect(dc, &all, dark);
  DeleteObject(dark);
  SetBkMode(dc, TRANSPARENT);
  SetTextColor(dc, RGB(0xff, 0xff, 0xff));
  if (n) DrawTextW(dc, n->text, -1, &all, DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX);
  EndPaint(w, &ps);
  return 0;
}

static DWORD WINAPI show(void *of) {
  cwin_notice *n = of;
  cwin_seat seat = {NULL, NULL};
  HINSTANCE own = GetModuleHandleW(NULL);
  cwin_follow(&seat);
  if (seat.held) {
    WNDCLASSW c = {.lpfnWndProc = strip, .hInstance = own, .lpszClassName = L"intentic-remote-notice"};
    // Registered once per desktop; again fails, which is no matter.
    RegisterClassW(&c);
    int all = GetSystemMetrics(SM_CXSCREEN), width = all < 900 ? all : 900;
    HWND w = CreateWindowExW(WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW, c.lpszClassName, L"Intentic", WS_POPUP,
                             (all - width) / 2, 0, width, 40, NULL, NULL, own, n);
    if (w) {
      MSG m;
      ShowWindow(w, SW_SHOWNOACTIVATE);
      while (MsgWaitForMultipleObjectsEx(1, &n->stop, INFINITE, QS_ALLINPUT, MWMO_INPUTAVAILABLE) != WAIT_OBJECT_0)
        while (PeekMessageW(&m, NULL, 0, 0, PM_REMOVE)) {
          TranslateMessage(&m);
          DispatchMessageW(&m);
        }
      DestroyWindow(w);
    }
  }
  cwin_unfollow(&seat);
  drop_notice(n);
  return 0;
}

cwin_notice *cwin_notice_open(const uint16_t *text, size_t len) {
  cwin_notice *n = calloc(1, sizeof *n);
  if (!n) return NULL;
  memcpy(n->text, text, (len < 255 ? len : 255) * 2);
  n->refs = 2;
  n->stop = CreateEventW(NULL, TRUE, FALSE, NULL);
  HANDLE t = n->stop ? CreateThread(NULL, 0, show, n, 0, NULL) : NULL;
  if (t) {
    CloseHandle(t);
    return n;
  }
  n->refs = 1;
  drop_notice(n);
  return NULL;
}

void cwin_notice_close(cwin_notice *n) {
  if (!n) return;
  SetEvent(n->stop);
  drop_notice(n);
}
#endif
