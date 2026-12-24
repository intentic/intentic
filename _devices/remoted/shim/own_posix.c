#ifndef _WIN32

#include <errno.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>
#include <sys/stat.h>

int32_t itr_own_file(const uint8_t *path, size_t path_len);

// Makes what is at `path` its owner's to read and write and nobody else's. 0, or -errno.
int32_t itr_own_file(const uint8_t *path, size_t path_len) {
  char name[4096];
  if (path_len == 0 || path_len >= sizeof name || memchr(path, 0, path_len) != NULL) return -EINVAL;
  memcpy(name, path, path_len);
  name[path_len] = 0;
  return chmod(name, 0600) == 0 ? 0 : -errno;
}

#else

#include <stddef.h>
#include <stdint.h>

int32_t itr_own_file(const uint8_t *path, size_t path_len);

// A pipe is made with its access list.
int32_t itr_own_file(const uint8_t *path, size_t path_len) {
  (void)path;
  (void)path_len;
  return 0;
}

#endif
