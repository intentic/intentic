//! WHICH ENGINE THIS PC'S SANDBOXES RUN ON, AND THE MOVE TO THE OTHER (2026-10-10): Docker Desktop or Intentic's engine
//! (a dockerd in a WSL distro of ours), every sandbox moved from one to the other at the reader's word, the reader's
//! preference, and the copies a move leaves behind. This device's engine card draws it (src/device/engine/engine.ts). Every
//! answer is `ic engine`'s own: this app runs it and reads what it prints.

use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use intentic_ic_client::{Event, Line, MoveStep, Ran};
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter};

use crate::commands;
use crate::scripts::{self, Heard, Host, Stream};

/// The run a move streams under (`desktop://run` and its transcript); the quit card names it (windows/quit_card.rs
/// `work_of`).
pub const RUN: &str = "engine-move";

/// What every window hears of a move: each `intentic-move:` line ic prints, as its JSON with the engine it goes `to`,
/// then how the run ended (`step: "exit"`, a [`MoveEnd`]).
pub const EVENT: &str = "desktop://engine-move";

/// ic's exit when another move is running on this PC (its main.blood guard): this one never started.
const EXIT_BUSY: i32 = 3;

/// `ic engine status --json` reads the engine's record, WSL's list of distros and docker: seconds, bounded well past.
const STATUS_LIMIT: Duration = Duration::from_secs(30);

/// `ic engine prefer` writes one file.
const PREFER_LIMIT: Duration = Duration::from_secs(60);

/// `ic engine cleanup --now` may start Intentic's engine to remove what it keeps, then removes a few things per copy.
const CLEANUP_LIMIT: Duration = Duration::from_secs(600);

/// How long a stop may take: the relay, then `wsl --terminate`.
const STOP_LIMIT: Duration = Duration::from_secs(60);

/// A move this app started (the card's or Repair's) is running. ic refuses a second move only once the first has written
/// its journal, which is minutes in when Intentic's engine is installed first, so this app holds one at a time itself.
static MOVING: AtomicBool = AtomicBool::new(false);

/// This app's one move at a time, given back when dropped.
pub struct Claim(());

impl Drop for Claim {
    fn drop(&mut self) {
        MOVING.store(false, Ordering::SeqCst);
    }
}

/// The turn to move, unless a move of this app's is running.
pub fn claim() -> Option<Claim> {
    if MOVING.swap(true, Ordering::SeqCst) {
        // Held by the move already running: only its own claim gives it back. A `Claim` made here only to be refused would
        // give it back on being dropped.
        None
    } else {
        Some(Claim(()))
    }
}

/// An engine as ic's command line spells it, for a move or a preference: `intentic` or `docker-desktop`, nothing else
/// reaches the command line.
pub fn move_target(to: &str) -> Result<&'static str, String> {
    match to {
        "intentic" => Ok("intentic"),
        "docker-desktop" => Ok("docker-desktop"),
        other => Err(format!(
            "{other:?} is not an engine: say intentic or docker-desktop"
        )),
    }
}

/// The same engine as ic names it in what it prints (`status --json`, a move's lines): `intentic` or `dockerDesktop`.
fn engine_id(target: &str) -> &'static str {
    if target == "docker-desktop" {
        "dockerDesktop"
    } else {
        "intentic"
    }
}

/// How a move ended, for the card that started it and every window following it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveEnd {
    /// `moved`: the sandboxes are on the other engine and the PC runs on it. `failed`: it stopped. `busy`: another move
    /// was running, and this one never started.
    pub outcome: &'static str,
    /// ic's exit code: 0 moved, 1 stopped with every sandbox put back, 3 another move running; none when it was killed.
    pub code: Option<i32>,
    /// Every sandbox is where it was before the move: so for every ending ic chose itself, never for one cut short.
    pub put_back: bool,
    /// ic ran, so its steps and this end reached every window ([`EVENT`]). Not for a move refused because one of this
    /// app's own was running: nothing was told to the windows following that one.
    pub ran: bool,
    /// The engine the PC runs on after it, as ic named it (`intentic`, `dockerDesktop`).
    pub engine: Option<String>,
    /// How many sandboxes moved.
    pub count: Option<u64>,
    /// Why it stopped, in ic's words.
    pub reason: Option<String>,
    /// The run's transcript.
    pub log: Option<String>,
}

