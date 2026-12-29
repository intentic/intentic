// Byte and cell loops with an AVX2 body behind a runtime check, and a portable body for every other CPU (ARM64, or an
// x86-64 without AVX2). Nothing here is compiled with -march: one image runs on whatever host it is started on.
#ifndef INTENTIC_SIMD_H
#define INTENTIC_SIMD_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

#if defined(__x86_64__)
#include <immintrin.h>
#define SIMD_X86 1
#define AVX2_BODY __attribute__((target("avx2,bmi")))
#else
#define SIMD_X86 0
#endif

#define SIMD_UNUSED __attribute__((unused))

// Tests turn this off to run the portable bodies on a machine that has AVX2.
static SIMD_UNUSED int simd_forced_scalar = 0;

static SIMD_UNUSED bool simd_avx2(void) {
#if SIMD_X86
    static int supported = -1;
    if (__builtin_expect(supported < 0, 0)) {
        supported = __builtin_cpu_supports("avx2") && __builtin_cpu_supports("bmi") ? 1 : 0;
    }
    return supported == 1 && !simd_forced_scalar;
#else
    return false;
#endif
}

#endif
