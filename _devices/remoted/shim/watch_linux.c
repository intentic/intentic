#ifdef __linux__
#include "watch.h"

#include <errno.h>
#include <string.h>
#include <sys/inotify.h>
#include <unistd.h>

// Another program appends to a log beside the file all day: a write is nothing, only its end is, and a name that comes,
// goes or is replaced. The folder itself may go too.
static const uint32_t MASK = IN_CLOSE_WRITE | IN_MOVED_TO | IN_MOVED_FROM | IN_DELETE | IN_DELETE_SELF | IN_MOVE_SELF |
                             IN_ONLYDIR;

int64_t itr_watch_open(const uint8_t *dir, size_t dir_len, const uint8_t *name, size_t name_len, uint16_t door) {
  (void)name, (void)name_len, (void)door;
  char path[4096];
  if (dir_len >= sizeof path) return -ENAMETOOLONG;
  if (memchr(dir, 0, dir_len) != NULL) return -EINVAL;
  memcpy(path, dir, dir_len);
  path[dir_len] = 0;
  int fd = inotify_init1(IN_NONBLOCK | IN_CLOEXEC);
  if (fd < 0) return -errno;
  if (inotify_add_watch(fd, path, MASK) < 0) {
    int why = errno;
    close(fd);
    return -why;
  }
  return fd;
}

int32_t itr_watch_take(int64_t watch, uint8_t *code, size_t code_len) {
  (void)watch, (void)code, (void)code_len;
  return 0;
}

void itr_watch_close(int64_t watch) { (void)watch; }
#elif !defined(_WIN32)
#include "watch.h"

#include <errno.h>

// No other system remoted is built for has a watch here: the file is then read again by the clock.
int64_t itr_watch_open(const uint8_t *dir, size_t dir_len, const uint8_t *name, size_t name_len, uint16_t door) {
  (void)dir, (void)dir_len, (void)name, (void)name_len, (void)door;
  return -ENOTSUP;
}

int32_t itr_watch_take(int64_t watch, uint8_t *code, size_t code_len) {
  (void)watch, (void)code, (void)code_len;
  return 0;
}

void itr_watch_close(int64_t watch) { (void)watch; }
#endif
