#ifdef __linux__
#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif
#include "shim.h"

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <stdlib.h>
#include <string.h>
#include <sys/epoll.h>
#include <sys/eventfd.h>
#include <sys/inotify.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/types.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <termios.h>
#include <unistd.h>

extern char **environ;

#ifndef MLOCK_ONFAULT
#define MLOCK_ONFAULT 1
#endif

int32_t itn_error_text(int32_t code, uint8_t *out, size_t out_len) {
  char room[256];
  const char *text = strerror_r(code, room, sizeof room);
  size_t len = strlen(text);
  if (len > out_len) len = out_len;
  memcpy(out, text, len);
  return (int32_t)len;
}

static int alarm_fd = -1;

static void child_ended(int signal) {
  (void)signal;
  int kept = errno;
  uint64_t one = 1;
  ssize_t put = write(alarm_fd, &one, sizeof one);
  (void)put;
  errno = kept;
}

int32_t itn_child_alarm(void) {
  if (alarm_fd >= 0) return alarm_fd;
  int fd = eventfd(0, EFD_CLOEXEC | EFD_NONBLOCK);
  if (fd < 0) return -errno;
  alarm_fd = fd;
  struct sigaction on;
  memset(&on, 0, sizeof on);
  on.sa_handler = child_ended;
  on.sa_flags = SA_RESTART | SA_NOCLDSTOP;
  if (sigaction(SIGCHLD, &on, NULL) < 0) {
    int why = errno;
    alarm_fd = -1;
    close(fd);
    return -why;
  }
  return fd;
}

int32_t itn_child_alarm_clear(int32_t fd) {
  uint64_t count;
  ssize_t got = read(fd, &count, sizeof count);
  return got < 0 && errno != EAGAIN ? -errno : 1;
}

// In the child, between fork and exec: only calls that are safe there.
static void become(char **argv, char **envp, pid_t parent, int report) {
  if (setpgid(0, 0) < 0 || prctl(PR_SET_PDEATHSIG, SIGTERM) < 0) goto failed;
  // The parent may have ended before that was asked for.
  if (getppid() != parent) _exit(127);
  struct sigaction plain, now;
  memset(&plain, 0, sizeof plain);
  plain.sa_handler = SIG_DFL;
  // A handler of the parent's would swallow what is sent before exec. What the parent ignores stays ignored, but for SIGPIPE.
  for (int s = 1; s < NSIG; s++) {
    if (sigaction(s, NULL, &now) == 0 && (s == SIGPIPE || (now.sa_handler != SIG_IGN && now.sa_handler != SIG_DFL))) sigaction(s, &plain, NULL);
  }
  sigset_t none;
  sigemptyset(&none);
  sigprocmask(SIG_SETMASK, &none, NULL);
  environ = envp;
  execvp(argv[0], argv);
failed:;
  int why = errno;
  ssize_t told = write(report, &why, sizeof why);
  (void)told;
  _exit(127);
}

// Whether `name=value` names the same variable as `other`.
static int same_name(const char *entry, const char *other) {
  size_t i = 0;
  while (entry[i] != 0 && entry[i] != '=' && entry[i] == other[i]) i++;
  return entry[i] == '=' && other[i] == '=';
}

