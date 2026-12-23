/* WHAT THE LONG-LIVED `ic os` PROCESSES WAKE ON (2026-12-07). `ic os watch` (the system bar's state), `ic os bar` (the
text bar) and `ic os screen serve` run for as long as the session does, so a timer in any of them costs the machine every
tick for as long as it is up: the bar used to spawn `ic os network|sound|power status` every 5 s, each spawning
nmcli or wpctl, about 120k processes a day on an idle machine. They sit on events instead, from three kinds of source:

- a folder, through inotify ([`watch_dirs`]): a file ic or bootc writes, such as `/run/ostree/staged-deployment`;
- the kernel's own news of a device, through its uevent socket ([`on_uevents`]): a charger plugged in;
- a monitor child that prints a line per change and otherwise sleeps ([`follow_lines`]): `gdbus monitor` on
  NetworkManager, `pactl subscribe` on the sound server, `docker events`. One per source for the life of the process,
  killed with it (PR_SET_PDEATHSIG), and started again when it ends: at once after a long run, backing off while it
  keeps failing.

An idle machine then starts nothing and wakes nothing here; `tests/os_watch.rs` holds `ic os watch` to that with every
exec logged. */

use std::io::{BufRead as _, BufReader};
#[cfg(target_os = "linux")]
use std::path::Path;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// What a monitor child said, as [`follow_lines`] hands it on.
#[derive(Debug, PartialEq, Eq)]
pub enum Said<'a> {
    /// It started (again): whatever happened while none ran is unknown, so the reader reads afresh.
    Started,
    /// One line of its output.
    Line(&'a str),
    /// The program is not on this machine: nothing will be said, ever.
    Missing,
}

/// A run at least this long was a healthy one: when it ends, the next starts at once.
const HEALTHY_RUN: Duration = Duration::from_secs(30);
/// The longest a monitor that keeps failing waits before it is tried again.
const LONGEST_RETRY: Duration = Duration::from_secs(60);

/// How long to wait before starting a monitor again: none after a healthy run, else twice the last wait, from one second
/// up to a minute. Pure.
pub fn retry_after(last: Duration, ran: Duration) -> Duration {
    if ran >= HEALTHY_RUN {
        Duration::ZERO
    } else {
        (last * 2).clamp(Duration::from_secs(1), LONGEST_RETRY)
    }
}

/// Run the monitor `make` builds on a thread of its own and hand each line it prints to `heard`, for as long as `heard`
/// answers true. stdin and stderr are closed; the child dies with this process.
pub fn follow_lines(
    what: &'static str,
    make: impl Fn() -> Command + Send + 'static,
    mut heard: impl FnMut(Said) -> bool + Send + 'static,
) {
    let spawned = std::thread::Builder::new()
        .name(format!("follow {what}"))
        .spawn(move || {
            let mut wait = Duration::ZERO;
            // allow(product-polling): a monitor that ended is started again (its service restarted, or is not up yet):
            // at once after a healthy run, backing off from 1 s to a minute while it keeps failing. Nothing signals that
            // its service is back; while it runs, this thread only blocks on its output.
            loop {
                let mut command = make();
                command
                    .stdin(Stdio::null())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::null());
                dies_with_parent(&mut command);
                let started = Instant::now();
                match command.spawn() {
                    Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                        let _ = heard(Said::Missing);
                        return;
                    }
                    Err(err) => {
                        crate::ui::warn(&format!("could not start {what}: {err}"));
                    }
                    Ok(mut child) => {
                        if !heard(Said::Started) {
                            let _ = child.kill();
                            let _ = child.wait();
                            return;
                        }
                        let mut listening = true;
                        if let Some(out) = child.stdout.take() {
                            for line in BufReader::new(out).lines() {
                                let Ok(line) = line else { break };
                                if !heard(Said::Line(&line)) {
                                    listening = false;
                                    break;
                                }
                            }
                        }
                        let _ = child.kill();
                        let _ = child.wait();
                        if !listening {
                            return;
                        }
                    }
                }
                wait = retry_after(wait, started.elapsed());
                std::thread::sleep(wait);
            }
        });
    if let Err(err) = spawned {
        crate::ui::warn(&format!("no thread to follow {what}: {err}"));
    }
}

