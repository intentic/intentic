//! Proxy intentic-machine keyring --json to Passwords; never open the vault or duplicate its JSON schema in Rust.
//! Secrets go only as JSON on child stdin, never argv/errors/logs; pure argument builders never receive them.
//! Hold input in Secret for zeroing on drop, close stdin after writing, and allow over two minutes for Hello/polkit approval.
//! The reads the agent only relays are asked on the keyring's own pipe first, its answer passed through raw (pipe.rs).

mod pipe;

use std::io::{Read, Write};
use std::process::{Command, Stdio};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::Emitter;

use crate::scripts::{self, Host};

type CommandResult<T> = Result<T, String>;

/// How long a read gets (`status`, `list`): the keyring answers those without asking anybody.
const READ_LIMIT: Duration = Duration::from_secs(30);

/// How long a change gets: the keyring may wait two minutes on Windows Hello or its passphrase, and the agent has to
/// start and relay around that.
const CONSENT_LIMIT: Duration = Duration::from_secs(150);

/// An update downloads and verifies a release, asks the running keyring, then may wait ten minutes for UAC/pkexec.
const UPGRADE_LIMIT: Duration = Duration::from_secs(15 * 60);

/// How long a finished child's pipes are waited on, the bounded crate's grace: a helper it left behind can hold them.
const DRAIN_GRACE: Duration = intentic_bounded::DRAIN_GRACE;

/// What the webview is told when this computer's agent has no `keyring` verb: it predates the keyring.
const TOO_OLD: &str =
    "This computer's Intentic agent has no keyring yet. Update the agent, then try again.";

/// A value bound for a child's standard input: zeroed when dropped, and never printed, by Debug or anything else.
pub struct Secret(Vec<u8>);

impl Secret {
    fn bytes(&self) -> &[u8] {
        &self.0
    }

    /// A second copy for the thread that feeds a child, zeroed on its own drop like the first.
    fn copy(&self) -> Secret {
        Secret(self.0.clone())
    }
}

impl From<String> for Secret {
    fn from(value: String) -> Self {
        Secret(value.into_bytes())
    }
}

impl Drop for Secret {
    fn drop(&mut self) {
        self.0.fill(0);
        // Keeps the zeroing from being dropped as a dead store on memory about to be freed.
        std::hint::black_box(&self.0);
    }
}

impl std::fmt::Debug for Secret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Secret(..)")
    }
}

/// A keyring entry's name, as `{{secret:NAME}}` carries it: a letter or underscore, then letters, digits, `_`, `.` or
/// `-`, 128 at most (sandbox-contract `KEYRING_NAME_RE`). Checked here because it rides argv, where a name like
/// `--replace` would be read as a flag.
pub fn valid_name(name: &str) -> Result<(), String> {
    let mut chars = name.chars();
    let first_ok = chars
        .next()
        .is_some_and(|first| first.is_ascii_alphabetic() || first == '_');
    let rest_ok =
        chars.all(|next| next.is_ascii_alphanumeric() || next == '_' || next == '.' || next == '-');
    if first_ok && rest_ok && name.len() <= 128 {
        Ok(())
    } else {
        Err(format!(
            "\"{name}\" is not a name the keyring takes: start with a letter or _, then letters, digits, _, . or -."
        ))
    }
}

/// One value of a list flag (a program, a package, a host, a sandbox): something, on one line, that cannot be read as
/// a flag of its own.
fn valid_word(what: &str, value: &str) -> Result<(), String> {
    if value.trim().is_empty() || value.starts_with('-') || value.chars().any(char::is_control) {
        return Err(format!("\"{value}\" is not a {what} the keyring takes."));
    }
    Ok(())
}

/// `keyring setup [--no-hello] [--stdin]`: installs the protected service (one administrator prompt), enrols Windows
/// Hello unless `hello` is off, keeps the passphrase the person chose (fed on stdin, never an argument, when
/// `passphrase` says one is), and answers with the recovery key it made as the backup, once. Pure.
pub fn setup_args(hello: bool, passphrase: bool) -> Vec<String> {
    let mut args = vec!["keyring".to_string(), "setup".to_string()];
    if !hello {
        args.push("--no-hello".to_string());
    }
    if passphrase {
        args.push("--stdin".to_string());
    }
    args.push("--json".to_string());
    args
}

/// `keyring share NAME --sandbox S --mode M`. Pure.
pub fn share_args(name: &str, sandbox: &str, mode: &str) -> Result<Vec<String>, String> {
    valid_name(name)?;
    valid_word("sandbox", sandbox)?;
    if !matches!(mode, "each-use" | "while-here" | "copy") {
        return Err(format!(
            "\"{mode}\" is not a way to share: each-use, while-here or copy."
        ));
    }
    Ok(vec![
        "keyring".to_string(),
        "share".to_string(),
        name.to_string(),
        "--sandbox".to_string(),
        sandbox.trim().to_string(),
        "--mode".to_string(),
        mode.to_string(),
        "--json".to_string(),
    ])
}

