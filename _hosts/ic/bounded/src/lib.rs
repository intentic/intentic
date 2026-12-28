//! A child process with a time limit, and everything it printed.
//!
//! `ic` and the desktop app both wait on short commands (`docker inspect`, `docker run --rm`, `ic sandbox list`)
//! that must not be able to hang the flow waiting on them. They used to carry a copy each, and a fix reached one:
//! ic's killed only the child it spawned, the desktop's killed the whole tree. This is the one copy.

use std::io::Read;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// How a bounded run ended, and what it printed on each stream (as it printed it: nothing is trimmed).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Captured {
    /// The exit code; None when the child did not exit on its own (the deadline ended it, or a signal did).
    pub code: Option<i32>,
    /// The deadline ended it. What it printed before then is still in the two streams.
    pub timed_out: bool,
    pub stdout: String,
    pub stderr: String,
    /// A stream ran past [`KEPT_BYTES`]: what is here is its beginning.
    pub cut: bool,
}

impl Captured {
    /// Exited on its own, with status zero.
    pub fn success(&self) -> bool {
        self.code == Some(0)
    }
}

/// What the deadline kills. `Tree` gives the child a process group of its own on Unix and kills the group, and
/// reaches the tree by parent ids on Windows: the right reach for a shell or a CLI that starts helpers of
/// its own. `Child` leaves the child in its parent's group, so a Ctrl-C at the terminal still reaches it, and kills
/// only it: right for a child that is itself the work (`docker run`, whose container is removed by name).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reach {
    Child,
    Tree,
}

/// How much of each stream is kept. The rest is read, so the child can go on, and dropped.
pub const KEPT_BYTES: usize = 32 * 1024 * 1024;

/// How long the pipes of a child that has exited (or been killed) are waited on. A background process the child
/// left behind inherits them, and would otherwise hold the answer open for as long as it lives.
pub const DRAIN_GRACE: Duration = Duration::from_millis(750);

/// Run `command` to its exit, or kill it at `limit`. stdin is closed. Both pipes drain on threads of their own,
/// because a child blocked writing into a full pipe never exits; its exit is heard the moment it happens (see
/// [`wait_within`]). `Err` only when the child could not be started at all.
pub fn capture(command: Command, limit: Duration, reach: Reach) -> std::io::Result<Captured> {
    run(command, None, limit, reach)
}

/// [`capture`], with `input` written to the child's stdin and stdin then closed: for a secret that must not ride on the
/// command line, where anyone on the machine can read it (`ps`), such as a Wi-Fi password handed to `ic`.
/// Written on a thread of its own, so a child that never reads it cannot hold the deadline up.
pub fn capture_with_input(
    command: Command,
    input: &[u8],
    limit: Duration,
    reach: Reach,
) -> std::io::Result<Captured> {
    run(command, Some(input.to_vec()), limit, reach)
}

fn run(
    command: Command,
    input: Option<Vec<u8>>,
    limit: Duration,
    reach: Reach,
) -> std::io::Result<Captured> {
    let mut command = command;
    if reach == Reach::Tree {
        own_group(&mut command);
    }
    let mut child = command
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    if let (Some(input), Some(mut stdin)) = (input, child.stdin.take()) {
        std::thread::spawn(move || {
            use std::io::Write as _;
            // A child that exits without reading leaves a broken pipe: its exit says what happened, not this write.
            let _ = stdin.write_all(&input);
        });
    }
    let (drained, drains) = channel::<()>();
    let stdout = collect(child.stdout.take(), drained.clone());
    let stderr = collect(child.stderr.take(), drained);
    let (code, timed_out) = match wait_within(&mut child, limit) {
        Ok(Some(status)) => (status.code(), false),
        Ok(None) | Err(_) => {
            if reach == Reach::Tree {
                let _ = kill_tree(child.id(), Signal::Kill);
            }
            let _ = child.kill();
            let _ = child.wait();
            (None, true)
        }
    };
    await_drain(&drains, 2, DRAIN_GRACE);
    let kept = |stream: &Mutex<Kept>| {
        stream
            .lock()
            .map(|held| (String::from_utf8_lossy(&held.bytes).into_owned(), held.cut))
            .unwrap_or_default()
    };
    let (stdout, out_cut) = kept(&stdout);
    let (stderr, err_cut) = kept(&stderr);
    Ok(Captured {
        code,
        timed_out,
        stdout,
        stderr,
        cut: out_cut || err_cut,
    })
}

