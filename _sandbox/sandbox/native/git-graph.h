// mmap'd commit-graph v1 reader (single file and split commit-graph-chain) for gitd.
// Supports OIDF, OIDL, CDAT, EDGE, GDA2, GDO2, BASE chunks with O(log N) commit lookup,
// generation-number-pruned is_ancestor, and Git's paint-down-to-common-ancestor merge_base.
// Also supports hybrid traversal for recent commits not yet in the commit-graph (via ODB up
// to a bounded hop limit before returning fallback).
#ifndef INTENTIC_GIT_GRAPH_H
#define INTENTIC_GIT_GRAPH_H

#include <fcntl.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

#include "git-odb.h"
#include "git-refs.h"

#define GIT_CG_MAX_LAYERS 64
#define GIT_CG_NO_PARENT 0x70000000u
#define GIT_CG_EDGE_MASK 0x80000000u
#define GIT_CG_EDGE_LAST 0x80000000u
#define GIT_CG_GEN_MAX 0x3fffffffu
#define GIT_CG_ODB_MAX_WALK 256u
#define GIT_CG_GRAPH_MAX_VISITS 65536u

typedef struct {
    uint8_t *map;
    size_t size;
    uint32_t base_pos;      // Cumulative commits in lower layers
    uint32_t commit_count;  // Commits in THIS layer
    uint8_t hash[GIT_SHA1_BYTES]; // Trailing checksum of this .graph file
    const uint8_t *oidf;    // 256 * 4 bytes
    const uint8_t *oidl;    // commit_count * 20 bytes
    const uint8_t *cdat;    // commit_count * 36 bytes
    const uint8_t *edge;    // optional EDGE chunk
    size_t edge_len;
    const uint8_t *gda2;    // optional GDA2 chunk (commit_count * 4 bytes)
    size_t gda2_len;
    const uint8_t *gdo2;    // optional GDO2 chunk (8-byte entries)
    size_t gdo2_len;
    const uint8_t *base_chunk; // optional BASE chunk (layer_idx * 20 bytes)
    size_t base_chunk_len;
} GitGraphLayer;

typedef struct {
    GitFileStamp single_stamp;
    GitFileStamp chain_stamp;
    GitGraphLayer layers[GIT_CG_MAX_LAYERS];
    size_t layer_count;
    uint32_t total_commits;
    bool loaded;
    bool valid;
} GitCommitGraph;

static inline void git_graph_free(GitCommitGraph *cg) {
    for (size_t i = 0; i < cg->layer_count; i++) {
        if (cg->layers[i].map != NULL && cg->layers[i].map != MAP_FAILED) {
            munmap(cg->layers[i].map, cg->layers[i].size);
        }
    }
    memset(cg, 0, sizeof(*cg));
}

static inline bool git_graph_map_layer(const char *path, uint32_t expected_base_layers, GitGraphLayer *out) {
    memset(out, 0, sizeof(*out));
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    if (fd < 0) {
        return false;
    }
    struct stat st;
    if (fstat(fd, &st) != 0 || !S_ISREG(st.st_mode) || st.st_size < 64) {
        close(fd);
        return false;
    }
    size_t sz = (size_t)st.st_size;
    uint8_t *map = (uint8_t *)mmap(NULL, sz, PROT_READ, MAP_PRIVATE, fd, 0);
    close(fd);
    if (map == MAP_FAILED) {
        return false;
    }

    // Header: "CGPH", version=1, hash_version=1 (SHA-1), num_chunks, num_base_graphs
    if (memcmp(map, "CGPH", 4) != 0 || map[4] != 1u || map[5] != 1u) {
        munmap(map, sz);
        return false;
    }
    uint8_t num_chunks = map[6];
    uint8_t num_bases = map[7];
    if (num_chunks < 3u || num_bases != expected_base_layers) {
        munmap(map, sz);
        return false;
    }
    size_t toc_end = 8u + ((size_t)num_chunks + 1u) * 12u;
    if (toc_end + GIT_SHA1_BYTES > sz) {
        munmap(map, sz);
        return false;
    }

    const uint8_t *oidf = NULL;
    size_t oidf_len = 0;
    const uint8_t *oidl = NULL;
    size_t oidl_len = 0;
    const uint8_t *cdat = NULL;
    size_t cdat_len = 0;
    const uint8_t *edge = NULL;
    size_t edge_len = 0;
    const uint8_t *gda2 = NULL;
    size_t gda2_len = 0;
    const uint8_t *gdo2 = NULL;
    size_t gdo2_len = 0;
    const uint8_t *base_chunk = NULL;
    size_t base_chunk_len = 0;

    for (uint8_t i = 0; i < num_chunks; i++) {
        const uint8_t *entry = map + 8u + (size_t)i * 12u;
        const uint8_t *next = entry + 12u;
        uint64_t off = git_be64(entry + 4);
        uint64_t next_off = git_be64(next + 4);
        if (off < toc_end || next_off < off || next_off > sz - GIT_SHA1_BYTES) {
            munmap(map, sz);
            return false;
        }
        size_t clen = (size_t)(next_off - off);
        if (memcmp(entry, "OIDF", 4) == 0) {
            oidf = map + off;
            oidf_len = clen;
        } else if (memcmp(entry, "OIDL", 4) == 0) {
            oidl = map + off;
            oidl_len = clen;
        } else if (memcmp(entry, "CDAT", 4) == 0) {
            cdat = map + off;
            cdat_len = clen;
        } else if (memcmp(entry, "EDGE", 4) == 0) {
            edge = map + off;
            edge_len = clen;
        } else if (memcmp(entry, "GDA2", 4) == 0) {
            gda2 = map + off;
            gda2_len = clen;
        } else if (memcmp(entry, "GDO2", 4) == 0) {
            gdo2 = map + off;
            gdo2_len = clen;
        } else if (memcmp(entry, "BASE", 4) == 0) {
            base_chunk = map + off;
            base_chunk_len = clen;
        }
    }

    if (oidf == NULL || oidf_len != 256u * 4u || oidl == NULL || cdat == NULL) {
        munmap(map, sz);
        return false;
    }

    uint32_t prev = 0;
    for (int i = 0; i < 256; i++) {
        uint32_t cur = git_be32(oidf + (size_t)i * 4u);
        if (cur < prev) {
            munmap(map, sz);
            return false;
        }
        prev = cur;
    }
    uint32_t count = prev;
    if (oidl_len < (size_t)count * GIT_SHA1_BYTES || cdat_len < (size_t)count * 36u) {
        munmap(map, sz);
        return false;
    }
    if (gda2 != NULL && gda2_len < (size_t)count * 4u) {
        gda2 = NULL;
        gda2_len = 0;
    }
    if (expected_base_layers > 0) {
        if (base_chunk == NULL || base_chunk_len < (size_t)expected_base_layers * GIT_SHA1_BYTES) {
            munmap(map, sz);
            return false;
        }
    }

    out->map = map;
    out->size = sz;
    out->commit_count = count;
    memcpy(out->hash, map + sz - GIT_SHA1_BYTES, GIT_SHA1_BYTES);
    out->oidf = oidf;
    out->oidl = oidl;
    out->cdat = cdat;
    out->edge = edge;
    out->edge_len = edge_len;
    out->gda2 = gda2;
    out->gda2_len = gda2_len;
    out->gdo2 = gdo2;
    out->gdo2_len = gdo2_len;
    out->base_chunk = base_chunk;
    out->base_chunk_len = base_chunk_len;
    return true;
}

