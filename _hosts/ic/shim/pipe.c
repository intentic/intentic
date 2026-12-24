/* The named pipe `ic engine relay` serves (src/engine/relay/server.blood). Its event loop waits for sockets alone, so each
   client has two threads here that carry its bytes to the loop over a connection on 127.0.0.1, and the listener has one.

   The pipe is in message mode. A message of no bytes is a half close, either way: the client wrote its last, or the engine
   did. A client that left without one has its connection to the loop broken off once the engine had time for its last
   words. */
#define WIN32_LEAN_AND_MEAN
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <aclapi.h>
#include <sddl.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

enum {
    WORD_BYTES = 16,
    /* One read of the pipe or of the loop. */
    CHUNK = 256 * 1024,
    /* The pipe's own buffers, and the longest message written to it. */
    PIPE_BUFFER = 1024 * 1024,
    /* How often to have a look at the relay's folder where it cannot be watched. */
    LOOK_EVERY_MS = 5000,
    /* Failed waits for a client in a row, each on a fresh instance, before the pipe is given up. */
    WAIT_TRIES = 3,
    /* How long the engine has to take in what a client said before it left, and to end its side after that. */
    LAST_WORDS_MS = 10000,
    SID_TEXT = 200,
};

/* What the loop is told, eight bytes each: one of these, a zero, a port, and a Windows error, high byte first. */
enum told { TOLD_CLIENT = 1, TOLD_LOOK = 2, TOLD_FAILED = 3, TOLD_NO_INSTANCE = 4 };

struct listener {
    WCHAR name[256];
    WCHAR account[SID_TEXT];
    SECURITY_ATTRIBUTES who;
    HANDLE next, came, folder;
    SOCKET door;
    uint8_t word[WORD_BYTES];
};

static SRWLOCK carrying_lock = SRWLOCK_INIT;
static CONDITION_VARIABLE carrying_none = CONDITION_VARIABLE_INIT;
static uint32_t carrying;

static void carry_count(int by) {
    AcquireSRWLockExclusive(&carrying_lock);
    carrying += (uint32_t)by;
    if (carrying == 0) WakeAllConditionVariable(&carrying_none);
    ReleaseSRWLockExclusive(&carrying_lock);
}

/* Whether no client is left, waited for at most `limit_ms`. */
int32_t ic_pipe_rest(uint32_t limit_ms) {
    ULONGLONG until = GetTickCount64() + limit_ms;
    AcquireSRWLockExclusive(&carrying_lock);
    for (ULONGLONG now; carrying > 0 && (now = GetTickCount64()) < until;)
        SleepConditionVariableSRW(&carrying_none, &carrying_lock, (DWORD)(until - now), 0);
    int32_t none = carrying == 0;
    ReleaseSRWLockExclusive(&carrying_lock);
    return none;
}

static void drop_handle(HANDLE h) {
    if (h != NULL && h != INVALID_HANDLE_VALUE) CloseHandle(h);
}

static HANDLE new_event(void) { return CreateEventW(NULL, TRUE, FALSE, NULL); }

static int apart(LPTHREAD_START_ROUTINE body, void *job) {
    HANDLE thread = CreateThread(NULL, 128 * 1024, body, job, STACK_SIZE_PARAM_IS_A_RESERVATION, NULL);
    if (thread == NULL) return 0;
    CloseHandle(thread);
    return 1;
}

/* The way into the loop. */

static SOCKET open_door(uint16_t *port) {
    SOCKET door = WSASocketW(AF_INET, SOCK_STREAM, IPPROTO_TCP, NULL, 0, WSA_FLAG_OVERLAPPED | WSA_FLAG_NO_HANDLE_INHERIT);
    if (door == INVALID_SOCKET) return door;
    struct sockaddr_in at = {.sin_family = AF_INET, .sin_addr.s_addr = htonl(INADDR_LOOPBACK)};
    int len = sizeof at;
    BOOL alone = TRUE;
    if (setsockopt(door, SOL_SOCKET, SO_EXCLUSIVEADDRUSE, (const char *)&alone, sizeof alone) != 0 ||
        bind(door, (const struct sockaddr *)&at, sizeof at) != 0 || listen(door, 8) != 0 ||
        getsockname(door, (struct sockaddr *)&at, &len) != 0) {
        closesocket(door);
        return INVALID_SOCKET;
    }
    *port = ntohs(at.sin_port);
    return door;
}

