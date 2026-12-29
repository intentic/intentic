// intentic_accel.node: what the daemon needs of the kernel and node has no call for, and two byte scans over text. Loaded by
// src/seams/native-accel.ts, and by privacy-detect and output-cleaners; each has the TypeScript to go on without it.
//
//   abi                            the number a caller checks before anything else
//   setIoPriority(pid, cls, data)  ioprio_set(2); false where the kernel refused
//   listeningSockets()             [address, port, inode, …] as /proc/net/tcp and tcp6 list them; undefined where the
//                                  kernel does not answer sock_diag(7)
//   findSocketHolders(inodes)      a promise of [inode, pid, fd, …] for the sockets a process here holds
//   stripAnsi(text)                the text without its escape sequences
//   piiMask(text)                  which kinds of personal data the text could hold (text-scan.h)
#define _GNU_SOURCE
#define NAPI_VERSION 8
#include <arpa/inet.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/inet_diag.h>
#include <linux/netlink.h>
#include <linux/sock_diag.h>
#include <node_api.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <unistd.h>

#include "text-scan.h"

#define ABI 1
#define TCP_LISTEN_STATE 10
#define IOPRIO_WHO_PROCESS 1
#define IOPRIO_CLASS_SHIFT 13

static napi_value undefined_of(napi_env env) {
    napi_value value = NULL;
    napi_get_undefined(env, &value);
    return value;
}

static napi_value fail(napi_env env, const char *message) {
    bool pending = false;
    if (napi_is_exception_pending(env, &pending) != napi_ok || !pending) {
        napi_throw_error(env, NULL, message);
    }
    return NULL;
}

// ---------------------------------------------------------------------------------------------------------------------

static napi_value set_io_priority(napi_env env, napi_callback_info info) {
    size_t argc = 3;
    napi_value argv[3];
    int32_t pid = 0, class = 0, data = 0;
    if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 3 || napi_get_value_int32(env, argv[0], &pid) != napi_ok ||
        napi_get_value_int32(env, argv[1], &class) != napi_ok || napi_get_value_int32(env, argv[2], &data) != napi_ok) {
        return fail(env, "setIoPriority(pid, class, data) takes three numbers");
    }
    // Pid 0 is the caller, which no one means to ask for by a missing pid.
    const bool set = pid > 0 && syscall(SYS_ioprio_set, IOPRIO_WHO_PROCESS, pid, class << IOPRIO_CLASS_SHIFT | data) == 0;
    napi_value value = NULL;
    napi_get_boolean(env, set, &value);
    return value;
}

// ---------------------------------------------------------------------------------------------------------------------
// The listening sockets of this network namespace, asked of the kernel's socket tables directly

typedef struct {
    char address[33];
    uint16_t port;
    uint32_t inode;
} Listener;

typedef struct {
    Listener *items;
    size_t count, capacity;
} Listeners;

static bool add_listener(Listeners *list, const struct inet_diag_msg *found) {
    if (list->count == list->capacity) {
        const size_t capacity = list->capacity == 0 ? 64 : list->capacity * 2;
        Listener *items = realloc(list->items, capacity * sizeof *items);
        if (items == NULL) {
            return false;
        }
        list->items = items;
        list->capacity = capacity;
    }
    Listener *item = &list->items[list->count++];
    // As /proc/net/tcp writes an address: each 32-bit word of it as the machine reads the number.
    const int words = found->idiag_family == AF_INET6 ? 4 : 1;
    for (int word = 0; word < words; word++) {
        snprintf(item->address + word * 8, 9, "%08X", found->id.idiag_src[word]);
    }
    item->port = ntohs(found->id.idiag_sport);
    item->inode = found->idiag_inode;
    return true;
}

