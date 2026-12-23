//! OUR OWN CONTAINER ENGINE (2026-10-09): on a Windows PC, sandboxes run on the open-source Docker engine in a small
#![cfg_attr(not(windows), allow(dead_code))]
//! WSL distro of ours (`intentic-engine`), which ic imports, starts and points every `docker` it runs at. Every setup
//! goes onto it, Docker Desktop installed or not (choice.rs, always since 2026-10-13). Sandboxes already on Docker
//! Desktop are carried across by the setup (`ic engine move`): until then the engine is installed beside it inactive,
//! and only the move switches the PC onto it.

pub mod background;
pub mod carry;
pub mod choice;
mod commands;
mod compact;
pub mod daemon;
mod disk;
pub(crate) mod disk_consumers;
pub mod host_disk;

/// What a process that is not root may still write on the intentic engine's disk, when this PC's sandboxes run on it
/// and its distro answers; None otherwise (another engine, a stopped distro, a reading that failed). The disk guards
/// (checks.rs `check_disk`, `ic sandbox fix`) ask this before the Windows drive: the sandboxes write here, not to C:.
pub fn engine_disk_available() -> Option<u64> {
    match disk::look() {
        disk::Seen::Measured(reading) => Some(reading.available_bytes),
        _ => None,
    }
}
pub(crate) mod fetch;
mod in_order;
mod install_plan;
pub mod leave;
pub mod moves;
mod paths;
mod pins;
pub mod screen;
#[cfg(windows)]
mod wsl;
pub(crate) mod wsl_errors;

#[cfg(windows)]
mod relay;
mod release;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
mod wsl_integration;

use intentic_ic_client::engine::{self as kept, EngineRecord, HoldKind, Mode, DISTRO};

pub use compact::Args as CompactArgs;
/// What a docker prune says it reclaimed; tidy's build cache step reads its prune by the same rule.
pub use disk::reclaimed as prune_reclaimed;
pub use disk::DiskArgs;
pub use disk::Level as DiskLevel;
pub use fetch::sweep as sweep_cache;
pub use moves::CopyArgs;
#[cfg(windows)]
pub use wsl::skip_welcome as skip_wsl_welcome;

/// The distro a new install imports: `IC_ENGINE_DISTRO` names another one for a test or CI engine that must never
/// touch a real one; an installed engine's own name is in its record.
pub fn install_distro() -> String {
    std::env::var("IC_ENGINE_DISTRO")
        .ok()
        .map(|name| name.trim().to_string())
        .filter(|name| {
            !name.is_empty()
                && name
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
        })
        .unwrap_or_else(|| DISTRO.to_string())
}

/// Which container engine a PC's sandboxes run on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    DockerDesktop,
    Intentic,
    Native,
}

