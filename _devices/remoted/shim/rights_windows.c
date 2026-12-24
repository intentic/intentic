#include "service_windows.h"
#ifdef _WIN32
#include <aclapi.h>
#include <objbase.h>
#include <sddl.h>
#include <shlobj.h>
#include <stdlib.h>
#include <string.h>
#include <userenv.h>
#include <wtsapi32.h>

uint32_t itr_say(const wchar_t *text, size_t len, uint16_t *out, size_t out_units, uint32_t *used) {
  if (len > out_units) return ERROR_INSUFFICIENT_BUFFER;
  memcpy(out, text, len * sizeof *text);
  *used = (uint32_t)len;
  return 0;
}

uint32_t itr_say_sid(void *sid, uint16_t *out, size_t out_units, uint32_t *used) {
  wchar_t *text = NULL;
  if (!ConvertSidToStringSidW(sid, &text)) return failure();
  uint32_t why = itr_say(text, wcslen(text), out, out_units, used);
  LocalFree(text);
  return why;
}

uint32_t itr_descriptor(const uint16_t *sddl, size_t units, void **made) {
  *made = NULL;
  if (units == 0) return 0;
  return ConvertStringSecurityDescriptorToSecurityDescriptorW(text_of(sddl, units), SDDL_REVISION_1, made, NULL) ? 0 : failure();
}

uint32_t itr_token_own(int32_t adjust, uint64_t *token) {
  HANDLE made = NULL;
  DWORD access = TOKEN_QUERY | (adjust ? TOKEN_ADJUST_PRIVILEGES : TOKEN_DUPLICATE);
  if (!OpenProcessToken(GetCurrentProcess(), access, &made)) return failure();
  *token = number_of(made);
  return 0;
}

uint32_t itr_token_enable(uint64_t token, ITR_TEXT(privilege)) {
  TOKEN_PRIVILEGES one = {.PrivilegeCount = 1, .Privileges[0].Attributes = SE_PRIVILEGE_ENABLED};
  if (!LookupPrivilegeValueW(NULL, text_of(privilege, privilege_units), &one.Privileges[0].Luid)) return failure();
  if (!AdjustTokenPrivileges(handle_of(token), FALSE, &one, 0, NULL, NULL)) return failure();
  // It succeeds for a privilege the token does not hold, and says so here.
  return GetLastError();
}

uint32_t itr_token_of_session(uint32_t session, uint64_t *token) {
  HANDLE made = NULL;
  if (!WTSQueryUserToken(session, &made)) return failure();
  *token = number_of(made);
  return 0;
}

static uint32_t told_of(uint64_t token, TOKEN_INFORMATION_CLASS what, void *out, DWORD size) {
  DWORD used = 0;
  return GetTokenInformation(handle_of(token), what, out, size, &used) ? 0 : failure();
}

uint32_t itr_token_elevation(uint64_t token, uint32_t *kind) {
  TOKEN_ELEVATION_TYPE type = TokenElevationTypeDefault;
  uint32_t why = told_of(token, TokenElevationType, &type, sizeof type);
  *kind = (uint32_t)type;
  return why;
}

uint32_t itr_token_linked(uint64_t token, uint64_t *linked) {
  TOKEN_LINKED_TOKEN other = {0};
  uint32_t why = told_of(token, TokenLinkedToken, &other, sizeof other);
  *linked = number_of(other.LinkedToken);
  return why;
}

uint32_t itr_token_is_elevated(uint64_t token, uint32_t *is) {
  TOKEN_ELEVATION told = {0};
  uint32_t why = told_of(token, TokenElevation, &told, sizeof told);
  *is = told.TokenIsElevated != 0;
  return why;
}

uint32_t itr_token_is_administrator(uint64_t token, uint32_t *is) {
  union {
    SID sid;
    uint8_t room[SECURITY_MAX_SID_SIZE];
  } administrators;
  DWORD size = sizeof administrators;
  if (!CreateWellKnownSid(WinBuiltinAdministratorsSid, NULL, &administrators.sid, &size)) return failure();
  // CheckTokenMembership wants an impersonation token, and one that only identifies is enough.
  HANDLE identity = NULL;
  if (!DuplicateTokenEx(handle_of(token), TOKEN_QUERY, NULL, SecurityIdentification, TokenImpersonation, &identity))
    return failure();
  BOOL is_member = FALSE;
  uint32_t why = CheckTokenMembership(identity, &administrators.sid, &is_member) ? 0 : failure();
  CloseHandle(identity);
  *is = is_member != FALSE;
  return why;
}

