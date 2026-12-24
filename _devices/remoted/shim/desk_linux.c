#define _GNU_SOURCE
#include "desk_linux.h"

#include <errno.h>
#include <fcntl.h>
#include <malloc.h>
#include <poll.h>
#include <signal.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

extern char **environ;

enum { PATH_BYTES = 4096 };

// A NUL-terminated copy; -EINVAL for one that has a NUL inside, -ENAMETOOLONG for one that does not fit.
static int path_of(char out[PATH_BYTES], const uint8_t *path, size_t len) {
  if (len == 0 || memchr(path, 0, len) != NULL) return -EINVAL;
  if (len >= PATH_BYTES) return -ENAMETOOLONG;
  memcpy(out, path, len);
  out[len] = 0;
  return 0;
}

uint32_t itr_desk_uid(void) { return (uint32_t)geteuid(); }

void itr_desk_give_back(void) {
#ifdef __GLIBC__
  malloc_trim(0);
#endif
}

int64_t itr_desk_owner(const uint8_t *path, size_t path_len) {
  char name[PATH_BYTES];
  struct stat is;
  int why = path_of(name, path, path_len);
  if (why != 0) return why;
  return stat(name, &is) == 0 ? (int64_t)is.st_uid : -errno;
}

int32_t itr_desk_folder(const uint8_t *path, size_t path_len) {
  char name[PATH_BYTES];
  int why = path_of(name, path, path_len);
  if (why != 0) return why;
  for (char *at = strchr(name + 1, '/'); at != NULL; at = strchr(at + 1, '/')) {
    *at = 0;
    int made = mkdir(name, 0700);
    why = errno;
    *at = '/';
    if (made != 0 && why != EEXIST) return -why;
  }
  if (mkdir(name, 0700) != 0 && errno != EEXIST) return -errno;
  int fd = open(name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (fd < 0) return -errno;
  struct stat is;
  int32_t said = 0;
  if (fstat(fd, &is) != 0) said = -errno;
  else if (is.st_uid != geteuid()) said = 1;
  else if (fchmod(fd, 0700) != 0) said = -errno;
  close(fd);
  return said;
}

static size_t count_of(const uint8_t *list, size_t len) {
  size_t n = 0;
  for (size_t i = 0; i < len; i++) n += list[i] == 0;
  return n;
}

// The strings of `list`, which ends in a NUL when it is not empty, as pointers into it from `out` on.
static size_t strings_of(char **out, const uint8_t *list, size_t len) {
  size_t n = 0;
  for (size_t at = 0; at < len; at += strlen((const char *)list + at) + 1) out[n++] = (char *)(uintptr_t)(list + at);
  return n;
}

// Whether `entry` (`NAME=value`) is of the name `change` (`NAME=value`, or `NAME` alone) is about.
static int is_of(const char *entry, const char *change) {
  size_t len = strcspn(change, "=");
  return strncmp(entry, change, len) == 0 && entry[len] == '=';
}

// What the child does before it is the program: only calls that are safe while other threads held their locks as it forked.
static _Noreturn void become(char **argv, char **envp, const char *folder, int in, int log, int own_group, pid_t parent,
                             int tell) {
  signal(SIGPIPE, SIG_DFL);
  sigset_t none;
  sigemptyset(&none);
  sigprocmask(SIG_SETMASK, &none, NULL);
  if (own_group) setsid();
  int failed = prctl(PR_SET_PDEATHSIG, SIGTERM) != 0;
  // It asks to be told of an end that may have come already.
  if (getppid() != parent) _exit(127);
  failed = failed || dup2(in, 0) < 0 || dup2(in, 1) < 0 || dup2(log, 2) < 0 || (folder[0] != 0 && chdir(folder) != 0);
  if (!failed) execve(argv[0], argv, envp);
  int why = errno;
  ssize_t told = write(tell, &why, sizeof why);
  (void)told;
  _exit(127);
}

int64_t itr_desk_start(const uint8_t *args, size_t args_len, const uint8_t *env, size_t env_len, const uint8_t *folder,
                       size_t folder_len, const uint8_t *log, size_t log_len, int32_t own_group) {
  char where[PATH_BYTES] = "", log_name[PATH_BYTES];
  if (args_len == 0 || args[args_len - 1] != 0 || (env_len > 0 && env[env_len - 1] != 0)) return -EINVAL;
  int why = folder_len == 0 ? 0 : path_of(where, folder, folder_len);
  if (why == 0) why = path_of(log_name, log, log_len);
  if (why != 0) return why;
  size_t inherited = 0, changes = count_of(env, env_len);
  while (environ != NULL && environ[inherited] != NULL) inherited++;
  char **argv = calloc(count_of(args, args_len) + 1, sizeof *argv);
  char **envp = calloc(inherited + changes + 1, sizeof *envp), **changed = calloc(changes + 1, sizeof *changed);
  int in = -1, out = -1, tell[2] = {-1, -1};
  int64_t said = -ENOMEM;
  if (argv == NULL || envp == NULL || changed == NULL) goto done;
  strings_of(argv, args, args_len);
  strings_of(changed, env, env_len);
  size_t kept = 0;
  for (size_t i = 0; i < inherited; i++) {
    int is_kept = 1;
    for (size_t c = 0; c < changes; c++) is_kept = is_kept && !is_of(environ[i], changed[c]);
    if (is_kept) envp[kept++] = environ[i];
  }
  for (size_t c = 0; c < changes; c++)
    if (strchr(changed[c], '=') != NULL) envp[kept++] = changed[c];
  in = open("/dev/null", O_RDWR | O_CLOEXEC);
  // A log is a new file, whatever was there: what a link leads to is not this program's to empty.
  if (in >= 0 && (unlink(log_name) == 0 || errno == ENOENT)) out = open(log_name, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
  if (in < 0 || out < 0 || pipe2(tell, O_CLOEXEC) != 0) {
    said = -errno;
    goto done;
  }
  pid_t parent = getpid(), child = fork();
  if (child == 0) become(argv, envp, where, in, out, own_group != 0, parent, tell[1]);
  if (child < 0) {
    said = -errno;
    goto done;
  }
  close(tell[1]);
  tell[1] = -1;
  ssize_t n;
  do n = read(tell[0], &why, sizeof why);
  while (n < 0 && errno == EINTR);
  said = child;
  // Its end of the pipe closes with nothing in it as it becomes the program.
  if (n == sizeof why) {
    while (waitpid(child, NULL, 0) < 0 && errno == EINTR) continue;
    said = -why;
  }
done:
  if (in >= 0) close(in);
  if (out >= 0) close(out);
  if (tell[0] >= 0) close(tell[0]);
  if (tell[1] >= 0) close(tell[1]);
  free(argv);
  free(envp);
  free(changed);
  return said;
}

static uint64_t now_ms(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return (uint64_t)t.tv_sec * 1000 + (uint64_t)t.tv_nsec / 1000000;
}

// How the child ended, as the header has it; -1 while it runs. It is left to be told of again.
static int64_t end_of(int32_t pid) {
  siginfo_t is = {0};
  int done;
  do done = waitid(P_PID, (id_t)pid, &is, WEXITED | WNOHANG | WNOWAIT);
  while (done != 0 && errno == EINTR);
  if (done != 0) return ITR_DESK_LOST;
  if (is.si_pid == 0) return -1;
  if (is.si_code == CLD_EXITED) return is.si_status & 0xff;
  return (is.si_code == CLD_DUMPED ? 512 : 256) + is.si_status;
}

int64_t itr_desk_wait(int32_t pid, uint32_t ms) {
  int64_t said = end_of(pid);
  if (said != -1 || ms == 0) return said;
  uint64_t until = now_ms() + ms;
  // Without one, before Linux 5.3, its end is looked for every 20 ms.
  int watch = (int)syscall(434 /* pidfd_open */, pid, 0u);
  for (uint64_t now = now_ms(); said == -1 && now < until; now = now_ms()) {
    uint64_t left = until - now;
    struct pollfd ends = {.fd = watch, .events = POLLIN};
    poll(&ends, watch < 0 ? 0 : 1, (int)(watch < 0 && left > 20 ? 20 : left));
    said = end_of(pid);
  }
  if (watch >= 0) close(watch);
  return said;
}

void itr_desk_forget(int32_t pid) {
  while (waitpid(pid, NULL, 0) < 0 && errno == EINTR) continue;
}

void itr_desk_signal(int32_t pid, int32_t signal, int32_t group) {
  if (pid > 1) kill(group != 0 ? -pid : pid, signal);
}
