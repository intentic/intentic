use std::io::{IsTerminal, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use intentic_ic_client::engine::{self as kept, EngineRecord, HoldKind, Mode, DISTRO};

use super::background;
use super::daemon::{Chosen, Daemon};
use super::fetch::{self, FetchOutcome};
use super::in_order;
use super::install_plan::{self, InstallFacts, InstallStep};
use super::paths;
use super::pins;
use super::wsl;
use super::{Kind, Status};
use crate::docker::{self, EngineEnv};
use crate::ui;

const START_WAIT: Duration = Duration::from_secs(120);

/// The keeper the distro runs (`dockerd` and what it needs first), written into the distro before every start, so a fix
/// to it reaches every installed engine with the next ic rather than with a new rootfs download.
const KEEPER: &str = include_str!("../../engine/rootfs/intentic-engine");
const KEEPER_PATH: &str = "/usr/local/bin/intentic-engine";
/// What a removal runs first: dockerd's bridges, routes and rules out of WSL's shared network namespace.
const TEARDOWN: &str = include_str!("../../engine/rootfs/teardown");
/// Runs the daemon the engine does not run, beside the one it does (carry.rs).
const SIDE: &str = include_str!("../../engine/rootfs/side");
const SIDE_PATH: &str = "/usr/local/bin/intentic-engine-side";
const TEARDOWN_PATH: &str = "/usr/local/bin/intentic-engine-teardown";

/// The distro this account's engine runs in: the record's, else the one a new install would import.
fn distro() -> String {
    EngineRecord::load()
        .map(|record| record.distro)
        .unwrap_or_else(super::install_distro)
}

pub fn status() -> Status {
    let record = EngineRecord::load();
    let distro = record
        .as_ref()
        .map(|record| record.distro.clone())
        .unwrap_or_else(super::install_distro);
    let installed = wsl::distro_installed(&distro);
    let version = record.as_ref().map(|record| record.version.clone());
    let running = record
        .as_ref()
        .filter(|record| record.is_ours())
        .is_some_and(engine_answers);
    let notes = if running {
        keeper_notes_of(&distro)
    } else {
        in_order::KeeperNotes::default()
    };
    let pipe = record
        .as_ref()
        .and_then(|record| record.pipe.clone())
        .filter(|pipe| {
            intentic_docker_host::engine_pipe::path_of(pipe)
                .is_some_and(|path| intentic_docker_host::engine_pipe::present(&path))
        });
    Status {
        installed,
        running,
        version,
        active: record.as_ref().is_some_and(EngineRecord::is_active),
        held: kept::hold_kind().is_some(),
        distro,
        network: notes.network,
        disk_read_only: notes.disk_read_only,
        // A keeper that says nothing of it runs dockerd, the only one it knew.
        daemon: running.then(|| notes.daemon.unwrap_or(Daemon::Dockerd).id()),
        pipe,
        mode: record.is_some().then(|| mode().id()),
        hold: kept::hold_kind().map(HoldKind::id),
        sign_in: None,
    }
}

/// What the keeper wrote about its daemon, the network that runs in, and a disk that can only be read (in_order.rs
/// `keeper_notes`).
fn keeper_notes_of(distro: &str) -> in_order::KeeperNotes {
    // `cat` ends with 1 when one of the files is missing, which the second almost always is.
    wsl::run_wsl(
        &[
            "-d",
            distro,
            "-u",
            "root",
            "--exec",
            "cat",
            "/run/intentic-engine/network",
            "/run/intentic-engine/read-only",
            "/run/intentic-engine/daemon",
        ],
        Duration::from_secs(15),
    )
    .map(|(_, said, _)| in_order::keeper_notes(&said))
    .unwrap_or_default()
}

pub fn download_bytes() -> u64 {
    let Some(dir) = paths::cache_dir() else {
        return pins::prefetch_total_bytes();
    };
    let mut need = 0u64;
    if !dir.join(pins::TARBALL_NAME).exists() {
        need += pins::DISTRO_TARBALL_BYTES;
    }
    if !dir.join(pins::cli_zip_name()).exists() {
        need += pins::DOCKER_CLI_ZIP_BYTES;
    }
    need
}

pub fn fetch(progress: &mut dyn FnMut(u64, u64)) -> Result<(), String> {
    if !wanted_here() {
        return Ok(());
    }
    if wsl::distro_installed(&distro()) && EngineRecord::load().is_some() {
        return Ok(());
    }
    match fetch::fetch_all(progress)? {
        FetchOutcome::Complete => Ok(()),
        FetchOutcome::HeldByAnother => fetch::wait_for_other(progress),
    }
}

/// `activate`: whether this account's sandboxes run on the engine once it is in. A fresh PC's setup activates it; a
/// Docker Desktop PC installs it inactive, and `ic engine move` activates it once the sandboxes are across.
pub fn install(progress: &mut dyn FnMut(&str, Option<u64>), activate: bool) -> Result<(), String> {
    progress("Fetching the engine…", Some(0));
    match fetch::fetch_all(&mut |done, total| {
        progress("Fetching the engine…", Some(pct(done, total)))
    })? {
        FetchOutcome::Complete => {}
        FetchOutcome::HeldByAnother => fetch::wait_for_other(&mut |done, total| {
            progress("Fetching the engine…", Some(pct(done, total)))
        })?,
    }
    let existing = EngineRecord::load().filter(EngineRecord::is_ours);
    let distro = existing
        .as_ref()
        .map(|record| record.distro.clone())
        .unwrap_or_else(super::install_distro);
    let facts = gather_install_facts(&distro)?;
    let steps = install_plan::install_steps(&facts);
    let mut chosen_port = existing.as_ref().map(|record| port_from_host(&record.host));
    // An engine already active stays active: installing again repairs, it never takes a PC's sandboxes away from it.
    let activate = activate || existing.as_ref().is_some_and(|record| record.active);
    for step in steps {
        match step {
            InstallStep::ImportDistro => {
                progress("Importing the WSL distro…", Some(15));
                import_distro(&distro)?;
            }
            InstallStep::GenerateTls => {
                progress("Generating TLS…", Some(40));
                if chosen_port.is_none() {
                    chosen_port = Some(pick_port()?);
                }
                generate_tls(&distro)?;
            }
            InstallStep::InstallCli => {
                progress("Installing the docker CLI…", Some(70));
                install_cli()?;
            }
            InstallStep::InstallBuildx => {
                progress("Installing docker buildx…", Some(75));
                ensure_buildx()?;
            }
            InstallStep::WriteRecord => {
                let port = match chosen_port {
                    Some(port) => port,
                    None => pick_port()?,
                };
                let record = write_record(port, activate, &distro)?;
                if record.is_active() {
                    sync_docker_env(&record);
                }
            }
            InstallStep::RegisterAutostart => register_autostart(&distro)?,
            InstallStep::StartEngine => {
                progress("Starting the engine…", Some(90));
                start()?;
                progress("Engine is running.", Some(100));
            }
        }
    }
    Ok(())
}

pub fn start() -> Result<(), String> {
    start_internal(false)
}

/// The sign-in start (the Run key) and every background one: an engine nobody's sandboxes run on stays down rather than
/// holding memory, one stopped on purpose stays stopped, and the background setting decides the rest (background.rs
/// `quiet_start`). `app`: the desktop app asks, open on this PC, which is what `whenOpen` waits for and what lifts the
/// hold its own quit left.
pub fn start_quiet(app: bool) -> Result<(), String> {
    background_start(app, false)
}

/// `ic engine restart --quiet [--app]`: the desktop app's keeper after a start that found the distro's keeper already
/// running and its engine not answering ([`not_answering`]), where another plain start only finds that keeper again
/// (2026-12-13: one PC's engine stayed down 8 hours that way). The distro is ended first, under the same rules as a
/// background start, and an engine that answers by now is left running.
pub fn restart_quiet(app: bool) -> Result<(), String> {
    background_start(app, true)
}

fn background_start(app: bool, over: bool) -> Result<(), String> {
    let Some(record) = EngineRecord::load() else {
        return Ok(());
    };
    // Wanted when this account's sandboxes run on it, or when a WSL distro uses it as its Docker
    // (engine/wsl_integration.rs), whichever engine the Windows side's sandboxes are on.
    let wanted = record.is_active() || (record.is_ours() && !record.wsl.is_empty());
    if !wanted {
        return Ok(());
    }
    match background::quiet_start(mode(), kept::hold_kind(), app) {
        background::QuietStart::Skip => {
            // A sign-in entry a mode no longer wants goes now, so it does not start this again at the next sign-in.
            reconcile_sign_in(&record.distro);
            Ok(())
        }
        background::QuietStart::Start { lift_closed } => {
            if lift_closed {
                kept::release();
            }
            if over && !engine_answers(&record) {
                terminate()?;
                std::thread::sleep(Duration::from_secs(2));
            }
            start_internal(true)
        }
    }
}

fn start_internal(quiet: bool) -> Result<(), String> {
    let mut record =
        EngineRecord::load().ok_or("the intentic engine is not installed on this device.")?;
    if !record.is_ours() {
        return Err("this account's engine record is not intentic's.".to_string());
    }
    // A start asked for is the end of any hold.
    kept::release();
    reconcile_sign_in(&record.distro);
    if engine_answers(&record) {
        keep_relay(&mut record, quiet);
        super::wsl_integration::apply_all(&record, quiet);
        return Ok(());
    }
    if !quiet {
        ui::detail("starting the intentic engine");
    }
    // Before anything below boots the distro, while its disk can still be changed.
    if let Err(problem) = keep_disk_dense(&record.distro) {
        ui::note(&format!(
            "the engine's disk stays sparse for now ({problem}); starting it as it is."
        ));
    }
    // An engine from an older ic is brought up to this one's docker as it starts: it is down already, so nothing that
    // runs on it is interrupted for it. One that cannot be (offline) starts as it is, and is tried again next time.
    if record.version != pins::ENGINE_VERSION {
        if !quiet {
            ui::detail(&format!(
                "updating the engine from {} to {} (docker {})",
                record.version,
                pins::ENGINE_VERSION,
                pins::DOCKER_CLI_VERSION
            ));
        }
        let _ = terminate();
        if let Err(problem) = upgrade_in_place(&mut record) {
            ui::note(&format!(
                "the engine was not updated ({problem}); starting the docker it has."
            ));
        }
    } else if engined_is_behind(&record) {
        if !quiet {
            ui::detail(&format!("updating engined to {}", pins::ENGINED_VERSION));
        }
        if let Err(problem) = renew_engined(&mut record) {
            ui::note(&format!(
                "engined was not updated ({problem}); starting the one it has."
            ));
        }
    }
    if let Err(problem) = write_into_distro(&record.distro, KEEPER_PATH, KEEPER) {
        // The rootfs carries a keeper of its own: an older one, but one that runs.
        ui::note(&format!(
            "could not refresh the engine's keeper ({problem}); starting the one it has."
        ));
    }
    let mut keeper = spawn_keeper(&record.distro, port_from_host(&record.host))?;
    if let Err(problem) = wait_for_engine(&record, START_WAIT, &mut keeper) {
        if super::wsl_errors::broken_disk_attachment(&problem) {
            return Err(attachment_recovery_message(&problem));
        }
        return Err(problem);
    }
    keep_relay(&mut record, quiet);
    super::wsl_integration::apply_all(&record, quiet);
    Ok(())
}

/// The engine's named pipe (engine/relay.rs) served by this ic's relay, and the record naming it; then every `docker`
/// of this run pointed the way the record now says. A relay that will not run costs speed, never the start: clients
/// reach the TLS endpoint without it.
fn keep_relay(record: &mut EngineRecord, quiet: bool) {
    if let Err(problem) = super::relay::ensure(record) {
        if !quiet {
            ui::note(&format!("the engine's named pipe is not up ({problem}); docker reaches it over TCP meanwhile."));
        }
    }
    if record.is_active() {
        sync_docker_env(record);
    }
}

/// The engine down, and held down: nothing that keeps it running (the desktop app, the machine agent's repairs, the
/// sign-in start) brings it back until `ic engine start`.
pub fn stop() -> Result<(), String> {
    kept::hold(HoldKind::Stopped, "stopped by `ic engine stop`")?;
    super::relay::stop();
    terminate()
}

/// How long the engine has to end in order before it is ended anyway: each sandbox's own stop (30 seconds, its
/// `--stop-timeout`) and dockerd's few after the last.
const IN_ORDER_LIMIT: Duration = Duration::from_secs(90);

/// Stop, with every container ended by dockerd first, for a stop somebody planned (`ic engine compact`).
pub fn stop_in_order() -> Result<(), String> {
    kept::hold(HoldKind::Stopped, "stopped by `ic engine compact`")?;
    super::relay::stop();
    end_in_order()
}

/// The distro stopped, every container in it ended by dockerd first. `wsl --terminate` on its own ends the distro's
/// processes where they stand: a sandbox gets no SIGTERM, so its daemon writes nothing down and its next boot reads a
/// crash. An engine that will not end in time is terminated as a plain stop does it.
fn end_in_order() -> Result<(), String> {
    let distro = distro();
    let _ = wsl::run_wsl(
        &[
            "-d",
            &distro,
            "-u",
            "root",
            "--exec",
            "sh",
            "-c",
            in_order::END_IN_ORDER,
        ],
        IN_ORDER_LIMIT,
    );
    terminate()
}

pub fn hold() -> Result<(), String> {
    kept::hold(HoldKind::Stopped, "held by `ic engine hold`")?;
    super::relay::stop();
    terminate()
}

/// The engine down until the app's next start (`ic engine stop --until-app-opens`): what the app does as it quits in
/// `whenOpen`, or when the person quitting chose to stop everything. The app's next `start --quiet --app` lifts it;
/// the sign-in start and the agent's repairs leave it. A person's own stop or the `off` setting stays as it is.
pub fn stop_until_app_opens() -> Result<(), String> {
    if matches!(kept::hold_kind(), Some(HoldKind::Stopped | HoldKind::Off)) {
        return Ok(());
    }
    kept::hold(
        HoldKind::Closed,
        "stopped as the Intentic app closed; its next start starts it again",
    )?;
    super::relay::stop();
    terminate()
}

/// The background setting: the one chosen, else what this PC did before there was one (written down then, so it is
/// read the same way from then on).
pub fn mode() -> Mode {
    if let Some(mode) = kept::mode() {
        return mode;
    }
    let distro = distro();
    let inferred = background::inferred(
        run_value_registered(&autostart_value(&distro))
            || (distro == DISTRO && run_value_registered(APP_RUN_VALUE)),
    );
    // Written only once there is an engine to have a setting: a PC without one infers again when it gets one.
    if EngineRecord::load().is_some() {
        let _ = kept::save_mode(inferred);
    }
    inferred
}

/// `ic engine mode <mode>`: the setting written, then carried out. `off` stops the engine and holds it; `always` lifts
/// any hold, puts back the sign-in start (switching it on again in Startup apps when the person had switched it off
/// there, since choosing `always` is asking for it) and starts the engine; `whenOpen` lifts any hold and starts nothing,
/// since the app it waits for starts it.
pub fn set_mode(mode: Mode) -> Result<(), String> {
    kept::save_mode(mode)?;
    let distro = distro();
    match mode {
        Mode::Off => {
            kept::hold(
                HoldKind::Off,
                "Intentic is set to Off on this computer (ic engine mode)",
            )?;
            super::relay::stop();
            reconcile_sign_in(&distro);
            terminate()
        }
        Mode::WhenOpen => {
            kept::release();
            reconcile_sign_in(&distro);
            Ok(())
        }
        Mode::Always => {
            kept::release();
            // Whichever entry starts it (ours, or the app's), switched back on in Startup apps.
            let mut entries = vec![autostart_value(&distro)];
            if distro == DISTRO {
                entries.push(APP_RUN_VALUE.to_string());
            }
            for value in &entries {
                let _ = docker::run_bounded(
                    "reg",
                    &["delete", STARTUP_APPROVED_KEY, "/v", value, "/f"],
                    Duration::from_secs(15),
                );
            }
            if EngineRecord::load().is_some_and(|record| record.is_ours()) {
                start_internal(true)
            } else {
                Ok(())
            }
        }
    }
}

/// What starts the engine at sign-in, for `ic engine status --json`: `app` (the app's own entry, which starts it),
/// `engine` (ours), or `none`; and whether the person switched that entry off in Windows' Startup apps.
pub fn sign_in() -> (&'static str, bool) {
    let distro = distro();
    let approved = docker::run_bounded(
        "reg",
        &["query", STARTUP_APPROVED_KEY],
        Duration::from_secs(15),
    )
    .map(|ran| ran.stdout)
    .unwrap_or_default();
    if distro == DISTRO && run_value_registered(APP_RUN_VALUE) {
        return (
            "app",
            background::startup_disabled_in(&approved, APP_RUN_VALUE),
        );
    }
    let value = autostart_value(&distro);
    if run_value_registered(&value) {
        return ("engine", background::startup_disabled_in(&approved, &value));
    }
    ("none", false)
}

/// `ic engine relay`: serve the engine on its named pipe until a newer relay or a stop takes over (engine/relay.rs).
pub fn relay() -> Result<(), String> {
    super::relay::run()
}

/// The distro stopped, with no hold: what a restart does before it starts the engine again.
pub fn terminate() -> Result<(), String> {
    let distro = distro();
    let (code, _, stderr) = wsl::run_wsl(&["--terminate", &distro], Duration::from_secs(30))?;
    if code != 0 && !stderr.contains("not running") && !stderr.contains("not found") {
        return Err(stderr);
    }
    Ok(())
}

/// Stop, then start. An engine that answers ends in order, its sandboxes told first; one that is up and does not answer
/// is terminated, since nothing in it would hear the stop.
pub fn restart() -> Result<(), String> {
    end_for_restart()?;
    std::thread::sleep(Duration::from_secs(2));
    start()
}

fn end_for_restart() -> Result<(), String> {
    match EngineRecord::load().filter(engine_answers) {
        Some(record) => {
            pause_sandboxes(
                &record,
                "`ic engine restart` starts the engine over; the sandbox starts again with it.",
            );
            end_in_order()
        }
        None => terminate(),
    }
}

/// Every running sandbox told that the engine goes down on purpose and comes back (compact.rs `pause`). Best effort, and
/// only on the engine ic's own docker reaches.
fn pause_sandboxes(record: &EngineRecord, reason: &str) {
    if !record.is_active() {
        return;
    }
    let target = docker::Target::Intentic(env_of(record));
    if let Ok(running) = super::compact::running_sandboxes(&target) {
        super::compact::pause(&running, reason);
    }
}

/// Try the normal restart first. Only the explicit `--wsl` option authorizes the machine-wide WSL shutdown needed to
/// detach a VHDX that Windows could not read after its host drive filled.
pub fn restart_with_wsl(consent: bool) -> Result<(), String> {
    end_for_restart()?;
    std::thread::sleep(Duration::from_secs(2));
    match start() {
        Ok(()) => Ok(()),
        Err(problem) if super::wsl_errors::needs_reattaching(&problem) && consent => {
            recover_broken_attachment()
        }
        Err(problem) => Err(problem),
    }
}

fn attachment_recovery_message(details: &str) -> String {
    format!(
        "the intentic engine's disk cannot be read because Windows ran out of space under it, or WSL still holds a broken attachment ({details}). `wsl --shutdown` re-attaches it; Docker Desktop and every other WSL distro restart too. If the drive has only a few GB free, free space before trying `ic engine restart --wsl`."
    )
}

fn recover_broken_attachment() -> Result<(), String> {
    let (free, drive) = crate::checks::windows_free_bytes();
    if !super::wsl_errors::enough_recovery_space(free) {
        let free = free
            .map(|bytes| format!("{} GiB", bytes / (1024 * 1024 * 1024)))
            .unwrap_or_else(|| "an unknown amount of space".to_string());
        return Err(format!(
            "the intentic engine's disk cannot be read because Windows ran out of space under it / WSL still holds a broken attachment. The {drive} drive has {free}; free at least 5 GiB before `wsl --shutdown` can re-attach the disk. Docker Desktop and every other WSL distro restart too."
        ));
    }
    ui::note("running `wsl --shutdown` to re-attach the engine disk; Docker Desktop and every other WSL distro restart too.");
    let (code, stdout, stderr) = wsl::run_wsl(&["--shutdown"], Duration::from_secs(120))?;
    if code != 0 {
        return Err(format!(
            "`wsl --shutdown` could not re-attach the engine disk: {}",
            nonempty(&stderr, &stdout)
        ));
    }
    std::thread::sleep(Duration::from_secs(3));
    start()
}

fn nonempty<'a>(preferred: &'a str, fallback: &'a str) -> &'a str {
    if preferred.trim().is_empty() {
        fallback
    } else {
        preferred
    }
}

/// The engine brought up to this ic's: Docker's binaries, the Windows CLI beside them, and the keeper.
///
/// A running engine whose containers can outlive its dockerd (in_order.rs `can_hand_over`) is handed over with every
/// sandbox running. Any other one ends in order first, its sandboxes told, and starts again after, held down in between so
/// the desktop app does not start the half of it that is there.
pub fn update() -> Result<(), String> {
    let mut record =
        EngineRecord::load().ok_or("the intentic engine is not installed on this device.")?;
    let answers = engine_answers(&record);
    if answers && hand_over_possible(&record) {
        ui::detail("the sandboxes keep running while it updates");
        upgrade_in_place(&mut record)?;
        return match hand_over(&record) {
            Ok(()) => {
                keep_relay(&mut record, false);
                Ok(())
            }
            Err(problem) => {
                ui::note(&format!(
                    "the running engine could not be handed over ({problem}); starting it over."
                ));
                restart()
            }
        };
    }
    let was_held = kept::hold_kind().is_some();
    if !was_held {
        kept::hold(HoldKind::Stopped, "stopped by `ic engine update`")?;
    }
    if answers {
        pause_sandboxes(
            &record,
            "`ic engine update` puts the engine's new version in place; the sandbox starts again with it.",
        );
    }
    let ended = if answers { end_in_order() } else { terminate() };
    let updated = ended.and_then(|()| upgrade_in_place(&mut record));
    if record.is_active() {
        sync_docker_env(&record);
    }
    if was_held {
        return updated;
    }
    // Lifts the hold, and brings the sandboxes back also where the update did not work out.
    let started = start();
    updated.and(started)
}

/// Whether the running engine can be handed over (in_order.rs `can_hand_over`); one that cannot say is not.
fn hand_over_possible(record: &EngineRecord) -> bool {
    docker::capture_on(
        &docker::Target::Intentic(env_of(record)),
        &["info", "--format", in_order::RUNNING_FORMAT],
        docker::READ_LIMIT,
    )
    .is_ok_and(|said| {
        let daemon = keeper_notes_of(&record.distro)
            .daemon
            .unwrap_or(Daemon::Dockerd);
        said.code == Some(0)
            && in_order::can_hand_over(&said.stdout, daemon, pins::docker_linux_version())
    })
}

/// The daemon this engine is set to run, and the build of engined in its distro (daemon.rs).
pub fn daemon() -> Result<Chosen, String> {
    let record = EngineRecord::load()
        .filter(EngineRecord::is_ours)
        .ok_or("the intentic engine is not installed on this device.")?;
    let (code, said, stderr) = wsl::run_wsl(
        &[
            "-d",
            &record.distro,
            "-u",
            "root",
            "--exec",
            "sh",
            "-c",
            super::daemon::READ,
        ],
        Duration::from_secs(30),
    )?;
    if code != 0 {
        return Err(nonempty(&stderr, &said).trim().to_string());
    }
    Ok(super::daemon::chosen(&said))
}

/// `ic engine daemon <next>`: a build of engined put into the distro when one is given, and the engine on `next`. A
/// running engine that only gets another build of the daemon it runs is handed over, its sandboxes left running, where
/// it can be; any other ends in order and starts again. One that does not come up on `next` goes back to the daemon it
/// ran.
pub fn set_daemon(next: Daemon, build: Option<&Path>) -> Result<(), String> {
    let mut record =
        EngineRecord::load().ok_or("the intentic engine is not installed on this device.")?;
    let before = daemon()?.daemon;
    let answers = engine_answers(&record);
    if let Some(build) = build {
        put_engined(build)?;
    }
    if before == next {
        if !answers {
            return Ok(());
        }
        if hand_over_possible(&record) && hand_over(&record).is_ok() {
            keep_relay(&mut record, false);
            return Ok(());
        }
        return restart();
    }
    let was_held = kept::hold_kind().is_some();
    if !was_held {
        kept::hold(HoldKind::Stopped, "stopped by `ic engine daemon`")?;
    }
    if answers {
        pause_sandboxes(
            &record,
            "`ic engine daemon --leave` starts the engine on another daemon; the sandbox is back when it is changed back.",
        );
        end_in_order()?;
    } else {
        terminate()?;
    }
    write_into_distro(&record.distro, super::daemon::CHOICE_PATH, next.id())?;
    if was_held {
        return Ok(());
    }
    start().map_err(|problem| {
        let _ = terminate();
        let back = write_into_distro(&record.distro, super::daemon::CHOICE_PATH, before.id())
            .and_then(|()| start());
        match back {
            Ok(()) => format!("{problem}\nThe engine is back on {}.", before.id()),
            Err(again) => format!(
                "{problem}\nGoing back to {} did not work out either: {again}",
                before.id()
            ),
        }
    })
}

/// A build of engined put into the engine's distro (daemon.rs `INSTALL`).
pub fn put_engined(build: &Path) -> Result<(), String> {
    let record =
        EngineRecord::load().ok_or("the intentic engine is not installed on this device.")?;
    ui::detail("putting engined into the engine's distro");
    install_engined(&record.distro, build)
}

/// How long the daemon beside has to answer: containerd and an index to read, on a disk the sandboxes are using.
const BESIDE_WAIT: Duration = Duration::from_secs(90);

/// `daemon` up beside the one the engine runs (rootfs/side), reached as the engine is, on a port of its own.
pub fn beside(daemon: Daemon) -> Result<super::Beside, String> {
    let record =
        EngineRecord::load().ok_or("the intentic engine is not installed on this device.")?;
    write_into_distro(&record.distro, SIDE_PATH, SIDE)?;
    let port = free_port()?.to_string();
    let mut command = Command::new("wsl.exe");
    intentic_bounded::no_window(&mut command);
    let mut child = command
        .args(["-d", &record.distro, "-u", "root", "--exec", SIDE_PATH])
        .args([daemon.id(), daemon.data(), &port])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("wsl.exe: {error}"))?;
    let env = EngineEnv {
        host: format!("tcp://127.0.0.1:{port}"),
        pipe: None,
        ..env_of(&record)
    };
    let deadline = Instant::now() + BESIDE_WAIT;
    // allow(product-polling): a dockerd in the distro answering on its TCP port has no signal to wait on from Windows; asked a few times a second while it starts, bounded, once per switch.
    while Instant::now() < deadline {
        if let Ok(Some(_)) = child.try_wait() {
            let mut said = String::new();
            if let Some(mut stderr) = child.stderr.take() {
                let _ = stderr.read_to_string(&mut said);
            }
            return Err(format!(
                "{} did not start beside the engine: {}",
                daemon.id(),
                nonempty(&said, "it ended without a word").trim()
            ));
        }
        let up =
            docker::engine_with_env(&env.host, &env.cert_path, &env.bin, Duration::from_secs(5))
                .up();
        if up {
            return Ok(super::Beside::new(docker::Target::Intentic(env), child));
        }
        std::thread::sleep(Duration::from_millis(300));
    }
    drop(super::Beside::new(docker::Target::Intentic(env), child));
    Err(format!(
        "{} did not answer beside the engine within {} seconds (/var/log/intentic-side.log in its distro).",
        daemon.id(),
        BESIDE_WAIT.as_secs()
    ))
}

