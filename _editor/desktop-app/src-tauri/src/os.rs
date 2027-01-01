//! INTENTIC OS (2026-10-13): this computer as the OS itself reports it, when it is Intentic OS, and the changes the
//! reader makes to it from its settings (src/systemSettings/): an update downloaded and staged for the next boot, the
//! previous version queued instead, the other channel, the restart into what is waiting, and turning it off. Every answer and every change
//! is `ic os`'s own: this app runs it and reads what it prints, and never
//! speaks to the system itself. It runs the OS's own `ic` (`/usr/bin/ic`, baked into the image), never the one beside this app: the two
//! can be at different versions, and only the OS's is sure to know `ic os`.
//!
//! The desktop edition's sway session starts this app with `INTENTIC_KIOSK=1` (machine.rs [`kiosk`]): its windows then fill the
//! screen, its × hides nothing (windows.rs), and it never updates itself, since the OS image carries it (update.rs).

use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use intentic_ic_client::{Line, Ran};
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter};

#[cfg(target_os = "linux")]
mod key_kept;

pub use crate::machine::{is_intentic_os, kiosk, Image};
use crate::scripts::{self, Heard, Stream};

/// What every window hears of a run: that it began, each line it prints, and how it ended ([`Said`]).
pub const EVENT: &str = "desktop://os-run";

/// ic's exit on a machine that is not Intentic OS (no release.json): it refused, and changed nothing.
const EXIT_NOT_OS: i32 = 3;

/// `ic os status --json` reads release.json, the boot's health and what the system says of its versions: seconds.
const STATUS_LIMIT: Duration = Duration::from_secs(30);

/// `ic os update --check --json` asks the image's registry for its newest tag.
const CHECK_LIMIT: Duration = Duration::from_secs(120);

/// A run downloads a whole OS image (an update, the other channel) on whatever line this computer has.
const RUN_LIMIT: Duration = Duration::from_secs(60 * 60);

impl Image {
    /// The OS's own `ic`, which every `ic os` call runs.
    fn ic(&self) -> Result<&Path, String> {
        if self.ic.is_file() {
            Ok(&self.ic)
        } else {
            Err(format!(
                "Intentic OS's own ic is not at {}, so this computer's system can't be read or changed from here.",
                self.ic.display()
            ))
        }
    }
}

/* WHAT `ic os` IS ASKED. */

/// An image tag `ic os channel` takes: `stable` or `beta`, nothing else reaches the command line.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Channel {
    Stable,
    Beta,
}

impl Channel {
    pub fn parse(value: &str) -> Result<Channel, String> {
        match value {
            "stable" => Ok(Channel::Stable),
            "beta" => Ok(Channel::Beta),
            other => Err(format!("{other:?} is not a channel: say stable or beta")),
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Channel::Stable => "stable",
            Channel::Beta => "beta",
        }
    }
}

/// Which driver an older NVIDIA card is to have: the two words `ic os graphics` takes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Driver {
    Nvidia,
    Nouveau,
}

impl Driver {
    pub fn parse(value: &str) -> Result<Driver, String> {
        match value {
            "nvidia" => Ok(Driver::Nvidia),
            "nouveau" => Ok(Driver::Nouveau),
            other => Err(format!("{other:?} is not a driver: say nvidia or nouveau")),
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Driver::Nvidia => "nvidia",
            Driver::Nouveau => "nouveau",
        }
    }
}

/// What the owner says to Synaptics' program for DisplayLink docks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DockScreens {
    /// They accept its agreement, and the system fetches it.
    Accept,
    Remove,
}

/// A change to the OS, run and followed to its end. `apply` reboots into what it staged or queued.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verb {
    /// Download and stage the newer image for the next boot.
    Update { apply: bool },
    /// Queue the previous system for the next boot.
    Rollback { apply: bool },
    /// Stage the same edition from the other channel.
    Channel(Channel),
    /// Use this driver for the older NVIDIA card from the next start on.
    Graphics(Driver),
    /// The program that screens on a DisplayLink dock take.
    Displaylink(DockScreens),
    /// Restart into whatever waits, the orderly way.
    Reboot,
    /// Restart into the menu that repairs this computer, before anything on it starts.
    Recovery,
    /// Turn this computer off, the same way.
    Shutdown,
}