/// `keyring unshare NAME --sandbox S`. Pure.
pub fn unshare_args(name: &str, sandbox: &str) -> Result<Vec<String>, String> {
    valid_name(name)?;
    valid_word("sandbox", sandbox)?;
    Ok(vec![
        "keyring".to_string(),
        "unshare".to_string(),
        name.to_string(),
        "--sandbox".to_string(),
        sandbox.trim().to_string(),
        "--json".to_string(),
    ])
}

/// `keyring remove NAME`. Pure.
pub fn remove_args(name: &str) -> Result<Vec<String>, String> {
    valid_name(name)?;
    Ok(vec![
        "keyring".to_string(),
        "remove".to_string(),
        name.to_string(),
        "--json".to_string(),
    ])
}

/// `keyring unlock [--minutes N]`. Pure.
pub fn unlock_args(minutes: Option<u32>) -> Vec<String> {
    let mut args = vec!["keyring".to_string(), "unlock".to_string()];
    if let Some(minutes) = minutes {
        args.push("--minutes".to_string());
        args.push(minutes.to_string());
    }
    args.push("--json".to_string());
    args
}

/// A verb that takes nothing but `--json`: `status`, `list`, `lock`. Pure.
pub fn plain_args(verb: &str) -> Vec<String> {
    vec![
        "keyring".to_string(),
        verb.to_string(),
        "--json".to_string(),
    ]
}

/// The Passwords app's verbs (`keyring app <op>`), each with how long it may take: one that may wait on the person at
/// this computer (Show, Copy, a restore, a setting, an answer to an agent, an import from a file, from Firefox or from a
/// browser's export, a source set up, a save, putting a removed password back or deleting it for good, Windows Hello
/// turned on, the master password) gets the consent limit, every other one is a read. `find-export` waits for a
/// browser's export at most 15 s of its read's 30. Anything not on this list is refused before a process starts.
pub const APP_OPS: &[(&str, bool)] = &[
    ("reveal", true),
    ("copy", true),
    ("history", false),
    ("restore", true),
    ("undo", false),
    ("seen", false),
    ("settings", false),
    ("set-settings", true),
    ("activity", false),
    ("needs", false),
    ("answer-need", true),
    ("save", true),
    ("edit", true),
    ("import", true),
    ("firefox-profiles", false),
    ("import-firefox", true),
    ("stores", false),
    ("open-export", false),
    ("find-export", false),
    ("import-export", true),
    ("sources", false),
    ("setup-source", true),
    ("recently-deleted", false),
    ("undo-remove", true),
    ("purge", true),
    ("add-hello", true),
    ("set-master-password", true),
    ("remove-master-password", true),
];

/// How long `op` may run, or why it is no op at all.
pub fn app_limit(op: &str) -> Result<Duration, String> {
    APP_OPS
        .iter()
        .find(|(known, _)| *known == op)
        .map(|(_, asks)| if *asks { CONSENT_LIMIT } else { READ_LIMIT })
        .ok_or_else(|| format!("\"{op}\" is not something Passwords can ask of this computer."))
}

/// `keyring app <op> --json`: the op's input is read from stdin, so it is no argument here. Pure.
pub fn app_args(op: &str) -> Result<Vec<String>, String> {
    app_limit(op)?;
    Ok(vec![
        "keyring".to_string(),
        "app".to_string(),
        op.to_string(),
        "--json".to_string(),
    ])
}

/// Where `intentic://passwords[?entry=NAME][&view=requests]` takes the main window: the Passwords view, on its Requests
/// when asked (PasswordsPage.vue reads `filter`), at the password named. The name has been held to a keyring name's
/// shape by the link (setup_link.rs), so it needs no escaping beyond the query's. Pure.
pub fn passwords_route(entry: Option<&str>, requests: bool) -> String {
    let mut query = url::form_urlencoded::Serializer::new(String::new());
    if requests {
        query.append_pair("filter", "requests");
    }
    if let Some(name) = entry {
        query.append_pair("item", name);
    }
    let query = query.finish();
    if query.is_empty() {
        "/passwords".to_string()
    } else {
        format!("/passwords?{query}")
    }
}

/// The hosted editor's "Manage on this computer", or a want row's way to its Requests: the main window in front, on
/// Passwords.
pub fn on_link(app: &tauri::AppHandle, entry: Option<&str>, requests: bool) {
    crate::windows::show_home_route(
        app,
        crate::windows::present::Press::by(crate::windows::present::Asked::Page),
        &passwords_route(entry, requests),
    );
}