static int receive_word(SOCKET s, const uint8_t word[WORD_BYTES]) {
    uint8_t differs = 0;
    for (int at = 0; at < WORD_BYTES;) {
        uint8_t said[WORD_BYTES];
        int got = recv(s, (char *)said, WORD_BYTES - at, 0);
        if (got <= 0) return 0;
        for (int i = 0; i < got; i++) differs |= said[i] ^ word[at + i];
        at += got;
    }
    return differs == 0;
}

/* The loop, once it has come by `door` and said the word; anybody else is sent away. The loop connects right after it was
   told the port, so ten seconds without it mean that it gave up. */
static SOCKET let_in(SOCKET door, const uint8_t word[WORD_BYTES]) {
    ULONGLONG until = GetTickCount64() + 10000;
    SOCKET in = INVALID_SOCKET;
    for (ULONGLONG now; in == INVALID_SOCKET && (now = GetTickCount64()) < until;) {
        fd_set waiting;
        FD_ZERO(&waiting);
        FD_SET(door, &waiting);
        struct timeval left = {(long)((until - now) / 1000), (long)((until - now) % 1000 * 1000)};
        if (select(0, &waiting, NULL, NULL, &left) != 1) break;
        in = accept(door, NULL, NULL);
        if (in == INVALID_SOCKET) break;
        SetHandleInformation((HANDLE)in, HANDLE_FLAG_INHERIT, 0);
        DWORD patience = 1000;
        setsockopt(in, SOL_SOCKET, SO_RCVTIMEO, (const char *)&patience, sizeof patience);
        if (!receive_word(in, word)) {
            closesocket(in);
            in = INVALID_SOCKET;
            continue;
        }
        patience = 0;
        BOOL at_once = TRUE;
        setsockopt(in, SOL_SOCKET, SO_RCVTIMEO, (const char *)&patience, sizeof patience);
        setsockopt(in, IPPROTO_TCP, TCP_NODELAY, (const char *)&at_once, sizeof at_once);
    }
    closesocket(door);
    return in;
}

/* One client. */

struct carried {
    SOCKET door, loop;
    uint8_t word[WORD_BYTES];
    HANDLE pipe;
    uint8_t *up, *down;
    /* One for each operation under way: the pipe's bytes to the loop, and the loop's to the pipe. */
    HANDLE up_done, down_done;
    /* The client has left; and the connection is over, whatever the client still sends. */
    HANDLE left, over;
};

/* Whether an operation that was started comes to its end before `stop` is set; it is called off otherwise. */
static int ends(HANDLE file, OVERLAPPED *at, HANDLE stop, DWORD *moved) {
    HANDLE both[2] = {at->hEvent, stop};
    if (WaitForMultipleObjects(2, both, FALSE, INFINITE) != WAIT_OBJECT_0) {
        CancelIoEx(file, at);
        GetOverlappedResult(file, at, moved, TRUE);
        return 0;
    }
    return GetOverlappedResult(file, at, moved, TRUE) || GetLastError() == ERROR_MORE_DATA;
}

/* The client's bytes to the loop, and how they end. */
static DWORD WINAPI carry_up(void *given) {
    struct carried *job = given;
    for (;;) {
        DWORD got = 0;
        OVERLAPPED read = {.hEvent = job->up_done};
        if (!ReadFile(job->pipe, job->up, CHUNK, NULL, &read)) {
            DWORD why = GetLastError();
            if (why != ERROR_IO_PENDING && why != ERROR_MORE_DATA) {
                SetEvent(job->left);
                return 0;
            }
        }
        if (!ends(job->pipe, &read, job->over, &got)) {
            SetEvent(job->left);
            return 0;
        }
        if (got == 0) {
            shutdown(job->loop, SD_SEND);
            return 0;
        }
        for (DWORD at = 0, put = 0; at < got; at += put) {
            WSABUF piece = {.len = got - at, .buf = (char *)job->up + at};
            WSAOVERLAPPED send = {.hEvent = job->up_done};
            if (WSASend(job->loop, &piece, 1, NULL, 0, &send, NULL) != 0 && WSAGetLastError() != WSA_IO_PENDING) return 0;
            if (!ends((HANDLE)job->loop, &send, job->over, &put) || put == 0) return 0;
        }
    }
}

