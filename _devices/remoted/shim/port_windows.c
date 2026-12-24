#include "service_windows.h"
#ifdef _WIN32
#include <sddl.h>

#include <aclapi.h>
#include <stdlib.h>
#include <string.h>

struct pipe;
struct begun {
  OVERLAPPED wait;
  struct pipe *pipe;
  uint32_t what;
  int is_busy;
};

// The system writes into a pipe while a read or a write is under way, so it is let go of once each of those was told, which
// may be after it was closed.
struct pipe {
  HANDLE handle, port;
  uint64_t key;
  struct begun reading, writing;
  int is_closed, has_clients;
  uint8_t in[ITR_PIPE_BYTES], out[ITR_PIPE_BYTES];
};

static struct pipe *pipe_of(uint64_t number) { return (struct pipe *)(uintptr_t)number; }

uint32_t itr_port_open(uint64_t *port) {
  HANDLE made = CreateIoCompletionPort(INVALID_HANDLE_VALUE, NULL, 0, 1);
  *port = number_of(made);
  return made == NULL ? failure() : 0;
}

void itr_port_close(uint64_t port) { CloseHandle(handle_of(port)); }

uint32_t itr_port_post(uint64_t port, uint64_t key, uint32_t what) {
  return PostQueuedCompletionStatus(handle_of(port), what, (ULONG_PTR)key, NULL) ? 0 : failure();
}

static void let_go(struct pipe *p) {
  if (p->is_closed && !p->reading.is_busy && !p->writing.is_busy) free(p);
}

int32_t itr_port_wait(uint64_t port, uint32_t ms, struct itr_told *told) {
  ULONGLONG until = GetTickCount64() + ms;
  for (;;) {
    ULONGLONG now = GetTickCount64();
    DWORD left = ms == INFINITE ? INFINITE : now >= until ? 0 : (DWORD)(until - now), bytes = 0;
    ULONG_PTR key = 0;
    OVERLAPPED *done = NULL;
    BOOL went_well = GetQueuedCompletionStatus(handle_of(port), &bytes, &key, &done, left);
    DWORD code = went_well ? 0 : failure();
    if (done == NULL) {
      if (!went_well) return 0;
      *told = (struct itr_told){.key = key, .what = bytes};
      return 1;
    }
    struct begun *b = CONTAINING_RECORD(done, struct begun, wait);
    struct pipe *p = b->pipe;
    b->is_busy = 0;
    if (p->is_closed) {
      let_go(p);
      continue;
    }
    *told = (struct itr_told){.key = p->key, .what = b->what, .bytes = bytes, .code = code};
    return 1;
  }
}

uint32_t itr_cpus(void) { return GetActiveProcessorCount(ALL_PROCESSOR_GROUPS); }

struct follower {
  HANDLE wait, port;
  uint64_t key;
};

static VOID CALLBACK ended(void *given, BOOLEAN timed_out) {
  struct follower *f = given;
  (void)timed_out;
  PostQueuedCompletionStatus(f->port, ITR_ENDED, (ULONG_PTR)f->key, NULL);
}

uint32_t itr_follow(uint64_t port, uint64_t process, uint64_t key, uint64_t *follower) {
  struct follower *f = calloc(1, sizeof *f);
  if (f == NULL) return ERROR_OUTOFMEMORY;
  f->port = handle_of(port);
  f->key = key;
  if (!RegisterWaitForSingleObject(&f->wait, handle_of(process), ended, f, INFINITE,
                                   WT_EXECUTEONLYONCE | WT_EXECUTEINWAITTHREAD)) {
    uint32_t why = failure();
    free(f);
    return why;
  }
  *follower = (uint64_t)(uintptr_t)f;
  return 0;
}

void itr_unfollow(uint64_t follower) {
  struct follower *f = (struct follower *)(uintptr_t)follower;
  if (f == NULL) return;
  // Not before `ended` has returned.
  UnregisterWaitEx(f->wait, INVALID_HANDLE_VALUE);
  free(f);
}