/// A port nothing on this PC's loopback has now.
fn free_port() -> Result<u16, String> {
    std::net::TcpListener::bind(("127.0.0.1", 0))
        .and_then(|listener| listener.local_addr())
        .map(|address| address.port())
        .map_err(|error| format!("no free port on 127.0.0.1: {error}"))
}

pub fn engine_disk() -> Result<super::EngineDisk, String> {
    let (code, said, stderr) = wsl::run_wsl(
        &[
            "-d",
            &distro(),
            "-u",
            "root",
            "--exec",
            "sh",
            "-c",
            super::daemon::DISK,
        ],
        Duration::from_secs(30),
    )?;
    super::daemon::disk(&said)
        .filter(|_| code == 0)
        .map(|disk| super::EngineDisk {
            free: crate::checks::windows_free_bytes()
                .0
                .map_or(disk.free, |free| free.min(disk.free)),
            ..disk
        })
        .ok_or_else(|| {
            format!(
                "the engine's disk could not be read: {}",
                nonempty(&stderr, &said).trim()
            )
        })
}

fn install_engined(distro: &str, build: &Path) -> Result<(), String> {
    let tarball = std::fs::read(build).map_err(|error| format!("{}: {error}", build.display()))?;
    feed_into_distro(
        distro,
        super::daemon::INSTALL,
        &tarball,
        Duration::from_secs(120),
    )
    .map_err(|problem| {
        format!(
            "{} is not a build of engined this engine can run: {problem}",
            build.display()
        )
    })
}