/* Every byte, as messages; none at all is one empty message, which ends the output for the client. 0 when it has left. */
static int write_pipe(struct carried *job, DWORD count) {
    DWORD at = 0;
    do {
        DWORD put = 0;
        OVERLAPPED write = {.hEvent = job->down_done};
        if (!WriteFile(job->pipe, job->down + at, count - at, NULL, &write) && GetLastError() != ERROR_IO_PENDING) return 0;
        if (!GetOverlappedResult(job->pipe, &write, &put, TRUE)) return 0;
        at += put;
    } while (at < count);
    return 1;
}

/* What the loop has for the client, up to its end. 0 when the client left before that. */
static int carry_down(struct carried *job) {
    for (;;) {
        DWORD got = 0, flags = 0;
        WSABUF room = {.len = CHUNK, .buf = (char *)job->down};
        WSAOVERLAPPED read = {.hEvent = job->down_done};
        /* A loop that broke the connection off lost the engine: the client is told that this was all, as it would be by an
           engine that went away. */
        if (WSARecv(job->loop, &room, 1, NULL, &flags, &read, NULL) != 0 && WSAGetLastError() != WSA_IO_PENDING) return 1;
        HANDLE both[2] = {job->down_done, job->left};
        if (WaitForMultipleObjects(2, both, FALSE, INFINITE) != WAIT_OBJECT_0) {
            CancelIoEx((HANDLE)job->loop, &read);
            GetOverlappedResult((HANDLE)job->loop, &read, &got, TRUE);
            return 0;
        }
        if (!GetOverlappedResult((HANDLE)job->loop, &read, &got, TRUE) || got == 0) return 1;
        if (!write_pipe(job, got)) return 0;
    }
}

static void drop_carried(struct carried *job) {
    drop_handle(job->up_done);
    drop_handle(job->down_done);
    drop_handle(job->left);
    drop_handle(job->over);
    free(job->up);
    free(job->down);
    free(job);
}

/* The client left. What it said before still goes to the engine, as an end; the engine ends its side then, or the connection
   breaks: nobody hears its answer any more. */
static void last_words(SOCKET loop) {
    static const struct linger now = {1, 0};
    ULONGLONG until = GetTickCount64() + LAST_WORDS_MS;
    shutdown(loop, SD_SEND);
    for (ULONGLONG at; (at = GetTickCount64()) < until;) {
        char unheard[4096];
        DWORD patience = (DWORD)(until - at);
        setsockopt(loop, SOL_SOCKET, SO_RCVTIMEO, (const char *)&patience, sizeof patience);
        if (recv(loop, unheard, sizeof unheard, 0) <= 0) break;
    }
    setsockopt(loop, SOL_SOCKET, SO_LINGER, (const char *)&now, sizeof now);
}

static DWORD WINAPI carry(void *given) {
    struct carried *job = given;
    job->loop = let_in(job->door, job->word);
    HANDLE up = job->loop == INVALID_SOCKET ? NULL : CreateThread(NULL, 128 * 1024, carry_up, job, STACK_SIZE_PARAM_IS_A_RESERVATION, NULL);
    if (up != NULL) {
        int whole = carry_down(job);
        if (whole) {
            /* The end, and time to read what is still in the pipe. The connection then ends when the handle closes, and
               deliberately not by DisconnectNamedPipe: docker's client (go-winio) reads the pipe in byte mode, where a
               read that spans the last data message and the empty one swallows the end, so it reads once more. After a
               close that read fails with ERROR_BROKEN_PIPE, which go-winio reads as the end; after a disconnect it fails
               with ERROR_PIPE_NOT_CONNECTED, which it hands on as an error. */
            write_pipe(job, 0);
            FlushFileBuffers(job->pipe);
        } else {
            WaitForSingleObject(up, LAST_WORDS_MS);
        }
        SetEvent(job->over);
        WaitForSingleObject(up, INFINITE);
        CloseHandle(up);
        if (!whole) last_words(job->loop);
    }
    CloseHandle(job->pipe);
    if (job->loop != INVALID_SOCKET) closesocket(job->loop);
    drop_carried(job);
    carry_count(-1);
    return 0;
}

