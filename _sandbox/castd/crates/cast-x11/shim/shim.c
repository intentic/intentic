#include "shim.h"

#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <string.h>
#include <sys/ipc.h>
#include <sys/mman.h>
#include <sys/shm.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/un.h>
#include <unistd.h>

int32_t cast_x11_connect(const uint8_t *path, size_t path_len, int32_t abstract) {
  struct sockaddr_un to = {.sun_family = AF_UNIX};
  size_t at = abstract ? 1 : 0;
  if (path_len == 0 || path_len + 1 > sizeof to.sun_path || memchr(path, 0, path_len)) return -ENAMETOOLONG;
  memcpy(to.sun_path + at, path, path_len);
  // An abstract name ends where the address does; a path ends in a NUL.
  socklen_t len = (socklen_t)(offsetof(struct sockaddr_un, sun_path) + path_len + 1);
  int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
  if (fd < 0) return -errno;
  int done;
  do {
    done = connect(fd, (struct sockaddr *)&to, len);
  } while (done != 0 && errno == EINTR);
  // Connected first and made not to block after: a server with a full backlog is waited for.
  if (done != 0 || fcntl(fd, F_SETFL, O_NONBLOCK) != 0) {
    int32_t why = -errno;
    close(fd);
    return why;
  }
  return fd;
}

int32_t cast_x11_blank(uint64_t len) {
  if (len == 0 || len > INT64_MAX) return -EINVAL;
  // By number: glibc has no name for it before 2.27.
  int fd = (int)syscall(SYS_memfd_create, "castd", 1u /* MFD_CLOEXEC */);
  if (fd < 0) return -errno;
  if (ftruncate(fd, (off_t)len) != 0) {
    int32_t why = -errno;
    close(fd);
    return why;
  }
  return fd;
}

int32_t cast_x11_segment_new(uint64_t len) {
  int id = shmget(IPC_PRIVATE, len, IPC_CREAT | 0600);
  return id < 0 ? -errno : id;
}

int64_t cast_x11_segment_size(int32_t id) {
  struct shmid_ds is;
  if (shmctl(id, IPC_STAT, &is) != 0) return -errno;
  return (int64_t)is.shm_segsz;
}

static size_t pages(size_t len) {
  size_t page = (size_t)sysconf(_SC_PAGESIZE);
  return len / page + (len % page != 0);
}

int32_t cast_x11_segment_over(const uint8_t *map, size_t map_len, int32_t id) {
  // Attached somewhere first: until it is let go the id stays this segment's, so the size read is the size mapped.
  void *held = shmat(id, NULL, SHM_RDONLY);
  if (held == (void *)-1) return -errno;
  int32_t why = 0;
  int64_t size = cast_x11_segment_size(id);
  if (size < 0) {
    why = (int32_t)size;
  } else if (pages((size_t)size) != pages(map_len)) {
    why = -EINVAL;
  } else if (shmat(id, map, SHM_RDONLY | SHM_REMAP) == (void *)-1) {
    why = -errno;
  }
  shmdt(held);
  return why;
}

int32_t cast_x11_segment_remove(int32_t id) { return shmctl(id, IPC_RMID, NULL) != 0 ? -errno : 0; }

int64_t cast_x11_own_file(const uint8_t *path, size_t path_len, uint8_t *out, size_t out_len) {
  char name[PATH_MAX];
  if (path_len == 0 || path_len >= sizeof name || memchr(path, 0, path_len)) return -ENAMETOOLONG;
  memcpy(name, path, path_len);
  name[path_len] = 0;
  // Not blocking, for a pipe somebody left there.
  int fd = open(name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
  if (fd < 0) return -errno;
  struct stat is;
  int64_t n = 0;
  if (fstat(fd, &is) != 0) {
    n = -errno;
  } else if (!S_ISREG(is.st_mode) || is.st_uid != geteuid()) {
    n = -EPERM;
  } else if ((uint64_t)is.st_size > out_len) {
    n = -EFBIG;
  } else {
    while ((size_t)n < out_len) {
      ssize_t got = read(fd, out + n, out_len - (size_t)n);
      if (got < 0 && errno == EINTR) continue;
      if (got < 0) n = -errno;
      if (got <= 0) break;
      n += got;
    }
  }
  close(fd);
  return n;
}
