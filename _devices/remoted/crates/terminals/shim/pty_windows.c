#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#endif
// winsock2.h goes before windows.h, or that brings the old one.
#include <winsock2.h>

#include <windows.h>

#include <tlhelp32.h>

#include "pty.h"

#include <stdlib.h>
#include <string.h>

#define OUT_BYTES (256 * 1024)
#define IN_BYTES (64 * 1024)
#define CHUNK (64 * 1024)

// A pseudo-console can only be read and written by waiting, so a thread does each, and one waits for the program. They
// meet the caller in the rings, under the lock.
struct terminal {
  CRITICAL_SECTION lock;
  // Something in here changed that a thread may wait for.
  CONDITION_VARIABLE changed;
  LONG holders;
  HANDLE console, input, output, process;
  DWORD pid;
  SOCKET bell;
  // The caller was told, and has not looked since.
  int rung;
  uint8_t out[OUT_BYTES], in[IN_BYTES];
  size_t out_at, out_len, in_at, in_len;
  // No output will come (1, and 2 once that was told); nobody takes input; the caller found no room; the program has
  // exited, and that was told.
  int out_over, in_over, wants_room, exited, told;
  // The caller has let go: what still comes is thrown away.
  int closing;
  DWORD code;
};

typedef HRESULT(WINAPI *create_console)(COORD, HANDLE, HANDLE, DWORD, HANDLE *);
typedef HRESULT(WINAPI *resize_console)(HANDLE, COORD);
typedef void(WINAPI *close_console)(HANDLE);

static create_console console_create;
static resize_console console_resize;
static close_console console_close;

static struct terminal *of(uint64_t t) { return (struct terminal *)(uintptr_t)t; }

static void shut(HANDLE *handle) {
  if (*handle != NULL && *handle != INVALID_HANDLE_VALUE) CloseHandle(*handle);
  *handle = NULL;
}

static void let_go(struct terminal *t) {
  if (InterlockedDecrement(&t->holders) != 0) return;
  shut(&t->input);
  shut(&t->output);
  shut(&t->process);
  DeleteCriticalSection(&t->lock);
  free(t);
}

// Tells the caller when there is something to do. Under the lock.
static void settle(struct terminal *t) {
  int due = t->out_len > 0 || t->out_over == 1 || (t->exited && !t->told) ||
            (t->wants_room && (t->in_over || t->in_len <= IN_BYTES / 2));
  if (!due || t->closing || t->rung || t->bell == INVALID_SOCKET) return;
  // One that is lost found the port full, and the caller is woken by what fills it.
  send(t->bell, "", 1, 0);
  t->rung = 1;
}

static size_t least(size_t a, size_t b) { return a < b ? a : b; }

// Into and out of a ring, in at most two parts.
static void put(uint8_t *ring, size_t size, size_t at, size_t len, const uint8_t *from, size_t count) {
  size_t end = (at + len) % size, first = least(count, size - end);
  memcpy(ring + end, from, first);
  memcpy(ring, from + first, count - first);
}

static void get(const uint8_t *ring, size_t size, size_t at, uint8_t *to, size_t count) {
  size_t first = least(count, size - at);
  memcpy(to, ring + at, first);
  memcpy(to + first, ring, count - first);
}

static DWORD WINAPI read_out(void *given) {
  struct terminal *t = given;
  uint8_t *chunk = malloc(CHUNK);
  DWORD got = 0;
  while (chunk != NULL && ReadFile(t->output, chunk, CHUNK, &got, NULL)) {
    EnterCriticalSection(&t->lock);
    while (!t->closing && OUT_BYTES - t->out_len < got) SleepConditionVariableCS(&t->changed, &t->lock, INFINITE);
    if (!t->closing) {
      put(t->out, OUT_BYTES, t->out_at, t->out_len, chunk, got);
      t->out_len += got;
      settle(t);
    }
    LeaveCriticalSection(&t->lock);
  }
  free(chunk);
  EnterCriticalSection(&t->lock);
  t->out_over = 1;
  settle(t);
  LeaveCriticalSection(&t->lock);
  let_go(t);
  return 0;
}

