use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use intentic_ic_client::{Stop, EVENTS_ENV};

use crate::scripts::{self, Host, ScriptRun};
use crate::setup_link::{RecreateArgs, SetupArgs, SyncArgs};
use crate::state::{AppState, Face, SessionEnd, Settings};

type CommandResult<T> = Result<T, String>;

// The prefix @intentic/sandbox-run derives every per-sandbox object from, duplicated here because this process has
// no Node, and held to the run contract's names.fixture.json by a test below. It is the ONLY thing about the container shape this app knows (to find the sandbox a setup just made, and
// to tail a log): what runs and what should run is `ic`'s to say, and this app asks it.
const CONTAINER_PREFIX: &str = "intentic-sandbox-";

/* This struct describes the app, not the machine running it. */
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopInfo {
    pub version: String,
    pub os: String,
    pub app_url: String,
    pub platform_url: String,
    /// This installation's own id, which This device's analytics send their events under — the same value the
    /// workspace window is marked with, so both faces report as one app (state.rs).
    pub install_id: String,
    pub analytics_allowed: bool,
    /// This install is the team's own (launch.rs `telemetry_internal`): every event says `internal: true`.
    pub telemetry_internal: bool,
    /// Seconds a Docker start waits for its engine before it answers `tookTooLong`.
    pub engine_limit_seconds: u64,
    /// Seconds an `ic sandbox fix` may run before it is stopped (fix.rs).
    pub fix_limit_seconds: u64,
}

/// What this build calls itself. `INTENTIC_VERSION` is stamped by build.rs from the release build's own
/// environment (build-desktop.sh); a checkout that was not built by it says `0.0.0`, which is the value
/// every "is this a real release" decision below reads.
pub const VERSION: &str = env!("INTENTIC_VERSION");

/* THE `ic` A SCRIPT DOWNLOADS HAS TO BE THIS APP'S OWN `ic`. */
pub fn ic_url(version: &str) -> Option<String> {
    if version.is_empty() || version == "0.0.0" {
        return None;
    }
    Some(format!(
        "https://github.com/intentic/intentic/releases/download/v{version}"
    ))
}

/// Tell every GUI-spawned script INTENTIC_NO_PROMPT: no console/stdin means prompting would hang; unanswered prompts must refuse.
/// IC_VERSION is a floor alongside pinned IC_URL, so newer installed ic versions survive app operations.
/// INTENTIC_IC_PATH offers the bundled intentic-ic before network download, but only when its --version exactly matches the pin.
/// Unpinned 0.0.0 dev builds and staging placeholders still download rather than installing a mismatched bundled binary.
pub(crate) fn app_env(version: &str) -> Vec<(String, String)> {
    app_env_with(version, bundled_ic())
}

/// [`app_env`] for a run that starts the machine agent and no `ic`: an agent from before the events would hand the ask on
/// to every `ic` it starts from then on.
pub(crate) fn agent_env(version: &str) -> Vec<(String, String)> {
    let mut env = app_env(version);
    env.retain(|(name, _)| name != EVENTS_ENV);
    env
}

/// [`app_env`] with the bundled `ic` given rather than looked for, so the tests decide whether there is one.
fn app_env_with(version: &str, ic: Option<std::path::PathBuf>) -> Vec<(String, String)> {
    let mut env: Vec<(String, String)> = vec![("INTENTIC_NO_PROMPT".into(), "1".into())];
    if let Some(url) = ic_url(version) {
        env.push(("IC_URL".into(), url));
        env.push(("IC_VERSION".into(), version.to_string()));
        // The same floor for the machine agent (its install.ts `AGENT_FLOOR_ENV`): one at this release or newer sets
        // up without asking the release channel and every WSL side first, which held a folder's setup 30 s once.
        env.push(("INTENTIC_AGENT_FLOOR".into(), version.to_string()));
    }
    // Whatever `ic` the run starts says what it does in events, which every reader here takes (scripts.rs `follow`).
    env.push((EVENTS_ENV.into(), "1".into()));
    if let Some(ic) = ic {
        env.push(("INTENTIC_IC_PATH".into(), ic.to_string_lossy().into_owned()));
    }
    env.extend(scripts::engine_env_pairs());
    env
}

/// The `ic` beside this app's own executable, `intentic-ic[.exe]` where every installer puts it, when it is there.
pub(crate) fn bundled_ic() -> Option<std::path::PathBuf> {
    let exe = std::env::current_exe().ok()?;
    bundled_ic_beside(&exe)
}

fn bundled_ic_beside(exe: &std::path::Path) -> Option<std::path::PathBuf> {
    let name = if cfg!(windows) {
        "intentic-ic.exe"
    } else {
        "intentic-ic"
    };
    let path = exe.parent()?.join(name);
    path.is_file().then_some(path)
}

#[tauri::command]
pub fn desktop_info(state: State<'_, AppState>) -> DesktopInfo {
    DesktopInfo {
        version: VERSION.into(),
        os: std::env::consts::OS.into(),
        app_url: state.app_url(),
        platform_url: state.platform_url(),
        install_id: state.install_id(),
        analytics_allowed: crate::launch::analytics_allowed(),
        telemetry_internal: crate::launch::telemetry_internal(),
        engine_limit_seconds: scripts::ENGINE_LIMIT.as_secs(),
        fix_limit_seconds: crate::fix::LIMIT.as_secs(),
    }
}

/* DOES A DOCKER DAEMON ANSWER RIGHT NOW — asked on its own, and off the main thread. */
#[tauri::command]
pub async fn docker_ready() -> bool {
    tauri::async_runtime::spawn_blocking(scripts::docker_ready)
        .await
        .unwrap_or(false)
}

/* STARTING THE ENGINE THIS MACHINE'S SANDBOX NEEDS — see scripts.rs for why nothing else does it. */

/// Is a socket listening at all? The cheap question, for a screen that has to decide whether to offer
/// anything before it can afford to wait on `docker info`.
#[tauri::command]
pub async fn docker_listening() -> bool {
    tauri::async_runtime::spawn_blocking(scripts::engine_listening)
        .await
        .unwrap_or(false)
}

/// How far a start got, for the card to switch on: the wire spelling of [`scripts::EngineOutcome`], with the
/// reason carried beside it rather than inside it so one shape covers all six.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerStart {
    /// `ready` | `notInstalled` | `wouldNotStart` | `notAllowed` | `tookTooLong` | `broken`.
    pub outcome: &'static str,
    /// Docker's own last words. The card shows them under its sentence; empty when there are none.
    pub detail: String,
}

impl From<scripts::EngineOutcome> for DockerStart {
    fn from(outcome: scripts::EngineOutcome) -> DockerStart {
        use scripts::EngineOutcome::{
            Broken, NotAllowed, NotInstalled, Ready, TookTooLong, WouldNotStart,
        };
        let (outcome, detail) = match outcome {
            Ready => ("ready", String::new()),
            NotInstalled(detail) => ("notInstalled", detail),
            WouldNotStart(detail) => ("wouldNotStart", detail),
            NotAllowed(detail) => ("notAllowed", detail),
            TookTooLong(detail) => ("tookTooLong", detail),
            Broken(detail) => ("broken", detail),
        };
        DockerStart { outcome, detail }
    }
}

/// Start Docker Desktop and wait for its engine. The card keeps its own clock against [`scripts::ENGINE_LIMIT`]
/// (`engine_limit_seconds` in [`DesktopInfo`]), which is the whole of what there is to say while it waits.
///
/// Minutes long by design and deliberately NOT a `CommandResult`: every way this ends is an answer the screen
/// has a sentence for, and an `Err` would collapse five of them into one error string.
#[tauri::command]
pub async fn docker_start() -> DockerStart {
    tauri::async_runtime::spawn_blocking(|| {
        DockerStart::from(scripts::bring_engine_up(scripts::ENGINE_LIMIT))
    })
    .await
    .unwrap_or_else(|error| DockerStart {
        outcome: "wouldNotStart",
        detail: error.to_string(),
    })
}

