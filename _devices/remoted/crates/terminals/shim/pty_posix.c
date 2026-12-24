#ifndef _WIN32
#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif
#include "pty.h"

#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <pwd.h>
#include <signal.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <termios.h>
#include <unistd.h>
#ifdef __linux__
#include <sys/epoll.h>
#include <sys/syscall.h>
#endif

extern char **environ;

// Who looks after the child: a thread waits for its exit without taking it away, so that its number is nobody else's
// while signals are sent to it. If the terminal is let go of first, the thread takes it away.
struct keeper {
  pthread_mutex_t lock;
  pid_t pid;
  // Closed by the thread when the child has exited, so that the other end can be read.
  int ended;
  int exited, abandoned;
};

struct terminal {
  int master, event, exit;
  // Whether the event descriptor waits for output, for room, and for the exit.
  int reads, writes;
  pid_t pid;
  struct keeper *keeper;
};

static struct terminal *of(uint64_t t) { return (struct terminal *)(uintptr_t)t; }

static void shut(int *fd) {
  if (*fd >= 0) close(*fd);
  *fd = -1;
}

static void take_away(pid_t pid) {
  while (waitpid(pid, NULL, 0) < 0 && errno == EINTR) {
  }
}

static void *keep(void *given) {
  struct keeper *k = given;
  siginfo_t how;
  while (waitid(P_PID, (id_t)k->pid, &how, WEXITED | WNOWAIT) < 0 && errno == EINTR) {
  }
  pthread_mutex_lock(&k->lock);
  int abandoned = k->abandoned;
  k->exited = 1;
  shut(&k->ended);
  pthread_mutex_unlock(&k->lock);
  if (abandoned) {
    take_away(k->pid);
    pthread_mutex_destroy(&k->lock);
    free(k);
  }
  return NULL;
}

// What the event descriptor waits for on `fd`: nothing takes it out.
static int watch(struct terminal *t, int fd, int known, int reads, int writes) {
#ifdef __linux__
  struct epoll_event wanted = {.events = (reads ? EPOLLIN : 0u) | (writes ? EPOLLOUT : 0u), .data = {.fd = fd}};
  if (!reads && !writes) return known ? epoll_ctl(t->event, EPOLL_CTL_DEL, fd, &wanted) : 0;
  return epoll_ctl(t->event, known ? EPOLL_CTL_MOD : EPOLL_CTL_ADD, fd, &wanted);
#else
  (void)t, (void)fd, (void)known, (void)reads, (void)writes;
  errno = ENOSYS;
  return -1;
#endif
}

static void want(struct terminal *t, int reads, int writes) {
  if (t->reads == reads && t->writes == writes) return;
  watch(t, t->master, t->reads || t->writes, reads, writes);
  t->reads = reads;
  t->writes = writes;
}

// Every descriptor of this process is meant to close by itself in a child. One that is not would stay open in the shell
// and in all it starts.
static void close_others(void) {
#ifdef SYS_close_range
  if (syscall(SYS_close_range, 4u, ~0u, 0u) == 0) return;
#endif
  struct rlimit most;
  int end = getrlimit(RLIMIT_NOFILE, &most) == 0 && most.rlim_cur < 65536 ? (int)most.rlim_cur : 65536;
  for (int fd = 4; fd < end; fd++) close(fd);
}

// In the child, between fork and exec: only calls that are safe there. `report` tells why it does not become the program.
static void become(const char *terminal, const char *dir, const char *program, char **argv, char **envp, int report) {
  // Whatever this process ignores or holds back is its own affair.
  struct sigaction plain;
  memset(&plain, 0, sizeof plain);
  plain.sa_handler = SIG_DFL;
  for (int s = 1; s < 32; s++)
    if (s != SIGKILL && s != SIGSTOP) sigaction(s, &plain, NULL);
  sigset_t none;
  sigemptyset(&none);
  sigprocmask(SIG_SETMASK, &none, NULL);
  // The leader of a session of its own, which the terminal then belongs to: without that a new size reaches nobody.
  if (setsid() < 0) goto failed;
  int tty = open(terminal, O_RDWR | O_NOCTTY);
  if (tty < 0) goto failed;
  if (ioctl(tty, TIOCSCTTY, 0) < 0) goto failed;
  if (report != 3) {
    if (tty == 3 && (tty = fcntl(tty, F_DUPFD, 4)) < 0) goto failed;
    if (dup2(report, 3) < 0) goto failed;
    report = 3;
  }
  fcntl(report, F_SETFD, FD_CLOEXEC);
  for (int i = 0; i < 3; i++)
    if (tty != i && dup2(tty, i) < 0) goto failed;
  close_others();
  if (dir[0] != 0 && chdir(dir) < 0) goto failed;
  environ = envp;
  execvp(program, argv);
failed:;
  int why = errno;
  ssize_t told = write(report, &why, sizeof why);
  (void)told;
  _exit(127);
}