/// The keeper written and the running one asked to give way to it, then the engine waited for.
fn hand_over(record: &EngineRecord) -> Result<(), String> {
    write_into_distro(&record.distro, KEEPER_PATH, KEEPER)?;
    let (code, _, stderr) = wsl::run_wsl(
        &[
            "-d",
            &record.distro,
            "-u",
            "root",
            "--exec",
            "sh",
            "-c",
            in_order::HAND_OVER,
        ],
        IN_ORDER_LIMIT,
    )?;
    if code != 0 {
        return Err(nonempty(&stderr, "no new dockerd came up")
            .trim()
            .to_string());
    }
    let deadline = Instant::now() + START_WAIT;
    // allow(product-polling): dockerd inside the distro answering on its TCP port has no signal to wait on from Windows; asked once a second after a handover, bounded.
    while Instant::now() < deadline {
        if engine_answers(record) {
            return Ok(());
        }
        std::thread::sleep(Duration::from_secs(1));
    }
    Err(not_answering(record, START_WAIT, false))
}

/// The pinned docker binaries into the stopped distro, the pinned CLI beside them, and the record's version: an engine
/// imported from an older rootfs brought up to this ic's, its images, volumes and containers kept (they live in the
/// distro's `/var/lib/docker`). The keeper needs nothing here: every start writes the current one.
fn upgrade_in_place(record: &mut EngineRecord) -> Result<(), String> {
    replace_linux_binaries(&record.distro)?;
    if !cli_version_matches() {
        fetch::ensure_cli_zip()?;
        install_cli()?;
    }
    ensure_buildx()?;
    if engined_is_behind(record) {
        renew_engined(record)?;
    }
    record.version = pins::ENGINE_VERSION.to_string();
    record.save()
}

