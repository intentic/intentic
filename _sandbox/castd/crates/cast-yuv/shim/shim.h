// The whole C surface Blood sees of libyuv: two conversions, with every length checked before libyuv reads or writes.
#ifndef INTENTIC_CAST_YUV_H
#define INTENTIC_CAST_YUV_H
#include <stddef.h>
#include <stdint.h>

// Converts `rows` rows of BGRX, `width` pixels each and `src_stride` bytes apart, to 4:2:0 as cast.frame.I420 lays it out:
// rows of `width` bytes of brightness and half as many of colour (rounded up), U beside even rows and V beside odd ones.
// 0 for well, -1 when a buffer is too short for that, and then nothing is written.
int32_t cast_yuv_rows(const uint8_t *src, size_t src_len, uint64_t src_stride, uint8_t *dst, size_t dst_len, uint64_t width,
                      uint64_t rows);
// The same to 4:4:4 in full range as cast.frame.I444 lays it out: rows of `width` bytes each of Y, U and V.
int32_t cast_yuv_full_rows(const uint8_t *src, size_t src_len, uint64_t src_stride, uint8_t *dst, size_t dst_len,
                           uint64_t width, uint64_t rows);
#endif
