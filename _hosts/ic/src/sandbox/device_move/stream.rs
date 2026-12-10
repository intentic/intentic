use std::io::{Read, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{RecvTimeoutError, Sender};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::say;
use super::wire::{Kind, Sealer, MAX_RECORD};
use crate::engine::moves;
use crate::util::{bail, Fail, Result};

/* A SECTION OF THE STREAM: one process's output on the source (a volume's tar, a `docker save`) becomes one process's
input on the target (its tar -x, a `docker load`), sealed record by record between them. engine/moves.rs's `pipe` does
the same between two docker CLIs on one PC; here the middle is the move's encrypted channel. A process that moves no
byte for the stall limit is killed rather than waited on, on either end. */

/// One step's progress lines across every section it sends or takes (`warm`, `sending`, `receiving`): bytes so far
/// and the step's whole, said at most every two seconds and once more at the end of each section.
pub struct Tally {
    slug: String,
    pub step: &'static str,
    pub done: u64,
    pub total: u64,
    said: Instant,
}

impl Tally {
    pub fn new(slug: &str, step: &'static str, total: u64) -> Tally {
        Tally {
            slug: slug.to_string(),
            step,
            done: 0,
            total,
            said: Instant::now(),
        }
    }

    /// `count` more bytes moved; said when the last line is two seconds old.
    pub fn add(&mut self, count: u64) {
        self.done += count;
        if self.said.elapsed() > Duration::from_secs(2) {
            self.say();
        }
    }

    pub fn say(&mut self) {
        self.said = Instant::now();
        say(
            &self.slug,
            self.step,
            json!({ "done": self.done, "total": self.total.max(self.done) }),
        );
    }
}

/// One section to send: what it is, the process whose stdout it is, and what closes it.
pub struct Section {
    pub begin: Value,
    pub command: Command,
    /// What the process reads on its stdin (the paths a look's tar takes), else nothing.
    pub input: Option<std::fs::File>,
    pub finish: Value,
    /// Read while the sandbox runs: tar's "file changed as we read it" (its exit 1) is expected, since the next look
    /// sees the change and sends it again. Under stop, and on a cold move, every exit but 0 is a failure.
    pub live: bool,
}

/// Run the section's process and send its stdout as one section: Begin, its bytes, Finish. Answers the bytes sent.
pub fn send(
    sealer: &mut Sealer,
    to: &mut impl Write,
    section: Section,
    tally: &mut Tally,
) -> Result<u64> {
    let Section {
        begin,
        mut command,
        input,
        finish,
        live,
    } = section;
    sealer.send(to, Kind::Begin, begin.to_string().as_bytes())?;
    command
        .stdin(input.map_or_else(Stdio::null, Stdio::from))
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = command
        .spawn()
        .map_err(|error| Fail(format!("could not run docker: {error}")))?;
    let said = moves::tail_of(child.stderr.take());
    let moved = Arc::new(Moved::default());
    let mut watch = Watch::start(child.id(), Arc::clone(&moved));
    let mut input = child.stdout.take().expect("piped above");
    let mut buffer = vec![0u8; MAX_RECORD];
    let mut sent: Result<()> = Ok(());
    loop {
        let read = match input.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => read,
            Err(error) => {
                sent = Err(Fail(format!("reading it failed: {error}")));
                break;
            }
        };
        if let Err(error) = sealer.send(to, Kind::Data, &buffer[..read]) {
            sent = Err(error);
            break;
        }
        moved.add(read as u64);
        tally.add(read as u64);
    }
    if sent.is_err() {
        moves::kill_pid(child.id());
    }
    let status = child.wait();
    let stalled = watch.stop();
    sent?;
    if stalled {
        bail!(
            "reading it stopped moving for {} minutes.",
            moves::STALL.as_secs() / 60
        );
    }
    let accepted = |code: Option<i32>| code == Some(0) || (live && code == Some(1));
    if !status.is_ok_and(|status| accepted(status.code())) {
        let words = said
            .recv_timeout(Duration::from_secs(5))
            .unwrap_or_default();
        bail!("reading it failed: {}", moves::copy_diagnostic(&words));
    }
    tally.say();
    sealer.send(to, Kind::Finish, finish.to_string().as_bytes())?;
    Ok(moved.load())
}

