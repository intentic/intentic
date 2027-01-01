#ifdef __linux__
#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif
#include "linux.h"

#include <errno.h>
#include <fcntl.h>
#include <linux/bpf.h>
#include <linux/i2c-dev.h>
#include <linux/i2c.h>
#include <linux/netlink.h>
#include <linux/videodev2.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/inotify.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/sysmacros.h>
#include <sys/types.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

extern char **environ;

// The same on every machine ic runs on. A libc older than the kernel does not name them.
#ifndef SYS_pidfd_send_signal
#define SYS_pidfd_send_signal 424
#endif
#ifndef SYS_pidfd_open
#define SYS_pidfd_open 434
#endif
#ifndef SYS_pidfd_getfd
#define SYS_pidfd_getfd 438
#endif

#define INPUT_MAJOR 13
#define MISC_MAJOR 10
#define UINPUT_MINOR 223
#define UHID_MINOR 239
// _IOW('E', 0x91, int)
#define REVOKE_INPUT 0x40044591
#define VIDEO_MAJOR 81
#define SOUND_MAJOR 116
// What is plugged in, past the driver that has it: a webcam's pictures can be asked of the webcam itself.
#define USB_MAJOR 189

// A name of the caller's as C wants one. What holds a NUL names something else to the kernel than to the caller.
struct name {
  char text[4096];
};

static int named(struct name *into, const uint8_t *text, size_t len) {
  if (len == 0 || len >= sizeof into->text || memchr(text, 0, len) != NULL) {
    errno = len >= sizeof into->text ? ENAMETOOLONG : ENOENT;
    return -1;
  }
  memcpy(into->text, text, len);
  into->text[len] = 0;
  return 0;
}

static int closed(int fd) {
  int why = errno;
  close(fd);
  errno = why;
  return -1;
}