static DWORD WINAPI write_in(void *given) {
  struct terminal *t = given;
  uint8_t chunk[4096];
  EnterCriticalSection(&t->lock);
  while (!t->closing && !t->in_over) {
    size_t count = least(t->in_len, sizeof chunk);
    if (count == 0) {
      SleepConditionVariableCS(&t->changed, &t->lock, INFINITE);
      continue;
    }
    get(t->in, IN_BYTES, t->in_at, chunk, count);
    t->in_at = (t->in_at + count) % IN_BYTES;
    t->in_len -= count;
    settle(t);
    LeaveCriticalSection(&t->lock);
    int gone = 0;
    for (size_t at = 0; at < count && !gone;) {
      DWORD wrote = 0;
      gone = !WriteFile(t->input, chunk + at, (DWORD)(count - at), &wrote, NULL);
      at += wrote;
    }
    EnterCriticalSection(&t->lock);
    if (gone) t->in_over = 1;
  }
  settle(t);
  LeaveCriticalSection(&t->lock);
  let_go(t);
  return 0;
}

static DWORD WINAPI wait_for(void *given) {
  struct terminal *t = given;
  DWORD code = 1;
  if (WaitForSingleObject(t->process, INFINITE) != WAIT_OBJECT_0 || !GetExitCodeProcess(t->process, &code)) code = 1;
  EnterCriticalSection(&t->lock);
  t->code = code;
  t->exited = 1;
  settle(t);
  LeaveCriticalSection(&t->lock);
  let_go(t);
  return 0;
}

// Closing a pseudo-console waits for its host to go, and an older Windows' host goes only once all of its output is read,
// which `read_out` still does.
static DWORD WINAPI close_it(void *console) {
  console_close(console);
  return 0;
}

static int begin(struct terminal *t, LPTHREAD_START_ROUTINE body) {
  InterlockedIncrement(&t->holders);
  HANDLE thread = CreateThread(NULL, CHUNK, body, t, STACK_SIZE_PARAM_IS_A_RESERVATION, NULL);
  if (thread == NULL) {
    InterlockedDecrement(&t->holders);
    return 0;
  }
  CloseHandle(thread);
  return 1;
}

// A socket that sends to that port of this computer.
static int open_bell(struct terminal *t, uint16_t door) {
  static LONG started;
  if (!started) {
    WSADATA data;
    int why = WSAStartup(MAKEWORD(2, 2), &data);
    if (why != 0) return why;
    InterlockedExchange(&started, 1);
  }
  struct sockaddr_in at = {.sin_family = AF_INET, .sin_port = htons(door), .sin_addr.s_addr = htonl(INADDR_LOOPBACK)};
  t->bell = WSASocketW(AF_INET, SOCK_DGRAM, IPPROTO_UDP, NULL, 0, WSA_FLAG_OVERLAPPED | WSA_FLAG_NO_HANDLE_INHERIT);
  return t->bell == INVALID_SOCKET || connect(t->bell, (struct sockaddr *)&at, sizeof at) != 0 ? WSAGetLastError() : 0;
}

static wchar_t *wide(const char *text, size_t len) {
  int units = len == 0 ? 0 : MultiByteToWideChar(CP_UTF8, 0, text, (int)len, NULL, 0);
  wchar_t *out = calloc((size_t)units + 2, sizeof *out);
  if (out != NULL && units > 0) MultiByteToWideChar(CP_UTF8, 0, text, (int)len, out, units);
  return out;
}

static size_t narrow(const wchar_t *text, int units, uint8_t *out, size_t out_len) {
  int most = out_len > 1 << 30 ? 1 << 30 : (int)out_len;
  int all = units == 0 ? 0 : WideCharToMultiByte(CP_UTF8, 0, text, units, NULL, 0, NULL, NULL);
  if (all > 0 && all <= most) WideCharToMultiByte(CP_UTF8, 0, text, units, (char *)out, most, NULL, NULL);
  return all < 0 ? 0 : (size_t)all;
}

static COORD size_of(int32_t cols, int32_t rows) { return (COORD){.X = (SHORT)cols, .Y = (SHORT)rows}; }