impl Kind {
    pub fn id(self) -> &'static str {
        match self {
            Kind::DockerDesktop => "dockerDesktop",
            Kind::Intentic => "intentic",
            Kind::Native => "native",
        }
    }

    pub fn parse(id: &str) -> Option<Kind> {
        match id {
            "dockerDesktop" | "docker-desktop" => Some(Kind::DockerDesktop),
            "intentic" => Some(Kind::Intentic),
            "native" => Some(Kind::Native),
            _ => None,
        }
    }

    /// How a person reads it.
    pub fn name(self) -> &'static str {
        match self {
            Kind::DockerDesktop => "Docker Desktop",
            Kind::Intentic => "the intentic engine",
            Kind::Native => "this system's Docker",
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Status {
    pub installed: bool,
    pub running: bool,
    pub version: Option<String>,
    /// This account's sandboxes run on it (the record's switch).
    pub active: bool,
    /// Stopped on purpose: nothing restarts it until `ic engine start`.
    pub held: bool,
    pub distro: String,
    /// The network the running engine's dockerd is in, as its keeper wrote it: `isolated` (a namespace of its own, the
    /// way it runs since 2026-10-10) or `shared` (WSL's, the fallback). None when it is not running.
    pub network: Option<String>,
    /// The engine's disk went read-only under it: dockerd still answers, and nothing in any sandbox can write.
    pub disk_read_only: bool,
    /// The daemon it runs (daemon.rs `Daemon::id`). None when it is not running.
    pub daemon: Option<&'static str>,
    /// The named pipe the relay serves the engine on (engine/relay.rs), when it is there now: docker reaches the
    /// engine through it, and over TLS on TCP without it.
    pub pipe: Option<String>,
    /// When the engine runs (ic-client's engine.rs `Mode::id`), on a PC with our engine.
    pub mode: Option<&'static str>,
    /// Which kind of hold keeps it down (ic-client's engine.rs `HoldKind::id`), when one does.
    pub hold: Option<&'static str>,
    /// What starts it at sign-in (`app`, `engine` or `none`) and whether Startup apps switched that off. Read only for
    /// `ic engine status --json`: it costs a few `reg.exe`.
    pub sign_in: Option<(&'static str, bool)>,
}

/// The engine a setup on this device puts sandboxes on (choice.rs has the rules): ours on Windows, unless `IC_ENGINE`
/// says otherwise.
pub fn choose(docker_desktop_installed: bool) -> Kind {
    if !cfg!(windows) {
        return Kind::Native;
    }
    choice::for_new_setup(&choice_facts(docker_desktop_installed))
}

/// Whether a setup here has this side's sandboxes to carry across from Docker Desktop before the PC switches to our
/// engine (choice.rs `move_first`). While it does, installing the engine leaves it inactive: the move switches the PC.
pub fn move_first() -> bool {
    if !cfg!(windows) {
        return false;
    }
    let facts = choice_facts(commands::docker_desktop_installed());
    choice::move_first(&facts, choice::for_new_setup(&facts), in_use())
}

/// What the choice is made from, read off this device: `IC_ENGINE`, the saved preference, the engines installed, and
/// whether this side of it already keeps sandboxes (a record of ic's per sandbox, `~/.intentic/sandbox-<slug>.channel`).
pub fn choice_facts(docker_desktop_installed: bool) -> choice::Facts {
    choice::Facts {
        forced: match std::env::var("IC_ENGINE").ok().as_deref() {
            Some("docker-desktop") => Some(Kind::DockerDesktop),
            Some("intentic") => Some(Kind::Intentic),
            _ => None,
        },
        preferred: preferred(),
        docker_desktop: docker_desktop_installed,
        own_engine: own_engine_installed(),
        sandboxes_here: sandboxes_recorded(),
        gpu: false,
    }
}

/// The engine a container made now runs on, as the sandbox is told it (`HOST_ENGINE`, beside HOST_ENV): the one this
/// process's `docker` reaches, which during a move is the engine being moved onto. `dockerDesktop`, `intentic`,
/// `own` (Rancher Desktop), `native` (Docker on Linux or macOS).
pub fn stamp() -> &'static str {
    if crate::docker::intentic_engine_in_use() {
        return Kind::Intentic.id();
    }
    if !cfg!(windows) {
        return Kind::Native.id();
    }
    if !commands::docker_desktop_installed() && own_engine_installed() {
        return "own";
    }
    Kind::DockerDesktop.id()
}

/// The options every sandbox's and runner's run line gets from this side, beside its labels (connect.rs `stamped_run`,
/// recreate.rs `stamp_args`, runner.rs `up`): the engine it runs on (`HOST_ENGINE`), its own slug as this computer names
/// it (`HOST_SANDBOX_SLUG`: how a sandbox finds itself in the host's reserve file, reserve.json beside the hints), and on
/// Windows, and in a WSL distro its engine serves, the read-only mount of the host hint folder (host_disk.rs). Stamped afresh on every run, never replayed: a
/// move between engines or computers is a recreate, and the sandbox then runs on the other one.
pub fn run_stamps(slug: &str) -> Vec<String> {
    let mut args = vec![
        "-e".to_string(),
        format!("HOST_ENGINE={}", stamp()),
        "-e".to_string(),
        format!("HOST_SANDBOX_SLUG={slug}"),
    ];
    args.extend(host_disk::mount_args());
    args
}

/// Whether the engine this device's sandboxes run on is the person's own to keep running (choice.rs `bring_your_own`):
/// Docker Desktop or Rancher Desktop, for as long as they are still on it. Intentic then checks it and repairs nothing
/// of it.
pub fn bring_your_own() -> bool {
    if !cfg!(windows) {
        return false;
    }
    choice::bring_your_own(in_use())
}

/// Whether the move onto our engine is to be put in front of the person now (choice.rs `offer_move`): read off this device,
/// GPU sandboxes included, so an update can say it.
pub fn move_offered() -> bool {
    if !cfg!(windows) {
        return false;
    }
    let mut facts = choice_facts(commands::docker_desktop_installed());
    facts.gpu = commands::gpu_in_use();
    choice::offer_move(&facts, in_use())
}

/// The preference the desktop app saved (`ic engine prefer`): `~/.intentic/engine/preference.json`.
pub fn preferred() -> Option<Kind> {
    let text = std::fs::read_to_string(paths::preference_path()?).ok()?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    Kind::parse(value["engine"].as_str()?)
}

pub fn set_preferred(kind: Kind) -> Result<(), String> {
    let path = paths::preference_path().ok_or("could not find this account's home folder.")?;
    if let Some(parent) = path.parent() {
        paths::ensure_dir(parent)?;
    }
    let text =
        serde_json::json!({ "engine": kind.id(), "at": crate::sandbox::now_ms() }).to_string();
    std::fs::write(&path, text).map_err(|error| format!("{}: {error}", path.display()))
}

/// Rancher Desktop, the other engine people install on Windows for themselves: its own WSL distros and its own
/// `docker` pipe, which ic uses as it uses Docker Desktop's, and never installs or repairs.
fn own_engine_installed() -> bool {
    if !cfg!(windows) {
        return false;
    }
    let mut places = Vec::new();
    if let Some(dir) = std::env::var_os("ProgramFiles") {
        places.push(
            std::path::PathBuf::from(dir)
                .join("Rancher Desktop")
                .join("Rancher Desktop.exe"),
        );
    }
    if let Some(dir) = std::env::var_os("LOCALAPPDATA") {
        places.push(
            std::path::PathBuf::from(dir)
                .join("Programs")
                .join("Rancher Desktop")
                .join("Rancher Desktop.exe"),
        );
    }
    places.iter().any(|place| place.exists())
}

/// This side of the PC keeps sandboxes: ic's record of one is there.
fn sandboxes_recorded() -> bool {
    std::fs::read_dir(crate::logfile::intentic_home())
        .map(|entries| {
            entries.flatten().any(|entry| {
                let name = entry.file_name().to_string_lossy().into_owned();
                name.starts_with("sandbox-") && name.ends_with(".channel")
            })
        })
        .unwrap_or(false)
}

/// The engine this account's sandboxes run on NOW, which every `docker` ic spawns is pointed at: ours when its record
/// is active, else whatever `docker` reaches by itself (Docker Desktop on Windows).
pub fn in_use() -> Kind {
    if !cfg!(windows) {
        return Kind::Native;
    }
    if EngineRecord::load().is_some_and(|record| record.is_active()) {
        Kind::Intentic
    } else {
        Kind::DockerDesktop
    }
}

pub fn status() -> Status {
    #[cfg(windows)]
    {
        windows::status()
    }
    #[cfg(not(windows))]
    {
        Status::default()
    }
}

/// True when the engine payload is on disk and the distro is registered — `ic engine fetch` prints `ready`.
pub fn prefetch_already_done() -> bool {
    #[cfg(windows)]
    {
        let Some(record) = EngineRecord::load() else {
            return false;
        };
        wsl::distro_installed(&record.distro)
    }
    #[cfg(not(windows))]
    {
        false
    }
}

pub fn download_bytes() -> u64 {
    #[cfg(windows)]
    {
        windows::download_bytes()
    }
    #[cfg(not(windows))]
    {
        0
    }
}

pub fn fetch(progress: &mut dyn FnMut(u64, u64)) -> Result<(), String> {
    #[cfg(windows)]
    {
        windows::fetch(progress)
    }
    #[cfg(not(windows))]
    {
        let _ = progress;
        Ok(())
    }
}

/// Install (or repair) the engine. `activate`: this account's sandboxes run on it once it is in — a fresh PC's setup;
/// a Docker Desktop PC installs it inactive, ready for `ic engine move`.
pub fn install(progress: &mut dyn FnMut(&str, Option<u64>), activate: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        windows::install(progress, activate)
    }
    #[cfg(not(windows))]
    {
        let _ = (progress, activate);
        Err("the intentic engine is installed only on Windows.".to_string())
    }
}

