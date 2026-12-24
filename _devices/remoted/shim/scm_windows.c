#include "service_windows.h"
#ifdef _WIN32
#include <stdlib.h>

static SC_HANDLE sc(uint64_t number) { return (SC_HANDLE)(uintptr_t)number; }

static uint32_t made(SC_HANDLE handle, uint64_t *out) {
  *out = (uint64_t)(uintptr_t)handle;
  return handle == NULL ? failure() : 0;
}

uint32_t itr_scm_open(int32_t to_change, uint64_t *manager) {
  return made(OpenSCManagerW(NULL, NULL, to_change ? SC_MANAGER_ALL_ACCESS : SC_MANAGER_CONNECT | SC_MANAGER_ENUMERATE_SERVICE),
              manager);
}

uint32_t itr_scm_service(uint64_t manager, ITR_TEXT(name), int32_t to_change, uint64_t *service) {
  return made(OpenServiceW(sc(manager), text_of(name, name_units), to_change ? SERVICE_ALL_ACCESS : SERVICE_QUERY_STATUS),
              service);
}

void itr_scm_close(uint64_t handle) {
  if (handle != 0) CloseServiceHandle(sc(handle));
}

uint32_t itr_scm_state(uint64_t service, uint32_t *state) {
  SERVICE_STATUS_PROCESS now = {0};
  DWORD used = 0;
  uint32_t why = QueryServiceStatusEx(sc(service), SC_STATUS_PROCESS_INFO, (BYTE *)&now, sizeof now, &used) ? 0 : failure();
  *state = now.dwCurrentState;
  return why;
}

struct ask {
  SERVICE_NOTIFY_2W notify;
  volatile LONG is_told;
};

static VOID CALLBACK told(void *given) {
  SERVICE_NOTIFY_2W *notify = given;
  InterlockedExchange(&((struct ask *)notify->pContext)->is_told, 1);
}

uint32_t itr_scm_told(uint64_t handle, uint32_t mask, uint32_t ms, uint32_t *state) {
  struct ask *a = calloc(1, sizeof *a);
  if (a == NULL) return 2;
  a->notify.dwVersion = SERVICE_NOTIFY_STATUS_CHANGE;
  a->notify.pfnNotifyCallback = told;
  a->notify.pContext = a;
  ULONGLONG until = GetTickCount64() + ms;
  if (NotifyServiceStatusChangeW(sc(handle), mask, &a->notify) != ERROR_SUCCESS) {
    free(a);
    return 2;
  }
  while (!a->is_told) {
    ULONGLONG now = GetTickCount64();
    // The manager calls back while this sleeps. When it has not in time, the ask stays as it is: until the handle is closed
    // the manager may still write into it. It is one for each wait, in a command that ends soon after.
    if (SleepEx(now >= until ? 0 : (DWORD)(until - now), TRUE) != WAIT_IO_COMPLETION && !a->is_told) return 1;
  }
  uint32_t answer = a->notify.dwNotificationStatus == ERROR_SUCCESS ? 0 : 2;
  *state = a->notify.ServiceStatus.dwCurrentState;
  LocalFree(a->notify.pszServiceNames);
  free(a);
  return answer;
}

uint32_t itr_scm_create(uint64_t manager, ITR_TEXT(name), ITR_TEXT(display), ITR_TEXT(command), uint64_t *service) {
  // No account is LocalSystem.
  return made(CreateServiceW(sc(manager), text_of(name, name_units), text_of(display, display_units), SERVICE_ALL_ACCESS,
                             SERVICE_WIN32_OWN_PROCESS, SERVICE_AUTO_START, SERVICE_ERROR_NORMAL,
                             text_of(command, command_units), NULL, NULL, NULL, NULL, NULL),
              service);
}

uint32_t itr_scm_update(uint64_t service, ITR_TEXT(display), ITR_TEXT(command)) {
  return ChangeServiceConfigW(sc(service), SERVICE_NO_CHANGE, SERVICE_AUTO_START, SERVICE_NO_CHANGE,
                              text_of(command, command_units), NULL, NULL, NULL, NULL, NULL, text_of(display, display_units))
             ? 0
             : failure();
}

uint32_t itr_scm_describe(uint64_t service, ITR_TEXT(description)) {
  SERVICE_DESCRIPTIONW text = {.lpDescription = (wchar_t *)(uintptr_t)text_of(description, description_units)};
  // 5 s after a crash, the count of them forgotten after a day.
  SC_ACTION again[] = {{SC_ACTION_RESTART, 5000}, {SC_ACTION_RESTART, 5000}, {SC_ACTION_RESTART, 30000}};
  SERVICE_FAILURE_ACTIONSW crashes = {.dwResetPeriod = 86400, .cActions = 3, .lpsaActions = again};
  uint32_t why = ChangeServiceConfig2W(sc(service), SERVICE_CONFIG_DESCRIPTION, &text) ? 0 : failure();
  if (!ChangeServiceConfig2W(sc(service), SERVICE_CONFIG_FAILURE_ACTIONS, &crashes)) why = failure();
  return why;
}

