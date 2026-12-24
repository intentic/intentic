// What Blood cannot do for a terminal: start a program on a pseudo-terminal of its own, and wait for that program and its
// output at once. Everything here is non-blocking and belongs to one thread, the one whose loop watches `itt_event`.
#ifndef INTENTIC_TERMINALS_PTY_H
#define INTENTIC_TERMINALS_PTY_H

#include <stddef.h>
#include <stdint.h>

// Starts a program and answers what the other calls take, or 0 with the system's error number in the four bytes of `why`
// and in the fifth what failed: 1 the pseudo-terminal, 2 the program. `spec` holds strings, a NUL after each: the folder
// to start in (empty: this process's), the program's file, how many arguments there are, the arguments beginning with the
// program's name for itself, and the whole environment. Windows takes one string for all the arguments, its command line,
// and all of it is UTF-8. `door` is for Windows alone, whose loops wait for sockets and nothing else: a UDP port of the
// caller's on 127.0.0.1, which is sent a datagram when there is something to do.
uint64_t itt_start(const uint8_t *spec, size_t spec_len, int32_t cols, int32_t rows, uint16_t door, uint8_t *why,
                   size_t why_len);

// A descriptor that can be read while there is something to do: output, room for input that had none, the program's exit.
// Watch it and never read it. Windows has none.
int32_t itt_event(uint64_t t);

// On Windows, once `door` is read empty and what there was to do is done: from here on it is told again.
void itt_rest(uint64_t t);

// Output: how many bytes, 0 when there are none now, -1 when there will be no more.
int32_t itt_read(uint64_t t, uint8_t *out, size_t out_len);

// Input: how many bytes were taken, 0 when there is no room now, -1 when nobody reads it any more.
int32_t itt_write(uint64_t t, const uint8_t *in, size_t in_len);

// 1 once the program has exited, its code in the four bytes of `code`. Its process number stays its own until `itt_free`.
int32_t itt_exited(uint64_t t, uint8_t *code, size_t code_len);

// 0, or the system's error number.
int32_t itt_resize(uint64_t t, int32_t cols, int32_t rows);

uint32_t itt_pid(uint64_t t);

// The process group the terminal belongs to now, 0 where that is not known.
int32_t itt_front(uint64_t t);

// Asks the program to go: SIGHUP, or on Windows its end.
void itt_hang_up(uint64_t t);

// Takes the terminal away: from its programs too, which are hung up. The process stays as it is.
void itt_shut(uint64_t t);

// Lets go of everything. A program that still runs is killed.
void itt_free(uint64_t t);

// What the system says about one of its error numbers, without a NUL: how many bytes, 0 where it says nothing or that does
// not fit.
size_t itt_text(int32_t code, uint8_t *out, size_t out_len);

// Whether this process may run the file at `path`, which ends in a NUL. Not on Windows, where there is no such question.
int32_t itt_may_run(const uint8_t *path, size_t path_len);

// The person this process runs as, from the password database: the login shell and the home folder, a NUL after each. How
// many bytes both take, 0 where they are not told or do not fit. Not on Windows.
size_t itt_person(uint8_t *out, size_t out_len);

// Sends a signal. Linux only.
void itt_signal(int32_t pid, int32_t number);

// Windows' processes, one after another: number, parent's number, both lowest byte first, then the program's file and a
// NUL. How many bytes all of them take, which may be more than fit.
size_t itt_processes(uint8_t *out, size_t out_len);

// When a process started, 0 for one that is gone. Windows only.
uint64_t itt_since(uint32_t pid);

// The path of a process's program: how many bytes, 0 where that is not told. Windows only.
size_t itt_image(uint32_t pid, uint8_t *out, size_t out_len);

// Ends the process that has this number and started at this time. Windows only.
void itt_terminate(uint32_t pid, uint64_t since);

// The environment a program started now would get from the registry, whatever this one was started with: the computer's
// variables when `whose` is 0, the person's when it is 1. One after another, a name, a NUL, a value and a NUL. How many
// bytes all of them take, which may be more than fit. Windows only.
size_t itt_registry(int32_t whose, uint8_t *out, size_t out_len);

#endif