int32_t itn_spawn(const uint8_t *spec, size_t spec_len) {
  if (spec_len < 4 || spec[spec_len - 1] != 0) return -EINVAL;
  size_t strings = 0, own = 0;
  for (size_t i = 0; i < spec_len; i++) strings += spec[i] == 0;
  while (environ != NULL && environ[own] != NULL) own++;
  const char *next = (const char *)spec;
  long argc = strtol(next, NULL, 10);
  next += strlen(next) + 1;
  size_t given = strings - 1;
  if (argc < 1 || (size_t)argc > given) return -EINVAL;
  // The arguments and a NULL, then the variables and a NULL.
  char **list = calloc(given + own + 2, sizeof *list);
  if (list == NULL) return -ENOMEM;
  for (long i = 0; i < argc; i++) {
    list[i] = (char *)next;
    next += strlen(next) + 1;
  }
  char **envp = list + argc + 1;
  size_t added = given - (size_t)argc, held = 0;
  // Of one name given twice, the last counts.
  for (size_t i = 0; i < added; i++) {
    size_t at = 0;
    while (at < held && !same_name(envp[at], next)) at++;
    envp[at] = (char *)next;
    if (at == held) held++;
    next += strlen(next) + 1;
  }
  added = held;
  for (size_t i = 0; i < own; i++) {
    int replaced = 0;
    for (size_t k = 0; k < added && !replaced; k++) replaced = same_name(envp[k], environ[i]);
    if (!replaced) envp[held++] = environ[i];
  }
  int report[2];
  if (pipe2(report, O_CLOEXEC) < 0) {
    int why = errno;
    free(list);
    return -why;
  }
  // No handler of this process may run in the child before it has put them back.
  sigset_t all, before;
  sigfillset(&all);
  pthread_sigmask(SIG_SETMASK, &all, &before);
  pid_t parent = getpid();
  pid_t pid = fork();
  if (pid == 0) become(list, envp, parent, report[1]);
  int why = pid < 0 ? errno : 0;
  pthread_sigmask(SIG_SETMASK, &before, NULL);
  free(list);
  close(report[1]);
  if (why == 0) {
    // The pipe closes by itself once the program runs. A number in it says why it does not.
    int failed = 0;
    ssize_t got;
    do got = read(report[0], &failed, sizeof failed);
    while (got < 0 && errno == EINTR);
    if (got == (ssize_t)sizeof failed) {
      why = failed;
      while (waitpid(pid, NULL, 0) < 0 && errno == EINTR) {
      }
    }
  }
  close(report[0]);
  return why != 0 ? -why : pid;
}

int32_t itn_peek(int32_t pid, uint8_t *out, size_t out_len) {
  if (out_len != 12 || pid < 0) return -EINVAL;
  siginfo_t how;
  memset(&how, 0, sizeof how);
  int got;
  do got = waitid(pid == 0 ? P_ALL : P_PID, (id_t)pid, &how, WEXITED | WNOHANG | WNOWAIT);
  while (got < 0 && errno == EINTR);
  if (got < 0) return -errno;
  if (how.si_pid == 0) return 0;
  int32_t said[3] = {how.si_pid, how.si_code == CLD_EXITED ? 1 : 2, how.si_status};
  memcpy(out, said, sizeof said);
  return 1;
}

int32_t itn_reap(int32_t pid) {
  if (pid <= 0) return -EINVAL;
  pid_t got;
  do got = waitpid(pid, NULL, WNOHANG);
  while (got < 0 && errno == EINTR);
  return got < 0 ? -errno : got == pid;
}

int32_t itn_kill(int32_t pid, int32_t signal) {
  // Zero and below name groups, or everything.
  if (pid <= 0) return -ESRCH;
  return kill(pid, signal) < 0 ? -errno : 1;
}

int32_t itn_kill_group(int32_t group, int32_t signal) {
  if (group <= 1) return -ESRCH;
  return killpg(group, signal) < 0 ? -errno : 1;
}

int32_t itn_pin(int32_t pid) {
#ifdef SYS_pidfd_open
  int fd = (int)syscall(SYS_pidfd_open, pid, 0);
  return fd < 0 ? -errno : fd;
#else
  (void)pid;
  return -ENOSYS;
#endif
}

int32_t itn_kill_pinned(int32_t pin, int32_t signal) {
#ifdef SYS_pidfd_send_signal
  return syscall(SYS_pidfd_send_signal, pin, signal, NULL, 0) < 0 ? -errno : 1;
#else
  (void)pin;
  (void)signal;
  return -ENOSYS;
#endif
}

int32_t itn_set_nice(int32_t thread, int32_t nice) {
  if (thread <= 0) return -ESRCH;
  return setpriority(PRIO_PROCESS, (id_t)thread, nice) < 0 ? -errno : 1;
}

struct errand {
  int out;
  int32_t limit;
  size_t len;
  char paths[];
};

static int put_all(int fd, const void *from, size_t len) {
  const char *at = from;
  while (len > 0) {
    ssize_t put = write(fd, at, len);
    if (put < 0 && errno == EINTR) continue;
    if (put <= 0) return 0;
    at += put;
    len -= (size_t)put;
  }
  return 1;
}