/// Whether the engine follows ic's engined (mod.rs `follow_engined`) and this ic goes with another build of it.
fn engined_is_behind(record: &EngineRecord) -> bool {
    fetch::release().is_some()
        && record
            .engined
            .as_deref()
            .is_some_and(|has| has != pins::ENGINED_VERSION)
}

/// This ic's build of engined put into the engine's distro.
fn renew_engined(record: &mut EngineRecord) -> Result<(), String> {
    install_engined(&record.distro, &fetch::ensure_engined(&mut |_, _| {})?)?;
    record.engined = Some(pins::ENGINED_VERSION.to_string());
    record.save()
}

/// Switch this account's sandboxes onto our engine (`on`) or off it, which every `docker` spawned from now on obeys.
pub fn set_active(on: bool) -> Result<(), String> {
    let mut record = EngineRecord::load()
        .filter(EngineRecord::is_ours)
        .ok_or("the intentic engine is not installed on this device.")?;
    record.active = on;
    record.save()?;
    if on {
        sync_docker_env(&record);
    } else {
        docker::set_intentic_engine(None);
    }
    Ok(())
}

/// How to reach our engine, active or not: the move reads both engines at once.
pub fn reach() -> Option<EngineEnv> {
    EngineRecord::load()
        .filter(EngineRecord::is_ours)
        .map(|record| env_of(&record))
}

pub fn remove(yes: bool) -> Result<(), String> {
    let terminal = IsTerminal::is_terminal(&std::io::stdout());
    if !yes {
        if terminal {
            if !crate::tty::confirm(
                "Remove the intentic engine? Every sandbox's Docker data in this distro is deleted.",
                false,
            ) {
                return Err("cancelled.".to_string());
            }
        } else {
            return Err(
                "refusing to remove the intentic engine without --yes (there is no terminal to ask on)."
                    .to_string(),
            );
        }
    }
    let distro = distro();
    // ic's own egress table goes while the engine still answers (sandbox/egress): the next engine reuses its subnets.
    crate::sandbox::egress::drop_table();
    // What dockerd put into WSL's shared network goes before the distro does: nothing else would take it out.
    if write_into_distro(&distro, TEARDOWN_PATH, TEARDOWN).is_ok() {
        let _ = wsl::run_wsl(
            &["-d", &distro, "-u", "root", "--exec", TEARDOWN_PATH],
            Duration::from_secs(60),
        );
    }
    let _ = terminate();
    let (code, _, stderr) = wsl::run_wsl(&["--unregister", &distro], Duration::from_secs(60))?;
    if code != 0 && !stderr.contains("not registered") && !stderr.contains("not found") {
        return Err(stderr);
    }
    EngineRecord::remove_file()?;
    kept::release();
    super::relay::remove_files();
    // The client half of the TLS pair and the CLI go with the engine they reach; the download cache stays, so a
    // reinstall does not fetch the same 90 MB again.
    for dir in [paths::tls_dir(), paths::bin_dir()].into_iter().flatten() {
        let _ = std::fs::remove_dir_all(dir);
    }
    docker::set_intentic_engine(None);
    unregister_autostart(&distro)?;
    Ok(())
}

pub fn adopt_env() {
    let Some(record) = EngineRecord::load() else {
        return;
    };
    if record.is_active() {
        sync_docker_env(&record);
        return;
    }
    // Started by an app that read the record while it was active (before a move back to Docker Desktop): its engine
    // variables would send every `docker` of this run to an engine no sandbox runs on.
    let inherited = std::env::var("DOCKER_HOST").ok();
    if record.is_ours()
        && (inherited.as_deref() == Some(record.host.as_str())
            || (inherited.is_some() && inherited == record.pipe))
    {
        docker::forget_engine_vars();
    }
}

