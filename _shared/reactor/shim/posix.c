#ifndef _WIN32
#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif
#include "shim.h"

#include <errno.h>
#include <fcntl.h>
#include <netdb.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <pthread.h>
#include <signal.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/types.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <unistd.h>
#ifdef __linux__
#include <sys/syscall.h>
#endif
#ifdef __APPLE__
#include <crt_externs.h>
#define environ (*_NSGetEnviron())
#else
extern char **environ;
#endif

int32_t itr_ignore_sigpipe(void) { return signal(SIGPIPE, SIG_IGN) == SIG_ERR ? -errno : 1; }

int32_t itr_abort_on_close(int64_t handle) {
  int fd = (int)handle;
  struct linger now = {.l_onoff = 1, .l_linger = 0};
  return setsockopt(fd, SOL_SOCKET, SO_LINGER, &now, sizeof now) < 0 ? -errno : 1;
}

static int set(int fd, int level, int name, int value) { return setsockopt(fd, level, name, &value, sizeof value); }

int32_t itr_keepalive(int64_t handle, int32_t idle_s, int32_t every_s, int32_t count) {
  int fd = (int)handle;
#ifdef __APPLE__
  int idle = TCP_KEEPALIVE;
#else
  int idle = TCP_KEEPIDLE;
#endif
  if (set(fd, SOL_SOCKET, SO_KEEPALIVE, 1) < 0 || set(fd, IPPROTO_TCP, idle, idle_s) < 0 ||
      set(fd, IPPROTO_TCP, TCP_KEEPINTVL, every_s) < 0 || set(fd, IPPROTO_TCP, TCP_KEEPCNT, count) < 0)
    return -errno;
  return 1;
}

int32_t itr_unsent_limit(int64_t handle, int32_t bytes) {
  int fd = (int)handle;
#ifdef TCP_NOTSENT_LOWAT
  return set(fd, IPPROTO_TCP, TCP_NOTSENT_LOWAT, bytes) < 0 ? -errno : 1;
#else
  (void)fd;
  (void)bytes;
  return 0;
#endif
}

int32_t itr_peer(int64_t handle, uint8_t *out, size_t out_len) {
  int fd = (int)handle;
  struct sockaddr_storage at;
  socklen_t len = sizeof at;
  if (out_len < 20 || getpeername(fd, (struct sockaddr *)&at, &len) < 0) return 0;
  memset(out, 0, 20);
  if (at.ss_family == AF_INET) {
    const struct sockaddr_in *v4 = (const struct sockaddr_in *)&at;
    out[0] = 4;
    memcpy(out + 1, &v4->sin_port, 2);
    memcpy(out + 4, &v4->sin_addr, 4);
    return 1;
  }
  if (at.ss_family == AF_INET6) {
    const struct sockaddr_in6 *v6 = (const struct sockaddr_in6 *)&at;
    out[0] = 6;
    memcpy(out + 1, &v6->sin6_port, 2);
    memcpy(out + 4, &v6->sin6_addr, 16);
    return 1;
  }
  return 0;
}

int32_t itr_write(int64_t handle, const uint8_t *in, size_t in_len) {
  int fd = (int)handle;
  if (in_len > 1 << 30) in_len = 1 << 30;
  ssize_t put;
  do put = write(fd, in, in_len);
  while (put < 0 && errno == EINTR);
  return put < 0 ? -errno : (int32_t)put;
}

int32_t itr_own_user(int64_t handle) {
#ifdef __linux__
  struct ucred who;
  socklen_t len = sizeof who;
  return getsockopt((int)handle, SOL_SOCKET, SO_PEERCRED, &who, &len) == 0 && who.uid == geteuid();
#else
  uid_t user;
  gid_t group;
  return getpeereid((int)handle, &user, &group) == 0 && user == geteuid();
#endif
}

int32_t itr_local_connect(const uint8_t *path, size_t path_len, const uint8_t *word, size_t word_len) {
  (void)word;
  (void)word_len;
  struct sockaddr_un at = {.sun_family = AF_UNIX};
  if (path_len == 0 || path_len >= sizeof at.sun_path || memchr(path, 0, path_len) != NULL) return -EINVAL;
  memcpy(at.sun_path, path, path_len);
#ifdef __APPLE__
  int fd = socket(AF_UNIX, SOCK_STREAM, 0);
  if (fd < 0) return -errno;
  fcntl(fd, F_SETFD, FD_CLOEXEC);
  fcntl(fd, F_SETFL, O_NONBLOCK);
  set(fd, SOL_SOCKET, SO_NOSIGPIPE, 1);
#else
  int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
  if (fd < 0) return -errno;
#endif
  if (connect(fd, (const struct sockaddr *)&at, sizeof at) == 0) return fd;
  int why = errno;
  close(fd);
  // The server has as many waiting as it lets wait.
  return why == EAGAIN || why == EINPROGRESS ? -ECONNREFUSED : -why;
}

