#define _GNU_SOURCE
#include "shim.h"

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <linux/fs.h>
#include <malloc.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/resource.h>
#include <sys/sendfile.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/un.h>
#include <unistd.h>

// A name as the kernel takes it, or why it cannot be one.
static int as_path(char *out, size_t room, const uint8_t *name, size_t len) {
    if (len >= room) return -ENAMETOOLONG;
    if (len > 0 && memchr(name, 0, len) != NULL) return -EINVAL;
    memcpy(out, name, len);
    out[len] = 0;
    return 0;
}

// One entry of a folder: no path, so that nothing is ever resolved that was not looked at.
static int as_name(char *out, size_t room, const uint8_t *name, size_t len) {
    if (len == 0 || memchr(name, '/', len) != NULL) return -EINVAL;
    return as_path(out, room, name, len);
}

int32_t itf_look_up(int32_t dir, const uint8_t *name, size_t name_len) {
    char path[PATH_MAX];
    int bad = dir < 0 ? as_path(path, sizeof path, name, name_len) : as_name(path, sizeof path, name, name_len);
    if (bad < 0) return bad;
    if (dir < 0 && path[0] != '/') return -EINVAL;
    int fd = openat(dir < 0 ? AT_FDCWD : dir, path, O_PATH | O_NOFOLLOW | O_CLOEXEC);
    return fd < 0 ? -errno : fd;
}

static int32_t reopen(int32_t fd, int flags) {
    char path[64];
    snprintf(path, sizeof path, "/proc/self/fd/%d", fd);
    int opened = open(path, flags | O_CLOEXEC);
    return opened < 0 ? -errno : opened;
}

int32_t itf_reopen(int32_t fd, int32_t write) {
    // A named pipe or a device has been refused by its kind; should one take its place it is still not waited on.
    return reopen(fd, (write ? O_RDWR : O_RDONLY) | O_NONBLOCK | O_NOCTTY);
}

int32_t itf_reopen_folder(int32_t fd) { return reopen(fd, O_RDONLY | O_DIRECTORY | O_NONBLOCK); }

int32_t itf_create(int32_t dir, const uint8_t *name, size_t name_len, uint32_t mode) {
    char path[NAME_MAX + 1];
    int bad = as_name(path, sizeof path, name, name_len);
    if (bad < 0) return bad;
    int fd = openat(dir, path, O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, (mode_t)mode);
    return fd < 0 ? -errno : fd;
}

int32_t itf_create_unnamed(int32_t dir, uint32_t mode) {
    int fd = openat(dir, ".", O_RDWR | O_TMPFILE | O_CLOEXEC, (mode_t)mode);
    return fd < 0 ? -errno : fd;
}

int32_t itf_close(int32_t fd) { return close(fd) < 0 ? -errno : 0; }

int32_t itf_stat(int32_t fd, const uint8_t *name, size_t name_len, int32_t follow, int64_t *out, size_t out_len) {
    if (out_len < 7) return -EINVAL;
    char path[NAME_MAX + 1];
    path[0] = 0;
    if (name_len > 0) {
        int bad = as_name(path, sizeof path, name, name_len);
        if (bad < 0) return bad;
    }
    struct stat st;
    int flags = name_len == 0 ? AT_EMPTY_PATH : follow ? 0 : AT_SYMLINK_NOFOLLOW;
    if (fstatat(fd, path, &st, flags) < 0) return -errno;
    out[0] = S_ISREG(st.st_mode) ? ITF_FILE : S_ISDIR(st.st_mode) ? ITF_FOLDER : S_ISLNK(st.st_mode) ? ITF_LINK : ITF_OTHER;
    out[1] = st.st_mode & 07777;
    out[2] = (int64_t)st.st_ino;
    out[3] = st.st_size;
    out[4] = st.st_mtim.tv_sec;
    out[5] = st.st_mtim.tv_nsec;
    out[6] = (int64_t)st.st_nlink;
    return 0;
}

int64_t itf_link(int32_t fd, const uint8_t *name, size_t name_len, uint8_t *out, size_t out_len) {
    char path[NAME_MAX + 1];
    path[0] = 0;
    if (name_len > 0) {
        int bad = as_name(path, sizeof path, name, name_len);
        if (bad < 0) return bad;
    }
    ssize_t len = readlinkat(fd, path, (char *)out, out_len);
    if (len < 0) return -errno;
    return (size_t)len >= out_len ? -ENAMETOOLONG : len;
}

struct entry {
    uint64_t ino;
    int64_t off;
    uint16_t len;
    uint8_t type;
    char name[];
};

