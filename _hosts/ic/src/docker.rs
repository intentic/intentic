use std::ffi::OsString;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::RwLock;
use std::time::Duration;

use crate::logfile::Log;
use crate::util::{bail, Fail, Result};

/* The docker CLI as a subprocess — deliberately NOT a docker API crate. */

mod credentials;
#[cfg(test)]
#[allow(dead_code)] // tests/common has it too, and uses the rest
pub mod fake;

/// When this account runs on our WSL engine, every `docker` child gets these — not the process environment
/// (`set_var` would race prepare's download threads). Filled by `engine::adopt()` at startup and after install.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EngineEnv {
    pub host: String,
    pub cert_path: String,
    pub bin: PathBuf,
    /// The engine's named pipe, used while its relay serves it (engine/relay.rs); `host` otherwise.
    pub pipe: Option<String>,
}

static INTENTIC_ENGINE: RwLock<Option<EngineEnv>> = RwLock::new(None);

#[allow(dead_code)] // Windows engine path; Linux builds do not call it.
pub fn set_intentic_engine(env: Option<EngineEnv>) {
    if let Ok(mut guard) = INTENTIC_ENGINE.write() {
        *guard = env;
    }
}

fn path_with_bin_first(bin_dir: &Path) -> Option<OsString> {
    let existing = std::env::var_os("PATH")?;
    let mut paths: Vec<PathBuf> = vec![bin_dir.to_path_buf()];
    paths.extend(std::env::split_paths(&existing));
    std::env::join_paths(paths).ok()
}

fn apply_tls_env(command: &mut Command, host: &str, cert_path: &str, bin: &Path) {
    command.env("DOCKER_HOST", host);
    // A socket or a pipe is reached as it is: TLS is for the TCP endpoint only.
    if host.starts_with("unix://") || host.starts_with("npipe://") {
        command.env_remove("DOCKER_TLS_VERIFY");
        command.env_remove("DOCKER_CERT_PATH");
    } else {
        command.env("DOCKER_TLS_VERIFY", "1");
        command.env("DOCKER_CERT_PATH", cert_path);
    }
    if bin.as_os_str().is_empty() {
        return;
    }
    if let Some(path) = path_with_bin_first(bin) {
        command.env("PATH", path);
    }
}

/// Our engine for one `docker`: its named pipe while the relay serves it (plain HTTP over the pipe, so no TLS
/// variables), its TLS endpoint otherwise. Asked per spawn, so a relay that ends mid-run costs speed, not commands.
fn apply_engine_env(command: &mut Command, env: &EngineEnv) {
    use intentic_docker_host::engine_pipe::{self, Endpoint};
    match engine_pipe::choose(&env.host, env.pipe.as_deref(), engine_pipe::present) {
        Endpoint::Pipe(pipe) => {
            command.env("DOCKER_HOST", pipe);
            command.env_remove("DOCKER_TLS_VERIFY");
            command.env_remove("DOCKER_CERT_PATH");
            if let Some(path) = path_with_bin_first(&env.bin) {
                command.env("PATH", path);
            }
        }
        Endpoint::Tcp(host) => apply_tls_env(command, host, &env.cert_path, &env.bin),
    }
}

fn apply_intentic_env(command: &mut Command) {
    let Ok(guard) = INTENTIC_ENGINE.read() else {
        return;
    };
    let Some(env) = guard.as_ref() else {
        return;
    };
    apply_engine_env(command, env);
}

/// The variables that point a docker CLI at an engine. A process the desktop app started while our engine was active
/// carries them; one asked to reach Docker Desktop must not.
const ENGINE_VARS: [&str; 4] = [
    "DOCKER_HOST",
    "DOCKER_TLS_VERIFY",
    "DOCKER_CERT_PATH",
    "DOCKER_CONTEXT",
];

/// One engine named explicitly, for the one flow that talks to two at once (`ic engine move`): every other `docker`
/// goes to the engine this account's sandboxes run on.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Target {
    /// The one this process's own variables name, or docker's default.
    Inherited,
    /// Whatever `docker` reaches with no engine variables: Docker Desktop on Windows.
    DockerDesktop,
    Intentic(EngineEnv),
}

/// `docker <args>` against `target`, whatever this process's own engine is.
pub fn command_on(target: &Target, args: &[&str]) -> Command {
    let mut command = docker_command(args);
    match target {
        Target::Inherited => {}
        Target::DockerDesktop => {
            for name in ENGINE_VARS {
                command.env_remove(name);
            }
        }
        Target::Intentic(env) => apply_engine_env(&mut command, env),
    }
    command
}

/// Point every later `docker` of this process at `target`: the move hands a sandbox's recreate to the engine it is
/// moving onto, and goes back on the way out.
pub fn adopt_target(target: &Target) {
    match target {
        Target::Inherited => set_intentic_engine(None),
        Target::DockerDesktop => {
            set_intentic_engine(None);
            forget_engine_vars();
        }
        Target::Intentic(env) => set_intentic_engine(Some(env.clone())),
    }
}

/// Drop the engine variables this process was started with, so a `docker` with no engine of ours reaches the default
/// one. Called before any thread starts (`engine::adopt`) or while a move is the only thing running.
pub fn forget_engine_vars() {
    for name in ENGINE_VARS {
        std::env::remove_var(name);
    }
}

/// [`capture_bounded`] against an explicit engine.
pub fn capture_on(target: &Target, args: &[&str], limit: Duration) -> Result<Bounded> {
    bounded(command_on(target, args), limit)
}

/// Whether this process's `docker` children go to our WSL engine.
pub fn intentic_engine_in_use() -> bool {
    INTENTIC_ENGINE
        .read()
        .map(|guard| guard.is_some())
        .unwrap_or(false)
}

/// A host path the way the engine in use reads a bind source (`-v <source>:…`). Docker Desktop rewrites a Windows path
/// itself, and an engine on Linux or macOS reads the path as it is; our engine's `dockerd` runs inside its WSL distro and
/// sees the PC's drives under `/mnt/` (`intentic_docker_host::wsl_path`). None when our engine cannot see the place: a
/// network share, another distro's files.
pub fn bind_source(path: &Path) -> Option<String> {
    let text = path.to_string_lossy();
    if intentic_engine_in_use() {
        intentic_docker_host::wsl_path::wsl_mount_path(&text)
    } else {
        Some(text.into_owned())
    }
}

/// [`bind_source`] as a `-v` spec, `<source>:<rest>`, or the reason it cannot be one.
pub fn bind_spec(path: &Path, rest: &str) -> Result<String> {
    match bind_source(path) {
        Some(source) => Ok(format!("{source}:{rest}")),
        None => bail!(
            "the container engine cannot reach {} (a network share, or another WSL distro's files).",
            path.display()
        ),
    }
}

/// What `docker` is called by. A unit test's is the scripted one of its own world, never this computer's (world.rs).
fn docker_program() -> PathBuf {
    #[cfg(test)]
    return crate::world::docker_program();
    #[cfg(not(test))]
    PathBuf::from("docker")
}

fn docker_command(args: &[&str]) -> Command {
    let mut command = Command::new(docker_program());
    command.args(args);
    command
}

/// `docker` subprocess with TLS host, cert path, and CLI `PATH` when this account uses our engine.
pub fn command(args: &[&str]) -> Command {
    let mut command = docker_command(args);
    apply_intentic_env(&mut command);
    command
}

fn docker(args: &[&str]) -> Command {
    command(args)
}

fn is_docker_program(program: &str) -> bool {
    Path::new(program)
        .file_stem()
        .is_some_and(|stem| stem.eq_ignore_ascii_case("docker"))
}

/// Docker Desktop's CLI folder beside `desktop_exe` (empty for unknown) or beside a default install: the shared
/// discovery's cheap half (`intentic_docker_host::desktop_app`), since every `ic` run asks this before anything else.
#[cfg(windows)]
pub fn program_folder(desktop_exe: &str) -> Option<std::path::PathBuf> {
    use intentic_docker_host::desktop_app;
    std::iter::once(desktop_exe.to_string())
        .filter(|exe| !exe.is_empty())
        .chain(desktop_app::default_installs_here())
        .filter_map(|app| desktop_app::cli_folder_beside(&app))
        .map(std::path::PathBuf::from)
        .find(|dir| dir.join("docker.exe").exists())
}

/// Appends `dir` to this process's PATH, which every later `docker` spawn resolves against.
#[cfg(windows)]
pub fn append_to_path(dir: &std::path::Path) {
    let existing = std::env::var("PATH").unwrap_or_default();
    std::env::set_var("PATH", format!("{existing};{}", dir.display()));
}

/// A PATH inherited before Docker Desktop was installed lacks its CLI, and each `ic` run is a process of its own.
#[cfg(windows)]
pub fn adopt_program_folder() {
    let on_path = std::env::var_os("PATH").is_some_and(|path| {
        std::env::split_paths(&path).any(|dir| dir.join("docker.exe").exists())
    });
    if !on_path {
        if let Some(dir) = program_folder("") {
            append_to_path(&dir);
        }
    }
}

