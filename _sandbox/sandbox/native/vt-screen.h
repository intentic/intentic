// A headless VT100/xterm screen that keeps text and nothing else: bytes in, the log a person would read out.
//
// The behaviour, down to its quirks, is that of the emulator this replaced in pane-log-clean, xterm.js 6 (@xterm/headless,
// MIT licence, Copyright (c) 2017-2022 The xterm.js authors, (c) 2014-2016 SourceLair, (c) 2012-2013 Christopher Jeffrey).
// tests/vt-screen.integration.test.ts feeds both the same random streams and compares every update, so a change here that
// makes the two differ is caught there. Colours, titles, links, mouse modes and replies change no text and are dropped.
//
// A line that leaves the screen can never be written to again, so it is stored as its finished UTF-8 text.
#ifndef INTENTIC_VT_SCREEN_H
#define INTENTIC_VT_SCREEN_H

#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/uio.h>

#include "simd.h"

// One cell: the code point, or a reference into the row's pool when marks were combined onto it, the columns it takes, and
// whether DECSCA protects it from a selective erase.
#define CELL_CP 0x1FFFFFu
#define CELL_COMBINED 0x200000u
#define CELL_CONTENT 0x3FFFFFu
#define CELL_WIDTH_SHIFT 22
#define CELL_WIDTH_MASK (3u << CELL_WIDTH_SHIFT)
#define CELL_NARROW (1u << CELL_WIDTH_SHIFT)
#define CELL_NULL CELL_NARROW
#define CELL_PROTECTED (1u << 24)

#define CHUNK_BYTES (64u * 1024u - 64u)
#define POOL_MAX (4u * 1024u * 1024u)
#define MAX_PARAMS 32
#define PRINT_BATCH 256

typedef struct {
    uint32_t *cells;
    uint8_t *pool; // [u32 length][bytes] per combined cell, referenced by offset / 4
    uint32_t pool_len, pool_cap;
    bool wrapped;
} Row;

typedef struct {
    Row *rows;
    Row **row; // screen order; scrolling moves pointers, never cells
    uint32_t *cells;
    uint8_t *tabs;
    int64_t x;
    int y, top, bottom;
    int64_t saved_x, saved_y; // saved_y counts from the first line of the history
    uint32_t saved_protected;
    const uint16_t *saved_charset;
} Screen;

typedef struct Chunk {
    struct Chunk *next;
    uint32_t start, end, cap, lines;
    uint8_t data[];
} Chunk;

typedef struct {
    Chunk *head, *tail, *spare;
    uint32_t lines, limit;
    uint32_t blank_tail; // how many of the last lines are empty
} History;

typedef struct {
    int32_t value[MAX_PARAMS];
    int32_t sub[MAX_PARAMS];
    uint8_t sub_start[MAX_PARAMS], sub_end[MAX_PARAMS];
    int count, sub_count;
    bool reject_digits, reject_sub_digits, digit_is_sub;
} Params;

typedef struct {
    int cols, rows;
    Screen normal, alternate;
    Screen *screen;
    History history;

    // Input stages, all idle while `busy` is 0: a split UTF-8 character, a window title, an escape sequence.
    union {
        struct {
            uint8_t utf8_need;
            uint8_t in_title;
            uint8_t escape_pending;
            uint8_t state;
        };
        uint32_t busy;
    };
    uint32_t utf8_cp;
    uint8_t utf8_low, utf8_high;

    Params params;
    uint32_t collect;
    uint32_t join; // width << 1 | joined, of the character just printed; 0 after anything else

    const uint16_t *charsets[4];
    const uint16_t *charset;
    int charset_level;

    uint32_t protected_bit;
    bool wraparound, reverse_wraparound, origin, insert, convert_eol;

    // The settled part of the log: lines that left the screen, already in the file, `settled_bytes` of them.
    bool settled;
    uint64_t settled_bytes;
    uint32_t settled_lines;
    uint32_t unsettled; // lines that left the screen since

    uint8_t *text;
    size_t text_cap;
    struct iovec *iov;
    int iov_cap;
} Term;

// What makes the log current again: keep its first `keep` bytes and put `bytes` more after them. The pieces point into
// the terminal and stand until it is fed again.
typedef struct {
    uint64_t keep;
    uint64_t bytes;
    const struct iovec *iov;
    int iov_count;
} TermUpdate;

static void *vt_alloc(void *old, size_t size) {
    void *memory = realloc(old, size);
    if (memory == NULL) {
        fputs("pane-log-clean: out of memory\n", stderr);
        abort();
    }
    return memory;
}

// ---------------------------------------------------------------------------------------------------------------------
// Byte and cell loops

#if SIMD_X86
AVX2_BODY static size_t printable_run_avx2(const uint8_t *text, size_t length) {
    size_t at = 0;
    const __m256i low = _mm256_set1_epi8(0x1f);
    const __m256i del = _mm256_set1_epi8(0x7f);
    for (; at + 32 <= length; at += 32) {
        const __m256i bytes = _mm256_loadu_si256((const __m256i *)(const void *)(text + at));
        // Signed: a byte of 0x80 and up is negative, so one comparison refuses it along with the controls.
        const __m256i good = _mm256_andnot_si256(_mm256_cmpeq_epi8(bytes, del), _mm256_cmpgt_epi8(bytes, low));
        const uint32_t mask = (uint32_t)_mm256_movemask_epi8(good);
        if (mask != 0xFFFFFFFFu) {
            return at + (size_t)__builtin_ctz(~mask);
        }
    }
    while (at < length && text[at] >= 0x20 && text[at] < 0x7f) {
        at++;
    }
    return at;
}

AVX2_BODY static void widen_avx2(uint32_t *cells, const uint8_t *text, size_t length, uint32_t bits) {
    const __m256i extra = _mm256_set1_epi32((int)bits);
    size_t at = 0;
    for (; at + 8 <= length; at += 8) {
        const __m256i wide = _mm256_cvtepu8_epi32(_mm_loadl_epi64((const __m128i *)(const void *)(text + at)));
        _mm256_storeu_si256((__m256i *)(void *)(cells + at), _mm256_or_si256(wide, extra));
    }
    for (; at < length; at++) {
        cells[at] = text[at] | bits;
    }
}

AVX2_BODY static int trimmed_avx2(const uint32_t *cells, int length) {
    const __m256i content = _mm256_set1_epi32((int)CELL_CONTENT);
    int at = length;
    for (; at >= 8; at -= 8) {
        const __m256i block = _mm256_loadu_si256((const __m256i *)(const void *)(cells + at - 8));
        const __m256i empty = _mm256_cmpeq_epi32(_mm256_and_si256(block, content), _mm256_setzero_si256());
        const uint32_t filled = ~(uint32_t)_mm256_movemask_ps(_mm256_castsi256_ps(empty)) & 0xFFu;
        if (filled != 0) {
            return at - 8 + (31 - __builtin_clz(filled));
        }
    }
    for (at--; at >= 0; at--) {
        if ((cells[at] & CELL_CONTENT) != 0) {
            return at;
        }
    }
    return -1;
}

// Cells that are all plain ASCII become their bytes, an unwritten one a space. Returns how many it took.
AVX2_BODY static size_t narrow_avx2(uint8_t *text, const uint32_t *cells, size_t length) {
    const __m256i narrow = _mm256_set1_epi32((int)CELL_NARROW);
    const __m256i beyond = _mm256_set1_epi32((int)~(CELL_PROTECTED | 0x7Fu));
    const __m256i order = _mm256_setr_epi32(0, 4, 1, 5, 2, 6, 3, 7);
    size_t at = 0;
    for (; at + 32 <= length; at += 32) {
        const __m256i a = _mm256_xor_si256(_mm256_loadu_si256((const __m256i *)(const void *)(cells + at)), narrow);
        const __m256i b = _mm256_xor_si256(_mm256_loadu_si256((const __m256i *)(const void *)(cells + at + 8)), narrow);
        const __m256i c = _mm256_xor_si256(_mm256_loadu_si256((const __m256i *)(const void *)(cells + at + 16)), narrow);
        const __m256i d = _mm256_xor_si256(_mm256_loadu_si256((const __m256i *)(const void *)(cells + at + 24)), narrow);
        const __m256i any = _mm256_or_si256(_mm256_or_si256(a, b), _mm256_or_si256(c, d));
        if (!_mm256_testz_si256(any, beyond)) {
            break;
        }
        const __m256i byte = _mm256_set1_epi32(0x7F);
        const __m256i ab = _mm256_packus_epi32(_mm256_and_si256(a, byte), _mm256_and_si256(b, byte));
        const __m256i cd = _mm256_packus_epi32(_mm256_and_si256(c, byte), _mm256_and_si256(d, byte));
        const __m256i packed = _mm256_permutevar8x32_epi32(_mm256_packus_epi16(ab, cd), order);
        _mm256_storeu_si256((__m256i *)(void *)(text + at), _mm256_max_epu8(packed, _mm256_set1_epi8(' ')));
    }
    return at;
}
#endif

static size_t printable_run(const uint8_t *text, size_t length) {
#if SIMD_X86
    if (simd_avx2()) {
        return printable_run_avx2(text, length);
    }
#endif
    size_t at = 0;
    const uint64_t ones = 0x0101010101010101u;
    const uint64_t tops = 0x8080808080808080u;
    for (; at + 8 <= length; at += 8) {
        uint64_t word;
        memcpy(&word, text + at, 8);
        // Any byte below 0x20, equal to 0x7f, or with its top bit set.
        const uint64_t del = word ^ (ones * 0x7f);
        if ((((word - ones * 0x20) | word | ((del - ones) & ~del)) & tops) != 0) {
            break;
        }
    }
    while (at < length && text[at] >= 0x20 && text[at] < 0x7f) {
        at++;
    }
    return at;
}

static void widen(uint32_t *cells, const uint8_t *text, size_t length, uint32_t bits) {
#if SIMD_X86
    if (simd_avx2()) {
        widen_avx2(cells, text, length, bits);
        return;
    }
#endif
    for (size_t at = 0; at < length; at++) {
        cells[at] = text[at] | bits;
    }
}

// The last cell with anything in it, or -1.
static int last_content(const uint32_t *cells, int length) {
#if SIMD_X86
    if (simd_avx2()) {
        return trimmed_avx2(cells, length);
    }
#endif
    for (int at = length - 1; at >= 0; at--) {
        if ((cells[at] & CELL_CONTENT) != 0) {
            return at;
        }
    }
    return -1;
}

static void fill_cells(uint32_t *cells, int length, uint32_t value) {
    for (int at = 0; at < length; at++) {
        cells[at] = value;
    }
}

