// A screen cast from PipeWire. libpipewire-0.3 is opened at run time and what is used of it is written out here (its headers
// are MIT), so remoted builds without its headers and runs where it is not installed.
//
// The stream runs on PipeWire's own thread. What arrives there is only put aside: the newest buffer that has a picture, the
// damage and the cursor of every buffer since the last look, and the format, for which that thread waits until it is
// answered. The task that captures reads it all, from calls that take a lock of this file's own and never PipeWire's.
#ifndef INTENTIC_REMOTED_CAST_H
#define INTENTIC_REMOTED_CAST_H

#include <stddef.h>
#include <stdint.h>

// Opens the library, once. 1 and its version in `said`, or 0 and why not; `said` ends in a NUL.
int32_t itr_cast_load(uint8_t *said, size_t cap);

typedef struct itr_cast itr_cast;

// Connects to the PipeWire remote `fd`, which it owns from now on, and starts to receive the node `node` in one of the
// formats `formats` (a POD) lists. NULL and why not in `said`.
itr_cast *itr_cast_open(int32_t fd, uint32_t node, const uint8_t *formats, size_t formats_len, uint8_t *said, size_t cap);

// Ends the stream and frees everything.
void itr_cast_free(itr_cast *c);

// A descriptor that is readable once there is something to look at, until itr_cast_heard.
int32_t itr_cast_bell(const itr_cast *c);
void itr_cast_heard(itr_cast *c);

// Whether the stream is up (1), not yet (0), or over (-1), and then why, in `said`.
int32_t itr_cast_state(itr_cast *c, uint8_t *said, size_t cap);

// The format that waits for an answer, a POD: how long it is, 0 when none does, -1 when it does not fit.
int64_t itr_cast_format(itr_cast *c, uint8_t *pod, size_t cap);

// Answers it with the `count` PODs in `pods`, one after the other, each a multiple of 8 bytes long, as `sizes` says; with
// none, the stream goes no further.
void itr_cast_answer(itr_cast *c, const uint8_t *pods, size_t pods_len, const uint32_t *sizes, size_t count);

// The damage since the last call as x, y, width and height of each region. How many; -1 when all of the picture is to be
// looked at; 0 when no picture came.
int64_t itr_cast_damage(itr_cast *c, int32_t *regions, size_t cap);

// When the first of it came, on the monotonic clock; 0 when none did.
uint64_t itr_cast_since(itr_cast *c);

// The cursor's metadata, when some came since the last call: the last that had a shape first, then the newest place. Its
// length, or 0. One that is longer than `cap` is not copied, and is there again for the next call.
size_t itr_cast_cursor(itr_cast *c, uint8_t *to, size_t cap);

// Copies the columns [x0, x1) of the rows [y0, y1) that are not in `picture` yet from the newest buffer. `picture` is BGRX,
// `width` pixels a row; the buffer's pixels have `order`: where its blue, green and red are, a byte each from the lowest.
// Runs of rows that were not the same are written to `runs`, first and end of each; the last one covers those there is no
// room for. How many; -1 when there is no buffer, or none of a `width` x `height` picture.
int64_t itr_cast_rows(itr_cast *c, uint32_t width, uint32_t height, const uint32_t *area, size_t area_len, uint32_t order,
                      uint8_t *picture, size_t picture_len, uint32_t *runs, size_t runs_cap);

// The same for one row of pixels, `to` as long as `from`. Whether it changed.
int32_t itr_cast_row(const uint8_t *from, size_t from_len, uint32_t order, uint8_t *to, size_t to_len);

#endif