static void *run_errand(void *given) {
  struct errand *job = given;
  char *room = malloc((size_t)job->limit);
  for (size_t at = 0; at < job->len; at += strlen(job->paths + at) + 1) {
    int32_t len = room == NULL ? -ENOMEM : 0;
    int fd = room == NULL ? -1 : open(job->paths + at, O_RDONLY | O_CLOEXEC);
    if (room != NULL && fd < 0) len = -errno;
    while (fd >= 0 && len >= 0 && len < job->limit) {
      ssize_t got = read(fd, room + len, (size_t)(job->limit - len));
      if (got < 0 && errno == EINTR) continue;
      if (got < 0) len = -errno;
      if (got <= 0) break;
      len += (int32_t)got;
    }
    if (fd >= 0) close(fd);
    // Nobody reads any more: the pipe is closed, and there is no signal for it on this thread.
    if (!put_all(job->out, &len, sizeof len) || (len > 0 && !put_all(job->out, room, (size_t)len))) break;
  }
  free(room);
  close(job->out);
  free(job);
  return NULL;
}

int32_t itn_read_apart(const uint8_t *paths, size_t paths_len, int32_t limit) {
  if (paths_len == 0 || paths[paths_len - 1] != 0 || limit < 1) return -EINVAL;
  struct errand *job = malloc(sizeof *job + paths_len);
  if (job == NULL) return -ENOMEM;
  memcpy(job->paths, paths, paths_len);
  job->len = paths_len;
  job->limit = limit;
  int ends[2];
  if (pipe2(ends, O_CLOEXEC) < 0) {
    int why = errno;
    free(job);
    return -why;
  }
  fcntl(ends[0], F_SETFL, O_NONBLOCK);
  job->out = ends[1];
  // The thread takes no signals: they belong to whoever watches for them.
  sigset_t all, before;
  sigfillset(&all);
  pthread_attr_t attr;
  pthread_attr_init(&attr);
  pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
  pthread_attr_setstacksize(&attr, 128 * 1024);
  pthread_sigmask(SIG_SETMASK, &all, &before);
  pthread_t thread;
  int why = pthread_create(&thread, &attr, run_errand, job);
  pthread_sigmask(SIG_SETMASK, &before, NULL);
  pthread_attr_destroy(&attr);
  if (why != 0) {
    close(ends[0]);
    close(ends[1]);
    free(job);
    return -why;
  }
  return ends[0];
}

int32_t itn_inotify(void) {
  int fd = inotify_init1(IN_CLOEXEC | IN_NONBLOCK);
  return fd < 0 ? -errno : fd;
}

int32_t itn_inotify_add(int32_t fd, const uint8_t *path, size_t path_len, uint32_t mask) {
  char at[4096];
  if (path_len >= sizeof at) return -ENAMETOOLONG;
  if (memchr(path, 0, path_len) != NULL) return -EINVAL;
  memcpy(at, path, path_len);
  at[path_len] = 0;
  int wd = inotify_add_watch(fd, at, mask);
  return wd < 0 ? -errno : wd;
}

static int is_folder(DIR *dir, const struct dirent *entry) {
  if (entry->d_type != DT_UNKNOWN) return entry->d_type == DT_DIR;
  struct stat at;
  return fstatat(dirfd(dir), entry->d_name, &at, AT_SYMLINK_NOFOLLOW) == 0 && S_ISDIR(at.st_mode);
}

int64_t itn_folders(const uint8_t *path, size_t path_len, uint8_t *out, size_t out_len) {
  char at[4096];
  if (path_len >= sizeof at) return -ENAMETOOLONG;
  if (memchr(path, 0, path_len) != NULL) return -EINVAL;
  memcpy(at, path, path_len);
  at[path_len] = 0;
  DIR *dir = opendir(at);
  if (dir == NULL) return -errno;
  size_t took = 0;
  for (;;) {
    errno = 0;
    const struct dirent *entry = readdir(dir);
    if (entry == NULL) break;
    const char *name = entry->d_name;
    if (strcmp(name, ".") == 0 || strcmp(name, "..") == 0) continue;
    int folder = is_folder(dir, entry);
    if (!folder && strcmp(name, ".git") != 0 && strcmp(name, ".gitignore") != 0) continue;
    size_t len = strlen(name) + 1;
    if (took + 1 + len <= out_len) {
      out[took] = folder ? 'd' : 'f';
      memcpy(out + took + 1, name, len);
    }
    took += 1 + len;
  }
  int why = errno;
  closedir(dir);
  return why != 0 ? -why : (int64_t)took;
}

int32_t itn_chmod(const uint8_t *path, size_t path_len, uint32_t mode) {
  char at[4096];
  if (path_len >= sizeof at) return -ENAMETOOLONG;
  if (memchr(path, 0, path_len) != NULL) return -EINVAL;
  memcpy(at, path, path_len);
  at[path_len] = 0;
  return chmod(at, mode) < 0 ? -errno : 1;
}

