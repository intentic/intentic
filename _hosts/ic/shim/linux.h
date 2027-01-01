// What the `ic os` verbs ask of Linux that Blood's own services do not offer. A call that can fail answers -1 and leaves
// the reason in errno.
#ifndef INTENTIC_IC_LINUX_H
#define INTENTIC_IC_LINUX_H

#include <stddef.h>
#include <stdint.h>

// A 64 by 24 camera preview for the owner.
int32_t ico_preview(uint8_t *out, size_t len);

// Files. A folder is held open while something is done in it, so nobody can put a link in its place meanwhile.

// The folder at `path`, links followed.
int32_t ico_folder(const uint8_t *path, size_t path_len);
// Makes the folder `name` in the folder `at`. One that is there is no failure.
int32_t ico_make_folder(int32_t at, const uint8_t *name, size_t name_len, uint32_t mode);
// The folder `name` in the folder `at`, never through a link.
int32_t ico_enter(int32_t at, const uint8_t *name, size_t name_len);
// Who owns what `fd` is.
int64_t ico_owner(int32_t fd);
int32_t ico_give(int32_t fd, uint32_t owner);
int32_t ico_mode(int32_t fd, uint32_t mode);
// Puts a new file in the place of `name` in the folder `at`: whole, on the disk, readable by `owner` alone from before
// it has the name. An `owner` of -1 leaves it to who makes it.
int32_t ico_put_private(int32_t at, const uint8_t *name, size_t name_len, const uint8_t *bytes, size_t len, int64_t owner);
// The group of the character device at `path`, links followed.
int64_t ico_device_group(const uint8_t *path, size_t path_len);
// Writes `bytes` in one go to a file that is there, without waiting for the kernel to act on them.
int32_t ico_write_now(const uint8_t *path, size_t path_len, const uint8_t *bytes, size_t len);
int32_t ico_make_fifo(int32_t at, const uint8_t *name, size_t name_len);
// The FIFO `name` in the folder `at`, for reading and writing, without waiting, holding at most `capacity` bytes where
// the kernel agrees.
int32_t ico_open_fifo(int32_t at, const uint8_t *name, size_t name_len, int32_t capacity);
int32_t ico_remove(int32_t at, const uint8_t *name, size_t name_len);
// Writes `bytes`, at most PIPE_BUF of them, to a pipe that is never waited on, unless it would then hold more than `held`:
// 1 when they are in it, 0 when there was no room.
int32_t ico_feed(int32_t fd, const uint8_t *bytes, size_t len, int32_t held);

// Input devices.

// Makes the file `name` in the folder `at` for the input device `minor`, which every user may read and write.
int32_t ico_make_input(int32_t at, const uint8_t *name, size_t name_len, uint32_t minor);
// The minor of the input device a file is, without following a link: -1 with errno 0 for anything else.
int64_t ico_input_minor(int32_t at, const uint8_t *name, size_t name_len);
// The same for what the descriptor `fd` of the process `pid` leads to. Its file system is not asked, so one that never
// answers cannot hold this up.
int64_t ico_held_input(int32_t pid, int32_t fd);
// Ends what the descriptor `fd` of the process behind `pin` may do on the input device `minor`: 1 when it did, 0 when the
// device is gone, 2 when the descriptor is something else by now.
int32_t ico_revoke_input(int32_t pin, int32_t fd, uint32_t minor);
// Has the kernel refuse every process in the cgroup at `cgroup`, and in those below it, each input device but those of
// `minors`, and the two devices a program makes input devices with (uinput and uhid). It takes the place of what an
// earlier call put there, whichever process made that, with no moment between them.
int32_t ico_guard_inputs(const uint8_t *cgroup, size_t cgroup_len, const uint32_t *minors, size_t count);

// Cameras.