/// The child gets SIGTERM when the thread that started it ends, which for these monitors is when ic does: a watch the
/// desktop app stops leaves no `gdbus monitor` behind.
fn dies_with_parent(command: &mut Command) {
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::process::CommandExt as _;
        // SAFETY: prctl is async-signal-safe and touches nothing of the parent's memory.
        unsafe {
            command.pre_exec(|| {
                if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM) != 0 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
    }
    #[cfg(not(target_os = "linux"))]
    let _ = command;
}

/// Watch each folder and send its tag on every change in it (a file made, written, renamed or removed). A folder that is
/// not there yet is waited for through the nearest one above it that is, and sends its tag once it appears; one that is
/// removed is waited for again. More folders can be added through what it returns. None when the kernel gives no
/// inotify (nothing is then sent).
#[cfg(target_os = "linux")]
pub fn watch_dirs<T: Clone + Send + 'static>(
    dirs: Vec<(PathBuf, T)>,
    tx: std::sync::mpsc::Sender<T>,
) -> Option<Folders<T>> {
    // SAFETY: a plain syscall; the descriptor is owned below.
    let fd = unsafe { libc::inotify_init1(libc::IN_CLOEXEC) };
    if fd < 0 {
        return None;
    }
    let folders = Folders(std::sync::Arc::new(std::sync::Mutex::new((
        Inotify {
            fd,
            wanted: Vec::new(),
            by_wd: Vec::new(),
        },
        Vec::new(),
    ))));
    // The watches stand before this returns, so nothing written after it goes unseen.
    for (dir, tag) in dirs {
        folders.add(dir, tag);
    }
    let shared = folders.0.clone();
    let spawned = std::thread::Builder::new()
        .name("watch folders".into())
        .spawn(move || {
            let mut buffer = vec![0u8; 16 * 1024];
            loop {
                // SAFETY: reads into a buffer this thread owns, at most its length.
                let read = unsafe { libc::read(fd, buffer.as_mut_ptr().cast(), buffer.len()) };
                if read < 0 {
                    if std::io::Error::last_os_error().kind() == std::io::ErrorKind::Interrupted {
                        continue;
                    }
                    break;
                }
                let news: Vec<T> = {
                    let mut state = shared.lock().expect("folders");
                    let (watches, tags) = &mut *state;
                    inotify_events(&buffer[..read as usize])
                        .into_iter()
                        .flat_map(|(wd, mask)| watches.heard(wd, mask))
                        .map(|at| tags[at].clone())
                        .collect()
                };
                if news.into_iter().any(|tag| tx.send(tag).is_err()) {
                    break;
                }
            }
            // SAFETY: closes the descriptor this thread owns, once; Folders::add on it after this only fails.
            unsafe { libc::close(fd) };
        });
    if spawned.is_err() {
        // SAFETY: the thread never took it.
        unsafe { libc::close(fd) };
        return None;
    }
    Some(folders)
}

#[cfg(not(target_os = "linux"))]
pub fn watch_dirs<T: Clone + Send + 'static>(
    _dirs: Vec<(PathBuf, T)>,
    _tx: std::sync::mpsc::Sender<T>,
) -> Option<Folders<T>> {
    None
}

/// The folders [`watch_dirs`] watches, to which more can be added.
#[cfg(target_os = "linux")]
#[derive(Clone)]
pub struct Folders<T>(std::sync::Arc<std::sync::Mutex<(Inotify, Vec<T>)>>);

#[cfg(not(target_os = "linux"))]
#[derive(Clone)]
pub struct Folders<T>(std::marker::PhantomData<T>);

impl<T> Folders<T> {
    /// Watch one more folder, sending `tag` on every change in it; one already watched is left as it is.
    #[cfg(target_os = "linux")]
    pub fn add(&self, dir: PathBuf, tag: T) {
        let mut state = self.0.lock().expect("folders");
        let (watches, tags) = &mut *state;
        if watches.wanted.contains(&dir) {
            return;
        }
        watches.wanted.push(dir);
        tags.push(tag);
        watches.resolve(watches.wanted.len() - 1);
    }

