// GDI: a thread that reads the monitor's part of the screen over and over and compares it with what it read before, the
// pointer's bitmaps, and the placeholder's words.
#include "win.h"
#ifdef _WIN32

// Bitmaps larger than this a side are no pointer.
enum { MOST_ICON = 2048 };

typedef struct { uint32_t w, h; uint8_t *px; } bitmap;

struct cwin_shots {
  LONG refs;
  HANDLE stop;
  SOCKET bell;
  uint32_t w, h, every_ms;
  size_t tile_count;

  CRITICAL_SECTION lock;
  int32_t left, top;
  uint8_t *picture;  // the newest, BGRA, w * 4 bytes a row
  uint8_t *tiles;    // which changed since they were last taken
  uint32_t failures;
  uint32_t is_dead;
  int has_pointer;
  cwin_icon pointer;
  bitmap color, mask;
};

static void drop_shots(cwin_shots *s) {
  if (InterlockedDecrement(&s->refs)) return;
  if (s->stop) CloseHandle(s->stop);
  if (s->bell != INVALID_SOCKET) closesocket(s->bell);
  DeleteCriticalSection(&s->lock);
  free(s->picture);
  free(s->tiles);
  free(s->color.px);
  free(s->mask.px);
  free(s);
}

static BITMAPINFO top_down(uint32_t w, uint32_t h) {
  BITMAPINFO b;
  memset(&b, 0, sizeof b);
  b.bmiHeader = (BITMAPINFOHEADER){.biSize = sizeof b.bmiHeader, .biWidth = (LONG)w, .biHeight = -(LONG)h, .biPlanes = 1,
                                   .biBitCount = 32, .biCompression = BI_RGB};
  return b;
}

// A memory DC with a top-down 32-bit DIB selected into it.
typedef struct { HDC dc; HBITMAP bmp; HGDIOBJ was; void *bits; } surface;

static int surface_open(surface *s, uint32_t w, uint32_t h) {
  BITMAPINFO b = top_down(w, h);
  memset(s, 0, sizeof *s);
  s->dc = CreateCompatibleDC(NULL);
  if (s->dc) s->bmp = CreateDIBSection(s->dc, &b, DIB_RGB_COLORS, &s->bits, NULL, 0);
  if (s->bmp) {
    s->was = SelectObject(s->dc, s->bmp);
    return 1;
  }
  if (s->dc) DeleteDC(s->dc);
  return 0;
}

static void surface_close(surface *s) {
  SelectObject(s->dc, s->was);
  DeleteObject(s->bmp);
  DeleteDC(s->dc);
}

uint32_t cwin_css_now(HCURSOR showing) {
  // IDC_ARROW, IBEAM, WAIT, APPSTARTING, CROSS, HAND, HELP, NO, SIZEALL, SIZENS, SIZEWE, SIZENWSE, SIZENESW.
  static const WORD ids[] = {32512, 32513, 32514, 32650, 32515, 32649, 32651, 32648, 32646, 32645, 32644, 32642, 32643};
  // Shared system cursors, which are never destroyed.
  for (uint32_t i = 0; showing && i < sizeof ids / sizeof *ids; i++)
    if (LoadCursorW(NULL, MAKEINTRESOURCEW(ids[i])) == showing) return i + 1;
  return 0;
}

static bitmap bits_of(HBITMAP from) {
  bitmap out = {0, 0, NULL};
  BITMAP bm;
  if (!from || !GetObjectW(from, sizeof bm, &bm) || bm.bmWidth <= 0 || bm.bmHeight <= 0 || bm.bmWidth > MOST_ICON ||
      bm.bmHeight > MOST_ICON)
    return out;
  BITMAPINFO b = top_down((uint32_t)bm.bmWidth, (uint32_t)bm.bmHeight);
  out.px = calloc((size_t)bm.bmWidth * bm.bmHeight, 4);
  HDC dc = GetDC(NULL);
  if (out.px && dc && GetDIBits(dc, from, 0, (UINT)bm.bmHeight, out.px, &b, DIB_RGB_COLORS) > 0) {
    out.w = (uint32_t)bm.bmWidth;
    out.h = (uint32_t)bm.bmHeight;
  } else {
    free(out.px);
    out.px = NULL;
  }
  if (dc) ReleaseDC(NULL, dc);
  return out;
}

