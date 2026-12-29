// pane-log-clean <file> [cols] [rows] [pane pid]
//
// Reads a tmux pane's raw output (log-files.ts's pipe-pane hooks) and keeps <file> the text the pane shows: a live
// terminal stream is redraws and cursor moves, which merely stripping escapes would concatenate into garbage. One of these
// runs per open pane for as long as the pane is open, so what it holds is what counts: the same program written in
// TypeScript (src/logs/pane-log-clean.ts, still run where this was not built) held 84 MB each.
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <poll.h>
#include <sys/random.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#include "vt-screen.h"

#define DEFAULT_COLS 200
#define DEFAULT_ROWS 50
#define SCREEN_MAX 10000
#define SCROLLBACK 10000
#define READ_BYTES (64 * 1024)

// Quiet for FLUSH_DEBOUNCE_MS, or FLUSH_MAX_MS into a burst that never pauses (a TUI redrawing every frame).
#define FLUSH_DEBOUNCE_MS 300
#define FLUSH_MAX_MS 2000
// How long after its last output a pane is first looked at, doubled up to the maximum while it stays quiet.
#define PANE_CHECK_MS 1000
#define PANE_CHECK_MAX_MS 30000

typedef struct {
    const char *path;
    uint64_t size; // what the last write left, for telling a file something else cut or removed
    Term *term;
} Log;

static int64_t now_ms(void) {
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    return (int64_t)now.tv_sec * 1000 + now.tv_nsec / 1000000;
}

// Every piece written at `offset`, a short write carried on from where it stopped.
static bool write_pieces(int fd, const TermUpdate *update, uint64_t offset) {
    struct iovec pieces[64];
    int next = 0;
    size_t into = 0;
    while (next < update->iov_count) {
        int count = 0;
        for (int at = next; at < update->iov_count && count < 64; at++, count++) {
            const size_t skip = at == next ? into : 0;
            pieces[count].iov_base = (uint8_t *)update->iov[at].iov_base + skip;
            pieces[count].iov_len = update->iov[at].iov_len - skip;
        }
        ssize_t written = pwritev(fd, pieces, count, (off_t)offset);
        if (written < 0) {
            if (errno == EINTR) {
                continue;
            }
            return false;
        }
        offset += (uint64_t)written;
        while (written > 0) {
            const size_t left = update->iov[next].iov_len - into;
            if ((size_t)written < left) {
                into += (size_t)written;
                break;
            }
            written -= (ssize_t)left;
            into = 0;
            next++;
        }
    }
    return true;
}

typedef enum { WRITTEN, REPLACED_ELSEWHERE, FAILED } Outcome;

// The settled bytes are left alone and the rest is written over. A file that is not the size this left it (the logs prune
// cut or removed it) is not this one's to add to.
static Outcome write_tail(const Log *log, const TermUpdate *update) {
    const int fd = open(log->path, O_RDWR | O_CLOEXEC);
    if (fd < 0) {
        return errno == ENOENT ? REPLACED_ELSEWHERE : FAILED;
    }
    struct stat found;
    Outcome outcome = FAILED;
    if (fstat(fd, &found) == 0) {
        if ((uint64_t)found.st_size != log->size) {
            outcome = REPLACED_ELSEWHERE;
        } else if (write_pieces(fd, update, update->keep) &&
                   (update->keep + update->bytes >= log->size || ftruncate(fd, (off_t)(update->keep + update->bytes)) == 0)) {
            outcome = WRITTEN;
        }
    }
    const int failure = errno;
    close(fd);
    errno = failure;
    return outcome;
}

// Creates the directory a path is in, and the ones above it.
static void make_directory_of(const char *path) {
    char directory[PATH_MAX];
    const size_t length = strlen(path);
    if (length >= sizeof directory) {
        return;
    }
    memcpy(directory, path, length + 1);
    for (char *slash = strchr(directory + 1, '/'); slash != NULL; slash = strchr(slash + 1, '/')) {
        *slash = '\0';
        mkdir(directory, 0777);
        *slash = '/';
    }
}

// The file replaced whole, so someone reading it never sees half a log. The staging name, a leading dot and `.tmp` at the
// end in the same directory, is the one the logs prune knows (log-files.ts isStaging).
static bool write_whole(const Log *log, const TermUpdate *update) {
    const char *slash = strrchr(log->path, '/');
    const char *name = slash == NULL ? log->path : slash + 1;
    unsigned char noise[6];
    if (getrandom(noise, sizeof noise, 0) != (ssize_t)sizeof noise) {
        const int64_t clock = now_ms() ^ ((int64_t)getpid() << 20);
        memcpy(noise, &clock, sizeof noise);
    }
    char staging[PATH_MAX];
    const int length = snprintf(staging, sizeof staging, "%.*s.%s.%02x%02x%02x%02x%02x%02x.tmp", (int)(name - log->path), log->path,
        name, noise[0], noise[1], noise[2], noise[3], noise[4], noise[5]);
    if (length < 0 || (size_t)length >= sizeof staging) {
        errno = ENAMETOOLONG;
        return false;
    }
    int fd = open(staging, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0666);
    if (fd < 0 && errno == ENOENT) {
        make_directory_of(staging);
        fd = open(staging, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0666);
    }
    if (fd < 0) {
        return false;
    }
    const bool written = write_pieces(fd, update, 0);
    int failure = errno;
    if (close(fd) == 0 && written && rename(staging, log->path) == 0) {
        return true;
    }
    failure = written ? errno : failure;
    unlink(staging);
    errno = failure;
    return false;
}