// A pipe both ends of which close by themselves in a child.
static int private_pipe(int ends[2]) {
#ifdef __APPLE__
  if (pipe(ends) < 0) return -1;
  fcntl(ends[0], F_SETFD, FD_CLOEXEC);
  fcntl(ends[1], F_SETFD, FD_CLOEXEC);
  return 0;
#else
  return pipe2(ends, O_CLOEXEC);
#endif
}

static uint64_t refuse(struct terminal *t, uint8_t *why, int code, uint8_t what) {
  int32_t number = code;
  memcpy(why, &number, 4);
  why[4] = what;
  if (t != NULL) {
    shut(&t->master);
    shut(&t->event);
    shut(&t->exit);
    free(t);
  }
  return 0;
}

uint64_t itt_start(const uint8_t *spec, size_t spec_len, int32_t cols, int32_t rows, uint16_t door, uint8_t *why,
                   size_t why_len) {
  (void)door;
  if (why_len != 5) return 0;
  if (spec_len < 4 || spec[spec_len - 1] != 0) return refuse(NULL, why, EINVAL, 2);
  struct terminal *t = calloc(1, sizeof *t);
  if (t == NULL) return refuse(NULL, why, ENOMEM, 1);
  t->master = t->event = t->exit = -1;

  char name[128];
  struct winsize size = {.ws_row = (unsigned short)rows, .ws_col = (unsigned short)cols};
  t->master = posix_openpt(O_RDWR | O_NOCTTY | O_CLOEXEC);
  if (t->master < 0 || grantpt(t->master) < 0 || unlockpt(t->master) < 0 || ptsname_r(t->master, name, sizeof name) != 0 ||
      ioctl(t->master, TIOCSWINSZ, &size) < 0 || fcntl(t->master, F_SETFL, O_RDWR | O_NONBLOCK) < 0)
    return refuse(t, why, errno, 1);
#ifdef __linux__
  t->event = epoll_create1(EPOLL_CLOEXEC);
#else
  errno = ENOSYS;
#endif
  if (t->event < 0) return refuse(t, why, errno, 1);

  size_t strings = 0;
  for (size_t i = 0; i < spec_len; i++) strings += spec[i] == 0;
  char **list = strings < 4 || strings > 65536 ? NULL : calloc(strings + 2, sizeof *list);
  struct keeper *k = calloc(1, sizeof *k);
  if (list == NULL || k == NULL) {
    free(list);
    free(k);
    return refuse(t, why, ENOMEM, 1);
  }
  const char *dir = (const char *)spec, *program = dir + strlen(dir) + 1, *next = program + strlen(program) + 1;
  size_t rest = strings - 3, argc = (size_t)strtoul(next, NULL, 10);
  next += strlen(next) + 1;
  if (argc < 1 || argc > rest) argc = rest;
  // The arguments, a NULL, the environment, a NULL.
  for (size_t i = 0; i < rest; i++) {
    list[i < argc ? i : i + 1] = (char *)next;
    next += strlen(next) + 1;
  }

  int code = 0, report[2] = {-1, -1}, ends[2] = {-1, -1};
  if (private_pipe(report) < 0 || private_pipe(ends) < 0) code = errno;
  pid_t pid = -1;
  sigset_t all, before;
  sigfillset(&all);
  // No handler of this process may run in the child before it has put its own back, and the keeper takes no signals.
  pthread_sigmask(SIG_SETMASK, &all, &before);
  // The child opens the terminal by name. Until it has, a read of the master would say that everybody is gone, so nothing
  // reads before the report is in.
  if (code == 0 && (pid = fork()) == 0) become(name, dir, program, list, list + argc + 1, report[1]);
  if (code == 0 && pid < 0) code = errno;
  shut(&report[1]);
  uint8_t failed = 1;
  if (code == 0) {
    // The pipe closes by itself once the program runs. A number in it says why it does not.
    ssize_t got;
    int told = 0;
    do got = read(report[0], &told, sizeof told);
    while (got < 0 && errno == EINTR);
    if (got == (ssize_t)sizeof told) {
      code = told;
      failed = 2;
    }
  }
  if (code == 0) {
    pthread_mutex_init(&k->lock, NULL);
    k->pid = pid;
    k->ended = ends[1];
    pthread_attr_t attr;
    pthread_attr_init(&attr);
    pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
    pthread_attr_setstacksize(&attr, 64 * 1024);
    pthread_t thread;
    code = pthread_create(&thread, &attr, keep, k);
    pthread_attr_destroy(&attr);
    if (code != 0) kill(pid, SIGKILL);
  }
  pthread_sigmask(SIG_SETMASK, &before, NULL);
  free(list);
  shut(&report[0]);
  if (code != 0) {
    if (pid > 0) take_away(pid);
    shut(&ends[0]);
    shut(&ends[1]);
    free(k);
    return refuse(t, why, code, failed);
  }
  t->pid = pid;
  t->keeper = k;
  t->exit = ends[0];
  want(t, 1, 0);
  watch(t, t->exit, 0, 1, 0);
  return (uint64_t)(uintptr_t)t;
}

int32_t itt_event(uint64_t given) { return of(given)->event; }

