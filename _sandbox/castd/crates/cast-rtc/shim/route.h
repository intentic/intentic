#ifndef CAST_RTC_ROUTE_H
#define CAST_RTC_ROUTE_H

#include <stddef.h>
#include <stdint.h>

/* The address a datagram to `address` (4 or 16 bytes, network order) at `port` would leave from, written to `out` in as
 * many bytes. 1, or 0 where there is no route. Nothing is sent. */
int32_t cast_rtc_route(const uint8_t *address, size_t address_len, uint32_t port, uint8_t *out, size_t out_len);

#endif
