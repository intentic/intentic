/* A program run as administrator: the call takes a structure of pointers, which is C's to fill. */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shellapi.h>
#include <stdint.h>

/* Runs `program` hidden behind Windows' one prompt, and waits for its end. Answers 0 with its exit code in `code`, the
   Windows error when it did not start, or 0xffffffff when how it ended could not be read. */
uint32_t ic_run_elevated(const uint16_t *program, const uint16_t *parameters, uint32_t *code) {
    SHELLEXECUTEINFOW ask = {
        .cbSize = sizeof ask,
        .fMask = SEE_MASK_NOCLOSEPROCESS,
        .lpVerb = L"runas",
        .lpFile = (const WCHAR *)program,
        .lpParameters = (const WCHAR *)parameters,
        .nShow = SW_HIDE,
    };
    if (!ShellExecuteExW(&ask)) {
        DWORD error = GetLastError();
        return error ? error : ERROR_GEN_FAILURE;
    }
    DWORD ended = 1;
    BOOL read = ask.hProcess && WaitForSingleObject(ask.hProcess, INFINITE) == WAIT_OBJECT_0 && GetExitCodeProcess(ask.hProcess, &ended);
    if (ask.hProcess) CloseHandle(ask.hProcess);
    *code = ended;
    return read ? 0 : 0xffffffffu;
}
