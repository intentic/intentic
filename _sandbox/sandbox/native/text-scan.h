// Two passes over text for JavaScript that would take a regular expression to it: escape sequences stripped from UTF-16, and
// which kinds of personal data UTF-8 could hold at all. Kept apart from the N-API side so tests/native-unit.c can run every
// body against a plain reading of the same rule.
#ifndef INTENTIC_TEXT_SCAN_H
#define INTENTIC_TEXT_SCAN_H

#include <strings.h>

#include "simd.h"

// ---------------------------------------------------------------------------------------------------------------------
// Escape sequences, over the units a JavaScript string is made of: what goes in and out is the string itself, half a
// surrogate pair included.

#define ESC_UNIT 0x1b
// How far past the text's own length strip_ansi may write.
#define STRIP_SLACK 16

// What output-cleaners' ANSI pattern matches at an ESC, in the pattern's order: a CSI sequence, an OSC string ended by BEL
// or ESC \, or ESC and one of @-Z \ ] ^ _. 0 where it matches nothing, and the ESC stays.
static size_t escape_length(const uint16_t *at, const uint16_t *end) {
    if (end - at < 2) {
        return 0;
    }
    const uint16_t kind = at[1];
    if (kind == '[') {
        const uint16_t *next = at + 2;
        while (next < end && ((*next >= '0' && *next <= '9') || *next == ';' || *next == '?')) {
            next++;
        }
        while (next < end && *next >= ' ' && *next <= '/') {
            next++;
        }
        return next < end && *next >= '@' && *next <= '~' ? (size_t)(next + 1 - at) : 0;
    }
    if (kind == ']') {
        for (const uint16_t *next = at + 2; next < end; next++) {
            if (*next == 0x07) {
                return (size_t)(next + 1 - at);
            }
            if (*next == ESC_UNIT) {
                if (next + 1 < end && next[1] == '\\') {
                    return (size_t)(next + 2 - at);
                }
                break;
            }
        }
        return 2;
    }
    return kind >= '@' && kind <= '_' ? 2 : 0;
}

typedef struct {
    const uint16_t *from;
    uint16_t *to;
} Strip;

// At an ESC: past what it begins, or past itself, kept, where it begins nothing.
static inline Strip strip_escape(Strip at, const uint16_t *end) {
    const size_t taken = escape_length(at.from, end);
    if (taken == 0) {
        *at.to++ = *at.from++;
    }
    at.from += taken;
    return at;
}

static Strip strip_portable(Strip at, const uint16_t *end) {
    while (at.from < end) {
        if (*at.from == ESC_UNIT) {
            at = strip_escape(at, end);
        } else {
            *at.to++ = *at.from++;
        }
    }
    return at;
}

#if SIMD_X86
// Text between escapes is mostly a word or two, which goes by unit faster than any block is loaded and tested; a stretch
// that outlasts one block goes by blocks, each written out before it is known how much of it is text, since what follows
// overwrites the rest.
AVX2_BODY static Strip strip_avx2(Strip at, const uint16_t *end) {
    const __m256i escape = _mm256_set1_epi16(ESC_UNIT);
    while (end - at.from > STRIP_SLACK) {
        for (const uint16_t *word_end = at.from + STRIP_SLACK; at.from < word_end && *at.from != ESC_UNIT;) {
            *at.to++ = *at.from++;
        }
        uint32_t found = 0;
        while (*at.from != ESC_UNIT && found == 0 && end - at.from > STRIP_SLACK) {
            const __m256i block = _mm256_loadu_si256((const __m256i *)(const void *)at.from);
            _mm256_storeu_si256((__m256i *)(void *)at.to, block);
            found = (uint32_t)_mm256_movemask_epi8(_mm256_cmpeq_epi16(block, escape));
            const size_t text = found == 0 ? STRIP_SLACK : (size_t)__builtin_ctz(found) / 2;
            at.from += text;
            at.to += text;
        }
        if (*at.from == ESC_UNIT) {
            at = strip_escape(at, end);
        }
    }
    return at;
}
#endif