fn env_of(record: &EngineRecord) -> EngineEnv {
    EngineEnv {
        host: record.host.clone(),
        cert_path: record.cert_path.clone(),
        bin: PathBuf::from(&record.bin),
        pipe: record.pipe.clone(),
    }
}

fn sync_docker_env(record: &EngineRecord) {
    docker::set_intentic_engine(Some(env_of(record)));
}

/// Whether this account's setup wants our engine at all: it runs on it, or a fresh setup would choose it.
fn wanted_here() -> bool {
    if EngineRecord::load().is_some_and(|record| record.is_active()) {
        return true;
    }
    use intentic_docker_host::desktop_app;
    let desktop = desktop_app::default_installs_here()
        .into_iter()
        .any(|path| Path::new(&path).exists());
    super::choose(desktop) == Kind::Intentic
}

fn pct(done: u64, total: u64) -> u64 {
    done.saturating_mul(100).checked_div(total).unwrap_or(0)
}

fn gather_install_facts(distro: &str) -> Result<InstallFacts, String> {
    Ok(InstallFacts {
        distro_registered: wsl::distro_installed(distro),
        windows_client_tls_complete: windows_client_tls_complete(),
        distro_server_tls_present: distro_path_exists(
            distro,
            "/etc/intentic-engine/tls/server-cert.pem",
        ),
        cli_present: paths::bin_dir()
            .map(|dir| dir.join("docker.exe").exists())
            .unwrap_or(false),
        cli_version_matches: cli_version_matches(),
        buildx_present: buildx_found().is_some(),
    })
}

fn windows_client_tls_complete() -> bool {
    let Some(tls) = paths::tls_dir() else {
        return false;
    };
    ["ca.pem", "cert.pem", "key.pem"]
        .iter()
        .all(|name| tls.join(name).is_file())
}

fn distro_path_exists(distro: &str, path: &str) -> bool {
    wsl::run_wsl(
        &["-d", distro, "-u", "root", "--exec", "test", "-f", path],
        Duration::from_secs(15),
    )
    .map(|(code, _, _)| code == 0)
    .unwrap_or(false)
}

fn cli_version_matches() -> bool {
    let Some(bin) = paths::bin_dir() else {
        return false;
    };
    let docker = bin.join("docker.exe");
    if !docker.is_file() {
        return false;
    }
    let Ok(ran) = docker::run_bounded(
        &docker.to_string_lossy(),
        &["--version"],
        Duration::from_secs(10),
    ) else {
        return false;
    };
    ran.code == Some(0) && ran.stdout.contains(pins::DOCKER_CLI_VERSION)
}

fn import_distro(distro: &str) -> Result<(), String> {
    if wsl::distro_installed(distro) {
        return Ok(());
    }
    let store = paths::wsl_store_for(distro).ok_or("LOCALAPPDATA is not set.")?;
    paths::ensure_dir(&store)?;
    let cache = paths::cache_dir().ok_or("could not find this account's home folder.")?;
    let tarball = cache.join(pins::TARBALL_NAME);
    if !tarball.exists() {
        return Err(format!(
            "engine tarball missing at {}; run ic engine fetch first.",
            tarball.display()
        ));
    }
    let tarball = tarball.to_string_lossy();
    let store = store.to_string_lossy();
    // Registering this account's first distro would open WSL's welcome window (wsl.rs `skip_welcome`).
    wsl::skip_welcome();
    let (code, _, stderr) = wsl::run_wsl(
        &["--import", distro, &store, &tarball, "--version", "2"],
        Duration::from_secs(600),
    )?;
    if code != 0 {
        return Err(stderr);
    }
    if let Err(problem) = keep_disk_dense(distro) {
        ui::note(&format!(
            "the engine's disk stays sparse for now ({problem}); its next start tries again."
        ));
    }
    Ok(())
}

/// The engine's disk is never sparse, whatever `.wslconfig`'s `sparseVhd` made it (2026-10-30). A sparse VHDX hands every
/// block the guest trims back to NTFS as a hole, and the write that later fills it takes a fragment of its own: under a
/// sandbox's churn rog's 909 GB disk reached 1.08 million, NTFS refused the writes that fill a hole, and after a WSL
/// restart the engine could neither mount its disk (`ERROR_FILE_CORRUPT`) nor replay its journal. A dynamic VHDX that
/// is not sparse reuses what a trim frees inside itself, so it fragments only as it grows; what it gives up is handing
/// the space back to Windows. Only a stopped distro's disk can be changed, so a running one waits for its next start.
fn keep_disk_dense(distro: &str) -> Result<(), String> {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_SPARSE_FILE: u32 = 0x200;
    let Some(disk) = paths::wsl_store_for(distro).map(|store| store.join("ext4.vhdx")) else {
        return Ok(());
    };
    let sparse = std::fs::metadata(&disk)
        .is_ok_and(|meta| meta.file_attributes() & FILE_ATTRIBUTE_SPARSE_FILE != 0);
    if !sparse
        || wsl::running_distros()
            .iter()
            .any(|running| running == distro)
    {
        return Ok(());
    }
    let (code, stdout, stderr) = wsl::run_wsl(
        &["--manage", distro, "--set-sparse", "false"],
        Duration::from_secs(600),
    )?;
    if code != 0 {
        return Err(if stderr.trim().is_empty() {
            stdout
        } else {
            stderr
        }
        .trim()
        .to_string());
    }
    Ok(())
}

fn pick_port() -> Result<u16, String> {
    for port in [2378u16, 2379, 2380, 2381, 2382] {
        if port_free(port) {
            return Ok(port);
        }
    }
    Err("could not find a free TCP port on 127.0.0.1 for the engine.".to_string())
}

fn port_free(port: u16) -> bool {
    std::net::TcpListener::bind(("127.0.0.1", port)).is_ok()
}

fn generate_tls(distro: &str) -> Result<(), String> {
    let tls_dir = paths::tls_dir().ok_or("could not find this account's home folder.")?;
    paths::ensure_dir(&tls_dir)?;
    let script = r#"set -eu
mkdir -p /etc/intentic-engine/tls
cd /etc/intentic-engine/tls
openssl genrsa -out ca-key.pem 4096
openssl req -new -x509 -days 3650 -key ca-key.pem -sha256 -subj "/CN=intentic-engine-ca" -out ca.pem
openssl genrsa -out server-key.pem 4096
openssl req -new -key server-key.pem -subj "/CN=intentic-engine" -out server.csr
echo "subjectAltName=IP:127.0.0.1" > extfile.cnf
openssl x509 -req -days 3650 -sha256 -in server.csr -CA ca.pem -CAkey ca-key.pem -CAcreateserial -out server-cert.pem -extfile extfile.cnf
openssl genrsa -out key.pem 4096
openssl req -new -key key.pem -subj "/CN=intentic-client" -out client.csr
echo "extendedKeyUsage=clientAuth" > client.cnf
openssl x509 -req -days 3650 -sha256 -in client.csr -CA ca.pem -CAkey ca-key.pem -CAcreateserial -out client-cert.pem -extfile client.cnf
"#;
    let (code, _, stderr) = wsl::run_wsl(
        &["-d", distro, "-u", "root", "--exec", "sh", "-c", script],
        Duration::from_secs(180),
    )?;
    if code != 0 {
        return Err(format!("TLS generation failed: {stderr}"));
    }
    copy_from_distro(
        distro,
        "/etc/intentic-engine/tls/ca.pem",
        &tls_dir.join("ca.pem"),
    )?;
    copy_from_distro(
        distro,
        "/etc/intentic-engine/tls/client-cert.pem",
        &tls_dir.join("cert.pem"),
    )?;
    copy_from_distro(
        distro,
        "/etc/intentic-engine/tls/key.pem",
        &tls_dir.join("key.pem"),
    )?;
    Ok(())
}

/// `text` into `path` inside the distro, as root, executable: written beside it and moved over it, so a keeper that is
/// starting never reads half a file. Bounded, since a wedged WSL answers nothing at all.
pub(super) fn write_into_distro(distro: &str, path: &str, text: &str) -> Result<(), String> {
    let script =
        format!("cat > '{path}.new' && chmod 755 '{path}.new' && mv -f '{path}.new' '{path}'");
    feed_into_distro(distro, &script, text.as_bytes(), Duration::from_secs(30))
}

