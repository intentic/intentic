// Loose object + mmap'd packfile v2 (.idx + .pack) ODB reader for gitd.
// Uses runtime dlopen("libz.so.1") with the standard 5-symbol zlib ABI so compilation needs
// zero zlib-dev headers. Supports OBJ_COMMIT, OBJ_TREE, OBJ_BLOB, OBJ_TAG, OBJ_OFS_DELTA,
// and OBJ_REF_DELTA with bounded recursion depth, size caps, and a small LRU object cache.
#ifndef INTENTIC_GIT_ODB_H
#define INTENTIC_GIT_ODB_H

#include <dlfcn.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

#include "git-refs.h"

// -------------------------------------------------------------------------------------------------
// Minimal zlib ABI loaded dynamically from libz.so.1 (no zlib.h required)

#define GIT_Z_NO_FLUSH 0
#define GIT_Z_FINISH 4
#define GIT_Z_OK 0
#define GIT_Z_STREAM_END 1
#define GIT_Z_BUF_ERROR (-5)

typedef struct git_z_stream_s {
    const uint8_t *next_in;
    unsigned int avail_in;
    unsigned long total_in;
    uint8_t *next_out;
    unsigned int avail_out;
    unsigned long total_out;
    const char *msg;
    void *state;
    void *(*zalloc)(void *, unsigned int, unsigned int);
    void (*zfree)(void *, void *);
    void *opaque;
    int data_type;
    unsigned long adler;
    unsigned long reserved;
} GitZStream;

typedef int (*GitInflateInitFn)(GitZStream *strm, const char *version, int stream_size);
typedef int (*GitInflateFn)(GitZStream *strm, int flush);
typedef int (*GitInflateEndFn)(GitZStream *strm);
typedef const char *(*GitZlibVersionFn)(void);

typedef struct {
    void *handle;
    GitInflateInitFn inflate_init;
    GitInflateFn inflate;
    GitInflateEndFn inflate_end;
    const char *version;
    bool ready;
} GitZlib;

static GitZlib g_git_zlib;

static inline bool git_zlib_init(void) {
    if (g_git_zlib.ready) {
        return true;
    }
    void *h = dlopen("libz.so.1", RTLD_LAZY);
    if (h == NULL) {
        h = dlopen("libz.so", RTLD_LAZY);
    }
    if (h == NULL) {
        return false;
    }
    GitInflateInitFn init_fn = NULL;
    GitInflateFn inf_fn = NULL;
    GitInflateEndFn end_fn = NULL;
    GitZlibVersionFn ver_fn = NULL;
    void *s_init = dlsym(h, "inflateInit_");
    void *s_inf = dlsym(h, "inflate");
    void *s_end = dlsym(h, "inflateEnd");
    void *s_ver = dlsym(h, "zlibVersion");
    if (s_init == NULL || s_inf == NULL || s_end == NULL) {
        dlclose(h);
        return false;
    }
    memcpy(&init_fn, &s_init, sizeof(init_fn));
    memcpy(&inf_fn, &s_inf, sizeof(inf_fn));
    memcpy(&end_fn, &s_end, sizeof(end_fn));
    if (s_ver != NULL) {
        memcpy(&ver_fn, &s_ver, sizeof(ver_fn));
    }
    const char *ver = (ver_fn != NULL) ? ver_fn() : "1.2.11";
    g_git_zlib.handle = h;
    g_git_zlib.inflate_init = init_fn;
    g_git_zlib.inflate = inf_fn;
    g_git_zlib.inflate_end = end_fn;
    g_git_zlib.version = (ver != NULL && ver[0] != '\0') ? ver : "1.2.11";
    g_git_zlib.ready = true;
    return true;
}

static inline void git_zlib_shutdown(void) {
    if (g_git_zlib.handle != NULL) {
        dlclose(g_git_zlib.handle);
    }
    memset(&g_git_zlib, 0, sizeof(g_git_zlib));
}

// -------------------------------------------------------------------------------------------------
// Git object types & constants

typedef enum {
    GIT_OBJ_NONE = 0,
    GIT_OBJ_COMMIT = 1,
    GIT_OBJ_TREE = 2,
    GIT_OBJ_BLOB = 3,
    GIT_OBJ_TAG = 4,
    GIT_OBJ_OFS_DELTA = 6,
    GIT_OBJ_REF_DELTA = 7
} GitObjType;

#define GIT_ODB_MAX_DELTA_DEPTH 64
#define GIT_ODB_MAX_OBJ_BYTES (16u * 1024u * 1024u)
#define GIT_ODB_MAX_COMMIT_BYTES (2u * 1024u * 1024u)
#define GIT_ODB_MAX_PACKS 128
#define GIT_ODB_LRU_SLOTS 512
#define GIT_ODB_LRU_MAX_BYTES (4u * 1024u * 1024u)
#define GIT_ODB_LRU_MAX_ENTRY_BYTES (64u * 1024u)

static inline uint32_t git_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) | ((uint32_t)p[2] << 8) | (uint32_t)p[3];
}

static inline uint64_t git_be64(const uint8_t *p) {
    return ((uint64_t)git_be32(p) << 32) | (uint64_t)git_be32(p + 4);
}

// -------------------------------------------------------------------------------------------------
// Packfile v2 (.idx + .pack) mapping