// Stat-validates commit-graph and commit-graph-chain; reloads when changed.
static inline void git_graph_refresh(GitCommitGraph *cg, const char *common_dir) {
    char single_path[GIT_PATH_MAX];
    char chain_path[GIT_PATH_MAX];
    if (!git_path_join(single_path, sizeof(single_path), common_dir, "objects/info/commit-graph") ||
        !git_path_join(chain_path, sizeof(chain_path), common_dir, "objects/info/commit-graphs/commit-graph-chain")) {
        return;
    }
    GitFileStamp sst = git_stat_path(single_path);
    GitFileStamp cst = git_stat_path(chain_path);
    if (cg->loaded && git_stamp_eq(&sst, &cg->single_stamp) && git_stamp_eq(&cst, &cg->chain_stamp)) {
        return;
    }

    git_graph_free(cg);
    cg->single_stamp = sst;
    cg->chain_stamp = cst;
    cg->loaded = true;
    cg->valid = false;

    // Git prefers single commit-graph if present, else commit-graph-chain
    if (sst.exists) {
        if (git_graph_map_layer(single_path, 0, &cg->layers[0])) {
            cg->layers[0].base_pos = 0;
            cg->layer_count = 1;
            cg->total_commits = cg->layers[0].commit_count;
            cg->valid = true;
        }
        return;
    }

    if (!cst.exists || cst.size == 0 || cst.size > 65536u) {
        return;
    }
    char buf[65537];
    ssize_t n = git_read_small_file(chain_path, buf, sizeof(buf), false);
    if (n <= 0) {
        return;
    }

    uint32_t cumulative = 0;
    char *p = buf;
    while (*p != '\0') {
        char *nl = strchr(p, '\n');
        if (nl != NULL) {
            *nl = '\0';
        }
        char *hash_hex = git_trim_inplace(p);
        if (hash_hex[0] != '\0') {
            uint8_t expected_hash[GIT_SHA1_BYTES];
            if (cg->layer_count >= GIT_CG_MAX_LAYERS ||
                !git_hex_to_oid(hash_hex, strlen(hash_hex), expected_hash)) {
                git_graph_free(cg);
                cg->single_stamp = sst;
                cg->chain_stamp = cst;
                cg->loaded = true;
                return;
            }
            char hex_norm[GIT_SHA1_HEX + 1];
            git_oid_to_hex(expected_hash, hex_norm);
            char rel[128];
            snprintf(rel, sizeof(rel), "objects/info/commit-graphs/graph-%.40s.graph", hex_norm);
            char gpath[GIT_PATH_MAX];
            if (!git_path_join(gpath, sizeof(gpath), common_dir, rel) ||
                !git_graph_map_layer(gpath, (uint32_t)cg->layer_count, &cg->layers[cg->layer_count])) {
                git_graph_free(cg);
                cg->single_stamp = sst;
                cg->chain_stamp = cst;
                cg->loaded = true;
                return;
            }
            GitGraphLayer *layer = &cg->layers[cg->layer_count];
            // Validate chain hash & BASE hashes
            if (memcmp(layer->hash, expected_hash, GIT_SHA1_BYTES) != 0) {
                git_graph_free(cg);
                cg->single_stamp = sst;
                cg->chain_stamp = cst;
                cg->loaded = true;
                return;
            }
            for (size_t b = 0; b < cg->layer_count; b++) {
                if (memcmp(layer->base_chunk + b * GIT_SHA1_BYTES, cg->layers[b].hash, GIT_SHA1_BYTES) != 0) {
                    git_graph_free(cg);
                    cg->single_stamp = sst;
                    cg->chain_stamp = cst;
                    cg->loaded = true;
                    return;
                }
            }
            layer->base_pos = cumulative;
            if (layer->commit_count > UINT32_MAX - cumulative || cumulative + layer->commit_count >= GIT_CG_NO_PARENT) {
                git_graph_free(cg);
                cg->single_stamp = sst;
                cg->chain_stamp = cst;
                cg->loaded = true;
                return;
            }
            cumulative += layer->commit_count;
            cg->layer_count++;
        }
        if (nl == NULL) {
            break;
        }
        p = nl + 1;
    }

    if (cg->layer_count > 0) {
        cg->total_commits = cumulative;
        cg->valid = true;
    }
}