pub fn cli_present() -> bool {
    // `docker --version` is client-only: no daemon round-trip, fails only when the binary is absent.
    docker(&["--version"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

/* EVERY QUESTION TO THE ENGINE HAS A DEADLINE. A wedged engine (Docker Desktop after `wsl --shutdown`, a host disk
that filled) does not fail `docker version`: it never answers it, and an unbounded call parks the flow for good. The
fleet script learned the bound first (_tools/scripts/ci/setup-wsl-fleet.ps1, "NO PROBE HERE MAY BLOCK"). */

/// How long the engine may take to say who it is before it counts as not answering.
pub const ENGINE_PROBE: Duration = Duration::from_secs(20);

/// How long a read (`inspect`, `ps`, an exec of curl) may take before it counts as unanswered.
pub const READ_LIMIT: Duration = Duration::from_secs(20);

/// What the engine said when asked who it is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Engine {
    /// It answered, with the kind of container it runs: `linux`, or `windows` on a Docker Desktop switched to
    /// Windows containers.
    Up(String),
    /// There is no docker CLI to ask with.
    NoCli,
    /// Nothing is listening: the engine is not running (or, inside WSL, Docker Desktop's integration is absent).
    Down(String),
    /// The engine is up and turned this account away: Windows' "Access is denied" on its pipe, or a Unix socket
    /// this user may not open.
    Denied(String),
    /// Something answered, with an error: the 500 a Docker Desktop answers forever once its VM went away.
    Erroring(String),
    /// Asked, and no answer came before the deadline: an engine that is blocked rather than down.
    Silent,
}

impl Engine {
    pub fn up(&self) -> bool {
        matches!(self, Engine::Up(_))
    }
}

/// `docker version` with a server format, bounded: one fast round trip that names both whether the engine answers
/// and what it runs. `docker info` aggregates CLI-plugin data and can hang (docker-scout, buildx), so it is not it.
pub fn engine(limit: Duration) -> Engine {
    let Ok(ran) = capture_bounded(&["version", "--format", "{{.Server.Os}}"], limit) else {
        return Engine::NoCli;
    };
    engine_from_bounded(ran)
}

/// Probe one TLS endpoint without touching the process environment. With `DOCKER_TLS_VERIFY=1` and our
/// `ca.pem`/`cert.pem`/`key.pem`, the CLI verifies the server certificate against our CA, so a different
/// dockerd on the same port cannot be mistaken for ours.
#[allow(dead_code)] // Windows engine path; Linux builds do not call it.
pub fn engine_with_env(host: &str, cert_path: &str, bin: &Path, limit: Duration) -> Engine {
    let mut command = docker_command(&["version", "--format", "{{.Server.Os}}"]);
    apply_tls_env(&mut command, host, cert_path, bin);
    let Ok(ran) = bounded(command, limit) else {
        return Engine::NoCli;
    };
    engine_from_bounded(ran)
}

fn engine_from_bounded(ran: Bounded) -> Engine {
    if ran.timed_out {
        return Engine::Silent;
    }
    if ran.code == Some(0) {
        let os = ran.stdout.trim().to_lowercase();
        return Engine::Up(if os.is_empty() {
            "linux".to_string()
        } else {
            os
        });
    }
    refusal_kind(&ran.stderr)
}

/// Which of the three refusals docker's own words describe, by the classifier the desktop app reads them with too
/// (`intentic_docker_host::refusal`). An answer with an error in it outranks the rest: a pipe that answered 500 is an
/// engine that exists and is broken, which no start fixes. Anything unrecognised is read as down, the reading whose fix
/// (start it) is the safe one to try.
pub fn refusal_kind(stderr: &str) -> Engine {
    use intentic_docker_host::refusal::{classify, Refusal};
    let said = stderr.trim().to_string();
    match classify(&said) {
        Refusal::Erroring => Engine::Erroring(said),
        Refusal::Denied => Engine::Denied(said),
        Refusal::Down => Engine::Down(said),
    }
}

/// `docker info` aggregates CLI-plugin data and can hang (docker-scout/buildx); `docker version` with a
/// server format does a fast daemon round-trip and fails cleanly when the daemon is unreachable.
pub fn daemon_reachable() -> bool {
    engine(ENGINE_PROBE).up()
}

/// Why the daemon could not be reached, in the CLI's own words — `None` when it answered. The same round
/// trip as [`daemon_reachable`], kept separately because the WORDS matter on Windows: "Access is denied" is
/// an engine that is up and refusing this account, which is a different requirement from one that is not
/// running, and nothing but this text tells the two apart.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn daemon_refusal() -> Option<String> {
    match engine(ENGINE_PROBE) {
        Engine::Up(_) => None,
        Engine::NoCli => Some("could not run docker: it is not installed".to_string()),
        Engine::Silent => Some(format!(
            "docker's engine did not answer within {}s",
            ENGINE_PROBE.as_secs()
        )),
        Engine::Down(said) | Engine::Denied(said) | Engine::Erroring(said) => Some(said),
    }
}

/// Which kind of container this daemon runs, lowercased — `linux`, or `windows` on a Docker Desktop switched
/// to Windows containers. `docker version` rather than `docker info` for the reason [`daemon_reachable`]
/// gives: same fast round-trip, no CLI-plugin aggregation to hang on. Read only by the Windows probe (prepare/facts.rs).
#[cfg_attr(not(windows), allow(dead_code))]
pub fn server_os() -> Option<String> {
    match engine(ENGINE_PROBE) {
        Engine::Up(os) => Some(os),
        _ => None,
    }
}

/// What a bounded read came back with: an answer, docker's refusal (a container that does not exist, a daemon that
/// is down), or nothing before the deadline. The last two lead to different verdicts, so they are kept apart.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Asked {
    Said(String),
    Refused(String),
    Silent,
}

impl Asked {
    pub fn said(self) -> Option<String> {
        match self {
            Asked::Said(text) => Some(text),
            _ => None,
        }
    }
}

/// Ask docker something with a deadline. Output trimmed at the end, like every capture here.
pub fn ask(args: &[&str], limit: Duration) -> Asked {
    match capture_bounded(args, limit) {
        Ok(ran) if ran.timed_out => Asked::Silent,
        Ok(ran) if ran.code == Some(0) => Asked::Said(ran.stdout),
        Ok(ran) => Asked::Refused(ran.stderr),
        Err(err) => Asked::Refused(err.0),
    }
}

/// Any command with a deadline — the host's own tools (`systemctl`, `tasklist.exe`, `df`) that a diagnosis asks.
pub fn run_bounded(program: &str, args: &[&str], limit: Duration) -> Result<Bounded> {
    if is_docker_program(program) {
        return bounded(self::command(args), limit);
    }
    let mut command = Command::new(program);
    command.args(args);
    bounded(command, limit)
}

/* A sandbox is a Linux container, and until now nothing on any path asked whether the daemon could run one. */
pub fn wrong_container_platform(server_os: Option<&str>) -> Option<(String, String)> {
    match server_os {
        Some(os) if os != "linux" => Some((
            format!("the docker daemon is running, but it runs {os} containers — a sandbox is a Linux container."),
            "on Windows: switch Docker Desktop to Linux containers (right-click the tray icon → \"Switch to Linux containers\"), then re-run.".to_string(),
        )),
        _ => None,
    }
}

/// The docker gate every flow shares: present AND reachable AND able to run our containers. The diagnoses —
/// and their prose — live in checks::docker_outcome, so the all-at-once preflight and this hard gate can
/// never drift apart; this joins problem and fix back into the one terminal sentence a bailing flow prints.
pub fn require_daemon() -> Result<()> {
    match crate::checks::check_docker() {
        crate::checks::Outcome::Fail { problem, remedy } => bail!("{problem}\n       {remedy}"),
        _ => Ok(()),
    }
}

#[cfg(unix)]
pub fn is_root() -> bool {
    // Effective uid via /proc-free libc-free probe: root can always read a 0000 file it owns. Cheaper and
    // truer: the euid is what docker-group questions are about, and id -u answers exactly that.
    std::process::Command::new("id")
        .arg("-u")
        .output()
        .ok()
        .map(|out| String::from_utf8_lossy(&out.stdout).trim() == "0")
        .unwrap_or(false)
}

/// Exit-status probe with all streams quiet — the `docker … >/dev/null 2>&1` shape.
pub fn ok(args: &[&str]) -> bool {
    docker(args)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

/// Best-effort side effect (`docker rm -f … || true`).
pub fn quiet(args: &[&str]) {
    let _ = docker(args)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

/// Capture stdout; a non-zero exit is an Err carrying stderr, trimmed to its useful core.
pub fn capture(args: &[&str]) -> Result<String> {
    let out = docker(args)
        .output()
        .map_err(|err| Fail(format!("could not run docker: {err}")))?;
    if !out.status.success() {
        bail!(
            "docker {} failed: {}",
            args.first().unwrap_or(&""),
            String::from_utf8_lossy(&out.stderr).trim()
        );
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim_end().to_string())
}

/// Probe capture: None on any failure, no output anywhere.
pub fn try_capture(args: &[&str]) -> Option<String> {
    let out = docker(args).stderr(Stdio::null()).output().ok()?;
    if !out.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).trim_end().to_string())
}

/// Run with stdin fed from `input`, stdout captured, stderr into the log — the shape every run-contract
/// invocation uses (`docker run -i --rm --entrypoint intentic … <env pairs on stdin>`).
pub fn capture_with_stdin(args: &[&str], input: &[u8], log: &Log) -> Result<String> {
    let mut child = docker(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|err| Fail(format!("could not run docker: {err}")))?;
    child
        .stdin
        .take()
        .expect("stdin was piped")
        .write_all(input)
        .map_err(|err| Fail(format!("could not write to docker's stdin: {err}")))?;
    let out = child
        .wait_with_output()
        .map_err(|err| Fail(format!("docker did not finish: {err}")))?;
    log.write(&out.stderr);
    if !out.status.success() {
        bail!("docker run failed (see the log)");
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim_end().to_string())
}

/// What a bounded run left behind: how it ended, and everything it printed.
pub struct Bounded {
    /// The exit code; None when it did not exit on its own (the deadline ended it, or a signal did).
    pub code: Option<i32>,
    pub timed_out: bool,
    pub stdout: String,
    pub stderr: String,
}

/// Capture a docker command that must not be able to hang the flow: every other capture here waits as long as
/// its child takes. Killing the CLI at the deadline is all this can do, though. A container that a `docker run`
/// started keeps running inside the daemon without it, so a caller that starts one names it and removes it by
/// that name when `timed_out` comes back.
pub fn capture_bounded(args: &[&str], limit: Duration) -> Result<Bounded> {
    bounded(docker(args), limit)
}

/// The deadline itself, for any command: the helper the desktop app shares (`intentic-bounded`), with the child
/// left in ic's own process group so a Ctrl-C at the terminal still reaches it. Output is trimmed at the end,
/// which is how every reader here takes it.
pub fn bounded(command: Command, limit: Duration) -> Result<Bounded> {
    let program = command.get_program().to_string_lossy().into_owned();
    let ran = intentic_bounded::capture(command, limit, intentic_bounded::Reach::Child)
        .map_err(|err| Fail(format!("could not run {program}: {err}")))?;
    Ok(Bounded {
        code: ran.code,
        timed_out: ran.timed_out,
        stdout: ran.stdout.trim_end().to_string(),
        stderr: ran.stderr.trim_end().to_string(),
    })
}

/// What a streamed command did: its exit, and the tail of what it printed. The log holds all of it, but the
/// log is on the user's machine — `said` is the only copy a caller can put into the sentence it fails with.
pub struct Streamed {
    pub ok: bool,
    pub said: String,
}

/// The tail of a streamed command's output, shared by its two reader threads. Capped at [`SAID_TAIL`] bytes:
/// a pull's chatter is unbounded, and only its last words diagnose a failure.
#[derive(Clone, Default)]
struct Said(std::sync::Arc<std::sync::Mutex<String>>);

const SAID_TAIL: usize = 4096;

impl Said {
    fn push(&self, text: &str) {
        let Ok(mut held) = self.0.lock() else { return };
        held.push_str(text);
        if held.len() > SAID_TAIL {
            // Drop from the front to the next char boundary — a cut through a multi-byte char would panic.
            let mut cut = held.len() - SAID_TAIL;
            while cut < held.len() && !held.is_char_boundary(cut) {
                cut += 1;
            }
            held.drain(..cut);
        }
    }

    fn into_inner(self) -> String {
        self.0
            .lock()
            .map(|held| held.clone())
            .unwrap_or_else(|_| String::new())
    }
}

/// How a streamed command's output reaches the terminal: byte for byte, or as the lines `keep` lets through to `show`.
/// `Watched` is byte for byte too, with each line also handed to `watch` (a prepare's progress, sandbox/preparing.rs).
#[derive(Clone, Copy)]
pub enum Shown {
    Raw,
    Watched {
        watch: fn(&str),
    },
    Lines {
        keep: fn(&str) -> bool,
        show: fn(&str),
    },
}

/// Live output to the terminal and the log; `ok` is false on a non-zero exit, and the caller decides what that ends.
pub fn stream(args: &[&str], stdin: Option<&[u8]>, shown: Shown, log: &Log) -> Result<Streamed> {
    stream_command(docker(args), stdin, shown, log)
}

