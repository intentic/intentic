/* linux_rt.c against the plainest way to do the same. Its functions are renamed so that both are at hand:
 *   clang -O2 -fno-builtin _tools/blood/tests/linux_rt.c -o /tmp/linux_rt && /tmp/linux_rt
 * With -DPORTABLE it tests, on an x86-64 machine, what the other CPUs get. */
#define _GNU_SOURCE
#include <stddef.h>
#include <stdint.h>
#pragma push_macro("__x86_64__")
#ifdef PORTABLE
#undef __x86_64__
#endif
#define INTENTIC_RT_MEMORY
#define memset our_memset
#define memcmp our_memcmp
#define bcmp our_bcmp
#define strlen our_strlen
#define __udivmodti4 our_udivmodti4
#define __udivti3 our_udivti3
#define __umodti3 our_umodti3
#define __divti3 our_divti3
#define __modti3 our_modti3
#define posix_spawn_file_actions_addchdir_np posix_spawn_file_actions_addchdir_np_ours
#include "../linux_rt.c"
#undef memset
#undef memcmp
#undef bcmp
#undef strlen
#undef posix_spawn_file_actions_addchdir_np
#pragma pop_macro("__x86_64__")

#include <stdio.h>
#include <stdlib.h>
#include <sys/mman.h>
#include <sys/wait.h>
#include <unistd.h>

#define CHECK(what, ...) \
    do if (!(what)) return printf("FAILED line %d: ", __LINE__), printf(__VA_ARGS__), puts(""), 1; while (0)

static uint64_t state = 20261223;
static uint64_t some(void) { return state ^= state << 13, state ^= state >> 7, state ^= state << 17; }

/* A number with any count of leading zeros, and now and then one next to a power of two. */
static u128 number(void) {
    u128 n = ((u128)some() << 64 | some()) >> (some() % 128);
    switch (some() % 8) {
        case 0: return (u128)1 << (some() % 128);
        case 1: return ((u128)1 << (some() % 128)) - 1;
        case 2: return n | (u128)~0ull << 64;
        default: return n;
    }
}

static u128 slowly(u128 a, u128 b, u128 *rest) {
    u128 quotient = 0, left = 0;
    for (int i = 127; i >= 0; i--) {
        int carry = left >> 127;
        left = left << 1 | (a >> i & 1);
        quotient <<= 1;
        if (carry || left >= b) left -= b, quotient |= 1;
    }
    return *rest = left, quotient;
}

static int division(void) {
    for (int i = 0; i < 2000000; i++) {
        u128 a = number(), b = number(), expected_rest, rest;
        if (!b) continue;
        u128 expected = slowly(a, b, &expected_rest);
        CHECK(our_udivmodti4(a, b, &rest) == expected && rest == expected_rest, "divide, case %d", i);
        CHECK(our_udivti3(a, b) == expected && our_umodti3(a, b) == expected_rest, "divide apart, case %d", i);
        i128 c = (i128)a, d = (i128)b, q = our_divti3(c, d), r = our_modti3(c, d);
        CHECK((u128)q * b + (u128)r == a, "signed, case %d", i);
        CHECK(magnitude(r) < magnitude(d) && (r == 0 || (r < 0) == (c < 0)), "signed rest, case %d", i);
    }
    return 0;
}

/* Every length and start near the end of a page, with no page after it. */
static int memory(void) {
    long page = sysconf(_SC_PAGESIZE);
    uint8_t *room[2], expected[1400];
    for (int i = 0; i < 2; i++) {
        room[i] = mmap(NULL, 2 * page, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
        CHECK(room[i] != MAP_FAILED && !mprotect(room[i] + page, page, PROT_NONE), "mmap");
    }
    for (size_t n = 0; n < 1300; n++) {
        for (size_t gap = 0; gap < 20; gap++) {
            uint8_t *a = room[0] + page - n - gap, *b = room[1] + page - n - gap % 7;
            for (size_t i = 0; i < 20 + n + gap; i++) expected[i] = a[(long)i - 20] = (uint8_t)some();
            CHECK(our_memset(a, (int)(n * 7 + gap) | 0x100, n) == a, "memset answers another place");
            for (size_t i = 0; i < 20 + n + gap; i++) {
                uint8_t wanted = i >= 20 && i < 20 + n ? (uint8_t)(n * 7 + gap) : expected[i];
                CHECK(a[(long)i - 20] == wanted, "memset n=%zu gap=%zu at %zu", n, gap, i);
            }
            for (size_t i = 0; i < n; i++) a[i] = b[i] = (uint8_t)(some() | 1);
            CHECK(our_memcmp(a, b, n) == 0 && our_bcmp(a, b, n) == 0, "memcmp equal n=%zu", n);
            if (n) {
                size_t first = some() % n, second = first + some() % (n - first);
                b[second] ^= 0x80;
                b[first] ^= 1 + some() % 254;
                int found = our_memcmp(a, b, n), wanted = a[first] - b[first];
                CHECK((found < 0) == (wanted < 0) && (found > 0) == (wanted > 0), "memcmp n=%zu at %zu", n, first);
                CHECK(!our_bcmp(a, b, n) == !wanted, "bcmp n=%zu", n);
                a[n - 1] = 0;
                CHECK(our_strlen((char *)a) == n - 1, "strlen n=%zu", n);
                a[first] = 0;
                CHECK(our_strlen((char *)a) == first, "strlen first=%zu", first);
            }
        }
    }
    return 0;
}

#ifdef __GLIBC__
/* A child is in the folder it was given. */
static int folder(void) {
    posix_spawn_file_actions_t actions;
    CHECK(posix_spawn_file_actions_init(&actions) == 0, "no actions%s", "");
    int added = posix_spawn_file_actions_addchdir_np_ours(&actions, "/usr");
    CHECK(added == (dlsym(RTLD_DEFAULT, "posix_spawn_file_actions_addchdir_np") ? 0 : ENOSYS), "addchdir_np says %d", added);
    char *args[] = {"sh", "-c", "test \"$(pwd -P)\" = /usr", NULL}, *none[] = {NULL};
    pid_t child;
    int how = -1;
    CHECK(posix_spawn(&child, "/bin/sh", &actions, NULL, args, none) == 0 && waitpid(child, &how, 0) == child, "no child%s", "");
    CHECK(added || how == 0, "the child is elsewhere: %d", how);
    posix_spawn_file_actions_destroy(&actions);
    return 0;
}
#else
static int folder(void) { return 0; }
#endif

int main(void) {
    if (division() || memory() || folder()) return 1;
    puts("ok: linux_rt");
    return 0;
}