// Resolves global commit position `pos` to its layer + local index.
static inline const GitGraphLayer *git_graph_layer_for_pos(const GitCommitGraph *cg, uint32_t pos, uint32_t *out_local) {
    for (size_t i = 0; i < cg->layer_count; i++) {
        const GitGraphLayer *l = &cg->layers[i];
        if (pos >= l->base_pos && pos < l->base_pos + l->commit_count) {
            *out_local = pos - l->base_pos;
            return l;
        }
    }
    return NULL;
}

// O(log N) lookup of OID across commit-graph layers (search top/newest layer first or base first).
static inline bool git_graph_find_oid(const GitCommitGraph *cg, const uint8_t oid[GIT_SHA1_BYTES], uint32_t *out_pos) {
    if (!cg->valid) {
        return false;
    }
    uint8_t first = oid[0];
    for (size_t i = cg->layer_count; i > 0; i--) {
        const GitGraphLayer *l = &cg->layers[i - 1];
        uint32_t lo = (first == 0) ? 0u : git_be32(l->oidf + (size_t)(first - 1) * 4u);
        uint32_t hi = git_be32(l->oidf + (size_t)first * 4u);
        while (lo < hi) {
            uint32_t mid = lo + (hi - lo) / 2u;
            int cmp = memcmp(l->oidl + (size_t)mid * GIT_SHA1_BYTES, oid, GIT_SHA1_BYTES);
            if (cmp == 0) {
                *out_pos = l->base_pos + mid;
                return true;
            }
            if (cmp < 0) {
                lo = mid + 1u;
            } else {
                hi = mid;
            }
        }
    }
    return false;
}

typedef struct {
    uint8_t oid[GIT_SHA1_BYTES];
    uint8_t tree[GIT_SHA1_BYTES];
    uint32_t generation;    // Topological level (v1) from CDAT (0 means uncomputed)
    uint64_t commit_time;   // 34-bit commit timestamp from CDAT
    uint64_t corrected_gen; // GDA2 corrected commit date if available, else 0
    uint32_t p1;            // GIT_CG_NO_PARENT if none
    uint32_t p2;            // GIT_CG_NO_PARENT if none; high bit set -> EDGE offset
    const GitGraphLayer *layer;
} GitGraphCommit;

static inline bool git_graph_read_commit(const GitCommitGraph *cg, uint32_t pos, GitGraphCommit *out) {
    uint32_t local = 0;
    const GitGraphLayer *l = git_graph_layer_for_pos(cg, pos, &local);
    if (l == NULL) {
        return false;
    }
    const uint8_t *cd = l->cdat + (size_t)local * 36u;
    memcpy(out->oid, l->oidl + (size_t)local * GIT_SHA1_BYTES, GIT_SHA1_BYTES);
    memcpy(out->tree, cd, GIT_SHA1_BYTES);
    out->p1 = git_be32(cd + 20);
    out->p2 = git_be32(cd + 24);
    uint32_t gen_hi = git_be32(cd + 28);
    uint32_t date_lo = git_be32(cd + 32);
    out->generation = gen_hi >> 2;
    out->commit_time = (((uint64_t)(gen_hi & 3u)) << 32) | (uint64_t)date_lo;
    out->corrected_gen = 0;
    if (l->gda2 != NULL) {
        uint32_t off = git_be32(l->gda2 + (size_t)local * 4u);
        if ((off & 0x80000000u) == 0) {
            out->corrected_gen = out->commit_time + (uint64_t)off;
        } else if (l->gdo2 != NULL) {
            uint32_t idx = off & 0x7fffffffu;
            if ((size_t)idx * 8u + 8u <= l->gdo2_len) {
                out->corrected_gen = out->commit_time + git_be64(l->gdo2 + (size_t)idx * 8u);
            }
        }
    }
    out->layer = l;
    return true;
}

// Extracts parent positions for a commit-graph entry. Returns parent count, or -1 if malformed.
static inline int git_graph_parents(const GitCommitGraph *cg, const GitGraphCommit *c, uint32_t *out_parents, size_t max_parents) {
    if (c->p1 == GIT_CG_NO_PARENT) {
        return 0;
    }
    if (c->p1 >= cg->total_commits) {
        return -1;
    }
    if (max_parents == 0) {
        return -1;
    }
    size_t count = 0;
    out_parents[count++] = c->p1;
    if (c->p2 == GIT_CG_NO_PARENT) {
        return (int)count;
    }
    if ((c->p2 & GIT_CG_EDGE_MASK) == 0) {
        if (c->p2 >= cg->total_commits || count >= max_parents) {
            return -1;
        }
        out_parents[count++] = c->p2;
        return (int)count;
    }
    // Octopus merge: extra parents stored in this layer's EDGE chunk
    if (c->layer->edge == NULL) {
        return -1;
    }
    uint32_t eidx = c->p2 & 0x7fffffffu;
    for (;;) {
        size_t byte_off = (size_t)eidx * 4u;
        if (byte_off + 4u > c->layer->edge_len || count >= max_parents) {
            return -1;
        }
        uint32_t val = git_be32(c->layer->edge + byte_off);
        uint32_t ppos = val & 0x7fffffffu;
        if (ppos >= cg->total_commits) {
            return -1;
        }
        out_parents[count++] = ppos;
        if ((val & GIT_CG_EDGE_LAST) != 0) {
            break;
        }
        eidx++;
    }
    return (int)count;
}

