// Process table snapshot in one C pass over /proc, off the event loop (loaded by intentic_accel.c).
// Reads stat, status (VmSwap), cmdline (capped at 4096 bytes), cgroup, and targeted env stamps so the daemon avoids
// thousands of per-file JS promises on every process poll.
#ifndef INTENTIC_PROC_SCAN_H
#define INTENTIC_PROC_SCAN_H

#include <ctype.h>
#include <errno.h>
#include <fcntl.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/syscall.h>
#include <unistd.h>

#define PROC_CMDLINE_MAX 4096
#define PROC_CGROUP_MAX 512
#define PROC_STAMP_MAX 256
#define PROC_ENVIRON_MAX (256 * 1024)

typedef struct {
    int32_t pid;
    int32_t ppid;
    int32_t pgrp;
    int32_t session;
    int32_t foreground;
    bool has_session;
    bool has_foreground;
    bool zombie;
    bool has_cpu_ticks;
    bool has_child_cpu_ticks;
    bool has_start_time_ticks;
    bool has_rss_pages;
    bool has_num_threads;
    bool queued;
    uint64_t cpu_ticks;
    uint64_t child_cpu_ticks;
    uint64_t start_time_ticks;
    uint64_t rss_pages;
    uint64_t vm_swap_bytes;
    int32_t num_threads;
    char comm[64];
    char *cmdline;
    size_t cmdline_len;
    char cgroup[PROC_CGROUP_MAX];
    char owner[PROC_STAMP_MAX];
    char generation[PROC_STAMP_MAX];
    char detached[PROC_STAMP_MAX];
    char deadline[PROC_STAMP_MAX];
} ProcEntry;

typedef struct {
    ProcEntry *items;
    size_t count;
    size_t capacity;
} ProcTable;

static inline void proc_table_free(ProcTable *table) {
    for (size_t i = 0; i < table->count; i++) {
        free(table->items[i].cmdline);
    }
    free(table->items);
    table->items = NULL;
    table->count = 0;
    table->capacity = 0;
}

static inline bool proc_parse_u64(const char *s, size_t len, uint64_t *out) {
    if (len == 0) {
        return false;
    }
    uint64_t v = 0;
    for (size_t i = 0; i < len; i++) {
        const unsigned char c = (unsigned char)s[i];
        if (c < '0' || c > '9') {
            return false;
        }
        const uint64_t d = (uint64_t)(c - '0');
        if (v > (UINT64_MAX - d) / 10) {
            return false;
        }
        v = v * 10 + d;
    }
    *out = v;
    return true;
}

static inline bool proc_parse_i64(const char *s, size_t len, int64_t *out) {
    if (len == 0) {
        return false;
    }
    bool neg = false;
    size_t i = 0;
    if (s[0] == '-') {
        neg = true;
        i = 1;
        if (len == 1) {
            return false;
        }
    }
    uint64_t mag = 0;
    if (!proc_parse_u64(s + i, len - i, &mag)) {
        return false;
    }
    if (neg) {
        if (mag > (uint64_t)INT64_MAX + 1u) {
            return false;
        }
        *out = mag == (uint64_t)INT64_MAX + 1u ? INT64_MIN : -(int64_t)mag;
    } else {
        if (mag > (uint64_t)INT64_MAX) {
            return false;
        }
        *out = (int64_t)mag;
    }
    return true;
}