/// Intentic Browser's own way to Passwords, or to its bringing in of another browser's (PasswordsPage.vue reads `filter`).
pub fn show(app: &tauri::AppHandle, bring_in: bool) {
    crate::windows::show_home_route(
        app,
        crate::windows::present::Press::by(crate::windows::present::Asked::Page),
        if bring_in {
            "/passwords?filter=bring-in"
        } else {
            "/passwords"
        },
    );
}

/// Where Intentic OS answers for the passwords it keeps itself (_hosts/os/base/passwords.blood).
pub const SYSTEM_DOOR: &str = "/run/os/passwords.sock";

/// The keyring's program for this account: beside the machine agent, or the system's own on Intentic OS.
pub fn program(home: &std::path::Path) -> std::path::PathBuf {
    let of_system = std::path::Path::new("/usr/bin/intentic-keyring");
    if crate::machine::is_intentic_os() && of_system.is_file() {
        return of_system.to_path_buf();
    }
    let name = if cfg!(windows) {
        "intentic-keyring.exe"
    } else {
        "intentic-keyring"
    };
    home.join(".intentic")
        .join("machine")
        .join("bin")
        .join(name)
}

/// The keyring's request naming this account's own sandboxes: those it may give a password to unasked, in Comfort. Pure.
fn own_sandboxes(roster: &crate::setup_link::Roster) -> String {
    let own: Vec<&str> = roster
        .sandboxes
        .iter()
        .filter(|entry| !entry.shared)
        .filter_map(|entry| entry.address.as_deref())
        .collect();
    serde_json::json!({ "op": "own-sandboxes", "sandboxes": own }).to_string()
}

/// Told which sandboxes are the account's own, whenever the workspace says so and once Passwords could not hear it before.
/// Only the system's keyring takes that word, since it alone knows that it comes from the app.
pub fn told_sandboxes(roster: &crate::setup_link::Roster) {
    if !crate::machine::is_intentic_os() {
        return;
    }
    let request = own_sandboxes(roster);
    // One that does not hear it is told again with the next change, or when the app starts.
    std::thread::spawn(move || pipe::ask(&request));
}

/// What one run printed, and how it ended.
#[derive(Debug, PartialEq, Eq)]
pub struct Fed {
    pub code: Option<i32>,
    pub timed_out: bool,
    pub stdout: String,
    pub stderr: String,
}

/// Told each whole line a child prints on stderr, as it prints it: how a long verb's progress reaches the webview.
pub type LineSink = Arc<dyn Fn(&str) + Send + Sync>;

/// Read one stream to its end on a thread of its own, reporting on `drained` when it gets there, and handing each
/// whole line to `lines` as it arrives where one is given.
fn drain(
    handle: Option<impl Read + Send + 'static>,
    drained: Sender<()>,
    lines: Option<LineSink>,
) -> Arc<Mutex<Vec<u8>>> {
    let bytes = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&bytes);
    std::thread::spawn(move || {
        if let Some(mut handle) = handle {
            let mut chunk = [0u8; 8192];
            // What came after the last newline, waiting for the rest of its line.
            let mut partial: Vec<u8> = Vec::new();
            while let Ok(read) = handle.read(&mut chunk) {
                if read == 0 {
                    break;
                }
                if let Ok(mut held) = sink.lock() {
                    held.extend_from_slice(&chunk[..read]);
                }
                if let Some(tell) = &lines {
                    partial.extend_from_slice(&chunk[..read]);
                    while let Some(end) = partial.iter().position(|byte| *byte == b'\n') {
                        let line: Vec<u8> = partial.drain(..=end).collect();
                        tell(String::from_utf8_lossy(&line).trim_end());
                    }
                }
            }
        }
        let _ = drained.send(());
    });
    bytes
}

/// The stages `keyring upgrade` reports, in the order it reaches them (machine agent `KeyringStep`).
pub const UPGRADE_STEPS: &[&str] = &["download", "consent", "install", "start"];

/// Event the webview hears each upgrade stage on, its payload the stage's name.
pub const STEP_EVENT: &str = "keyring-step";

/// Event the webview hears a counting stage's progress on: `{ step, received, total }`, bytes (`total` 0 where unknown).
pub const PROGRESS_EVENT: &str = "keyring-progress";

/// How far a stage that counts has got, as one of its stderr lines says it.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct StepProgress {
    pub step: &'static str,
    pub received: u64,
    pub total: u64,
}

fn step_line(line: &str) -> Option<(&'static str, serde_json::Value)> {
    let json = line.trim().strip_prefix("intentic-step ")?;
    let value: serde_json::Value = serde_json::from_str(json).ok()?;
    let step = value.get("step")?.as_str()?;
    let known = UPGRADE_STEPS.iter().copied().find(|known| *known == step)?;
    Some((known, value))
}

/// The stage a stderr line announces (`intentic-step {"step":"download"}`), when it is one of the known ones. A line
/// that carries progress is not a stage reached (an agent from before progress printed none). Pure.
pub fn step_of(line: &str) -> Option<&'static str> {
    let (step, value) = step_line(line)?;
    value.get("received").is_none().then_some(step)
}

