// The clipboard: what viewers copy is put on it in one call, and a thread with a message window of its own reads what the
// computer's programs copy.
#include "win.h"
#ifdef _WIN32
#include <stdio.h>

// Held while the clipboard is open for `put`, so that the watch never takes a viewer's copy for the computer's own.
static SRWLOCK own_lock = SRWLOCK_INIT;
static DWORD own_sequence;

struct cwin_watch {
  LONG refs;
  HANDLE stop;
  SOCKET bell;
  uint64_t most;
  HANDLE opened;     // the thread has its window, or has failed
  DWORD why;
  CRITICAL_SECTION lock;
  int has_news;
  uint8_t *data[4];  // text, HTML, PNG, DIB
  size_t len[4];
};

static HWND message_window(void) {
  return CreateWindowExW(0, L"STATIC", L"", 0, 0, 0, 0, 0, HWND_MESSAGE, NULL, GetModuleHandleW(NULL), NULL);
}

static uint32_t put_one(UINT format, const void *data, size_t len) {
  if (!format || !len) return 0;
  HGLOBAL g = GlobalAlloc(GMEM_MOVEABLE, len);
  void *to = g ? GlobalLock(g) : NULL;
  if (!to) {
    if (g) GlobalFree(g);
    return GetLastError();
  }
  memcpy(to, data, len);
  GlobalUnlock(g);
  // Windows owns the memory once it took it, and only then.
  if (SetClipboardData(format, g)) return 0;
  uint32_t code = GetLastError();
  GlobalFree(g);
  return code ? code : ERROR_GEN_FAILURE;
}

uint32_t cwin_clip_put(const uint16_t *text, size_t text_len, const uint8_t *html, size_t html_len, const uint8_t *png,
                       size_t png_len, const uint8_t *dib, size_t dib_len) {
  // SetClipboardData refuses a clipboard emptied by nobody's window.
  HWND owner = message_window();
  uint32_t code = 0;
  AcquireSRWLockExclusive(&own_lock);
  if (!OpenClipboard(owner)) {
    code = CWIN_HELD;
  } else {
    if (!EmptyClipboard()) code = GetLastError();
    uint32_t each[4] = {
        put_one(CF_UNICODETEXT, text, text_len * 2),
        put_one(RegisterClipboardFormatW(L"HTML Format"), html, html_len),
        put_one(RegisterClipboardFormatW(L"PNG"), png, png_len),
        put_one(CF_DIB, dib, dib_len),
    };
    for (int i = 0; i < 4; i++)
      if (!code) code = each[i];
    CloseClipboard();
    own_sequence = GetClipboardSequenceNumber();
  }
  ReleaseSRWLockExclusive(&own_lock);
  if (owner) DestroyWindow(owner);
  return code;
}

static void drop_watch(cwin_watch *w) {
  if (InterlockedDecrement(&w->refs)) return;
  if (w->stop) CloseHandle(w->stop);
  if (w->opened) CloseHandle(w->opened);
  if (w->bell != INVALID_SOCKET) closesocket(w->bell);
  DeleteCriticalSection(&w->lock);
  for (int i = 0; i < 4; i++) free(w->data[i]);
  free(w);
}

// A format's bytes; what is larger than `most` is left where it is.
static void read_one(UINT format, uint64_t most, uint8_t **out, size_t *len) {
  *out = NULL;
  *len = 0;
  if (!format || !IsClipboardFormatAvailable(format)) return;
  HANDLE g = GetClipboardData(format);
  size_t n = g ? GlobalSize(g) : 0;
  const void *from = n && n <= most ? GlobalLock(g) : NULL;
  if (!from) return;
  *out = malloc(n);
  if (*out) {
    memcpy(*out, from, n);
    *len = n;
  }
  GlobalUnlock(g);
}

// Reads what a program put there and rings. 0 when somebody holds the clipboard.
static int read_all(cwin_watch *w, HWND own) {
  uint8_t *data[4] = {0};
  size_t len[4] = {0};
  AcquireSRWLockShared(&own_lock);
  int is_own = GetClipboardSequenceNumber() == own_sequence;
  int open = !is_own && OpenClipboard(own);
  if (open) {
    read_one(CF_UNICODETEXT, w->most, &data[0], &len[0]);
    read_one(RegisterClipboardFormatW(L"HTML Format"), w->most, &data[1], &len[1]);
    read_one(RegisterClipboardFormatW(L"PNG"), w->most, &data[2], &len[2]);
    if (!data[2]) read_one(IsClipboardFormatAvailable(CF_DIBV5) ? CF_DIBV5 : CF_DIB, w->most, &data[3], &len[3]);
    CloseClipboard();
  }
  ReleaseSRWLockShared(&own_lock);
  if (is_own) return 1;
  if (!open) return 0;
  EnterCriticalSection(&w->lock);
  for (int i = 0; i < 4; i++) {
    free(w->data[i]);
    w->data[i] = data[i];
    w->len[i] = len[i];
  }
  w->has_news = 1;
  LeaveCriticalSection(&w->lock);
  cwin_ring(w->bell);
  return 1;
}