// Brings the file up to what the pane shows. On a failure what reached the file is unknown, so the next one starts over.
static bool persist(Log *log) {
    TermUpdate update;
    term_update(log->term, &update);
    if (update.keep > 0) {
        const Outcome outcome = write_tail(log, &update);
        if (outcome == WRITTEN) {
            log->size = update.keep + update.bytes;
            return true;
        }
        term_forget(log->term);
        if (outcome == FAILED) {
            fprintf(stderr, "pane-log-clean: %s: %s\n", log->path, strerror(errno));
            return false;
        }
        term_update(log->term, &update);
    }
    if (!write_whole(log, &update)) {
        term_forget(log->term);
        fprintf(stderr, "pane-log-clean: %s: %s\n", log->path, strerror(errno));
        return false;
    }
    log->size = update.bytes;
    return true;
}

// tmux ends a pane with the process it started, whatever that process left behind, but keeps the pipe of a pane it keeps
// (remain-on-exit, every agent command's) and refuses to close it once the pane has exited: end of input comes only when
// the window is pruned.
static bool pane_ended(long pid) {
    char path[32];
    snprintf(path, sizeof path, "/proc/%ld", pid);
    return access(path, F_OK) != 0;
}

static int measure(const char *text, int fallback) {
    const long value = text == NULL ? 0 : strtol(text, NULL, 10);
    return value <= 0 ? fallback : value > SCREEN_MAX ? SCREEN_MAX : (int)value;
}

static long pane_pid(const char *text) {
    char *end = NULL;
    const long pid = text == NULL ? 0 : strtol(text, &end, 10);
    return end == NULL || *end != '\0' || pid <= 1 ? 0 : pid;
}

int main(int argc, char **argv) {
    if (argc < 2) {
        fputs("pane-log-clean: missing output file argument\n", stderr);
        return 1;
    }
    static Term term;
    static uint8_t buffer[READ_BYTES];
    term_init(&term, measure(argc > 2 ? argv[2] : NULL, DEFAULT_COLS), measure(argc > 3 ? argv[3] : NULL, DEFAULT_ROWS), SCROLLBACK);
    Log log = {.path = argv[1], .term = &term};
    const long pid = pane_pid(argc > 4 ? argv[4] : NULL);

    int64_t flush_at = -1, flush_by = -1;
    int64_t check_after = PANE_CHECK_MS;
    int64_t check_at = now_ms() + check_after;
    int status = 0;
    for (;;) {
        int64_t wake = flush_at;
        if (pid != 0 && (wake < 0 || check_at < wake)) {
            wake = check_at;
        }
        const int64_t before = now_ms();
        struct pollfd input = {.fd = STDIN_FILENO, .events = POLLIN};
        const int ready = poll(&input, 1, wake < 0 ? -1 : wake <= before ? 0 : (int)(wake - before));
        if (ready > 0) {
            const ssize_t got = read(STDIN_FILENO, buffer, sizeof buffer);
            if (got == 0) {
                break;
            }
            if (got < 0) {
                if (errno == EINTR || errno == EAGAIN) {
                    continue;
                }
                fprintf(stderr, "pane-log-clean: standard input: %s\n", strerror(errno));
                status = 1;
                break;
            }
            term_feed(&term, buffer, (size_t)got);
            const int64_t now = now_ms();
            flush_by = flush_at < 0 ? now + FLUSH_MAX_MS : flush_by;
            flush_at = now + FLUSH_DEBOUNCE_MS < flush_by ? now + FLUSH_DEBOUNCE_MS : flush_by;
            // The pane is only ever looked at once it has been quiet for the whole delay.
            check_after = PANE_CHECK_MS;
            check_at = now + check_after;
            if (now < flush_at) {
                continue;
            }
        }
        const int64_t now = now_ms();
        if (flush_at >= 0 && now >= flush_at) {
            flush_at = -1;
            persist(&log);
        }
        if (pid != 0 && now >= check_at) {
            if (pane_ended(pid)) {
                break;
            }
            check_after = check_after * 2 < PANE_CHECK_MAX_MS ? check_after * 2 : PANE_CHECK_MAX_MS;
            check_at = now + check_after;
        }
    }
    return persist(&log) ? status : 1;
}