/// `script` in the distro, with `input` on its stdin.
fn feed_into_distro(
    distro: &str,
    script: &str,
    input: &[u8],
    limit: Duration,
) -> Result<(), String> {
    let mut command = Command::new("wsl.exe");
    command.args(["-d", distro, "-u", "root", "--exec", "sh", "-c", script]);
    // Its exit heard as it happens; the input written on a thread of its own, so a WSL that never reads it cannot hold
    // the deadline up either.
    let ran =
        intentic_bounded::capture_with_input(command, input, limit, intentic_bounded::Reach::Child)
            .map_err(|error| format!("wsl: {error}"))?;
    if ran.success() {
        return Ok(());
    }
    if ran.timed_out {
        return Err(format!("writing into {distro} did not finish"));
    }
    Err(ran.stderr.trim().to_string())
}

/// `remote` out of the distro into `local`, tried twice: on rog (2026-10-10) the first `cat` after a fresh import's
/// TLS step failed once with nothing on stderr, and the same install run again copied all three files.
fn copy_from_distro(distro: &str, remote: &str, local: &Path) -> Result<(), String> {
    copy_from_distro_once(distro, remote, local).or_else(|_| {
        std::thread::sleep(Duration::from_secs(2));
        copy_from_distro_once(distro, remote, local)
    })
}

fn copy_from_distro_once(distro: &str, remote: &str, local: &Path) -> Result<(), String> {
    let mut cmd = Command::new("wsl.exe");
    cmd.args(["-d", distro, "-u", "root", "--exec", "cat", remote]);
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    let output = cmd
        .output()
        .map_err(|error| format!("wsl cat {remote}: {error}"))?;
    if !output.status.success() {
        let said = String::from_utf8_lossy(&output.stderr).replace('\0', "");
        let said = said.trim();
        return Err(if said.is_empty() {
            format!(
                "copying {remote} out of {distro} failed (wsl exited {}).",
                output.status.code().unwrap_or(-1)
            )
        } else {
            said.to_string()
        });
    }
    let mut file =
        std::fs::File::create(local).map_err(|error| format!("{}: {error}", local.display()))?;
    file.write_all(&output.stdout)
        .map_err(|error| format!("{}: {error}", local.display()))?;
    Ok(())
}

fn install_cli() -> Result<(), String> {
    let bin = paths::bin_dir().ok_or("could not find this account's home folder.")?;
    paths::ensure_dir(&bin)?;
    let cache = paths::cache_dir().ok_or("could not find this account's home folder.")?;
    let zip_path = cache.join(pins::cli_zip_name());
    if !zip_path.exists() {
        return Err("docker CLI zip missing from the engine cache.".to_string());
    }
    let extract = cache.join(pins::CLI_EXTRACT);
    let _ = std::fs::remove_dir_all(&extract);
    paths::ensure_dir(&extract)?;
    let zip_ps = zip_path.to_string_lossy().replace('\'', "''");
    let extract_ps = extract.to_string_lossy().replace('\'', "''");
    // Archive's script module may not load under the caller's PowerShell policy or module path. The framework's
    // ZIP reader needs only its assembly, and the fresh extraction directory needs no overwrite mode.
    let script = format!(
        "$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; \
         [System.IO.Compression.ZipFile]::ExtractToDirectory('{zip_ps}', '{extract_ps}')"
    );
    let (code, _, stderr) = docker::run_bounded(
        "powershell",
        &["-NoProfile", "-NonInteractive", "-Command", &script],
        Duration::from_secs(120),
    )
    .map(|ran| (ran.code.unwrap_or(-1), ran.stdout, ran.stderr))
    .map_err(|fail| fail.0)?;
    if code != 0 {
        return Err(stderr);
    }
    let staging = bin.join("docker.exe.intentic-part");
    let placed = std::fs::copy(extract.join("docker").join("docker.exe"), &staging)
        .and_then(|_| place_exe(&staging, &bin.join("docker.exe")));
    let _ = std::fs::remove_dir_all(&extract);
    placed.map_err(|error| format!("could not install docker.exe: {error}"))
}

/// `staged` as `target`. Windows does not let a program somebody runs be replaced, and an update now leaves `docker logs
/// -f` and the like running, but it can be renamed: the old one steps aside, to go at the next install.
fn place_exe(staged: &Path, target: &Path) -> std::io::Result<()> {
    let aside = target.with_extension("exe.old");
    let _ = std::fs::remove_file(&aside);
    if std::fs::rename(staged, target).is_ok() {
        return Ok(());
    }
    std::fs::rename(target, &aside)?;
    std::fs::rename(staged, target)
}

const BUILDX_EXE: &str = "docker-buildx.exe";

/// The buildx plugin the Windows CLI would load: the user's own plugin directory first, then the system ones (Docker
/// Desktop's), the order the CLI searches them.
fn buildx_found() -> Option<PathBuf> {
    paths::user_cli_plugins_dir()
        .into_iter()
        .chain(paths::system_cli_plugins_dirs())
        .map(|dir| dir.join(BUILDX_EXE))
        .find(|plugin| plugin.is_file())
}

/// The pinned buildx where the Windows CLI finds it, unless it finds one already (Docker Desktop's, the user's own,
/// ours from an earlier run): every image build needs it (pins.rs `DOCKER_BUILDX_WINDOWS_URL`). Copied in under a
/// temporary name and renamed, so a copy cut short is never a plugin the CLI tries to run.
pub(super) fn ensure_buildx() -> Result<(), String> {
    if buildx_found().is_some() {
        return Ok(());
    }
    let dir = paths::user_cli_plugins_dir().ok_or("could not find this account's home folder.")?;
    let cached = fetch::ensure_buildx_windows()?;
    paths::ensure_dir(&dir)?;
    let staging = dir.join(format!("{BUILDX_EXE}.intentic-part"));
    std::fs::copy(&cached, &staging)
        .map_err(|error| format!("could not install docker buildx: {error}"))?;
    std::fs::rename(&staging, dir.join(BUILDX_EXE)).map_err(|error| {
        let _ = std::fs::remove_file(&staging);
        format!("could not install docker buildx: {error}")
    })
}

/// Before an image build on our engine: an engine installed by an ic that did not install buildx yet gets it now,
/// rather than at its next `ic engine update`. Nothing for an account whose sandboxes run on another engine.
pub fn ensure_build_tools() -> Result<(), String> {
    if !EngineRecord::load().is_some_and(|record| record.is_active()) || buildx_found().is_some() {
        return Ok(());
    }
    ui::note(
        "installing docker buildx for the intentic engine (every environment build needs it)…",
    );
    ensure_buildx()
}

fn write_record(port: u16, active: bool, distro: &str) -> Result<EngineRecord, String> {
    let tls_dir = paths::tls_dir().ok_or("could not find this account's home folder.")?;
    let bin = paths::bin_dir().ok_or("could not find this account's home folder.")?;
    let record = EngineRecord {
        engine: Kind::Intentic.id().to_string(),
        host: format!("tcp://127.0.0.1:{port}"),
        cert_path: tls_dir.to_string_lossy().into_owned(),
        bin: bin.to_string_lossy().into_owned(),
        version: pins::ENGINE_VERSION.to_string(),
        active,
        distro: distro.to_string(),
        pipe: None,
        wsl: existing_wsl(),
        engined: EngineRecord::load().and_then(|record| record.engined),
    };
    record.save()?;
    Ok(record)
}

pub(super) fn port_from_host(host: &str) -> u16 {
    host.trim_start_matches("tcp://127.0.0.1:")
        .parse()
        .unwrap_or(2378)
}

/// ic's own stdin, stdout and stderr, made non-inheritable before the keeper starts. A Windows child inherits every
/// inheritable handle of its parent whatever its own stdio is set to, so the keeper, which outlives this run by days,
/// kept a copy of ic's stdout: whoever read ic's output to its end (a PowerShell pipeline, a CI step) waited forever
/// (omen, 2026-10-09). Every later child still gets these: std duplicates an inherited handle for each spawn.
pub(super) fn keep_own_handles() {
    extern "system" {
        fn GetStdHandle(which: u32) -> *mut std::ffi::c_void;
        fn SetHandleInformation(handle: *mut std::ffi::c_void, mask: u32, flags: u32) -> i32;
    }
    const HANDLE_FLAG_INHERIT: u32 = 0x0000_0001;
    // STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE: -10, -11, -12 as DWORDs.
    for which in [0xFFFF_FFF6u32, 0xFFFF_FFF5, 0xFFFF_FFF4] {
        // SAFETY: GetStdHandle takes a constant and answers a handle, null, or INVALID_HANDLE_VALUE (-1); only a real
        // handle is handed to SetHandleInformation, which changes nothing but its inherit flag.
        unsafe {
            let handle = GetStdHandle(which);
            if !handle.is_null() && handle as isize != -1 {
                SetHandleInformation(handle, HANDLE_FLAG_INHERIT, 0);
            }
        }
    }
}