static uint32_t hold(HANDLE handle, uint64_t port, uint64_t key, int has_clients, uint64_t *pipe) {
  struct pipe *p = calloc(1, sizeof *p);
  uint32_t why = p == NULL ? ERROR_OUTOFMEMORY : 0;
  if (why == 0 && CreateIoCompletionPort(handle, handle_of(port), 0, 0) == NULL) why = failure();
  if (why != 0) {
    CloseHandle(handle);
    free(p);
    return why;
  }
  p->handle = handle;
  p->port = handle_of(port);
  p->key = key;
  p->has_clients = has_clients;
  p->reading.pipe = p->writing.pipe = p;
  *pipe = (uint64_t)(uintptr_t)p;
  return 0;
}

static struct begun *begin(struct begun *b, uint32_t what) {
  memset(&b->wait, 0, sizeof b->wait);
  b->what = what;
  b->is_busy = 1;
  return b;
}

// What a call that was begun answers: one under way, or done already, is told by the port all the same.
static uint32_t began(struct begun *b, BOOL done) {
  DWORD why = done ? 0 : failure();
  if (why == 0 || why == ERROR_IO_PENDING) return 0;
  b->is_busy = 0;
  return why;
}

uint32_t itr_pipe_serve(uint64_t port, uint64_t key, ITR_TEXT(name), ITR_TEXT(sddl), int32_t first, uint64_t *pipe) {
  SECURITY_ATTRIBUTES who = {.nLength = sizeof who};
  uint32_t why = itr_descriptor(sddl, sddl_units, &who.lpSecurityDescriptor);
  if (why != 0) return why;
  HANDLE made = CreateNamedPipeW(
      text_of(name, name_units), PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | (first ? FILE_FLAG_FIRST_PIPE_INSTANCE : 0),
      PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS, PIPE_UNLIMITED_INSTANCES, ITR_PIPE_BYTES,
      ITR_PIPE_BYTES, 0, &who);
  why = made == INVALID_HANDLE_VALUE ? failure() : 0;
  LocalFree(who.lpSecurityDescriptor);
  return why != 0 ? why : hold(made, port, key, 1, pipe);
}

uint32_t itr_pipe_accept(uint64_t pipe) {
  struct pipe *p = pipe_of(pipe);
  if (p->reading.is_busy) return ERROR_BUSY;
  struct begun *b = begin(&p->reading, ITR_JOINED);
  uint32_t why = began(b, ConnectNamedPipe(p->handle, &b->wait));
  if (why != ERROR_PIPE_CONNECTED) return why;
  // The client came before this was asked. The port is not told that by itself.
  b->is_busy = 1;
  return began(b, PostQueuedCompletionStatus(p->port, 0, 0, &b->wait));
}

uint32_t itr_pipe_free_within(ITR_TEXT(name), uint32_t ms) {
  return WaitNamedPipeW(text_of(name, name_units), ms) ? 0 : failure();
}

uint32_t itr_pipe_join(uint64_t port, uint64_t key, ITR_TEXT(name), uint64_t *pipe) {
  // What GENERIC_READ and GENERIC_WRITE ask for, less FILE_CREATE_PIPE_INSTANCE: a client serves nothing, so the pipe's
  // access list need not let it.
  DWORD rights = (FILE_GENERIC_READ | FILE_GENERIC_WRITE) & ~FILE_CREATE_PIPE_INSTANCE;
  HANDLE made = CreateFileW(text_of(name, name_units), rights, 0, NULL, OPEN_EXISTING,
                            FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, NULL);
  return made == INVALID_HANDLE_VALUE ? failure() : hold(made, port, key, 0, pipe);
}

