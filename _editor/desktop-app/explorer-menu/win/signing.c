/* The certificate made on this PC, the package signed with it, and the one step that makes the PC trust it. The keys, the
 * signature and the certificate store are Windows' own: the package has to be signed by what Windows will check it with. */
#include "shim.h"

#include <ncrypt.h>
#include <objbase.h>
#include <shellapi.h>
#include <wincrypt.h>

#define TRUSTED_PEOPLE L"TrustedPeople"

/* --- the certificate --------------------------------------------------------------------------------------------- */

typedef struct {
    NCRYPT_PROV_HANDLE provider;
    NCRYPT_KEY_HANDLE key;
    PCCERT_CONTEXT context;
} Certificate;

/* The one certificate a registration has in hand. It is here rather than only with the caller so that a registration that
 * trapped still leaves no key behind (menu.c `work`). */
static Certificate mine;

/* Deletes the key, and answers whether it is gone. */
int32_t intentic_menu_certificate_end(void) {
    int gone = 1;
    if (mine.context) CertFreeCertificateContext(mine.context);
    if (mine.key && FAILED(NCryptDeleteKey(mine.key, NCRYPT_SILENT_FLAG))) {
        NCryptFreeObject(mine.key);
        gone = 0;
    }
    if (mine.provider) NCryptFreeObject(mine.provider);
    memset(&mine, 0, sizeof mine);
    return gone;
}

void drop_certificate(void) { intentic_menu_certificate_end(); }

static int encode(LPCSTR kind, const void *value, LPSTR oid, BYTE *room, DWORD size, CERT_EXTENSION *out, Failure *failure) {
    if (!CryptEncodeObjectEx(X509_ASN_ENCODING, kind, value, 0, NULL, room, &size)) {
        return refused_last(failure, "encode extension");
    }
    *out = (CERT_EXTENSION){.pszObjId = oid, .fCritical = FALSE, .Value = {size, room}};
    return 1;
}

static int days_from_now(LONGLONG days, SYSTEMTIME *out, Failure *failure) {
    FILETIME file;
    GetSystemTimeAsFileTime(&file);
    ULARGE_INTEGER ticks = {.LowPart = file.dwLowDateTime, .HighPart = file.dwHighDateTime};
    ticks.QuadPart += (ULONGLONG)(days * 864000000000LL);
    file = (FILETIME){ticks.LowPart, ticks.HighPart};
    return FileTimeToSystemTime(&file, out) || refused_last(failure, "clock");
}

static int make_key(PCWSTR container, Failure *failure) {
    SECURITY_STATUS code = NCryptOpenStorageProvider(&mine.provider, MS_KEY_STORAGE_PROVIDER, 0);
    if (FAILED(code)) return refused_code(failure, "key storage provider", code);
    code = NCryptCreatePersistedKey(mine.provider, &mine.key, BCRYPT_RSA_ALGORITHM, container, 0, NCRYPT_OVERWRITE_KEY_FLAG);
    if (FAILED(code)) return refused_code(failure, "create key", code);
    DWORD bits = 2048;
    code = NCryptSetProperty(mine.key, NCRYPT_LENGTH_PROPERTY, (PBYTE)&bits, sizeof bits, 0);
    if (FAILED(code)) return refused_code(failure, "key length", code);
    code = NCryptFinalizeKey(mine.key, NCRYPT_SILENT_FLAG);
    return SUCCEEDED(code) || refused_code(failure, "finalize key", code);
}