// Where the pointer is and, when it is another, what it looks like. Whether anything of it changed.
static int note_pointer(cwin_shots *s, HCURSOR *last) {
  CURSORINFO ci = {.cbSize = sizeof ci};
  if (!GetCursorInfo(&ci)) return 0;
  int shows = (ci.flags & CURSOR_SHOWING) != 0, is_new = shows && ci.hCursor && ci.hCursor != *last;
  ICONINFO ii;
  bitmap color = {0, 0, NULL}, mask = {0, 0, NULL};
  memset(&ii, 0, sizeof ii);
  if (is_new && GetIconInfo(ci.hCursor, &ii)) {
    color = bits_of(ii.hbmColor);
    mask = bits_of(ii.hbmMask);
    if (ii.hbmColor) DeleteObject(ii.hbmColor);
    if (ii.hbmMask) DeleteObject(ii.hbmMask);
    *last = ci.hCursor;
  } else {
    // A cursor that went away between the two calls is looked at again the next time.
    is_new = 0;
  }
  EnterCriticalSection(&s->lock);
  int moved = s->pointer.is_visible != (uint32_t)shows || s->pointer.x != ci.ptScreenPos.x || s->pointer.y != ci.ptScreenPos.y;
  s->pointer.is_visible = (uint32_t)shows;
  s->pointer.x = ci.ptScreenPos.x;
  s->pointer.y = ci.ptScreenPos.y;
  if (is_new) {
    free(s->color.px);
    free(s->mask.px);
    s->color = color;
    s->mask = mask;
    s->pointer.is_new = 1;
    s->pointer.css = cwin_css_now(ci.hCursor);
    s->pointer.hot_x = ii.xHotspot;
    s->pointer.hot_y = ii.yHotspot;
    s->pointer.color_w = color.w;
    s->pointer.color_h = color.h;
    s->pointer.mask_w = mask.w;
    s->pointer.mask_h = mask.h;
  }
  if (moved || is_new) s->has_pointer = 1;
  LeaveCriticalSection(&s->lock);
  return moved || is_new;
}

static DWORD WINAPI shoot(void *of) {
  cwin_shots *s = of;
  surface to;
  size_t len = (size_t)s->w * s->h * 4;
  int first = 1;
  uint32_t failures = 0;
  HCURSOR cursor = NULL;
  ULONGLONG rung = GetTickCount64();
  // As a duplication's thread does (dup.c).
  SetThreadExecutionState(ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED);
  int open = surface_open(&to, s->w, s->h);
  if (!open) {
    EnterCriticalSection(&s->lock);
    s->is_dead = 1;
    LeaveCriticalSection(&s->lock);
    cwin_ring(s->bell);
  }
  DWORD rest = 0;
  while (open && !cwin_rest(s->stop, rest)) {
    ULONGLONG from = GetTickCount64();
    EnterCriticalSection(&s->lock);
    int32_t left = s->left, top = s->top;
    LeaveCriticalSection(&s->lock);
    HDC screen = GetDC(NULL);
    BOOL ok = screen && BitBlt(to.dc, 0, 0, (int)s->w, (int)s->h, screen, left, top, SRCCOPY | CAPTUREBLT);
    if (screen) ReleaseDC(NULL, screen);
    if (!ok) {
      // Another desktop takes input, or the session is not on the screen.
      failures++;
      EnterCriticalSection(&s->lock);
      s->failures = failures;
      LeaveCriticalSection(&s->lock);
      cwin_ring(s->bell);
      first = 1;
      rest = 100;
      continue;
    }
    GdiFlush();
    EnterCriticalSection(&s->lock);
    int tell = s->failures != 0;
    failures = s->failures = 0;
    tell |= cwin_tiles(s->picture, len, to.bits, len, s->w, s->h, s->tiles, s->tile_count) > 0;
    // The first picture is told whole, whatever it is painted over.
    if (first) memset(s->tiles, 1, s->tile_count);
    tell |= first;
    first = 0;
    LeaveCriticalSection(&s->lock);
    tell |= note_pointer(s, &cursor);
    ULONGLONG now = GetTickCount64();
    // Once a second whatever happened: the monitor may have moved, and duplication may work again.
    if (tell || now - rung >= 1000) { cwin_ring(s->bell); rung = now; }
    // Never more than half the time reading, never faster than asked.
    DWORD spent = (DWORD)(now - from);
    rest = spent >= s->every_ms ? spent : s->every_ms - spent;
    if (rest < spent) rest = spent;
  }
  if (open) surface_close(&to);
  SetThreadExecutionState(ES_CONTINUOUS);
  drop_shots(s);
  return 0;
}

