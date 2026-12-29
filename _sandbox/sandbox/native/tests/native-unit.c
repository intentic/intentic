// Unit tests of the native helpers' own parts, each vector loop held against a plain reading of the rule it is a fast
// version of, on random and on built input. Exits 1 at the first that differs, saying where.
#include <stdarg.h>

#include "../text-scan.h"
#include "../vt-screen.h"

static uint32_t seed = 1;

static uint32_t random_below(uint32_t below) {
    seed ^= seed << 13;
    seed ^= seed >> 17;
    seed ^= seed << 5;
    return seed % below;
}

static void check(bool holds, const char *what, ...) {
    if (holds) {
        return;
    }
    va_list arguments;
    va_start(arguments, what);
    fputs("FAILED: ", stderr);
    vfprintf(stderr, what, arguments);
    fputc('\n', stderr);
    va_end(arguments);
    exit(1);
}

// Pieces of what each scan looks for, joined at random, so its patterns come up at every offset of a vector block.
static size_t pieces(uint8_t *text, size_t capacity, const char *const *from, size_t count) {
    size_t length = 0;
    for (uint32_t left = random_below(40); left > 0; left--) {
        const char *piece = from[random_below((uint32_t)count)];
        const size_t size = strlen(piece);
        if (length + size > capacity) {
            break;
        }
        memcpy(text + length, piece, size);
        length += size;
    }
    return length;
}

static void test_byte_loops(void) {
    uint8_t text[200];
    uint32_t cells[208];
    for (int turn = 0; turn < 200000; turn++) {
        const size_t length = random_below(sizeof text + 1);
        const uint32_t odd = random_below(3) == 0 ? 256 : 95;
        for (size_t at = 0; at < length; at++) {
            text[at] = (uint8_t)(odd == 256 && random_below(20) == 0 ? random_below(256) : 0x20 + random_below(95));
        }
        size_t plain = 0;
        while (plain < length && text[plain] >= 0x20 && text[plain] < 0x7f) {
            plain++;
        }
        for (simd_forced_scalar = 0; simd_forced_scalar < 2; simd_forced_scalar++) {
            const size_t run = printable_run(text, length);
            check(run == plain, "printable_run: %zu, not %zu (portable %d)", run, plain, simd_forced_scalar);
            fill_cells(cells, 208, 7);
            widen(cells, text, plain, CELL_NARROW);
            for (size_t at = 0; at < 208; at++) {
                check(cells[at] == (at < plain ? text[at] | CELL_NARROW : 7), "widen at %zu of %zu", at, plain);
            }
            fill_cells(cells, 208, CELL_NULL);
            const int last = (int)random_below(209) - 1;
            if (last >= 0) {
                cells[last] = 'x' | CELL_NARROW;
            }
            check(last_content(cells, 208) == last, "last_content: %d, not %d", last_content(cells, 208), last);
        }
        simd_forced_scalar = 0;
    }
}

// output-cleaners' ANSI pattern, read character by character with nothing clever.
static size_t plain_strip(const uint16_t *text, size_t length, uint16_t *into) {
    size_t left = 0;
    for (size_t at = 0; at < length;) {
        size_t next = at + 1;
        if (text[at] == 0x1b && next < length) {
            size_t taken = 0;
            if (text[next] == '[') {
                size_t end = next + 1;
                while (end < length && ((text[end] >= '0' && text[end] <= '9') || text[end] == ';' || text[end] == '?')) {
                    end++;
                }
                while (end < length && text[end] >= ' ' && text[end] <= '/') {
                    end++;
                }
                taken = end < length && text[end] >= '@' && text[end] <= '~' ? end + 1 - at : 0;
            } else if (text[next] == ']') {
                size_t end = next + 1;
                while (end < length && text[end] != 7 && text[end] != 0x1b) {
                    end++;
                }
                taken = end < length && text[end] == 7 ? end + 1 - at : end + 1 < length && text[end] == 0x1b && text[end + 1] == '\\' ? end + 2 - at : 2;
            } else if (text[next] >= '@' && text[next] <= '_') {
                taken = 2;
            }
            if (taken != 0) {
                at += taken;
                continue;
            }
        }
        into[left++] = text[at++];
    }
    return left;
}

static void test_strip(void) {
    static const char *const from[] = {"\x1b[31m", "\x1b[0m", "\x1b", "[", "\x1b]0;title\x07", "\x1b]8;;x\x1b\\", "\x1b]", "\x1b[<5h", "\x1bM", "\x1b\\", "text", " ",
        "a longer stretch of text that is more than one block", "\n", "\xc5\xbc", "\x07", "\x1b[1;2", "\x1b[ q", "\x1b(B"};
    uint8_t bytes[2048];
    uint16_t text[2048], expected[2048], stripped[2048 + STRIP_SLACK];
    for (int turn = 0; turn < 300000; turn++) {
        const size_t length = pieces(bytes, sizeof bytes, from, sizeof from / sizeof from[0]);
        for (size_t at = 0; at < length; at++) {
            // Bytes past ASCII become units whose low byte is an ESC or a bracket.
            text[at] = bytes[at] < 0x80 ? bytes[at] : bytes[at] == 0xc5 ? 0x101b : 0x015b;
        }
        const size_t wanted = plain_strip(text, length, expected);
        simd_forced_scalar = turn & 1;
        const size_t left = strip_ansi(text, length, stripped);
        check(left == wanted && memcmp(stripped, expected, left * sizeof *stripped) == 0, "strip_ansi: turn %d, %zu units left, not %zu", turn, left, wanted);
    }
    simd_forced_scalar = 0;
}