static int make_certificate(PCWSTR subject, PWSTR container, Failure *failure) {
    BYTE name[512];
    DWORD size = sizeof name;
    if (!CertStrToNameW(X509_ASN_ENCODING, subject, CERT_X500_NAME_STR, NULL, name, &size, NULL)) {
        return refused_last(failure, "subject name");
    }
    CERT_NAME_BLOB subject_name = {size, name};

    /* Code signing, an end entity, digital signatures only: what app deployment asks of a package's signer. */
    LPSTR purpose = szOID_PKIX_KP_CODE_SIGNING;
    CERT_ENHKEY_USAGE usage = {1, &purpose};
    CERT_BASIC_CONSTRAINTS2_INFO constraints = {.fCA = FALSE};
    BYTE signatures = CERT_DIGITAL_SIGNATURE_KEY_USAGE;
    CRYPT_BIT_BLOB key_usage = {1, &signatures, 7};
    BYTE room[3][64];
    CERT_EXTENSION extension[3];
    if (!encode(X509_ENHANCED_KEY_USAGE, &usage, szOID_ENHANCED_KEY_USAGE, room[0], sizeof room[0], &extension[0], failure) ||
        !encode(X509_BASIC_CONSTRAINTS2, &constraints, szOID_BASIC_CONSTRAINTS2, room[1], sizeof room[1], &extension[1], failure) ||
        !encode(X509_KEY_USAGE, &key_usage, szOID_KEY_USAGE, room[2], sizeof room[2], &extension[2], failure)) {
        return 0;
    }
    CERT_EXTENSIONS extensions = {ARRAYSIZE(extension), extension};

    /* Valid from yesterday (a clock a little behind must not see it as not yet valid) for twenty years: the key is gone in
     * a moment, so the length only decides how long Windows keeps accepting the package it signed. */
    SYSTEMTIME start, end;
    if (!days_from_now(-1, &start, failure) || !days_from_now(20 * 365, &end, failure)) return 0;

    CRYPT_KEY_PROV_INFO where = {.pwszContainerName = container, .pwszProvName = (LPWSTR)MS_KEY_STORAGE_PROVIDER};
    CRYPT_ALGORITHM_IDENTIFIER algorithm = {.pszObjId = szOID_RSA_SHA256RSA};
    mine.context = CertCreateSelfSignCertificate(mine.key, &subject_name, 0, &where, &algorithm, &start, &end, &extensions);
    return mine.context || refused_last(failure, "create certificate");
}

/* A fresh key and a certificate for `subject` that it signs itself. The key is a stored one, under the name `container`,
 * because the signer finds a certificate's key by the name its properties carry. It lives until
 * `intentic_menu_certificate_end`. */
int32_t intentic_menu_certificate_new(const uint16_t *subject, uint16_t *container, Failure *failure) {
    intentic_menu_certificate_end();
    return make_key((PCWSTR)container, failure) && make_certificate((PCWSTR)subject, (PWSTR)container, failure);
}

/* The certificate as it goes in a .cer file. */
uint32_t intentic_menu_certificate(uint8_t *out, size_t room) {
    if (!mine.context) return 0;
    if (mine.context->cbCertEncoded <= room) memcpy(out, mine.context->pbCertEncoded, mine.context->cbCertEncoded);
    return mine.context->cbCertEncoded;
}

/* --- the signature ----------------------------------------------------------------------------------------------- */

/* mssign32.dll has neither a header nor an import library in the SDK; these are the structures its documentation gives, and
 * the last two are from "How to programmatically sign an app package". */
typedef struct {
    DWORD cbSize;
    LPCWSTR pwszFileName;
    HANDLE hFile;
} SIGNER_FILE_INFO;

typedef struct {
    DWORD cbSize;
    DWORD *pdwIndex;
    DWORD dwSubjectChoice;
    SIGNER_FILE_INFO *pSignerFileInfo;
} SIGNER_SUBJECT_INFO;
enum { SIGNER_SUBJECT_FILE = 1 };

typedef struct {
    DWORD cbSize;
    PCCERT_CONTEXT pSigningCert;
    DWORD dwCertPolicy;
    HCERTSTORE hCertStore;
} SIGNER_CERT_STORE_INFO;
enum { SIGNER_CERT_POLICY_CHAIN = 2 };

typedef struct {
    DWORD cbSize;
    DWORD dwCertChoice;
    SIGNER_CERT_STORE_INFO *pCertStoreInfo;
    HWND hwnd;
} SIGNER_CERT;
enum { SIGNER_CERT_STORE = 2 };

typedef struct {
    DWORD cbSize;
    ALG_ID algidHash;
    DWORD dwAttrChoice;
    void *pAttrAuthcode;
    PCRYPT_ATTRIBUTES psAuthenticated;
    PCRYPT_ATTRIBUTES psUnauthenticated;
} SIGNER_SIGNATURE_INFO;
enum { SIGNER_NO_ATTR = 0 };

typedef struct SIGNER_CONTEXT SIGNER_CONTEXT;

typedef struct {
    DWORD dwFlags;
    SIGNER_SUBJECT_INFO *pSubjectInfo;
    SIGNER_CERT *pSigningCert;
    SIGNER_SIGNATURE_INFO *pSignatureInfo;
    void *pProviderInfo;
    DWORD dwTimestampFlags;
    PCSTR pszAlgorithmOid;
    PCWSTR pwszTimestampURL;
    PCRYPT_ATTRIBUTES pCryptAttrs;
    void *pSipData;
    SIGNER_CONTEXT **pSignerContext;
    void *pCryptoPolicy;
    void *pReserved;
} SIGNER_SIGN_EX2_PARAMS;

typedef struct {
    SIGNER_SIGN_EX2_PARAMS *pSignerParams;
    IUnknown *pAppxSipState;
} APPX_SIP_CLIENT_DATA;

