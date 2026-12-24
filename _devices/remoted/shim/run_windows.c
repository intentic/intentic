#include "service_windows.h"
#ifdef _WIN32
#include <stdlib.h>
#include <string.h>

uint32_t itr_own_program(ITR_ROOM(path)) {
  DWORD len = GetModuleFileNameW(NULL, (wchar_t *)path, (DWORD)path_units);
  uint32_t why = len == 0 ? failure() : len >= path_units ? ERROR_INSUFFICIENT_BUFFER : 0;
  *used = why == 0 ? len : 0;
  return why;
}

uint32_t itr_own_folder(ITR_ROOM(path)) {
  DWORD len = GetCurrentDirectoryW((DWORD)path_units, (wchar_t *)path);
  uint32_t why = len == 0 ? failure() : len >= path_units ? ERROR_INSUFFICIENT_BUFFER : 0;
  *used = why == 0 ? len : 0;
  return why;
}

uint32_t itr_start_as(const uint64_t *given, size_t given_len, ITR_TEXT(program), ITR_TEXT(line), ITR_TEXT(environment),
                      ITR_TEXT(folder), ITR_TEXT(may), uint32_t flags, uint64_t *made, size_t made_len) {
  if (given_len != 4 || made_len != 3 || text_of(line, line_units) == NULL) return ERROR_INVALID_PARAMETER;
  SECURITY_ATTRIBUTES who = {.nLength = sizeof who};
  uint32_t why = itr_descriptor(may, may_units, &who.lpSecurityDescriptor);
  if (why != 0) return why;
  // The call may write into the command line.
  wchar_t *command = _wcsdup(text_of(line, line_units));
  SIZE_T size = 0;
  InitializeProcThreadAttributeList(NULL, 1, 0, &size);
  LPPROC_THREAD_ATTRIBUTE_LIST list = malloc(size);
  HANDLE inherits[3] = {handle_of(given[1]), handle_of(given[2]), handle_of(given[3])};
  int has_list = 0;
  if (command == NULL || list == NULL) why = ERROR_OUTOFMEMORY;
  else if (!InitializeProcThreadAttributeList(list, 1, 0, &size)) why = failure();
  else has_list = 1;
  if (why == 0 &&
      !UpdateProcThreadAttribute(list, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, inherits, sizeof inherits, NULL, NULL))
    why = failure();
  if (why == 0) {
    wchar_t desktop[] = L"winsta0\\default";
    STARTUPINFOEXW start = {.StartupInfo = {.cb = sizeof start,
                                            .lpDesktop = desktop,
                                            .dwFlags = STARTF_USESTDHANDLES,
                                            .hStdInput = inherits[0],
                                            .hStdOutput = inherits[1],
                                            .hStdError = inherits[2]},
                            .lpAttributeList = list};
    PROCESS_INFORMATION started = {0};
    DWORD how = CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW | CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT |
                (flags & ITR_AWAY_FROM_JOB ? CREATE_BREAKAWAY_FROM_JOB : 0);
    // An environment block ends in two NULs, which the units say.
    void *variables = environment_units == 0 ? NULL : (void *)(uintptr_t)environment;
    if (CreateProcessAsUserW(handle_of(given[0]), text_of(program, program_units), command, may_units == 0 ? NULL : &who, NULL,
                             TRUE, how, variables, text_of(folder, folder_units), &start.StartupInfo, &started)) {
      made[0] = number_of(started.hProcess);
      made[1] = number_of(started.hThread);
      made[2] = started.dwProcessId;
    } else {
      why = failure();
    }
  }
  if (has_list) DeleteProcThreadAttributeList(list);
  free(list);
  free(command);
  LocalFree(who.lpSecurityDescriptor);
  return why;
}

uint32_t itr_start_apart(ITR_TEXT(program), ITR_TEXT(line), ITR_TEXT(folder)) {
  wchar_t *command = text_of(line, line_units) == NULL ? NULL : _wcsdup(text_of(line, line_units));
  if (command == NULL) return ERROR_OUTOFMEMORY;
  STARTUPINFOW start = {.cb = sizeof start};
  PROCESS_INFORMATION started = {0};
  uint32_t why = 0;
  if (CreateProcessW(text_of(program, program_units), command, NULL, NULL, FALSE, DETACHED_PROCESS, NULL,
                     text_of(folder, folder_units), &start, &started)) {
    CloseHandle(started.hThread);
    CloseHandle(started.hProcess);
  } else {
    why = failure();
  }
  free(command);
  return why;
}

uint32_t itr_resume(uint64_t thread) { return ResumeThread(handle_of(thread)) == (DWORD)-1 ? failure() : 0; }

uint32_t itr_end(uint64_t process) { return TerminateProcess(handle_of(process), 1) ? 0 : failure(); }

int32_t itr_has_ended(uint64_t process, uint32_t ms) { return WaitForSingleObject(handle_of(process), ms) != WAIT_TIMEOUT; }

