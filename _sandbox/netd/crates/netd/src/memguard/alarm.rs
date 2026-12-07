//! What wakes the memory guard while memory is calm, so that an idle sandbox costs it nothing: no file is read until the
//! kernel says something moved.
//!
//! - A PSI trigger on each cgroup below the container's (`daemon`, `workload`, `sync`, and `/docker`, where the inner
//!   dockerd runs its containers), which fires once a task in it stalled on memory for `STALL` of a `WINDOW`. The
//!   container's own `memory.pressure` would cover them all, but it is the cgroup namespace's root, whose files refuse a
//!   trigger under `nsdelegate` (EPERM); a stall anywhere below counts in one of its children.
//! - The container's `memory.events` and `memory.swap.events`, which kernfs wakes a poller on as their counters move: a
//!   cgroup in it reached its `memory.max` or `memory.swap.max`, or its OOM killer acted.
//! - The container's directory, watched with inotify: a cgroup made there later (the inner dockerd's `/docker`, synccap's
//!   `sync`) gets a trigger of its own.
//!
//! Woken, the guard reads once a second until memory is calm again (memguard's `run`). A kernel that makes no trigger
//! (no PSI, or one that refuses them here) arms no alarm, and the guard reads once a second throughout, as before.

use std::fs::{File, OpenOptions};
use std::io::{ErrorKind, Read, Seek, SeekFrom, Write};
use std::os::fd::AsRawFd;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

use inotify::{Inotify, WatchMask};

// `some` stall, in microseconds, within a window: 100 ms of every 2 s, 5%. Low enough to wake well before either of the
// guard's triggers can hold (20% `full` for 10 s, or a spent leaf, which reclaims and so stalls), and a 2 s window is one
// the kernel takes from an unprivileged writer too (6.5 and later).
const STALL: u32 = 100_000;
const WINDOW: u32 = 2_000_000;

// The container's files whose counters wake a poller as they move.
const EVENT_FILES: [&str; 2] = ["memory.events", "memory.swap.events"];

pub struct Alarm {
    container: PathBuf,
    // One trigger per cgroup below the container's, by its directory.
    triggers: Vec<(PathBuf, File)>,
    // Cgroups whose trigger erred while their directory stayed: never armed again, so a trigger that keeps erring cannot
    // spin the guard.
    erred: Vec<PathBuf>,
    events: Vec<File>,
    made: Inotify,
}

impl Alarm {
    /// Armed on `container`'s cgroups; none when not one trigger could be made, and then the guard reads on a clock.
    pub fn arm(container: &Path) -> Option<Self> {
        let made = Inotify::init().ok()?;
        made.watches()
            .add(
                container,
                WatchMask::CREATE
                    | WatchMask::DELETE
                    | WatchMask::MOVED_TO
                    | WatchMask::MOVED_FROM
                    | WatchMask::ONLYDIR,
            )
            .ok()?;
        let mut alarm = Self {
            container: container.to_owned(),
            triggers: Vec::new(),
            erred: Vec::new(),
            events: Vec::new(),
            made,
        };
        alarm.rescan();
        if alarm.triggers.is_empty() {
            return None;
        }
        for name in EVENT_FILES {
            if let Ok(mut file) = File::open(container.join(name))
                && reread(&mut file)
            {
                alarm.events.push(file);
            }
        }
        Some(alarm)
    }

    /// How many cgroups have a trigger.
    pub fn armed(&self) -> usize {
        self.triggers.len()
    }

    // A trigger for every cgroup below the container's that has none; one whose cgroup is gone is let go.
    fn rescan(&mut self) {
        self.triggers.retain(|(dir, _)| dir.is_dir());
        self.erred.retain(|dir| dir.is_dir());
        let Ok(entries) = std::fs::read_dir(&self.container) else {
            return;
        };
        for entry in entries.flatten() {
            let dir = entry.path();
            if !entry.file_type().is_ok_and(|kind| kind.is_dir())
                || self.triggers.iter().any(|(armed, _)| *armed == dir)
                || self.erred.contains(&dir)
            {
                continue;
            }
            if let Some(trigger) = trigger(&dir.join("memory.pressure")) {
                self.triggers.push((dir, trigger));
            }
        }
    }

