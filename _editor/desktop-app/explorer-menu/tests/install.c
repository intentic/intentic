/* Loads the DLL as regsvr32 does and asks it to register and to unregister, on a Windows whose packaging, deployment, keys
 * and signer are stood in for (stand_ins.c): Wine has none of them. Prints every call that reaches one of those with what it
 * was given, then the answer and the log. run.sh compares it all with install.txt. The certificate store and the elevated
 * step are Wine's own, the prompt aside.
 *
 *   install.exe <the DLL, in a folder with a program named intentic-desktop.exe> */
#include "stand_ins.h"

#include <stdio.h>
#include <wchar.h>

static wchar_t dll_path[MAX_PATH], folder[MAX_PATH], log_path[MAX_PATH];
wchar_t temporary[MAX_PATH];

/* --- the PC's Trusted People ---------------------------------------------------------------------------------------------------------- */

static HCERTSTORE open_store(void) {
    return CertOpenStore(CERT_STORE_PROV_SYSTEM_W, 0, 0, CERT_SYSTEM_STORE_LOCAL_MACHINE, L"TrustedPeople");
}

static PCCERT_CONTEXT certificate_for(const wchar_t *name) {
    BYTE bytes[256];
    DWORD size = sizeof bytes;
    CertStrToNameW(X509_ASN_ENCODING, name, CERT_X500_NAME_STR, NULL, bytes, &size, NULL);
    CERT_NAME_BLOB subject = {size, bytes};
    return CertCreateSelfSignCertificate(0, &subject, 0, NULL, NULL, NULL, NULL, NULL);
}

static void trust(PCCERT_CONTEXT certificate) {
    HCERTSTORE store = open_store();
    CertAddCertificateContextToStore(store, certificate, CERT_STORE_ADD_ALWAYS, NULL);
    CertCloseStore(store, 0);
}

static int by_text(const void *one, const void *other) { return wcscmp(*(wchar_t *const *)one, *(wchar_t *const *)other); }

/* Prints the certificates there, which the store keeps in no order of its own, or takes them all out. */
static void show_trusted(bool clear) {
    static wchar_t lines[16][600];
    wchar_t *sorted[16];
    int found = 0;
    HCERTSTORE store = open_store();
    PCCERT_CONTEXT each = NULL;
    while ((each = CertEnumCertificatesInStore(store, each)) && found < 16) {
        /* Which gives `each` up. */
        if (clear) {
            CertDeleteCertificateFromStore(each), each = NULL;
            continue;
        }
        wchar_t name[256], friendly[256] = L"";
        DWORD size = sizeof friendly;
        CertNameToStrW(X509_ASN_ENCODING, &each->pCertInfo->Subject, CERT_X500_NAME_STR, name, 256);
        CertGetCertificateContextProperty(each, CERT_FRIENDLY_NAME_PROP_ID, friendly, &size);
        swprintf_s(sorted[found] = lines[found], 600, L"%ls (%ls)", name, friendly);
        found++;
    }
    CertCloseStore(store, 0);
    qsort(sorted, found, sizeof *sorted, by_text);
    for (int i = 0; i < found; i++) say(L"  trusted: %ls", sorted[i]);
}

/* --- the cases ---------------------------------------------------------------------------------------------------------------------------- */

typedef HRESULT(STDAPICALLTYPE *Install)(BOOL, PCWSTR);
typedef HRESULT(STDAPICALLTYPE *Server)(void);
static Install install;

static void show_log(void) {
    static char text[1 << 16];
    read_file(log_path, text, sizeof text);
    char *line = text;
    for (char *end; (end = strchr(line, '\n')); line = end + 1) {
        *end = 0;
        size_t digits = strspn(line, "0123456789");
        bool dated = digits >= 10 && line[digits] == ' ';
        wchar_t wide[4000];
        MultiByteToWideChar(CP_UTF8, 0, dated ? line + digits + 1 : line, -1, wide, 4000);
        say(L"  log%hs: %ls", dated ? "" : " with no date", wide);
    }
    if (*line) say(L"  log: a line that does not end");
    DeleteFileW(log_path);
}

