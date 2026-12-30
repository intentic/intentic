//! What `ic` keeps on disk about its own engine (`~/.intentic/engine/`), written and read here.
//!
//! `ic` writes these files. The desktop app reads them before every `docker` it spawns, on every look of its engine
//! keeper and while it closes, too often to run a command for: so both read them with the same code.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};

/// The WSL distro our engine runs in, one per Windows account.
pub const DISTRO: &str = "intentic-engine";
/// A running move says it is alive at least this often; one silent for longer died with its ic.
pub const STALE_HEARTBEAT_MS: u64 = 10 * 60 * 1000;

const NO_HOME: &str = "could not find this account's home folder.";

pub fn home() -> Option<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .filter(|home| !home.is_empty())
        .map(PathBuf::from)
}

/// `%USERPROFILE%\.intentic\engine\`: what `ic` keeps about its engine, and the engine's TLS material and binaries.
pub fn dir() -> Option<PathBuf> {
    home().map(|home| home.join(".intentic").join("engine"))
}

fn read(name: &str) -> Option<String> {
    std::fs::read_to_string(dir()?.join(name)).ok()
}

/// Written whole beside it and renamed over it: a reader never sees half a file, which it would read as none.
fn write(name: &str, text: &str) -> Result<(), String> {
    let dir = dir().ok_or(NO_HOME)?;
    std::fs::create_dir_all(&dir).map_err(|error| format!("{}: {error}", dir.display()))?;
    let path = dir.join(name);
    let staged = dir.join(format!("{name}.new"));
    std::fs::write(&staged, text)
        .map_err(|error| format!("could not write {}: {error}", staged.display()))?;
    std::fs::rename(&staged, &path)
        .map_err(|error| format!("could not write {}: {error}", path.display()))
}

fn remove(name: &str) -> Result<(), String> {
    let Some(path) = dir().map(|dir| dir.join(name)) else {
        return Ok(());
    };
    match std::fs::remove_file(&path) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
            Err(format!("could not remove {}: {error}", path.display()))
        }
        _ => Ok(()),
    }
}

const RECORD: &str = "engine.json";

/// `engine.json`, written by `ic engine install`.
///
/// It says two things, kept apart since 2026-10-09: how to reach our engine (`host`, `certPath`, `bin`, `distro`), and
/// whether this account's sandboxes RUN on it (`active`). Every `docker` that ic, the desktop app and the machine agent
/// spawn goes to our engine only while it is active; an installed engine that is not active is one a Docker Desktop PC
/// holds ready for `ic engine move`, and nothing else talks to it. A record written before the field existed came
/// from a PC whose sandboxes run on it, so a missing `active` reads as true.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EngineRecord {
    pub engine: String,
    pub host: String,
    #[serde(rename = "certPath")]
    pub cert_path: String,
    pub bin: String,
    pub version: String,
    #[serde(default = "yes")]
    pub active: bool,
    /// The WSL distro the engine runs in. Missing on records from before the name could be chosen: the default one.
    #[serde(default = "default_distro")]
    pub distro: String,
    /// The named pipe `ic engine relay` serves the engine on (`npipe:////./pipe/<distro>.<user>`, ic's engine/relay.blood),
    /// which every client uses while it is there and the TLS `host` otherwise. Missing until a start has run the relay.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pipe: Option<String>,
    /// The WSL distros this engine serves as their Docker (`ic engine wsl enable`, ic's engine/wsl_integration.blood).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub wsl: Vec<String>,
    /// The build of engined the engine runs, when it is one that follows ic's (`ic engine daemon engined`, ic's
    /// engine/mod.rs `follow_engined`). Missing on dockerd, and for a build handed in with `--from`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engined: Option<String>,
}

fn yes() -> bool {
    true
}

fn default_distro() -> String {
    DISTRO.to_string()
}

impl EngineRecord {
    pub fn load() -> Option<EngineRecord> {
        serde_json::from_str(&read(RECORD)?).ok()
    }

