// measure <runs> <input file> <program> [arguments]: how long the program takes from fork to exit, over that many runs, and
// what it held at its largest, read as it exits (getrusage would count what this process held when it forked). One line:
// median ms, fastest ms, peak resident kB, anonymous kB at the end.
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ptrace.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

static double now_ms(void) {
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    return (double)now.tv_sec * 1e3 + (double)now.tv_nsec / 1e6;
}

static int ascending(const void *a, const void *b) {
    const double left = *(const double *)a, right = *(const double *)b;
    return left < right ? -1 : left > right;
}

static pid_t start(char **argv, const char *input, int traced) {
    const pid_t pid = fork();
    if (pid == 0) {
        dup2(open(input, O_RDONLY), STDIN_FILENO);
        dup2(open("/dev/null", O_WRONLY), STDOUT_FILENO);
        if (traced) {
            ptrace(PTRACE_TRACEME, 0, NULL, NULL);
            raise(SIGSTOP);
        }
        execvp(argv[0], argv);
        _exit(127);
    }
    return pid;
}

static long status_kb(pid_t pid, const char *field) {
    char path[64], line[256];
    snprintf(path, sizeof path, "/proc/%d/status", pid);
    FILE *file = fopen(path, "r");
    long found = 0;
    while (file != NULL && fgets(line, sizeof line, file) != NULL) {
        if (strncmp(line, field, strlen(field)) == 0) {
            found = strtol(line + strlen(field) + 1, NULL, 10);
        }
    }
    if (file != NULL) {
        fclose(file);
    }
    return found;
}

int main(int argc, char **argv) {
    const int runs = argc > 3 ? atoi(argv[1]) : 0;
    double *took = calloc((size_t)(runs > 0 ? runs : 1), sizeof *took);
    if (runs < 1 || took == NULL) {
        fputs("measure <runs> <input file> <program> [arguments]\n", stderr);
        return 2;
    }
    int status = 0;
    for (int run = 0; run < runs; run++) {
        const double from = now_ms();
        waitpid(start(argv + 3, argv[2], 0), &status, 0);
        took[run] = now_ms() - from;
        if (!WIFEXITED(status) || WEXITSTATUS(status) != 0) {
            fprintf(stderr, "%s ended with %d\n", argv[3], status);
            return 1;
        }
    }
    qsort(took, (size_t)runs, sizeof *took, ascending);

    long peak = 0, anonymous = 0;
    const pid_t pid = start(argv + 3, argv[2], 1);
    waitpid(pid, &status, 0);
    ptrace(PTRACE_SETOPTIONS, pid, NULL, PTRACE_O_TRACEEXIT);
    ptrace(PTRACE_CONT, pid, NULL, NULL);
    while (waitpid(pid, &status, 0) == pid && WIFSTOPPED(status)) {
        const int signal = WSTOPSIG(status);
        if (status >> 8 == (SIGTRAP | (PTRACE_EVENT_EXIT << 8))) {
            peak = status_kb(pid, "VmHWM");
            anonymous = status_kb(pid, "RssAnon");
        }
        ptrace(PTRACE_CONT, pid, NULL, (void *)(long)(signal == SIGTRAP ? 0 : signal));
    }
    printf("%.3f %.3f %ld %ld\n", took[runs / 2], took[0], peak, anonymous);
    return 0;
}
