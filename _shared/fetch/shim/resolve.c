#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#undef _WIN32_WINNT
#define _WIN32_WINNT 0x0601
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#else
#define _GNU_SOURCE
#define _DARWIN_C_SOURCE
#include <errno.h>
#include <netdb.h>
#include <netinet/in.h>
#include <pthread.h>
#include <signal.h>
#include <sys/socket.h>
#include <time.h>
#endif

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "resolve.h"

/* A resolver may walk several libraries' code; the default stack of a small libc is too little for some of them. */
#define STACK_SIZE (512u * 1024u)

struct lookup {
#ifdef _WIN32
    SRWLOCK lock;
    CONDITION_VARIABLE ready;
#else
    pthread_mutex_t lock;
    pthread_cond_t ready;
#endif
    /* The thread and the caller; the last one to leave frees it. */
    int holders;
    int done;
    int failed;
    uint32_t count;
    uint8_t found[ITF_MOST_ADDRESSES][ITF_ADDRESS_SIZE];
    char why[256];
    char name[];
};

#ifdef _WIN32
static void lock(struct lookup *l) { AcquireSRWLockExclusive(&l->lock); }
static void unlock(struct lookup *l) { ReleaseSRWLockExclusive(&l->lock); }
static void announce(struct lookup *l) { WakeAllConditionVariable(&l->ready); }
static void destroy(struct lookup *l) { free(l); }
#else
static void lock(struct lookup *l) { pthread_mutex_lock(&l->lock); }
static void unlock(struct lookup *l) { pthread_mutex_unlock(&l->lock); }
static void announce(struct lookup *l) { pthread_cond_broadcast(&l->ready); }
static void destroy(struct lookup *l) {
    pthread_cond_destroy(&l->ready);
    pthread_mutex_destroy(&l->lock);
    free(l);
}
#endif

static void leave(struct lookup *l) {
    lock(l);
    int left = --l->holders;
    unlock(l);
    if (left == 0) destroy(l);
}

static void explain(char *out, size_t room, int code) {
#ifdef _WIN32
    char text[200] = "";
    DWORD flags = FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS | FORMAT_MESSAGE_MAX_WIDTH_MASK;
    DWORD length = FormatMessageA(flags, NULL, (DWORD)code, MAKELANGID(LANG_ENGLISH, SUBLANG_ENGLISH_US), text, sizeof text, NULL);
    if (length == 0) length = FormatMessageA(flags, NULL, (DWORD)code, 0, text, sizeof text, NULL);
    while (length > 0 && (text[length - 1] == ' ' || text[length - 1] == '\r' || text[length - 1] == '\n')) text[--length] = 0;
    /* Another language's words are in the machine's own code page, which is not UTF-8. */
    for (DWORD i = 0; i < length; i++) {
        if ((unsigned char)text[i] >= 0x80) length = 0;
    }
    if (length == 0) text[0] = 0;
    snprintf(out, room, "%s%s(os error %d)", text, length == 0 ? "" : " ", code);
#else
    if (code == EAI_SYSTEM) {
        int error = errno;
        snprintf(out, room, "system error (os error %d)", error);
    } else {
        snprintf(out, room, "%s", gai_strerror(code));
    }
#endif
}

static int write_address(uint8_t *out, const struct sockaddr *address) {
    memset(out, 0, ITF_ADDRESS_SIZE);
    if (address->sa_family == AF_INET) {
        struct sockaddr_in four;
        memcpy(&four, address, sizeof four);
        out[0] = 4;
        memcpy(out + 1, &four.sin_addr, 4);
        return 1;
    }
    if (address->sa_family == AF_INET6) {
        struct sockaddr_in6 six;
        memcpy(&six, address, sizeof six);
        uint32_t scope = htonl((uint32_t)six.sin6_scope_id);
        out[0] = 6;
        memcpy(out + 1, &six.sin6_addr, 16);
        memcpy(out + 17, &scope, 4);
        return 1;
    }
    return 0;
}

static void look_up(struct lookup *l) {
    struct addrinfo wanted;
    struct addrinfo *list = NULL;
    memset(&wanted, 0, sizeof wanted);
    wanted.ai_socktype = SOCK_STREAM;
    int code = getaddrinfo(l->name, NULL, &wanted, &list);
    char why[sizeof l->why] = "";
    if (code != 0) explain(why, sizeof why, code);
    lock(l);
    l->failed = code != 0;
    memcpy(l->why, why, sizeof why);
    for (struct addrinfo *at = code == 0 ? list : NULL; at != NULL && l->count < ITF_MOST_ADDRESSES; at = at->ai_next) {
        if (at->ai_addr != NULL && write_address(l->found[l->count], at->ai_addr)) l->count++;
    }
    l->done = 1;
    announce(l);
    unlock(l);
    if (code == 0 && list != NULL) freeaddrinfo(list);
    leave(l);
}