/// [`stream`] for a `docker` command already made, for a caller that sets more of its environment.
fn stream_command(
    mut command: Command,
    stdin: Option<&[u8]>,
    shown: Shown,
    log: &Log,
) -> Result<Streamed> {
    command
        // Every image's `RUN --mount=type=cache` fails the legacy builder, which a host's `DOCKER_BUILDKIT=0` would pick.
        .env("DOCKER_BUILDKIT", "1")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if stdin.is_some() {
        command.stdin(Stdio::piped());
    }
    let mut child = command
        .spawn()
        .map_err(|err| Fail(format!("could not run docker: {err}")))?;
    if let Some(input) = stdin {
        child
            .stdin
            .take()
            .expect("stdin was piped")
            .write_all(input)
            .map_err(|err| Fail(format!("could not write to docker's stdin: {err}")))?;
    }
    let said = Said::default();
    // A run whose stdout is machine output (`ic sandbox fix --json`) keeps docker's chatter off it.
    let terminal: Box<dyn Write + Send> = if crate::ui::human_on_stderr() {
        Box::new(crate::answer::stderr())
    } else {
        Box::new(crate::answer::stdout())
    };
    let out_thread = pump(
        child.stdout.take().expect("stdout was piped"),
        terminal,
        shown,
        log,
        &said,
    );
    let err_thread = pump(
        child.stderr.take().expect("stderr was piped"),
        crate::answer::stderr(),
        shown,
        log,
        &said,
    );
    let status = child
        .wait()
        .map_err(|err| Fail(format!("docker did not finish: {err}")))?;
    let _ = out_thread.join();
    let _ = err_thread.join();
    Ok(Streamed {
        ok: status.success(),
        said: said.into_inner(),
    })
}

fn pump(
    from: impl Read + Send + 'static,
    mut terminal: impl Write + Send + 'static,
    shown: Shown,
    log: &Log,
    said: &Said,
) -> std::thread::JoinHandle<()> {
    let (log, said) = (log.clone(), said.clone());
    std::thread::spawn(move || match shown {
        Shown::Raw => tee(from, &log, &mut terminal, &said, None),
        Shown::Watched { watch } => tee(from, &log, &mut terminal, &said, Some(watch)),
        Shown::Lines { keep, show } => sift(from, &log, keep, show, &said),
    })
}

fn tee(
    mut from: impl Read,
    log: &Log,
    terminal: &mut impl Write,
    said: &Said,
    watch: Option<fn(&str)>,
) {
    let mut buf = [0u8; 8192];
    // Only a watched stream is cut into lines, and only for the watcher: the terminal still gets docker's bytes.
    let mut pending = Vec::new();
    while let Ok(read) = from.read(&mut buf) {
        if read == 0 {
            break;
        }
        let _ = terminal.write_all(&buf[..read]);
        let _ = terminal.flush();
        log.write(&buf[..read]);
        said.push(&String::from_utf8_lossy(&buf[..read]));
        if let Some(watch) = watch {
            pending.extend_from_slice(&buf[..read]);
            for line in drain_lines(&mut pending) {
                watch(&line);
            }
        }
    }
    if let Some(watch) = watch {
        let tail = String::from_utf8_lossy(&pending).into_owned();
        if !tail.trim().is_empty() {
            watch(&tail);
        }
    }
}

/// The whole lines at the front of `pending`, taken out of it; a line split across two reads waits for its end.
/// Docker rewrites its status lines with a carriage return, so that ends a line too.
fn drain_lines(pending: &mut Vec<u8>) -> Vec<String> {
    let mut lines = Vec::new();
    while let Some(at) = pending
        .iter()
        .position(|byte| *byte == b'\n' || *byte == b'\r')
    {
        let line = String::from_utf8_lossy(&pending[..at]).into_owned();
        pending.drain(..=at);
        if !line.trim().is_empty() {
            lines.push(line);
        }
    }
    lines
}

/// Line-buffered because the decision is per LINE and the kernel's read sizes are not: a chunk boundary
/// through the middle of `6e3729cf69e0: Extracting` would leak half a layer report onto the screen and hide
/// the other half. Docker also rewrites its status lines with a carriage return, so those split too.
fn sift(from: impl Read, log: &Log, keep: fn(&str) -> bool, show: fn(&str), said: &Said) {
    let mut reader = std::io::BufReader::new(from);
    let mut pending = Vec::new();
    let mut buf = [0u8; 8192];
    while let Ok(read) = reader.read(&mut buf) {
        if read == 0 {
            break;
        }
        log.write(&buf[..read]);
        said.push(&String::from_utf8_lossy(&buf[..read]));
        pending.extend_from_slice(&buf[..read]);
        while let Some(at) = pending
            .iter()
            .position(|byte| *byte == b'\n' || *byte == b'\r')
        {
            let line = String::from_utf8_lossy(&pending[..at]).into_owned();
            pending.drain(..=at);
            if !line.trim().is_empty() && keep(&line) {
                show(&line);
            }
        }
    }
    let tail = String::from_utf8_lossy(&pending).into_owned();
    if !tail.trim().is_empty() && keep(&tail) {
        show(&tail);
    }
}

/// Execute an argv the run contract printed (`--format json`), all output into the log — the launch itself
/// is silent on success, exactly as `sh "$run_command" >/dev/null 2>>"$LOG"` was.
///
/// The contract's json form is docker's ARGUMENTS (`["run", "-d", …]`) — only its sh form carries the
/// `docker` word, because that one is text for a shell. Spawning argv[0] as the program would exec `run`.
///
/// Err is docker's own refusal, the words a failure message quotes: never the command line, which carries
/// every env pair the launch was given (a runner's pairing token among them) to whoever reads the error.
///
/// Ok is what docker said on stderr beside a launch it accepted: its warnings, which it prints and then starts the
/// container anyway. One of them is the only sign that it dropped the sandbox's swap bound (2026-11-05,
/// sandbox/containment.rs), so the launch's caller reads it rather than the log alone.
pub fn run_argv(argv: &[String], log: &Log) -> std::result::Result<String, String> {
    if argv.is_empty() {
        return Err("the run contract printed no docker command.".to_string());
    }
    // Logged HERE, not by the caller: every caller runs a second, differently-shaped attempt when the first
    // is refused, and a postmortem that shows only the first command describes a launch that never happened.
    log.line(&crate::logfile::command_for_log("docker", argv));
    let args: Vec<&str> = argv.iter().map(String::as_str).collect();
    let out = match command(&args).output() {
        Ok(out) => out,
        // Silence here reads as "docker refused the flags" in every caller's error message, so the one
        // failure that isn't docker's answer at all has to say so.
        Err(err) => {
            let said = format!("could not run docker: {err}");
            log.line(&said);
            return Err(said);
        }
    };
    log.write(&out.stdout);
    log.write(&out.stderr);
    if out.status.success() {
        return Ok(String::from_utf8_lossy(&out.stderr).into_owned());
    }
    Err(refusal_of(&out.stderr)
        .unwrap_or_else(|| format!("docker exited with {} and said nothing.", out.status)))
}

/// Docker's stderr, trimmed, without the usage pointer it appends to every refusal; None when that is all it said.
fn refusal_of(stderr: &[u8]) -> Option<String> {
    let said = String::from_utf8_lossy(stderr);
    let lines: Vec<&str> = said
        .lines()
        .map(str::trim_end)
        .filter(|line| !line.is_empty() && !line.starts_with("Run 'docker "))
        .collect();
    (!lines.is_empty()).then(|| lines.join("\n"))
}

pub fn image_exists(image: &str) -> bool {
    ok(&["image", "inspect", image])
}

/// Whether the engine keeps images in the containerd image store (Docker 29's default, Docker Desktop's, ic's engine):
/// there a build compresses each new layer into the content store before it unpacks it, which the classic graph-driver
/// store never does. Read off `docker info`'s storage driver status; false when docker cannot say.
pub fn containerd_image_store() -> bool {
    try_capture(&["info", "--format", "{{json .DriverStatus}}"])
        .is_some_and(|status| is_containerd_store(&status))
}

/// Whether `docker info`'s DriverStatus names the containerd snapshotter. Pure.
fn is_containerd_store(driver_status_json: &str) -> bool {
    driver_status_json.contains("io.containerd.snapshotter")
}

/// The `--output` a local build exports its image with on the containerd store: new layers as zstd at level 1, not
/// gzip. A build there writes every new layer compressed before it unpacks it, and gzip is the slow part: measured on rog
/// (2026-11-19), 2.2 GB of new layers exported in 49 to 62 s as gzip and 8 to 27 s as zstd level 1, the same size on disk
/// (the overlay rebuilt that day spent 188 s exporting 28.5 GB). No force-compression, so the base's layers keep the
/// blobs they have. Docker unpacks zstd from Engine 23, which ic already requires to pull the published image. Pure.
pub fn local_image_output(tag: &str) -> String {
    format!("type=image,name={tag},oci-mediatypes=true,compression=zstd,compression-level=1")
}

pub fn image_id(image: &str) -> Option<String> {
    try_capture(&["image", "inspect", "--format", "{{.Id}}", image])
}

pub fn inspect(target: &str, format: &str) -> Option<String> {
    try_capture(&["inspect", "--format", format, target])
}

/// What a container has mounted at `destination`, spelled the way `-v` takes it back; None when nothing is.
/// Read off the container rather than derived from its slug: that is the data its daemon actually runs on,
/// whichever runner created it. Works on a stopped container, like every inspect.
pub fn mount_source(container: &str, destination: &str) -> Option<String> {
    inspect(container, &mount_source_format(destination)).filter(|source| !source.is_empty())
}

/// A named volume answers with its NAME (the path under docker's own data root is not a bind source anyone may
/// hand back), anything else with its host path.
fn mount_source_format(destination: &str) -> String {
    format!(
        "{{{{range .Mounts}}}}{{{{if eq .Destination \"{destination}\"}}}}{{{{if eq .Type \"volume\"}}}}{{{{.Name}}}}{{{{else}}}}{{{{.Source}}}}{{{{end}}}}{{{{end}}}}{{{{end}}}}"
    )
}

/// Every host path bound into a container, as `source:destination` the way `-v` takes it back. Works on a stopped
/// container, like every inspect; empty when docker does not answer.
pub fn bind_mounts(container: &str) -> Vec<String> {
    inspect(
        container,
        "{{range .Mounts}}{{if eq .Type \"bind\"}}{{.Source}}:{{.Destination}}{{if not .RW}}:ro{{end}}\n{{end}}{{end}}",
    )
    .map(|text| {
        text.lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .map(str::to_string)
            .collect()
    })
    .unwrap_or_default()
}

/* A CONTAINER IS THERE, IS NOT, OR DOCKER DID NOT SAY (2026-11-03). `container_exists` was one `docker inspect` read as
a bool, so an engine that answered nothing read as a container that is gone: on 2026-10-31 at 23:35 rog's engine stalled
("running but stuck"), the probation watch's inspect failed, and it rolled a healthy 1.380.0 back to 1.378.2 because "the
new version's container is gone", killing every turn in flight. Absence is now only what docker itself says ("No such
container" / "No such object"); a timeout, a refused connection or any other error is Unknown, and nothing destructive is
decided on Unknown: it waits for the next look. A destructive decision on absence also confirms it (`container_gone`). */

