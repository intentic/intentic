// The screen of vt-screen.h behind a pipe, for vt-screen.integration.test.ts to hold against xterm.js. Standard input is a
// row of commands, each a letter and its little-endian 32-bit arguments:
//   n cols rows history   a new terminal        w length bytes   feed it
//   u                     an update             f                forget what the last update left
//   s on                  portable loops instead of AVX2
// and every `u` answers with keep, length and that many bytes.
#include <unistd.h>

#include "../vt-screen.h"

static uint32_t number(void) {
    uint32_t value;
    if (fread(&value, sizeof value, 1, stdin) != 1) {
        exit(2);
    }
    return value;
}

int main(void) {
    Term term;
    bool open = false;
    uint8_t *text = NULL;
    for (int command = getchar(); command != EOF; command = getchar()) {
        if (command == 'n') {
            if (open) {
                term_free(&term);
            }
            const uint32_t cols = number(), rows = number(), history = number();
            term_init(&term, (int)cols, (int)rows, history);
            open = true;
        } else if (command == 'w') {
            const uint32_t length = number();
            text = realloc(text, length + 1);
            if (text == NULL || fread(text, 1, length, stdin) != length) {
                exit(2);
            }
            term_feed(&term, text, length);
        } else if (command == 'u') {
            TermUpdate update;
            term_update(&term, &update);
            const uint32_t head[2] = {(uint32_t)update.keep, (uint32_t)update.bytes};
            fwrite(head, sizeof head, 1, stdout);
            for (int at = 0; at < update.iov_count; at++) {
                fwrite(update.iov[at].iov_base, 1, update.iov[at].iov_len, stdout);
            }
        } else if (command == 'f') {
            term_forget(&term);
        } else if (command == 's') {
            simd_forced_scalar = number() != 0;
        } else {
            exit(3);
        }
    }
    if (open) {
        term_free(&term);
    }
    free(text);
    return ferror(stdout) != 0;
}
