// gitd --socket <path> [--idle-ms <ms>]
//
// Resident zero-fork native Git read engine over a Unix domain socket.
// Serves strictly read-only operations against SHA-1 repositories (loose + pack v2 ODB,
// commit-graph v1 single/split chain, loose + packed refs, linked worktrees).
// Returns {"ok":false,"fallback":true} on any unsupported repo format (reftable, SHA-256,
// shallow, grafts, alternates, replace refs, ambiguous criss-cross merge bases, etc.) so
// callers fall back seamlessly to real `git`.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <time.h>
#include <unistd.h>

#include "git-graph.h"
#include "git-odb.h"
#include "git-refs.h"

#define GITD_DEFAULT_IDLE_MS (10LL * 60LL * 1000LL)
#define GITD_MAX_REPOS 32
#define GITD_MAX_CLIENTS 64
#define GITD_MAX_LINE_BYTES (2u * 1024u * 1024u)
#define GITD_MAX_BATCH 4096

static volatile sig_atomic_t g_stop = 0;

static void on_signal(int sig) {
    (void)sig;
    g_stop = 1;
}

static int64_t monotonic_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (int64_t)ts.tv_sec * 1000LL + (int64_t)(ts.tv_nsec / 1000000LL);
}

// -------------------------------------------------------------------------------------------------
// Dynamic string buffer for JSON responses

typedef struct {
    char *data;
    size_t len;
    size_t cap;
} StrBuf;

static bool sb_reserve(StrBuf *sb, size_t extra) {
    if (sb->cap >= sb->len + extra + 1u) {
        return true;
    }
    size_t ncap = sb->cap == 0 ? 512u : sb->cap;
    while (ncap < sb->len + extra + 1u) {
        if (ncap > SIZE_MAX / 2u) {
            return false;
        }
        ncap *= 2u;
    }
    char *nd = (char *)realloc(sb->data, ncap);
    if (nd == NULL) {
        return false;
    }
    sb->data = nd;
    sb->cap = ncap;
    return true;
}

static bool sb_append_n(StrBuf *sb, const char *s, size_t n) {
    if (!sb_reserve(sb, n)) {
        return false;
    }
    memcpy(sb->data + sb->len, s, n);
    sb->len += n;
    sb->data[sb->len] = '\0';
    return true;
}

static bool sb_append(StrBuf *sb, const char *s) {
    return sb_append_n(sb, s, strlen(s));
}

static bool sb_append_json_str(StrBuf *sb, const char *s) {
    if (!sb_append_n(sb, "\"", 1)) {
        return false;
    }
    for (const unsigned char *p = (const unsigned char *)s; *p != '\0'; p++) {
        unsigned char c = *p;
        if (c == '"' || c == '\\') {
            char esc[2] = {'\\', (char)c};
            if (!sb_append_n(sb, esc, 2)) {
                return false;
            }
        } else if (c == '\b') {
            if (!sb_append_n(sb, "\\b", 2)) return false;
        } else if (c == '\f') {
            if (!sb_append_n(sb, "\\f", 2)) return false;
        } else if (c == '\n') {
            if (!sb_append_n(sb, "\\n", 2)) return false;
        } else if (c == '\r') {
            if (!sb_append_n(sb, "\\r", 2)) return false;
        } else if (c == '\t') {
            if (!sb_append_n(sb, "\\t", 2)) return false;
        } else if (c < 0x20u) {
            char esc[7];
            snprintf(esc, sizeof(esc), "\\u%04x", (unsigned int)c);
            if (!sb_append_n(sb, esc, 6)) return false;
        } else {
            char ch = (char)c;
            if (!sb_append_n(sb, &ch, 1)) return false;
        }
    }
    return sb_append_n(sb, "\"", 1);
}

static void sb_free(StrBuf *sb) {
    free(sb->data);
    memset(sb, 0, sizeof(*sb));
}

// -------------------------------------------------------------------------------------------------
// Minimal strict JSON parser for gitd request lines

typedef struct {
    const char *p;
    const char *end;
} JsonParser;

static void jp_skip_ws(JsonParser *jp) {
    while (jp->p < jp->end) {
        char c = *jp->p;
        if (c == ' ' || c == '\t' || c == '\r' || c == '\n') {
            jp->p++;
        } else {
            break;
        }
    }
}

static bool jp_parse_hex4(const char *s, uint32_t *out) {
    uint32_t v = 0;
    for (int i = 0; i < 4; i++) {
        int d = git_hex_val(s[i]);
        if (d < 0) {
            return false;
        }
        v = (v << 4) | (uint32_t)d;
    }
    *out = v;
    return true;
}

static bool jp_append_utf8(StrBuf *out, uint32_t cp) {
    char buf[4];
    if (cp <= 0x7fu) {
        buf[0] = (char)cp;
        return sb_append_n(out, buf, 1);
    }
    if (cp <= 0x7ffu) {
        buf[0] = (char)(0xc0u | (cp >> 6));
        buf[1] = (char)(0x80u | (cp & 0x3fu));
        return sb_append_n(out, buf, 2);
    }
    if (cp <= 0xffffu) {
        buf[0] = (char)(0xe0u | (cp >> 12));
        buf[1] = (char)(0x80u | ((cp >> 6) & 0x3fu));
        buf[2] = (char)(0x80u | (cp & 0x3fu));
        return sb_append_n(out, buf, 3);
    }
    if (cp <= 0x10ffffu) {
        buf[0] = (char)(0xf0u | (cp >> 18));
        buf[1] = (char)(0x80u | ((cp >> 12) & 0x3fu));
        buf[2] = (char)(0x80u | ((cp >> 6) & 0x3fu));
        buf[3] = (char)(0x80u | (cp & 0x3fu));
        return sb_append_n(out, buf, 4);
    }
    return false;
}