    #[cfg(not(target_os = "linux"))]
    pub fn add(&self, _dir: PathBuf, _tag: T) {}
}

/// What a watched folder reports: every change to what is in it, and its own going.
#[cfg(target_os = "linux")]
const IN_FOLDER: u32 = libc::IN_CREATE
    | libc::IN_DELETE
    | libc::IN_MOVED_FROM
    | libc::IN_MOVED_TO
    | libc::IN_CLOSE_WRITE
    | libc::IN_ATTRIB
    | libc::IN_DELETE_SELF
    | libc::IN_MOVE_SELF;
/// What the folder above one that is not there yet reports: something appearing in it, and its own going.
#[cfg(target_os = "linux")]
const ABOVE_FOLDER: u32 =
    libc::IN_CREATE | libc::IN_MOVED_TO | libc::IN_DELETE_SELF | libc::IN_MOVE_SELF;

/// Which wanted folder each watch descriptor stands for, and whether it is the folder itself or the nearest one above.
#[cfg(target_os = "linux")]
struct Inotify {
    fd: i32,
    wanted: Vec<PathBuf>,
    by_wd: Vec<(i32, usize, bool)>,
}

#[cfg(target_os = "linux")]
impl Inotify {
    /// Watch the wanted folder `at`, or the nearest folder above it that is there. A folder below that appeared before
    /// that watch stood would go unheard, so after watching one above, look again whether the next one down is there.
    fn resolve(&mut self, at: usize) {
        self.by_wd.retain(|(_, wanted, _)| *wanted != at);
        let wanted = self.wanted[at].clone();
        for _ in 0..wanted.components().count() + 1 {
            let mut dir = wanted.clone();
            let found = loop {
                let itself = dir == wanted;
                let mask = if itself { IN_FOLDER } else { ABOVE_FOLDER };
                if let Some(wd) = self.add(&dir, mask) {
                    break Some((wd, itself, dir));
                }
                if !dir.pop() || dir.as_os_str().is_empty() {
                    break None;
                }
            };
            let Some((wd, itself, dir)) = found else {
                return;
            };
            if itself {
                self.by_wd.push((wd, at, true));
                return;
            }
            let below = wanted
                .strip_prefix(&dir)
                .ok()
                .and_then(|rest| rest.components().next())
                .map(|next| dir.join(next));
            if !below.is_some_and(|below| below.is_dir()) {
                self.by_wd.push((wd, at, false));
                return;
            }
        }
    }

    fn add(&self, dir: &Path, mask: u32) -> Option<i32> {
        use std::os::unix::ffi::OsStrExt as _;
        let path = std::ffi::CString::new(dir.as_os_str().as_bytes()).ok()?;
        // SAFETY: a NUL-terminated path; IN_MASK_ADD keeps what another wanted folder asked of the same one.
        let wd = unsafe {
            libc::inotify_add_watch(
                self.fd,
                path.as_ptr(),
                mask | libc::IN_MASK_ADD | libc::IN_ONLYDIR,
            )
        };
        (wd >= 0).then_some(wd)
    }

    /// The wanted folders an event on `wd` is news for: a change in one watched itself; one that has just appeared
    /// under the folder above it (watched now); one that went (waited for again).
    fn heard(&mut self, wd: i32, mask: u32) -> Vec<usize> {
        let hit: Vec<(usize, bool)> = self
            .by_wd
            .iter()
            .filter(|(at_wd, ..)| *at_wd == wd)
            .map(|(_, at, itself)| (*at, *itself))
            .collect();
        let gone = mask & (libc::IN_IGNORED | libc::IN_DELETE_SELF | libc::IN_MOVE_SELF) != 0;
        let mut news = Vec::new();
        for (at, itself) in hit {
            if itself && !gone {
                news.push(at);
                continue;
            }
            self.resolve(at);
            if gone
                || self
                    .by_wd
                    .iter()
                    .any(|(_, wanted, itself)| *wanted == at && *itself)
            {
                news.push(at);
            }
        }
        news
    }
}

