// The process at the other end of the helper's pipe, which handles are put into.
#include "win.h"
#ifdef _WIN32

uint64_t cwin_peer_open(uint32_t pid, uint32_t *code) {
  DWORD own = 0, theirs = 0;
  *code = 0;
  HANDLE p = OpenProcess(PROCESS_DUP_HANDLE | PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (!p) {
    *code = GetLastError();
    return 0;
  }
  // The number was checked when the pipe was opened. Should the process have ended since and another have its number, that one
  // is of this session at least; the handle it is given is of a picture it may read anyway.
  if (!ProcessIdToSessionId(GetCurrentProcessId(), &own) || !ProcessIdToSessionId(pid, &theirs) || own != theirs) {
    *code = ERROR_ACCESS_DENIED;
    CloseHandle(p);
    return 0;
  }
  return (uint64_t)(uintptr_t)p;
}

uint64_t cwin_peer_give(uint64_t process, uint64_t handle, uint32_t *code) {
  HANDLE theirs = NULL;
  *code = 0;
  if (process && handle &&
      DuplicateHandle(GetCurrentProcess(), (HANDLE)(uintptr_t)handle, (HANDLE)(uintptr_t)process, &theirs, 0, FALSE,
                      DUPLICATE_SAME_ACCESS))
    return (uint64_t)(uintptr_t)theirs;
  *code = GetLastError();
  return 0;
}

void cwin_peer_close(uint64_t process) {
  if (process) CloseHandle((HANDLE)(uintptr_t)process);
}

#endif