impl MoveEnd {
    /// The end as the windows hear it: a `step`, like every line before it.
    fn as_event(&self) -> Value {
        let mut event = serde_json::to_value(self).unwrap_or(Value::Null);
        if let Some(object) = event.as_object_mut() {
            object.insert("step".to_string(), Value::from("exit"));
        }
        event
    }
}

/// What a move said that its ending is read from: `done`'s engine and count, and `failed`'s reason. A move that stopped
/// before it had a sandbox in hand (no room on the disk, an engine that would not start), and one that never began
/// (another move running), says why only in the stop its run ends on.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct MoveReading {
    /// Where the move goes, as ic's command line spells it.
    to: Option<&'static str>,
    engine: Option<String>,
    count: Option<u64>,
    failed: Option<String>,
}

impl MoveReading {
    /// The reading of a move to `to` (`intentic` or `docker-desktop`).
    pub fn towards(to: &'static str) -> MoveReading {
        MoveReading {
            to: Some(to),
            ..MoveReading::default()
        }
    }

    /// Take one step of the move. Pure.
    pub fn hear(&mut self, step: &MoveStep) {
        let said = |key: &str| Some(step.detail.get(key)?.as_str()?.to_string());
        match step.step.as_str() {
            "done" => {
                self.engine = said("engine");
                self.count = step.detail.get("count").and_then(Value::as_u64);
            }
            "failed" => self.failed = said("reason"),
            _ => {}
        }
    }

    /// How the run ended, from ic's exit and what it said on the way. Exit 1 is ic's own failure path, which puts every
    /// sandbox back before it exits (and 2, a command line it did not take, never touched one); a run killed part way, or
    /// one that died some other way, leaves them wherever it had got to. Pure.
    pub fn end(&self, code: Option<i32>, log: Option<String>, stopped: Option<String>) -> MoveEnd {
        let (outcome, put_back) = match code {
            Some(0) => ("moved", false),
            Some(EXIT_BUSY) => ("busy", true),
            Some(1 | 2) => ("failed", true),
            _ => ("failed", false),
        };
        MoveEnd {
            outcome,
            code,
            put_back,
            ran: true,
            // A move with nothing to carry, or onto the engine already in use, says where the PC runs in words only.
            engine: self.engine.clone().or_else(|| {
                (outcome == "moved")
                    .then_some(self.to)
                    .flatten()
                    .map(|to| engine_id(to).to_string())
            }),
            count: self.count,
            reason: if outcome == "moved" {
                None
            } else {
                self.failed.clone().or(stopped)
            },
            log,
        }
    }
}

/// The `ic` this app runs `ic engine` with: its own, which knows every field the card reads, else the one installed.
pub(crate) fn ic_program() -> Option<PathBuf> {
    commands::bundled_ic().or_else(|| {
        let home = std::env::var("USERPROFILE")
            .or_else(|_| std::env::var("HOME"))
            .ok();
        scripts::ic_candidates(Host::current(), home.as_deref())
            .into_iter()
            .map(PathBuf::from)
            .find(|candidate| candidate.is_file())
    })
}

/// `ic engine <args>`, to its exit or killed at `limit`, told what every run of this app is (`app_env`).
fn ic_engine(args: &[&str], limit: Duration) -> Result<Ran, String> {
    let ic = ic_program().ok_or_else(|| scripts::IC_MISSING.to_string())?;
    let mut command = Command::new(&ic);
    if let Some(dir) = ic.parent() {
        command.current_dir(dir);
    }
    command.arg("engine").args(args);
    command.envs(commands::app_env(commands::VERSION));
    intentic_bounded::no_window(&mut command);
    let what = format!("ic engine {}", args.first().copied().unwrap_or_default());
    scripts::asked(&what, command, limit).map_err(|silence| silence.to_string())
}

