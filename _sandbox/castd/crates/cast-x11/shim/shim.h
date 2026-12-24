// What cast-x11 asks of Linux that Blood has no call for: a socket named by its path from inside a layer several tasks
// share, SysV shared memory, and a file of our own in a folder others can write to. Every function answers a negated
// errno when it fails.
#ifndef INTENTIC_CAST_X11_H
#define INTENTIC_CAST_X11_H
#include <stddef.h>
#include <stdint.h>

// A connection to the Unix socket at `path`, or to that name in the abstract namespace: its descriptor, which does not
// block.
int32_t cast_x11_connect(const uint8_t *path, size_t path_len, int32_t abstract);

// A file of `len` bytes with no name and no pages, to map and put a segment over.
int32_t cast_x11_blank(uint64_t len);

// A new segment of `len` bytes only this user may attach: its id.
int32_t cast_x11_segment_new(uint64_t len);

// The size of the segment `id`.
int64_t cast_x11_segment_size(int32_t id);

// Attaches the segment `id` read-only in place of the mapping `map`, which has to be as many pages: 0. Unmapping it
// detaches the segment.
int32_t cast_x11_segment_over(const uint8_t *map, size_t map_len, int32_t id);

// Has the kernel free the segment with the last process attached to it: 0.
int32_t cast_x11_segment_remove(int32_t id);

// Reads the file at `path` when it is a regular one of this user's, not a link, and fits: how many bytes it holds.
int64_t cast_x11_own_file(const uint8_t *path, size_t path_len, uint8_t *out, size_t out_len);
#endif
