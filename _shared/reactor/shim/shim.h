// What the reactor needs of an operating system and Blood's own library does not offer. Every function takes lengths beside
// its buffers. A result below zero is an errno with its sign turned; anything else is an answer.
//
// A `handle` is what the system itself calls a connection: a descriptor, or on Windows a SOCKET.
//
// `way` is how the loop comes by something it can watch. Everywhere but on Windows that is a descriptor. Blood keeps a table
// of its own there and takes nobody's handle into it, so the answer is a port of 127.0.0.1 behind which a thread waits: it
// serves whoever connects and says `word` first, WORD_BYTES nobody else knows, and then carries bytes between that
// connection and what was asked for.
#ifndef INTENTIC_REACTOR_SHIM_H
#define INTENTIC_REACTOR_SHIM_H

#include <stddef.h>
#include <stdint.h>

#define WORD_BYTES 16

// Writing to a pipe nobody reads fails instead of ending the process.
int32_t itr_ignore_sigpipe(void);

// The next close of `handle` drops what was not sent and tells the peer that the connection was cut.
int32_t itr_abort_on_close(int64_t handle);

// TCP keepalive: probe a connection silent for `idle_s`, every `every_s`, and give it up after `count` without an answer.
int32_t itr_keepalive(int64_t handle, int32_t idle_s, int32_t every_s, int32_t count);

// How much the kernel takes ahead of what it has sent before `handle` stops being writable. 1 when set, 0 where there is
// no such thing.
int32_t itr_unsent_limit(int64_t handle, int32_t bytes);

// The other end's address: 4 or 6 in out[0], the port in out[1..3] and the address from out[4], both in network order.
// 1 when there is one, 0 when there is not (a Unix socket, a connection that is gone).
int32_t itr_peer(int64_t handle, uint8_t *out, size_t out_len);

// Whether the process at the other end of a Unix socket runs as the user this one runs as: 1 or 0.
int32_t itr_own_user(int64_t handle);

// One write to a pipe: how many bytes it took. Not on Windows, where every pipe is behind a connection.
int32_t itr_write(int64_t handle, const uint8_t *in, size_t in_len);

// Looks `host` up on a thread of its own. The way answered brings a line per address, 18 bytes each (4 or 6, a zero, 16
// bytes of address), then the end. A name nobody knows is an end without a line.
int32_t itr_lookup(const uint8_t *host, size_t host_len, const uint8_t *word, size_t word_len);

// Connects to a Unix socket, or on Windows to a named pipe, and never waits for a server that is behind: that is refused.
int32_t itr_local_connect(const uint8_t *path, size_t path_len, const uint8_t *word, size_t word_len);

// Windows: listens on the named pipe `path`, open to this process's user alone and to nobody on another machine. The way
// brings a port, two bytes in network order, for each client that came. The pipe goes when the way is closed.
int32_t itr_local_listen(const uint8_t *path, size_t path_len, const uint8_t *word, size_t word_len);

// Windows: a byte for each time somebody asks this process to end. 0 is Ctrl-C, unless `which` leaves bit 1 out; 1 is
// Ctrl-Break, a closed window, a logoff or a shutdown, unless it leaves bit 2 out.
int32_t itr_console(int32_t which, const uint8_t *word, size_t word_len);

// Starts a program. `spec` holds NUL-ended strings: the working directory (empty for this one), then the number of
// arguments in decimal, then the arguments with the program first, then the environment (none: this process's). `ways`
// takes four int32_t: stdin, stdout and stderr, each -1 when `pipes` leaves its bit (1, 2, 4) out, and one that ends when
// the child does. Answers the pid.
int32_t itr_spawn(const uint8_t *spec, size_t spec_len, int32_t pipes, const uint8_t *word, size_t word_len, uint8_t *ways,
                  size_t ways_len);

// How `pid` ended, once: 1 and the exit code in `status`, an int32_t, 2 and the signal there, 0 while it runs.
int32_t itr_reap(int32_t pid, uint8_t *status, size_t status_len);

// Sends `signal` to `pid`, or to the whole group it leads. On Windows every signal ends it.
int32_t itr_kill(int32_t pid, int32_t signal, int32_t group);

#endif