/// The status in what `ic engine status --json` printed: an object that names the engine sandboxes run on, which an
/// `ic` from before `--json` never prints. Pure.
pub fn status_from(stdout: &str) -> Option<Value> {
    scripts::json_object_in(stdout).filter(|status| status["engine"].is_string())
}

fn read_status() -> Result<Value, String> {
    let answer = ic_engine(&["status", "--json"], STATUS_LIMIT)?;
    if !answer.success() {
        return Err(answer.why("ic engine status"));
    }
    status_from(&answer.answer)
        .ok_or_else(|| "ic engine status said nothing this app can read".to_string())
}

/// The engine `ic engine status` last named, for the events this side sends (launch.rs `Report::Install`): every page
/// asks for the status as it starts, and after each move.
static KNOWN: Mutex<Option<String>> = Mutex::new(None);

pub fn known() -> Option<String> {
    KNOWN.lock().unwrap_or_else(PoisonError::into_inner).clone()
}

/// `ic engine status --json`, as ic printed it: which engine the sandboxes run on, whether a move is possible or worth
/// offering, a move under way and the copies earlier ones left. Null where there is no answer: on a computer that is not
/// a Windows PC, which has one engine and nothing to move between, and where ic is missing or did not answer, which the
/// card has nothing to say about (the reason goes to the app's own log).
#[tauri::command]
pub async fn engine_status() -> Option<Value> {
    if Host::current() != Host::Windows {
        return None;
    }
    tauri::async_runtime::spawn_blocking(|| match read_status() {
        Ok(mut status) => {
            *KNOWN.lock().unwrap_or_else(PoisonError::into_inner) =
                status["engine"].as_str().map(str::to_string);
            with_wsl_readings(&mut status);
            Some(status)
        }
        Err(problem) => {
            eprintln!("intentic: the engine's status could not be read: {problem}");
            None
        }
    })
    .await
    .ok()
    .flatten()
}

/* WHAT WSL HOLDS, for This computer's "Runs in the background" (2026-11-24). VmmemWSL is the whole WSL VM, not our
 * engine: a person who stops the engine while a distro of their own runs still sees it in Task Manager, and would read
 * that as Intentic still running. So the page is told both: the memory the VM holds now, and which of the person's own
 * distros keep it up. */

/// The status with `wslMemoryBytes` (the VM's working set now, null when it is not running or cannot be read) and
/// `otherDistros` (running distros that are neither ours nor Docker Desktop's).
fn with_wsl_readings(status: &mut Value) {
    let Some(object) = status.as_object_mut() else {
        return;
    };
    let ours = scripts::engine_distro();
    let others: Vec<String> = running_distro_names()
        .into_iter()
        .filter(|name| !is_engine_distro(name, &ours))
        .collect();
    object.insert("otherDistros".into(), Value::from(others));
    object.insert(
        "wslMemoryBytes".into(),
        wsl_memory_bytes().map_or(Value::Null, Value::from),
    );
}

/// Pure: a distro that is an engine's rather than the person's: ours (and a test engine beside it), Docker Desktop's.
fn is_engine_distro(name: &str, ours: &str) -> bool {
    name == ours || name.starts_with("intentic-engine") || name.starts_with("docker-desktop")
}

#[cfg(windows)]
fn running_distro_names() -> Vec<String> {
    crate::found::running_distros()
        .into_iter()
        .map(|(name, _)| name)
        .collect()
}

#[cfg(not(windows))]
fn running_distro_names() -> Vec<String> {
    Vec::new()
}