/// Run `command` to its end, `input` on its stdin, its stdout written to `path`, killed if it has not ended within
/// `limit`. Answers its exit code (None when killed or signalled) and the last of what it said on stderr.
pub fn capture_to(
    mut command: Command,
    input: Option<std::fs::File>,
    path: &std::path::Path,
    limit: Duration,
) -> Result<(Option<i32>, String)> {
    command
        .stdin(input.map_or_else(Stdio::null, Stdio::from))
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = command
        .spawn()
        .map_err(|error| Fail(format!("could not run docker: {error}")))?;
    let said = moves::tail_of(child.stderr.take());
    let mut watch = Watch::start_with(
        child.id(),
        Arc::new(Moved::default()),
        limit,
        moves::kill_pid,
    );
    let mut stdout = child.stdout.take().expect("piped above");
    let copied = std::fs::File::create(path)
        .and_then(|mut file| std::io::copy(&mut stdout, &mut file).and_then(|_| file.sync_all()));
    if copied.is_err() {
        moves::kill_pid(child.id());
    }
    let status = child.wait();
    let killed = watch.stop();
    copied.map_err(|error| Fail(format!("could not keep a volume's file list: {error}")))?;
    if killed {
        bail!(
            "listing a volume's files took over {} minutes.",
            limit.as_secs() / 60
        );
    }
    let words = said
        .recv_timeout(Duration::from_secs(5))
        .unwrap_or_default();
    Ok((status.ok().and_then(|status| status.code()), words))
}

/// The target's end of a section: a process whose stdin takes the section's bytes.
pub struct Incoming {
    child: Child,
    stdin: Option<ChildStdin>,
    said: std::sync::mpsc::Receiver<String>,
    moved: Arc<Moved>,
    watch: Watch,
}

impl Incoming {
    pub fn start(mut command: Command) -> Result<Incoming> {
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
        let mut child = command
            .spawn()
            .map_err(|error| Fail(format!("could not run docker: {error}")))?;
        let said = moves::tail_of(child.stderr.take());
        let stdin = child.stdin.take();
        let moved = Arc::new(Moved::default());
        let watch = Watch::start(child.id(), Arc::clone(&moved));
        Ok(Incoming {
            child,
            stdin,
            said,
            moved,
            watch,
        })
    }

    pub fn write(&mut self, bytes: &[u8]) -> Result<u64> {
        let stdin = self.stdin.as_mut().expect("open until closed");
        if let Err(error) = stdin.write_all(bytes) {
            let words = self
                .said
                .recv_timeout(Duration::from_secs(5))
                .unwrap_or_default();
            bail!(
                "writing it failed ({error}): {}",
                moves::copy_diagnostic(&words)
            );
        }
        Ok(self.moved.add(bytes.len() as u64))
    }

    /// The section is over: end its input and wait for the process to say it took all of it.
    pub fn close(mut self) -> Result<u64> {
        drop(self.stdin.take());
        let status = self.child.wait();
        let stalled = self.watch.stop();
        if stalled {
            bail!(
                "writing it stopped moving for {} minutes.",
                moves::STALL.as_secs() / 60
            );
        }
        if !status.is_ok_and(|status| status.success()) {
            let words = self
                .said
                .recv_timeout(Duration::from_secs(5))
                .unwrap_or_default();
            bail!("writing it failed: {}", moves::copy_diagnostic(&words));
        }
        Ok(self.moved.load())
    }

    /// The stream broke mid-section: end the process without waiting on it.
    pub fn abandon(mut self) {
        moves::kill_pid(self.child.id());
        drop(self.stdin.take());
        let _ = self.child.wait();
        self.watch.stop();
    }
}

/// The bytes a section has moved, and when the last of them moved: what the stall watch measures quiet from.
struct Moved {
    bytes: AtomicU64,
    began: Instant,
    /// Milliseconds since `began` at the last move.
    at: AtomicU64,
}

impl Default for Moved {
    fn default() -> Moved {
        Moved {
            bytes: AtomicU64::new(0),
            began: Instant::now(),
            at: AtomicU64::new(0),
        }
    }
}

impl Moved {
    /// `count` more bytes moved, now; answers the total.
    fn add(&self, count: u64) -> u64 {
        self.at
            .store(self.began.elapsed().as_millis() as u64, Ordering::SeqCst);
        self.bytes.fetch_add(count, Ordering::SeqCst) + count
    }