static bool jp_parse_string(JsonParser *jp, char **out) {
    jp_skip_ws(jp);
    if (jp->p >= jp->end || *jp->p != '"') {
        return false;
    }
    jp->p++;
    StrBuf sb;
    memset(&sb, 0, sizeof(sb));
    while (jp->p < jp->end) {
        unsigned char c = (unsigned char)*jp->p++;
        if (c == '"') {
            if (sb.data == NULL) {
                char *empty = strdup("");
                if (empty == NULL) {
                    return false;
                }
                *out = empty;
                return true;
            }
            *out = sb.data;
            return true;
        }
        if (c < 0x20u) {
            sb_free(&sb);
            return false;
        }
        if (c == '\\') {
            if (jp->p >= jp->end) {
                sb_free(&sb);
                return false;
            }
            char esc = *jp->p++;
            switch (esc) {
                case '"':  if (!sb_append_n(&sb, "\"", 1)) { sb_free(&sb); return false; } break;
                case '\\': if (!sb_append_n(&sb, "\\", 1)) { sb_free(&sb); return false; } break;
                case '/':  if (!sb_append_n(&sb, "/", 1))  { sb_free(&sb); return false; } break;
                case 'b':  if (!sb_append_n(&sb, "\b", 1)) { sb_free(&sb); return false; } break;
                case 'f':  if (!sb_append_n(&sb, "\f", 1)) { sb_free(&sb); return false; } break;
                case 'n':  if (!sb_append_n(&sb, "\n", 1)) { sb_free(&sb); return false; } break;
                case 'r':  if (!sb_append_n(&sb, "\r", 1)) { sb_free(&sb); return false; } break;
                case 't':  if (!sb_append_n(&sb, "\t", 1)) { sb_free(&sb); return false; } break;
                case 'u': {
                    if (jp->end - jp->p < 4) {
                        sb_free(&sb);
                        return false;
                    }
                    uint32_t u1 = 0;
                    if (!jp_parse_hex4(jp->p, &u1)) {
                        sb_free(&sb);
                        return false;
                    }
                    jp->p += 4;
                    if (u1 >= 0xd800u && u1 <= 0xdbffu) {
                        if (jp->end - jp->p >= 6 && jp->p[0] == '\\' && jp->p[1] == 'u') {
                            uint32_t u2 = 0;
                            if (jp_parse_hex4(jp->p + 2, &u2) && u2 >= 0xdc00u && u2 <= 0xdfffu) {
                                jp->p += 6;
                                u1 = 0x10000u + (((u1 - 0xd800u) << 10) | (u2 - 0xdc00u));
                            }
                        }
                    }
                    if (!jp_append_utf8(&sb, u1)) {
                        sb_free(&sb);
                        return false;
                    }
                    break;
                }
                default:
                    sb_free(&sb);
                    return false;
            }
        } else {
            char ch = (char)c;
            if (!sb_append_n(&sb, &ch, 1)) {
                sb_free(&sb);
                return false;
            }
        }
    }
    sb_free(&sb);
    return false;
}

static bool jp_skip_value(JsonParser *jp, int depth) {
    if (depth > 32) {
        return false;
    }
    jp_skip_ws(jp);
    if (jp->p >= jp->end) {
        return false;
    }
    char c = *jp->p;
    if (c == '"') {
        char *tmp = NULL;
        if (!jp_parse_string(jp, &tmp)) {
            return false;
        }
        free(tmp);
        return true;
    }
    if (c == '{') {
        jp->p++;
        jp_skip_ws(jp);
        if (jp->p < jp->end && *jp->p == '}') {
            jp->p++;
            return true;
        }
        for (;;) {
            char *k = NULL;
            if (!jp_parse_string(jp, &k)) {
                return false;
            }
            free(k);
            jp_skip_ws(jp);
            if (jp->p >= jp->end || *jp->p != ':') {
                return false;
            }
            jp->p++;
            if (!jp_skip_value(jp, depth + 1)) {
                return false;
            }
            jp_skip_ws(jp);
            if (jp->p >= jp->end) {
                return false;
            }
            if (*jp->p == '}') {
                jp->p++;
                return true;
            }
            if (*jp->p != ',') {
                return false;
            }
            jp->p++;
        }
    }
    if (c == '[') {
        jp->p++;
        jp_skip_ws(jp);
        if (jp->p < jp->end && *jp->p == ']') {
            jp->p++;
            return true;
        }
        for (;;) {
            if (!jp_skip_value(jp, depth + 1)) {
                return false;
            }
            jp_skip_ws(jp);
            if (jp->p >= jp->end) {
                return false;
            }
            if (*jp->p == ']') {
                jp->p++;
                return true;
            }
            if (*jp->p != ',') {
                return false;
            }
            jp->p++;
        }
    }
    if (jp->end - jp->p >= 4 && memcmp(jp->p, "true", 4) == 0) {
        jp->p += 4;
        return true;
    }
    if (jp->end - jp->p >= 5 && memcmp(jp->p, "false", 5) == 0) {
        jp->p += 5;
        return true;
    }
    if (jp->end - jp->p >= 4 && memcmp(jp->p, "null", 4) == 0) {
        jp->p += 4;
        return true;
    }
    // Number
    if (c == '-' || (c >= '0' && c <= '9')) {
        if (*jp->p == '-') jp->p++;
        if (jp->p >= jp->end || *jp->p < '0' || *jp->p > '9') return false;
        while (jp->p < jp->end && *jp->p >= '0' && *jp->p <= '9') jp->p++;
        if (jp->p < jp->end && *jp->p == '.') {
            jp->p++;
            if (jp->p >= jp->end || *jp->p < '0' || *jp->p > '9') return false;
            while (jp->p < jp->end && *jp->p >= '0' && *jp->p <= '9') jp->p++;
        }
        if (jp->p < jp->end && (*jp->p == 'e' || *jp->p == 'E')) {
            jp->p++;
            if (jp->p < jp->end && (*jp->p == '+' || *jp->p == '-')) jp->p++;
            if (jp->p >= jp->end || *jp->p < '0' || *jp->p > '9') return false;
            while (jp->p < jp->end && *jp->p >= '0' && *jp->p <= '9') jp->p++;
        }
        return true;
    }
    return false;
}

