#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#endif
// winsock2.h goes before windows.h, or that brings the old one.
#include <winsock2.h>

#include <windows.h>

#include "watch.h"

#include <stdlib.h>
#include <string.h>

#define CHANGES_BYTES (64 * 1024)

// The folder's changes can only be had by waiting, which a thread does.
struct watch {
  CRITICAL_SECTION lock;
  LONG holders;
  HANDLE dir, stop, done;
  SOCKET bell;
  wchar_t *name;
  int name_len, changed;
  DWORD code;
};

static void let_go(struct watch *w) {
  if (InterlockedDecrement(&w->holders) != 0) return;
  if (w->dir != INVALID_HANDLE_VALUE) CloseHandle(w->dir);
  if (w->stop != NULL) CloseHandle(w->stop);
  if (w->done != NULL) CloseHandle(w->done);
  if (w->bell != INVALID_SOCKET) closesocket(w->bell);
  DeleteCriticalSection(&w->lock);
  free(w->name);
  free(w);
}

static void tell(struct watch *w, int changed, DWORD code) {
  EnterCriticalSection(&w->lock);
  w->changed |= changed;
  if (code != 0) w->code = code;
  LeaveCriticalSection(&w->lock);
  // One that is lost found the port full, and the caller is woken by what fills it.
  send(w->bell, "", 1, 0);
}

static int names_it(const struct watch *w, const uint8_t *changes, DWORD got) {
  const DWORD head = FIELD_OFFSET(FILE_NOTIFY_INFORMATION, FileName);
  for (DWORD at = 0; at <= got && got - at >= head;) {
    const FILE_NOTIFY_INFORMATION *one = (const FILE_NOTIFY_INFORMATION *)(const void *)(changes + at);
    if (one->FileNameLength > got - at - head) return 1;
    if (CompareStringOrdinal(one->FileName, (int)(one->FileNameLength / sizeof(wchar_t)), w->name, w->name_len, TRUE) ==
        CSTR_EQUAL)
      return 1;
    if (one->NextEntryOffset == 0) return 0;
    at += one->NextEntryOffset;
  }
  return 0;
}

static DWORD WINAPI follow(void *given) {
  struct watch *w = given;
  uint8_t *changes = malloc(CHANGES_BYTES);
  DWORD why = changes == NULL ? ERROR_OUTOFMEMORY : 0;
  while (why == 0) {
    OVERLAPPED wait;
    memset(&wait, 0, sizeof wait);
    wait.hEvent = w->done;
    if (!ReadDirectoryChangesW(w->dir, changes, CHANGES_BYTES, FALSE,
                               FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_LAST_WRITE | FILE_NOTIFY_CHANGE_SIZE,
                               NULL, &wait, NULL)) {
      why = GetLastError();
      break;
    }
    HANDLE either[2] = {w->stop, w->done};
    DWORD got = 0;
    if (WaitForMultipleObjects(2, either, FALSE, INFINITE) != WAIT_OBJECT_0 + 1) {
      // The buffer is the system's until this has ended.
      CancelIoEx(w->dir, &wait);
      GetOverlappedResult(w->dir, &wait, &got, TRUE);
      break;
    }
    if (!GetOverlappedResult(w->dir, &wait, &got, TRUE)) why = GetLastError();
    // No bytes at all: more changed than there is room for, and the file may have.
    else if (got == 0 || names_it(w, changes, got)) tell(w, 1, 0);
  }
  free(changes);
  if (why != 0) tell(w, 0, why);
  let_go(w);
  return 0;
}

static wchar_t *wide(const uint8_t *text, size_t len, int *units) {
  *units = len == 0 || len > 1 << 20 ? 0 : MultiByteToWideChar(CP_UTF8, 0, (const char *)text, (int)len, NULL, 0);
  wchar_t *out = calloc((size_t)*units + 1, sizeof *out);
  if (out != NULL && *units > 0) MultiByteToWideChar(CP_UTF8, 0, (const char *)text, (int)len, out, *units);
  return out;
}

static DWORD open_bell(struct watch *w, uint16_t door) {
  WSADATA data;
  int why = WSAStartup(MAKEWORD(2, 2), &data);
  if (why != 0) return (DWORD)why;
  struct sockaddr_in at = {.sin_family = AF_INET, .sin_port = htons(door), .sin_addr.s_addr = htonl(INADDR_LOOPBACK)};
  w->bell = WSASocketW(AF_INET, SOCK_DGRAM, IPPROTO_UDP, NULL, 0, WSA_FLAG_OVERLAPPED | WSA_FLAG_NO_HANDLE_INHERIT);
  if (w->bell == INVALID_SOCKET || connect(w->bell, (struct sockaddr *)&at, sizeof at) != 0)
    return (DWORD)WSAGetLastError();
  return 0;
}

int64_t itr_watch_open(const uint8_t *dir, size_t dir_len, const uint8_t *name, size_t name_len, uint16_t door) {
  if (memchr(dir, 0, dir_len) != NULL || memchr(name, 0, name_len) != NULL) return -ERROR_INVALID_NAME;
  struct watch *w = calloc(1, sizeof *w);
  if (w == NULL) return -ERROR_OUTOFMEMORY;
  InitializeCriticalSection(&w->lock);
  w->holders = 1;
  w->bell = INVALID_SOCKET;
  w->dir = INVALID_HANDLE_VALUE;
  int units = 0;
  wchar_t *path = wide(dir, dir_len, &units);
  w->name = wide(name, name_len, &w->name_len);
  DWORD why = path == NULL || w->name == NULL ? ERROR_OUTOFMEMORY : open_bell(w, door);
  if (why == 0) {
    w->dir = CreateFileW(path, FILE_LIST_DIRECTORY, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL,
                         OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OVERLAPPED, NULL);
    BY_HANDLE_FILE_INFORMATION about;
    if (w->dir == INVALID_HANDLE_VALUE || !GetFileInformationByHandle(w->dir, &about) ||
        (w->stop = CreateEventW(NULL, TRUE, FALSE, NULL)) == NULL ||
        (w->done = CreateEventW(NULL, TRUE, FALSE, NULL)) == NULL)
      why = GetLastError();
    // A file opens as well as a folder does.
    else if (!(about.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY))
      why = ERROR_DIRECTORY;
  }
  free(path);
  if (why == 0) {
    InterlockedIncrement(&w->holders);
    HANDLE thread = CreateThread(NULL, CHANGES_BYTES, follow, w, STACK_SIZE_PARAM_IS_A_RESERVATION, NULL);
    if (thread != NULL) {
      CloseHandle(thread);
      return (int64_t)(intptr_t)w;
    }
    why = GetLastError();
    InterlockedDecrement(&w->holders);
  }
  let_go(w);
  return why == 0 ? -ERROR_GEN_FAILURE : -(int64_t)why;
}

int32_t itr_watch_take(int64_t watch, uint8_t *code, size_t code_len) {
  struct watch *w = (struct watch *)(intptr_t)watch;
  if (code_len != 4) return 0;
  EnterCriticalSection(&w->lock);
  int changed = w->changed;
  w->changed = 0;
  memcpy(code, &w->code, 4);
  LeaveCriticalSection(&w->lock);
  return changed;
}

void itr_watch_close(int64_t watch) {
  struct watch *w = (struct watch *)(intptr_t)watch;
  SetEvent(w->stop);
  let_go(w);
}
#endif
