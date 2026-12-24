#define _GNU_SOURCE
#include "bus_linux.h"

#include <errno.h>
#include <stddef.h>
#include <poll.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

enum { FDS_MOST = 16 };

int32_t itr_bus_dial(const uint8_t *path, size_t path_len, int32_t is_abstract) {
  struct sockaddr_un at = {.sun_family = AF_UNIX};
  size_t from = is_abstract != 0;
  if (path_len == 0 || memchr(path, 0, path_len) != NULL) return -EINVAL;
  if (from + path_len >= sizeof at.sun_path) return -ENAMETOOLONG;
  memcpy(at.sun_path + from, path, path_len);
  // An abstract name is as long as the address says; a path ends in a NUL.
  socklen_t len = (socklen_t)(offsetof(struct sockaddr_un, sun_path) + from + path_len + !from);
  int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
  if (fd < 0) return -errno;
  if (connect(fd, (struct sockaddr *)&at, len) == 0) return fd;
  int why = errno;
  close(fd);
  return -why;
}

int64_t itr_bus_read(int32_t fd, uint8_t *into, size_t cap, int32_t *fds, size_t fds_cap) {
  union {
    char bytes[CMSG_SPACE(FDS_MOST * sizeof(int))];
    struct cmsghdr aligned;
  } beside;
  struct iovec bytes = {.iov_base = into, .iov_len = cap};
  struct msghdr m = {.msg_iov = &bytes, .msg_iovlen = 1, .msg_control = beside.bytes, .msg_controllen = sizeof beside.bytes};
  for (size_t i = 0; i < fds_cap; i++) fds[i] = -1;
  ssize_t n;
  do n = recvmsg(fd, &m, MSG_CMSG_CLOEXEC);
  while (n < 0 && errno == EINTR);
  if (n < 0) return -errno;
  size_t held = 0;
  for (struct cmsghdr *c = CMSG_FIRSTHDR(&m); c != NULL; c = CMSG_NXTHDR(&m, c)) {
    if (c->cmsg_level != SOL_SOCKET || c->cmsg_type != SCM_RIGHTS) continue;
    size_t count = (c->cmsg_len - CMSG_LEN(0)) / sizeof(int);
    for (size_t i = 0; i < count; i++) {
      int one;
      memcpy(&one, CMSG_DATA(c) + i * sizeof one, sizeof one);
      if (held < fds_cap) fds[held++] = one;
      else close(one);
    }
  }
  return n;
}

int32_t itr_bus_write(int32_t fd, const uint8_t *bytes, size_t len, uint32_t ms) {
  while (len > 0) {
    ssize_t n = send(fd, bytes, len, MSG_NOSIGNAL | MSG_DONTWAIT);
    if (n >= 0) {
      bytes += n;
      len -= (size_t)n;
    } else if (errno == EAGAIN) {
      struct pollfd room = {.fd = fd, .events = POLLOUT};
      int ready = poll(&room, 1, (int)ms);
      if (ready == 0) return -ETIMEDOUT;
      if (ready < 0 && errno != EINTR) return -errno;
    } else if (errno != EINTR) {
      return -errno;
    }
  }
  return 0;
}

void itr_bus_close(int32_t fd) {
  if (fd >= 0) close(fd);
}