static bool jp_parse_string_array(JsonParser *jp, char ***out_items, size_t *out_count) {
    jp_skip_ws(jp);
    if (jp->p >= jp->end || *jp->p != '[') {
        return false;
    }
    jp->p++;
    char **items = NULL;
    size_t count = 0;
    size_t cap = 0;

    jp_skip_ws(jp);
    if (jp->p < jp->end && *jp->p == ']') {
        jp->p++;
        *out_items = NULL;
        *out_count = 0;
        return true;
    }
    for (;;) {
        if (count >= GITD_MAX_BATCH) {
            goto fail;
        }
        char *s = NULL;
        if (!jp_parse_string(jp, &s)) {
            goto fail;
        }
        if (count == cap) {
            size_t ncap = cap == 0 ? 16 : cap * 2;
            char **ni = (char **)realloc(items, ncap * sizeof(char *));
            if (ni == NULL) {
                free(s);
                goto fail;
            }
            items = ni;
            cap = ncap;
        }
        items[count++] = s;
        jp_skip_ws(jp);
        if (jp->p >= jp->end) {
            goto fail;
        }
        if (*jp->p == ']') {
            jp->p++;
            *out_items = items;
            *out_count = count;
            return true;
        }
        if (*jp->p != ',') {
            goto fail;
        }
        jp->p++;
    }

fail:
    for (size_t i = 0; i < count; i++) {
        free(items[i]);
    }
    free(items);
    return false;
}

typedef struct {
    char *id;
    char *op;
    char *dir;
    char *rev;
    char *ancestor;
    char *descendant;
    char *a;
    char *b;
    char **revs;
    size_t rev_count;
    char **prefixes;
    size_t prefix_count;
} GitdRequest;

static void gitd_request_free(GitdRequest *req) {
    free(req->id);
    free(req->op);
    free(req->dir);
    free(req->rev);
    free(req->ancestor);
    free(req->descendant);
    free(req->a);
    free(req->b);
    for (size_t i = 0; i < req->rev_count; i++) {
        free(req->revs[i]);
    }
    free(req->revs);
    for (size_t i = 0; i < req->prefix_count; i++) {
        free(req->prefixes[i]);
    }
    free(req->prefixes);
    memset(req, 0, sizeof(*req));
}

static bool gitd_parse_request(const char *line, size_t len, GitdRequest *req) {
    memset(req, 0, sizeof(*req));
    JsonParser jp = {.p = line, .end = line + len};
    jp_skip_ws(&jp);
    if (jp.p >= jp.end || *jp.p != '{') {
        return false;
    }
    jp.p++;
    jp_skip_ws(&jp);
    if (jp.p < jp.end && *jp.p == '}') {
        jp.p++;
        return true;
    }
    for (;;) {
        char *key = NULL;
        if (!jp_parse_string(&jp, &key)) {
            gitd_request_free(req);
            return false;
        }
        jp_skip_ws(&jp);
        if (jp.p >= jp.end || *jp.p != ':') {
            free(key);
            gitd_request_free(req);
            return false;
        }
        jp.p++;

        bool ok = true;
        if (strcmp(key, "op") == 0) {
            free(req->op);
            req->op = NULL;
            ok = jp_parse_string(&jp, &req->op);
        } else if (strcmp(key, "id") == 0) {
            free(req->id);
            req->id = NULL;
            ok = jp_parse_string(&jp, &req->id);
        } else if (strcmp(key, "dir") == 0) {
            free(req->dir);
            req->dir = NULL;
            ok = jp_parse_string(&jp, &req->dir);
        } else if (strcmp(key, "rev") == 0) {
            free(req->rev);
            req->rev = NULL;
            ok = jp_parse_string(&jp, &req->rev);
        } else if (strcmp(key, "ancestor") == 0) {
            free(req->ancestor);
            req->ancestor = NULL;
            ok = jp_parse_string(&jp, &req->ancestor);
        } else if (strcmp(key, "descendant") == 0) {
            free(req->descendant);
            req->descendant = NULL;
            ok = jp_parse_string(&jp, &req->descendant);
        } else if (strcmp(key, "a") == 0) {
            free(req->a);
            req->a = NULL;
            ok = jp_parse_string(&jp, &req->a);
        } else if (strcmp(key, "b") == 0) {
            free(req->b);
            req->b = NULL;
            ok = jp_parse_string(&jp, &req->b);
        } else if (strcmp(key, "revs") == 0) {
            for (size_t i = 0; i < req->rev_count; i++) free(req->revs[i]);
            free(req->revs);
            req->revs = NULL;
            req->rev_count = 0;
            ok = jp_parse_string_array(&jp, &req->revs, &req->rev_count);
        } else if (strcmp(key, "prefixes") == 0) {
            for (size_t i = 0; i < req->prefix_count; i++) free(req->prefixes[i]);
            free(req->prefixes);
            req->prefixes = NULL;
            req->prefix_count = 0;
            ok = jp_parse_string_array(&jp, &req->prefixes, &req->prefix_count);
        } else {
            ok = jp_skip_value(&jp, 0);
        }
        free(key);
        if (!ok) {
            gitd_request_free(req);
            return false;
        }

        jp_skip_ws(&jp);
        if (jp.p >= jp.end) {
            gitd_request_free(req);
            return false;
        }
        if (*jp.p == '}') {
            jp.p++;
            jp_skip_ws(&jp);
            return jp.p == jp.end;
        }
        if (*jp.p != ',') {
            gitd_request_free(req);
            return false;
        }
        jp.p++;
    }
}