/// The (watch descriptor, mask) of each event in what one read of an inotify descriptor returned. Pure.
#[cfg(target_os = "linux")]
fn inotify_events(bytes: &[u8]) -> Vec<(i32, u32)> {
    const HEADER: usize = std::mem::size_of::<libc::inotify_event>();
    let mut events = Vec::new();
    let mut at = 0;
    while at + HEADER <= bytes.len() {
        let field = |offset: usize| {
            u32::from_ne_bytes(
                bytes[at + offset..at + offset + 4]
                    .try_into()
                    .expect("four bytes"),
            )
        };
        let (wd, mask, len) = (field(0) as i32, field(4), field(12) as usize);
        events.push((wd, mask));
        at += HEADER + len;
    }
    events
}

/// Send `tag` whenever the kernel says a device of `subsystem` changed (`power_supply`: a charger plugged in or out, a
/// battery's state), from its uevent socket, which any user may read. False when the socket cannot be had.
#[cfg(target_os = "linux")]
pub fn on_uevents<T: Clone + Send + 'static>(
    subsystem: &'static str,
    tag: T,
    tx: std::sync::mpsc::Sender<T>,
) -> bool {
    // SAFETY: plain socket calls on a descriptor owned below; the address is zeroed, then filled field by field.
    let fd = unsafe {
        libc::socket(
            libc::AF_NETLINK,
            libc::SOCK_DGRAM | libc::SOCK_CLOEXEC,
            libc::NETLINK_KOBJECT_UEVENT,
        )
    };
    if fd < 0 {
        return false;
    }
    let bound = unsafe {
        let mut address: libc::sockaddr_nl = std::mem::zeroed();
        address.nl_family = libc::AF_NETLINK as libc::sa_family_t;
        address.nl_groups = 1;
        libc::bind(
            fd,
            (&address as *const libc::sockaddr_nl).cast(),
            std::mem::size_of::<libc::sockaddr_nl>() as libc::socklen_t,
        )
    };
    if bound != 0 {
        unsafe { libc::close(fd) };
        return false;
    }
    let spawned = std::thread::Builder::new()
        .name(format!("uevents {subsystem}"))
        .spawn(move || {
            let mut buffer = vec![0u8; 8192];
            loop {
                // SAFETY: reads into a buffer this thread owns, at most its length.
                let read = unsafe { libc::recv(fd, buffer.as_mut_ptr().cast(), buffer.len(), 0) };
                let news = if read < 0 {
                    match std::io::Error::last_os_error().raw_os_error() {
                        Some(libc::EINTR) => continue,
                        // The kernel dropped some: what they said is unknown, so it may have been this.
                        Some(libc::ENOBUFS) => true,
                        _ => break,
                    }
                } else {
                    names_subsystem(&buffer[..read as usize], subsystem)
                };
                if news && tx.send(tag.clone()).is_err() {
                    break;
                }
            }
            unsafe { libc::close(fd) };
        });
    if spawned.is_err() {
        unsafe { libc::close(fd) };
        return false;
    }
    true
}

#[cfg(not(target_os = "linux"))]
pub fn on_uevents<T: Clone + Send + 'static>(
    _subsystem: &'static str,
    _tag: T,
    _tx: std::sync::mpsc::Sender<T>,
) -> bool {
    false
}

/// Whether a kernel uevent (`change@/devices/…\0ACTION=change\0…\0SUBSYSTEM=power_supply\0…`) is about `subsystem`.
/// Pure.
pub fn names_subsystem(message: &[u8], subsystem: &str) -> bool {
    message
        .split(|byte| *byte == 0)
        .filter_map(|field| field.strip_prefix(b"SUBSYSTEM="))
        .any(|named| named == subsystem.as_bytes())
}