/// The progress a stderr line reports (`intentic-step {"step":"download","received":…,"total":…}`). Pure.
pub fn progress_of(line: &str) -> Option<StepProgress> {
    let (step, value) = step_line(line)?;
    let received = value.get("received")?.as_u64()?;
    let total = value
        .get("total")
        .and_then(serde_json::Value::as_u64)
        .unwrap_or(0);
    Some(StepProgress {
        step,
        received,
        total,
    })
}

/// Run `command` with `input` on its standard input, then closed, to its exit or its whole tree killed at `limit`: the
/// bounded crate's `capture` (which closes stdin) with a feed. The input is written on a thread of its own, so a child
/// that does not read it cannot hold this call past its deadline, and a child that refuses at once and closes the pipe
/// is answered with what it said. `Err` only when the child could not be started; the caller's value is left whole, for
/// the next place the program might be.
pub fn capture_fed(
    mut command: Command,
    input: &Secret,
    limit: Duration,
    stderr_lines: Option<LineSink>,
) -> std::io::Result<Fed> {
    intentic_bounded::own_group(&mut command);
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let (drained, drains) = channel::<()>();
    let stdout = drain(child.stdout.take(), drained.clone(), None);
    let stderr = drain(child.stderr.take(), drained, stderr_lines);
    if let Some(mut stdin) = child.stdin.take() {
        let input = input.copy();
        std::thread::spawn(move || {
            // A child that exits before reading all of it closes the pipe: a broken pipe here is its answer, not ours.
            let _ = stdin.write_all(input.bytes());
            // Dropping both ends the feed (EOF) and zeroes the value.
            drop(stdin);
            drop(input);
        });
    }
    // Its exit waited on, its whole tree killed at the limit (scripts.rs `wait_within`).
    let (code, timed_out) = match crate::scripts::wait_within(&mut child, limit, |pid| {
        let _ = intentic_bounded::kill_tree(pid, intentic_bounded::Signal::Kill);
    }) {
        (Ok(status), false) => (status.code(), false),
        _ => (None, true),
    };
    intentic_bounded::await_drain(&drains, 2, DRAIN_GRACE);
    let text = |bytes: &Mutex<Vec<u8>>| {
        String::from_utf8_lossy(&bytes.lock().map(|held| held.clone()).unwrap_or_default())
            .to_string()
    };
    Ok(Fed {
        code,
        timed_out,
        stdout: text(&stdout),
        stderr: text(&stderr),
    })
}

/// The agent's answer as the webview reads it: the last line of its stdout that is a JSON object, which `--json`
/// prints whether the verb succeeded (`{"ok":true,…}`) or was refused (`{"ok":false,"code":…,"refusal":…}`, exit 1).
/// An agent with no `keyring` verb is answered as a refusal of its own, so the webview has one shape to read. Pure.
pub fn answer_of(stdout: &str, stderr: &str) -> Result<String, String> {
    if let Some(line) = stdout
        .lines()
        .rev()
        .map(str::trim)
        .find(|line| line.starts_with('{'))
    {
        return Ok(line.to_string());
    }
    let said = format!("{stdout}{stderr}");
    if scripts::unknown_verb(&said) {
        return Ok(
            serde_json::json!({ "ok": false, "code": "agent-too-old", "refusal": TOO_OLD })
                .to_string(),
        );
    }
    let said = said.trim();
    Err(if said.is_empty() {
        "the keyring did not answer".to_string()
    } else {
        said.to_string()
    })
}

/// Run one keyring verb against this computer's machine agent, in the places it is installed. `Ok(None)`: there is no
/// machine agent here, an ordinary state. `what` names the command for a sentence about it, and is argv, which never
/// holds a secret.
fn run(
    args: &[String],
    input: Option<Secret>,
    limit: Duration,
    stderr_lines: Option<LineSink>,
) -> CommandResult<Option<String>> {
    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .ok();
    let what = format!("intentic-machine {}", args.join(" "));
    for candidate in scripts::sync_agent_candidates(Host::current(), home.as_deref()) {
        let mut command = Command::new(&candidate);
        intentic_bounded::no_window(&mut command);
        command.args(args);
        let ran = match (&input, &stderr_lines) {
            (Some(secret), _) => capture_fed(command, secret, limit, stderr_lines.clone()),
            // Streamed as it comes: fed nothing, its stdin closed at once like the bounded crate's.
            (None, Some(lines)) => {
                capture_fed(command, &Secret(Vec::new()), limit, Some(Arc::clone(lines)))
            }
            (None, None) => {
                intentic_bounded::capture(command, limit, intentic_bounded::Reach::Tree).map(
                    |ran| Fed {
                        code: ran.code,
                        timed_out: ran.timed_out,
                        stdout: ran.stdout,
                        stderr: ran.stderr,
                    },
                )
            }
        };
        match ran {
            // Not at this path: the next one, fed the same value.
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(format!("{what} would not run: {error}")),
            Ok(fed) if fed.timed_out => {
                return Err(format!(
                    "Nobody answered on this computer within {}s, so nothing changed.",
                    limit.as_secs()
                ))
            }
            Ok(fed) => return answer_of(&fed.stdout, &fed.stderr).map(Some),
        }
    }
    Ok(None)
}