static bool dump_listeners(int fd, uint8_t family, Listeners *list) {
    struct {
        struct nlmsghdr header;
        struct inet_diag_req_v2 request;
    } ask = {
        .header = {.nlmsg_len = sizeof ask, .nlmsg_type = SOCK_DIAG_BY_FAMILY, .nlmsg_flags = NLM_F_REQUEST | NLM_F_DUMP, .nlmsg_seq = family},
        .request = {.sdiag_family = family, .sdiag_protocol = IPPROTO_TCP, .idiag_states = 1u << TCP_LISTEN_STATE},
    };
    const struct sockaddr_nl kernel = {.nl_family = AF_NETLINK};
    if (sendto(fd, &ask, sizeof ask, 0, (const struct sockaddr *)&kernel, sizeof kernel) != (ssize_t)sizeof ask) {
        return false;
    }
    _Alignas(struct nlmsghdr) uint8_t buffer[32768];
    for (;;) {
        struct sockaddr_nl from;
        socklen_t from_length = sizeof from;
        const ssize_t got = recvfrom(fd, buffer, sizeof buffer, MSG_TRUNC, (struct sockaddr *)&from, &from_length);
        if (got < 0 && errno == EINTR) {
            continue;
        }
        if (got <= 0 || (size_t)got > sizeof buffer) {
            return false;
        }
        if (from.nl_pid != 0) {
            continue; // only the kernel answers this
        }
        size_t left = (size_t)got;
        for (const struct nlmsghdr *message = (const struct nlmsghdr *)(const void *)buffer; NLMSG_OK(message, left); message = NLMSG_NEXT(message, left)) {
            if (message->nlmsg_seq != family) {
                continue;
            }
            // A table that changed under the dump may have left a socket out.
            if (message->nlmsg_type == NLMSG_ERROR || (message->nlmsg_flags & NLM_F_DUMP_INTR) != 0) {
                return false;
            }
            if (message->nlmsg_type == NLMSG_DONE) {
                return true;
            }
            if (message->nlmsg_len >= NLMSG_LENGTH(sizeof(struct inet_diag_msg)) && !add_listener(list, NLMSG_DATA(message))) {
                return false;
            }
        }
    }
}

static napi_value listening_sockets(napi_env env, napi_callback_info info) {
    (void)info;
    const int fd = socket(AF_NETLINK, SOCK_DGRAM | SOCK_CLOEXEC, NETLINK_SOCK_DIAG);
    if (fd < 0) {
        return undefined_of(env);
    }
    // The kernel answers a dump at once; the limit is for one that never does.
    const struct timeval limit = {.tv_sec = 1};
    Listeners list = {0};
    const bool known = setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &limit, sizeof limit) == 0 && dump_listeners(fd, AF_INET, &list) && dump_listeners(fd, AF_INET6, &list);
    close(fd);
    napi_value rows = NULL;
    if (!known || napi_create_array_with_length(env, list.count * 3, &rows) != napi_ok) {
        free(list.items);
        return undefined_of(env);
    }
    for (uint32_t at = 0; at < list.count; at++) {
        const Listener *item = &list.items[at];
        napi_value address = NULL, port = NULL, inode = NULL;
        napi_create_string_latin1(env, item->address, NAPI_AUTO_LENGTH, &address);
        napi_create_uint32(env, item->port, &port);
        char text[16];
        snprintf(text, sizeof text, "%u", item->inode);
        napi_create_string_latin1(env, text, NAPI_AUTO_LENGTH, &inode);
        napi_set_element(env, rows, at * 3, address);
        napi_set_element(env, rows, at * 3 + 1, port);
        napi_set_element(env, rows, at * 3 + 2, inode);
    }
    free(list.items);
    return rows;
}

// ---------------------------------------------------------------------------------------------------------------------
// Which process holds a socket: every process's descriptor table read once, off the event loop

typedef struct {
    uint64_t inode;
    int32_t pid; // 0 while no process here is known to hold it
    int32_t fd;
} Holder;

typedef struct {
    napi_async_work work;
    napi_deferred deferred;
    Holder *sought; // by inode
    size_t count;
} HolderSearch;

struct kernel_dirent {
    uint64_t inode;
    int64_t offset;
    unsigned short length;
    unsigned char type;
    char name[];
};

typedef bool (*OnNumber)(void *context, int directory, int32_t number, const char *name);

// Each entry of a directory of /proc that is a number, until the callback says to stop. Entries that are no numbers (`self`,
// `net`) are passed over.
static void each_number(int directory, OnNumber callback, void *context) {
    _Alignas(struct kernel_dirent) char buffer[16384];
    for (;;) {
        const long got = syscall(SYS_getdents64, directory, buffer, sizeof buffer);
        if (got <= 0) {
            return;
        }
        for (long at = 0; at < got;) {
            const struct kernel_dirent *entry = (const struct kernel_dirent *)(const void *)(buffer + at);
            at += entry->length;
            int32_t number = 0;
            const char *digit = entry->name;
            while (*digit >= '0' && *digit <= '9') {
                number = number * 10 + (*digit++ - '0');
            }
            if (*digit == '\0' && digit != entry->name && !callback(context, directory, number, entry->name)) {
                return;
            }
        }
    }
}

typedef struct {
    int32_t *items;
    size_t count, capacity;
} Pids;

static bool add_pid(void *context, int directory, int32_t pid, const char *name) {
    (void)directory;
    (void)name;
    Pids *pids = context;
    if (pids->count == pids->capacity) {
        const size_t capacity = pids->capacity == 0 ? 512 : pids->capacity * 2;
        int32_t *items = realloc(pids->items, capacity * sizeof *items);
        if (items == NULL) {
            return false;
        }
        pids->items = items;
        pids->capacity = capacity;
    }
    pids->items[pids->count++] = pid;
    return true;
}

