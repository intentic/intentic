/* The packaging, deployment, keys, signer and prompt that install.c's Windows has in place of Windows' own, each of which
 * says what it was called with. */
#include "stand_ins.h"

#include <initguid.h>
#include <activation.h>
#include <appxpackaging.h>
#include <asyncinfo.h>
#include <ncrypt.h>
#include <oleauto.h>
#include <shellapi.h>
#include <shlwapi.h>
#include <stdio.h>
#include <wchar.h>
#include <windows.management.deployment.h>
#include <winstring.h>

#define DEPLOYMENT(name) __x_ABI_CWindows_CManagement_CDeployment_C##name
#define MODEL(name) __x_ABI_CWindows_CApplicationModel_C##name
#define OPERATION __FIAsyncOperationWithProgress_2_Windows__CManagement__CDeployment__CDeploymentResult_Windows__CManagement__CDeployment__CDeploymentProgress
#define HANDLER __FIAsyncOperationWithProgressCompletedHandler_2_Windows__CManagement__CDeployment__CDeploymentResult_Windows__CManagement__CDeployment__CDeploymentProgress
#define ITERABLE __FIIterable_1_Windows__CApplicationModel__CPackage
#define ITERATOR __FIIterator_1_Windows__CApplicationModel__CPackage

#define JOINED(one, other) one##other
#define VTABLE(interface) JOINED(interface, Vtbl)

DEFINE_GUID(I_Manager, 0x9a7d4b65, 0x5e8f, 0x4fc7, 0xa2, 0xe5, 0x7f, 0x69, 0x25, 0xcb, 0x8b, 0x53);
DEFINE_GUID(I_Manager9, 0x1aa79035, 0xcc71, 0x4b2e, 0x80, 0xa6, 0xc7, 0x04, 0x1d, 0x85, 0x79, 0xa7);
DEFINE_GUID(I_Options, 0x05cee018, 0xf68f, 0x422b, 0x95, 0xa4, 0x66, 0x67, 0x9e, 0xc7, 0x7f, 0xc0);
DEFINE_GUID(I_Package8, 0x2c584f7b, 0xce2a, 0x4be6, 0xa0, 0x93, 0x77, 0xcf, 0xbb, 0x2a, 0x7e, 0xa1);
DEFINE_GUID(I_UriFactory, 0x44a9796f, 0x723e, 0x4fdf, 0xa2, 0x18, 0x03, 0x3e, 0x75, 0xb0, 0xc0, 0x84);
DEFINE_GUID(I_Activation, 0x00000035, 0, 0, 0xc0, 0, 0, 0, 0, 0, 0, 0x46);

/* --- what is printed ----------------------------------------------------------------------------------------------- */

static void swap(wchar_t *text, const wchar_t *from, const wchar_t *to) {
    for (wchar_t *at = text; *from && (at = wcsstr(at, from)); at += wcslen(to)) {
        memmove(at + wcslen(to), at + wcslen(from), (wcslen(at + wcslen(from)) + 1) * sizeof *at);
        memcpy(at, to, wcslen(to) * sizeof *at);
    }
}

void say(const wchar_t *format, ...) {
    static wchar_t text[20000];
    static char utf8[60000];
    va_list with;
    va_start(with, format);
    vswprintf_s(text, 10000, format, with);
    va_end(with);
    wchar_t process[32];
    swprintf_s(process, 32, L"%lu", GetCurrentProcessId());
    swap(text, temporary, L"TEMP\\");
    /* A key's name ends in the time, whose digits may be anything. */
    wchar_t *time = wcsstr(text, L"Intentic-ExplorerMenu-");
    if (time && (time = wcschr(time + 22, L'-'))) {
        size_t digits = wcsspn(time + 1, L"0123456789");
        wmemmove(time + 5, time + 1 + digits, wcslen(time + 1 + digits) + 1);
        wmemcpy(time + 1, L"TIME", 4);
    }
    swap(text, process, L"PID");
    WideCharToMultiByte(CP_UTF8, 0, text, -1, utf8, sizeof utf8, NULL, NULL);
    printf("%s\n", utf8);
    fflush(stdout);
}

static unsigned hash(const void *bytes, size_t length) {
    unsigned value = 0x811c9dc5u;
    for (size_t i = 0; i < length; i++) value = (value ^ ((const BYTE *)bytes)[i]) * 0x01000193u;
    return value;
}

/* --- this Windows ----------------------------------------------------------------------------------------------------- */

struct world world;
LONG live;
int handles;

static void part(const char *text, const char *before, char *out, size_t room) {
    const char *at = strstr(text, before);
    at = at ? at + strlen(before) : "";
    strncpy_s(out, room, at, strcspn(at, "\""));
}

