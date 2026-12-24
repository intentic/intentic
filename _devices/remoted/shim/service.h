// What the lock screen and admin prompts service asks of Windows and Blood has no call for. Each function does one thing
// and answers 0 or the system's error number, unless it says otherwise; what is asked for, in what order, and what is made
// of an answer is Blood's. Windows alone.
//
// Text goes in as UTF-16 with its NUL and how many units that is, and none of it (NULL to the system) is 0 units. Text comes
// out without a NUL, `used` saying how many units there are; one that does not fit is ERROR_INSUFFICIENT_BUFFER.
#ifndef INTENTIC_REMOTED_SERVICE_H
#define INTENTIC_REMOTED_SERVICE_H

#include <stddef.h>
#include <stdint.h>

#define ITR_TEXT(name) const uint16_t *name, size_t name##_units
#define ITR_ROOM(name) uint16_t *name, size_t name##_units, uint32_t *used

// port_windows.c: one completion port, on which an event loop is told everything it waits for. A port, its pipes and the
// loop belong to one thread; only `itr_port_post` may be called from others.
enum { ITR_READ = 1, ITR_WROTE, ITR_JOINED, ITR_ENDED, ITR_WORD = 16 };
struct itr_told {
  // The key the pipe, the process or the word was given.
  uint64_t key;
  // One of the above; words of the caller's own are ITR_WORD and up.
  uint32_t what;
  uint32_t bytes;
  // The system's error number: what was begun failed, and a pipe has ended.
  uint32_t code;
  uint32_t unused;
};
uint32_t itr_port_open(uint64_t *port);
void itr_port_close(uint64_t port);
// 1 once something was told, 0 when `ms` passed first.
int32_t itr_port_wait(uint64_t port, uint32_t ms, struct itr_told *told);
uint32_t itr_port_post(uint64_t port, uint64_t key, uint32_t what);
// How many CPUs the computer has, as Blood counts them for its threads.
uint32_t itr_cpus(void);

// Tells ITR_ENDED once the process has ended. `itr_unfollow` goes before the process's handle is closed.
uint32_t itr_follow(uint64_t port, uint64_t process, uint64_t key, uint64_t *follower);
void itr_unfollow(uint64_t follower);

// A server's end of the named pipe `name`, whose access list is `sddl`; it takes nobody from another computer. `first`: fail
// when the name is taken, by a process that squats it. `itr_pipe_accept` begins the wait for a client, told as ITR_JOINED.
uint32_t itr_pipe_serve(uint64_t port, uint64_t key, ITR_TEXT(name), ITR_TEXT(sddl), int32_t first, uint64_t *pipe);
uint32_t itr_pipe_accept(uint64_t pipe);
// The client's end. The server learns who called and cannot act as this process.
uint32_t itr_pipe_join(uint64_t port, uint64_t key, ITR_TEXT(name), uint64_t *pipe);
// Whether a server's end of `name` is free, waiting for one that long.
uint32_t itr_pipe_free_within(ITR_TEXT(name), uint32_t ms);
// A pipe between this process and one it starts: `child` is the other's end, which it inherits, to be closed here once it
// runs. `name` is a new one nobody could know, and `sddl` names this process's user alone.
uint32_t itr_pipe_to_child(uint64_t port, uint64_t key, ITR_TEXT(name), ITR_TEXT(sddl), int32_t child_reads, uint64_t *pipe,
                           uint64_t *child);
// Begins a read, told as ITR_READ with how many bytes came; `itr_pipe_taken` copies them out before the next one begins.
uint32_t itr_pipe_read(uint64_t pipe);
void itr_pipe_taken(uint64_t pipe, uint8_t *out, size_t out_len);
// Begins a write of at most ITR_PIPE_BYTES, told as ITR_WROTE with how many went. One at a time.
#define ITR_PIPE_BYTES 65536
uint32_t itr_pipe_write(uint64_t pipe, const uint8_t *bytes, size_t len);
// The process at the other end, and who owns the pipe: who made its server's end.
uint32_t itr_pipe_peer(uint64_t pipe, uint32_t *pid);
uint32_t itr_pipe_owner(uint64_t pipe, ITR_ROOM(sid));
// Nothing more is told of it. A client that has not read what was sent never will.
void itr_pipe_close(uint64_t pipe);

// rights_windows.c: tokens, access lists, and the folder and policy of the service.
#define ITR_TOKEN_ADJUST 1
uint32_t itr_token_own(int32_t adjust, uint64_t *token);
uint32_t itr_token_enable(uint64_t token, ITR_TEXT(privilege));
uint32_t itr_token_of_session(uint32_t session, uint64_t *token);
// 1 no UAC split, 2 the elevated half of one, 3 the limited half.
uint32_t itr_token_elevation(uint64_t token, uint32_t *kind);
uint32_t itr_token_linked(uint64_t token, uint64_t *linked);
uint32_t itr_token_is_elevated(uint64_t token, uint32_t *is);
uint32_t itr_token_is_administrator(uint64_t token, uint32_t *is);
uint32_t itr_token_primary(uint64_t token, uint64_t *primary);
uint32_t itr_token_session(uint64_t token, uint32_t *session);
uint32_t itr_token_move(uint64_t token, uint32_t session);
uint32_t itr_token_user(uint64_t token, ITR_ROOM(sid));
// The person's and the system's variables for a token, as an environment block with its last NUL.
uint32_t itr_token_environment(uint64_t token, ITR_ROOM(block));

