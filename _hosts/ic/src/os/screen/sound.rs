use std::collections::{BTreeMap, BTreeSet};
use std::ffi::CString;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{FileTypeExt, MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde_json::json;

use super::Paths;
use crate::util::{Fail, Result};

/* SOUND FROM SANDBOX WINDOWS (2026-12-07). No socket into the owner's PipeWire is served to a sandbox: PipeWire 1.6
 * restricts a client only by properties the client can rewrite, and WirePlumber gives even a restricted client enough to
 * kill or mute the owner's own streams (docs/architecture/os.md, "Sound from sandbox windows"). So the sandbox mixes its
 * sound in a server of its own (the daemon's PulseAudio, src/hosts/audio/pulse/audio-pulse.ts in the sandbox), whose screen
 * sink writes raw PCM in one fixed format into a FIFO this module makes in the sandbox's screen folder
 * (`/run/intentic/screen/sound` inside, read-only like the folder: a FIFO opens for writing on a read-only mount, and
 * nothing in it can be replaced). For each sandbox with a live screen socket, a thread here reads only bytes from that
 * FIFO and hands whole frames to one `pw-cat` that plays them into the owner's graph as ONE stream named after the
 * sandbox. Nothing here speaks PipeWire or Pulse to the sandbox, and nothing the sandbox sends is read as anything but
 * samples: a sandbox that writes garbage plays noise, at most, on its own stream.
 *
 * The sandbox's sink runs on its own clock and drops what the FIFO cannot take; this side never blocks on the sandbox or
 * on the player. The player may hold at most HELD (50 ms) unplayed and whatever more arrives is dropped; a sandbox that
 * floods the FIFO is read at most about twice as fast as sound plays (PACE), and the rest is dropped on its own side.
 * The player starts on the first sound that is not silence and ends after IDLE of silence, so the owner's sound panel
 * lists the sandbox only while it plays. Withdrawing the screen (the socket goes) kills the player and removes the
 * FIFO. The latency this side adds is bounded: the FIFO is read as it fills, at most HELD waits in the player's pipe
 * (20 ms of it silence written ahead of the first sound, CUSHION), and pw-cat asks the graph for a 1024-sample quantum,
 * PipeWire's own default; with the sandbox sink's 21 ms blocks, about 0.1 s end to end by arithmetic, unmeasured on a
 * real screen. The owner's volume, mute and output apply to the stream as to every other; there is no per-sandbox
 * volume in `ic os sound`. */

/// The one format the sandbox's sink writes and the player plays: 16-bit little-endian stereo at 48 kHz.
const RATE: u32 = 48_000;
const CHANNELS: u32 = 2;
const FRAME: usize = CHANNELS as usize * 2;
const BYTES_PER_SECOND: usize = RATE as usize * FRAME;

/// The FIFO's name in a sandbox's screen folder: `/run/intentic/screen/sound` inside it.
pub const PIPE: &str = "sound";

/// What the player may hold unplayed: 50 ms. A piece that would take it past this is dropped.
const HELD: usize = BYTES_PER_SECOND / 20;
/// Silence written ahead of the first sound when a player starts: 20 ms, against the jitter of the sandbox's blocks.
const CUSHION: usize = BYTES_PER_SECOND / 50;
/// One read from the FIFO, and the largest write to the player: PIPE_BUF, so each write lands whole or not at all.
const CHUNK: usize = 4096;
/// Reads at least this far apart while the FIFO stays full: at most CHUNK every 10 ms, 2.1 times the rate sound plays.
const PACE: Duration = Duration::from_millis(10);
/// The FIFO's own capacity: 16 KiB, 85 ms, what a stall of this side leaves stale (the kernel's default is 64 KiB).
const PIPE_CAPACITY: libc::c_int = 16 * 1024;
/// How long a player that was told to end may play out what it holds before it is killed.
const PLAY_OUT: Duration = Duration::from_secs(1);
/// The player's quantum, in samples: PipeWire's default, so the stream never drives the owner's graph faster.
const QUANTUM: &str = "1024";
/// A shown name's longest, in characters.
const NAME_LIMIT: usize = 64;

/// When a player ends and when one that failed is tried again.
#[derive(Clone, Copy, Debug)]
pub(super) struct Timing {
    /// Silence (or nothing) for this long ends the player.
    pub idle: Duration,
    /// A player that would not start, or died, is not started again before this.
    pub retry: Duration,
}

pub(super) const LIVE: Timing = Timing {
    idle: Duration::from_secs(5),
    retry: Duration::from_secs(10),
};

/// The player's argv from a sandbox's slug and the name its stream is shown under.
type Argv = Arc<dyn Fn(&str, &str) -> Vec<String> + Send + Sync>;
/// The owner's name for a sandbox, when it keeps one.
type Name = Arc<dyn Fn(&str) -> Option<String> + Send + Sync>;

/// How a bridge plays: the player's argv, the owner's name for a sandbox, and the player's timing.
#[derive(Clone)]
pub(super) struct How {
    pub argv: Argv,
    pub name: Name,
    pub timing: Timing,
}

impl How {
    /// pw-cat into the owner's graph, named after the sandbox as its daemon keeps its name.
    pub fn live() -> How {
        How {
            argv: Arc::new(player_argv),
            name: Arc::new(|slug| {
                crate::sandbox::loopback::display_names(&[slug.to_string()])
                    .pop()
                    .and_then(|(_, name)| name)
            }),
            timing: LIVE,
        }
    }
}

/// The FIFO a sandbox's sound comes through. A slug can never choose a path outside its own folder. Pure.
pub fn pipe_path(paths: &Paths, slug: &str) -> Result<PathBuf> {
    Ok(super::directory(paths, slug)?.join(PIPE))
}

/// The name a sandbox's stream is shown under: the name it keeps, without control characters and at most NAME_LIMIT
/// characters, or its slug when it keeps none. The sandbox's daemon writes that name, so it is never more than a label.
/// Pure.
pub fn shown_as(slug: &str, name: Option<&str>) -> String {
    let clean: String = name
        .unwrap_or("")
        .chars()
        .filter(|c| !c.is_control())
        .take(NAME_LIMIT)
        .collect();
    let clean = clean.trim();
    if clean.is_empty() {
        slug.to_string()
    } else {
        clean.to_string()
    }
}

/// The player: pw-cat reading raw PCM on stdin, one playback stream following the owner's default output, its node
/// named after the slug and shown under `name`. The properties are JSON, which PipeWire's own parser takes, so no
/// name can reach outside its value; no shell is involved. Pure.
pub fn player_argv(slug: &str, name: &str) -> Vec<String> {
    let properties = json!({
        "media.name": name,
        "application.name": name,
        "node.name": format!("intentic-sandbox-{slug}"),
        "node.description": name,
    });
    let (rate, channels) = (RATE.to_string(), CHANNELS.to_string());
    [
        "pw-cat",
        "--playback",
        "--raw",
        "--format",
        "s16",
        "--rate",
        &rate,
        "--channels",
        &channels,
        "--latency",
        QUANTUM,
        "--properties",
        &properties.to_string(),
        "-",
    ]
    .into_iter()
    .map(str::to_string)
    .collect()
}

/// The whole frames in `carry` once `bytes` are added; a partial frame stays in `carry` for the next read. Pure.
fn whole_frames(carry: &mut Vec<u8>, bytes: &[u8]) -> Vec<u8> {
    carry.extend_from_slice(bytes);
    let whole = carry.len() / FRAME * FRAME;
    carry.drain(..whole).collect()
}

/// Whether a piece may go to a player already holding `queued` unplayed bytes. Pure.
fn admits(queued: usize, piece: usize) -> bool {
    queued + piece <= HELD
}

fn silent(frames: &[u8]) -> bool {
    frames.iter().all(|byte| *byte == 0)
}

/// One running player and the write end of its stdin, which never blocks.
struct Player {
    child: Child,
    stdin: ChildStdin,
}

impl Player {
    fn start(argv: &[String]) -> io::Result<Player> {
        let (program, args) = argv
            .split_first()
            .ok_or_else(|| io::Error::other("no player"))?;
        let mut command = Command::new(program);
        command
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        if std::env::var_os("XDG_RUNTIME_DIR").is_none_or(|dir| dir.is_empty()) {
            command.env(
                "XDG_RUNTIME_DIR",
                super::super::tool::session_runtime_dir(None),
            );
        }
        let mut child = command.spawn()?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| io::Error::other("no stdin"))?;
        if let Err(err) = nonblocking(stdin.as_raw_fd()) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(err);
        }
        Ok(Player { child, stdin })
    }

    /// The bytes written that the player has not read yet.
    fn queued(&self) -> io::Result<usize> {
        let mut count: libc::c_int = 0;
        // SAFETY: FIONREAD writes one int through the pointer, on a pipe this process holds open.
        let said = unsafe { libc::ioctl(self.stdin.as_raw_fd(), libc::FIONREAD, &mut count) };
        if said < 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(usize::try_from(count).unwrap_or(0))
    }

    /// Whole frames to the player, piece by piece; a piece it has no room for is dropped. Answers the bytes dropped,
    /// or Err once the player has gone.
    fn offer(&mut self, frames: &[u8]) -> io::Result<usize> {
        let mut dropped = 0;
        for piece in frames.chunks(CHUNK) {
            if !admits(self.queued()?, piece.len()) {
                dropped += piece.len();
                continue;
            }
            match self.stdin.write(piece) {
                Ok(written) if written == piece.len() => (),
                // A write of at most PIPE_BUF is whole or refused; anything else would tear a frame from here on.
                Ok(_) => return Err(io::Error::other("a piece was torn")),
                Err(err) if err.kind() == io::ErrorKind::WouldBlock => dropped += piece.len(),
                Err(err) if err.kind() == io::ErrorKind::Interrupted => dropped += piece.len(),
                Err(err) => return Err(err),
            }
        }
        Ok(dropped)
    }

    fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    /// Gracefully, stdin closes and the player plays out what it holds (at most HELD) and ends, killed if it has not
    /// within PLAY_OUT; otherwise it is killed at once.
    fn end(self, gracefully: bool) {
        let Player { mut child, stdin } = self;
        drop(stdin);
        if gracefully && exits_within(&child, PLAY_OUT) {
            let _ = child.wait();
            return;
        }
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// Whether `child` exits within `limit`, waited for on its pidfd: the exit itself wakes the wait. The child is not reaped
/// here, so its pid cannot be reused before the caller's `wait`. False when no pidfd can be had (a kernel before 5.3).
fn exits_within(child: &Child, limit: Duration) -> bool {
    let Ok(pid) = libc::pid_t::try_from(child.id()) else {
        return false;
    };
    // SAFETY: pidfd_open on this process's own unreaped child, with no flags; the descriptor is owned below.
    let fd = unsafe { libc::syscall(libc::SYS_pidfd_open, pid, 0) };
    let Ok(fd) = libc::c_int::try_from(fd) else {
        return false;
    };
    if fd < 0 {
        return false;
    }
    // SAFETY: a descriptor pidfd_open just returned, owned by nothing else.
    let fd = unsafe { OwnedFd::from_raw_fd(fd) };
    let mut exited = libc::pollfd {
        fd: fd.as_raw_fd(),
        events: libc::POLLIN,
        revents: 0,
    };
    let millis = libc::c_int::try_from(limit.as_millis()).unwrap_or(libc::c_int::MAX);
    // SAFETY: one pollfd, owned here, for a descriptor held open for the call.
    unsafe { libc::poll(&mut exited, 1, millis) > 0 }
}

fn nonblocking(fd: libc::c_int) -> io::Result<()> {
    // SAFETY: fcntl on a descriptor this process holds open, with integer arguments only.
    let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
    if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// What one sandbox's thread knows between reads.
struct Pump {
    slug: String,
    shown: String,
    how: How,
    carry: Vec<u8>,
    player: Option<Player>,
    last_sound: Option<Instant>,
    retry_at: Option<Instant>,
    warned: bool,
}

impl Pump {
    fn new(slug: &str, how: How) -> Pump {
        let shown = shown_as(slug, (how.name)(slug).as_deref());
        Pump {
            slug: slug.to_string(),
            shown,
            how,
            carry: Vec::new(),
            player: None,
            last_sound: None,
            retry_at: None,
            warned: false,
        }
    }

    /// Bytes read from the FIFO: whole frames to the player, which the first sound that is not silence starts.
    fn take(&mut self, bytes: &[u8], now: Instant) {
        let frames = whole_frames(&mut self.carry, bytes);
        if frames.is_empty() {
            return;
        }
        let sound = !silent(&frames);
        if sound {
            self.last_sound = Some(now);
        }
        if self.player.is_none() && sound && self.retry_at.is_none_or(|at| now >= at) {
            self.start(now);
        }
        if let Some(player) = self.player.as_mut() {
            if player.offer(&frames).is_err() {
                self.lost(now);
            }
        }
    }

    fn start(&mut self, now: Instant) {
        match Player::start(&(self.how.argv)(&self.slug, &self.shown)) {
            Ok(mut player) => {
                if player.offer(&[0; CUSHION]).is_ok() {
                    self.player = Some(player);
                    self.warned = false;
                } else {
                    player.end(false);
                    self.retry_at = Some(now + self.how.timing.retry);
                }
            }
            Err(err) => {
                if !self.warned {
                    crate::ui::warn(&format!(
                        "{}'s sound cannot play on this computer's speakers: {err}.",
                        self.slug
                    ));
                    self.warned = true;
                }
                self.retry_at = Some(now + self.how.timing.retry);
            }
        }
    }

    /// The player died under us: started again on later sound, after `retry`.
    fn lost(&mut self, now: Instant) {
        if let Some(player) = self.player.take() {
            player.end(false);
        }
        self.retry_at = Some(now + self.how.timing.retry);
    }

    /// How long the thread may wait for bytes before `tick` has something to do: the rest of `idle` while a player
    /// runs, and no limit while none does (the next sound starts one).
    fn due(&self, now: Instant) -> Option<Duration> {
        self.player.as_ref()?;
        let since = self
            .last_sound
            .map_or(self.how.timing.idle, |at| now.saturating_duration_since(at));
        Some(self.how.timing.idle.saturating_sub(since))
    }

    /// Between reads: a player that died is let go, and one that has played only silence for `idle` is ended.
    fn tick(&mut self, now: Instant) {
        let Some(player) = self.player.as_mut() else {
            return;
        };
        if !player.alive() {
            self.lost(now);
            return;
        }
        let quiet = self
            .last_sound
            .is_none_or(|at| now.saturating_duration_since(at) >= self.how.timing.idle);
        if quiet {
            if let Some(player) = self.player.take() {
                player.end(true);
            }
        }
    }

    fn end(&mut self) {
        if let Some(player) = self.player.take() {
            player.end(false);
        }
    }
}

/// Waits until the FIFO has bytes, the bridge is told to stop (its eventfd), or `limit` passes (`None`: no limit);
/// whether the FIFO has bytes.
fn readable(fifo: &File, wake: &OwnedFd, limit: Option<Duration>) -> bool {
    let mut polls = [
        libc::pollfd {
            fd: fifo.as_raw_fd(),
            events: libc::POLLIN,
            revents: 0,
        },
        libc::pollfd {
            fd: wake.as_raw_fd(),
            events: libc::POLLIN,
            revents: 0,
        },
    ];
    let millis = limit.map_or(-1, |limit| {
        libc::c_int::try_from(limit.as_millis()).unwrap_or(libc::c_int::MAX)
    });
    // SAFETY: two pollfds, owned here, for descriptors this process holds open.
    let said = unsafe { libc::poll(polls.as_mut_ptr(), 2, millis) };
    said > 0 && polls[0].revents & libc::POLLIN != 0
}

/// An eventfd a bridge's thread waits on beside its FIFO, written once to tell it to stop.
fn wake_fd() -> io::Result<OwnedFd> {
    // SAFETY: eventfd with flags only; the descriptor is owned below.
    let fd = unsafe { libc::eventfd(0, libc::EFD_CLOEXEC | libc::EFD_NONBLOCK) };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: a descriptor eventfd just returned, owned by nothing else.
    Ok(unsafe { OwnedFd::from_raw_fd(fd) })
}

fn pump(slug: String, fifo: File, stop: Arc<AtomicBool>, wake: Arc<OwnedFd>, how: How) {
    let mut pump = Pump::new(&slug, how);
    let mut buffer = [0u8; CHUNK];
    let mut last_read: Option<Instant> = None;
    // allow(product-polling): each pass blocks on the FIFO's bytes and the stop eventfd; the timers are the idle end of a
    // running player (none while no player runs) and PACE, a rate limit on reading a FIFO that stays full.
    while !stop.load(Ordering::SeqCst) {
        if readable(&fifo, &wake, pump.due(Instant::now())) {
            if let Some(since) = last_read.map(|at| at.elapsed()) {
                if since < PACE {
                    std::thread::sleep(PACE - since);
                }
            }
            last_read = Some(Instant::now());
            match (&fifo).read(&mut buffer) {
                Ok(read) => pump.take(&buffer[..read], Instant::now()),
                Err(err)
                    if matches!(
                        err.kind(),
                        io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
                    ) => {}
                Err(_) => break,
            }
        }
        pump.tick(Instant::now());
    }
    pump.end();
}

/// The FIFO's device and inode: which FIFO a bridge reads, told apart from one made in its place.
fn identity(metadata: &fs::Metadata) -> (u64, u64) {
    (metadata.dev(), metadata.ino())
}

fn is_fifo(path: &Path) -> Option<(u64, u64)> {
    let metadata = fs::symlink_metadata(path).ok()?;
    metadata.file_type().is_fifo().then(|| identity(&metadata))
}

/// A fresh FIFO at `path` (whatever was there goes: the folder is ic's, and the sandbox sees it read-only), held open
/// for reading and writing so it never reads as ended between writers, and never blocks.
fn make_pipe(path: &Path) -> Result<(File, (u64, u64))> {
    match fs::remove_file(path) {
        Ok(()) => (),
        Err(err) if err.kind() == io::ErrorKind::NotFound => (),
        Err(err) => {
            return Err(Fail(format!(
                "Could not replace {}: {err}.",
                path.display()
            )))
        }
    }
    let name = CString::new(path.as_os_str().as_bytes())
        .map_err(|_| Fail(format!("{} is not a path.", path.display())))?;
    // SAFETY: mkfifo reads a NUL-terminated path that lives through the call.
    if unsafe { libc::mkfifo(name.as_ptr(), 0o600) } < 0 {
        return Err(Fail(format!(
            "Could not make {}: {}.",
            path.display(),
            io::Error::last_os_error()
        )));
    }
    let fifo = OpenOptions::new()
        .read(true)
        .write(true)
        .custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW)
        .open(path)
        .map_err(|err| Fail(format!("Could not open {}: {err}.", path.display())))?;
    let metadata = fifo.metadata().map_err(|err| Fail(err.to_string()))?;
    if !metadata.file_type().is_fifo() {
        return Err(Fail(format!("{} is not a FIFO.", path.display())));
    }
    // A smaller pipe leaves less stale sound behind a stall; a kernel that refuses keeps its default.
    // SAFETY: fcntl on a descriptor this process holds open, with integer arguments only.
    unsafe { libc::fcntl(fifo.as_raw_fd(), libc::F_SETPIPE_SZ, PIPE_CAPACITY) };
    Ok((fifo, identity(&metadata)))
}

/// One sandbox's FIFO and the thread reading it. Dropped, the thread stops (killing its player) and the FIFO goes.
struct Bridge {
    path: PathBuf,
    pipe: (u64, u64),
    stop: Arc<AtomicBool>,
    wake: Arc<OwnedFd>,
    thread: Option<JoinHandle<()>>,
}

impl Bridge {
    fn start(paths: &Paths, slug: &str, how: &How) -> Result<Bridge> {
        let path = pipe_path(paths, slug)?;
        let (fifo, pipe) = make_pipe(&path)?;
        let stop = Arc::new(AtomicBool::new(false));
        let wake = Arc::new(
            wake_fd()
                .map_err(|err| Fail(format!("Could not start the sound of {slug}: {err}.")))?,
        );
        let thread = {
            let (name, stop, woken, how) = (
                slug.to_string(),
                Arc::clone(&stop),
                Arc::clone(&wake),
                how.clone(),
            );
            std::thread::Builder::new()
                .name(format!("sound {slug}"))
                .spawn(move || pump(name, fifo, stop, woken, how))
                .map_err(|err| Fail(format!("Could not start the sound of {slug}: {err}.")))?
        };
        Ok(Bridge {
            path,
            pipe,
            stop,
            wake,
            thread: Some(thread),
        })
    }

    /// Whether the thread still runs and its FIFO is still the one in the folder.
    fn sound(&self) -> bool {
        self.thread
            .as_ref()
            .is_some_and(|thread| !thread.is_finished())
            && is_fifo(&self.path) == Some(self.pipe)
    }
}

impl Drop for Bridge {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        let one: u64 = 1;
        // SAFETY: an 8-byte write of a u64 to the bridge's own eventfd, which wakes the thread's wait.
        unsafe { libc::write(self.wake.as_raw_fd(), (&raw const one).cast(), 8) };
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
        if is_fifo(&self.path) == Some(self.pipe) {
            let _ = fs::remove_file(&self.path);
        }
    }
}