/* What the manifest in a package made here says it is. */
static Registered identity(const char *manifest) {
    Registered found = {0};
    const char *at = strstr(manifest, "<Identity ");
    part(at ? at : "", " Name=\"", found.name, sizeof found.name);
    part(at ? at : "", " Publisher=\"", found.publisher, sizeof found.publisher);
    part(at ? at : "", " Version=\"", found.version, sizeof found.version);
    swprintf_s(found.full_name, 160, L"%hs_%hs_neutral__%08x", found.name, found.version, hash(found.publisher, strlen(found.publisher)));
    return found;
}

void registered(const char *name, const char *publisher, const char *version, const wchar_t *location) {
    char manifest[400];
    sprintf_s(manifest, sizeof manifest, "<Identity  Name=\"%s\" Publisher=\"%s\" Version=\"%s\"", name, publisher, version);
    Registered *package = &world.package[world.packages++];
    *package = identity(manifest);
    WideCharToMultiByte(CP_UTF8, 0, location, -1, package->location, sizeof package->location, NULL, NULL);
}

/* --- objects ----------------------------------------------------------------------------------------------------------- */

typedef struct Fake Fake;
typedef struct {
    void *vtable;
    Fake *whole;
    const IID *iid;
} Face;
struct Fake {
    Face face[2];
    LONG count;
    HRESULT code;
    int at, polls;
    const wchar_t *words;
    wchar_t text[600];
    Registered package[8];
    IStream *stream;
    HANDLER *handler;
};
#define WHOLE(face) (((Face *)(face))->whole)

static HRESULT STDMETHODCALLTYPE fake_query(void *self, REFIID iid, void **out) {
    Fake *fake = WHOLE(self);
    *out = NULL;
    for (int i = 0; i < 2; i++) {
        bool own = fake->face[i].iid && IsEqualIID(iid, fake->face[i].iid);
        if (own || (i == 0 && (IsEqualIID(iid, &IID_IUnknown) || IsEqualIID(iid, &IID_IInspectable)))) *out = &fake->face[i];
    }
    if (!*out) return E_NOINTERFACE;
    InterlockedIncrement(&fake->count);
    return S_OK;
}
static ULONG STDMETHODCALLTYPE fake_add(void *self) { return InterlockedIncrement(&WHOLE(self)->count); }
static ULONG STDMETHODCALLTYPE fake_release(void *self) {
    Fake *fake = WHOLE(self);
    LONG left = InterlockedDecrement(&fake->count);
    if (left) return left;
    if (fake->stream) IStream_Release(fake->stream);
    free(fake);
    InterlockedDecrement(&live);
    return 0;
}
static HRESULT STDMETHODCALLTYPE not_here(void *self) { return (void)self, E_NOTIMPL; }

/* A vtable whose every slot answers E_NOTIMPL until it is given something better. */
static void blank(void *vtable, size_t size) {
    void **slot = vtable;
    for (size_t i = 0; i < size / sizeof *slot; i++) slot[i] = (void *)not_here;
    slot[0] = (void *)fake_query, slot[1] = (void *)fake_add, slot[2] = (void *)fake_release;
}

static Fake *fake(void *vtable, const IID *iid, void *other_vtable, const IID *other_iid) {
    Fake *made = calloc(1, sizeof *made);
    made->face[0] = (Face){vtable, made, iid};
    made->face[1] = (Face){other_vtable, made, other_iid};
    made->count = 1;
    InterlockedIncrement(&live);
    return made;
}

static HSTRING string(const wchar_t *text) {
    HSTRING made;
    WindowsCreateString(text, (UINT32)wcslen(text), &made);
    return made;
}
static HSTRING string8(const char *text) {
    wchar_t wide[600];
    MultiByteToWideChar(CP_UTF8, 0, text, -1, wide, 600);
    return string(wide);
}
#define RAW(text) WindowsGetStringRawBuffer(text, NULL)

static size_t read_stream(IStream *stream, char *out, size_t room) {
    ULONG got = 0, all = 0;
    while (all < room - 1 && SUCCEEDED(stream->lpVtbl->Read(stream, out + all, (ULONG)(room - 1 - all), &got)) && got) all += got;
    out[all] = 0;
    return all;
}

/* --- Windows.Foundation.Uri ---------------------------------------------------------------------------------------------- */

static void *uri_vtable[64];
static __x_ABI_CWindows_CFoundation_CIUriRuntimeClassFactoryVtbl uri_factory_vtable;
static HRESULT STDMETHODCALLTYPE create_uri(__x_ABI_CWindows_CFoundation_CIUriRuntimeClassFactory *self, HSTRING text,
                                            __x_ABI_CWindows_CFoundation_CIUriRuntimeClass **out) {
    (void)self;
    Fake *made = fake(uri_vtable, NULL, NULL, NULL);
    wcscpy_s(made->text, 600, RAW(text));
    *out = (void *)made;
    return S_OK;
}

/* --- the packaging API ---------------------------------------------------------------------------------------------------- */