uint32_t itr_exit_code(uint64_t process, uint32_t *code) {
  DWORD number = 0;
  uint32_t why = GetExitCodeProcess(handle_of(process), &number) ? 0 : failure();
  *code = number;
  return why;
}

uint32_t itr_job(int32_t ends_with_it, uint64_t *job) {
  HANDLE made = CreateJobObjectW(NULL, NULL);
  if (made == NULL) return failure();
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = {0};
  limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK;
  if (ends_with_it && !SetInformationJobObject(made, JobObjectExtendedLimitInformation, &limits, sizeof limits)) {
    uint32_t why = failure();
    CloseHandle(made);
    return why;
  }
  *job = number_of(made);
  return 0;
}

uint32_t itr_job_take(uint64_t job, uint64_t process) {
  return AssignProcessToJobObject(handle_of(job), handle_of(process)) ? 0 : failure();
}

uint32_t itr_job_end(uint64_t job) { return TerminateJobObject(handle_of(job), 1) ? 0 : failure(); }

uint32_t itr_nothing(uint64_t *handle) {
  SECURITY_ATTRIBUTES inherited = {.nLength = sizeof inherited, .bInheritHandle = TRUE};
  HANDLE made = CreateFileW(L"NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, &inherited, OPEN_EXISTING,
                            FILE_ATTRIBUTE_NORMAL, NULL);
  *handle = number_of(made);
  return made == INVALID_HANDLE_VALUE ? failure() : 0;
}

void itr_close(uint64_t handle) {
  if (handle != 0) CloseHandle(handle_of(handle));
}

uint32_t itr_session_of(uint32_t pid, uint32_t *session) {
  DWORD number = 0;
  uint32_t why = ProcessIdToSessionId(pid, &number) ? 0 : failure();
  *session = number;
  return why;
}

uint32_t itr_console_session(void) { return WTSGetActiveConsoleSessionId(); }

static DWORD WINAPI leave(void *given) {
  HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
  char sink[256];
  DWORD some = 0;
  (void)given;
  while (ReadFile(in, sink, sizeof sink, &some, NULL) && some > 0) {
  }
  ExitProcess(0);
}

uint32_t itr_leave_with_stdin(void) {
  HANDLE thread = CreateThread(NULL, 0, leave, NULL, 0, NULL);
  if (thread == NULL) return failure();
  CloseHandle(thread);
  return 0;
}

// Which port a switch of the desktop is told on. Windows' callback is given nothing of the caller's, and a process has one
// desktop that takes input.
static struct {
  HANDLE port, ready;
  uint64_t key;
  uint32_t what, why;
} desktop;

static void CALLBACK switched(HWINEVENTHOOK hook, DWORD event, HWND window, LONG object, LONG child, DWORD thread, DWORD time) {
  (void)hook, (void)event, (void)window, (void)object, (void)child, (void)thread, (void)time;
  PostQueuedCompletionStatus(desktop.port, desktop.what, (ULONG_PTR)desktop.key, NULL);
}

// The hook calls back while its thread waits for messages, of which it gets no others.
static DWORD WINAPI follow_desktop(void *given) {
  (void)given;
  HWINEVENTHOOK hook =
      SetWinEventHook(EVENT_SYSTEM_DESKTOPSWITCH, EVENT_SYSTEM_DESKTOPSWITCH, NULL, switched, 0, 0, WINEVENT_OUTOFCONTEXT);
  desktop.why = hook == NULL ? failure() : 0;
  SetEvent(desktop.ready);
  if (hook == NULL) return 0;
  MSG message;
  while (GetMessageW(&message, NULL, 0, 0) > 0) {
  }
  UnhookWinEvent(hook);
  return 0;
}

uint32_t itr_follow_desktop(uint64_t port, uint64_t key, uint32_t what) {
  if (desktop.ready != NULL) return ERROR_ALREADY_EXISTS;
  desktop.port = handle_of(port);
  desktop.key = key;
  desktop.what = what;
  desktop.ready = CreateEventW(NULL, TRUE, FALSE, NULL);
  if (desktop.ready == NULL) return failure();
  HANDLE thread = CreateThread(NULL, 0, follow_desktop, NULL, 0, NULL);
  if (thread == NULL) return failure();
  CloseHandle(thread);
  WaitForSingleObject(desktop.ready, INFINITE);
  return desktop.why;
}

uint32_t itr_desktop_name(ITR_ROOM(name)) {
  HDESK found = OpenInputDesktop(0, FALSE, DESKTOP_READOBJECTS);
  if (found == NULL) return failure();
  DWORD bytes = 0;
  uint32_t why = GetUserObjectInformationW(found, UOI_NAME, name, (DWORD)(name_units * sizeof *name), &bytes) ? 0 : failure();
  CloseDesktop(found);
  *used = why != 0 || bytes < sizeof *name ? 0 : (uint32_t)(bytes / sizeof *name) - 1;
  return why;
}
#endif