/* Sends the client on its way and answers the port the loop meets it at, or 0. The pipe is closed when that fails. */
static uint16_t send_on(HANDLE pipe, const uint8_t word[WORD_BYTES]) {
    uint16_t port = 0;
    struct carried *job = calloc(1, sizeof *job);
    if (job == NULL) {
        CloseHandle(pipe);
        return 0;
    }
    job->pipe = pipe;
    job->loop = INVALID_SOCKET;
    memcpy(job->word, word, WORD_BYTES);
    job->up = malloc(CHUNK);
    job->down = malloc(CHUNK);
    job->up_done = new_event();
    job->down_done = new_event();
    job->left = new_event();
    job->over = new_event();
    job->door = open_door(&port);
    if (job->up != NULL && job->down != NULL && job->up_done != NULL && job->down_done != NULL && job->left != NULL &&
        job->over != NULL && job->door != INVALID_SOCKET) {
        carry_count(1);
        if (apart(carry, job)) return port;
        carry_count(-1);
    }
    if (job->door != INVALID_SOCKET) closesocket(job->door);
    CloseHandle(pipe);
    drop_carried(job);
    return 0;
}

/* The listener. */

static HANDLE instance(struct listener *l, DWORD first) {
    return CreateNamedPipeW(l->name, PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | first,
                            PIPE_TYPE_MESSAGE | PIPE_READMODE_MESSAGE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                            PIPE_UNLIMITED_INSTANCES, PIPE_BUFFER, PIPE_BUFFER, 0, &l->who);
}

static int sid_text(PSID sid, WCHAR out[SID_TEXT]) {
    WCHAR *text = NULL;
    if (sid == NULL || !ConvertSidToStringSidW(sid, &text)) return 0;
    int fits = wcslen(text) < SID_TEXT;
    if (fits) wcscpy_s(out, SID_TEXT, text);
    LocalFree(text);
    return fits;
}

/* The pipe is owned by this account by name, since an elevated run's own default owner is the Administrators group, and
   open to this account and SYSTEM alone. 0, or the Windows error. */
static DWORD own_security(struct listener *l) {
    HANDLE token;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return GetLastError();
    union {
        TOKEN_USER user;
        uint8_t room[sizeof(TOKEN_USER) + SECURITY_MAX_SID_SIZE];
    } found;
    DWORD len = 0;
    BOOL known = GetTokenInformation(token, TokenUser, &found, sizeof found, &len);
    DWORD why = GetLastError();
    CloseHandle(token);
    if (!known) return why;
    if (!sid_text(found.user.User.Sid, l->account)) return ERROR_INVALID_SID;
    WCHAR text[3 * SID_TEXT] = L"O:";
    wcscat_s(text, 3 * SID_TEXT, l->account);
    wcscat_s(text, 3 * SID_TEXT, L"D:P(A;;GA;;;");
    wcscat_s(text, 3 * SID_TEXT, l->account);
    wcscat_s(text, 3 * SID_TEXT, L")(A;;GA;;;SY)");
    l->who.nLength = sizeof l->who;
    return ConvertStringSecurityDescriptorToSecurityDescriptorW(text, SDDL_REVISION_1, &l->who.lpSecurityDescriptor, NULL)
               ? 0
               : GetLastError();
}

void ic_pipe_drop(uint64_t which) {
    struct listener *l = (struct listener *)(uintptr_t)which;
    if (l == NULL) return;
    drop_handle(l->next);
    drop_handle(l->came);
    if (l->folder != INVALID_HANDLE_VALUE) FindCloseChangeNotification(l->folder);
    if (l->who.lpSecurityDescriptor != NULL) LocalFree(l->who.lpSecurityDescriptor);
    free(l);
}