typedef struct {
    char *idx_path;
    uint8_t *idx_map;
    size_t idx_size;
    uint8_t *pack_map;
    size_t pack_size;
    uint32_t object_count;
    const uint8_t *fanout;      // 256 * 4 bytes
    const uint8_t *oid_table;   // object_count * 20 bytes
    const uint8_t *off32_table; // object_count * 4 bytes
    const uint8_t *off64_table; // variable, after off32_table
    size_t off64_count;
} GitPack;

typedef struct {
    uint8_t oid[GIT_SHA1_BYTES];
    GitObjType type;
    uint8_t *data;
    size_t size;
    uint64_t tick;
    bool occupied;
} GitOdbCacheEntry;

typedef struct {
    GitFileStamp pack_dir_stamp;
    GitPack *packs;
    size_t pack_count;
    bool packs_loaded;
    bool has_unsupported_pack;

    // Small LRU cache of recently decoded objects (commits/tags/delta bases)
    GitOdbCacheEntry cache[GIT_ODB_LRU_SLOTS];
    size_t cache_bytes;
    uint64_t cache_tick;
} GitOdb;

static inline void git_pack_close(GitPack *p) {
    if (p->idx_map != NULL && p->idx_map != MAP_FAILED) {
        munmap(p->idx_map, p->idx_size);
    }
    if (p->pack_map != NULL && p->pack_map != MAP_FAILED) {
        munmap(p->pack_map, p->pack_size);
    }
    free(p->idx_path);
    memset(p, 0, sizeof(*p));
}

static inline void git_odb_cache_clear(GitOdb *odb) {
    for (size_t i = 0; i < GIT_ODB_LRU_SLOTS; i++) {
        free(odb->cache[i].data);
        odb->cache[i].data = NULL;
        odb->cache[i].occupied = false;
        odb->cache[i].size = 0;
    }
    odb->cache_bytes = 0;
}

static inline void git_odb_free(GitOdb *odb) {
    for (size_t i = 0; i < odb->pack_count; i++) {
        git_pack_close(&odb->packs[i]);
    }
    free(odb->packs);
    git_odb_cache_clear(odb);
    memset(odb, 0, sizeof(*odb));
}

static inline bool git_pack_open(const char *idx_path, GitPack *out) {
    memset(out, 0, sizeof(*out));
    size_t ilen = strlen(idx_path);
    if (ilen < 5 || strcmp(idx_path + ilen - 4, ".idx") != 0) {
        return false;
    }

    char pack_path[GIT_PATH_MAX];
    if (ilen + 2 >= sizeof(pack_path)) {
        return false;
    }
    memcpy(pack_path, idx_path, ilen - 4);
    memcpy(pack_path + ilen - 4, ".pack", 6);

    int ifd = open(idx_path, O_RDONLY | O_CLOEXEC);
    if (ifd < 0) {
        return false;
    }
    struct stat ist;
    if (fstat(ifd, &ist) != 0 || !S_ISREG(ist.st_mode) || ist.st_size < (off_t)(8 + 256 * 4 + 40)) {
        close(ifd);
        return false;
    }
    size_t idx_size = (size_t)ist.st_size;
    uint8_t *idx_map = (uint8_t *)mmap(NULL, idx_size, PROT_READ, MAP_PRIVATE, ifd, 0);
    close(ifd);
    if (idx_map == MAP_FAILED) {
        return false;
    }

    // Verify pack index v2 header: 0xff 0x74 0x4f 0x63, version == 2
    if (idx_map[0] != 0xff || idx_map[1] != 't' || idx_map[2] != 'O' || idx_map[3] != 'c' ||
        git_be32(idx_map + 4) != 2u) {
        munmap(idx_map, idx_size);
        return false;
    }

    const uint8_t *fanout = idx_map + 8;
    uint32_t prev = 0;
    for (int i = 0; i < 256; i++) {
        uint32_t cur = git_be32(fanout + (size_t)i * 4);
        if (cur < prev) {
            munmap(idx_map, idx_size);
            return false;
        }
        prev = cur;
    }
    uint32_t count = prev;
    size_t oid_off = 8u + 256u * 4u;
    size_t crc_off = oid_off + (size_t)count * GIT_SHA1_BYTES;
    size_t off32_off = crc_off + (size_t)count * 4u;
    size_t off64_off = off32_off + (size_t)count * 4u;
    if (off64_off + 40u > idx_size) {
        munmap(idx_map, idx_size);
        return false;
    }
    size_t off64_bytes = idx_size - 40u - off64_off;
    if ((off64_bytes % 8u) != 0) {
        munmap(idx_map, idx_size);
        return false;
    }

    int pfd = open(pack_path, O_RDONLY | O_CLOEXEC);
    if (pfd < 0) {
        munmap(idx_map, idx_size);
        return false;
    }
    struct stat pst;
    if (fstat(pfd, &pst) != 0 || !S_ISREG(pst.st_mode) || pst.st_size < 32) {
        close(pfd);
        munmap(idx_map, idx_size);
        return false;
    }
    size_t pack_size = (size_t)pst.st_size;
    uint8_t *pack_map = (uint8_t *)mmap(NULL, pack_size, PROT_READ, MAP_PRIVATE, pfd, 0);
    close(pfd);
    if (pack_map == MAP_FAILED) {
        munmap(idx_map, idx_size);
        return false;
    }

    // Verify packfile header: "PACK", version 2 (or 3)
    if (memcmp(pack_map, "PACK", 4) != 0) {
        munmap(pack_map, pack_size);
        munmap(idx_map, idx_size);
        return false;
    }
    uint32_t pver = git_be32(pack_map + 4);
    if (pver != 2u && pver != 3u) {
        munmap(pack_map, pack_size);
        munmap(idx_map, idx_size);
        return false;
    }

    out->idx_path = strdup(idx_path);
    if (out->idx_path == NULL) {
        munmap(pack_map, pack_size);
        munmap(idx_map, idx_size);
        return false;
    }
    out->idx_map = idx_map;
    out->idx_size = idx_size;
    out->pack_map = pack_map;
    out->pack_size = pack_size;
    out->object_count = count;
    out->fanout = fanout;
    out->oid_table = idx_map + oid_off;
    out->off32_table = idx_map + off32_off;
    out->off64_table = idx_map + off64_off;
    out->off64_count = off64_bytes / 8u;
    return true;
}