// Fast root tree lookup: commit-graph O(log N) first, else ODB commit/tag peel.
static inline bool git_graph_or_odb_tree_of(
    const GitCommitGraph *cg,
    GitOdb *odb,
    const char *common_dir,
    const uint8_t oid[GIT_SHA1_BYTES],
    uint8_t out_tree[GIT_SHA1_BYTES]
) {
    uint32_t pos = 0;
    if (git_graph_find_oid(cg, oid, &pos)) {
        GitGraphCommit c;
        if (git_graph_read_commit(cg, pos, &c)) {
            memcpy(out_tree, c.tree, GIT_SHA1_BYTES);
            return true;
        }
    }
    return git_odb_peel_to_tree(odb, common_dir, oid, out_tree);
}

// -------------------------------------------------------------------------------------------------
// Priority queue & open-addressing hash map for graph algorithms

typedef struct {
    uint32_t pos;
    uint64_t key; // primary sort key (descending): generation or commit_time
    uint32_t tie; // secondary sort key (descending)
} GitPrioItem;

typedef struct {
    GitPrioItem *items;
    size_t count;
    size_t cap;
} GitMaxHeap;

static inline void git_heap_free(GitMaxHeap *h) {
    free(h->items);
    memset(h, 0, sizeof(*h));
}

static inline bool git_heap_higher(const GitPrioItem *a, const GitPrioItem *b) {
    if (a->key != b->key) {
        return a->key > b->key;
    }
    if (a->tie != b->tie) {
        return a->tie > b->tie;
    }
    return a->pos > b->pos;
}

static inline bool git_heap_push(GitMaxHeap *h, GitPrioItem item) {
    if (h->count == h->cap) {
        size_t ncap = h->cap == 0 ? 64 : h->cap * 2;
        GitPrioItem *ni = (GitPrioItem *)realloc(h->items, ncap * sizeof(GitPrioItem));
        if (ni == NULL) {
            return false;
        }
        h->items = ni;
        h->cap = ncap;
    }
    size_t idx = h->count++;
    h->items[idx] = item;
    while (idx > 0) {
        size_t parent = (idx - 1u) / 2u;
        if (!git_heap_higher(&h->items[idx], &h->items[parent])) {
            break;
        }
        GitPrioItem tmp = h->items[idx];
        h->items[idx] = h->items[parent];
        h->items[parent] = tmp;
        idx = parent;
    }
    return true;
}

static inline GitPrioItem git_heap_pop(GitMaxHeap *h) {
    GitPrioItem top = h->items[0];
    h->count--;
    if (h->count > 0) {
        h->items[0] = h->items[h->count];
        size_t idx = 0;
        for (;;) {
            size_t left = idx * 2u + 1u;
            size_t right = left + 1u;
            size_t best = idx;
            if (left < h->count && git_heap_higher(&h->items[left], &h->items[best])) {
                best = left;
            }
            if (right < h->count && git_heap_higher(&h->items[right], &h->items[best])) {
                best = right;
            }
            if (best == idx) {
                break;
            }
            GitPrioItem tmp = h->items[idx];
            h->items[idx] = h->items[best];
            h->items[best] = tmp;
            idx = best;
        }
    }
    return top;
}

// Sparse uint32_t -> uint8_t flags map (avoids allocating O(total_commits) array per query)
typedef struct {
    uint32_t *keys;
    uint8_t *vals;
    size_t cap; // power of 2
    size_t count;
} GitPosFlags;

static inline bool git_pos_flags_init(GitPosFlags *m, size_t initial_cap) {
    size_t cap = 64;
    while (cap < initial_cap) {
        cap *= 2;
    }
    m->keys = (uint32_t *)calloc(cap, sizeof(uint32_t));
    m->vals = (uint8_t *)calloc(cap, sizeof(uint8_t));
    if (m->keys == NULL || m->vals == NULL) {
        free(m->keys);
        free(m->vals);
        memset(m, 0, sizeof(*m));
        return false;
    }
    m->cap = cap;
    m->count = 0;
    return true;
}

static inline void git_pos_flags_free(GitPosFlags *m) {
    free(m->keys);
    free(m->vals);
    memset(m, 0, sizeof(*m));
}

static inline uint32_t git_hash_u32(uint32_t x) {
    x ^= x >> 16;
    x *= 0x7feb352du;
    x ^= x >> 15;
    x *= 0x846ca68bu;
    x ^= x >> 16;
    return x;
}

static inline bool git_pos_flags_grow(GitPosFlags *m) {
    size_t ncap = m->cap * 2;
    uint32_t *nk = (uint32_t *)calloc(ncap, sizeof(uint32_t));
    uint8_t *nv = (uint8_t *)calloc(ncap, sizeof(uint8_t));
    if (nk == NULL || nv == NULL) {
        free(nk);
        free(nv);
        return false;
    }
    size_t mask = ncap - 1u;
    for (size_t i = 0; i < m->cap; i++) {
        if (m->vals[i] != 0) {
            size_t slot = (size_t)git_hash_u32(m->keys[i]) & mask;
            while (nv[slot] != 0) {
                slot = (slot + 1u) & mask;
            }
            nk[slot] = m->keys[i];
            nv[slot] = m->vals[i];
        }
    }
    free(m->keys);
    free(m->vals);
    m->keys = nk;
    m->vals = nv;
    m->cap = ncap;
    return true;
}

static inline uint8_t git_pos_flags_get(const GitPosFlags *m, uint32_t key) {
    size_t mask = m->cap - 1u;
    size_t slot = (size_t)git_hash_u32(key) & mask;
    while (m->vals[slot] != 0) {
        if (m->keys[slot] == key) {
            return m->vals[slot];
        }
        slot = (slot + 1u) & mask;
    }
    return 0;
}

static inline bool git_pos_flags_set(GitPosFlags *m, uint32_t key, uint8_t val) {
    if ((m->count + 1u) * 10u >= m->cap * 7u) {
        if (!git_pos_flags_grow(m)) {
            return false;
        }
    }
    size_t mask = m->cap - 1u;
    size_t slot = (size_t)git_hash_u32(key) & mask;
    while (m->vals[slot] != 0) {
        if (m->keys[slot] == key) {
            m->vals[slot] = val;
            return true;
        }
        slot = (slot + 1u) & mask;
    }
    m->keys[slot] = key;
    m->vals[slot] = val;
    m->count++;
    return true;
}