static size_t put_utf8(uint8_t *text, uint32_t cp) {
    if (cp < 0x80) {
        text[0] = (uint8_t)cp;
        return 1;
    }
    if (cp < 0x800) {
        text[0] = (uint8_t)(0xC0 | cp >> 6);
        text[1] = (uint8_t)(0x80 | (cp & 0x3F));
        return 2;
    }
    if (cp < 0x10000) {
        text[0] = (uint8_t)(0xE0 | cp >> 12);
        text[1] = (uint8_t)(0x80 | (cp >> 6 & 0x3F));
        text[2] = (uint8_t)(0x80 | (cp & 0x3F));
        return 3;
    }
    text[0] = (uint8_t)(0xF0 | cp >> 18);
    text[1] = (uint8_t)(0x80 | (cp >> 12 & 0x3F));
    text[2] = (uint8_t)(0x80 | (cp >> 6 & 0x3F));
    text[3] = (uint8_t)(0x80 | (cp & 0x3F));
    return 4;
}

static uint32_t get_utf8(const uint8_t **text) {
    const uint8_t *p = *text;
    if (p[0] < 0x80) {
        *text = p + 1;
        return p[0];
    }
    if (p[0] < 0xE0) {
        *text = p + 2;
        return (uint32_t)(p[0] & 0x1F) << 6 | (p[1] & 0x3F);
    }
    if (p[0] < 0xF0) {
        *text = p + 3;
        return (uint32_t)(p[0] & 0x0F) << 12 | (uint32_t)(p[1] & 0x3F) << 6 | (p[2] & 0x3F);
    }
    *text = p + 4;
    return (uint32_t)(p[0] & 0x07) << 18 | (uint32_t)(p[1] & 0x3F) << 12 | (uint32_t)(p[2] & 0x3F) << 6 | (p[3] & 0x3F);
}

// ---------------------------------------------------------------------------------------------------------------------
// Character widths, Unicode 6 as xterm.js has them

static const uint16_t COMBINING[][2] = {
    {0x0300, 0x036F}, {0x0483, 0x0486}, {0x0488, 0x0489}, {0x0591, 0x05BD}, {0x05BF, 0x05BF}, {0x05C1, 0x05C2},
    {0x05C4, 0x05C5}, {0x05C7, 0x05C7}, {0x0600, 0x0603}, {0x0610, 0x0615}, {0x064B, 0x065E}, {0x0670, 0x0670},
    {0x06D6, 0x06E4}, {0x06E7, 0x06E8}, {0x06EA, 0x06ED}, {0x070F, 0x070F}, {0x0711, 0x0711}, {0x0730, 0x074A},
    {0x07A6, 0x07B0}, {0x07EB, 0x07F3}, {0x0901, 0x0902}, {0x093C, 0x093C}, {0x0941, 0x0948}, {0x094D, 0x094D},
    {0x0951, 0x0954}, {0x0962, 0x0963}, {0x0981, 0x0981}, {0x09BC, 0x09BC}, {0x09C1, 0x09C4}, {0x09CD, 0x09CD},
    {0x09E2, 0x09E3}, {0x0A01, 0x0A02}, {0x0A3C, 0x0A3C}, {0x0A41, 0x0A42}, {0x0A47, 0x0A48}, {0x0A4B, 0x0A4D},
    {0x0A70, 0x0A71}, {0x0A81, 0x0A82}, {0x0ABC, 0x0ABC}, {0x0AC1, 0x0AC5}, {0x0AC7, 0x0AC8}, {0x0ACD, 0x0ACD},
    {0x0AE2, 0x0AE3}, {0x0B01, 0x0B01}, {0x0B3C, 0x0B3C}, {0x0B3F, 0x0B3F}, {0x0B41, 0x0B43}, {0x0B4D, 0x0B4D},
    {0x0B56, 0x0B56}, {0x0B82, 0x0B82}, {0x0BC0, 0x0BC0}, {0x0BCD, 0x0BCD}, {0x0C3E, 0x0C40}, {0x0C46, 0x0C48},
    {0x0C4A, 0x0C4D}, {0x0C55, 0x0C56}, {0x0CBC, 0x0CBC}, {0x0CBF, 0x0CBF}, {0x0CC6, 0x0CC6}, {0x0CCC, 0x0CCD},
    {0x0CE2, 0x0CE3}, {0x0D41, 0x0D43}, {0x0D4D, 0x0D4D}, {0x0DCA, 0x0DCA}, {0x0DD2, 0x0DD4}, {0x0DD6, 0x0DD6},
    {0x0E31, 0x0E31}, {0x0E34, 0x0E3A}, {0x0E47, 0x0E4E}, {0x0EB1, 0x0EB1}, {0x0EB4, 0x0EB9}, {0x0EBB, 0x0EBC},
    {0x0EC8, 0x0ECD}, {0x0F18, 0x0F19}, {0x0F35, 0x0F35}, {0x0F37, 0x0F37}, {0x0F39, 0x0F39}, {0x0F71, 0x0F7E},
    {0x0F80, 0x0F84}, {0x0F86, 0x0F87}, {0x0F90, 0x0F97}, {0x0F99, 0x0FBC}, {0x0FC6, 0x0FC6}, {0x102D, 0x1030},
    {0x1032, 0x1032}, {0x1036, 0x1037}, {0x1039, 0x1039}, {0x1058, 0x1059}, {0x1160, 0x11FF}, {0x135F, 0x135F},
    {0x1712, 0x1714}, {0x1732, 0x1734}, {0x1752, 0x1753}, {0x1772, 0x1773}, {0x17B4, 0x17B5}, {0x17B7, 0x17BD},
    {0x17C6, 0x17C6}, {0x17C9, 0x17D3}, {0x17DD, 0x17DD}, {0x180B, 0x180D}, {0x18A9, 0x18A9}, {0x1920, 0x1922},
    {0x1927, 0x1928}, {0x1932, 0x1932}, {0x1939, 0x193B}, {0x1A17, 0x1A18}, {0x1B00, 0x1B03}, {0x1B34, 0x1B34},
    {0x1B36, 0x1B3A}, {0x1B3C, 0x1B3C}, {0x1B42, 0x1B42}, {0x1B6B, 0x1B73}, {0x1DC0, 0x1DCA}, {0x1DFE, 0x1DFF},
    {0x200B, 0x200F}, {0x202A, 0x202E}, {0x2060, 0x2063}, {0x206A, 0x206F}, {0x20D0, 0x20EF}, {0x302A, 0x302F},
    {0x3099, 0x309A}, {0xA806, 0xA806}, {0xA80B, 0xA80B}, {0xA825, 0xA826}, {0xFB1E, 0xFB1E}, {0xFE00, 0xFE0F},
    {0xFE20, 0xFE23}, {0xFEFF, 0xFEFF}, {0xFFF9, 0xFFFB},
};

static const uint32_t COMBINING_HIGH[][2] = {
    {0x10A01, 0x10A03}, {0x10A05, 0x10A06}, {0x10A0C, 0x10A0F}, {0x10A38, 0x10A3A}, {0x10A3F, 0x10A3F},
    {0x1D167, 0x1D169}, {0x1D173, 0x1D182}, {0x1D185, 0x1D18B}, {0x1D1AA, 0x1D1AD}, {0x1D242, 0x1D244},
    {0xE0001, 0xE0001}, {0xE0020, 0xE007F}, {0xE0100, 0xE01EF},
};

static const uint16_t WIDE[][2] = {
    {0x1100, 0x115F}, {0x2329, 0x232A}, {0x2E80, 0x303E}, {0x3040, 0xA4CF}, {0xAC00, 0xD7A3},
    {0xF900, 0xFAFF}, {0xFE10, 0xFE19}, {0xFE30, 0xFE6F}, {0xFF00, 0xFF60}, {0xFFE0, 0xFFE6},
};

// Two bits a code point, filled at the first character past Latin: a pane that prints none never touches the pages.
static uint8_t width_table[65536 / 4];
static bool width_table_ready = false;

static void width_table_set(uint32_t first, uint32_t last, uint8_t width) {
    for (uint32_t cp = first; cp <= last; cp++) {
        const unsigned shift = (cp & 3) * 2;
        width_table[cp >> 2] = (uint8_t)((width_table[cp >> 2] & ~(3u << shift)) | (unsigned)width << shift);
    }
}

static void width_table_fill(void) {
    width_table_set(0, 0xFFFF, 1);
    for (size_t at = 0; at < sizeof WIDE / sizeof WIDE[0]; at++) {
        width_table_set(WIDE[at][0], WIDE[at][1], 2);
    }
    for (size_t at = 0; at < sizeof COMBINING / sizeof COMBINING[0]; at++) {
        width_table_set(COMBINING[at][0], COMBINING[at][1], 0);
    }
    width_table_ready = true;
}

static int char_width(uint32_t cp) {
    if (cp < 0x300) {
        return cp < 0x20 || (cp >= 0x7f && cp < 0xa0) ? 0 : 1;
    }
    if (cp < 0x10000) {
        if (__builtin_expect(!width_table_ready, 0)) {
            width_table_fill();
        }
        return width_table[cp >> 2] >> ((cp & 3) * 2) & 3;
    }
    for (size_t at = 0; at < sizeof COMBINING_HIGH / sizeof COMBINING_HIGH[0]; at++) {
        if (cp >= COMBINING_HIGH[at][0] && cp <= COMBINING_HIGH[at][1]) {
            return 0;
        }
    }
    return (cp >= 0x20000 && cp <= 0x2FFFD) || (cp >= 0x30000 && cp <= 0x3FFFD) ? 2 : 1;
}

// ---------------------------------------------------------------------------------------------------------------------
// National character sets: pairs of a character and what stands for it, ended by 0

static const uint16_t CHARSET_GRAPHICS[] = {
    0x60, 0x25c6, 0x61, 0x2592, 0x62, 0x2409, 0x63, 0x240c, 0x64, 0x240d, 0x65, 0x240a, 0x66, 0x00b0, 0x67, 0x00b1,
    0x68, 0x2424, 0x69, 0x240b, 0x6a, 0x2518, 0x6b, 0x2510, 0x6c, 0x250c, 0x6d, 0x2514, 0x6e, 0x253c, 0x6f, 0x23ba,
    0x70, 0x23bb, 0x71, 0x2500, 0x72, 0x23bc, 0x73, 0x23bd, 0x74, 0x251c, 0x75, 0x2524, 0x76, 0x2534, 0x77, 0x252c,
    0x78, 0x2502, 0x79, 0x2264, 0x7a, 0x2265, 0x7b, 0x03c0, 0x7c, 0x2260, 0x7d, 0x00a3, 0x7e, 0x00b7, 0,
};
static const uint16_t CHARSET_BRITISH[] = {'#', 0xa3, 0};
static const uint16_t CHARSET_DUTCH[] = {
    '#', 0xa3, '@', 0xbe, '[', 0x69, '\\', 0xbd, ']', 0x7c, '{', 0xa8, '|', 0x66, '}', 0xbc, '~', 0xb4, 0};
static const uint16_t CHARSET_FINNISH[] = {
    '[', 0xc4, '\\', 0xd6, ']', 0xc5, '^', 0xdc, '`', 0xe9, '{', 0xe4, '|', 0xf6, '}', 0xe5, '~', 0xfc, 0};
