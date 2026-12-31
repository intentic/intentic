// What the holder asks of the kernel. Every call that can fail answers `-errno`. No call blocks but itn_hold_poll and
// itn_hold_start, which waits only until the program runs or cannot.
#ifndef INTENTIC_RUN_HOLDER_SHIM_H
#define INTENTIC_RUN_HOLDER_SHIM_H

#include <stddef.h>
#include <stdint.h>

// Once, before anything else: files and sockets made from here on are the owner's alone, a closed pipe or a hung up terminal is
// no reason to end, and a child that ends or a SIGTERM is heard on the descriptor this answers.
int32_t itn_hold_prepare(void);
// Takes what that descriptor holds: 1 when a child ended, 2 when this process was asked to end, 3 for both, 0 for neither.
int32_t itn_hold_heard(int32_t fd);

// A listening Unix socket at `path`, replacing one an ended holder left.
int32_t itn_hold_listen(const uint8_t *path, size_t path_len);
int32_t itn_hold_accept(int32_t listener);

// Starts a program with a pipe on each of its standard streams, first of a process group of its own, which the kernel kills when
// this process ends. `spec` is its arguments, each ending in a NUL. In `out`, as four native 32 bit numbers: its pid, then this
// process's ends of its input, its output and its errors.
int32_t itn_hold_start(const uint8_t *spec, size_t spec_len, uint8_t *out, size_t out_len);
// Whether the child `pid` ended: 1 with its exit code and the signal that ended it (either may be 0) in `out` as native 32 bit
// numbers, and its number is free from then on.
int32_t itn_hold_reap(int32_t pid, uint8_t *out, size_t out_len);
int32_t itn_hold_signal(int32_t pid, int32_t signal);
int32_t itn_hold_signal_group(int32_t group, int32_t signal);

// The file at `path`, made anew and empty.
int32_t itn_hold_file(const uint8_t *path, size_t path_len);
int64_t itn_hold_pread(int32_t fd, uint8_t *into, size_t into_len, int64_t at);
int64_t itn_hold_pwrite(int32_t fd, const uint8_t *from, size_t from_len, int64_t at);
int32_t itn_hold_truncate(int32_t fd, int64_t length);

int64_t itn_hold_read(int32_t fd, uint8_t *into, size_t into_len);
int64_t itn_hold_write(int32_t fd, const uint8_t *from, size_t from_len);
int32_t itn_hold_close(int32_t fd);

// `set` holds a descriptor (below 0: skipped) and what is waited for per entry, 1 to read and 2 to write, as native 32 bit
// numbers. The second is replaced by what can be done. How many can do something, after `timeout_ms` at the latest (below 0:
// however long it takes).
int32_t itn_hold_poll(uint8_t *set, size_t set_len, int32_t timeout_ms);

#endif