uint32_t itr_scm_start(uint64_t service) { return StartServiceW(sc(service), 0, NULL) ? 0 : failure(); }

uint32_t itr_scm_stop(uint64_t service) {
  SERVICE_STATUS now;
  return ControlService(sc(service), SERVICE_CONTROL_STOP, &now) ? 0 : failure();
}

uint32_t itr_scm_delete(uint64_t service) { return DeleteService(sc(service)) ? 0 : failure(); }

// The one service of this process. The manager's calls carry nothing of the caller's until one was answered.
static struct {
  HANDLE port, begun, over, dispatcher;
  SERVICE_STATUS_HANDLE status;
  uint64_t key;
  uint32_t stop, session, exit, why;
  wchar_t name[128];
} service;

static void report(DWORD state, DWORD exit) {
  int is_settled = state == SERVICE_RUNNING || state == SERVICE_STOPPED;
  SERVICE_STATUS now = {.dwServiceType = SERVICE_WIN32_OWN_PROCESS,
                        .dwCurrentState = state,
                        .dwControlsAccepted = state == SERVICE_RUNNING ? SERVICE_ACCEPT_STOP | SERVICE_ACCEPT_SHUTDOWN |
                                                                             SERVICE_ACCEPT_SESSIONCHANGE
                                                                       : 0,
                        .dwWin32ExitCode = exit,
                        .dwWaitHint = is_settled ? 0 : 10000};
  SetServiceStatus(service.status, &now);
}

static DWORD WINAPI asked(DWORD control, DWORD event, void *data, void *context) {
  (void)event, (void)data, (void)context;
  switch (control) {
    case SERVICE_CONTROL_STOP:
    case SERVICE_CONTROL_SHUTDOWN:
      report(SERVICE_STOP_PENDING, 0);
      PostQueuedCompletionStatus(service.port, service.stop, (ULONG_PTR)service.key, NULL);
      return NO_ERROR;
    case SERVICE_CONTROL_SESSIONCHANGE:
      PostQueuedCompletionStatus(service.port, service.session, (ULONG_PTR)service.key, NULL);
      return NO_ERROR;
    case SERVICE_CONTROL_INTERROGATE:
      return NO_ERROR;
    default:
      return ERROR_CALL_NOT_IMPLEMENTED;
  }
}

static void WINAPI serve(DWORD argc, wchar_t **argv) {
  (void)argc, (void)argv;
  service.status = RegisterServiceCtrlHandlerExW(service.name, asked, NULL);
  service.why = service.status == NULL ? failure() : 0;
  if (service.status != NULL) report(SERVICE_START_PENDING, 0);
  SetEvent(service.begun);
  if (service.status == NULL) return;
  WaitForSingleObject(service.over, INFINITE);
  report(SERVICE_STOPPED, service.exit);
}

static DWORD WINAPI dispatch(void *given) {
  (void)given;
  SERVICE_TABLE_ENTRYW table[] = {{service.name, serve}, {NULL, NULL}};
  if (!StartServiceCtrlDispatcherW(table)) {
    service.why = failure();
    SetEvent(service.begun);
  }
  return 0;
}

uint32_t itr_service_begin(uint64_t port, uint64_t key, uint32_t stop, uint32_t session, ITR_TEXT(name)) {
  if (service.begun != NULL || text_of(name, name_units) == NULL || name_units > sizeof service.name / sizeof *service.name)
    return ERROR_INVALID_PARAMETER;
  wcscpy_s(service.name, sizeof service.name / sizeof *service.name, text_of(name, name_units));
  service.port = handle_of(port);
  service.key = key;
  service.stop = stop;
  service.session = session;
  service.begun = CreateEventW(NULL, TRUE, FALSE, NULL);
  service.over = CreateEventW(NULL, TRUE, FALSE, NULL);
  if (service.begun == NULL || service.over == NULL) return failure();
  // The dispatcher keeps the thread that calls it, and gives the service one of its own.
  service.dispatcher = CreateThread(NULL, 0, dispatch, NULL, 0, NULL);
  if (service.dispatcher == NULL) return failure();
  WaitForSingleObject(service.begun, INFINITE);
  return service.why;
}

void itr_service_runs(void) { report(SERVICE_RUNNING, 0); }

void itr_service_over(uint32_t exit) {
  service.exit = exit;
  SetEvent(service.over);
  // It returns once the manager has heard that the service stopped.
  WaitForSingleObject(service.dispatcher, 10000);
}
#endif
