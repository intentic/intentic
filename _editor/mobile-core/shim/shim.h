// The C surface the Blood core sees: the JVM (jni.c), SQLite (sqlite.c), Oniguruma (onig.c) and the grammars built into
// the library. Every buffer comes with its length and every length is checked here, so a wrong one in
// Blood is a refusal and never a stray read.
#ifndef INTENTIC_MOBILE_SHIM_H
#define INTENTIC_MOBILE_SHIM_H
#include <stddef.h>
#include <stdint.h>

// ---- jni.c. A `JNIEnv *` and every Java reference cross as 64-bit integers.

// Gives dev.intentic.app.core.Core its native functions, as the library loads: `vm` is the JavaVM. The JNI version it needs, or -1 with
// an exception pending where the class has not all of them.
int32_t itm_jni_load(uint64_t vm);
// The UTF-8 length of a Java string, written to `out` where it fits; -1 for null or a string the JVM would not read. A
// lone surrogate becomes U+FFFD.
int64_t itm_jni_text(uint64_t env, uint64_t string, uint8_t *out, size_t out_len);
// A Java string of UTF-8 text, or 0 with an exception pending.
uint64_t itm_jni_string(uint64_t env, const uint8_t *text, size_t text_len);
// A row for a list: its text into `out[0]`, and the answer an int array of `kind` followed by the spans. 0 when the JVM
// refused any of it.
uint64_t itm_jni_row(uint64_t env, uint64_t out, const uint8_t *text, size_t text_len, int32_t kind,
                     const int32_t *spans, size_t spans_len);
// Throws java.lang.IllegalStateException with `message`.
void itm_jni_throw(uint64_t env, const uint8_t *message, size_t message_len);
// Keeps `listener` and starts the one thread that calls its onEvent(String). 1, or 0 when the JVM or the system refused.
int32_t itm_events_listen(uint64_t env, uint64_t listener);
// Queues one event for that thread. 1, or 0 when nothing listens or memory ran out.
int32_t itm_events_push(const uint8_t *json, size_t json_len);
// How many events wait to be delivered.
uint64_t itm_events_waiting(void);

// ---- process.c.

// Writes a line to Android's log under the tag IntenticCore, and to stderr elsewhere. `level` is Android's: 4 info,
// 5 warning, 6 error.
void itm_log(int32_t level, const uint8_t *text, size_t text_len);
// Says in the log why `call`, the call into Blood this thread just made, trapped, where it did. Blood forgets it as the thread's next call
// begins.
void itm_ended(const char *call);
// Runs `mobile_task(task)` (src/app.blood) on one of the core's threads. 1, or 0 when there is none for it and too many tasks wait.
int32_t itm_spawn(uint64_t task);
// The one core of this process, by its handle: sets it if none is set, and answers the one that is.
uint64_t itm_core_claim(uint64_t core);
uint64_t itm_core(void);
// Lets one thread at a time start the core. 1, or 0 when another has been at it for ten seconds.
int32_t itm_start_begin(void);
void itm_start_end(void);
// The number of the next call, from 1; after the largest an int32_t holds it goes on from the smallest.
int32_t itm_call_next(void);
// Gives way to the thread that holds what this one waits for, longer once `turn` says it has waited a while.
void itm_pause(uint32_t turn);

// ---- sqlite.c. An open database crosses as a 64-bit integer, 0 for none. The caller holds one lock over it. Each `sql` is
// one statement and each `name` and `value` is copied by SQLite before the call returns.

// Opens the file at `path`, made if it is absent, and waits up to five seconds for another holder's lock. 0 when it did
// not open, with why written to `why` as far as `room` goes and its length to `why_len[0]`.
uint64_t itm_db_open(const uint8_t *path, size_t path_len, uint8_t *why, size_t room, uint64_t *why_len, size_t why_len_n);
void itm_db_close(uint64_t db);
// Runs every statement of `sql`. 1 or 0.
int32_t itm_db_run(uint64_t db, const uint8_t *sql, size_t sql_len);
// Runs `sql` with `name` as ?1 and `value` as ?2, a blob or text, as many of them as it names. 1 or 0.
int32_t itm_db_write(uint64_t db, const uint8_t *sql, size_t sql_len, const uint8_t *name, size_t name_len,
                     const uint8_t *value, size_t value_len, int32_t blob);
// The first column of the first row of `sql`, with `name` as ?1: its bytes to `out` where they fit, and its length. -1
// for no row, -2 for a refusal.
int64_t itm_db_read(uint64_t db, const uint8_t *sql, size_t sql_len, const uint8_t *name, size_t name_len, uint8_t *out,
                    size_t room);
// What SQLite last said, as far as `room` goes; how long it is.
uint64_t itm_db_why(uint64_t db, uint8_t *out, size_t room);

// ---- onig.c. A regex crosses as a 64-bit integer, 0 for none.

// Compiles UTF-8 `pattern` in Oniguruma's own syntax; 0 when it is not one.
uint64_t itm_regex_new(const uint8_t *pattern, size_t len);
void itm_regex_free(uint64_t regex);
// The first match at or after byte `from`: how many groups the regex has, the whole match being the first, each written
// to `groups` as the bytes it starts and ends at (-1 where it took no part) as far as `room` goes. 0 for no match.
int32_t itm_regex_search(uint64_t regex, const uint8_t *text, size_t len, uint64_t from, int32_t *groups, size_t room);
// The compiled grammars, and up to `room` bytes of them from byte `from`: how many it copied.
uint64_t itm_grammars_len(void);
uint64_t itm_grammars_read(uint64_t from, uint8_t *out, size_t room);

#endif