/* Says what is there once a case is over. */
static void show_after(void) {
    /* The handler of a deployment lets go of it a moment after it has said it is done. */
    for (int tries = 0; live && tries < 100; tries++) Sleep(10);
    if (live) say(L"  %ld object(s) were not let go of", live);
    if (handles) say(L"  %d key handle(s) were not let go of", handles);
    live = handles = 0;
    WIN32_FIND_DATAW found;
    wchar_t pattern[MAX_PATH];
    swprintf_s(pattern, MAX_PATH, L"%lsintentic-explorer-menu-*", temporary);
    HANDLE left = FindFirstFileW(pattern, &found);
    if (left != INVALID_HANDLE_VALUE) say(L"  left behind: %ls", found.cFileName), FindClose(left);
    for (int i = 0; i < world.packages; i++) say(L"  registered: %ls at %hs", world.package[i].full_name, world.package[i].location);
    show_trusted(false);
    show_log();
}

static void ended(HRESULT code) {
    say(L"  answer: %08lx", code);
    show_after();
}

static void asked(const wchar_t *what, BOOL on, const wchar_t *mode) {
    say(L"%ls", what);
    ended(install(on, mode));
}

/* The PC as it is found: Windows 11, and nothing of ours on it. */
static void afresh(void) {
    memset(&world, 0, sizeof world);
    world.build = L"22631";
    show_trusted(true);
}

static void write_file(const wchar_t *path, const void *bytes, size_t length) {
    HANDLE file = CreateFileW(path, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, 0, NULL);
    DWORD written;
    WriteFile(file, bytes, (DWORD)length, &written, NULL);
    CloseHandle(file);
}

/* `what`, done by running `format` with the DLL's path and then `argument` in it, with nothing stood in for. */
static void run(const wchar_t *what, const wchar_t *format, const wchar_t *argument) {
    wchar_t line[2000];
    STARTUPINFOW start = {.cb = sizeof start};
    PROCESS_INFORMATION started;
    DWORD code = 99;
    swprintf_s(line, 2000, format, dll_path, argument);
    say(L"%ls", what);
    CreateProcessW(NULL, line, NULL, NULL, FALSE, 0, NULL, NULL, &start, &started);
    WaitForSingleObject(started.hProcess, INFINITE);
    GetExitCodeProcess(started.hProcess, &code);
    say(L"  exit code: %lu", code);
    show_after();
}

#define OURS "Intentic.ExplorerMenu"
#define HERE "CN=Intentic Explorer Menu"
#define TRUST L"rundll32.exe \"%ls\",TrustSigner %ls"

