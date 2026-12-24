#include "shim.h"

#include <limits.h>
#include <libyuv/convert.h>

int32_t cast_yuv_rows(const uint8_t *src, size_t src_len, uint64_t src_stride, uint8_t *dst, size_t dst_len, uint64_t width,
                      uint64_t rows) {
  if (width == 0 || rows == 0) return 0;
  if (width > INT_MAX / 4 || rows > INT_MAX - 1 || src_stride > INT_MAX || src_stride < width * 4) return -1;
  uint64_t stride = width + (width + 1) / 2, lines = (rows + 1) & ~(uint64_t)1;
  if (src_len < src_stride * (rows - 1) + width * 4 || dst_len < stride * lines) return -1;
  // "ARGB" is libyuv's name for the bytes B, G, R, A in memory.
  return ARGBToI420(src, (int)src_stride, dst, (int)stride, dst + width, (int)stride * 2, dst + stride + width, (int)stride * 2,
                    (int)width, (int)rows);
}
