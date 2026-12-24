/* What every Linux program linked through zig gets from here instead of from zig (cc.sh).
 *
 * zig 0.16's memset, memcmp, bcmp and strlen take a byte at a time, some twenty times slower than a C library's at 2 KB. On
 * musl they are the ones a program gets. On glibc they come along with any helper the compiler calls for 128-bit division,
 * because zig keeps all of those in one object, and then stand in front of glibc's. So: the division for both, and the
 * four functions for musl. (AWS-LC divides 128-bit numbers, and Blood clears and compares a lot.)
 *
 * And one function glibc has since 2.29 alone, which Blood names in every program that starts another. */
#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif
#include <stddef.h>
#include <stdint.h>

typedef unsigned __int128 u128;
typedef __int128 i128;

/* --- 128-bit division -------------------------------------------------------------------------------------------- */

/* (high:low) / by, for high < by, so that the quotient fits. */
static uint64_t divide_wide(uint64_t high, uint64_t low, uint64_t by, uint64_t *rest) {
#if defined(__x86_64__)
    uint64_t quotient;
    __asm__("divq %4" : "=a"(quotient), "=d"(*rest) : "a"(low), "d"(high), "r"(by));
    return quotient;
#else
    /* Two digits of 32 bits, each guessed from the top digit of `by` and corrected at most twice (Knuth's algorithm D). */
    const uint64_t base = 1ull << 32;
    int shift = __builtin_clzll(by);
    by <<= shift;
    uint64_t top = by >> 32, bottom = by & (base - 1);
    uint64_t left = shift ? high << shift | low >> (64 - shift) : high;
    low <<= shift;
    uint64_t digits[2] = {low >> 32, low & (base - 1)}, quotient = 0;
    for (int i = 0; i < 2; i++) {
        uint64_t guess = left / top, over = left % top;
        while (guess >= base || guess * bottom > (over << 32 | digits[i])) {
            guess--;
            over += top;
            if (over >= base) break;
        }
        left = (left << 32 | digits[i]) - guess * by;
        quotient = quotient << 32 | guess;
    }
    *rest = left >> shift;
    return quotient;
#endif
}

static u128 divide(u128 a, u128 b, u128 *rest) {
    if (b > a) return *rest = a, 0;
    uint64_t high = a >> 64, low = (uint64_t)a, by = (uint64_t)b, left;
    if (!(b >> 64)) {
        uint64_t top = high / by;
        uint64_t quotient = divide_wide(high % by, low, by, &left);
        *rest = left;
        return (u128)top << 64 | quotient;
    }
    /* The quotient is under 2^64 here, and usually short: one bit at a time. */
    int shift = __builtin_clzll(b >> 64) - __builtin_clzll(high);
    u128 quotient = 0;
    for (b <<= shift; shift >= 0; shift--, b >>= 1) {
        quotient <<= 1;
        if (a >= b) a -= b, quotient |= 1;
    }
    *rest = a;
    return quotient;
}

u128 __udivmodti4(u128 a, u128 b, u128 *rest) {
    u128 left, quotient = divide(a, b, &left);
    if (rest) *rest = left;
    return quotient;
}
u128 __udivti3(u128 a, u128 b) { return __udivmodti4(a, b, NULL); }
u128 __umodti3(u128 a, u128 b) {
    u128 rest;
    divide(a, b, &rest);
    return rest;
}

static u128 magnitude(i128 n) { return n < 0 ? -(u128)n : (u128)n; }
i128 __divti3(i128 a, i128 b) {
    u128 quotient = __udivti3(magnitude(a), magnitude(b));
    return (i128)((a < 0) != (b < 0) ? -quotient : quotient);
}
i128 __modti3(i128 a, i128 b) {
    u128 rest = __umodti3(magnitude(a), magnitude(b));
    return (i128)(a < 0 ? -rest : rest);
}

/* --- a child's folder, for glibc before 2.29 ---------------------------------------------------------------------- */