/// The WSL VM's memory now, as `tasklist` reads its process (`vmmemWSL` on a Store WSL, `vmmem` before it).
fn wsl_memory_bytes() -> Option<u64> {
    ["vmmemWSL", "vmmem"].iter().find_map(|image| {
        let mut command = Command::new("tasklist.exe");
        command.args(["/FI", &format!("IMAGENAME eq {image}"), "/FO", "CSV", "/NH"]);
        intentic_bounded::no_window(&mut command);
        let ran = scripts::capture("tasklist", command, Duration::from_secs(10)).ok()?;
        tasklist_memory(&ran.stdout, image)
    })
}

/// Pure: the memory `tasklist /FO CSV /NH` prints for `image`, in bytes: its last field, kilobytes written with the
/// locale's own grouping (`"6,123,456 K"`, `"6 123 456 K"` with a no-break space in Polish), so only its digits count.
fn tasklist_memory(stdout: &str, image: &str) -> Option<u64> {
    stdout.lines().find_map(|line| {
        let fields: Vec<&str> = line.split("\",\"").collect();
        let name = fields.first()?.trim().trim_matches('"');
        if !name.eq_ignore_ascii_case(&format!("{image}.exe")) && !name.eq_ignore_ascii_case(image)
        {
            return None;
        }
        let digits: String = fields
            .last()?
            .chars()
            .filter(char::is_ascii_digit)
            .collect();
        digits.parse::<u64>().ok().map(|kilobytes| kilobytes * 1024)
    })
}

/// How long a mode change may take: `always` starts the engine, which can boot WSL's VM.
const MODE_LIMIT: Duration = Duration::from_secs(180);

/// `ic engine mode <mode>`, and the app's own start at sign-in made to match it: on for `always` (so the tray, the
/// handle on what runs, is there whenever the engine is; ic then drops the engine's own sign-in entry, since this app
/// starts it), off otherwise. For `always` the app's entry goes in first, so ic sees it when it decides about its own.
/// `whenOpen` starts the engine now, since this app is open. Then the pages and the tray are told.
#[tauri::command]
pub async fn engine_mode_set(app: AppHandle, mode: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || set_mode_blocking(&mode))
        .await
        .map_err(|error| error.to_string())??;
    crate::engine_keeper::tell_background(&app);
    Ok(())
}

/// [`engine_mode_set`]'s work, which the quit card shares. BLOCKING, up to minutes for `always`'s start.
pub(crate) fn set_mode_blocking(mode: &str) -> Result<(), String> {
    let word = match mode {
        "always" => "always",
        "whenOpen" => "when-open",
        "off" => "off",
        other => return Err(format!("{other} is not a mode: always, whenOpen or off.")),
    };
    if Host::current() != Host::Windows {
        return Err(
            "when the engine runs is set on Windows, where Intentic runs its own engine."
                .to_string(),
        );
    }
    if word == "always" {
        crate::autostart::set_start_at_login(true)?;
    }
    let answer = ic_engine(&["mode", word], MODE_LIMIT)?;
    if !answer.success() {
        return Err(answer.why("ic engine mode"));
    }
    if word != "always" {
        crate::autostart::set_start_at_login(false)?;
    }
    if word == "when-open" {
        scripts::start_our_engine_for_app(crate::engine_keeper::START_LIMIT)
            .map_err(|failure| failure.said)?;
    }
    Ok(())
}

/// Stop now: `ic engine stop`, which holds it down until somebody starts it, whatever the setting.
#[tauri::command]
pub async fn engine_stop_now(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(stop_now_blocking)
        .await
        .map_err(|error| error.to_string())??;
    crate::engine_keeper::tell_background(&app);
    Ok(())
}

pub(crate) fn stop_now_blocking() -> Result<(), String> {
    let answer = ic_engine(&["stop"], STOP_LIMIT)?;
    if answer.success() {
        Ok(())
    } else {
        Err(answer.why("ic engine stop"))
    }
}