fn spawn_keeper(distro: &str, port: u16) -> Result<std::process::Child, String> {
    use std::os::windows::process::CommandExt;
    keep_own_handles();
    // A console of its own with no window, rather than no console: System32's wsl.exe hands the command on to the
    // Store WSL's `C:\Program Files\WSL\wsl.exe`, and a console program started by a process with no console gets a new
    // one. With DETACHED_PROCESS (beside which Windows ignores CREATE_NO_WINDOW) that one was a window, which Windows
    // Terminal opened as a tab running the engine until somebody closed it (radarsu-rog, 2026-10-13). A console of its
    // own is still not ic's, so closing ic's window does not end the keeper, and the new process group keeps ic's Ctrl+C
    // from it.
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
    let argv = wsl::keeper_argv(distro, port);
    let mut cmd = Command::new(&argv[0]);
    cmd.args(&argv[1..]);
    // Not the folder ic was started in: the keeper would hold it for the days it runs (Windows refuses to delete a
    // folder a process stands in), and one in another WSL distro (`\\wsl.localhost\…`, ic run from a WSL shell) has no
    // path in the engine's, which wsl.exe says on the console.
    if let Some(root) = std::env::var_os("SystemRoot") {
        cmd.current_dir(root);
    }
    cmd.stdin(Stdio::null());
    cmd.stdout(Stdio::null());
    cmd.stderr(Stdio::null());
    cmd.creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP);
    cmd.spawn()
        .map_err(|error| format!("could not start the engine keeper: {error}"))
}

/// The keeper exited on purpose: another Docker engine in WSL owns docker0 (engine/rootfs/intentic-engine).
const KEEPER_REFUSED: i32 = 3;
/// The keeper exited on purpose: one already runs in the distro (two starts at once, or a start while the first keeper
/// still brings dockerd up), and the engine is on its way rather than broken.
const KEEPER_ALREADY_RUNNING: i32 = 4;
/// The keeper exited on purpose: the engine's disk can only be read, and nothing on it could be started.
const KEEPER_READ_ONLY: i32 = 6;
/// wsl.exe's own exit when it could not run the keeper at all, rather than a code of the keeper's: nothing reached the
/// distro, and its log says nothing. A fresh import's first start answered it once with the distro up a moment before
/// (the nightly Windows smoke, 2026-11-06, right after `--set-sparse` found the new disk still held), and the same start
/// made again comes up, so it is made once more before the install is called failed.
const WSL_COULD_NOT_RUN: i32 = -1;

fn wait_for_engine(
    record: &EngineRecord,
    limit: Duration,
    keeper: &mut std::process::Child,
) -> Result<(), String> {
    let deadline = Instant::now() + limit;
    let mut another_keeper = false;
    let mut relaunched = false;
    // allow(product-polling): dockerd inside the distro answering on its TCP port has no signal to wait on from Windows; asked every two seconds, with the keeper's exit checked each round, bounded by `limit`.
    while Instant::now() < deadline {
        if engine_answers(record) {
            return Ok(());
        }
        // A keeper that has ended will not bring the engine up however long this waits: say why now. One that ended
        // because another keeper runs leaves the wait to that one; one wsl.exe could not run at all is started once more.
        if !another_keeper {
            if let Ok(Some(status)) = keeper.try_wait() {
                if engine_answers(record) {
                    return Ok(());
                }
                if status.code() == Some(WSL_COULD_NOT_RUN) && !relaunched {
                    relaunched = true;
                    std::thread::sleep(Duration::from_secs(2));
                    *keeper = spawn_keeper(&record.distro, port_from_host(&record.host))?;
                    continue;
                }
                if status.code() != Some(KEEPER_ALREADY_RUNNING) {
                    return Err(keeper_ended(record, status.code()));
                }
                another_keeper = true;
            }
        }
        std::thread::sleep(Duration::from_secs(2));
    }
    Err(not_answering(record, limit, another_keeper))
}

/// Pure: the sentence for an engine that did not answer within `limit`, `another_keeper` when the keeper this start ran
/// found one already running.
fn not_answering(record: &EngineRecord, limit: Duration, another_keeper: bool) -> String {
    if another_keeper {
        return format!(
            "the engine's keeper is already running in the {} distro, but the engine did not answer on {} within {} seconds — `ic engine restart` starts it over.",
            record.distro,
            record.host,
            limit.as_secs(),
        );
    }
    format!(
        "the engine did not answer on {} within {} seconds — see the log inside the {} distro (/var/log/intentic-engine.log).",
        record.host,
        limit.as_secs(),
        record.distro,
    )
}

/// Why the keeper ended before the engine answered, in a person's words: the clash it refused, or the end of its log.
fn keeper_ended(record: &EngineRecord, code: Option<i32>) -> String {
    let said = wsl::run_wsl(
        &[
            "-d",
            &record.distro,
            "-u",
            "root",
            "--exec",
            "sh",
            "-c",
            "cat /var/run/intentic-engine.refused 2>/dev/null; echo; tail -n 3 /var/log/intentic-engine.log 2>/dev/null",
        ],
        Duration::from_secs(20),
    )
    .map(|(_, out, err)| format!("{out}\n{err}"))
    .unwrap_or_default();
    if super::wsl_errors::broken_disk_attachment(&said) {
        return attachment_recovery_message(&said);
    }
    keeper_sentence(code, &said)
}

/// Pure: the sentence for a keeper that ended with `code`, from what the distro said (the refusal's owner on its first
/// line when there was one, then the log's last lines).
pub(super) fn keeper_sentence(code: Option<i32>, said: &str) -> String {
    if code == Some(KEEPER_READ_ONLY) {
        return super::wsl_errors::read_only_disk_message();
    }
    let mut lines = said.lines();
    let owner = lines.next().unwrap_or_default().trim();
    if code == Some(KEEPER_REFUSED) {
        let at = if owner.is_empty() {
            String::new()
        } else {
            format!(" (its bridge, docker0, is {owner})")
        };
        return format!(
            "another Docker engine is running inside WSL{at}. Every WSL distro shares one network, and two engines there undo each other's rules, so the intentic engine did not start beside it. Stop that engine (in its distro: sudo systemctl disable --now docker), or keep your sandboxes on it, then try again."
        );
    }
    let tail: Vec<&str> = lines
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    let headline = format!(
        "the engine stopped as it started ({}){}",
        code.map(|code| format!("exit {code}"))
            .unwrap_or_else(|| "no exit code".to_string()),
        if tail.is_empty() {
            String::new()
        } else {
            format!(": {}", tail.join(" / "))
        }
    );
    // A WSL error whose cause is outside WSL (a network driver's) says what to do about it (2026-11-21).
    match super::wsl_errors::known(said) {
        Some((problem, fix)) => ui::explain(&headline, Some(problem), Some(fix)),
        None => headline,
    }
}

fn engine_answers(record: &EngineRecord) -> bool {
    docker::engine_with_env(
        &record.host,
        &record.cert_path,
        Path::new(&record.bin),
        Duration::from_secs(5),
    )
    .up()
}

/// The Run key's value: one per distro, so a test engine beside the real one never replaces its sign-in start.
fn autostart_value(distro: &str) -> String {
    if distro == DISTRO {
        "IntenticEngine".to_string()
    } else {
        format!("IntenticEngine-{distro}")
    }
}

const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";

/// The Run value's command: `ic engine start --quiet` in a console nobody sees. Explorer gives a console program it
/// starts at sign-in a console of its own, and that console is a window (a Windows Terminal tab) for as long as the start
/// takes (radarsu-rog, 2026-10-13). `conhost.exe --headless` hosts it with no window, and ships with every Windows that
/// runs WSL 2; the machine agent's windowless `intentic-launch.exe` is not on a PC that has ic alone. Without a
/// SystemRoot to find conhost by, ic is started as it is.
fn autostart_command(system_root: Option<&str>, ic: &Path) -> String {
    let start = format!("\"{}\" engine start --quiet", ic.display());
    match system_root {
        Some(root) => format!("\"{root}\\System32\\conhost.exe\" --headless {start}"),
        None => start,
    }
}

/// Pure: the data of the Run value `value` in what `reg query` printed, or None when it names no such value.
fn run_value_data<'a>(listing: &'a str, value: &str) -> Option<&'a str> {
    listing.lines().find_map(|line| {
        let rest = line.trim_start().strip_prefix(value)?;
        let data = rest.trim_start().strip_prefix("REG_SZ")?;
        Some(data.trim())
    })
}

/// The ic the sign-in start runs: the installed one, else this one when it is an ic.exe.
fn autostart_ic() -> Option<PathBuf> {
    paths::ic_exe().filter(|path| path.is_file()).or_else(|| {
        std::env::current_exe()
            .ok()
            .filter(|path| path.file_name().is_some_and(|name| name == "ic.exe"))
    })
}