    pub fn save(&self) -> Result<(), String> {
        let text = serde_json::to_string(self)
            .map_err(|error| format!("could not write the engine record: {error}"))?;
        write(RECORD, &text)
    }

    pub fn remove_file() -> Result<(), String> {
        remove(RECORD)
    }

    pub fn is_ours(&self) -> bool {
        self.engine == "intentic"
    }

    /// Ours, and the engine this account's sandboxes run on.
    pub fn is_active(&self) -> bool {
        self.is_ours() && self.active
    }
}

/// When the engine runs (ic's engine/background.blood says what each means).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    Always,
    WhenOpen,
    Off,
}

impl Mode {
    /// The word `ic engine status --json` and `background.json` use.
    pub fn id(self) -> &'static str {
        match self {
            Mode::Always => "always",
            Mode::WhenOpen => "whenOpen",
            Mode::Off => "off",
        }
    }

    /// A word a person types or the app sends. Pure.
    pub fn parse(word: &str) -> Option<Mode> {
        match word.trim() {
            "always" => Some(Mode::Always),
            "whenOpen" | "when-open" | "open" => Some(Mode::WhenOpen),
            "off" => Some(Mode::Off),
            _ => None,
        }
    }

    /// How a person reads it.
    pub fn sentence(self) -> &'static str {
        match self {
            Mode::Always => "always: starts at sign-in and keeps your sandboxes reachable",
            Mode::WhenOpen => "when Intentic is open: starts with the app and stops when it quits",
            Mode::Off => "off: nothing runs until you turn it on",
        }
    }
}

const BACKGROUND: &str = "background.json";

#[derive(Debug, Serialize, Deserialize)]
struct Background {
    mode: Mode,
}

/// The mode this account chose, when it chose one. None is a PC that keeps doing what it did before the setting.
pub fn mode() -> Option<Mode> {
    serde_json::from_str::<Background>(&read(BACKGROUND)?)
        .ok()
        .map(|kept| kept.mode)
}

pub fn save_mode(mode: Mode) -> Result<(), String> {
    let text = serde_json::to_string(&Background { mode })
        .map_err(|error| format!("could not write the background setting: {error}"))?;
    write(BACKGROUND, &text)
}

/// Why the engine is held down.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HoldKind {
    /// A person stopped it (`ic engine stop`, Stop now), or a hold from before kinds: until a start.
    Stopped,
    /// The setting is `off`.
    Off,
    /// The app quit, or WSL was shut down under it, and the engine waits for the app's next start.
    Closed,
}

impl HoldKind {
    pub fn id(self) -> &'static str {
        match self {
            HoldKind::Stopped => "stopped",
            HoldKind::Off => "off",
            HoldKind::Closed => "closed",
        }
    }

    /// The held file's text: the kind's word, a colon, and why, for a person reading the file. A person's stop keeps
    /// the plain text holds have always had.
    fn text(self, why: &str) -> String {
        match self {
            HoldKind::Stopped => why.to_string(),
            HoldKind::Off | HoldKind::Closed => format!("{}: {why}", self.id()),
        }
    }

    /// The kind a held file's text says. Pure.
    fn of(text: &str) -> HoldKind {
        let first = text.trim_start();
        if first.starts_with("off:") {
            HoldKind::Off
        } else if first.starts_with("closed:") {
            HoldKind::Closed
        } else {
            HoldKind::Stopped
        }
    }
}

const HELD: &str = "held";

/// `held`: the engine was stopped on purpose (`ic engine stop`, `hold`, a move), so whatever keeps it running leaves it
/// down until `ic engine start`. Which kind of hold it is under, when it is held.
pub fn hold_kind() -> Option<HoldKind> {
    let path = dir()?.join(HELD);
    path.exists()
        .then(|| HoldKind::of(&std::fs::read_to_string(&path).unwrap_or_default()))
}

/// Held down as `kind`, for the reason `why`.
pub fn hold(kind: HoldKind, why: &str) -> Result<(), String> {
    write(HELD, &kind.text(why))
}

pub fn release() {
    let _ = remove(HELD);
}