/// `ic engine stop --until-app-opens`: down until this app's next start (ic's background.blood `HoldKind::Closed`).
/// BLOCKING.
pub(crate) fn stop_until_app_opens() -> Result<(), String> {
    let answer = ic_engine(&["stop", "--until-app-opens"], STOP_LIMIT)?;
    if answer.success() {
        Ok(())
    } else {
        Err(answer.why("ic engine stop"))
    }
}

/// Start: `ic engine start`, a person's own, which lifts any hold (the setting stays as it is).
#[tauri::command]
pub async fn engine_start_now(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(|| {
        scripts::start_our_engine(false, crate::engine_keeper::START_LIMIT)
            .map_err(|failure| failure.said)
    })
    .await
    .map_err(|error| error.to_string())??;
    crate::engine_keeper::tell_background(&app);
    Ok(())
}

/// A move asked for while one of this app's runs: `busy`, as ic answers for one running from anywhere else, and told to
/// no window, since those following the running move would read it as that move's end. Pure.
fn refused() -> MoveEnd {
    MoveEnd {
        ran: false,
        ..MoveReading::default().end(Some(EXIT_BUSY), None, None)
    }
}

/// Run `ic engine move --to <to> --yes` under [`RUN`], and tell every window each step it takes ([`EVENT`]). BLOCKING,
/// for minutes. `Err` only when it never started. The card and Repair both move through here: the ic beside this app
/// (an older installed one may not know `engine move`), and every window following the same steps whoever asked.
pub(crate) fn run_move(app: &AppHandle, to: &'static str) -> Result<MoveEnd, String> {
    let reading = Arc::new(Mutex::new(MoveReading::towards(to)));
    let heard: Heard = {
        let app = app.clone();
        let reading = Arc::clone(&reading);
        Arc::new(move |_stream: Stream, line: &Line| {
            let Some(Event::Move(step)) = &line.event else {
                return;
            };
            reading
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .hear(step);
            // Which way it goes, on every step: a window that opens part way through has nothing else to read it from.
            let mut step = step.clone();
            step.detail
                .entry("to")
                .or_insert_with(|| Value::from(engine_id(to)));
            let _ = app.emit(EVENT, step);
        })
    };
    let ended = scripts::run_ic_heard(
        app,
        RUN,
        "ic engine move",
        &["engine", "move", "--to", to, "--yes"],
        &[],
        Some(heard),
    )?;
    let end = reading.lock().unwrap_or_else(PoisonError::into_inner).end(
        ended.code,
        ended.log,
        ended.said.why(),
    );
    let _ = app.emit(EVENT, end.as_event());
    Ok(end)
}