static inline int git_pack_size_desc_cmp(const void *a, const void *b) {
    const GitPack *pa = (const GitPack *)a;
    const GitPack *pb = (const GitPack *)b;
    if (pa->object_count > pb->object_count) {
        return -1;
    }
    if (pa->object_count < pb->object_count) {
        return 1;
    }
    return 0;
}

// Stat-validates objects/pack directory and reloads pack mappings when packs change.
static inline bool git_odb_refresh_packs(GitOdb *odb, const char *common_dir) {
    char pack_dir[GIT_PATH_MAX];
    if (!git_path_join(pack_dir, sizeof(pack_dir), common_dir, "objects/pack")) {
        return false;
    }
    GitFileStamp st = git_stat_path(pack_dir);
    if (odb->packs_loaded && git_stamp_eq(&st, &odb->pack_dir_stamp)) {
        return !odb->has_unsupported_pack;
    }

    for (size_t i = 0; i < odb->pack_count; i++) {
        git_pack_close(&odb->packs[i]);
    }
    free(odb->packs);
    odb->packs = NULL;
    odb->pack_count = 0;
    odb->pack_dir_stamp = st;
    odb->packs_loaded = true;
    odb->has_unsupported_pack = false;

    if (!st.exists) {
        return true;
    }

    DIR *d = opendir(pack_dir);
    if (d == NULL) {
        return errno == ENOENT;
    }
    size_t cap = 0;
    struct dirent *ent;
    while ((ent = readdir(d)) != NULL) {
        size_t len = strlen(ent->d_name);
        if (len < 5 || strcmp(ent->d_name + len - 4, ".idx") != 0) {
            continue;
        }
        char idx_path[GIT_PATH_MAX];
        if (!git_path_join(idx_path, sizeof(idx_path), pack_dir, ent->d_name)) {
            continue;
        }
        // Check if corresponding .promisor file exists (partial clone -> fallback)
        char prom_path[GIT_PATH_MAX];
        if (strlen(idx_path) + 6 < sizeof(prom_path)) {
            size_t base_len = strlen(idx_path) - 4;
            memcpy(prom_path, idx_path, base_len);
            memcpy(prom_path + base_len, ".promisor", 10);
            struct stat pst;
            if (stat(prom_path, &pst) == 0) {
                odb->has_unsupported_pack = true;
                break;
            }
        }
        if (odb->pack_count >= GIT_ODB_MAX_PACKS) {
            odb->has_unsupported_pack = true;
            break;
        }
        GitPack pack;
        if (!git_pack_open(idx_path, &pack)) {
            // Could be pack v1 index or concurrently deleted during gc; mark unsupported to stay safe
            struct stat check_st;
            if (stat(idx_path, &check_st) == 0) {
                odb->has_unsupported_pack = true;
                break;
            }
            continue;
        }
        if (odb->pack_count == cap) {
            size_t ncap = cap == 0 ? 8 : cap * 2;
            GitPack *np = (GitPack *)realloc(odb->packs, ncap * sizeof(GitPack));
            if (np == NULL) {
                git_pack_close(&pack);
                closedir(d);
                return false;
            }
            odb->packs = np;
            cap = ncap;
        }
        odb->packs[odb->pack_count++] = pack;
    }
    closedir(d);

    if (odb->has_unsupported_pack) {
        return false;
    }
    // Search largest packs first for highest hit rate
    if (odb->pack_count > 1) {
        qsort(odb->packs, odb->pack_count, sizeof(GitPack), git_pack_size_desc_cmp);
    }
    return true;
}

static inline bool git_pack_find_oid(const GitPack *pack, const uint8_t oid[GIT_SHA1_BYTES], uint64_t *out_offset) {
    uint8_t first = oid[0];
    uint32_t lo = (first == 0) ? 0u : git_be32(pack->fanout + (size_t)(first - 1) * 4u);
    uint32_t hi = git_be32(pack->fanout + (size_t)first * 4u);
    while (lo < hi) {
        uint32_t mid = lo + (hi - lo) / 2u;
        int cmp = memcmp(pack->oid_table + (size_t)mid * GIT_SHA1_BYTES, oid, GIT_SHA1_BYTES);
        if (cmp == 0) {
            uint32_t off32 = git_be32(pack->off32_table + (size_t)mid * 4u);
            if ((off32 & 0x80000000u) == 0) {
                *out_offset = (uint64_t)off32;
                return true;
            }
            uint32_t idx64 = off32 & 0x7fffffffu;
            if ((size_t)idx64 >= pack->off64_count) {
                return false;
            }
            *out_offset = git_be64(pack->off64_table + (size_t)idx64 * 8u);
            return true;
        }
        if (cmp < 0) {
            lo = mid + 1u;
        } else {
            hi = mid;
        }
    }
    return false;
}