void itt_rest(uint64_t given) { (void)given; }

int32_t itt_read(uint64_t given, uint8_t *out, size_t out_len) {
  struct terminal *t = of(given);
  if (!t->reads) return -1;
  if (out_len > 1 << 30) out_len = 1 << 30;
  ssize_t got;
  do got = read(t->master, out, out_len);
  while (got < 0 && errno == EINTR);
  if (got > 0) return (int32_t)got;
  if (got < 0 && errno == EAGAIN) return 0;
  // EIO: no process has the terminal open any more. Nobody reads input either.
  want(t, 0, 0);
  return -1;
}

int32_t itt_write(uint64_t given, const uint8_t *in, size_t in_len) {
  struct terminal *t = of(given);
  if (!t->reads) return -1;
  if (in_len > 1 << 30) in_len = 1 << 30;
  ssize_t put;
  do put = write(t->master, in, in_len);
  while (put < 0 && errno == EINTR);
  if (put < 0 && errno != EAGAIN) return -1;
  int32_t taken = put < 0 ? 0 : (int32_t)put;
  want(t, 1, (size_t)taken < in_len);
  return taken;
}

int32_t itt_exited(uint64_t given, uint8_t *code, size_t code_len) {
  struct terminal *t = of(given);
  siginfo_t how;
  memset(&how, 0, sizeof how);
  if (code_len != 4 || waitid(P_PID, (id_t)t->pid, &how, WEXITED | WNOWAIT | WNOHANG) < 0 || how.si_pid == 0) return 0;
  // A program that a signal ended has no code. 1 stands for it.
  int32_t number = how.si_code == CLD_EXITED ? how.si_status : 1;
  memcpy(code, &number, 4);
  if (t->exit >= 0) watch(t, t->exit, 1, 0, 0);
  shut(&t->exit);
  return 1;
}

int32_t itt_resize(uint64_t given, int32_t cols, int32_t rows) {
  struct winsize size = {.ws_row = (unsigned short)rows, .ws_col = (unsigned short)cols};
  return ioctl(of(given)->master, TIOCSWINSZ, &size) < 0 ? errno : 0;
}

uint32_t itt_pid(uint64_t given) { return (uint32_t)of(given)->pid; }

int32_t itt_front(uint64_t given) {
  pid_t group = tcgetpgrp(of(given)->master);
  return group > 0 ? group : 0;
}

void itt_hang_up(uint64_t given) { kill(of(given)->pid, SIGHUP); }

void itt_shut(uint64_t given) {
  struct terminal *t = of(given);
  want(t, 0, 0);
  shut(&t->master);
}

void itt_free(uint64_t given) {
  struct terminal *t = of(given);
  struct keeper *k = t->keeper;
  itt_shut(given);
  shut(&t->event);
  shut(&t->exit);
  pthread_mutex_lock(&k->lock);
  int exited = k->exited;
  if (!exited) {
    k->abandoned = 1;
    kill(k->pid, SIGKILL);
  }
  pthread_mutex_unlock(&k->lock);
  if (exited) {
    take_away(k->pid);
    pthread_mutex_destroy(&k->lock);
    free(k);
  }
  free(t);
}

size_t itt_text(int32_t code, uint8_t *out, size_t out_len) {
  char text[256];
#ifdef __GLIBC__
  // The one of the two that answers with the text, which it may not have put in `text`.
  const char *said = strerror_r(code, text, sizeof text);
#else
  const char *said = strerror_r(code, text, sizeof text) == 0 ? text : "";
#endif
  size_t len = strlen(said);
  if (len > out_len) return 0;
  memcpy(out, said, len);
  return len;
}

int32_t itt_may_run(const uint8_t *path, size_t path_len) {
  return path_len > 0 && path[path_len - 1] == 0 && access((const char *)path, X_OK) == 0;
}

size_t itt_person(uint8_t *out, size_t out_len) {
  struct passwd entry, *found = NULL;
  char text[4096];
  if (getpwuid_r(getuid(), &entry, text, sizeof text, &found) != 0 || found == NULL) return 0;
  size_t shell = strlen(entry.pw_shell) + 1, home = strlen(entry.pw_dir) + 1;
  if (shell + home > out_len) return 0;
  memcpy(out, entry.pw_shell, shell);
  memcpy(out + shell, entry.pw_dir, home);
  return shell + home;
}

void itt_signal(int32_t pid, int32_t number) { kill(pid, number); }

size_t itt_processes(uint8_t *out, size_t out_len) {
  (void)out, (void)out_len;
  return 0;
}

uint64_t itt_since(uint32_t pid) {
  (void)pid;
  return 0;
}

size_t itt_image(uint32_t pid, uint8_t *out, size_t out_len) {
  (void)pid, (void)out, (void)out_len;
  return 0;
}

void itt_terminate(uint32_t pid, uint64_t since) { (void)pid, (void)since; }

size_t itt_registry(int32_t whose, uint8_t *out, size_t out_len) {
  (void)whose, (void)out, (void)out_len;
  return 0;
}
#endif