// The length of what is left, written to `into`, which has STRIP_SLACK units more than the text.
static size_t strip_ansi(const uint16_t *text, size_t length, uint16_t *into) {
    Strip at = {.from = text, .to = into};
#if SIMD_X86
    if (simd_avx2()) {
        at = strip_avx2(at, text + length);
    }
#endif
    return (size_t)(strip_portable(at, text + length).to - into);
}

// ---------------------------------------------------------------------------------------------------------------------
// What personal data a text could hold (privacy-detect/src/detect.ts): one bit for each detector whose pattern has what it
// cannot match without. A bit too many costs a detector's time; one too few would let a value through unmasked, so each
// condition is looser than its pattern, and any byte past ASCII counts as whatever letter or mark would matter.

enum {
    PII_EMAIL = 1 << 0,      // @, %40 or \u0040
    PII_DIGITS_10 = 1 << 1,  // that many digits with at most a space or hyphen between any two
    PII_DIGITS_11 = 1 << 2,
    PII_DIGITS_13 = 1 << 3,
    PII_PHONE = 1 << 4,      // eight digits with at most two of space . ( ) - between any two
    PII_DOCUMENT = 1 << 5,   // a capital, perhaps a space, and six digits
    PII_ACCOUNT = 1 << 6,    // two letters and two digits together, or 26 digits as above
    PII_ADDRESS = 1 << 7,    // 00-000, or the beginning of a street's marker
    PII_CAPITAL = 1 << 8,    // a capital letter
    PII_ALL = (1 << 9) - 1,
};
#define PII_DIGITS (PII_DIGITS_10 | PII_DIGITS_11 | PII_DIGITS_13 | PII_PHONE | PII_DOCUMENT | PII_ACCOUNT | PII_ADDRESS)

typedef struct {
    uint32_t mask;
    uint32_t together; // digits with nothing between them
    uint32_t before;   // digits in the stretch before the one hyphen just passed, 0 after anything else
    uint32_t joined;   // digits with single spaces or hyphens between them
    uint32_t loose;    // digits with up to two phone separators between any two
    uint32_t joined_gap, loose_gap;
} DigitRuns;

static inline bool ascii_letter(uint8_t byte) { return (uint8_t)((byte | 0x20) - 'a') < 26; }

static inline void digit_step(DigitRuns *runs, const uint8_t *text, size_t at) {
    const uint8_t byte = text[at];
    if ((uint8_t)(byte - '0') < 10) {
        const uint32_t together = ++runs->together;
        const uint32_t joined = ++runs->joined;
        const uint32_t loose = ++runs->loose;
        runs->joined_gap = runs->loose_gap = 0;
        uint32_t found = (joined >= 10 ? PII_DIGITS_10 : 0) | (joined >= 11 ? PII_DIGITS_11 : 0) | (joined >= 13 ? PII_DIGITS_13 : 0) |
                         (joined >= 26 ? PII_ACCOUNT : 0) | (loose >= 8 ? PII_PHONE : 0) |
                         (together == 3 && runs->before >= 2 ? PII_ADDRESS : 0);
        if (together == 2 && at >= 3) {
            const uint8_t a = text[at - 3], b = text[at - 2];
            found |= (ascii_letter(a) || a >= 0x80) && (ascii_letter(b) || b >= 0x80) ? PII_ACCOUNT : 0;
        } else if (together == 6 && at >= 6) {
            const uint8_t near = text[at - 6];
            const uint8_t letter = near == ' ' && at >= 7 ? text[at - 7] : near;
            found |= letter >= 'A' && letter <= 'Z' ? PII_DOCUMENT : 0;
        }
        runs->mask |= found;
        return;
    }
    runs->before = byte == '-' ? runs->together : 0;
    runs->together = 0;
    if (byte == ' ' || byte == '-') {
        runs->joined = ++runs->joined_gap > 1 ? 0 : runs->joined;
        runs->loose = ++runs->loose_gap > 2 ? 0 : runs->loose;
    } else {
        runs->joined = 0;
        const bool phone = byte == '.' || byte == '(' || byte == ')';
        runs->loose = phone && ++runs->loose_gap <= 2 ? runs->loose : 0;
    }
}