// -------------------------------------------------------------------------------------------------
// Zlib inflate helper

static inline bool git_zlib_inflate_buf(
    const uint8_t *src,
    size_t src_len,
    size_t expected_out,
    size_t max_out,
    uint8_t **out_buf,
    size_t *out_len
) {
    if (!git_zlib_init()) {
        return false;
    }
    if (expected_out > max_out) {
        return false;
    }
    size_t cap = expected_out > 0 ? expected_out + 1u : 256u;
    if (cap > max_out + 1u) {
        cap = max_out + 1u;
    }
    uint8_t *buf = (uint8_t *)malloc(cap);
    if (buf == NULL) {
        return false;
    }

    GitZStream strm;
    memset(&strm, 0, sizeof(strm));
    if (g_git_zlib.inflate_init(&strm, g_git_zlib.version, (int)sizeof(strm)) != GIT_Z_OK) {
        free(buf);
        return false;
    }

    size_t in_pos = 0;
    size_t out_pos = 0;
    bool ok = false;
    for (;;) {
        if (strm.avail_in == 0 && in_pos < src_len) {
            size_t chunk = src_len - in_pos;
            if (chunk > 0x7fffffffu) {
                chunk = 0x7fffffffu;
            }
            strm.next_in = src + in_pos;
            strm.avail_in = (unsigned int)chunk;
            in_pos += chunk;
        }
        if (out_pos >= cap - 1u) {
            if (out_pos >= max_out) {
                break;
            }
            size_t ncap = cap * 2u;
            if (ncap > max_out + 1u) {
                ncap = max_out + 1u;
            }
            uint8_t *nb = (uint8_t *)realloc(buf, ncap);
            if (nb == NULL) {
                break;
            }
            buf = nb;
            cap = ncap;
        }
        size_t avail = (cap - 1u) - out_pos;
        if (avail > 0x7fffffffu) {
            avail = 0x7fffffffu;
        }
        strm.next_out = buf + out_pos;
        strm.avail_out = (unsigned int)avail;

        int rc = g_git_zlib.inflate(&strm, GIT_Z_NO_FLUSH);
        out_pos += avail - strm.avail_out;
        if (rc == GIT_Z_STREAM_END) {
            ok = true;
            break;
        }
        if (rc != GIT_Z_OK && rc != GIT_Z_BUF_ERROR) {
            break;
        }
        if (rc == GIT_Z_BUF_ERROR && strm.avail_in == 0 && in_pos >= src_len) {
            break;
        }
    }
    g_git_zlib.inflate_end(&strm);

    if (!ok) {
        free(buf);
        return false;
    }
    buf[out_pos] = '\0';
    *out_buf = buf;
    *out_len = out_pos;
    return true;
}

// -------------------------------------------------------------------------------------------------
// Git delta application (gitformat-pack(5))

static inline bool git_delta_read_size(const uint8_t *delta, size_t len, size_t *pos, size_t *out) {
    size_t val = 0;
    unsigned int shift = 0;
    while (*pos < len) {
        uint8_t c = delta[(*pos)++];
        if (shift >= 63) {
            return false;
        }
        val |= (size_t)(c & 0x7fu) << shift;
        if ((c & 0x80u) == 0) {
            *out = val;
            return true;
        }
        shift += 7;
    }
    return false;
}

static inline bool git_apply_delta(
    const uint8_t *base,
    size_t base_len,
    const uint8_t *delta,
    size_t delta_len,
    size_t max_out,
    uint8_t **out_buf,
    size_t *out_len
) {
    size_t pos = 0;
    size_t src_sz = 0;
    size_t dst_sz = 0;
    if (!git_delta_read_size(delta, delta_len, &pos, &src_sz) ||
        !git_delta_read_size(delta, delta_len, &pos, &dst_sz)) {
        return false;
    }
    if (src_sz != base_len || dst_sz > max_out) {
        return false;
    }
    uint8_t *out = (uint8_t *)malloc(dst_sz + 1u);
    if (out == NULL) {
        return false;
    }
    size_t out_pos = 0;
    while (pos < delta_len) {
        uint8_t cmd = delta[pos++];
        if ((cmd & 0x80u) != 0) {
            size_t cp_off = 0;
            size_t cp_size = 0;
            if (cmd & 0x01u) { if (pos >= delta_len) goto fail; cp_off |= (size_t)delta[pos++]; }
            if (cmd & 0x02u) { if (pos >= delta_len) goto fail; cp_off |= (size_t)delta[pos++] << 8; }
            if (cmd & 0x04u) { if (pos >= delta_len) goto fail; cp_off |= (size_t)delta[pos++] << 16; }
            if (cmd & 0x08u) { if (pos >= delta_len) goto fail; cp_off |= (size_t)delta[pos++] << 24; }
            if (cmd & 0x10u) { if (pos >= delta_len) goto fail; cp_size |= (size_t)delta[pos++]; }
            if (cmd & 0x20u) { if (pos >= delta_len) goto fail; cp_size |= (size_t)delta[pos++] << 8; }
            if (cmd & 0x40u) { if (pos >= delta_len) goto fail; cp_size |= (size_t)delta[pos++] << 16; }
            if (cp_size == 0) {
                cp_size = 0x10000u;
            }
            if (cp_off > base_len || cp_size > base_len - cp_off || cp_size > dst_sz - out_pos) {
                goto fail;
            }
            memcpy(out + out_pos, base + cp_off, cp_size);
            out_pos += cp_size;
        } else if (cmd != 0) {
            size_t lit = (size_t)cmd;
            if (lit > delta_len - pos || lit > dst_sz - out_pos) {
                goto fail;
            }
            memcpy(out + out_pos, delta + pos, lit);
            pos += lit;
            out_pos += lit;
        } else {
            goto fail;
        }
    }
    if (out_pos != dst_sz) {
        goto fail;
    }
    out[dst_sz] = '\0';
    *out_buf = out;
    *out_len = dst_sz;
    return true;

fail:
    free(out);
    return false;
}