cwin_shots *cwin_shots_open(int32_t left, int32_t top, uint32_t w, uint32_t h, uint32_t every_ms, uint16_t port) {
  if (!w || !h || w > 32768 || h > 32768) return NULL;
  cwin_shots *s = calloc(1, sizeof *s);
  if (!s) return NULL;
  InitializeCriticalSection(&s->lock);
  s->refs = 2;
  s->left = left;
  s->top = top;
  s->w = w;
  s->h = h;
  s->every_ms = every_ms;
  s->tile_count = (((size_t)w + 63) / 64) * (((size_t)h + 31) / 32);
  s->bell = cwin_bell(port);
  s->stop = CreateEventW(NULL, TRUE, FALSE, NULL);
  s->picture = calloc((size_t)w * h, 4);
  s->tiles = calloc(s->tile_count, 1);
  s->pointer.x = s->pointer.y = INT32_MIN;
  HANDLE t = s->stop && s->picture && s->tiles && s->bell != INVALID_SOCKET ? CreateThread(NULL, 0, shoot, s, 0, NULL) : NULL;
  if (t) {
    CloseHandle(t);
    return s;
  }
  s->refs = 1;
  drop_shots(s);
  return NULL;
}

void cwin_shots_take(cwin_shots *s, uint8_t *tiles, size_t len, cwin_shot *out) {
  EnterCriticalSection(&s->lock);
  *out = (cwin_shot){s->failures, s->is_dead, 0};
  if (len >= s->tile_count) {
    memcpy(tiles, s->tiles, s->tile_count);
    for (size_t i = 0; i < s->tile_count; i++) out->changed += s->tiles[i];
    memset(s->tiles, 0, s->tile_count);
  }
  LeaveCriticalSection(&s->lock);
}

int32_t cwin_shots_rows(cwin_shots *s, uint32_t y0, uint32_t y1, uint8_t *out, size_t len) {
  size_t row = (size_t)s->w * 4;
  if (y1 > s->h || y0 > y1 || len < row * (y1 - y0)) return -1;
  EnterCriticalSection(&s->lock);
  memcpy(out, s->picture + row * y0, row * (y1 - y0));
  LeaveCriticalSection(&s->lock);
  return 0;
}

uint32_t cwin_shots_pointer(cwin_shots *s, cwin_icon *out) {
  EnterCriticalSection(&s->lock);
  uint32_t has = (uint32_t)s->has_pointer;
  *out = s->pointer;
  s->has_pointer = 0;
  s->pointer.is_new = 0;
  LeaveCriticalSection(&s->lock);
  return has;
}

uint32_t cwin_shots_bitmap(cwin_shots *s, uint32_t is_mask, uint8_t *out, size_t len) {
  EnterCriticalSection(&s->lock);
  const bitmap *b = is_mask ? &s->mask : &s->color;
  size_t need = (size_t)b->w * b->h * 4;
  uint32_t has = b->px && need <= len;
  if (has) memcpy(out, b->px, need);
  LeaveCriticalSection(&s->lock);
  return has;
}

void cwin_shots_move(cwin_shots *s, int32_t left, int32_t top) {
  EnterCriticalSection(&s->lock);
  s->left = left;
  s->top = top;
  LeaveCriticalSection(&s->lock);
}

void cwin_shots_close(cwin_shots *s) {
  if (!s) return;
  SetEvent(s->stop);
  drop_shots(s);
}

void cwin_draw_words(uint8_t *picture, size_t len, uint32_t w, uint32_t h, const uint16_t *text, size_t text_len,
                     const cwin_layout *layout) {
  surface to;
  if (!w || !h || w > 32768 || h > 32768 || len < (size_t)w * h * 4 || text_len > 4096 || !surface_open(&to, w, h)) return;
  memcpy(to.bits, picture, (size_t)w * h * 4);
  HFONT font = CreateFontW(layout->size, 0, 0, 0, FW_NORMAL, 0, 0, 0, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
                           CLEARTYPE_QUALITY, FF_DONTCARE, L"Segoe UI");
  HGDIOBJ was = font ? SelectObject(to.dc, font) : NULL;
  SetBkMode(to.dc, TRANSPARENT);
  SetTextColor(to.dc, RGB(0xd8, 0xd8, 0xd8));
  RECT r = {layout->box.left, layout->box.top, layout->box.right, layout->box.bottom};
  DrawTextW(to.dc, (const WCHAR *)text, (int)text_len, &r,
            DT_CENTER | DT_NOPREFIX | (layout->is_line ? DT_VCENTER | DT_SINGLELINE : DT_WORDBREAK));
  GdiFlush();
  memcpy(picture, to.bits, (size_t)w * h * 4);
  if (was) SelectObject(to.dc, was);
  if (font) DeleteObject(font);
  surface_close(&to);
}
#endif
