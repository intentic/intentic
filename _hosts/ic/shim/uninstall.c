/* What `ic uninstall` asks of the system itself: its log, and which process started this one. */
#include <stddef.h>
#include <stdint.h>

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <tlhelp32.h>

/* Adds an entry to the Application event log under `source`, which nobody has to have registered. 1 when it is in. */
int32_t ic_log_event(const uint16_t *source, const uint16_t *text, int32_t warning, uint32_t id) {
    HANDLE log = RegisterEventSourceW(NULL, (const WCHAR *)source);
    if (!log) return 0;
    LPCWSTR strings[] = {(const WCHAR *)text};
    BOOL told = ReportEventW(log, warning ? EVENTLOG_WARNING_TYPE : EVENTLOG_INFORMATION_TYPE, 0, id, NULL, 1, 0, strings, NULL);
    DeregisterEventSource(log);
    return told ? 1 : 0;
}

/* The process that started `pid`, and the name of `pid` itself in `name`, `units` long, with a zero at its end. 0 when
   there is no such process. */
int32_t ic_process_named(uint32_t pid, uint32_t *parent, uint16_t *name, uint32_t units) {
    HANDLE all = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (all == INVALID_HANDLE_VALUE) return 0;
    PROCESSENTRY32W one = {.dwSize = sizeof one};
    int32_t found = 0;
    for (BOOL more = Process32FirstW(all, &one); more && !found; more = Process32NextW(all, &one)) {
        if (one.th32ProcessID != pid) continue;
        *parent = one.th32ParentProcessID;
        uint32_t at = 0;
        for (; at + 1 < units && one.szExeFile[at]; at++) name[at] = one.szExeFile[at];
        if (units) name[at] = 0;
        found = 1;
    }
    CloseHandle(all);
    return found;
}
#else
#include <string.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <sys/un.h>
#include <unistd.h>

#ifndef MSG_NOSIGNAL
#define MSG_NOSIGNAL 0
#endif

/* A socket that gives up on a log that takes nothing. */
static int log_socket(int kind) {
    int fd = socket(AF_UNIX, kind, 0);
    if (fd < 0) return -1;
    struct timeval most = {.tv_sec = 5};
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &most, sizeof most);
#ifdef SO_NOSIGPIPE
    setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &(int){1}, sizeof(int));
#endif
    return fd;
}

/* Sends `text`, which has a zero after its `len` bytes, to the socket at `path` that a syslog listens on: as one
   message, or into a stream, where the zero ends it. 1 when it was taken. */
int32_t ic_log_send(const uint8_t *path, size_t path_len, const uint8_t *text, size_t len) {
    struct sockaddr_un at = {.sun_family = AF_UNIX};
    if (path_len >= sizeof at.sun_path) return 0;
    memcpy(at.sun_path, path, path_len);
    int fd = log_socket(SOCK_DGRAM);
    if (fd >= 0) {
        ssize_t sent = sendto(fd, text, len, MSG_NOSIGNAL, (const struct sockaddr *)&at, sizeof at);
        close(fd);
        if (sent == (ssize_t)len) return 1;
    }
    fd = log_socket(SOCK_STREAM);
    if (fd < 0) return 0;
    int32_t taken = 0;
    if (!connect(fd, (const struct sockaddr *)&at, sizeof at)) {
        size_t done = 0;
        while (done <= len) {
            ssize_t sent = send(fd, text + done, len + 1 - done, MSG_NOSIGNAL);
            if (sent <= 0) break;
            done += (size_t)sent;
        }
        taken = done > len;
    }
    close(fd);
    return taken;
}
#endif