// Makes the camera `number` (/dev/video9), called `label`, which shows what a program writes to it, no larger than `width` by
// `height`. The kernel gives it another number when that one is taken.
int32_t ico_add_camera(uint32_t number, const uint8_t *label, size_t label_len, uint32_t width, uint32_t height);
// Takes it away again, unless somebody has it open.
int32_t ico_remove_camera(uint32_t number);
// Makes the file `name` in the folder `at` for the camera `minor`, which every user may read and write.
int32_t ico_make_camera_file(int32_t at, const uint8_t *name, size_t name_len, uint32_t minor);
// The minor of the camera a file is, without following a link: -1 with errno 0 for anything else.
int64_t ico_camera_minor(int32_t at, const uint8_t *name, size_t name_len);
// The number by which the kernel knows the cgroup at `path`, which no later one gets.
int64_t ico_cgroup_number(const uint8_t *path, size_t path_len);
// Has the kernel refuse every process in the cgroup at `cgroup`, and in those below it, each sound card and each camera. A
// process in the child `groups[i]` of that cgroup, or below it, may open the camera `minors[i]`. It takes the place of what an
// earlier call put there, as ico_guard_inputs does.
int32_t ico_guard_recording(const uint8_t *cgroup, size_t cgroup_len, const uint32_t *minors, size_t count, const uint64_t *groups, size_t groups_len);

// Screens.

// Reads the registers `registers` of the device `address` on the I2C bus at `path`, the two wires of a screen's cable that
// say what the screen is and what it makes of the signal, one byte of `out` for each. Nothing is written to a register.
int32_t ico_wire_read(const uint8_t *path, size_t path_len, uint32_t address, const uint8_t *registers, size_t count, uint8_t *out, size_t out_len);

// Processes.

// A descriptor that stays with this one process, whatever happens to its number. It is readable once the process ended.
int32_t ico_pin(int32_t pid);
// Whether the process behind `pin` still runs.
int32_t ico_pinned_runs(int32_t pin);

#define ICO_READ_OUT 1  // its standard output comes through a pipe
#define ICO_FEED_IN 2   // its standard input goes through a pipe that is never waited on
#define ICO_OWN_GROUP 4 // it leads a process group of its own
#define ICO_WITH_US 8   // the kernel sends it SIGTERM when the thread that started it ends
#define ICO_LOUD 16     // its standard error is this process's own

// Starts a program with `args` and exactly the variables `vars`, each string ending in a NUL. What is not asked for in
// `how` is /dev/null. The pid, and in `out` the pipes asked for.
int32_t ico_spawn(const uint8_t *args, size_t args_len, const uint8_t *vars, size_t vars_len, int32_t how, int32_t *in, int32_t *out);
// Takes an ended child off the books: 1 with its exit code (-1 for a signal), 0 while it runs. Waits for it when `wait`.
int32_t ico_reap(int32_t pid, int32_t wait, int32_t *code);
int32_t ico_kill(int32_t pid, int32_t signal);
int32_t ico_kill_group(int32_t group, int32_t signal);

// News.

int32_t ico_inotify(void);
// The watch on a folder, added to what an earlier call for the same folder asked for.
int32_t ico_inotify_add(int32_t fd, const uint8_t *folder, size_t folder_len, uint32_t mask);
// The kernel's announcements of its devices.
int32_t ico_uevents(void);
// The next announcement. 0 for one that is not the kernel's own. Fails with EAGAIN when none waits.
int64_t ico_uevent(int32_t fd, uint8_t *out, size_t out_len);
int64_t ico_read(int32_t fd, uint8_t *out, size_t out_len);

// Sockets.

// A Unix socket at `name` in the folder `at` that takes connections. The name may be longer than an address has room for
// with its folder in front.
int32_t ico_listen(int32_t at, const uint8_t *name, size_t name_len);
// Two sockets connected to each other: closing one is heard at the other.
int32_t ico_pair(int32_t *one, int32_t *other);
// Sends `bytes` with the descriptors `fds` over a Unix socket.
int64_t ico_send_fds(int32_t socket, const uint8_t *bytes, size_t len, const int32_t *fds, size_t fds_len);
// `size` bytes of memory which whoever is sent the descriptor shares: `bytes`, and zeros after them. No file of any folder
// is behind it.
int32_t ico_memory(uint64_t size, const uint8_t *bytes, size_t len);
// Fills `out` with what such memory holds from `from` on, all of it or none.
int32_t ico_read_at(int32_t fd, uint64_t from, uint8_t *out, size_t out_len);

// The day of the week (0 is Sunday), hour, minute and second at `seconds` since the epoch, in this machine's time zone,
// which is read again each time.
int32_t ico_local_time(int64_t seconds, int32_t *out, size_t out_len);

#endif
