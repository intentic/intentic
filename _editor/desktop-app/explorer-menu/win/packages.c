/* App packages: the identity package written with Windows' packaging API, and the deployment service that registers it. */
#include "shim.h"

#include <initguid.h>
#include <appxpackaging.h>
#include <asyncinfo.h>
#include <oleauto.h>
#include <roapi.h>
#include <shlwapi.h>
#include <urlmon.h>
#include <windows.management.deployment.h>
#include <winstring.h>

#define DEPLOYMENT(name) __x_ABI_CWindows_CManagement_CDeployment_C##name
#define MODEL(name) __x_ABI_CWindows_CApplicationModel_C##name
#define FOUNDATION(name) __x_ABI_CWindows_CFoundation_C##name

typedef DEPLOYMENT(IPackageManager) Manager;
typedef DEPLOYMENT(IPackageManager9) Manager9;
typedef DEPLOYMENT(IAddPackageOptions) Options;
typedef DEPLOYMENT(IDeploymentResult) Outcome;
typedef __FIAsyncOperationWithProgress_2_Windows__CManagement__CDeployment__CDeploymentResult_Windows__CManagement__CDeployment__CDeploymentProgress Deployment;
typedef __FIIterable_1_Windows__CApplicationModel__CPackage Packages;
typedef __FIIterator_1_Windows__CApplicationModel__CPackage PackageIterator;
typedef MODEL(IPackage) AppPackage;
typedef MODEL(IPackage8) AppPackage8;
typedef MODEL(IPackageId) PackageId;
typedef FOUNDATION(IUriRuntimeClass) Uri;
typedef FOUNDATION(IUriRuntimeClassFactory) UriFactory;

/* The headers name these for C++ alone, and no library of the SDK holds them. */
DEFINE_GUID(IID_Manager, 0x9a7d4b65, 0x5e8f, 0x4fc7, 0xa2, 0xe5, 0x7f, 0x69, 0x25, 0xcb, 0x8b, 0x53);
DEFINE_GUID(IID_Manager9, 0x1aa79035, 0xcc71, 0x4b2e, 0x80, 0xa6, 0xc7, 0x04, 0x1d, 0x85, 0x79, 0xa7);
DEFINE_GUID(IID_Options, 0x05cee018, 0xf68f, 0x422b, 0x95, 0xa4, 0x66, 0x67, 0x9e, 0xc7, 0x7f, 0xc0);
DEFINE_GUID(IID_AppPackage8, 0x2c584f7b, 0xce2a, 0x4be6, 0xa0, 0x93, 0x77, 0xcf, 0xbb, 0x2a, 0x7e, 0xa1);
DEFINE_GUID(IID_UriFactory, 0x44a9796f, 0x723e, 0x4fdf, 0xa2, 0x18, 0x03, 0x3e, 0x75, 0xb0, 0xc0, 0x84);

#pragma clang diagnostic ignored "-Wc23-extensions"
static const BYTE manifest[] = {
#embed "../AppxManifest.xml"
};
static const BYTE store_logo[] = {
#embed "../../src-tauri/icons/StoreLogo.png"
};
static const BYTE large_logo[] = {
#embed "../../src-tauri/icons/Square150x150Logo.png"
};
static const BYTE small_logo[] = {
#embed "../../src-tauri/icons/Square44x44Logo.png"
};

static const struct {
    const char *step;
    const wchar_t *name;
    const BYTE *bytes;
    UINT length;
} logos[] = {
    {"StoreLogo.png", L"StoreLogo.png", store_logo, sizeof store_logo},
    {"Square150x150Logo.png", L"Square150x150Logo.png", large_logo, sizeof large_logo},
    {"Square44x44Logo.png", L"Square44x44Logo.png", small_logo, sizeof small_logo},
};

/* AppxManifest.xml as it is in the repository, its placeholders not filled in. */
uint32_t intentic_menu_manifest(uint8_t *out, size_t room) {
    if (sizeof manifest <= room) memcpy(out, manifest, sizeof manifest);
    return sizeof manifest;
}

#define LET_GO(object) \
    do { \
        if (object) (object)->lpVtbl->Release(object); \
    } while (0)

/* --- the package file -------------------------------------------------------------------------------------------- */

