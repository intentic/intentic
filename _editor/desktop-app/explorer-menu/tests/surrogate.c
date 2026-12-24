/* Loads the DLL as Explorer's surrogate does, asks its objects everything Explorer asks and some of what a careless caller
 * might, and prints each answer. run.sh compares them with surrogate.txt.
 *
 *   surrogate.exe <the DLL, in a folder with app.c's program as intentic-desktop.exe> */
#define COBJMACROS
#include <windows.h>
#include <initguid.h>
#include <float.h>
#include <shlobj.h>
#include <shlwapi.h>
#include <shobjidl.h>
#include <stdio.h>

DEFINE_GUID(OURS, 0x36429087, 0x24a5, 0x49c9, 0x89, 0x2f, 0x91, 0xdb, 0x79, 0xa6, 0x41, 0x96);
DEFINE_GUID(OTHER, 0x36429087, 0x24a5, 0x49c9, 0x89, 0x2f, 0x91, 0xdb, 0x79, 0xa6, 0x41, 0x97);

typedef HRESULT(STDAPICALLTYPE *GetClass)(REFCLSID, REFIID, void **);
typedef HRESULT(STDAPICALLTYPE *CanUnload)(void);

static GetClass get_class;
static CanUnload can_unload;
static wchar_t started[MAX_PATH];

#define SAY(...) (printf(__VA_ARGS__), fflush(stdout))

/* A call that a fault may end, as a caller's mistake does to a DLL that does not look. */
#define TRY(what, call) \
    __try { SAY("%s: %08lx\n", what, (long)(call)); } \
    __except (EXCEPTION_EXECUTE_HANDLER) { SAY("%s: the DLL faulted\n", what); }

/* --- items picked ------------------------------------------------------------------------------------------------- */

typedef struct {
    IShellItem item;
    volatile LONG count;
    const wchar_t *path; /* NULL: the item has none */
} Item;

typedef struct {
    IShellItemArray array;
    volatile LONG count;
    int items;
    Item *item;
    int broken; /* the index whose GetItemAt fails, or -1 */
    HRESULT uncounted;
} Picked;

static HRESULT STDMETHODCALLTYPE item_query(IShellItem *self, REFIID iid, void **out) {
    if (!IsEqualIID(iid, &IID_IUnknown) && !IsEqualIID(iid, &IID_IShellItem)) return *out = NULL, E_NOINTERFACE;
    IShellItem_AddRef(self);
    *out = self;
    return S_OK;
}
static ULONG STDMETHODCALLTYPE item_add(IShellItem *self) { return InterlockedIncrement(&((Item *)self)->count); }
static ULONG STDMETHODCALLTYPE item_release(IShellItem *self) { return InterlockedDecrement(&((Item *)self)->count); }
static HRESULT STDMETHODCALLTYPE item_bind(IShellItem *self, IBindCtx *c, REFGUID b, REFIID i, void **o) {
    (void)self, (void)c, (void)b, (void)i, (void)o;
    return E_NOTIMPL;
}
static HRESULT STDMETHODCALLTYPE item_parent(IShellItem *self, IShellItem **out) { return (void)self, (void)out, E_NOTIMPL; }
static HRESULT STDMETHODCALLTYPE item_name(IShellItem *self, SIGDN kind, LPWSTR *out) {
    Item *item = (Item *)self;
    *out = NULL;
    if (kind != SIGDN_FILESYSPATH || !item->path) return E_INVALIDARG;
    return SHStrDupW(item->path, out);
}
static HRESULT STDMETHODCALLTYPE item_attributes(IShellItem *self, SFGAOF m, SFGAOF *o) { return (void)self, (void)m, (void)o, E_NOTIMPL; }
static HRESULT STDMETHODCALLTYPE item_compare(IShellItem *self, IShellItem *x, SICHINTF h, int *o) {
    (void)self, (void)x, (void)h, (void)o;
    return E_NOTIMPL;
}
static IShellItemVtbl item_vtable = {item_query, item_add, item_release, item_bind, item_parent, item_name, item_attributes, item_compare};