impl Verb {
    /// What `ic` is given. Pure.
    pub fn args(self) -> Vec<&'static str> {
        let mut args = vec!["os"];
        match self {
            Verb::Update { apply } => {
                args.push("update");
                if apply {
                    args.push("--apply");
                }
            }
            Verb::Rollback { apply } => {
                args.push("rollback");
                if apply {
                    args.push("--apply");
                }
            }
            Verb::Channel(channel) => args.extend(["channel", channel.as_str()]),
            Verb::Graphics(driver) => args.extend(["graphics", driver.as_str()]),
            Verb::Displaylink(DockScreens::Accept) => {
                args.extend(["displaylink", "get", "--accept-licence"]);
            }
            Verb::Displaylink(DockScreens::Remove) => args.extend(["displaylink", "remove"]),
            Verb::Reboot => args.push("reboot"),
            Verb::Recovery => args.extend(["reboot", "--recovery"]),
            Verb::Shutdown => args.push("shutdown"),
        }
        args
    }

    /// The verb as every window hears it.
    pub fn name(self) -> &'static str {
        match self {
            Verb::Update { .. } => "update",
            Verb::Rollback { .. } => "rollback",
            Verb::Channel(_) => "channel",
            Verb::Graphics(_) => "graphics",
            Verb::Displaylink(_) => "displaylink",
            Verb::Reboot => "reboot",
            Verb::Recovery => "recovery",
            Verb::Shutdown => "shutdown",
        }
    }

    /// The run it streams under (`desktop://run`, its transcript, and what the quit card names: windows/quit_card.rs
    /// `work_of`).
    pub fn run(self) -> &'static str {
        match self {
            Verb::Update { .. } => "os-update",
            Verb::Rollback { .. } => "os-rollback",
            Verb::Channel(_) => "os-channel",
            Verb::Graphics(_) => "os-graphics",
            Verb::Displaylink(_) => "os-displaylink",
            Verb::Reboot => "os-reboot",
            Verb::Recovery => "os-recovery",
            Verb::Shutdown => "os-shutdown",
        }
    }

    /// It ends with this computer going down, and every sandbox on it with it.
    pub fn restarts(self) -> bool {
        match self {
            Verb::Update { apply } | Verb::Rollback { apply } => apply,
            Verb::Channel(_) | Verb::Graphics(_) | Verb::Displaylink(_) => false,
            Verb::Reboot | Verb::Recovery | Verb::Shutdown => true,
        }
    }

    fn apply(self) -> bool {
        self.restarts()
    }

    fn channel(self) -> Option<&'static str> {
        match self {
            Verb::Channel(channel) => Some(channel.as_str()),
            _ => None,
        }
    }
}

const STATUS_ARGS: [&str; 3] = ["os", "status", "--json"];
const CHECK_ARGS: [&str; 4] = ["os", "update", "--check", "--json"];
const KEY_ARGS: [&str; 3] = ["os", "recovery", "show"];

/* WHAT `ic os` SAID. */

/// The status in what `ic os status --json` printed: its one object, which names this OS. Pure.
pub fn status_from(stdout: &str) -> Option<Value> {
    scripts::json_object_in(stdout).filter(|status| {
        status["os"] == "intentic-os"
            && status["edition"].is_string()
            && status["version"].is_string()
    })
}

/// The answer in what `ic os update --check --json` printed: whether a newer image is out, and which. Pure.
pub fn check_from(stdout: &str) -> Option<Value> {
    scripts::json_object_in(stdout).filter(|check| check["available"].is_boolean())
}

/// How a run ended, for the window that asked and every window following it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunEnd {
    /// `update`, `rollback`, `channel`, `graphics`, `displaylink`, `reboot`, `recovery` or `shutdown`.
    pub verb: &'static str,
    /// It was to restart this computer into what it staged or queued, or to turn it off.
    pub apply: bool,
    /// `done`: ic did it (a restart is on its way when `apply`). `failed`: it stopped. `notOs`: ic says this is not
    /// Intentic OS. `busy`: another change to the OS, or other work of this app's, was running, and this one never
    /// started.
    pub outcome: &'static str,
    /// ic's exit code; none when it was stopped.
    pub code: Option<i32>,
    /// It ran past [`RUN_LIMIT`] and was stopped with everything it started.
    pub timed_out: bool,
    /// Why it stopped, in ic's words.
    pub reason: Option<String>,
    /// The run's transcript.
    pub log: Option<String>,
    /// ic ran, so its lines and this end reached every window ([`EVENT`]).
    pub ran: bool,
}