pub fn start() -> Result<(), String> {
    #[cfg(windows)]
    {
        windows::start()
    }
    #[cfg(not(windows))]
    {
        Ok(())
    }
}

/// `ic engine wsl [enable|disable] <distro>`: this engine as a WSL distro's Docker (engine/wsl_integration.rs).
pub fn wsl(action: Option<&str>, distro: Option<&str>) -> Result<(), String> {
    #[cfg(windows)]
    {
        match (action, distro) {
            (Some("enable"), Some(distro)) => wsl_integration::enable(distro),
            (Some("disable"), Some(distro)) => wsl_integration::disable(distro),
            (None, _) => wsl_integration::list(),
            _ => Err("usage: ic engine wsl [enable|disable <distro>]".to_string()),
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (action, distro);
        Err("WSL integration is set up from Windows: ic engine wsl enable <distro>".to_string())
    }
}

/// `ic engine relay`: the engine's named pipe (engine/relay.rs). Windows only.
pub fn relay() -> Result<(), String> {
    #[cfg(windows)]
    {
        windows::relay()
    }
    #[cfg(not(windows))]
    {
        Err("the engine's named pipe exists only on Windows.".to_string())
    }
}

/// A background start: the sign-in start, or (`app`) the desktop app open on this PC (background.rs `quiet_start`).
pub fn start_quiet(app: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        windows::start_quiet(app)
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Ok(())
    }
}

