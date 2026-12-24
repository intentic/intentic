#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#endif
#include "shim.h"

#include <winsock2.h>
#include <ws2tcpip.h>
#include <mstcpip.h>
#include <windows.h>
#include <sddl.h>
#include <errno.h>
#include <stdlib.h>
#include <string.h>

// Blood reads a failure as the C runtime's errno, on Windows too.
static int32_t failure(DWORD why) {
  switch (why) {
    case ERROR_FILE_NOT_FOUND:
    case ERROR_PATH_NOT_FOUND:
    case ERROR_INVALID_NAME:
    case ERROR_BAD_PATHNAME: return -ENOENT;
    case ERROR_ACCESS_DENIED:
    case ERROR_ELEVATION_REQUIRED:
    case WSAEACCES: return -EACCES;
    case ERROR_NOT_ENOUGH_MEMORY:
    case ERROR_OUTOFMEMORY:
    case WSAENOBUFS: return -ENOMEM;
    case ERROR_TOO_MANY_OPEN_FILES:
    case WSAEMFILE: return -EMFILE;
    case ERROR_PIPE_BUSY:
    case WSAECONNREFUSED: return -ECONNREFUSED;
    case ERROR_BAD_EXE_FORMAT: return -ENOEXEC;
    default: return -EINVAL;
  }
}

static int32_t socket_failure(void) { return failure((DWORD)WSAGetLastError()); }

static BOOL CALLBACK start(PINIT_ONCE once, PVOID given, PVOID *out) {
  (void)once;
  (void)given;
  (void)out;
  WSADATA data;
  return WSAStartup(MAKEWORD(2, 2), &data) == 0;
}

static void ready(void) {
  static INIT_ONCE once = INIT_ONCE_STATIC_INIT;
  InitOnceExecuteOnce(&once, start, NULL, NULL);
}

// Runs `body` on a thread of its own and lets go of it.
static int apart(LPTHREAD_START_ROUTINE body, void *job) {
  HANDLE thread = CreateThread(NULL, 256 * 1024, body, job, STACK_SIZE_PARAM_IS_A_RESERVATION, NULL);
  if (thread == NULL) return 0;
  CloseHandle(thread);
  return 1;
}

static void drop_handle(HANDLE h) {
  if (h != NULL && h != INVALID_HANDLE_VALUE) CloseHandle(h);
}

static void drop_socket(SOCKET s) {
  if (s != INVALID_SOCKET) closesocket(s);
}

int32_t itr_ignore_sigpipe(void) { return 1; }

int32_t itr_abort_on_close(int64_t handle) {
  struct linger now = {1, 0};
  return setsockopt((SOCKET)handle, SOL_SOCKET, SO_LINGER, (const char *)&now, sizeof now) != 0 ? socket_failure() : 1;
}

int32_t itr_keepalive(int64_t handle, int32_t idle_s, int32_t every_s, int32_t count) {
  SOCKET s = (SOCKET)handle;
  DWORD times = (DWORD)count;
  // Windows gives up after ten probes where it cannot be told a number (before 1703).
  setsockopt(s, IPPROTO_TCP, TCP_KEEPCNT, (const char *)&times, sizeof times);
  struct tcp_keepalive how = {1, (ULONG)idle_s * 1000, (ULONG)every_s * 1000};
  DWORD got;
  return WSAIoctl(s, SIO_KEEPALIVE_VALS, &how, sizeof how, NULL, 0, &got, NULL, NULL) != 0 ? socket_failure() : 1;
}

int32_t itr_unsent_limit(int64_t handle, int32_t bytes) {
  (void)handle;
  (void)bytes;
  return 0;
}

int32_t itr_peer(int64_t handle, uint8_t *out, size_t out_len) {
  struct sockaddr_storage at;
  int len = sizeof at;
  if (out_len < 20 || getpeername((SOCKET)handle, (struct sockaddr *)&at, &len) != 0) return 0;
  memset(out, 0, 20);
  if (at.ss_family == AF_INET) {
    const struct sockaddr_in *v4 = (const struct sockaddr_in *)&at;
    out[0] = 4;
    memcpy(out + 1, &v4->sin_port, 2);
    memcpy(out + 4, &v4->sin_addr, 4);
    return 1;
  }
  if (at.ss_family == AF_INET6) {
    const struct sockaddr_in6 *v6 = (const struct sockaddr_in6 *)&at;
    out[0] = 6;
    memcpy(out + 1, &v6->sin6_port, 2);
    memcpy(out + 4, &v6->sin6_addr, 16);
    return 1;
  }
  return 0;
}