fn write_autostart(distro: &str, ic: &Path) -> Result<(), String> {
    let system_root = std::env::var("SystemRoot").ok();
    let command = autostart_command(system_root.as_deref(), ic);
    let value = autostart_value(distro);
    let (code, _, stderr) = docker::run_bounded(
        "reg",
        &[
            "add", RUN_KEY, "/v", &value, "/t", "REG_SZ", "/d", &command, "/f",
        ],
        Duration::from_secs(15),
    )
    .map(|ran| (ran.code.unwrap_or(-1), ran.stdout, ran.stderr))
    .map_err(|fail| fail.0)?;
    if code != 0 {
        return Err(stderr);
    }
    Ok(())
}

/// What an install does at its last step but one: a PC that never chose gets `always` (it was set up to run sandboxes,
/// and a set-up PC always started its engine at sign-in), then the sign-in entry that setting wants.
fn register_autostart(distro: &str) -> Result<(), String> {
    if kept::mode().is_none() {
        kept::save_mode(Mode::Always)?;
    }
    reconcile_sign_in(distro);
    Ok(())
}

/// The app's own Run value (the desktop app's autostart.rs `VALUE`): when it is there, the app starts at sign-in and
/// starts the engine itself.
const APP_RUN_VALUE: &str = "Intentic";

/// Where Windows' Startup apps (Task Manager, Settings) keeps whether each Run value may start.
const STARTUP_APPROVED_KEY: &str =
    r"HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

fn run_value_registered(value: &str) -> bool {
    docker::run_bounded(
        "reg",
        &["query", RUN_KEY, "/v", value],
        Duration::from_secs(15),
    )
    .is_ok_and(|ran| run_value_data(&ran.stdout, value).is_some())
}

/// The engine's sign-in entry made to match the setting (background.rs `engine_entry_wanted`): written, or rewritten to
/// this ic's windowless command when an older one wrote it, while `always` wants it and the app does not start at sign-in
/// itself; taken away otherwise. A value the person switched off in Startup apps keeps its name, so it stays off there.
/// `IC_ENGINE_AUTOSTART=0` (a test engine) leaves the Run key alone.
fn reconcile_sign_in(distro: &str) {
    if std::env::var("IC_ENGINE_AUTOSTART").as_deref() == Ok("0") {
        return;
    }
    let value = autostart_value(distro);
    let app_entry = distro == DISTRO && run_value_registered(APP_RUN_VALUE);
    let wanted = background::engine_entry_wanted(mode(), app_entry);
    let registered = docker::run_bounded(
        "reg",
        &["query", RUN_KEY, "/v", &value],
        Duration::from_secs(15),
    )
    .ok()
    .and_then(|ran| run_value_data(&ran.stdout, &value).map(str::to_string));
    if !wanted {
        if registered.is_some() {
            let _ = unregister_autostart(distro);
        }
        return;
    }
    let Some(ic) = autostart_ic() else {
        ui::note(&format!(
            "could not register intentic engine autostart — neither {} nor the running ic.exe exists.",
            paths::ic_exe()
                .map(|path| path.display().to_string())
                .unwrap_or_else(|| "~/.intentic/ic/bin/ic.exe".to_string())
        ));
        return;
    };
    let system_root = std::env::var("SystemRoot").ok();
    if registered.as_deref() != Some(autostart_command(system_root.as_deref(), &ic).as_str()) {
        let _ = write_autostart(distro, &ic);
    }
}

fn unregister_autostart(distro: &str) -> Result<(), String> {
    let value = autostart_value(distro);
    let _ = docker::run_bounded(
        "reg",
        &["delete", RUN_KEY, "/v", &value, "/f"],
        Duration::from_secs(15),
    );
    Ok(())
}

/// The WSL distros a record about to be rewritten serves (an install over an existing engine keeps them).
fn existing_wsl() -> Vec<String> {
    EngineRecord::load()
        .map(|record| record.wsl)
        .unwrap_or_default()
}

fn replace_linux_binaries(distro: &str) -> Result<(), String> {
    let tgz = fetch::ensure_pinned(
        pins::DOCKER_LINUX_URL,
        &pins::linux_tgz_name(),
        pins::DOCKER_LINUX_SHA256,
    )?;
    let tgz_win = tgz.to_string_lossy();
    let script = format!(
        r#"set -eu
TGZ="$(wslpath -a '{tgz_win}')"
WORK=/tmp/intentic-engine-update
rm -rf "$WORK" && mkdir -p "$WORK"
tar -xzf "$TGZ" -C "$WORK"
# Beside the old one and moved over it: an engine that is handed over still runs the old one.
for b in dockerd containerd containerd-shim-runc-v2 runc docker-init docker-proxy; do
  install -m 755 "$WORK/docker/$b" "/usr/local/bin/$b.new"
  mv -f "/usr/local/bin/$b.new" "/usr/local/bin/$b"
done
rm -rf "$WORK"
"#
    );
    wsl::run_wsl(
        &["-d", distro, "-u", "root", "--exec", "true"],
        Duration::from_secs(30),
    )?;
    let (code, _, stderr) = wsl::run_wsl(
        &["-d", distro, "-u", "root", "--exec", "sh", "-c", &script],
        Duration::from_secs(120),
    )?;
    if code != 0 {
        return Err(stderr);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_engine_another_keeper_brings_up_is_named_as_such_when_it_never_answers() {
        let record = EngineRecord {
            engine: "intentic".into(),
            host: "tcp://127.0.0.1:2378".into(),
            cert_path: String::new(),
            bin: String::new(),
            version: "1.1.0".into(),
            active: true,
            distro: "intentic-engine".into(),
            pipe: None,
            wsl: Vec::new(),
            engined: None,
        };
        let waiting = not_answering(&record, Duration::from_secs(120), true);
        assert!(waiting.contains("keeper is already running in the intentic-engine distro"));
        assert!(waiting.contains("ic engine restart"));
        let silent = not_answering(&record, Duration::from_secs(120), false);
        assert!(silent.contains("/var/log/intentic-engine.log"));
    }

    #[test]
    fn a_keeper_that_refused_names_the_engine_it_found_and_what_to_do() {
        let sentence = keeper_sentence(Some(3), "172.17.0.1/16\nlog line\n");
        assert!(sentence.contains("another Docker engine is running inside WSL"));
        assert!(sentence.contains("172.17.0.1/16"));
        assert!(sentence.contains("systemctl disable --now docker"));
        let read_only = keeper_sentence(Some(6), "\n");
        assert!(read_only.contains("can only be read"));
        assert!(read_only.contains("ic engine restart --wsl"));
        let crashed = keeper_sentence(Some(1), "\nfailed to start daemon: x\n");
        assert!(crashed.contains("exit 1"));
        assert!(crashed.contains("failed to start daemon: x"));
        let winsock = keeper_sentence(Some(-1), "\nKod błędu: Wsl/Service/0x80072747\n");
        assert!(winsock.starts_with("the engine stopped as it started (exit -1)"));
        assert!(winsock
            .contains("\n   fix:     open a terminal as administrator, run netsh winsock reset"));
    }

    #[test]
    fn the_default_distro_keeps_its_old_run_key_and_any_other_gets_its_own() {
        assert_eq!(autostart_value(DISTRO), "IntenticEngine");
        assert_eq!(
            autostart_value("intentic-engine-ci"),
            "IntenticEngine-intentic-engine-ci"
        );
    }

    #[test]
    fn the_sign_in_start_runs_in_a_console_with_no_window() {
        let ic = Path::new(r"C:\Users\a b\.intentic\ic\bin\ic.exe");
        assert_eq!(
            autostart_command(Some(r"C:\WINDOWS"), ic),
            r#""C:\WINDOWS\System32\conhost.exe" --headless "C:\Users\a b\.intentic\ic\bin\ic.exe" engine start --quiet"#
        );
        assert_eq!(
            autostart_command(None, ic),
            r#""C:\Users\a b\.intentic\ic\bin\ic.exe" engine start --quiet"#
        );
    }

    #[test]
    fn a_run_value_is_read_off_reg_query_and_only_under_its_own_name() {
        // As reg.exe printed it on radarsu-rog, 2026-10-13.
        let listing = "\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\r\n    IntenticEngine    REG_SZ    \"C:\\Users\\radar\\.intentic\\ic\\bin\\ic.exe\" engine start --quiet\r\n\r\n";
        assert_eq!(
            run_value_data(listing, "IntenticEngine"),
            Some(r#""C:\Users\radar\.intentic\ic\bin\ic.exe" engine start --quiet"#)
        );
        assert_eq!(
            run_value_data(listing, "IntenticEngine-intentic-engine-ci"),
            None
        );
        let ci = "    IntenticEngine-intentic-engine-ci    REG_SZ    x\r\n";
        assert_eq!(run_value_data(ci, "IntenticEngine"), None);
        assert_eq!(run_value_data("", "IntenticEngine"), None);
    }
}