// The program, on the pseudo-console. Answers 0 or the system's error number.
static DWORD start(struct terminal *t, const wchar_t *dir, const wchar_t *program, wchar_t *line, wchar_t *environment) {
  STARTUPINFOEXW info;
  memset(&info, 0, sizeof info);
  info.StartupInfo.cb = sizeof info;
  // No handle at all: with none said, the program would get the ones this process was given, and write to a log.
  info.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
  info.StartupInfo.hStdInput = info.StartupInfo.hStdOutput = info.StartupInfo.hStdError = INVALID_HANDLE_VALUE;
  SIZE_T bytes = 0;
  InitializeProcThreadAttributeList(NULL, 1, 0, &bytes);
  info.lpAttributeList = malloc(bytes);
  if (info.lpAttributeList == NULL) return ERROR_OUTOFMEMORY;
  DWORD why = 0;
  PROCESS_INFORMATION made;
  if (!InitializeProcThreadAttributeList(info.lpAttributeList, 1, 0, &bytes)) {
    why = GetLastError();
    free(info.lpAttributeList);
    return why;
  }
  // 0x20016 is PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE. A shell takes the system's own error mode: this process has set one.
  if (!UpdateProcThreadAttribute(info.lpAttributeList, 0, 0x20016, t->console, sizeof t->console, NULL, NULL) ||
      !CreateProcessW(program, line, NULL, NULL, FALSE,
                      EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | CREATE_DEFAULT_ERROR_MODE, environment,
                      dir[0] == 0 ? NULL : dir, &info.StartupInfo, &made))
    why = GetLastError();
  DeleteProcThreadAttributeList(info.lpAttributeList);
  free(info.lpAttributeList);
  if (why != 0) return why;
  CloseHandle(made.hThread);
  t->process = made.hProcess;
  t->pid = made.dwProcessId;
  return 0;
}

static uint64_t refuse(struct terminal *t, uint8_t *why, DWORD code, uint8_t what) {
  memcpy(why, &code, 4);
  why[4] = what;
  if (t != NULL) itt_free((uint64_t)(uintptr_t)t);
  return 0;
}

// Its own, below: the order of the two pipes, the console and the threads.
static DWORD open_console(struct terminal *t, int32_t cols, int32_t rows, uint16_t door) {
  HMODULE kernel = GetModuleHandleW(L"kernel32.dll");
  console_create = (create_console)(void *)GetProcAddress(kernel, "CreatePseudoConsole");
  console_resize = (resize_console)(void *)GetProcAddress(kernel, "ResizePseudoConsole");
  console_close = (close_console)(void *)GetProcAddress(kernel, "ClosePseudoConsole");
  if (console_create == NULL || console_resize == NULL || console_close == NULL) return ERROR_OLD_WIN_VERSION;
  int why = open_bell(t, door);
  if (why != 0) return (DWORD)why;
  HANDLE typed = NULL, shown = NULL;
  DWORD code = 0;
  if (!CreatePipe(&typed, &t->input, NULL, 0) || !CreatePipe(&t->output, &shown, NULL, 0)) code = GetLastError();
  if (code == 0) {
    // 1: the cursor is where the host asks for it, which `terminals.screen` answers. 2: a new size does not print the
    // screen again. 4: keys may come in the form Windows' own have.
    HRESULT made = console_create(size_of(cols, rows), typed, shown, 1 | 2 | 4, &t->console);
    if (made != S_OK) {
      t->console = NULL;
      code = (DWORD)made;
    }
  }
  // The console has its own of both.
  shut(&typed);
  shut(&shown);
  if (code == 0 && (!begin(t, read_out) || !begin(t, write_in))) code = GetLastError();
  return code;
}

uint64_t itt_start(const uint8_t *spec, size_t spec_len, int32_t cols, int32_t rows, uint16_t door, uint8_t *why,
                   size_t why_len) {
  if (why_len != 5) return 0;
  if (spec_len < 5 || spec_len > 1 << 28 || spec[spec_len - 1] != 0) return refuse(NULL, why, ERROR_INVALID_PARAMETER, 2);
  const char *dir = (const char *)spec, *end = dir + spec_len, *program = dir + strlen(dir) + 1;
  const char *count = program < end ? program + strlen(program) + 1 : end;
  const char *line = count < end ? count + strlen(count) + 1 : end;
  const char *environment = line < end ? line + strlen(line) + 1 : end;
  if (line >= end) return refuse(NULL, why, ERROR_INVALID_PARAMETER, 2);
  struct terminal *t = calloc(1, sizeof *t);
  if (t == NULL) return refuse(NULL, why, ERROR_OUTOFMEMORY, 1);
  InitializeCriticalSection(&t->lock);
  InitializeConditionVariable(&t->changed);
  t->holders = 1;
  t->bell = INVALID_SOCKET;
  DWORD code = open_console(t, cols, rows, door);
  if (code != 0) return refuse(t, why, code, 1);
  wchar_t *parts[4] = {wide(dir, strlen(dir)), wide(program, strlen(program)), wide(line, strlen(line)),
                       wide(environment, (size_t)(end - environment))};
  code = ERROR_OUTOFMEMORY;
  if (parts[0] != NULL && parts[1] != NULL && parts[2] != NULL && parts[3] != NULL)
    code = start(t, parts[0], parts[1], parts[2], parts[3]);
  for (int i = 0; i < 4; i++) free(parts[i]);
  if (code == 0 && !begin(t, wait_for)) code = GetLastError();
  if (code != 0) return refuse(t, why, code, 2);
  return (uint64_t)(uintptr_t)t;
}