typedef struct {
    HolderSearch *search;
    size_t left;
    int32_t pid;
} Walk;

static bool read_descriptor(void *context, int directory, int32_t fd, const char *name) {
    Walk *walk = context;
    char target[64];
    const ssize_t length = readlinkat(directory, name, target, sizeof target - 1);
    if (length <= 8 || memcmp(target, "socket:[", 8) != 0) {
        return true;
    }
    target[length] = '\0';
    const uint64_t inode = strtoull(target + 8, NULL, 10);
    size_t low = 0, high = walk->search->count;
    while (low < high) {
        const size_t middle = low + (high - low) / 2;
        if (walk->search->sought[middle].inode < inode) {
            low = middle + 1;
        } else {
            high = middle;
        }
    }
    if (low < walk->search->count && walk->search->sought[low].inode == inode && walk->search->sought[low].pid == 0) {
        walk->search->sought[low].pid = walk->pid;
        walk->search->sought[low].fd = fd;
        walk->left--;
    }
    return walk->left > 0;
}

static int by_number(const void *a, const void *b) {
    const int32_t left = *(const int32_t *)a, right = *(const int32_t *)b;
    return left < right ? -1 : left > right;
}

static int by_inode(const void *a, const void *b) {
    const uint64_t left = ((const Holder *)a)->inode, right = ((const Holder *)b)->inode;
    return left < right ? -1 : left > right;
}