// -------------------------------------------------------------------------------------------------
// is_ancestor (commit-graph with generation pruning + bounded ODB fallback walk)

typedef enum {
    GIT_ANC_FALSE = 0,
    GIT_ANC_TRUE = 1,
    GIT_ANC_FALLBACK = 2
} GitAncResult;

// Fast commit-graph-only check between two known graph positions.
static inline GitAncResult git_graph_is_ancestor_pos(const GitCommitGraph *cg, uint32_t anc_pos, uint32_t desc_pos) {
    if (anc_pos == desc_pos) {
        return GIT_ANC_TRUE;
    }
    GitGraphCommit anc_c, desc_c;
    if (!git_graph_read_commit(cg, anc_pos, &anc_c) || !git_graph_read_commit(cg, desc_pos, &desc_c)) {
        return GIT_ANC_FALLBACK;
    }
    // Topological generation pruning (strict: if desc.gen <= anc.gen and they differ, anc cannot be an ancestor)
    // Valid whenever both have real topological levels (1 <= gen < GIT_CG_GEN_MAX).
    bool use_gen = anc_c.generation >= 1u && anc_c.generation < GIT_CG_GEN_MAX &&
                   desc_c.generation >= 1u && desc_c.generation < GIT_CG_GEN_MAX;
    if (use_gen && desc_c.generation <= anc_c.generation) {
        return GIT_ANC_FALSE;
    }
    // Also prune with GDA2 corrected commit date if both layers provide it
    bool use_gda2 = anc_c.corrected_gen > 0 && desc_c.corrected_gen > 0;
    if (use_gda2 && desc_c.corrected_gen < anc_c.corrected_gen) {
        return GIT_ANC_FALSE;
    }

    GitMaxHeap heap;
    memset(&heap, 0, sizeof(heap));
    GitPosFlags seen;
    if (!git_pos_flags_init(&seen, 128)) {
        return GIT_ANC_FALLBACK;
    }
    if (!git_pos_flags_set(&seen, desc_pos, 1) ||
        !git_heap_push(&heap, (GitPrioItem){
            .pos = desc_pos,
            .key = use_gen ? (uint64_t)desc_c.generation : desc_c.commit_time,
            .tie = (uint32_t)desc_c.commit_time
        })) {
        git_pos_flags_free(&seen);
        git_heap_free(&heap);
        return GIT_ANC_FALLBACK;
    }

    uint32_t parents[64];
    uint32_t visits = 0;
    GitAncResult res = GIT_ANC_FALSE;
    while (heap.count > 0) {
        if (++visits > GIT_CG_GRAPH_MAX_VISITS) {
            res = GIT_ANC_FALLBACK;
            break;
        }
        GitPrioItem cur = git_heap_pop(&heap);
        GitGraphCommit cc;
        if (!git_graph_read_commit(cg, cur.pos, &cc)) {
            res = GIT_ANC_FALLBACK;
            break;
        }
        if (use_gen && cc.generation >= 1u && cc.generation < GIT_CG_GEN_MAX && cc.generation <= anc_c.generation) {
            // Since cur.pos != anc_pos, no parent of cur can have generation >= anc.generation
            continue;
        }
        int pcount = git_graph_parents(cg, &cc, parents, 64);
        if (pcount < 0) {
            res = GIT_ANC_FALLBACK;
            break;
        }
        for (int i = 0; i < pcount; i++) {
            uint32_t ppos = parents[i];
            if (ppos == anc_pos) {
                res = GIT_ANC_TRUE;
                goto done;
            }
            if (git_pos_flags_get(&seen, ppos) != 0) {
                continue;
            }
            GitGraphCommit pc;
            if (!git_graph_read_commit(cg, ppos, &pc)) {
                res = GIT_ANC_FALLBACK;
                goto done;
            }
            if (use_gen && pc.generation >= 1u && pc.generation < GIT_CG_GEN_MAX && pc.generation <= anc_c.generation) {
                continue;
            }
            if (use_gda2 && pc.corrected_gen > 0 && pc.corrected_gen < anc_c.corrected_gen) {
                continue;
            }
            if (!git_pos_flags_set(&seen, ppos, 1) ||
                !git_heap_push(&heap, (GitPrioItem){
                    .pos = ppos,
                    .key = use_gen ? (uint64_t)pc.generation : pc.commit_time,
                    .tie = (uint32_t)pc.commit_time
                })) {
                res = GIT_ANC_FALLBACK;
                goto done;
            }
        }
    }

done:
    git_pos_flags_free(&seen);
    git_heap_free(&heap);
    return res;
}

// Small OID set for bounded ODB walks (up to GIT_CG_ODB_MAX_WALK entries)
typedef struct {
    uint8_t oids[GIT_CG_ODB_MAX_WALK][GIT_SHA1_BYTES];
    size_t count;
} GitOidSmallSet;

static inline bool git_oid_small_set_has(const GitOidSmallSet *s, const uint8_t oid[GIT_SHA1_BYTES]) {
    for (size_t i = 0; i < s->count; i++) {
        if (memcmp(s->oids[i], oid, GIT_SHA1_BYTES) == 0) {
            return true;
        }
    }
    return false;
}

static inline bool git_oid_small_set_add(GitOidSmallSet *s, const uint8_t oid[GIT_SHA1_BYTES]) {
    if (git_oid_small_set_has(s, oid)) {
        return true;
    }
    if (s->count >= GIT_CG_ODB_MAX_WALK) {
        return false;
    }
    memcpy(s->oids[s->count++], oid, GIT_SHA1_BYTES);
    return true;
}