static void test_mask(void) {
    static const char *const from[] = {"12", "123", "4", "567890", " ", "-", ".", "(", ")", "  ", "@", "%40", "%4", "\\u0040", "\\U0040", "\\u004", "ul. ", "ulica", "Al.", "pl.",
        "plac", "os.", "OSIEDLE", "o\xc5\xbf.", "global.", "PL", "ab", "A", "\xc5\x81", "\n", "word", "lowercase words to fill a block with nothing", "00-001", "_", "/"};
    static const struct {
        const char *text;
        uint32_t mask;
    } known[] = {
        {"", 0},
        {"nothing to see here, just words in a row that go on past a block", 0},
        {"jan@nowak.pl", PII_EMAIL},
        {"jan%40nowak.pl", PII_EMAIL},
        {"600 100 200", PII_PHONE},
        {"600  100  200", PII_PHONE},
        {"600   100   200", 0},
        {"123-456-78-90", PII_PHONE | PII_DIGITS_10 | PII_ADDRESS},
        {"44051401359", PII_PHONE | PII_DIGITS_10 | PII_DIGITS_11},
        {"4111 1111 1111 1111", PII_PHONE | PII_DIGITS_10 | PII_DIGITS_11 | PII_DIGITS_13},
        {"ABA 300000", PII_CAPITAL | PII_DOCUMENT},
        {"pl61", PII_ACCOUNT},
        {"ul. x", PII_ADDRESS},
        {"global. total. x", 0},
        {"00-001 x", PII_ADDRESS},
    };
    for (size_t at = 0; at < sizeof known / sizeof known[0]; at++) {
        const uint32_t mask = pii_mask((const uint8_t *)known[at].text, strlen(known[at].text));
        check(mask == known[at].mask, "pii_mask(%s): %x, not %x", known[at].text, mask, known[at].mask);
    }
    uint8_t text[2048];
    for (int turn = 0; turn < 300000; turn++) {
        const size_t length = pieces(text, sizeof text, from, sizeof from / sizeof from[0]);
        const uint32_t wanted = pii_mask_portable(text, length);
        const uint32_t mask = pii_mask(text, length);
        check(mask == wanted, "pii_mask: turn %d, %x, not %x: %.*s", turn, mask, wanted, (int)length, (const char *)text);
    }
}

// The last line a terminal shows after some input, for the few cases whose outcome is worth reading here. The rest is
// vt-screen.integration.test.ts's, against xterm.js.
static void shows(const char *input, const char *text) {
    Term term;
    TermUpdate update;
    term_init(&term, 20, 4, 100);
    term_feed(&term, (const uint8_t *)input, strlen(input));
    term_update(&term, &update);
    char seen[4096];
    size_t length = 0;
    for (int at = 0; at < update.iov_count; at++) {
        memcpy(seen + length, update.iov[at].iov_base, update.iov[at].iov_len);
        length += update.iov[at].iov_len;
    }
    seen[length] = '\0';
    check(strcmp(seen, text) == 0, "after %s the screen is\n%s\nnot\n%s", input, seen, text);
    term_free(&term);
}

static void test_screen(void) {
    shows("", "");
    shows("one\r\ntwo\r\n", "one\ntwo\n");
    shows("\x1b[31mred\x1b[0m\rRED", "RED\n");
    shows("12%\r100%\x1b[K", "100%\n");
    shows("\x1bktitle\x1b\\kept\x1bkother\x07 too", "kept too\n");
    shows("12345678901234567890wrap", "12345678901234567890\nwrap\n");
    shows("a\r\nb\r\nc\r\nd\r\ne\r\nf", "a\nb\nc\nd\ne\nf\n");
    shows("e\xcc\x81 \xe6\x97\xa5\xe6\x9c\xac|", "e\xcc\x81 \xe6\x97\xa5\xe6\x9c\xac|\n");
    shows("normal\x1b[?1049h\x1b[Hfull", "full\n");
    shows("normal\x1b[?1049h\x1b[Hfull\x1b[?1049l", "normal\n");
    // What an emulator that loops over the count never comes back from.
    shows("x\x1b[2147483647b\x1b[2147483647S\x1b[2147483647T\x1b[2147483647L\x1b[2147483647M\x1b[2147483647I\x1b[2147483647Z\x1b[H\x1b[2J\x1b[3Jend", "end\n");
    // Marks piled on one character, past what a row holds of them.
    Term term;
    term_init(&term, 10, 2, 10);
    term_feed(&term, (const uint8_t *)"a", 1);
    for (int turn = 0; turn < 3000000; turn++) {
        term_feed(&term, (const uint8_t *)"\xcc\x81", 2);
    }
    check(cursor_row(&term)->pool_cap <= 2 * POOL_MAX, "one row holds %u bytes of marks", cursor_row(&term)->pool_cap);
    term_free(&term);
}

int main(void) {
    test_byte_loops();
    test_strip();
    test_mask();
    test_screen();
    simd_forced_scalar = 1;
    test_screen();
    puts("native-unit: all pass");
    return 0;
}
