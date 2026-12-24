#pragma once

#include <stddef.h>
#include <stdint.h>

// The calls V4L2 takes. None of them waits. Errors are errno's.

// The descriptor, or the error below zero.
int32_t itr_video_open(const uint8_t *path, size_t path_len);
// One ioctl with the struct it reads and writes, which is as long as `request` says. 0, or the error.
int32_t itr_video_call(int32_t fd, uint32_t request, uint8_t *arg, size_t arg_len);
// Maps a buffer of the driver's. 0, or the error.
int32_t itr_video_map(int32_t fd, uint64_t offset, uint64_t length, uint64_t *at);
// The first bytes of a mapped buffer.
void itr_video_copy(uint64_t at, uint8_t *out, size_t out_len);
void itr_video_unmap(uint64_t at, uint64_t length);
// 1 when a frame is there, 0 when none is, -1 when the camera broke or is gone.
int32_t itr_video_ready(int32_t fd);
void itr_video_close(int32_t fd);
// What the error means, and how many bytes that is.
uint64_t itr_video_words(int32_t error, uint8_t *out, size_t out_len);