int64_t itf_entries(int32_t fd, uint8_t *out, size_t out_len) {
    _Alignas(8) char room[16384];
    // Every entry the kernel gives takes more room there than here, so what fits in `room` fits in `out`.
    if (out_len < sizeof room) return -EINVAL;
    for (;;) {
        long got = syscall(SYS_getdents64, fd, room, sizeof room);
        if (got < 0) return -errno;
        if (got == 0) return 0;
        size_t used = 0;
        for (long at = 0; at < got;) {
            struct entry *e = (struct entry *)(room + at);
            at += e->len;
            if (strcmp(e->name, ".") == 0 || strcmp(e->name, "..") == 0) continue;
            uint8_t type = e->type;
            // A file system that does not say is asked.
            if (type == DT_UNKNOWN) {
                struct stat st;
                if (fstatat(fd, e->name, &st, AT_SYMLINK_NOFOLLOW) == 0) type = (uint8_t)IFTODT(st.st_mode);
            }
            size_t len = strlen(e->name);
            out[used++] = type == DT_REG ? 'f' : type == DT_DIR ? 'd' : type == DT_LNK ? 'l' : 'o';
            memcpy(out + used, e->name, len + 1);
            used += len + 1;
        }
        // A read that held nothing but `.` and `..` is not the end.
        if (used > 0) return (int64_t)used;
    }
}

int64_t itf_read(int32_t fd, uint8_t *out, size_t out_len, int64_t offset) {
    ssize_t got;
    do got = pread(fd, out, out_len, offset);
    while (got < 0 && errno == EINTR);
    return got < 0 ? -errno : got;
}

int32_t itf_write(int32_t fd, const uint8_t *bytes, size_t len, int64_t offset) {
    while (len > 0) {
        ssize_t put = pwrite(fd, bytes, len, offset);
        if (put < 0) {
            if (errno == EINTR) continue;
            return -errno;
        }
        bytes += put;
        len -= (size_t)put;
        offset += put;
    }
    return 0;
}

int32_t itf_copy(int32_t from, int32_t to, int64_t len) {
    // Emptied first: a clone of something shorter would leave the end of what was there.
    if (ftruncate(to, 0) < 0) return -errno;
    if (ioctl(to, FICLONE, from) == 0) return 0;
    loff_t in = 0, there = 0;
    while (in < len) {
        ssize_t moved = copy_file_range(from, &in, to, &there, (size_t)(len - in), 0);
        if (moved > 0) continue;
        if (moved < 0 && errno == EINTR) continue;
        // Between two file systems of different kinds, or one that has no such call: by hand.
        static _Thread_local uint8_t room[65536];
        while (in < len) {
            int64_t got = itf_read(from, room, sizeof room, in);
            if (got < 0) return (int32_t)got;
            if (got == 0) return -EIO;
            int32_t put = itf_write(to, room, (size_t)got, in);
            if (put < 0) return put;
            in += got;
        }
    }
    return 0;
}

int32_t itf_make_folder(int32_t dir, const uint8_t *name, size_t name_len) {
    char path[NAME_MAX + 1];
    int bad = as_name(path, sizeof path, name, name_len);
    if (bad < 0) return bad;
    return mkdirat(dir, path, 0777) < 0 ? -errno : 0;
}

int32_t itf_remove(int32_t dir, const uint8_t *name, size_t name_len) {
    char path[NAME_MAX + 1];
    int bad = as_name(path, sizeof path, name, name_len);
    if (bad < 0) return bad;
    return unlinkat(dir, path, 0) < 0 ? -errno : 0;
}

int32_t itf_put_in_place(int32_t fd, int32_t dir, const uint8_t *from, size_t from_len, const uint8_t *to, size_t to_len) {
    char here[NAME_MAX + 1], there[NAME_MAX + 1];
    int bad = as_name(there, sizeof there, to, to_len);
    if (bad < 0) return bad;
    if (from_len == 0) {
        char path[64];
        snprintf(path, sizeof path, "/proc/self/fd/%d", fd);
        return linkat(AT_FDCWD, path, dir, there, AT_SYMLINK_FOLLOW) < 0 ? -errno : 0;
    }
    bad = as_name(here, sizeof here, from, from_len);
    if (bad < 0) return bad;
    return syscall(SYS_renameat2, dir, here, dir, there, RENAME_NOREPLACE) < 0 ? -errno : 0;
}

int32_t itf_cut(int32_t fd, int64_t len) { return ftruncate(fd, len) < 0 ? -errno : 0; }
int32_t itf_set_changed(int32_t fd, int64_t ms) {
    // The disk itself holds a time it cannot keep to one it can.
    int64_t s = ms / 1000, rest = ms % 1000;
    if (rest < 0) {
        rest += 1000;
        s -= 1;
    }
    struct timespec at = {.tv_sec = s, .tv_nsec = rest * 1000000};
    struct timespec both[2] = {at, at};
    return futimens(fd, both) < 0 ? -errno : 0;
}

int32_t itf_mounts_changed(int32_t fd) {
    struct pollfd p = {.fd = fd, .events = POLLPRI};
    if (poll(&p, 1, 0) < 0) return -errno;
    return (p.revents & (POLLPRI | POLLERR)) != 0;
}

