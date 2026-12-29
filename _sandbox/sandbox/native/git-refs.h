// Fast loose + packed ref resolver and linked-worktree gitdir/commondir resolution for gitd.
// Handles:
//   - `.git` directory or `.git` pointer file (`gitdir: ...`)
//   - `commondir` pointer for linked worktrees
//   - SHA-1 format & unsupported feature rejection (reftable, SHA-256, shallow, grafts, replace refs, alternates)
//   - Stat-validated `packed-refs` cache (dev, ino, size, mtime)
//   - Loose refs (wins over packed-refs; loose read first before packed-refs for atomic pack race safety)
//   - Single-step & short-chain symbolic ref resolution (up to 8 hops)
//   - `list_refs` under one or more prefixes
#ifndef INTENTIC_GIT_REFS_H
#define INTENTIC_GIT_REFS_H

#include <ctype.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#define GIT_SHA1_BYTES 20
#define GIT_SHA1_HEX 40
#define GIT_PATH_MAX 4096
#define GIT_MAX_PACKED_REFS_BYTES (32u * 1024u * 1024u)
#define GIT_MAX_SYMLINK_HOPS 8

typedef struct {
    uint64_t dev;
    uint64_t ino;
    uint64_t size;
    int64_t mtime_sec;
    int64_t mtime_nsec;
    bool exists;
} GitFileStamp;

typedef struct {
    char *name;
    uint8_t oid[GIT_SHA1_BYTES];
    bool has_peeled;
    uint8_t peeled[GIT_SHA1_BYTES];
} GitPackedRef;

typedef struct {
    GitFileStamp stamp;
    GitPackedRef *entries;
    size_t count;
    size_t capacity;
    char *arena;
    size_t arena_len;
} GitPackedRefsCache;

typedef struct {
    char *name;
    uint8_t oid[GIT_SHA1_BYTES];
    char *symref; // non-NULL if symbolic ref not yet resolved
} GitRefItem;

typedef struct {
    GitRefItem *items;
    size_t count;
    size_t capacity;
} GitRefList;

static inline bool git_stamp_eq(const GitFileStamp *a, const GitFileStamp *b) {
    if (a->exists != b->exists) {
        return false;
    }
    if (!a->exists) {
        return true;
    }
    return a->dev == b->dev && a->ino == b->ino && a->size == b->size &&
           a->mtime_sec == b->mtime_sec && a->mtime_nsec == b->mtime_nsec;
}

static inline GitFileStamp git_stat_path(const char *path) {
    struct stat st;
    GitFileStamp out;
    memset(&out, 0, sizeof(out));
    if (stat(path, &st) == 0) {
        out.exists = true;
        out.dev = (uint64_t)st.st_dev;
        out.ino = (uint64_t)st.st_ino;
        out.size = (uint64_t)st.st_size;
        out.mtime_sec = (int64_t)st.st_mtim.tv_sec;
        out.mtime_nsec = (int64_t)st.st_mtim.tv_nsec;
    }
    return out;
}

static inline int git_hex_val(char c) {
    if (c >= '0' && c <= '9') {
        return c - '0';
    }
    if (c >= 'a' && c <= 'f') {
        return 10 + (c - 'a');
    }
    if (c >= 'A' && c <= 'F') {
        return 10 + (c - 'A');
    }
    return -1;
}

static inline bool git_hex_to_oid(const char *hex, size_t len, uint8_t out[GIT_SHA1_BYTES]) {
    if (len != GIT_SHA1_HEX) {
        return false;
    }
    for (size_t i = 0; i < GIT_SHA1_BYTES; i++) {
        int hi = git_hex_val(hex[i * 2]);
        int lo = git_hex_val(hex[i * 2 + 1]);
        if (hi < 0 || lo < 0) {
            return false;
        }
        out[i] = (uint8_t)((hi << 4) | lo);
    }
    return true;
}

static inline void git_oid_to_hex(const uint8_t oid[GIT_SHA1_BYTES], char out[GIT_SHA1_HEX + 1]) {
    static const char digits[] = "0123456789abcdef";
    for (size_t i = 0; i < GIT_SHA1_BYTES; i++) {
        out[i * 2] = digits[oid[i] >> 4];
        out[i * 2 + 1] = digits[oid[i] & 0x0f];
    }
    out[GIT_SHA1_HEX] = '\0';
}

static inline bool git_path_join(char *dst, size_t cap, const char *a, const char *b) {
    size_t la = strlen(a);
    size_t lb = strlen(b);
    while (la > 1 && a[la - 1] == '/') {
        la--;
    }
    bool need_slash = !(la == 1 && a[0] == '/');
    size_t total = la + (need_slash ? 1u : 0u) + lb + 1u;
    if (total > cap) {
        return false;
    }
    memcpy(dst, a, la);
    size_t pos = la;
    if (need_slash) {
        dst[pos++] = '/';
    }
    memcpy(dst + pos, b, lb);
    dst[pos + lb] = '\0';
    return true;
}