int32_t ico_folder(const uint8_t *path, size_t path_len) {
  struct name known;
  if (named(&known, path, path_len) < 0) return -1;
  return open(known.text, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
}

int32_t ico_make_folder(int32_t at, const uint8_t *name, size_t name_len, uint32_t mode) {
  struct name known;
  if (named(&known, name, name_len) < 0) return -1;
  return mkdirat(at, known.text, mode) < 0 && errno != EEXIST ? -1 : 0;
}

int32_t ico_enter(int32_t at, const uint8_t *name, size_t name_len) {
  struct name known;
  if (named(&known, name, name_len) < 0) return -1;
  return openat(at, known.text, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
}

int64_t ico_owner(int32_t fd) {
  struct stat now;
  return fstat(fd, &now) < 0 ? -1 : (int64_t)now.st_uid;
}

int32_t ico_give(int32_t fd, uint32_t owner) { return fchown(fd, owner, owner); }

int32_t ico_mode(int32_t fd, uint32_t mode) { return fchmod(fd, mode); }

static int write_whole(int fd, const uint8_t *bytes, size_t len) {
  while (len > 0) {
    ssize_t put = write(fd, bytes, len);
    if (put < 0 && errno == EINTR) continue;
    if (put < 0) return -1;
    bytes += put;
    len -= (size_t)put;
  }
  return 0;
}

int32_t ico_put_private(int32_t at, const uint8_t *name, size_t name_len, const uint8_t *bytes, size_t len, int64_t owner) {
  struct name known;
  if (named(&known, name, name_len) < 0) return -1;
  char staged[300];
  int fd = -1;
  for (int turn = 0; turn < 64 && fd < 0; turn++) {
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    int took = snprintf(staged, sizeof staged, ".%s.%ld-%lx%x.tmp", known.text, (long)getpid(), (unsigned long)now.tv_nsec, turn);
    if (took < 0 || (size_t)took >= sizeof staged) {
      errno = ENAMETOOLONG;
      return -1;
    }
    fd = openat(at, staged, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
    if (fd < 0 && errno != EEXIST) return -1;
  }
  if (fd < 0) return -1;
  int done = write_whole(fd, bytes, len);
  if (done == 0) done = fchmod(fd, 0600);
  if (done == 0 && owner >= 0) done = fchown(fd, (uid_t)owner, (gid_t)owner);
  if (done == 0) done = fsync(fd);
  if (done == 0) done = renameat(at, staged, at, known.text);
  if (done < 0) {
    int why = errno;
    unlinkat(at, staged, 0);
    errno = why;
    return closed(fd);
  }
  close(fd);
  // The name itself is on the disk after this. A file system that cannot say so has still taken it.
  (void)fsync(at);
  return 0;
}

int64_t ico_device_group(const uint8_t *path, size_t path_len) {
  struct name known;
  if (named(&known, path, path_len) < 0) return -1;
  struct stat now;
  if (stat(known.text, &now) < 0) return -1;
  if (!S_ISCHR(now.st_mode)) {
    errno = ENODEV;
    return -1;
  }
  return (int64_t)now.st_gid;
}

int32_t ico_write_now(const uint8_t *path, size_t path_len, const uint8_t *bytes, size_t len) {
  struct name known;
  if (named(&known, path, path_len) < 0) return -1;
  int fd = open(known.text, O_WRONLY | O_NONBLOCK | O_CLOEXEC);
  if (fd < 0) return -1;
  if (write_whole(fd, bytes, len) < 0) return closed(fd);
  close(fd);
  return 0;
}

int32_t ico_make_fifo(int32_t at, const uint8_t *name, size_t name_len) {
  struct name known;
  if (named(&known, name, name_len) < 0) return -1;
  return mkfifoat(at, known.text, 0600);
}

int32_t ico_open_fifo(int32_t at, const uint8_t *name, size_t name_len, int32_t capacity) {
  struct name known;
  if (named(&known, name, name_len) < 0) return -1;
  int fd = openat(at, known.text, O_RDWR | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC);
  if (fd < 0) return -1;
  struct stat now;
  if (fstat(fd, &now) < 0) return closed(fd);
  if (!S_ISFIFO(now.st_mode)) {
    errno = ENXIO;
    return closed(fd);
  }
  (void)fcntl(fd, F_SETPIPE_SZ, capacity);
  return fd;
}

int32_t ico_remove(int32_t at, const uint8_t *name, size_t name_len) {
  struct name known;
  if (named(&known, name, name_len) < 0) return -1;
  return unlinkat(at, known.text, 0);
}

int32_t ico_feed(int32_t fd, const uint8_t *bytes, size_t len, int32_t held) {
  int count = 0;
  if (ioctl(fd, FIONREAD, &count) < 0) return -1;
  if (len > (size_t)held || (size_t)count > (size_t)held - len) return 0;
  ssize_t put = write(fd, bytes, len);
  if (put == (ssize_t)len) return 1;
  if (put < 0 && (errno == EAGAIN || errno == EINTR)) return 0;
  // So few bytes go in whole or not at all. Anything else would tear what comes after them.
  if (put >= 0) errno = EIO;
  return -1;
}

// Sets the mode of `name` in the folder `at` through the file itself: whoever can write in the folder can have put a
// link in its place by now. Fails when it is not of the type `type`, or, of a device file, not the device `device`.
static int set_mode(int at, const char *name, mode_t type, dev_t device, mode_t mode) {
  int file = openat(at, name, O_PATH | O_NOFOLLOW | O_CLOEXEC);
  if (file < 0) return -1;
  struct statx now;
  char itself[64];
  int done = statx(file, "", AT_EMPTY_PATH | AT_SYMLINK_NOFOLLOW, STATX_TYPE, &now);
  if (done == 0 && ((now.stx_mode & S_IFMT) != type || makedev(now.stx_rdev_major, now.stx_rdev_minor) != device)) {
    errno = EEXIST;
    done = -1;
  }
  snprintf(itself, sizeof itself, "/proc/self/fd/%d", file);
  if (done == 0) done = chmod(itself, mode);
  if (done < 0) return closed(file);
  close(file);
  return 0;
}

static int make_device(int at, const uint8_t *name, size_t name_len, dev_t device) {
  struct name known;
  if (named(&known, name, name_len) < 0) return -1;
  if (mknodat(at, known.text, S_IFCHR | 0600, device) < 0) return -1;
  // Its mode is set after, since the umask trims what mknod is given.
  return set_mode(at, known.text, S_IFCHR, device, 0666);
}

int32_t ico_make_input(int32_t at, const uint8_t *name, size_t name_len, uint32_t minor_number) {
  return make_device(at, name, name_len, makedev(INPUT_MAJOR, minor_number));
}

int32_t ico_make_camera_file(int32_t at, const uint8_t *name, size_t name_len, uint32_t minor_number) {
  return make_device(at, name, name_len, makedev(VIDEO_MAJOR, minor_number));
}

static int64_t minor_of(int64_t got, const struct statx *now, uint32_t major_number) {
  if (got < 0) return -1;
  if (S_ISCHR(now->stx_mode) && now->stx_rdev_major == major_number) return (int64_t)now->stx_rdev_minor;
  errno = 0;
  return -1;
}

static int64_t file_minor(int at, const uint8_t *name, size_t name_len, uint32_t major_number) {
  struct name known;
  if (named(&known, name, name_len) < 0) return -1;
  struct statx now;
  return minor_of(statx(at, known.text, AT_SYMLINK_NOFOLLOW, STATX_TYPE, &now), &now, major_number);
}

int64_t ico_input_minor(int32_t at, const uint8_t *name, size_t name_len) { return file_minor(at, name, name_len, INPUT_MAJOR); }

int64_t ico_camera_minor(int32_t at, const uint8_t *name, size_t name_len) { return file_minor(at, name, name_len, VIDEO_MAJOR); }

int64_t ico_held_input(int32_t pid, int32_t fd) {
  char path[64];
  struct statx now;
  snprintf(path, sizeof path, "/proc/%d/fd/%d", pid, fd);
  return minor_of(statx(AT_FDCWD, path, AT_STATX_DONT_SYNC, STATX_TYPE, &now), &now, INPUT_MAJOR);
}

static void *let_go(void *fd) {
  close((int)(intptr_t)fd);
  return NULL;
}

// Closes a descriptor of somebody else's choosing. The file system behind it can hold a close up for as long as it
// likes, so that happens apart.
static void close_apart(int fd) {
  pthread_attr_t apart;
  pthread_t thread;
  pthread_attr_init(&apart);
  pthread_attr_setdetachstate(&apart, PTHREAD_CREATE_DETACHED);
  // With no thread to be had it stays open: one descriptor, against a service that never comes back.
  (void)pthread_create(&thread, &apart, let_go, (void *)(intptr_t)fd);
  pthread_attr_destroy(&apart);
}

int32_t ico_revoke_input(int32_t pin, int32_t fd, uint32_t minor_number) {
  int ours = (int)syscall(SYS_pidfd_getfd, pin, fd, 0);
  if (ours < 0) return -1;
  struct statx now;
  if (statx(ours, "", AT_EMPTY_PATH | AT_STATX_DONT_SYNC, STATX_TYPE, &now) < 0 || !S_ISCHR(now.stx_mode) || now.stx_rdev_major != INPUT_MAJOR ||
      now.stx_rdev_minor != minor_number) {
    close_apart(ours);
    return 2;
  }
  int done = ioctl(ours, REVOKE_INPUT, 0);
  if (done < 0 && errno == ENODEV) {
    close(ours);
    return 0;
  }
  if (done < 0) return closed(ours);
  close(ours);
  return 1;
}

// The guard above every sandbox: a program the kernel asks about each device a process of a cgroup opens or makes a file
// for. All of those on the way from the root are asked, and one refusal is enough, so what Docker puts on a container
// below cannot allow more than this does.
//
// The minors are written into the program, and a change is another program in its place. A map of them could be opened by
// its number and changed by any sandbox with CAP_SYS_ADMIN, and a link could be let go the same way. Taking this away
// needs the cgroup's own folder, which is outside what a sandbox's cgroup namespace shows.

// The base puts one of each name there before the first container starts, which refuses every input device, and every camera
// and sound card (../../os/base/kernel/guard.blood). Each is found by its name and replaced.
#define INPUT_GUARD "intentic_input"
#define RECORDING_GUARD "intentic_record"
// More controllers than have ever been plugged into one machine.
#define GUARD_MOST 256
// More sandboxes with a camera than the kernel has numbers for.
#define CAMERAS_MOST 64

static int bpf(int command, union bpf_attr *how) { return (int)syscall(SYS_bpf, command, how, sizeof *how); }

struct code {
  struct bpf_insn all[14 + GUARD_MOST];
  size_t len;
};

static void add(struct code *c, uint8_t what, uint8_t reg, uint8_t from, int32_t value) {
  c->all[c->len++] = (struct bpf_insn){.code = what, .dst_reg = reg, .src_reg = from, .imm = value};
}

// Goes on at `place` when `reg` compares to `value` as `what` says.
static void go(struct code *c, uint8_t what, uint8_t reg, int32_t value, size_t place) {
  add(c, BPF_JMP | what | BPF_K, reg, 0, value);
  c->all[c->len - 1].off = (int16_t)(place - c->len);
}

static void field(struct code *c, uint8_t reg, size_t at) {
  add(c, BPF_LDX | BPF_MEM | BPF_W, reg, BPF_REG_1, 0);
  c->all[c->len - 1].off = (int16_t)at;
}

static void answers(struct code *c) {
  add(c, BPF_ALU64 | BPF_MOV | BPF_K, BPF_REG_0, 0, 0);
  add(c, BPF_JMP | BPF_EXIT, 0, 0, 0);
  add(c, BPF_ALU64 | BPF_MOV | BPF_K, BPF_REG_0, 0, 1);
  add(c, BPF_JMP | BPF_EXIT, 0, 0, 0);
}

static int load_guard(const struct code *c, const char *name) {
  union bpf_attr how;
  memset(&how, 0, sizeof how);
  how.prog_type = BPF_PROG_TYPE_CGROUP_DEVICE;
  how.expected_attach_type = BPF_CGROUP_DEVICE;
  how.insns = (uintptr_t)c->all;
  how.insn_cnt = (uint32_t)c->len;
  how.license = (uintptr_t)"";
  memcpy(how.prog_name, name, strlen(name));
  return bpf(BPF_PROG_LOAD, &how);
}

static int input_program(const uint32_t *minors, size_t count) {
  struct code c = {.len = 0};
  if (count > GUARD_MOST) {
    errno = E2BIG;
    return -1;
  }
  // The first ten say what kind of device it is; the minors follow, then the two answers.
  const size_t input = 10, refuse = input + count, allow = refuse + 2;
  field(&c, BPF_REG_2, offsetof(struct bpf_cgroup_dev_ctx, access_type));
  add(&c, BPF_ALU64 | BPF_AND | BPF_K, BPF_REG_2, 0, 0xffff);
  go(&c, BPF_JNE, BPF_REG_2, BPF_DEVCG_DEV_CHAR, allow);
  field(&c, BPF_REG_3, offsetof(struct bpf_cgroup_dev_ctx, major));
  field(&c, BPF_REG_4, offsetof(struct bpf_cgroup_dev_ctx, minor));
  go(&c, BPF_JEQ, BPF_REG_3, INPUT_MAJOR, input);
  go(&c, BPF_JNE, BPF_REG_3, MISC_MAJOR, allow);
  go(&c, BPF_JEQ, BPF_REG_4, UINPUT_MINOR, refuse);
  go(&c, BPF_JEQ, BPF_REG_4, UHID_MINOR, refuse);
  go(&c, BPF_JA, 0, 0, allow);
  for (size_t i = 0; i < count; i++) go(&c, BPF_JEQ, BPF_REG_4, (int32_t)minors[i], allow);
  answers(&c);
  return load_guard(&c, INPUT_GUARD);
}

static int recording_program(const uint32_t *minors, const uint64_t *groups, size_t count) {
  struct code c = {.len = 0};
  if (count > CAMERAS_MOST) {
    errno = E2BIG;
    return -1;
  }
  // Ten say what kind of device it is and whose the process is, four follow for each camera, then the two answers.
  const size_t refuse = 10 + 4 * count, allow = refuse + 2;
  field(&c, BPF_REG_2, offsetof(struct bpf_cgroup_dev_ctx, access_type));
  add(&c, BPF_ALU64 | BPF_AND | BPF_K, BPF_REG_2, 0, 0xffff);
  go(&c, BPF_JNE, BPF_REG_2, BPF_DEVCG_DEV_CHAR, allow);
  field(&c, BPF_REG_3, offsetof(struct bpf_cgroup_dev_ctx, major));
  field(&c, BPF_REG_7, offsetof(struct bpf_cgroup_dev_ctx, minor));
  go(&c, BPF_JEQ, BPF_REG_3, SOUND_MAJOR, refuse);
  go(&c, BPF_JEQ, BPF_REG_3, USB_MAJOR, refuse);
  go(&c, BPF_JNE, BPF_REG_3, VIDEO_MAJOR, allow);
  // The container a process is in, however deep below its group: the root is 0, the group of all of them 1.
  add(&c, BPF_ALU64 | BPF_MOV | BPF_K, BPF_REG_1, 0, 2);
  add(&c, BPF_JMP | BPF_CALL, 0, 0, BPF_FUNC_get_current_ancestor_cgroup_id);
  for (size_t i = 0; i < count; i++) {
    go(&c, BPF_JNE, BPF_REG_7, (int32_t)minors[i], c.len + 4);
    add(&c, BPF_LD | BPF_DW | BPF_IMM, BPF_REG_1, 0, (int32_t)(uint32_t)groups[i]);
    add(&c, 0, 0, 0, (int32_t)(uint32_t)(groups[i] >> 32));
    add(&c, BPF_JMP | BPF_JEQ | BPF_X, BPF_REG_0, BPF_REG_1, 0);
    c.all[c.len - 1].off = (int16_t)(allow - c.len);
  }
  answers(&c);
  return load_guard(&c, RECORDING_GUARD);
}

// The guard of this name that is on the cgroup now: -1 with errno 0 when there is none.
static int guard_there(int cgroup, const char *name) {
  uint32_t ids[64];
  union bpf_attr how;
  memset(&how, 0, sizeof how);
  how.query.target_fd = (uint32_t)cgroup;
  how.query.attach_type = BPF_CGROUP_DEVICE;
  how.query.prog_ids = (uintptr_t)ids;
  how.query.prog_cnt = sizeof ids / sizeof *ids;
  if (bpf(BPF_PROG_QUERY, &how) < 0) return -1;
  const uint32_t count = how.query.prog_cnt;
  for (uint32_t i = 0; i < count; i++) {
    memset(&how, 0, sizeof how);
    how.prog_id = ids[i];
    const int one = bpf(BPF_PROG_GET_FD_BY_ID, &how);
    if (one < 0) continue;
    struct bpf_prog_info said;
    memset(&said, 0, sizeof said);
    memset(&how, 0, sizeof how);
    how.info.bpf_fd = (uint32_t)one;
    how.info.info_len = sizeof said;
    how.info.info = (uintptr_t)&said;
    if (bpf(BPF_OBJ_GET_INFO_BY_FD, &how) == 0 && strncmp(said.name, name, sizeof said.name) == 0) return one;
    closed(one);
  }
  errno = 0;
  return -1;
}

// Puts `guard` on the cgroup in the place of the one there of its name.
static int32_t put_guard(const uint8_t *cgroup, size_t cgroup_len, int guard, const char *name) {
  if (guard < 0) return -1;
  const int at = ico_folder(cgroup, cgroup_len);
  if (at < 0) return closed(guard);
  const int before = guard_there(at, name);
  int done = -1;
  if (before >= 0 || errno == 0) {
    union bpf_attr how;
    memset(&how, 0, sizeof how);
    how.target_fd = (uint32_t)at;
    how.attach_bpf_fd = (uint32_t)guard;
    how.attach_type = BPF_CGROUP_DEVICE;
    // Without this a container's own filter could not be put below it.
    how.attach_flags = BPF_F_ALLOW_MULTI;
    if (before >= 0) {
      how.attach_flags |= BPF_F_REPLACE;
      how.replace_bpf_fd = (uint32_t)before;
    }
    done = bpf(BPF_PROG_ATTACH, &how);
  }
  // It stays for as long as the cgroup does, whoever let go of it.
  if (before >= 0) closed(before);
  closed(guard);
  closed(at);
  return done < 0 ? -1 : 0;
}

int32_t ico_guard_inputs(const uint8_t *cgroup, size_t cgroup_len, const uint32_t *minors, size_t count) {
  return put_guard(cgroup, cgroup_len, input_program(minors, count), INPUT_GUARD);
}

int32_t ico_guard_recording(const uint8_t *cgroup, size_t cgroup_len, const uint32_t *minors, size_t count, const uint64_t *groups, size_t groups_len) {
  if (count != groups_len) {
    errno = EINVAL;
    return -1;
  }
  return put_guard(cgroup, cgroup_len, recording_program(minors, groups, count), RECORDING_GUARD);
}

int64_t ico_cgroup_number(const uint8_t *path, size_t path_len) {
  const int at = ico_folder(path, path_len);
  if (at < 0) return -1;
  struct stat now;
  // The kernel gives a cgroup's folder the number it has itself (kernfs).
  const int done = fstat(at, &now);
  closed(at);
  return done < 0 ? -1 : (int64_t)now.st_ino;
}

// Of v4l2loopback (../../os/kernel/build-camera.sh), whose own header is not among the kernel's.
struct loopback {
  int32_t number, unused;
  char label[32];
  uint32_t min_width, max_width, min_height, max_height;
  int32_t buffers, openers, debug, announce_all;
};
#define LOOPBACK_ADD _IOW('~', 1, struct loopback)
#define LOOPBACK_REMOVE _IOW('~', 2, uint32_t)

static int32_t ask_loopback(unsigned long what, unsigned long with) {
  const int control = open("/dev/v4l2loopback", O_RDWR | O_CLOEXEC);
  if (control < 0) return -1;
  const int done = ioctl(control, what, with);
  closed(control);
  return done < 0 ? -1 : done;
}

int32_t ico_add_camera(uint32_t number, const uint8_t *label, size_t label_len, uint32_t width, uint32_t height) {
  struct loopback camera = {.number = (int32_t)number, .unused = (int32_t)number, .max_width = width, .max_height = height, .buffers = 4, .openers = 64};
  if (label_len == 0 || label_len >= sizeof camera.label) {
    errno = EINVAL;
    return -1;
  }
  memcpy(camera.label, label, label_len);
  return ask_loopback(LOOPBACK_ADD, (unsigned long)&camera) < 0 ? -1 : 0;
}

int32_t ico_remove_camera(uint32_t number) { return ask_loopback(LOOPBACK_REMOVE, number) < 0 ? -1 : 0; }

int32_t ico_pin(int32_t pid) {
  int fd = (int)syscall(SYS_pidfd_open, pid, 0);
  return fd;
}

int32_t ico_pinned_runs(int32_t pin) {
  struct pollfd ended = {.fd = pin, .events = POLLIN};
  int got;
  do got = poll(&ended, 1, 0);
  while (got < 0 && errno == EINTR);
  return got == 0;
}

struct child {
  char **args;
  char **vars;
  pid_t parent;
  int32_t how;
  int in, out, none, report;
};

// Between fork and exec: only calls that are safe there.
static void become(const struct child *c) {
  if ((c->how & ICO_OWN_GROUP) && setpgid(0, 0) < 0) goto failed;
  if (c->how & ICO_WITH_US) {
    if (prctl(PR_SET_PDEATHSIG, SIGTERM) < 0) goto failed;
    // The parent may have ended before that was asked for.
    if (getppid() != c->parent) _exit(127);
  }
  if (dup2(c->in, 0) < 0 || dup2(c->out, 1) < 0) goto failed;
  if (!(c->how & ICO_LOUD) && dup2(c->none, 2) < 0) goto failed;
  struct sigaction plain, now;
  memset(&plain, 0, sizeof plain);
  plain.sa_handler = SIG_DFL;
  for (int s = 1; s < NSIG; s++) {
    if (sigaction(s, NULL, &now) == 0 && (s == SIGPIPE || (now.sa_handler != SIG_IGN && now.sa_handler != SIG_DFL))) sigaction(s, &plain, NULL);
  }
  sigset_t nothing;
  sigemptyset(&nothing);
  sigprocmask(SIG_SETMASK, &nothing, NULL);
  environ = c->vars;
  execvp(c->args[0], c->args);
failed:;
  int why = errno;
  ssize_t told = write(c->report, &why, sizeof why);
  (void)told;
  _exit(127);
}

// The strings in `bytes`, each ending in a NUL, as a list that ends in a NULL.
static char **strings(const uint8_t *bytes, size_t len) {
  if (len > 0 && bytes[len - 1] != 0) {
    errno = EINVAL;
    return NULL;
  }
  size_t count = 0;
  for (size_t i = 0; i < len; i++) count += bytes[i] == 0;
  char **list = calloc(count + 1, sizeof *list);
  if (list == NULL) return NULL;
  const char *next = (const char *)bytes;
  for (size_t i = 0; i < count; i++) {
    list[i] = (char *)next;
    next += strlen(next) + 1;
  }
  return list;
}

static void shut(int fd) {
  if (fd > 2) close(fd);
}

// A pipe whose ends are both past the standard streams, so putting one end on a stream never closes another.
static int pipe_apart(int ends[2]) {
  if (pipe2(ends, O_CLOEXEC) < 0) return -1;
  for (int i = 0; i < 2; i++) {
    if (ends[i] > 2) continue;
    int moved = fcntl(ends[i], F_DUPFD_CLOEXEC, 3);
    int why = errno;
    close(ends[i]);
    ends[i] = moved;
    if (moved < 0) {
      close(ends[1 - i]);
      errno = why;
      return -1;
    }
  }
  return 0;
}

int32_t ico_spawn(const uint8_t *args, size_t args_len, const uint8_t *vars, size_t vars_len, int32_t how, int32_t *in, int32_t *out) {
  *in = *out = -1;
  struct child c = {.parent = getpid(), .how = how, .in = -1, .out = -1, .none = -1, .report = -1};
  int input[2] = {-1, -1}, output[2] = {-1, -1}, report[2] = {-1, -1};
  pid_t pid = -1;
  int why = 0;
  c.args = strings(args, args_len);
  c.vars = c.args == NULL ? NULL : strings(vars, vars_len);
  if (c.vars == NULL || c.args[0] == NULL) {
    why = c.vars == NULL ? errno : EINVAL;
    goto done;
  }
  int nothing = open("/dev/null", O_RDWR | O_CLOEXEC);
  c.none = nothing < 0 ? -1 : fcntl(nothing, F_DUPFD_CLOEXEC, 3);
  if (c.none < 0) {
    why = errno;
    if (nothing >= 0) close(nothing);
    goto done;
  }
  close(nothing);
  if (((how & ICO_FEED_IN) && pipe_apart(input) < 0) || ((how & ICO_READ_OUT) && pipe_apart(output) < 0) || pipe_apart(report) < 0) {
    why = errno;
    goto done;
  }
  // A player that stops reading must never hold this side up.
  if ((how & ICO_FEED_IN) && fcntl(input[1], F_SETFL, O_NONBLOCK) < 0) {
    why = errno;
    goto done;
  }
  c.in = how & ICO_FEED_IN ? input[0] : c.none;
  c.out = how & ICO_READ_OUT ? output[1] : c.none;
  c.report = report[1];
  // No handler of this process may run in the child before it has put them back.
  sigset_t all, before;
  sigfillset(&all);
  pthread_sigmask(SIG_SETMASK, &all, &before);
  pid = fork();
  if (pid == 0) become(&c);
  if (pid < 0) why = errno;
  pthread_sigmask(SIG_SETMASK, &before, NULL);
  shut(report[1]);
  report[1] = -1;
  if (pid > 0) {
    // The pipe closes by itself once the program runs. A number in it says why it does not.
    int failed = 0;
    ssize_t got;
    do got = read(report[0], &failed, sizeof failed);
    while (got < 0 && errno == EINTR);
    if (got == (ssize_t)sizeof failed) {
      why = failed;
      while (waitpid(pid, NULL, 0) < 0 && errno == EINTR) {
      }
      pid = -1;
    }
  }
done:
  free(c.args);
  free(c.vars);
  shut(c.none);
  shut(report[0]);
  shut(report[1]);
  shut(input[0]);
  shut(output[1]);
  if (pid < 0) {
    shut(input[1]);
    shut(output[0]);
    errno = why;
    return -1;
  }
  *in = input[1];
  *out = output[0];
  return pid;
}

int32_t ico_reap(int32_t pid, int32_t wait_for_it, int32_t *code) {
  int how = 0;
  pid_t got;
  *code = -1;
  do got = waitpid(pid, &how, wait_for_it ? 0 : WNOHANG);
  while (got < 0 && errno == EINTR);
  if (got <= 0) return (int32_t)got;
  if (WIFEXITED(how)) *code = WEXITSTATUS(how);
  return 1;
}

int32_t ico_kill(int32_t pid, int32_t signal) {
  // Zero and below name groups, or everything.
  if (pid <= 0) {
    errno = ESRCH;
    return -1;
  }
  return kill(pid, signal);
}

int32_t ico_kill_group(int32_t group, int32_t signal) {
  if (group <= 1) {
    errno = ESRCH;
    return -1;
  }
  return kill(-group, signal);
}

int32_t ico_inotify(void) { return inotify_init1(IN_CLOEXEC | IN_NONBLOCK); }

int32_t ico_inotify_add(int32_t fd, const uint8_t *folder, size_t folder_len, uint32_t mask) {
  struct name known;
  if (named(&known, folder, folder_len) < 0) return -1;
  return inotify_add_watch(fd, known.text, mask | IN_MASK_ADD | IN_ONLYDIR);
}

int32_t ico_uevents(void) {
  int fd = socket(AF_NETLINK, SOCK_DGRAM | SOCK_CLOEXEC | SOCK_NONBLOCK, NETLINK_KOBJECT_UEVENT);
  if (fd < 0) return -1;
  struct sockaddr_nl to;
  memset(&to, 0, sizeof to);
  to.nl_family = AF_NETLINK;
  to.nl_groups = 1;
  return bind(fd, (struct sockaddr *)&to, sizeof to) < 0 ? closed(fd) : fd;
}

int64_t ico_uevent(int32_t fd, uint8_t *out, size_t out_len) {
  struct sockaddr_nl from;
  socklen_t from_len = sizeof from;
  memset(&from, 0, sizeof from);
  ssize_t got;
  do got = recvfrom(fd, out, out_len, 0, (struct sockaddr *)&from, &from_len);
  while (got < 0 && errno == EINTR);
  if (got < 0) return -1;
  // Any process may send one. The kernel's own come from nobody.
  return from_len == sizeof from && from.nl_pid == 0 ? (int64_t)got : 0;
}

int64_t ico_read(int32_t fd, uint8_t *out, size_t out_len) {
  ssize_t got;
  do got = read(fd, out, out_len);
  while (got < 0 && errno == EINTR);
  return got;
}

int32_t ico_listen(int32_t at, const uint8_t *name, size_t name_len) {
  struct name known;
  struct sockaddr_un to;
  if (named(&known, name, name_len) < 0) return -1;
  memset(&to, 0, sizeof to);
  to.sun_family = AF_UNIX;
  int took = snprintf(to.sun_path, sizeof to.sun_path, "/proc/self/fd/%d/%s", at, known.text);
  if (took < 0 || (size_t)took >= sizeof to.sun_path) {
    errno = ENAMETOOLONG;
    return -1;
  }
  int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
  if (fd < 0) return -1;
  if (bind(fd, (struct sockaddr *)&to, sizeof to) < 0) return closed(fd);
  if (listen(fd, 128) == 0) return fd;
  int why = errno;
  unlinkat(at, known.text, 0);
  errno = why;
  return closed(fd);
}

int32_t ico_pair(int32_t *one, int32_t *other) {
  int ends[2];
  *one = *other = -1;
  if (socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, ends) < 0) return -1;
  *one = ends[0];
  *other = ends[1];
  return 0;
}

int64_t ico_send_fds(int32_t socket, const uint8_t *bytes, size_t len, const int32_t *fds, size_t fds_len) {
  union {
    struct cmsghdr head;
    char room[CMSG_SPACE(8 * sizeof(int))];
  } control;
  if (fds_len > 8) {
    errno = EINVAL;
    return -1;
  }
  struct iovec part = {.iov_base = (void *)bytes, .iov_len = len};
  struct msghdr message;
  memset(&message, 0, sizeof message);
  memset(&control, 0, sizeof control);
  message.msg_iov = &part;
  message.msg_iovlen = 1;
  if (fds_len > 0) {
    message.msg_control = control.room;
    message.msg_controllen = CMSG_SPACE(fds_len * sizeof(int));
    struct cmsghdr *head = CMSG_FIRSTHDR(&message);
    head->cmsg_level = SOL_SOCKET;
    head->cmsg_type = SCM_RIGHTS;
    head->cmsg_len = CMSG_LEN(fds_len * sizeof(int));
    memcpy(CMSG_DATA(head), fds, fds_len * sizeof(int));
  }
  ssize_t put;
  do put = sendmsg(socket, &message, MSG_NOSIGNAL);
  while (put < 0 && errno == EINTR);
  return put;
}

int32_t ico_memory(uint64_t size, const uint8_t *bytes, size_t len) {
  int fd = memfd_create("intentic", MFD_CLOEXEC);
  if (fd < 0) return -1;
  if (ftruncate(fd, (off_t)size) < 0) return closed(fd);
  for (size_t at = 0; at < len;) {
    ssize_t put = pwrite(fd, bytes + at, len - at, (off_t)at);
    if (put < 0 && errno != EINTR) return closed(fd);
    if (put > 0) at += (size_t)put;
  }
  return fd;
}

int32_t ico_read_at(int32_t fd, uint64_t from, uint8_t *out, size_t out_len) {
  for (size_t at = 0; at < out_len;) {
    ssize_t got = pread(fd, out + at, out_len - at, (off_t)(from + at));
    if (got == 0) errno = EIO;
    if (got == 0 || (got < 0 && errno != EINTR)) return -1;
    if (got > 0) at += (size_t)got;
  }
  return 0;
}

// Take one YUYV frame, keeping only a 64 by 24 view in memory. All geometry and
// buffer lengths come from the driver. No compressed input or padding is interpreted.
// It is the last of up to fifteen: a webcam's first ones are black until it has found the light.
static int preview(int fd, uint8_t *out) {
  struct v4l2_format f = {.type = V4L2_BUF_TYPE_VIDEO_CAPTURE};
  f.fmt.pix = (struct v4l2_pix_format){.width = 320, .height = 240, .pixelformat = V4L2_PIX_FMT_YUYV};
  if (ioctl(fd, VIDIOC_S_FMT, &f) < 0 || f.type != V4L2_BUF_TYPE_VIDEO_CAPTURE) return 0;
  const struct v4l2_pix_format p = f.fmt.pix;
  if (p.pixelformat != V4L2_PIX_FMT_YUYV || p.width < 64 || p.width > 4096 ||
      p.height < 24 || p.height > 4096 || p.bytesperline < 2 * p.width || p.bytesperline > 16384) return 0;
  // The driver can allocate more buffers than requested and return any one first.
  enum { most = 8 };
  struct v4l2_requestbuffers r = {.type = f.type, .count = 4, .memory = V4L2_MEMORY_MMAP};
  if (ioctl(fd, VIDIOC_REQBUFS, &r) < 0 || !r.count || r.count > most) return 0;
  uint8_t *frames[most];
  size_t sizes[most];
  unsigned mapped = 0;
  int ok = 0;
  for (unsigned i = 0; i < r.count; ++i) {
    struct v4l2_buffer b = {.type = f.type, .memory = V4L2_MEMORY_MMAP, .index = i};
    if (ioctl(fd, VIDIOC_QUERYBUF, &b) < 0 || b.index != i ||
        b.length < p.height * p.bytesperline || b.length > 32 * 1024 * 1024) goto done;
    sizes[i] = b.length;
    frames[i] = mmap(NULL, sizes[i], PROT_READ | PROT_WRITE, MAP_SHARED, fd, b.m.offset);
    if (frames[i] == MAP_FAILED) goto done;
    ++mapped;
    if (ioctl(fd, VIDIOC_QBUF, &b) < 0) goto done;
  }
  struct v4l2_buffer b = {.type = f.type, .memory = V4L2_MEMORY_MMAP};
  struct pollfd wait = {.fd = fd, .events = POLLIN};
  if (ioctl(fd, VIDIOC_STREAMON, &f.type) == 0) {
    for (int seen = 0; seen < 15 && poll(&wait, 1, ok ? 250 : 2000) > 0 && ioctl(fd, VIDIOC_DQBUF, &b) == 0 && b.index < mapped; ++seen) {
      if (!(b.flags & V4L2_BUF_FLAG_ERROR) && b.bytesused <= sizes[b.index] && b.bytesused >= p.height * p.bytesperline) {
        const uint8_t *data = frames[b.index];
        for (unsigned y = 0; y < 24; ++y)
          for (unsigned x = 0; x < 64; ++x)
            out[y * 64 + x] = data[y * p.height / 24 * p.bytesperline + 2 * (x * p.width / 64)];
        ok = 1;
      }
      if (ioctl(fd, VIDIOC_QBUF, &b) < 0) break;
    }
    ioctl(fd, VIDIOC_STREAMOFF, &f.type);
  }
done:
  for (unsigned i = 0; i < mapped; ++i) munmap(frames[i], sizes[i]);
  return ok;
}

int32_t ico_preview(uint8_t *out, size_t len) {
  if (len != 64 * 24 || geteuid() != 1000) return 0;
  char path[80], name[64];
  for (int i = 0; i < 64; ++i) {
    snprintf(path, sizeof path, "/sys/class/video4linux/video%d/name", i);
    int meta = open(path, O_RDONLY | O_CLOEXEC);
    if (meta < 0) continue;
    ssize_t n = read(meta, name, sizeof name);
    close(meta);
    if (n <= 0 || (n >= 15 && !memcmp(name, "Intentic camera", 15))) continue;
    snprintf(path, sizeof path, "/dev/video%d", i);
    int fd = open(path, O_RDWR | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK);
    if (fd < 0) continue;
    int ok = preview(fd, out);
    close(fd);
    if (ok) return 1;
  }
  return 0;
}

int32_t ico_wire_read(const uint8_t *path, size_t path_len, uint32_t address, const uint8_t *registers, size_t count, uint8_t *out, size_t out_len) {
  struct name known;
  if (named(&known, path, path_len) < 0) return -1;
  if (count != out_len) {
    errno = EINVAL;
    return -1;
  }
  int fd = open(known.text, O_RDWR | O_NOCTTY | O_CLOEXEC);
  if (fd < 0) return -1;
  if (ioctl(fd, I2C_SLAVE_FORCE, (unsigned long)address) < 0) return closed(fd);
  for (size_t i = 0; i < count; i++) {
    // A byte at a time: NVIDIA's driver answers a write and a read in one transfer with the same wrong byte every time.
    union i2c_smbus_data took;
    struct i2c_smbus_ioctl_data ask = {I2C_SMBUS_READ, registers[i], I2C_SMBUS_BYTE_DATA, &took};
    if (ioctl(fd, I2C_SMBUS, &ask) < 0) return closed(fd);
    out[i] = took.byte;
  }
  close(fd);
  return 0;
}

int32_t ico_local_time(int64_t seconds, int32_t *out, size_t out_len) {
  time_t at = (time_t)seconds;
  struct tm now;
  if (out_len != 4) {
    errno = EINVAL;
    return -1;
  }
  tzset();
  if (localtime_r(&at, &now) == NULL) return -1;
  out[0] = now.tm_wday;
  out[1] = now.tm_hour;
  out[2] = now.tm_min;
  out[3] = now.tm_sec;
  return 0;
}
#else
#include "linux.h"

#include <errno.h>

// The same calls where there is no Linux to ask: each fails. `ic` for macOS and Windows has the `ic os` verbs too, and they
// say what they are for before they get here.
#pragma GCC diagnostic ignored "-Wunused-parameter"
#define NOT_HERE \
  { errno = ENOSYS; return -1; }

int32_t ico_folder(const uint8_t *path, size_t path_len) NOT_HERE
int32_t ico_make_folder(int32_t at, const uint8_t *name, size_t name_len, uint32_t mode) NOT_HERE
int32_t ico_enter(int32_t at, const uint8_t *name, size_t name_len) NOT_HERE
int64_t ico_owner(int32_t fd) NOT_HERE
int32_t ico_give(int32_t fd, uint32_t owner) NOT_HERE
int32_t ico_mode(int32_t fd, uint32_t mode) NOT_HERE
int32_t ico_put_private(int32_t at, const uint8_t *name, size_t name_len, const uint8_t *bytes, size_t len, int64_t owner) NOT_HERE
int64_t ico_device_group(const uint8_t *path, size_t path_len) NOT_HERE
int32_t ico_write_now(const uint8_t *path, size_t path_len, const uint8_t *bytes, size_t len) NOT_HERE
int32_t ico_make_fifo(int32_t at, const uint8_t *name, size_t name_len) NOT_HERE
int32_t ico_open_fifo(int32_t at, const uint8_t *name, size_t name_len, int32_t capacity) NOT_HERE
int32_t ico_remove(int32_t at, const uint8_t *name, size_t name_len) NOT_HERE
int32_t ico_feed(int32_t fd, const uint8_t *bytes, size_t len, int32_t held) NOT_HERE
int32_t ico_make_input(int32_t at, const uint8_t *name, size_t name_len, uint32_t minor) NOT_HERE
int64_t ico_input_minor(int32_t at, const uint8_t *name, size_t name_len) NOT_HERE
int64_t ico_held_input(int32_t pid, int32_t fd) NOT_HERE
int32_t ico_revoke_input(int32_t pin, int32_t fd, uint32_t minor) NOT_HERE
int32_t ico_guard_inputs(const uint8_t *cgroup, size_t cgroup_len, const uint32_t *minors, size_t count) NOT_HERE
int32_t ico_add_camera(uint32_t number, const uint8_t *label, size_t label_len, uint32_t width, uint32_t height) NOT_HERE
int32_t ico_remove_camera(uint32_t number) NOT_HERE
int32_t ico_make_camera_file(int32_t at, const uint8_t *name, size_t name_len, uint32_t minor) NOT_HERE
int64_t ico_camera_minor(int32_t at, const uint8_t *name, size_t name_len) NOT_HERE
int64_t ico_cgroup_number(const uint8_t *path, size_t path_len) NOT_HERE
int32_t ico_guard_recording(const uint8_t *cgroup, size_t cgroup_len, const uint32_t *minors, size_t count, const uint64_t *groups, size_t groups_len) NOT_HERE
int32_t ico_preview(uint8_t *out, size_t len) NOT_HERE
int32_t ico_wire_read(const uint8_t *path, size_t path_len, uint32_t address, const uint8_t *registers, size_t count, uint8_t *out, size_t out_len) NOT_HERE
int32_t ico_pin(int32_t pid) NOT_HERE
int32_t ico_pinned_runs(int32_t pin) NOT_HERE
int32_t ico_spawn(const uint8_t *args, size_t args_len, const uint8_t *vars, size_t vars_len, int32_t how, int32_t *in, int32_t *out) NOT_HERE
int32_t ico_reap(int32_t pid, int32_t wait, int32_t *code) NOT_HERE
int32_t ico_kill(int32_t pid, int32_t signal) NOT_HERE
int32_t ico_kill_group(int32_t group, int32_t signal) NOT_HERE
int32_t ico_inotify(void) NOT_HERE
int32_t ico_inotify_add(int32_t fd, const uint8_t *folder, size_t folder_len, uint32_t mask) NOT_HERE
int32_t ico_uevents(void) NOT_HERE
int64_t ico_uevent(int32_t fd, uint8_t *out, size_t out_len) NOT_HERE
int64_t ico_read(int32_t fd, uint8_t *out, size_t out_len) NOT_HERE
int32_t ico_listen(int32_t at, const uint8_t *name, size_t name_len) NOT_HERE
int32_t ico_pair(int32_t *one, int32_t *other) NOT_HERE
int64_t ico_send_fds(int32_t socket, const uint8_t *bytes, size_t len, const int32_t *fds, size_t fds_len) NOT_HERE
int32_t ico_memory(uint64_t size, const uint8_t *bytes, size_t len) NOT_HERE
int32_t ico_read_at(int32_t fd, uint64_t from, uint8_t *out, size_t out_len) NOT_HERE
int32_t ico_local_time(int64_t seconds, int32_t *out, size_t out_len) NOT_HERE
#endif