/// Bring Docker Desktop's own window up — the button beside a card that has just said to look at it, because
/// its welcome screen and its sign-in are the two things this app cannot answer for anybody.
#[tauri::command]
pub async fn docker_open() -> CommandResult<()> {
    tauri::async_runtime::spawn_blocking(|| match scripts::start_docker_desktop(true) {
        Ok(()) => Ok(()),
        Err(scripts::StartTrouble::NotInstalled(problem))
        | Err(scripts::StartTrouble::Failed(problem)) => Err(problem),
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Whether a sandbox has ever run on THIS machine — what makes a stopped Docker this app's problem rather
/// than somebody else's preference (state.rs).
#[tauri::command]
pub fn hosts_sandboxes(state: State<'_, AppState>) -> bool {
    state.hosts_sandboxes()
}

/* TAKEN, NOT READ — the same rule [`take_pending_recreate`] has always had, and for a sharper reason here. */
#[tauri::command]
pub fn take_pending_setup(state: State<'_, AppState>) -> Option<SetupArgs> {
    state.pending.lock().unwrap().take()
}

/// Taken, not read: a recreate request is consumed by the main window's This device, which picks it up once, so a window
/// reopened later does not re-run an update the user already ran.
#[tauri::command]
pub fn take_pending_recreate(state: State<'_, AppState>) -> Option<RecreateArgs> {
    state.pending_recreate.lock().unwrap().take()
}

/// Taken, not read, for the sharpest reason of the three: the pairing token inside is single-use, and a
/// request delivered twice would spend it on a run nobody is watching.
#[tauri::command]
pub fn take_pending_sync(state: State<'_, AppState>) -> Option<SyncArgs> {
    state.pending_sync.lock().unwrap().take()
}

/// Everything a setup invocation needs beyond the link itself: the origins to fall back on, whether Docker
/// already answers, and any image override. Split from [`setup_script`] so that builder is a pure function of
/// its inputs — the argument assembly is the one part of this app that the host it targets never gets to
/// verify, since the Windows installer is cross-built on Linux and its `.ps1` conventions first execute on a
/// user's machine.
pub struct SetupContext {
    /// Used when the link carries no `platform` of its own.
    pub platform_url: String,
    pub app_url: String,
    pub docker_ready: bool,
    pub sandbox_image: Option<String>,
    pub host: Host,
    /// This build's version — the release its `ic` download is pinned to. See [`ic_url`].
    pub version: String,
    /* The install flow asks its one question exactly once, and on this path there is no terminal to ask it on — so the run happens TWICE. */
    pub consented: bool,
    /// This PC's check (`ic docker prepare --dry-run`, onboarding.rs) found it ready moments ago and its engine answers:
    /// connect.ps1 skips examining it again (`INTENTIC_PC_READY`, 2026-10-21).
    pub pc_ready: bool,
}

impl SetupContext {
    pub(crate) fn of(app: &AppHandle, consented: bool) -> SetupContext {
        let state = app.state::<AppState>();
        let host = Host::current();
        SetupContext {
            platform_url: state.platform_url(),
            app_url: state.app_url(),
            // Only Unix uses this answer, to decide whether the whole script must be elevated. On Windows the
            // script is never elevated: `ic docker prepare` checks and raises each prerequisite itself. Asking
            // `docker info` here can spend tens of seconds waiting for a stopped daemon, after the setup face
            // has appeared but before its first command starts.
            docker_ready: setup_docker_ready(host, scripts::docker_ready),
            sandbox_image: std::env::var("INTENTIC_SANDBOX_IMAGE")
                .ok()
                .filter(|image| !image.is_empty()),
            host,
            version: VERSION.to_string(),
            consented,
            pc_ready: host == Host::Windows && crate::onboarding::ready_moments_ago(),
        }
    }
}

/// The image a setup here runs: `INTENTIC_SANDBOX_IMAGE` in a build pointed at a local one, else `ic`'s own default.
pub(crate) fn setup_image() -> String {
    std::env::var("INTENTIC_SANDBOX_IMAGE")
        .ok()
        .filter(|image| !image.is_empty())
        .unwrap_or_else(|| "ghcr.io/intentic/sandbox:stable".to_string())
}

/// Whether this machine holds the image a setup runs, so the setup's pull has at most a release's new layers to bring
/// down, and none once the launch's download has refreshed it (onboarding.rs): what a folder's dialog and its progress
/// are drawn by (project.rs). Asked briefly, since a stopped engine makes this a "no" rather than a reason to wait.
pub(crate) fn sandbox_image_ready() -> bool {
    scripts::docker_output(
        &["image", "inspect", "--format", "{{.Id}}", &setup_image()],
        std::time::Duration::from_secs(5),
    )
    .is_ok()
}

/// Whether this setup needs the Docker probe before it can select its launch shape.
///
/// Windows always delegates the decision to `ic docker prepare`, which can report requirements and raise only
/// the individual operations that need administrator approval. Keeping the probe out of this synchronous path
/// lets a setup begin promptly when Docker Desktop is installed but its daemon is stopped.
fn setup_docker_ready(host: Host, probe: impl FnOnce() -> bool) -> bool {
    host == Host::Unix && probe()
}

/* THE WHOLE ONBOARDING, as an argument vector: connect.sh / connect.ps1 with the setup code the SPA minted. */
pub fn setup_script(args: &SetupArgs, ctx: &SetupContext) -> ScriptRun {
    let mut env: Vec<(String, String)> = app_env(&ctx.version);
    env.push((
        "PLATFORM_URL".into(),
        args.platform_url
            .clone()
            .unwrap_or_else(|| ctx.platform_url.clone()),
    ));
    // The daemon emits CORS only for the origins WEB_ORIGIN names, and the origin that will call it is the one
    // this app's workspace window loads. Identical to the hosted default in production; the reason a desktop
    // build pointed at a local SPA (INTENTIC_APP_URL) still reaches its sandbox.
    env.push(("WEB_ORIGIN".into(), ctx.app_url.clone()));
    if let Some(token) = args.cf_token.clone().filter(|token| !token.is_empty()) {
        env.push(("CF_TOKEN".into(), token));
    }
    if let Some(dir) = args.sync_dir.clone().filter(|dir| !dir.is_empty()) {
        env.push(("SYNC_DIR".into(), dir));
    }
    // A folder of this computer as the sandbox's project (project.rs): synced with `/work/<name>`, not with
    // `/work` itself, and marked a project so nothing of the sandbox's own is written into it.
    if let Some(project) = args.project.clone().filter(|_| args.sync_dir.is_some()) {
        env.push(("SYNC_REMOTE_DIR".into(), format!("/work/{project}")));
        env.push(("SYNC_PROJECT".into(), "1".into()));
    }
    if let Some(image) = ctx.sandbox_image.clone() {
        env.push(("SANDBOX_IMAGE".into(), image));
    }
    // No `INTENTIC_REUSE_IMAGE` (2026-10-25): a setup that started on the copy this machine held started a fresh install's
    // first sandbox on whatever release an earlier one left, already behind. `ic` asks the registry for `:stable` even
    // with a copy here (seconds when it is current), and runs the copy when the registry cannot be reached.

    /* Elevate only to install Docker, and only when there is none — the same trade the setup screen's "I already have Docker" checkbox makes. */
    let elevate = ctx.host == Host::Unix && !ctx.docker_ready;
    if elevate || (ctx.host == Host::Windows && ctx.consented) {
        env.push(("INSTALL_DOCKER".into(), "1".into()));
    }
    // Found ready moments ago, by the same `ic docker prepare` the script would run again: seconds of PowerShell and
    // WMI saved on every setup (4 s at the median, 10 s at p90). Never for a consented run, which is there to change
    // this PC.
    if ctx.host == Host::Windows && ctx.pc_ready && !ctx.consented {
        env.push(("INTENTIC_PC_READY".into(), "1".into()));
    }

    ScriptRun {
        file: ctx.host.script("connect.sh", "connect.ps1"),
        args: match ctx.host {
            Host::Windows => vec!["-SetupCode".into(), args.code.clone(), "-Yes".into()],
            Host::Unix => vec![args.code.clone(), "-y".into()],
        },
        env,
        elevate,
        host: ctx.host,
    }
}

/// End a run and everything it started (scripts.rs). There was no way to do this: the setup card's own
/// "you can close this — the install keeps going" was the whole of the offer, so a run that had gone wrong
/// could be abandoned but not stopped, and the next attempt then raced the one still going.
#[tauri::command]
pub async fn run_stop(id: String) -> CommandResult<()> {
    tauri::async_runtime::spawn_blocking(move || scripts::stop(&id))
        .await
        .map_err(|error| error.to_string())?
}

/// Show a run's transcript in the machine's own file manager, selected. The file is written for every run
/// (scripts.rs); this is the button that finds it, because "it is in a dot-directory under your profile" is
/// an instruction most people will not follow at the moment an install has just failed on them.
#[tauri::command]
pub fn reveal_log(app: AppHandle, path: String) -> CommandResult<()> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .reveal_item_in_dir(std::path::PathBuf::from(path))
        .map_err(|error| format!("could not open the log folder: {error}"))
}

/// Open an address in the machine's default browser, or on Intentic OS's screen on the app's link card (shell.rs
/// `open_link`). A local window's page is LOCAL content and gets no link handler of its own (windows.rs
/// `show_files_window`), so a `target="_blank"` on it opens nothing at all: WebView2 drops that press without raising
/// its new-window event, and the window that would have answered it is the workspace's.
#[tauri::command]
pub fn open_url(app: AppHandle, url: String) -> CommandResult<()> {
    if !crate::windows::hosted::openable(&url) {
        return Err(format!(
            "{url} is not a web, mail or phone link, so it is not opened"
        ));
    }
    crate::shell::open_link(&app, &url).map_err(|error| format!("could not open {url}: {error}"))
}

/// The run id a handed-over setup streams under, on This device and in a Quit's question (windows.rs `quit_now`).
pub const SETUP_RUN: &str = "setup";

/// `install` is the user's answer to the requirements list — see [`SetupContext::consented`]. False on the
/// first attempt of any setup, which is why a machine that needs changes reports them instead of making them.
#[tauri::command]
pub async fn setup_run(app: AppHandle, args: SetupArgs, install: bool) -> CommandResult<()> {
    *app.state::<AppState>().pending.lock().unwrap() = None;
    // A run that starts is a run that is no longer parked: whatever the restart was for has been picked up,
    // and leaving the file would re-offer this same setup on the next launch.
    app.state::<AppState>().clear_parked_setup();

    let name = args.name.clone();
    let project = args.clone();
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // The sandbox image, fetched ahead while the setup installs Docker (prefetch.rs); left running however it ends.
        crate::prefetch::begin_for_setup(&handle, install);
        // This computer's own sandbox going up drives the same docker: a setup handed over meanwhile waits its turn
        // (folder_setup.rs waits for this one the same way), woken by its run's end (scripts.rs `forget`).
        crate::changes::wait_while(crate::folder_setup::running, std::time::Duration::MAX);
        // The machine agent being put in place ahead (agent_install.rs) would be downloaded a second time beside it.
        crate::agent_install::wait();
        // A setup an earlier launch left going (a crash, or a quit from before a quit stopped it) is stopped first: two
        // `ic connect`s at once race for one sandbox's row and one docker (scripts.rs `stop_left_running`, 2026-10-12).
        if let Some(left) = scripts::stop_left_running(&handle, SETUP_RUN) {
            eprintln!(
                "intentic: stopped the setup an earlier launch left running (pid {}, {} sandbox)",
                left.pid,
                if left.sandbox_id.is_some() && left.sandbox_id == args.sandbox_id {
                    "the same"
                } else {
                    "another"
                }
            );
        }
        let run = setup_script(&args, &SetupContext::of(&handle, install));
        let spawned = scripts::mark_on_spawn(&handle, SETUP_RUN, args.sandbox_id.clone());
        let ran = scripts::run_told(&handle, SETUP_RUN, run, Some(spawned));
        // Followed to its end here, however it ended: nothing of it is left going for the next setup to stop.
        scripts::unmark(&handle, SETUP_RUN);
        // However it ended (done, failed, stopped, or stopped to ask for another restart, which writes the entry
        // again), the next sign-in has nothing to start this app for any more (resume.rs).
        crate::resume::settle(&handle);
        ran
    })
    .await
    .map_err(|error| error.to_string())??;

    // A setup that finished is a sandbox running here, whatever it ended up being called: from now on this
    // machine's stopped Docker is this app's to start (scripts.rs).
    app.state::<AppState>().remember_hosts_sandboxes();

    // The script names the container after the slug it derived, so the row it just created is the one slug we
    // did not have a moment ago. Remembering the display name here is why the manager can show "work" instead
    // of a twelve-hex id — docker knows only the container name. A setup the app made itself knows its slug already,
    // read off the address its code was minted for (project.rs), which no other container can be mistaken for.
    let slug = project
        .slug
        .clone()
        .filter(|slug| crate::setup_link::is_slug(slug))
        .or_else(newest_slug);
    if let (Some(name), Some(slug)) = (name.filter(|name| !name.is_empty()), slug.as_ref()) {
        app.state::<AppState>().remember_name(slug, Some(&name));
    }
    // A folder that asked for this sandbox has it now: opening the folder again reaches this one (project.rs).
    crate::project::remember(&app, &project);
    Ok(())
}

/* Turning WSL2 on is the ordinary first step of a Windows install, and it does nothing at all until the machine reboots. */

/// Park this setup, ask Windows to start this app after the next sign-in, and restart.
#[tauri::command]
pub fn restart_for_setup(app: AppHandle, args: SetupArgs) -> CommandResult<()> {
    app.state::<AppState>()
        .park_setup(&args, SessionEnd::Restart);
    end_session(SessionEnd::Restart)
}

/* A SETUP HANDED OVER WHILE THIS PC STILL NEEDS ITS OWN SETUP (src/device/pcSetup/pcGate.ts) waits for that setup, which may
 * restart Windows on its way: parked here as a restart parks one, it comes back after that restart (`resumable_setup`)
 * and carries on by itself. It goes when it runs (`setup_run`) or is given up (`forget_resumable_setup`). Nothing is
 * ended here: this PC's own setup asks for its restart itself (onboarding.rs). */
#[tauri::command]
pub fn park_setup_for_pc(app: AppHandle, args: SetupArgs) {
    app.state::<AppState>()
        .park_setup(&args, SessionEnd::Restart);
}

/* THE OTHER THING WINDOWS ONLY DOES BETWEEN SESSIONS, and the requirement that had no button. */
#[tauri::command]
pub fn sign_out_for_setup(app: AppHandle, args: SetupArgs) -> CommandResult<()> {
    app.state::<AppState>()
        .park_setup(&args, SessionEnd::SignOut);
    end_session(SessionEnd::SignOut)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResumableSetup {
    pub args: SetupArgs,
    /// How long ago it was parked.
    pub aged_seconds: u64,
    /// How old its code is: a setup code lives 30 minutes, and this is the only thing on either side of a restart
    /// that knows how much of that is left. The window decides what to do with it (a fresh code, past ~20 minutes).
    pub code_age_seconds: u64,
    /// Which way the session ended for it, so the card can tell a sign-out that did not take from a first
    /// ask.
    pub how: SessionEnd,
}

fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|since| since.as_secs())
        .unwrap_or(0)
}

/// How old a parked setup's code is: since it was minted, or, for a setup parked by a version that did not keep that,
/// since the park, the least it can be. Saturating, because a clock that moved backwards over the restart (they do)
/// must read as "just now" rather than as an age of eighteen quintillion seconds.
pub fn code_age(minted_at: Option<u64>, saved_at: u64, now: u64) -> u64 {
    now.saturating_sub(minted_at.unwrap_or(saved_at))
}

#[tauri::command]
pub fn resumable_setup(state: State<'_, AppState>) -> Option<ResumableSetup> {
    let parked = state.parked_setup()?;
    let now = unix_now();
    Some(ResumableSetup {
        code_age_seconds: code_age(parked.args.minted_at, parked.saved_at, now),
        args: parked.args,
        aged_seconds: now.saturating_sub(parked.saved_at),
        how: parked.how,
    })
}

/// Given up on (the reader backed out, or its code ran out): the file goes, and with it the entry that would start this
/// app at the next sign-in for it (resume.rs).
#[tauri::command]
pub async fn forget_resumable_setup(app: AppHandle) {
    app.state::<AppState>().clear_parked_setup();
    let _ = tauri::async_runtime::spawn_blocking(move || crate::resume::settle(&app)).await;
}