static int add_files(IAppxPackageWriter *writer, const uint8_t *filled, size_t length, Failure *failure) {
    HRESULT code;
    for (size_t i = 0; i < ARRAYSIZE(logos); i++) {
        IStream *logo = SHCreateMemStream(logos[i].bytes, logos[i].length);
        if (!logo) return refused_code(failure, logos[i].step, E_OUTOFMEMORY);
        code = IAppxPackageWriter_AddPayloadFile(writer, logos[i].name, L"image/png", APPX_COMPRESSION_OPTION_NONE, logo);
        IStream_Release(logo);
        if (FAILED(code)) return refused(failure, logos[i].step, code);
    }
    IStream *last = SHCreateMemStream(filled, (UINT)length);
    if (!last) return refused_code(failure, "write the package", E_OUTOFMEMORY);
    code = IAppxPackageWriter_Close(writer, last);
    IStream_Release(last);
    return SUCCEEDED(code) || refused(failure, "write the package", code);
}

/* The identity package at `path`: its manifest and the logos it names. Windows' own API builds the block map and the
 * content types a package needs. */
int32_t intentic_menu_write_package(const uint16_t *path, const uint8_t *filled, size_t length, Failure *failure) {
    IAppxFactory *factory = NULL;
    IStream *output = NULL;
    IUri *hash = NULL;
    IAppxPackageWriter *writer = NULL;
    int done = 0;
    HRESULT code = CoCreateInstance(&CLSID_AppxFactory, NULL, CLSCTX_INPROC_SERVER, &IID_IAppxFactory, (void **)&factory);
    if (FAILED(code)) {
        refused(failure, "AppxFactory", code);
        goto out;
    }
    code = SHCreateStreamOnFileEx((LPCWSTR)path, STGM_CREATE | STGM_WRITE | STGM_SHARE_EXCLUSIVE, FILE_ATTRIBUTE_NORMAL, TRUE,
                                  NULL, &output);
    if (FAILED(code)) {
        refused(failure, "create the package file", code);
        goto out;
    }
    code = CreateUri(L"http://www.w3.org/2001/04/xmlenc#sha256", Uri_CREATE_CANONICALIZE, 0, &hash);
    if (FAILED(code)) {
        refused(failure, "hash method", code);
        goto out;
    }
    APPX_PACKAGE_SETTINGS settings = {.forceZip32 = TRUE, .hashMethod = hash};
    code = IAppxFactory_CreatePackageWriter(factory, output, &settings, &writer);
    if (FAILED(code)) {
        refused(failure, "package writer", code);
        goto out;
    }
    done = add_files(writer, filled, length, failure);
out:
    LET_GO(writer);
    LET_GO(hash);
    LET_GO(output);
    LET_GO(factory);
    return done;
}

/* The full name the package file at `path` will register under, `*units` long, read from its own manifest. */
int32_t intentic_menu_full_name(const uint16_t *path, uint16_t *out, size_t room, uint32_t *units, Failure *failure) {
    IAppxFactory *factory = NULL;
    IStream *input = NULL;
    IAppxPackageReader *reader = NULL;
    IAppxManifestReader *contents = NULL;
    IAppxManifestPackageId *id = NULL;
    LPWSTR name = NULL;
    const char *step = "AppxFactory";
    HRESULT code = CoCreateInstance(&CLSID_AppxFactory, NULL, CLSCTX_INPROC_SERVER, &IID_IAppxFactory, (void **)&factory);
    if (SUCCEEDED(code)) {
        step = "open the package";
        code = SHCreateStreamOnFileEx((LPCWSTR)path, STGM_READ | STGM_SHARE_DENY_WRITE, 0, FALSE, NULL, &input);
    }
    if (SUCCEEDED(code)) {
        step = "read the package";
        code = IAppxFactory_CreatePackageReader(factory, input, &reader);
    }
    if (SUCCEEDED(code)) {
        step = "package identity";
        code = IAppxPackageReader_GetManifest(reader, &contents);
        if (SUCCEEDED(code)) code = IAppxManifestReader_GetPackageId(contents, &id);
    }
    if (SUCCEEDED(code)) {
        step = "package full name";
        code = IAppxManifestPackageId_GetPackageFullName(id, &name);
    }
    if (FAILED(code)) refused(failure, step, code);
    else *units = give(name, wcslen(name), out, room);
    CoTaskMemFree(name);
    LET_GO(id);
    LET_GO(contents);
    LET_GO(reader);
    LET_GO(input);
    LET_GO(factory);
    return SUCCEEDED(code);
}

/* --- the deployment service -------------------------------------------------------------------------------------- */

static HRESULT activate(const wchar_t *class, REFIID iid, void **out) {
    HSTRING name = NULL;
    IInspectable *object = NULL;
    HRESULT code = WindowsCreateString(class, (UINT32)wcslen(class), &name);
    if (SUCCEEDED(code)) code = RoActivateInstance(name, &object);
    if (SUCCEEDED(code)) code = object->lpVtbl->QueryInterface(object, iid, out);
    LET_GO(object);
    WindowsDeleteString(name);
    return code;
}

