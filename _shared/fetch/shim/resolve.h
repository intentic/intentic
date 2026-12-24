/* Looking a name up without waiting for ever: getaddrinfo takes no time limit and cannot be called off, so it runs in a
 * thread of its own, and whoever stops waiting leaves that thread to finish and clean up alone. */
#ifndef ITF_RESOLVE_H
#define ITF_RESOLVE_H

#include <stddef.h>
#include <stdint.h>

/* The most addresses of a name that are kept, and how one is written: 4 or 6, 16 bytes of address, the scope in network
 * order. */
#define ITF_MOST_ADDRESSES 16
#define ITF_ADDRESS_SIZE 21

/* Starts looking `name` up. 0 when there is no memory or no thread for it. */
uint64_t itf_lookup_start(const uint8_t *name, size_t length);
/* Waits up to `milliseconds` for the answer: 1 when it is there. */
int32_t itf_lookup_wait(uint64_t handle, uint32_t milliseconds);
/* How many addresses the name has, or -1 when there is no answer for it. */
int32_t itf_lookup_count(uint64_t handle);
/* Writes address `index`: 0 when there is no such address or too little room. */
int32_t itf_lookup_address(uint64_t handle, uint32_t index, uint8_t *out, size_t room);
/* Writes why there is no answer, in the system's words, and answers how long that is. */
size_t itf_lookup_why(uint64_t handle, uint8_t *out, size_t room);
void itf_lookup_free(uint64_t handle);

#endif