int32_t itt_event(uint64_t given) {
  (void)given;
  return -1;
}

void itt_rest(uint64_t given) {
  struct terminal *t = of(given);
  EnterCriticalSection(&t->lock);
  t->rung = 0;
  settle(t);
  LeaveCriticalSection(&t->lock);
}

int32_t itt_read(uint64_t given, uint8_t *out, size_t out_len) {
  struct terminal *t = of(given);
  EnterCriticalSection(&t->lock);
  size_t count = least(least(t->out_len, out_len), 1 << 30);
  get(t->out, OUT_BYTES, t->out_at, out, count);
  t->out_at = (t->out_at + count) % OUT_BYTES;
  t->out_len -= count;
  int32_t answer = (int32_t)count;
  if (count == 0 && t->out_over) {
    t->out_over = 2;
    answer = -1;
  }
  settle(t);
  LeaveCriticalSection(&t->lock);
  WakeAllConditionVariable(&t->changed);
  return answer;
}

int32_t itt_write(uint64_t given, const uint8_t *in, size_t in_len) {
  struct terminal *t = of(given);
  EnterCriticalSection(&t->lock);
  size_t count = least(IN_BYTES - t->in_len, in_len);
  int32_t answer = t->in_over || t->closing ? -1 : (int32_t)count;
  if (answer > 0) {
    put(t->in, IN_BYTES, t->in_at, t->in_len, in, count);
    t->in_len += count;
  }
  t->wants_room = answer >= 0 && count < in_len;
  settle(t);
  LeaveCriticalSection(&t->lock);
  WakeAllConditionVariable(&t->changed);
  return answer;
}

int32_t itt_exited(uint64_t given, uint8_t *code, size_t code_len) {
  struct terminal *t = of(given);
  if (code_len != 4) return 0;
  EnterCriticalSection(&t->lock);
  int exited = t->exited;
  // A code past what a signed number holds, as a crash has, is the largest there is.
  int32_t number = t->code > 0x7fffffff ? 0x7fffffff : (int32_t)t->code;
  if (exited) {
    t->told = 1;
    memcpy(code, &number, 4);
  }
  settle(t);
  LeaveCriticalSection(&t->lock);
  return exited;
}

int32_t itt_resize(uint64_t given, int32_t cols, int32_t rows) {
  struct terminal *t = of(given);
  return t->console == NULL ? ERROR_INVALID_HANDLE : (int32_t)console_resize(t->console, size_of(cols, rows));
}

uint32_t itt_pid(uint64_t given) { return of(given)->pid; }

int32_t itt_front(uint64_t given) {
  (void)given;
  return 0;
}

void itt_hang_up(uint64_t given) {
  if (of(given)->process != NULL) TerminateProcess(of(given)->process, 1);
}

void itt_shut(uint64_t given) {
  struct terminal *t = of(given);
  HANDLE console = t->console;
  t->console = NULL;
  EnterCriticalSection(&t->lock);
  t->closing = 1;
  t->out_len = 0;
  settle(t);
  LeaveCriticalSection(&t->lock);
  WakeAllConditionVariable(&t->changed);
  if (console == NULL) return;
  HANDLE thread = CreateThread(NULL, 0, close_it, console, 0, NULL);
  if (thread != NULL) CloseHandle(thread);
  else console_close(console);
}

void itt_free(uint64_t given) {
  struct terminal *t = of(given);
  itt_shut(given);
  EnterCriticalSection(&t->lock);
  if (t->bell != INVALID_SOCKET) closesocket(t->bell);
  t->bell = INVALID_SOCKET;
  int exited = t->exited;
  LeaveCriticalSection(&t->lock);
  if (!exited) itt_hang_up(given);
  let_go(t);
}

size_t itt_text(int32_t code, uint8_t *out, size_t out_len) {
  wchar_t text[512];
  DWORD units = FormatMessageW(FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS, NULL, (DWORD)code, 0, text,
                               512, NULL);
  while (units > 0 && text[units - 1] <= L' ') units--;
  size_t len = narrow(text, (int)units, out, out_len);
  return len > out_len ? 0 : len;
}

int32_t itt_may_run(const uint8_t *path, size_t path_len) {
  (void)path, (void)path_len;
  return 0;
}

size_t itt_person(uint8_t *out, size_t out_len) {
  (void)out, (void)out_len;
  return 0;
}