/* A FRESH CODE FOR THE SAME SANDBOX (2026-10-08).
 *
 * A code lives thirty minutes from its minting (the platform's setup-code.ts), and a Windows setup with two restarts in
 * it can take longer than that: it came back to a code the claim refused, and "Try again" ran the same dead code again.
 * The app mints one itself, with the workspace's session, as it does for a folder's own sandbox (folder_setup.rs). */

/// What asking for a fresh code came back with.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum FreshCode {
    /// The same setup, on the code the platform hands out for its sandbox now.
    Code { args: Box<SetupArgs> },
    /// Nobody is signed in here to ask with: the workspace's setup page is the way to a code.
    SignedOut,
    /// The platform said no (a sandbox gone, or not this account's), or the setup names no sandbox to ask for.
    Refused { reason: String },
    /// No answer at all: the network, as in the first seconds after a sign-in. Worth asking again.
    Unreached { reason: String },
}

/// The setup on what the platform minted. The platform hands back the code it already holds while that one lives
/// (setup-code.ts `heldCodeFor`), so the same code keeps the age it had; only a new one starts its thirty minutes now.
pub(crate) fn renewed(args: &SetupArgs, minted: crate::project::Minted, now: u64) -> FreshCode {
    match minted {
        crate::project::Minted::Code { code, .. } => FreshCode::Code {
            args: Box::new(SetupArgs {
                minted_at: if code == args.code {
                    args.minted_at
                } else {
                    Some(now)
                },
                code,
                ..args.clone()
            }),
        },
        crate::project::Minted::SignedOut => FreshCode::SignedOut,
        crate::project::Minted::Refused(reason) => FreshCode::Refused { reason },
    }
}

/// A fresh code for the sandbox `args` is for, asked of the platform with the session the calling window's webview
/// holds (every window shares the workspace's, account.rs).
#[tauri::command]
pub async fn setup_fresh_code(
    app: AppHandle,
    window: tauri::Webview,
    args: SetupArgs,
) -> FreshCode {
    let Some(sandbox_id) = args
        .sandbox_id
        .clone()
        .filter(|id| crate::setup_link::is_sandbox_id(id))
    else {
        return FreshCode::Refused {
            reason: "this setup names no sandbox to ask a code for".to_string(),
        };
    };
    // A link pointed at another platform (local development only) is that platform's to give a code for.
    let platform = app.state::<AppState>().platform_url();
    if args
        .platform_url
        .as_deref()
        .is_some_and(|url| url.trim_end_matches('/') != platform.trim_end_matches('/'))
    {
        return FreshCode::Refused {
            reason: "this setup's code is another platform's".to_string(),
        };
    }
    match crate::project::mint_code(&app, &window, &sandbox_id, args.profile.as_deref()).await {
        Ok(answered) => renewed(&args, crate::project::minted_code(answered), unix_now()),
        Err(reason) => FreshCode::Unreached { reason },
    }
}

#[cfg(windows)]
pub(crate) fn end_session(how: SessionEnd) -> CommandResult<()> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    // A failed registration is NOT a reason to refuse the restart: the setup is already on disk, and the user
    // opening the app themselves afterwards finds it there. Losing the automatic half is much better than
    // leaving somebody on a screen whose only button did nothing.
    if let Err(error) = crate::resume::register() {
        eprintln!("intentic: could not register the after-restart resume ({error}); the setup is saved and will resume when this app is next opened.");
    }
    // `/l` signs the session out and `/r` takes the machine down; both end with a sign-in, which is the only
    // event either of these requirements is actually waiting for. See [`session_end_args`] for why the restart
    // carries no countdown.
    crate::launch::exiting(match how {
        SessionEnd::Restart => crate::launch::ExitCause::Restart,
        SessionEnd::SignOut => crate::launch::ExitCause::SessionEnd,
    });
    let (verb, ended) = session_end_args(how);
    let done = std::process::Command::new("shutdown.exe")
        .args(&verb)
        .creation_flags(CREATE_NO_WINDOW)
        .status()
        .map_err(|error| {
            crate::launch::exiting(crate::launch::ExitCause::Unknown);
            format!("could not {ended} this PC: {error}")
        })?;
    if done.success() {
        return Ok(());
    }
    crate::launch::exiting(crate::launch::ExitCause::Unknown);
    Err(format!(
        "Windows refused the {ended}. Do it yourself and open Intentic again - your setup is saved."
    ))
}

/* NEVER A FORCED RESTART: the reader's other programs get to ask about their unsaved work. */
// This was `/r /t 10`, a ten-second warning. But `shutdown` documents that ANY timeout above 0 implies `/f`, which
// closes running programs without warning: a reader's unsaved document in another program was closed unasked, and so
// was this app with its webview mid-write. A user reported Intentic dead after exactly such a restart (2026-10-08).
// With `/t 0` Windows ends the session the way its own Restart button does: programs are asked, one with unsaved work
// can hold the restart, and Windows says so on screen. The setup is parked and the Run entry written before this runs
// (resume.rs), so a restart the reader puts off resumes whenever it does happen. `/l` takes no timeout and is never forced.
#[cfg_attr(not(windows), allow(dead_code))]
fn session_end_args(how: SessionEnd) -> (Vec<&'static str>, &'static str) {
    match how {
        SessionEnd::Restart => (
            vec!["/r", "/t", "0", "/c", "intentic: finishing Docker setup"],
            "restart",
        ),
        SessionEnd::SignOut => (vec!["/l"], "sign out"),
    }
}

/// Only Windows ever asks for this: no step of the Unix install needs a new session to take effect.
#[cfg(not(windows))]
pub(crate) fn end_session(_how: SessionEnd) -> CommandResult<()> {
    Err("nothing on this system needs a restart to finish installing.".to_string())
}

/* THE DOCKER ENGINE'S SIZE: the WSL guest on Windows, the Desktop VM on macOS, the host on Linux — the ceiling a sandbox's share is bounded by. */
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DockerEngine {
    pub memory_bytes: u64,
    pub cpus: u32,
}

/// `{{.MemTotal}} {{.NCPU}}`, read back. Anything unreadable is None, never a guess: a machine that will not say
/// its size is a form with no ceiling, which is honest, not a form with a wrong one.
pub fn engine_from(info: &str) -> Option<DockerEngine> {
    let mut fields = info.split_whitespace();
    let memory_bytes: u64 = fields.next()?.parse().ok()?;
    let cpus: u32 = fields.next()?.parse().ok()?;
    (memory_bytes > 0 && cpus > 0).then_some(DockerEngine { memory_bytes, cpus })
}

/// Async for [`docker_ready`]'s reason: `docker info` against a stopped daemon spends tens of seconds on the
/// socket, and nothing on the screen waits for this answer — the form draws its rails when it arrives.
#[tauri::command]
pub async fn docker_engine() -> Option<DockerEngine> {
    tauri::async_runtime::spawn_blocking(|| {
        scripts::docker_output(
            &["info", "--format", "{{.MemTotal}} {{.NCPU}}"],
            scripts::DOCKER_READ_LIMIT,
        )
        .ok()
        .and_then(|info| engine_from(&info))
    })
    .await
    .unwrap_or(None)
}

/// The slug of the most recently created sandbox — how a finished setup finds the row it just made without
/// re-deriving the script's slug rule (the hostname's leading label, or the connect token's digest) in a
/// second place. `docker ps` lists newest first, and the sidecar it created alongside is skipped.
fn newest_slug() -> Option<String> {
    let listing = scripts::docker_output(
        &[
            "ps",
            "-a",
            "--filter",
            &format!("name=^{CONTAINER_PREFIX}"),
            "--format",
            "{{.Names}}",
        ],
        scripts::DOCKER_READ_LIMIT,
    )
    .ok()?;
    newest_in(&listing)
}

/// The first sandbox's slug in a `docker ps` listing, newest first: never a tunnel sidecar's, and never a container an
/// update parked aside (`<slug>.previous`, ic's `PARKED_SUFFIX`), which is an older sandbox's, not a new one.
fn newest_in(listing: &str) -> Option<String> {
    listing
        .lines()
        .filter_map(|name| name.strip_prefix(CONTAINER_PREFIX))
        .find(|slug| !slug.starts_with("tunnel-") && crate::setup_link::is_slug(slug))
        .map(str::to_string)
}

/// Every sandbox on this machine as `ic sandbox list --json` reports it (the contract's `DeviceSandbox` rows: running
/// state, the share docker enforces, the shape each runs with, the shape saved for its next restart, the update
/// staged for it), with the name this app remembers for each. ic owns all of it; this app reads nothing off docker.
#[tauri::command]
pub async fn sandbox_list(app: AppHandle) -> CommandResult<Vec<serde_json::Value>> {
    let handle = app.clone();
    let rows = tauri::async_runtime::spawn_blocking(move || {
        scripts::ic_listing(&handle, list_script(Host::current(), VERSION))
    })
    .await
    .map_err(|error| error.to_string())??;
    let state = app.state::<AppState>();
    // A listing with a sandbox of this side's in it is the proof that this machine hosts one — and the only cheap proof
    // there is, since the next launch may find Docker stopped and be unable to ask anything at all. A listing with none
    // clears it, once nothing else could still need this machine's Docker (state.rs `forgets_hosting`, 2026-10-05).
    if rows
        .iter()
        .any(|row| row["keptElsewhere"].as_str().is_none())
    {
        state.remember_hosts_sandboxes();
    } else if state.hosts_sandboxes() {
        let machine_holds = crate::folder_setup::underway(&app);
        let trash_empty = tauri::async_runtime::spawn_blocking(ic_trash_empty)
            .await
            .unwrap_or(None);
        if crate::state::forgets_hosting(&rows, trash_empty, machine_holds) {
            state.forget_hosts_sandboxes();
        }
    }
    let roster = state.roster();
    Ok(rows
        .into_iter()
        .map(|mut row| {
            let known = row["slug"].as_str().and_then(|slug| state.name_of(slug));
            let (name, _) = crate::machine_face::names_of(&row, known, &roster.sandboxes);
            if let (Some(name), Some(fields)) = (name, row.as_object_mut()) {
                fields.insert("name".to_string(), serde_json::Value::String(name));
            }
            row
        })
        .collect())
}

/// Whether `ic`'s trash holds nothing a `restore` could bring back: a removed sandbox is a marker volume
/// (`intentic-trashed-<when>-<slug>`, ic's trash.rs) for its whole recovery window. `None` when Docker would not say,
/// which is a doubt and never a "nothing there". `ic` has no listing of its trash to ask instead.
fn ic_trash_empty() -> Option<bool> {
    scripts::docker_output(
        &[
            "volume",
            "ls",
            "--quiet",
            "--filter",
            "name=^intentic-trashed-",
        ],
        scripts::DOCKER_READ_LIMIT,
    )
    .ok()
    .map(|listing| listing.trim().is_empty())
}

/// ic's exit when sandboxes are being moved between engines on this PC (its main.rs guard), which recreate.ps1/.sh pass
/// through from every `ic sandbox` verb they run: nothing was changed. Usually a move whose process is still alive, and
/// the same press works once it is over; a move a quit or a crash cut short is put back by the verb itself first (issue
/// #48, 2026-11-20), and only when that cannot be done yet does ic answer 3 with its own words for it.
const EXIT_MOVING: i32 = 3;

/// What a sandbox verb run through recreate.ps1/.sh answers when it did not finish. `said` is ic's own stop, when the
/// run ended on one. _(2026-11-20) An update pressed while the installer's move was still copying
/// came back as "recreate.ps1 exited with status 3", in 3 s with no step: a refusal that changed nothing, read as a
/// failure with no word of why. ic's words win over this app's on a 3, since an interrupted move it could not undo yet
/// is a 3 too, and "try again once the move has finished" would send the reader to wait for a move nobody is running._
/// Pure.
pub fn sandbox_verb_failure(file: &str, code: Option<i32>, said: Option<String>) -> String {
    match code {
        Some(EXIT_MOVING) => said.unwrap_or_else(|| "Nothing was changed: this PC's sandboxes are being moved to another engine right now. Try again once the move has finished.".to_string()),
        Some(code) => format!("{file} exited with status {code}"),
        None => format!("{file} was terminated"),
    }
}

