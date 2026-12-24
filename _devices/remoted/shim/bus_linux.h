// A connection to a D-Bus: a Unix socket whose messages may carry file descriptors.
#ifndef INTENTIC_REMOTED_BUS_H
#define INTENTIC_REMOTED_BUS_H

#include <stddef.h>
#include <stdint.h>

// Connects to the socket at `path`, or to the abstract one of that name. The descriptor, which never blocks, or -errno.
int32_t itr_bus_dial(const uint8_t *path, size_t path_len, int32_t is_abstract);

// Reads what is there into `into`, and the descriptors that came with it into `fds`, -1 where there is none; those there is
// no room for are closed. How many bytes: 0 at the end, -errno when there is nothing (-EAGAIN) or it broke.
int64_t itr_bus_read(int32_t fd, uint8_t *into, size_t cap, int32_t *fds, size_t fds_cap);

// Writes all of `bytes`, waiting up to `ms` whenever the bus takes no more. 0 or -errno.
int32_t itr_bus_write(int32_t fd, const uint8_t *bytes, size_t len, uint32_t ms);

void itr_bus_close(int32_t fd);

#endif