void itt_signal(int32_t pid, int32_t number) { (void)pid, (void)number; }

size_t itt_processes(uint8_t *out, size_t out_len) {
  HANDLE all = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (all == INVALID_HANDLE_VALUE) return 0;
  PROCESSENTRY32W entry;
  entry.dwSize = sizeof entry;
  size_t used = 0;
  for (BOOL more = Process32FirstW(all, &entry); more; more = Process32NextW(all, &entry)) {
    uint8_t line[8 + 3 * MAX_PATH + 1];
    for (int i = 0; i < 4; i++) {
      line[i] = (uint8_t)(entry.th32ProcessID >> 8 * i);
      line[4 + i] = (uint8_t)(entry.th32ParentProcessID >> 8 * i);
    }
    size_t len = 8 + narrow(entry.szExeFile, (int)wcsnlen(entry.szExeFile, MAX_PATH), line + 8, 3 * MAX_PATH);
    line[len++] = 0;
    if (used + len <= out_len) memcpy(out + used, line, len);
    used += len;
  }
  CloseHandle(all);
  return used;
}

static uint64_t started(HANDLE process) {
  FILETIME made, ended, kernel, user;
  if (!GetProcessTimes(process, &made, &ended, &kernel, &user)) return 0;
  return (uint64_t)made.dwHighDateTime << 32 | made.dwLowDateTime;
}

uint64_t itt_since(uint32_t pid) {
  HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (process == NULL) return 0;
  uint64_t since = started(process);
  CloseHandle(process);
  return since;
}

size_t itt_image(uint32_t pid, uint8_t *out, size_t out_len) {
  HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (process == NULL) return 0;
  wchar_t path[1024];
  DWORD units = 1024;
  BOOL told = QueryFullProcessImageNameW(process, 0, path, &units);
  CloseHandle(process);
  return told ? narrow(path, (int)units, out, out_len) : 0;
}

void itt_terminate(uint32_t pid, uint64_t since) {
  HANDLE process = OpenProcess(PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (process == NULL) return;
  // The number may be another process's by now. The one behind the handle cannot change.
  if (started(process) == since) TerminateProcess(process, 1);
  CloseHandle(process);
}

size_t itt_registry(int32_t whose, uint8_t *out, size_t out_len) {
  HKEY key;
  LSTATUS opened = whose == 0 ? RegOpenKeyExW(HKEY_LOCAL_MACHINE,
                                              L"System\\CurrentControlSet\\Control\\Session Manager\\Environment", 0,
                                              KEY_READ, &key)
                              : RegOpenKeyExW(HKEY_CURRENT_USER, L"Environment", 0, KEY_READ, &key);
  if (opened != ERROR_SUCCESS) return 0;
  // What a name and a value may be at most, and a unit each for the end that the registry does not promise.
  DWORD name_most = 16384, value_most = 0;
  RegQueryInfoKeyW(key, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, &value_most, NULL, NULL);
  if (value_most > 1 << 20) value_most = 1 << 20;
  wchar_t *name = calloc(name_most, sizeof *name), *value = calloc((size_t)value_most + 4, 1), *full = NULL;
  size_t used = 0;
  for (DWORD i = 0; name != NULL && value != NULL; i++) {
    DWORD name_len = name_most, bytes = value_most, kind = 0;
    LSTATUS got = RegEnumValueW(key, i, name, &name_len, NULL, &kind, (BYTE *)value, &bytes);
    if (got == ERROR_NO_MORE_ITEMS || i > 65536) break;
    if (got != ERROR_SUCCESS || (kind != REG_SZ && kind != REG_EXPAND_SZ)) continue;
    size_t units = bytes / sizeof *value;
    value[units] = 0;
    const wchar_t *text = value;
    if (kind == REG_EXPAND_SZ) {
      DWORD most = ExpandEnvironmentStringsW(value, NULL, 0);
      free(full);
      full = calloc((size_t)most + 1, sizeof *full);
      if (full == NULL || ExpandEnvironmentStringsW(value, full, most + 1) == 0) continue;
      text = full;
    }
    const wchar_t *parts[2] = {name, text};
    for (int p = 0; p < 2; p++) {
      size_t room = used < out_len ? out_len - used : 0;
      used += narrow(parts[p], (int)wcslen(parts[p]), out + (used < out_len ? used : 0), room);
      if (used < out_len) out[used] = 0;
      used++;
    }
  }
  free(name);
  free(value);
  free(full);
  RegCloseKey(key);
  return used;
}
#endif