// -------------------------------------------------------------------------------------------------
// Bounded LRU repository cache (keyed by canonical common_dir)

typedef struct {
    bool in_use;
    char common_dir[GIT_PATH_MAX];
    uint64_t last_used;
    GitFileStamp config_stamp;
    bool config_supported;
    GitPackedRefsCache packed_refs;
    GitOdb odb;
    GitCommitGraph graph;
} GitRepoEntry;

typedef struct {
    GitRepoEntry slots[GITD_MAX_REPOS];
    uint64_t tick;
} GitRepoPool;

static void git_repo_entry_free(GitRepoEntry *e) {
    if (!e->in_use) {
        return;
    }
    git_packed_refs_free(&e->packed_refs);
    git_odb_free(&e->odb);
    git_graph_free(&e->graph);
    memset(e, 0, sizeof(*e));
}

static void git_repo_pool_free(GitRepoPool *pool) {
    for (size_t i = 0; i < GITD_MAX_REPOS; i++) {
        git_repo_entry_free(&pool->slots[i]);
    }
}

static GitRepoEntry *git_repo_pool_get(GitRepoPool *pool, const char *common_dir) {
    size_t victim = 0;
    uint64_t oldest = UINT64_MAX;
    for (size_t i = 0; i < GITD_MAX_REPOS; i++) {
        GitRepoEntry *e = &pool->slots[i];
        if (e->in_use && strcmp(e->common_dir, common_dir) == 0) {
            e->last_used = ++pool->tick;
            return e;
        }
        if (!e->in_use) {
            victim = i;
            oldest = 0;
        } else if (e->last_used < oldest) {
            oldest = e->last_used;
            victim = i;
        }
    }
    GitRepoEntry *slot = &pool->slots[victim];
    git_repo_entry_free(slot);
    slot->in_use = true;
    size_t clen = strlen(common_dir);
    if (clen >= sizeof(slot->common_dir)) {
        slot->in_use = false;
        return NULL;
    }
    memcpy(slot->common_dir, common_dir, clen + 1);
    slot->last_used = ++pool->tick;
    return slot;
}

static bool git_repo_validate(GitRepoEntry *repo, const char *git_dir) {
    if (!git_repo_features_supported(git_dir, repo->common_dir)) {
        return false;
    }
    char cfg_path[GIT_PATH_MAX];
    if (!git_path_join(cfg_path, sizeof(cfg_path), repo->common_dir, "config")) {
        return false;
    }
    GitFileStamp st = git_stat_path(cfg_path);
    if (!git_stamp_eq(&st, &repo->config_stamp)) {
        repo->config_stamp = st;
        repo->config_supported = git_config_is_supported(repo->common_dir);
    }
    return repo->config_supported;
}

// -------------------------------------------------------------------------------------------------
// Revision parsing & peeling helpers

typedef enum {
    PEEL_NONE = 0,
    PEEL_COMMIT = 1,
    PEEL_TREE = 2
} PeelKind;