/// The engine down until the desktop app's next start (`HoldKind::Closed`).
pub fn stop_until_app_opens() -> Result<(), String> {
    #[cfg(windows)]
    {
        windows::stop_until_app_opens()
    }
    #[cfg(not(windows))]
    {
        Ok(())
    }
}

/// When the engine runs. Windows only: elsewhere sandboxes run on this system's own Docker, which is not ours to start.
pub fn mode() -> Option<Mode> {
    #[cfg(windows)]
    {
        Some(windows::mode())
    }
    #[cfg(not(windows))]
    {
        None
    }
}

pub fn set_mode(mode: Mode) -> Result<(), String> {
    #[cfg(windows)]
    {
        windows::set_mode(mode)
    }
    #[cfg(not(windows))]
    {
        let _ = mode;
        Err("when the engine runs is set on Windows, where Intentic runs its own engine; here sandboxes run on this system's Docker.".to_string())
    }
}

/// What starts the engine at sign-in, and whether Startup apps switched it off (windows.rs `sign_in`).
pub fn sign_in() -> Option<(&'static str, bool)> {
    #[cfg(windows)]
    {
        Some(windows::sign_in())
    }
    #[cfg(not(windows))]
    {
        None
    }
}

pub fn stop() -> Result<(), String> {
    #[cfg(windows)]
    {
        windows::stop()
    }
    #[cfg(not(windows))]
    {
        Ok(())
    }
}

/// Stop, then start, with no hold in between: an engine that is up and does not answer.
pub fn restart() -> Result<(), String> {
    #[cfg(windows)]
    {
        windows::restart()
    }
    #[cfg(not(windows))]
    {
        Ok(())
    }
}

/// A background restart (`ic engine restart --quiet [--app]`, windows.rs `restart_quiet`): the desktop app's, for an
/// engine whose keeper is wedged.
pub fn restart_quiet(app: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        windows::restart_quiet(app)
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Ok(())
    }
}

/// Restart normally, optionally consenting to the machine-wide WSL shutdown used to repair a broken engine VHDX
/// attachment. Non-Windows builds retain the existing no-op behavior unless that Windows-only repair is requested.
pub fn restart_with_wsl(consent: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        windows::restart_with_wsl(consent)
    }
    #[cfg(not(windows))]
    {
        if consent {
            Err("`ic engine restart --wsl` is available only on Windows.".to_string())
        } else {
            restart()
        }
    }
}

/// Stop with every container ended by dockerd first (windows.rs `stop_in_order`).
#[cfg(windows)]
pub fn stop_in_order() -> Result<(), String> {
    windows::stop_in_order()
}

pub fn hold() -> Result<(), String> {
    #[cfg(windows)]
    {
        windows::hold()
    }
    #[cfg(not(windows))]
    {
        stop()
    }
}

/// Stop the engine and hold it down, saying why: an engine no sandbox runs on gives its memory back.
pub fn rest(reason: &str) -> Result<(), String> {
    kept::hold(HoldKind::Stopped, reason)?;
    #[cfg(windows)]
    {
        windows::terminate()
    }
    #[cfg(not(windows))]
    {
        Ok(())
    }
}

pub fn update() -> Result<(), String> {
    #[cfg(windows)]
    {
        windows::update()
    }
    #[cfg(not(windows))]
    {
        Err("the intentic engine is updated only on Windows.".to_string())
    }
}

#[cfg(not(windows))]
const DAEMON_IS_WINDOWS_ONLY: &str =
    "the engine's daemon is chosen on Windows, where Intentic runs its own engine.";

pub fn daemon() -> Result<daemon::Chosen, String> {
    #[cfg(windows)]
    {
        windows::daemon()
    }
    #[cfg(not(windows))]
    {
        Err(DAEMON_IS_WINDOWS_ONLY.to_string())
    }
}

pub fn set_daemon(next: daemon::Daemon, build: Option<&std::path::Path>) -> Result<(), String> {
    #[cfg(windows)]
    {
        windows::set_daemon(next, build)
    }
    #[cfg(not(windows))]
    {
        let _ = (next, build);
        Err(DAEMON_IS_WINDOWS_ONLY.to_string())
    }
}