/// What every window hears of a run, in order: `started`, each `line`, then `exit` with the [`RunEnd`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Said {
    Started {
        verb: &'static str,
        apply: bool,
        channel: Option<&'static str>,
    },
    Line {
        verb: &'static str,
        stream: Stream,
        text: String,
    },
    Exit(RunEnd),
}

impl RunEnd {
    /// How the run ended, from ic's exit and `why` it stopped. Pure.
    fn of(
        verb: Verb,
        code: Option<i32>,
        timed_out: bool,
        log: Option<String>,
        why: Option<String>,
    ) -> RunEnd {
        let outcome = match code {
            Some(0) if !timed_out => "done",
            Some(EXIT_NOT_OS) => "notOs",
            _ => "failed",
        };
        RunEnd {
            verb: verb.name(),
            apply: verb.apply(),
            outcome,
            code,
            timed_out,
            reason: why.filter(|_| outcome != "done"),
            log,
            ran: true,
        }
    }
}

/// A run refused before it began: one of this app's OS changes, or other work of this app's on this computer, is going.
/// Told to no window, since those following the running one would read it as that one's end. Pure.
fn refused(verb: Verb) -> RunEnd {
    RunEnd {
        verb: verb.name(),
        apply: verb.apply(),
        outcome: "busy",
        code: None,
        timed_out: false,
        reason: None,
        log: None,
        ran: false,
    }
}

/* ONE CHANGE AT A TIME. This app holds its own turn, so a second press from another window is answered at once
 * rather than waiting behind a download that takes minutes. */

static CHANGING: AtomicBool = AtomicBool::new(false);

/// This app's one change to the OS at a time, given back when dropped.
pub struct Claim(());

impl Drop for Claim {
    fn drop(&mut self) {
        CHANGING.store(false, Ordering::SeqCst);
    }
}

/// The turn to change the OS, unless a change of this app's is running.
pub fn claim() -> Option<Claim> {
    if CHANGING.swap(true, Ordering::SeqCst) {
        // Held by the running change: only its own claim gives it back.
        None
    } else {
        Some(Claim(()))
    }
}

/* RUNNING `ic os`. */

/// `ic os <args>` from the OS's own ic, told what every run of this app is (`app_env`).
pub(crate) fn ic_os_command(image: &Image, args: &[&str]) -> Result<Command, String> {
    let ic = image.ic()?;
    let mut command = Command::new(ic);
    command.args(args);
    command.envs(crate::commands::app_env(crate::commands::VERSION));
    Ok(command)
}

/// A short `ic os` call, to its exit or killed at `limit`.
fn ic_os(image: &Image, args: &[&str], limit: Duration) -> Result<Ran, String> {
    let command = ic_os_command(image, args)?;
    let ran = intentic_ic_client::ask(command, limit)
        .map_err(|error| format!("ic os would not run: {error}"))?;
    if ran.timed_out {
        return Err(format!(
            "ic os {} did not answer within {}s",
            args.get(1).copied().unwrap_or_default(),
            limit.as_secs()
        ));
    }
    Ok(ran)
}

/// What the status read comes to: none where ic says this is not Intentic OS. BLOCKING; the shell's status feed reads
/// whether an update is staged from it too (shell/status.rs).
pub(crate) fn read_status(image: &Image) -> Result<Option<Value>, String> {
    let ran = ic_os(image, &STATUS_ARGS, STATUS_LIMIT)?;
    if ran.code == Some(EXIT_NOT_OS) {
        return Ok(None);
    }
    if !ran.success() {
        return Err(ran.why("ic os status"));
    }
    status_from(&ran.answer)
        .map(Some)
        .ok_or_else(|| "ic os status said nothing this app can read".to_string())
}