// Resolves a rev spec (HEAD, full ref, short branch/tag, 40-char hex SHA, with optional ^{tree} / ^{commit}).
// Returns:
//   GIT_REF_OK -> out_oid populated
//   GIT_REF_NOT_FOUND -> definitely not found (or invalid) — caller may fallback to git for error parity
//   GIT_REF_FALLBACK -> unsupported syntax / repo format / missing object -> caller returns fallback:true
static GitRefStatus resolve_rev_spec(
    GitRepoEntry *repo,
    const char *git_dir,
    const char *rev,
    uint8_t out_oid[GIT_SHA1_BYTES]
) {
    if (rev == NULL || rev[0] == '\0') {
        return GIT_REF_FALLBACK;
    }
    size_t len = strlen(rev);
    PeelKind peel = PEEL_NONE;
    char base[GIT_PATH_MAX];

    if (len > 7 && strcmp(rev + len - 7, "^{tree}") == 0) {
        peel = PEEL_TREE;
        len -= 7;
    } else if (len > 9 && strcmp(rev + len - 9, "^{commit}") == 0) {
        peel = PEEL_COMMIT;
        len -= 9;
    }
    if (len == 0 || len >= sizeof(base)) {
        return GIT_REF_FALLBACK;
    }
    memcpy(base, rev, len);
    base[len] = '\0';

    // Any remaining rev operators (~, ^, :, @, ..) -> fallback cleanly to git
    if (strpbrk(base, "~^:@") != NULL || strstr(base, "..") != NULL) {
        return GIT_REF_FALLBACK;
    }

    uint8_t target[GIT_SHA1_BYTES];
    bool resolved = false;

    if (len == GIT_SHA1_HEX && git_hex_to_oid(base, len, target)) {
        // Check if ref with 40-hex name exists first? Rare, but git checks refs before raw SHA only on ambiguity;
        // verify object exists in commit-graph or ODB.
        git_graph_refresh(&repo->graph, repo->common_dir);
        uint32_t pos = 0;
        if (git_graph_find_oid(&repo->graph, target, &pos)) {
            resolved = true;
        } else if (git_odb_has_object(&repo->odb, repo->common_dir, target)) {
            resolved = true;
        } else {
            // Object missing (or SHA-256 / corrupt) -> let git answer
            return GIT_REF_FALLBACK;
        }
    } else {
        GitRefStatus st = git_resolve_dwim_ref(git_dir, repo->common_dir, &repo->packed_refs, base, target);
        if (st != GIT_REF_OK) {
            return GIT_REF_FALLBACK;
        }
        resolved = true;
    }

    if (!resolved) {
        return GIT_REF_FALLBACK;
    }

    if (peel == PEEL_NONE) {
        memcpy(out_oid, target, GIT_SHA1_BYTES);
        return GIT_REF_OK;
    }

    git_graph_refresh(&repo->graph, repo->common_dir);
    if (peel == PEEL_TREE) {
        if (!git_graph_or_odb_tree_of(&repo->graph, &repo->odb, repo->common_dir, target, out_oid)) {
            return GIT_REF_FALLBACK;
        }
        return GIT_REF_OK;
    }
    if (peel == PEEL_COMMIT) {
        uint32_t pos = 0;
        if (git_graph_find_oid(&repo->graph, target, &pos)) {
            memcpy(out_oid, target, GIT_SHA1_BYTES);
            return GIT_REF_OK;
        }
        if (!git_odb_peel_to_commit(&repo->odb, repo->common_dir, target, out_oid, NULL)) {
            return GIT_REF_FALLBACK;
        }
        return GIT_REF_OK;
    }
    return GIT_REF_FALLBACK;
}

// -------------------------------------------------------------------------------------------------
// Request dispatcher

static void write_id_prefix(StrBuf *resp, const GitdRequest *req) {
    sb_append(resp, "{");
    if (req->id != NULL) {
        sb_append(resp, "\"id\":");
        sb_append_json_str(resp, req->id);
        sb_append(resp, ",");
    }
}

static void write_fallback(StrBuf *resp, const GitdRequest *req) {
    write_id_prefix(resp, req);
    sb_append(resp, "\"ok\":false,\"fallback\":true}\n");
}