const WEDGED: &str = "wedged";

/// `wedged`: the last start found the distro's keeper already running and its engine never answered, and when
/// (ic's engine/background.blood `start_over`, which decides what the next start does about it).
pub fn wedged_at() -> Option<u64> {
    read(WEDGED)?.trim().parse().ok()
}

pub fn note_wedged(now_ms: u64) {
    let _ = write(WEDGED, &now_ms.to_string());
}

pub fn forget_wedged() {
    let _ = remove(WEDGED);
}

/// The sandboxes moved between engines, and a move in progress (ic's engine/moves.blood keeps it).
pub const MOVES: &str = "moves.json";

/// A move between engines is running: every container is in somebody's hands, and nothing here starts or restarts one.
pub fn move_running(now_ms: u64) -> bool {
    read(MOVES).is_some_and(|journal| move_running_in(&journal, now_ms))
}

/// Pure: whether the journal `text` holds a move whose heartbeat is under [`STALE_HEARTBEAT_MS`] old at `now_ms`.
pub fn move_running_in(text: &str, now_ms: u64) -> bool {
    serde_json::from_str::<serde_json::Value>(text)
        .ok()
        .and_then(|journal| journal["moving"]["heartbeat"].as_u64())
        .is_some_and(|beat| now_ms.saturating_sub(beat) < STALE_HEARTBEAT_MS)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn record_round_trips_json() {
        let record = EngineRecord {
            engine: "intentic".to_string(),
            host: "tcp://127.0.0.1:2378".to_string(),
            cert_path: r"C:\Users\me\.intentic\engine\tls".to_string(),
            bin: r"C:\Users\me\.intentic\engine\bin".to_string(),
            version: "1.0.0".to_string(),
            active: false,
            distro: "intentic-engine".to_string(),
            pipe: Some("npipe:////./pipe/intentic-engine.me".to_string()),
            wsl: vec!["Ubuntu".to_string()],
            engined: Some("0.3.4-intentic.1".to_string()),
        };
        let json = serde_json::to_string(&record).unwrap();
        let back: EngineRecord = serde_json::from_str(&json).unwrap();
        assert_eq!(record, back);
        assert!(!back.is_active());
    }

    #[test]
    fn a_record_from_before_the_switch_is_active_on_the_default_distro() {
        let old = r#"{"engine":"intentic","host":"tcp://127.0.0.1:2378","certPath":"C:\\t","bin":"C:\\b","version":"1.0.0"}"#;
        let record: EngineRecord = serde_json::from_str(old).unwrap();
        assert!(record.active);
        assert!(record.is_active());
        assert_eq!(record.distro, "intentic-engine");
        // No relay has run yet: clients reach the TLS endpoint, and the record says no pipe when written back.
        assert_eq!(record.pipe, None);
        assert!(serde_json::to_value(&record).unwrap().get("pipe").is_none());
    }

    #[test]
    fn modes_read_the_words_people_and_the_app_use() {
        for mode in [Mode::Always, Mode::WhenOpen, Mode::Off] {
            assert_eq!(Mode::parse(mode.id()), Some(mode));
        }
        assert_eq!(Mode::parse("when-open"), Some(Mode::WhenOpen));
        assert_eq!(Mode::parse("sometimes"), None);
        assert_eq!(
            serde_json::to_string(&Background {
                mode: Mode::WhenOpen
            })
            .unwrap(),
            r#"{"mode":"whenOpen"}"#
        );
    }

    #[test]
    fn a_hold_says_its_kind_and_an_old_one_is_a_persons_stop() {
        assert_eq!(
            HoldKind::of("stopped by `ic engine stop`"),
            HoldKind::Stopped
        );
        assert_eq!(HoldKind::of("held by a move"), HoldKind::Stopped);
        for kind in [HoldKind::Off, HoldKind::Closed, HoldKind::Stopped] {
            assert_eq!(HoldKind::of(&kind.text("why")), kind);
        }
        assert_eq!(HoldKind::Off.text("set to off"), "off: set to off");
    }
}