/// What docker says about one container.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Presence {
    Exists,
    /// Docker answered that there is no such container.
    Absent,
    /// Docker did not answer, or answered with an error that is not about the container (a stuck or stopped engine, a
    /// timeout): nothing is known, and nothing may be undone on it.
    Unknown(String),
}

impl Presence {
    pub fn exists(&self) -> bool {
        matches!(self, Presence::Exists)
    }

    pub fn absent(&self) -> bool {
        matches!(self, Presence::Absent)
    }

    /// Why docker could not say, when it could not.
    pub fn unknown(&self) -> Option<&str> {
        match self {
            Presence::Unknown(why) => Some(why),
            _ => None,
        }
    }
}

/// How one container read ended, three ways: exited 0, docker's own "no such container", anything else. Pure.
pub(crate) fn presence_of(code: Option<i32>, timed_out: bool, stderr: &str) -> Presence {
    if timed_out {
        return Presence::Unknown(format!(
            "docker did not answer within {} seconds",
            READ_LIMIT.as_secs()
        ));
    }
    if code == Some(0) {
        return Presence::Exists;
    }
    let said = stderr.to_ascii_lowercase();
    if said.contains("no such container") || said.contains("no such object") {
        return Presence::Absent;
    }
    Presence::Unknown(refusal_of(stderr.as_bytes()).unwrap_or_else(|| match code {
        Some(code) => format!("docker exited with {code} and said nothing"),
        None => "docker ended without an exit code".to_string(),
    }))
}

/// One `docker container inspect --format` read under [`READ_LIMIT`]: Ok(Some) with what it printed, Ok(None) when docker
/// says there is no such container, Err with why when docker did not say.
pub fn container_read(name: &str, format: &str) -> std::result::Result<Option<String>, String> {
    let ran = capture_bounded(
        &["container", "inspect", "--format", format, name],
        READ_LIMIT,
    )
    .map_err(|err| err.0)?;
    match presence_of(ran.code, ran.timed_out, &ran.stderr) {
        Presence::Exists => Ok(Some(ran.stdout)),
        Presence::Absent => Ok(None),
        Presence::Unknown(why) => Err(why),
    }
}

pub fn container_presence(name: &str) -> Presence {
    match container_read(name, "{{.Name}}") {
        Ok(Some(_)) => Presence::Exists,
        Ok(None) => Presence::Absent,
        Err(why) => Presence::Unknown(why),
    }
}

/// True only when docker answered that the container is there. Unknown reads as false, so this is for reads and for
/// acting on presence; a decision that destroys something when a container is NOT there asks [`container_absent`] (or
/// [`container_gone`]) instead.
pub fn container_exists(name: &str) -> bool {
    container_presence(name).exists()
}

/// True only when docker answered that there is no such container: an engine that did not answer is not an absence.
pub fn container_absent(name: &str) -> bool {
    container_presence(name).absent()
}

/// How far apart the two reads that confirm a container gone are taken.
pub const GONE_RECHECK: Duration = Duration::from_millis(if cfg!(test) { 10 } else { 10_000 });

/// Absence confirmed for a decision that undoes something on it (the probation watch going back): docker says no such
/// container twice, [`GONE_RECHECK`] apart, and `docker ps -a` does not list the name either. Anything else is what the
/// first read that disagreed said, and a `ps -a` that lists it or does not answer is Unknown.
pub fn container_gone(name: &str) -> Presence {
    confirm_gone(
        name,
        || container_presence(name),
        || listed_names(name),
        || std::thread::sleep(GONE_RECHECK),
    )
}

/// `docker ps -a` names matching `name` under [`READ_LIMIT`]; None when docker did not answer.
fn listed_names(name: &str) -> Option<Vec<String>> {
    let filter = format!("name={name}");
    let ran = capture_bounded(
        &["ps", "-a", "--filter", &filter, "--format", "{{.Names}}"],
        READ_LIMIT,
    )
    .ok()?;
    (ran.code == Some(0) && !ran.timed_out).then(|| {
        ran.stdout
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .map(str::to_string)
            .collect()
    })
}

/// [`container_gone`] over its three reads, so the rule is testable without docker.
pub(crate) fn confirm_gone(
    name: &str,
    mut presence: impl FnMut() -> Presence,
    listed: impl FnOnce() -> Option<Vec<String>>,
    pause: impl FnOnce(),
) -> Presence {
    let first = presence();
    if !first.absent() {
        return first;
    }
    pause();
    let second = presence();
    if !second.absent() {
        return second;
    }
    match listed() {
        None => Presence::Unknown("docker ps -a did not answer".to_string()),
        // The name filter matches a part of a name, so only an exact name disagrees.
        Some(names) if names.iter().any(|listed| listed == name) => Presence::Unknown(format!(
            "docker inspect says there is no {name}, but docker ps -a lists it"
        )),
        Some(_) => Presence::Absent,
    }
}

/// One value out of a container's env, empty read as absent. Works on a stopped container, like the framed read
/// above — and on a doomed one, which is what lets a removal speak for the sandbox before deleting it.
pub fn container_env_value(container: &str, name: &str) -> Option<String> {
    let env = container_env_nul(container).ok()?;
    let text = String::from_utf8_lossy(&env);
    text.split('\0')
        .find_map(|pair| pair.strip_prefix(&format!("{name}=")).map(str::to_string))
        .filter(|value| !value.is_empty())
}

/// `docker ps [-a]` names matching a name filter.
pub fn ps_names(all: bool, name_filter: &str) -> Option<Vec<String>> {
    let filter = format!("name={name_filter}");
    let mut args = vec!["ps"];
    if all {
        args.push("-a");
    }
    args.extend_from_slice(&["--filter", &filter, "--format", "{{.Names}}"]);
    try_capture(&args).map(|names| {
        names
            .lines()
            .filter(|line| !line.is_empty())
            .map(str::to_string)
            .collect()
    })
}

/// Run a command IN the container, true when it exited 0. A container that is not running — where exec is
/// refused — answers false, which is what every caller wants: they ask this to confirm something is there,
/// and a stopped sandbox has nothing to confirm.
pub fn exec_ok(container: &str, cmd: &[&str]) -> bool {
    let mut args = vec!["exec", container];
    args.extend_from_slice(cmd);
    ok(&args)
}

/// Run a command in the container with `input` on its stdin and every output discarded; true when it exited 0. For the
/// small files ic leaves inside a sandbox, where a wedged container must not turn a finished flow into a failed one.
pub fn exec_stdin_ok(container: &str, cmd: &[&str], input: &[u8]) -> bool {
    let mut args = vec!["exec", "-i", container];
    args.extend_from_slice(cmd);
    let Ok(mut child) = docker(&args)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    else {
        return false;
    };
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(input);
    }
    child.wait().map(|status| status.success()).unwrap_or(false)
}

/// Whether docker's CLI said the ENGINE failed the request (it could not be reached, or stopped answering), rather than
/// the request failing on its own merits. Pure.
pub(crate) fn engine_trouble(stderr: &str) -> bool {
    let said = stderr.to_ascii_lowercase();
    [
        "error during connect",
        "cannot connect to the docker daemon",
        "is the docker daemon running",
        "context deadline exceeded",
        "i/o timeout",
        "connection refused",
        "the system cannot find the file specified",
        "unexpected eof",
    ]
    .iter()
    .any(|words| said.contains(words))
}

/// [`exec_capture`] under [`READ_LIMIT`], told apart for a judgement: Ok(Some) with what the command printed, Ok(None) when
/// it ran and failed (or the container refused the exec), Err with why when the engine did not answer it.
pub fn exec_read(container: &str, cmd: &[&str]) -> std::result::Result<Option<String>, String> {
    let mut args = vec!["exec", container];
    args.extend_from_slice(cmd);
    let ran = capture_bounded(&args, READ_LIMIT).map_err(|err| err.0)?;
    if ran.timed_out {
        return Err(format!(
            "docker exec did not answer within {} seconds",
            READ_LIMIT.as_secs()
        ));
    }
    if ran.code == Some(0) {
        return Ok(Some(ran.stdout));
    }
    if engine_trouble(&ran.stderr) {
        return Err(refusal_of(ran.stderr.as_bytes()).unwrap_or_default());
    }
    Ok(None)
}

pub fn exec_capture(container: &str, cmd: &[&str]) -> Option<String> {
    let mut args = vec!["exec", container];
    args.extend_from_slice(cmd);
    try_capture(&args)
}

/// The old container's env, NUL-framed — `.Config.Env` is the values `docker run` was given plus the image's
/// own ENV, which is precisely what the run contract replays. Template framing (not `tr`) because
/// HOST_SSH_KEY is multi-line. Works on a STOPPED container: a daemon that broke badly enough left its
/// container exited, and requiring it to run made the one flow that could fix it unreachable. Docker ends what a
/// template printed with a newline, which is left out: a pair put behind these would begin with it, and the contract
/// knows no `\nHOST_PLATFORM`.
pub fn container_env_nul(container: &str) -> Result<Vec<u8>> {
    env_nul(&["inspect"], container)
}

fn env_nul(how: &[&str], target: &str) -> Result<Vec<u8>> {
    let mut args = how.to_vec();
    args.extend([
        "--format",
        "{{range .Config.Env}}{{.}}{{printf \"\\x00\"}}{{end}}",
        target,
    ]);
    let out = docker(&args)
        .output()
        .map_err(|err| Fail(format!("could not run docker: {err}")))?;
    if !out.status.success() {
        bail!(
            "could not read the env of {target}: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        );
    }
    let mut env = out.stdout;
    if env.last() == Some(&b'\n') {
        env.pop();
    }
    Ok(env)
}

/// The values `docker run` was given for a container: its env ([`container_env_nul`]) without the pairs it has from its
/// image. An environment image is built from a recipe the sandbox can write, and an `ENV` there would otherwise read as
/// something the owner once asked for, a privilege or a bigger share of this computer, and be replayed as that. A pair
/// that is in both counts as the image's: the image a recreate moves onto brings its own.
pub fn given_env_nul(container: &str) -> Result<Vec<u8>> {
    let whole = container_env_nul(container)?;
    let Some(image) = inspect(container, "{{.Image}}") else {
        bail!("docker did not say which image {container} runs, so what it was given cannot be told from what its image says.");
    };
    let own = env_nul(&["image", "inspect"], &image)?;
    let own: std::collections::HashSet<&[u8]> = pairs_of(&own).collect();
    let mut given = Vec::with_capacity(whole.len());
    for pair in pairs_of(&whole).filter(|pair| !own.contains(pair)) {
        given.extend_from_slice(pair);
        given.push(0);
    }
    Ok(given)
}

/// The pairs of a NUL-framed env, each without its NUL.
fn pairs_of(env: &[u8]) -> impl Iterator<Item = &[u8]> {
    env.strip_suffix(&[0])
        .unwrap_or(env)
        .split(|byte| *byte == 0)
        .filter(|pair| !pair.is_empty())
}

/// `docker cp` a file out of the container to `dest` — byte-exact (command substitution would strip trailing
/// newlines and change the overlay's hash), and it too works on a stopped container. `None` when the file
/// landed; otherwise what docker SAID it could not do. The message is the answer, not a nicety: "this sandbox
/// has no such file" and "the copy broke" leave the same exit code behind, and only one of them may be
/// treated as "there is nothing to re-apply" (see `stage_overlay`).
pub fn cp_out(container: &str, path: &str, dest: &std::path::Path) -> Option<String> {
    let out = docker(&[
        "cp",
        &format!("{container}:{path}"),
        &dest.to_string_lossy(),
    ])
    .output();
    match out {
        Ok(out) if out.status.success() => None,
        Ok(out) => Some(String::from_utf8_lossy(&out.stderr).trim().to_string()),
        Err(err) => Some(format!("could not run docker: {err}")),
    }
}

/// The container's log tail straight onto this process's own stdout and stderr, docker's two streams kept apart: what
/// `ic sandbox logs` prints, for a person or for the machine agent reading it back.
pub fn logs_passthrough(container: &str, tail: u32) -> Result<()> {
    let status = docker(&["logs", "--tail", &tail.to_string(), container]).status()?;
    if !status.success() {
        bail!("docker logs {container} failed.");
    }
    Ok(())
}

/// What the container wrote to stderr within `since` (docker's own spelling, `10m`): where netd and the daemon it
/// runs both write, in the order they wrote it. None when docker could not answer.
pub fn stderr_since(container: &str, since: &str) -> Option<String> {
    let out = docker(&["logs", "--since", since, container])
        .stdout(Stdio::null())
        .output()
        .ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stderr).into_owned())
}

