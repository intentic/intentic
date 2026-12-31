// What netd asks of the kernel that Blood's own services do not offer. Every call that can fail answers `-errno`.
#ifndef INTENTIC_NETD_SHIM_H
#define INTENTIC_NETD_SHIM_H

#include <stddef.h>
#include <stdint.h>

// How the system words `code`, in English, without the number: how many bytes of `out` it took.
int32_t itn_error_text(int32_t code, uint8_t *out, size_t out_len);

// Children.

// A descriptor that becomes readable whenever a child of this process ends. A process has one, however often it asks, and
// never closes it.
int32_t itn_child_alarm(void);
// Takes back what the descriptor above has counted.
int32_t itn_child_alarm_clear(int32_t fd);
// Starts a program on this process's own standard streams, first of a process group of its own, which the kernel sends
// SIGTERM when the thread that started it ends. `spec` holds strings that each end in a NUL: how many arguments, the
// arguments, then `NAME=VALUE` for each variable that is added to this process's own. The pid, or why it could not start.
int32_t itn_spawn(const uint8_t *spec, size_t spec_len);
// Whether the child `pid` has ended, or with 0 whether any has, without taking it off the kernel's books: 1 when one has,
// with its pid, then 1 and its exit code or 2 and the signal that ended it, as three native 32 bit numbers in `out`.
int32_t itn_peek(int32_t pid, uint8_t *out, size_t out_len);
// Takes an ended child off the books, after which its number may be another process's.
int32_t itn_reap(int32_t pid);
int32_t itn_kill(int32_t pid, int32_t signal);
int32_t itn_kill_group(int32_t group, int32_t signal);
// A descriptor that stays with this one process, whatever happens to its number.
int32_t itn_pin(int32_t pid);
int32_t itn_kill_pinned(int32_t pin, int32_t signal);
int32_t itn_set_nice(int32_t thread, int32_t nice);

// Reading what may take long.

// Reads files on a thread of its own, since a process that waits for memory can hold a reader of its /proc for as long.
// `paths` each end in a NUL. The answer is a pipe: for each path in turn a native 32 bit number, the length or
// `-errno`, and the bytes, of which there are at most `limit`. Closing it lets the thread go.
int32_t itn_read_apart(const uint8_t *paths, size_t paths_len, int32_t limit);

// inotify.

int32_t itn_inotify(void);
int32_t itn_inotify_add(int32_t fd, const uint8_t *path, size_t path_len, uint32_t mask);
int32_t itn_inotify_remove(int32_t fd, int32_t wd);
// How many bytes wait to be read.
int32_t itn_pending(int32_t fd);

// What is in the directory at `path`: every directory there as `d` and its name, and of the rest only what is called `.git` or
// `.gitignore`, as `f` and that. Each ends in a NUL, and links are not followed. How many bytes that takes, which may be more
// than `out` holds: what did not fit is missing then.
int64_t itn_folders(const uint8_t *path, size_t path_len, uint8_t *out, size_t out_len);

// Kernel files that say they changed by an exceptional condition (POLLPRI), gathered behind one descriptor that is
// readable while one of them has.

int32_t itn_notices(void);
int32_t itn_notices_add(int32_t notices, int32_t fd);
// The descriptor of one file with something to say and whether it broke: 1 with both in `out` as native 32 bit
// numbers, 0 when none has.
int32_t itn_notices_next(int32_t notices, uint8_t *out, size_t out_len);

int32_t itn_chmod(const uint8_t *path, size_t path_len, uint32_t mode);

// Opens the FIFO at `path` both ways and without blocking: the descriptor.
int32_t itn_fifo(const uint8_t *path, size_t path_len);

// Whether the terminal at `path` shows what is typed into it: 1 when it does not, 0 when it does or is no terminal.
int32_t itn_echo_off(const uint8_t *path, size_t path_len);

// Keeps the pages of a mapping in memory once they are used: 1. Where that is refused it is read a page at a time: 2.
int32_t itn_hold(uint64_t start, uint64_t length);

// Connects to the Unix socket at `path` and sends it `head` with the descriptor `client`: the connection, which does not
// block. -EIO when only a part of it went, and then the other end may hold `client` already.
int32_t itn_hand(const uint8_t *path, size_t path_len, const uint8_t *head, size_t head_len, int32_t client);

#endif