int32_t itf_listen(const uint8_t *path, size_t path_len) {
    struct sockaddr_un at = {.sun_family = AF_UNIX};
    int bad = as_path(at.sun_path, sizeof at.sun_path, path, path_len);
    if (bad < 0) return bad;
    int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (fd < 0) return -errno;
    if (bind(fd, (struct sockaddr *)&at, sizeof at) < 0 || chmod(at.sun_path, 0600) < 0 || listen(fd, 512) < 0) {
        int why = errno;
        close(fd);
        return -why;
    }
    return fd;
}

int32_t itf_accept(int32_t listener) {
    // Held back for when there is no other: who then comes is let in and sent away, and netd turns to Node. Left waiting he would wait for
    // as long as the others hold on to what they have.
    static int spare = -1;
    for (;;) {
        if (spare < 0) spare = open("/dev/null", O_RDONLY | O_CLOEXEC);
        int fd = accept4(listener, NULL, NULL, SOCK_CLOEXEC | SOCK_NONBLOCK);
        if (fd < 0) {
            if (errno == EINTR || errno == ECONNABORTED) continue;
            if ((errno != EMFILE && errno != ENFILE) || spare < 0) return -errno;
            close(spare);
            spare = -1;
            fd = accept4(listener, NULL, NULL, SOCK_CLOEXEC | SOCK_NONBLOCK);
            if (fd < 0) return -errno;
            close(fd);
            continue;
        }
        struct ucred peer;
        socklen_t len = sizeof peer;
        // Whoever dials this carries what somebody else may do, so only who could read the files anyway may.
        if (getsockopt(fd, SOL_SOCKET, SO_PEERCRED, &peer, &len) == 0 && (peer.uid == geteuid() || peer.uid == 0)) return fd;
        close(fd);
    }
}

int32_t itf_wait(int32_t fd, int32_t write, int32_t holder, int32_t patience_ms) {
    // Nothing is asked of the holder but whether it is there: a hang-up is always reported.
    struct pollfd both[2] = {{.fd = fd, .events = write ? POLLOUT : POLLIN}, {.fd = holder, .events = POLLRDHUP}};
    int got;
    do got = poll(both, 2, patience_ms);
    while (got < 0 && errno == EINTR);
    if (got < 0) return -errno;
    if (both[1].revents != 0) return -ECANCELED;
    return both[0].revents != 0;
}

int64_t itf_receive(int32_t socket, uint8_t *out, size_t out_len) {
    ssize_t got;
    do got = recv(socket, out, out_len, MSG_DONTWAIT);
    while (got < 0 && errno == EINTR);
    return got < 0 ? -errno : got;
}

int64_t itf_send(int32_t socket, const uint8_t *bytes, size_t len, int32_t more) {
    ssize_t put;
    do put = send(socket, bytes, len, MSG_DONTWAIT | MSG_NOSIGNAL | (more ? MSG_MORE : 0));
    while (put < 0 && errno == EINTR);
    return put < 0 ? -errno : put;
}

int64_t itf_send_file(int32_t socket, int32_t file, int64_t offset, size_t len) {
    ssize_t put;
    do put = sendfile(socket, file, &offset, len);
    while (put < 0 && errno == EINTR);
    return put < 0 ? -errno : put;
}

int64_t itf_take(int32_t socket, uint8_t *out, size_t out_len, int32_t *passed) {
    *passed = -1;
    union {
        char room[CMSG_SPACE(sizeof(int))];
        struct cmsghdr align;
    } control;
    struct iovec into = {.iov_base = out, .iov_len = out_len};
    struct msghdr message = {.msg_iov = &into, .msg_iovlen = 1, .msg_control = control.room, .msg_controllen = sizeof control.room};
    ssize_t got;
    do got = recvmsg(socket, &message, MSG_DONTWAIT | MSG_CMSG_CLOEXEC);
    while (got < 0 && errno == EINTR);
    if (got < 0) return -errno;
    for (struct cmsghdr *c = CMSG_FIRSTHDR(&message); c != NULL; c = CMSG_NXTHDR(&message, c)) {
        if (c->cmsg_level == SOL_SOCKET && c->cmsg_type == SCM_RIGHTS && c->cmsg_len == CMSG_LEN(sizeof(int))) memcpy(passed, CMSG_DATA(c), sizeof(int));
    }
    return got;
}

int32_t itf_done(int32_t socket) { return shutdown(socket, SHUT_WR) < 0 ? -errno : 0; }

void itf_settle(void) {
    // `sendfile` has no flag of its own against it: a client who leaves in the middle would end the process, and everybody's files.
    signal(SIGPIPE, SIG_IGN);
    struct rlimit files;
    if (getrlimit(RLIMIT_NOFILE, &files) == 0 && files.rlim_cur < files.rlim_max) {
        files.rlim_cur = files.rlim_max;
        setrlimit(RLIMIT_NOFILE, &files);
    }
#ifdef M_ARENA_MAX
    // glibc gives each thread an arena of its own, up to eight for every processor, and what is freed in one stays there.
    mallopt(M_ARENA_MAX, 2);
    mallopt(M_TRIM_THRESHOLD, 256 * 1024);
    mallopt(M_MMAP_THRESHOLD, 128 * 1024);
#endif
}
