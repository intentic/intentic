// What needs no Windows, so that it is tested where there is none.
#include "cwin.h"
#include <string.h>

enum { TILE_W = 64, TILE_H = 32 };

static int32_t held(int32_t v, uint32_t most) {
  int32_t to = most > INT32_MAX ? INT32_MAX : (int32_t)most;
  return v < 0 ? 0 : v > to ? to : v;
}

int32_t cwin_clip(const cwin_rect *r, uint32_t w, uint32_t h, cwin_rect *out) {
  *out = (cwin_rect){held(r->left, w), held(r->top, h), held(r->right, w), held(r->bottom, h)};
  return out->right > out->left && out->bottom > out->top;
}

int64_t cwin_tiles(uint8_t *last, size_t last_len, const uint8_t *now, size_t now_len, uint32_t w, uint32_t h, uint8_t *tiles,
                   size_t tiles_len) {
  size_t across = ((size_t)w + TILE_W - 1) / TILE_W, down = ((size_t)h + TILE_H - 1) / TILE_H;
  size_t row = (size_t)w * 4;
  if (!w || !h || last_len < row * h || now_len < row * h || tiles_len < across * down) return -1;
  int64_t count = 0;
  for (size_t ty = 0; ty < down; ty++) {
    size_t y0 = ty * TILE_H, y1 = y0 + TILE_H < h ? y0 + TILE_H : h;
    // A row of tiles that is the same all along, which most are, is one compare a line.
    size_t y = y0;
    while (y < y1 && !memcmp(last + y * row, now + y * row, row)) y++;
    if (y == y1) continue;
    for (size_t tx = 0; tx < across; tx++) {
      size_t from = tx * TILE_W * 4, len = from + TILE_W * 4 < row ? TILE_W * 4 : row - from;
      size_t at = y;
      while (at < y1 && !memcmp(last + at * row + from, now + at * row + from, len)) at++;
      if (at == y1) continue;
      for (; at < y1; at++) memcpy(last + at * row + from, now + at * row + from, len);
      if (!tiles[ty * across + tx]) count++;
      tiles[ty * across + tx] = 1;
    }
  }
  return count;
}