static const uint16_t CHARSET_FRENCH[] = {
    '#', 0xa3, '@', 0xe0, '[', 0xb0, '\\', 0xe7, ']', 0xa7, '{', 0xe9, '|', 0xf9, '}', 0xe8, '~', 0xa8, 0};
static const uint16_t CHARSET_FRENCH_CANADIAN[] = {
    '@', 0xe0, '[', 0xe2, '\\', 0xe7, ']', 0xea, '^', 0xee, '`', 0xf4, '{', 0xe9, '|', 0xf9, '}', 0xe8, '~', 0xfb, 0};
static const uint16_t CHARSET_GERMAN[] = {
    '@', 0xa7, '[', 0xc4, '\\', 0xd6, ']', 0xdc, '{', 0xe4, '|', 0xf6, '}', 0xfc, '~', 0xdf, 0};
static const uint16_t CHARSET_ITALIAN[] = {
    '#', 0xa3, '@', 0xa7, '[', 0xb0, '\\', 0xe7, ']', 0xe9, '`', 0xf9, '{', 0xe0, '|', 0xf2, '}', 0xe8, '~', 0xec, 0};
static const uint16_t CHARSET_NORWEGIAN[] = {
    '@', 0xc4, '[', 0xc6, '\\', 0xd8, ']', 0xc5, '^', 0xdc, '`', 0xe4, '{', 0xe6, '|', 0xf8, '}', 0xe5, '~', 0xfc, 0};
static const uint16_t CHARSET_SPANISH[] = {
    '#', 0xa3, '@', 0xa7, '[', 0xa1, '\\', 0xd1, ']', 0xbf, '{', 0xb0, '|', 0xf1, '}', 0xe7, 0};
static const uint16_t CHARSET_SWEDISH[] = {
    '@', 0xc9, '[', 0xc4, '\\', 0xd6, ']', 0xc5, '^', 0xdc, '`', 0xe9, '{', 0xe4, '|', 0xf6, '}', 0xe5, '~', 0xfc, 0};
static const uint16_t CHARSET_SWISS[] = {
    '#', 0xf9, '@', 0xe0, '[', 0xe9, '\\', 0xe7, ']', 0xea, '^', 0xee, '_', 0xe8, '`', 0xf4, '{', 0xe4, '|', 0xf6,
    '}', 0xfc, '~', 0xfb, 0};

// The set a designator names; false for one the emulator does not know, which leaves the sets as they are. US ASCII (B)
// is no mapping at all.
static bool charset_named(uint32_t flag, const uint16_t **charset) {
    switch (flag) {
        case '0': *charset = CHARSET_GRAPHICS; return true;
        case 'A': *charset = CHARSET_BRITISH; return true;
        case 'B': *charset = NULL; return true;
        case '4': *charset = CHARSET_DUTCH; return true;
        case 'C': case '5': *charset = CHARSET_FINNISH; return true;
        case 'R': *charset = CHARSET_FRENCH; return true;
        case 'Q': *charset = CHARSET_FRENCH_CANADIAN; return true;
        case 'K': *charset = CHARSET_GERMAN; return true;
        case 'Y': *charset = CHARSET_ITALIAN; return true;
        case 'E': case '6': *charset = CHARSET_NORWEGIAN; return true;
        case 'Z': *charset = CHARSET_SPANISH; return true;
        case 'H': case '7': *charset = CHARSET_SWEDISH; return true;
        case '=': *charset = CHARSET_SWISS; return true;
        default: return false;
    }
}

static uint32_t charset_map(const uint16_t *charset, uint32_t cp) {
    for (; charset[0] != 0; charset += 2) {
        if (charset[0] == cp) {
            return charset[1];
        }
    }
    return cp;
}

// ---------------------------------------------------------------------------------------------------------------------
// Rows. A position outside the row reads as an empty zero-width cell and takes no write: the emulator lets the cursor
// stand past the last column.

static inline uint32_t cell_at(const Term *term, const Row *row, int64_t at) {
    return at >= 0 && at < term->cols ? row->cells[at] : 0;
}

static inline uint32_t width_at(const Term *term, const Row *row, int64_t at) {
    return (cell_at(term, row, at) & CELL_WIDTH_MASK) >> CELL_WIDTH_SHIFT;
}

static inline void set_cell(const Term *term, Row *row, int64_t at, uint32_t cell) {
    if (at >= 0 && at < term->cols) {
        row->cells[at] = cell;
    }
}

static void row_drop_pool(Row *row) {
    row->pool_len = 0;
    if (row->pool_cap > 4096) {
        free(row->pool);
        row->pool = NULL;
        row->pool_cap = 0;
    }
}

static void row_clear(const Term *term, Row *row, bool wrapped) {
    fill_cells(row->cells, term->cols, CELL_NULL);
    row_drop_pool(row);
    row->wrapped = wrapped;
}

static uint32_t pool_entry_length(const Row *row, uint32_t offset) {
    uint32_t length;
    memcpy(&length, row->pool + offset, sizeof length);
    return length;
}

// Room for `need` more bytes in the pool, moving the entries cells still refer to together. False past the maximum, where
// a mark is dropped rather than kept: that is one row holding megabytes of combining characters.
static bool pool_reserve(const Term *term, Row *row, uint32_t need) {
    if (row->pool_len + need <= row->pool_cap) {
        return true;
    }
    uint32_t live = 0;
    for (int at = 0; at < term->cols; at++) {
        if ((row->cells[at] & CELL_COMBINED) != 0) {
            live += (4 + pool_entry_length(row, (row->cells[at] & CELL_CP) * 4) + 3) & ~3u;
        }
    }
    if (live + need > POOL_MAX) {
        return false;
    }
    const uint32_t cap = live + need < 128 ? 256 : 2 * (live + need);
    uint8_t *pool = vt_alloc(NULL, cap);
    uint32_t length = 0;
    // The entry being extended has to stay last, and it is the last in the old pool.
    uint32_t last = UINT32_MAX, last_offset = 0;
    for (int at = 0; at < term->cols; at++) {
        if ((row->cells[at] & CELL_COMBINED) != 0 && (row->cells[at] & CELL_CP) * 4 >= last_offset) {
            last = (uint32_t)at;
            last_offset = (row->cells[at] & CELL_CP) * 4;
        }
    }
    for (int pass = 0; pass < 2; pass++) {
        for (int at = 0; at < term->cols; at++) {
            if ((row->cells[at] & CELL_COMBINED) == 0 || ((uint32_t)at == last) != (pass == 1)) {
                continue;
            }
            const uint32_t offset = (row->cells[at] & CELL_CP) * 4;
            const uint32_t size = 4 + pool_entry_length(row, offset);
            length = (length + 3) & ~3u;
            memcpy(pool + length, row->pool + offset, size);
            row->cells[at] = (row->cells[at] & ~CELL_CP) | length / 4;
            length += size;
        }
    }
    free(row->pool);
    row->pool = pool;
    row->pool_len = length;
    row->pool_cap = cap;
    return true;
}

static void add_to_cell(const Term *term, Row *row, int64_t at, uint32_t cp, uint32_t width) {
    if (at < 0 || at >= term->cols) {
        return;
    }
    uint32_t *cell = &row->cells[at];
    uint8_t bytes[8];
    if ((*cell & CELL_COMBINED) != 0) {
        const uint32_t held = pool_entry_length(row, (*cell & CELL_CP) * 4);
        const bool last = (*cell & CELL_CP) * 4 + 4 + held == row->pool_len;
        const uint32_t added = (uint32_t)put_utf8(bytes, cp);
        if (!pool_reserve(term, row, last ? added : 4 + held + added + 4)) {
            return;
        }
        uint32_t offset = (*cell & CELL_CP) * 4;
        if (offset + 4 + held != row->pool_len) {
            const uint32_t moved = (row->pool_len + 3) & ~3u;
            memcpy(row->pool + moved, row->pool + offset, 4 + held);
            row->pool_len = moved + 4 + held;
            offset = moved;
            *cell = (*cell & ~CELL_CP) | offset / 4;
        }
        memcpy(row->pool + row->pool_len, bytes, added);
        row->pool_len += added;
        const uint32_t length = held + added;
        memcpy(row->pool + offset, &length, sizeof length);
    } else if ((*cell & CELL_CP) != 0) {
        uint32_t length = (uint32_t)put_utf8(bytes, *cell & CELL_CP);
        length += (uint32_t)put_utf8(bytes + length, cp);
        if (!pool_reserve(term, row, 4 + 4 + length)) {
            return;
        }
        const uint32_t offset = (row->pool_len + 3) & ~3u;
        memcpy(row->pool + offset, &length, sizeof length);
        memcpy(row->pool + offset + 4, bytes, length);
        row->pool_len = offset + 4 + length;
        *cell = (*cell & ~CELL_CP) | CELL_COMBINED | offset / 4;
    } else {
        *cell = (*cell & CELL_PROTECTED) | cp | CELL_NARROW;
    }
    if (width != 0) {
        *cell = (*cell & ~CELL_WIDTH_MASK) | width << CELL_WIDTH_SHIFT;
    }
}

static void insert_cells(const Term *term, Row *row, int64_t pos, int64_t count, uint32_t fill) {
    const int cols = term->cols;
    pos %= cols;
    if (pos != 0 && width_at(term, row, pos - 1) == 2) {
        row->cells[pos - 1] = fill;
    }
    if (count < cols - pos) {
        memmove(row->cells + pos + count, row->cells + pos, (size_t)(cols - pos - count) * sizeof(uint32_t));
        fill_cells(row->cells + pos, (int)count, fill);
    } else {
        fill_cells(row->cells + pos, (int)(cols - pos), fill);
    }
    if (width_at(term, row, cols - 1) == 2) {
        row->cells[cols - 1] = fill;
    }
}

static void delete_cells(const Term *term, Row *row, int64_t pos, int64_t count, uint32_t fill) {
    const int cols = term->cols;
    pos %= cols;
    if (count < cols - pos) {
        memmove(row->cells + pos, row->cells + pos + count, (size_t)(cols - pos - count) * sizeof(uint32_t));
        fill_cells(row->cells + cols - count, (int)count, fill);
    } else {
        fill_cells(row->cells + pos, (int)(cols - pos), fill);
    }
    if (pos != 0 && width_at(term, row, pos - 1) == 2) {
        row->cells[pos - 1] = fill;
    }
    if ((row->cells[pos] & (CELL_WIDTH_MASK | CELL_CONTENT)) == 0) {
        row->cells[pos] = fill;
    }
}

