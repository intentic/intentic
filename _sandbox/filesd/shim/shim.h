// What filesd asks of the kernel. Every call answers `-errno` when it fails, takes lengths with every pointer, and is a
// system call or a loop over one: what is allowed is decided in Blood, never here.
#ifndef INTENTIC_FILESD_SHIM_H
#define INTENTIC_FILESD_SHIM_H

#include <stddef.h>
#include <stdint.h>

// Files.

// Opens `name` in the folder `dir` (or the absolute path `name` with `dir` -1) without following a link at its end, for no
// more than to look at it: nothing is read, no device opened and no named pipe waited on.
int32_t itf_look_up(int32_t dir, const uint8_t *name, size_t name_len);
// Opens what the descriptor `fd` stands for again, to read it (`write` 0) or to write into it (1).
int32_t itf_reopen(int32_t fd, int32_t write);
// The same for a folder whose entries are to be read.
int32_t itf_reopen_folder(int32_t fd);
// Makes `name` in the folder `dir` and opens it to write. It must not be there.
int32_t itf_create(int32_t dir, const uint8_t *name, size_t name_len, uint32_t mode);
// A file of the folder `dir` that has no name: nobody sees it, and it is gone with its descriptor. Not every disk has them.
int32_t itf_create_unnamed(int32_t dir, uint32_t mode);
int32_t itf_close(int32_t fd);
// Seven native 64 bit numbers of what `fd` stands for (`name_len` 0), or of the entry `name` in the folder `fd` with a link
// at its end followed (`follow` 1) or not: kind (one of ITF_*), mode bits, inode, size, when it last changed in whole
// seconds and the nanoseconds past them, and how many names it has.
int32_t itf_stat(int32_t fd, const uint8_t *name, size_t name_len, int32_t follow, int64_t *out, size_t out_len);
#define ITF_FILE 1
#define ITF_FOLDER 2
#define ITF_LINK 3
#define ITF_OTHER 4
// Where the link `fd` stands for (`name_len` 0), or the link `name` in the folder `fd`, points. How many bytes that is.
int64_t itf_link(int32_t fd, const uint8_t *name, size_t name_len, uint8_t *out, size_t out_len);
// The next entries of an opened folder: for each a byte `f`, `d`, `l` or `o` (another kind) and its name, ended by a NUL.
// How many bytes, 0 at the end.
int64_t itf_entries(int32_t fd, uint8_t *out, size_t out_len);
int64_t itf_read(int32_t fd, uint8_t *out, size_t out_len, int64_t offset);
// Writes all of it.
int32_t itf_write(int32_t fd, const uint8_t *bytes, size_t len, int64_t offset);
// Makes `to` hold what `from` holds, sharing its blocks where the file system can.
int32_t itf_copy(int32_t from, int32_t to, int64_t len);
int32_t itf_make_folder(int32_t dir, const uint8_t *name, size_t name_len);
int32_t itf_remove(int32_t dir, const uint8_t *name, size_t name_len);
// Names the file `fd` of the folder `dir` `to`, where it was `from` or (`from_len` 0) had no name. -EEXIST where there is one of that name.
int32_t itf_put_in_place(int32_t fd, int32_t dir, const uint8_t *from, size_t from_len, const uint8_t *to, size_t to_len);
// Cuts a file to `len` bytes.
int32_t itf_cut(int32_t fd, int64_t len);
int32_t itf_set_changed(int32_t fd, int64_t ms);

// Mounts.

// Whether the mounts of this process changed since the last time it was asked (1) or not (0). `fd` is /proc/self/mountinfo,
// opened.
int32_t itf_mounts_changed(int32_t fd);

// Sockets.

int32_t itf_listen(const uint8_t *path, size_t path_len);
// The next connection, from a process of this program's own user or root alone. It does not block once accepted.
int32_t itf_accept(int32_t listener);
// Waits at most `patience_ms` for the socket to take or bring something. 1 when it does, 0 when the time is over, and
// -ECANCELED once whoever holds the other end of `holder` (-1 for nobody) has let go of it.
int32_t itf_wait(int32_t fd, int32_t write, int32_t holder, int32_t patience_ms);
int64_t itf_receive(int32_t socket, uint8_t *out, size_t out_len);
int64_t itf_send(int32_t socket, const uint8_t *bytes, size_t len, int32_t more);
// Moves file bytes from `offset` into the socket by the kernel alone. How many it took, or -EAGAIN when it takes none now.
int64_t itf_send_file(int32_t socket, int32_t file, int64_t offset, size_t len);
// One message that came with a descriptor: how many bytes, the descriptor in `passed` (-1 for none).
int64_t itf_take(int32_t socket, uint8_t *out, size_t out_len, int32_t *passed);
// Says that nothing more is coming.
int32_t itf_done(int32_t socket);

// The process.

// Once, at the start: a client who leaves ends his request and not the process, there may be as many descriptors as the machine
// allows, and freed memory does not pile up in one arena per thread.
void itf_settle(void);

#endif