/// [`scripts::run`] for a sandbox verb: a refusal ic made because of a move between engines is said as one
/// ([`sandbox_verb_failure`]).
pub(crate) fn run_sandbox_verb(app: &AppHandle, id: &str, run: ScriptRun) -> Result<(), String> {
    let file = run.file;
    let ended = scripts::run_heard(app, id, run, None, None)?;
    if ended.success {
        return Ok(());
    }
    Err(sandbox_verb_failure(
        file,
        ended.code.filter(|_| !ended.timed_out),
        ended.said.stop().map(Stop::words),
    ))
}

/// The recreate shim with `ic`'s own verb behind the shim's switch for it: `recreate.sh <slug> --restart` /
/// `recreate.ps1 -Slug … -Restart`. The shim fetches this build's own `ic` first, as it does for every recreate, so
/// the verb is one this app knows `ic` has. Named on PowerShell, positional on sh, for [`setup_script`]'s reason.
fn ic_verb_script(
    slug: &str,
    verb: (&'static str, &'static str),
    rest: Vec<String>,
    host: Host,
    version: &str,
) -> ScriptRun {
    let mut args = match host {
        Host::Windows => vec!["-Slug".to_string(), slug.to_string()],
        Host::Unix => vec![slug.to_string()],
    };
    args.push(host.script(verb.0, verb.1).to_string());
    args.extend(rest);
    ScriptRun {
        file: host.script("recreate.sh", "recreate.ps1"),
        args,
        env: app_env(version),
        elevate: false,
        host,
    }
}

/// `ic sandbox list --json` through the shim, for a machine whose installed `ic` is missing or older than this app:
/// the shim's fetch is what brings it level, so the next listing asks the installed one again.
pub fn list_script(host: Host, version: &str) -> ScriptRun {
    ScriptRun {
        file: host.script("recreate.sh", "recreate.ps1"),
        args: vec![host.script("--list", "-List").to_string()],
        env: app_env(version),
        elevate: false,
        host,
    }
}

/// Start, stop or restart through `ic`, which powers the tunnel sidecar with its sandbox (down first, up last) and
/// turns a start or restart into the recreate that applies a shape saved for the next restart. Anything else is
/// refused rather than forwarded: this argument reaches the shim as its switch.
pub fn power_script(
    slug: &str,
    action: &str,
    host: Host,
    version: &str,
) -> Result<ScriptRun, String> {
    let switch = match action {
        "start" => ("--start", "-Start"),
        "stop" => ("--stop", "-Stop"),
        "restart" => ("--restart", "-Restart"),
        _ => return Err(format!("unknown sandbox action: {action}")),
    };
    Ok(ic_verb_script(slug, switch, Vec::new(), host, version))
}

/// Under the power id the screen's pane follows for these three verbs; a restart that applies a saved shape is a
/// recreate of a minute, so it streams like one.
#[tauri::command]
pub async fn sandbox_power(app: AppHandle, slug: String, action: String) -> CommandResult<()> {
    let run = power_script(&slug, &action, Host::current(), VERSION)?;
    let id = format!("power:{slug}");
    tauri::async_runtime::spawn_blocking(move || run_sandbox_verb(&app, &id, run))
        .await
        .map_err(|error| error.to_string())?
}

/// Recreate the sandbox on a different image — one script, three ways through it, exactly as the shim itself
/// takes them: `recreate.sh <slug>` pulls the fresh :stable base, `<slug> <sha256>` builds the owner-approved
/// environment overlay, and `<slug> --rollback` returns it to the image it ran before its last update. The SPA
/// shows all three as a command to paste on the host, because the daemon cannot recreate its own container;
/// this is that button.
///
/// Rollback wins over a hash rather than combining with one: they name two different destination images, and a
/// caller that asked for both has a bug that must not be resolved silently into a rebuild.
pub fn recreate_script(
    slug: &str,
    hash: Option<&str>,
    rollback: bool,
    host: Host,
    version: &str,
) -> ScriptRun {
    // Named on PowerShell, positional on sh — see setup_script for why the two are not interchangeable.
    let mut args = match host {
        Host::Windows => vec!["-Slug".into(), slug.to_string()],
        Host::Unix => vec![slug.to_string()],
    };
    if rollback {
        args.push(host.script("--rollback", "-Rollback").to_string());
    } else if let Some(hash) = hash.filter(|hash| !hash.is_empty()) {
        if host == Host::Windows {
            args.push("-Hash".into());
        }
        args.push(hash.to_string());
    }
    ScriptRun {
        file: host.script("recreate.sh", "recreate.ps1"),
        args,
        // recreate carries its own copy of the `ic` download block, so it needs the same pin the setup does.
        env: app_env(version),
        elevate: false,
        host,
    }
}

#[tauri::command]
pub async fn sandbox_recreate(
    app: AppHandle,
    slug: String,
    hash: Option<String>,
    rollback: bool,
) -> CommandResult<()> {
    let run = recreate_script(&slug, hash.as_deref(), rollback, Host::current(), VERSION);
    let id = format!("recreate:{slug}");
    tauri::async_runtime::spawn_blocking(move || run_sandbox_verb(&app, &id, run))
        .await
        .map_err(|error| error.to_string())?
}

/* A SANDBOX'S SHAPE, as the resources form sends it: the sandbox contract's SandboxShape, whole. */
#[derive(Serialize, Deserialize, Debug, PartialEq, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub struct Shape {
    /// Whole GiB, or null for the default share derived from this machine.
    pub memory_gib: Option<u32>,
    /// Whole cores, or null for every core.
    pub cpus: Option<u32>,
    pub privileged: bool,
    pub gpu: bool,
    /// Whole GiB of swap for the sandbox's workload, `Some(None)` for back to the default (a quarter of the memory cap,
    /// 1 to 4 GiB), and absent when the form did not carry it. Absent is sent as nothing at all rather than as null: an ic
    /// older than the field refuses a `--set` it does not know, and the form shows the field only where ic reported a swap.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub swap_gib: Option<Option<u32>>,
}

// A field that is there, null included, as `Some`: serde's own Option would read a present null as absent.
fn present<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Option<u32>>, D::Error> {
    Option::<u32>::deserialize(deserializer).map(Some)
}

/// `ic sandbox shape`'s arguments for a whole shape and when it takes effect (`now`, `nextRestart`), or `--forget` for
/// none. The shape goes as the contract's own object, one `--set FIELD=JSON` per field serialized from the struct the
/// form sent, and `when` as the contract's own word, which ic takes as it is: nothing here maps a field onto a flag,
/// so ic's own parser is the only place the spelling lives. Nothing is judged here; ic checks the shape against the
/// image's run contract.
pub fn shape_flags(shape: Option<&Shape>, when: &str) -> Result<Vec<String>, String> {
    let Some(shape) = shape else {
        return Ok(vec!["--forget".to_string()]);
    };
    if !matches!(when, "now" | "nextRestart") {
        return Err(format!("unknown time for a shape: {when}"));
    }
    let serde_json::Value::Object(fields) =
        serde_json::to_value(shape).map_err(|error| error.to_string())?
    else {
        return Err("a shape serializes to an object".to_string());
    };
    let mut args: Vec<String> = fields
        .iter()
        .flat_map(|(field, value)| ["--set".to_string(), format!("{field}={value}")])
        .collect();
    args.extend(["--when".to_string(), when.to_string()]);
    Ok(args)
}

/// `recreate.sh <slug> --shape <ic flags>` / `recreate.ps1 -Slug … -Shape <ic flags>`: everything after the switch
/// binds to the shim's remaining arguments and is forwarded whole to `ic sandbox shape`.
pub fn shape_script(
    slug: &str,
    shape: Option<&Shape>,
    when: &str,
    host: Host,
    version: &str,
) -> Result<ScriptRun, String> {
    Ok(ic_verb_script(
        slug,
        ("--shape", "-Shape"),
        shape_flags(shape, when)?,
        host,
        version,
    ))
}

/// Set a sandbox's shape now (a recreate onto the same image) or for its next restart through ic (nothing restarts),
/// or forget the one saved (`shape` absent). Under the recreate's own run id: the screen's pane for a row follows
/// that id whichever verb started it.
#[tauri::command]
pub async fn sandbox_shape(
    app: AppHandle,
    slug: String,
    shape: Option<Shape>,
    when: String,
) -> CommandResult<()> {
    let run = shape_script(&slug, shape.as_ref(), &when, Host::current(), VERSION)?;
    let id = format!("recreate:{slug}");
    tauri::async_runtime::spawn_blocking(move || run_sandbox_verb(&app, &id, run))
        .await
        .map_err(|error| error.to_string())?
}

/// Remove the sandbox into `ic`'s trash: `recreate.sh <slug> --remove` / `recreate.ps1 -Slug … -Remove`, which is
/// `ic sandbox remove <slug> -y`. Its containers go now; its /work and /history stay recoverable for a week
/// (`ic sandbox restore <slug>`), as they do when it is removed from any other door. This used to be cleanup.sh,
/// which deleted them on the spot. The shim passes `-y` itself: the confirmation is the dialog this app shows first.
pub fn remove_script(slug: &str, host: Host, version: &str) -> ScriptRun {
    ic_verb_script(slug, ("--remove", "-Remove"), Vec::new(), host, version)
}

/// A removal also has this machine's sync let go of the sandbox (2026-10-05): it used to forget only the display
/// name, and the machine agent went on syncing the folder of a sandbox that was gone until a new one was made for that
/// same folder (project.rs `forget_sandbox`). The platform id it falls back on is read before the name is forgotten.
#[tauri::command]
pub async fn sandbox_remove(app: AppHandle, slug: String) -> CommandResult<()> {
    let run = remove_script(&slug, Host::current(), VERSION);
    let id = format!("remove:{slug}");
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || run_sandbox_verb(&handle, &id, run))
        .await
        .map_err(|error| error.to_string())??;
    let sandbox_id = crate::project::sandbox_id_of_slug(&app, &slug);
    app.state::<AppState>().forget(&slug);
    // Not waited for: the row is done when its removal is, and the agent's answer goes to the log either way. The agent
    // is read again after, so the folder's binding goes with its pairing: without it Home's recents went on saying the
    // folder "has a sandbox" until something else happened to read the agent (2026-10-22).
    let forgotten = slug.clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::project::forget_sandbox(Some(&forgotten), sandbox_id.as_deref());
        crate::bindings::refresh(&app);
    });
    Ok(())
}

/* THE DESKTOP SYNC ENROLLMENT, as an argument vector: sync.sh / sync.ps1 with the pairing the SPA minted. */
pub fn sync_script(args: &SyncArgs, dir: Option<&str>, host: Host, version: &str) -> ScriptRun {
    let mut env = agent_env(version);
    env.push(("SANDBOX_URL".into(), args.url.clone()));
    env.push(("PAIR_TOKEN".into(), args.pair.clone()));
    if let Some(dir) = dir.filter(|dir| !dir.is_empty() && !args.mirror) {
        env.push(("SYNC_DIR".into(), dir.to_string()));
    }
    if args.takeover && !args.mirror {
        env.push(("TAKEOVER".into(), "1".into()));
    }
    // A folder of this computer as a project of a hosted sandbox (project.rs `sync_project`): synced with
    // `/work/<name>` rather than `/work`, and marked a project, exactly as a local project's setup does
    // (`setup_script`). Only beside a folder: with none there is nothing of the user's to call a project.
    if let Some(project) = args
        .project
        .as_ref()
        .filter(|_| !args.mirror && dir.is_some_and(|dir| !dir.is_empty()))
    {
        env.push(("SYNC_REMOTE_DIR".into(), format!("/work/{project}")));
        env.push(("SYNC_PROJECT".into(), "1".into()));
    }
    ScriptRun {
        file: host.script("sync.sh", "sync.ps1"),
        args: Vec::new(),
        env,
        // Runs as the user by design — the agent installs into ~/.intentic/machine and registers per-user
        // login entries, and nothing about it needs root anywhere.
        elevate: false,
        host,
    }
}

