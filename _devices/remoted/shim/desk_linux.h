// The programs of a virtual desktop: the X server and the session, which end with remoted however it ends.
#ifndef INTENTIC_REMOTED_DESK_H
#define INTENTIC_REMOTED_DESK_H

#include <stddef.h>
#include <stdint.h>

// The user remoted runs as.
uint32_t itr_desk_uid(void);

// Gives the system back what malloc keeps of what was freed.
void itr_desk_give_back(void);

// Whose the file at `path` is, or -errno.
int64_t itr_desk_owner(const uint8_t *path, size_t path_len);

// Makes `path` a folder of this user's alone (0700), and those it is in where they are missing. 0; 1 when it is somebody
// else's; or -errno. A link in its place is refused: anybody may put one in /tmp.
int32_t itr_desk_folder(const uint8_t *path, size_t path_len);

// Starts `args` (the first is the program's file), each ending in a NUL, with this program's environment changed as `env`
// says: `NAME=value` sets, `NAME` alone removes. `folder` is where it runs, `log` the new file its stderr goes to; its stdin
// and stdout are /dev/null. With `own_group` it leads a session of its own. The kernel sends it SIGTERM when the thread that
// called this ends, so that has to be a thread as long-lived as the program may be. Its process id, or -errno.
int64_t itr_desk_start(const uint8_t *args, size_t args_len, const uint8_t *env, size_t env_len, const uint8_t *folder,
                       size_t folder_len, const uint8_t *log, size_t log_len, int32_t own_group);

// Waits up to `ms` for the child `pid` to end. -1 while it runs, else its exit code, 256 and the signal that ended it, 512 and
// the signal when it left a core, or ITR_DESK_LOST. Its number is nobody else's until itr_desk_forget.
#define ITR_DESK_LOST 1024
int64_t itr_desk_wait(int32_t pid, uint32_t ms);

// Waits for the child to end and lets its number go.
void itr_desk_forget(int32_t pid);

// Signals the child `pid`, or with `group` its whole process group.
void itr_desk_signal(int32_t pid, int32_t signal, int32_t group);

#endif