// Oldest process first, so a socket a fork shares is found where it was opened.
static void search_holders(napi_env env, void *data) {
    (void)env;
    HolderSearch *search = data;
    const int proc = open("/proc", O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    if (proc < 0) {
        return;
    }
    Pids pids = {0};
    each_number(proc, add_pid, &pids);
    if (pids.count > 0) {
        qsort(pids.items, pids.count, sizeof *pids.items, by_number);
    }
    Walk walk = {.search = search, .left = search->count};
    for (size_t at = 0; at < pids.count && walk.left > 0; at++) {
        char path[32];
        snprintf(path, sizeof path, "%d/fd", pids.items[at]);
        // Gone, or not ours to read: either way it holds nothing we can name.
        const int table = openat(proc, path, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
        if (table >= 0) {
            walk.pid = pids.items[at];
            each_number(table, read_descriptor, &walk);
            close(table);
        }
    }
    free(pids.items);
    close(proc);
}

static void answer_holders(napi_env env, napi_status status, void *data) {
    HolderSearch *search = data;
    napi_value rows = NULL;
    if (status == napi_ok && napi_create_array(env, &rows) == napi_ok) {
        uint32_t next = 0;
        for (size_t at = 0; at < search->count; at++) {
            const Holder *holder = &search->sought[at];
            if (holder->pid == 0) {
                continue;
            }
            char text[24];
            napi_value inode = NULL, pid = NULL, fd = NULL;
            snprintf(text, sizeof text, "%llu", (unsigned long long)holder->inode);
            napi_create_string_latin1(env, text, NAPI_AUTO_LENGTH, &inode);
            napi_create_int32(env, holder->pid, &pid);
            snprintf(text, sizeof text, "%d", holder->fd);
            napi_create_string_latin1(env, text, NAPI_AUTO_LENGTH, &fd);
            napi_set_element(env, rows, next++, inode);
            napi_set_element(env, rows, next++, pid);
            napi_set_element(env, rows, next++, fd);
        }
        napi_resolve_deferred(env, search->deferred, rows);
    } else {
        napi_reject_deferred(env, search->deferred, undefined_of(env));
    }
    napi_delete_async_work(env, search->work);
    free(search->sought);
    free(search);
}

static napi_value find_socket_holders(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value list = NULL, promise = NULL, name = NULL;
    uint32_t count = 0;
    if (napi_get_cb_info(env, info, &argc, &list, NULL, NULL) != napi_ok || argc < 1 || napi_get_array_length(env, list, &count) != napi_ok) {
        return fail(env, "findSocketHolders(inodes) takes an array of strings");
    }
    HolderSearch *search = calloc(1, sizeof *search);
    Holder *sought = calloc((size_t)count + 1, sizeof *sought);
    if (search == NULL || sought == NULL) {
        free(search);
        free(sought);
        return fail(env, "out of memory");
    }
    search->sought = sought;
    for (uint32_t at = 0; at < count; at++) {
        napi_value item = NULL;
        char text[24];
        size_t length = 0;
        if (napi_get_element(env, list, at, &item) != napi_ok || napi_get_value_string_latin1(env, item, text, sizeof text, &length) != napi_ok) {
            free(sought);
            free(search);
            return fail(env, "findSocketHolders(inodes) takes an array of strings");
        }
        const uint64_t inode = strtoull(text, NULL, 10);
        if (inode != 0) {
            sought[search->count++].inode = inode;
        }
    }
    qsort(sought, search->count, sizeof *sought, by_inode);
    if (napi_create_promise(env, &search->deferred, &promise) != napi_ok) {
        free(sought);
        free(search);
        return fail(env, "no promise");
    }
    napi_create_string_latin1(env, "findSocketHolders", NAPI_AUTO_LENGTH, &name);
    if (napi_create_async_work(env, NULL, name, search_holders, answer_holders, search, &search->work) != napi_ok ||
        napi_queue_async_work(env, search->work) != napi_ok) {
        napi_reject_deferred(env, search->deferred, undefined_of(env));
        free(sought);
        free(search);
    }
    return promise;
}

// ---------------------------------------------------------------------------------------------------------------------
// Text. N-API hands no pointer into a JavaScript string, so each call reads a copy: at most three bytes for each of the
// string's units, the pages past the text itself never touched.

#define SMALL_TEXT 4096

static uint8_t *copy_text(napi_env env, napi_callback_info info, uint8_t *small, size_t *length) {
    size_t argc = 1, units = 0;
    napi_value text = NULL;
    if (napi_get_cb_info(env, info, &argc, &text, NULL, NULL) != napi_ok || argc < 1 || napi_get_value_string_utf16(env, text, NULL, 0, &units) != napi_ok) {
        fail(env, "a string is expected");
        return NULL;
    }
    const size_t capacity = units * 3 + 1;
    uint8_t *copy = capacity <= SMALL_TEXT ? small : malloc(capacity);
    if (copy == NULL || napi_get_value_string_utf8(env, text, (char *)copy, capacity, length) != napi_ok) {
        if (copy != small) {
            free(copy);
        }
        fail(env, "the string could not be read");
        return NULL;
    }
    return copy;
}

static napi_value strip_ansi_text(napi_env env, napi_callback_info info) {
    size_t argc = 1, length = 0;
    napi_value text = NULL;
    if (napi_get_cb_info(env, info, &argc, &text, NULL, NULL) != napi_ok || argc < 1 || napi_get_value_string_utf16(env, text, NULL, 0, &length) != napi_ok) {
        return fail(env, "a string is expected");
    }
    char16_t small[SMALL_TEXT];
    const size_t units = length + 1 + length + STRIP_SLACK; // the string and its end, and what is left of it
    char16_t *copy = units <= SMALL_TEXT ? small : malloc(units * sizeof *copy);
    napi_value stripped = NULL;
    if (copy == NULL || napi_get_value_string_utf16(env, text, copy, length + 1, &length) != napi_ok) {
        fail(env, "the string could not be read");
    } else {
        char16_t *into = copy + length + 1;
        const size_t left = strip_ansi(copy, length, into);
        // V8 keeps one byte for each character where every one of them fits, whatever it was given.
        if (napi_create_string_utf16(env, into, left, &stripped) != napi_ok) {
            fail(env, "the stripped string could not be made");
        }
    }
    if (copy != small) {
        free(copy);
    }
    return stripped;
}

static napi_value pii_mask_text(napi_env env, napi_callback_info info) {
    uint8_t small[SMALL_TEXT];
    size_t length = 0;
    uint8_t *text = copy_text(env, info, small, &length);
    if (text == NULL) {
        return NULL;
    }
    napi_value mask = NULL;
    napi_create_uint32(env, pii_mask(text, length), &mask);
    if (text != small) {
        free(text);
    }
    return mask;
}

NAPI_MODULE_INIT() {
    static const struct {
        const char *name;
        napi_callback function;
    } functions[] = {
        {"setIoPriority", set_io_priority}, {"listeningSockets", listening_sockets}, {"findSocketHolders", find_socket_holders},
        {"stripAnsi", strip_ansi_text},     {"piiMask", pii_mask_text},
    };
    for (size_t at = 0; at < sizeof functions / sizeof functions[0]; at++) {
        napi_value function = NULL;
        if (napi_create_function(env, functions[at].name, NAPI_AUTO_LENGTH, functions[at].function, NULL, &function) != napi_ok ||
            napi_set_named_property(env, exports, functions[at].name, function) != napi_ok) {
            return fail(env, "intentic_accel could not be set up");
        }
    }
    napi_value abi = NULL;
    napi_create_uint32(env, ABI, &abi);
    napi_set_named_property(env, exports, "abi", abi);
    return exports;
}