// -------------------------------------------------------------------------------------------------
// Object LRU cache helpers

static inline bool git_odb_cache_get(
    GitOdb *odb,
    const uint8_t oid[GIT_SHA1_BYTES],
    GitObjType *out_type,
    uint8_t **out_data,
    size_t *out_size
) {
    for (size_t i = 0; i < GIT_ODB_LRU_SLOTS; i++) {
        GitOdbCacheEntry *e = &odb->cache[i];
        if (e->occupied && memcmp(e->oid, oid, GIT_SHA1_BYTES) == 0) {
            e->tick = ++odb->cache_tick;
            uint8_t *copy = (uint8_t *)malloc(e->size + 1u);
            if (copy == NULL) {
                return false;
            }
            memcpy(copy, e->data, e->size);
            copy[e->size] = '\0';
            *out_type = e->type;
            *out_data = copy;
            *out_size = e->size;
            return true;
        }
    }
    return false;
}

static inline void git_odb_cache_put(
    GitOdb *odb,
    const uint8_t oid[GIT_SHA1_BYTES],
    GitObjType type,
    const uint8_t *data,
    size_t size
) {
    if (size > GIT_ODB_LRU_MAX_ENTRY_BYTES) {
        return;
    }
    // Check if already cached
    size_t victim = 0;
    uint64_t oldest_tick = UINT64_MAX;
    for (size_t i = 0; i < GIT_ODB_LRU_SLOTS; i++) {
        GitOdbCacheEntry *e = &odb->cache[i];
        if (e->occupied && memcmp(e->oid, oid, GIT_SHA1_BYTES) == 0) {
            e->tick = ++odb->cache_tick;
            return;
        }
        if (!e->occupied) {
            victim = i;
            oldest_tick = 0;
            break;
        }
        if (e->tick < oldest_tick) {
            oldest_tick = e->tick;
            victim = i;
        }
    }
    // Evict until under byte cap
    while (odb->cache_bytes + size > GIT_ODB_LRU_MAX_BYTES) {
        size_t ev = GIT_ODB_LRU_SLOTS;
        uint64_t ev_tick = UINT64_MAX;
        for (size_t i = 0; i < GIT_ODB_LRU_SLOTS; i++) {
            if (odb->cache[i].occupied && odb->cache[i].tick < ev_tick) {
                ev_tick = odb->cache[i].tick;
                ev = i;
            }
        }
        if (ev == GIT_ODB_LRU_SLOTS) {
            break;
        }
        odb->cache_bytes -= odb->cache[ev].size;
        free(odb->cache[ev].data);
        odb->cache[ev].data = NULL;
        odb->cache[ev].occupied = false;
        odb->cache[ev].size = 0;
        victim = ev;
    }

    uint8_t *copy = (uint8_t *)malloc(size + 1u);
    if (copy == NULL) {
        return;
    }
    memcpy(copy, data, size);
    copy[size] = '\0';

    GitOdbCacheEntry *slot = &odb->cache[victim];
    if (slot->occupied) {
        odb->cache_bytes -= slot->size;
        free(slot->data);
    }
    memcpy(slot->oid, oid, GIT_SHA1_BYTES);
    slot->type = type;
    slot->data = copy;
    slot->size = size;
    slot->tick = ++odb->cache_tick;
    slot->occupied = true;
    odb->cache_bytes += size;
}

// -------------------------------------------------------------------------------------------------
// Loose + Pack object reading

