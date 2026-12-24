// What castd asks of the C library itself. src/native.blood declares these.
#ifndef CASTD_SHIM_H
#define CASTD_SHIM_H

#include <stddef.h>
#include <stdint.h>

// The permissions a file made from now on does not get; answers the former ones.
int32_t castd_umask(uint32_t mask);

// What the system calls one of its errors, in `out`; its length.
int32_t castd_error_text(int32_t code, char *out, size_t size);

#endif