static inline bool git_resolve_rel_path(const char *base_dir, const char *rel, char *out, size_t cap) {
    char combined[GIT_PATH_MAX];
    if (rel[0] == '/') {
        if (strlen(rel) + 1 > sizeof(combined)) {
            return false;
        }
        strcpy(combined, rel);
    } else {
        if (!git_path_join(combined, sizeof(combined), base_dir, rel)) {
            return false;
        }
    }
    char resolved[PATH_MAX];
    if (realpath(combined, resolved) == NULL) {
        return false;
    }
    size_t len = strlen(resolved);
    if (len + 1 > cap) {
        return false;
    }
    memcpy(out, resolved, len + 1);
    return true;
}

// Reads a small regular file (not following symlinks if nofollow is true) into buf (NUL-terminated).
// Returns bytes read, or -1 on error/missing/too big.
static inline ssize_t git_read_small_file(const char *path, char *buf, size_t cap, bool nofollow) {
    int flags = O_RDONLY | O_CLOEXEC | O_NONBLOCK;
    if (nofollow) {
        flags |= O_NOFOLLOW;
    }
    int fd = open(path, flags);
    if (fd < 0) {
        return -1;
    }
    struct stat st;
    if (fstat(fd, &st) != 0 || !S_ISREG(st.st_mode)) {
        close(fd);
        return -1;
    }
    if ((uint64_t)st.st_size >= cap) {
        close(fd);
        return -1;
    }
    size_t total = 0;
    while (total < cap - 1) {
        ssize_t n = read(fd, buf + total, cap - 1 - total);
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
    buf[total] = '\0';
    return (ssize_t)total;
}

static inline char *git_trim_inplace(char *s) {
    while (*s == ' ' || *s == '\t' || *s == '\r' || *s == '\n') {
        s++;
    }
    size_t len = strlen(s);
    while (len > 0 && (s[len - 1] == ' ' || s[len - 1] == '\t' || s[len - 1] == '\r' || s[len - 1] == '\n')) {
        s[--len] = '\0';
    }
    return s;
}

// Resolves checkout (or bare repo dir) into canonical git_dir and common_dir.
static inline bool git_resolve_dirs(const char *checkout, char *git_dir, size_t git_cap, char *common_dir, size_t common_cap) {
    char dotgit[GIT_PATH_MAX];
    if (!git_path_join(dotgit, sizeof(dotgit), checkout, ".git")) {
        return false;
    }
    struct stat st;
    if (stat(dotgit, &st) == 0) {
        if (S_ISDIR(st.st_mode)) {
            char real_gd[PATH_MAX];
            if (realpath(dotgit, real_gd) == NULL) {
                return false;
            }
            if (strlen(real_gd) + 1 > git_cap) {
                return false;
            }
            strcpy(git_dir, real_gd);
        } else if (S_ISREG(st.st_mode)) {
            char buf[GIT_PATH_MAX + 64];
            ssize_t n = git_read_small_file(dotgit, buf, sizeof(buf), false);
            if (n < 0) {
                return false;
            }
            char *line = git_trim_inplace(buf);
            if (strncmp(line, "gitdir:", 7) != 0) {
                return false;
            }
            char *target = git_trim_inplace(line + 7);
            // Cut at newline if multi-line
            char *nl = strchr(target, '\n');
            if (nl != NULL) {
                *nl = '\0';
                target = git_trim_inplace(target);
            }
            if (target[0] == '\0') {
                return false;
            }
            if (!git_resolve_rel_path(checkout, target, git_dir, git_cap)) {
                return false;
            }
        } else {
            return false;
        }
    } else {
        // Check if `checkout` itself is a bare git directory (has HEAD and objects/)
        char head_p[GIT_PATH_MAX];
        char obj_p[GIT_PATH_MAX];
        struct stat st_h, st_o;
        if (!git_path_join(head_p, sizeof(head_p), checkout, "HEAD") ||
            !git_path_join(obj_p, sizeof(obj_p), checkout, "objects") ||
            stat(head_p, &st_h) != 0 || !S_ISREG(st_h.st_mode) ||
            stat(obj_p, &st_o) != 0 || !S_ISDIR(st_o.st_mode)) {
            return false;
        }
        char real_gd[PATH_MAX];
        if (realpath(checkout, real_gd) == NULL || strlen(real_gd) + 1 > git_cap) {
            return false;
        }
        strcpy(git_dir, real_gd);
    }

    // Check commondir inside git_dir
    char commondir_file[GIT_PATH_MAX];
    char cd_buf[GIT_PATH_MAX];
    if (git_path_join(commondir_file, sizeof(commondir_file), git_dir, "commondir") &&
        git_read_small_file(commondir_file, cd_buf, sizeof(cd_buf), false) > 0) {
        char *target = git_trim_inplace(cd_buf);
        char *nl = strchr(target, '\n');
        if (nl != NULL) {
            *nl = '\0';
            target = git_trim_inplace(target);
        }
        if (target[0] != '\0') {
            return git_resolve_rel_path(git_dir, target, common_dir, common_cap);
        }
    }
    if (strlen(git_dir) + 1 > common_cap) {
        return false;
    }
    strcpy(common_dir, git_dir);
    return true;
}

static inline bool git_dir_has_any_entry(const char *path) {
    DIR *d = opendir(path);
    if (d == NULL) {
        return false;
    }
    struct dirent *ent;
    bool has = false;
    while ((ent = readdir(d)) != NULL) {
        if (strcmp(ent->d_name, ".") != 0 && strcmp(ent->d_name, "..") != 0) {
            has = true;
            break;
        }
    }
    closedir(d);
    return has;
}

// Checks config for unsupported repository extensions (sha256, reftable, partialClone/promisor, preciousObjects, etc.)
static inline bool git_config_is_supported(const char *common_dir) {
    char cfg_path[GIT_PATH_MAX];
    if (!git_path_join(cfg_path, sizeof(cfg_path), common_dir, "config")) {
        return false;
    }
    struct stat st;
    if (stat(cfg_path, &st) != 0 || !S_ISREG(st.st_mode)) {
        return false;
    }
    if ((uint64_t)st.st_size > 1024u * 1024u) {
        return false;
    }
    size_t sz = (size_t)st.st_size;
    char *buf = (char *)malloc(sz + 1);
    if (buf == NULL) {
        return false;
    }
    ssize_t n = git_read_small_file(cfg_path, buf, sz + 1, false);
    if (n < 0) {
        free(buf);
        return false;
    }

    bool ok = true;
    bool in_extensions = false;
    bool in_core = false;
    char *p = buf;
    while (*p != '\0') {
        char *eol = strchr(p, '\n');
        if (eol != NULL) {
            *eol = '\0';
        }
        char *line = git_trim_inplace(p);
        if (line[0] == '[') {
            in_extensions = false;
            in_core = false;
            // Section header
            char sec[64];
            size_t si = 0;
            const char *q = line + 1;
            while (*q != '\0' && *q != ']' && *q != ' ' && *q != '\t' && si + 1 < sizeof(sec)) {
                sec[si++] = (char)tolower((unsigned char)*q++);
            }
            sec[si] = '\0';
            if (strcmp(sec, "extensions") == 0) {
                in_extensions = true;
            } else if (strcmp(sec, "core") == 0) {
                in_core = true;
            }
        } else if (line[0] != '\0' && line[0] != '#' && line[0] != ';') {
            char *eq = strchr(line, '=');
            if (eq != NULL) {
                *eq = '\0';
                char *key = git_trim_inplace(line);
                char *val = git_trim_inplace(eq + 1);
                // Strip inline comment outside quotes
                char *hash = strpbrk(val, "#;");
                if (hash != NULL) {
                    *hash = '\0';
                    val = git_trim_inplace(val);
                }
                for (char *k = key; *k != '\0'; k++) {
                    *k = (char)tolower((unsigned char)*k);
                }
                for (char *v = val; *v != '\0'; v++) {
                    *v = (char)tolower((unsigned char)*v);
                }
                if (in_extensions) {
                    if (strcmp(key, "objectformat") == 0 && strcmp(val, "sha1") != 0) {
                        ok = false;
                        break;
                    }
                    if (strcmp(key, "refstorage") == 0 && strcmp(val, "files") != 0) {
                        ok = false;
                        break;
                    }
                    if (strcmp(key, "partialclone") == 0) {
                        ok = false;
                        break;
                    }
                } else if (in_core) {
                    if (strcmp(key, "commitgraph") == 0 && strcmp(val, "false") == 0) {
                        // Still fine if we avoid commit-graph, or just fallback cleanly on commit-graph
                    }
                }
            }
        }
        if (eol == NULL) {
            break;
        }
        p = eol + 1;
    }
    free(buf);
    return ok;
}

// Fast check for repo features that require falling back to git:
// reftable, shallow clones, grafts, alternates, replace refs, unsupported extensions.
static inline bool git_repo_features_supported(const char *git_dir, const char *common_dir) {
    char p[GIT_PATH_MAX];
    struct stat st;

    // Reftable store
    if (git_path_join(p, sizeof(p), common_dir, "reftable") && stat(p, &st) == 0) {
        return false;
    }
    // Shallow clone
    if (git_path_join(p, sizeof(p), common_dir, "shallow") && stat(p, &st) == 0) {
        return false;
    }
    if (strcmp(git_dir, common_dir) != 0 &&
        git_path_join(p, sizeof(p), git_dir, "shallow") && stat(p, &st) == 0) {
        return false;
    }
    // Grafts
    if (git_path_join(p, sizeof(p), common_dir, "info/grafts") && stat(p, &st) == 0) {
        return false;
    }
    // Alternates (object store lives elsewhere)
    if (git_path_join(p, sizeof(p), common_dir, "objects/info/alternates") && stat(p, &st) == 0 && st.st_size > 0) {
        return false;
    }
    // Replace refs change commit parents/trees
    if (git_path_join(p, sizeof(p), common_dir, "refs/replace") && git_dir_has_any_entry(p)) {
        return false;
    }
    return true;
}

static inline void git_packed_refs_free(GitPackedRefsCache *cache) {
    free(cache->entries);
    free(cache->arena);
    memset(cache, 0, sizeof(*cache));
}

static inline int git_packed_ref_cmp(const void *a, const void *b) {
    const GitPackedRef *pa = (const GitPackedRef *)a;
    const GitPackedRef *pb = (const GitPackedRef *)b;
    return strcmp(pa->name, pb->name);
}

// Refreshes packed-refs cache if stat changed. Returns false on I/O error or unexpected format (e.g. SHA-256).
static inline bool git_packed_refs_refresh(GitPackedRefsCache *cache, const char *common_dir) {
    char path[GIT_PATH_MAX];
    if (!git_path_join(path, sizeof(path), common_dir, "packed-refs")) {
        return false;
    }
    GitFileStamp st = git_stat_path(path);
    if (git_stamp_eq(&st, &cache->stamp)) {
        return true;
    }

    git_packed_refs_free(cache);
    cache->stamp = st;
    if (!st.exists || st.size == 0) {
        return true;
    }
    if (st.size > GIT_MAX_PACKED_REFS_BYTES) {
        return false;
    }

    int fd = open(path, O_RDONLY | O_CLOEXEC);
    if (fd < 0) {
        if (errno == ENOENT) {
            cache->stamp.exists = false;
            return true;
        }
        return false;
    }
    size_t sz = (size_t)st.size;
    char *arena = (char *)malloc(sz + 1);
    if (arena == NULL) {
        close(fd);
        return false;
    }
    size_t total = 0;
    while (total < sz) {
        ssize_t n = read(fd, arena + total, sz - total);
        if (n < 0) {
            if (errno == EINTR) {
                continue;
            }
            free(arena);
            close(fd);
            return false;
        }
        if (n == 0) {
            break;
        }
        total += (size_t)n;
    }
    close(fd);
    arena[total] = '\0';

    cache->arena = arena;
    cache->arena_len = total;

    bool need_sort = false;
    char *p = arena;
    char *end = arena + total;
    while (p < end) {
        char *nl = (char *)memchr(p, '\n', (size_t)(end - p));
        char *line_end = (nl != NULL) ? nl : end;
        if (line_end > p && line_end[-1] == '\r') {
            line_end[-1] = '\0';
        }
        if (nl != NULL) {
            *nl = '\0';
        }
        size_t len = (size_t)(line_end - p);
        if (len > 0 && p[0] == '#') {
            // Comment header, e.g. `# pack-refs with: peeled fully-peeled sorted`
        } else if (len > 1 && p[0] == '^') {
            // Peeled tag target for the immediately preceding entry
            if (cache->count > 0) {
                uint8_t peeled[GIT_SHA1_BYTES];
                if (git_hex_to_oid(p + 1, len - 1, peeled)) {
                    GitPackedRef *prev = &cache->entries[cache->count - 1];
                    memcpy(prev->peeled, peeled, GIT_SHA1_BYTES);
                    prev->has_peeled = true;
                }
            }
        } else if (len > GIT_SHA1_HEX + 1 && p[GIT_SHA1_HEX] == ' ') {
            uint8_t oid[GIT_SHA1_BYTES];
            if (!git_hex_to_oid(p, GIT_SHA1_HEX, oid)) {
                git_packed_refs_free(cache);
                return false;
            }
            char *refname = p + GIT_SHA1_HEX + 1;
            // Reject if any packed replace ref exists
            if (strncmp(refname, "refs/replace/", 13) == 0) {
                git_packed_refs_free(cache);
                return false;
            }
            if (cache->count == cache->capacity) {
                size_t new_cap = cache->capacity == 0 ? 64 : cache->capacity * 2;
                GitPackedRef *ne = (GitPackedRef *)realloc(cache->entries, new_cap * sizeof(GitPackedRef));
                if (ne == NULL) {
                    git_packed_refs_free(cache);
                    return false;
                }
                cache->entries = ne;
                cache->capacity = new_cap;
            }
            if (cache->count > 0 && strcmp(cache->entries[cache->count - 1].name, refname) > 0) {
                need_sort = true;
            }
            GitPackedRef *e = &cache->entries[cache->count++];
            e->name = refname;
            memcpy(e->oid, oid, GIT_SHA1_BYTES);
            e->has_peeled = false;
            memset(e->peeled, 0, GIT_SHA1_BYTES);
        } else if (len > 0) {
            // Possibly SHA-256 or malformed packed-refs -> fallback
            git_packed_refs_free(cache);
            return false;
        }
        if (nl == NULL) {
            break;
        }
        p = nl + 1;
    }

    if (need_sort && cache->count > 1) {
        qsort(cache->entries, cache->count, sizeof(GitPackedRef), git_packed_ref_cmp);
    }
    return true;
}

static inline const GitPackedRef *git_packed_refs_find(const GitPackedRefsCache *cache, const char *name) {
    size_t lo = 0;
    size_t hi = cache->count;
    while (lo < hi) {
        size_t mid = lo + (hi - lo) / 2;
        int cmp = strcmp(cache->entries[mid].name, name);
        if (cmp == 0) {
            return &cache->entries[mid];
        }
        if (cmp < 0) {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    return NULL;
}

static inline bool git_ref_is_per_worktree(const char *name) {
    if (strcmp(name, "HEAD") == 0 ||
        strcmp(name, "FETCH_HEAD") == 0 ||
        strcmp(name, "ORIG_HEAD") == 0 ||
        strcmp(name, "MERGE_HEAD") == 0 ||
        strcmp(name, "CHERRY_PICK_HEAD") == 0 ||
        strcmp(name, "REVERT_HEAD") == 0 ||
        strcmp(name, "BISECT_HEAD") == 0 ||
        strcmp(name, "AUTO_MERGE") == 0) {
        return true;
    }
    return strncmp(name, "refs/bisect/", 12) == 0 ||
           strncmp(name, "refs/worktree/", 14) == 0 ||
           strncmp(name, "refs/rewritten/", 15) == 0;
}

static inline bool git_refname_safe(const char *name) {
    if (name[0] == '\0' || name[0] == '/') {
        return false;
    }
    if (strstr(name, "..") != NULL) {
        return false;
    }
    for (const char *p = name; *p != '\0'; p++) {
        unsigned char c = (unsigned char)*p;
        if (c <= 0x20 || c == 0x7f || c == '~' || c == '^' || c == ':' || c == '?' || c == '*' || c == '[' || c == '\\') {
            return false;
        }
    }
    return true;
}

typedef enum {
    GIT_REF_OK = 0,
    GIT_REF_NOT_FOUND = 1,
    GIT_REF_FALLBACK = 2
} GitRefStatus;

// Resolves a single exact ref name (e.g. "HEAD", "refs/heads/main", "refs/tags/v1") following symbolic refs.
// Reads loose file FIRST, then packed-refs (matching git's atomic pack semantics).
static inline GitRefStatus git_resolve_exact_ref(
    const char *git_dir,
    const char *common_dir,
    GitPackedRefsCache *packed,
    const char *name,
    uint8_t out_oid[GIT_SHA1_BYTES]
) {
    char current[GIT_PATH_MAX];
    if (strlen(name) + 1 > sizeof(current) || !git_refname_safe(name)) {
        return GIT_REF_NOT_FOUND;
    }
    strcpy(current, name);

    for (int hop = 0; hop < GIT_MAX_SYMLINK_HOPS; hop++) {
        bool per_wt = git_ref_is_per_worktree(current);
        const char *base = per_wt ? git_dir : common_dir;
        char loose_path[GIT_PATH_MAX];
        if (!git_path_join(loose_path, sizeof(loose_path), base, current)) {
            return GIT_REF_FALLBACK;
        }
        // Check loose file (do not follow symlinks on HEAD/refs -> fallback to git if symlink)
        struct stat st;
        if (lstat(loose_path, &st) == 0) {
            if (S_ISLNK(st.st_mode)) {
                return GIT_REF_FALLBACK;
            }
            if (S_ISREG(st.st_mode)) {
                char buf[512];
                ssize_t n = git_read_small_file(loose_path, buf, sizeof(buf), true);
                if (n < 0) {
                    return GIT_REF_FALLBACK;
                }
                char *trimmed = git_trim_inplace(buf);
                if (strncmp(trimmed, "ref:", 4) == 0) {
                    char *target = git_trim_inplace(trimmed + 4);
                    if (strcmp(target, "refs/heads/.invalid") == 0) {
                        return GIT_REF_FALLBACK;
                    }
                    if (!git_refname_safe(target) || strlen(target) + 1 > sizeof(current)) {
                        return GIT_REF_FALLBACK;
                    }
                    strcpy(current, target);
                    continue;
                }
                if (git_hex_to_oid(trimmed, strlen(trimmed), out_oid)) {
                    return GIT_REF_OK;
                }
                // Possibly SHA-256 or garbage
                return GIT_REF_FALLBACK;
            }
        }

        // Not loose: check packed-refs (only for non-per-worktree refs starting with refs/)
        if (!per_wt && strncmp(current, "refs/", 5) == 0) {
            if (!git_packed_refs_refresh(packed, common_dir)) {
                return GIT_REF_FALLBACK;
            }
            const GitPackedRef *pr = git_packed_refs_find(packed, current);
            if (pr != NULL) {
                memcpy(out_oid, pr->oid, GIT_SHA1_BYTES);
                return GIT_REF_OK;
            }
        }
        return GIT_REF_NOT_FOUND;
    }
    return GIT_REF_FALLBACK;
}

// DWIM ref resolution following gitrevisions(7):
//   1. <refname> (HEAD, refs/...)
//   2. refs/<refname>
//   3. refs/tags/<refname>
//   4. refs/heads/<refname>
//   5. refs/remotes/<refname>
//   6. refs/remotes/<refname>/HEAD
static inline GitRefStatus git_resolve_dwim_ref(
    const char *git_dir,
    const char *common_dir,
    GitPackedRefsCache *packed,
    const char *rev,
    uint8_t out_oid[GIT_SHA1_BYTES]
) {
    // 1. Exact
    GitRefStatus st = git_resolve_exact_ref(git_dir, common_dir, packed, rev, out_oid);
    if (st != GIT_REF_NOT_FOUND) {
        return st;
    }
    if (strncmp(rev, "refs/", 5) == 0 || strcmp(rev, "HEAD") == 0) {
        return GIT_REF_NOT_FOUND;
    }

    static const char *const prefixes[] = {
        "refs/",
        "refs/tags/",
        "refs/heads/",
        "refs/remotes/",
    };
    char candidate[GIT_PATH_MAX];
    for (size_t i = 0; i < sizeof(prefixes) / sizeof(prefixes[0]); i++) {
        int written = snprintf(candidate, sizeof(candidate), "%s%s", prefixes[i], rev);
        if (written > 0 && (size_t)written < sizeof(candidate)) {
            st = git_resolve_exact_ref(git_dir, common_dir, packed, candidate, out_oid);
            if (st != GIT_REF_NOT_FOUND) {
                return st;
            }
        }
    }
    int written = snprintf(candidate, sizeof(candidate), "refs/remotes/%s/HEAD", rev);
    if (written > 0 && (size_t)written < sizeof(candidate)) {
        st = git_resolve_exact_ref(git_dir, common_dir, packed, candidate, out_oid);
        if (st != GIT_REF_NOT_FOUND) {
            return st;
        }
    }
    return GIT_REF_NOT_FOUND;
}

static inline void git_ref_list_free(GitRefList *list) {
    for (size_t i = 0; i < list->count; i++) {
        free(list->items[i].name);
        free(list->items[i].symref);
    }
    free(list->items);
    memset(list, 0, sizeof(*list));
}

static inline bool git_ref_list_push(GitRefList *list, const char *name, const uint8_t *oid, const char *symref) {
    if (list->count == list->capacity) {
        size_t nc = list->capacity == 0 ? 64 : list->capacity * 2;
        GitRefItem *ni = (GitRefItem *)realloc(list->items, nc * sizeof(GitRefItem));
        if (ni == NULL) {
            return false;
        }
        list->items = ni;
        list->capacity = nc;
    }
    char *dup_name = strdup(name);
    if (dup_name == NULL) {
        return false;
    }
    char *dup_sym = NULL;
    if (symref != NULL) {
        dup_sym = strdup(symref);
        if (dup_sym == NULL) {
            free(dup_name);
            return false;
        }
    }
    GitRefItem *it = &list->items[list->count++];
    it->name = dup_name;
    it->symref = dup_sym;
    if (oid != NULL) {
        memcpy(it->oid, oid, GIT_SHA1_BYTES);
    } else {
        memset(it->oid, 0, GIT_SHA1_BYTES);
    }
    return true;
}

static inline int git_ref_item_cmp(const void *a, const void *b) {
    const GitRefItem *ia = (const GitRefItem *)a;
    const GitRefItem *ib = (const GitRefItem *)b;
    return strcmp(ia->name, ib->name);
}

static inline bool git_walk_loose_refs_dir(
    const char *common_dir,
    const char *rel_prefix,
    GitRefList *out,
    int depth
) {
    if (depth > 32) {
        return false;
    }
    char dir_path[GIT_PATH_MAX];
    if (!git_path_join(dir_path, sizeof(dir_path), common_dir, rel_prefix)) {
        return false;
    }
    DIR *d = opendir(dir_path);
    if (d == NULL) {
        // Missing prefix dir is normal (no loose refs under that prefix)
        return errno == ENOENT || errno == ENOTDIR;
    }
    struct dirent *ent;
    while ((ent = readdir(d)) != NULL) {
        if (ent->d_name[0] == '.' && (ent->d_name[1] == '\0' || (ent->d_name[1] == '.' && ent->d_name[2] == '\0'))) {
            continue;
        }
        size_t nlen = strlen(ent->d_name);
        if (nlen >= 5 && strcmp(ent->d_name + nlen - 5, ".lock") == 0) {
            continue;
        }
        char child_rel[GIT_PATH_MAX];
        if (!git_path_join(child_rel, sizeof(child_rel), rel_prefix, ent->d_name)) {
            closedir(d);
            return false;
        }
        char child_full[GIT_PATH_MAX];
        if (!git_path_join(child_full, sizeof(child_full), common_dir, child_rel)) {
            closedir(d);
            return false;
        }
        struct stat st;
        if (lstat(child_full, &st) != 0) {
            if (errno == ENOENT) {
                continue; // Packed or deleted concurrently
            }
            closedir(d);
            return false;
        }
        if (S_ISLNK(st.st_mode)) {
            closedir(d);
            return false; // Fallback on symlinked refs
        }
        if (S_ISDIR(st.st_mode)) {
            if (!git_walk_loose_refs_dir(common_dir, child_rel, out, depth + 1)) {
                closedir(d);
                return false;
            }
        } else if (S_ISREG(st.st_mode)) {
            char buf[512];
            ssize_t n = git_read_small_file(child_full, buf, sizeof(buf), true);
            if (n < 0) {
                if (errno == ENOENT) {
                    continue;
                }
                closedir(d);
                return false;
            }
            char *trimmed = git_trim_inplace(buf);
            if (strncmp(trimmed, "ref:", 4) == 0) {
                char *target = git_trim_inplace(trimmed + 4);
                if (!git_refname_safe(target)) {
                    closedir(d);
                    return false;
                }
                if (!git_ref_list_push(out, child_rel, NULL, target)) {
                    closedir(d);
                    return false;
                }
            } else {
                uint8_t oid[GIT_SHA1_BYTES];
                if (!git_hex_to_oid(trimmed, strlen(trimmed), oid)) {
                    closedir(d);
                    return false;
                }
                if (!git_ref_list_push(out, child_rel, oid, NULL)) {
                    closedir(d);
                    return false;
                }
            }
        }
    }
    closedir(d);
    return true;
}

static inline bool git_ref_matches_prefix(const char *refname, const char *prefix) {
    size_t plen = strlen(prefix);
    if (plen == 0) {
        return true;
    }
    if (prefix[plen - 1] == '/') {
        return strncmp(refname, prefix, plen) == 0;
    }
    return strcmp(refname, prefix) == 0 ||
           (strncmp(refname, prefix, plen) == 0 && refname[plen] == '/');
}

static inline const GitRefItem *git_ref_list_find(const GitRefList *sorted_list, const char *name) {
    size_t lo = 0;
    size_t hi = sorted_list->count;
    while (lo < hi) {
        size_t mid = lo + (hi - lo) / 2;
        int cmp = strcmp(sorted_list->items[mid].name, name);
        if (cmp == 0) {
            return &sorted_list->items[mid];
        }
        if (cmp < 0) {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    return NULL;
}

// Lists all refs matching any of `prefixes` (like `git for-each-ref`).
// Loose refs are read first, then packed-refs; loose wins on collision.
// Resolves single-step symbolic refs; returns false to request fallback if unsupported.
static inline bool git_list_refs(
    const char *git_dir,
    const char *common_dir,
    GitPackedRefsCache *packed,
    const char *const *prefixes,
    size_t prefix_count,
    GitRefList *out
) {
    memset(out, 0, sizeof(*out));
    GitRefList loose;
    memset(&loose, 0, sizeof(loose));

    const char *default_prefix = "refs/";
    const char *const *eff_prefixes = (prefix_count == 0) ? &default_prefix : prefixes;
    size_t eff_count = (prefix_count == 0) ? 1 : prefix_count;

    // 1. Walk loose refs FIRST
    for (size_t i = 0; i < eff_count; i++) {
        const char *pfx = eff_prefixes[i];
        if (!git_refname_safe(pfx)) {
            git_ref_list_free(&loose);
            return false;
        }
        if (git_ref_is_per_worktree(pfx)) {
            git_ref_list_free(&loose);
            return false;
        }
        char clean[GIT_PATH_MAX];
        size_t plen = strlen(pfx);
        if (plen >= sizeof(clean)) {
            git_ref_list_free(&loose);
            return false;
        }
        memcpy(clean, pfx, plen + 1);
        while (plen > 0 && clean[plen - 1] == '/') {
            clean[--plen] = '\0';
        }
        if (clean[0] == '\0') {
            strcpy(clean, "refs");
        }

        // Check if `clean` itself is a loose ref file (exact ref prefix without trailing slash)
        char full[GIT_PATH_MAX];
        struct stat st;
        if (git_path_join(full, sizeof(full), common_dir, clean) && lstat(full, &st) == 0) {
            if (S_ISLNK(st.st_mode)) {
                git_ref_list_free(&loose);
                return false;
            }
            if (S_ISREG(st.st_mode) && pfx[strlen(pfx) - 1] != '/') {
                char buf[512];
                ssize_t n = git_read_small_file(full, buf, sizeof(buf), true);
                if (n < 0) {
                    git_ref_list_free(&loose);
                    return false;
                }
                char *trimmed = git_trim_inplace(buf);
                if (strncmp(trimmed, "ref:", 4) == 0) {
                    char *target = git_trim_inplace(trimmed + 4);
                    if (!git_refname_safe(target) || !git_ref_list_push(&loose, clean, NULL, target)) {
                        git_ref_list_free(&loose);
                        return false;
                    }
                } else {
                    uint8_t oid[GIT_SHA1_BYTES];
                    if (!git_hex_to_oid(trimmed, strlen(trimmed), oid) || !git_ref_list_push(&loose, clean, oid, NULL)) {
                        git_ref_list_free(&loose);
                        return false;
                    }
                }
            } else if (S_ISDIR(st.st_mode)) {
                if (!git_walk_loose_refs_dir(common_dir, clean, &loose, 0)) {
                    git_ref_list_free(&loose);
                    return false;
                }
            }
        }
    }

    // Sort and deduplicate loose refs (overlapping prefixes may visit same ref twice)
    if (loose.count > 1) {
        qsort(loose.items, loose.count, sizeof(GitRefItem), git_ref_item_cmp);
        size_t w = 1;
        for (size_t r = 1; r < loose.count; r++) {
            if (strcmp(loose.items[r].name, loose.items[w - 1].name) == 0) {
                free(loose.items[r].name);
                free(loose.items[r].symref);
            } else {
                loose.items[w++] = loose.items[r];
            }
        }
        loose.count = w;
    }

    // 2. Refresh packed-refs AFTER loose walk
    if (!git_packed_refs_refresh(packed, common_dir)) {
        git_ref_list_free(&loose);
        return false;
    }

    // 3. Emit resolved loose refs
    for (size_t i = 0; i < loose.count; i++) {
        const GitRefItem *it = &loose.items[i];
        if (it->symref != NULL) {
            uint8_t target_oid[GIT_SHA1_BYTES];
            GitRefStatus st = git_resolve_exact_ref(git_dir, common_dir, packed, it->symref, target_oid);
            if (st == GIT_REF_FALLBACK) {
                git_ref_list_free(&loose);
                git_ref_list_free(out);
                return false;
            }
            if (st == GIT_REF_NOT_FOUND) {
                // Dangling symbolic ref -> git for-each-ref omits it
                continue;
            }
            if (!git_ref_list_push(out, it->name, target_oid, NULL)) {
                git_ref_list_free(&loose);
                git_ref_list_free(out);
                return false;
            }
        } else {
            if (!git_ref_list_push(out, it->name, it->oid, NULL)) {
                git_ref_list_free(&loose);
                git_ref_list_free(out);
                return false;
            }
        }
    }

    // 4. Emit packed refs matching prefixes that aren't shadowed by loose refs
    for (size_t i = 0; i < packed->count; i++) {
        const GitPackedRef *pr = &packed->entries[i];
        bool matched = false;
        for (size_t j = 0; j < eff_count; j++) {
            if (git_ref_matches_prefix(pr->name, eff_prefixes[j])) {
                matched = true;
                break;
            }
        }
        if (!matched) {
            continue;
        }
        if (git_ref_list_find(&loose, pr->name) != NULL) {
            continue;
        }
        if (!git_ref_list_push(out, pr->name, pr->oid, NULL)) {
            git_ref_list_free(&loose);
            git_ref_list_free(out);
            return false;
        }
    }

    git_ref_list_free(&loose);

    if (out->count > 1) {
        qsort(out->items, out->count, sizeof(GitRefItem), git_ref_item_cmp);
    }
    return true;
}

#endif // INTENTIC_GIT_REFS_H