static inline bool git_odb_read_loose(
    const char *common_dir,
    const uint8_t oid[GIT_SHA1_BYTES],
    size_t max_bytes,
    GitObjType *out_type,
    uint8_t **out_data,
    size_t *out_size
) {
    char hex[GIT_SHA1_HEX + 1];
    git_oid_to_hex(oid, hex);
    char rel[64];
    snprintf(rel, sizeof(rel), "objects/%.2s/%s", hex, hex + 2);
    char path[GIT_PATH_MAX];
    if (!git_path_join(path, sizeof(path), common_dir, rel)) {
        return false;
    }
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    if (fd < 0) {
        return false;
    }
    struct stat st;
    if (fstat(fd, &st) != 0 || !S_ISREG(st.st_mode) || st.st_size <= 0 || (uint64_t)st.st_size > max_bytes) {
        close(fd);
        return false;
    }
    size_t csz = (size_t)st.st_size;
    uint8_t *cbuf = (uint8_t *)malloc(csz);
    if (cbuf == NULL) {
        close(fd);
        return false;
    }
    size_t total = 0;
    while (total < csz) {
        ssize_t n = read(fd, cbuf + total, csz - total);
        if (n < 0) {
            if (errno == EINTR) {
                continue;
            }
            free(cbuf);
            close(fd);
            return false;
        }
        if (n == 0) {
            break;
        }
        total += (size_t)n;
    }
    close(fd);

    uint8_t *raw = NULL;
    size_t raw_len = 0;
    bool ok = git_zlib_inflate_buf(cbuf, total, total * 2u, max_bytes + 64u, &raw, &raw_len);
    free(cbuf);
    if (!ok) {
        return false;
    }

    // Header: "<type> <size>\0<body>"
    uint8_t *nul = (uint8_t *)memchr(raw, '\0', raw_len < 64u ? raw_len : 64u);
    if (nul == NULL) {
        free(raw);
        return false;
    }
    size_t hdr_len = (size_t)(nul - raw);
    char hdr[64];
    memcpy(hdr, raw, hdr_len);
    hdr[hdr_len] = '\0';

    char *sp = strchr(hdr, ' ');
    if (sp == NULL) {
        free(raw);
        return false;
    }
    *sp = '\0';
    GitObjType type = GIT_OBJ_NONE;
    if (strcmp(hdr, "commit") == 0) {
        type = GIT_OBJ_COMMIT;
    } else if (strcmp(hdr, "tree") == 0) {
        type = GIT_OBJ_TREE;
    } else if (strcmp(hdr, "blob") == 0) {
        type = GIT_OBJ_BLOB;
    } else if (strcmp(hdr, "tag") == 0) {
        type = GIT_OBJ_TAG;
    } else {
        free(raw);
        return false;
    }

    char *endptr = NULL;
    unsigned long declared = strtoul(sp + 1, &endptr, 10);
    size_t body_len = raw_len - (hdr_len + 1u);
    if (endptr == sp + 1 || *endptr != '\0' || declared != body_len || body_len > max_bytes) {
        free(raw);
        return false;
    }

    uint8_t *body = (uint8_t *)malloc(body_len + 1u);
    if (body == NULL) {
        free(raw);
        return false;
    }
    memcpy(body, nul + 1, body_len);
    body[body_len] = '\0';
    free(raw);

    *out_type = type;
    *out_data = body;
    *out_size = body_len;
    return true;
}

static inline bool git_odb_read_object_depth(
    GitOdb *odb,
    const char *common_dir,
    const uint8_t oid[GIT_SHA1_BYTES],
    size_t max_bytes,
    int depth,
    GitObjType *out_type,
    uint8_t **out_data,
    size_t *out_size
);

static inline bool git_pack_read_at(
    GitOdb *odb,
    const char *common_dir,
    const GitPack *pack,
    uint64_t offset,
    size_t max_bytes,
    int depth,
    GitObjType *out_type,
    uint8_t **out_data,
    size_t *out_size
) {
    if (depth > GIT_ODB_MAX_DELTA_DEPTH) {
        return false;
    }
    if (offset < 12u || offset >= pack->pack_size - 20u) {
        return false;
    }

    const uint8_t *p = pack->pack_map;
    size_t pos = (size_t)offset;
    size_t end = pack->pack_size - 20u;

    uint8_t c = p[pos++];
    GitObjType type = (GitObjType)((c >> 4) & 0x07u);
    size_t sz = (size_t)(c & 0x0fu);
    unsigned int shift = 4;
    while ((c & 0x80u) != 0) {
        if (pos >= end || shift >= 60) {
            return false;
        }
        c = p[pos++];
        sz |= (size_t)(c & 0x7fu) << shift;
        shift += 7;
    }
    if (sz > max_bytes) {
        return false;
    }

    if (type == GIT_OBJ_COMMIT || type == GIT_OBJ_TREE || type == GIT_OBJ_BLOB || type == GIT_OBJ_TAG) {
        uint8_t *buf = NULL;
        size_t len = 0;
        if (!git_zlib_inflate_buf(p + pos, end - pos, sz, max_bytes, &buf, &len)) {
            return false;
        }
        if (len != sz) {
            free(buf);
            return false;
        }
        *out_type = type;
        *out_data = buf;
        *out_size = len;
        return true;
    }

    if (type == GIT_OBJ_OFS_DELTA) {
        if (pos >= end) {
            return false;
        }
        c = p[pos++];
        uint64_t back = (uint64_t)(c & 0x7fu);
        while ((c & 0x80u) != 0) {
            if (pos >= end || back > (UINT64_MAX >> 8)) {
                return false;
            }
            c = p[pos++];
            back = ((back + 1u) << 7) | (uint64_t)(c & 0x7fu);
        }
        if (back == 0 || back >= offset) {
            return false;
        }
        uint64_t base_off = offset - back;

        uint8_t *delta = NULL;
        size_t delta_len = 0;
        if (!git_zlib_inflate_buf(p + pos, end - pos, sz, max_bytes, &delta, &delta_len)) {
            return false;
        }
        if (delta_len != sz) {
            free(delta);
            return false;
        }

        GitObjType base_type = GIT_OBJ_NONE;
        uint8_t *base = NULL;
        size_t base_len = 0;
        if (!git_pack_read_at(odb, common_dir, pack, base_off, max_bytes, depth + 1, &base_type, &base, &base_len)) {
            free(delta);
            return false;
        }
        uint8_t *result = NULL;
        size_t result_len = 0;
        bool ok = git_apply_delta(base, base_len, delta, delta_len, max_bytes, &result, &result_len);
        free(base);
        free(delta);
        if (!ok) {
            return false;
        }
        *out_type = base_type;
        *out_data = result;
        *out_size = result_len;
        return true;
    }

    if (type == GIT_OBJ_REF_DELTA) {
        if (pos + GIT_SHA1_BYTES > end) {
            return false;
        }
        uint8_t base_oid[GIT_SHA1_BYTES];
        memcpy(base_oid, p + pos, GIT_SHA1_BYTES);
        pos += GIT_SHA1_BYTES;

        uint8_t *delta = NULL;
        size_t delta_len = 0;
        if (!git_zlib_inflate_buf(p + pos, end - pos, sz, max_bytes, &delta, &delta_len)) {
            return false;
        }
        if (delta_len != sz) {
            free(delta);
            return false;
        }

        GitObjType base_type = GIT_OBJ_NONE;
        uint8_t *base = NULL;
        size_t base_len = 0;
        if (!git_odb_read_object_depth(odb, common_dir, base_oid, max_bytes, depth + 1, &base_type, &base, &base_len)) {
            free(delta);
            return false;
        }
        uint8_t *result = NULL;
        size_t result_len = 0;
        bool ok = git_apply_delta(base, base_len, delta, delta_len, max_bytes, &result, &result_len);
        free(base);
        free(delta);
        if (!ok) {
            return false;
        }
        *out_type = base_type;
        *out_data = result;
        *out_size = result_len;
        return true;
    }

    return false;
}