// Full is_ancestor supporting:
//   1. Both in commit-graph -> instant O(hops) generation-pruned traversal
//   2. desc outside commit-graph (e.g. recent commits) & anc inside commit-graph -> walk ODB from desc
//      until entering commit-graph frontier (up to GIT_CG_ODB_MAX_WALK commits), then check frontier in graph!
//   3. No commit-graph / neither in graph -> bounded ODB BFS up to GIT_CG_ODB_MAX_WALK commits
//   4. Missing/non-commit OID -> returns GIT_ANC_FALLBACK so git handles error exit code identically!
static inline GitAncResult git_is_ancestor(
    const GitCommitGraph *cg,
    GitOdb *odb,
    const char *common_dir,
    const uint8_t anc_raw[GIT_SHA1_BYTES],
    const uint8_t desc_raw[GIT_SHA1_BYTES]
) {
    uint8_t anc[GIT_SHA1_BYTES];
    uint8_t desc[GIT_SHA1_BYTES];
    uint32_t anc_pos = 0;
    uint32_t desc_pos = 0;
    bool anc_in_cg = git_graph_find_oid(cg, anc_raw, &anc_pos);
    bool desc_in_cg = git_graph_find_oid(cg, desc_raw, &desc_pos);

    if (anc_in_cg) {
        memcpy(anc, anc_raw, GIT_SHA1_BYTES);
    } else {
        // Peel tags & verify commit object exists (if missing, fallback so git returns exit 128)
        if (!git_odb_peel_to_commit(odb, common_dir, anc_raw, anc, NULL)) {
            return GIT_ANC_FALLBACK;
        }
        anc_in_cg = git_graph_find_oid(cg, anc, &anc_pos);
    }

    if (desc_in_cg) {
        memcpy(desc, desc_raw, GIT_SHA1_BYTES);
    } else {
        if (!git_odb_peel_to_commit(odb, common_dir, desc_raw, desc, NULL)) {
            return GIT_ANC_FALLBACK;
        }
        desc_in_cg = git_graph_find_oid(cg, desc, &desc_pos);
    }

    if (memcmp(anc, desc, GIT_SHA1_BYTES) == 0) {
        return GIT_ANC_TRUE;
    }

    // Fast path: both in commit-graph
    if (anc_in_cg && desc_in_cg) {
        return git_graph_is_ancestor_pos(cg, anc_pos, desc_pos);
    }

    // If desc IS in commit-graph, every ancestor of desc is ALSO in commit-graph (commit-graph is
    // closed under parent edges). Since anc is a valid commit NOT in the commit-graph, anc CANNOT
    // be an ancestor of desc!
    if (desc_in_cg && !anc_in_cg) {
        return GIT_ANC_FALSE;
    }

    // Otherwise desc is NOT in commit-graph (new commits since last commit-graph write, or repo has no graph).
    // Walk parents via ODB up to GIT_CG_ODB_MAX_WALK commits. Whenever we hit a commit in commit-graph:
    //   - if !anc_in_cg: nothing inside commit-graph can reach anc, so prune that branch!
    //   - if anc_in_cg: check git_graph_is_ancestor_pos(cg, anc_pos, hit_pos)!
    GitOidSmallSet visited;
    visited.count = 0;
    uint8_t queue[GIT_CG_ODB_MAX_WALK][GIT_SHA1_BYTES];
    size_t qhead = 0;
    size_t qtail = 0;
    git_oid_small_set_add(&visited, desc);
    memcpy(queue[qtail++], desc, GIT_SHA1_BYTES);

    while (qhead < qtail) {
        uint8_t cur[GIT_SHA1_BYTES];
        memcpy(cur, queue[qhead++], GIT_SHA1_BYTES);

        GitParsedCommit pc;
        uint8_t resolved[GIT_SHA1_BYTES];
        if (!git_odb_peel_to_commit(odb, common_dir, cur, resolved, &pc)) {
            return GIT_ANC_FALLBACK;
        }
        for (size_t i = 0; i < pc.parent_count; i++) {
            const uint8_t *poid = pc.parents + i * GIT_SHA1_BYTES;
            if (memcmp(poid, anc, GIT_SHA1_BYTES) == 0) {
                git_parsed_commit_free(&pc);
                return GIT_ANC_TRUE;
            }
            uint32_t ppos = 0;
            if (git_graph_find_oid(cg, poid, &ppos)) {
                if (!anc_in_cg) {
                    // Closed commit-graph cannot contain anc -> prune
                    continue;
                }
                GitAncResult sub = git_graph_is_ancestor_pos(cg, anc_pos, ppos);
                if (sub != GIT_ANC_FALSE) {
                    git_parsed_commit_free(&pc);
                    return sub;
                }
                continue;
            }
            if (!git_oid_small_set_has(&visited, poid)) {
                if (qtail >= GIT_CG_ODB_MAX_WALK || !git_oid_small_set_add(&visited, poid)) {
                    git_parsed_commit_free(&pc);
                    return GIT_ANC_FALLBACK;
                }
                memcpy(queue[qtail++], poid, GIT_SHA1_BYTES);
            }
        }
        git_parsed_commit_free(&pc);
    }
    return GIT_ANC_FALSE;
}

// -------------------------------------------------------------------------------------------------
// merge_base (Git's paint_down_to_common + remove_redundant on commit-graph, plus ODB fallback for small repos)

typedef enum {
    GIT_MB_OK = 0,
    GIT_MB_NONE = 1,     // Unrelated histories (no common ancestor)
    GIT_MB_FALLBACK = 2  // Missing from graph, ambiguous criss-cross, or limit hit
} GitMergeBaseResult;

#define GIT_MB_P1     0x01u
#define GIT_MB_P2     0x02u
#define GIT_MB_STALE  0x04u
#define GIT_MB_RESULT 0x08u