static DWORD WINAPI watch(void *of) {
  cwin_watch *w = of;
  HWND own = message_window();
  int listens = own && AddClipboardFormatListener(own);
  DWORD seen = GetClipboardSequenceNumber(), due = INFINITE;
  int tries = 0;
  if (!own) w->why = GetLastError();
  SetEvent(w->opened);
  while (own) {
    // With no notification the number is looked at four times a second.
    DWORD ms = due != INFINITE ? due : listens ? INFINITE : 250;
    if (MsgWaitForMultipleObjects(1, &w->stop, FALSE, ms, QS_ALLINPUT) == WAIT_OBJECT_0) break;
    MSG m;
    while (PeekMessageW(&m, NULL, 0, 0, PM_REMOVE)) DispatchMessageW(&m);
    DWORD now = GetClipboardSequenceNumber();
    if (now != seen) {
      seen = now;
      tries = 20;
    }
    if (!tries) { due = INFINITE; continue; }
    // The program that copied may still hold it.
    if (read_all(w, own)) tries = 0;
    else tries--;
    due = tries ? 5 : INFINITE;
  }
  if (listens) RemoveClipboardFormatListener(own);
  if (own) DestroyWindow(own);
  drop_watch(w);
  return 0;
}

cwin_watch *cwin_watch_open(uint16_t port, uint64_t most, uint32_t *code) {
  cwin_watch *w = calloc(1, sizeof *w);
  *code = ERROR_NOT_ENOUGH_MEMORY;
  if (!w) return NULL;
  InitializeCriticalSection(&w->lock);
  w->refs = 1;
  w->most = most;
  w->bell = cwin_bell(port);
  w->stop = CreateEventW(NULL, TRUE, FALSE, NULL);
  w->opened = CreateEventW(NULL, TRUE, FALSE, NULL);
  if (w->stop && w->opened && w->bell != INVALID_SOCKET) {
    w->refs = 2;
    HANDLE t = CreateThread(NULL, 0, watch, w, 0, NULL);
    if (t) {
      CloseHandle(t);
      WaitForSingleObject(w->opened, 2000);
      *code = w->why;
      if (!*code) return w;
    } else {
      w->refs = 1;
      *code = GetLastError();
    }
  }
  drop_watch(w);
  return NULL;
}

uint32_t cwin_watch_sizes(cwin_watch *w, uint64_t *text, uint64_t *html, uint64_t *png, uint64_t *dib) {
  EnterCriticalSection(&w->lock);
  uint32_t has = (uint32_t)w->has_news;
  *text = w->len[0];
  *html = w->len[1];
  *png = w->len[2];
  *dib = w->len[3];
  LeaveCriticalSection(&w->lock);
  return has;
}

uint32_t cwin_watch_take(cwin_watch *w, uint8_t *text, size_t text_len, uint8_t *html, size_t html_len, uint8_t *png,
                         size_t png_len, uint8_t *dib, size_t dib_len) {
  uint8_t *to[4] = {text, html, png, dib};
  size_t room[4] = {text_len, html_len, png_len, dib_len};
  EnterCriticalSection(&w->lock);
  // Another copy came between the two calls: its sizes are asked for again.
  uint32_t ok = (uint32_t)w->has_news;
  for (int i = 0; i < 4; i++) ok &= room[i] == w->len[i];
  if (ok) {
    for (int i = 0; i < 4; i++) {
      if (w->len[i]) memcpy(to[i], w->data[i], w->len[i]);
      free(w->data[i]);
      w->data[i] = NULL;
      w->len[i] = 0;
    }
    w->has_news = 0;
  }
  LeaveCriticalSection(&w->lock);
  return ok;
}

void cwin_watch_close(cwin_watch *w) {
  if (!w) return;
  SetEvent(w->stop);
  drop_watch(w);
}
#endif