static inline bool git_odb_read_object_depth(
    GitOdb *odb,
    const char *common_dir,
    const uint8_t oid[GIT_SHA1_BYTES],
    size_t max_bytes,
    int depth,
    GitObjType *out_type,
    uint8_t **out_data,
    size_t *out_size
) {
    if (depth > GIT_ODB_MAX_DELTA_DEPTH) {
        return false;
    }
    if (git_odb_cache_get(odb, oid, out_type, out_data, out_size)) {
        return true;
    }

    // Try loose object first (cheap open; catches newly written commits immediately)
    if (git_odb_read_loose(common_dir, oid, max_bytes, out_type, out_data, out_size)) {
        git_odb_cache_put(odb, oid, *out_type, *out_data, *out_size);
        return true;
    }

    // Refresh packs on demand and search pack indexes
    if (!git_odb_refresh_packs(odb, common_dir)) {
        return false;
    }
    for (size_t i = 0; i < odb->pack_count; i++) {
        uint64_t off = 0;
        if (git_pack_find_oid(&odb->packs[i], oid, &off)) {
            if (git_pack_read_at(odb, common_dir, &odb->packs[i], off, max_bytes, depth, out_type, out_data, out_size)) {
                git_odb_cache_put(odb, oid, *out_type, *out_data, *out_size);
                return true;
            }
            return false;
        }
    }
    return false;
}

static inline bool git_odb_read_object(
    GitOdb *odb,
    const char *common_dir,
    const uint8_t oid[GIT_SHA1_BYTES],
    size_t max_bytes,
    GitObjType *out_type,
    uint8_t **out_data,
    size_t *out_size
) {
    return git_odb_read_object_depth(odb, common_dir, oid, max_bytes, 0, out_type, out_data, out_size);
}

// Fast existence check in loose or packed ODB (no inflation for packed objects).
static inline bool git_odb_has_object(GitOdb *odb, const char *common_dir, const uint8_t oid[GIT_SHA1_BYTES]) {
    for (size_t i = 0; i < GIT_ODB_LRU_SLOTS; i++) {
        if (odb->cache[i].occupied && memcmp(odb->cache[i].oid, oid, GIT_SHA1_BYTES) == 0) {
            return true;
        }
    }
    char hex[GIT_SHA1_HEX + 1];
    git_oid_to_hex(oid, hex);
    char rel[64];
    snprintf(rel, sizeof(rel), "objects/%.2s/%s", hex, hex + 2);
    char path[GIT_PATH_MAX];
    struct stat st;
    if (git_path_join(path, sizeof(path), common_dir, rel) && stat(path, &st) == 0 && S_ISREG(st.st_mode)) {
        return true;
    }
    if (!git_odb_refresh_packs(odb, common_dir)) {
        return false;
    }
    for (size_t i = 0; i < odb->pack_count; i++) {
        uint64_t off = 0;
        if (git_pack_find_oid(&odb->packs[i], oid, &off)) {
            return true;
        }
    }
    return false;
}

// -------------------------------------------------------------------------------------------------
// Commit & tag header parsing helpers

typedef struct {
    uint8_t tree[GIT_SHA1_BYTES];
    uint8_t *parents; // parent_count * 20 bytes
    size_t parent_count;
    int64_t commit_time;
} GitParsedCommit;

static inline void git_parsed_commit_free(GitParsedCommit *c) {
    free(c->parents);
    memset(c, 0, sizeof(*c));
}