/// A verb whose answer is needed: one the webview only offers once the agent is known to be here.
fn run_present(args: Vec<String>, input: Option<Secret>, limit: Duration) -> CommandResult<String> {
    run(&args, input, limit, None)?
        .ok_or_else(|| "There is no Intentic agent on this computer.".to_string())
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> CommandResult<T> + Send + 'static,
) -> CommandResult<T> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| error.to_string())?
}

/// `keyring status --json`, raw. `None`: no machine agent on this computer.
#[tauri::command]
pub async fn keyring_status() -> CommandResult<Option<String>> {
    blocking(|| run(&plain_args("status"), None, READ_LIMIT, None)).await
}

/// `keyring list --json`, raw: names, rules and shares, never a value. Asked on the keyring's pipe first (pipe.rs).
#[tauri::command]
pub async fn keyring_list() -> CommandResult<String> {
    blocking(|| match pipe::ask(pipe::LIST) {
        Some(answer) => Ok(answer),
        None => run_present(plain_args("list"), None, READ_LIMIT),
    })
    .await
}

/// A new protected vault: one administrator prompt, Windows Hello, the passphrase the person chose (on stdin), and the
/// recovery key in the answer, shown once.
#[tauri::command]
pub async fn keyring_setup(hello: bool, passphrase: Option<String>) -> CommandResult<String> {
    let args = setup_args(hello, passphrase.is_some());
    let secret = passphrase.map(Secret::from);
    blocking(move || run_present(args, secret, CONSENT_LIMIT)).await
}

/// One of the Passwords app's verbs, its input as one JSON object on stdin. A read the agent only relays is asked on the
/// keyring's pipe first, which costs the page's poll a socket instead of an agent's start (pipe.rs).
#[tauri::command]
pub async fn keyring_app(
    app: tauri::AppHandle,
    op: String,
    input: serde_json::Value,
) -> CommandResult<String> {
    let limit = app_limit(&op)?;
    let args = app_args(&op)?;
    let relayed = pipe::app_request(&op, &input);
    let secret = Secret::from(input.to_string());
    blocking(move || {
        if let Some(answer) = relayed.as_deref().and_then(pipe::ask) {
            return Ok(answer);
        }
        run_present(args, Some(secret), limit)
    })
    .await
    .inspect(|_| {
        // It hears of no sandbox while it is locked, and a setting may just have opened it for good.
        if op == "set-settings" {
            use tauri::Manager;
            told_sandboxes(&app.state::<crate::state::AppState>().roster());
        }
    })
}

#[tauri::command]
pub async fn keyring_remove(name: String) -> CommandResult<String> {
    blocking(move || run_present(remove_args(&name)?, None, CONSENT_LIMIT)).await
}

#[tauri::command]
pub async fn keyring_share(name: String, sandbox: String, mode: String) -> CommandResult<String> {
    blocking(move || run_present(share_args(&name, &sandbox, &mode)?, None, CONSENT_LIMIT)).await
}

#[tauri::command]
pub async fn keyring_unshare(name: String, sandbox: String) -> CommandResult<String> {
    blocking(move || run_present(unshare_args(&name, &sandbox)?, None, CONSENT_LIMIT)).await
}

#[tauri::command]
pub async fn keyring_unlock(minutes: Option<u32>) -> CommandResult<String> {
    blocking(move || run_present(unlock_args(minutes), None, CONSENT_LIMIT)).await
}

#[tauri::command]
pub async fn keyring_lock() -> CommandResult<String> {
    blocking(|| run_present(plain_args("lock"), None, READ_LIMIT)).await
}

/// Passwords' session helper started where its protected service is installed (the service repaired, after an
/// administrator's yes, if it is silent).
#[tauri::command]
pub async fn keyring_start() -> CommandResult<String> {
    blocking(|| run_present(plain_args("start"), None, UPGRADE_LIMIT)).await
}

/// Passwords started over for a lost recovery key: an administrator's yes, the old vault set aside (never deleted),
/// and the service left ready for a new setup.
#[tauri::command]
pub async fn keyring_reset() -> CommandResult<String> {
    blocking(|| run_present(plain_args("reset"), None, UPGRADE_LIMIT)).await
}