/// Wait for `child` to exit, at most `limit`: Ok(Some) with its status (reaped), Ok(None) when it still runs at the
/// deadline, which the caller then kills or waits on further. The exit is heard the moment it happens, with nothing
/// waking before it or the deadline: on Windows a wait on the process handle with the deadline as its timeout; on Linux
/// and macOS a thread blocked in `waitid(WNOWAIT)` on the pid, which notices the exit without reaping it (so the pid
/// stays the child's, and `child` is reaped here, by `try_wait`), while this thread waits on its word with the
/// deadline as the timeout. A thread whose wait ran out stays blocked until the child exits, which the caller's kill
/// brings.
pub fn wait_within(child: &mut Child, limit: Duration) -> std::io::Result<Option<ExitStatus>> {
    if let Some(status) = child.try_wait()? {
        return Ok(Some(status));
    }
    exit_within(child, limit)
}

#[cfg(windows)]
fn exit_within(child: &mut Child, limit: Duration) -> std::io::Result<Option<ExitStatus>> {
    use std::os::windows::io::AsRawHandle;
    extern "system" {
        fn WaitForSingleObject(handle: *mut std::ffi::c_void, milliseconds: u32) -> u32;
    }
    const WAIT_OBJECT_0: u32 = 0;
    const WAIT_TIMEOUT: u32 = 258;
    // INFINITE is u32::MAX: a limit past 49 days waits one millisecond short of it.
    let milliseconds = limit.as_millis().min(u128::from(u32::MAX - 1)) as u32;
    // SAFETY: the handle is the child's own, open for as long as `child` lives, which outlasts the call.
    match unsafe { WaitForSingleObject(child.as_raw_handle(), milliseconds) } {
        WAIT_OBJECT_0 | WAIT_TIMEOUT => child.try_wait(),
        _ => Err(std::io::Error::last_os_error()),
    }
}

#[cfg(any(
    target_os = "linux",
    target_os = "android",
    target_os = "macos",
    target_os = "ios"
))]
fn exit_within(child: &mut Child, limit: Duration) -> std::io::Result<Option<ExitStatus>> {
    use std::sync::mpsc::RecvTimeoutError;
    // The C library std already links: `waitid` and its constants, which differ between the two kernels.
    extern "C" {
        fn waitid(idtype: i32, id: u32, info: *mut std::ffi::c_void, options: i32) -> i32;
    }
    const P_PID: i32 = 1;
    #[cfg(any(target_os = "linux", target_os = "android"))]
    const WEXITED: i32 = 0x0000_0004;
    #[cfg(any(target_os = "linux", target_os = "android"))]
    const WNOWAIT: i32 = 0x0100_0000;
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    const WEXITED: i32 = 0x0000_0004;
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    const WNOWAIT: i32 = 0x0000_0020;
    const EINTR: i32 = 4;
    let pid = child.id();
    let (exited, exit) = channel::<()>();
    std::thread::spawn(move || {
        // siginfo_t: 128 bytes on Linux, 104 on macOS; written by the call, read by nobody.
        let mut info = [0u64; 16];
        loop {
            // SAFETY: `info` is larger than either kernel's siginfo_t and lives across the call; WNOWAIT leaves the
            // child unreaped, so `pid` stays the child's until its own `Child` reaps it.
            let waited = unsafe { waitid(P_PID, pid, info.as_mut_ptr().cast(), WEXITED | WNOWAIT) };
            if waited == 0 || std::io::Error::last_os_error().raw_os_error() != Some(EINTR) {
                break;
            }
        }
        let _ = exited.send(());
    });
    match exit.recv_timeout(limit) {
        Ok(()) | Err(RecvTimeoutError::Disconnected) => match child.try_wait()? {
            Some(status) => Ok(Some(status)),
            // waitid answered without the child having exited (it refused the call): what time is left is waited
            // the way a platform without it waits.
            None => poll_within(child, limit),
        },
        Err(RecvTimeoutError::Timeout) => child.try_wait(),
    }
}

