//! Recording a part of a monitor, by `wf-recorder`: VP9 and Opus in a WebM, which every browser plays and nobody pays for.
//! The image's recorder packs nothing else (`_hosts/os/nix/desktop.nix`).

use std::fs::File;
use std::io::{self, BufRead as _, BufReader, Read, Seek, SeekFrom};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Arc, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use super::super::programs::Rect;

/// What is heard on it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Sound {
    #[default]
    None,
    /// What this computer plays.
    Computer,
    Microphone,
}

pub struct Recorder {
    child: Child,
    end: Arc<End>,
    file: PathBuf,
    /// When its first frame came. A recorder still being read from a busy disk has none for seconds.
    began: Arc<OnceLock<Instant>>,
}

/// The recorder's words. Every frame is taken, changed or not (`--no-damage`): it otherwise waits for the next change, so on
/// a screen that stands still the recording had no length, and stopping it took until something moved. Pure.
fn words(output: &str, part: Rect, sound: Sound, frames: u32, file: &Path) -> Vec<String> {
    let mut words: Vec<String> = [
        "--overwrite",
        "--no-damage",
        "--output",
        output,
        "--codec",
        "libvpx-vp9",
        "--pixel-format",
        "yuv420p",
        "--codec-param",
        "deadline=realtime",
        "--codec-param",
        "cpu-used=8",
        "--codec-param",
        "row-mt=1",
        "--codec-param",
        "tile-columns=2",
        // As fine as it takes, whatever that comes to: scrolling text 42 dB from the screen, in 4 Mbit/s at 60 frames of
        // full HD, for 20 ms of one core a frame (2026-12-27).
        "--codec-param",
        "crf=36",
        "--codec-param",
        "b=0",
        // Said of its pixels, and true of them: the recorder calls them full-range otherwise, and players draw white grey.
        "--filter",
        "scale=out_color_matrix=bt709:out_range=tv",
        "--codec-param",
        "color_range=tv",
        "--codec-param",
        "colorspace=bt709",
        "--codec-param",
        "color_primaries=bt709",
        "--codec-param",
        "color_trc=bt709",
    ]
    .map(str::to_string)
    .into();
    let Rect {
        x,
        y,
        width,
        height,
    } = part;
    words.extend(["--geometry".into(), format!("{x},{y} {width}x{height}")]);
    words.extend(["--framerate".into(), frames.to_string()]);
    let heard = match sound {
        Sound::None => None,
        Sound::Computer => Some("--audio=@DEFAULT_MONITOR@"),
        Sound::Microphone => Some("--audio=@DEFAULT_SOURCE@"),
    };
    words.extend(heard.map(str::to_string));
    words.extend(heard.map(|_| "--audio-codec=libopus".into()));
    words.extend(["--file".into(), file.display().to_string()]);
    words
}

/// The most pixels a frame has at 60 of them a second, which an ordinary laptop still packs as they come: full HD.
const SMOOTH: u64 = 1920 * 1080;

/// How many frames a second a part of this many pixels is recorded at. Pure.
pub fn frames(pixels: u64) -> u32 {
    if pixels <= SMOOTH {
        60
    } else {
        30
    }
}

/// Whether this line of the recorder's is said as it writes the first frame. Pure.
fn is_begun(line: &str) -> bool {
    line.starts_with("Output #0")
}

impl Recorder {
    /// `begun` is run, on a thread of its own, once there is a first frame.
    pub fn start(
        output: &str,
        part: Rect,
        sound: Sound,
        frames: u32,
        file: PathBuf,
        begun: impl Fn() + Send + 'static,
    ) -> Result<Self, String> {
        let mut command = Command::new("wf-recorder");
        command
            .args(words(output, part, sound, frames, &file))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
        let began = Arc::new(OnceLock::new());
        let first = began.clone();
        let heard = move |line: &str| {
            if is_begun(line) && first.set(Instant::now()).is_ok() {
                begun();
            }
        };
        let (child, end) = with_the_app(command, heard)
            .map_err(|error| format!("The recording did not start: {error}"))?;
        Ok(Recorder {
            child,
            end,
            file,
            began,
        })
    }

    /// How long it is by now, once there is any of it.
    pub fn lasted(&self) -> Option<Duration> {
        self.began.get().map(Instant::elapsed)
    }

    /// Its end, for another thread to wait for: it may come by itself, on a full disk say.
    pub fn end(&self) -> Arc<End> {
        self.end.clone()
    }

    /// Ends it, and the file with its index, without which it plays but cannot be gone through. Blocks for the moment that takes.
    pub fn stop(mut self) -> Result<PathBuf, String> {
        self.interrupt();
        if !self.end.comes(Some(ENDS_WITHIN)) {
            let _ = self.child.kill();
        }
        let _ = self.child.wait();
        self.whole()
    }

    /// Ends it, and nothing of it stays.
    pub fn throw_away(mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_file(&self.file);
    }

