/* The menu entry as COM sees it, and the functions this DLL exports.
 *
 * Explorer never loads this DLL: its COM surrogate (dllhost.exe) does, for an object of the class the package names, and
 * asks that object for a title, an icon and a state, and to be invoked. The objects here hold nothing but their counts;
 * every answer is src/menu.blood's. */
#include "shim.h"

#include <initguid.h>
#include <shlobj_core.h>
#include <shobjidl_core.h>

/* The class the package's manifest names (AppxManifest.xml `com:Class` and every `desktop5:Verb`). */
DEFINE_GUID(CLSID_OpenWithIntentic, 0x36429087, 0x24a5, 0x49c9, 0x89, 0x2f, 0x91, 0xdb, 0x79, 0xa6, 0x41, 0x96);

/* Everything outside holds of this DLL: each object, and each lock on the factory. */
static volatile LONG held;

/* Once Blood has run on a thread, Windows calls its clean-up when that thread ends, so the code has to be there for as
 * long as there are threads: until the process ends. A DLL unloaded before that crashes its host at the next thread's
 * end. The surrogate and regsvr32 both end soon after they let go of this DLL. */
static HRESULT stay_loaded(void) {
    HMODULE self;
    DWORD how = GET_MODULE_HANDLE_EX_FLAG_PIN | GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS;
    return GetModuleHandleExW(how, (LPCWSTR)&held, &self) ? S_OK : HRESULT_FROM_WIN32(GetLastError());
}

/* What a call into Blood answered, once it is known to have answered. A trap leaves zero, which COM reads as success. */
static HRESULT answered(HRESULT answer) {
    if (!blood_cdylib_last_trap()) return answer;
    const char *said = blood_last_trap_msg();
    char copy[1024];
    strncpy_s(copy, sizeof copy, said ? said : "", _TRUNCATE);
    intentic_menu_trapped((const uint8_t *)copy, strlen(copy));
    return E_UNEXPECTED;
}

/* --- the objects ------------------------------------------------------------------------------------------------- */

/* One allocation per object: its vtable, its count, and the marshaler that lets any apartment call it directly, which is
 * right for an object that keeps nothing. */
typedef struct {
    union {
        IUnknown unknown;
        IExplorerCommand command;
        IClassFactory factory;
    } as;
    const IID *iid;
    volatile LONG count;
    IUnknown *marshaler;
} Object;

static HRESULT make(void *vtable, const IID *iid, REFIID asked, void **out) {
    Object *object = CoTaskMemAlloc(sizeof *object);
    if (!object) return E_OUTOFMEMORY;
    object->as.unknown.lpVtbl = vtable;
    object->iid = iid;
    object->count = 1;
    object->marshaler = NULL;
    InterlockedIncrement(&held);
    HRESULT made = CoCreateFreeThreadedMarshaler(&object->as.unknown, &object->marshaler);
    if (SUCCEEDED(made)) made = IUnknown_QueryInterface(&object->as.unknown, asked, out);
    IUnknown_Release(&object->as.unknown);
    return made;
}

static HRESULT query(Object *self, REFIID asked, void **out) {
    if (!out) return E_POINTER;
    *out = NULL;
    if (!asked) return E_POINTER;
    if (IsEqualIID(asked, &IID_IMarshal)) return IUnknown_QueryInterface(self->marshaler, asked, out);
    if (!IsEqualIID(asked, &IID_IUnknown) && !IsEqualIID(asked, &IID_IAgileObject) && !IsEqualIID(asked, self->iid)) {
        return E_NOINTERFACE;
    }
    InterlockedIncrement(&self->count);
    *out = self;
    return S_OK;
}

static ULONG add(Object *self) { return (ULONG)InterlockedIncrement(&self->count); }

static ULONG release(Object *self) {
    LONG left = InterlockedDecrement(&self->count);
    if (left) return (ULONG)left;
    if (self->marshaler) IUnknown_Release(self->marshaler);
    CoTaskMemFree(self);
    InterlockedDecrement(&held);
    return 0;
}

/* --- the command ------------------------------------------------------------------------------------------------- */

static HRESULT STDMETHODCALLTYPE command_query(IExplorerCommand *self, REFIID iid, void **out) {
    return query((Object *)self, iid, out);
}
static ULONG STDMETHODCALLTYPE command_add(IExplorerCommand *self) { return add((Object *)self); }
static ULONG STDMETHODCALLTYPE command_release(IExplorerCommand *self) { return release((Object *)self); }

/* The text `ask` writes, in memory the caller frees. No text is E_NOTIMPL: the menu then does without. */
static HRESULT text_of(uint32_t (*ask)(uint16_t *, size_t), LPWSTR *out) {
    if (!out) return E_POINTER;
    *out = NULL;
    size_t room = 512;
    for (;;) {
        uint16_t *text = CoTaskMemAlloc((room + 1) * sizeof *text);
        if (!text) return E_OUTOFMEMORY;
        uint32_t units = ask(text, room);
        HRESULT code = answered(units ? S_OK : E_NOTIMPL);
        if (SUCCEEDED(code) && units <= room) {
            text[units] = 0;
            *out = (LPWSTR)text;
            return S_OK;
        }
        CoTaskMemFree(text);
        if (FAILED(code)) return code;
        room = units;
    }
}