#[cfg(not(any(
    windows,
    target_os = "linux",
    target_os = "android",
    target_os = "macos",
    target_os = "ios"
)))]
fn exit_within(child: &mut Child, limit: Duration) -> std::io::Result<Option<ExitStatus>> {
    poll_within(child, limit)
}

/// The fallback where the platform's own wait is not declared here: asked every 25 ms.
#[cfg_attr(windows, allow(dead_code))]
fn poll_within(child: &mut Child, limit: Duration) -> std::io::Result<Option<ExitStatus>> {
    let deadline = Instant::now() + limit;
    // allow(product-polling): only on a platform whose wait on a process is not declared here (not Linux, macOS or Windows), or after waitid refused the call.
    loop {
        if let Some(status) = child.try_wait()? {
            return Ok(Some(status));
        }
        if Instant::now() >= deadline {
            return Ok(None);
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}

/// Give `command` a process group of its own, so one signal reaches everything it starts. Windows reaches the
/// tree through [`windows_tree_kill`] and needs nothing here.
#[cfg(unix)]
pub fn own_group(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    command.process_group(0);
}

#[cfg(not(unix))]
pub fn own_group(_command: &mut Command) {}

/// The PowerShell that ends `pid` and everything it started. NOT `taskkill /T`, which follows parent ids alone: Windows
/// hands a dead parent's id on, csrss.exe and wininit.exe name an smss.exe that ended at boot, and a child that got that
/// id made `/T` end a critical svchost.exe and blue-screen the PC (2026-12-27). A parent starts before its child, so a
/// process counts as one only when it started no earlier. The TypeScript twin: _tools/base/src/node/process-rows.ts.
pub fn windows_tree_kill(pid: u32) -> String {
    [
        "$ErrorActionPreference='SilentlyContinue'",
        "$all=@(Get-CimInstance Win32_Process | Where-Object { $_.CreationDate })",
        &format!("$tree=@($all | Where-Object {{ $_.ProcessId -eq {pid} }})"),
        "if($tree.Count -eq 0){ exit 128 }",
        "for($i=0; $i -lt $tree.Count; $i++){ $p=$tree[$i]; $tree+=@($all | Where-Object { $_.ParentProcessId -eq $p.ProcessId -and $_.ProcessId -ne $p.ProcessId -and $_.CreationDate -ge $p.CreationDate }) }",
        "$tree | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }",
        "exit 0",
    ]
    .join("; ")
}

/// Which signal [`kill_tree`] sends on Unix. Windows has one answer, a forced end, whichever is asked for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Signal {
    Term,
    Kill,
}

/// Signal a child that leads its own process group (see [`own_group`]) and everything it started.
pub fn kill_tree(pid: u32, signal: Signal) -> std::io::Result<std::process::ExitStatus> {
    if cfg!(windows) {
        let mut powershell = Command::new("powershell.exe");
        no_window(&mut powershell);
        return powershell
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                &windows_tree_kill(pid),
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    let flag = match signal {
        Signal::Term => "-TERM",
        Signal::Kill => "-KILL",
    };
    Command::new("kill")
        .args([flag, "--", &format!("-{pid}")])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
}

/// Suppress the console window Windows gives every process a GUI app spawns.
#[cfg(windows)]
pub fn no_window(command: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    command.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
pub fn no_window(_command: &mut Command) {}

/// Wait for `pumps` pipe readers to reach the end of their stream, for at most `grace` in total. True when every
/// one did; false when the window ran out with a reader still parked on a handle somebody else holds open.
pub fn await_drain(drains: &Receiver<()>, pumps: usize, grace: Duration) -> bool {
    let deadline = Instant::now() + grace;
    for _ in 0..pumps {
        if drains
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .is_err()
        {
            return false;
        }
    }
    true
}

/// What was kept of one stream.
#[derive(Default)]
struct Kept {
    bytes: Vec<u8>,
    cut: bool,
}

/// Read one stream to its end on a thread of its own, reporting on `drained` when it gets there. What arrived is
/// readable at any moment, so a finished child's output is kept even while a leftover holder keeps the pipe open.
fn collect(handle: Option<impl Read + Send + 'static>, drained: Sender<()>) -> Arc<Mutex<Kept>> {
    let kept = Arc::new(Mutex::new(Kept::default()));
    let sink = Arc::clone(&kept);
    std::thread::spawn(move || {
        if let Some(mut handle) = handle {
            let mut chunk = [0u8; 8192];
            while let Ok(read) = handle.read(&mut chunk) {
                if read == 0 {
                    break;
                }
                if let Ok(mut held) = sink.lock() {
                    let room = read.min(KEPT_BYTES - held.bytes.len());
                    held.bytes.extend_from_slice(&chunk[..room]);
                    held.cut |= room < read;
                }
            }
        }
        let _ = drained.send(());
    });
    kept
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    fn shell(script: &str) -> Command {
        let mut command = Command::new("sh");
        command.args(["-c", script]);
        command
    }

    #[cfg(unix)]
    #[test]
    fn a_child_that_exits_is_answered_with_its_code_and_both_streams() {
        for reach in [Reach::Child, Reach::Tree] {
            let answer = capture(
                shell("echo out; echo err >&2; exit 3"),
                Duration::from_secs(20),
                reach,
            )
            .expect("sh runs");
            assert_eq!(
                answer,
                Captured {
                    code: Some(3),
                    timed_out: false,
                    stdout: "out\n".to_string(),
                    stderr: "err\n".to_string(),
                    cut: false,
                }
            );
            assert!(!answer.success());
        }
    }

    #[cfg(unix)]
    #[test]
    fn input_reaches_the_childs_stdin_and_then_ends() {
        let answer = capture_with_input(
            shell("read -r line; echo \"got $line\"; cat; echo end"),
            b"secret\nmore\n",
            Duration::from_secs(20),
            Reach::Tree,
        )
        .expect("sh runs");
        assert_eq!(answer.stdout, "got secret\nmore\nend\n");
        assert!(answer.success());
        // A child that never reads its input is not held up by it.
        let ignored = capture_with_input(
            shell("exit 0"),
            &[b'x'; 1 << 20],
            Duration::from_secs(20),
            Reach::Child,
        )
        .expect("sh runs");
        assert!(ignored.success());
    }

    #[cfg(unix)]
    #[test]
    fn a_child_that_prints_without_end_is_heard_out_and_only_its_beginning_is_kept() {
        let answer = capture(
            shell("head -c 40000000 /dev/zero; echo tail >&2; exit 4"),
            Duration::from_secs(60),
            Reach::Child,
        )
        .expect("sh runs");
        assert!(answer.cut);
        assert_eq!(answer.code, Some(4));
        assert_eq!(answer.stdout.len(), KEPT_BYTES);
        assert_eq!(answer.stderr, "tail\n");
    }

    #[cfg(unix)]
    #[test]
    fn a_child_past_its_deadline_is_killed_and_what_it_printed_is_kept() {
        for reach in [Reach::Child, Reach::Tree] {
            let began = Instant::now();
            // `exec`, so under `Child` the killed process IS the sleep rather than a shell leaving it behind.
            let answer = capture(
                shell("echo started; exec sleep 30"),
                Duration::from_millis(300),
                reach,
            )
            .expect("sh runs");
            assert!(answer.timed_out);
            assert_eq!(answer.code, None);
            assert_eq!(answer.stdout, "started\n");
            // Far above the deadline, far below the 30s the child asked for: a hang bound, not a timing.
            assert!(began.elapsed() < Duration::from_secs(10), "{reach:?}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_tree_reach_kills_what_the_child_started_too() {
        let began = Instant::now();
        // No `exec`: the sleep is a grandchild holding both pipes, which only a group kill reaches.
        let answer = capture(
            shell("echo started; sleep 30; true"),
            Duration::from_millis(300),
            Reach::Tree,
        )
        .expect("sh runs");
        assert!(answer.timed_out);
        assert_eq!(answer.stdout, "started\n");
        assert!(began.elapsed() < Duration::from_secs(10));
    }

    /// The Windows shape of `intentic-machine run`: the child exits at once, and the loop it left behind holds its
    /// stdout for as long as the loop lives.
    #[cfg(unix)]
    #[test]
    fn a_background_holder_of_the_pipes_costs_only_the_grace() {
        let began = Instant::now();
        let answer = capture(
            shell("echo started; sleep 20 & exit 0"),
            Duration::from_secs(10),
            Reach::Tree,
        )
        .expect("the child itself exits at once");
        assert!(answer.success());
        assert_eq!(answer.stdout, "started\n");
        assert!(began.elapsed() < Duration::from_secs(5));
    }

    #[cfg(unix)]
    #[test]
    fn a_spawned_child_is_waited_on_until_it_exits_or_the_deadline_and_never_reaped_twice() {
        let mut quick = shell("exit 7").spawn().expect("sh runs");
        let status = wait_within(&mut quick, Duration::from_secs(3600))
            .expect("waited")
            .expect("it exited long before an hour");
        assert_eq!(status.code(), Some(7));
        // Reaped by the wait: the Child answers the same status again rather than an error.
        assert_eq!(
            quick.try_wait().expect("reaped").map(|s| s.code()),
            Some(Some(7))
        );

        let mut slow = shell("exec sleep 30").spawn().expect("sh runs");
        let began = Instant::now();
        assert_eq!(
            wait_within(&mut slow, Duration::from_millis(100)).expect("waited"),
            None
        );
        assert!(began.elapsed() < Duration::from_secs(10));
        // Still running, and the caller's to end: killed, it is heard at once.
        slow.kill().expect("killed");
        let ended = wait_within(&mut slow, Duration::from_secs(10))
            .expect("waited")
            .expect("ended by the kill");
        assert_eq!(ended.code(), None);
    }

    #[test]
    fn a_binary_that_is_not_there_never_started() {
        assert!(capture(
            Command::new("intentic-no-such-binary-here"),
            Duration::from_secs(1),
            Reach::Tree
        )
        .is_err());
    }

    /* A setup run installs resident background agents, and on Windows a detached process inherits the pipes of whoever spawned it. */
    #[test]
    fn a_drain_that_completes_costs_nothing() {
        let (drained, drains) = channel::<()>();
        drained.send(()).expect("first pump reports");
        drained.send(()).expect("second pump reports");

        let started = Instant::now();
        assert!(await_drain(&drains, 2, Duration::from_secs(30)));
        assert!(
            started.elapsed() < Duration::from_secs(1),
            "two pumps that already reported must not wait on the grace at all"
        );
    }

    #[test]
    fn a_pump_that_never_finishes_costs_only_the_grace() {
        let grace = Duration::from_millis(200);
        let (drained, drains) = channel::<()>();
        drained.send(()).expect("the one pump that ends reports");
        // The other end stays alive and silent — a background agent holding the write handle open.
        let _held_open = drained;

        let started = Instant::now();
        assert!(!await_drain(&drains, 2, grace));
        let waited = started.elapsed();
        assert!(waited >= grace, "the grace is a real window, not a poll");
        assert!(
            waited < grace * 10,
            "waited {waited:?} — a silent pump must never hold a finished run open"
        );
    }
}