static inline bool runs_open(const DigitRuns *runs) { return (runs->together | runs->before | runs->joined | runs->loose) != 0; }

// @ %40 \u0040 at a byte that could begin one.
static inline bool at_sign(const uint8_t *text, size_t length, size_t at) {
    return text[at] == '@' || (text[at] == '%' && length - at >= 3 && text[at + 1] == '4' && text[at + 2] == '0') ||
           (text[at] == '\\' && length - at >= 6 && strncasecmp((const char *)text + at + 1, "u0040", 5) == 0);
}

// ul. ulic(a) al. ale(ja) pl. plac os. osie(dle), in any case, not inside a word.
static inline bool street_marker(const uint8_t *text, size_t length, size_t at) {
    if (at > 0) {
        const uint8_t before = text[at - 1];
        if (ascii_letter(before) || (uint8_t)(before - '0') < 10 || before == '_' || before == '.') {
            return false;
        }
    }
    if (length - at < 3) {
        return false;
    }
    const uint8_t first = text[at] | 0x20;
    // A character past ASCII can fold to one of these letters (the long s to s), so one there is taken to.
    const uint8_t second = text[at + 1] >= 0x80 ? 0 : text[at + 1] | 0x20;
    const uint8_t third = text[at + 2] == '.' ? '.' : text[at + 2] >= 0x80 ? 0 : text[at + 2] | 0x20;
    switch (first) {
        case 'u': return second == 'l' && (third == '.' || third == 'i');
        case 'a': return second == 'l' && (third == '.' || third == 'e');
        case 'p': return second == 'l' && (third == '.' || third == 'a');
        case 'o': return second == 0 || (second == 's' && (third == '.' || third == 'i'));
        default: return false;
    }
}

static uint32_t pii_mask_portable(const uint8_t *text, size_t length) {
    DigitRuns runs = {0};
    for (size_t at = 0; at < length && runs.mask != PII_ALL; at++) {
        const uint8_t byte = text[at];
        if ((uint8_t)(byte - '0') < 10 || runs_open(&runs)) {
            digit_step(&runs, text, at);
        }
        if ((byte >= 'A' && byte <= 'Z') || byte >= 0x80) {
            runs.mask |= PII_CAPITAL;
        }
        if ((runs.mask & PII_EMAIL) == 0 && (byte == '@' || byte == '%' || byte == '\\') && at_sign(text, length, at)) {
            runs.mask |= PII_EMAIL;
        }
        if ((runs.mask & PII_ADDRESS) == 0 && street_marker(text, length, at)) {
            runs.mask |= PII_ADDRESS;
        }
    }
    return runs.mask;
}