int wmain(int count, wchar_t **words) {
    if (count < 2) return 2;
    wcscpy_s(dll_path, MAX_PATH, words[1]);
    wcscpy_s(folder, MAX_PATH, words[1]);
    *wcsrchr(folder, L'\\') = 0;
    GetTempPathW(MAX_PATH, temporary);
    wchar_t home[MAX_PATH], release[MAX_PATH], app[MAX_PATH], away[MAX_PATH], file[MAX_PATH];
    swprintf_s(home, MAX_PATH, L"%ls\\home", folder);
    CreateDirectoryW(home, NULL);
    SetEnvironmentVariableW(L"USERPROFILE", home);
    swprintf_s(log_path, MAX_PATH, L"%ls\\.intentic\\logs\\explorer-menu.log", home);
    swprintf_s(release, MAX_PATH, L"%ls\\intentic-explorer-menu.msix", folder);
    swprintf_s(app, MAX_PATH, L"%ls\\intentic-desktop.exe", folder);
    swprintf_s(away, MAX_PATH, L"%ls\\away.exe", folder);
    swprintf_s(file, MAX_PATH, L"%lsa certificate.cer", temporary);
    DeleteFileW(log_path), DeleteFileW(release);

    CoInitializeEx(NULL, COINIT_APARTMENTTHREADED);
    HMODULE dll = LoadLibraryW(dll_path);
    if (!dll) return say(L"LoadLibrary: %lu", GetLastError()), 1;
    install = (Install)(void *)GetProcAddress(dll, "DllInstall");
    stand_in_for(dll);

    afresh();
    world.build = L"19045";
    asked(L"Windows 10", TRUE, L"interactive");
    world.build = NULL;
    asked(L"a Windows that does not say what it is", TRUE, L"interactive");
    afresh();
    MoveFileW(app, away);
    asked(L"no app beside the DLL", TRUE, L"interactive");
    MoveFileW(away, app);

    asked(L"the first install, a quiet one", TRUE, L"quiet");
    registered("Contoso.Other", "CN=Contoso", "1.0.0.0", L"C:\\Contoso");
    trust(certificate_for(L"CN=Contoso"));
    trust(certificate_for(L"CN=Intentic Explorer Menu"));
    asked(L"an interactive one", TRUE, L" interactive ");
    asked(L"the same again", TRUE, L"interactive");
    asked(L"and an update, a quiet one", TRUE, NULL);

    afresh();
    registered(OURS, HERE, "1.1.1.0", folder);
    asked(L"a quiet update that changed the manifest", TRUE, L"quiet");
    asked(L"an interactive one", TRUE, L"interactive");
    asked(L"an uninstall", FALSE, L"quiet");
    asked(L"another", FALSE, NULL);

    afresh();
    world.declined = true;
    asked(L"the prompt declined", TRUE, L"interactive");
    world.declined = false, world.key_stays = true;
    asked(L"a key that will not go", TRUE, L"interactive");

    afresh();
    static const char signed_package[] = "<Identity  Name=\"Intentic.ExplorerMenu\" Publisher=\"CN=Intentic, O=Intentic\" Version=\"1.2.3.0\" />SIGNED";
    write_file(release, signed_package, sizeof signed_package - 1);
    registered(OURS, HERE, "1.1.1.0", folder);
    asked(L"a release's own package, a quiet install", TRUE, L"quiet");
    world.refuse_adds = 1, world.add_refusal = (HRESULT)0x80073CFB;
    asked(L"the same package registered with other contents", TRUE, L"quiet");
    afresh();
    world.refuse_adds = 1, world.add_refusal = CERT_E_UNTRUSTEDROOT;
    asked(L"a release's package that Windows does not trust", TRUE, L"interactive");
    DeleteFileW(release);

    afresh();
    world.refuse_adds = 9, world.add_refusal = (HRESULT)0x80073CF0;
    asked(L"a package that will not register", TRUE, L"interactive");
    afresh();
    world.writer_refusal = E_ACCESSDENIED;
    asked(L"a package that cannot be written", TRUE, L"interactive");

    afresh();
    say(L"by hand, and away again by hand");
    ended(((Server)(void *)GetProcAddress(dll, "DllRegisterServer"))());
    ended(((Server)(void *)GetProcAddress(dll, "DllUnregisterServer"))());

    afresh();
    PCCERT_CONTEXT foreign = certificate_for(L"CN=Contoso"), ours = certificate_for(L"CN=Intentic Explorer Menu");
    trust(foreign), trust(ours);
    wchar_t quoted[MAX_PATH + 4];
    swprintf_s(quoted, MAX_PATH + 4, L" \"%ls\" ", file);
    write_file(file, foreign->pbCertEncoded, foreign->cbCertEncoded);
    run(L"the elevated step, for a certificate of somebody else's that is trusted already", TRUST, quoted);
    write_file(file, ours->pbCertEncoded, ours->cbCertEncoded);
    run(L"for ours, trusted already", TRUST, quoted);
    write_file(file, "hello", 5);
    run(L"for what is no certificate", TRUST, file);
    DeleteFileW(file);
    run(L"for a file that is not there", TRUST, file);
    afresh();

    static const wchar_t version[] = L"SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion";
    wchar_t build[32] = L"";
    DWORD size = sizeof build;
    RegGetValueW(HKEY_LOCAL_MACHINE, version, L"CurrentBuildNumber", RRF_RT_REG_SZ, NULL, build, &size);
    RegSetKeyValueW(HKEY_LOCAL_MACHINE, version, L"CurrentBuildNumber", REG_SZ, L"19045", 12);
    run(L"the installer's own command, on Windows 10", L"regsvr32.exe /s /n /i:interactive \"%ls\"", NULL);
    RegSetKeyValueW(HKEY_LOCAL_MACHINE, version, L"CurrentBuildNumber", REG_SZ, build, size);
    CoUninitialize();
    return 0;
}