static void replace_cells(const Term *term, Row *row, int64_t start, int64_t end, bool respect_protected) {
    const int cols = term->cols;
    if (start != 0 && width_at(term, row, start - 1) == 2 &&
        !(respect_protected && (cell_at(term, row, start - 1) & CELL_PROTECTED) != 0)) {
        set_cell(term, row, start - 1, CELL_NULL);
    }
    if (end < cols && width_at(term, row, end - 1) == 2 &&
        !(respect_protected && (cell_at(term, row, end) & CELL_PROTECTED) != 0)) {
        set_cell(term, row, end, CELL_NULL);
    }
    for (int64_t at = start; at < end && at < cols; at++) {
        if (!respect_protected || (row->cells[at] & CELL_PROTECTED) == 0) {
            row->cells[at] = CELL_NULL;
        }
    }
}

static size_t row_text_bound(const Term *term, const Row *row) {
    return (size_t)term->cols * 4 + row->pool_len + 1;
}

// The row's text without the cells after its last character; a cell nothing was written to inside it is a space.
static size_t row_text(const Term *term, const Row *row, uint8_t *text) {
    const int last = last_content(row->cells, term->cols);
    if (last < 0) {
        return 0;
    }
    const int end = last + (int)width_at(term, row, last);
    size_t length = 0;
    int at = 0;
#if SIMD_X86
    if (simd_avx2()) {
        length = narrow_avx2(text, row->cells, (size_t)(end < term->cols ? end : term->cols));
        at = (int)length;
    }
#endif
    while (at < end) {
        const uint32_t cell = row->cells[at];
        const uint32_t cp = cell & CELL_CP;
        if ((cell & CELL_COMBINED) != 0) {
            const uint32_t held = pool_entry_length(row, cp * 4);
            memcpy(text + length, row->pool + cp * 4 + 4, held);
            length += held;
        } else if (cp < 0x80) {
            text[length++] = cp == 0 ? ' ' : (uint8_t)cp;
        } else {
            length += put_utf8(text + length, cp);
        }
        const uint32_t width = (cell & CELL_WIDTH_MASK) >> CELL_WIDTH_SHIFT;
        at += width == 0 ? 1 : (int)width;
    }
    return length;
}

// ---------------------------------------------------------------------------------------------------------------------
// The history: finished lines, newline included, oldest first

static void history_clear(History *history) {
    while (history->head != NULL) {
        Chunk *next = history->head->next;
        if (history->spare == NULL && history->head->cap == CHUNK_BYTES) {
            history->spare = history->head;
        } else {
            free(history->head);
        }
        history->head = next;
    }
    history->tail = NULL;
    history->lines = 0;
    history->blank_tail = 0;
}

static void history_drop_oldest(History *history) {
    Chunk *chunk = history->head;
    const uint8_t *from = chunk->data + chunk->start;
    const uint8_t *newline = memchr(from, '\n', chunk->end - chunk->start);
    chunk->start += (uint32_t)(newline - from) + 1;
    chunk->lines--;
    history->lines--;
    if (history->blank_tail > history->lines) {
        history->blank_tail = history->lines;
    }
    if (chunk->lines != 0) {
        return;
    }
    if (chunk->next == NULL) {
        chunk->start = chunk->end = 0;
        return;
    }
    history->head = chunk->next;
    if (history->spare == NULL && chunk->cap == CHUNK_BYTES) {
        history->spare = chunk;
    } else {
        free(chunk);
    }
}

static uint8_t *history_reserve(History *history, size_t need) {
    Chunk *tail = history->tail;
    if (tail != NULL && tail->cap - tail->end >= need) {
        return tail->data + tail->end;
    }
    const uint32_t cap = need > CHUNK_BYTES ? (uint32_t)need : CHUNK_BYTES;
    Chunk *chunk = NULL;
    if (cap == CHUNK_BYTES && history->spare != NULL) {
        chunk = history->spare;
        history->spare = NULL;
    } else {
        chunk = vt_alloc(NULL, sizeof(Chunk) + cap);
    }
    *chunk = (Chunk){.cap = cap};
    if (tail == NULL) {
        history->head = chunk;
    } else if (tail->lines == 0) {
        // An emptied chunk too short for this line: nothing in it to keep.
        history->head = chunk;
        free(tail);
    } else {
        tail->next = chunk;
    }
    history->tail = chunk;
    return chunk->data;
}