static HRESULT STDMETHODCALLTYPE command_title(IExplorerCommand *self, IShellItemArray *items, LPWSTR *out) {
    (void)self, (void)items;
    return text_of(intentic_menu_title, out);
}

static HRESULT STDMETHODCALLTYPE command_icon(IExplorerCommand *self, IShellItemArray *items, LPWSTR *out) {
    (void)self, (void)items;
    return text_of(intentic_menu_icon, out);
}

static HRESULT STDMETHODCALLTYPE command_tooltip(IExplorerCommand *self, IShellItemArray *items, LPWSTR *out) {
    (void)self, (void)items;
    if (!out) return E_POINTER;
    *out = NULL;
    return E_NOTIMPL;
}

static HRESULT STDMETHODCALLTYPE command_name(IExplorerCommand *self, GUID *out) {
    (void)self;
    if (!out) return E_POINTER;
    *out = CLSID_OpenWithIntentic;
    return S_OK;
}

static HRESULT STDMETHODCALLTYPE command_state(IExplorerCommand *self, IShellItemArray *items, BOOL slow, EXPCMDSTATE *out) {
    (void)self, (void)items, (void)slow;
    if (!out) return E_POINTER;
    *out = ECS_ENABLED;
    return S_OK;
}

static HRESULT STDMETHODCALLTYPE command_invoke(IExplorerCommand *self, IShellItemArray *items, IBindCtx *context) {
    (void)self, (void)context;
    if (!items) return E_POINTER;
    return answered((HRESULT)intentic_menu_open((uint64_t)(uintptr_t)items));
}

static HRESULT STDMETHODCALLTYPE command_flags(IExplorerCommand *self, EXPCMDFLAGS *out) {
    (void)self;
    if (!out) return E_POINTER;
    *out = ECF_DEFAULT;
    return S_OK;
}

static HRESULT STDMETHODCALLTYPE command_children(IExplorerCommand *self, IEnumExplorerCommand **out) {
    (void)self;
    if (!out) return E_POINTER;
    *out = NULL;
    return E_NOTIMPL;
}

static IExplorerCommandVtbl command_vtable = {
    .QueryInterface = command_query,
    .AddRef = command_add,
    .Release = command_release,
    .GetTitle = command_title,
    .GetIcon = command_icon,
    .GetToolTip = command_tooltip,
    .GetCanonicalName = command_name,
    .GetState = command_state,
    .Invoke = command_invoke,
    .GetFlags = command_flags,
    .EnumSubCommands = command_children,
};

/* --- the class factory ------------------------------------------------------------------------------------------- */

static HRESULT STDMETHODCALLTYPE factory_query(IClassFactory *self, REFIID iid, void **out) {
    return query((Object *)self, iid, out);
}
static ULONG STDMETHODCALLTYPE factory_add(IClassFactory *self) { return add((Object *)self); }
static ULONG STDMETHODCALLTYPE factory_release(IClassFactory *self) { return release((Object *)self); }

static HRESULT STDMETHODCALLTYPE factory_create(IClassFactory *self, IUnknown *outer, REFIID iid, void **out) {
    (void)self;
    if (!out) return E_POINTER;
    *out = NULL;
    if (!iid) return E_POINTER;
    if (outer) return CLASS_E_NOAGGREGATION;
    return make(&command_vtable, &IID_IExplorerCommand, iid, out);
}

static HRESULT STDMETHODCALLTYPE factory_lock(IClassFactory *self, BOOL lock) {
    (void)self;
    if (lock) InterlockedIncrement(&held);
    else InterlockedDecrement(&held);
    return S_OK;
}

static IClassFactoryVtbl factory_vtable = {
    .QueryInterface = factory_query,
    .AddRef = factory_add,
    .Release = factory_release,
    .CreateInstance = factory_create,
    .LockServer = factory_lock,
};

/* --- what src/menu.blood asks of the items picked ---------------------------------------------------------------- */

int32_t intentic_menu_picked(uint64_t items, uint32_t *count) {
    DWORD found = 0;
    HRESULT code = IShellItemArray_GetCount((IShellItemArray *)(uintptr_t)items, &found);
    *count = found;
    return code;
}

/* The path of item `at`, `units` long. S_FALSE when it has none on this disk: a library, a phone. */
int32_t intentic_menu_picked_path(uint64_t items, uint32_t at, uint16_t *out, size_t room, uint32_t *units) {
    *units = 0;
    IShellItem *item = NULL;
    HRESULT code = IShellItemArray_GetItemAt((IShellItemArray *)(uintptr_t)items, at, &item);
    if (FAILED(code)) return code;
    LPWSTR path = NULL;
    code = IShellItem_GetDisplayName(item, SIGDN_FILESYSPATH, &path);
    IShellItem_Release(item);
    if (FAILED(code) || !path) return S_FALSE;
    *units = give(path, wcslen(path), out, room);
    CoTaskMemFree(path);
    return S_OK;
}