// The access list of every pipe made here names this process's user alone, and both ends are held to it.
int32_t itr_own_user(int64_t handle) {
  (void)handle;
  return 1;
}

int32_t itr_write(int64_t handle, const uint8_t *in, size_t in_len) {
  (void)handle;
  (void)in;
  (void)in_len;
  return -ENOSYS;
}

// The way into the loop.

// A listener on this machine for one connection, and its port.
static SOCKET open_door(uint16_t *port) {
  ready();
  SOCKET door = WSASocketW(AF_INET, SOCK_STREAM, IPPROTO_TCP, NULL, 0, WSA_FLAG_OVERLAPPED | WSA_FLAG_NO_HANDLE_INHERIT);
  if (door == INVALID_SOCKET) return door;
  struct sockaddr_in at = {0};
  at.sin_family = AF_INET;
  at.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  int len = sizeof at;
  BOOL alone = TRUE;
  if (setsockopt(door, SOL_SOCKET, SO_EXCLUSIVEADDRUSE, (const char *)&alone, sizeof alone) != 0 ||
      bind(door, (const struct sockaddr *)&at, sizeof at) != 0 || listen(door, 8) != 0 ||
      getsockname(door, (struct sockaddr *)&at, &len) != 0) {
    int why = WSAGetLastError();
    closesocket(door);
    WSASetLastError(why);
    return INVALID_SOCKET;
  }
  *port = ntohs(at.sin_port);
  return door;
}

static int receive_all(SOCKET s, uint8_t *out, int count) {
  while (count > 0) {
    int got = recv(s, (char *)out, count, 0);
    if (got <= 0) return 0;
    out += got;
    count -= got;
  }
  return 1;
}

static int send_all(SOCKET s, const uint8_t *in, int count) {
  while (count > 0) {
    int put = send(s, (const char *)in, count, 0);
    if (put <= 0) return 0;
    in += put;
    count -= put;
  }
  return 1;
}

