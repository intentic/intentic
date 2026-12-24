// Starting the program again in its own place (cast.nvenc.reexec_with_wsl_libs).
#ifndef _WIN32
#include <errno.h>
#include <signal.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include "nvenc.h"

extern char **environ;

// The strings of `text`, each ended by a NUL, after `first` places left empty and with `last` places and a NULL after them.
static char **split(const uint8_t *text, size_t size, size_t last, size_t *count) {
  *count = 0;
  if (size != 0 && (text == NULL || text[size - 1] != 0)) return NULL;
  for (size_t i = 0; i < size; i++) *count += text[i] == 0;
  char **list = calloc(*count + last + 1, sizeof(char *));
  if (list == NULL) return NULL;
  for (size_t i = 0, n = 0; i < size; i += strlen((const char *)text + i) + 1) list[n++] = (char *)text + i;
  return list;
}

// Whether `a` and `b` ("NAME=value") are of one name.
static int same_name(const char *a, const char *b) {
  size_t length = strcspn(a, "=");
  return strncmp(a, b, length) == 0 && b[length] == '=';
}

int32_t itn_exec(const uint8_t *exe, size_t exe_size, const uint8_t *args, size_t args_size, const uint8_t *env,
                 size_t env_size, uint8_t *why, size_t why_size) {
  int failed = EINVAL;
  size_t given = 0, over = 0, inherited = 0;
  while (environ != NULL && environ[inherited] != NULL) inherited++;
  char **argv = split(args, args_size, 0, &given);
  char **envp = split(env, env_size, inherited, &over);
  if (argv != NULL && envp != NULL && given != 0 && exe != NULL && exe_size != 0 && exe[exe_size - 1] == 0) {
    size_t n = over;
    for (size_t i = 0; i < inherited; i++) {
      int replaced = 0;
      for (size_t k = 0; k < over; k++) replaced |= same_name(envp[k], environ[i]);
      if (!replaced) envp[n++] = environ[i];
    }
    // As a program is started: nothing blocked, and SIGPIPE ends it unless it says otherwise.
    sigset_t none, before;
    sigemptyset(&none);
    sigprocmask(SIG_SETMASK, &none, &before);
    void (*pipe_before)(int) = signal(SIGPIPE, SIG_DFL);
    execve((const char *)exe, argv, envp);
    failed = errno;
    signal(SIGPIPE, pipe_before);
    sigprocmask(SIG_SETMASK, &before, NULL);
  }
  free(argv);
  free(envp);
  if (why != NULL && why_size != 0) {
    memset(why, 0, why_size);
    strncpy((char *)why, strerror(failed), why_size - 1);
  }
  return failed;
}
#else
#include "nvenc.h"

// Linux in Windows is Linux: nothing here has to start again.
int32_t itn_exec(const uint8_t *exe, size_t exe_size, const uint8_t *args, size_t args_size, const uint8_t *env,
                 size_t env_size, uint8_t *why, size_t why_size) {
  (void)exe, (void)exe_size, (void)args, (void)args_size, (void)env, (void)env_size;
  if (why_size != 0) why[0] = 0;
  return -1;
}
#endif