/// The sound of every sandbox with a live screen socket, kept by the screen service beside its listeners.
pub(super) struct Bridges {
    how: How,
    running: BTreeMap<String, Bridge>,
}

impl Bridges {
    /// No bridge yet, and no FIFO left in any sandbox's folder by a service that ended without cleaning up: a sandbox
    /// would otherwise go on writing into one nobody reads.
    pub fn new(paths: &Paths, how: How) -> Bridges {
        if let Ok(entries) = fs::read_dir(super::root(paths)) {
            for entry in entries.flatten() {
                let slug = entry.file_name();
                if let Some(path) = slug.to_str().and_then(|slug| pipe_path(paths, slug).ok()) {
                    if is_fifo(&path).is_some() {
                        let _ = fs::remove_file(path);
                    }
                }
            }
        }
        Bridges {
            how,
            running: BTreeMap::new(),
        }
    }

    /// A bridge for each sandbox in `live` (those with a screen socket now) and for no other: each new one gets a fresh
    /// FIFO in its folder, which already exists since its listener made it; each one gone, or whose thread or FIFO
    /// went, is stopped and made again if still live.
    pub fn keep(&mut self, paths: &Paths, live: &BTreeSet<String>) {
        self.running
            .retain(|slug, bridge| live.contains(slug) && bridge.sound());
        for slug in live {
            if self.running.contains_key(slug) {
                continue;
            }
            match Bridge::start(paths, slug, &self.how) {
                Ok(bridge) => {
                    self.running.insert(slug.clone(), bridge);
                }
                Err(err) => {
                    crate::ui::warn(&format!("{slug} has no sound on this screen: {}", err.0))
                }
            }
        }
    }