#if SIMD_X86
AVX2_BODY static uint32_t pii_mask_avx2(const uint8_t *text, size_t length) {
    DigitRuns runs = {0};
    size_t at = 0;
    const __m256i case_bit = _mm256_set1_epi8(0x20);
    // One byte past the block is read, for the second letter of a street's marker.
    for (; at + 33 <= length && runs.mask != PII_ALL; at += 32) {
        const __m256i bytes = _mm256_loadu_si256((const __m256i *)(const void *)(text + at));
        // A range test in one signed comparison: the range moved to the bottom of the signed bytes.
        const __m256i digits = _mm256_cmpgt_epi8(_mm256_set1_epi8(-128 + 10), _mm256_add_epi8(bytes, _mm256_set1_epi8(0x80 - '0')));
        if (runs_open(&runs) || ((runs.mask & PII_DIGITS) != PII_DIGITS && !_mm256_testz_si256(digits, digits))) {
            if ((runs.mask & PII_DIGITS) == PII_DIGITS) {
                runs = (DigitRuns){.mask = runs.mask};
            } else {
                for (size_t step = at; step < at + 32; step++) {
                    if ((uint8_t)(text[step] - '0') < 10 || runs_open(&runs)) {
                        digit_step(&runs, text, step);
                    }
                }
            }
        }
        if ((runs.mask & PII_CAPITAL) == 0) {
            const __m256i capitals = _mm256_cmpgt_epi8(_mm256_set1_epi8(-128 + 26), _mm256_add_epi8(bytes, _mm256_set1_epi8(0x80 - 'A')));
            if (_mm256_movemask_epi8(_mm256_or_si256(capitals, bytes)) != 0) {
                runs.mask |= PII_CAPITAL;
            }
        }
        if ((runs.mask & PII_EMAIL) == 0) {
            const __m256i signs = _mm256_or_si256(_mm256_cmpeq_epi8(bytes, _mm256_set1_epi8('@')),
                _mm256_or_si256(_mm256_cmpeq_epi8(bytes, _mm256_set1_epi8('%')), _mm256_cmpeq_epi8(bytes, _mm256_set1_epi8('\\'))));
            for (uint32_t found = (uint32_t)_mm256_movemask_epi8(signs); found != 0; found &= found - 1) {
                if (at_sign(text, length, at + (size_t)__builtin_ctz(found))) {
                    runs.mask |= PII_EMAIL;
                    break;
                }
            }
        }
        if ((runs.mask & PII_ADDRESS) == 0) {
            const __m256i lower = _mm256_or_si256(bytes, case_bit);
            const __m256i after = _mm256_loadu_si256((const __m256i *)(const void *)(text + at + 1));
            const __m256i after_lower = _mm256_or_si256(after, case_bit);
            const __m256i before_l = _mm256_or_si256(_mm256_cmpeq_epi8(lower, _mm256_set1_epi8('u')),
                _mm256_or_si256(_mm256_cmpeq_epi8(lower, _mm256_set1_epi8('a')), _mm256_cmpeq_epi8(lower, _mm256_set1_epi8('p'))));
            const __m256i pair_l = _mm256_and_si256(before_l, _mm256_cmpeq_epi8(after_lower, _mm256_set1_epi8('l')));
            const __m256i s_or_high = _mm256_or_si256(_mm256_cmpeq_epi8(after_lower, _mm256_set1_epi8('s')), _mm256_cmpgt_epi8(_mm256_setzero_si256(), after));
            const __m256i pair_s = _mm256_and_si256(_mm256_cmpeq_epi8(lower, _mm256_set1_epi8('o')), s_or_high);
            for (uint32_t found = (uint32_t)_mm256_movemask_epi8(_mm256_or_si256(pair_l, pair_s)); found != 0; found &= found - 1) {
                if (street_marker(text, length, at + (size_t)__builtin_ctz(found))) {
                    runs.mask |= PII_ADDRESS;
                    break;
                }
            }
        }
    }
    for (; at < length && runs.mask != PII_ALL; at++) {
        const uint8_t byte = text[at];
        if ((uint8_t)(byte - '0') < 10 || runs_open(&runs)) {
            digit_step(&runs, text, at);
        }
        runs.mask |= (byte >= 'A' && byte <= 'Z') || byte >= 0x80 ? PII_CAPITAL : 0;
        runs.mask |= at_sign(text, length, at) ? PII_EMAIL : 0;
        runs.mask |= street_marker(text, length, at) ? PII_ADDRESS : 0;
    }
    return runs.mask;
}
#endif

static uint32_t pii_mask(const uint8_t *text, size_t length) {
#if SIMD_X86
    if (simd_avx2()) {
        return pii_mask_avx2(text, length);
    }
#endif
    return pii_mask_portable(text, length);
}

#endif