/// Run the enrollment this window just collected a folder for. One at a time under the id the screen
/// watches; the events stream the same way every other run's do.
#[tauri::command]
pub async fn sync_run(app: AppHandle, args: SyncArgs, dir: Option<String>) -> CommandResult<()> {
    let run = sync_script(&args, dir.as_deref(), Host::current(), VERSION);
    tauri::async_runtime::spawn_blocking(move || scripts::run(&app, "sync-setup", run))
        .await
        .map_err(|error| error.to_string())?
}

/// How much already lives in a folder the user just picked — the one fact that turns the sync confirmation
/// from boilerplate into a sentence about THEIR files. Zero for a folder that does not exist yet (the picker
/// can create one), an error only for one that exists and cannot be read.
#[tauri::command]
pub async fn folder_entries(path: String) -> CommandResult<u32> {
    tauri::async_runtime::spawn_blocking(move || match std::fs::read_dir(&path) {
        Ok(entries) => Ok(entries.count().min(u32::MAX as usize) as u32),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(0),
        Err(error) => Err(format!("could not read {path}: {error}")),
    })
    .await
    .map_err(|error| error.to_string())?
}

/// What this machine's agent is doing — the sandboxes that may work on this device, the folders sync keeps in
/// step, the ports it put on localhost, and whether the one resident loop behind all of it is alive.
///
/// None of it was reachable from this app before. `syncDir` rides the setup link into `connect.sh` and is never
/// heard from again, so the window that exists to be the no-terminal way to run a sandbox could say a container
/// was up and nothing at all about the sync the same setup had just configured. The only place those facts lived
/// was `intentic-machine status`, in a terminal.
///
/// Returned as the agent's raw JSON rather than parsed here: this process has no schema for it (no Node), the
/// webview does, and re-stating the shape in Rust would be one more thing to keep in lockstep. `None` means no
/// machine agent is installed — which the screen renders as a fact about the device, not as a failure.
#[tauri::command]
pub async fn machine_report() -> CommandResult<Option<String>> {
    tauri::async_runtime::spawn_blocking(scripts::sync_report)
        .await
        .map_err(|error| error.to_string())?
}

