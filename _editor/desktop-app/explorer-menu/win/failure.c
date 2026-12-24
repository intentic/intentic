/* What Windows says of a refused call. */
#include "shim.h"

#include <oleauto.h>
#include <restrictederrorinfo.h>
#include <string.h>

static void begin(Failure *failure, const char *step, HRESULT code) {
    memset(failure, 0, offsetof(Failure, text));
    failure->code = code;
    strncpy_s(failure->step, sizeof failure->step, step, _TRUNCATE);
}

static void put(Failure *failure, const wchar_t *text, size_t units) {
    if (units > ARRAYSIZE(failure->text)) units = ARRAYSIZE(failure->text);
    memcpy(failure->text, text, units * sizeof *text);
    failure->units = (uint32_t)units;
}

static void system_text(Failure *failure, HRESULT code) {
    DWORD flags = FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS;
    HMODULE module = NULL;
    if (code & FACILITY_NT_BIT) {
        code ^= FACILITY_NT_BIT;
        flags |= FORMAT_MESSAGE_FROM_HMODULE;
        module = GetModuleHandleW(L"ntdll.dll");
    }
    wchar_t text[1024];
    put(failure, text, FormatMessageW(flags, module, (DWORD)code, 0, text, ARRAYSIZE(text), NULL));
}

/* The account a COM or WinRT call left on this thread, which names what was wrong rather than the kind of wrong it was.
 * Answers 0 when it left none. */
static int thread_text(Failure *failure) {
    IErrorInfo *info = NULL;
    if (GetErrorInfo(0, &info) != S_OK || !info) return 0;
    BSTR text = NULL;
    IRestrictedErrorInfo *restricted = NULL;
    if (SUCCEEDED(IErrorInfo_QueryInterface(info, &IID_IRestrictedErrorInfo, (void **)&restricted))) {
        BSTR description = NULL, sid = NULL;
        HRESULT code;
        IRestrictedErrorInfo_GetErrorDetails(restricted, &description, &code, &text, &sid);
        if (!SysStringLen(text)) {
            SysFreeString(text);
            text = description;
            description = NULL;
        }
        SysFreeString(description);
        SysFreeString(sid);
        IRestrictedErrorInfo_Release(restricted);
    }
    if (!SysStringLen(text)) {
        SysFreeString(text);
        text = NULL;
        IErrorInfo_GetDescription(info, &text);
    }
    put(failure, text ? text : L"", SysStringLen(text));
    SysFreeString(text);
    IErrorInfo_Release(info);
    return 1;
}

int refused(Failure *failure, const char *step, HRESULT code) {
    begin(failure, step, code);
    if (!thread_text(failure)) system_text(failure, code);
    return 0;
}

int refused_code(Failure *failure, const char *step, HRESULT code) {
    begin(failure, step, code);
    system_text(failure, code);
    return 0;
}

int refused_last(Failure *failure, const char *step) {
    return refused_code(failure, step, HRESULT_FROM_WIN32(GetLastError()));
}

int refused_bare(Failure *failure, const char *step, HRESULT code, const wchar_t *text, size_t units) {
    begin(failure, step, code);
    put(failure, text, units);
    failure->bare = 1;
    return 0;
}

uint32_t give(const wchar_t *text, size_t units, uint16_t *out, size_t room) {
    if (units <= room) memcpy(out, text, units * sizeof *text);
    return (uint32_t)units;
}