// The loop, once it has come by `door` and said the word. Anybody else is sent away. The loop connects right after it was
// told the port, so ten seconds without it mean that it gave up.
static SOCKET let_in(SOCKET door, const uint8_t word[WORD_BYTES]) {
  ULONGLONG until = GetTickCount64() + 10000;
  SOCKET in = INVALID_SOCKET;
  while (in == INVALID_SOCKET) {
    ULONGLONG now = GetTickCount64();
    if (now >= until) break;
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
    uint8_t said[WORD_BYTES];
    uint8_t differs = 0;
    if (receive_all(in, said, WORD_BYTES)) {
      for (int i = 0; i < WORD_BYTES; i++) differs |= said[i] ^ word[i];
    } else {
      differs = 1;
    }
    if (differs) {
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

// Pipes.

enum { CHUNK = 65536 };

// Reads what is there, or waits for some. `event` for a handle opened for overlapped use, NULL for any other. 0 at the end.
static DWORD read_pipe(HANDLE pipe, uint8_t *out, HANDLE event) {
  DWORD got = 0;
  if (event == NULL) return ReadFile(pipe, out, CHUNK, &got, NULL) ? got : 0;
  OVERLAPPED at = {.hEvent = event};
  if (!ReadFile(pipe, out, CHUNK, NULL, &at) && GetLastError() != ERROR_IO_PENDING) return 0;
  return GetOverlappedResult(pipe, &at, &got, TRUE) ? got : 0;
}

static int write_pipe(HANDLE pipe, const uint8_t *in, DWORD count, HANDLE event) {
  while (count > 0) {
    DWORD put = 0;
    if (event == NULL) {
      if (!WriteFile(pipe, in, count, &put, NULL)) return 0;
    } else {
      OVERLAPPED at = {.hEvent = event};
      if (!WriteFile(pipe, in, count, NULL, &at) && GetLastError() != ERROR_IO_PENDING) return 0;
      if (!GetOverlappedResult(pipe, &at, &put, TRUE)) return 0;
    }
    in += put;
    count -= put;
  }
  return 1;
}

// A pipe on its way to the loop.
struct carried {
  SOCKET door;
  uint8_t word[WORD_BYTES];
  HANDLE pipe;
  // Named pipes only: whether this process is the server, and what a client that found every instance taken waits for.
  int server;
  // While it is carried:
  SOCKET loop;
  uint8_t *in, *out;
  HANDLE read_done, write_done;
};

static void drop_carried(struct carried *job) {
  drop_handle(job->read_done);
  drop_handle(job->write_done);
  free(job->in);
  free(job->out);
  free(job);
}

static struct carried *new_carried(HANDLE pipe, const uint8_t *word, uint16_t *port) {
  struct carried *job = calloc(1, sizeof *job);
  if (job == NULL) return NULL;
  job->pipe = pipe;
  job->loop = INVALID_SOCKET;
  memcpy(job->word, word, WORD_BYTES);
  job->in = malloc(CHUNK);
  job->out = malloc(CHUNK);
  job->read_done = CreateEventW(NULL, TRUE, FALSE, NULL);
  job->write_done = CreateEventW(NULL, TRUE, FALSE, NULL);
  job->door = open_door(port);
  if (job->in == NULL || job->out == NULL || job->read_done == NULL || job->write_done == NULL || job->door == INVALID_SOCKET) {
    drop_socket(job->door);
    drop_carried(job);
    return NULL;
  }
  return job;
}

// What a child writes. It is held up while the loop has no room, and its next write fails once the loop has let go.
static DWORD WINAPI carry_output(void *given) {
  struct carried *job = given;
  SOCKET loop = let_in(job->door, job->word);
  DWORD got;
  while (loop != INVALID_SOCKET && (got = read_pipe(job->pipe, job->in, NULL)) > 0)
    if (!send_all(loop, job->in, (int)got)) break;
  CloseHandle(job->pipe);
  if (loop != INVALID_SOCKET) shutdown(loop, SD_SEND);
  drop_socket(loop);
  drop_carried(job);
  return 0;
}

// What a child reads, up to the end the loop puts to it.
static DWORD WINAPI carry_input(void *given) {
  struct carried *job = given;
  SOCKET loop = let_in(job->door, job->word);
  int got;
  while (loop != INVALID_SOCKET && (got = recv(loop, (char *)job->out, CHUNK, 0)) > 0)
    if (!write_pipe(job->pipe, job->out, (DWORD)got, NULL)) break;
  CloseHandle(job->pipe);
  drop_socket(loop);
  drop_carried(job);
  return 0;
}

static DWORD WINAPI carry_back(void *given) {
  struct carried *job = given;
  DWORD got;
  while ((got = read_pipe(job->pipe, job->in, job->read_done)) > 0)
    if (!send_all(job->loop, job->in, (int)got)) break;
  // The other end has left, or this one is leaving.
  shutdown(job->loop, SD_SEND);
  return 0;
}

// Both ways of a named pipe. Neither end of one can say that it only stops writing, so when the loop has said its last the
// pipe closes, after the other end has read it.
static DWORD WINAPI carry_pipe(void *given) {
  struct carried *job = given;
  job->loop = let_in(job->door, job->word);
  HANDLE back = job->loop == INVALID_SOCKET ? NULL : CreateThread(NULL, 256 * 1024, carry_back, job, STACK_SIZE_PARAM_IS_A_RESERVATION, NULL);
  if (back != NULL) {
    int got;
    while ((got = recv(job->loop, (char *)job->out, CHUNK, 0)) > 0)
      if (!write_pipe(job->pipe, job->out, (DWORD)got, job->write_done)) break;
    if (got == 0) FlushFileBuffers(job->pipe);
    // It may be between two reads just when they are called off.
    do CancelIoEx(job->pipe, NULL);
    while (WaitForSingleObject(back, 20) == WAIT_TIMEOUT);
    CloseHandle(back);
  }
  if (job->server) DisconnectNamedPipe(job->pipe);
  CloseHandle(job->pipe);
  drop_socket(job->loop);
  drop_carried(job);
  return 0;
}

// Sends the pipe on its way and answers the port. It is closed when that fails.
static int32_t carry(HANDLE pipe, const uint8_t *word, LPTHREAD_START_ROUTINE how, int server) {
  uint16_t port = 0;
  struct carried *job = new_carried(pipe, word, &port);
  if (job != NULL) {
    job->server = server;
    if (apart(how, job)) return port;
    closesocket(job->door);
    drop_carried(job);
  }
  CloseHandle(pipe);
  return -ENOMEM;
}

// `text` in UTF-16, NUL-ended. NULL when it is not UTF-8 or there is no memory.
static wchar_t *wide(const uint8_t *text, size_t len) {
  if (len > 1 << 20) return NULL;
  wchar_t *out = calloc(len + 1, sizeof *out);
  if (out == NULL || len == 0) return out;
  if (MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)text, (int)len, out, (int)len) == 0) {
    free(out);
    return NULL;
  }
  return out;
}

int32_t itr_local_connect(const uint8_t *path, size_t path_len, const uint8_t *word, size_t word_len) {
  if (word_len != WORD_BYTES || path_len == 0 || memchr(path, 0, path_len) != NULL) return -EINVAL;
  wchar_t *name = wide(path, path_len);
  if (name == NULL) return -EINVAL;
  // The server learns who called and cannot act as this process.
  HANDLE pipe = CreateFileW(name, GENERIC_READ | GENERIC_WRITE, 0, NULL, OPEN_EXISTING,
                            FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, NULL);
  DWORD why = GetLastError();
  free(name);
  if (pipe == INVALID_HANDLE_VALUE) return failure(why);
  if (GetFileType(pipe) != FILE_TYPE_PIPE) {
    CloseHandle(pipe);
    return -EINVAL;
  }
  return carry(pipe, word, carry_pipe, 0);
}

struct counter {
  SOCKET door;
  uint8_t word[WORD_BYTES];
  wchar_t *name;
  SECURITY_ATTRIBUTES who;
  HANDLE next, came;
};

static void drop_counter(struct counter *c) {
  drop_handle(c->next);
  drop_handle(c->came);
  LocalFree(c->who.lpSecurityDescriptor);
  free(c->name);
  free(c);
}

// An access list with one name on it: the user this process runs as.
static PSECURITY_DESCRIPTOR own_user_alone(void) {
  HANDLE token;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return NULL;
  union {
    TOKEN_USER user;
    uint8_t room[sizeof(TOKEN_USER) + SECURITY_MAX_SID_SIZE];
  } found;
  DWORD len = 0;
  BOOL known = GetTokenInformation(token, TokenUser, &found, sizeof found, &len);
  CloseHandle(token);
  wchar_t *sid = NULL;
  if (!known || !ConvertSidToStringSidW(found.user.User.Sid, &sid)) return NULL;
  wchar_t text[256] = L"D:P(A;;GA;;;";
  PSECURITY_DESCRIPTOR made = NULL;
  if (wcslen(sid) < 200) {
    wcscat_s(text, 256, sid);
    wcscat_s(text, 256, L")");
    ConvertStringSecurityDescriptorToSecurityDescriptorW(text, SDDL_REVISION_1, &made, NULL);
  }
  LocalFree(sid);
  return made;
}

static HANDLE instance(struct counter *c, DWORD first) {
  return CreateNamedPipeW(c->name, PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | first,
                          PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS, PIPE_UNLIMITED_INSTANCES,
                          CHUNK, CHUNK, 0, &c->who);
}

// Hands one client after another to the loop until it closes its side.
static DWORD WINAPI count_in(void *given) {
  struct counter *c = given;
  SOCKET loop = let_in(c->door, c->word);
  WSAEVENT gone = WSACreateEvent();
  int here = loop != INVALID_SOCKET && gone != WSA_INVALID_EVENT && WSAEventSelect(loop, gone, FD_CLOSE) == 0;
  DWORD pause = 100;
  while (here) {
    if (c->next == INVALID_HANDLE_VALUE) {
      // Out of memory or handles, most likely. Not before a while.
      if (WaitForSingleObject(gone, pause) == WAIT_OBJECT_0) break;
      pause = pause < 2500 ? pause * 2 : 5000;
      c->next = instance(c, 0);
      continue;
    }
    pause = 100;
    OVERLAPPED at = {.hEvent = c->came};
    BOOL came = ConnectNamedPipe(c->next, &at);
    DWORD why = GetLastError();
    if (!came && why == ERROR_IO_PENDING) {
      HANDLE both[2] = {gone, c->came};
      DWORD nothing;
      here = WaitForMultipleObjects(2, both, FALSE, INFINITE) == WAIT_OBJECT_0 + 1;
      if (!here) CancelIoEx(c->next, &at);
      came = GetOverlappedResult(c->next, &at, &nothing, TRUE);
    } else if (!came) {
      came = why == ERROR_PIPE_CONNECTED;
    }
    if (!here) break;
    HANDLE taken = c->next;
    // The next instance stands before this client is served: without one the next caller is told that there is no pipe.
    c->next = instance(c, 0);
    if (!came) {
      CloseHandle(taken);
      continue;
    }
    int32_t port = carry(taken, c->word, carry_pipe, 1);
    if (port < 0) continue;
    uint8_t told[2] = {(uint8_t)(port >> 8), (uint8_t)port};
    // A loop with thirty thousand clients to take has stopped taking them. This one waits in vain and is closed.
    send(loop, (const char *)told, 2, 0);
  }
  if (gone != WSA_INVALID_EVENT) WSACloseEvent(gone);
  drop_socket(loop);
  drop_counter(c);
  return 0;
}

int32_t itr_local_listen(const uint8_t *path, size_t path_len, const uint8_t *word, size_t word_len) {
  if (word_len != WORD_BYTES || path_len == 0 || memchr(path, 0, path_len) != NULL) return -EINVAL;
  struct counter *c = calloc(1, sizeof *c);
  if (c == NULL) return -ENOMEM;
  memcpy(c->word, word, WORD_BYTES);
  c->next = INVALID_HANDLE_VALUE;
  c->name = wide(path, path_len);
  c->came = CreateEventW(NULL, TRUE, FALSE, NULL);
  c->who.nLength = sizeof c->who;
  c->who.lpSecurityDescriptor = own_user_alone();
  int32_t why = -EINVAL;
  if (c->name != NULL && c->came != NULL && c->who.lpSecurityDescriptor != NULL) {
    // The first instance or none: a name somebody else holds is refused, whatever access list theirs has.
    c->next = instance(c, FILE_FLAG_FIRST_PIPE_INSTANCE);
    if (c->next == INVALID_HANDLE_VALUE) {
      DWORD code = GetLastError();
      why = code == ERROR_ACCESS_DENIED || code == ERROR_PIPE_BUSY ? -EEXIST : failure(code);
    } else {
      uint16_t port = 0;
      c->door = open_door(&port);
      if (c->door != INVALID_SOCKET && apart(count_in, c)) return port;
      why = -ENOMEM;
      drop_socket(c->door);
    }
  }
  drop_counter(c);
  return why;
}

// Names.

struct lookup {
  SOCKET door;
  uint8_t word[WORD_BYTES];
  char host[256];
};

static DWORD WINAPI look_up(void *given) {
  struct lookup *job = given;
  struct addrinfo wanted = {.ai_family = AF_UNSPEC, .ai_socktype = SOCK_STREAM}, *found = NULL;
  uint8_t lines[32][18] = {{0}};
  int count = 0;
  if (getaddrinfo(job->host, NULL, &wanted, &found) == 0) {
    for (struct addrinfo *at = found; at != NULL && count < 32; at = at->ai_next) {
      if (at->ai_family == AF_INET) {
        lines[count][0] = 4;
        memcpy(lines[count] + 2, &((struct sockaddr_in *)at->ai_addr)->sin_addr, 4);
      } else if (at->ai_family == AF_INET6) {
        lines[count][0] = 6;
        memcpy(lines[count] + 2, &((struct sockaddr_in6 *)at->ai_addr)->sin6_addr, 16);
      } else {
        continue;
      }
      count++;
    }
    freeaddrinfo(found);
  }
  SOCKET loop = let_in(job->door, job->word);
  if (loop != INVALID_SOCKET) {
    send_all(loop, lines[0], count * 18);
    shutdown(loop, SD_SEND);
    closesocket(loop);
  }
  free(job);
  return 0;
}

int32_t itr_lookup(const uint8_t *host, size_t host_len, const uint8_t *word, size_t word_len) {
  if (word_len != WORD_BYTES || host_len == 0 || host_len > 255 || memchr(host, 0, host_len) != NULL) return -EINVAL;
  struct lookup *job = calloc(1, sizeof *job);
  if (job == NULL) return -ENOMEM;
  memcpy(job->host, host, host_len);
  memcpy(job->word, word, WORD_BYTES);
  uint16_t port = 0;
  job->door = open_door(&port);
  if (job->door != INVALID_SOCKET && apart(look_up, job)) return port;
  drop_socket(job->door);
  free(job);
  return -ENOMEM;
}

// Being asked to end.

static struct {
  SOCKET door;
  uint8_t word[WORD_BYTES];
  int32_t which;
  SOCKET loop;
  HANDLE known;
} console = {.door = INVALID_SOCKET, .loop = INVALID_SOCKET};

static BOOL WINAPI asked_to_end(DWORD how) {
  uint8_t kind = how == CTRL_C_EVENT ? 0 : 1;
  if (!(console.which & (1 << kind))) return FALSE;
  if (WaitForSingleObject(console.known, 5000) != WAIT_OBJECT_0 || console.loop == INVALID_SOCKET) return FALSE;
  if (!send_all(console.loop, &kind, 1)) return FALSE;
  // When this returns after a closed window, a logoff or a shutdown, Windows ends the process. The program gets the time
  // Windows gives it, and leaves by itself.
  if (how != CTRL_C_EVENT && how != CTRL_BREAK_EVENT) Sleep(INFINITE);
  return TRUE;
}

static DWORD WINAPI meet_console(void *given) {
  (void)given;
  console.loop = let_in(console.door, console.word);
  SetEvent(console.known);
  return 0;
}

int32_t itr_console(int32_t which, const uint8_t *word, size_t word_len) {
  static LONG taken = 0;
  if (word_len != WORD_BYTES) return -EINVAL;
  if (InterlockedCompareExchange(&taken, 1, 0) != 0) return -EEXIST;
  uint16_t port = 0;
  memcpy(console.word, word, WORD_BYTES);
  console.which = which;
  console.known = CreateEventW(NULL, TRUE, FALSE, NULL);
  console.door = open_door(&port);
  if (console.known != NULL && console.door != INVALID_SOCKET && SetConsoleCtrlHandler(asked_to_end, TRUE) && apart(meet_console, NULL))
    return port;
  return -ENOMEM;
}

// Children.

struct child {
  struct child *next;
  DWORD pid;
  HANDLE process, job;
};

static SRWLOCK lock = SRWLOCK_INIT;
static struct child *children = NULL;

struct ending {
  SOCKET door;
  uint8_t word[WORD_BYTES];
  HANDLE process;
};

static DWORD WINAPI wait_for(void *given) {
  struct ending *job = given;
  SOCKET loop = let_in(job->door, job->word);
  if (loop != INVALID_SOCKET) {
    WaitForSingleObject(job->process, INFINITE);
    shutdown(loop, SD_SEND);
    closesocket(loop);
  }
  CloseHandle(job->process);
  free(job);
  return 0;
}

struct text {
  wchar_t *at;
  size_t len, room;
  int full;
};

static void put(struct text *t, wchar_t c, size_t times) {
  if (t->len + times + 1 > t->room) {
    size_t room = (t->len + times + 1) * 2;
    wchar_t *at = realloc(t->at, room * sizeof *at);
    if (at == NULL) {
      t->full = 1;
      return;
    }
    t->at = at;
    t->room = room;
  }
  while (times-- > 0) t->at[t->len++] = c;
  t->at[t->len] = 0;
}

// One argument, written so that the program's C runtime reads it back as it is.
static void put_argument(struct text *line, const wchar_t *arg, int always) {
  int quotes = always || *arg == 0 || wcspbrk(arg, L" \t\n\v") != NULL;
  if (line->len > 0) put(line, L' ', 1);
  if (quotes) put(line, L'"', 1);
  size_t slashes = 0;
  for (; *arg != 0; arg++) {
    if (*arg == L'\\') {
      slashes++;
    } else {
      if (*arg == L'"') put(line, L'\\', slashes + 1);
      slashes = 0;
    }
    put(line, *arg, 1);
  }
  if (quotes) {
    put(line, L'\\', slashes);
    put(line, L'"', 1);
  }
}

// Where `name` is: as given when it is a path, and otherwise in PATH. Not in this process's directory, where CreateProcess
// would look first: whoever may write there would choose the program.
static int find_program(const wchar_t *name, wchar_t *out, DWORD room) {
  if (wcspbrk(name, L"\\/:") != NULL) {
    if (GetFullPathNameW(name, room, out, NULL) - 1 >= room - 1) return 0;
    DWORD kind = GetFileAttributesW(out);
    if (kind != INVALID_FILE_ATTRIBUTES && !(kind & FILE_ATTRIBUTE_DIRECTORY)) return 1;
    return SearchPathW(NULL, out, L".exe", room, out, NULL) - 1 < room - 1;
  }
  DWORD len = GetEnvironmentVariableW(L"PATH", NULL, 0);
  wchar_t *path = len == 0 ? NULL : calloc(len, sizeof *path);
  if (path == NULL) return 0;
  GetEnvironmentVariableW(L"PATH", path, len);
  DWORD found = SearchPathW(path, name, L".exe", room, out, NULL);
  free(path);
  return found - 1 < room - 1;
}

// A batch file is run by cmd.exe, which reads its arguments by rules nobody can quote for.
static int is_batch(const wchar_t *path) {
  size_t len = wcslen(path);
  while (len > 0 && (path[len - 1] == L'.' || path[len - 1] == L' ')) len--;
  return len >= 4 && (_wcsnicmp(path + len - 4, L".bat", 4) == 0 || _wcsnicmp(path + len - 4, L".cmd", 4) == 0);
}

static HANDLE nowhere(DWORD access) {
  SECURITY_ATTRIBUTES passed_on = {sizeof passed_on, NULL, TRUE};
  return CreateFileW(L"NUL", access, FILE_SHARE_READ | FILE_SHARE_WRITE, &passed_on, OPEN_EXISTING, 0, NULL);
}

static BOOL launch(wchar_t *program, wchar_t *line, wchar_t *env, const wchar_t *dir, HANDLE std[3], PROCESS_INFORMATION *made) {
  STARTUPINFOEXW how = {0};
  how.StartupInfo.cb = sizeof how;
  how.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
  how.StartupInfo.hStdInput = std[0];
  how.StartupInfo.hStdOutput = std[1];
  how.StartupInfo.hStdError = std[2];
  SIZE_T room = 0;
  InitializeProcThreadAttributeList(NULL, 1, 0, &room);
  how.lpAttributeList = malloc(room);
  if (how.lpAttributeList == NULL || !InitializeProcThreadAttributeList(how.lpAttributeList, 1, 0, &room)) {
    free(how.lpAttributeList);
    SetLastError(ERROR_OUTOFMEMORY);
    return FALSE;
  }
  // The three, and nothing else this process happens to hold open.
  BOOL ran = UpdateProcThreadAttribute(how.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, std, 3 * sizeof(HANDLE), NULL, NULL) &&
             CreateProcessW(program, line, NULL, NULL, TRUE,
                            CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP |
                                CREATE_SUSPENDED,
                            env, dir, &how.StartupInfo, made);
  DWORD why = GetLastError();
  DeleteProcThreadAttributeList(how.lpAttributeList);
  free(how.lpAttributeList);
  SetLastError(why);
  return ran;
}

int32_t itr_spawn(const uint8_t *spec, size_t spec_len, int32_t pipes, const uint8_t *word, size_t word_len, uint8_t *ways,
                  size_t ways_len) {
  if (ways_len != 16 || word_len != WORD_BYTES || spec_len < 4 || spec_len > 1 << 20 || spec[spec_len - 1] != 0) return -EINVAL;
  int32_t answer = -EINVAL, kept[4] = {-1, -1, -1, -1};
  HANDLE theirs[3] = {NULL, NULL, NULL}, ours[3] = {NULL, NULL, NULL};
  struct text line = {0}, env = {0};
  wchar_t *dir = NULL, *program = calloc(32768, sizeof *program);
  struct child *child = calloc(1, sizeof *child);
  struct ending *ending = calloc(1, sizeof *ending);
  PROCESS_INFORMATION made = {0};
  if (program == NULL || child == NULL || ending == NULL) {
    answer = -ENOMEM;
    goto done;
  }

  const char *next = (const char *)spec, *end = next + spec_len;
  dir = wide((const uint8_t *)next, strlen(next));
  next += strlen(next) + 1;
  if (dir == NULL || next == end) goto done;
  long argc = strtol(next, NULL, 10);
  next += strlen(next) + 1;
  if (argc < 1) goto done;
  long i = 0;
  for (; next < end; i++) {
    wchar_t *text = wide((const uint8_t *)next, strlen(next));
    if (text == NULL) goto done;
    int found = 1;
    if (i == 0) found = find_program(text, program, 32768);
    if (i < argc) {
      put_argument(&line, text, i == 0);
    } else {
      for (const wchar_t *c = text; *c != 0; c++) put(&env, *c, 1);
      put(&env, 0, 1);
    }
    free(text);
    if (!found) {
      answer = -ENOENT;
      goto done;
    }
    next += strlen(next) + 1;
  }
  if (i < argc) goto done;
  if (env.at != NULL) put(&env, 0, 1);
  if (line.full || env.full || line.at == NULL || line.len > 32766 || is_batch(program)) goto done;

  for (int i = 0; i < 3; i++) {
    if (pipes & (1 << i)) {
      HANDLE from, to;
      if (!CreatePipe(&from, &to, NULL, CHUNK)) goto refused;
      theirs[i] = i == 0 ? from : to;
      ours[i] = i == 0 ? to : from;
      SetHandleInformation(theirs[i], HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
    } else {
      theirs[i] = nowhere(i == 0 ? GENERIC_READ : GENERIC_WRITE);
      if (theirs[i] == INVALID_HANDLE_VALUE) goto refused;
    }
  }
  if (!launch(program, line.at, env.at, dir[0] == 0 ? NULL : dir, theirs, &made)) goto refused;

  // In a job of its own, so that what it starts can be ended with it.
  child->job = CreateJobObjectW(NULL, NULL);
  if (child->job != NULL && !AssignProcessToJobObject(child->job, made.hProcess)) {
    CloseHandle(child->job);
    child->job = NULL;
  }
  child->pid = made.dwProcessId;
  child->process = made.hProcess;
  int ok = 1;
  for (int i = 0; i < 3 && ok; i++) {
    if (ours[i] == NULL) continue;
    kept[i] = carry(ours[i], word, i == 0 ? carry_input : carry_output, 0);
    ours[i] = NULL;
    ok = kept[i] >= 0;
  }
  uint16_t port = 0;
  memcpy(ending->word, word, WORD_BYTES);
  ending->door = ok ? open_door(&port) : INVALID_SOCKET;
  ok = ending->door != INVALID_SOCKET &&
       DuplicateHandle(GetCurrentProcess(), made.hProcess, GetCurrentProcess(), &ending->process, 0, FALSE, DUPLICATE_SAME_ACCESS) &&
       apart(wait_for, ending);
  if (!ok) {
    TerminateProcess(made.hProcess, 1);
    drop_socket(ending->door);
    drop_handle(ending->process);
    CloseHandle(made.hThread);
    CloseHandle(made.hProcess);
    drop_handle(child->job);
    answer = -ENOMEM;
    goto done;
  }
  kept[3] = port;
  ending = NULL;
  ResumeThread(made.hThread);
  CloseHandle(made.hThread);
  AcquireSRWLockExclusive(&lock);
  child->next = children;
  children = child;
  child = NULL;
  ReleaseSRWLockExclusive(&lock);
  memcpy(ways, kept, sizeof kept);
  answer = (int32_t)made.dwProcessId;
  goto done;

refused:
  answer = failure(GetLastError());
done:
  for (int i = 0; i < 3; i++) {
    drop_handle(theirs[i]);
    drop_handle(ours[i]);
  }
  free(line.at);
  free(env.at);
  free(dir);
  free(program);
  free(child);
  free(ending);
  return answer;
}

int32_t itr_reap(int32_t pid, uint8_t *status, size_t status_len) {
  if (status_len != 4) return -EINVAL;
  int32_t answer = -ECHILD;
  AcquireSRWLockExclusive(&lock);
  for (struct child **at = &children; *at != NULL; at = &(*at)->next) {
    struct child *c = *at;
    if (c->pid != (DWORD)pid) continue;
    DWORD code = 0;
    answer = 0;
    if (WaitForSingleObject(c->process, 0) == WAIT_OBJECT_0 && GetExitCodeProcess(c->process, &code)) {
      int32_t number = (int32_t)code;
      memcpy(status, &number, sizeof number);
      answer = 1;
      *at = c->next;
      CloseHandle(c->process);
      drop_handle(c->job);
      free(c);
    }
    break;
  }
  ReleaseSRWLockExclusive(&lock);
  return answer;
}

int32_t itr_kill(int32_t pid, int32_t signal, int32_t group) {
  int32_t answer = -ESRCH;
  AcquireSRWLockExclusive(&lock);
  for (struct child *c = children; c != NULL; c = c->next) {
    if (c->pid != (DWORD)pid) continue;
    answer = 1;
    if (signal == 0) break;
    BOOL ended = group && c->job != NULL ? TerminateJobObject(c->job, 1) : TerminateProcess(c->process, 1);
    if (!ended) answer = failure(GetLastError());
    break;
  }
  ReleaseSRWLockExclusive(&lock);
  return answer;
}
#endif