/* THE RECOVERY KEY'S FILE (2026-12-04). The Passwords app's "Save as file" was a webview download, and WebKitGTK writes
 * a download with the process's umask: 0664 on Ubuntu, so every account of the computer could read the key that opens
 * the vault. It is written here instead, into the Downloads folder, created readable by its owner alone (0600 on Linux
 * and macOS; Windows' Downloads folder is the user's own already), never widened and then narrowed, and under a new
 * name beside a file of that name rather than over it. */

/// How many "name (n).txt" it tries beside a file already there before it gives up.
const SAVE_TRIES: u32 = 100;

/// The file name the app asked for, if it is a plain `.txt` name: no folder, nothing hidden, nothing a shell would read.
pub fn recovery_file_name(name: &str) -> Result<&str, String> {
    let plain = !name.is_empty()
        && name.len() <= 100
        && !name.starts_with('.')
        && name.ends_with(".txt")
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ' '));
    if plain {
        Ok(name)
    } else {
        Err("Passwords cannot save a file by that name.".to_string())
    }
}

/// A new file at `path` for its owner alone: refused if anything is there already.
fn create_private(path: &std::path::Path) -> std::io::Result<std::fs::File> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)
}

/// `text` saved in `dir` as `name`, or as "name (2).txt" and on where that is taken. Answers the name it was saved under.
pub fn save_private(dir: &std::path::Path, name: &str, text: &[u8]) -> Result<String, String> {
    let name = recovery_file_name(name)?;
    std::fs::create_dir_all(dir)
        .map_err(|error| format!("Passwords could not make {}: {error}", dir.display()))?;
    let stem = name.trim_end_matches(".txt");
    for n in 1..=SAVE_TRIES {
        let candidate = if n == 1 {
            name.to_string()
        } else {
            format!("{stem} ({n}).txt")
        };
        let path = dir.join(&candidate);
        match create_private(&path) {
            Ok(mut file) => {
                let written = file.write_all(text).and_then(|()| file.sync_all());
                return match written {
                    Ok(()) => Ok(candidate),
                    Err(error) => {
                        drop(file);
                        let _ = std::fs::remove_file(&path);
                        Err(format!(
                            "Passwords could not write {}: {error}",
                            path.display()
                        ))
                    }
                };
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => {
                return Err(format!(
                    "Passwords could not save {}: {error}",
                    path.display()
                ))
            }
        }
    }
    Err(format!(
        "{} holds too many files named {name} already.",
        dir.display()
    ))
}

/// The recovery key's file saved into the Downloads folder, readable by this person alone. Answers the file's name.
#[tauri::command]
pub async fn keyring_save_recovery(
    app: tauri::AppHandle,
    file_name: String,
    text: String,
) -> CommandResult<String> {
    use tauri::Manager;
    let paths = app.path();
    let dir = match paths.download_dir() {
        Ok(dir) => dir,
        Err(_) => paths
            .home_dir()
            .map_err(|error| error.to_string())?
            .join("Downloads"),
    };
    let text = Secret::from(text);
    blocking(move || save_private(&dir, &file_name, text.bytes())).await
}

/// The keyring's own update: verified download, the person's consent, then the protected service installer. Each stage
/// the agent reaches is told to the webview as it happens ([`STEP_EVENT`]), so Passwords draws the update's progress
/// rather than leaving a person watching a button for minutes.
#[tauri::command]
pub async fn keyring_upgrade(app: tauri::AppHandle) -> CommandResult<String> {
    let lines: LineSink = Arc::new(move |line: &str| {
        if let Some(step) = step_of(line) {
            let _ = app.emit(STEP_EVENT, step);
        } else if let Some(progress) = progress_of(line) {
            let _ = app.emit(PROGRESS_EVENT, progress);
        }
    });
    blocking(move || {
        run(&plain_args("upgrade"), None, UPGRADE_LIMIT, Some(lines))?
            .ok_or_else(|| "There is no Intentic agent on this computer.".to_string())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    const VALUE: &str = "hunter2-correct-horse";

    /// Whatever an op is sent rides stdin: the builder is never handed it, and nothing it builds could carry it.
    #[test]
    fn an_apps_input_never_reaches_the_command_line() {
        let args = app_args("save").expect("a known op");
        assert_eq!(args, ["keyring", "app", "save", "--json"]);
        assert!(args.iter().all(|arg| !arg.contains(VALUE)));
        // A setup's passphrase rides stdin too: the arguments only say one is coming. The recovery key is made by the
        // keyring and comes back in its answer.
        assert_eq!(setup_args(true, false), ["keyring", "setup", "--json"]);
        assert_eq!(
            setup_args(true, true),
            ["keyring", "setup", "--stdin", "--json"]
        );
        assert_eq!(plain_args("upgrade"), ["keyring", "upgrade", "--json"]);
        assert_eq!(
            setup_args(false, false),
            ["keyring", "setup", "--no-hello", "--json"]
        );
    }

    /// A password goes unasked to the account's own sandboxes alone, so nobody else's is named as one.
    #[test]
    fn only_the_accounts_own_sandboxes_are_named_as_own() {
        let row = |id: &str, shared: bool, address: Option<&str>| crate::setup_link::RosterEntry {
            id: id.into(),
            name: id.into(),
            place: "cloud".into(),
            shared,
            here: false,
            image: None,
            address: address.map(str::to_string),
        };
        let roster = crate::setup_link::Roster {
            account: None,
            sandboxes: vec![
                row("a", false, Some("https://a.sbx.test")),
                row("b", true, Some("https://b.sbx.test")),
                row("c", false, None),
            ],
        };
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&own_sandboxes(&roster)).expect("json"),
            serde_json::json!({ "op": "own-sandboxes", "sandboxes": ["https://a.sbx.test"] })
        );
    }

    /// Only the app's own verbs run, each with its limit: the ones that may wait on a person get the consent limit.
    #[test]
    fn only_the_apps_own_verbs_run() {
        for op in ["--json", "harden", "add", "", "reveal --all", "../x"] {
            assert!(app_args(op).is_err(), "{op}");
        }
        assert_eq!(app_limit("reveal"), Ok(CONSENT_LIMIT));
        assert_eq!(app_limit("import"), Ok(CONSENT_LIMIT));
        assert_eq!(app_limit("import-firefox"), Ok(CONSENT_LIMIT));
        assert_eq!(app_limit("firefox-profiles"), Ok(READ_LIMIT));
        // A browser's export: found by a read that waits a little, taken in at the person's yes.
        assert_eq!(app_limit("stores"), Ok(READ_LIMIT));
        assert_eq!(app_limit("find-export"), Ok(READ_LIMIT));
        assert_eq!(app_limit("import-export"), Ok(CONSENT_LIMIT));
        assert_eq!(app_limit("activity"), Ok(READ_LIMIT));
        assert_eq!(app_limit("needs"), Ok(READ_LIMIT));
    }

    /// The recovery key's file is its owner's alone from the moment it exists, and never lands over another file.
    #[test]
    fn the_recovery_file_is_made_for_its_owner_alone_beside_one_already_there() {
        let dir = std::env::temp_dir().join(format!("intentic-recovery-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let name = "intentic-passwords-recovery-key.txt";
        assert_eq!(save_private(&dir, name, b"first"), Ok(name.to_string()));
        assert_eq!(
            save_private(&dir, name, b"second"),
            Ok("intentic-passwords-recovery-key (2).txt".to_string())
        );
        assert_eq!(
            std::fs::read(dir.join(name)).expect("the first file"),
            b"first"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            for saved in [name, "intentic-passwords-recovery-key (2).txt"] {
                let mode = std::fs::metadata(dir.join(saved))
                    .expect("saved")
                    .permissions()
                    .mode();
                assert_eq!(mode & 0o777, 0o600, "{saved}");
            }
        }
        for bad in ["../key.txt", "key", ".key.txt", "a/b.txt", "a\\b.txt", ""] {
            assert!(save_private(&dir, bad, b"x").is_err(), "{bad}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_link_to_one_password_lands_on_it() {
        assert_eq!(passwords_route(None, false), "/passwords");
        assert_eq!(
            passwords_route(Some("GITHUB_COM"), false),
            "/passwords?item=GITHUB_COM"
        );
        assert_eq!(passwords_route(None, true), "/passwords?filter=requests");
    }

    /// Argv has no shell to escape, but the agent's parser reads a leading dash as a flag: a name or sandbox that
    /// starts with one is refused rather than becoming one.
    #[test]
    fn nothing_from_the_app_can_become_a_flag() {
        assert!(share_args("--replace", "https://ann.intentic.dev", "copy").is_err());
        assert!(share_args("VPN_PASSWORD", "--mode", "copy").is_err());
        assert!(share_args("VPN_PASSWORD", "https://ann.intentic.dev", "always").is_err());
        assert_eq!(
            share_args("VPN_PASSWORD", " https://ann.intentic.dev ", "each-use").expect("valid"),
            [
                "keyring",
                "share",
                "VPN_PASSWORD",
                "--sandbox",
                "https://ann.intentic.dev",
                "--mode",
                "each-use",
                "--json"
            ]
        );
    }

    #[test]
    fn a_name_is_the_one_a_reference_carries() {
        for name in ["VPN_PASSWORD", "_x", "vpn.password", "a-b.c_d1"] {
            assert!(valid_name(name).is_ok(), "{name}");
        }
        for name in ["", "1abc", "-x", "a b", "a/b", &"a".repeat(129)] {
            assert!(valid_name(name).is_err(), "{name}");
        }
    }

    #[test]
    fn the_answer_is_the_agents_json_line_or_a_refusal_of_its_own() {
        assert_eq!(
            answer_of("starting\n{\"ok\":true,\"entries\":[]}\n", ""),
            Ok("{\"ok\":true,\"entries\":[]}".to_string())
        );
        // Refused with exit 1: still the agent's own line.
        assert_eq!(
            answer_of(
                "{\"ok\":false,\"code\":\"locked\",\"refusal\":\"Locked.\"}",
                ""
            ),
            Ok("{\"ok\":false,\"code\":\"locked\",\"refusal\":\"Locked.\"}".to_string())
        );
        let old = answer_of("", "No command registered for `keyring`").expect("an answer");
        assert!(old.contains("\"code\":\"agent-too-old\""));
        assert_eq!(answer_of("", "  boom \n"), Err("boom".to_string()));
    }

    #[test]
    fn an_upgrade_stage_is_a_known_step_line_and_nothing_else() {
        assert_eq!(
            step_of("intentic-step {\"step\":\"download\"}"),
            Some("download")
        );
        assert_eq!(
            step_of("intentic-step {\"step\":\"start\"}\r"),
            Some("start")
        );
        assert_eq!(step_of("intentic-step {\"step\":\"reboot\"}"), None);
        assert_eq!(
            step_of("intentic: downloading intentic-keyring 1.346.0…"),
            None
        );
        assert_eq!(step_of("intentic-step not json"), None);
        assert_eq!(
            step_of("intentic-step {\"step\":\"download\",\"received\":10,\"total\":100}"),
            None
        );
    }

    #[test]
    fn a_download_progress_line_is_progress_and_a_bare_stage_is_not() {
        assert_eq!(
            progress_of("intentic-step {\"step\":\"download\",\"received\":10,\"total\":100}\r"),
            Some(StepProgress {
                step: "download",
                received: 10,
                total: 100
            })
        );
        assert_eq!(
            progress_of("intentic-step {\"step\":\"download\",\"received\":10}"),
            Some(StepProgress {
                step: "download",
                received: 10,
                total: 0
            })
        );
        assert_eq!(progress_of("intentic-step {\"step\":\"download\"}"), None);
        assert_eq!(
            progress_of("intentic-step {\"step\":\"reboot\",\"received\":1}"),
            None
        );
    }

    /// Each line a child prints on stderr reaches the sink whole, even when it arrives in two writes, and stdout is
    /// left to be the answer.
    #[cfg(unix)]
    #[test]
    fn stderr_lines_are_told_as_they_come() {
        let mut command = Command::new("sh");
        command.args([
            "-c",
            r#"printf 'intentic-step {"step":"down' >&2; sleep 0.1; printf 'load"}\nnote\n' >&2; printf '{"ok":true}\n'"#,
        ]);
        let heard = Arc::new(Mutex::new(Vec::<String>::new()));
        let sink = Arc::clone(&heard);
        let lines: LineSink =
            Arc::new(move |line: &str| sink.lock().expect("held").push(line.to_string()));
        let fed = capture_fed(
            command,
            &Secret(Vec::new()),
            Duration::from_secs(20),
            Some(lines),
        )
        .expect("sh runs");
        assert_eq!(fed.code, Some(0));
        assert_eq!(fed.stdout, "{\"ok\":true}\n");
        assert_eq!(
            *heard.lock().expect("held"),
            [r#"intentic-step {"step":"download"}"#, "note"]
        );
    }

    #[test]
    fn a_secret_says_nothing_of_itself() {
        let secret = Secret::from(VALUE.to_string());
        assert_eq!(format!("{secret:?}"), "Secret(..)");
    }

    /// What was fed arrives on the child's stdin, whole and followed by its end, and not one byte of it on argv.
    #[cfg(unix)]
    #[test]
    fn a_fed_value_arrives_on_stdin_and_nowhere_else() {
        let mut command = Command::new("sh");
        // Prints its own argv, then what came on stdin.
        command.args([
            "-c",
            "printf 'argv:%s\\n' \"$0\" \"$@\"; printf 'stdin:'; cat",
            "keyring",
            "add",
            "X",
        ]);
        let fed = capture_fed(
            command,
            &Secret::from(VALUE.to_string()),
            Duration::from_secs(20),
            None,
        )
        .expect("sh runs");
        assert_eq!(fed.code, Some(0));
        let (argv, stdin) = fed.stdout.split_once("stdin:").expect("both halves");
        assert!(!argv.contains(VALUE));
        assert_eq!(stdin, VALUE);
    }

    /// A child that never reads its input, and never exits, is killed at the deadline, the feed with it.
    #[cfg(unix)]
    #[test]
    fn a_fed_child_that_hangs_is_killed_at_its_deadline() {
        let began = Instant::now();
        let mut command = Command::new("sh");
        command.args(["-c", "exec sleep 30"]);
        let fed = capture_fed(
            command,
            &Secret::from("x".repeat(256 * 1024)),
            Duration::from_millis(300),
            None,
        )
        .expect("sh runs");
        assert!(fed.timed_out);
        assert!(began.elapsed() < Duration::from_secs(10));
    }
}