/// Wait at most `quiet` after each event for the next, for at most `most` in all, so one burst (a network coming up
/// says a dozen things in a few milliseconds) is read once, and a stream that never pauses is still read that often.
pub fn coalesce<T>(
    rx: &std::sync::mpsc::Receiver<T>,
    quiet: Duration,
    most: Duration,
    mut each: impl FnMut(T),
) {
    let until = Instant::now() + most;
    loop {
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return;
        }
        match rx.recv_timeout(quiet.min(left)) {
            Ok(event) => each(event),
            Err(_) => return,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_monitor_that_ran_long_starts_again_at_once_and_one_that_keeps_failing_backs_off() {
        let ran_long = Duration::from_secs(3600);
        let fell_over = Duration::from_millis(40);
        assert_eq!(
            retry_after(Duration::from_secs(16), ran_long),
            Duration::ZERO
        );
        let mut wait = Duration::ZERO;
        let mut waits = Vec::new();
        for _ in 0..9 {
            wait = retry_after(wait, fell_over);
            waits.push(wait.as_secs());
        }
        assert_eq!(waits, vec![1, 2, 4, 8, 16, 32, 60, 60, 60]);
    }

    #[test]
    fn a_uevent_counts_only_for_its_own_subsystem() {
        let battery = b"change@/devices/LNXSYSTM:00/PNP0C0A:00/power_supply/BAT0\0ACTION=change\0DEVPATH=/devices/LNXSYSTM:00/PNP0C0A:00/power_supply/BAT0\0SUBSYSTEM=power_supply\0POWER_SUPPLY_NAME=BAT0\0SEQNUM=4242\0";
        assert!(names_subsystem(battery, "power_supply"));
        assert!(!names_subsystem(battery, "net"));
        let disk = b"add@/devices/virtual/block/loop9\0ACTION=add\0SUBSYSTEM=block\0POWER_SUPPLY_NAME=SUBSYSTEM=power_supply\0";
        assert!(!names_subsystem(disk, "power_supply"));
        assert!(!names_subsystem(b"", "power_supply"));
    }

    #[test]
    fn a_burst_is_taken_whole_and_a_quiet_channel_ends_it() {
        let (tx, rx) = std::sync::mpsc::channel();
        for n in 0..5 {
            tx.send(n).unwrap();
        }
        let mut got = Vec::new();
        coalesce(&rx, Duration::from_millis(5), Duration::from_secs(5), |n| {
            got.push(n)
        });
        assert_eq!(got, vec![0, 1, 2, 3, 4]);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_folder_is_heard_when_a_file_in_it_changes_and_once_it_appears() {
        let root = tempfile::tempdir().expect("tempdir");
        let there = root.path().join("there");
        std::fs::create_dir(&there).unwrap();
        let later = root.path().join("not").join("yet");
        let (tx, rx) = std::sync::mpsc::channel();
        let folders = watch_dirs(vec![(there.clone(), "there")], tx).expect("inotify");
        folders.add(later.clone(), "later");
        // Everything heard for one change: a file written is made, then closed, two events for one tag each.
        let heard = || {
            let mut tags = vec![rx.recv_timeout(Duration::from_secs(5)).expect("heard")];
            while let Ok(tag) = rx.recv_timeout(Duration::from_millis(200)) {
                tags.push(tag);
            }
            tags
        };
        let only = |tags: Vec<&str>, want: &str| {
            assert!(tags.iter().all(|tag| *tag == want), "{want}: {tags:?}");
        };
        std::fs::write(there.join("f"), "x").unwrap();
        only(heard(), "there");
        // `not` appearing is heard above, and the watch moves down to `not`, then to `yet`: `later` is heard once it is
        // there, and from then on for what changes in it.
        std::fs::create_dir_all(&later).unwrap();
        only(heard(), "later");
        std::fs::write(later.join("g"), "y").unwrap();
        only(heard(), "later");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn inotify_records_are_read_one_after_another() {
        let mut bytes = Vec::new();
        for (wd, mask, name) in [
            (3i32, libc::IN_CREATE, "staged-deployment"),
            (5, libc::IN_DELETE, ""),
        ] {
            let len = if name.is_empty() { 0 } else { 32 };
            bytes.extend_from_slice(&wd.to_ne_bytes());
            bytes.extend_from_slice(&mask.to_ne_bytes());
            bytes.extend_from_slice(&0u32.to_ne_bytes());
            bytes.extend_from_slice(&(len as u32).to_ne_bytes());
            let mut padded = name.as_bytes().to_vec();
            padded.resize(len, 0);
            bytes.extend_from_slice(&padded);
        }
        assert_eq!(
            inotify_events(&bytes),
            vec![(3, libc::IN_CREATE), (5, libc::IN_DELETE)]
        );
    }
}
