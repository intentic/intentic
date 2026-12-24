#include "shim.h"

#include <string.h>
#include <sys/stat.h>

int32_t castd_umask(uint32_t mask) { return (int32_t)umask((mode_t)mask); }

int32_t castd_error_text(int32_t code, char *out, size_t size) {
    if (size == 0) return 0;
    out[0] = 0;
    // The GNU one: it answers with the text, which need not be in `out`.
    const char *text = strerror_r(code, out, size);
    size_t length = strnlen(text, size);
    if (text != out) memcpy(out, text, length);
    return (int32_t)length;
}