typedef HRESULT(WINAPI *SignEx2)(DWORD, SIGNER_SUBJECT_INFO *, SIGNER_CERT *, SIGNER_SIGNATURE_INFO *, void *, DWORD, PCSTR,
                                 PCWSTR, PCRYPT_ATTRIBUTES, void *, SIGNER_CONTEXT **, void *, void *);
typedef HRESULT(WINAPI *FreeSignerContext)(SIGNER_CONTEXT *);

/* Signs the package at `path` the way signtool does: SignerSignEx2 with the app-package SIP's own client data, without which
 * the SIP refuses ("The SIP_SUBJECTINFO structure used to sign the package didn't contain the required data", the answer
 * PowerShell's Set-AuthenticodeSignature gets for an .msix). */
int32_t intentic_menu_sign(const uint16_t *path, Failure *failure) {
    HMODULE module = LoadLibraryExW(L"mssign32.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
    SignEx2 sign = module ? (SignEx2)(void *)GetProcAddress(module, "SignerSignEx2") : NULL;
    FreeSignerContext free_context = module ? (FreeSignerContext)(void *)GetProcAddress(module, "SignerFreeSignerContext") : NULL;
    if (!sign || !free_context) return refused_last(failure, "sign package");

    DWORD index = 0;
    SIGNER_FILE_INFO file = {.cbSize = sizeof file, .pwszFileName = (LPCWSTR)path};
    SIGNER_SUBJECT_INFO subject = {sizeof subject, &index, SIGNER_SUBJECT_FILE, &file};
    SIGNER_CERT_STORE_INFO store = {.cbSize = sizeof store, .pSigningCert = mine.context, .dwCertPolicy = SIGNER_CERT_POLICY_CHAIN};
    SIGNER_CERT signer = {.cbSize = sizeof signer, .dwCertChoice = SIGNER_CERT_STORE, .pCertStoreInfo = &store};
    /* The hash the package's block map was written with (packages.c). */
    SIGNER_SIGNATURE_INFO signature = {.cbSize = sizeof signature, .algidHash = CALG_SHA_256, .dwAttrChoice = SIGNER_NO_ATTR};
    SIGNER_CONTEXT *context = NULL;
    SIGNER_SIGN_EX2_PARAMS params = {
        .pSubjectInfo = &subject, .pSigningCert = &signer, .pSignatureInfo = &signature, .pSignerContext = &context};
    APPX_SIP_CLIENT_DATA sip = {.pSignerParams = &params};
    params.pSipData = &sip;
    HRESULT code = sign(0, &subject, &signer, &signature, NULL, 0, NULL, NULL, NULL, &sip, &context, NULL, NULL);
    int done = SUCCEEDED(code) || refused(failure, "sign package", code);
    if (sip.pAppxSipState) IUnknown_Release(sip.pAppxSipState);
    if (context) free_context(context);
    FreeLibrary(module);
    return done;
}

/* --- the PC's Trusted People ------------------------------------------------------------------------------------- */

static int open_trusted(bool write, HCERTSTORE *store, Failure *failure) {
    DWORD flags = CERT_SYSTEM_STORE_LOCAL_MACHINE | (write ? 0 : CERT_STORE_READONLY_FLAG);
    *store = CertOpenStore(CERT_STORE_PROV_SYSTEM_W, 0, 0, flags, TRUSTED_PEOPLE);
    return *store || refused_last(failure, "open Trusted People");
}

/* The certificate at place `at` in the store, or a `*length` of 0 past its end. */
int32_t intentic_menu_trusted(uint32_t at, uint8_t *out, size_t room, uint32_t *length, Failure *failure) {
    HCERTSTORE store;
    *length = 0;
    if (!open_trusted(false, &store, failure)) return 0;
    PCCERT_CONTEXT found = NULL;
    do found = CertEnumCertificatesInStore(store, found);
    while (found && at--);
    if (found) {
        *length = found->cbCertEncoded;
        if (*length <= room) memcpy(out, found->pbCertEncoded, *length);
        CertFreeCertificateContext(found);
    }
    CertCloseStore(store, 0);
    return 1;
}

static PCCERT_CONTEXT read_certificate(const uint8_t *encoded, size_t length) {
    return CertCreateCertificateContext(X509_ASN_ENCODING, encoded, (DWORD)length);
}

/* Who `encoded` is issued to and by, each ended with a NUL in `out`. As text, because one name can be encoded in more than
 * one way (Windows writes a PrintableString, OpenSSL a UTF8String), and the bytes of the two differ. */
int32_t intentic_menu_names(const uint8_t *encoded, size_t length, uint16_t *out, size_t room, uint32_t *units, Failure *failure) {
    PCCERT_CONTEXT certificate = read_certificate(encoded, length);
    if (!certificate) return refused_last(failure, "trust certificate");
    CERT_NAME_BLOB *names[] = {&certificate->pCertInfo->Subject, &certificate->pCertInfo->Issuer};
    size_t used = 0;
    for (size_t i = 0; i < ARRAYSIZE(names); i++) {
        DWORD needed = CertNameToStrW(X509_ASN_ENCODING, names[i], CERT_X500_NAME_STR, NULL, 0);
        if (used + needed <= room) {
            CertNameToStrW(X509_ASN_ENCODING, names[i], CERT_X500_NAME_STR, (LPWSTR)out + used, needed);
        }
        used += needed;
    }
    CertFreeCertificateContext(certificate);
    *units = (uint32_t)used;
    return 1;
}

int32_t intentic_menu_trust_certificate(const uint8_t *encoded, size_t length, uint16_t *friendly_name, Failure *failure) {
    HCERTSTORE store;
    PCCERT_CONTEXT added = NULL;
    if (!open_trusted(true, &store, failure)) return 0;
    int done = CertAddEncodedCertificateToStore(store, X509_ASN_ENCODING, encoded, (DWORD)length, CERT_STORE_ADD_REPLACE_EXISTING, &added);
    if (done) {
        CRYPT_DATA_BLOB name = {(DWORD)((wcslen((PCWSTR)friendly_name) + 1) * sizeof *friendly_name), (BYTE *)friendly_name};
        CertSetCertificateContextProperty(added, CERT_FRIENDLY_NAME_PROP_ID, 0, &name);
        CertFreeCertificateContext(added);
    } else {
        refused_last(failure, "trust certificate");
    }
    CertCloseStore(store, 0);
    return done;
}

int32_t intentic_menu_distrust_certificate(const uint8_t *encoded, size_t length, Failure *failure) {
    HCERTSTORE store;
    if (!open_trusted(true, &store, failure)) return 0;
    PCCERT_CONTEXT wanted = read_certificate(encoded, length);
    PCCERT_CONTEXT found = wanted ? CertFindCertificateInStore(store, X509_ASN_ENCODING, 0, CERT_FIND_EXISTING, wanted, NULL) : NULL;
    /* CertDeleteCertificateFromStore gives `found` up whatever it answers. */
    int done = found && CertDeleteCertificateFromStore(found);
    if (!done) refused_last(failure, "untrust an earlier certificate");
    if (wanted) CertFreeCertificateContext(wanted);
    CertCloseStore(store, 0);
    return done;
}

/* --- the administrator's step ------------------------------------------------------------------------------------- */

/* Runs `program` as an administrator, behind the UAC prompt, and waits for it. `*declined` when the prompt was. */
int32_t intentic_menu_elevate(const uint16_t *program, const uint16_t *parameters, uint32_t *declined, uint32_t *exit_code, Failure *failure) {
    SHELLEXECUTEINFOW how = {
        .cbSize = sizeof how,
        .fMask = SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC,
        .hwnd = GetForegroundWindow(),
        .lpVerb = L"runas",
        .lpFile = (LPCWSTR)program,
        .lpParameters = (LPCWSTR)parameters,
        .nShow = SW_HIDE,
    };
    *declined = 0;
    *exit_code = 1;
    if (!ShellExecuteExW(&how)) {
        *declined = GetLastError() == ERROR_CANCELLED;
        return *declined || refused_last(failure, "start the elevated step");
    }
    DWORD waited = WaitForSingleObject(how.hProcess, INFINITE);
    int ended = waited == WAIT_OBJECT_0 && GetExitCodeProcess(how.hProcess, (DWORD *)exit_code);
    if (!ended) refused_last(failure, "wait for the elevated step");
    CloseHandle(how.hProcess);
    return ended;
}

/* --- the rest of what a registration asks ------------------------------------------------------------------------- */

/* Windows' build number as the registry has it, "22631". */
uint32_t intentic_menu_build(uint16_t *out, size_t room) {
    DWORD size = (DWORD)(room * sizeof *out);
    LSTATUS code = RegGetValueW(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion", L"CurrentBuildNumber", RRF_RT_REG_SZ,
                                NULL, out, &size);
    return code == ERROR_SUCCESS ? (uint32_t)wcsnlen((PCWSTR)out, room) : 0;
}

/* The directory for temporary files, with its closing backslash. */
uint32_t intentic_menu_temp(uint16_t *out, size_t room) {
    DWORD units = GetTempPathW((DWORD)room, (LPWSTR)out);
    return units < room ? units : 0;
}