static int open_manager(Manager **manager, Failure *failure) {
    HRESULT code = activate(L"Windows.Management.Deployment.PackageManager", &IID_Manager, (void **)manager);
    return SUCCEEDED(code) || refused(failure, "PackageManager", code);
}

static HRESULT uri(const uint16_t *text, Uri **out) {
    static const wchar_t class[] = L"Windows.Foundation.Uri";
    HSTRING name = NULL, spelled = NULL;
    UriFactory *factory = NULL;
    HRESULT code = WindowsCreateString(class, ARRAYSIZE(class) - 1, &name);
    if (SUCCEEDED(code)) code = RoGetActivationFactory(name, &IID_UriFactory, (void **)&factory);
    if (SUCCEEDED(code)) code = WindowsCreateString((PCNZWCH)text, (UINT32)wcslen((PCWSTR)text), &spelled);
    if (SUCCEEDED(code)) code = factory->lpVtbl->CreateUri(factory, spelled, out);
    LET_GO(factory);
    WindowsDeleteString(spelled);
    WindowsDeleteString(name);
    return code;
}

/* Waits for `deployment` and says how it went. Its status is asked for rather than waited on with a handler, which
 * Windows would call on a thread of its own, in code of this DLL that nothing keeps loaded. A deployment that failed
 * carries Windows' own sentence for why, which is what is worth logging. */
static int finish(Deployment *deployment, const char *step, Failure *failure) {
    IAsyncInfo *info = NULL;
    Outcome *outcome = NULL;
    AsyncStatus status = Started;
    HRESULT code = deployment->lpVtbl->QueryInterface(deployment, &IID_IAsyncInfo, (void **)&info);
    while (SUCCEEDED(code)) {
        code = info->lpVtbl->get_Status(info, &status);
        if (status != Started) break;
        Sleep(20);
    }
    if (SUCCEEDED(code)) code = deployment->lpVtbl->GetResults(deployment, &outcome);
    if (FAILED(code) || !outcome) {
        LET_GO(info);
        return refused(failure, step, FAILED(code) ? code : E_POINTER);
    }
    HRESULT extended = S_OK;
    if (FAILED(outcome->lpVtbl->get_ExtendedErrorCode(outcome, &extended))) extended = S_OK;
    if (FAILED(extended)) {
        HSTRING said = NULL;
        UINT32 units = 0;
        outcome->lpVtbl->get_ErrorText(outcome, &said);
        PCWSTR text = WindowsGetStringRawBuffer(said, &units);
        refused_bare(failure, step, extended, text, units);
        WindowsDeleteString(said);
    }
    LET_GO(outcome);
    LET_GO(info);
    return SUCCEEDED(extended);
}

/* Registers the package at the URI `package` with the folder at the URI `location` as its external location. */
int32_t intentic_menu_add_package(const uint16_t *package, const uint16_t *location, Failure *failure) {
    Manager *manager = NULL;
    Manager9 *manager9 = NULL;
    Options *options = NULL;
    Uri *folder = NULL, *file = NULL;
    Deployment *deployment = NULL;
    if (!open_manager(&manager, failure)) return 0;
    const char *step = "AddPackageOptions";
    HRESULT code = activate(L"Windows.Management.Deployment.AddPackageOptions", &IID_Options, (void **)&options);
    if (SUCCEEDED(code)) {
        step = "uri";
        code = uri(location, &folder);
    }
    if (SUCCEEDED(code)) {
        step = "external location";
        code = options->lpVtbl->put_ExternalLocationUri(options, folder);
    }
    if (SUCCEEDED(code)) {
        /* The surrogate hosting this DLL for a package being replaced. */
        step = "force shutdown";
        code = options->lpVtbl->put_ForceAppShutdown(options, TRUE);
    }
    if (SUCCEEDED(code)) {
        /* A package of the same family at the same or a lower version replaces the registered one rather than failing. */
        step = "force update";
        code = options->lpVtbl->put_ForceUpdateFromAnyVersion(options, TRUE);
    }
    if (SUCCEEDED(code)) {
        step = "uri";
        code = uri(package, &file);
    }
    if (SUCCEEDED(code)) {
        step = "add package";
        code = manager->lpVtbl->QueryInterface(manager, &IID_Manager9, (void **)&manager9);
        if (SUCCEEDED(code)) code = manager9->lpVtbl->AddPackageByUriAsync(manager9, file, options, &deployment);
    }
    int done = SUCCEEDED(code) ? finish(deployment, step, failure) : refused(failure, step, code);
    LET_GO(deployment);
    LET_GO(file);
    LET_GO(folder);
    LET_GO(options);
    LET_GO(manager9);
    LET_GO(manager);
    return done;
}