uint32_t itr_token_primary(uint64_t token, uint64_t *primary) {
  HANDLE made = NULL;
  if (!DuplicateTokenEx(handle_of(token), TOKEN_ALL_ACCESS, NULL, SecurityImpersonation, TokenPrimary, &made)) return failure();
  *primary = number_of(made);
  return 0;
}

uint32_t itr_token_session(uint64_t token, uint32_t *session) {
  DWORD number = 0;
  uint32_t why = told_of(token, TokenSessionId, &number, sizeof number);
  *session = number;
  return why;
}

uint32_t itr_token_move(uint64_t token, uint32_t session) {
  DWORD number = session;
  return SetTokenInformation(handle_of(token), TokenSessionId, &number, sizeof number) ? 0 : failure();
}

uint32_t itr_token_user(uint64_t token, ITR_ROOM(sid)) {
  union {
    TOKEN_USER user;
    uint8_t room[sizeof(TOKEN_USER) + SECURITY_MAX_SID_SIZE];
  } told;
  uint32_t why = told_of(token, TokenUser, &told, sizeof told);
  return why != 0 ? why : itr_say_sid(told.user.User.Sid, sid, sid_units, used);
}

uint32_t itr_token_environment(uint64_t token, ITR_ROOM(block)) {
  void *made = NULL;
  if (!CreateEnvironmentBlock(&made, handle_of(token), FALSE)) return failure();
  const wchar_t *text = made;
  size_t len = 0;
  while (text[len] != 0) len += wcslen(text + len) + 1;
  uint32_t why = itr_say(text, len + 1, block, block_units, used);
  DestroyEnvironmentBlock(made);
  return why;
}

uint32_t itr_owner_of_file(ITR_TEXT(path), ITR_ROOM(sid)) {
  PSID owner = NULL;
  PSECURITY_DESCRIPTOR all = NULL;
  DWORD why = GetNamedSecurityInfoW(text_of(path, path_units), SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION, &owner, NULL, NULL,
                                    NULL, &all);
  if (why != ERROR_SUCCESS) return why;
  why = itr_say_sid(owner, sid, sid_units, used);
  LocalFree(all);
  return why;
}

uint32_t itr_set_acl(ITR_TEXT(path), ITR_TEXT(sddl)) {
  void *descriptor = NULL;
  uint32_t why = itr_descriptor(sddl, sddl_units, &descriptor);
  if (why != 0) return why;
  if (!SetFileSecurityW(text_of(path, path_units), DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION, descriptor))
    why = failure();
  LocalFree(descriptor);
  return why;
}

int32_t itr_is_real_folder(ITR_TEXT(path)) {
  DWORD what = GetFileAttributesW(text_of(path, path_units));
  return what != INVALID_FILE_ATTRIBUTES && (what & FILE_ATTRIBUTE_DIRECTORY) != 0 && (what & FILE_ATTRIBUTE_REPARSE_POINT) == 0;
}

uint32_t itr_make_folder(ITR_TEXT(path), ITR_TEXT(sddl)) {
  SECURITY_ATTRIBUTES who = {.nLength = sizeof who};
  uint32_t why = itr_descriptor(sddl, sddl_units, &who.lpSecurityDescriptor);
  if (why != 0) return why;
  if (!CreateDirectoryW(text_of(path, path_units), &who)) why = failure();
  LocalFree(who.lpSecurityDescriptor);
  return why;
}

uint32_t itr_write_new(ITR_TEXT(path), ITR_TEXT(sddl), const uint8_t *bytes, size_t len) {
  SECURITY_ATTRIBUTES who = {.nLength = sizeof who};
  uint32_t why = itr_descriptor(sddl, sddl_units, &who.lpSecurityDescriptor);
  if (why != 0) return why;
  HANDLE file = CreateFileW(text_of(path, path_units), GENERIC_WRITE, 0, &who, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, NULL);
  why = file == INVALID_HANDLE_VALUE ? failure() : 0;
  LocalFree(who.lpSecurityDescriptor);
  if (why != 0) return why;
  while (len > 0 && why == 0) {
    DWORD some = len > 1 << 20 ? 1 << 20 : (DWORD)len, went = 0;
    if (!WriteFile(file, bytes, some, &went, NULL)) why = failure();
    else if (went == 0) why = ERROR_DISK_FULL;
    bytes += went;
    len -= went;
  }
  CloseHandle(file);
  if (why != 0) DeleteFileW(text_of(path, path_units));
  return why;
}