/// The container's log tail into OUR log — captured before an rm destroys it.
pub fn logs_into(container: &str, tail: &str, log: &Log) {
    if let Ok(out) = docker(&["logs", "--tail", tail, container]).output() {
        log.write(&out.stdout);
        log.write(&out.stderr);
    }
}

/// Why a pull stopped, as docker's own words say it — and every branch here answers a different question:
/// who has to act. Only a registry that refuses the image to everyone is ours; a transfer that broke is
/// nobody's fault and beaten by another attempt, so a failure is never called a packaging fault on the
/// strength of a non-zero exit alone.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum PullRefusal {
    /// Docker reached no engine: it stopped (Docker Desktop quit, Intentic's engine's distro ended) after the setup
    /// checked it. Read first and never retried: every attempt asks the same engine that is not there.
    EngineGone,
    /// The registry answered and refuses this package anonymously: it is private, and publishing it is ours.
    Refused,
    /// The registry answered and has no such reference: the tag is missing from the package, also ours.
    Missing,
    /// Docker could not read its own credential store, so nothing reached the registry: the machine's to fix.
    Credentials,
    /// The registry answered and the transfer did not finish: network, and a re-run usually beats it.
    Broken,
}

/// Attempts a broken transfer gets before the flow stops. A pull that dies mid-transfer keeps the layers that
/// finished, so each retry is cheaper than the one before.
const PULL_ATTEMPTS: u32 = 3;

/// A pull that stopped, in the two halves a setup report keeps apart (platform.rs `Reporter::stopped`): what happened,
/// closed by docker's own last words, and what to do about it, which the wizard shows as the fix. Every other flow reads
/// it as the one sentence it bails with (its `Display`), so `?` still turns it into a [`Fail`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PullStop {
    what: String,
    remedy: String,
    words: Option<String>,
}

impl PullStop {
    /// What happened, with docker's own words at the end: the only trace of the cause that leaves a machine whose
    /// install log stays on it.
    pub fn problem(&self) -> String {
        match &self.words {
            Some(words) => format!("{} Docker said: {words}", self.what),
            None => self.what.clone(),
        }
    }

    /// What to do about it; empty when the problem already says it.
    pub fn remedy(&self) -> &str {
        &self.remedy
    }
}

impl std::fmt::Display for PullStop {
    /// The terminal's sentence: what happened, what to do, and docker's words last, as a failed pull has always read.
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        out.write_str(&self.what)?;
        if !self.remedy.is_empty() {
            write!(out, " {}", self.remedy)?;
        }
        if let Some(words) = &self.words {
            write!(out, " Docker said: {words}")?;
        }
        Ok(())
    }
}

/// A failure from before docker could say anything (it would not run): the message as it was, with no fix of its own.
impl From<Fail> for PullStop {
    fn from(fail: Fail) -> Self {
        PullStop {
            what: fail.0,
            remedy: String::new(),
            words: None,
        }
    }
}

/// Pull a published image, with the recoveries this can make itself: an existing local copy beats a failed
/// pull, a stale `docker login ghcr.io` (Docker Desktop's credential store) makes docker present a dead token
/// instead of pulling anonymously, and a broken transfer is retried. The login is cleared only for a failure
/// shaped like an auth refusal — a user's own ghcr.io login is not a network blip's to throw away. An engine that is
/// not there is said at once, before the first attempt as after any: a setup's own check of it can be minutes old by
/// the time its pull starts (a download ahead of it ran in between), and three pulls at a dead engine only delay the
/// one thing a person can do about it.
pub fn pull(image: &str, log: &Log) -> std::result::Result<Pulled, PullStop> {
    log.section(&format!("docker pull {image}"));
    if let Engine::Down(said) = engine(ENGINE_PROBE) {
        if let Some(stop) = engine_gone(&said) {
            log.write(said.as_bytes());
            return Err(stop);
        }
    }
    let server = try_capture(&[
        "version",
        "--format",
        "{{.Server.Platform.Name}}|{{.Server.Version}}",
    ]);
    if let Some(stop) = server.and_then(|server| too_old_to_unpack(image, &server)) {
        log.write(stop.what.as_bytes());
        return Err(stop);
    }
    pull_retrying(
        image,
        &mut || pull_once(image, log),
        &|| image_exists(image),
        &mut |wait| std::thread::sleep(std::time::Duration::from_secs(wait)),
        &mut || quiet(&["logout", "ghcr.io"]),
    )
}

/// The oldest Docker Engine that unpacks zstd layers (moby#41759, first released in 23.0). The sandbox image is published
/// with zstd layers (publish-images.sh): smaller to pull and quicker to unpack than gzip. An older engine downloads each
/// layer and then refuses it with a media-type error that reads like a broken network, so it is told before the download.
const ZSTD_ENGINE_MAJOR: u32 = 23;

/// A pull of the sandbox image refused before it starts, on a Docker Engine too old to unpack its zstd layers. `server`
/// is `docker version`'s `<platform name>|<version>`. Podman reads zstd whatever its own version numbers say, and an
/// engine that does not say what it is is let through to try. Pure.
fn too_old_to_unpack(image: &str, server: &str) -> Option<PullStop> {
    let (platform, version) = server.split_once('|')?;
    if !image.starts_with("ghcr.io/intentic/sandbox") || platform.to_lowercase().contains("podman")
    {
        return None;
    }
    let major: u32 = version.trim().split('.').next()?.parse().ok()?;
    (major < ZSTD_ENGINE_MAJOR).then(|| PullStop {
        what: format!(
            "Docker Engine {} on this device cannot unpack {image}: its layers are zstd-compressed, which Docker reads from version {ZSTD_ENGINE_MAJOR}.0 on.",
            version.trim()
        ),
        remedy: "Update Docker to 23 or newer, then re-run: Docker Desktop updates itself from its own menu; on Linux a distribution's docker.io package can be years behind, and Docker's own packages (https://docs.docker.com/engine/install/) are current.".to_string(),
        words: None,
    })
}

/// How a pull that lets the flow go on ended.
#[derive(Debug)]
#[must_use = "a pull that fell back on the local copy never asked the registry what its tag names now"]
pub enum Pulled {
    /// The registry answered: the tag here names what it names there.
    Fresh,
    /// The registry could not be asked, and the copy this machine already holds stands in for it: fine to start a
    /// sandbox on, never evidence that nothing newer exists. Carries why the pull stopped.
    LocalCopy(PullStop),
}

impl Pulled {
    /// Why the registry was not asked, when it was not.
    pub fn unasked(&self) -> Option<&PullStop> {
        match self {
            Pulled::Fresh => None,
            Pulled::LocalCopy(stop) => Some(stop),
        }
    }
}

/// The attempts [`pull`] makes, over the four things it does to the machine (pull once, look for a local copy, wait,
/// log out of ghcr.io), so a test can count them.
fn pull_retrying(
    image: &str,
    once: &mut dyn FnMut() -> Result<Streamed>,
    exists: &dyn Fn() -> bool,
    wait: &mut dyn FnMut(u64),
    logout: &mut dyn FnMut(),
) -> std::result::Result<Pulled, PullStop> {
    let mut cleared_login = false;
    let mut attempt = 0;
    // allow(product-polling): retry backoff after a download the network broke, PULL_ATTEMPTS at most.
    loop {
        attempt += 1;
        let pulled = once()?;
        if pulled.ok {
            return Ok(Pulled::Fresh);
        }
        let refusal = pull_refusal(&pulled.said);
        // No local copy to fall back on is asked of an engine that is not there: it cannot answer either.
        if refusal != PullRefusal::EngineGone && exists() {
            crate::ui::warn("pull failed but the image exists locally — using the local copy.");
            return Ok(Pulled::LocalCopy(pull_stop(
                image,
                refusal,
                &pulled.said,
                crate::engine::stamp(),
            )));
        }
        match refusal {
            PullRefusal::Refused if !cleared_login => {
                cleared_login = true;
                crate::ui::warn(
                    "the registry refused the pull — clearing a stale ghcr.io login and retrying anonymously…",
                );
                logout();
            }
            PullRefusal::Broken if attempt < PULL_ATTEMPTS => {
                let seconds = pull_backoff(attempt);
                crate::ui::warn(&format!(
                    "the download broke before it finished — retrying in {seconds}s (attempt {} of {PULL_ATTEMPTS})…",
                    attempt + 1
                ));
                wait(seconds);
            }
            _ => {
                return Err(pull_stop(
                    image,
                    refusal,
                    &pulled.said,
                    crate::engine::stamp(),
                ))
            }
        }
    }
}

/// The stop for a download whose engine went away, when docker's words say it reached none; None when they do not.
/// Any download's words will do: a pull's, a `docker load`'s (image_cache.rs), a probe's.
pub fn engine_gone(said: &str) -> Option<PullStop> {
    intentic_docker_host::refusal::unreachable(said)
        .then(|| gone_stop(gone_engine(said, crate::engine::stamp()), said))
}

/// Which engine went away, for the remedy that names it: the pipe or socket docker's words name, else the engine this
/// device's sandboxes run on (`engine::stamp`). None when neither says, and the remedy stays general. Pure.
fn gone_engine(said: &str, stamp: &str) -> Option<crate::engine::Kind> {
    use crate::engine::Kind;
    let lower = said.to_ascii_lowercase();
    if stamp == Kind::Intentic.id() || lower.contains("/pipe/intentic-engine") {
        return Some(Kind::Intentic);
    }
    // Docker Desktop's pipe on Windows, and its per-user socket on macOS and Linux.
    if lower.contains("/pipe/dockerdesktoplinuxengine")
        || lower.contains("/.docker/run/docker.sock")
        || lower.contains("/.docker/desktop/docker.sock")
        || stamp == Kind::DockerDesktop.id()
    {
        return Some(Kind::DockerDesktop);
    }
    None
}

