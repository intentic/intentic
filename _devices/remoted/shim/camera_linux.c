#ifdef __linux__

#define _GNU_SOURCE
#include "camera_linux.h"

#include <errno.h>
#include <fcntl.h>
#include <linux/videodev2.h>
#include <poll.h>
#include <stddef.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <unistd.h>

// Where `remoted.camera.v4l` finds each field.
#define SIZE(type, bytes) _Static_assert(sizeof(struct type) == bytes, #type)
#define FIELD(type, field, at) _Static_assert(offsetof(struct type, field) == at, #type "." #field)
SIZE(v4l2_capability, 104);
FIELD(v4l2_capability, card, 16);
FIELD(v4l2_capability, bus_info, 48);
FIELD(v4l2_capability, capabilities, 84);
FIELD(v4l2_capability, device_caps, 88);
SIZE(v4l2_fmtdesc, 64);
FIELD(v4l2_fmtdesc, pixelformat, 44);
SIZE(v4l2_format, 208);
FIELD(v4l2_format, fmt.pix.width, 8);
FIELD(v4l2_format, fmt.pix.height, 12);
FIELD(v4l2_format, fmt.pix.pixelformat, 16);
FIELD(v4l2_format, fmt.pix.field, 20);
FIELD(v4l2_format, fmt.pix.bytesperline, 24);
SIZE(v4l2_streamparm, 204);
FIELD(v4l2_streamparm, parm.capture.timeperframe, 12);
SIZE(v4l2_frmsizeenum, 44);
FIELD(v4l2_frmsizeenum, type, 8);
FIELD(v4l2_frmsizeenum, discrete.width, 12);
FIELD(v4l2_frmsizeenum, discrete.height, 16);
FIELD(v4l2_frmsizeenum, stepwise.max_width, 16);
FIELD(v4l2_frmsizeenum, stepwise.max_height, 28);
SIZE(v4l2_frmivalenum, 52);
FIELD(v4l2_frmivalenum, type, 16);
FIELD(v4l2_frmivalenum, discrete, 20);
SIZE(v4l2_requestbuffers, 20);
SIZE(v4l2_buffer, 88);
FIELD(v4l2_buffer, bytesused, 8);
FIELD(v4l2_buffer, flags, 12);
FIELD(v4l2_buffer, timestamp, 24);
FIELD(v4l2_buffer, memory, 60);
FIELD(v4l2_buffer, m, 64);
FIELD(v4l2_buffer, length, 72);
SIZE(v4l2_queryctrl, 68);
FIELD(v4l2_queryctrl, name, 8);
FIELD(v4l2_queryctrl, minimum, 40);
FIELD(v4l2_queryctrl, flags, 56);
SIZE(v4l2_querymenu, 44);
FIELD(v4l2_querymenu, name, 8);
SIZE(v4l2_control, 8);

int32_t itr_video_open(const uint8_t *path, size_t path_len) {
  char name[4096];
  if (path_len >= sizeof name || (path_len > 0 && memchr(path, 0, path_len) != NULL)) return -ENOENT;
  if (path_len > 0) memcpy(name, path, path_len);
  name[path_len] = 0;
  int fd = open(name, O_RDWR | O_NONBLOCK | O_CLOEXEC);
  return fd < 0 ? -errno : fd;
}

int32_t itr_video_call(int32_t fd, uint32_t request, uint8_t *arg, size_t arg_len) {
  if (arg_len != _IOC_SIZE(request)) return EINVAL;
  while (ioctl(fd, request, arg) < 0)
    if (errno != EINTR) return errno;
  return 0;
}

int32_t itr_video_map(int32_t fd, uint64_t offset, uint64_t length, uint64_t *at) {
  *at = 0;
  void *mapped = mmap(NULL, length, PROT_READ | PROT_WRITE, MAP_SHARED, fd, (off_t)offset);
  if (mapped == MAP_FAILED) return errno;
  *at = (uint64_t)(uintptr_t)mapped;
  return 0;
}

void itr_video_copy(uint64_t at, uint8_t *out, size_t out_len) {
  if (out_len > 0) memcpy(out, (const void *)(uintptr_t)at, out_len);
}

void itr_video_unmap(uint64_t at, uint64_t length) { munmap((void *)(uintptr_t)at, length); }

int32_t itr_video_ready(int32_t fd) {
  struct pollfd one = {.fd = fd, .events = POLLIN};
  if (poll(&one, 1, 0) <= 0) return 0;
  return (one.revents & (POLLERR | POLLHUP | POLLNVAL)) != 0 ? -1 : 1;
}

void itr_video_close(int32_t fd) { close(fd); }

uint64_t itr_video_words(int32_t error, uint8_t *out, size_t out_len) {
  char room[256];
  const char *words = strerror_r(error, room, sizeof room);
  size_t len = strnlen(words, out_len);
  if (len > 0) memcpy(out, words, len);
  return len;
}

#endif