static IAppxFactoryVtbl appx_vtable;
static IAppxPackageWriterVtbl writer_vtable;
static IAppxPackageReaderVtbl reader_vtable;
static IAppxManifestReaderVtbl contents_vtable;
static IAppxManifestPackageIdVtbl id_vtable;

static HRESULT STDMETHODCALLTYPE create_writer(IAppxFactory *self, IStream *stream, APPX_PACKAGE_SETTINGS *how, IAppxPackageWriter **out) {
    (void)self;
    BSTR method = NULL;
    IUri_GetAbsoluteUri(how->hashMethod, &method);
    say(L"  package writer: zip32 %d, hash %ls", how->forceZip32, method);
    SysFreeString(method);
    if (FAILED(world.writer_refusal)) {
        ICreateErrorInfo *more;
        IErrorInfo *info;
        CreateErrorInfo(&more);
        ICreateErrorInfo_SetDescription(more, L"The stream is somebody else's.\r\n");
        ICreateErrorInfo_QueryInterface(more, &IID_IErrorInfo, (void **)&info);
        SetErrorInfo(0, info);
        IErrorInfo_Release(info), ICreateErrorInfo_Release(more);
        return world.writer_refusal;
    }
    Fake *made = fake(&writer_vtable, &IID_IAppxPackageWriter, NULL, NULL);
    IStream_AddRef(made->stream = stream);
    *out = (void *)made;
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE add_file(IAppxPackageWriter *self, LPCWSTR name, LPCWSTR kind, APPX_COMPRESSION_OPTION how, IStream *from) {
    static char bytes[1 << 20];
    (void)self;
    size_t length = read_stream(from, bytes, sizeof bytes);
    say(L"  payload %ls: %ls, compression %d, %llu bytes, %08x", name, kind, how, (unsigned long long)length, hash(bytes, length));
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE close_writer(IAppxPackageWriter *self, IStream *manifest) {
    static char bytes[1 << 16];
    size_t length = read_stream(manifest, bytes, sizeof bytes);
    Registered found = identity(bytes);
    say(L"  manifest: %llu bytes, %08x, %hs %hs %hs", (unsigned long long)length, hash(bytes, length), found.name, found.version, found.publisher);
    return IStream_Write(WHOLE(self)->stream, bytes, (ULONG)length);
}
static HRESULT STDMETHODCALLTYPE create_reader(IAppxFactory *self, IStream *stream, IAppxPackageReader **out) {
    static char bytes[1 << 16];
    (void)self;
    Fake *made = fake(&reader_vtable, &IID_IAppxPackageReader, NULL, NULL);
    read_stream(stream, bytes, sizeof bytes);
    made->package[0] = identity(bytes);
    *out = (void *)made;
    return S_OK;
}
static HRESULT next_reader(void *self, void *vtable, const IID *iid, void **out) {
    Fake *made = fake(vtable, iid, NULL, NULL);
    made->package[0] = WHOLE(self)->package[0];
    *out = made;
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE get_manifest(IAppxPackageReader *self, IAppxManifestReader **out) {
    return next_reader(self, &contents_vtable, &IID_IAppxManifestReader, (void **)out);
}
static HRESULT STDMETHODCALLTYPE get_package_id(IAppxManifestReader *self, IAppxManifestPackageId **out) {
    return next_reader(self, &id_vtable, &IID_IAppxManifestPackageId, (void **)out);
}
static HRESULT STDMETHODCALLTYPE get_package_name(IAppxManifestPackageId *self, LPWSTR *out) {
    return SHStrDupW(WHOLE(self)->package[0].full_name, out);
}

/* --- the deployment service --------------------------------------------------------------------------------------------------- */

static DEPLOYMENT(IPackageManagerVtbl) manager_vtable;
static DEPLOYMENT(IPackageManager9Vtbl) manager9_vtable;
static DEPLOYMENT(IAddPackageOptionsVtbl) options_vtable;
static DEPLOYMENT(IDeploymentResultVtbl) result_vtable;
static IAsyncInfoVtbl info_vtable;
static VTABLE(OPERATION) operation_vtable;
static VTABLE(ITERABLE) iterable_vtable;
static VTABLE(ITERATOR) iterator_vtable;
static MODEL(IPackageVtbl) package_vtable;
static MODEL(IPackage8Vtbl) package8_vtable;
static MODEL(IPackageIdVtbl) package_id_vtable;

static Fake *open_operation(HRESULT code, const wchar_t *words) {
    Fake *made = fake(&operation_vtable, NULL, &info_vtable, &IID_IAsyncInfo);
    made->code = code;
    made->words = words;
    return made;
}

/* Under way when first asked, and done a little later, whoever asks and whoever is told. */
static HRESULT STDMETHODCALLTYPE get_status(IAsyncInfo *self, AsyncStatus *out) {
    Fake *whole = WHOLE(self);
    *out = whole->polls++ < 3 ? Started : FAILED(whole->code) ? Error : Completed;
    return S_OK;
}
static DWORD WINAPI complete(void *operation) {
    Fake *whole = WHOLE(operation);
    Sleep(30);
    whole->polls = 99;
    whole->handler->lpVtbl->Invoke(whole->handler, operation, FAILED(whole->code) ? Error : Completed);
    whole->handler->lpVtbl->Release(whole->handler);
    fake_release(operation);
    return 0;
}
static HRESULT STDMETHODCALLTYPE put_completed(OPERATION *self, HANDLER *handler) {
    handler->lpVtbl->AddRef(WHOLE(self)->handler = handler);
    fake_add(self);
    CloseHandle(CreateThread(NULL, 0, complete, self, 0, NULL));
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE get_results(OPERATION *self, DEPLOYMENT(IDeploymentResult) **out) {
    Fake *made = fake(&result_vtable, NULL, NULL, NULL);
    made->code = WHOLE(self)->code;
    made->words = WHOLE(self)->words;
    *out = (void *)made;
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE get_error_text(DEPLOYMENT(IDeploymentResult) *self, HSTRING *out) {
    *out = string(WHOLE(self)->words);
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE get_extended(DEPLOYMENT(IDeploymentResult) *self, HRESULT *out) {
    *out = WHOLE(self)->code;
    return S_OK;
}

static HRESULT STDMETHODCALLTYPE put_location(DEPLOYMENT(IAddPackageOptions) *self, __x_ABI_CWindows_CFoundation_CIUriRuntimeClass *uri) {
    wcscpy_s(WHOLE(self)->text, 600, WHOLE(uri)->text);
    return say(L"  option: external location %ls", WHOLE(uri)->text), S_OK;
}
static HRESULT STDMETHODCALLTYPE put_shutdown(DEPLOYMENT(IAddPackageOptions) *self, boolean on) {
    return (void)self, say(L"  option: force shutdown %d", on), S_OK;
}
static HRESULT STDMETHODCALLTYPE put_any_version(DEPLOYMENT(IAddPackageOptions) *self, boolean on) {
    return (void)self, say(L"  option: update from any version %d", on), S_OK;
}

/* `file:///C:/a%20b` as the path it names. */
static void path_of(const wchar_t *uri, wchar_t *out) {
    char utf8[600];
    int length = 0;
    for (const wchar_t *at = uri + 8; *at; at++) {
        int byte = *at == L'/' ? '\\' : *at;
        if (*at == L'%') swscanf_s(at + 1, L"%2x", &byte), at += 2;
        utf8[length++] = (char)byte;
    }
    utf8[length] = 0;
    MultiByteToWideChar(CP_UTF8, 0, utf8, -1, out, 600);
}

size_t read_file(const wchar_t *path, char *out, size_t room) {
    DWORD got = 0;
    HANDLE file = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, 0, NULL);
    if (file == INVALID_HANDLE_VALUE) return out[0] = 0;
    ReadFile(file, out, (DWORD)room - 1, &got, NULL);
    CloseHandle(file);
    out[got] = 0;
    return got;
}

static void forget(const wchar_t *full_name) {
    int kept = 0;
    for (int i = 0; i < world.packages; i++) {
        if (wcscmp(world.package[i].full_name, full_name)) world.package[kept++] = world.package[i];
    }
    world.packages = kept;
}

static HRESULT STDMETHODCALLTYPE add_package(DEPLOYMENT(IPackageManager9) *self, __x_ABI_CWindows_CFoundation_CIUriRuntimeClass *uri,
                                             DEPLOYMENT(IAddPackageOptions) *options, OPERATION **out) {
    static char bytes[1 << 16];
    wchar_t path[600];
    (void)self;
    path_of(WHOLE(uri)->text, path);
    size_t length = read_file(path, bytes, sizeof bytes);
    Registered package = identity(bytes);
    say(L"  add %ls: %ls, %hs", WHOLE(uri)->text, package.full_name, length > 6 && !strcmp(bytes + length - 6, "SIGNED") ? "signed" : "NOT SIGNED");
    if (world.refuse_adds) {
        world.refuse_adds--;
        *out = (void *)open_operation(world.add_refusal, L"error: Windows says why, at length.");
        return S_OK;
    }
    path_of(WHOLE(options)->text, path);
    WideCharToMultiByte(CP_UTF8, 0, path, -1, package.location, sizeof package.location, NULL, NULL);
    forget(package.full_name);
    world.package[world.packages++] = package;
    *out = (void *)open_operation(S_OK, L"");
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE remove_package(DEPLOYMENT(IPackageManager) *self, HSTRING full_name, OPERATION **out) {
    (void)self;
    say(L"  remove %ls", RAW(full_name));
    forget(RAW(full_name));
    *out = (void *)open_operation(S_OK, L"");
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE find_packages(DEPLOYMENT(IPackageManager) *self, HSTRING user, ITERABLE **out) {
    (void)self;
    say(L"  packages of user \"%ls\"", RAW(user));
    Fake *made = fake(&iterable_vtable, NULL, NULL, NULL);
    memcpy(made->package, world.package, sizeof world.package);
    made->at = world.packages;
    *out = (void *)made;
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE first(ITERABLE *self, ITERATOR **out) {
    Fake *made = fake(&iterator_vtable, NULL, NULL, NULL);
    memcpy(made->package, WHOLE(self)->package, sizeof made->package);
    made->polls = WHOLE(self)->at;
    *out = (void *)made;
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE get_has_current(ITERATOR *self, boolean *out) {
    *out = WHOLE(self)->at < WHOLE(self)->polls;
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE move_next(ITERATOR *self, boolean *out) {
    WHOLE(self)->at++;
    return get_has_current(self, out);
}
static HRESULT STDMETHODCALLTYPE get_current(ITERATOR *self, MODEL(IPackage) **out) {
    Fake *whole = WHOLE(self);
    if (whole->at >= whole->polls) return E_BOUNDS;
    Fake *made = fake(&package_vtable, NULL, &package8_vtable, &I_Package8);
    made->package[0] = whole->package[whole->at];
    *out = (void *)made;
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE get_id(MODEL(IPackage) *self, MODEL(IPackageId) **out) {
    Fake *made = fake(&package_id_vtable, NULL, NULL, NULL);
    made->package[0] = WHOLE(self)->package[0];
    *out = (void *)made;
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE get_external(MODEL(IPackage8) *self, HSTRING *out) {
    if (!WHOLE(self)->package[0].location[0]) return E_NOTIMPL;
    return *out = string8(WHOLE(self)->package[0].location), S_OK;
}
static HRESULT STDMETHODCALLTYPE get_name(MODEL(IPackageId) *self, HSTRING *out) {
    return *out = string8(WHOLE(self)->package[0].name), S_OK;
}
static HRESULT STDMETHODCALLTYPE get_publisher(MODEL(IPackageId) *self, HSTRING *out) {
    return *out = string8(WHOLE(self)->package[0].publisher), S_OK;
}
static HRESULT STDMETHODCALLTYPE get_full_name(MODEL(IPackageId) *self, HSTRING *out) {
    return *out = string(WHOLE(self)->package[0].full_name), S_OK;
}
static HRESULT STDMETHODCALLTYPE get_version(MODEL(IPackageId) *self, MODEL(PackageVersion) *out) {
    unsigned number[4] = {0};
    sscanf_s(WHOLE(self)->package[0].version, "%u.%u.%u.%u", number, number + 1, number + 2, number + 3);
    out->Major = (UINT16)number[0], out->Minor = (UINT16)number[1], out->Build = (UINT16)number[2], out->Revision = (UINT16)number[3];
    return S_OK;
}

/* --- activation ------------------------------------------------------------------------------------------------------------------- */

static IActivationFactoryVtbl activation_vtable;

static HRESULT activate(const wchar_t *class, IInspectable **out) {
    Fake *made;
    if (!wcscmp(class, L"Windows.Management.Deployment.PackageManager")) made = fake(&manager_vtable, &I_Manager, &manager9_vtable, &I_Manager9);
    else if (!wcscmp(class, L"Windows.Management.Deployment.AddPackageOptions")) made = fake(&options_vtable, &I_Options, NULL, NULL);
    else return say(L"  no class %ls", class), REGDB_E_CLASSNOTREG;
    *out = (void *)made;
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE activate_instance(IActivationFactory *self, IInspectable **out) { return activate(WHOLE(self)->text, out); }
static HRESULT WINAPI our_activate(HSTRING class, IInspectable **out) { return activate(RAW(class), out); }
static HRESULT WINAPI our_factory(HSTRING class, REFIID iid, void **out) {
    Fake *made = fake(&activation_vtable, &I_Activation, &uri_factory_vtable, &I_UriFactory);
    wcscpy_s(made->text, 600, RAW(class));
    HRESULT code = fake_query(made, iid, out);
    fake_release(made);
    return code;
}
static HRESULT WINAPI our_create(REFCLSID class, IUnknown *outer, DWORD where, REFIID iid, void **out) {
    if (!IsEqualCLSID(class, &CLSID_AppxFactory)) return CoCreateInstance(class, outer, where, iid, out);
    Fake *made = fake(&appx_vtable, &IID_IAppxFactory, NULL, NULL);
    HRESULT code = fake_query(made, iid, out);
    fake_release(made);
    return code;
}

/* --- the registry's one value, the keys, the certificate and the signer ----------------------------------------------------------- */

static LSTATUS WINAPI our_registry(HKEY key, LPCWSTR path, LPCWSTR value, DWORD kind, LPDWORD type, PVOID out, LPDWORD size) {
    if (wcscmp(value, L"CurrentBuildNumber")) return RegGetValueW(key, path, value, kind, type, out, size);
    if (!world.build) return ERROR_FILE_NOT_FOUND;
    wcscpy_s(out, *size / 2, world.build);
    *size = (DWORD)(wcslen(world.build) + 1) * 2;
    return ERROR_SUCCESS;
}

enum { PROVIDER = 0x1000, KEY = 0x2000 };
static SECURITY_STATUS WINAPI our_provider(NCRYPT_PROV_HANDLE *out, LPCWSTR name, DWORD flags) {
    say(L"  key provider %ls, %lx", name, flags);
    handles++;
    return *out = PROVIDER, ERROR_SUCCESS;
}
static SECURITY_STATUS WINAPI our_key(NCRYPT_PROV_HANDLE provider, NCRYPT_KEY_HANDLE *out, LPCWSTR kind, LPCWSTR name, DWORD spec, DWORD flags) {
    say(L"  key %ls named %ls in %llx, %lx, %lx", kind, name, (unsigned long long)provider, spec, flags);
    handles++;
    return *out = KEY, ERROR_SUCCESS;
}
static SECURITY_STATUS WINAPI our_property(NCRYPT_HANDLE key, LPCWSTR name, PBYTE value, DWORD size, DWORD flags) {
    return say(L"  %llx.%ls = %lu (%lu bytes), %lx", (unsigned long long)key, name, *(DWORD *)value, size, flags), ERROR_SUCCESS;
}
static SECURITY_STATUS WINAPI our_finalize(NCRYPT_KEY_HANDLE key, DWORD flags) {
    return say(L"  %llx finalized, %lx", (unsigned long long)key, flags), ERROR_SUCCESS;
}
static SECURITY_STATUS WINAPI our_delete(NCRYPT_KEY_HANDLE key, DWORD flags) {
    say(L"  %llx deleted, %lx%hs", (unsigned long long)key, flags, world.key_stays ? ": refused" : "");
    if (world.key_stays) return NTE_PERM;
    handles--;
    return ERROR_SUCCESS;
}
static SECURITY_STATUS WINAPI our_free(NCRYPT_HANDLE handle) { return (void)handle, handles--, ERROR_SUCCESS; }

static long long days_away(const SYSTEMTIME *when) {
    FILETIME then, now;
    SystemTimeToFileTime(when, &then);
    GetSystemTimeAsFileTime(&now);
    long long apart = (long long)(((ULONGLONG)then.dwHighDateTime << 32 | then.dwLowDateTime) - ((ULONGLONG)now.dwHighDateTime << 32 | now.dwLowDateTime));
    return (apart + (apart < 0 ? -432000000000LL : 432000000000LL)) / 864000000000LL;
}

static PCCERT_CONTEXT WINAPI our_certificate(HCRYPTPROV_OR_NCRYPT_KEY_HANDLE key, PCERT_NAME_BLOB subject, DWORD flags, PCRYPT_KEY_PROV_INFO where,
                                             PCRYPT_ALGORITHM_IDENTIFIER algorithm, PSYSTEMTIME from, PSYSTEMTIME to, PCERT_EXTENSIONS extensions) {
    wchar_t name[256];
    CertNameToStrW(X509_ASN_ENCODING, subject, CERT_X500_NAME_STR, name, 256);
    say(L"  certificate for %ls by %llx, %lx, %hs, from day %lld to day %lld", name, (unsigned long long)key, flags, algorithm->pszObjId, days_away(from),
        days_away(to));
    say(L"    its key: %ls in %ls, %lu, %lx, %lu, %lu", where->pwszContainerName, where->pwszProvName, where->dwProvType, where->dwFlags, where->cProvParam,
        where->dwKeySpec);
    for (DWORD i = 0; i < extensions->cExtension; i++) {
        CERT_EXTENSION *each = &extensions->rgExtension[i];
        wchar_t hex[200] = L"";
        for (DWORD k = 0; k < each->Value.cbData && k < 90; k++) swprintf_s(hex + 2 * k, 200 - 2 * k, L"%02x", each->Value.pbData[k]);
        say(L"    extension %hs, critical %d: %ls", each->pszObjId, each->fCritical, hex);
    }
    /* Signed by a key Wine makes for itself, by the one algorithm it signs with. */
    return CertCreateSelfSignCertificate(0, subject, 0, NULL, NULL, from, to, extensions);
}

static IUnknownVtbl state_vtable;

typedef struct {
    DWORD size;
    LPCWSTR name;
    HANDLE handle;
} SignedFile;
typedef struct {
    DWORD size;
    DWORD *index;
    DWORD choice;
    SignedFile *file;
} Subject;
typedef struct {
    DWORD size;
    PCCERT_CONTEXT certificate;
    DWORD policy;
    HCERTSTORE store;
} Store;
typedef struct {
    DWORD size, choice;
    Store *store;
    HWND window;
} Signer;
typedef struct {
    DWORD size, algorithm, choice;
    void *attributes, *authenticated, *unauthenticated;
} Signature;
typedef struct {
    DWORD flags;
    Subject *subject;
    Signer *signer;
    Signature *signature;
    void *provider;
    DWORD timestamp_flags;
    PCSTR timestamp_algorithm;
    PCWSTR timestamp_url;
    void *attributes, *sip;
    void **context;
    void *policy, *reserved;
} Params;
typedef struct {
    Params *params;
    void *state;
} SipData;

static HRESULT WINAPI our_sign(DWORD flags, Subject *subject, Signer *signer, Signature *signature, void *provider, DWORD timestamp_flags, PCSTR algorithm,
                               PCWSTR url, void *attributes, SipData *sip, void **context, void *policy, void *reserved) {
    wchar_t name[256];
    CertGetNameStringW(signer->store->certificate, CERT_NAME_SIMPLE_DISPLAY_TYPE, 0, NULL, name, 256);
    say(L"  sign %ls with %ls's, %lx, hash %lx", subject->file->name, name, flags, signature->algorithm);
    say(L"    sizes %lu %lu %lu %lu %lu, index %lu, choices %lu %lu %lu, policy %lu", subject->size, subject->file->size, signer->size, signer->store->size,
        signature->size, *subject->index, subject->choice, signer->choice, signature->choice, signer->store->policy);
    Params *params = sip->params;
    bool alike = params->flags == flags && params->subject == subject && params->signer == signer && params->signature == signature &&
                 params->provider == provider && params->timestamp_flags == timestamp_flags && params->timestamp_algorithm == algorithm &&
                 params->timestamp_url == url && params->attributes == attributes && params->context == context && params->policy == policy &&
                 params->reserved == reserved;
    bool bare = !provider && !timestamp_flags && !algorithm && !url && !attributes && !policy && !reserved && !subject->file->handle &&
                !signer->store->store && !signer->window && !signature->attributes && !signature->authenticated && !signature->unauthenticated;
    say(L"    the package's own data says the same: %hs, nothing else is given: %hs", alike ? "yes" : "no", bare ? "yes" : "no");
    HANDLE file = CreateFileW(subject->file->name, FILE_APPEND_DATA, 0, NULL, OPEN_EXISTING, 0, NULL);
    DWORD written;
    if (file == INVALID_HANDLE_VALUE) say(L"    the file is not free to be written");
    else WriteFile(file, "SIGNED", 6, &written, NULL), CloseHandle(file);
    sip->state = fake(&state_vtable, NULL, NULL, NULL);
    *context = (void *)0x3000;
    return S_OK;
}
static HRESULT WINAPI our_free_context(void *context) { return say(L"    context %llx freed", (unsigned long long)context), S_OK; }

static BOOL WINAPI our_execute(SHELLEXECUTEINFOW *how) {
    say(L"  %ls %ls %ls", how->lpVerb, how->lpFile, how->lpParameters);
    say(L"    size %lu, mask %lx, show %d, nothing else is given: %hs", how->cbSize, how->fMask, how->nShow, how->lpDirectory || how->lpClass ? "no" : "yes");
    if (world.declined) return SetLastError(ERROR_CANCELLED), FALSE;
    wchar_t line[2000];
    STARTUPINFOW start = {.cb = sizeof start};
    PROCESS_INFORMATION started;
    swprintf_s(line, 2000, L"\"%ls\" %ls", how->lpFile, how->lpParameters);
    if (!CreateProcessW(how->lpFile, line, NULL, NULL, FALSE, 0, NULL, NULL, &start, &started)) return FALSE;
    CloseHandle(started.hThread);
    how->hProcess = started.hProcess;
    return TRUE;
}

/* --- putting those in place of Windows' own ---------------------------------------------------------------------------------------- */

static FARPROC WINAPI our_address(HMODULE module, LPCSTR name);
static HMODULE WINAPI our_library(LPCWSTR name, HANDLE file, DWORD flags) {
    if (_wcsicmp(name, L"mssign32.dll")) return LoadLibraryExW(name, file, flags);
    /* It has to be the system's: this runs in the app's own folder. */
    if (flags != LOAD_LIBRARY_SEARCH_SYSTEM32) say(L"  mssign32.dll from anywhere, %lx", flags);
    return LoadLibraryExW(L"kernel32.dll", NULL, 0);
}

static const struct {
    const char *name;
    void *ours;
} stand_ins[] = {
    {"CoCreateInstance", our_create},
    {"RoActivateInstance", our_activate},
    {"RoGetActivationFactory", our_factory},
    {"RegGetValueW", our_registry},
    {"NCryptOpenStorageProvider", our_provider},
    {"NCryptCreatePersistedKey", our_key},
    {"NCryptSetProperty", our_property},
    {"NCryptFinalizeKey", our_finalize},
    {"NCryptDeleteKey", our_delete},
    {"NCryptFreeObject", our_free},
    {"CertCreateSelfSignCertificate", our_certificate},
    {"SignerSignEx2", our_sign},
    {"SignerFreeSignerContext", our_free_context},
    {"ShellExecuteExW", our_execute},
    {"LoadLibraryExW", our_library},
    {"GetProcAddress", our_address},
};

static void *stand_in(const char *name) {
    for (size_t i = 0; i < ARRAYSIZE(stand_ins); i++) {
        if (!strcmp(name, stand_ins[i].name)) return stand_ins[i].ours;
    }
    return NULL;
}

static FARPROC WINAPI our_address(HMODULE module, LPCSTR name) {
    void *ours = (ULONG_PTR)name > 0xffff && !strncmp(name, "Signer", 6) ? stand_in(name) : NULL;
    return ours ? (FARPROC)ours : GetProcAddress(module, name);
}

static void fill_vtables(void) {
#define BLANK(vtable) blank(&vtable, sizeof vtable)
    BLANK(uri_vtable), BLANK(uri_factory_vtable), BLANK(appx_vtable), BLANK(writer_vtable), BLANK(reader_vtable), BLANK(contents_vtable);
    BLANK(id_vtable), BLANK(manager_vtable), BLANK(manager9_vtable), BLANK(options_vtable), BLANK(result_vtable), BLANK(info_vtable);
    BLANK(operation_vtable), BLANK(iterable_vtable), BLANK(iterator_vtable), BLANK(package_vtable), BLANK(package8_vtable);
    BLANK(package_id_vtable), BLANK(activation_vtable), BLANK(state_vtable);
    uri_factory_vtable.CreateUri = create_uri;
    appx_vtable.CreatePackageWriter = create_writer, appx_vtable.CreatePackageReader = create_reader;
    writer_vtable.AddPayloadFile = add_file, writer_vtable.Close = close_writer;
    reader_vtable.GetManifest = get_manifest, contents_vtable.GetPackageId = get_package_id, id_vtable.GetPackageFullName = get_package_name;
    manager_vtable.RemovePackageAsync = remove_package, manager_vtable.FindPackagesByUserSecurityId = find_packages;
    manager9_vtable.AddPackageByUriAsync = add_package;
    options_vtable.put_ExternalLocationUri = put_location, options_vtable.put_ForceAppShutdown = put_shutdown;
    options_vtable.put_ForceUpdateFromAnyVersion = put_any_version;
    result_vtable.get_ErrorText = get_error_text, result_vtable.get_ExtendedErrorCode = get_extended;
    info_vtable.get_Status = get_status;
    operation_vtable.put_Completed = put_completed, operation_vtable.GetResults = get_results;
    iterable_vtable.First = first;
    iterator_vtable.get_HasCurrent = get_has_current, iterator_vtable.MoveNext = move_next, iterator_vtable.get_Current = get_current;
    package_vtable.get_Id = get_id, package8_vtable.get_EffectiveExternalPath = get_external;
    package_id_vtable.get_Name = get_name, package_id_vtable.get_Publisher = get_publisher, package_id_vtable.get_FullName = get_full_name;
    package_id_vtable.get_Version = get_version;
    activation_vtable.ActivateInstance = activate_instance;
}

void stand_in_for(HMODULE dll) {
    fill_vtables();
    BYTE *base = (BYTE *)dll;
    IMAGE_NT_HEADERS *headers = (IMAGE_NT_HEADERS *)(base + ((IMAGE_DOS_HEADER *)base)->e_lfanew);
    IMAGE_IMPORT_DESCRIPTOR *import = (IMAGE_IMPORT_DESCRIPTOR *)(base + headers->OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_IMPORT].VirtualAddress);
    for (; import->Name; import++) {
        IMAGE_THUNK_DATA *name = (IMAGE_THUNK_DATA *)(base + import->OriginalFirstThunk), *address = (IMAGE_THUNK_DATA *)(base + import->FirstThunk);
        for (; name->u1.AddressOfData; name++, address++) {
            if (IMAGE_SNAP_BY_ORDINAL(name->u1.Ordinal)) continue;
            void *ours = stand_in(((IMAGE_IMPORT_BY_NAME *)(base + name->u1.AddressOfData))->Name);
            DWORD before;
            if (!ours) continue;
            VirtualProtect(address, sizeof *address, PAGE_READWRITE, &before);
            address->u1.Function = (ULONGLONG)ours;
            VirtualProtect(address, sizeof *address, before, &before);
        }
    }
}
