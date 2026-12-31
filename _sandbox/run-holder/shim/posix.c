#ifdef __linux__
#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif
#include "shim.h"

#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/signalfd.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <unistd.h>

// As many as one holder waits for, with room.
#define MOST_WAITED 16

static int text_of(const uint8_t *path, size_t path_len, char *into, size_t room) {
  if (path_len == 0 || path_len >= room || memchr(path, 0, path_len) != NULL) return 0;
  memcpy(into, path, path_len);
  into[path_len] = 0;
  return 1;
}

// The mask this process was started with, which the program it starts gets back.
static mode_t given_mask = 022;

static sigset_t heard_signals(void) {
  sigset_t set;
  sigemptyset(&set);
  sigaddset(&set, SIGCHLD);
  sigaddset(&set, SIGTERM);
  return set;
}

int32_t itn_hold_prepare(void) {
  given_mask = umask(077);
  signal(SIGPIPE, SIG_IGN);
  signal(SIGHUP, SIG_IGN);
  sigset_t set = heard_signals();
  if (sigprocmask(SIG_BLOCK, &set, NULL) < 0) return -errno;
  int fd = signalfd(-1, &set, SFD_CLOEXEC | SFD_NONBLOCK);
  return fd < 0 ? -errno : fd;
}

int32_t itn_hold_heard(int32_t fd) {
  struct signalfd_siginfo one;
  int32_t heard = 0;
  while (read(fd, &one, sizeof one) == (ssize_t)sizeof one) heard |= one.ssi_signo == SIGCHLD ? 1 : 2;
  return heard;
}

int32_t itn_hold_listen(const uint8_t *path, size_t path_len) {
  struct sockaddr_un at;
  memset(&at, 0, sizeof at);
  at.sun_family = AF_UNIX;
  if (!text_of(path, path_len, at.sun_path, sizeof at.sun_path)) return -ENAMETOOLONG;
  int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
  if (fd < 0) return -errno;
  unlink(at.sun_path);
  if (bind(fd, (struct sockaddr *)&at, sizeof at) < 0 || listen(fd, 4) < 0) {
    int why = errno;
    close(fd);
    return -why;
  }
  return fd;
}

int32_t itn_hold_accept(int32_t listener) {
  int fd = accept4(listener, NULL, NULL, SOCK_CLOEXEC | SOCK_NONBLOCK);
  return fd < 0 ? -errno : fd;
}

// In the child, between fork and exec: only calls that are safe there.
static void become(char **argv, const int streams[3], pid_t parent, int report) {
  if (setpgid(0, 0) < 0 || prctl(PR_SET_PDEATHSIG, SIGKILL) < 0) goto failed;
  // The parent may have ended before that was asked for.
  if (getppid() != parent) _exit(127);
  for (int i = 0; i < 3; i++) {
    if (dup2(streams[i], i) < 0) goto failed;
  }
  signal(SIGPIPE, SIG_DFL);
  signal(SIGHUP, SIG_DFL);
  sigset_t none;
  sigemptyset(&none);
  sigprocmask(SIG_SETMASK, &none, NULL);
  umask(given_mask);
  execvp(argv[0], argv);
failed:;
  int why = errno;
  ssize_t told = write(report, &why, sizeof why);
  (void)told;
  _exit(127);
}

static void close_all(const int *fds, int count) {
  for (int i = 0; i < count; i++) {
    if (fds[i] >= 0) close(fds[i]);
  }
}

int32_t itn_hold_start(const uint8_t *spec, size_t spec_len, uint8_t *out, size_t out_len) {
  if (spec_len < 2 || spec[spec_len - 1] != 0 || out_len != 16) return -EINVAL;
  size_t argc = 0;
  for (size_t i = 0; i < spec_len; i++) argc += spec[i] == 0;
  char **argv = calloc(argc + 1, sizeof *argv);
  if (argv == NULL) return -ENOMEM;
  const char *next = (const char *)spec;
  for (size_t i = 0; i < argc; i++) {
    argv[i] = (char *)next;
    next += strlen(next) + 1;
  }
  // Input, output, errors, then what says why the program could not start: the reading end first in each.
  int pipes[8] = {-1, -1, -1, -1, -1, -1, -1, -1};
  int why = 0;
  for (int i = 0; i < 4 && why == 0; i++) {
    if (pipe2(pipes + 2 * i, O_CLOEXEC) < 0) why = errno;
  }
  pid_t pid = -1;
  if (why == 0) {
    pid_t parent = getpid();
    pid = fork();
    if (pid == 0) become(argv, (const int[3]){pipes[0], pipes[3], pipes[5]}, parent, pipes[7]);
    if (pid < 0) why = errno;
  }
  free(argv);
  if (why == 0) {
    close(pipes[7]);
    pipes[7] = -1;
    int failed = 0;
    ssize_t got;
    do got = read(pipes[6], &failed, sizeof failed);
    while (got < 0 && errno == EINTR);
    if (got == (ssize_t)sizeof failed) {
      why = failed;
      while (waitpid(pid, NULL, 0) < 0 && errno == EINTR) {
      }
    }
  }
  if (why != 0) {
    close_all(pipes, 8);
    return -why;
  }
  close_all((const int[4]){pipes[0], pipes[3], pipes[5], pipes[6]}, 4);
  const int own[3] = {pipes[1], pipes[2], pipes[4]};
  for (int i = 0; i < 3; i++) fcntl(own[i], F_SETFL, O_NONBLOCK);
  int32_t said[4] = {pid, own[0], own[1], own[2]};
  memcpy(out, said, sizeof said);
  return 1;
}

