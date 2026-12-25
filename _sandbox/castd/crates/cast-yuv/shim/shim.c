#include "shim.h"

#include <limits.h>
#include <libyuv/convert.h>
#include <libyuv/convert_from_argb.h>

// Whether `rows` rows of BGRX are in a buffer of `len` bytes, by sizes libyuv can count.
static int holds(size_t len, uint64_t stride, uint64_t width, uint64_t rows) {
  if (width > INT_MAX / 4 || rows > INT_MAX - 1 || stride > INT_MAX || stride < width * 4) return 0;
  return len >= stride * (rows - 1) + width * 4;
}

int32_t cast_yuv_rows(const uint8_t *src, size_t src_len, uint64_t src_stride, uint8_t *dst, size_t dst_len, uint64_t width,
                      uint64_t rows) {
  if (width == 0 || rows == 0) return 0;
  uint64_t stride = width + (width + 1) / 2, lines = (rows + 1) & ~(uint64_t)1;
  if (!holds(src_len, src_stride, width, rows) || dst_len < stride * lines) return -1;
  // "ARGB" is libyuv's name for the bytes B, G, R, A in memory.
  return ARGBToI420(src, (int)src_stride, dst, (int)stride, dst + width, (int)stride * 2, dst + stride + width, (int)stride * 2,
                    (int)width, (int)rows);
}

int32_t cast_yuv_full_rows(const uint8_t *src, size_t src_len, uint64_t src_stride, uint8_t *dst, size_t dst_len,
                           uint64_t width, uint64_t rows) {
  if (width == 0 || rows == 0) return 0;
  if (!holds(src_len, src_stride, width, rows) || dst_len / 3 / width < rows) return -1;
  int stride = (int)width * 3;
  return ARGBToJ444(src, (int)src_stride, dst, stride, dst + width, stride, dst + 2 * width, stride, (int)width, (int)rows);
}