    fn interrupt(&self) {
        let pid = libc::pid_t::try_from(self.child.id()).unwrap_or(0);
        if pid > 0 {
            // SAFETY: a signal to a child of ours that was not waited for yet, so the number is still its own.
            unsafe { libc::kill(pid, libc::SIGINT) };
        }
    }

    fn whole(self) -> Result<PathBuf, String> {
        match File::open(&self.file).and_then(is_whole) {
            Ok(true) => Ok(self.file),
            Ok(false) => {
                // As large as it was long, and on a disk that may be full of it.
                let _ = std::fs::remove_file(&self.file);
                Err("it broke off before its end was written".into())
            }
            Err(error) => Err(format!("nothing of it was written: {error}")),
        }
    }
}

/// Whether a WebM is all there. Its header is followed by one element with the rest, whose length says that it is not known
/// until everything is written, the index last (RFC 8794, 6.2).
fn is_whole(mut file: impl Read + Seek) -> io::Result<bool> {
    let ends = file.seek(SeekFrom::End(0))?;
    file.rewind()?;
    let within = |long: Option<u64>, at: u64| long.and_then(|long| at.checked_add(long));
    let (HEADER, long) = element(&mut file)? else {
        return Ok(false);
    };
    let at = file.stream_position()?;
    let Some(rest) = within(long, at).filter(|rest| *rest < ends) else {
        return Ok(false);
    };
    file.seek(SeekFrom::Start(rest))?;
    let (SEGMENT, long) = element(&mut file)? else {
        return Ok(false);
    };
    let at = file.stream_position()?;
    Ok(within(long, at).is_some_and(|last| last <= ends))
}

const HEADER: [u8; 4] = [0x1a, 0x45, 0xdf, 0xa3];
const SEGMENT: [u8; 4] = [0x18, 0x53, 0x80, 0x67];

/// An element's name, of four bytes, and its length, which is as many bytes long as its first one has zeros before its first
/// one. None while the length is not known: every other bit is one.
fn element(file: &mut impl Read) -> io::Result<([u8; 4], Option<u64>)> {
    let (mut name, mut first) = ([0; 4], [0; 1]);
    if !filled(file, &mut name)? || !filled(file, &mut first)? {
        return Ok((name, None));
    }
    let more = first[0].leading_zeros() as usize;
    let mut bytes = [0; 8];
    if more > 7 || !filled(file, &mut bytes[8 - more..])? {
        return Ok((name, None));
    }
    let bits = 7 * (more + 1);
    let ones = (1 << bits) - 1;
    let long = (u64::from(first[0]) << (8 * more) | u64::from_be_bytes(bytes)) & ones;
    Ok((name, (long != ones).then_some(long)))
}

/// Whether the file went on for as long as `bytes`.
fn filled(file: &mut impl Read, bytes: &mut [u8]) -> io::Result<bool> {
    match file.read_exact(bytes) {
        Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => Ok(false),
        read => read.map(|()| true),
    }
}

const ENDS_WITHIN: Duration = Duration::from_secs(8);

/// The end of a program, as the kernel tells of it: a descriptor of the process, which has something to read once it is over.
pub struct End(OwnedFd);

impl End {
    fn of(child: &Child) -> io::Result<Self> {
        // SAFETY: the number is of a child of ours that was not waited for yet.
        let end = unsafe { libc::syscall(libc::SYS_pidfd_open, child.id(), 0) };
        let end = RawFd::try_from(end).unwrap_or(-1);
        if end < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: a new descriptor, which nothing else holds.
        Ok(End(unsafe { OwnedFd::from_raw_fd(end) }))
    }

    /// Blocks until it came, or for as long as `within`. Whether it did.
    pub fn comes(&self, within: Option<Duration>) -> bool {
        let until = within.map(|within| Instant::now() + within);
        loop {
            let left = until.map_or(-1, |until| {
                let left = until.saturating_duration_since(Instant::now());
                libc::c_int::try_from(left.as_millis()).unwrap_or(libc::c_int::MAX)
            });
            let mut asked = libc::pollfd {
                fd: self.0.as_raw_fd(),
                events: libc::POLLIN,
                revents: 0,
            };
            // SAFETY: one entry, alive for as long as the call.
            let said = unsafe { libc::poll(&mut asked, 1, left) };
            // A signal of the app's own cuts the wait short, and it goes on.
            if said >= 0 || io::Error::last_os_error().kind() != io::ErrorKind::Interrupted {
                return said > 0;
            }
        }
    }
}