static void handle_request(GitRepoPool *pool, const char *line, size_t len, StrBuf *resp) {
    GitdRequest req;
    if (!gitd_parse_request(line, len, &req) || req.op == NULL) {
        sb_append(resp, "{\"ok\":false,\"fallback\":true}\n");
        gitd_request_free(&req);
        return;
    }

    if (strcmp(req.op, "ping") == 0) {
        char pid_buf[64];
        snprintf(pid_buf, sizeof(pid_buf), "\"ok\":true,\"pid\":%ld}\n", (long)getpid());
        write_id_prefix(resp, &req);
        sb_append(resp, pid_buf);
        gitd_request_free(&req);
        return;
    }

    if (req.dir == NULL || req.dir[0] == '\0') {
        write_fallback(resp, &req);
        gitd_request_free(&req);
        return;
    }

    char git_dir[GIT_PATH_MAX];
    char common_dir[GIT_PATH_MAX];
    if (!git_resolve_dirs(req.dir, git_dir, sizeof(git_dir), common_dir, sizeof(common_dir))) {
        write_fallback(resp, &req);
        gitd_request_free(&req);
        return;
    }

    GitRepoEntry *repo = git_repo_pool_get(pool, common_dir);
    if (repo == NULL || !git_repo_validate(repo, git_dir)) {
        write_fallback(resp, &req);
        gitd_request_free(&req);
        return;
    }

    if (strcmp(req.op, "rev_parse") == 0) {
        uint8_t oid[GIT_SHA1_BYTES];
        if (resolve_rev_spec(repo, git_dir, req.rev, oid) != GIT_REF_OK) {
            write_fallback(resp, &req);
        } else {
            char hex[GIT_SHA1_HEX + 1];
            git_oid_to_hex(oid, hex);
            write_id_prefix(resp, &req);
            sb_append(resp, "\"ok\":true,\"sha\":\"");
            sb_append_n(resp, hex, GIT_SHA1_HEX);
            sb_append(resp, "\"}\n");
        }
    } else if (strcmp(req.op, "trees_of") == 0) {
        git_graph_refresh(&repo->graph, repo->common_dir);
        uint8_t *trees = NULL;
        if (req.rev_count > 0) {
            trees = (uint8_t *)malloc(req.rev_count * GIT_SHA1_BYTES);
            if (trees == NULL) {
                write_fallback(resp, &req);
                gitd_request_free(&req);
                return;
            }
        }
        bool all_ok = true;
        for (size_t i = 0; i < req.rev_count; i++) {
            uint8_t oid[GIT_SHA1_BYTES];
            const char *rev = req.revs[i];
            size_t rlen = strlen(rev);
            if (rlen == GIT_SHA1_HEX && git_hex_to_oid(rev, rlen, oid)) {
                if (!git_graph_or_odb_tree_of(&repo->graph, &repo->odb, repo->common_dir, oid, trees + i * GIT_SHA1_BYTES)) {
                    all_ok = false;
                    break;
                }
            } else {
                if (resolve_rev_spec(repo, git_dir, rev, oid) != GIT_REF_OK ||
                    !git_graph_or_odb_tree_of(&repo->graph, &repo->odb, repo->common_dir, oid, trees + i * GIT_SHA1_BYTES)) {
                    all_ok = false;
                    break;
                }
            }
        }
        if (!all_ok) {
            write_fallback(resp, &req);
        } else {
            write_id_prefix(resp, &req);
            sb_append(resp, "\"ok\":true,\"trees\":[");
            for (size_t i = 0; i < req.rev_count; i++) {
                char hex[GIT_SHA1_HEX + 1];
                git_oid_to_hex(trees + i * GIT_SHA1_BYTES, hex);
                if (i > 0) {
                    sb_append_n(resp, ",", 1);
                }
                sb_append_n(resp, "\"", 1);
                sb_append_n(resp, hex, GIT_SHA1_HEX);
                sb_append_n(resp, "\"", 1);
            }
            sb_append(resp, "]}\n");
        }
        free(trees);
    } else if (strcmp(req.op, "is_ancestor") == 0) {
        uint8_t anc[GIT_SHA1_BYTES];
        uint8_t desc[GIT_SHA1_BYTES];
        if (resolve_rev_spec(repo, git_dir, req.ancestor, anc) != GIT_REF_OK ||
            resolve_rev_spec(repo, git_dir, req.descendant, desc) != GIT_REF_OK) {
            write_fallback(resp, &req);
        } else {
            git_graph_refresh(&repo->graph, repo->common_dir);
            GitAncResult r = git_is_ancestor(&repo->graph, &repo->odb, repo->common_dir, anc, desc);
            if (r == GIT_ANC_FALLBACK) {
                write_fallback(resp, &req);
            } else {
                write_id_prefix(resp, &req);
                sb_append(resp, r == GIT_ANC_TRUE ? "\"ok\":true,\"ancestor\":true}\n" : "\"ok\":true,\"ancestor\":false}\n");
            }
        }
    } else if (strcmp(req.op, "merge_base") == 0) {
        uint8_t oid_a[GIT_SHA1_BYTES];
        uint8_t oid_b[GIT_SHA1_BYTES];
        if (resolve_rev_spec(repo, git_dir, req.a, oid_a) != GIT_REF_OK ||
            resolve_rev_spec(repo, git_dir, req.b, oid_b) != GIT_REF_OK) {
            write_fallback(resp, &req);
        } else {
            git_graph_refresh(&repo->graph, repo->common_dir);
            uint8_t base[GIT_SHA1_BYTES];
            GitMergeBaseResult r = git_merge_base(&repo->graph, &repo->odb, repo->common_dir, oid_a, oid_b, base);
            if (r == GIT_MB_FALLBACK) {
                write_fallback(resp, &req);
            } else if (r == GIT_MB_NONE) {
                write_id_prefix(resp, &req);
                sb_append(resp, "\"ok\":true,\"base\":null}\n");
            } else {
                char hex[GIT_SHA1_HEX + 1];
                git_oid_to_hex(base, hex);
                write_id_prefix(resp, &req);
                sb_append(resp, "\"ok\":true,\"base\":\"");
                sb_append_n(resp, hex, GIT_SHA1_HEX);
                sb_append(resp, "\"}\n");
            }
        }
    } else if (strcmp(req.op, "list_refs") == 0) {
        GitRefList list;
        if (!git_list_refs(git_dir, repo->common_dir, &repo->packed_refs, (const char *const *)req.prefixes, req.prefix_count, &list)) {
            write_fallback(resp, &req);
        } else {
            write_id_prefix(resp, &req);
            sb_append(resp, "\"ok\":true,\"refs\":[");
            for (size_t i = 0; i < list.count; i++) {
                char hex[GIT_SHA1_HEX + 1];
                git_oid_to_hex(list.items[i].oid, hex);
                if (i > 0) {
                    sb_append_n(resp, ",", 1);
                }
                sb_append_n(resp, "[", 1);
                sb_append_json_str(resp, list.items[i].name);
                sb_append_n(resp, ",\"", 2);
                sb_append_n(resp, hex, GIT_SHA1_HEX);
                sb_append_n(resp, "\"]", 2);
            }
            sb_append(resp, "]}\n");
            git_ref_list_free(&list);
        }
    } else {
        write_fallback(resp, &req);
    }

    gitd_request_free(&req);
}