/* Starts `program` with `line`, which Windows may write to. It gets no handle of this process's. */
int32_t intentic_menu_start(const uint16_t *program, uint16_t *line) {
    STARTUPINFOW start = {.cb = sizeof start};
    PROCESS_INFORMATION started;
    if (!CreateProcessW((LPCWSTR)program, (LPWSTR)line, NULL, NULL, FALSE, 0, NULL, NULL, &start, &started)) {
        return HRESULT_FROM_WIN32(GetLastError());
    }
    CloseHandle(started.hThread);
    CloseHandle(started.hProcess);
    return S_OK;
}

EXTERN_C IMAGE_DOS_HEADER __ImageBase;

/* This DLL's own path, whole or not at all. */
uint32_t intentic_menu_dll(uint16_t *out, size_t room) {
    DWORD units = GetModuleFileNameW((HMODULE)&__ImageBase, (LPWSTR)out, (DWORD)room);
    return units < room ? units : 0;
}

/* --- the exports ------------------------------------------------------------------------------------------------- */

#pragma comment(linker, "/EXPORT:DllGetClassObject,PRIVATE")
#pragma comment(linker, "/EXPORT:DllCanUnloadNow,PRIVATE")
#pragma comment(linker, "/EXPORT:DllRegisterServer,PRIVATE")
#pragma comment(linker, "/EXPORT:DllUnregisterServer,PRIVATE")
#pragma comment(linker, "/EXPORT:DllInstall,PRIVATE")

STDAPI DllGetClassObject(REFCLSID class, REFIID iid, void **out) {
    if (!out) return E_POINTER;
    *out = NULL;
    if (!class || !iid) return E_POINTER;
    if (!IsEqualCLSID(class, &CLSID_OpenWithIntentic)) return CLASS_E_CLASSNOTAVAILABLE;
    HRESULT code = stay_loaded();
    if (FAILED(code)) return code;
    return make(&factory_vtable, &IID_IClassFactory, iid, out);
}

STDAPI DllCanUnloadNow(void) { return held > 0 ? S_FALSE : S_OK; }

typedef struct {
    BOOL install;
    const wchar_t *mode;
    HRESULT outcome;
} Job;

/* A registration runs on a thread of its own, in the multithreaded apartment: regsvr32 calls in from a single-threaded
 * one, where waiting on a deployment would block the thread its completion is delivered to. */
static DWORD WINAPI work(void *given) {
    Job *job = given;
    HRESULT apartment = CoInitializeEx(NULL, COINIT_MULTITHREADED);
    bool done = intentic_menu_install(job->install != FALSE, (const uint16_t *)job->mode, wcslen(job->mode));
    /* Windows 10 is no failure, but it must not read as success either: the installer writes the classic entry on any
     * exit but zero. */
    job->outcome = answered(done ? S_OK : E_FAIL);
    drop_certificate();
    if (SUCCEEDED(apartment)) CoUninitialize();
    return 0;
}

static HRESULT run(BOOL install, const wchar_t *mode) {
    HRESULT code = stay_loaded();
    if (FAILED(code)) return code;
    Job job = {install, mode ? mode : L"", E_FAIL};
    HANDLE thread = CreateThread(NULL, 0, work, &job, 0, NULL);
    if (!thread) return HRESULT_FROM_WIN32(GetLastError());
    WaitForSingleObject(thread, INFINITE);
    CloseHandle(thread);
    return job.outcome;
}

/* `regsvr32 dll` by hand: register, prompting if it must. */
STDAPI DllRegisterServer(void) { return run(TRUE, L"interactive"); }

STDAPI DllUnregisterServer(void) { return run(FALSE, L""); }

/* What the installer calls (installer-hooks.nsh): `regsvr32 /s /n /i:<mode> dll` to register, `/u` added to unregister. */
STDAPI DllInstall(BOOL install, PCWSTR mode) { return run(install, mode); }

/* The elevated step, as `rundll32 dll,TrustSigner <certificate file>` behind a UAC prompt (src/trust.blood). Its exit code
 * is the answer the unelevated half waits for. rundll32 looks for the name with a W first. */
__declspec(dllexport) void CALLBACK TrustSignerW(HWND window, HINSTANCE instance, LPWSTR file, int show) {
    (void)window, (void)instance, (void)show;
    bool done = SUCCEEDED(stay_loaded()) && intentic_menu_trust((const uint16_t *)(file ? file : L""), file ? wcslen(file) : 0);
    ExitProcess(SUCCEEDED(answered(done ? S_OK : E_FAIL)) ? 0 : 1);
}