/// Starts a program that ends as the app does: on an update say, which leaves a recording whole up to there.
///
/// The kernel ends it with the thread that started it, not with the app (`PR_SET_PDEATHSIG`), and one lent for a call is
/// taken back seconds after it. So it gets a thread of its own, which goes when it does, and hands each line it says on its
/// error output to `heard`.
fn with_the_app(
    mut command: Command,
    heard: impl Fn(&str) + Send + 'static,
) -> io::Result<(Child, Arc<End>)> {
    use std::os::unix::process::CommandExt as _;
    // SAFETY: prctl is async-signal-safe and touches nothing of the parent's memory.
    unsafe {
        command.pre_exec(|| {
            if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGINT) != 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let (tell, hear) = mpsc::channel();
    std::thread::Builder::new()
        .name("recorder".into())
        .spawn(move || {
            let mut begun = begin(command);
            let going = begun.as_mut().ok();
            let going = going.map(|(child, end)| (child.stderr.take(), end.clone()));
            let _ = tell.send(begun);
            let Some((says, end)) = going else {
                return;
            };
            // To its end, understood or not: one whose words nobody takes stands still once the pipe is full.
            for line in says
                .into_iter()
                .flat_map(|says| BufReader::new(says).split(b'\n'))
            {
                let Ok(line) = line else { break };
                heard(&String::from_utf8_lossy(&line));
            }
            end.comes(None);
        })?;
    hear.recv().map_err(io::Error::other)?
}

fn begin(mut command: Command) -> io::Result<(Child, Arc<End>)> {
    let mut child = command.spawn()?;
    match End::of(&child) {
        Ok(end) => Ok((child, Arc::new(end))),
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            Err(error)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn said(sound: Sound) -> String {
        let part = Rect {
            x: 1920,
            y: 32,
            width: 640,
            height: 480,
        };
        words("DP-1", part, sound, 60, Path::new("/tmp/a b.webm")).join(" ")
    }

    #[test]
    fn the_part_of_the_monitor_is_recorded_with_the_sound_asked_for() {
        let silent = said(Sound::None);
        assert!(silent.contains("--output DP-1"), "{silent}");
        assert!(silent.contains("--geometry 1920,32 640x480"), "{silent}");
        assert!(
            silent.ends_with("--framerate 60 --file /tmp/a b.webm"),
            "{silent}"
        );
        assert!(silent.contains("--no-damage"), "a still screen: {silent}");
        assert!(!silent.contains("--audio"), "{silent}");
        assert!(silent.contains("--codec libvpx-vp9"), "{silent}");
        for word in ["out_range=tv", "color_range=tv", "colorspace=bt709"] {
            assert!(silent.contains(word), "white is white: {silent}");
        }
        assert!(said(Sound::Computer).contains("--audio=@DEFAULT_MONITOR@ --audio-codec=libopus"));
        assert!(said(Sound::Microphone).contains("--audio=@DEFAULT_SOURCE@"));
    }

    #[test]
    fn the_end_of_a_program_is_heard_as_it_comes_and_not_before() {
        let mut child = Command::new("cat")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let end = End::of(&child).unwrap();
        assert!(!end.comes(Some(Duration::from_millis(20))), "it goes on");
        drop(child.stdin.take());
        assert!(end.comes(None));
        assert!(child.wait().unwrap().success());
        assert!(end.comes(None), "asked again after it was waited for");
    }

    // It stopped ten seconds in, when the thread that had started it was taken back.
    #[test]
    fn a_recording_goes_on_after_the_thread_that_asked_for_it_is_gone() {
        let asked = std::thread::spawn(|| {
            let (tell, hear) = mpsc::channel();
            let mut command = Command::new("sh");
            command
                .args(["-c", "echo \"Output #0, webm\" >&2; exec cat"])
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::piped());
            let going = with_the_app(command, move |line| {
                let _ = tell.send(is_begun(line));
            });
            (going.unwrap(), hear)
        });
        let ((mut child, end), hear) = asked.join().unwrap();
        assert!(hear.recv().unwrap(), "its first frame");
        assert!(!end.comes(Some(Duration::from_millis(200))), "it goes on");
        drop(child.stdin.take());
        assert!(end.comes(None));
        assert!(child.wait().unwrap().success());
    }

    #[test]
    fn a_recording_is_whole_once_its_length_is_written_and_all_of_it_is_there() {
        let whole = |parts: &[&[u8]]| is_whole(io::Cursor::new(parts.concat())).unwrap();
        let begins = [&HEADER[..], &[0x84], &[7; 4]].concat();
        let of = |long: u64| {
            let [_, long @ ..] = long.to_be_bytes();
            [&SEGMENT[..], &[1], &long].concat()
        };
        let not_known = [&SEGMENT[..], &[1], &[0xff; 7]].concat();
        assert!(whole(&[&begins, &of(100), &[7; 100]]));
        assert!(whole(&[&begins, &SEGMENT, &[0x40, 100], &[7; 100]]));
        assert!(!whole(&[&begins, &not_known, &[7; 100]]), "ended at once");
        assert!(!whole(&[&begins, &of(100), &[7; 99]]), "a full disk");
        assert!(!whole(&[&begins, &of(u64::MAX >> 9), &[7; 99]]));
        assert!(!whole(&[&begins, &SEGMENT]) && !whole(&[&begins]));
        assert!(!whole(&[]) && !whole(&[b"\0\0\0\x20ftypisom", &[7; 100]]));
    }

    #[test]
    fn a_large_part_is_recorded_at_half_the_frames() {
        assert_eq!((frames(1920 * 1080), frames(3840 * 2160)), (60, 30));
    }
}