fn read_check(image: &Image) -> Result<Value, String> {
    let ran = ic_os(image, &CHECK_ARGS, CHECK_LIMIT)?;
    if !ran.success() {
        return Err(ran.why("ic os update --check"));
    }
    check_from(&ran.answer)
        .ok_or_else(|| "ic os update --check said nothing this app can read".to_string())
}

/// What the commands answer on a computer that is not Intentic OS.
const NOT_OS: &str = "This computer doesn't run Intentic OS.";

/// `ic os status --json`, as ic printed it: the edition, version and channel, what runs, what is staged and what is kept to
/// roll back to, whether a restart is waiting, the boot's health and how sandboxes are isolated. Null on a computer that
/// is not Intentic OS, which has no card for it; `Err` with ic's words when it did not answer.
#[tauri::command]
pub async fn os_status() -> Result<Option<Value>, String> {
    if !is_intentic_os() {
        return Ok(None);
    }
    tauri::async_runtime::spawn_blocking(|| read_status(&Image::installed()))
        .await
        .map_err(|error| error.to_string())?
}

/// `ic os update --check --json`: whether a newer image is out on this computer's channel (`available`, `version`,
/// `digest`). Downloads nothing.
#[tauri::command]
pub async fn os_update_check() -> Result<Value, String> {
    if !is_intentic_os() {
        return Err(NOT_OS.to_string());
    }
    tauri::async_runtime::spawn_blocking(|| read_check(&Image::installed()))
        .await
        .map_err(|error| error.to_string())?
}

/// Run `verb` with the OS's own ic and tell every window each line ([`EVENT`]). BLOCKING, for minutes: a download of a
/// whole image. `Err` only when it never started.
fn run(app: &AppHandle, image: &Image, verb: Verb) -> Result<RunEnd, String> {
    let command = ic_os_command(image, &verb.args())?;
    let covered = crate::shell::cover::should_cover_at_start(verb);
    if covered {
        crate::shell::cover::show(app);
    }
    let _ = app.emit(
        EVENT,
        Said::Started {
            verb: verb.name(),
            apply: verb.apply(),
            channel: verb.channel(),
        },
    );
    let heard: Heard = {
        let app = app.clone();
        Arc::new(move |stream: Stream, line: &Line| {
            if crate::shell::cover::line_starts_reboot(verb, &line.text) {
                crate::shell::cover::show(&app);
            }
            let _ = app.emit(
                EVENT,
                Said::Line {
                    verb: verb.name(),
                    stream,
                    text: line.text.clone(),
                },
            );
        })
    };
    let ended = match scripts::run_command_heard(
        app,
        verb.run(),
        "ic os",
        command,
        Some(RUN_LIMIT),
        Some(heard),
    ) {
        Ok(ended) => ended,
        Err(error) => {
            if verb.restarts() {
                crate::shell::cover::hide(app);
            }
            // The windows were told it began: they are told it is over, with why.
            let _ = app.emit(
                EVENT,
                Said::Exit(RunEnd {
                    outcome: "failed",
                    reason: Some(error.clone()),
                    ..refused(verb)
                }),
            );
            return Err(error);
        }
    };
    let end = RunEnd::of(
        verb,
        ended.code,
        ended.timed_out,
        ended.log,
        ended.said.why(),
    );
    if verb.restarts() {
        if end.outcome == "done" {
            crate::shell::cover::show(app);
        } else {
            crate::shell::cover::hide(app);
        }
    }
    let _ = app.emit(EVENT, Said::Exit(end.clone()));
    Ok(end)
}