static inline bool git_mb_is_nonstale(uint8_t flags) {
    return (flags & GIT_MB_STALE) == 0;
}

// Paint-down-to-common on commit-graph positions.
// If there is a unique best merge base (standard case), writes its OID and returns GIT_MB_OK.
// If unrelated histories, returns GIT_MB_NONE.
// If multiple independent merge bases (criss-cross merge) or error/limit, returns GIT_MB_FALLBACK
// so real `git merge-base` answers with its exact tie-breaking!
static inline GitMergeBaseResult git_graph_merge_base_pos(
    const GitCommitGraph *cg,
    uint32_t pos_a,
    uint32_t pos_b,
    uint8_t out_oid[GIT_SHA1_BYTES]
) {
    if (pos_a == pos_b) {
        GitGraphCommit c;
        if (!git_graph_read_commit(cg, pos_a, &c)) {
            return GIT_MB_FALLBACK;
        }
        memcpy(out_oid, c.oid, GIT_SHA1_BYTES);
        return GIT_MB_OK;
    }

    GitGraphCommit ca, cb;
    if (!git_graph_read_commit(cg, pos_a, &ca) || !git_graph_read_commit(cg, pos_b, &cb)) {
        return GIT_MB_FALLBACK;
    }

    // Use commit_time as priority (matches git's paint_down_to_common), with generation as tie-breaker
    // Note: if GDA2 corrected commit dates are available for both, use them for even safer topological ordering;
    // otherwise commit_time + generation works cleanly (and we verify redundancy with is_ancestor!).
    bool use_gen = ca.generation >= 1u && ca.generation < GIT_CG_GEN_MAX &&
                   cb.generation >= 1u && cb.generation < GIT_CG_GEN_MAX;

    GitMaxHeap queue;
    memset(&queue, 0, sizeof(queue));
    GitPosFlags marks;
    if (!git_pos_flags_init(&marks, 256)) {
        return GIT_MB_FALLBACK;
    }

    if (!git_pos_flags_set(&marks, pos_a, GIT_MB_P1) ||
        !git_pos_flags_set(&marks, pos_b, GIT_MB_P2) ||
        !git_heap_push(&queue, (GitPrioItem){
            .pos = pos_a,
            .key = use_gen ? (uint64_t)ca.generation : ca.commit_time,
            .tie = (uint32_t)ca.commit_time
        }) ||
        !git_heap_push(&queue, (GitPrioItem){
            .pos = pos_b,
            .key = use_gen ? (uint64_t)cb.generation : cb.commit_time,
            .tie = (uint32_t)cb.commit_time
        })) {
        git_pos_flags_free(&marks);
        git_heap_free(&queue);
        return GIT_MB_FALLBACK;
    }

    uint32_t results[64];
    size_t result_count = 0;
    size_t non_stale_queued = 2; // pos_a and pos_b
    uint32_t parents[64];
    uint32_t visits = 0;
    GitMergeBaseResult status = GIT_MB_NONE;

    while (queue.count > 0 && non_stale_queued > 0) {
        if (++visits > GIT_CG_GRAPH_MAX_VISITS) {
            status = GIT_MB_FALLBACK;
            goto cleanup;
        }
        GitPrioItem item = git_heap_pop(&queue);
        uint8_t flags = git_pos_flags_get(&marks, item.pos);
        if (git_mb_is_nonstale(flags)) {
            if (non_stale_queued > 0) {
                non_stale_queued--;
            }
        }
        if ((flags & (GIT_MB_P1 | GIT_MB_P2)) == (GIT_MB_P1 | GIT_MB_P2)) {
            if ((flags & GIT_MB_RESULT) == 0) {
                flags |= GIT_MB_RESULT;
                if (!git_pos_flags_set(&marks, item.pos, flags)) {
                    status = GIT_MB_FALLBACK;
                    goto cleanup;
                }
                if (result_count >= 64) {
                    status = GIT_MB_FALLBACK;
                    goto cleanup;
                }
                results[result_count++] = item.pos;
            }
            // Mark ancestors of a common commit STALE
            flags |= GIT_MB_STALE;
        }

        GitGraphCommit cc;
        if (!git_graph_read_commit(cg, item.pos, &cc)) {
            status = GIT_MB_FALLBACK;
            goto cleanup;
        }
        int pcount = git_graph_parents(cg, &cc, parents, 64);
        if (pcount < 0) {
            status = GIT_MB_FALLBACK;
            goto cleanup;
        }
        uint8_t prop_flags = flags & (GIT_MB_P1 | GIT_MB_P2 | GIT_MB_STALE);
        for (int i = 0; i < pcount; i++) {
            uint32_t ppos = parents[i];
            uint8_t pflags = git_pos_flags_get(&marks, ppos);
            if ((pflags & prop_flags) == prop_flags) {
                continue; // Already has all these flags
            }
            bool was_queued = pflags != 0;
            bool was_nonstale = was_queued && git_mb_is_nonstale(pflags);
            uint8_t next_flags = pflags | prop_flags;
            if (!git_pos_flags_set(&marks, ppos, next_flags)) {
                status = GIT_MB_FALLBACK;
                goto cleanup;
            }
            // Track non-stale count accurately:
            // Note: because a commit already in queue can transition from non-stale to stale,
            // we push it again only if it gains new flags, and maintain non_stale_queued by
            // counting pushed non-stale queue entries (decrementing on pop).
            // Wait: if we push again while non-stale, non_stale_queued increases by 1 and
            // decrements when popped — except if it LATER turns stale before popping!
            // Simpler & exact: check if ANY item in queue is non-stale directly when non_stale_queued hits 0,
            // OR just increment non_stale_queued when pushing a non-stale entry and handle staleness on pop.
            (void)was_nonstale;
            GitGraphCommit pc;
            if (!git_graph_read_commit(cg, ppos, &pc)) {
                status = GIT_MB_FALLBACK;
                goto cleanup;
            }
            if (!git_heap_push(&queue, (GitPrioItem){
                .pos = ppos,
                .key = use_gen ? (uint64_t)pc.generation : pc.commit_time,
                .tie = (uint32_t)pc.commit_time
            })) {
                status = GIT_MB_FALLBACK;
                goto cleanup;
            }
            if (git_mb_is_nonstale(next_flags)) {
                non_stale_queued++;
            }
        }

        // Exact check: if our optimistic counter reaches 0, verify queue truly has no non-stale items
        if (non_stale_queued == 0) {
            for (size_t qi = 0; qi < queue.count; qi++) {
                if (git_mb_is_nonstale(git_pos_flags_get(&marks, queue.items[qi].pos))) {
                    non_stale_queued = 1;
                    break;
                }
            }
        }
    }

    // Filter out candidates that became STALE during traversal
    uint32_t kept[64];
    size_t kept_count = 0;
    for (size_t i = 0; i < result_count; i++) {
        uint8_t fl = git_pos_flags_get(&marks, results[i]);
        if ((fl & GIT_MB_STALE) == 0) {
            kept[kept_count++] = results[i];
        }
    }

    if (kept_count == 0) {
        status = GIT_MB_NONE;
        goto cleanup;
    }

    // Remove redundant bases (if kept[i] is an ancestor of kept[j], drop kept[i])
    bool dropped[64];
    memset(dropped, 0, sizeof(dropped));
    for (size_t i = 0; i < kept_count; i++) {
        if (dropped[i]) {
            continue;
        }
        for (size_t j = 0; j < kept_count; j++) {
            if (i == j || dropped[j]) {
                continue;
            }
            GitAncResult anc = git_graph_is_ancestor_pos(cg, kept[i], kept[j]);
            if (anc == GIT_ANC_FALLBACK) {
                status = GIT_MB_FALLBACK;
                goto cleanup;
            }
            if (anc == GIT_ANC_TRUE) {
                dropped[i] = true;
                break;
            }
        }
    }

    size_t best_count = 0;
    uint32_t best_pos = 0;
    for (size_t i = 0; i < kept_count; i++) {
        if (!dropped[i]) {
            best_pos = kept[i];
            best_count++;
        }
    }

    if (best_count == 0) {
        status = GIT_MB_NONE;
    } else if (best_count == 1) {
        GitGraphCommit best;
        if (!git_graph_read_commit(cg, best_pos, &best)) {
            status = GIT_MB_FALLBACK;
        } else {
            memcpy(out_oid, best.oid, GIT_SHA1_BYTES);
            status = GIT_MB_OK;
        }
    } else {
        // Criss-cross merge with multiple best merge bases -> let git merge-base pick!
        status = GIT_MB_FALLBACK;
    }

cleanup:
    git_pos_flags_free(&marks);
    git_heap_free(&queue);
    return status;
}