#ifdef __GLIBC__

#include <dlfcn.h>
#include <errno.h>
#include <spawn.h>

/* The C library's own where it has one. A child that asks for a folder does not start on an older one, and says so. */
int posix_spawn_file_actions_addchdir_np(posix_spawn_file_actions_t *actions, const char *folder) {
    int (*own)(posix_spawn_file_actions_t *, const char *);
    *(void **)&own = dlsym(RTLD_NEXT, "posix_spawn_file_actions_addchdir_np");
    return own ? own(actions, folder) : ENOSYS;
}

#endif

/* --- memory, for musl -------------------------------------------------------------------------------------------- */

#ifdef INTENTIC_RT_MEMORY

typedef uint8_t Block __attribute__((vector_size(16)));
typedef Block Anywhere __attribute__((aligned(1), may_alias));
typedef uint64_t Word __attribute__((aligned(1), may_alias));
typedef uint32_t Half __attribute__((aligned(1), may_alias));

/* Whether any byte of `flags`, each 0 or 0xFF, is set. */
static int any(Block flags) { return __builtin_reduce_max(flags) != 0; }

void *memset(void *to, int byte, size_t n) {
    uint8_t *at = to, *end = at + n;
    if (n < 16) {
        uint64_t word = 0x0101010101010101ull * (uint8_t)byte;
        if (n >= 8) {
            *(Word *)at = word, *(Word *)(end - 8) = word;
        } else if (n >= 4) {
            *(Half *)at = (uint32_t)word, *(Half *)(end - 4) = (uint32_t)word;
        } else if (n) {
            at[0] = at[n / 2] = end[-1] = (uint8_t)byte;
        }
        return to;
    }
#if defined(__x86_64__)
    if (n >= 1024) {
        __asm__ volatile("rep stosb" : "+D"(at), "+c"(n) : "a"(byte) : "memory");
        return to;
    }
#endif
    Block block = (Block){} + (uint8_t)byte;
    for (; end - at >= 64; at += 64) {
        ((Anywhere *)at)[0] = block, ((Anywhere *)at)[1] = block;
        ((Anywhere *)at)[2] = block, ((Anywhere *)at)[3] = block;
    }
    for (; end - at >= 16; at += 16) *(Anywhere *)at = block;
    *(Anywhere *)(end - 16) = block;
    return to;
}

static int order(const uint8_t *a, const uint8_t *b) {
    uint64_t x = __builtin_bswap64(*(const Word *)a), y = __builtin_bswap64(*(const Word *)b);
    return x < y ? -1 : x > y;
}

int memcmp(const void *left, const void *right, size_t n) {
    const uint8_t *a = left, *b = right;
    if (n < 8) {
        for (; n; n--, a++, b++) {
            if (*a != *b) return *a - *b;
        }
        return 0;
    }
    size_t at = 0;
    for (; n - at >= 64; at += 64) {
        const Anywhere *x = (const Anywhere *)(a + at), *y = (const Anywhere *)(b + at);
        if (any((x[0] ^ y[0]) | (x[1] ^ y[1]) | (x[2] ^ y[2]) | (x[3] ^ y[3]))) break;
    }
    for (; n - at >= 8; at += 8) {
        int found = order(a + at, b + at);
        if (found) return found;
    }
    return order(a + n - 8, b + n - 8);
}

int bcmp(const void *left, const void *right, size_t n) { return memcmp(left, right, n); }

/* Whole blocks at their own alignment, which never reach into a page the text does not. */
__attribute__((no_sanitize("address"))) size_t strlen(const char *text) {
    const char *at = text;
    for (; (uintptr_t)at % 16; at++) {
        if (!*at) return (size_t)(at - text);
    }
    typedef Block Aligned __attribute__((may_alias));
    while (!any((Block)(*(const Aligned *)at == 0))) at += 16;
    while (*at) at++;
    return (size_t)(at - text);
}

#endif