// -------------------------------------------------------------------------------------------------
// Non-blocking multi-client poll() Unix socket event loop

typedef struct {
    int fd;
    char *rbuf;
    size_t rlen;
    size_t rcap;
    char *wbuf;
    size_t woff;
    size_t wlen;
    size_t wcap;
    bool eof;
} ClientConn;

static void client_close(ClientConn *c) {
    if (c->fd >= 0) {
        close(c->fd);
    }
    free(c->rbuf);
    free(c->wbuf);
    memset(c, 0, sizeof(*c));
    c->fd = -1;
}

static bool client_queue_write(ClientConn *c, const char *data, size_t len) {
    if (c->woff == c->wlen) {
        c->woff = 0;
        c->wlen = 0;
    }
    if (c->wcap - c->wlen < len) {
        if (c->woff > 0) {
            size_t rem = c->wlen - c->woff;
            memmove(c->wbuf, c->wbuf + c->woff, rem);
            c->woff = 0;
            c->wlen = rem;
        }
        if (c->wcap - c->wlen < len) {
            size_t ncap = c->wcap == 0 ? 4096u : c->wcap;
            while (ncap - c->wlen < len) {
                ncap *= 2u;
            }
            char *nw = (char *)realloc(c->wbuf, ncap);
            if (nw == NULL) {
                return false;
            }
            c->wbuf = nw;
            c->wcap = ncap;
        }
    }
    memcpy(c->wbuf + c->wlen, data, len);
    c->wlen += len;
    return true;
}

static bool client_flush(ClientConn *c) {
    while (c->woff < c->wlen) {
        ssize_t n = write(c->fd, c->wbuf + c->woff, c->wlen - c->woff);
        if (n < 0) {
            if (errno == EINTR) {
                continue;
            }
            if (errno == EAGAIN || errno == EWOULDBLOCK) {
                return true;
            }
            return false;
        }
        c->woff += (size_t)n;
    }
    c->woff = 0;
    c->wlen = 0;
    return true;
}

static bool client_on_readable(ClientConn *c, GitRepoPool *pool, StrBuf *resp_scratch) {
    char tmp[16384];
    for (;;) {
        ssize_t n = read(c->fd, tmp, sizeof(tmp));
        if (n < 0) {
            if (errno == EINTR) {
                continue;
            }
            if (errno == EAGAIN || errno == EWOULDBLOCK) {
                break;
            }
            return false;
        }
        if (n == 0) {
            c->eof = true;
            break;
        }
        if (c->rlen + (size_t)n > GITD_MAX_LINE_BYTES) {
            return false;
        }
        if (c->rcap < c->rlen + (size_t)n) {
            size_t ncap = c->rcap == 0 ? 4096u : c->rcap;
            while (ncap < c->rlen + (size_t)n) {
                ncap *= 2u;
            }
            char *nr = (char *)realloc(c->rbuf, ncap);
            if (nr == NULL) {
                return false;
            }
            c->rbuf = nr;
            c->rcap = ncap;
        }
        memcpy(c->rbuf + c->rlen, tmp, (size_t)n);
        c->rlen += (size_t)n;

        // Dispatch all complete newline-delimited requests
        size_t consumed = 0;
        for (;;) {
            char *nl = (char *)memchr(c->rbuf + consumed, '\n', c->rlen - consumed);
            if (nl == NULL) {
                break;
            }
            size_t line_len = (size_t)(nl - (c->rbuf + consumed));
            if (line_len > 0 && c->rbuf[consumed + line_len - 1] == '\r') {
                line_len--;
            }
            if (line_len > 0) {
                resp_scratch->len = 0;
                handle_request(pool, c->rbuf + consumed, line_len, resp_scratch);
                if (resp_scratch->len > 0 && !client_queue_write(c, resp_scratch->data, resp_scratch->len)) {
                    return false;
                }
            }
            consumed = (size_t)(nl - c->rbuf) + 1u;
        }
        if (consumed > 0) {
            size_t rem = c->rlen - consumed;
            if (rem > 0) {
                memmove(c->rbuf, c->rbuf + consumed, rem);
            }
            c->rlen = rem;
        }
        if (!client_flush(c)) {
            return false;
        }
    }
    return true;
}

static bool set_nonblock(int fd) {
    int flags = fcntl(fd, F_GETFL, 0);
    if (flags < 0) {
        return false;
    }
    return fcntl(fd, F_SETFL, flags | O_NONBLOCK) == 0;
}