    /// Blocks until something may have moved: a trigger fired, a counter moved, or a cgroup came or went. Returns at once
    /// if poll itself fails, so the guard falls back to its clock for that round rather than stopping.
    pub fn wait(&mut self) {
        let wanted = |fd: i32, events: i16| libc::pollfd {
            fd,
            events,
            revents: 0,
        };
        let mut fds: Vec<libc::pollfd> =
            std::iter::once(wanted(self.made.as_raw_fd(), libc::POLLIN))
                .chain(
                    self.triggers
                        .iter()
                        .map(|(_, trigger)| wanted(trigger.as_raw_fd(), libc::POLLPRI)),
                )
                .chain(
                    self.events
                        .iter()
                        .map(|events| wanted(events.as_raw_fd(), libc::POLLPRI)),
                )
                .collect();
        let count = libc::nfds_t::try_from(fds.len()).unwrap_or(libc::nfds_t::MAX);
        loop {
            // SAFETY: `fds` is a live array of `count` pollfd structs for the length of the call.
            if unsafe { libc::poll(fds.as_mut_ptr(), count, -1) } >= 0 {
                break;
            }
            if std::io::Error::last_os_error().kind() != ErrorKind::Interrupted {
                return;
            }
        }
        let triggers = self.triggers.len();
        let mut rescan = fds[0].revents != 0;
        if rescan {
            let mut buffer = [0_u8; 4096];
            while self
                .made
                .read_events(&mut buffer)
                .is_ok_and(|mut read| read.next().is_some())
            {}
        }
        // A trigger that errs is one whose cgroup went away: let go here, and the rescan forgets it once its directory has.
        let failed = libc::POLLERR | libc::POLLHUP | libc::POLLNVAL;
        let mut armed = fds[1..=triggers].iter();
        let (kept, erred): (Vec<_>, Vec<_>) = self
            .triggers
            .drain(..)
            .partition(|_| armed.next().is_none_or(|fd| fd.revents & failed == 0));
        self.triggers = kept;
        rescan |= !erred.is_empty();
        self.erred.extend(erred.into_iter().map(|(dir, _)| dir));
        // A counter's file is read again to hear its next move; one that cannot be read is gone.
        let mut kept = Vec::with_capacity(self.events.len());
        for (mut file, fd) in self.events.drain(..).zip(&fds[1 + triggers..]) {
            if fd.revents == 0 || reread(&mut file) {
                kept.push(file);
            }
        }
        self.events = kept;
        if rescan {
            self.rescan();
        }
    }
}

// A PSI trigger on one cgroup's `memory.pressure`: the file stays open, and polls POLLPRI each time it fires.
fn trigger(pressure: &Path) -> Option<File> {
    let mut file = OpenOptions::new()
        .read(true)
        .write(true)
        .custom_flags(libc::O_NONBLOCK)
        .open(pressure)
        .ok()?;
    file.write_all(format!("some {STALL} {WINDOW}\0").as_bytes())
        .ok()?;
    Some(file)
}

// Reads a kernfs file from its start, which is what arms its next notification.
fn reread(file: &mut File) -> bool {
    let mut text = Vec::new();
    file.seek(SeekFrom::Start(0)).is_ok() && file.read_to_end(&mut text).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("netd-alarm-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("scratch dir");
        dir
    }

    fn cgroup(at: &Path) {
        std::fs::create_dir_all(at).expect("cgroup");
        std::fs::write(at.join("memory.pressure"), "").expect("pressure");
    }

    // Each cgroup below the container's is armed, a cgroup made later wakes the guard and is armed in turn, and one taken
    // away is let go. A regular file never polls POLLPRI, so here only the directory's watch wakes it.
    #[test]
    fn every_cgroup_below_the_container_is_armed_and_a_new_one_wakes_the_guard() {
        let root = scratch("cgroups");
        let container = root.join("container");
        cgroup(&container.join("daemon"));
        cgroup(&container.join("workload"));
        std::fs::write(container.join("memory.pressure"), "").expect("pressure");
        let mut alarm = Alarm::arm(&container).expect("armed");
        assert_eq!(alarm.armed(), 2);
        // Made whole beside it and moved in, as a cgroup's files are there from its mkdir.
        cgroup(&root.join("docker"));
        let (woke, woken) = std::sync::mpsc::channel();
        let waiting = std::thread::spawn(move || {
            alarm.wait();
            let _ = woke.send(());
            alarm
        });
        std::fs::rename(root.join("docker"), container.join("docker")).expect("move");
        woken
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("a new cgroup wakes the guard");
        let mut alarm = waiting.join().expect("waited");
        assert_eq!(alarm.armed(), 3);
        std::fs::remove_dir_all(container.join("daemon")).expect("remove");
        alarm.wait();
        assert_eq!(alarm.armed(), 2);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn nothing_to_trigger_on_arms_nothing() {
        let root = scratch("empty");
        assert!(Alarm::arm(&root).is_none());
        let _ = std::fs::remove_dir_all(&root);
    }
}