uint32_t itr_pipe_to_child(uint64_t port, uint64_t key, ITR_TEXT(name), ITR_TEXT(sddl), int32_t child_reads, uint64_t *pipe,
                           uint64_t *child) {
  SECURITY_ATTRIBUTES who = {.nLength = sizeof who}, inherited = {.nLength = sizeof inherited, .bInheritHandle = TRUE};
  uint32_t why = itr_descriptor(sddl, sddl_units, &who.lpSecurityDescriptor);
  if (why != 0) return why;
  HANDLE ours = CreateNamedPipeW(text_of(name, name_units),
                                 (child_reads ? PIPE_ACCESS_OUTBOUND : PIPE_ACCESS_INBOUND) | FILE_FLAG_OVERLAPPED |
                                     FILE_FLAG_FIRST_PIPE_INSTANCE,
                                 PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS, 1,
                                 ITR_PIPE_BYTES, ITR_PIPE_BYTES, 0, &who);
  why = ours == INVALID_HANDLE_VALUE ? failure() : 0;
  LocalFree(who.lpSecurityDescriptor);
  if (why != 0) return why;
  // Read and written as any program does: its end is not overlapped.
  HANDLE theirs = CreateFileW(text_of(name, name_units), child_reads ? GENERIC_READ : GENERIC_WRITE | FILE_READ_ATTRIBUTES, 0,
                              &inherited, OPEN_EXISTING, SECURITY_SQOS_PRESENT | SECURITY_ANONYMOUS, NULL);
  if (theirs == INVALID_HANDLE_VALUE) {
    why = failure();
    CloseHandle(ours);
    return why;
  }
  why = hold(ours, port, key, 0, pipe);
  if (why != 0) {
    CloseHandle(theirs);
    return why;
  }
  *child = number_of(theirs);
  return 0;
}

uint32_t itr_pipe_read(uint64_t pipe) {
  struct pipe *p = pipe_of(pipe);
  if (p->reading.is_busy) return ERROR_BUSY;
  struct begun *b = begin(&p->reading, ITR_READ);
  return began(b, ReadFile(p->handle, p->in, sizeof p->in, NULL, &b->wait));
}

void itr_pipe_taken(uint64_t pipe, uint8_t *out, size_t out_len) {
  struct pipe *p = pipe_of(pipe);
  if (!p->reading.is_busy && out_len <= sizeof p->in) memcpy(out, p->in, out_len);
}

uint32_t itr_pipe_write(uint64_t pipe, const uint8_t *bytes, size_t len) {
  struct pipe *p = pipe_of(pipe);
  if (p->writing.is_busy) return ERROR_BUSY;
  if (len > sizeof p->out) return ERROR_INSUFFICIENT_BUFFER;
  memcpy(p->out, bytes, len);
  struct begun *b = begin(&p->writing, ITR_WROTE);
  return began(b, WriteFile(p->handle, p->out, (DWORD)len, NULL, &b->wait));
}

uint32_t itr_pipe_peer(uint64_t pipe, uint32_t *pid) {
  struct pipe *p = pipe_of(pipe);
  ULONG number = 0;
  BOOL is_told = p->has_clients ? GetNamedPipeClientProcessId(p->handle, &number) : GetNamedPipeServerProcessId(p->handle, &number);
  *pid = number;
  return is_told ? 0 : failure();
}

uint32_t itr_pipe_owner(uint64_t pipe, ITR_ROOM(sid)) {
  PSID owner = NULL;
  PSECURITY_DESCRIPTOR all = NULL;
  DWORD why = GetSecurityInfo(pipe_of(pipe)->handle, SE_KERNEL_OBJECT, OWNER_SECURITY_INFORMATION, &owner, NULL, NULL, NULL, &all);
  if (why != ERROR_SUCCESS) return why;
  why = itr_say_sid(owner, sid, sid_units, used);
  LocalFree(all);
  return why;
}

void itr_pipe_close(uint64_t pipe) {
  struct pipe *p = pipe_of(pipe);
  p->is_closed = 1;
  if (p->has_clients) DisconnectNamedPipe(p->handle);
  CancelIoEx(p->handle, NULL);
  CloseHandle(p->handle);
  let_go(p);
}
#endif