/// Move every sandbox this side of the PC keeps onto `to` (`intentic` or `docker-desktop`), then switch the PC onto it:
/// minutes long, streamed as every run is (`desktop://run`) and step by step to every window ([`EVENT`]). A move already
/// running from this app answers `busy`, as ic does for one running from anywhere else, and is not told to the windows
/// following it. `Err` when it never ran: a value of the wrong shape, no `ic` beside this app.
#[tauri::command]
pub async fn engine_move(app: AppHandle, to: String) -> Result<MoveEnd, String> {
    let to = move_target(&to)?;
    let Some(claim) = claim() else {
        return Ok(refused());
    };
    tauri::async_runtime::spawn_blocking(move || {
        let _claim = claim;
        run_move(&app, to)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// `ic engine prefer <engine>`: the reader's word on which engine this PC should use, kept for every later choice. A
/// "Not now" to the move is a preference for Docker Desktop. Moves nothing.
#[tauri::command]
pub async fn engine_prefer(engine: String) -> Result<(), String> {
    let engine = move_target(&engine)?;
    tauri::async_runtime::spawn_blocking(move || {
        let answer = ic_engine(&["prefer", engine], PREFER_LIMIT)?;
        if answer.success() {
            Ok(())
        } else {
            Err(answer.why("ic engine prefer"))
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

/// `ic engine cleanup --now`: remove the stopped copies a move left on the other engine now, rather than once their
/// days are up. A copy on a Docker Desktop that is not running stays for a later round, which the status then shows.
#[tauri::command]
pub async fn engine_cleanup() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(|| {
        let answer = ic_engine(&["cleanup", "--now"], CLEANUP_LIMIT)?;
        if answer.success() {
            Ok(())
        } else {
            Err(answer.why("ic engine cleanup"))
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

/// A move's transcript as Repair hands it to the model: every line but the byte counts a copy prints every two seconds
/// and the steps of installing Intentic's engine first, kept from the end back as far as `budget` bytes go, since how a
/// move ended is at its end. Pure.
pub fn move_digest(transcript: &str, budget: usize) -> String {
    let mut kept: Vec<&str> = Vec::new();
    let mut size = 0;
    for line in transcript.lines().rev().filter(|line| !progress_tick(line)) {
        if size + line.len() + 1 > budget {
            kept.push("…");
            break;
        }
        size += line.len() + 1;
        kept.push(line);
    }
    kept.reverse();
    kept.join("\n")
}

/// A line that only says how far a step has got: a copy's bytes, or a sentence of installing our engine.
fn progress_tick(line: &str) -> bool {
    let Some(Event::Move(said)) = Line::read(line).event else {
        return false;
    };
    match said.step.as_str() {
        "image" | "volume" => said.detail.contains_key("done"),
        "engine" => true,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use intentic_ic_client::StopReader;
    use serde_json::json;

    #[test]
    fn the_wsl_vms_memory_is_read_off_tasklist_in_any_locale() {
        let english = "\"vmmemWSL\",\"20480\",\"Services\",\"0\",\"6,123,456 K\"\r\n";
        assert_eq!(tasklist_memory(english, "vmmemWSL"), Some(6_123_456 * 1024));
        // Polish groups with a no-break space.
        let polish = "\"vmmemWSL\",\"20480\",\"Services\",\"0\",\"6\u{a0}123\u{a0}456 K\"\r\n";
        assert_eq!(tasklist_memory(polish, "vmmemWSL"), Some(6_123_456 * 1024));
        // No such process: tasklist says so in a line of its own words.
        assert_eq!(
            tasklist_memory(
                "INFO: No tasks are running which match the specified criteria.\r\n",
                "vmmemWSL"
            ),
            None
        );
        assert_eq!(tasklist_memory(english, "vmmem"), None);
    }

    #[test]
    fn the_persons_own_distros_are_told_apart_from_the_engines() {
        assert!(is_engine_distro("intentic-engine", "intentic-engine"));
        assert!(is_engine_distro("intentic-engine-ci", "intentic-engine"));
        assert!(is_engine_distro("docker-desktop", "intentic-engine"));
        assert!(!is_engine_distro("archlinux", "intentic-engine"));
        assert!(!is_engine_distro("Ubuntu-24.04", "intentic-engine"));
    }

    #[test]
    fn a_move_goes_to_one_of_two_engines_spelled_as_ics_command_line_spells_them() {
        assert_eq!(move_target("intentic"), Ok("intentic"));
        assert_eq!(move_target("docker-desktop"), Ok("docker-desktop"));
        // ic's own id for Docker Desktop is what it prints, never what it takes; a flag or a second word never reaches it.
        for bad in [
            "",
            "dockerDesktop",
            "native",
            "--yes",
            "intentic --yes",
            "Intentic",
        ] {
            assert!(move_target(bad).is_err(), "{bad:?}");
        }
        assert_eq!(engine_id("docker-desktop"), "dockerDesktop");
        assert_eq!(engine_id("intentic"), "intentic");
    }

    /// The end of a run to `to` that said these lines and left with `code`.
    fn ended(to: &'static str, code: Option<i32>, lines: &[(Stream, &str)]) -> MoveEnd {
        let mut reading = MoveReading::towards(to);
        let mut stopped = StopReader::default();
        for (stream, line) in lines {
            let line = Line::read(line);
            if let Some(Event::Move(step)) = &line.event {
                reading.hear(step);
            }
            stopped.hear(&line, *stream == Stream::Stderr);
        }
        reading.end(code, Some("/logs/move.log".into()), stopped.why())
    }

    #[test]
    fn a_move_that_finished_says_where_the_pc_runs_now_and_how_many_moved() {
        let end = ended(
            "intentic",
            Some(0),
            &[
                (
                    Stream::Stdout,
                    r#"intentic-move: {"slug":"work","step":"moved"}"#,
                ),
                (
                    Stream::Stdout,
                    r#"intentic-move: {"slug":"","step":"done","engine":"intentic","count":1}"#,
                ),
                (
                    Stream::Stdout,
                    "intentic: moved 1 sandbox to Intentic's engine.",
                ),
            ],
        );
        assert_eq!(
            end,
            MoveEnd {
                outcome: "moved",
                code: Some(0),
                put_back: false,
                ran: true,
                engine: Some("intentic".into()),
                count: Some(1),
                reason: None,
                log: Some("/logs/move.log".into()),
            }
        );
    }

    #[test]
    fn a_move_with_nothing_to_carry_still_moved_and_says_where_the_pc_runs() {
        // ic switches the PC and says so in words only: no `done` line, exit 0.
        let said = [(
            Stream::Stdout,
            "intentic: no sandbox to carry — this PC now runs its sandboxes on Docker Desktop.",
        )];
        let end = ended("docker-desktop", Some(0), &said);
        assert_eq!(
            (end.outcome, end.count, end.reason, end.engine.as_deref()),
            ("moved", None, None, Some("dockerDesktop"))
        );
        // Only a move that moved says where the PC runs now.
        assert_eq!(ended("docker-desktop", Some(1), &said).engine, None);
    }

    #[test]
    fn a_move_that_failed_with_a_sandbox_in_hand_says_why_and_that_all_is_back() {
        let end = ended("intentic", Some(1), &[
            (
                Stream::Stdout,
                r#"intentic-move: {"slug":"work","step":"begin","index":0,"count":1,"bytes":10}"#,
            ),
            (
                Stream::Stdout,
                r#"intentic-move: {"slug":"","step":"failed","reason":"work: the copy of work-data does not match"}"#,
            ),
            (
                Stream::Stderr,
                "error: the move to Intentic's engine did not finish: work: the copy of work-data does not match",
            ),
            (
                Stream::Stderr,
                "       Every sandbox is back on Docker Desktop as it was, and this PC still runs on it.",
            ),
        ]);
        assert_eq!(end.outcome, "failed");
        assert!(end.put_back);
        // The step's own reason, not the sentence wrapped around it.
        assert_eq!(
            end.reason.as_deref(),
            Some("work: the copy of work-data does not match")
        );
    }

    #[test]
    fn a_move_that_stopped_before_any_sandbox_says_ics_own_error() {
        let end = ended("intentic", Some(1), &[
            (Stream::Stderr, "! warning first"),
            (
                Stream::Stderr,
                "error: Intentic's engine needs about 12.0 GB free on C:\\ for the copies, and 3.1 GB is free — free some space, then try again.",
            ),
        ]);
        assert_eq!(end.outcome, "failed");
        assert!(end.put_back);
        assert!(end
            .reason
            .as_deref()
            .is_some_and(|reason| reason.starts_with("Intentic's engine needs about 12.0 GB")));
    }

    #[test]
    fn another_move_running_is_busy_and_nothing_was_touched() {
        let end = ended("intentic", Some(3), &[(
            Stream::Stderr,
            "error: a move between container engines is running on this PC: try again once it has finished (`ic engine status` shows it).",
        )]);
        assert_eq!(end.outcome, "busy");
        assert!(end.put_back);
        assert!(end.reason.is_some());
        assert!(end.ran);
        // This app's own guard answers the same, with no words of ic's to carry, and nothing went to the windows.
        let ours = refused();
        assert_eq!(
            (ours.outcome, ours.code, ours.reason),
            ("busy", Some(3), None)
        );
        assert!(!ours.ran);
    }

    #[test]
    fn a_move_cut_short_is_never_said_to_have_put_everything_back() {
        let reading = MoveReading::default();
        for code in [None, Some(101), Some(-1)] {
            let end = reading.end(code, None, None);
            assert_eq!(end.outcome, "failed", "{code:?}");
            assert!(!end.put_back, "{code:?}");
        }
        // A command line the ic did not take touched nothing.
        assert!(reading.end(Some(2), None, None).put_back);
    }

    #[test]
    fn the_end_reaches_the_windows_as_a_step_of_its_own_in_their_spelling() {
        let end = MoveReading::default().end(Some(1), Some("/logs/m.log".into()), None);
        assert_eq!(
            end.as_event(),
            json!({
                "step": "exit",
                "outcome": "failed",
                "code": 1,
                "putBack": true,
                "ran": true,
                "engine": null,
                "count": null,
                "reason": null,
                "log": "/logs/m.log",
            })
        );
    }

    #[test]
    fn the_status_is_the_object_that_names_the_engine() {
        let line = r#"{"engine":"dockerDesktop","canMove":true,"offerMove":false,"moves":null}"#;
        assert_eq!(
            status_from(&format!("intentic: fetched ic\n{line}\n")),
            Some(
                json!({ "engine": "dockerDesktop", "canMove": true, "offerMove": false, "moves": null })
            )
        );
        // An ic from before `--json` prints words; an object without the engine is not a status.
        assert_eq!(status_from("Engine: dockerDesktop\nInstalled: no\n"), None);
        assert_eq!(status_from(r#"{"installed":true}"#), None);
        assert_eq!(status_from(""), None);
    }

    #[test]
    fn repair_reads_a_moves_ending_without_its_byte_counts() {
        let mut transcript =
            String::from("intentic: installing Intentic's engine first (about 95 MB)…\n");
        transcript.push_str(
            "intentic-move: {\"slug\":\"\",\"step\":\"engine\",\"sentence\":\"Downloading\",\"percent\":40}\n",
        );
        transcript.push_str(
            "intentic-move: {\"slug\":\"work\",\"step\":\"begin\",\"index\":0,\"count\":1,\"bytes\":10}\n",
        );
        transcript
            .push_str("intentic-move: {\"slug\":\"work\",\"step\":\"image\",\"images\":[\"ghcr.io/intentic/sandbox:stable\"]}\n");
        for done in 0..500 {
            transcript.push_str(&format!(
                "intentic-move: {{\"slug\":\"work\",\"step\":\"image\",\"done\":{done},\"total\":500}}\n"
            ));
        }
        transcript.push_str("intentic-move: {\"slug\":\"work\",\"step\":\"moved\"}\n");
        transcript.push_str(
            "intentic: moved 1 sandbox to Intentic's engine.\n\n[ic exited with Some(0)]\n",
        );
        let digest = move_digest(&transcript, 8000);
        assert!(!digest.contains("\"done\""));
        assert!(!digest.contains("\"step\":\"engine\""));
        assert!(digest.contains("\"images\""));
        assert!(digest.ends_with("[ic exited with Some(0)]"));
        assert!(digest.starts_with("intentic: installing"));

        // Past the budget, the end is what stays.
        let short = move_digest(&transcript, 80);
        assert!(short.starts_with('…'));
        assert!(short.ends_with("[ic exited with Some(0)]"));
        assert!(short.len() <= 80 + "…\n".len());
    }

    #[test]
    fn one_move_at_a_time_from_this_app() {
        let first = claim().expect("nothing is moving yet");
        // Refused, and refused again: a refusal never gives back the turn the running move holds.
        assert!(claim().is_none());
        assert!(claim().is_none());
        drop(first);
        let second = claim().expect("the first move gave its turn back");
        assert!(claim().is_none());
        drop(second);
    }
}