int main(int argc, char **argv) {
    const char *socket_path = NULL;
    int64_t idle_ms = GITD_DEFAULT_IDLE_MS;

    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--socket") == 0 && i + 1 < argc) {
            socket_path = argv[++i];
        } else if (strcmp(argv[i], "--idle-ms") == 0 && i + 1 < argc) {
            char *endp = NULL;
            long long parsed = strtoll(argv[++i], &endp, 10);
            if (endp == argv[i] || *endp != '\0' || parsed < 100) {
                fprintf(stderr, "gitd: invalid --idle-ms\n");
                return 2;
            }
            idle_ms = (int64_t)parsed;
        } else {
            fprintf(stderr, "usage: gitd --socket <path> [--idle-ms <ms>]\n");
            return 2;
        }
    }

    if (socket_path == NULL || socket_path[0] == '\0') {
        fprintf(stderr, "gitd: missing --socket <path>\n");
        return 2;
    }

    struct sockaddr_un addr;
    memset(&addr, 0, sizeof(addr));
    if (strlen(socket_path) >= sizeof(addr.sun_path)) {
        fprintf(stderr, "gitd: socket path too long\n");
        return 2;
    }

    signal(SIGPIPE, SIG_IGN);
    struct sigaction sa;
    memset(&sa, 0, sizeof(sa));
    sa.sa_handler = on_signal;
    sigaction(SIGTERM, &sa, NULL);
    sigaction(SIGINT, &sa, NULL);

    // Pre-initialize zlib dlopen once at startup (optional: if unavailable, ODB inflate falls back)
    (void)git_zlib_init();

    int listen_fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (listen_fd < 0) {
        perror("gitd: socket");
        return 1;
    }
    if (!set_nonblock(listen_fd)) {
        perror("gitd: fcntl");
        close(listen_fd);
        return 1;
    }

    // Bind safely: remove stale socket path first
    (void)unlink(socket_path);
    addr.sun_family = AF_UNIX;
    strcpy(addr.sun_path, socket_path);
    if (bind(listen_fd, (struct sockaddr *)&addr, sizeof(addr)) != 0) {
        perror("gitd: bind");
        close(listen_fd);
        return 1;
    }
    (void)chmod(socket_path, 0600);
    if (listen(listen_fd, 64) != 0) {
        perror("gitd: listen");
        close(listen_fd);
        (void)unlink(socket_path);
        return 1;
    }

    ClientConn clients[GITD_MAX_CLIENTS];
    for (size_t i = 0; i < GITD_MAX_CLIENTS; i++) {
        memset(&clients[i], 0, sizeof(clients[i]));
        clients[i].fd = -1;
    }

    GitRepoPool pool;
    memset(&pool, 0, sizeof(pool));
    StrBuf resp_scratch;
    memset(&resp_scratch, 0, sizeof(resp_scratch));

    int64_t last_active = monotonic_ms();

    while (!g_stop) {
        struct pollfd pfds[1 + GITD_MAX_CLIENTS];
        size_t idx_map[1 + GITD_MAX_CLIENTS];
        nfds_t nfds = 0;

        pfds[nfds].fd = listen_fd;
        pfds[nfds].events = POLLIN;
        pfds[nfds].revents = 0;
        idx_map[nfds] = SIZE_MAX;
        nfds++;

        for (size_t i = 0; i < GITD_MAX_CLIENTS; i++) {
            if (clients[i].fd < 0) {
                continue;
            }
            pfds[nfds].fd = clients[i].fd;
            pfds[nfds].events = POLLIN;
            if (clients[i].woff < clients[i].wlen) {
                pfds[nfds].events |= POLLOUT;
            }
            pfds[nfds].revents = 0;
            idx_map[nfds] = i;
            nfds++;
        }

        int64_t now = monotonic_ms();
        int64_t remaining = idle_ms - (now - last_active);
        if (remaining <= 0) {
            break;
        }
        int timeout_ms = remaining > 5000 ? 5000 : (int)remaining;

        int ready = poll(pfds, nfds, timeout_ms);
        if (ready < 0) {
            if (errno == EINTR) {
                continue;
            }
            break;
        }
        if (ready == 0) {
            continue;
        }

        last_active = monotonic_ms();

        // Accept new connections
        if ((pfds[0].revents & POLLIN) != 0) {
            for (;;) {
                int cfd = accept4(listen_fd, NULL, NULL, SOCK_NONBLOCK | SOCK_CLOEXEC);
                if (cfd < 0) {
                    if (errno == EAGAIN || errno == EWOULDBLOCK) {
                        break;
                    }
                    if (errno == EINTR) {
                        continue;
                    }
                    break;
                }
                size_t free_slot = GITD_MAX_CLIENTS;
                for (size_t i = 0; i < GITD_MAX_CLIENTS; i++) {
                    if (clients[i].fd < 0) {
                        free_slot = i;
                        break;
                    }
                }
                if (free_slot == GITD_MAX_CLIENTS) {
                    close(cfd);
                } else {
                    clients[free_slot].fd = cfd;
                }
            }
        }

        // Service active clients
        for (nfds_t k = 1; k < nfds; k++) {
            size_t slot = idx_map[k];
            ClientConn *c = &clients[slot];
            if (c->fd < 0) {
                continue;
            }
            short rev = pfds[k].revents;
            if ((rev & (POLLERR | POLLNVAL)) != 0) {
                client_close(c);
                continue;
            }
            if ((rev & POLLIN) != 0) {
                if (!client_on_readable(c, &pool, &resp_scratch)) {
                    client_close(c);
                    continue;
                }
            }
            if ((rev & POLLOUT) != 0 || c->woff < c->wlen) {
                if (!client_flush(c)) {
                    client_close(c);
                    continue;
                }
            }
            if ((c->eof || (rev & POLLHUP) != 0) && c->woff == c->wlen) {
                client_close(c);
            }
        }
    }

    for (size_t i = 0; i < GITD_MAX_CLIENTS; i++) {
        client_close(&clients[i]);
    }
    sb_free(&resp_scratch);
    git_repo_pool_free(&pool);
    git_zlib_shutdown();
    close(listen_fd);
    (void)unlink(socket_path);
    return 0;
}
