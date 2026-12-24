// What says that a file changed, where Blood has no call for it.
#ifndef INTENTIC_REMOTED_WATCH_H
#define INTENTIC_REMOTED_WATCH_H

#include <stddef.h>
#include <stdint.h>

// Watches the folder `dir` for changes to the file `name` in it. On Linux the answer is an inotify descriptor, the
// caller's to read and close. On Windows it is what the calls below take, and `door` is a UDP port of the caller's on
// 127.0.0.1, which is sent a datagram when there is something to take. Below 0 it is the system's error number, negated.
int64_t itr_watch_open(const uint8_t *dir, size_t dir_len, const uint8_t *name, size_t name_len, uint16_t door);

// Windows alone. 1 when the file changed since this was last asked, or may have. `code` gets the system's error number
// once the watch is over, and 0 until then.
int32_t itr_watch_take(int64_t watch, uint8_t *code, size_t code_len);
void itr_watch_close(int64_t watch);

#endif