/// One change to the OS: refused at once on a computer that is not Intentic OS, answered `busy` while another of this
/// app's runs, and, for one that restarts this computer, while any other work of this app's runs on it (a setup, a
/// recreate), which the restart would cut off.
async fn change(app: AppHandle, verb: Verb) -> Result<RunEnd, String> {
    if !is_intentic_os() {
        return Err(NOT_OS.to_string());
    }
    if verb.restarts() && scripts::busy() {
        return Ok(refused(verb));
    }
    let Some(claim) = claim() else {
        return Ok(refused(verb));
    };
    tauri::async_runtime::spawn_blocking(move || {
        let _claim = claim;
        run(&app, &Image::installed(), verb)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// `ic os update [--apply]`: download and stage the newer image for the next boot; with `apply`, restart into it.
#[tauri::command]
pub async fn os_update(app: AppHandle, apply: bool) -> Result<RunEnd, String> {
    change(app, Verb::Update { apply }).await
}

/// `ic os rollback [--apply]`: queue the previous system for the next boot; with `apply`, restart into it.
#[tauri::command]
pub async fn os_rollback(app: AppHandle, apply: bool) -> Result<RunEnd, String> {
    change(app, Verb::Rollback { apply }).await
}

/// `ic os reboot`: restart into whatever waits (a staged update, a queued rollback), the orderly way: every sandbox is
/// left the ask to resume its turns, and ic records which ran, before the OS restarts.
#[tauri::command]
pub async fn os_reboot(app: AppHandle) -> Result<RunEnd, String> {
    change(app, Verb::Reboot).await
}

/// `ic os reboot --recovery`: restart into the menu that starts the other version, checks the disk or puts broken screen
/// settings aside, before anything on this computer starts.
#[tauri::command]
pub async fn os_reboot_to_recovery(app: AppHandle) -> Result<RunEnd, String> {
    change(app, Verb::Recovery).await
}

/// `ic os recovery show`: puts the disk's recovery key on this computer's own screen, beside the session, until its reader
/// typed a group of it back there, left it with Esc, or the system took it away by itself. Answers once the session's screen
/// is back. The key goes from the system to the screen and never through this app, so nothing ic printed is handed on.
#[tauri::command]
pub async fn os_show_recovery_key() -> Result<(), String> {
    if !is_intentic_os() {
        return Err(NOT_OS.to_string());
    }
    tauri::async_runtime::spawn_blocking(|| {
        let ran = ic_os(&Image::installed(), &KEY_ARGS, STATUS_LIMIT)?;
        if !ran.success() {
            return Err(ran.why("ic os recovery show"));
        }
        // It is on the screen, so a wait that fails is no reason to say that it is not.
        #[cfg(target_os = "linux")]
        if let Err(error) = key_kept::wait_for(
            Path::new(key_kept::NOTE),
            Path::new(key_kept::ASIDE),
            key_kept::SHOWN,
        ) {
            eprintln!("intentic: whether the recovery key was kept: {error}");
        }
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?
}

/// What the browser keeps, backed up, brought back or removed (browser/engine/vault.rs `Asks`). The system does it, since
/// nobody else can read it. Null on a computer that is not Intentic OS.
#[tauri::command]
pub async fn os_browser_backup(app: AppHandle, asks: Value) -> Result<Value, String> {
    #[cfg(target_os = "linux")]
    if crate::browser::engine::container::is_wanted() {
        use crate::browser::engine::vault;
        let asks: vault::Asks = serde_json::from_value(asks).map_err(|error| error.to_string())?;
        let places = places(asks.looks()).await;
        return vault::answer(app, asks, places).await;
    }
    let _ = (app, asks);
    Ok(Value::Null)
}

/// The drives plugged in, as places for a backup of the browser, and open to read if `opened`.
#[cfg(target_os = "linux")]
async fn places(opened: bool) -> Vec<crate::browser::engine::vault::Place> {
    use crate::os_settings::{os_drive_files, os_drives_list};
    /// The file systems the system writes one on (_hosts/os/base/disk/drives.blood).
    const WRITABLE: [&str; 6] = ["btrfs", "exfat", "ext4", "ntfs3", "vfat", "xfs"];
    let seen = os_drives_list().await.ok().flatten();
    let mut places = Vec::new();
    for drive in seen.map(|seen| seen.drives).unwrap_or_default() {
        let files = if opened {
            os_drive_files(drive.device.clone(), None).await.ok()
        } else {
            None
        };
        let kind = drive.filesystem.as_deref().unwrap_or_default();
        let is_writable = !drive.read_only && WRITABLE.contains(&kind);
        let said = [drive.label, drive.model].into_iter().flatten();
        let mut said = said.map(|name| name.trim().to_string());
        let name = said.find(|name| !name.is_empty());
        places.push(crate::browser::engine::vault::Place {
            name: name.unwrap_or_else(|| drive.device.clone()),
            device: drive.device,
            is_writable,
            at: files.map(|files| files.mounted_at.into()),
        });
    }
    places
}

/// `ic os shutdown`: turn this computer off, as orderly as a restart; every sandbox picks its turns up at the next start.
#[tauri::command]
pub async fn os_shutdown(app: AppHandle) -> Result<RunEnd, String> {
    change(app, Verb::Shutdown).await
}

/// `ic os channel <stable|beta>`: stage the same edition from the other channel for the next boot.
#[tauri::command]
pub async fn os_channel(app: AppHandle, channel: String) -> Result<RunEnd, String> {
    let channel = Channel::parse(&channel)?;
    change(app, Verb::Channel(channel)).await
}

/// `ic os graphics <nvidia|nouveau>`: which driver an older NVIDIA card has from the next start on.
#[tauri::command]
pub async fn os_graphics(app: AppHandle, driver: String) -> Result<RunEnd, String> {
    let driver = Driver::parse(&driver)?;
    change(app, Verb::Graphics(driver)).await
}

/// `ic os displaylink get --accept-licence` or `remove`: whether this computer has Synaptics' program for the screens on a
/// DisplayLink dock. The page says that the press accepts the agreement, beside the way to read it.
#[tauri::command]
pub async fn os_displaylink(app: AppHandle, accept: bool) -> Result<RunEnd, String> {
    let wish = if accept {
        DockScreens::Accept
    } else {
        DockScreens::Remove
    };
    change(app, Verb::Displaylink(wish)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::path::PathBuf;

    /// A folder of its own under the temp dir, gone when dropped.
    struct Scratch(PathBuf);

    impl Scratch {
        fn new(name: &str) -> Scratch {
            let dir = std::env::temp_dir().join(format!(
                "intentic-os-{name}-{}",
                uuid::Uuid::new_v4().simple()
            ));
            std::fs::create_dir_all(&dir).expect("scratch folder");
            Scratch(dir)
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn intentic_os_is_the_computer_with_the_images_record_and_its_ic_is_the_oss_own() {
        let scratch = Scratch::new("detect");
        let image = Image {
            release: scratch.0.join("release.json"),
            ic: scratch.0.join("ic"),
        };
        assert!(!image.present());
        assert!(image.ic().is_err());
        std::fs::write(
            &image.release,
            r#"{"name":"Intentic OS","edition":"desktop"}"#,
        )
        .unwrap();
        std::fs::write(&image.ic, "").unwrap();
        assert!(image.present());
        assert_eq!(image.ic().unwrap(), image.ic.as_path());
        // A folder where the record should be is not the record.
        let folder = Image {
            release: scratch.0.clone(),
            ic: image.ic.clone(),
        };
        assert!(!folder.present());
        // The image's own paths: never the ic beside this app.
        assert_eq!(
            Image::installed(),
            Image {
                release: PathBuf::from("/usr/lib/intentic-os/release.json"),
                ic: PathBuf::from("/usr/bin/ic"),
            }
        );
    }

    #[test]
    fn each_change_is_its_verb_on_ics_command_line() {
        let cases: [(Verb, &[&str]); 13] = [
            (Verb::Update { apply: false }, &["os", "update"]),
            (Verb::Update { apply: true }, &["os", "update", "--apply"]),
            (Verb::Rollback { apply: false }, &["os", "rollback"]),
            (
                Verb::Rollback { apply: true },
                &["os", "rollback", "--apply"],
            ),
            (Verb::Channel(Channel::Beta), &["os", "channel", "beta"]),
            (Verb::Channel(Channel::Stable), &["os", "channel", "stable"]),
            (
                Verb::Graphics(Driver::Nvidia),
                &["os", "graphics", "nvidia"],
            ),
            (
                Verb::Graphics(Driver::Nouveau),
                &["os", "graphics", "nouveau"],
            ),
            (
                Verb::Displaylink(DockScreens::Accept),
                &["os", "displaylink", "get", "--accept-licence"],
            ),
            (
                Verb::Displaylink(DockScreens::Remove),
                &["os", "displaylink", "remove"],
            ),
            (Verb::Reboot, &["os", "reboot"]),
            (Verb::Recovery, &["os", "reboot", "--recovery"]),
            (Verb::Shutdown, &["os", "shutdown"]),
        ];
        for (verb, args) in cases {
            assert_eq!(verb.args(), args.to_vec(), "{verb:?}");
        }
        assert_eq!(STATUS_ARGS, ["os", "status", "--json"]);
        assert_eq!(CHECK_ARGS, ["os", "update", "--check", "--json"]);
        // Without --json: the key is for the screen, never for this app.
        assert_eq!(KEY_ARGS, ["os", "recovery", "show"]);
    }

    #[test]
    fn only_a_change_that_applies_restarts_this_computer() {
        assert!(!Verb::Update { apply: false }.restarts());
        assert!(Verb::Update { apply: true }.restarts());
        assert!(!Verb::Rollback { apply: false }.restarts());
        assert!(Verb::Rollback { apply: true }.restarts());
        assert!(!Verb::Channel(Channel::Beta).restarts());
        assert!(!Verb::Graphics(Driver::Nvidia).restarts());
        assert!(!Verb::Displaylink(DockScreens::Accept).restarts());
        assert!(Verb::Reboot.restarts());
        assert!(Verb::Recovery.restarts());
        assert!(Verb::Shutdown.restarts());
        // Each streams under a run of its own, which a Quit names.
        for verb in [
            Verb::Update { apply: true },
            Verb::Rollback { apply: false },
            Verb::Channel(Channel::Stable),
            Verb::Graphics(Driver::Nouveau),
            Verb::Displaylink(DockScreens::Remove),
            Verb::Reboot,
        ] {
            assert!(verb.run().starts_with("os-"), "{verb:?}");
        }
    }

    #[test]
    fn a_channel_and_a_driver_are_one_of_two_words_and_nothing_else_reaches_the_command_line() {
        assert_eq!(Channel::parse("stable"), Ok(Channel::Stable));
        assert_eq!(Channel::parse("beta"), Ok(Channel::Beta));
        assert_eq!(Driver::parse("nvidia"), Ok(Driver::Nvidia));
        assert_eq!(Driver::parse("nouveau"), Ok(Driver::Nouveau));
        for bad in [
            "",
            "Beta",
            "nightly",
            "--apply",
            "beta --apply",
            "stable;reboot",
        ] {
            assert!(Channel::parse(bad).is_err(), "{bad:?}");
            assert!(Driver::parse(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn the_status_is_the_object_that_names_intentic_os() {
        let line = json!({
            "os": "intentic-os",
            "edition": "desktop",
            "version": "2026.10.13.0",
            "channel": "stable",
            "image": "https://intentic.dev/os/system:stable",
            "booted": { "image": "https://intentic.dev/os/system:stable", "version": "2026.10.13.0", "digest": "sha256:a", "timestamp": null },
            "staged": null,
            "rollback": { "image": "https://intentic.dev/os/system:stable", "version": "2026.10.06.0", "digest": "sha256:b", "timestamp": null },
            "rollbackQueued": false,
            "rebootRequired": false,
            "health": { "verdict": "green", "failed": [] },
            "isolation": "auto",
            "vmRuntime": true
        });
        // Its one line, or that line after whatever else ic said first.
        assert_eq!(status_from(&line.to_string()), Some(line.clone()));
        assert_eq!(
            status_from(&format!("intentic: reading the system\n{line}\n")),
            Some(line.clone())
        );
        // Another object, words, nothing: not a status.
        assert_eq!(
            status_from(r#"{"os":"debian","edition":"server","version":"13"}"#),
            None
        );
        assert_eq!(
            status_from(r#"{"os":"intentic-os","edition":"server"}"#),
            None
        );
        assert_eq!(status_from("Intentic OS 2026.10.13.0 (stable)"), None);
        assert_eq!(status_from(""), None);
    }

    #[test]
    fn a_check_is_the_object_that_says_whether_one_is_available() {
        assert_eq!(
            check_from(r#"{"available":true,"version":"2026.10.20.0","digest":"sha256:c"}"#),
            Some(json!({ "available": true, "version": "2026.10.20.0", "digest": "sha256:c" }))
        );
        assert_eq!(
            check_from(r#"{"available":false,"version":null,"digest":null}"#),
            Some(json!({ "available": false, "version": null, "digest": null }))
        );
        assert_eq!(check_from(r#"{"available":"yes"}"#), None);
        assert_eq!(check_from("no update"), None);
    }

    /// The contract's examples of what `ic os` prints (_shared/sandbox-contract/golden/intentic-os.json), which ic's Rust
    /// produces field for field: every status and every check there reads here as ic printed it.
    #[test]
    fn every_answer_the_contract_pins_reads_as_ic_printed_it() {
        let golden: Value = serde_json::from_str(include_str!(
            "../../../../_shared/sandbox-contract/golden/intentic-os.json"
        ))
        .expect("the golden file is JSON");
        let statuses = golden["status"].as_array().expect("the golden statuses");
        assert!(!statuses.is_empty());
        for status in statuses {
            assert_eq!(status_from(&status.to_string()).as_ref(), Some(status));
        }
        let checks = golden["updateCheck"].as_array().expect("the golden checks");
        assert!(!checks.is_empty());
        for check in checks {
            assert_eq!(check_from(&check.to_string()).as_ref(), Some(check));
        }
    }

    #[test]
    fn a_run_that_finished_is_done_and_says_no_reason() {
        let end = RunEnd::of(
            Verb::Update { apply: false },
            Some(0),
            false,
            Some("/logs/u.log".into()),
            Some("! a warning on the way".into()),
        );
        assert_eq!(
            end,
            RunEnd {
                verb: "update",
                apply: false,
                outcome: "done",
                code: Some(0),
                timed_out: false,
                reason: None,
                log: Some("/logs/u.log".into()),
                ran: true,
            }
        );
    }

    #[test]
    fn a_run_cut_short_or_refused_by_ic_is_never_done() {
        let end =
            |verb, code, timed_out| RunEnd::of(verb, code, timed_out, None, Some("why".into()));
        for code in [None, Some(101), Some(-1)] {
            let cut = end(Verb::Update { apply: true }, code, false);
            assert_eq!(cut.outcome, "failed", "{code:?}");
            assert_eq!(cut.reason.as_deref(), Some("why"));
        }
        let timed_out = end(Verb::Update { apply: false }, Some(0), true);
        assert_eq!((timed_out.outcome, timed_out.timed_out), ("failed", true));
        let not_os = end(Verb::Rollback { apply: true }, Some(3), false);
        assert_eq!((not_os.outcome, not_os.apply), ("notOs", true));
    }

    #[test]
    fn the_windows_hear_a_run_in_their_spelling() {
        let started = Said::Started {
            verb: "channel",
            apply: false,
            channel: Some("beta"),
        };
        assert_eq!(
            serde_json::to_value(started).unwrap(),
            json!({ "kind": "started", "verb": "channel", "apply": false, "channel": "beta" })
        );
        let line = Said::Line {
            verb: "update",
            stream: Stream::Stderr,
            text: "! slow".into(),
        };
        assert_eq!(
            serde_json::to_value(line).unwrap(),
            json!({ "kind": "line", "verb": "update", "stream": "stderr", "text": "! slow" })
        );
        let end = RunEnd::of(
            Verb::Rollback { apply: true },
            Some(1),
            false,
            Some("/l".into()),
            None,
        );
        assert_eq!(
            serde_json::to_value(Said::Exit(end)).unwrap(),
            json!({
                "kind": "exit",
                "verb": "rollback",
                "apply": true,
                "outcome": "failed",
                "code": 1,
                "timedOut": false,
                "reason": null,
                "log": "/l",
                "ran": true,
            })
        );
        // A refusal ran nothing and is told to nobody.
        let busy = refused(Verb::Reboot);
        assert_eq!((busy.outcome, busy.ran, busy.apply), ("busy", false, true));
    }

    #[test]
    fn one_change_to_the_os_at_a_time_from_this_app() {
        let first = claim().expect("nothing is changing yet");
        assert!(claim().is_none());
        assert!(claim().is_none());
        drop(first);
        let second = claim().expect("the first change gave its turn back");
        assert!(claim().is_none());
        drop(second);
    }
}