static void history_push(Term *term, const Row *row) {
    History *history = &term->history;
    if (history->limit == 0) {
        return;
    }
    if (history->lines == history->limit) {
        history_drop_oldest(history);
    }
    uint8_t *text = history_reserve(history, row_text_bound(term, row));
    const size_t length = row_text(term, row, text);
    text[length] = '\n';
    history->tail->end += (uint32_t)length + 1;
    history->tail->lines++;
    history->lines++;
    history->blank_tail = length == 0 ? history->blank_tail + 1 : 0;
    term->unsettled++;
    // The line the settled part ends with is gone from the history: where that part ends is no longer known.
    if (term->unsettled >= history->lines) {
        term->settled = false;
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Screens

static void screen_tabs_reset(const Term *term, Screen *screen) {
    memset(screen->tabs, 0, (size_t)term->cols);
    for (int at = 0; at < term->cols; at += 8) {
        screen->tabs[at] = 1;
    }
}

static void screen_home(const Term *term, Screen *screen) {
    screen->x = 0;
    screen->y = 0;
    screen->top = 0;
    screen->bottom = term->rows - 1;
    screen_tabs_reset(term, screen);
}

static void screen_blank(const Term *term, Screen *screen) {
    for (int y = 0; y < term->rows; y++) {
        row_clear(term, screen->row[y], false);
    }
}

static void screen_reset(const Term *term, Screen *screen) {
    screen_home(term, screen);
    screen->saved_x = 0;
    screen->saved_y = 0;
    screen->saved_protected = 0;
    screen->saved_charset = NULL;
}

static void screen_init(const Term *term, Screen *screen) {
    const size_t rows = (size_t)term->rows, cols = (size_t)term->cols;
    screen->cells = vt_alloc(NULL, rows * cols * sizeof(uint32_t));
    screen->rows = vt_alloc(NULL, rows * sizeof(Row));
    screen->row = vt_alloc(NULL, rows * sizeof(Row *));
    screen->tabs = vt_alloc(NULL, cols);
    for (size_t y = 0; y < rows; y++) {
        screen->rows[y] = (Row){.cells = screen->cells + y * cols};
        screen->row[y] = &screen->rows[y];
    }
    screen_reset(term, screen);
    screen_blank(term, screen);
}

static void screen_free(const Term *term, Screen *screen) {
    for (int y = 0; y < term->rows; y++) {
        free(screen->rows[y].pool);
    }
    free(screen->rows);
    free(screen->row);
    free(screen->cells);
    free(screen->tabs);
}

static inline Row *cursor_row(const Term *term) { return term->screen->row[term->screen->y]; }

// Lines `count` rows of the region up (their text lost) or down, blank rows taking their place.
static void region_up(const Term *term, int top, int bottom, int64_t count) {
    Row **row = term->screen->row;
    const int height = bottom - top + 1;
    const int moved = count < height ? (int)count : height;
    for (int turn = 0; turn < moved; turn++) {
        Row *gone = row[top];
        memmove(row + top, row + top + 1, (size_t)(height - 1) * sizeof(Row *));
        row[bottom] = gone;
        row_clear(term, gone, false);
    }
}

static void region_down(const Term *term, int top, int bottom, int64_t count) {
    Row **row = term->screen->row;
    const int height = bottom - top + 1;
    const int moved = count < height ? (int)count : height;
    for (int turn = 0; turn < moved; turn++) {
        Row *gone = row[bottom];
        memmove(row + top + 1, row + top, (size_t)(height - 1) * sizeof(Row *));
        row[top] = gone;
        row_clear(term, gone, false);
    }
}

// One line up inside the scroll region; a line leaving the top of the normal screen goes to the history.
static void scroll(Term *term, bool wrapped) {
    Screen *screen = term->screen;
    if (screen->top == 0 && screen == &term->normal) {
        history_push(term, screen->row[0]);
    }
    region_up(term, screen->top, screen->bottom, 1);
    screen->row[screen->bottom]->wrapped = wrapped;
}

static void restrict_cursor(const Term *term, int64_t max_col) {
    Screen *screen = term->screen;
    screen->x = screen->x < 0 ? 0 : screen->x > max_col ? max_col : screen->x;
    const int low = term->origin ? screen->top : 0;
    const int high = term->origin ? screen->bottom : term->rows - 1;
    screen->y = screen->y < low ? low : screen->y;
    screen->y = screen->y > high ? high : screen->y;
}

static void set_cursor(const Term *term, int64_t x, int64_t y) {
    Screen *screen = term->screen;
    if (term->origin) {
        y += screen->top;
    }
    screen->x = x;
    screen->y = (int)(y < 0 ? 0 : y > term->rows ? term->rows : y);
    restrict_cursor(term, term->cols - 1);
}

static void move_cursor(const Term *term, int64_t x, int64_t y) {
    restrict_cursor(term, term->cols - 1);
    set_cursor(term, term->screen->x + x, term->screen->y + y);
}

static void save_cursor(Term *term) {
    Screen *screen = term->screen;
    screen->saved_x = screen->x;
    screen->saved_y = screen->y + (screen == &term->normal ? (int64_t)term->history.lines : 0);
    screen->saved_protected = term->protected_bit;
    screen->saved_charset = term->charset;
}

static void restore_cursor(Term *term) {
    Screen *screen = term->screen;
    const int64_t y = screen->saved_y - (screen == &term->normal ? (int64_t)term->history.lines : 0);
    screen->x = screen->saved_x;
    screen->y = (int)(y < 0 ? 0 : y > term->rows ? term->rows : y);
    term->protected_bit = screen->saved_protected;
    term->charset = screen->saved_charset;
    restrict_cursor(term, term->cols - 1);
}

static void enter_alternate(Term *term) {
    if (term->screen == &term->alternate) {
        return;
    }
    if (term->alternate.cells == NULL) {
        screen_init(term, &term->alternate);
    } else {
        screen_blank(term, &term->alternate);
    }
    term->alternate.x = term->normal.x;
    term->alternate.y = term->normal.y;
    term->screen = &term->alternate;
}

static void leave_alternate(Term *term) {
    if (term->screen == &term->normal) {
        return;
    }
    term->normal.x = term->alternate.x;
    term->normal.y = term->alternate.y;
    screen_home(term, &term->alternate);
    term->screen = &term->normal;
}

static void set_charset_level(Term *term, int level) {
    term->charset_level = level;
    term->charset = term->charsets[level];
}

static void set_charset(Term *term, int level, const uint16_t *charset) {
    term->charsets[level] = charset;
    if (term->charset_level == level) {
        term->charset = charset;
    }
}

static void reset_modes(Term *term) {
    term->wraparound = true;
    term->reverse_wraparound = false;
    term->origin = false;
    term->insert = false;
    term->protected_bit = 0;
    memset(term->charsets, 0, sizeof term->charsets);
    term->charset = NULL;
    term->charset_level = 0;
}

// ---------------------------------------------------------------------------------------------------------------------
// Printing

static Row *wrap_to_next_line(Term *term) {
    Screen *screen = term->screen;
    screen->x = 0;
    screen->y++;
    if (screen->y == screen->bottom + 1) {
        screen->y--;
        scroll(term, true);
    } else {
        if (screen->y >= term->rows) {
            screen->y = term->rows - 1;
        }
        screen->row[screen->y]->wrapped = true;
    }
    return screen->row[screen->y];
}

// A run written over one half of a wide character leaves the other half standing alone: made an empty cell.
static inline void mend_before(const Term *term, Row *row, int64_t x) {
    if (x != 0 && width_at(term, row, x - 1) == 2) {
        set_cell(term, row, x - 1, CELL_NULL | term->protected_bit);
    }
}

static inline void mend_after(const Term *term, Row *row, int64_t x) {
    if (x < term->cols && (row->cells[x] & (CELL_WIDTH_MASK | CELL_CONTENT)) == 0) {
        row->cells[x] = CELL_NULL | term->protected_bit;
    }
}

static void print(Term *term, const uint32_t *text, size_t length) {
    Screen *screen = term->screen;
    const int cols = term->cols;
    const uint32_t empty = CELL_NULL | term->protected_bit;
    Row *row = cursor_row(term);
    if (length == 0) {
        return;
    }
    mend_before(term, row, screen->x);
    uint32_t join = term->join;
    for (size_t at = 0; at < length; at++) {
        uint32_t cp = text[at];
        if (cp < 127 && term->charset != NULL) {
            cp = charset_map(term->charset, cp);
        }
        uint32_t width = (uint32_t)char_width(cp);
        uint32_t old_width = 0;
        bool joined = false;
        if (width == 0 && join >> 1 != 0) {
            joined = true;
            old_width = join >> 1;
            width = old_width; // a mark takes its base's width and adds no column, so it never wraps
        }
        join = width << 1 | (joined ? 1u : 0u);
        if (screen->x + width - old_width > cols) {
            if (term->wraparound) {
                for (int64_t x = screen->x; x < cols; x++) {
                    row->cells[x] = empty; // no room for a wide character in the last column
                }
                row = wrap_to_next_line(term);
            } else {
                screen->x = cols - 1;
                if (width == 2) {
                    continue;
                }
            }
        }
        if (joined && screen->x != 0) {
            add_to_cell(term, row, screen->x - (width_at(term, row, screen->x - 1) != 0 ? 1 : 2), cp, width);
            continue;
        }
        if (term->insert) {
            insert_cells(term, row, screen->x, width - old_width, empty);
        }
        set_cell(term, row, screen->x++, cp | width << CELL_WIDTH_SHIFT | term->protected_bit);
        for (uint32_t extra = 1; extra < width; extra++) {
            set_cell(term, row, screen->x++, term->protected_bit);
        }
    }
    term->join = join;
    mend_after(term, row, screen->x);
}

// The same for printable ASCII with no character set and no insert mode: whole stretches of a row at once.
static void print_ascii(Term *term, const uint8_t *text, size_t length) {
    Screen *screen = term->screen;
    const int cols = term->cols;
    Row *row = cursor_row(term);
    mend_before(term, row, screen->x);
    while (length > 0) {
        if (screen->x >= cols) {
            if (term->wraparound) {
                row = wrap_to_next_line(term);
            } else {
                screen->x = cols - 1;
                text += length - 1; // each overwrites the last column in turn
                length = 1;
            }
        }
        const size_t room = (size_t)(cols - screen->x);
        const size_t taken = length < room ? length : room;
        widen(row->cells + screen->x, text, taken, CELL_NARROW | term->protected_bit);
        screen->x += (int64_t)taken;
        text += taken;
        length -= taken;
        if (!term->wraparound && length > 0) {
            text += length - 1;
            length = 1;
        }
    }
    term->join = 1u << 1;
    mend_after(term, row, screen->x);
}

static void print_bytes(Term *term, const uint8_t *text, size_t length) {
    if (term->charset == NULL && !term->insert) {
        print_ascii(term, text, length);
        return;
    }
    uint32_t batch[PRINT_BATCH];
    while (length > 0) {
        const size_t taken = length < PRINT_BATCH ? length : PRINT_BATCH;
        widen(batch, text, taken, 0);
        print(term, batch, taken);
        text += taken;
        length -= taken;
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Control characters and escape sequences

static void line_feed(Term *term) {
    Screen *screen = term->screen;
    if (term->convert_eol) {
        screen->x = 0;
    }
    screen->y++;
    if (screen->y == screen->bottom + 1) {
        screen->y--;
        scroll(term, false);
    } else if (screen->y >= term->rows) {
        screen->y = term->rows - 1;
    } else {
        cursor_row(term)->wrapped = false;
    }
    if (screen->x >= term->cols) {
        screen->x--;
    }
}

static void index_down(Term *term) {
    Screen *screen = term->screen;
    restrict_cursor(term, term->cols - 1);
    screen->y++;
    if (screen->y == screen->bottom + 1) {
        screen->y--;
        scroll(term, false);
    } else if (screen->y >= term->rows) {
        screen->y = term->rows - 1;
    }
    restrict_cursor(term, term->cols - 1);
}

static void reverse_index(Term *term) {
    Screen *screen = term->screen;
    restrict_cursor(term, term->cols - 1);
    if (screen->y == screen->top) {
        region_down(term, screen->top, screen->bottom, 1);
    } else {
        screen->y--;
        restrict_cursor(term, term->cols - 1);
    }
}

static void backspace(Term *term) {
    Screen *screen = term->screen;
    if (!term->reverse_wraparound) {
        restrict_cursor(term, term->cols - 1);
        if (screen->x > 0) {
            screen->x--;
        }
        return;
    }
    restrict_cursor(term, term->cols);
    if (screen->x > 0) {
        screen->x--;
    } else if (screen->y > screen->top && screen->y <= screen->bottom && cursor_row(term)->wrapped) {
        cursor_row(term)->wrapped = false;
        screen->y--;
        screen->x = term->cols - 1;
        const uint32_t cell = cursor_row(term)->cells[screen->x];
        if ((cell & CELL_WIDTH_MASK) != 0 && (cell & CELL_CONTENT) == 0) {
            screen->x--;
        }
    }
    restrict_cursor(term, term->cols - 1);
}

static void next_tab(const Term *term, int64_t count) {
    Screen *screen = term->screen;
    for (; count > 0 && screen->x < term->cols; count--) {
        int64_t x = screen->x + 1;
        while (x < term->cols && screen->tabs[x] == 0) {
            x++;
        }
        if (x >= term->cols) {
            screen->x = term->cols - 1;
            return;
        }
        screen->x = x;
    }
}

static void previous_tab(const Term *term, int64_t count) {
    Screen *screen = term->screen;
    if (screen->x >= term->cols) {
        return;
    }
    for (; count > 0 && screen->x > 0; count--) {
        int64_t x = screen->x - 1;
        while (x > 0 && screen->tabs[x] == 0) {
            x--;
        }
        screen->x = x;
    }
}

static void set_tab(const Term *term) {
    if (term->screen->x < term->cols) {
        term->screen->tabs[term->screen->x] = 1;
    }
}

static void erase_row(const Term *term, int y, bool respect_protected) {
    Row *row = term->screen->row[y];
    if (respect_protected) {
        replace_cells(term, row, 0, term->cols, true);
        row->wrapped = false;
    } else {
        row_clear(term, row, false);
    }
}

static void erase_in_display(Term *term, int32_t what, bool respect_protected) {
    Screen *screen = term->screen;
    restrict_cursor(term, term->cols);
    const int y = screen->y;
    switch (what) {
        case 0:
            replace_cells(term, screen->row[y], screen->x, term->cols, respect_protected);
            if (screen->x == 0) {
                screen->row[y]->wrapped = false;
            }
            for (int below = y + 1; below < term->rows; below++) {
                erase_row(term, below, respect_protected);
            }
            break;
        case 1: {
            replace_cells(term, screen->row[y], 0, screen->x + 1, respect_protected);
            screen->row[y]->wrapped = false;
            // The emulator clears the mark of the line numbered y + 1 from the start of the history, not of the screen.
            const int64_t next = y + 1 - (screen == &term->normal ? (int64_t)term->history.lines : 0);
            if (screen->x + 1 >= term->cols && next >= 0 && next < term->rows) {
                screen->row[next]->wrapped = false;
            }
            for (int above = 0; above < y; above++) {
                erase_row(term, above, respect_protected);
            }
            break;
        }
        case 2:
            for (int row = 0; row < term->rows; row++) {
                erase_row(term, row, respect_protected);
            }
            break;
        case 3:
            if (screen == &term->normal) {
                history_clear(&term->history);
                term->settled = false;
                term->unsettled = 0;
            }
            break;
        default: break;
    }
}

static void erase_in_line(Term *term, int32_t what, bool respect_protected) {
    Screen *screen = term->screen;
    restrict_cursor(term, term->cols);
    Row *row = cursor_row(term);
    switch (what) {
        case 0:
            replace_cells(term, row, screen->x, term->cols, respect_protected);
            if (screen->x == 0) {
                row->wrapped = false;
            }
            break;
        case 1: replace_cells(term, row, 0, screen->x + 1, respect_protected); break;
        case 2:
            replace_cells(term, row, 0, term->cols, respect_protected);
            row->wrapped = false;
            break;
        default: break;
    }
}

static bool in_region(const Screen *screen) { return screen->y >= screen->top && screen->y <= screen->bottom; }

static void columns_in_region(const Term *term, int64_t at, int64_t count, bool insert) {
    Screen *screen = term->screen;
    if (!in_region(screen)) {
        return;
    }
    for (int y = screen->top; y <= screen->bottom; y++) {
        if (insert) {
            insert_cells(term, screen->row[y], at, count, CELL_NULL);
        } else {
            delete_cells(term, screen->row[y], at, count, CELL_NULL);
        }
        screen->row[y]->wrapped = false;
    }
}

// REP: the character just printed, again. The same screen comes of any count past what fills the screen and the history.
static void repeat_character(Term *term, int64_t count) {
    if (term->join == 0) {
        return;
    }
    const Row *row = cursor_row(term);
    const uint32_t cell = cell_at(term, row, term->screen->x - (int64_t)(term->join >> 1));
    uint32_t batch[PRINT_BATCH];
    size_t length = 0;
    if ((cell & CELL_COMBINED) != 0) {
        const uint32_t held = pool_entry_length(row, (cell & CELL_CP) * 4);
        const uint8_t *from = row->pool + (cell & CELL_CP) * 4 + 4;
        const uint8_t *end = from + held;
        while (from < end && length < PRINT_BATCH) {
            batch[length++] = get_utf8(&from);
        }
    } else if ((cell & CELL_CP) != 0) {
        batch[length++] = cell & CELL_CP;
    } else {
        return;
    }
    const int64_t most = (int64_t)term->cols * ((int64_t)term->rows + term->history.limit + 1);
    if (count > most) {
        count = most + count % term->cols;
    }
    if (length == 1) {
        uint32_t run[PRINT_BATCH];
        fill_cells(run, PRINT_BATCH, batch[0]);
        for (; count > 0; count -= PRINT_BATCH) {
            print(term, run, count < PRINT_BATCH ? (size_t)count : PRINT_BATCH);
        }
        return;
    }
    for (; count > 0; count--) {
        print(term, batch, length);
    }
}

static bool params_have_sub(const Params *params, int at) { return params->sub_end[at] > params->sub_start[at]; }

// How many parameters an extended colour (38, 48, 58) takes after its own.
static int color_params(const Params *params, int pos) {
    int64_t accu[6] = {0, 0, -1, 0, 0, 0};
    int space = 0, advance = 0;
    do {
        accu[advance + space] = params->value[pos + advance];
        if (params_have_sub(params, pos + advance)) {
            break;
        }
        if ((accu[1] == 5 && advance + space >= 2) || (accu[1] == 2 && advance + space >= 5)) {
            break;
        }
        if (accu[1] != 0) {
            space = 1;
        }
    } while (++advance + pos < params->count && advance + space < 6);
    return advance;
}

// Of all the attributes only the protection of characters touches the text, and only a reset (0) takes it off here.
static void select_graphics(Term *term) {
    const Params *params = &term->params;
    for (int at = 0; at < params->count; at++) {
        const int32_t value = params->value[at];
        if (value == 0) {
            term->protected_bit = 0;
        } else if (value == 38 || value == 48 || value == 58) {
            at += color_params(params, at);
        }
    }
}

static void set_private_mode(Term *term, int32_t mode, bool on) {
    switch (mode) {
        case 2:
            if (on) {
                for (int level = 0; level < 4; level++) {
                    set_charset(term, level, NULL);
                }
            }
            break;
        case 6:
            term->origin = on;
            set_cursor(term, 0, 0);
            break;
        case 7: term->wraparound = on; break;
        case 45: term->reverse_wraparound = on; break;
        case 1048:
            if (on) {
                save_cursor(term);
            } else {
                restore_cursor(term);
            }
            break;
        case 1049:
        case 47:
        case 1047:
            if (on) {
                if (mode == 1049) {
                    save_cursor(term);
                }
                enter_alternate(term);
            } else {
                leave_alternate(term);
                if (mode == 1049) {
                    restore_cursor(term);
                }
            }
            break;
        default: break;
    }
}

static void set_scroll_region(Term *term) {
    const Params *params = &term->params;
    const int32_t top = params->value[0] == 0 ? 1 : params->value[0];
    int32_t bottom = params->count < 2 ? 0 : params->value[1];
    if (bottom > term->rows || bottom == 0) {
        bottom = term->rows;
    }
    if (bottom > top) {
        term->screen->top = top - 1;
        term->screen->bottom = bottom - 1;
        set_cursor(term, 0, 0);
    }
}

#define CSI(prefix, intermediate, final) ((uint32_t)(prefix) << 16 | (uint32_t)(intermediate) << 8 | (uint32_t)(final))
#define CSI_PRIVATE(final) ((uint32_t)'?' << 8 | (uint32_t)(final))

static void dispatch_csi(Term *term, uint32_t function) {
    Screen *screen = term->screen;
    const Params *params = &term->params;
    const int32_t first = params->value[0];
    const int64_t count = first == 0 ? 1 : first;
    switch (function) {
        case 'm':
            if (term->protected_bit != 0) {
                select_graphics(term);
            }
            break;
        case '@':
            restrict_cursor(term, term->cols - 1);
            insert_cells(term, cursor_row(term), screen->x, count, CELL_NULL);
            break;
        case 'P':
            restrict_cursor(term, term->cols - 1);
            delete_cells(term, cursor_row(term), screen->x, count, CELL_NULL);
            break;
        case 'X':
            restrict_cursor(term, term->cols - 1);
            replace_cells(term, cursor_row(term), screen->x, screen->x + count, false);
            break;
        case CSI(0, ' ', '@'): columns_in_region(term, 0, count, false); break;
        case CSI(0, ' ', 'A'): columns_in_region(term, 0, count, true); break;
        case CSI(0, '\'', '}'): columns_in_region(term, screen->x, count, true); break;
        case CSI(0, '\'', '~'): columns_in_region(term, screen->x, count, false); break;
        case 'A':
        case 'F': {
            const int64_t room = screen->y - screen->top;
            move_cursor(term, 0, -(room >= 0 && room < count ? room : count));
            if (function == 'F') {
                screen->x = 0;
            }
            break;
        }
        case 'B':
        case 'E': {
            const int64_t room = screen->bottom - screen->y;
            move_cursor(term, 0, room >= 0 && room < count ? room : count);
            if (function == 'E') {
                screen->x = 0;
            }
            break;
        }
        case 'C':
        case 'a': move_cursor(term, count, 0); break;
        case 'D': move_cursor(term, -count, 0); break;
        case 'e': move_cursor(term, 0, count); break;
        case 'G':
        case '`': set_cursor(term, count - 1, screen->y); break;
        case 'd': set_cursor(term, screen->x, count - 1); break;
        case 'H':
        case 'f': {
            const int64_t column = params->count >= 2 && params->value[1] != 0 ? params->value[1] : 1;
            set_cursor(term, column - 1, count - 1);
            break;
        }
        case 'I': next_tab(term, count); break;
        case 'Z': previous_tab(term, count); break;
        case 'J': erase_in_display(term, first, false); break;
        case CSI_PRIVATE('J'): erase_in_display(term, first, true); break;
        case 'K': erase_in_line(term, first, false); break;
        case CSI_PRIVATE('K'): erase_in_line(term, first, true); break;
        case 'L':
        case 'M':
            restrict_cursor(term, term->cols - 1);
            if (in_region(screen)) {
                if (function == 'L') {
                    region_down(term, screen->y, screen->bottom, count);
                } else {
                    region_up(term, screen->y, screen->bottom, count);
                }
                screen->x = 0;
            }
            break;
        case 'S': region_up(term, screen->top, screen->bottom, count); break;
        case 'T': region_down(term, screen->top, screen->bottom, count); break;
        case 'b': repeat_character(term, count); break;
        case 'g':
            if (first == 0 && screen->x < term->cols) {
                screen->tabs[screen->x] = 0;
            } else if (first == 3) {
                memset(screen->tabs, 0, (size_t)term->cols);
            }
            break;
        case 'h':
        case 'l':
            for (int at = 0; at < params->count; at++) {
                if (params->value[at] == 4) {
                    term->insert = function == 'h';
                } else if (params->value[at] == 20) {
                    term->convert_eol = function == 'h';
                }
            }
            break;
        case CSI_PRIVATE('h'):
        case CSI_PRIVATE('l'):
            for (int at = 0; at < params->count; at++) {
                set_private_mode(term, params->value[at], function == CSI_PRIVATE('h'));
            }
            break;
        case 'r': set_scroll_region(term); break;
        case 's': save_cursor(term); break;
        case 'u': restore_cursor(term); break;
        case CSI(0, '!', 'p'): // DECSTR, a soft reset
            screen->top = 0;
            screen->bottom = term->rows - 1;
            reset_modes(term);
            screen->saved_x = 0;
            screen->saved_y = screen == &term->normal ? (int64_t)term->history.lines : 0;
            screen->saved_protected = 0;
            screen->saved_charset = NULL;
            break;
        case CSI(0, '"', 'q'):
            if (first == 1) {
                term->protected_bit = CELL_PROTECTED;
            } else if (first == 2 || first == 0) {
                term->protected_bit = 0;
            }
            break;
        default: break;
    }
}

static void full_reset(Term *term) {
    history_clear(&term->history);
    term->settled = false;
    term->unsettled = 0;
    term->screen = &term->normal;
    screen_reset(term, &term->normal);
    screen_blank(term, &term->normal);
    if (term->alternate.cells != NULL) {
        screen_reset(term, &term->alternate);
    }
    reset_modes(term);
}

static void alignment_pattern(Term *term) {
    set_cursor(term, 0, 0);
    for (int y = term->screen->y; y < term->rows; y++) {
        Row *row = term->screen->row[y];
        row_clear(term, row, false);
        fill_cells(row->cells, term->cols, 'E' | CELL_NARROW | term->protected_bit);
    }
    set_cursor(term, 0, 0);
}

static void dispatch_esc(Term *term, uint32_t function) {
    switch (function) {
        case '7': save_cursor(term); return;
        case '8': restore_cursor(term); return;
        case 'D': index_down(term); return;
        case 'E':
            term->screen->x = 0;
            index_down(term);
            return;
        case 'H': set_tab(term); return;
        case 'M': reverse_index(term); return;
        case 'c': full_reset(term); return;
        case 'n': case '}': set_charset_level(term, 2); return;
        case 'o': case '|': set_charset_level(term, 3); return;
        case '~': set_charset_level(term, 1); return;
        case '%' << 8 | '@':
        case '%' << 8 | 'G':
            set_charset_level(term, 0);
            set_charset(term, 0, NULL);
            return;
        case '#' << 8 | '8': alignment_pattern(term); return;
        default: break;
    }
    const uint16_t *charset;
    if (function >> 16 != 0 || !charset_named(function & 0xFF, &charset)) {
        return;
    }
    switch (function >> 8) {
        case '(': set_charset(term, 0, charset); break;
        case ')': case '-': set_charset(term, 1, charset); break;
        case '*': case '.': set_charset(term, 2, charset); break;
        case '+': set_charset(term, 3, charset); break;
        default: break;
    }
}

static void execute(Term *term, uint32_t code) {
    switch (code) {
        case '\n': case '\v': case '\f': line_feed(term); break;
        case '\r': term->screen->x = 0; break;
        case '\b': backspace(term); break;
        case '\t': next_tab(term, 1); break;
        case 0x0e: set_charset_level(term, 1); break;
        case 0x0f: set_charset_level(term, 0); break;
        case 0x84: index_down(term); break;
        case 0x85:
            term->screen->x = 0;
            index_down(term);
            break;
        case 0x88: set_tab(term); break;
        default: break;
    }
    term->join = 0;
}

// ---------------------------------------------------------------------------------------------------------------------
// The parser: Paul Williams' DEC-compatible state machine (vt100.net/emu/dec_ansi_parser) with xterm.js's transitions

enum {
    GROUND, ESCAPE, ESCAPE_INTERMEDIATE, CSI_ENTRY, CSI_PARAM, CSI_INTERMEDIATE, CSI_IGNORE, SOS_PM_APC_STRING, OSC_STRING,
    DCS_ENTRY, DCS_PARAM, DCS_IGNORE, DCS_INTERMEDIATE, DCS_PASSTHROUGH, STATES,
};
// Strings (window titles, colours, device settings) are dropped, so taking a character of one is ignoring it, and only
// their end acts.
enum { SKIP, PRINT, EXECUTE, CSI_DISPATCH, PARAM, COLLECT, ESC_DISPATCH, CLEAR, STRING_END };

#define BEYOND_ASCII 0xA0u // every code point from here on takes the same transitions

static uint8_t transitions[STATES][BEYOND_ASCII + 1];

static void on(int state, uint32_t first, uint32_t last, int action, int next) {
    for (uint32_t code = first; code <= last; code++) {
        transitions[state][code] = (uint8_t)(action << 4 | next);
    }
}

static void on_controls(int state, int action, int next) {
    on(state, 0x00, 0x17, action, next);
    on(state, 0x19, 0x19, action, next);
    on(state, 0x1c, 0x1f, action, next);
}

static void transitions_fill(void) {
    memset(transitions, SKIP << 4 | GROUND, sizeof transitions);
    for (int state = GROUND; state < STATES; state++) {
        on(state, 0x18, 0x18, EXECUTE, GROUND);
        on(state, 0x1a, 0x1a, EXECUTE, GROUND);
        on(state, 0x80, 0x97, EXECUTE, GROUND);
        on(state, 0x99, 0x9a, EXECUTE, GROUND);
        on(state, 0x9c, 0x9c, SKIP, GROUND);
        on(state, 0x1b, 0x1b, CLEAR, ESCAPE);
        on(state, 0x9d, 0x9d, SKIP, OSC_STRING);
        on(state, 0x98, 0x98, SKIP, SOS_PM_APC_STRING);
        on(state, 0x9e, 0x9f, SKIP, SOS_PM_APC_STRING);
        on(state, 0x9b, 0x9b, CLEAR, CSI_ENTRY);
        on(state, 0x90, 0x90, CLEAR, DCS_ENTRY);
    }
    on(GROUND, 0x20, 0x7e, PRINT, GROUND);
    on(GROUND, BEYOND_ASCII, BEYOND_ASCII, PRINT, GROUND);
    on_controls(GROUND, EXECUTE, GROUND);

    on_controls(ESCAPE, EXECUTE, ESCAPE);
    on(ESCAPE, 0x7f, 0x7f, SKIP, ESCAPE);
    on(ESCAPE, 0x20, 0x2f, COLLECT, ESCAPE_INTERMEDIATE);
    on(ESCAPE, 0x30, 0x7e, ESC_DISPATCH, GROUND);
    on(ESCAPE, 'P', 'P', CLEAR, DCS_ENTRY);
    on(ESCAPE, 'X', 'X', SKIP, SOS_PM_APC_STRING);
    on(ESCAPE, '[', '[', CLEAR, CSI_ENTRY);
    on(ESCAPE, ']', ']', SKIP, OSC_STRING);
    on(ESCAPE, '^', '_', SKIP, SOS_PM_APC_STRING);

    on_controls(ESCAPE_INTERMEDIATE, EXECUTE, ESCAPE_INTERMEDIATE);
    on(ESCAPE_INTERMEDIATE, 0x7f, 0x7f, SKIP, ESCAPE_INTERMEDIATE);
    on(ESCAPE_INTERMEDIATE, 0x20, 0x2f, COLLECT, ESCAPE_INTERMEDIATE);
    on(ESCAPE_INTERMEDIATE, 0x30, 0x7e, ESC_DISPATCH, GROUND);

    on_controls(CSI_ENTRY, EXECUTE, CSI_ENTRY);
    on(CSI_ENTRY, 0x7f, 0x7f, SKIP, CSI_ENTRY);
    on(CSI_ENTRY, 0x20, 0x2f, COLLECT, CSI_INTERMEDIATE);
    on(CSI_ENTRY, 0x30, 0x3b, PARAM, CSI_PARAM);
    on(CSI_ENTRY, 0x3c, 0x3f, COLLECT, CSI_PARAM);
    on(CSI_ENTRY, 0x40, 0x7e, CSI_DISPATCH, GROUND);

    on_controls(CSI_PARAM, EXECUTE, CSI_PARAM);
    on(CSI_PARAM, 0x7f, 0x7f, SKIP, CSI_PARAM);
    on(CSI_PARAM, 0x20, 0x2f, COLLECT, CSI_INTERMEDIATE);
    on(CSI_PARAM, 0x30, 0x3b, PARAM, CSI_PARAM);
    on(CSI_PARAM, 0x3c, 0x3f, SKIP, CSI_IGNORE);
    on(CSI_PARAM, 0x40, 0x7e, CSI_DISPATCH, GROUND);

    on_controls(CSI_INTERMEDIATE, EXECUTE, CSI_INTERMEDIATE);
    on(CSI_INTERMEDIATE, 0x7f, 0x7f, SKIP, CSI_INTERMEDIATE);
    on(CSI_INTERMEDIATE, 0x20, 0x2f, COLLECT, CSI_INTERMEDIATE);
    on(CSI_INTERMEDIATE, 0x30, 0x3f, SKIP, CSI_IGNORE);
    on(CSI_INTERMEDIATE, 0x40, 0x7e, CSI_DISPATCH, GROUND);

    on_controls(CSI_IGNORE, EXECUTE, CSI_IGNORE);
    on(CSI_IGNORE, 0x20, 0x3f, SKIP, CSI_IGNORE);
    on(CSI_IGNORE, 0x7f, 0x7f, SKIP, CSI_IGNORE);
    on(CSI_IGNORE, BEYOND_ASCII, BEYOND_ASCII, SKIP, CSI_IGNORE);
    on(CSI_IGNORE, 0x40, 0x7e, SKIP, GROUND);

    on_controls(SOS_PM_APC_STRING, SKIP, SOS_PM_APC_STRING);
    on(SOS_PM_APC_STRING, 0x20, 0x7f, SKIP, SOS_PM_APC_STRING);

    on_controls(OSC_STRING, SKIP, OSC_STRING);
    on(OSC_STRING, 0x20, 0x7f, SKIP, OSC_STRING);
    on(OSC_STRING, BEYOND_ASCII, BEYOND_ASCII, SKIP, OSC_STRING);
    on(OSC_STRING, 0x07, 0x07, STRING_END, GROUND);
    on(OSC_STRING, 0x18, 0x18, STRING_END, GROUND);
    on(OSC_STRING, 0x1a, 0x1a, STRING_END, GROUND);
    on(OSC_STRING, 0x1b, 0x1b, STRING_END, ESCAPE);
    on(OSC_STRING, 0x9c, 0x9c, STRING_END, GROUND);

    static const uint8_t dcs_open[] = {DCS_ENTRY, DCS_PARAM, DCS_INTERMEDIATE};
    for (size_t at = 0; at < sizeof dcs_open; at++) {
        const int state = dcs_open[at];
        on_controls(state, SKIP, state);
        on(state, 0x7f, 0x7f, SKIP, state);
        on(state, 0x20, 0x2f, COLLECT, DCS_INTERMEDIATE);
        on(state, 0x40, 0x7e, SKIP, DCS_PASSTHROUGH);
    }
    on(DCS_ENTRY, 0x30, 0x3b, PARAM, DCS_PARAM);
    on(DCS_ENTRY, 0x3c, 0x3f, COLLECT, DCS_PARAM);
    on(DCS_PARAM, 0x30, 0x3b, PARAM, DCS_PARAM);
    on(DCS_PARAM, 0x3c, 0x3f, SKIP, DCS_IGNORE);
    on(DCS_INTERMEDIATE, 0x30, 0x3f, SKIP, DCS_IGNORE);

    on_controls(DCS_IGNORE, SKIP, DCS_IGNORE);
    on(DCS_IGNORE, 0x20, 0x7f, SKIP, DCS_IGNORE);
    on(DCS_IGNORE, BEYOND_ASCII, BEYOND_ASCII, SKIP, DCS_IGNORE);

    on_controls(DCS_PASSTHROUGH, SKIP, DCS_PASSTHROUGH);
    on(DCS_PASSTHROUGH, 0x20, 0x7f, SKIP, DCS_PASSTHROUGH);
    on(DCS_PASSTHROUGH, BEYOND_ASCII, BEYOND_ASCII, SKIP, DCS_PASSTHROUGH);
    on(DCS_PASSTHROUGH, 0x18, 0x18, STRING_END, GROUND);
    on(DCS_PASSTHROUGH, 0x1a, 0x1a, STRING_END, GROUND);
    on(DCS_PASSTHROUGH, 0x1b, 0x1b, STRING_END, ESCAPE);
    on(DCS_PASSTHROUGH, 0x9c, 0x9c, STRING_END, GROUND);
}

static void params_add(Params *params) {
    params->digit_is_sub = false;
    if (params->count >= MAX_PARAMS) {
        params->reject_digits = true;
        return;
    }
    params->sub_start[params->count] = params->sub_end[params->count] = (uint8_t)params->sub_count;
    params->value[params->count++] = 0;
}

static void params_reset(Term *term) {
    Params *params = &term->params;
    params->count = 0;
    params->sub_count = 0;
    params->reject_digits = params->reject_sub_digits = params->digit_is_sub = false;
    params_add(params);
    term->collect = 0;
}

static void params_put(Params *params, uint32_t code) {
    if (code == ';') {
        params_add(params);
        return;
    }
    if (code == ':') {
        params->digit_is_sub = true;
        if (params->reject_digits || params->sub_count >= MAX_PARAMS) {
            params->reject_sub_digits = true;
            return;
        }
        params->sub[params->sub_count++] = -1;
        params->sub_end[params->count - 1]++;
        return;
    }
    if (params->reject_digits || (params->digit_is_sub && (params->reject_sub_digits || params->sub_count == 0))) {
        return;
    }
    int32_t *value = params->digit_is_sub ? &params->sub[params->sub_count - 1] : &params->value[params->count - 1];
    const int64_t next = *value < 0 ? (int64_t)(code - '0') : (int64_t)*value * 10 + (code - '0');
    *value = next > INT32_MAX ? INT32_MAX : (int32_t)next;
}

static void parse(Term *term, uint32_t cp) {
    const uint8_t transition = transitions[term->state][cp < BEYOND_ASCII ? cp : BEYOND_ASCII];
    switch (transition >> 4) {
        case PRINT: print(term, &cp, 1); break;
        case EXECUTE: execute(term, cp); break;
        case CSI_DISPATCH:
            dispatch_csi(term, term->collect << 8 | cp);
            term->join = 0;
            break;
        case PARAM: params_put(&term->params, cp); break;
        case COLLECT: term->collect = term->collect << 8 | cp; break;
        case ESC_DISPATCH:
            dispatch_esc(term, term->collect << 8 | cp);
            term->join = 0;
            break;
        case CLEAR: params_reset(term); break;
        case STRING_END:
            params_reset(term);
            term->join = 0;
            break;
        default: break;
    }
    term->state = transition & 0x0F;
}

// The window title of tmux and oh-my-zsh, ESC k <title> ST or BEL: no emulator sequence, which would print the title. An
// ESC is held until the character after it says which it is.
static void unescape(Term *term, uint32_t cp) {
    if (term->escape_pending) {
        term->escape_pending = 0;
        if (term->in_title) {
            term->in_title = cp != '\\';
            return;
        }
        if (cp == 'k') {
            term->in_title = 1;
            return;
        }
        parse(term, 0x1b);
    }
    if (cp == 0x1b) {
        term->escape_pending = 1;
    } else if (term->in_title) {
        term->in_title = cp != 0x07;
    } else if (cp != 0xFEFF) {
        parse(term, cp);
    }
}

// One byte of input. A malformed sequence is one replacement character per longest valid beginning, as WHATWG says.
static void take_byte(Term *term, uint8_t byte) {
    if (term->utf8_need != 0) {
        if (byte < term->utf8_low || byte > term->utf8_high) {
            term->utf8_need = 0;
            unescape(term, 0xFFFD);
        } else {
            term->utf8_cp = term->utf8_cp << 6 | (byte & 0x3F);
            term->utf8_low = 0x80;
            term->utf8_high = 0xBF;
            if (--term->utf8_need == 0) {
                unescape(term, term->utf8_cp);
            }
            return;
        }
    }
    if (byte < 0x80) {
        unescape(term, byte);
        return;
    }
    if (byte < 0xC2 || byte > 0xF4) {
        unescape(term, 0xFFFD);
        return;
    }
    term->utf8_low = byte == 0xE0 ? 0xA0 : byte == 0xF0 ? 0x90 : 0x80;
    term->utf8_high = byte == 0xED ? 0x9F : byte == 0xF4 ? 0x8F : 0xBF;
    term->utf8_need = byte < 0xE0 ? 1 : byte < 0xF0 ? 2 : 3;
    term->utf8_cp = byte & (byte < 0xE0 ? 0x1Fu : byte < 0xF0 ? 0x0Fu : 0x07u);
}

// A whole CSI sequence in one go. 0 when it is not all there or not of the usual shape, for the parser to take.
static size_t take_csi(Term *term, const uint8_t *text, const uint8_t *end) {
    if (end - text < 3 || text[1] != '[') {
        return 0;
    }
    const uint8_t *at = text + 2;
    if (term->protected_bit == 0) {
        // Colours, which is most of what output has: nothing to do but pass them.
        while (at < end && *at >= '0' && *at <= ';') {
            at++;
        }
        if (at == end) {
            return 0;
        }
        if (*at == 'm') {
            term->join = 0;
            return (size_t)(at + 1 - text);
        }
        at = text + 2;
    }
    params_reset(term);
    if (*at >= '<' && *at <= '?') {
        term->collect = *at++;
    }
    while (at < end && *at >= '0' && *at <= ';') {
        params_put(&term->params, *at++);
    }
    if (at == end || *at < 0x40 || *at > 0x7e) {
        return 0;
    }
    dispatch_csi(term, term->collect << 8 | *at);
    term->join = 0;
    return (size_t)(at + 1 - text);
}

// Printable characters from past ASCII on, whole ones only; 0 leaves the byte to take_byte.
static size_t take_unicode(Term *term, const uint8_t *text, const uint8_t *end) {
    uint32_t batch[PRINT_BATCH];
    size_t length = 0;
    const uint8_t *at = text;
    while (at < end && length < PRINT_BATCH) {
        const uint8_t lead = *at;
        uint32_t cp;
        size_t size;
        if (lead < 0x80) {
            if (lead < 0x20 || lead == 0x7f) {
                break;
            }
            cp = lead;
            size = 1;
        } else if (lead >= 0xC2 && lead < 0xE0 && end - at >= 2 && (at[1] & 0xC0) == 0x80) {
            cp = (uint32_t)(lead & 0x1F) << 6 | (at[1] & 0x3F);
            size = 2;
        } else if (lead >= 0xE0 && lead < 0xF0 && end - at >= 3 && (at[1] & 0xC0) == 0x80 && (at[2] & 0xC0) == 0x80) {
            cp = (uint32_t)(lead & 0x0F) << 12 | (uint32_t)(at[1] & 0x3F) << 6 | (at[2] & 0x3F);
            size = 3;
            if (cp < 0x800 || (cp >= 0xD800 && cp < 0xE000)) {
                break;
            }
        } else if (lead >= 0xF0 && lead < 0xF5 && end - at >= 4 && (at[1] & 0xC0) == 0x80 && (at[2] & 0xC0) == 0x80 &&
                   (at[3] & 0xC0) == 0x80) {
            cp = (uint32_t)(lead & 0x07) << 18 | (uint32_t)(at[1] & 0x3F) << 12 | (uint32_t)(at[2] & 0x3F) << 6 | (at[3] & 0x3F);
            size = 4;
            if (cp < 0x10000 || cp > 0x10FFFF) {
                break;
            }
        } else {
            break;
        }
        if (cp >= 0x7f && cp < BEYOND_ASCII) {
            break;
        }
        if (cp != 0xFEFF) {
            batch[length++] = cp;
        }
        at += size;
    }
    print(term, batch, length);
    return (size_t)(at - text);
}

// ---------------------------------------------------------------------------------------------------------------------
// What pane-log-clean calls

static void term_feed(Term *term, const uint8_t *text, size_t length) {
    const uint8_t *end = text + length;
    while (text < end) {
        if (term->busy == 0) {
            const uint8_t byte = *text;
            size_t taken = 0;
            if (byte >= 0x80) {
                taken = take_unicode(term, text, end);
            } else if (byte >= 0x20) {
                taken = printable_run(text, (size_t)(end - text));
                if (taken != 0) {
                    print_bytes(term, text, taken);
                }
            } else if (byte == 0x1b) {
                taken = take_csi(term, text, end);
            } else {
                execute(term, byte);
                taken = 1;
            }
            if (taken != 0) {
                text += taken;
                continue;
            }
        }
        take_byte(term, *text++);
    }
}

static void term_init(Term *term, int cols, int rows, uint32_t history_limit) {
    if (transitions[GROUND][' '] == 0) {
        transitions_fill();
    }
    memset(term, 0, sizeof *term);
    term->cols = cols < 2 ? 2 : cols; // a wide character needs two
    term->rows = rows < 1 ? 1 : rows;
    term->history.limit = history_limit;
    term->screen = &term->normal;
    screen_init(term, &term->normal);
    reset_modes(term);
    params_reset(term);
}

static SIMD_UNUSED void term_free(Term *term) {
    screen_free(term, &term->normal);
    if (term->alternate.cells != NULL) {
        screen_free(term, &term->alternate);
    }
    history_clear(&term->history);
    free(term->history.spare);
    free(term->text);
    free(term->iov);
}

// The screen's rows as lines, without the empty ones at the end. Returns the bytes, and how many lines they are.
static size_t screen_text(Term *term, int *lines) {
    size_t length = 0, kept = 0;
    *lines = 0;
    for (int y = 0; y < term->rows; y++) {
        const Row *row = term->screen->row[y];
        const size_t need = length + row_text_bound(term, row);
        if (need > term->text_cap) {
            term->text_cap = need * 2;
            term->text = vt_alloc(term->text, term->text_cap);
        }
        const size_t text = row_text(term, row, term->text + length);
        length += text;
        term->text[length++] = '\n';
        if (text != 0) {
            kept = length;
            *lines = y + 1;
        }
    }
    return kept;
}

/** The file is not what the last update left: the next one renders everything. */
static void term_forget(Term *term) {
    term->settled = false;
}

static void iov_push(Term *term, int *count, const uint8_t *base, size_t length) {
    if (length == 0) {
        return;
    }
    if (*count == term->iov_cap) {
        term->iov_cap = term->iov_cap == 0 ? 16 : term->iov_cap * 2;
        term->iov = vt_alloc(term->iov, (size_t)term->iov_cap * sizeof(struct iovec));
    }
    term->iov[*count] = (struct iovec){.iov_base = (void *)(uintptr_t)base, .iov_len = length};
    (*count)++;
}

// Everything from history line `first` on: the lines after it, then the screen. False when all of it is blank.
static bool render_from(Term *term, uint32_t first, TermUpdate *update) {
    int screen_lines;
    const size_t screen_bytes = screen_text(term, &screen_lines);
    const bool history = term->screen == &term->normal;
    const uint32_t available = history ? term->history.lines - first : 0;
    uint32_t lines = available;
    if (screen_lines == 0) {
        lines -= term->history.blank_tail < available ? term->history.blank_tail : available;
    }
    int count = 0;
    uint64_t history_bytes = 0;
    uint32_t skip = first, left = lines;
    for (const Chunk *chunk = term->history.head; chunk != NULL && left > 0; chunk = chunk->next) {
        if (skip >= chunk->lines) {
            skip -= chunk->lines;
            continue;
        }
        const uint8_t *from = chunk->data + chunk->start;
        const uint8_t *to = chunk->data + chunk->end;
        uint32_t held = chunk->lines - skip;
        for (; skip > 0; skip--) {
            from = (const uint8_t *)memchr(from, '\n', (size_t)(to - from)) + 1;
        }
        if (held > left) {
            // Only blank lines, a newline each, are ever left out at the end.
            const uint32_t blank = held - left;
            to -= blank;
            held = left;
        }
        left -= held;
        iov_push(term, &count, from, (size_t)(to - from));
        history_bytes += (uint64_t)(to - from);
    }
    iov_push(term, &count, term->text, screen_bytes);
    *update = (TermUpdate){.bytes = history_bytes + screen_bytes, .iov = term->iov, .iov_count = count};

    // Settle what left the screen since, unless blank lines were trimmed off its end, which later output makes part of
    // the log again.
    if (history && available > 0 && lines == available) {
        const uint64_t before = term->settled ? term->settled_bytes : 0;
        const uint32_t before_lines = term->settled ? term->settled_lines : 0;
        update->keep = before;
        term->settled = true;
        term->settled_bytes = before + history_bytes;
        term->settled_lines = before_lines + available;
        term->unsettled = 0;
    } else {
        update->keep = term->settled ? term->settled_bytes : 0;
    }
    return lines > 0 || screen_lines > 0;
}

// What the log needs to be current: only what may have changed since the update before, which is the lines that left the
// screen since and the screen itself. The whole of it once the settled part has grown to twice the history, which drops
// from the file what the history no longer holds.
static void term_update(Term *term, TermUpdate *update) {
    if (term->screen == &term->alternate) {
        // A full-screen program replaces the log while it is up, and leaves no history.
        term_forget(term);
        render_from(term, 0, update);
        return;
    }
    if (term->settled && term->settled_lines <= 2 * (uint64_t)term->history.limit &&
        render_from(term, term->history.lines - term->unsettled, update)) {
        return;
    }
    // A blank screen trims into the settled lines, so only a whole render says where the log ends.
    term_forget(term);
    render_from(term, 0, update);
}

#endif