int32_t intentic_menu_remove_package(const uint16_t *full_name, Failure *failure) {
    Manager *manager = NULL;
    Deployment *deployment = NULL;
    HSTRING name = NULL;
    if (!open_manager(&manager, failure)) return 0;
    HRESULT code = WindowsCreateString((PCNZWCH)full_name, (UINT32)wcslen((PCWSTR)full_name), &name);
    if (SUCCEEDED(code)) code = manager->lpVtbl->RemovePackageAsync(manager, name, &deployment);
    int done = SUCCEEDED(code) ? finish(deployment, "remove package", failure) : refused(failure, "remove package", code);
    LET_GO(deployment);
    WindowsDeleteString(name);
    LET_GO(manager);
    return done;
}

/* --- this user's packages ---------------------------------------------------------------------------------------- */

/* Text collected into the caller's buffer, or only counted once that is full. */
typedef struct {
    uint16_t *out;
    size_t room, used;
} Listing;

static void put(Listing *listing, const wchar_t *text, size_t units) {
    if (listing->used + units + 1 <= listing->room) {
        memcpy(listing->out + listing->used, text, units * sizeof *text);
        listing->out[listing->used + units] = 0;
    }
    listing->used += units + 1;
}

/* A string property as text, given up; one that would not be read is empty. */
static void put_string(Listing *listing, HRESULT code, HSTRING text) {
    UINT32 units = 0;
    PCWSTR raw = WindowsGetStringRawBuffer(SUCCEEDED(code) ? text : NULL, &units);
    put(listing, raw, units);
    WindowsDeleteString(text);
}

static HRESULT list_one(AppPackage *package, const wchar_t *wanted, Listing *listing) {
    PackageId *id = NULL;
    HSTRING text = NULL;
    if (FAILED(package->lpVtbl->get_Id(package, &id))) return S_OK;
    HRESULT code = id->lpVtbl->get_Name(id, &text);
    bool ours = SUCCEEDED(code) && wcscmp(WindowsGetStringRawBuffer(text, NULL), wanted) == 0;
    WindowsDeleteString(text);
    if (!ours) {
        LET_GO(id);
        return S_OK;
    }
    text = NULL;
    code = id->lpVtbl->get_FullName(id, &text);
    if (FAILED(code)) {
        LET_GO(id);
        return code;
    }
    put_string(listing, code, text);
    text = NULL;
    code = id->lpVtbl->get_Publisher(id, &text);
    put_string(listing, code, text);
    MODEL(PackageVersion) version;
    wchar_t number[4 * 6] = L"";
    if (SUCCEEDED(id->lpVtbl->get_Version(id, &version))) {
        wsprintfW(number, L"%u.%u.%u.%u", version.Major, version.Minor, version.Build, version.Revision);
    }
    put(listing, number, wcslen(number));
    AppPackage8 *more = NULL;
    text = NULL;
    code = package->lpVtbl->QueryInterface(package, &IID_AppPackage8, (void **)&more);
    if (SUCCEEDED(code)) code = more->lpVtbl->get_EffectiveExternalPath(more, &text);
    put_string(listing, code, text);
    /* What was not there is no reason for a later refusal to give. */
    SetErrorInfo(0, NULL);
    LET_GO(more);
    LET_GO(id);
    return S_OK;
}

/* Every package named `name` this user has, whoever signed it: four texts each, a NUL after every one. They are the full
 * name, the publisher, the version and the external location. `*used` is how much that is, and nothing past `room` is
 * written. */
int32_t intentic_menu_packages(const uint16_t *name, uint16_t *out, size_t room, uint64_t *used, Failure *failure) {
    Manager *manager = NULL;
    Packages *all = NULL;
    PackageIterator *at = NULL;
    Listing listing = {out, room, 0};
    if (!open_manager(&manager, failure)) return 0;
    const char *step = "list packages";
    boolean more = FALSE;
    HRESULT code = manager->lpVtbl->FindPackagesByUserSecurityId(manager, NULL, &all);
    if (SUCCEEDED(code)) code = all->lpVtbl->First(all, &at);
    if (SUCCEEDED(code)) code = at->lpVtbl->get_HasCurrent(at, &more);
    while (SUCCEEDED(code) && more) {
        AppPackage *package = NULL;
        code = at->lpVtbl->get_Current(at, &package);
        if (FAILED(code)) break;
        code = list_one(package, (const wchar_t *)name, &listing);
        LET_GO(package);
        if (FAILED(code)) {
            step = "package name";
            break;
        }
        code = at->lpVtbl->MoveNext(at, &more);
    }
    int done = SUCCEEDED(code) || refused(failure, step, code);
    *used = listing.used;
    LET_GO(at);
    LET_GO(all);
    LET_GO(manager);
    return done;
}