// Parses /proc/<pid>/stat matching @intentic/base/proc-stat parseProcStat exactly.
static inline bool proc_parse_stat(const char *buf, size_t len, ProcEntry *entry) {
    const char *open_p = memchr(buf, '(', len);
    if (open_p == NULL) {
        return false;
    }
    const char *close_p = NULL;
    for (const char *p = buf + len; p > open_p; p--) {
        if (p[-1] == ')') {
            close_p = p - 1;
            break;
        }
    }
    if (close_p == NULL || close_p <= open_p) {
        return false;
    }
    size_t comm_len = (size_t)(close_p - (open_p + 1));
    if (comm_len >= sizeof entry->comm) {
        comm_len = sizeof entry->comm - 1;
    }
    memcpy(entry->comm, open_p + 1, comm_len);
    entry->comm[comm_len] = '\0';

    // Tokenize fields after ") ".
    const char *tokens[24];
    size_t lens[24];
    size_t ntok = 0;
    const char *p = close_p + 1;
    const char *end = buf + len;
    while (p < end && ntok < 24) {
        while (p < end && (*p == ' ' || *p == '\t' || *p == '\n' || *p == '\r')) {
            p++;
        }
        if (p >= end) {
            break;
        }
        const char *start = p;
        while (p < end && *p != ' ' && *p != '\t' && *p != '\n' && *p != '\r') {
            p++;
        }
        tokens[ntok] = start;
        lens[ntok] = (size_t)(p - start);
        ntok++;
    }
    if (ntok < 4) {
        return false;
    }
    uint64_t ppid = 0, pgrp = 0;
    if (!proc_parse_u64(tokens[1], lens[1], &ppid) || !proc_parse_u64(tokens[2], lens[2], &pgrp)) {
        return false;
    }
    entry->ppid = (int32_t)ppid;
    entry->pgrp = (int32_t)pgrp;
    entry->zombie = lens[0] == 1 && tokens[0][0] == 'Z';

    uint64_t session = 0;
    if (proc_parse_u64(tokens[3], lens[3], &session)) {
        entry->has_session = true;
        entry->session = (int32_t)session;
    }
    int64_t fg = 0;
    if (ntok > 5 && proc_parse_i64(tokens[5], lens[5], &fg)) {
        entry->has_foreground = true;
        entry->foreground = (int32_t)fg;
    }
    uint64_t utime = 0, stime = 0;
    if (ntok > 12 && proc_parse_u64(tokens[11], lens[11], &utime) && proc_parse_u64(tokens[12], lens[12], &stime)) {
        entry->has_cpu_ticks = true;
        entry->cpu_ticks = utime + stime;
    }
    uint64_t cutime = 0, cstime = 0;
    if (ntok > 14 && proc_parse_u64(tokens[13], lens[13], &cutime) && proc_parse_u64(tokens[14], lens[14], &cstime)) {
        entry->has_child_cpu_ticks = true;
        entry->child_cpu_ticks = cutime + cstime;
    }
    uint64_t num_threads = 0;
    if (ntok > 17 && proc_parse_u64(tokens[17], lens[17], &num_threads)) {
        entry->has_num_threads = true;
        entry->num_threads = (int32_t)num_threads;
    }
    uint64_t start_ticks = 0;
    if (ntok > 19 && proc_parse_u64(tokens[19], lens[19], &start_ticks)) {
        entry->has_start_time_ticks = true;
        entry->start_time_ticks = start_ticks;
    }
    uint64_t rss = 0;
    if (ntok > 21 && proc_parse_u64(tokens[21], lens[21], &rss)) {
        entry->has_rss_pages = true;
        entry->rss_pages = rss;
    }
    return true;
}

// Extracts VmSwap (in bytes) from /proc/<pid>/status.
static inline uint64_t proc_parse_vm_swap(const char *buf, size_t len) {
    const char *p = buf;
    const char *end = buf + len;
    while (p < end) {
        const char *nl = memchr(p, '\n', (size_t)(end - p));
        const char *line_end = nl == NULL ? end : nl;
        const size_t line_len = (size_t)(line_end - p);
        if (line_len > 7 && memcmp(p, "VmSwap:", 7) == 0) {
            const char *q = p + 7;
            while (q < line_end && (*q == ' ' || *q == '\t')) {
                q++;
            }
            const char *num_start = q;
            while (q < line_end && *q >= '0' && *q <= '9') {
                q++;
            }
            uint64_t kib = 0;
            if (proc_parse_u64(num_start, (size_t)(q - num_start), &kib)) {
                return kib * 1024u;
            }
            return 0;
        }
        p = nl == NULL ? end : nl + 1;
    }
    return 0;
}