static HRESULT STDMETHODCALLTYPE array_query(IShellItemArray *self, REFIID iid, void **out) {
    if (!IsEqualIID(iid, &IID_IUnknown) && !IsEqualIID(iid, &IID_IShellItemArray)) return *out = NULL, E_NOINTERFACE;
    IShellItemArray_AddRef(self);
    *out = self;
    return S_OK;
}
static ULONG STDMETHODCALLTYPE array_add(IShellItemArray *self) { return InterlockedIncrement(&((Picked *)self)->count); }
static ULONG STDMETHODCALLTYPE array_release(IShellItemArray *self) { return InterlockedDecrement(&((Picked *)self)->count); }
static HRESULT STDMETHODCALLTYPE array_bind(IShellItemArray *s, IBindCtx *c, REFGUID b, REFIID i, void **o) {
    (void)s, (void)c, (void)b, (void)i, (void)o;
    return E_NOTIMPL;
}
static HRESULT STDMETHODCALLTYPE array_store(IShellItemArray *s, GETPROPERTYSTOREFLAGS f, REFIID i, void **o) {
    (void)s, (void)f, (void)i, (void)o;
    return E_NOTIMPL;
}
static HRESULT STDMETHODCALLTYPE array_descriptions(IShellItemArray *s, REFPROPERTYKEY k, REFIID i, void **o) {
    (void)s, (void)k, (void)i, (void)o;
    return E_NOTIMPL;
}
static HRESULT STDMETHODCALLTYPE array_attributes(IShellItemArray *s, SIATTRIBFLAGS f, SFGAOF m, SFGAOF *o) {
    (void)s, (void)f, (void)m, (void)o;
    return E_NOTIMPL;
}
static HRESULT STDMETHODCALLTYPE array_count(IShellItemArray *self, DWORD *out) {
    Picked *picked = (Picked *)self;
    *out = picked->items;
    return picked->uncounted;
}
static HRESULT STDMETHODCALLTYPE array_at(IShellItemArray *self, DWORD at, IShellItem **out) {
    Picked *picked = (Picked *)self;
    *out = NULL;
    if ((int)at == picked->broken) return E_OUTOFMEMORY;
    if ((int)at >= picked->items) return E_INVALIDARG;
    *out = &picked->item[at].item;
    item_add(*out);
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE array_all(IShellItemArray *s, IEnumShellItems **o) { return (void)s, (void)o, E_NOTIMPL; }
static IShellItemArrayVtbl array_vtable = {array_query, array_add, array_release, array_bind, array_store,
                                           array_descriptions, array_attributes, array_count, array_at, array_all};

static int by_text(const void *one, const void *other) { return wcscmp(*(wchar_t *const *)one, *(wchar_t *const *)other); }

/* Prints what the app said of being started, once it was started `times` times, and forgets it. Two launches say it in
 * either order, so it is printed in the order of the text. */
static void show_started(int times) {
    static wchar_t text[20000];
    wchar_t *each[8];
    int seen = 0;
    for (int tries = 0; tries < 200; tries++) {
        DWORD size = 0;
        HANDLE file = CreateFileW(started, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_EXISTING, 0, NULL);
        if (file != INVALID_HANDLE_VALUE) {
            ReadFile(file, text, sizeof text - 2, &size, NULL);
            CloseHandle(file);
        }
        text[size / 2] = 0;
        seen = 0;
        for (wchar_t *at = text; *at && seen < 8; at++) {
            if (*at == L'\x1e') each[seen++] = at + 1;
        }
        if (seen >= times) break;
        Sleep(50);
    }
    /* One that should not have started is given the time to say so. */
    if (!times) Sleep(300);
    for (int i = 0; i < seen; i++) each[i][-1] = 0;
    qsort(each, seen, sizeof *each, by_text);
    for (int i = 0; i < seen; i++) {
        static char utf8[60000];
        WideCharToMultiByte(CP_UTF8, 0, each[i], -1, utf8, sizeof utf8, NULL, NULL);
        SAY("%s", utf8);
    }
    if (!seen) SAY("  nothing started\n");
    DeleteFileW(started);
}

static void invoke(IExplorerCommand *command, const char *what, Item *items, int count, int broken, HRESULT uncounted, int times) {
    Picked picked = {{&array_vtable}, 1, count, items, broken, uncounted};
    for (int i = 0; i < count; i++) items[i].item.lpVtbl = &item_vtable, items[i].count = 1;
    SAY("invoke, %s: %08lx\n", what, (long)IExplorerCommand_Invoke(command, &picked.array, NULL));
    show_started(times);
    int let_go = picked.count == 1;
    for (int i = 0; i < count; i++) let_go &= items[i].count == 1;
    if (!let_go) SAY("  the items were not let go of\n");
}

/* --- the objects --------------------------------------------------------------------------------------------------- */

static void ask(IUnknown *object, const char *name, REFIID iid) {
    void *out = (void *)1;
    HRESULT code = IUnknown_QueryInterface(object, iid, &out);
    SAY("  %s: %08lx%s\n", name, (long)code, SUCCEEDED(code) ? (out ? "" : " and NULL") : (out ? " and a pointer" : ""));
    if (SUCCEEDED(code) && out) IUnknown_Release((IUnknown *)out);
}

static void interfaces(IUnknown *object, const char *what, REFIID own) {
    SAY("%s\n", what);
    ask(object, "IUnknown", &IID_IUnknown);
    ask(object, "its own", own);
    ask(object, "IAgileObject", &IID_IAgileObject);
    ask(object, "IMarshal", &IID_IMarshal);
    ask(object, "IDispatch", &IID_IDispatch);
    ask(object, "IExplorerCommandState", &IID_IExplorerCommandState);
    IUnknown *one = NULL, *two = NULL, *own_way = NULL;
    IUnknown_QueryInterface(object, &IID_IUnknown, (void **)&one);
    IUnknown_QueryInterface(object, own, (void **)&own_way);
    IUnknown_QueryInterface(own_way, &IID_IUnknown, (void **)&two);
    SAY("  one identity: %s\n", one == two ? "yes" : "no");
    IUnknown_Release(one), IUnknown_Release(two), IUnknown_Release(own_way);
    ULONG up = IUnknown_AddRef(object), down = IUnknown_Release(object);
    SAY("  counts: %lu, %lu\n", up, down);
}

static void text(const char *what, HRESULT code, LPWSTR text) {
    char utf8[1024] = "";
    if (SUCCEEDED(code) && text) WideCharToMultiByte(CP_UTF8, 0, text, -1, utf8, sizeof utf8, NULL, NULL);
    SAY("%s: %08lx %s\n", what, (long)code, utf8);
    if (SUCCEEDED(code)) CoTaskMemFree(text);
}

static void walk(IExplorerCommand *command) {
    LPWSTR said = NULL;
    HRESULT code = IExplorerCommand_GetTitle(command, NULL, &said);
    text("title", code, said);
    said = NULL;
    code = IExplorerCommand_GetIcon(command, NULL, &said);
    text("icon", code, said);
    said = NULL;
    code = IExplorerCommand_GetToolTip(command, NULL, &said);
    text("tooltip", code, said);
    GUID name = {0};
    SAY("name: %08lx", (long)IExplorerCommand_GetCanonicalName(command, &name));
    SAY(" %s\n", IsEqualGUID(&name, &OURS) ? "the class" : "something else");
    EXPCMDSTATE state = 99;
    SAY("state: %08lx", (long)IExplorerCommand_GetState(command, NULL, FALSE, &state));
    SAY(" %lu\n", (unsigned long)state);
    EXPCMDFLAGS flags = 99;
    SAY("flags: %08lx", (long)IExplorerCommand_GetFlags(command, &flags));
    SAY(" %lu\n", (unsigned long)flags);
    IEnumExplorerCommand *children = NULL;
    SAY("children: %08lx", (long)IExplorerCommand_EnumSubCommands(command, &children));
    SAY(" %s\n", children ? "some" : "none");
}

static void careless(IClassFactory *factory, IExplorerCommand *command) {
    void *out = (void *)1;
    TRY("class object, no place for it", get_class(&OURS, &IID_IUnknown, NULL));
    TRY("class object, no class", get_class(NULL, &IID_IUnknown, &out));
    TRY("class object, no interface", get_class(&OURS, NULL, &out));
    TRY("create, no place for it", IClassFactory_CreateInstance(factory, NULL, &IID_IUnknown, NULL));
    TRY("create, no interface", IClassFactory_CreateInstance(factory, NULL, NULL, &out));
    TRY("query, no place for it", IExplorerCommand_QueryInterface(command, &IID_IUnknown, NULL));
    TRY("title, no place for it", IExplorerCommand_GetTitle(command, NULL, NULL));
    TRY("icon, no place for it", IExplorerCommand_GetIcon(command, NULL, NULL));
    TRY("tooltip, no place for it", IExplorerCommand_GetToolTip(command, NULL, NULL));
    TRY("name, no place for it", IExplorerCommand_GetCanonicalName(command, NULL));
    TRY("state, no place for it", IExplorerCommand_GetState(command, NULL, TRUE, NULL));
    TRY("flags, no place for it", IExplorerCommand_GetFlags(command, NULL));
    TRY("children, no place for them", IExplorerCommand_EnumSubCommands(command, NULL));
    TRY("invoke, nothing at all", IExplorerCommand_Invoke(command, NULL, NULL));
}

/* --- threads ------------------------------------------------------------------------------------------------------- */

static volatile LONG wrong;

static DWORD WINAPI busy(void *shared) {
    CoInitializeEx(NULL, COINIT_MULTITHREADED);
    Item nowhere = {{&item_vtable}, 1, NULL};
    Picked picked = {{&array_vtable}, 1, 1, &nowhere, -1, S_OK};
    for (int i = 0; i < 200; i++) {
        IClassFactory *factory = NULL;
        IExplorerCommand *command = NULL;
        LPWSTR title = NULL, icon = NULL;
        if (FAILED(get_class(&OURS, &IID_IClassFactory, (void **)&factory))) InterlockedIncrement(&wrong);
        else {
            if (FAILED(IClassFactory_CreateInstance(factory, NULL, &IID_IExplorerCommand, (void **)&command))) InterlockedIncrement(&wrong);
            IClassFactory_Release(factory);
        }
        IExplorerCommand *both[] = {command, shared};
        for (int k = 0; k < 2; k++) {
            if (!both[k]) continue;
            if (FAILED(IExplorerCommand_GetTitle(both[k], NULL, &title)) || wcscmp(title, L"Open with Intentic")) InterlockedIncrement(&wrong);
            if (FAILED(IExplorerCommand_GetIcon(both[k], NULL, &icon)) || !wcsstr(icon, L"\\intentic-desktop.exe,0")) InterlockedIncrement(&wrong);
            if (IExplorerCommand_Invoke(both[k], &picked.array, NULL) != S_OK) InterlockedIncrement(&wrong);
            CoTaskMemFree(title), CoTaskMemFree(icon);
        }
        if (command && IExplorerCommand_Release(command)) InterlockedIncrement(&wrong);
    }
    if (picked.count != 1 || nowhere.count != 1) InterlockedIncrement(&wrong);
    CoUninitialize();
    return 0;
}

static HANDLE ready, unloaded;

/* A thread the DLL ran on and that ends after the DLL was let go of. What the DLL asked to be told at a thread's end has
 * to be there still. */
static DWORD WINAPI outlives(void *nothing) {
    busy(nothing);
    SetEvent(ready);
    WaitForSingleObject(unloaded, INFINITE);
    return 0;
}

static DWORD WINAPI from_stream(void *stream) {
    CoInitializeEx(NULL, COINIT_MULTITHREADED);
    IExplorerCommand *command = NULL;
    LPWSTR said = NULL;
    HRESULT code = CoGetInterfaceAndReleaseStream(stream, &IID_IExplorerCommand, (void **)&command);
    if (SUCCEEDED(code)) code = IExplorerCommand_GetTitle(command, NULL, &said);
    text("title, asked from another apartment", code, said);
    if (command) IExplorerCommand_Release(command);
    CoUninitialize();
    return 0;
}

static void wait_for(HANDLE thread) {
    /* An apartment that waits has to answer the calls made into it. */
    while (MsgWaitForMultipleObjects(1, &thread, FALSE, INFINITE, QS_ALLINPUT) != WAIT_OBJECT_0) {
        MSG message;
        while (PeekMessageW(&message, NULL, 0, 0, PM_REMOVE)) DispatchMessageW(&message);
    }
    CloseHandle(thread);
}

/* --- the process around the DLL ------------------------------------------------------------------------------------- */

typedef struct {
    UINT error_mode, thread_error_mode, input_page, output_page, control;
    LPTOP_LEVEL_EXCEPTION_FILTER filter;
    wchar_t folder[MAX_PATH];
} Process;

static LONG WINAPI own_filter(EXCEPTION_POINTERS *what) { return (void)what, EXCEPTION_CONTINUE_SEARCH; }

static void look(Process *process) {
    memset(process, 0, sizeof *process);
    process->error_mode = GetErrorMode();
    process->thread_error_mode = GetThreadErrorMode();
    process->input_page = GetConsoleCP();
    process->output_page = GetConsoleOutputCP();
    _controlfp_s(&process->control, 0, 0);
    process->filter = SetUnhandledExceptionFilter(own_filter);
    SetUnhandledExceptionFilter(process->filter);
    GetCurrentDirectoryW(MAX_PATH, process->folder);
}

int wmain(int count, wchar_t **words) {
    if (count < 2) return 2;
    CoInitializeEx(NULL, COINIT_APARTMENTTHREADED);
    SetUnhandledExceptionFilter(own_filter);
    SECURITY_ATTRIBUTES inheritable = {sizeof inheritable, NULL, TRUE};
    wchar_t number[32];
    swprintf_s(number, 32, L"%llu", (unsigned long long)CreateEventW(&inheritable, TRUE, FALSE, NULL));
    SetEnvironmentVariableW(L"INHERITABLE", number);
    wcscpy_s(started, MAX_PATH, words[1]);
    wcscpy_s(wcsrchr(started, L'\\'), 16, L"\\started.txt");
    DeleteFileW(started);

    Process before, after;
    look(&before);
    HMODULE dll = LoadLibraryW(words[1]);
    if (!dll) return SAY("LoadLibrary: %lu\n", GetLastError()), 1;
    get_class = (GetClass)(void *)GetProcAddress(dll, "DllGetClassObject");
    can_unload = (CanUnload)(void *)GetProcAddress(dll, "DllCanUnloadNow");
    static const char *names[] = {"DllGetClassObject", "DllCanUnloadNow",       "DllInstall",
                                  "DllRegisterServer", "DllUnregisterServer", "TrustSignerW"};
    for (int i = 0; i < 6; i++) {
        if (!GetProcAddress(dll, names[i])) SAY("%s is missing\n", names[i]);
    }

    void *none = (void *)1;
    SAY("another class: %08lx\n", (long)get_class(&OTHER, &IID_IClassFactory, &none));
    none = (void *)1;
    HRESULT refused = get_class(&OURS, &IID_IDispatch, &none);
    SAY("the class as something it is not: %08lx%s\n", (long)refused, none ? " and a pointer" : "");
    SAY("nothing held: %08lx\n", (long)can_unload());
    IClassFactory *factory = NULL;
    SAY("the class: %08lx\n", (long)get_class(&OURS, &IID_IClassFactory, (void **)&factory));
    SAY("the factory held: %08lx\n", (long)can_unload());
    interfaces((IUnknown *)factory, "the factory's interfaces", &IID_IClassFactory);

    IExplorerCommand *command = NULL;
    none = (void *)1;
    HRESULT code = IClassFactory_CreateInstance(factory, (IUnknown *)factory, &IID_IUnknown, &none);
    SAY("create, as part of another object: %08lx%s\n", (long)code, none ? " and a pointer" : "");
    none = (void *)1;
    code = IClassFactory_CreateInstance(factory, NULL, &IID_IDispatch, &none);
    SAY("create, as something it is not: %08lx%s\n", (long)code, none ? " and a pointer" : "");
    SAY("create: %08lx\n", (long)IClassFactory_CreateInstance(factory, NULL, &IID_IExplorerCommand, (void **)&command));
    interfaces((IUnknown *)command, "the command's interfaces", &IID_IExplorerCommand);
    walk(command);

    Item several[] = {{.path = L"C:\\a.txt"}, {.path = L"C:\\Moje dokumenty\\za\x017c\x00f3\x0142\x0107 \xd83d\xdca9.md"}, {.path = NULL},
                      {.path = L"E:\\"}, {.path = L"C:\\with space\\"}};
    invoke(command, "several items", several, 5, -1, S_OK, 1);
    invoke(command, "one folder", several, 1, -1, S_OK, 1);
    invoke(command, "no items", several, 0, -1, S_OK, 0);
    Item nowhere[] = {{.path = NULL}, {.path = NULL}};
    invoke(command, "items with no path", nowhere, 2, -1, S_OK, 0);
    invoke(command, "one item that cannot be had", several, 5, 3, S_OK, 0);
    invoke(command, "items that cannot be counted", several, 5, -1, E_FAIL, 0);
    Item half[] = {{.path = L"C:\\half \xd83d.txt"}, {.path = L"C:\\a.txt"}};
    invoke(command, "a name with half a surrogate pair", half, 2, -1, S_OK, 1);
    static Item many[1500];
    static wchar_t paths[1500][64];
    for (int i = 0; i < 1500; i++) swprintf_s(paths[i], 64, L"C:\\some folder\\document %04d.txt", i), many[i] = (Item){.path = paths[i]};
    invoke(command, "more than one command line holds", many, 1500, -1, S_OK, 2);

    IShellItem *folder = NULL;
    IShellItemArray *real = NULL;
    code = SHCreateItemFromParsingName(L"C:\\windows", NULL, &IID_IShellItem, (void **)&folder);
    if (SUCCEEDED(code)) code = SHCreateShellItemArrayFromShellItem(folder, &IID_IShellItemArray, (void **)&real);
    if (SUCCEEDED(code)) {
        SAY("invoke, the shell's own item: %08lx\n", (long)IExplorerCommand_Invoke(command, real, NULL));
        show_started(1);
        IShellItemArray_Release(real);
    }
    if (folder) IShellItem_Release(folder);

    careless(factory, command);

    HANDLE threads[8];
    for (int i = 0; i < 8; i++) threads[i] = CreateThread(NULL, 0, busy, command, 0, NULL);
    for (int i = 0; i < 8; i++) wait_for(threads[i]);
    SAY("wrong answers on 8 threads: %ld\n", wrong);
    IStream *stream = NULL;
    SAY("marshal: %08lx\n", (long)CoMarshalInterThreadInterfaceInStream(&IID_IExplorerCommand, (IUnknown *)command, &stream));
    if (stream) wait_for(CreateThread(NULL, 0, from_stream, stream, 0, NULL));

    SAY("lock: %08lx\n", (long)IClassFactory_LockServer(factory, TRUE));
    SAY("the command's count, let go: %lu\n", IExplorerCommand_Release(command));
    SAY("the factory's count, let go: %lu\n", IClassFactory_Release(factory));
    SAY("the lock held: %08lx\n", (long)can_unload());
    IClassFactory *again = NULL;
    get_class(&OURS, &IID_IClassFactory, (void **)&again);
    SAY("unlock: %08lx\n", (long)IClassFactory_LockServer(again, FALSE));
    IClassFactory_Release(again);
    SAY("nothing held: %08lx\n", (long)can_unload());

    look(&after);
    SAY("the process is as it was: %s\n", memcmp(&before, &after, sizeof before) ? "no" : "yes");
    ready = CreateEventW(NULL, FALSE, FALSE, NULL), unloaded = CreateEventW(NULL, FALSE, FALSE, NULL);
    HANDLE outliving = CreateThread(NULL, 0, outlives, NULL, 0, NULL);
    WaitForSingleObject(ready, INFINITE);
    SAY("unload: %s\n", FreeLibrary(dll) ? "yes" : "no");
    SAY("still there: %s\n", GetModuleHandleW(words[1]) ? "yes" : "no");
    SetEvent(unloaded);
    WaitForSingleObject(outliving, INFINITE);
    CoUninitialize();
    SAY("a thread that outlived it ended, and this one does now\n");
    return 0;
}
