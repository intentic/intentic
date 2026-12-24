/* Stands in for intentic-desktop.exe: says how it was started, in `started.txt` beside itself. */
#include <windows.h>
#include <shellapi.h>
#include <stdio.h>

int wmain(void) {
    static wchar_t text[70000];
    wchar_t path[MAX_PATH];
    int count;
    wchar_t **words = CommandLineToArgvW(GetCommandLineW(), &count);
    int used = 0;
    /* A handle surrogate.c left inheritable, which no program it starts has any business with. */
    wchar_t handle[32];
    DWORD flags;
    BOOL given = GetEnvironmentVariableW(L"INHERITABLE", handle, 32) && GetHandleInformation((HANDLE)_wcstoui64(handle, NULL, 10), &flags);
    used += swprintf_s(text + used, 70000 - used, L"\x1e  %d word(s), %ls handle of the host's\n", count - 1, given ? L"with a" : L"no");
    if (lstrlenW(GetCommandLineW()) < 400) {
        used += swprintf_s(text + used, 70000 - used, L"    line: %ls\n", GetCommandLineW());
        for (int i = 1; i < count; i++) used += swprintf_s(text + used, 70000 - used, L"    word: %ls\n", words[i]);
    } else {
        used += swprintf_s(text + used, 70000 - used, L"    first: %ls\n    last: %ls\n", words[1], words[count - 1]);
    }
    GetModuleFileNameW(NULL, path, MAX_PATH);
    wcscpy_s(wcsrchr(path, L'\\'), 16, L"\\started.txt");
    HANDLE file = CreateFileW(path, FILE_APPEND_DATA, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_ALWAYS, 0, NULL);
    DWORD written;
    WriteFile(file, text, used * sizeof *text, &written, NULL);
    CloseHandle(file);
    return 0;
}