int32_t itn_hold_reap(int32_t pid, uint8_t *out, size_t out_len) {
  if (pid <= 0 || out_len != 8) return -EINVAL;
  int how = 0;
  pid_t got;
  do got = waitpid(pid, &how, WNOHANG);
  while (got < 0 && errno == EINTR);
  if (got <= 0) return got < 0 ? -errno : 0;
  int32_t said[2] = {WIFEXITED(how) ? WEXITSTATUS(how) : 0, WIFSIGNALED(how) ? WTERMSIG(how) : 0};
  memcpy(out, said, sizeof said);
  return 1;
}

int32_t itn_hold_signal(int32_t pid, int32_t signal) {
  if (pid <= 1) return -ESRCH;
  return kill(pid, signal) < 0 ? -errno : 1;
}

int32_t itn_hold_signal_group(int32_t group, int32_t signal) {
  if (group <= 1) return -ESRCH;
  return killpg(group, signal) < 0 ? -errno : 1;
}

int32_t itn_hold_file(const uint8_t *path, size_t path_len) {
  char at[4096];
  if (!text_of(path, path_len, at, sizeof at)) return -ENAMETOOLONG;
  int fd = open(at, O_RDWR | O_CREAT | O_TRUNC | O_CLOEXEC | O_NOFOLLOW, 0600);
  return fd < 0 ? -errno : fd;
}

int64_t itn_hold_pread(int32_t fd, uint8_t *into, size_t into_len, int64_t at) {
  ssize_t got;
  do got = pread(fd, into, into_len, at);
  while (got < 0 && errno == EINTR);
  return got < 0 ? -errno : got;
}

int64_t itn_hold_pwrite(int32_t fd, const uint8_t *from, size_t from_len, int64_t at) {
  size_t done = 0;
  while (done < from_len) {
    ssize_t put = pwrite(fd, from + done, from_len - done, at + (int64_t)done);
    if (put < 0 && errno == EINTR) continue;
    if (put < 0) return -errno;
    done += (size_t)put;
  }
  return (int64_t)done;
}

int32_t itn_hold_truncate(int32_t fd, int64_t length) { return ftruncate(fd, length) < 0 ? -errno : 1; }

int64_t itn_hold_read(int32_t fd, uint8_t *into, size_t into_len) {
  ssize_t got;
  do got = read(fd, into, into_len);
  while (got < 0 && errno == EINTR);
  return got < 0 ? -errno : got;
}

int64_t itn_hold_write(int32_t fd, const uint8_t *from, size_t from_len) {
  ssize_t put;
  do put = write(fd, from, from_len);
  while (put < 0 && errno == EINTR);
  return put < 0 ? -errno : put;
}

int32_t itn_hold_close(int32_t fd) { return close(fd) < 0 ? -errno : 1; }

int32_t itn_hold_poll(uint8_t *set, size_t set_len, int32_t timeout_ms) {
  size_t count = set_len / 8;
  if (set_len % 8 != 0 || count > MOST_WAITED) return -EINVAL;
  int32_t asked[2 * MOST_WAITED];
  struct pollfd waited[MOST_WAITED];
  memcpy(asked, set, set_len);
  for (size_t i = 0; i < count; i++) {
    short events = (short)(((asked[2 * i + 1] & 1) ? POLLIN : 0) | ((asked[2 * i + 1] & 2) ? POLLOUT : 0));
    waited[i] = (struct pollfd){.fd = asked[2 * i], .events = events};
  }
  int got = poll(waited, (nfds_t)count, timeout_ms);
  if (got < 0) return errno == EINTR ? 0 : -errno;
  for (size_t i = 0; i < count; i++) {
    short told = waited[i].revents;
    // An end that hung up or broke says so to whoever reads or writes it next.
    int32_t can = (told & POLLIN ? 1 : 0) | (told & POLLOUT ? 2 : 0);
    if (told & (POLLHUP | POLLERR | POLLNVAL)) can |= asked[2 * i + 1];
    asked[2 * i + 1] = can;
  }
  memcpy(set, asked, set_len);
  return got;
}
#else
// A sandbox container is Linux; nothing here has a meaning elsewhere.
typedef int itn_nothing_here;
#endif