uint32_t itr_owner_of_file(ITR_TEXT(path), ITR_ROOM(sid));
uint32_t itr_set_acl(ITR_TEXT(path), ITR_TEXT(sddl));
// 1 for a folder that is one itself, not a link to another.
int32_t itr_is_real_folder(ITR_TEXT(path));
uint32_t itr_make_folder(ITR_TEXT(path), ITR_TEXT(sddl));
// Writes a new file whose access list is `sddl` from the moment there is one. A file already there is an error.
uint32_t itr_write_new(ITR_TEXT(path), ITR_TEXT(sddl), const uint8_t *bytes, size_t len);
// 0 %ProgramData%, 1 the Windows folder, 2 its system folder, 3 Program Files: where Windows has them, whatever this
// process's environment says.
uint32_t itr_known_folder(uint32_t which, ITR_ROOM(path));
// Where a file or a folder really is, every link on the way followed, as `\\?\` and the full path.
uint32_t itr_real_path(ITR_TEXT(path), ITR_ROOM(real));
uint32_t itr_copy_file(ITR_TEXT(from), ITR_TEXT(to));
// 1 once the folder is gone from the one it is in, waiting for that so long.
int32_t itr_is_gone_within(ITR_TEXT(folder), ITR_TEXT(parent), uint32_t ms);

// SoftwareSASGeneration. `is_set` 0 is no value, which `value` then is not.
uint32_t itr_sas_policy(uint32_t *is_set, uint32_t *value);
uint32_t itr_set_sas_policy(uint32_t is_set, uint32_t value);
// Sends Ctrl+Alt+Del to the console's session, as a service may when the policy allows it.
uint32_t itr_send_sas(void);

// run_windows.c: processes and the desktop.
// This process's own file, and the folder it runs in.
uint32_t itr_own_program(ITR_ROOM(path));
uint32_t itr_own_folder(ITR_ROOM(path));
// Starts a program with a token, on its session's desktop, with no console and not yet running. It inherits `given`'s last
// three handles, its stdin, stdout and stderr, and nothing else. `given`: the token and those three. `made`: the process,
// its thread, its number. `may` is the process's own access list.
#define ITR_AWAY_FROM_JOB 1
uint32_t itr_start_as(const uint64_t *given, size_t given_len, ITR_TEXT(program), ITR_TEXT(line), ITR_TEXT(environment),
                      ITR_TEXT(folder), ITR_TEXT(may), uint32_t flags, uint64_t *made, size_t made_len);
// Starts a program with no window and this process's rights that outlives it, and forgets it.
uint32_t itr_start_apart(ITR_TEXT(program), ITR_TEXT(line), ITR_TEXT(folder));
uint32_t itr_resume(uint64_t thread);
uint32_t itr_end(uint64_t process);
// 1 once the process has ended, waiting for it that long.
int32_t itr_has_ended(uint64_t process, uint32_t ms);
uint32_t itr_exit_code(uint64_t process, uint32_t *code);
// A job, which with `ends_with_it` ends its processes when its last handle is closed, though they may ask to break away.
uint32_t itr_job(int32_t ends_with_it, uint64_t *job);
uint32_t itr_job_take(uint64_t job, uint64_t process);
uint32_t itr_job_end(uint64_t job);
// NUL, opened to read, for a program to inherit.
uint32_t itr_nothing(uint64_t *handle);
void itr_close(uint64_t handle);
uint32_t itr_session_of(uint32_t pid, uint32_t *session);
// The session on the computer's screen, 0xffffffff while there is none.
uint32_t itr_console_session(void);
// Ends this process with 0 once its stdin does.
uint32_t itr_leave_with_stdin(void);
// Has every switch of the desktop that takes input told as the word `what`.
uint32_t itr_follow_desktop(uint64_t port, uint64_t key, uint32_t what);
uint32_t itr_desktop_name(ITR_ROOM(name));

// scm_windows.c: the service manager's side, then the service's own.
uint32_t itr_scm_open(int32_t to_change, uint64_t *manager);
uint32_t itr_scm_service(uint64_t manager, ITR_TEXT(name), int32_t to_change, uint64_t *service);
void itr_scm_close(uint64_t handle);
// SERVICE_STOPPED 1, SERVICE_START_PENDING 2, SERVICE_STOP_PENDING 3, SERVICE_RUNNING 4, and others.
uint32_t itr_scm_state(uint64_t service, uint32_t *state);
// Waits for what `mask` names of the service (or of the manager, for one removed): 0 told, with the state then, 1 the time
// passed, 2 the manager would not take the ask.
uint32_t itr_scm_told(uint64_t handle, uint32_t mask, uint32_t ms, uint32_t *state);
uint32_t itr_scm_create(uint64_t manager, ITR_TEXT(name), ITR_TEXT(display), ITR_TEXT(command), uint64_t *service);
uint32_t itr_scm_update(uint64_t service, ITR_TEXT(display), ITR_TEXT(command));
// What the service says it does, and that it is started again after a crash.
uint32_t itr_scm_describe(uint64_t service, ITR_TEXT(description));
uint32_t itr_scm_start(uint64_t service);
uint32_t itr_scm_stop(uint64_t service);
uint32_t itr_scm_delete(uint64_t service);

// Has the service manager run this process as the service `name`. Its stop and each change of session are told as the words
// `stop` and `session`. Answers once the manager has begun the service.
uint32_t itr_service_begin(uint64_t port, uint64_t key, uint32_t stop, uint32_t session, ITR_TEXT(name));
void itr_service_runs(void);
void itr_service_over(uint32_t exit);

#endif