/* A listener for the pipe at `name` that hears of every change in `folder` from now on. It holds no pipe yet. Answers it,
   or 0 with the Windows error in `error`. */
uint64_t ic_pipe_open(const uint16_t *name, const uint16_t *folder, uint32_t *error) {
    WSADATA data;
    DWORD why = (DWORD)WSAStartup(MAKEWORD(2, 2), &data);
    struct listener *l = why == 0 ? calloc(1, sizeof *l) : NULL;
    if (l == NULL) {
        *error = why != 0 ? why : ERROR_OUTOFMEMORY;
        return 0;
    }
    l->next = INVALID_HANDLE_VALUE;
    l->folder = INVALID_HANDLE_VALUE;
    l->door = INVALID_SOCKET;
    l->came = new_event();
    if (l->came == NULL) why = GetLastError();
    if (wcslen((const WCHAR *)name) >= 256) why = ERROR_INVALID_NAME;
    if (why == 0) {
        wcscpy_s(l->name, 256, (const WCHAR *)name);
        why = own_security(l);
    }
    if (why != 0) {
        ic_pipe_drop((uint64_t)(uintptr_t)l);
        *error = why;
        return 0;
    }
    l->folder = FindFirstChangeNotificationW((const WCHAR *)folder, FALSE,
                                             FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_SIZE | FILE_NOTIFY_CHANGE_LAST_WRITE);
    if (l->folder == NULL) l->folder = INVALID_HANDLE_VALUE;
    *error = 0;
    return (uint64_t)(uintptr_t)l;
}

/* The owner of a pipe, set for every instance of a name as its first was made. 0, or the Windows error. */
static DWORD owner_of(HANDLE pipe, WCHAR out[SID_TEXT]) {
    PSID owner = NULL;
    PSECURITY_DESCRIPTOR held = NULL;
    DWORD why = GetSecurityInfo(pipe, SE_KERNEL_OBJECT, OWNER_SECURITY_INFORMATION, &owner, NULL, NULL, NULL, &held);
    if (why != 0) return why;
    int known = sid_text(owner, out);
    LocalFree(held);
    return known ? 0 : ERROR_INVALID_OWNER;
}

/* The pipe's first instance, which nobody else can have made then; or one more of a pipe that is this account's, or
   SYSTEM's or the Administrators', who could take it anyway: every instance of a name shares the first one's security, so
   a pipe another account made, and let this one into, is left at once rather than served.
   0 when it is held; the Windows error; or 0xffffffff for another account's pipe, with that account in `owner`, which has
   room for 200 characters. */
uint32_t ic_pipe_claim(uint64_t which, uint16_t *owner) {
    struct listener *l = (struct listener *)(uintptr_t)which;
    l->next = instance(l, FILE_FLAG_FIRST_PIPE_INSTANCE);
    if (l->next != INVALID_HANDLE_VALUE) return 0;
    DWORD why = GetLastError();
    if (why != ERROR_ACCESS_DENIED) return why;
    HANDLE joined = instance(l, 0);
    if (joined == INVALID_HANDLE_VALUE) return GetLastError();
    WCHAR *whose = (WCHAR *)owner;
    why = owner_of(joined, whose);
    if (why == 0) {
        if (wcscmp(whose, l->account) == 0 || wcscmp(whose, L"S-1-5-18") == 0 || wcscmp(whose, L"S-1-5-32-544") == 0) {
            l->next = joined;
            return 0;
        }
        why = 0xffffffffu;
    }
    CloseHandle(joined);
    return why;
}

static void tell(SOCKET loop, enum told what, uint16_t port, DWORD error) {
    uint8_t said[8] = {(uint8_t)what,          0, (uint8_t)(port >> 8), (uint8_t)port, (uint8_t)(error >> 24), (uint8_t)(error >> 16),
                       (uint8_t)(error >> 8), (uint8_t)error};
    /* A loop with thousands of these to read has stopped reading. A client it never hears of is closed after a while. */
    send(loop, (const char *)said, sizeof said, 0);
}