uint32_t itr_known_folder(uint32_t which, ITR_ROOM(path)) {
  const KNOWNFOLDERID *folders[] = {&FOLDERID_ProgramData, &FOLDERID_Windows, &FOLDERID_System, &FOLDERID_ProgramFiles};
  if (which >= sizeof folders / sizeof *folders) return ERROR_INVALID_PARAMETER;
  wchar_t *text = NULL;
  HRESULT told = SHGetKnownFolderPath(folders[which], KF_FLAG_DEFAULT, NULL, &text);
  uint32_t why = SUCCEEDED(told)                              ? itr_say(text, wcslen(text), path, path_units, used)
                 : HRESULT_FACILITY(told) == FACILITY_WIN32   ? (uint32_t)HRESULT_CODE(told)
                                                              : ERROR_PATH_NOT_FOUND;
  CoTaskMemFree(text);
  return why;
}

uint32_t itr_real_path(ITR_TEXT(path), ITR_ROOM(real)) {
  HANDLE found = CreateFileW(text_of(path, path_units), 0, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL,
                             OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, NULL);
  if (found == INVALID_HANDLE_VALUE) return failure();
  DWORD len = GetFinalPathNameByHandleW(found, (wchar_t *)real, (DWORD)real_units, VOLUME_NAME_DOS);
  uint32_t why = len == 0 ? failure() : len >= real_units ? ERROR_INSUFFICIENT_BUFFER : 0;
  CloseHandle(found);
  *used = why == 0 ? len : 0;
  return why;
}

uint32_t itr_copy_file(ITR_TEXT(from), ITR_TEXT(to)) {
  return CopyFileW(text_of(from, from_units), text_of(to, to_units), FALSE) ? 0 : failure();
}

int32_t itr_is_gone_within(ITR_TEXT(folder), ITR_TEXT(parent), uint32_t ms) {
  ULONGLONG until = GetTickCount64() + ms;
  // Made before the first look, so a folder that goes in between is not missed.
  HANDLE change = FindFirstChangeNotificationW(text_of(parent, parent_units), FALSE, FILE_NOTIFY_CHANGE_DIR_NAME);
  int is_gone;
  while (!(is_gone = GetFileAttributesW(text_of(folder, folder_units)) == INVALID_FILE_ATTRIBUTES)) {
    ULONGLONG now = GetTickCount64();
    if (now >= until) break;
    // Where nothing tells it, it is looked for once more at the end.
    if (change == INVALID_HANDLE_VALUE) Sleep((DWORD)(until - now));
    else if (WaitForSingleObject(change, (DWORD)(until - now)) == WAIT_OBJECT_0 && !FindNextChangeNotification(change)) break;
  }
  if (change != INVALID_HANDLE_VALUE) FindCloseChangeNotification(change);
  return is_gone;
}

#define POLICY L"SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System"
#define SAS_VALUE L"SoftwareSASGeneration"

uint32_t itr_sas_policy(uint32_t *is_set, uint32_t *value) {
  DWORD number = 0, size = sizeof number;
  LSTATUS why = RegGetValueW(HKEY_LOCAL_MACHINE, POLICY, SAS_VALUE, RRF_RT_REG_DWORD, NULL, &number, &size);
  *is_set = why == ERROR_SUCCESS;
  *value = number;
  return why == ERROR_FILE_NOT_FOUND ? 0 : (uint32_t)why;
}

uint32_t itr_set_sas_policy(uint32_t is_set, uint32_t value) {
  HKEY key;
  LSTATUS why = RegOpenKeyExW(HKEY_LOCAL_MACHINE, POLICY, 0, KEY_SET_VALUE, &key);
  if (why != ERROR_SUCCESS) return (uint32_t)why;
  DWORD number = value;
  if (is_set) {
    why = RegSetValueExW(key, SAS_VALUE, 0, REG_DWORD, (const BYTE *)&number, sizeof number);
  } else {
    why = RegDeleteValueW(key, SAS_VALUE);
    if (why == ERROR_FILE_NOT_FOUND) why = ERROR_SUCCESS;
  }
  RegCloseKey(key);
  return (uint32_t)why;
}

uint32_t itr_send_sas(void) {
  // Only Windows' own: a service must not take a sas.dll from beside a program.
  HMODULE sas = LoadLibraryExW(L"sas.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
  if (sas == NULL) return failure();
  union {
    FARPROC found;
    void(WINAPI *send)(BOOL as_user);
  } call = {.found = GetProcAddress(sas, "SendSAS")};
  uint32_t why = call.found == NULL ? failure() : 0;
  if (why == 0) call.send(FALSE);
  FreeLibrary(sas);
  return why;
}
#endif