int32_t itn_fifo(const uint8_t *path, size_t path_len) {
  char at[4096];
  if (path_len >= sizeof at || memchr(path, 0, path_len) != NULL) return -EINVAL;
  memcpy(at, path, path_len);
  at[path_len] = 0;
  int fd = open(at, O_RDWR | O_NONBLOCK | O_CLOEXEC);
  return fd < 0 ? -errno : fd;
}

int32_t itn_echo_off(const uint8_t *path, size_t path_len) {
  char at[4096];
  if (path_len >= sizeof at || memchr(path, 0, path_len) != NULL) return 0;
  memcpy(at, path, path_len);
  at[path_len] = 0;
  int fd = open(at, O_RDONLY | O_NOCTTY | O_NONBLOCK | O_CLOEXEC);
  if (fd < 0) return 0;
  struct termios terminal;
  int known = tcgetattr(fd, &terminal) == 0;
  close(fd);
  return known && (terminal.c_lflag & ECHO) == 0;
}

int32_t itn_inotify_remove(int32_t fd, int32_t wd) { return inotify_rm_watch(fd, wd) < 0 ? -errno : 1; }

int32_t itn_pending(int32_t fd) {
  int waiting = 0;
  return ioctl(fd, FIONREAD, &waiting) < 0 ? -errno : waiting;
}

int32_t itn_notices(void) {
  int fd = epoll_create1(EPOLL_CLOEXEC);
  return fd < 0 ? -errno : fd;
}

int32_t itn_notices_add(int32_t notices, int32_t fd) {
  struct epoll_event on = {.events = EPOLLPRI, .data = {.fd = fd}};
  return epoll_ctl(notices, EPOLL_CTL_ADD, fd, &on) < 0 ? -errno : 1;
}

int32_t itn_notices_next(int32_t notices, uint8_t *out, size_t out_len) {
  if (out_len != 8) return -EINVAL;
  struct epoll_event told;
  int got;
  do got = epoll_wait(notices, &told, 1, 0);
  while (got < 0 && errno == EINTR);
  if (got <= 0) return got < 0 ? -errno : 0;
  int32_t said[2] = {told.data.fd, (told.events & (EPOLLERR | EPOLLHUP)) != 0};
  memcpy(out, said, sizeof said);
  return 1;
}

int32_t itn_hold(uint64_t start, uint64_t length) {
#ifdef SYS_mlock2
  if (syscall(SYS_mlock2, (void *)(uintptr_t)start, (size_t)length, MLOCK_ONFAULT) == 0) return 1;
#endif
  return madvise((void *)(uintptr_t)start, (size_t)length, MADV_RANDOM) == 0 ? 2 : -errno;
}

int32_t itn_hand(const uint8_t *path, size_t path_len, const uint8_t *head, size_t head_len, int32_t client) {
  struct sockaddr_un at = {.sun_family = AF_UNIX};
  if (path_len >= sizeof at.sun_path || head_len == 0) return -EINVAL;
  memcpy(at.sun_path, path, path_len);
  int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
  if (fd < 0) return -errno;
  // A Unix connection stands at once or not at all.
  if (connect(fd, (struct sockaddr *)&at, sizeof at) < 0) goto failed;
  union {
    char room[CMSG_SPACE(sizeof(int))];
    struct cmsghdr align;
  } control;
  memset(&control, 0, sizeof control);
  struct iovec from = {.iov_base = (void *)(uintptr_t)head, .iov_len = head_len};
  struct msghdr message = {.msg_iov = &from, .msg_iovlen = 1, .msg_control = control.room, .msg_controllen = sizeof control.room};
  struct cmsghdr *passed = CMSG_FIRSTHDR(&message);
  passed->cmsg_level = SOL_SOCKET;
  passed->cmsg_type = SCM_RIGHTS;
  passed->cmsg_len = CMSG_LEN(sizeof(int));
  memcpy(CMSG_DATA(passed), &client, sizeof(int));
  ssize_t put;
  do put = sendmsg(fd, &message, MSG_NOSIGNAL);
  while (put < 0 && errno == EINTR);
  if (put < 0) goto failed;
  if ((size_t)put != head_len) {
    close(fd);
    return -EIO;
  }
  return fd;
failed:;
  int why = errno;
  close(fd);
  return -why;
}
#else
// netd is a Linux container's; nothing here has a meaning elsewhere.
typedef int itn_nothing_here;
#endif