/// What a download says when its engine went away: which engine stopped, how to start it again, and that nothing
/// downloaded so far is lost. Pure.
fn gone_stop(engine: Option<crate::engine::Kind>, said: &str) -> PullStop {
    use crate::engine::Kind;
    let (what, start) = match engine {
        Some(Kind::DockerDesktop) => (
            "Docker Desktop stopped while the sandbox image was downloading.",
            "Start Docker Desktop and wait until it says it's running, then re-run the setup.",
        ),
        Some(Kind::Intentic) => (
            "Intentic's engine stopped while the sandbox image was downloading.",
            "Start Intentic's engine again (open the Intentic app, which starts it by itself, or run ic engine start), then re-run the setup.",
        ),
        _ => (
            "Docker stopped while the sandbox image was downloading.",
            "Start Docker again and wait until it is running, then re-run the setup.",
        ),
    };
    PullStop {
        what: what.to_string(),
        remedy: format!("{start} The parts already downloaded are kept."),
        words: docker_last_words(said),
    }
}

/// Seconds before the next attempt: long enough for a blip to pass, short enough that a person waits it out.
fn pull_backoff(attempt: u32) -> u64 {
    match attempt {
        1 => 3,
        _ => 10,
    }
}

/// Read docker's output for the one distinction that decides who acts. Needles are the registry's own error
/// codes, matched narrowly: Windows' "Access is denied." is a daemon refusing this account, not a registry
/// refusing this package, and must never be read as one.
fn pull_refusal(said: &str) -> PullRefusal {
    // Read before anything about the registry: with no engine, nothing reached it, and nothing here is about it.
    if intentic_docker_host::refusal::unreachable(said) {
        return PullRefusal::EngineGone;
    }
    let text = said.to_lowercase();
    // Read first: the credential store fails before any registry answer, and its message is the only one
    // carrying these words.
    if text.contains("error getting credentials")
        || text.contains("credential helper")
        || text.contains("credsstore")
    {
        return PullRefusal::Credentials;
    }
    // ": denied" is ghcr.io's refusal when the word ends the line, as in "error from registry: denied" or
    // "...manifests/stable\": denied". Windows' "...docker_engine: Access is denied." never contains it.
    if text.contains("unauthorized")
        || text.contains("authentication required")
        || text.contains("denied:")
        || text.contains(": denied")
        || text.contains("access denied")
        || text.contains("insufficient_scope")
        || text.contains("forbidden")
    {
        return PullRefusal::Refused;
    }
    if text.contains("manifest unknown")
        || text.contains("manifest for")
        || text.contains("repository does not exist")
        || text.contains("name unknown")
    {
        return PullRefusal::Missing;
    }
    PullRefusal::Broken
}

/// Where a stopped pull ends: what happened, who fixes it and how, and docker's own last line — which is the only
/// trace of the cause that reaches a user whose install log stays on their machine. `stamp` names the engine in use
/// (`engine::stamp`). Pure.
fn pull_stop(image: &str, refusal: PullRefusal, said: &str, stamp: &str) -> PullStop {
    let (what, remedy) = match refusal {
        PullRefusal::EngineGone => return gone_stop(gone_engine(said, stamp), said),
        PullRefusal::Refused => (
            format!("the registry refused an anonymous pull of {image} — its package is not public, which is a packaging fault on our side, not a problem with your machine."),
            "Report it, or if this org is yours make the package public at https://github.com/orgs/intentic/packages, then re-run.".to_string(),
        ),
        PullRefusal::Missing => (
            format!("the registry has no {image} — that reference is missing from the package, which is ours to fix, not a problem with your machine."),
            "Report it, then re-run.".to_string(),
        ),
        PullRefusal::Credentials => (
            format!("docker could not read its own saved credentials, so the pull of {image} never reached the registry."),
            "Run 'docker logout ghcr.io' (or remove \"credsStore\" from ~/.docker/config.json), then re-run.".to_string(),
        ),
        PullRefusal::Broken => (
            format!("{image} did not finish downloading in {PULL_ATTEMPTS} attempts. That is most often the network between this machine and the registry (docker's own words close this message)."),
            "Re-run when the connection is steadier: the layers that finished are kept, so the next pull resumes rather than starting over.".to_string(),
        ),
    };
    PullStop {
        what,
        remedy,
        words: docker_last_words(said),
    }
}

/// Docker's last sentence about the pull, picked out of the layer chatter the readout already absorbed —
/// trimmed to fit a message a person reads. None when docker printed nothing but chatter.
fn docker_last_words(said: &str) -> Option<String> {
    let line = said
        .split(['\n', '\r'])
        .map(str::trim)
        .rfind(|line| !line.is_empty() && !is_layer_chatter(line))?;
    let kept: String = line.chars().take(200).collect();
    Some(if kept.chars().count() < line.chars().count() {
        format!("{kept}…")
    } else {
        kept
    })
}

/// A line the pull readout accounts for: a layer report, the `tag: Pulling from repo` header, or a bare
/// token (an image reference, a digest). Everything else docker prints is a sentence about the pull.
fn is_layer_chatter(line: &str) -> bool {
    let Some((head, rest)) = line.split_once(": ") else {
        return !line.contains(char::is_whitespace);
    };
    (head.len() >= 6 && head.chars().all(|c| c.is_ascii_hexdigit()))
        || rest.starts_with("Pulling from ")
}

/// One attempt. A pipe gets docker's own output byte for byte — it is what an install log has always held,
/// and the desktop app counts those same layer lines for its bar. A terminal gets the count instead.
fn pull_once(image: &str, log: &Log) -> Result<Streamed> {
    // Every layer line also reaches a prepare's progress marker, if one is running (sandbox/preparing.rs): the
    // background prepare has no terminal, and it is the download the update card most needs to see.
    // So does a pull ahead of the first setup, counted for its own markers (image_cache.rs `pull_ahead`).
    // A program reading events gets each layer line as one, and docker's other lines as they are.
    let shown = if crate::ui::is_rich() || crate::ui::events() {
        Shown::Lines {
            keep: |line| {
                observe_pull(line);
                !crate::ui::pull_line(line)
            },
            show: if crate::ui::events() {
                crate::ui::plain
            } else {
                crate::ui::note
            },
        }
    } else {
        Shown::Watched {
            watch: observe_pull,
        }
    };
    let mut command = docker(&["pull", image]);
    // The PATH the child runs with: our engine's own CLI folder may come first (apply_engine_env).
    let path = command
        .get_envs()
        .find(|(name, _)| *name == "PATH")
        .and_then(|(_, value)| value.map(OsString::from))
        .or_else(|| std::env::var_os("PATH"))
        .unwrap_or_default();
    if let Some(copy) = credentials::for_pull(&path) {
        let said = format!(
            "docker's config names a credential helper it cannot run here ({}), so this pull reads a copy without it ({}): the image is public and needs no login.",
            copy.dropped.join(", "),
            copy.dir.display()
        );
        log.write(format!("{said}\n").as_bytes());
        static SAID: std::sync::Once = std::sync::Once::new();
        SAID.call_once(|| crate::ui::note(&said));
        command.env("DOCKER_CONFIG", &copy.dir);
    }
    stream_command(command, None, shown, log)
}

/// One line of a pull, to whoever is counting one: a prepare being announced, a pull ahead of the first setup.
fn observe_pull(line: &str) {
    crate::sandbox::preparing::observe(line);
    crate::image_cache::observe_pull(line);
}

#[cfg(test)]
mod tests {
    use super::{
        confirm_gone, docker_last_words, engine_trouble, gone_engine, gone_stop,
        is_containerd_store, local_image_output, mount_source_format, presence_of, pull_refusal,
        pull_retrying, pull_stop, refusal_of, too_old_to_unpack, wrong_container_platform,
        Presence, PullRefusal, Streamed,
    };

    #[test]
    fn an_env_ends_with_its_last_pair_and_not_with_the_newline_docker_puts_behind_it() {
        let world = crate::world::World::new();
        world.environment(&["A=1", "B=two\nlines"], &["PATH=/bin"]);
        let whole = super::container_env_nul("c").unwrap();
        assert_eq!(whole, b"PATH=/bin\0A=1\0B=two\nlines\0");
        assert_eq!(super::given_env_nul("c").unwrap(), b"A=1\0B=two\nlines\0");
    }

    #[test]
    fn the_containerd_store_is_read_off_the_driver_status_and_its_builds_export_zstd() {
        // `docker info --format '{{json .DriverStatus}}'` on Docker 29's default store, and on a classic one.
        assert!(is_containerd_store(
            r#"[["driver-type","io.containerd.snapshotter.v1"]]"#
        ));
        assert!(!is_containerd_store(
            r#"[["Backing Filesystem","extfs"],["Supports d_type","true"]]"#
        ));
        assert!(!is_containerd_store("null"));
        assert_eq!(
            local_image_output("intentic-sandbox-env-abc:123"),
            "type=image,name=intentic-sandbox-env-abc:123,oci-mediatypes=true,compression=zstd,compression-level=1"
        );
    }

    #[test]
    fn a_container_is_absent_only_when_docker_says_so_and_an_engine_that_did_not_answer_is_unknown()
    {
        assert_eq!(presence_of(Some(0), false, ""), Presence::Exists);
        assert_eq!(
            presence_of(
                Some(1),
                false,
                "Error response from daemon: No such container: intentic-sandbox-x"
            ),
            Presence::Absent
        );
        assert_eq!(
            presence_of(Some(1), false, "Error: No such object: intentic-sandbox-x"),
            Presence::Absent
        );
        // rog, 2026-10-31 23:35: the engine was running and stuck, and inspect failed without saying the container was gone.
        assert_eq!(
            presence_of(
                Some(1),
                false,
                "error during connect: Get \"http://%2F%2F.%2Fpipe%2FdockerDesktopLinuxEngine/v1.47/containers/x/json\": context deadline exceeded"
            ),
            Presence::Unknown(
                "error during connect: Get \"http://%2F%2F.%2Fpipe%2FdockerDesktopLinuxEngine/v1.47/containers/x/json\": context deadline exceeded"
                    .to_string()
            )
        );
        assert_eq!(
            presence_of(None, true, ""),
            Presence::Unknown("docker did not answer within 20 seconds".to_string())
        );
        assert_eq!(
            presence_of(Some(125), false, ""),
            Presence::Unknown("docker exited with 125 and said nothing".to_string())
        );
        assert_eq!(
            presence_of(Some(0), true, ""),
            Presence::Unknown("docker did not answer within 20 seconds".to_string())
        );
    }

    #[test]
    fn an_exec_that_failed_on_its_own_is_told_apart_from_an_engine_that_did_not_answer() {
        assert!(engine_trouble(
            "error during connect: Get \"http://%2F%2F.%2Fpipe%2Fdocker_engine/v1.47/exec\": EOF"
        ));
        assert!(engine_trouble(
            "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?"
        ));
        assert!(engine_trouble(
            "Error response from daemon: context deadline exceeded"
        ));
        assert!(!engine_trouble(""));
        assert!(!engine_trouble(
            "Error response from daemon: container 0123 is not running"
        ));
        assert!(!engine_trouble(
            "OCI runtime exec failed: exec failed: unable to start container process"
        ));
    }