static inline bool git_parse_commit_buf(const uint8_t *data, size_t len, GitParsedCommit *out) {
    memset(out, 0, sizeof(*out));
    const char *p = (const char *)data;
    const char *end = p + len;
    bool has_tree = false;
    size_t cap = 0;

    while (p < end) {
        if (*p == '\n') {
            break; // End of headers
        }
        const char *nl = (const char *)memchr(p, '\n', (size_t)(end - p));
        const char *line_end = (nl != NULL) ? nl : end;
        size_t llen = (size_t)(line_end - p);

        if (llen == 5u + GIT_SHA1_HEX && memcmp(p, "tree ", 5) == 0) {
            if (!git_hex_to_oid(p + 5, GIT_SHA1_HEX, out->tree)) {
                git_parsed_commit_free(out);
                return false;
            }
            has_tree = true;
        } else if (llen == 7u + GIT_SHA1_HEX && memcmp(p, "parent ", 7) == 0) {
            uint8_t poid[GIT_SHA1_BYTES];
            if (!git_hex_to_oid(p + 7, GIT_SHA1_HEX, poid)) {
                git_parsed_commit_free(out);
                return false;
            }
            if (out->parent_count == cap) {
                size_t ncap = cap == 0 ? 2 : cap * 2;
                uint8_t *np = (uint8_t *)realloc(out->parents, ncap * GIT_SHA1_BYTES);
                if (np == NULL) {
                    git_parsed_commit_free(out);
                    return false;
                }
                out->parents = np;
                cap = ncap;
            }
            memcpy(out->parents + out->parent_count * GIT_SHA1_BYTES, poid, GIT_SHA1_BYTES);
            out->parent_count++;
        } else if (llen > 10u && memcmp(p, "committer ", 10) == 0) {
            // Find `> <timestamp> <tz>` from the right
            const char *gt = line_end;
            while (gt > p && *gt != '>') {
                gt--;
            }
            if (gt > p && *gt == '>') {
                const char *ts = gt + 1;
                while (ts < line_end && *ts == ' ') {
                    ts++;
                }
                char tbuf[32];
                size_t ti = 0;
                while (ts < line_end && *ts >= '0' && *ts <= '9' && ti + 1 < sizeof(tbuf)) {
                    tbuf[ti++] = *ts++;
                }
                tbuf[ti] = '\0';
                if (ti > 0) {
                    out->commit_time = strtoll(tbuf, NULL, 10);
                }
            }
        }
        if (nl == NULL) {
            break;
        }
        p = nl + 1;
    }
    if (!has_tree) {
        git_parsed_commit_free(out);
        return false;
    }
    return true;
}

static inline bool git_parse_tag_target(const uint8_t *data, size_t len, uint8_t out_oid[GIT_SHA1_BYTES]) {
    if (len < 7u + GIT_SHA1_HEX || memcmp(data, "object ", 7) != 0) {
        return false;
    }
    return git_hex_to_oid((const char *)data + 7, GIT_SHA1_HEX, out_oid);
}

// Peels annotated tags (up to 16 hops) to find underlying object type & payload.
static inline bool git_odb_peel_to_commit(
    GitOdb *odb,
    const char *common_dir,
    const uint8_t oid[GIT_SHA1_BYTES],
    uint8_t out_commit_oid[GIT_SHA1_BYTES],
    GitParsedCommit *out_commit // optional
) {
    uint8_t cur[GIT_SHA1_BYTES];
    memcpy(cur, oid, GIT_SHA1_BYTES);

    for (int hop = 0; hop < 16; hop++) {
        GitObjType type = GIT_OBJ_NONE;
        uint8_t *data = NULL;
        size_t len = 0;
        if (!git_odb_read_object(odb, common_dir, cur, GIT_ODB_MAX_COMMIT_BYTES, &type, &data, &len)) {
            return false;
        }
        if (type == GIT_OBJ_COMMIT) {
            memcpy(out_commit_oid, cur, GIT_SHA1_BYTES);
            bool ok = true;
            if (out_commit != NULL) {
                ok = git_parse_commit_buf(data, len, out_commit);
            }
            free(data);
            return ok;
        }
        if (type == GIT_OBJ_TAG) {
            uint8_t next[GIT_SHA1_BYTES];
            bool ok = git_parse_tag_target(data, len, next);
            free(data);
            if (!ok) {
                return false;
            }
            memcpy(cur, next, GIT_SHA1_BYTES);
            continue;
        }
        free(data);
        return false;
    }
    return false;
}

// Peels tags/commits to a tree OID (for `<rev>^{tree}`).
static inline bool git_odb_peel_to_tree(
    GitOdb *odb,
    const char *common_dir,
    const uint8_t oid[GIT_SHA1_BYTES],
    uint8_t out_tree_oid[GIT_SHA1_BYTES]
) {
    uint8_t cur[GIT_SHA1_BYTES];
    memcpy(cur, oid, GIT_SHA1_BYTES);

    for (int hop = 0; hop < 16; hop++) {
        GitObjType type = GIT_OBJ_NONE;
        uint8_t *data = NULL;
        size_t len = 0;
        if (!git_odb_read_object(odb, common_dir, cur, GIT_ODB_MAX_COMMIT_BYTES, &type, &data, &len)) {
            return false;
        }
        if (type == GIT_OBJ_TREE) {
            memcpy(out_tree_oid, cur, GIT_SHA1_BYTES);
            free(data);
            return true;
        }
        if (type == GIT_OBJ_COMMIT) {
            GitParsedCommit c;
            bool ok = git_parse_commit_buf(data, len, &c);
            free(data);
            if (!ok) {
                return false;
            }
            memcpy(out_tree_oid, c.tree, GIT_SHA1_BYTES);
            git_parsed_commit_free(&c);
            return true;
        }
        if (type == GIT_OBJ_TAG) {
            uint8_t next[GIT_SHA1_BYTES];
            bool ok = git_parse_tag_target(data, len, next);
            free(data);
            if (!ok) {
                return false;
            }
            memcpy(cur, next, GIT_SHA1_BYTES);
            continue;
        }
        free(data);
        return false;
    }
    return false;
}

#endif // INTENTIC_GIT_ODB_H