#ifdef _WIN32

static DWORD WINAPI run(void *l) {
    look_up(l);
    WSACleanup();
    return 0;
}

static int start(struct lookup *l) {
    WSADATA data;
    InitializeSRWLock(&l->lock);
    InitializeConditionVariable(&l->ready);
    if (WSAStartup(MAKEWORD(2, 2), &data) != 0) return 0;
    HANDLE thread = CreateThread(NULL, STACK_SIZE, run, l, STACK_SIZE_PARAM_IS_A_RESERVATION, NULL);
    if (thread == NULL) {
        WSACleanup();
        return 0;
    }
    CloseHandle(thread);
    return 1;
}

static void wait_for(struct lookup *l, uint32_t milliseconds) {
    ULONGLONG end = GetTickCount64() + milliseconds;
    while (!l->done) {
        ULONGLONG now = GetTickCount64();
        if (now >= end) return;
        SleepConditionVariableSRW(&l->ready, &l->lock, (DWORD)(end - now), 0);
    }
}

#else

static void *run(void *l) {
    look_up(l);
    return NULL;
}

static int start(struct lookup *l) {
    pthread_condattr_t timing;
    pthread_attr_t shape;
    pthread_t thread;
    sigset_t all, before;
    pthread_condattr_init(&timing);
#ifndef __APPLE__
    pthread_condattr_setclock(&timing, CLOCK_MONOTONIC);
#endif
    pthread_mutex_init(&l->lock, NULL);
    pthread_cond_init(&l->ready, &timing);
    pthread_condattr_destroy(&timing);
    if (pthread_attr_init(&shape) != 0) return 0;
    pthread_attr_setdetachstate(&shape, PTHREAD_CREATE_DETACHED);
    pthread_attr_setstacksize(&shape, STACK_SIZE);
    /* The program's signals are for its own threads. */
    sigfillset(&all);
    pthread_sigmask(SIG_BLOCK, &all, &before);
    int code = pthread_create(&thread, &shape, run, l);
    pthread_sigmask(SIG_SETMASK, &before, NULL);
    pthread_attr_destroy(&shape);
    return code == 0;
}

static void wait_for(struct lookup *l, uint32_t milliseconds) {
#ifdef __APPLE__
    struct timespec left = {milliseconds / 1000, (long)(milliseconds % 1000) * 1000000};
    if (!l->done) pthread_cond_timedwait_relative_np(&l->ready, &l->lock, &left);
#else
    struct timespec end;
    clock_gettime(CLOCK_MONOTONIC, &end);
    end.tv_sec += milliseconds / 1000;
    end.tv_nsec += (long)(milliseconds % 1000) * 1000000;
    if (end.tv_nsec >= 1000000000) {
        end.tv_sec += 1;
        end.tv_nsec -= 1000000000;
    }
    while (!l->done) {
        if (pthread_cond_timedwait(&l->ready, &l->lock, &end) != 0) return;
    }
#endif
}

#endif

static struct lookup *of(uint64_t handle) { return (struct lookup *)(uintptr_t)handle; }

uint64_t itf_lookup_start(const uint8_t *name, size_t length) {
    if (length > 1024) return 0;
    struct lookup *l = calloc(1, sizeof *l + length + 1);
    if (l == NULL) return 0;
    if (length > 0) memcpy(l->name, name, length);
    l->holders = 2;
    if (!start(l)) {
        destroy(l);
        return 0;
    }
    return (uint64_t)(uintptr_t)l;
}

int32_t itf_lookup_wait(uint64_t handle, uint32_t milliseconds) {
    struct lookup *l = of(handle);
    lock(l);
    if (milliseconds > 0) wait_for(l, milliseconds);
    int done = l->done;
    unlock(l);
    return done;
}

int32_t itf_lookup_count(uint64_t handle) {
    struct lookup *l = of(handle);
    lock(l);
    int32_t count = l->done && !l->failed ? (int32_t)l->count : -1;
    unlock(l);
    return count;
}

int32_t itf_lookup_address(uint64_t handle, uint32_t index, uint8_t *out, size_t room) {
    struct lookup *l = of(handle);
    lock(l);
    int found = l->done && index < l->count && room >= ITF_ADDRESS_SIZE;
    if (found) memcpy(out, l->found[index], ITF_ADDRESS_SIZE);
    unlock(l);
    return found;
}

size_t itf_lookup_why(uint64_t handle, uint8_t *out, size_t room) {
    struct lookup *l = of(handle);
    lock(l);
    size_t length = strlen(l->why);
    if (length > room) length = room;
    if (length > 0) memcpy(out, l->why, length);
    unlock(l);
    return length;
}

void itf_lookup_free(uint64_t handle) { leave(of(handle)); }