    #[test]
    fn a_container_is_gone_only_after_two_absent_reads_a_pause_apart_and_ps_agreeing() {
        let reads = |answers: Vec<Presence>| {
            let mut answers = answers.into_iter();
            move || answers.next().expect("asked once too often")
        };
        let mut paused = 0;
        assert_eq!(
            confirm_gone(
                "c",
                reads(vec![Presence::Absent, Presence::Absent]),
                || Some(vec!["c-parked".to_string()]),
                || paused += 1
            ),
            Presence::Absent
        );
        assert_eq!(paused, 1);
        // The first read decides alone when it is not an absence: nothing is paused for, nothing else asked.
        let unknown = Presence::Unknown("docker did not answer within 20 seconds".to_string());
        assert_eq!(
            confirm_gone(
                "c",
                reads(vec![unknown.clone()]),
                || panic!("ps asked"),
                || panic!("paused")
            ),
            unknown
        );
        assert_eq!(
            confirm_gone(
                "c",
                reads(vec![Presence::Exists]),
                || panic!("ps asked"),
                || panic!("paused")
            ),
            Presence::Exists
        );
        // Back on the second look, or the engine stalling between the two: not gone.
        assert_eq!(
            confirm_gone(
                "c",
                reads(vec![Presence::Absent, Presence::Exists]),
                || panic!("ps asked"),
                || ()
            ),
            Presence::Exists
        );
        assert_eq!(
            confirm_gone(
                "c",
                reads(vec![Presence::Absent, unknown.clone()]),
                || panic!("ps asked"),
                || ()
            ),
            unknown
        );
        // ps disagreeing, or not answering, is not a confirmation.
        assert_eq!(
            confirm_gone(
                "c",
                reads(vec![Presence::Absent, Presence::Absent]),
                || Some(vec!["c".to_string()]),
                || ()
            ),
            Presence::Unknown(
                "docker inspect says there is no c, but docker ps -a lists it".to_string()
            )
        );
        assert_eq!(
            confirm_gone(
                "c",
                reads(vec![Presence::Absent, Presence::Absent]),
                || None,
                || ()
            ),
            Presence::Unknown("docker ps -a did not answer".to_string())
        );
    }
    use crate::engine::Kind;
    #[test]
    fn a_docker_engine_older_than_23_is_told_to_update_before_it_downloads_a_zstd_sandbox_image() {
        let image = "ghcr.io/intentic/sandbox:stable";
        let stop =
            too_old_to_unpack(image, "Docker Engine - Community|20.10.24+dfsg1").expect("refused");
        assert!(
            stop.what.contains("Docker Engine 20.10.24+dfsg1"),
            "{}",
            stop.what
        );
        assert!(stop.remedy.contains("23 or newer"), "{}", stop.remedy);
        for current in [
            "Docker Engine - Community|23.0.0",
            "Docker Desktop 4.82.0 (123)|29.9.0",
        ] {
            assert!(too_old_to_unpack(image, current).is_none(), "{current}");
        }
        // Podman reads zstd whatever its version says; another image is not ours to judge; an unreadable answer tries.
        assert!(too_old_to_unpack(image, "Podman Engine|4.9.3").is_none());
        assert!(too_old_to_unpack(
            "docker.io/library/alpine:3",
            "Docker Engine - Community|20.10.5"
        )
        .is_none());
        assert!(too_old_to_unpack(image, "Docker Engine - Community|").is_none());
        assert!(too_old_to_unpack(image, "nonsense").is_none());
    }

    #[test]
    fn a_mount_is_named_the_way_docker_run_takes_it_back() {
        // Byte for byte the template the /agent-auth replay used before it moved here: the recreate that mounts
        // the shared credentials and the pre-flight that mounts /work and /history read one template.
        assert_eq!(
            mount_source_format("/agent-auth"),
            "{{range .Mounts}}{{if eq .Destination \"/agent-auth\"}}{{if eq .Type \"volume\"}}{{.Name}}{{else}}{{.Source}}{{end}}{{end}}{{end}}"
        );
        // The destination is matched exactly, so /work never also answers for a mount at /workspace.
        assert!(mount_source_format("/work").contains("eq .Destination \"/work\"}}"));
    }

    /* THE ONE WAIT IN THIS FILE THAT GIVES UP, exercised on a real child: a probe that never exits must not hold an update with it. */

    #[cfg(unix)]
    #[test]
    fn a_command_past_its_deadline_is_killed_and_what_it_printed_is_kept() {
        let mut hangs = std::process::Command::new("sh");
        // `exec`, so the killed child IS the sleep: a sleep left behind as a grandchild would hold the pipes open.
        hangs.args(["-c", "echo started; exec sleep 30"]);
        let began = std::time::Instant::now();
        let ran = super::bounded(hangs, std::time::Duration::from_millis(300)).expect("sh runs");
        assert!(ran.timed_out);
        assert_eq!(ran.code, None);
        assert_eq!(ran.stdout, "started");
        // Far above the 300ms deadline, far below the 30s the child asked for: a hang bound, not a timing.
        assert!(began.elapsed() < std::time::Duration::from_secs(10));
    }

    #[cfg(unix)]
    #[test]
    fn a_command_that_finishes_in_time_reports_its_exit_and_both_streams() {
        let mut answers = std::process::Command::new("sh");
        answers.args(["-c", "echo '{\"plan\":1}'; echo oops >&2; exit 3"]);
        let ran = super::bounded(answers, std::time::Duration::from_secs(20)).expect("sh runs");
        assert!(!ran.timed_out);
        assert_eq!(ran.code, Some(3));
        assert_eq!(ran.stdout, "{\"plan\":1}");
        assert_eq!(ran.stderr, "oops");
    }

    // Verbatim from a runner launch on Windows whose network was missing.
    #[test]
    fn a_refused_launch_is_quoted_as_docker_said_it_without_the_usage_pointer() {
        let stderr = b"docker: Error response from daemon: failed to set up container networking: network intentic-workspace-runner-omen not found\n\nRun 'docker run --help' for more information\n";
        assert_eq!(
            refusal_of(stderr).as_deref(),
            Some("docker: Error response from daemon: failed to set up container networking: network intentic-workspace-runner-omen not found")
        );
    }

    #[test]
    fn a_launch_refused_in_silence_has_no_words_to_quote() {
        assert_eq!(
            refusal_of(b"\nRun 'docker run --help' for more information\n"),
            None
        );
        assert_eq!(refusal_of(b""), None);
    }

    /* WHO HAS TO ACT, read out of docker's words — the one question a failed pull must not guess at. */

    #[test]
    fn a_registry_that_refuses_the_package_is_ours() {
        assert_eq!(
            pull_refusal("denied: requested access to the resource is denied"),
            PullRefusal::Refused
        );
        assert_eq!(
            pull_refusal("Error response from daemon: unauthorized: authentication required"),
            PullRefusal::Refused
        );
        assert_eq!(
            pull_refusal(
                "pull access denied for x, repository does not exist or may require 'docker login'"
            ),
            PullRefusal::Refused
        );
        // ghcr.io's wording for a stale login on Docker Desktop (2026-10-04). It used to fall through to Broken, so
        // the login was never cleared and the user was told their network was at fault.
        assert_eq!(
            pull_refusal("Error response from daemon: error from registry: denied"),
            PullRefusal::Refused
        );
        assert_eq!(
            pull_refusal(
                "Error response from daemon: Head \"https://ghcr.io/v2/intentic/sandbox/manifests/stable\": denied"
            ),
            PullRefusal::Refused
        );
    }

    #[test]
    fn a_missing_reference_is_ours_too() {
        assert_eq!(
            pull_refusal(
                "manifest for ghcr.io/intentic/sandbox:stable not found: manifest unknown"
            ),
            PullRefusal::Missing
        );
    }

    #[test]
    fn a_transfer_that_broke_is_nobodys_packaging_fault() {
        // Every one of these ended a real pull mid-download. None of them says anything about our registry,
        // and calling them a refusal sends a user to settings they cannot change and did not break.
        for said in [
            "failed to copy: httpReadSeeker: failed open: unexpected status code 503",
            "error pulling image configuration: download failed after attempts=6: dial tcp: i/o timeout",
            "net/http: TLS handshake timeout",
            "read tcp 10.0.0.2:52344->140.82.121.33:443: read: connection reset by peer",
            "failed to register layer: no space left on device",
            "toomanyrequests: retry-after 300s",
        ] {
            assert_eq!(pull_refusal(said), PullRefusal::Broken, "{said}");
        }
    }

    #[test]
    fn a_windows_daemon_refusing_this_account_is_not_a_registry_refusal() {
        // "Access is denied." is the engine refusing this user, one word away from the registry's "denied:".
        assert_eq!(
            pull_refusal(
                "error during connect: in the default daemon configuration on Windows, ... Access is denied."
            ),
            PullRefusal::Broken
        );
        assert_eq!(
            pull_refusal("error during connect: open //./pipe/docker_engine: Access is denied."),
            PullRefusal::Broken
        );
    }

    #[test]
    fn a_broken_credential_store_points_at_the_store() {
        let refusal = pull_refusal("error getting credentials - err: exit status 1, out: ``");
        assert_eq!(refusal, PullRefusal::Credentials);
        let stop = pull_stop("ghcr.io/intentic/sandbox:stable", refusal, "", "native");
        assert!(stop.remedy().contains("docker logout ghcr.io"), "{stop}");
        assert!(stop.to_string().contains("docker logout ghcr.io"), "{stop}");
    }

    #[test]
    fn only_a_real_refusal_sends_a_user_to_our_packaging() {
        let ours = pull_stop(
            "ghcr.io/intentic/sandbox:stable",
            PullRefusal::Refused,
            "denied: requested access to the resource is denied",
            "native",
        )
        .to_string();
        assert!(ours.contains("packaging fault on our side"), "{ours}");
        assert!(
            ours.contains("https://github.com/orgs/intentic/packages"),
            "{ours}"
        );

        let theirs = pull_stop(
            "ghcr.io/intentic/sandbox:stable",
            PullRefusal::Broken,
            "net/http: TLS handshake timeout",
            "native",
        )
        .to_string();
        assert!(!theirs.contains("packaging"), "{theirs}");
        assert!(!theirs.contains("not public"), "{theirs}");
        assert!(theirs.contains("Re-run"), "{theirs}");
        // Docker's own line rides along: the install log stays on the user's machine, this message does not.
        assert!(theirs.contains("TLS handshake timeout"), "{theirs}");
    }

    /* AN ENGINE THAT WENT AWAY UNDER A DOWNLOAD — said as that, never as the network, and never retried. */

    /// Verbatim from the setup report a Windows PC sent on 2026-10-12: Docker Desktop had stopped, and the setup blamed
    /// the network, with no fix, after three attempts at an engine that was not there.
    const DESKTOP_GONE: &str = "failed to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine; check if the path is correct and if the daemon is running: open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified.";
    const SOCKET_GONE: &str = "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?";
    const IMAGE: &str = "ghcr.io/intentic/sandbox:stable";