// Public merge_base:
//   - Fast shortcut: if a == b (after verifying commit exists), return a!
//   - If both in commit-graph: run paint-down-to-common in commit-graph!
//   - If one or both are new commits not yet in commit-graph: fallback cleanly to `git merge-base`
//     (except when one is a direct ancestor via fast `git_is_ancestor` check, e.g. fast-forward!).
static inline GitMergeBaseResult git_merge_base(
    const GitCommitGraph *cg,
    GitOdb *odb,
    const char *common_dir,
    const uint8_t raw_a[GIT_SHA1_BYTES],
    const uint8_t raw_b[GIT_SHA1_BYTES],
    uint8_t out_oid[GIT_SHA1_BYTES]
) {
    uint8_t a[GIT_SHA1_BYTES];
    uint8_t b[GIT_SHA1_BYTES];
    uint32_t pos_a = 0;
    uint32_t pos_b = 0;
    bool a_in_cg = git_graph_find_oid(cg, raw_a, &pos_a);
    bool b_in_cg = git_graph_find_oid(cg, raw_b, &pos_b);

    if (a_in_cg) {
        memcpy(a, raw_a, GIT_SHA1_BYTES);
    } else {
        if (!git_odb_peel_to_commit(odb, common_dir, raw_a, a, NULL)) {
            return GIT_MB_FALLBACK;
        }
        a_in_cg = git_graph_find_oid(cg, a, &pos_a);
    }

    if (b_in_cg) {
        memcpy(b, raw_b, GIT_SHA1_BYTES);
    } else {
        if (!git_odb_peel_to_commit(odb, common_dir, raw_b, b, NULL)) {
            return GIT_MB_FALLBACK;
        }
        b_in_cg = git_graph_find_oid(cg, b, &pos_b);
    }

    if (memcmp(a, b, GIT_SHA1_BYTES) == 0) {
        memcpy(out_oid, a, GIT_SHA1_BYTES);
        return GIT_MB_OK;
    }

    if (a_in_cg && b_in_cg) {
        return git_graph_merge_base_pos(cg, pos_a, pos_b, out_oid);
    }

    // Fast path when one commit is newer than the commit-graph (e.g. fresh agent branch off main):
    // Check if one is an ancestor of the other first (very common in linear/ff histories).
    GitAncResult ab = git_is_ancestor(cg, odb, common_dir, a, b);
    if (ab == GIT_ANC_TRUE) {
        memcpy(out_oid, a, GIT_SHA1_BYTES);
        return GIT_MB_OK;
    }
    GitAncResult ba = git_is_ancestor(cg, odb, common_dir, b, a);
    if (ba == GIT_ANC_TRUE) {
        memcpy(out_oid, b, GIT_SHA1_BYTES);
        return GIT_MB_OK;
    }

    // Otherwise let `git merge-base` handle ungraphed diverged histories cleanly.
    return GIT_MB_FALLBACK;
}

#endif // INTENTIC_GIT_GRAPH_H