    fn load(&self) -> u64 {
        self.bytes.load(Ordering::SeqCst)
    }

    /// How long since the last byte moved (since the start, before any did).
    fn quiet(&self) -> Duration {
        self.began
            .elapsed()
            .saturating_sub(Duration::from_millis(self.at.load(Ordering::SeqCst)))
    }
}

/// Kills a process that moves no byte for the stall limit. Its thread sleeps until the limit would be up since the last
/// byte moved, so it wakes about once per STALL while bytes flow, and its stop is heard at once.
struct Watch {
    finish: Option<Sender<()>>,
    stalled: Arc<AtomicBool>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl Watch {
    fn start(pid: u32, moved: Arc<Moved>) -> Watch {
        Watch::start_with(pid, moved, moves::STALL, moves::kill_pid)
    }

    fn start_with(pid: u32, moved: Arc<Moved>, limit: Duration, kill: fn(u32)) -> Watch {
        let (finish, finished) = std::sync::mpsc::channel::<()>();
        let stalled = Arc::new(AtomicBool::new(false));
        let thread = {
            let stalled = Arc::clone(&stalled);
            std::thread::spawn(move || {
                // allow(product-polling): the stall watchdog: it wakes when the limit would be up since the last byte moved, and its stop ends it at once.
                loop {
                    let quiet = moved.quiet();
                    if quiet >= limit {
                        stalled.store(true, Ordering::SeqCst);
                        kill(pid);
                        return;
                    }
                    if !matches!(
                        finished.recv_timeout(limit - quiet),
                        Err(RecvTimeoutError::Timeout)
                    ) {
                        return;
                    }
                }
            })
        };
        Watch {
            finish: Some(finish),
            stalled,
            thread: Some(thread),
        }
    }

    fn stop(&mut self) -> bool {
        drop(self.finish.take());
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
        self.stalled.load(Ordering::SeqCst)
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::super::wire::pair;
    use super::*;
    use std::io::Cursor;

    static KILLED: AtomicU64 = AtomicU64::new(0);
    fn note_kill(pid: u32) {
        KILLED.store(u64::from(pid), Ordering::SeqCst);
    }

    #[test]
    fn a_move_resets_the_quiet_the_stall_watch_measures() {
        let moved = Moved {
            bytes: AtomicU64::new(0),
            began: Instant::now() - Duration::from_secs(600),
            at: AtomicU64::new(0),
        };
        assert!(moved.quiet() >= Duration::from_secs(600));
        assert_eq!(moved.add(5), 5);
        assert!(moved.quiet() < Duration::from_secs(60));
        assert_eq!(moved.load(), 5);
    }

    #[test]
    fn the_stall_watch_stops_at_once_and_kills_only_a_process_quiet_for_the_limit() {
        // An hour's limit: only the stop can end this watch, and it does without waiting on it.
        let mut flowing = Watch::start_with(
            7,
            Arc::new(Moved::default()),
            Duration::from_secs(3600),
            note_kill,
        );
        let began = Instant::now();
        assert!(!flowing.stop());
        assert!(began.elapsed() < Duration::from_secs(10));
        assert_ne!(KILLED.load(Ordering::SeqCst), 7);
        // Nothing moves: the watch ends by itself at the limit, having killed the process.
        let mut stuck = Watch::start_with(
            9,
            Arc::new(Moved::default()),
            Duration::from_millis(50),
            note_kill,
        );
        let thread = stuck.thread.take().expect("running");
        thread.join().expect("the watch ends by itself");
        assert!(stuck.stop());
        assert_eq!(KILLED.load(Ordering::SeqCst), 9);
    }

    #[test]
    fn a_section_carries_a_processes_output_into_another_process() {
        let (mut sending, mut receiving) = pair("m");
        let mut wire = Vec::new();
        let mut command = Command::new("sh");
        command.args(["-c", "head -c 3000000 /dev/zero | tr '\\0' x"]);
        let mut tally = Tally::new("s", "sending", 3_000_000);
        let sent = send(
            &mut sending.send,
            &mut wire,
            Section {
                begin: json!({ "kind": "volume", "name": "v" }),
                command,
                input: None,
                finish: json!({ "files": 1 }),
                live: false,
            },
            &mut tally,
        )
        .unwrap();
        assert_eq!(sent, 3_000_000);
        assert_eq!(tally.done, 3_000_000);
        let dir = tempfile::tempdir().unwrap();
        let out = dir.path().join("out");
        let mut read = Cursor::new(wire);
        let (kind, begin) = receiving.receive.next(&mut read).unwrap();
        assert_eq!(
            (kind, begin),
            (Kind::Begin, br#"{"kind":"volume","name":"v"}"#.to_vec())
        );
        let mut command = Command::new("sh");
        command.args(["-c", &format!("cat > {}", out.display())]);
        let mut incoming = Incoming::start(command).unwrap();
        loop {
            let (kind, payload) = receiving.receive.next(&mut read).unwrap();
            match kind {
                Kind::Data => {
                    incoming.write(&payload).unwrap();
                }
                Kind::Finish => break,
                other => panic!("{other:?}"),
            }
        }
        assert_eq!(incoming.close().unwrap(), 3_000_000);
        let written = std::fs::read(&out).unwrap();
        assert_eq!(written.len(), 3_000_000);
        assert!(written.iter().all(|b| *b == b'x'));
    }

    #[test]
    fn a_failing_reader_is_a_failed_section() {
        let (mut sending, _) = pair("m");
        let failing = |live| Section {
            begin: json!({}),
            command: {
                let mut command = Command::new("sh");
                command.args(["-c", "echo partial; echo 'tar: broken' >&2; exit 2"]);
                command
            },
            input: None,
            finish: json!({}),
            live,
        };
        let error = send(
            &mut sending.send,
            &mut Vec::new(),
            failing(false),
            &mut Tally::new("s", "sending", 0),
        )
        .unwrap_err();
        assert!(error.0.contains("reading it failed"), "{}", error.0);
        // Exit 2 is a failure even while the sandbox runs; only tar's "changed as we read it" is not.
        assert!(send(
            &mut sending.send,
            &mut Vec::new(),
            failing(true),
            &mut Tally::new("s", "warm", 0)
        )
        .is_err());
    }

    #[test]
    fn a_live_read_takes_tars_changed_file_exit_and_feeds_its_input() {
        let dir = tempfile::tempdir().unwrap();
        let list = dir.path().join("list");
        std::fs::write(&list, b"./a\0./b\0").unwrap();
        let changed = |live| {
            let mut command = Command::new("sh");
            command.args(["-c", "tr '\\0' ' '; exit 1"]);
            Section {
                begin: json!({ "kind": "delta", "name": "v" }),
                command,
                input: Some(std::fs::File::open(&list).unwrap()),
                finish: json!({}),
                live,
            }
        };
        let (mut sending, _) = pair("m");
        assert!(send(
            &mut sending.send,
            &mut Vec::new(),
            changed(false),
            &mut Tally::new("s", "sending", 0)
        )
        .is_err());
        let (mut sending, mut receiving) = pair("m");
        let mut wire = Vec::new();
        let sent = send(
            &mut sending.send,
            &mut wire,
            changed(true),
            &mut Tally::new("s", "warm", 0),
        )
        .unwrap();
        // The paths arrived on its stdin (NULs made spaces): `./a ./b `.
        assert_eq!(sent, 8);
        let mut read = std::io::Cursor::new(wire);
        assert_eq!(receiving.receive.next(&mut read).unwrap().0, Kind::Begin);
        assert_eq!(
            receiving.receive.next(&mut read).unwrap(),
            (Kind::Data, b"./a ./b ".to_vec())
        );
    }

    #[test]
    fn a_capture_keeps_stdout_and_the_exit_code() {
        let dir = tempfile::tempdir().unwrap();
        let out = dir.path().join("out");
        let mut command = Command::new("sh");
        command.args(["-c", "printf 'a\\0b'; echo said >&2; exit 3"]);
        let (code, said) = capture_to(command, None, &out, Duration::from_secs(30)).unwrap();
        assert_eq!(code, Some(3));
        assert!(said.contains("said"));
        assert_eq!(std::fs::read(&out).unwrap(), b"a\0b");
        let mut command = Command::new("sh");
        command.args(["-c", "sleep 30"]);
        assert!(capture_to(command, None, &out, Duration::from_millis(200))
            .unwrap_err()
            .0
            .contains("took over"));
    }
}