int32_t itr_local_listen(const uint8_t *path, size_t path_len, const uint8_t *word, size_t word_len) {
  (void)path;
  (void)path_len;
  (void)word;
  (void)word_len;
  return -ENOSYS;
}

int32_t itr_console(int32_t which, const uint8_t *word, size_t word_len) {
  (void)which;
  (void)word;
  (void)word_len;
  return -ENOSYS;
}

// A pipe both ends of which stay out of any program this process starts.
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

// Runs `body` on a thread of its own that takes no signals: they belong to whoever watches for them.
static int apart(void *(*body)(void *), void *job, size_t stack) {
  sigset_t all, before;
  sigfillset(&all);
  pthread_sigmask(SIG_SETMASK, &all, &before);
  pthread_attr_t attr;
  pthread_attr_init(&attr);
  pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
  pthread_attr_setstacksize(&attr, stack);
  pthread_t thread;
  int why = pthread_create(&thread, &attr, body, job);
  pthread_attr_destroy(&attr);
  pthread_sigmask(SIG_SETMASK, &before, NULL);
  return why;
}

struct lookup {
  int out;
  char host[256];
};

static void *look_up(void *given) {
  struct lookup *job = given;
  struct addrinfo wanted = {.ai_family = AF_UNSPEC, .ai_socktype = SOCK_STREAM}, *found = NULL;
  if (getaddrinfo(job->host, NULL, &wanted, &found) == 0) {
    int lines = 0;
    for (struct addrinfo *at = found; at != NULL && lines < 32; at = at->ai_next) {
      uint8_t line[18] = {0};
      if (at->ai_family == AF_INET) {
        line[0] = 4;
        memcpy(line + 2, &((struct sockaddr_in *)at->ai_addr)->sin_addr, 4);
      } else if (at->ai_family == AF_INET6) {
        line[0] = 6;
        memcpy(line + 2, &((struct sockaddr_in6 *)at->ai_addr)->sin6_addr, 16);
      } else {
        continue;
      }
      // 32 lines fit a pipe's buffer, so this never waits for the reader, who may have gone.
      if (itr_write(job->out, line, sizeof line) != (int32_t)sizeof line) break;
      lines++;
    }
    freeaddrinfo(found);
  }
  close(job->out);
  free(job);
  return NULL;
}

int32_t itr_lookup(const uint8_t *host, size_t host_len, const uint8_t *word, size_t word_len) {
  (void)word;
  (void)word_len;
  if (host_len == 0 || host_len > 255 || memchr(host, 0, host_len) != NULL) return -EINVAL;
  struct lookup *job = calloc(1, sizeof *job);
  if (job == NULL) return -ENOMEM;
  memcpy(job->host, host, host_len);
  int ends[2];
  if (private_pipe(ends) < 0) {
    int why = errno;
    free(job);
    return -why;
  }
  fcntl(ends[0], F_SETFL, O_NONBLOCK);
  job->out = ends[1];
  int why = apart(look_up, job, 512 * 1024);
  if (why != 0) {
    close(ends[0]);
    close(ends[1]);
    free(job);
    return -why;
  }
  return ends[0];
}

static void shut(int fd) {
  if (fd >= 0) close(fd);
}

// In the child, between fork and exec: only calls that are safe there.
static void become(const char *dir, char **argv, char **envp, const int std[3], int report) {
  // Descriptors moved onto 0, 1 and 2 must not be overwritten on the way, so all of them first go above.
  int high[3] = {-1, -1, -1};
  for (int i = 0; i < 3; i++)
    if (std[i] >= 0) high[i] = fcntl(std[i], F_DUPFD_CLOEXEC, 3);
  int safe = fcntl(report, F_DUPFD_CLOEXEC, 3);
  for (int i = 0; i < 3; i++) {
    int from = high[i];
    if (from < 0) from = open("/dev/null", i == 0 ? O_RDONLY : O_WRONLY);
    if (from < 0 || dup2(from, i) < 0) goto failed;
  }
  setpgid(0, 0);
  // Whatever this process ignores or holds back is its own affair.
  struct sigaction plain;
  memset(&plain, 0, sizeof plain);
  plain.sa_handler = SIG_DFL;
  for (int s = 1; s < 32; s++)
    if (s != SIGKILL && s != SIGSTOP) sigaction(s, &plain, NULL);
  sigset_t none;
  sigemptyset(&none);
  sigprocmask(SIG_SETMASK, &none, NULL);
  if (dir[0] != 0 && chdir(dir) < 0) goto failed;
  if (envp != NULL) environ = envp;
  execvp(argv[0], argv);
failed:;
  int why = errno;
  ssize_t told = write(safe, &why, sizeof why);
  (void)told;
  _exit(127);
}

struct waiter {
  pid_t pid;
  int out;
};