/* Waits until a client has come to `l->next`, and tells the loop of every change in the folder meanwhile. Sets `*closing` once
   the loop wants no more. Answers whether a client came, and why not in `why`: 0 for a loop that is closing. */
static int client_came(struct listener *l, SOCKET loop, HANDLE enough, int *closing, DWORD *why) {
    OVERLAPPED at = {.hEvent = l->came};
    DWORD nothing;
    *why = 0;
    if (ConnectNamedPipe(l->next, &at)) return 1;
    DWORD first = GetLastError();
    /* ERROR_NO_DATA: a client opened this instance and closed it again before it was waited on, to see whether the pipe is
       there. It is a client like any other, found gone at its first read. */
    if (first == ERROR_PIPE_CONNECTED || first == ERROR_NO_DATA) return 1;
    if (first != ERROR_IO_PENDING) {
        *why = first;
        return 0;
    }
    HANDLE all[3] = {enough, l->came, l->folder};
    DWORD count = l->folder == INVALID_HANDLE_VALUE ? 2 : 3;
    for (;;) {
        DWORD got = WaitForMultipleObjects(count, all, FALSE, count == 3 ? INFINITE : LOOK_EVERY_MS);
        if (got == WAIT_OBJECT_0 + 1) break;
        if (got == WAIT_OBJECT_0 + 2 || got == WAIT_TIMEOUT) {
            /* Heard of again before the loop reads the folder, so that a change after its look is not missed. */
            if (count == 3 && !FindNextChangeNotification(l->folder)) count = 2;
            tell(loop, TOLD_LOOK, 0, 0);
            continue;
        }
        if (got == WAIT_OBJECT_0) *closing = 1;
        else *why = GetLastError();
        CancelIoEx(l->next, &at);
        break;
    }
    BOOL came = GetOverlappedResult(l->next, &at, &nothing, TRUE);
    if (!came && !*closing && *why == 0) *why = GetLastError();
    return came;
}

/* Hands one client after another to the loop until it closes its side, or the pipe fails for good. */
static DWORD WINAPI take_in(void *given) {
    struct listener *l = given;
    SOCKET loop = let_in(l->door, l->word);
    HANDLE enough = new_event();
    int closing = loop == INVALID_SOCKET || enough == NULL || WSAEventSelect(loop, enough, FD_CLOSE) != 0;
    for (int failed = 0; !closing && l->next != INVALID_HANDLE_VALUE;) {
        DWORD why;
        int came = client_came(l, loop, enough, &closing, &why);
        HANDLE taken = l->next;
        l->next = INVALID_HANDLE_VALUE;
        failed = came ? 0 : failed + 1;
        if (!came && !closing) tell(loop, TOLD_FAILED, 0, why);
        if (!came) CloseHandle(taken);
        /* The next client's instance stands before this one is served: without one the next caller is told that there is no
           pipe. Without one, this client is still served and the relay ends after it. */
        if (!closing && failed < WAIT_TRIES) {
            l->next = instance(l, 0);
            if (l->next == INVALID_HANDLE_VALUE) tell(loop, TOLD_NO_INSTANCE, 0, GetLastError());
        }
        if (came) {
            uint16_t port = send_on(taken, l->word);
            if (port != 0) tell(loop, TOLD_CLIENT, port, 0);
        }
    }
    if (loop != INVALID_SOCKET) {
        WSAEventSelect(loop, NULL, 0);
        shutdown(loop, SD_SEND);
        closesocket(loop);
    }
    drop_handle(enough);
    ic_pipe_drop((uint64_t)(uintptr_t)l);
    return 0;
}

/* Takes clients in from now on, on a thread that owns the listener. Answers the port the loop hears of them at, after it has
   said `word`; or 0, and the listener is the caller's to drop. */
uint32_t ic_pipe_listen(uint64_t which, const uint8_t *word) {
    struct listener *l = (struct listener *)(uintptr_t)which;
    uint16_t port = 0;
    memcpy(l->word, word, WORD_BYTES);
    l->door = open_door(&port);
    if (l->door == INVALID_SOCKET) return 0;
    if (apart(take_in, l)) return port;
    closesocket(l->door);
    l->door = INVALID_SOCKET;
    return 0;
}