/// A build of engined put into the engine's distro. What runs keeps running what it runs.
pub fn install_engined(build: &std::path::Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        windows::put_engined(build)
    }
    #[cfg(not(windows))]
    {
        let _ = build;
        Err(DAEMON_IS_WINDOWS_ONLY.to_string())
    }
}

/// Whether the engine's engined follows this ic's own: `ic engine update`, and a start after ic is updated, then put the
/// build in that this ic goes with. One handed in with `--from` stays until another is asked for.
pub fn follow_engined(on: bool) -> Result<(), String> {
    let mut record =
        EngineRecord::load().ok_or("the intentic engine is not installed on this device.")?;
    record.engined = on.then(|| pins::ENGINED_VERSION.to_string());
    record.save()
}

/// Nothing runs on it but what this ic started there: a daemon's own few seconds, with room for a busy disk.
const BESIDE_ENDS_WITHIN: std::time::Duration = std::time::Duration::from_secs(90);

/// The daemon the engine does not run, up beside the one it does for as long as this is held (rootfs/side).
pub struct Beside {
    target: crate::docker::Target,
    child: std::process::Child,
}

impl Beside {
    #[cfg_attr(not(windows), allow(dead_code))]
    fn new(target: crate::docker::Target, child: std::process::Child) -> Beside {
        Beside { target, child }
    }

    pub fn target(&self) -> &crate::docker::Target {
        &self.target
    }

    pub fn end(self) {}
}

impl Drop for Beside {
    /// Its stdin closing ends it, in order; it is waited for, since the engine may change to it next.
    fn drop(&mut self) {
        drop(self.child.stdin.take());
        if !matches!(
            intentic_bounded::wait_within(&mut self.child, BESIDE_ENDS_WITHIN),
            Ok(Some(_))
        ) {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

pub fn beside(daemon: daemon::Daemon) -> Result<Beside, String> {
    #[cfg(windows)]
    {
        windows::beside(daemon)
    }
    #[cfg(not(windows))]
    {
        let _ = daemon;
        Err(DAEMON_IS_WINDOWS_ONLY.to_string())
    }
}

/// The engine's disk: the bytes that can still be written (in the distro, and on the Windows drive under it, whichever is
/// less), and whether two files can share blocks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EngineDisk {
    pub free: u64,
    pub shares_blocks: bool,
}

pub fn engine_disk() -> Result<EngineDisk, String> {
    #[cfg(windows)]
    {
        windows::engine_disk()
    }
    #[cfg(not(windows))]
    {
        Err(DAEMON_IS_WINDOWS_ONLY.to_string())
    }
}

pub fn remove(yes: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        windows::remove(yes)
    }
    #[cfg(not(windows))]
    {
        let _ = yes;
        Ok(())
    }
}

/// Switch this account's sandboxes onto our engine, or off it (`ic engine move` does, once they are across).
pub fn set_active(on: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        windows::set_active(on)
    }
    #[cfg(not(windows))]
    {
        let _ = on;
        Err("the intentic engine runs only on Windows.".to_string())
    }
}

/// How to reach our engine whether or not it is active: what a move talks to on the far side.
pub fn reach() -> Option<crate::docker::EngineEnv> {
    #[cfg(windows)]
    {
        windows::reach()
    }
    #[cfg(not(windows))]
    {
        None
    }
}

/// Whatever the active engine's CLI still lacks to build an image (our engine's buildx on Windows), installed before a
/// build; nothing elsewhere.
pub fn ensure_build_tools() -> Result<(), String> {
    #[cfg(windows)]
    {
        windows::ensure_build_tools()
    }
    #[cfg(not(windows))]
    {
        Ok(())
    }
}

static ADOPTED: std::sync::Once = std::sync::Once::new();

/// Point this process's `docker` spawns at our engine when this account's sandboxes run on it.
pub fn adopt() {
    ADOPTED.call_once(|| {
        #[cfg(windows)]
        windows::adopt_env();
    });
}

/// The engine adopted again, from nothing, as a fresh `ic` would: `ic serve` lives across an engine's install, move or
/// removal, and each request it answers reads the engine record as it is then.
pub fn readopt() {
    adopt();
    #[cfg(windows)]
    {
        crate::docker::set_intentic_engine(None);
        windows::adopt_env();
    }
}

pub use commands::{
    default_action, docker_desktop_installed, run_compact, run_copy, run_daemon, run_disk,
    run_fetch, run_hold, run_install, run_mode, run_prefer, run_relay, run_remove, run_restart,
    run_start, run_status, run_stop, run_stop_until_app_opens, run_update, run_wsl,
};