static inline void proc_copy_stamp(char *dst, size_t cap, const char *src, size_t len) {
    if (len >= cap) {
        len = cap - 1;
    }
    memcpy(dst, src, len);
    dst[len] = '\0';
}

// Scans NUL-separated /proc/<pid>/environ for the targeted intentic stamps.
// INTENTIC_TURN_OWNER takes priority over INTENTIC_WORK_OF (matching workload-stamp.ts ownerOf).
static inline void proc_parse_environ(const char *buf, size_t len, ProcEntry *entry) {
    bool has_turn_owner = false;
    const char *p = buf;
    const char *end = buf + len;
    while (p < end) {
        const char *nul = memchr(p, '\0', (size_t)(end - p));
        const size_t item_len = nul == NULL ? (size_t)(end - p) : (size_t)(nul - p);
        if (item_len > 9 && memcmp(p, "INTENTIC_", 9) == 0) {
            if (item_len >= 20 && memcmp(p, "INTENTIC_TURN_OWNER=", 20) == 0) {
                if (!has_turn_owner) {
                    proc_copy_stamp(entry->owner, sizeof entry->owner, p + 20, item_len - 20);
                    has_turn_owner = true;
                }
            } else if (item_len >= 17 && memcmp(p, "INTENTIC_WORK_OF=", 17) == 0) {
                if (!has_turn_owner && entry->owner[0] == '\0') {
                    proc_copy_stamp(entry->owner, sizeof entry->owner, p + 17, item_len - 17);
                }
            } else if (item_len >= 20 && memcmp(p, "INTENTIC_DAEMON_GEN=", 20) == 0) {
                if (entry->generation[0] == '\0') {
                    proc_copy_stamp(entry->generation, sizeof entry->generation, p + 20, item_len - 20);
                }
            } else if (item_len >= 18 && memcmp(p, "INTENTIC_DETACHED=", 18) == 0) {
                if (entry->detached[0] == '\0') {
                    proc_copy_stamp(entry->detached, sizeof entry->detached, p + 18, item_len - 18);
                }
            } else if (item_len >= 18 && memcmp(p, "INTENTIC_DEADLINE=", 18) == 0) {
                if (entry->deadline[0] == '\0') {
                    proc_copy_stamp(entry->deadline, sizeof entry->deadline, p + 18, item_len - 18);
                }
            } else if (item_len >= 21 && memcmp(p, "INTENTIC_DEADLINE_AT=", 21) == 0) {
                if (entry->deadline[0] == '\0') {
                    proc_copy_stamp(entry->deadline, sizeof entry->deadline, p + 21, item_len - 21);
                }
            } else if ((item_len >= 20 && memcmp(p, "INTENTIC_HEAVY_HELD=", 20) == 0) ||
                       (item_len >= 20 && memcmp(p, "INTENTIC_QUEUE_SLOT=", 20) == 0)) {
                entry->queued = true;
            }
        }
        p = nul == NULL ? end : nul + 1;
    }
}

static inline ssize_t proc_read_small(int dirfd, const char *name, char *buf, size_t cap) {
    const int fd = openat(dirfd, name, O_RDONLY | O_CLOEXEC);
    if (fd < 0) {
        return -1;
    }
    size_t total = 0;
    while (total < cap) {
        const ssize_t n = read(fd, buf + total, cap - total);
        if (n < 0) {
            if (errno == EINTR) {
                continue;
            }
            close(fd);
            return -1;
        }
        if (n == 0) {
            break;
        }
        total += (size_t)n;
    }
    close(fd);
    return (ssize_t)total;
}

static inline void proc_read_environ_file(int dirfd, ProcEntry *entry, char *scratch, size_t scratch_cap) {
    const int fd = openat(dirfd, "environ", O_RDONLY | O_CLOEXEC);
    if (fd < 0) {
        return;
    }
    size_t total = 0;
    while (total < scratch_cap) {
        const ssize_t n = read(fd, scratch + total, scratch_cap - total);
        if (n < 0) {
            if (errno == EINTR) {
                continue;
            }
            close(fd);
            return;
        }
        if (n == 0) {
            break;
        }
        total += (size_t)n;
    }
    close(fd);
    if (total > 0) {
        proc_parse_environ(scratch, total, entry);
    }
}