/// Restart this device's agent loop from the window, instead of naming the two commands for someone to type in a
/// terminal on the computer this app is already running on.
#[tauri::command]
pub async fn machine_restart() -> CommandResult<String> {
    tauri::async_runtime::spawn_blocking(scripts::agent_restart)
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn sandbox_logs(slug: String, tail: u32) -> CommandResult<String> {
    tauri::async_runtime::spawn_blocking(move || {
        scripts::logs_tail(&format!("{CONTAINER_PREFIX}{slug}"), tail)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// The workspace in the place of the window that asked — the main window's, or a folder window's, which it replaces
/// (windows.rs `show_workspace_from`) — at the app's root, or at a path under it.
///
/// The path is what makes the workspace's own screens reachable from this computer's: This device and the workspace's
/// Devices tab manage the same containers on the same machine through two different doors, and a finished setup
/// hands back to the page that is waiting for it. `show_workspace_at` already navigates an open workspace window.
///
/// ASYNC, because on a launch into This computer there is no workspace window yet and this is what builds it. A
/// synchronous command runs on the main thread inside WebView2's own callback, and on Windows a webview built there
/// waits on that callback to return: the event loop stops for good, so neither the × nor the tray's Quit is ever
/// handled (Tauri's `WebviewWindowBuilder` known issue). An async one runs off that thread, and the build is handed
/// to the event loop like any other. The answer arrives once the workspace is up, which is what the press waits on.
#[tauri::command]
pub async fn workspace_open(app: AppHandle, window: tauri::Webview, path: Option<String>) {
    // A local window's own press that names the workspace: a sandbox on its switcher, Back to the workspace, Devices'
    // All devices, Settings' way to what only the workspace does. Nothing the app runs calls this (windows/present.rs).
    let press = crate::windows::present::Press::by(crate::windows::present::Asked::Page);
    // When the workspace window is already showing the offline machine face, stay on it and route in place rather than
    // sending it back to the unreachable hosted origin (2026-12-18). When it has not loaded a live hosted workspace yet
    // (absent or sitting on offline.html) and this computer hosts sandboxes, fall back to the face if the platform does
    // not answer; an already-live hosted workspace skips the probe entirely.
    if crate::machine_face::FACE_BUILT && crate::windows::workspace_is_machine_face(&app) {
        crate::windows::show_machine_face_at(&app, press, path.as_deref(), Some(&window));
        return;
    }
    if crate::machine_face::FACE_BUILT
        && app.state::<AppState>().hosts_sandboxes()
        && crate::windows::workspace_is_offline_or_absent(&app)
        && !crate::machine_face::answers(
            &app.state::<AppState>().app_url(),
            crate::machine_face::PROBE_LIMIT,
        )
        .await
    {
        crate::windows::show_machine_face_at(&app, press, path.as_deref(), Some(&window));
        return;
    }
    crate::windows::show_workspace_from(&app, press, path.as_deref(), &window);
}

/// What the local shell and This device need to know about this install to decide what they offer: whether there is
/// an account to go back to (the way to agents is the workspace, not a sign-in), which face the app was last used
/// through, whether this machine hosts a sandbox (its Docker is This device's business), and the folder the main
/// window opens on.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HomeFacts {
    pub account_seen: bool,
    pub last_face: Face,
    pub hosts_sandboxes: bool,
    pub home_folder: String,
}

#[tauri::command]
pub fn home_facts(state: State<'_, AppState>) -> HomeFacts {
    HomeFacts {
        account_seen: state.account_seen(),
        last_face: state.last_face(),
        hosts_sandboxes: state.hosts_sandboxes(),
        home_folder: state.home_folder().display().to_string(),
    }
}

/* WHERE THE INSTALL HAS GOT TO, as This device draws it (src/device/useDevice.ts `progressShown`). The web's
 * `DesktopSetupReport` reads the same object (its environments/desktop.ts): a field added here is optional there. */
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupReport {
    pub name: Option<String>,
    /// `running`, `waiting` (stopped for the requirements list to be answered), `failed`, `stopped` (by the
    /// user) or `done`.
    pub state: String,
    pub percent: f64,
    /// "Step 4 of 10".
    pub position: Option<String>,
    /// "about 3 min left".
    pub remaining: Option<String>,
    /// The running step's phase id, for the page's analytics rather than its screen.
    pub step: Option<String>,
    /// On `waiting`, what the question asks: `consent`, `restart` or `signOut`. The page words a restart as a
    /// restart, and keeps saying so after the card is put away, since the PC is still waiting for it. `pcSetup`: the
    /// setup is parked until this PC's own setup (Docker/WSL, onboarding.rs) is done, and carries on by itself then.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub waiting_for: Option<String>,
    /// On `waiting`, the requirement ids on the card, for the page's analytics: never their sentences.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub requirements: Option<Vec<String>>,
    /// Milliseconds since the epoch when the app sent this report. While a setup is `running` or `waiting` the app
    /// sends its current report again at least every 5 s (src/device/setup.ts `HEARTBEAT_MS`), so the page can tell a
    /// quiet step from an app that is gone; the field being there says the app does. Numbers here are f64, as
    /// `percent` is: a report the page never hears because one number came with a fraction is worse than the fraction.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<f64>,
    /// During `pulling-image`, the sandbox image's bytes downloaded so far and in all, when ic reports them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub downloaded: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub download_total: Option<f64>,
    /// The estimate behind `remaining`, in seconds, for the page's own logic.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remaining_seconds: Option<f64>,
}

/// This device reporting a setup's progress, on every change and at least every 5 s while it runs or waits, for the
/// workspace page (windows.rs `announce_setup`). Nothing is stored: a page that opens later hears the next one.
#[tauri::command]
pub fn setup_progress(app: AppHandle, report: SetupReport) {
    crate::windows::setup::announce_setup(&app, &report);
}

/// The calling window's page has measured its content (fitWindow.ts), in CSS pixels drawn at `ratio` device pixels
/// each: size that window to it. The window is the caller's own, handed to the command by Tauri, so a page can only
/// ever size the window it stands in.
#[tauri::command]
pub fn fit_to_content(
    app: AppHandle,
    window: tauri::WebviewWindow,
    height: f64,
    ratio: Option<f64>,
) {
    crate::windows::bounds::fit_to_content(&app, &window, height, ratio);
}

/* WHAT THE APP IS DOING ABOUT ITS OWN VERSION — read on mount, then followed on `desktop://update`. */
#[tauri::command]
pub fn update_state(app: AppHandle) -> crate::update::Stage {
    crate::update::stage(&app)
}

/// Take the offer: install the downloaded update and come back on it, or open the download page for a copy
/// that cannot install one (update.rs states which is which). Refusals and failures come back as words for the
/// screen; a successful install on Windows never answers, because it ends this process.
#[tauri::command]
pub async fn update_install(app: AppHandle) -> CommandResult<()> {
    tauri::async_runtime::spawn_blocking(move || crate::update::take_offer(&app))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn settings_get(state: State<'_, AppState>) -> Settings {
    state.settings.lock().unwrap().clone()
}

#[tauri::command]
pub fn settings_set(state: State<'_, AppState>, settings: Settings) {
    state.save_settings(settings);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_sandbox_verb_refused_for_a_move_says_so_and_any_other_exit_names_its_status() {
        assert!(sandbox_verb_failure("recreate.ps1", Some(3), None)
            .contains("being moved to another engine"));
        assert_eq!(
            sandbox_verb_failure("recreate.ps1", Some(1), Some("not this".into())),
            "recreate.ps1 exited with status 1"
        );
        assert_eq!(
            sandbox_verb_failure("recreate.sh", None, None),
            "recreate.sh was terminated"
        );
    }

    #[test]
    fn a_sandbox_verb_refused_for_an_interrupted_move_says_ics_own_words() {
        let said = Some(
            Stop::of(
                "Nothing was changed: a move between engines on this device was interrupted part-way, and is not undone yet.\n   fix:     run `ic engine move --abort` (or the desktop app's Prepare this PC) to put every sandbox back, then run the same command again.",
            )
            .words(),
        );
        let failure = sandbox_verb_failure("recreate.ps1", Some(3), said);
        assert!(failure.starts_with(
            "Nothing was changed: a move between engines on this device was interrupted"
        ));
        assert!(failure.contains("\nfix:"));
        assert!(failure.contains("run `ic engine move --abort`"));
    }

    /* `shutdown` documents that any `/t` above 0 implies `/f`: a forced restart closes the reader's unsaved work. */
    #[test]
    fn the_restart_never_forces_programs_closed() {
        let (restart, _) = session_end_args(SessionEnd::Restart);
        assert!(restart.contains(&"/r"));
        assert!(!restart.contains(&"/f"), "{restart:?}");
        let timeout = restart
            .iter()
            .position(|arg| *arg == "/t")
            .map(|at| restart[at + 1]);
        assert!(
            timeout.is_none() || timeout == Some("0"),
            "a timeout above 0 is a forced restart: {restart:?}"
        );
        let (sign_out, _) = session_end_args(SessionEnd::SignOut);
        assert_eq!(sign_out, vec!["/l"]);
    }

    /// The run contract's own record of the prefix (`@intentic/sandbox-run`), which `ic` and its TypeScript are held
    /// to as well, so the copy above cannot drift from the containers it finds.
    #[test]
    fn the_container_prefix_is_the_one_the_run_contract_records() {
        let shared: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../_shared/sandbox-run/src/names.fixture.json"
        ))
        .unwrap();
        assert_eq!(shared["containerPrefix"], CONTAINER_PREFIX);
    }

    /* Argument vectors are tested on both host types. */

    /// A version that looks like a release, so the pin below is exercised. `VERSION` itself is `0.0.0` in
    /// every build of this repo including the test one, which is deliberately the value that means "not a
    /// release" — a suite that used it would assert the fallback and never the thing that ships.
    const RELEASE: &str = "1.2.3";

    fn context(host: Host, docker_ready: bool) -> SetupContext {
        SetupContext {
            platform_url: "https://api.intentic.dev".into(),
            app_url: "https://app.intentic.dev".into(),
            docker_ready,
            sandbox_image: None,
            host,
            version: RELEASE.into(),
            // The default is the FIRST attempt of any setup — nothing agreed to yet. Every test that cares
            // about the second one says so.
            consented: false,
            pc_ready: false,
        }
    }

    /// A Windows PC found ready moments ago is not examined again by the script; a consented run, which is there to
    /// change the PC, always is, and so is every run elsewhere.
    #[test]
    fn a_pc_found_ready_moments_ago_is_not_examined_again() {
        let ready = SetupContext {
            pc_ready: true,
            ..context(Host::Windows, true)
        };
        assert_eq!(
            env_of(&setup_script(&setup_args("c"), &ready), "INTENTIC_PC_READY"),
            Some("1")
        );
        let agreed = SetupContext {
            consented: true,
            ..ready
        };
        assert_eq!(
            env_of(
                &setup_script(&setup_args("c"), &agreed),
                "INTENTIC_PC_READY"
            ),
            None
        );
        assert_eq!(
            env_of(
                &setup_script(&setup_args("c"), &context(Host::Windows, true)),
                "INTENTIC_PC_READY"
            ),
            None
        );
        let unix = SetupContext {
            pc_ready: true,
            ..context(Host::Unix, true)
        };
        assert_eq!(
            env_of(&setup_script(&setup_args("c"), &unix), "INTENTIC_PC_READY"),
            None
        );
    }

    #[test]
    fn windows_setup_does_not_wait_for_a_docker_probe_before_starting() {
        let mut probed = false;
        assert!(!setup_docker_ready(Host::Windows, || {
            probed = true;
            true
        }));
        assert!(
            !probed,
            "Windows delegates prerequisites to ic docker prepare"
        );

        assert!(setup_docker_ready(Host::Unix, || true));
        assert!(!setup_docker_ready(Host::Unix, || false));
    }

    fn setup_args(code: &str) -> SetupArgs {
        SetupArgs {
            code: code.into(),
            sandbox_id: None,
            name: None,
            cf_token: None,
            sync_dir: None,
            platform_url: None,
            project: None,
            slug: None,
            minted_at: None,
            profile: None,
        }
    }

    fn sync_args() -> SyncArgs {
        SyncArgs {
            url: "https://sandbox-abc.example.dev".into(),
            pair: "pair-token".into(),
            name: Some("work".into()),
            takeover: false,
            mirror: false,
            project: None,
            sandbox_id: None,
        }
    }

    fn env_of<'a>(run: &'a ScriptRun, key: &str) -> Option<&'a str> {
        run.env
            .iter()
            .find(|(name, _)| name == key)
            .map(|(_, value)| value.as_str())
    }

    #[test]
    fn setup_binds_the_code_positionally_on_sh_and_by_name_on_powershell() {
        let unix = setup_script(&setup_args("abc123"), &context(Host::Unix, true));
        assert_eq!(unix.file, "connect.sh");
        assert_eq!(unix.args, vec!["abc123", "-y"]);

        let windows = setup_script(&setup_args("abc123"), &context(Host::Windows, true));
        assert_eq!(windows.file, "connect.ps1");
        assert_eq!(windows.args, vec!["-SetupCode", "abc123", "-Yes"]);
        // The footgun stated as an assertion: a bare leading positional binds to connect.ps1's -PlatformUrl.
        assert_ne!(windows.args.first().map(String::as_str), Some("abc123"));
    }

    #[test]
    fn the_newest_sandbox_is_never_a_sidecar_or_a_container_an_update_parked() {
        let listing = "intentic-sandbox-tunnel-abc\nintentic-sandbox-work.previous\nintentic-sandbox-sandbox-2c8eb2c5b3a5\nintentic-sandbox-old\n";
        assert_eq!(newest_in(listing).as_deref(), Some("sandbox-2c8eb2c5b3a5"));
        assert_eq!(newest_in(""), None);
    }

    #[test]
    fn a_setup_never_starts_on_a_copy_of_the_image_without_asking_the_registry() {
        for host in [Host::Windows, Host::Unix] {
            // A copy this machine held from an earlier install would start a new sandbox releases behind.
            let setup = setup_script(&setup_args("c"), &context(host, true));
            assert_eq!(env_of(&setup, "INTENTIC_REUSE_IMAGE"), None);
            let update = recreate_script("work", None, false, host, RELEASE);
            assert_eq!(env_of(&update, "INTENTIC_REUSE_IMAGE"), None);
        }
    }

    #[test]
    fn setup_always_passes_the_dont_prompt_flag() {
        // No terminal to answer "other sandboxes are already running" in — without this the run hangs forever.
        assert!(setup_script(&setup_args("c"), &context(Host::Unix, true))
            .args
            .contains(&"-y".to_string()));
        assert!(
            setup_script(&setup_args("c"), &context(Host::Windows, true))
                .args
                .contains(&"-Yes".to_string())
        );
    }

    /* Shims download `ic` from `releases/latest` unless `IC_URL` overrides it. */
    /// A shape, for the lists below: every flow that runs the recreate shim is held to the same pin and the same
    /// silence, these included.
    fn shape() -> Shape {
        Shape {
            memory_gib: Some(12),
            cpus: None,
            privileged: false,
            gpu: true,
            swap_gib: None,
        }
    }

    #[test]
    fn every_script_fetches_the_cli_from_this_apps_own_release() {
        let pinned = "https://github.com/intentic/intentic/releases/download/v1.2.3";
        assert_eq!(ic_url(RELEASE).as_deref(), Some(pinned));
        for run in [
            setup_script(&setup_args("c"), &context(Host::Windows, false)),
            setup_script(&setup_args("c"), &context(Host::Unix, false)),
            recreate_script("work", None, false, Host::Windows, RELEASE),
            recreate_script("work", None, false, Host::Unix, RELEASE),
            shape_script("work", Some(&shape()), "now", Host::Windows, RELEASE).unwrap(),
            shape_script("work", Some(&shape()), "now", Host::Unix, RELEASE).unwrap(),
            power_script("work", "restart", Host::Windows, RELEASE).unwrap(),
            power_script("work", "restart", Host::Unix, RELEASE).unwrap(),
            list_script(Host::Windows, RELEASE),
            list_script(Host::Unix, RELEASE),
            // A removal downloads `ic` now too: it is the release's own `ic` that knows its trash.
            remove_script("work", Host::Windows, RELEASE),
            remove_script("work", Host::Unix, RELEASE),
        ] {
            assert_eq!(
                env_of(&run, "IC_URL"),
                Some(pinned),
                "{} must not fetch a different release's CLI",
                run.file
            );
            // The version the pin names, so a shim that finds exactly that `ic` installed fetches nothing.
            assert_eq!(env_of(&run, "IC_VERSION"), Some(RELEASE), "{}", run.file);
        }
    }

    #[test]
    fn a_build_that_is_not_a_release_still_takes_the_latest_cli() {
        // `tauri dev` out of a checkout has no matching GitHub release to pin to, so the shims' own default
        // is the only workable answer there.
        assert_eq!(ic_url("0.0.0"), None);
        assert_eq!(ic_url(""), None);
        let mut dev = context(Host::Windows, false);
        dev.version = "0.0.0".into();
        assert_eq!(
            env_of(&setup_script(&setup_args("c"), &dev), "IC_URL"),
            None
        );
        // Nor a version to skip the download by: a checkout's `ic` and a release's both say a number.
        assert_eq!(
            env_of(&setup_script(&setup_args("c"), &dev), "IC_VERSION"),
            None
        );
    }

    /// One variable of an [`app_env`], as [`env_of`] reads one off a run.
    fn var<'a>(env: &'a [(String, String)], key: &str) -> Option<&'a str> {
        env.iter()
            .find(|(name, _)| name == key)
            .map(|(_, value)| value.as_str())
    }

    /* THE `ic` THE INSTALLER PUT BESIDE THE APP IS WHAT A SHIM INSTALLS, when it is there and is this release's. */
    #[test]
    fn every_script_is_pointed_at_the_ic_this_install_carries() {
        let dir = std::env::temp_dir().join(format!("intentic-bundled-ic-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join(if cfg!(windows) {
            "intentic-desktop.exe"
        } else {
            "intentic-desktop"
        });
        let ic = dir.join(if cfg!(windows) {
            "intentic-ic.exe"
        } else {
            "intentic-ic"
        });
        // No file beside the app, or a folder by that name: nothing to name, and the shims download as before.
        assert_eq!(bundled_ic_beside(&exe), None);
        // Nor a plain `ic` there: the bundled one is never called that, so whatever is is not this install's.
        std::fs::write(dir.join(if cfg!(windows) { "ic.exe" } else { "ic" }), b"ic").unwrap();
        assert_eq!(bundled_ic_beside(&exe), None);
        std::fs::create_dir_all(&ic).unwrap();
        assert_eq!(bundled_ic_beside(&exe), None);
        std::fs::remove_dir(&ic).unwrap();
        std::fs::write(&ic, b"ic").unwrap();
        let found = bundled_ic_beside(&exe);
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(found.as_deref(), Some(ic.as_path()));

        let env = app_env_with(RELEASE, found);
        assert_eq!(var(&env, "INTENTIC_IC_PATH"), ic.to_str());
        // The pin the shim holds the copy to: it copies only an `ic` that answers exactly this release, and the
        // download stays pinned to the same one for when it does not.
        assert_eq!(var(&env, "IC_VERSION"), Some(RELEASE));
        assert_eq!(
            var(&env, "IC_URL"),
            Some("https://github.com/intentic/intentic/releases/download/v1.2.3")
        );
    }

    #[test]
    fn an_install_without_its_ic_still_downloads_this_release() {
        let env = app_env_with(RELEASE, None);
        assert_eq!(var(&env, "INTENTIC_IC_PATH"), None);
        assert_eq!(var(&env, "IC_VERSION"), Some(RELEASE));
        // The machine agent is held to the same release as a floor, never a ceiling (install.ts `meetsFloor`).
        assert_eq!(var(&env, "INTENTIC_AGENT_FLOOR"), Some(RELEASE));
        assert_eq!(var(&env, "INTENTIC_NO_PROMPT"), Some("1"));
        // A build that is not a release names its file all the same, and pins nothing for a shim to match it against:
        // the shims copy only a pinned `ic`, so `tauri dev` and a 0.0.0 installer download exactly as they did.
        let dev = app_env_with(
            "0.0.0",
            Some(std::path::PathBuf::from("/opt/Intentic/intentic-ic")),
        );
        assert_eq!(
            var(&dev, "INTENTIC_IC_PATH"),
            Some("/opt/Intentic/intentic-ic")
        );
        assert_eq!(var(&dev, "IC_VERSION"), None);
        assert_eq!(var(&dev, "INTENTIC_AGENT_FLOOR"), None);
        // What the app passes is whatever is beside it right now, and the same for every flow.
        assert_eq!(
            var(&app_env(RELEASE), "INTENTIC_IC_PATH").map(std::path::PathBuf::from),
            bundled_ic()
        );
    }

    /* The child has no window, no console and closed stdin. */
    #[test]
    fn no_script_this_window_spawns_is_allowed_to_prompt() {
        for run in [
            setup_script(&setup_args("c"), &context(Host::Windows, false)),
            setup_script(&setup_args("c"), &context(Host::Unix, false)),
            recreate_script("work", None, false, Host::Windows, RELEASE),
            shape_script("work", None, "now", Host::Windows, RELEASE).unwrap(),
            power_script("work", "stop", Host::Windows, RELEASE).unwrap(),
            list_script(Host::Windows, RELEASE),
            remove_script("work", Host::Windows, RELEASE),
            remove_script("work", Host::Unix, RELEASE),
            sync_script(
                &sync_args(),
                Some("/home/ada/projects"),
                Host::Unix,
                RELEASE,
            ),
            sync_script(&sync_args(), None, Host::Windows, RELEASE),
        ] {
            assert_eq!(
                env_of(&run, "INTENTIC_NO_PROMPT"),
                Some("1"),
                "{} could stop on a question nobody can answer",
                run.file
            );
        }
    }

    #[test]
    fn setup_carries_the_origins_the_daemon_needs() {
        let run = setup_script(&setup_args("c"), &context(Host::Unix, true));
        assert_eq!(
            env_of(&run, "PLATFORM_URL"),
            Some("https://api.intentic.dev")
        );
        // WEB_ORIGIN is the workspace window's origin, not the platform's — the daemon emits CORS for it.
        assert_eq!(env_of(&run, "WEB_ORIGIN"), Some("https://app.intentic.dev"));
    }

    #[test]
    fn a_links_own_platform_overrides_the_configured_one() {
        let mut args = setup_args("c");
        args.platform_url = Some("http://localhost:6480".into());
        let run = setup_script(&args, &context(Host::Unix, true));
        assert_eq!(env_of(&run, "PLATFORM_URL"), Some("http://localhost:6480"));
        // ...and only that one: the SPA origin still comes from this install's settings.
        assert_eq!(env_of(&run, "WEB_ORIGIN"), Some("https://app.intentic.dev"));
    }

    #[test]
    fn optional_values_ride_only_when_they_carry_something() {
        let bare = setup_script(&setup_args("c"), &context(Host::Unix, true));
        assert_eq!(env_of(&bare, "CF_TOKEN"), None);
        assert_eq!(env_of(&bare, "SYNC_DIR"), None);
        assert_eq!(env_of(&bare, "SANDBOX_IMAGE"), None);

        let mut args = setup_args("c");
        args.cf_token = Some("cf-token".into());
        args.sync_dir = Some("~/intentic/work".into());
        let mut ctx = context(Host::Unix, true);
        ctx.sandbox_image = Some("registry.example/sandbox:test".into());
        let full = setup_script(&args, &ctx);
        assert_eq!(env_of(&full, "CF_TOKEN"), Some("cf-token"));
        assert_eq!(env_of(&full, "SYNC_DIR"), Some("~/intentic/work"));
        assert_eq!(
            env_of(&full, "SANDBOX_IMAGE"),
            Some("registry.example/sandbox:test")
        );

        // An empty string is not a value — it would override the script's own default with nothing.
        let mut empty = setup_args("c");
        empty.cf_token = Some(String::new());
        empty.sync_dir = Some(String::new());
        let run = setup_script(&empty, &context(Host::Unix, true));
        assert_eq!(env_of(&run, "CF_TOKEN"), None);
        assert_eq!(env_of(&run, "SYNC_DIR"), None);
    }

    #[test]
    fn elevation_is_asked_for_only_to_install_docker_on_unix() {
        let needed = setup_script(&setup_args("c"), &context(Host::Unix, false));
        assert!(needed.elevate);
        assert_eq!(env_of(&needed, "INSTALL_DOCKER"), Some("1"));

        // Docker already answers: nothing on this path needs root.
        let unneeded = setup_script(&setup_args("c"), &context(Host::Unix, true));
        assert!(!unneeded.elevate);
        assert_eq!(env_of(&unneeded, "INSTALL_DOCKER"), None);

        // Windows never elevates the SCRIPT — `ic docker prepare` raises the individual steps that need
        // administrator through Windows' own prompt.
        let windows = setup_script(&setup_args("c"), &context(Host::Windows, false));
        assert!(!windows.elevate);
    }

    /* THE TWO PASSES OF A WINDOWS SETUP, which is the whole shape of "ask once" on a screen with no terminal. */
    #[test]
    fn windows_only_pre_consents_after_the_user_has_seen_the_list() {
        let first = setup_script(&setup_args("c"), &context(Host::Windows, false));
        assert_eq!(
            env_of(&first, "INSTALL_DOCKER"),
            None,
            "the first pass must ask, not act"
        );

        let mut agreed = context(Host::Windows, false);
        agreed.consented = true;
        let second = setup_script(&setup_args("c"), &agreed);
        assert_eq!(env_of(&second, "INSTALL_DOCKER"), Some("1"));
        assert!(
            !second.elevate,
            "the pre-consent is not an elevation - Windows asks for that itself, per step"
        );
    }

    /// The consent rides on what the USER answered, not on what this app's own Docker probe happened to see a
    /// moment earlier. Those two can disagree — a Docker Desktop that stopped between the probe and the run —
    /// and the second pass must not turn into a run that stops to ask a question nobody can answer.
    #[test]
    fn the_windows_pre_consent_follows_the_answer_rather_than_the_probe() {
        for docker_ready in [true, false] {
            let mut agreed = context(Host::Windows, docker_ready);
            agreed.consented = true;
            assert_eq!(
                env_of(&setup_script(&setup_args("c"), &agreed), "INSTALL_DOCKER"),
                Some("1"),
                "docker_ready={docker_ready}"
            );
        }
    }

    #[test]
    fn recreate_passes_the_slug_and_the_optional_hash_per_host() {
        assert_eq!(
            recreate_script("work", None, false, Host::Unix, RELEASE).args,
            vec!["work"]
        );
        assert_eq!(
            recreate_script("work", Some("deadbeef"), false, Host::Unix, RELEASE).args,
            vec!["work", "deadbeef"]
        );
        assert_eq!(
            recreate_script("work", None, false, Host::Windows, RELEASE).args,
            vec!["-Slug", "work"]
        );
        assert_eq!(
            recreate_script("work", Some("deadbeef"), false, Host::Windows, RELEASE).args,
            vec!["-Slug", "work", "-Hash", "deadbeef"]
        );
        assert_eq!(
            recreate_script("work", None, false, Host::Unix, RELEASE).file,
            "recreate.sh"
        );
        assert_eq!(
            recreate_script("work", None, false, Host::Windows, RELEASE).file,
            "recreate.ps1"
        );
    }

    /* The rollback spelling, per host — the flag the sh shim reads and the switch the ps1 declares are two different strings for one button. */
    #[test]
    fn rollback_is_a_flag_on_sh_and_a_switch_on_powershell() {
        assert_eq!(
            recreate_script("work", None, true, Host::Unix, RELEASE).args,
            vec!["work", "--rollback"]
        );
        assert_eq!(
            recreate_script("work", None, true, Host::Windows, RELEASE).args,
            vec!["-Slug", "work", "-Rollback"]
        );
    }

    #[test]
    fn a_rollback_never_carries_a_digest() {
        // Two different destination images; a caller asking for both is a bug, not a rebuild.
        assert_eq!(
            recreate_script("work", Some("deadbeef"), true, Host::Unix, RELEASE).args,
            vec!["work", "--rollback"]
        );
        assert_eq!(
            recreate_script("work", Some("deadbeef"), true, Host::Windows, RELEASE).args,
            vec!["-Slug", "work", "-Rollback"]
        );
    }

    #[test]
    fn an_empty_hash_is_an_update_not_an_overlay_build() {
        // `recreate.sh <slug> ""` would build an overlay pinned to no digest; the update path passes no hash.
        assert_eq!(
            recreate_script("work", Some(""), false, Host::Unix, RELEASE).args,
            vec!["work"]
        );
        assert_eq!(
            recreate_script("work", Some(""), false, Host::Windows, RELEASE).args,
            vec!["-Slug", "work"]
        );
    }

    /* THE SHAPE, PER HOST: the shim's own switch first, then the contract's shape as `ic sandbox shape --set` pairs behind it. */
    #[test]
    fn a_shape_forwards_ics_flags_behind_the_shims_own_switch_per_host() {
        let unix =
            shape_script("work", Some(&shape()), "nextRestart", Host::Unix, RELEASE).unwrap();
        assert_eq!(unix.file, "recreate.sh");
        assert_eq!(
            unix.args,
            vec![
                "work",
                "--shape",
                "--set",
                "cpus=null",
                "--set",
                "gpu=true",
                "--set",
                "memoryGib=12",
                "--set",
                "privileged=false",
                "--when",
                "nextRestart"
            ]
        );
        let windows = shape_script("work", None, "nextRestart", Host::Windows, RELEASE).unwrap();
        assert_eq!(windows.file, "recreate.ps1");
        assert_eq!(windows.args, vec!["-Slug", "work", "-Shape", "--forget"]);
        assert!(shape_script("work", Some(&shape()), "later", Host::Unix, RELEASE).is_err());
    }

    /* POWER GOES THROUGH ic, so a Restart here applies a shape saved for the next restart, as it does from every other door. */
    #[test]
    fn power_is_ics_verb_behind_the_shims_switch_and_nothing_else_is_forwarded() {
        assert_eq!(
            power_script("work", "restart", Host::Unix, RELEASE)
                .unwrap()
                .args,
            vec!["work", "--restart"]
        );
        assert_eq!(
            power_script("work", "stop", Host::Windows, RELEASE)
                .unwrap()
                .args,
            vec!["-Slug", "work", "-Stop"]
        );
        assert!(power_script("work", "rm", Host::Unix, RELEASE).is_err());
        assert_eq!(list_script(Host::Unix, RELEASE).args, vec!["--list"]);
        assert_eq!(list_script(Host::Windows, RELEASE).args, vec!["-List"]);
    }

    /* A shape off the wire is whole: a missing field is a refusal, not a "leave it". */
    #[test]
    fn a_shape_off_the_wire_is_whole() {
        let parsed: Shape =
            serde_json::from_str(r#"{"memoryGib":null,"cpus":8,"privileged":false,"gpu":true}"#)
                .unwrap();
        assert_eq!(
            parsed,
            Shape {
                memory_gib: None,
                cpus: Some(8),
                privileged: false,
                gpu: true,
                swap_gib: None,
            }
        );
        assert!(serde_json::from_str::<Shape>(r#"{"cpus":8}"#).is_err());
    }

    /* swapGib rides only when the form carried it: a number, or null for the default; never invented for an older ic. */
    #[test]
    fn swap_is_sent_only_when_the_form_carried_it() {
        let read = |json: &str| serde_json::from_str::<Shape>(json).unwrap();
        let base = r#""memoryGib":12,"cpus":null,"privileged":false,"gpu":false"#;
        let flags = |shape: &Shape| shape_flags(Some(shape), "now").unwrap().join(" ");
        assert_eq!(
            read(&format!("{{{base},\"swapGib\":3}}")).swap_gib,
            Some(Some(3))
        );
        assert!(flags(&read(&format!("{{{base},\"swapGib\":3}}"))).contains("--set swapGib=3"));
        assert!(
            flags(&read(&format!("{{{base},\"swapGib\":null}}"))).contains("--set swapGib=null")
        );
        assert!(!flags(&read(&format!("{{{base}}}"))).contains("swapGib"));
    }

    /// The engine's size as `docker info` prints it for the form's rails. Unreadable is None, never a guess.
    #[test]
    fn the_engines_size_is_read_off_docker_info() {
        assert_eq!(
            engine_from("21474836480 12\n"),
            Some(DockerEngine {
                memory_bytes: 21_474_836_480,
                cpus: 12
            })
        );
        assert_eq!(engine_from(""), None);
        assert_eq!(engine_from("0 12"), None);
        assert_eq!(engine_from("not numbers"), None);
    }

    /* A REMOVAL GOES TO ic's TRASH, as it does from every other door: the shim's own switch, never cleanup, which deletes on the spot. */
    #[test]
    fn remove_is_ics_trash_behind_the_shims_switch_per_host() {
        let unix = remove_script("work", Host::Unix, RELEASE);
        assert_eq!(unix.file, "recreate.sh");
        assert_eq!(unix.args, vec!["work", "--remove"]);

        let windows = remove_script("work", Host::Windows, RELEASE);
        assert_eq!(windows.file, "recreate.ps1");
        assert_eq!(windows.args, vec!["-Slug", "work", "-Remove"]);
    }

    /* THE SHIM HAS TO TAKE EVERY SWITCH THIS APP HANDS IT: recreate.ps1 first runs on a user's machine, so a switch it does not declare is caught here or by them. */
    #[test]
    fn every_switch_the_app_hands_the_recreate_shim_is_one_it_takes() {
        let scripts = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../_site/site/public/scripts");
        let read = |name: &str| {
            std::fs::read_to_string(scripts.join(name))
                .unwrap_or_else(|error| panic!("{name} is readable: {error}"))
        };
        let (sh, ps1) = (read("recreate.sh"), read("recreate.ps1"));
        let runs = |host: Host| {
            vec![
                recreate_script("work", None, true, host, RELEASE),
                shape_script("work", None, "now", host, RELEASE).unwrap(),
                power_script("work", "start", host, RELEASE).unwrap(),
                power_script("work", "stop", host, RELEASE).unwrap(),
                power_script("work", "restart", host, RELEASE).unwrap(),
                remove_script("work", host, RELEASE),
            ]
        };
        // sh: a case label, alone (`--remove)`) or among others (`--start | --stop | --restart)`).
        for run in runs(Host::Unix) {
            let switch = &run.args[1];
            assert!(
                sh.contains(&format!("{switch})")) || sh.contains(&format!("{switch} |")),
                "recreate.sh has no case for {switch}, which this app passes it"
            );
        }
        // PowerShell: a declared switch. An undeclared one lands in the remaining-arguments catch-all, where no mode
        // reads it, and the button runs something other than what it says.
        for run in runs(Host::Windows) {
            let switch = run.args[2].trim_start_matches('-');
            assert!(
                ps1.contains(&format!("[switch]${switch},")),
                "recreate.ps1 declares no -{switch}, which this app passes it"
            );
        }
        assert!(sh.contains("--list)"));
        assert!(ps1.contains("[switch]$List,"));
    }

    #[test]
    fn no_flow_but_setup_ever_elevates() {
        assert!(!recreate_script("work", None, false, Host::Unix, RELEASE).elevate);
        assert!(
            !shape_script("work", Some(&shape()), "now", Host::Unix, RELEASE)
                .unwrap()
                .elevate
        );
        assert!(
            !power_script("work", "restart", Host::Unix, RELEASE)
                .unwrap()
                .elevate
        );
        assert!(!remove_script("work", Host::Unix, RELEASE).elevate);
        assert!(!sync_script(&sync_args(), Some("/home/ada"), Host::Unix, RELEASE).elevate);
    }

    /* The sync enrollment binds EVERYTHING through env and nothing positionally — the same delivery the pasted one-liners use. */
    #[test]
    fn sync_enrollment_rides_entirely_on_env_on_both_hosts() {
        let unix = sync_script(
            &sync_args(),
            Some("/home/ada/projects/app"),
            Host::Unix,
            RELEASE,
        );
        assert_eq!(unix.file, "sync.sh");
        assert!(unix.args.is_empty());
        assert_eq!(
            env_of(&unix, "SANDBOX_URL"),
            Some("https://sandbox-abc.example.dev")
        );
        assert_eq!(env_of(&unix, "PAIR_TOKEN"), Some("pair-token"));
        assert_eq!(env_of(&unix, "SYNC_DIR"), Some("/home/ada/projects/app"));
        assert_eq!(env_of(&unix, "TAKEOVER"), None);

        let windows = sync_script(
            &sync_args(),
            Some("C:\\Users\\Ada\\projects\\app"),
            Host::Windows,
            RELEASE,
        );
        assert_eq!(windows.file, "sync.ps1");
        assert!(windows.args.is_empty());
        assert_eq!(
            env_of(&windows, "SYNC_DIR"),
            Some("C:\\Users\\Ada\\projects\\app")
        );
    }

    #[test]
    fn a_takeover_rides_only_when_asked_for() {
        let mut args = sync_args();
        args.takeover = true;
        let run = sync_script(&args, Some("/home/ada"), Host::Unix, RELEASE);
        assert_eq!(env_of(&run, "TAKEOVER"), Some("1"));
    }

    /// A mirror pairing has no folder: the builder drops one arriving beside it (and a takeover, which only
    /// sync contends over) rather than trusting the webview to never send them together.
    #[test]
    fn a_mirror_enrollment_never_carries_a_folder_or_a_takeover() {
        let mut args = sync_args();
        args.mirror = true;
        args.takeover = true;
        let run = sync_script(&args, Some("/home/ada/projects"), Host::Unix, RELEASE);
        assert_eq!(env_of(&run, "SYNC_DIR"), None);
        assert_eq!(env_of(&run, "TAKEOVER"), None);
    }

    /// An empty string is not a folder — it would override the agent's own default with nothing.
    #[test]
    fn an_empty_folder_is_no_folder() {
        let run = sync_script(&sync_args(), Some(""), Host::Unix, RELEASE);
        assert_eq!(env_of(&run, "SYNC_DIR"), None);
    }

    /// A hosted sandbox's project syncs the folder with `/work/<name>`, marked a project, the same three values a
    /// local project's setup passes; with no folder, or for a mirror, there is no project to mark.
    #[test]
    fn a_hosted_project_syncs_its_folder_with_its_own_folder_in_work() {
        let mut args = sync_args();
        args.project = Some("my-app".into());
        args.sandbox_id = Some("sbx_7".into());
        for host in [Host::Unix, Host::Windows] {
            let run = sync_script(&args, Some("/home/ada/my-app"), host, RELEASE);
            assert_eq!(env_of(&run, "SYNC_DIR"), Some("/home/ada/my-app"));
            assert_eq!(env_of(&run, "SYNC_REMOTE_DIR"), Some("/work/my-app"));
            assert_eq!(env_of(&run, "SYNC_PROJECT"), Some("1"));
        }
        let folderless = sync_script(&args, None, Host::Unix, RELEASE);
        assert_eq!(env_of(&folderless, "SYNC_REMOTE_DIR"), None);
        assert_eq!(env_of(&folderless, "SYNC_PROJECT"), None);
        args.mirror = true;
        let mirror = sync_script(&args, Some("/home/ada/my-app"), Host::Unix, RELEASE);
        assert_eq!(env_of(&mirror, "SYNC_PROJECT"), None);
        // An ordinary enrollment carries neither.
        let plain = sync_script(&sync_args(), Some("/home/ada"), Host::Unix, RELEASE);
        assert_eq!(env_of(&plain, "SYNC_REMOTE_DIR"), None);
        assert_eq!(env_of(&plain, "SYNC_PROJECT"), None);
    }

    /// The shell's facts on the wire: camelCase, the face as the word the page switches on, and the main window's
    /// folder as the path the place chip shows (src/desktop.ts `HomeFacts`).
    #[test]
    fn the_shell_is_told_its_facts_in_the_words_it_reads() {
        assert_eq!(
            serde_json::to_value(HomeFacts {
                account_seen: true,
                last_face: Face::Home,
                hosts_sandboxes: false,
                home_folder: "/home/ada/intentic/local".to_string(),
            })
            .unwrap(),
            serde_json::json!({
                "accountSeen": true,
                "lastFace": "home",
                "hostsSandboxes": false,
                "homeFolder": "/home/ada/intentic/local"
            })
        );
        assert_eq!(
            serde_json::to_value(Face::Workspace).unwrap(),
            serde_json::json!("workspace")
        );
    }

    /* The machine agent's own install location, per host. */
    #[test]
    fn the_agents_own_install_is_preferred_over_whatever_is_on_path() {
        let unix = scripts::sync_agent_candidates(Host::Unix, Some("/home/ada"));
        assert_eq!(
            unix,
            vec![
                "/home/ada/.intentic/machine/bin/intentic-machine".to_string(),
                "intentic-machine".to_string()
            ]
        );

        let windows = scripts::sync_agent_candidates(Host::Windows, Some("C:\\Users\\Ada"));
        assert_eq!(
            windows,
            vec![
                "C:\\Users\\Ada\\.intentic\\machine\\bin\\intentic-machine.exe".to_string(),
                "intentic-machine.exe".to_string()
            ]
        );
    }

    #[test]
    fn a_machine_with_no_home_still_tries_the_path() {
        assert_eq!(
            scripts::sync_agent_candidates(Host::Unix, None),
            vec!["intentic-machine".to_string()]
        );
    }

    /* A window built inside a synchronous command freezes the whole app on Windows (see `workspace_open`). */

    /// The bodies of the synchronous commands in `source`: from each command's `pub fn` to its closing brace.
    fn synchronous_commands(source: &str) -> Vec<(&str, &str)> {
        source
            .split("#[tauri::command]\n")
            .skip(1)
            .filter_map(|after| after.strip_prefix("pub fn "))
            .map(|command| {
                let name = &command[..command.find('(').unwrap_or(command.len())];
                let body = &command[..command.find("\n}\n").unwrap_or(command.len())];
                (name, body)
            })
            .collect()
    }

    #[test]
    fn no_synchronous_command_opens_a_window_itself() {
        let sources = [
            ("commands.rs", include_str!("commands.rs")),
            ("local.rs", include_str!("local.rs")),
            ("fix.rs", include_str!("fix.rs")),
        ];
        let opener = concat!("crate::windows::", "show_");
        for (file, source) in sources {
            let commands = synchronous_commands(source);
            assert!(
                !commands.is_empty(),
                "{file} has no synchronous commands to read"
            );
            for (name, body) in commands {
                assert!(
                    !body.contains(opener),
                    "{file}: `{name}` opens a window from a synchronous command, which deadlocks on Windows; make it async"
                );
            }
        }
        assert!(
            !synchronous_commands(include_str!("commands.rs"))
                .iter()
                .any(|(name, _)| *name == "workspace_open"),
            "workspace_open builds the workspace window and has to stay async"
        );
    }

    /* A CODE'S AGE, across however many restarts it was parked over. */
    #[test]
    fn a_parked_codes_age_runs_from_its_minting_not_from_the_last_park() {
        // Minted at 1000, parked again at 2500 after a second restart, resumed at 2800: 30 minutes old, not 5.
        assert_eq!(code_age(Some(1_000), 2_500, 2_800), 1_800);
        // A file from before the minting was kept: the park is the least it can be.
        assert_eq!(code_age(None, 2_500, 2_800), 300);
        // A clock that went backwards over the restart reads as just now.
        assert_eq!(code_age(Some(3_000), 2_500, 2_800), 0);
    }

    #[test]
    fn a_fresh_code_carries_the_same_setup_and_starts_its_own_thirty_minutes() {
        let args = SetupArgs {
            sandbox_id: Some("cm-sandbox".into()),
            name: Some("work".into()),
            minted_at: Some(1_000),
            profile: None,
            ..setup_args("dead")
        };
        let minted = |code: &str| crate::project::Minted::Code {
            code: code.into(),
            slug: None,
            hostname: None,
        };
        assert_eq!(
            renewed(&args, minted("fresh"), 3_000),
            FreshCode::Code {
                args: Box::new(SetupArgs {
                    code: "fresh".into(),
                    minted_at: Some(3_000),
                    ..args.clone()
                })
            }
        );
        // The profile the setup came with rides the fresh code too: the platform seeds the sandbox from it.
        let desk = SetupArgs {
            profile: Some("desk".into()),
            ..args.clone()
        };
        let FreshCode::Code { args: renewed_desk } = renewed(&desk, minted("fresh"), 3_000) else {
            panic!("a code")
        };
        assert_eq!(renewed_desk.profile.as_deref(), Some("desk"));
        // The platform hands back the code it still holds while that one lives: same code, same age.
        assert_eq!(
            renewed(&args, minted("dead"), 3_000),
            FreshCode::Code {
                args: Box::new(args.clone())
            }
        );
        assert_eq!(
            renewed(&args, crate::project::Minted::SignedOut, 3_000),
            FreshCode::SignedOut
        );
        assert_eq!(
            renewed(&args, crate::project::Minted::Refused("gone".into()), 3_000),
            FreshCode::Refused {
                reason: "gone".into()
            }
        );
    }

    #[test]
    fn the_window_reads_a_fresh_code_by_its_kind() {
        let code = FreshCode::Code {
            args: Box::new(SetupArgs {
                minted_at: Some(3_000),
                ..setup_args("fresh")
            }),
        };
        let wire = serde_json::to_value(&code).unwrap();
        assert_eq!(wire["kind"], "code");
        assert_eq!(wire["args"]["code"], "fresh");
        assert_eq!(wire["args"]["mintedAt"], 3_000);
        assert_eq!(
            serde_json::to_value(FreshCode::SignedOut).unwrap(),
            serde_json::json!({ "kind": "signedOut" })
        );
        assert_eq!(
            serde_json::to_value(FreshCode::Unreached {
                reason: "offline".into()
            })
            .unwrap(),
            serde_json::json!({ "kind": "unreached", "reason": "offline" })
        );
    }
}
