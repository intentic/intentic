// A disk that answers every sync late, as one library preloaded into the sandbox (slow-disk.ts): while /faults/slow exists,
// fsync and fdatasync wait SLOW_SYNC_MS before they do their work. Reads and writes stay as fast as the disk is, since the
// kernel's cache takes those and a sync is what a loaded disk holds a program for.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <stdlib.h>
#include <time.h>
#include <unistd.h>

static void wait_as_the_disk_would(void) {
    if (access("/faults/slow", F_OK) != 0) {
        return;
    }
    const char *asked = getenv("SLOW_SYNC_MS");
    long ms = asked == NULL ? 300 : atol(asked);
    struct timespec left = {ms / 1000, (ms % 1000) * 1000000L};
    // Slept to its end: a signal cuts a sleep short, and the daemon's own profiler sends one every 2 ms while it samples a
    // new build's first two minutes, which made every sync look instant.
    while (nanosleep(&left, &left) == -1 && errno == EINTR) {
    }
}

int fsync(int fd) {
    static int (*real)(int);
    if (real == NULL) {
        real = dlsym(RTLD_NEXT, "fsync");
    }
    wait_as_the_disk_would();
    return real(fd);
}

int fdatasync(int fd) {
    static int (*real)(int);
    if (real == NULL) {
        real = dlsym(RTLD_NEXT, "fdatasync");
    }
    wait_as_the_disk_would();
    return real(fd);
}