struct proc_kdirent {
    uint64_t d_ino;
    int64_t d_off;
    unsigned short d_reclen;
    unsigned char d_type;
    char d_name[];
};

static inline bool proc_scan_root(const char *proc_root, int32_t except_pid, ProcTable *out) {
    const int root_fd = open(proc_root, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    if (root_fd < 0) {
        return false;
    }
    char *env_scratch = malloc(PROC_ENVIRON_MAX);
    if (env_scratch == NULL) {
        close(root_fd);
        return false;
    }
    _Alignas(struct proc_kdirent) char dirbuf[16384];
    char stat_buf[4096];
    char status_buf[4096];
    char cmd_buf[PROC_CMDLINE_MAX];
    char cg_buf[PROC_CGROUP_MAX];

    for (;;) {
        const long nread = syscall(SYS_getdents64, root_fd, dirbuf, sizeof dirbuf);
        if (nread <= 0) {
            break;
        }
        for (long pos = 0; pos < nread;) {
            const struct proc_kdirent *d = (const struct proc_kdirent *)(const void *)(dirbuf + pos);
            pos += d->d_reclen;
            int32_t pid = 0;
            const char *s = d->d_name;
            bool ok = *s >= '1' && *s <= '9';
            while (*s != '\0' && ok) {
                if (*s < '0' || *s > '9') {
                    ok = false;
                    break;
                }
                if (pid > (INT32_MAX - (*s - '0')) / 10) {
                    ok = false;
                    break;
                }
                pid = pid * 10 + (*s - '0');
                s++;
            }
            if (!ok || pid == except_pid) {
                continue;
            }
            const int pfd = openat(root_fd, d->d_name, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
            if (pfd < 0) {
                continue;
            }
            const ssize_t stat_len = proc_read_small(pfd, "stat", stat_buf, sizeof stat_buf);
            if (stat_len <= 0) {
                close(pfd);
                continue;
            }
            ProcEntry entry;
            memset(&entry, 0, sizeof entry);
            entry.pid = pid;
            if (!proc_parse_stat(stat_buf, (size_t)stat_len, &entry)) {
                close(pfd);
                continue;
            }
            const ssize_t status_len = proc_read_small(pfd, "status", status_buf, sizeof status_buf);
            if (status_len > 0) {
                entry.vm_swap_bytes = proc_parse_vm_swap(status_buf, (size_t)status_len);
            }
            const ssize_t cmd_len = proc_read_small(pfd, "cmdline", cmd_buf, sizeof cmd_buf);
            if (cmd_len > 0) {
                entry.cmdline = malloc((size_t)cmd_len);
                if (entry.cmdline != NULL) {
                    memcpy(entry.cmdline, cmd_buf, (size_t)cmd_len);
                    entry.cmdline_len = (size_t)cmd_len;
                }
            }
            const ssize_t cg_len = proc_read_small(pfd, "cgroup", cg_buf, sizeof cg_buf - 1);
            if (cg_len > 0) {
                memcpy(entry.cgroup, cg_buf, (size_t)cg_len);
                entry.cgroup[cg_len] = '\0';
            }
            proc_read_environ_file(pfd, &entry, env_scratch, PROC_ENVIRON_MAX);
            close(pfd);

            if (out->count == out->capacity) {
                const size_t next_cap = out->capacity == 0 ? 256 : out->capacity * 2;
                ProcEntry *grown = realloc(out->items, next_cap * sizeof *grown);
                if (grown == NULL) {
                    free(entry.cmdline);
                    free(env_scratch);
                    close(root_fd);
                    return false;
                }
                out->items = grown;
                out->capacity = next_cap;
            }
            out->items[out->count++] = entry;
        }
    }
    free(env_scratch);
    close(root_fd);
    return true;
}

#endif