    #[cfg(test)]
    fn serving(&self) -> BTreeSet<String> {
        self.running.keys().cloned().collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FAST: Timing = Timing {
        idle: Duration::from_millis(300),
        retry: Duration::from_millis(100),
    };

    /// A bridge whose player appends what it is given to `out` (and writes `done` once its stdin closes), named `Work`.
    fn into_file(out: &Path, done: &Path) -> How {
        let script = format!(
            "cat >> '{}'; echo done > '{}'",
            out.display(),
            done.display()
        );
        How {
            argv: Arc::new(move |_, _| vec!["sh".into(), "-c".into(), script.clone()]),
            name: Arc::new(|_| Some("Work".into())),
            timing: FAST,
        }
    }

    fn folders(paths: &Paths, slugs: &[&str]) {
        for slug in slugs {
            fs::create_dir_all(super::super::directory(paths, slug).unwrap()).unwrap();
        }
    }

    fn slugs(names: &[&str]) -> BTreeSet<String> {
        names.iter().map(|name| name.to_string()).collect()
    }

    /// Writes into a sandbox's FIFO as its sink would: without blocking, the bridge holding the read end.
    fn write_into(path: &Path, bytes: &[u8]) {
        let mut fifo = OpenOptions::new()
            .write(true)
            .custom_flags(libc::O_NONBLOCK)
            .open(path)
            .unwrap();
        fifo.write_all(bytes).unwrap();
    }

    /// Waits up to two seconds for `ready`.
    fn soon(ready: impl Fn() -> bool) -> bool {
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline {
            if ready() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        ready()
    }

    #[test]
    fn the_pipe_is_in_each_sandboxs_own_screen_folder_and_never_traverses() {
        let paths = Paths::under(Path::new("/tmp/os"));
        assert_eq!(
            pipe_path(&paths, "work").unwrap(),
            Path::new("/tmp/os/run/user/1990/intentic/screen/work/sound")
        );
        for slug in ["../work", "/work", "work/other", "", "a..b"] {
            assert!(pipe_path(&paths, slug).is_err(), "{slug}");
        }
    }

    #[test]
    fn the_player_plays_one_raw_stream_named_after_the_sandbox() {
        let argv = player_argv("work", "Work");
        assert_eq!(
            argv[..12],
            [
                "pw-cat",
                "--playback",
                "--raw",
                "--format",
                "s16",
                "--rate",
                "48000",
                "--channels",
                "2",
                "--latency",
                "1024",
                "--properties"
            ]
        );
        assert_eq!(argv.len(), 14);
        assert_eq!(argv[13], "-");
        let properties: serde_json::Value = serde_json::from_str(&argv[12]).unwrap();
        assert_eq!(
            properties,
            json!({
                "media.name": "Work",
                "application.name": "Work",
                "node.name": "intentic-sandbox-work",
                "node.description": "Work",
            })
        );
        // A name with JSON's and SPA's own punctuation in it stays inside its value.
        let hostile = "a\" , \"node.name\": \"x\" } { = ";
        let properties: serde_json::Value =
            serde_json::from_str(&player_argv("work", hostile)[12]).unwrap();
        assert_eq!(properties["media.name"], hostile);
        assert_eq!(properties["node.name"], "intentic-sandbox-work");
    }

    #[test]
    fn a_stream_is_shown_under_the_sandboxs_clean_name_or_its_slug() {
        assert_eq!(shown_as("work", Some("Work")), "Work");
        assert_eq!(shown_as("work", Some("  Gaming\n PC\u{7}  ")), "Gaming PC");
        assert_eq!(shown_as("work", None), "work");
        assert_eq!(shown_as("work", Some(" \n\t")), "work");
        assert_eq!(
            shown_as("work", Some(&"ą".repeat(100))).chars().count(),
            NAME_LIMIT
        );
    }

    #[test]
    fn only_whole_frames_go_on_and_a_full_player_drops_rather_than_waits() {
        let mut carry = Vec::new();
        assert_eq!(whole_frames(&mut carry, &[1, 2, 3]), Vec::<u8>::new());
        assert_eq!(whole_frames(&mut carry, &[4, 5, 6]), vec![1, 2, 3, 4]);
        assert_eq!(carry, vec![5, 6]);
        assert_eq!(whole_frames(&mut carry, &[7, 8]), vec![5, 6, 7, 8]);
        assert!(carry.is_empty());
        assert!(admits(0, CHUNK));
        assert!(admits(HELD - CHUNK, CHUNK));
        assert!(!admits(HELD - CHUNK + FRAME, CHUNK));
        assert_eq!(HELD, 9600, "50 ms of 48 kHz 16-bit stereo");
        assert!(silent(&[0; 8]) && !silent(&[0, 0, 1, 0]));
    }

    #[test]
    fn a_player_that_reads_nothing_holds_at_most_fifty_milliseconds() {
        let mut player = Player::start(&["sh".into(), "-c".into(), "sleep 5".into()]).unwrap();
        assert_eq!(player.queued().unwrap(), 0);
        let mut dropped = 0;
        for _ in 0..10 {
            dropped += player.offer(&[1; CHUNK]).unwrap();
        }
        assert_eq!(player.queued().unwrap(), 2 * CHUNK);
        assert_eq!(dropped, 8 * CHUNK);
        player.end(false);
    }

    #[test]
    fn sound_reaches_the_player_behind_a_cushion_and_silence_starts_none() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::under(dir.path());
        folders(&paths, &["work"]);
        let (out, done) = (dir.path().join("out"), dir.path().join("done"));
        let mut bridges = Bridges::new(&paths, into_file(&out, &done));
        bridges.keep(&paths, &slugs(&["work"]));
        let pipe = pipe_path(&paths, "work").unwrap();
        assert!(is_fifo(&pipe).is_some());
        write_into(&pipe, &[0; 8192]);
        std::thread::sleep(Duration::from_millis(200));
        assert!(!out.exists(), "silence started a player");
        // A frame split across two writes arrives whole.
        write_into(&pipe, &[0x11; 4094]);
        write_into(&pipe, &[0x11; 2]);
        let want = CUSHION + 4096;
        assert!(soon(
            || fs::metadata(&out).is_ok_and(|m| m.len() as usize >= want)
        ));
        let played = fs::read(&out).unwrap();
        assert_eq!(played.len(), want);
        assert!(played[..CUSHION].iter().all(|byte| *byte == 0));
        assert!(played[CUSHION..].iter().all(|byte| *byte == 0x11));
        // Silence for longer than `idle` ends the player: its stdin closes.
        assert!(soon(|| done.exists()));
        drop(bridges);
        assert!(is_fifo(&pipe).is_none());
    }

    #[test]
    fn only_sandboxes_with_a_live_socket_keep_a_pipe_and_a_withdrawn_one_loses_it_at_once() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::under(dir.path());
        folders(&paths, &["home", "work", "left"]);
        // A FIFO a service before this one left behind is swept.
        let left = pipe_path(&paths, "left").unwrap();
        make_pipe(&left).unwrap();
        let (out, done) = (dir.path().join("out"), dir.path().join("done"));
        let mut bridges = Bridges::new(&paths, into_file(&out, &done));
        assert!(is_fifo(&left).is_none());
        let (home, work) = (
            pipe_path(&paths, "home").unwrap(),
            pipe_path(&paths, "work").unwrap(),
        );
        bridges.keep(&paths, &slugs(&["home", "work"]));
        assert_eq!(bridges.serving(), slugs(&["home", "work"]));
        let kept = is_fifo(&work).unwrap();
        assert!(is_fifo(&home).is_some());
        // The sound plays; withdrawn, the player is killed rather than played out.
        write_into(&home, &[0x22; 4096]);
        assert!(soon(|| out.exists()));
        let started = Instant::now();
        bridges.keep(&paths, &slugs(&["work"]));
        assert!(started.elapsed() < Duration::from_millis(500));
        assert_eq!(bridges.serving(), slugs(&["work"]));
        assert!(is_fifo(&home).is_none());
        assert_eq!(
            is_fifo(&work),
            Some(kept),
            "a sandbox still live keeps its FIFO"
        );
        // A FIFO replaced under a bridge is a bridge to make again.
        fs::remove_file(&work).unwrap();
        bridges.keep(&paths, &slugs(&["work"]));
        assert!(is_fifo(&work).is_some());
        bridges.keep(&paths, &BTreeSet::new());
        assert!(bridges.serving().is_empty());
        assert!(is_fifo(&work).is_none());
        // A slug that is not one gets nothing, and a folder that is not there gets no FIFO.
        bridges.keep(&paths, &slugs(&["../escape", "gone"]));
        assert!(bridges.serving().is_empty());
    }

    #[test]
    fn a_player_that_will_not_start_is_tried_again_later_and_the_pipe_still_drains() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::under(dir.path());
        folders(&paths, &["work"]);
        let how = How {
            argv: Arc::new(|_, _| vec!["/nonexistent/pw-cat".into()]),
            name: Arc::new(|_| None),
            timing: FAST,
        };
        let mut bridges = Bridges::new(&paths, how);
        bridges.keep(&paths, &slugs(&["work"]));
        let pipe = pipe_path(&paths, "work").unwrap();
        // More than the FIFO holds: written without blocking only if the bridge keeps reading.
        for _ in 0..8 {
            write_into(&pipe, &[0x33; CHUNK]);
            std::thread::sleep(Duration::from_millis(30));
        }
        assert_eq!(bridges.serving(), slugs(&["work"]));
        drop(bridges);
    }
}