static void *wait_for(void *given) {
  struct waiter *job = given;
  siginfo_t how;
  // It only looks: the child stays there for `itr_reap`.
  while (waitid(P_PID, (id_t)job->pid, &how, WEXITED | WNOWAIT) < 0 && errno == EINTR) {
  }
  close(job->out);
  free(job);
  return NULL;
}

// A descriptor that becomes readable when `pid` ends, for a system that has none of its own.
static int waiting_pipe(pid_t pid) {
  struct waiter *job = calloc(1, sizeof *job);
  if (job == NULL) return -1;
  int ends[2];
  if (private_pipe(ends) < 0) {
    free(job);
    return -1;
  }
  job->pid = pid;
  job->out = ends[1];
  if (apart(wait_for, job, 64 * 1024) != 0) {
    close(ends[0]);
    close(ends[1]);
    free(job);
    return -1;
  }
  return ends[0];
}

int32_t itr_spawn(const uint8_t *spec, size_t spec_len, int32_t pipes, const uint8_t *word, size_t word_len, uint8_t *ways,
                  size_t ways_len) {
  (void)word;
  (void)word_len;
  if (ways_len != 16 || spec_len < 4 || spec[spec_len - 1] != 0) return -EINVAL;
  // Strings of `spec`, by where they begin.
  size_t strings = 0;
  for (size_t i = 0; i < spec_len; i++) strings += spec[i] == 0;
  if (strings < 3 || strings > 65536) return -EINVAL;
  char **list = calloc(strings + 2, sizeof *list);
  if (list == NULL) return -ENOMEM;
  const char *dir = (const char *)spec, *next = dir + strlen(dir) + 1;
  long argc = strtol(next, NULL, 10);
  next += strlen(next) + 1;
  size_t rest = strings - 2;
  if (argc < 1 || (size_t)argc > rest) {
    free(list);
    return -EINVAL;
  }
  // The arguments, a NULL, the environment, a NULL.
  char **argv = list, **envp = rest > (size_t)argc ? list + argc + 1 : NULL;
  for (size_t i = 0; i < rest; i++) {
    list[i < (size_t)argc ? i : i + 1] = (char *)next;
    next += strlen(next) + 1;
  }

  int ends[3][2] = {{-1, -1}, {-1, -1}, {-1, -1}}, report[2] = {-1, -1};
  int why = 0;
  for (int i = 0; i < 3 && why == 0; i++)
    if (pipes & (1 << i) && private_pipe(ends[i]) < 0) why = errno;
  if (why == 0 && private_pipe(report) < 0) why = errno;
  pid_t pid = -1;
  if (why == 0) {
    int std[3] = {ends[0][0], ends[1][1], ends[2][1]};
    // No handler of this process may run in the child before it has put its own back.
    sigset_t all, before;
    sigfillset(&all);
    pthread_sigmask(SIG_SETMASK, &all, &before);
    pid = fork();
    if (pid == 0) become(dir, argv, envp, std, report[1]);
    if (pid < 0) why = errno;
    pthread_sigmask(SIG_SETMASK, &before, NULL);
  }
  free(list);
  shut(ends[0][0]);
  shut(ends[1][1]);
  shut(ends[2][1]);
  shut(report[1]);
  if (why == 0) {
    // The pipe closes by itself once the program runs. A number in it says why it does not.
    ssize_t got;
    int failed = 0;
    do got = read(report[0], &failed, sizeof failed);
    while (got < 0 && errno == EINTR);
    if (got == (ssize_t)sizeof failed) {
      why = failed;
      while (waitpid(pid, NULL, 0) < 0 && errno == EINTR) {
      }
    }
  }
  shut(report[0]);
  int32_t kept[4] = {ends[0][1], ends[1][0], ends[2][0], -1};
  if (why != 0) {
    for (int i = 0; i < 3; i++) shut(kept[i]);
    return -why;
  }
  for (int i = 0; i < 3; i++)
    if (kept[i] >= 0) fcntl(kept[i], F_SETFL, O_NONBLOCK);
#ifdef SYS_pidfd_open
  kept[3] = (int32_t)syscall(SYS_pidfd_open, pid, 0);
#endif
  if (kept[3] < 0) kept[3] = waiting_pipe(pid);
  memcpy(ways, kept, sizeof kept);
  return pid;
}

int32_t itr_reap(int32_t pid, uint8_t *status, size_t status_len) {
  if (status_len != 4) return -EINVAL;
  int how;
  pid_t got;
  do got = waitpid(pid, &how, WNOHANG);
  while (got < 0 && errno == EINTR);
  if (got < 0) return -errno;
  if (got == 0) return 0;
  int32_t number = WIFSIGNALED(how) ? WTERMSIG(how) : WEXITSTATUS(how);
  memcpy(status, &number, sizeof number);
  return WIFSIGNALED(how) ? 2 : 1;
}

int32_t itr_kill(int32_t pid, int32_t signal, int32_t group) {
  if (pid <= 1) return -EINVAL;
  return kill(group ? -pid : pid, signal) < 0 ? -errno : 1;
}
#endif
