#include "route.h"

#include <string.h>

#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
typedef SOCKET socket_t;
#define IS_SOCKET(s) ((s) != INVALID_SOCKET)
#define close_socket closesocket
#else
#include <arpa/inet.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <unistd.h>
typedef int socket_t;
#define IS_SOCKET(s) ((s) >= 0)
#define close_socket close
#endif

int32_t cast_rtc_route(const uint8_t *address, size_t address_len, uint32_t port, uint8_t *out, size_t out_len) {
    if ((address_len != 4 && address_len != 16) || out_len != address_len || port > 65535) return 0;
    struct sockaddr_storage to;
    memset(&to, 0, sizeof to);
    socklen_t len;
    if (address_len == 4) {
        struct sockaddr_in *v4 = (struct sockaddr_in *)&to;
        v4->sin_family = AF_INET;
        v4->sin_port = htons((uint16_t)port);
        memcpy(&v4->sin_addr, address, 4);
        len = sizeof *v4;
    } else {
        struct sockaddr_in6 *v6 = (struct sockaddr_in6 *)&to;
        v6->sin6_family = AF_INET6;
        v6->sin6_port = htons((uint16_t)port);
        memcpy(&v6->sin6_addr, address, 16);
        len = sizeof *v6;
    }
#ifdef _WIN32
    WSADATA started;
    if (WSAStartup(MAKEWORD(2, 2), &started) != 0) return 0;
#endif
    int32_t found = 0;
    /* A connected UDP socket sends nothing; it only picks the route. */
    socket_t probe = socket(to.ss_family, SOCK_DGRAM, 0);
    if (IS_SOCKET(probe)) {
        struct sockaddr_storage from;
        socklen_t from_len = sizeof from;
        memset(&from, 0, sizeof from);
        if (connect(probe, (struct sockaddr *)&to, len) == 0 && getsockname(probe, (struct sockaddr *)&from, &from_len) == 0 &&
            from.ss_family == to.ss_family) {
            if (address_len == 4) memcpy(out, &((struct sockaddr_in *)&from)->sin_addr, 4);
            else memcpy(out, &((struct sockaddr_in6 *)&from)->sin6_addr, 16);
            found = 1;
        }
        close_socket(probe);
    }
#ifdef _WIN32
    WSACleanup();
#endif
    return found;
}