    #[test]
    fn docker_desktop_stopping_under_a_pull_is_said_as_that_with_its_fix() {
        assert_eq!(pull_refusal(DESKTOP_GONE), PullRefusal::EngineGone);
        // The pipe names Docker Desktop, whatever this device's record says it runs on.
        let stop = pull_stop(IMAGE, PullRefusal::EngineGone, DESKTOP_GONE, "native");
        let problem = stop.problem();
        assert!(
            problem.starts_with("Docker Desktop stopped while the sandbox image was downloading."),
            "{problem}"
        );
        assert!(!problem.contains("network"), "{problem}");
        // Docker's own words still close it.
        assert!(
            problem.contains("Docker said: failed to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine"),
            "{problem}"
        );
        assert_eq!(
            stop.remedy(),
            "Start Docker Desktop and wait until it says it's running, then re-run the setup. The parts already downloaded are kept."
        );
        // The terminal's one sentence: what, the fix, then docker's words last.
        let sentence = stop.to_string();
        let fix_at = sentence.find("Start Docker Desktop").expect("the fix");
        let said_at = sentence.find("Docker said:").expect("docker's words");
        assert!(fix_at < said_at, "{sentence}");
    }

    #[test]
    fn a_linux_daemon_gone_gets_the_general_fix_and_a_desktop_socket_names_docker_desktop() {
        assert_eq!(pull_refusal(SOCKET_GONE), PullRefusal::EngineGone);
        assert_eq!(gone_engine(SOCKET_GONE, "native"), None);
        let stop = gone_stop(None, SOCKET_GONE);
        assert!(
            stop.problem()
                .starts_with("Docker stopped while the sandbox image was downloading."),
            "{}",
            stop.problem()
        );
        assert!(
            stop.remedy().starts_with("Start Docker again"),
            "{}",
            stop.remedy()
        );
        assert!(stop
            .remedy()
            .ends_with("The parts already downloaded are kept."));
        assert_eq!(
            gone_engine(
                "Cannot connect to the Docker daemon at unix:///Users/ada/.docker/run/docker.sock. Is the docker daemon running?",
                "native"
            ),
            Some(Kind::DockerDesktop)
        );
        // A Windows PC whose record says Docker Desktop, on its older pipe name.
        assert_eq!(
            gone_engine(
                "error during connect: open //./pipe/docker_engine: The system cannot find the file specified.",
                "dockerDesktop"
            ),
            Some(Kind::DockerDesktop)
        );
        // Rancher Desktop, or anything else the person runs: the general fix.
        assert_eq!(
            gone_engine(
                "error during connect: open //./pipe/docker_engine: The system cannot find the file specified.",
                "own"
            ),
            None
        );
    }

    #[test]
    fn intentic_engine_stopping_is_named_with_the_way_it_starts_again() {
        let said = "failed to connect to the docker API at npipe:////./pipe/intentic-engine.Ada; check if the path is correct and if the daemon is running: open //./pipe/intentic-engine.Ada: The system cannot find the file specified.";
        assert_eq!(pull_refusal(said), PullRefusal::EngineGone);
        assert_eq!(gone_engine(said, "dockerDesktop"), Some(Kind::Intentic));
        // Its TLS endpoint names no engine; the record does.
        let tcp = "error during connect: Get \"https://127.0.0.1:2378/v1.47/version\": dial tcp 127.0.0.1:2378: connectex: No connection could be made because the target machine actively refused it.";
        assert_eq!(pull_refusal(tcp), PullRefusal::EngineGone);
        assert_eq!(gone_engine(tcp, "intentic"), Some(Kind::Intentic));
        let stop = gone_stop(Some(Kind::Intentic), said);
        assert!(
            stop.problem().starts_with("Intentic's engine stopped"),
            "{}",
            stop.problem()
        );
        assert!(
            stop.remedy().contains("ic engine start"),
            "{}",
            stop.remedy()
        );
        assert!(stop
            .remedy()
            .ends_with("The parts already downloaded are kept."));
    }

    #[test]
    fn the_network_case_keeps_its_words_and_now_carries_its_fix() {
        let stop = pull_stop(
            IMAGE,
            PullRefusal::Broken,
            "net/http: TLS handshake timeout",
            "native",
        );
        assert!(
            stop.problem().starts_with(
                "ghcr.io/intentic/sandbox:stable did not finish downloading in 3 attempts. That is most often the network between this machine and the registry"
            ),
            "{}",
            stop.problem()
        );
        assert!(stop
            .problem()
            .ends_with("Docker said: net/http: TLS handshake timeout"));
        // The fix the wizard shows was empty before; it says what a re-run keeps.
        assert!(stop.remedy().starts_with("Re-run"), "{}", stop.remedy());
        assert!(
            stop.remedy().contains("the layers that finished are kept"),
            "{}",
            stop.remedy()
        );
        // And the fix is said once, not again inside the problem.
        assert!(
            !stop.problem().contains("layers that finished"),
            "{}",
            stop.problem()
        );
    }

    /// One scripted run of the retry loop: what each attempt printed, and everything the loop did to the machine.
    struct Scripted {
        attempts: usize,
        local_copy_asked: usize,
        waits: Vec<u64>,
        logouts: usize,
        ended: Result<super::Pulled, super::PullStop>,
    }

    fn scripted(said: &[&str]) -> Scripted {
        let mut next = said.iter();
        let mut attempts = 0;
        let local_copy_asked = std::cell::Cell::new(0);
        let mut waits = Vec::new();
        let mut logouts = 0;
        let ended = pull_retrying(
            IMAGE,
            &mut || {
                attempts += 1;
                let said = next
                    .next()
                    .expect("the loop asked for more attempts than scripted");
                Ok(Streamed {
                    ok: false,
                    said: (*said).to_string(),
                })
            },
            &|| {
                local_copy_asked.set(local_copy_asked.get() + 1);
                false
            },
            &mut |seconds| waits.push(seconds),
            &mut || logouts += 1,
        );
        Scripted {
            attempts,
            local_copy_asked: local_copy_asked.get(),
            waits,
            logouts,
            ended,
        }
    }

    #[test]
    fn a_pull_at_an_engine_that_is_gone_stops_at_the_first_attempt() {
        let run = scripted(&[DESKTOP_GONE]);
        assert_eq!(
            run.attempts, 1,
            "no retry against an engine that is not there"
        );
        assert!(run.waits.is_empty(), "no wait either: {:?}", run.waits);
        assert_eq!(run.local_copy_asked, 0);
        assert_eq!(run.logouts, 0);
        let stop = run.ended.expect_err("the pull stops");
        assert!(stop
            .problem()
            .contains("stopped while the sandbox image was downloading"));
        assert!(!stop.remedy().is_empty());
    }

    #[test]
    fn an_engine_that_goes_away_between_attempts_ends_the_retries_there() {
        // The transfer broke when Docker went down mid-download; the retry then found no engine.
        let run = scripted(&["unexpected EOF", SOCKET_GONE]);
        assert_eq!(run.attempts, 2);
        assert_eq!(run.waits, vec![3]);
        let stop = run.ended.expect_err("the pull stops");
        assert!(stop
            .problem()
            .contains("stopped while the sandbox image was downloading"));
    }

    #[test]
    fn a_registry_out_of_reach_leaves_the_copy_this_machine_holds_to_run() {
        // A setup asks the registry even when a copy is here (connect.rs): offline, that copy is what it starts on.
        let mut attempts = 0;
        let ended = pull_retrying(
            IMAGE,
            &mut || {
                attempts += 1;
                Ok(Streamed {
                    ok: false,
                    said: "Error response from daemon: Get \"https://ghcr.io/v2/\": dial tcp: lookup ghcr.io: no such host".to_string(),
                })
            },
            &|| true,
            &mut |_| panic!("no wait: the copy is here"),
            &mut || panic!("no logout: nothing refused the pull"),
        );
        assert_eq!(attempts, 1);
        assert!(ended.is_ok());
    }

    #[test]
    fn a_local_copy_standing_in_for_a_pull_says_the_registry_was_never_asked() {
        // rog, 2026-12-13: the copy stood in for every update's pull, and each one called the sandbox current.
        let ended = pull_retrying(
            IMAGE,
            &mut || {
                Ok(Streamed {
                    ok: false,
                    said: "error getting credentials - err: exec: \"docker-credential-desktop.exe\": executable file not found in $PATH, out: ``".to_string(),
                })
            },
            &|| true,
            &mut |_| panic!("no wait"),
            &mut || panic!("no logout: the registry was never reached"),
        );
        let stop = ended
            .expect("the copy here stands in")
            .unasked()
            .cloned()
            .expect("and the pull says it never asked the registry");
        assert!(stop
            .problem()
            .contains("could not read its own saved credentials"));
    }

    #[test]
    fn a_broken_transfer_is_still_retried_to_the_limit() {
        let broke = "read tcp 10.0.0.2:52344->140.82.121.33:443: read: connection reset by peer";
        let run = scripted(&[broke, broke, broke]);
        assert_eq!(run.attempts, 3);
        assert_eq!(run.waits, vec![3, 10]);
        assert_eq!(run.local_copy_asked, 3);
        let stop = run.ended.expect_err("the pull stops");
        assert!(stop
            .problem()
            .contains("did not finish downloading in 3 attempts"));
        assert!(stop.remedy().contains("the layers that finished are kept"));
    }

    #[test]
    fn dockers_last_words_survive_the_layer_chatter() {
        let said = concat!(
            "stable: Pulling from intentic/sandbox\n",
            "6e3729cf69e0: Pulling fs layer\r",
            "6e3729cf69e0: Downloading [===>   ] 12MB/45MB\r",
            "error pulling image configuration: download failed after attempts=6: i/o timeout\n",
            "c4e6c4d4ab21: Already exists\n",
        );
        assert_eq!(
            docker_last_words(said).as_deref(),
            Some(
                "error pulling image configuration: download failed after attempts=6: i/o timeout"
            )
        );
    }

    #[test]
    fn a_pull_that_printed_only_chatter_says_nothing() {
        assert_eq!(
            docker_last_words(
                "stable: Pulling from intentic/sandbox\nghcr.io/intentic/sandbox:stable\n"
            ),
            None
        );
        assert_eq!(docker_last_words(""), None);
    }

    #[test]
    fn a_long_line_is_cut_where_a_person_stops_reading() {
        let words = docker_last_words(&format!("error: {}", "x".repeat(400)))
            .expect("a sentence is not chatter");
        assert_eq!(words.chars().count(), 201, "200 chars and the ellipsis");
        assert!(words.ends_with('…'), "{words}");
    }

    /* The one decision in this file that is pure, and the one whose absence let a whole class of Windows install failure through: the daemon answers. */

    #[test]
    fn a_linux_daemon_is_what_we_want() {
        assert!(wrong_container_platform(Some("linux")).is_none());
    }

    #[test]
    fn a_windows_daemon_is_refused_with_the_click_that_fixes_it() {
        let (problem, remedy) =
            wrong_container_platform(Some("windows")).expect("windows containers must be refused");
        assert!(
            problem.contains("windows containers"),
            "names what it found: {problem}"
        );
        assert!(
            remedy.contains("Switch to Linux containers"),
            "names the remedy: {remedy}"
        );
    }

    #[test]
    fn an_unidentifiable_daemon_is_not_a_misconfigured_one() {
        // A daemon too old to report Server.Os has done nothing wrong. Refusing what we cannot identify would
        // turn "we could not tell" into "you are misconfigured" — the exact failure this preflight avoids.
        assert!(wrong_container_platform(None).is_none());
    }
}
