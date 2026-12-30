//! FIRST RUN (2026-10-09): this PC's read-only check at launch, the download started at first launch, and the PC's own
//! setup behind the reader's one "Set up this PC", for This computer's card (the web's localHost.ts
//! `LocalOnboardingHost`, drawn by src/device/pcSetup/PcSetupCard.vue; the app's half is src/onboarding/pc.ts).

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::PoisonError;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use intentic_ic_client::{Event, Line, Requirement};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use crate::notice;
use crate::prefetch;
use crate::scripts::{self, Heard, Stream};
use crate::setup_link::{NoticeArgs, NoticeKind};
use crate::setup_move::SetupMove;
use crate::state::SessionEnd;

pub const EVENT: &str = "desktop://onboarding";

const RUN_SETUP: &str = "pc-setup";
const RUN_ENGINE: &str = "pc-engine";
const RUN_IMAGE: &str = "pc-image";

/// Cache downloads that an update may pause and resume on the next launch. The PC setup itself is never in this set.
pub const PREFETCH_RUNS: [&str; 2] = [RUN_ENGINE, RUN_IMAGE];

#[cfg_attr(not(windows), allow(dead_code))]
const PREPARE_DEADLINE: Duration = Duration::from_secs(120);
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
const METERED_DEADLINE: Duration = Duration::from_secs(15);
const PREFETCH_START_DELAY: Duration = Duration::from_secs(3);
const METERED_RECHECK: Duration = Duration::from_secs(5 * 60);
/// A failed download tries once more by itself after this long, then gives up for this run of the app. Long enough
/// for a dropped connection or a Wi-Fi hand-over to settle; short enough that the reader still sees it happen. `ic`
/// already retries a stopped layer four times itself, so what reaches here is rarely a blip.
const PREFETCH_RETRY_DELAY: Duration = Duration::from_secs(30);

/* THE DOWNLOAD STEPS ASIDE FOR A REAL INSTALL (2026-10-12). On a Windows PC set up by hand (Docker Desktop installed by
 * the reader), the download started at first launch was still running when the sandbox's own setup reached its pull:
 * it held the image cache's lock (`ic` image_cache.blood `try_lock`), and the setup's connect sat watching it instead of
 * pulling, behind a bar that said nothing. A setup that pulls the image does the same work itself, and its progress is
 * the one the reader is watching, so while one runs the download is stopped (which releases the lock: it is an OS lock
 * on a file, held by the `ic` process) and comes back after it only if there is still something to fetch. */

/// Runs that set a sandbox up on this machine and pull its image as they go: the setup handed over from the workspace
/// (handed_setup.rs) and a folder's own (folder_setup.rs, whose ids begin `folder-setup:`). This PC's own
/// setup (`pc-setup`, WSL and the engine) is not one of them: the download exists to overlap exactly that wait.
const INSTALL_RUNS: [&str; 1] = ["setup"];
/// How long a setup announced by prefetch.rs `begin_for_setup` counts as running before its run is registered.
const INSTALL_ANNOUNCE_GRACE: Duration = Duration::from_secs(30);

/* A SETUP THAT NEVER REPORTS BACK (2026-10-12). On 2026-10-12 a reader pressed "Set up this PC" and nothing came back
 * for almost two hours: no outcome, no failure, a bar that did not move. `ic docker prepare --yes` prints a line at
 * every step and while it downloads; its silent stretches are the ones Windows itself runs (DISM turning the WSL
 * features on, an installer unpacking), which can take minutes without a word, ten or so on a slow disk. Twenty minutes
 * with no line at all is well past that, and still short of the point where someone gives up and closes the app (the
 * reader of 2026-10-12 waited nineteen on the install that followed), so that is when the page says it has gone quiet
 * and offers a way on. */
const SETUP_STALL_AFTER: Duration = Duration::from_secs(20 * 60);

/// `ic docker prepare` stopped after the reader closed or ignored Windows' permission prompt (`prepare.blood` → `Fail` → exit 1).
const EXIT_PREPARE_FAILED: i32 = 1;
/// ic's exit when a move between engines is running on this PC (its main.blood guard): nothing was changed. The same number
/// is `ic docker prepare`'s "needs consent", which this app never meets: its setup always passes `--yes`. _(2026-11-20) Read
/// as Windows' permission refused, it answered eleven presses in a row with "choose Yes when Windows asks" while the
/// installer's own move was still copying, and no prompt was ever shown._
const EXIT_BUSY_MOVING: i32 = 3;
/// What the page says of a setup refused by [`EXIT_BUSY_MOVING`]. ic refuses only for a move whose process is still alive:
/// one a quit or a crash cut short is put back by the next `ic docker prepare` itself rather than refused (issue #48,
/// 2026-11-20), so "wait for it" is always the answer. The move may be a setup's or one started from This device's
/// engine card, and either way it goes towards the intentic engine or back, so neither is named.
const BUSY_MOVING_REASON: &str = "Nothing was changed: this PC's sandboxes are being moved between engines right now, by a move started earlier that is still copying them. Wait for that move to finish, then set up this PC again.";
#[cfg_attr(not(windows), allow(dead_code))]
const EXIT_NEEDS_RESTART: i32 = 4;

const FIRST_LAUNCH_FILE: &str = "onboarding-first-launch-seen";
const RESTART_NOTICE_KEY: &str = "onboarding-restart-soon";

static SETUP_RUNNING: AtomicBool = AtomicBool::new(false);
/// The running setup is being stopped to start it again ("Start again" on a quiet one): its end is not an outcome.
static SETUP_RESTARTING: AtomicBool = AtomicBool::new(false);
/// When the PC setup last said anything, in ms since the epoch.
static SETUP_LAST_LINE_MS: AtomicU64 = AtomicU64::new(0);
static PREFETCH_PAUSED: AtomicBool = AtomicBool::new(false);
static PREFETCH_ACTIVE: AtomicBool = AtomicBool::new(false);
/// The download's loop is running (at most one).
static PREFETCH_LOOP: AtomicBool = AtomicBool::new(false);
/// The reader chose "Download anyway" on a metered connection.
static PREFETCH_ANYWAY: AtomicBool = AtomicBool::new(false);
/// A setup started, and the download it stopped is to read as stepped aside rather than failed.
static PREFETCH_YIELDING: AtomicBool = AtomicBool::new(false);
/// How often the download failed in this run of the app.
static PREFETCH_FAILED: AtomicU32 = AtomicU32::new(0);
/// It is fetched for the sandbox this computer came with, whoever will sign in ([`fetch_ahead`]).
static PREFETCH_AHEAD: AtomicBool = AtomicBool::new(false);
/// The download may start: someone is signed in, the reader pressed "Set up this PC" ([`prefetch_wanted`]), or this
/// computer has a sandbox of its own to come ([`fetch_ahead`]).
static PREFETCH_WANTED: AtomicBool = AtomicBool::new(false);
/// The download has not started because nobody has signed in yet: out of the office editor's way (sidecar.rs).
static PREFETCH_AWAITS_ACCOUNT: AtomicBool = AtomicBool::new(false);
/// When prefetch.rs last announced a setup about to start, in ms since the epoch (0: never).
static INSTALL_ANNOUNCED_MS: AtomicU64 = AtomicU64::new(0);
static RESTART_GENERATION: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MachineParts {
    pub os: String,
    pub build: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub memory_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub free_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cpus: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub virtualization: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckRow {
    pub id: String,
    pub state: String,
    /// The row in `ic`'s own words (its `title`): what the page says for an id it has no words of its own for, rather
    /// than the bare id (a newer `ic`'s requirement, or one the catalog never named).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    pub admin: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub state: String,
    pub rows: Vec<CheckRow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub machine: Option<MachineParts>,
    pub restart: bool,
    pub admin: bool,
    pub download_bytes: u64,
    pub minutes: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine: Option<String>,
}

/// The download started at first launch. `state`: `idle`, `running`, `paused` (the reader's, or an update's), `metered`,
/// `yielded` (stepped aside while a setup pulls the image itself), `done`, `skipped` (nothing to fetch) or `failed`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Prefetch {
    pub state: String,
    pub done: u64,
    pub total: u64,
    /// Which try of this run of the app is (or was last) running, from 1; 0 before the first.
    #[serde(default)]
    pub attempt: u32,
    /// Why the last try stopped, while `failed`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failure: Option<PrefetchFailure>,
    /// While `failed`: when the one automatic retry starts, in seconds since the epoch. Absent once it has given up.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry_at: Option<u64>,
    /// While `skipped`: `imageInDocker` (Docker is up and has the image), `dockerPulls` (Docker is installed and
    /// nothing was half-fetched: it pulls the image itself), or `elsewhere` (another `ic` holds the cache and is fetching).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skipped: Option<String>,
}

impl Default for Prefetch {
    fn default() -> Self {
        Prefetch {
            state: "idle".into(),
            done: 0,
            total: 0,
            attempt: 0,
            failure: None,
            retry_at: None,
            skipped: None,
        }
    }
}

/// How a try of the download stopped, as the page shows it and the funnel hears it (the page scrubs `reason` of the
/// home folder and any other path before it sends it anywhere: src/onboarding/pcEvents.ts).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrefetchFailure {
    /// `engine` (`ic engine fetch`) or `image` (`ic image prefetch`).
    pub phase: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    /// The last thing it said that explains it, on one line.
    pub reason: String,
    /// Its transcript, when one was written.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub log: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "state")]
pub enum Setup {
    #[default]
    #[serde(rename = "idle")]
    Idle,
    #[serde(rename = "running")]
    Running {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        step: Option<String>,
        percent: u8,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        needs_you: Option<bool>,
    },
    #[serde(rename = "waiting")]
    Waiting {
        #[serde(rename = "for")]
        for_: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        restart_at: Option<u64>,
    },
    #[serde(rename = "ready")]
    Ready,
    #[serde(rename = "failed")]
    Failed { reason: String },
}

/// What a finished `ic docker prepare --yes` run means for setup and optionally the check.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SetupApply {
    pub setup: Setup,
    pub check_state: Option<String>,
}

#[derive(Debug, Clone, Default)]
struct Store {
    check: Option<Check>,
    prefetch: Prefetch,
    setup: Setup,
    first_launch_seen: bool,
    first_launch_in_next_payload: bool,
    restart_scheduled_at: Option<u64>,
    setup_track_ids: Vec<String>,
    setup_row_states: HashMap<String, String>,
    /// The running setup is the one a restart waited for (the park file was there at launch), and when it parked.
    setup_resumed: bool,
    setup_parked_at: Option<u64>,
    /// When the running setup started (seconds since the epoch), and the requirement it is on: what the ledger keeps.
    setup_started_at: u64,
    setup_row: Option<String>,
    /// The running setup's newest requirement marker, which the move's own lines refine while its row runs; and the
    /// sentence that row opened with (ic's for the fix as a whole), so a later reading of it is told as one.
    setup_marker: Option<Value>,
    setup_opening: Option<String>,
    /// The sandboxes' move, from the first line the setup printed of it (setup_move.rs).
    setup_move: Option<SetupMove>,
    /// The running setup has said nothing since this (seconds since the epoch), for [`SETUP_STALL_AFTER`] or more.
    setup_quiet_since: Option<u64>,
    /// Its transcript, found when it went quiet, for "Show the log".
    setup_log: Option<String>,
    /// A setup that was running when the app last ended, with no outcome: told to the page once.
    orphaned_in_next_payload: Option<Value>,
}

fn store() -> &'static Mutex<Store> {
    static STORE: OnceLock<Mutex<Store>> = OnceLock::new();
    STORE.get_or_init(|| Mutex::new(Store::default()))
}

fn lock_store<T>(f: impl FnOnce(&mut Store) -> T) -> T {
    let mut guard = store().lock().unwrap_or_else(PoisonError::into_inner);
    f(&mut guard)
}

fn emit(app: &AppHandle) {
    let payload = snapshot_payload(app, false);
    let _ = app.emit(EVENT, payload);
    // The download's loop and the waits below hear every change the page hears (changes.rs).
    crate::changes::said();
    crate::handed_setup::app::pc_moved(app);
}

/// The PC setup has ended: [`wait_until_stopped`] hears it at once.
fn setup_ended() {
    SETUP_RUNNING.store(false, Ordering::SeqCst);
    crate::changes::said();
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|since| since.as_millis() as u64)
        .unwrap_or(0)
}

fn now_secs() -> u64 {
    now_ms() / 1000
}

fn setup_json(setup: &Setup) -> Value {
    match setup {
        Setup::Idle => json!({ "state": "idle" }),
        Setup::Running {
            step,
            percent,
            needs_you,
        } => {
            let mut value = json!({ "state": "running", "step": step, "percent": percent });
            if needs_you == &Some(true) {
                value["needsYou"] = json!(true);
            }
            value
        }
        Setup::Waiting { for_, restart_at } => {
            let mut value = json!({ "state": "waiting", "for": for_ });
            if let Some(at) = restart_at {
                value["restartAt"] = json!(at);
            }
            value
        }
        Setup::Ready => json!({ "state": "ready" }),
        Setup::Failed { reason } => json!({ "state": "failed", "reason": reason }),
    }
}

fn first_launch_path(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join(FIRST_LAUNCH_FILE))
}

fn first_launch_seen_on_disk(app: &AppHandle) -> bool {
    first_launch_path(app).is_some_and(|path| path.is_file())
}

fn mark_first_launch_seen(app: &AppHandle) {
    if let Some(path) = first_launch_path(app) {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = std::fs::write(path, b"1");
    }
}

fn load_first_launch(app: &AppHandle) {
    let seen = first_launch_seen_on_disk(app);
    lock_store(|store| {
        store.first_launch_seen = seen;
        store.first_launch_in_next_payload = !seen;
    });
}

/// Whether the first-launch prefetch has finished, had nothing to do, or given up — the office editor waits on this
/// (sidecar.rs). A failure with its automatic retry still to come has not given up.
pub fn prefetch_settled() -> bool {
    lock_store(|store| settled(&store.prefetch))
}

/// Whether the first-launch prefetch is out of the way of another download: settled, or not started because nobody has
/// signed in (the office editor is a local window's, wanted with no account).
pub fn prefetch_out_of_the_way() -> bool {
    PREFETCH_AWAITS_ACCOUNT.load(Ordering::SeqCst) || prefetch_settled()
}

fn settled(prefetch: &Prefetch) -> bool {
    match prefetch.state.as_str() {
        "done" | "skipped" => true,
        "failed" => prefetch.retry_at.is_none(),
        _ => false,
    }
}

/// The check alone, for the folders' setups (folder_setup.rs).
pub fn check_snapshot() -> Option<Check> {
    lock_store(|store| store.check.clone())
}

/// This PC's own setup alone, for a setup handed over that waits for it (handed_setup.rs).
pub fn setup_snapshot() -> Setup {
    lock_store(|store| store.setup.clone())
}

/// When the last check found this PC ready (`ic docker prepare --dry-run` on Windows).
static READY_AT: Mutex<Option<Instant>> = Mutex::new(None);
/// How long a check that found this PC ready is taken at its word by a setup that starts after it.
const READY_FOR: Duration = Duration::from_secs(10 * 60);

/// Whether this PC was found ready moments ago and its engine answers now: a setup then skips examining it again
/// (commands.rs `setup_script`, `INTENTIC_PC_READY`), which is seconds of PowerShell and WMI on every setup.
pub fn ready_moments_ago() -> bool {
    READY_AT
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .is_some_and(|at| at.elapsed() < READY_FOR)
        && scripts::engine_listening()
}

/// Whether the PC's own setup is still running.
pub fn setup_running() -> bool {
    SETUP_RUNNING.load(Ordering::SeqCst)
}

/// A folder's setup's consent on a PC that still needs Docker/WSL: run the PC setup instead of a sandbox connect. Windows
/// only: elsewhere `ic docker prepare` looks and installs nothing, and the connect script puts Docker there itself.
pub fn start_pc_setup_if_needed(app: &AppHandle, consent: bool) -> bool {
    if cfg!(not(windows)) {
        return false;
    }
    let needs = check_snapshot()
        .is_some_and(|check| matches!(check.state.as_str(), "needsSetup" | "unknown" | "checking"))
        && !scripts::engine_listening();
    if !(needs && consent) || SETUP_RUNNING.swap(true, Ordering::SeqCst) {
        return false;
    }
    mark_setup_started(app, None);
    let app = app.clone();
    std::thread::spawn(move || {
        let _ = run_pc_setup(&app);
        setup_ended();
    });
    true
}

/// A setup starting now, as the page draws it from its first moment. `resumed`: the park the restart left, and when
/// it was written (if it says), for a setup the restart was waited for. The caller holds [`SETUP_RUNNING`].
fn mark_setup_started(app: &AppHandle, resumed: Option<Option<u64>>) {
    // The reader asked for this PC to run sandboxes: the download overlaps the wait for WSL and the engine, signed in
    // or not.
    PREFETCH_WANTED.store(true, Ordering::SeqCst);
    begin_setup_rows();
    let started_at = now_secs();
    lock_store(|store| {
        store.setup = Setup::Running {
            step: None,
            percent: 0,
            needs_you: None,
        };
        store.setup_resumed = resumed.is_some();
        store.setup_parked_at = resumed.flatten();
        store.setup_started_at = started_at;
        store.setup_row = None;
        forget_setup_lines(store);
        store.setup_quiet_since = None;
        store.setup_log = None;
    });
    SETUP_LAST_LINE_MS.store(now_ms(), Ordering::SeqCst);
    write_running_ledger(started_at, None);
    emit(app);
    // A folder waiting on this setup says it is under way from here, not at the supervisor's next slow round.
    crate::folder_setup::kick();
}

/// Start the read-only check and the first-launch prefetch (lib.rs setup).
pub fn begin(app: &AppHandle) {
    load_first_launch(app);
    // Read before a resumed setup below writes its own: a ledger still here is a setup the last run of the app never
    // saw end.
    if let Some(orphaned) = take_running_ledger() {
        lock_store(|store| store.orphaned_in_next_payload = Some(orphaned));
    }
    let handle = app.clone();
    std::thread::spawn(move || run_check(&handle));
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(PREFETCH_START_DELAY);
        ensure_prefetch_loop(&handle);
    });
    if resume_wanted() {
        let parked_at = parked_at();
        // The launch Windows made from the sign-in entry (resume.rs `ARG`) is the restart this setup waited for, come:
        // marked here, before the launch settles the entry, so the entry goes with this launch (resume.rs `settle`).
        // Any other launch leaves the park as it is, still waiting, and the entry with it.
        if std::env::args().any(|arg| arg == crate::resume::ARG) {
            write_ledger(PARK_FILE, &json!({ "at": parked_at, "resumed": true }));
        }
        let handle = app.clone();
        std::thread::spawn(move || {
            if SETUP_RUNNING.swap(true, Ordering::SeqCst) {
                return;
            }
            mark_setup_started(&handle, Some(parked_at));
            let _ = run_pc_setup(&handle);
            setup_ended();
        });
    }
}

/// The check, the download and the setup as they stand. The page asks this once it listens (src/onboarding/pc.ts), so
/// what is told only once (the first launch, a setup the last run left behind) goes here and never in an event, which
/// a page not listening yet would miss.
#[tauri::command]
pub fn onboarding_state(app: AppHandle) -> Value {
    snapshot_payload(&app, true)
}

/// The setup as the page reads it: its state, and while it runs, whether it is the one a restart was waited for and
/// whether it has gone quiet. Pure.
fn setup_payload(store: &Store) -> Value {
    let mut setup = setup_json(&store.setup);
    if matches!(store.setup, Setup::Running { .. }) {
        if store.setup_resumed {
            setup["resumed"] = json!(true);
            if let Some(at) = store.setup_parked_at {
                setup["parkedAt"] = json!(at);
            }
        }
        if let Some(since) = store.setup_quiet_since {
            setup["quietSince"] = json!(since);
            if let Some(log) = &store.setup_log {
                setup["log"] = json!(log);
            }
        }
        add_running_row(&mut setup, store);
    }
    setup
}

/// The row a running setup is on, for the page to say in the reader's words (ic's own sentence stays `step`); a later
/// reading of it that is not the sentence it opened with (a wait counting down, a window to look for); and while the row
/// is the sandboxes' move, how far that is, from the moment the row begins (`{}` until ic says more). Pure.
fn add_running_row(setup: &mut Value, store: &Store) {
    let Some(marker) = store
        .setup_marker
        .as_ref()
        .filter(|marker| marker["state"] == "running")
    else {
        return;
    };
    let Some(row) = marker["id"].as_str() else {
        return;
    };
    setup["row"] = json!(row);
    let detail = marker["detail"].as_str();
    if detail.is_some() && detail != store.setup_opening.as_deref() {
        setup["reading"] = json!(detail);
    }
    if row == MOVE_ROW {
        setup["moving"] = serde_json::to_value(store.setup_move.clone().unwrap_or_default())
            .unwrap_or_else(|_| json!({}));
    }
}

/// The requirement whose fix moves this PC's sandboxes to Intentic's engine (ic's prepare/plan.blood).
const MOVE_ROW: &str = "engine-move";

/// What a run of the setup said, gone with it.
fn forget_setup_lines(store: &mut Store) {
    store.setup_marker = None;
    store.setup_opening = None;
    store.setup_move = None;
}

/// The setup as it runs now, from its newest marker: while that marker is the move's row and gives no percent of its own,
/// the move's lines give it one, so the bar fills through the move rather than waiting at the row's start.
fn running_now(store: &Store) -> Setup {
    let mut current = store.setup_marker.clone();
    if let (Some(marker), Some(moving)) = (current.as_mut(), store.setup_move.as_ref()) {
        if marker["id"] == MOVE_ROW && marker["state"] == "running" && marker["percent"].is_null() {
            marker["percent"] = json!(moving.percent());
        }
    }
    setup_running_from_marker(
        &store.setup_track_ids,
        &store.setup_row_states,
        current.as_ref(),
    )
}

fn snapshot_payload(app: &AppHandle, asked: bool) -> Value {
    let (payload, mark_seen) = lock_store(|store| {
        let mut payload = json!({
            "check": store.check,
            "prefetch": store.prefetch,
            "setup": setup_payload(store),
        });
        if !asked {
            return (payload, false);
        }
        if let Some(orphaned) = store.orphaned_in_next_payload.take() {
            payload["orphaned"] = orphaned;
        }
        if store.first_launch_in_next_payload {
            payload["firstLaunch"] = json!(true);
            store.first_launch_in_next_payload = false;
            store.first_launch_seen = true;
            (payload, true)
        } else {
            (payload, false)
        }
    });
    if mark_seen {
        mark_first_launch_seen(app);
    }
    payload
}

/// The read-only check of this PC again.
#[tauri::command]
pub async fn onboarding_recheck(app: AppHandle) -> Result<(), String> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        run_check(&app);
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?
}

/// "Set up this PC": the reader's one consent. `again`: a setup that has gone quiet is stopped first and started anew
/// ("Start again" on the page); without it a setup already running is left to run, and this does nothing.
#[tauri::command]
pub async fn onboarding_set_up(app: AppHandle, again: Option<bool>) -> Result<(), String> {
    if again == Some(true) && SETUP_RUNNING.load(Ordering::SeqCst) {
        tauri::async_runtime::spawn_blocking(stop_setup_to_start_again)
            .await
            .map_err(|error| error.to_string())??;
    }
    if SETUP_RUNNING.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    mark_setup_started(&app, None);
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let result = run_pc_setup(&app);
        setup_ended();
        result
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Stop the running setup, and everything it started, so it can start again; its end is not reported as an outcome.
fn stop_setup_to_start_again() -> Result<(), String> {
    SETUP_RESTARTING.store(true, Ordering::SeqCst);
    let stopped = wait_until_stopped(&SETUP_RUNNING, Duration::from_secs(15), || {
        if scripts::is_running(RUN_SETUP) {
            scripts::stop(RUN_SETUP)?;
        }
        Ok(())
    });
    SETUP_RESTARTING.store(false, Ordering::SeqCst);
    stopped.map_err(|error| match error {
        Some(error) => format!(
            "The setup that stopped answering could not be stopped ({error}). Restart this PC, then set it up again."
        ),
        None => "The setup that stopped answering has not stopped yet. Restart this PC, then set it up again."
            .into(),
    })
}

/// Pause or resume the download started at first launch. Resuming one that failed starts it again ("Try again").
#[tauri::command]
pub fn onboarding_pause(app: AppHandle, paused: bool) -> Result<(), String> {
    if paused {
        PREFETCH_PAUSED.store(true, Ordering::SeqCst);
        let _ = scripts::stop(RUN_ENGINE);
        let _ = scripts::stop(RUN_IMAGE);
        lock_store(|store| {
            // Paused while metered too: a resume then asks the connection again, where "Download anyway" does not.
            if matches!(
                store.prefetch.state.as_str(),
                "running" | "yielded" | "metered"
            ) {
                store.prefetch.state = "paused".into();
            }
        });
    } else {
        PREFETCH_PAUSED.store(false, Ordering::SeqCst);
        lock_store(|store| match store.prefetch.state.as_str() {
            "metered" => PREFETCH_ANYWAY.store(true, Ordering::SeqCst),
            // Due now: the loop starts it on its next look, as it does the automatic retry.
            "failed" => store.prefetch.retry_at = Some(now_secs()),
            _ => {}
        });
        ensure_prefetch_loop(&app);
    }
    emit(&app);
    Ok(())
}

/// Stop the resumable cache downloads before replacing this app. Wait for the worker as well as its current child:
/// a pause can land just before the child starts, or between the engine and image phases. No new worker can start
/// while paused. Return whether a failed update should resume a download the person had not paused themselves.
pub fn pause_for_update(app: &AppHandle) -> Result<bool, String> {
    let resume = !PREFETCH_PAUSED.load(Ordering::SeqCst);
    onboarding_pause(app.clone(), true)?;
    let stopped = wait_for_prefetch_stop(&PREFETCH_ACTIVE, Duration::from_secs(5), || {
        for id in PREFETCH_RUNS {
            if scripts::is_running(id) {
                scripts::stop(id)?;
            }
        }
        Ok(())
    });
    if stopped.is_err() && resume {
        let _ = onboarding_pause(app.clone(), false);
    }
    stopped.map(|()| resume)
}

fn wait_for_prefetch_stop(
    active: &AtomicBool,
    timeout: Duration,
    stop: impl FnMut() -> Result<(), String>,
) -> Result<(), String> {
    wait_until_stopped(active, timeout, stop).map_err(|error| match error {
        Some(error) => {
            format!("The background download has not stopped yet: {error}. Try the update again.")
        }
        None => "The background download has not stopped yet. Try the update again.".into(),
    })
}

/// Call `stop` until `active` is cleared, or `timeout` runs out with it still set: then the last error `stop` gave.
/// `stop` is called again on each change said meanwhile (changes.rs): a run ending, the worker letting go of `active`.
fn wait_until_stopped(
    active: &AtomicBool,
    timeout: Duration,
    mut stop: impl FnMut() -> Result<(), String>,
) -> Result<(), Option<String>> {
    let mut stop_error = None;
    let still = crate::changes::wait_while(
        || {
            if !active.load(Ordering::SeqCst) {
                return false;
            }
            // follow() forgets a PID after joining its readers. TERM may fail against an already exited child
            // during that interval; only a worker that remains active at the deadline should refuse.
            if let Err(error) = stop() {
                stop_error = Some(error);
            }
            true
        },
        timeout,
    );
    if still && active.load(Ordering::SeqCst) {
        return Err(stop_error);
    }
    Ok(())
}

fn cancel_scheduled_restart(app: &AppHandle) {
    RESTART_GENERATION.fetch_add(1, Ordering::SeqCst);
    notice::withdraw(app, RESTART_NOTICE_KEY);
    lock_store(forget_restart);
}

/// The restart called off: its time goes from the setup that waits for it too, which is where the card reads it (until
/// 2026-12-24 the card went on counting down to a restart that was not coming, with "Cancel" still under it). Pure.
fn forget_restart(store: &mut Store) {
    store.restart_scheduled_at = None;
    if let Setup::Waiting { restart_at, .. } = &mut store.setup {
        *restart_at = None;
    }
}

/// The restart the setup waits for: `now`, `in10Minutes` or `later`.
#[tauri::command]
pub fn onboarding_restart(app: AppHandle, when: String) -> Result<(), String> {
    match when.as_str() {
        "now" => {
            cancel_scheduled_restart(&app);
            restart_now(&app)
        }
        "in10Minutes" => {
            cancel_scheduled_restart(&app);
            schedule_restart(&app, Duration::from_secs(10 * 60))
        }
        "later" => {
            cancel_scheduled_restart(&app);
            emit(&app);
            #[cfg(windows)]
            crate::resume::register().map_err(|error| error.to_string())?;
            Ok(())
        }
        other => Err(format!("unknown restart choice: {other}")),
    }
}

/// End the Windows session the PC setup is waiting for; its park and resume entry already exist.
#[tauri::command]
pub fn onboarding_sign_out() -> Result<(), String> {
    crate::commands::end_session(SessionEnd::SignOut)
}

#[cfg(windows)]
fn restart_now(_app: &AppHandle) -> Result<(), String> {
    park_pc_setup();
    crate::commands::end_session(SessionEnd::Restart)
}

#[cfg(not(windows))]
fn restart_now(_app: &AppHandle) -> Result<(), String> {
    Err("Restart is only scheduled on Windows.".into())
}

fn schedule_restart(app: &AppHandle, delay: Duration) -> Result<(), String> {
    let generation = RESTART_GENERATION.load(Ordering::SeqCst);
    let at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
        + delay.as_secs();
    lock_store(|store| store.restart_scheduled_at = Some(at));
    if let Setup::Waiting { for_, .. } = lock_store(|store| store.setup.clone()) {
        if for_ == "restart" {
            lock_store(|store| {
                store.setup = Setup::Waiting {
                    for_: for_.clone(),
                    restart_at: Some(at),
                };
            });
        }
    }
    emit(app);
    let app = app.clone();
    std::thread::spawn(move || {
        let warn = delay.saturating_sub(Duration::from_secs(60));
        if !warn.is_zero() {
            std::thread::sleep(warn);
        }
        if RESTART_GENERATION.load(Ordering::SeqCst) != generation {
            return;
        }
        notice::show(
            &app,
            NoticeArgs {
                key: RESTART_NOTICE_KEY.into(),
                kind: NoticeKind::Asks,
                title: "Restarting this PC in one minute".into(),
                body: Some(
                    "Save your work in other apps. Open Intentic to restart now or cancel the restart."
                        .into(),
                ),
                path: Some(notice::THIS_DEVICE.into()),
                silent: false,
            },
        );
        std::thread::sleep(Duration::from_secs(60));
        if RESTART_GENERATION.load(Ordering::SeqCst) != generation {
            return;
        }
        let _ = restart_now(&app);
    });
    Ok(())
}

pub(crate) fn run_check(app: &AppHandle) {
    let check = {
        #[cfg(windows)]
        {
            ic_prepare_dry_run(app).unwrap_or_else(|reason| Check {
                state: "unknown".into(),
                rows: vec![CheckRow {
                    id: "check".into(),
                    state: "blocked".into(),
                    title: None,
                    detail: Some(reason),
                    admin: false,
                }],
                ..Default::default()
            })
        }
        #[cfg(not(windows))]
        {
            check_unix()
        }
    };
    *READY_AT
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner) =
        (check.state == "ready").then(Instant::now);
    lock_store(|store| store.check = Some(check));
    emit(app);
    crate::folder_setup::kick();
}

#[cfg(not(windows))]
fn check_unix() -> Check {
    let ready = scripts::docker_ready();
    Check {
        state: if ready { "ready" } else { "needsSetup" }.into(),
        rows: Vec::new(),
        engine: Some("native".into()),
        ..Default::default()
    }
}

#[cfg(windows)]
fn ic_prepare_dry_run(_app: &AppHandle) -> Result<Check, String> {
    let ic = crate::commands::bundled_ic().ok_or("ic missing")?;
    let mut command = std::process::Command::new(&ic);
    if let Some(dir) = ic.parent() {
        command.current_dir(dir);
    }
    command.args(["docker", "prepare", "--dry-run"]);
    command.envs(crate::commands::app_env(crate::commands::VERSION));
    command.stdout(std::process::Stdio::piped());
    command.stderr(std::process::Stdio::piped());
    intentic_bounded::no_window(&mut command);
    let answer = scripts::capture("ic docker prepare --dry-run", command, PREPARE_DEADLINE)
        .map_err(|silence| silence.to_string())?;
    parse_prepare_output(&answer.stdout)
}

#[cfg_attr(not(windows), allow(dead_code))]
fn parse_prepare_output(text: &str) -> Result<Check, String> {
    let mut unmet = Vec::new();
    let mut summary: Option<Value> = None;
    for line in text.lines() {
        match Line::read(line.trim()).event {
            Some(Event::Requirement(requirement)) => unmet.push(row_of(&requirement, false)),
            Some(Event::Prepared { summary: said }) => summary = Some(Value::Object(said)),
            _ => {}
        }
    }
    let summary = summary.ok_or("prepare ended without a summary line")?;
    let state = summary["state"].as_str().unwrap_or("unknown").to_string();
    let mut rows = unmet;
    if let Some(met) = summary["met"].as_array() {
        for item in met {
            let met = Requirement::deserialize(item).unwrap_or_default();
            rows.push(row_of(&met, true));
        }
    }
    Ok(Check {
        state,
        rows,
        machine: summary.get("machine").and_then(parse_machine),
        restart: summary["restart"].as_bool().unwrap_or(false),
        admin: summary["admin"].as_bool().unwrap_or(false),
        download_bytes: summary["downloadBytes"].as_u64().unwrap_or(0),
        minutes: summary["minutes"].as_u64().unwrap_or(0) as u32,
        engine: summary["engine"].as_str().map(str::to_string),
    })
}

/// Whose a requirement `ic` reported is, by its `action` (prepare/plan.blood `Action::id`): ours to do with the reader's
/// consent (`fix`, and `fixElevated` behind Windows' permission prompt, which is still Intentic's own fix), the reader's
/// (a restart, a sign-out, something only a person can do), or nothing anybody can do on this PC (firmware, a guest
/// VM's host, an unsupported build). Before 2026-10-12 this read an action called `blocked`, which `ic` never sends, and
/// took `admin` for the reader's: every row Intentic fixes behind the prompt read "you'll have to do this".
#[cfg_attr(not(windows), allow(dead_code))]
fn row_state(requirement: &Requirement) -> &'static str {
    match requirement.action.as_str() {
        "firmware" | "hostVm" | "unsupported" => "blocked",
        "fix" | "fixElevated" => "ours",
        "restart" | "user" | "signOut" => "yours",
        // An action this app has no word for (a newer `ic`): whose `ic` says it is.
        _ if requirement.ours => "ours",
        _ => "yours",
    }
}

#[cfg_attr(not(windows), allow(dead_code))]
fn row_of(requirement: &Requirement, met: bool) -> CheckRow {
    let said = |text: &String| (!text.is_empty()).then(|| text.clone());
    CheckRow {
        id: requirement.id.clone(),
        state: if met { "met" } else { row_state(requirement) }.into(),
        title: said(&requirement.title),
        detail: requirement
            .detail
            .clone()
            .or_else(|| said(&requirement.problem)),
        admin: requirement.admin,
    }
}

#[cfg_attr(not(windows), allow(dead_code))]
fn parse_machine(value: &Value) -> Option<MachineParts> {
    Some(MachineParts {
        os: value["os"].as_str()?.to_string(),
        build: value["build"].as_u64().unwrap_or(0) as u32,
        memory_bytes: value["memoryBytes"].as_u64(),
        free_bytes: value["freeBytes"].as_u64(),
        cpus: value["cpus"].as_u64().map(|cpus| cpus as u32),
        virtualization: value["virtualization"].as_bool(),
    })
}

fn begin_setup_rows() {
    lock_store(|store| {
        store.setup_row_states.clear();
        store.setup_track_ids = store
            .check
            .as_ref()
            .map(|check| {
                check
                    .rows
                    .iter()
                    .filter(|row| row.state != "met")
                    .map(|row| row.id.clone())
                    .collect()
            })
            .unwrap_or_default();
    });
}

fn run_pc_setup(app: &AppHandle) -> Result<(), String> {
    let summary = Arc::new(Mutex::new(None));
    let heard = heard_setup(app, Arc::clone(&summary));
    let env = vec![("INSTALL_DOCKER".into(), "1".into())];
    let watch = StallWatch::start(app);
    let ran = scripts::run_ic_heard(
        app,
        RUN_SETUP,
        "ic docker prepare --yes",
        &["docker", "prepare", "--yes"],
        &env,
        Some(heard),
    );
    drop(watch);
    // However it ended, this app saw it end: the ledger is only for a run the app never saw end.
    clear_running_ledger();
    if SETUP_RESTARTING.load(Ordering::SeqCst) {
        // Stopped to start again ("Start again" on a setup gone quiet): the run that follows is the one to report.
        return Ok(());
    }
    let ended = match ran {
        Ok(ended) => ended,
        Err(error) => {
            // It never started (no `ic` beside the app, nowhere to write its log): a failure the page can show and
            // offer again, rather than a bar left at 0% for good.
            settle_setup(
                app,
                Setup::Failed {
                    reason: error.clone(),
                },
                None,
            );
            return Err(error);
        }
    };
    let summary = summary
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take();
    let reason = ended
        .said
        .why()
        .unwrap_or_else(|| "The setup stopped.".into());
    let apply = setup_outcome(ended.code, summary.as_ref(), reason);
    let recheck = matches!(apply.setup, Setup::Ready);
    let restart_at = lock_store(|store| store.restart_scheduled_at);
    let setup = match &apply.setup {
        Setup::Waiting { for_, .. } if for_ == "restart" => Setup::Waiting {
            for_: for_.clone(),
            restart_at,
        },
        other => other.clone(),
    };
    if matches!(
        &apply.setup,
        Setup::Waiting {
            for_,
            ..
        } if parks_setup(for_)
    ) {
        park_pc_setup();
        #[cfg(windows)]
        if let Err(error) = crate::resume::register() {
            eprintln!("intentic: could not register setup resume: {error}");
        }
    }
    if recheck {
        clear_pc_park();
    }
    settle_setup(app, setup, apply.check_state);
    if recheck {
        run_check(app);
        crate::folder_setup::kick();
        crate::sidecar::try_office_after_prefetch(app);
        return Ok(());
    }
    if matches!(
        lock_store(|store| store.setup.clone()),
        Setup::Waiting { .. }
    ) {
        return Ok(());
    }
    if matches!(
        lock_store(|store| store.setup.clone()),
        Setup::Failed { .. }
    ) {
        return Err("setup failed".into());
    }
    Ok(())
}

/// The setup's outcome, as the page reads it from now on: what was only true of the run (resumed, gone quiet) goes.
fn settle_setup(app: &AppHandle, setup: Setup, check_state: Option<String>) {
    lock_store(|store| {
        store.setup = setup;
        store.setup_resumed = false;
        store.setup_parked_at = None;
        store.setup_quiet_since = None;
        store.setup_log = None;
        store.setup_row = None;
        forget_setup_lines(store);
        if let Some(state) = check_state {
            if let Some(check) = store.check.as_mut() {
                check.state = state;
            }
        }
    });
    emit(app);
}

/// Watches the running setup for [`SETUP_STALL_AFTER`] without a line, and tells the page once it has gone that quiet.
/// Stops with the run (dropped by [`run_pc_setup`]).
struct StallWatch(Arc<AtomicBool>);

impl StallWatch {
    fn start(app: &AppHandle) -> StallWatch {
        let ended = Arc::new(AtomicBool::new(false));
        let watching = Arc::clone(&ended);
        let app = app.clone();
        std::thread::spawn(move || loop {
            // Asleep until the setup would have gone quiet too long since its last line, or the run ends (`Drop`).
            let seen = crate::changes::seen();
            if watching.load(Ordering::SeqCst) {
                return;
            }
            let last = SETUP_LAST_LINE_MS.load(Ordering::SeqCst);
            let now = now_ms();
            if !quiet_too_long(now, last) {
                crate::changes::wait_past(seen, Some(quiet_left(now, last)));
                continue;
            }
            let newly = lock_store(|store| {
                if store.setup_quiet_since.is_some()
                    || !matches!(store.setup, Setup::Running { .. })
                {
                    return false;
                }
                store.setup_quiet_since = Some(last / 1000);
                store.setup_log = newest_setup_log();
                true
            });
            if newly {
                emit(&app);
            }
            // Told, or not running: nothing to do until a line comes again (`heard_setup` says so) or the run ends.
            crate::changes::wait_past(seen, None);
        });
        StallWatch(ended)
    }
}

impl Drop for StallWatch {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
        crate::changes::said();
    }
}

/// Whether a setup that last said something at `last_ms` has said nothing for [`SETUP_STALL_AFTER`] by `now_ms`. Pure.
fn quiet_too_long(now_ms: u64, last_ms: u64) -> bool {
    last_ms > 0 && now_ms.saturating_sub(last_ms) >= SETUP_STALL_AFTER.as_millis() as u64
}

/// How long from `now_ms` until a setup that last said something at `last_ms` (0: nothing yet) has been quiet for
/// [`SETUP_STALL_AFTER`]: when the stall watch looks next, unless a line moves it on first. Pure.
fn quiet_left(now_ms: u64, last_ms: u64) -> Duration {
    let since = if last_ms == 0 { now_ms } else { last_ms };
    let left = (since + SETUP_STALL_AFTER.as_millis() as u64).saturating_sub(now_ms);
    Duration::from_millis(left.max(1))
}

/// The newest transcript of the run `run` among `names` (`desktop-<run>-<stamp>.log`, scripts.rs `log_path`): the stamp
/// sorts by time. Pure.
fn newest_log<'a>(names: impl IntoIterator<Item = &'a str>, run: &str) -> Option<&'a str> {
    let prefix = format!("desktop-{run}-");
    names
        .into_iter()
        .filter(|name| name.starts_with(&prefix) && name.ends_with(".log"))
        .max()
}

fn newest_setup_log() -> Option<String> {
    let dir = scripts::logs_dir()?;
    let names: Vec<String> = std::fs::read_dir(&dir)
        .ok()?
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    newest_log(names.iter().map(String::as_str), RUN_SETUP)
        .map(|name| dir.join(name).to_string_lossy().into_owned())
}

/// What hears a setup of this PC: each line moves its card on, and the summary it ends with is kept in `summary`.
fn heard_setup(app: &AppHandle, summary: Arc<Mutex<Option<Value>>>) -> Heard {
    let app = app.clone();
    Arc::new(move |_stream: Stream, line: &Line| {
        SETUP_LAST_LINE_MS.store(now_ms(), Ordering::SeqCst);
        // Word again from a setup the page was told had gone quiet: it is not quiet any more.
        let was_quiet = lock_store(|store| {
            store.setup_log = None;
            store.setup_quiet_since.take().is_some()
        });
        match &line.event {
            // A step of the sandboxes' move, which the setup carries as one of its rows: which sandbox, its step, its
            // bytes.
            Some(Event::Move(step)) => lock_store(|store| {
                store
                    .setup_move
                    .get_or_insert_with(SetupMove::default)
                    .hear(step);
                store.setup = running_now(store);
            }),
            Some(Event::RequirementState(row)) => {
                let moved_on = lock_store(|store| {
                    store
                        .setup_row_states
                        .insert(row.id.clone(), row.state.clone());
                    if row.state != "running" || store.setup_row.as_ref() == Some(&row.id) {
                        return None;
                    }
                    store.setup_row = Some(row.id.clone());
                    store.setup_opening = row.detail.clone();
                    Some(store.setup_started_at)
                });
                // The ledger says which requirement it was on, for a launch that finds this run left behind.
                if let Some(started_at) = moved_on {
                    write_running_ledger(started_at, Some(&row.id));
                }
                lock_store(|store| {
                    store.setup_marker = serde_json::to_value(row).ok();
                    store.setup = running_now(store);
                });
            }
            Some(Event::Prepared { summary: said }) => {
                *summary.lock().unwrap_or_else(PoisonError::into_inner) =
                    Some(Value::Object(said.clone()));
                if !was_quiet {
                    return;
                }
            }
            _ if !was_quiet => return,
            _ => {}
        }
        emit(&app);
    })
}

fn setup_running_from_marker(
    track_ids: &[String],
    row_states: &HashMap<String, String>,
    current: Option<&Value>,
) -> Setup {
    let (percent, step, needs_you) = setup_progress(track_ids, row_states, current);
    Setup::Running {
        step,
        percent,
        needs_you: needs_you.then_some(true),
    }
}

/* THE DOWNLOAD'S LOOP. One at a time ([`ensure_prefetch_loop`]); it ends once the download is settled ([`settled`]), and
 * a resume or a "Try again" after that starts it again. Commands only change the state and the flags it reads. */

/// What the download's loop does next.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Next {
    /// Finished, nothing to fetch, or given up: the loop ends.
    Stop,
    /// Paused, a try already going, or a retry not due yet: look again in a moment.
    Wait,
    /// Not started, and nobody has signed in or asked for this PC's setup: look again in a moment.
    AwaitAccount,
    /// A setup is pulling the image itself: step aside until it ends.
    Yield,
    /// The setup it stepped aside for has ended: fetch again only if there is still something to fetch.
    Recheck,
    Fetch,
}

/// What the loop sees when it looks.
struct Seen<'a> {
    state: &'a str,
    paused: bool,
    active: bool,
    installing: bool,
    /// While `failed`: whether its automatic retry is due. None: no retry is coming.
    retry_due: Option<bool>,
    /// Someone is signed in, or the reader pressed "Set up this PC" ([`prefetch_wanted`]).
    wanted: bool,
}

/// What the loop does next, from what it sees. Pure.
fn prefetch_next(seen: &Seen) -> Next {
    match seen.state {
        "done" | "skipped" => return Next::Stop,
        "failed" if seen.retry_due.is_none() => return Next::Stop,
        _ => {}
    }
    if seen.paused || seen.active {
        return Next::Wait;
    }
    if seen.state == "idle" && !seen.wanted {
        return Next::AwaitAccount;
    }
    if seen.installing {
        return Next::Yield;
    }
    if seen.state == "yielded" {
        return Next::Recheck;
    }
    if seen.retry_due == Some(false) {
        return Next::Wait;
    }
    Next::Fetch
}

/// Run the download's loop unless it runs already.
fn ensure_prefetch_loop(app: &AppHandle) {
    if PREFETCH_LOOP.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || loop {
        run_prefetch_loop(&app);
        PREFETCH_LOOP.store(false, Ordering::SeqCst);
        // Asked to go on (a resume, a retry) just as it ended: carry on, rather than leave the ask to nobody.
        if prefetch_settled() || PREFETCH_LOOP.swap(true, Ordering::SeqCst) {
            return;
        }
    });
}

/* THE DOWNLOAD WAITS FOR AN ACCOUNT (2026-12-04). It used to start three seconds into every launch. On a first launch
 * that was 2.1 GB of engine and sandbox image (measured on Ubuntu 24.04, 2026-12-04) before anyone had signed in, on a
 * computer that may only ever use the editor on its own folders, which needs no account and none of it. A sandbox
 * needs an account, so the download now starts once someone is signed in (the roster names an account: the workspace
 * said so, or the platform did), or once the reader presses "Set up this PC", whose wait for WSL and the engine it
 * exists to overlap. An install that is signed in starts it at launch as before, which is what refreshes the image
 * after a release. */

/// An Intentic OS just installed has a sandbox to come (own_sandbox.rs), so its image is fetched before anybody signed in.
/// Nobody has asked for it and nobody is told that it stopped: it goes on trying ([`retry_after`]), and the pages the
/// person is waiting for come first ([`Pages`]).
pub fn fetch_ahead(app: &AppHandle) {
    PREFETCH_AHEAD.store(true, Ordering::SeqCst);
    PREFETCH_WANTED.store(true, Ordering::SeqCst);
    lock_store(|store| {
        // Asked for as the engine was still starting.
        if store.prefetch.skipped.as_deref() == Some(DOCKER_PULLS) {
            store.prefetch.skipped = None;
            store.prefetch.state = "idle".into();
        }
    });
    crate::changes::said();
    ensure_prefetch_loop(app);
}

/// Runs the image's program once and throws it away. A sandbox's start is mostly reading that program for the first time:
/// half of it on a virtual machine (57 s after a start, 28 s from memory; 2026-12-27), and nobody waits for it now. The
/// engine does it, whose share of the processor and the disk comes after the screen's.
fn read_ahead() {
    if installing() || !image_in_docker() {
        return;
    }
    let image = crate::commands::setup_image();
    let once = [
        "run",
        "--rm",
        "--pull",
        "never",
        "--network",
        "none",
        "--entrypoint",
        "intentic",
        &image,
        "--version",
    ];
    if let Err(error) = scripts::docker_output(&once, Duration::from_secs(3 * 60)) {
        eprintln!("intentic: the sandbox image could not be read ahead: {error}");
    }
}

/// The pages of the browser's that are loading while the image is fetched ahead: the sign-in's, mostly. One that takes
/// longer than a moment has the network to itself until it is there.
#[derive(Default)]
struct Pages {
    loading: Vec<(u32, Instant)>,
    /// One such page is there since a moment ago, and the next often follows it.
    quiet_until: Option<Instant>,
}

/// How long a page may load before the download stands aside, and how long it does for one at most: a page may load
/// forever.
const PAGE_WAITED_FOR: Duration = Duration::from_secs(1);
const PAGE_GIVEN_UP: Duration = Duration::from_secs(30);
const PAGE_QUIET: Duration = Duration::from_secs(3);

static PAGES: Mutex<Pages> = Mutex::new(Pages {
    loading: Vec::new(),
    quiet_until: None,
});

impl Pages {
    fn told(&mut self, id: u32, loading: bool, now: Instant) {
        let had = self.loading.iter().position(|(held, _)| *held == id);
        match (had, loading) {
            (None, true) => self.loading.push((id, now)),
            (Some(at), false) => {
                let (_, since) = self.loading.swap_remove(at);
                if now.duration_since(since) >= PAGE_WAITED_FOR {
                    self.quiet_until = Some(now + PAGE_QUIET);
                }
            }
            _ => {}
        }
    }

    /// Whether the download stands aside at `now`, and how long until the clock alone changes that.
    fn at(&self, now: Instant) -> (bool, Option<Duration>) {
        let loads = self.loading.iter().map(|(_, since)| *since);
        let turns = loads
            .clone()
            .flat_map(|at| [at + PAGE_WAITED_FOR, at + PAGE_GIVEN_UP]);
        let next = turns.chain(self.quiet_until).filter(|at| *at > now).min();
        let is_waited_for = |since: Instant| {
            let age = now.duration_since(since);
            (PAGE_WAITED_FOR..PAGE_GIVEN_UP).contains(&age)
        };
        let is_quiet = self.quiet_until.is_some_and(|until| now < until);
        let aside = is_quiet || loads.into_iter().any(is_waited_for);
        (aside, next.map(|at| at.duration_since(now)))
    }
}

/// Page `id` of the browser's began to load, or is there.
pub fn page_loads(id: u32, loading: bool) {
    if !PREFETCH_AHEAD.load(Ordering::SeqCst) {
        return;
    }
    let mut pages = PAGES.lock().unwrap_or_else(PoisonError::into_inner);
    pages.told(id, loading, Instant::now());
    drop(pages);
    crate::changes::said();
}

/// Whether a page has the network to itself now, and when to look again.
fn pages_first() -> (bool, Option<Duration>) {
    if !PREFETCH_AHEAD.load(Ordering::SeqCst) {
        return (false, None);
    }
    let pages = PAGES.lock().unwrap_or_else(PoisonError::into_inner);
    pages.at(Instant::now())
}

/// Whether the download is to stand aside now: for a setup, or for a page.
fn stands_aside() -> bool {
    installing() || pages_first().0
}

/// Whether the download may start now. Once it may, it may for the rest of this run: a sign-out mid-download leaves it
/// to finish.
fn prefetch_wanted(app: &AppHandle) -> bool {
    if PREFETCH_WANTED.load(Ordering::SeqCst) {
        return true;
    }
    let signed_in = app
        .try_state::<crate::state::AppState>()
        .is_some_and(|state| state.signed_in());
    if signed_in {
        PREFETCH_WANTED.store(true, Ordering::SeqCst);
    }
    signed_in
}

/* A COPY DOCKER HOLDS IS NOT THE NEWEST (2026-10-25). The launch used to skip the download whenever Docker held the image
 * at all, so a copy an earlier install left stayed what the next sandbox started on, releases behind the app that had
 * just been installed. The download now runs anyway: `ic image prefetch` refreshes such a copy by Docker's own pull, a
 * no-op answered as `imageInDocker` when it is current, and only a release's new layers when it is not. */
fn run_prefetch_loop(app: &AppHandle) {
    loop {
        // Taken before the look, so a change said while the loop decides wakes the rest below at once.
        let seen = crate::changes::seen();
        let installing = stands_aside();
        let wanted = prefetch_wanted(app);
        let next = lock_store(|store| {
            let failed = store.prefetch.state == "failed";
            prefetch_next(&Seen {
                state: &store.prefetch.state,
                paused: PREFETCH_PAUSED.load(Ordering::SeqCst),
                active: PREFETCH_ACTIVE.load(Ordering::SeqCst),
                installing,
                retry_due: if failed {
                    store.prefetch.retry_at.map(|at| now_secs() >= at)
                } else {
                    None
                },
                wanted,
            })
        });
        if next != Next::AwaitAccount && PREFETCH_AWAITS_ACCOUNT.swap(false, Ordering::SeqCst) {
            eprintln!("intentic: the sandbox image download starts, for an account or this computer's own");
        }
        match next {
            Next::Stop => {
                crate::sidecar::try_office_after_prefetch(app);
                if PREFETCH_AHEAD.load(Ordering::SeqCst) {
                    std::thread::spawn(read_ahead);
                }
                return;
            }
            Next::Wait => rest_until_changed(seen),
            Next::AwaitAccount => {
                if !PREFETCH_AWAITS_ACCOUNT.swap(true, Ordering::SeqCst) {
                    crate::sidecar::try_office_after_prefetch(app);
                }
                rest_until_changed(seen);
            }
            Next::Yield => {
                step_aside(app);
                rest_until_changed(seen);
            }
            // The setup it stepped aside for asked the registry itself: a copy it left is current.
            Next::Recheck if image_in_docker() => skip_prefetch(app, "imageInDocker"),
            Next::Recheck | Next::Fetch => fetch_unless_metered(app),
        }
    }
}

/// The loop at rest until what it decided on may have changed: something said (changes.rs: a pause or resume, a run
/// starting or ending, someone signing in, the download's own state) or the clock alone moving it ([`clock_due`]).
fn rest_until_changed(seen: u64) {
    let due = lock_store(|store| {
        store
            .prefetch
            .retry_at
            .filter(|_| store.prefetch.state == "failed")
    });
    let clock = clock_due(now_ms(), INSTALL_ANNOUNCED_MS.load(Ordering::SeqCst), due);
    let limit = [clock, pages_first().1].into_iter().flatten().min();
    crate::changes::wait_past(seen, limit);
}

/// How long until the clock alone changes what the loop decides: an install's announcement lapsing
/// ([`install_announced`]), a failed try's retry falling due (`retry_at`, seconds). `None` when nothing will. Pure.
fn clock_due(now_ms: u64, announced_ms: u64, retry_at: Option<u64>) -> Option<Duration> {
    let lapse = install_announced(now_ms, announced_ms)
        .then(|| (announced_ms + INSTALL_ANNOUNCE_GRACE.as_millis() as u64).saturating_sub(now_ms));
    let retry = retry_at.map(|at| at.saturating_mul(1000).saturating_sub(now_ms));
    [lapse, retry]
        .into_iter()
        .flatten()
        .min()
        .map(|ms| Duration::from_millis(ms.max(1)))
}

fn fetch_unless_metered(app: &AppHandle) {
    if !PREFETCH_ANYWAY.load(Ordering::SeqCst) && metered() {
        // Refreshing a copy is not worth a metered connection's bytes before anyone asked for a sandbox, nor a question
        // about it: the setup's own pull asks the registry when one is made.
        if image_in_docker() {
            skip_prefetch(app, "imageInDocker");
            return;
        }
        lock_store(|store| store.prefetch.state = "metered".into());
        emit(app);
        wait_out_metered();
        return;
    }
    run_prefetch_once(app);
}

/// Up to [`METERED_RECHECK`], cut short by anything that changes what the loop should do, which says so (changes.rs).
/// The recheck itself stays on the clock: whether a connection is metered is asked of the OS, which is not followed.
fn wait_out_metered() {
    crate::changes::wait_while(
        || {
            let state = lock_store(|store| store.prefetch.state.clone());
            state == "metered"
                && !PREFETCH_ANYWAY.load(Ordering::SeqCst)
                && !PREFETCH_PAUSED.load(Ordering::SeqCst)
                && !stands_aside()
        },
        METERED_RECHECK,
    );
}

/// The download stands aside while a setup pulls the image (nothing of it is running by now).
fn step_aside(app: &AppHandle) {
    let changed = lock_store(|store| {
        if store.prefetch.state == "yielded" {
            return false;
        }
        store.prefetch.state = "yielded".into();
        store.prefetch.retry_at = None;
        true
    });
    if changed {
        emit(app);
    }
}

/// Whether a setup that pulls the sandbox image runs here, or was announced a moment ago (prefetch.rs).
fn installing() -> bool {
    install_announced(now_ms(), INSTALL_ANNOUNCED_MS.load(Ordering::SeqCst))
        || INSTALL_RUNS.iter().any(|id| scripts::is_running(id))
        || crate::folder_setup::running()
}

/// Whether a setup announced at `announced_ms` (0: never) still counts as starting at `now_ms`. Pure.
fn install_announced(now_ms: u64, announced_ms: u64) -> bool {
    announced_ms > 0
        && now_ms.saturating_sub(announced_ms) < INSTALL_ANNOUNCE_GRACE.as_millis() as u64
}

/// A setup that pulls the sandbox image is about to start (prefetch.rs `begin_for_setup`, called before its run is
/// registered): the download started at first launch stops now and lets go of the image cache, so the setup's own
/// prefetch, or its pull, carries on from where it was. Waits a few seconds at most for it to let go.
pub fn yield_to_install() {
    INSTALL_ANNOUNCED_MS.store(now_ms(), Ordering::SeqCst);
    crate::changes::said();
    if !PREFETCH_ACTIVE.load(Ordering::SeqCst) {
        return;
    }
    PREFETCH_YIELDING.store(true, Ordering::SeqCst);
    let _ = wait_until_stopped(&PREFETCH_ACTIVE, Duration::from_secs(5), || {
        stop_prefetch_runs();
        Ok(())
    });
}

fn stop_prefetch_runs() {
    for id in PREFETCH_RUNS {
        if scripts::is_running(id) {
            let _ = scripts::stop(id);
        }
    }
}

/// Docker is up and already holds a copy of the sandbox image: a PC set up before, or one whose setup has finished (a
/// finished setup is a sandbox running from that image, loaded or pulled into Docker). Whether that copy is the newest
/// release is the registry's to say, which only a pull asks.
fn image_in_docker() -> bool {
    scripts::engine_listening() && crate::commands::sandbox_image_ready()
}

/// Stops the download's runs for as long as a setup that pulls the image runs, while one try is going. Stops with the
/// try (dropped by [`run_prefetch_once`]).
struct YieldWatch(Arc<AtomicBool>);

impl YieldWatch {
    fn start() -> YieldWatch {
        let ended = Arc::new(AtomicBool::new(false));
        let watching = Arc::clone(&ended);
        // Woken by a setup's run starting (scripts.rs `remember`), its announcement (`yield_to_install`) or the try's
        // end (`Drop`), rather than looking twice a second.
        std::thread::spawn(move || loop {
            let seen = crate::changes::seen();
            if watching.load(Ordering::SeqCst) {
                return;
            }
            if stands_aside() {
                PREFETCH_YIELDING.store(true, Ordering::SeqCst);
                stop_prefetch_runs();
            }
            crate::changes::wait_past(seen, pages_first().1);
        });
        YieldWatch(ended)
    }
}

impl Drop for YieldWatch {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
        crate::changes::said();
    }
}

fn run_prefetch_once(app: &AppHandle) {
    let installing = stands_aside();
    // A try going on is PREFETCH_ACTIVE, not the state: a `running` with nothing active is one to start, never to wait on.
    let should_run = lock_store(|store| {
        if installing
            || PREFETCH_PAUSED.load(Ordering::SeqCst)
            || PREFETCH_ACTIVE.load(Ordering::SeqCst)
            || matches!(store.prefetch.state.as_str(), "done" | "skipped")
        {
            return false;
        }
        PREFETCH_ACTIVE.store(true, Ordering::SeqCst);
        store.prefetch.state = "running".into();
        store.prefetch.attempt += 1;
        store.prefetch.failure = None;
        store.prefetch.retry_at = None;
        true
    });
    if !should_run {
        return;
    }
    // Released on every outcome, including a pause or a failed download.
    struct Active;
    impl Drop for Active {
        fn drop(&mut self) {
            PREFETCH_ACTIVE.store(false, Ordering::SeqCst);
            // The loop resting on `Wait` and a pause waiting for the try to let go hear it (changes.rs).
            crate::changes::said();
        }
    }
    let _active = Active;
    PREFETCH_YIELDING.store(false, Ordering::SeqCst);
    let _watch = YieldWatch::start();
    emit(app);
    let base = Arc::new(Mutex::new((0u64, 0u64)));
    if let Err(failure) = run_fetch_phase(
        app,
        "engine",
        RUN_ENGINE,
        "ic engine fetch",
        &["engine", "fetch"],
        Arc::clone(&base),
    ) {
        if !prefetch_was_stopped(app) {
            fail_prefetch(app, failure);
        }
        return;
    }
    // The engine's bytes are what the image's are counted on top of.
    *base.lock().unwrap_or_else(PoisonError::into_inner) =
        lock_store(|store| (store.prefetch.done, store.prefetch.total));
    if prefetch_was_stopped(app) {
        return;
    }
    let image = crate::commands::setup_image();
    let args = prefetch::args(&image);
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    match run_fetch_phase(
        app,
        "image",
        RUN_IMAGE,
        "ic image prefetch",
        &arg_refs,
        base,
    ) {
        Err(failure) => {
            if !prefetch_was_stopped(app) {
                fail_prefetch(app, failure);
            }
        }
        Ok(said) => match nothing_fetched(&said) {
            Some(why) => skip_prefetch(app, why),
            None => {
                lock_store(|store| {
                    store.prefetch.state = "done".into();
                    store.prefetch.total = store.prefetch.total.max(store.prefetch.done);
                });
                emit(app);
            }
        },
    }
}

/// A try that ended because it was told to: by the reader's pause (whose command tells the page), or by a setup that
/// pulls the image itself. Either way not a failure.
fn prefetch_was_stopped(app: &AppHandle) -> bool {
    if PREFETCH_PAUSED.load(Ordering::SeqCst) {
        lock_store(|store| {
            if store.prefetch.state == "running" {
                store.prefetch.state = "paused".into();
            }
        });
        return true;
    }
    if PREFETCH_YIELDING.swap(false, Ordering::SeqCst) || stands_aside() {
        lock_store(|store| {
            store.prefetch.state = "yielded".into();
            store.prefetch.retry_at = None;
        });
        emit(app);
        return true;
    }
    false
}

/// How long after its failure, the first being 0, the download tries again by itself. The first does, after
/// [`PREFETCH_RETRY_DELAY`], and the next gives up until the reader asks again; one that nobody will ask for (`ahead`) goes
/// on, twice as long each time, ten minutes at most. Pure.
fn retry_after(failure: u32, ahead: bool) -> Option<Duration> {
    let delay = PREFETCH_RETRY_DELAY * (1 << failure.min(5));
    (ahead || failure == 0).then(|| delay.min(Duration::from_secs(10 * 60)))
}

/// A try failed: the page says so and why.
fn fail_prefetch(app: &AppHandle, failure: PrefetchFailure) {
    let failed = PREFETCH_FAILED.fetch_add(1, Ordering::SeqCst);
    let retry_at = retry_after(failed, PREFETCH_AHEAD.load(Ordering::SeqCst))
        .map(|delay| now_secs() + delay.as_secs());
    lock_store(|store| {
        store.prefetch.state = "failed".into();
        store.prefetch.failure = Some(failure);
        store.prefetch.retry_at = retry_at;
    });
    emit(app);
    if retry_at.is_none() {
        crate::sidecar::try_office_after_prefetch(app);
    }
}

fn skip_prefetch(app: &AppHandle, why: &str) {
    lock_store(|store| {
        store.prefetch.state = "skipped".into();
        store.prefetch.skipped = Some(why.into());
        store.prefetch.failure = None;
        store.prefetch.retry_at = None;
    });
    emit(app);
}

/// The last `intentic-prefetch:` marker a phase said: its state and its total.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct Said {
    state: Option<String>,
    total: u64,
}

/// Docker is installed here and was not up to be asked: the setup's own pull is.
const DOCKER_PULLS: &str = "dockerPulls";

/// Why an image phase that succeeded fetched nothing, as [`Prefetch::skipped`] names it; None when it fetched the
/// image. Pure.
fn nothing_fetched(said: &Said) -> Option<&'static str> {
    match said.state.as_deref() {
        Some("skipped") => Some(DOCKER_PULLS),
        Some("elsewhere") => Some("elsewhere"),
        // `ic image prefetch` answers an image Docker already has with a ready that fetched nothing.
        Some("ready") if said.total == 0 => Some("imageInDocker"),
        _ => None,
    }
}

/// One phase of the download, to its end: what it last said when it succeeded, how it failed otherwise.
fn run_fetch_phase(
    app: &AppHandle,
    phase: &'static str,
    id: &str,
    what: &str,
    args: &[&str],
    base: Arc<Mutex<(u64, u64)>>,
) -> Result<Said, PrefetchFailure> {
    let said = Arc::new(Mutex::new(Said::default()));
    let heard = heard_prefetch(app, base, Arc::clone(&said));
    let ended = scripts::run_ic_heard(app, id, what, args, &[], Some(heard)).map_err(|error| {
        PrefetchFailure {
            phase: phase.into(),
            exit_code: None,
            reason: tidy_reason(&error),
            log: None,
        }
    })?;
    if ended.success {
        return Ok(said.lock().unwrap_or_else(PoisonError::into_inner).clone());
    }
    Err(phase_failure(phase, what, &ended))
}

/// How a phase that exited unsuccessfully failed: its stop, else the last thing it said, each line tidied. The page reads
/// a stop's `problem:` and `fix:` apart for the funnel (failureDetail.ts, 2026-11-21) and shows them as one line. Pure.
fn phase_failure(phase: &str, what: &str, ended: &scripts::Ended) -> PrefetchFailure {
    let said = ended.said.last_words();
    let reason = match (said, ended.code) {
        (Some(said), _) => said.lines().map(tidy_reason).collect::<Vec<_>>().join("\n"),
        (None, Some(code)) => format!("{what} exited with code {code}"),
        (None, None) => format!("{what} was stopped before it finished"),
    };
    PrefetchFailure {
        phase: phase.into(),
        exit_code: ended.code,
        reason,
        log: ended.log.clone(),
    }
}

/// A reason on one line, without the `error:` or `intentic:` it was printed after, at most 300 characters. Pure.
fn tidy_reason(text: &str) -> String {
    let text = text.trim();
    let text = text
        .strip_prefix("error:")
        .or_else(|| text.strip_prefix("intentic:"))
        .unwrap_or(text);
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() > 300 {
        format!("{}…", line.chars().take(299).collect::<String>())
    } else {
        line
    }
}

fn heard_prefetch(app: &AppHandle, base: Arc<Mutex<(u64, u64)>>, said: Arc<Mutex<Said>>) -> Heard {
    let app = app.clone();
    Arc::new(move |_stream: Stream, line: &Line| {
        let Some(Event::Prefetch { state, done, total }) = &line.event else {
            return;
        };
        let (phase_done, phase_total) = (*done, *total);
        *said.lock().unwrap_or_else(PoisonError::into_inner) = Said {
            state: Some(state.clone()),
            total: phase_total,
        };
        // A marker that failed, deferred or skipped says 0 about what it had: the bar keeps the bytes it was last told,
        // which are what a failure reports as how far it got.
        if !matches!(state.as_str(), "fetching" | "ready") {
            return;
        }
        let (base_done, base_total) = *base.lock().unwrap_or_else(PoisonError::into_inner);
        let (done, total) = prefetch_display(base_done, base_total, phase_done, phase_total);
        lock_store(|store| {
            store.prefetch.done = done;
            store.prefetch.total = total;
        });
        emit(&app);
    })
}

#[cfg(windows)]
pub(crate) fn metered() -> bool {
    let mut command = std::process::Command::new("powershell.exe");
    command.args([
        "-NoProfile",
        "-Command",
        "[void][Windows.Networking.Connectivity.NetworkInformation,Windows.Networking.Connectivity,ContentType=WindowsRuntime]; $p=[Windows.Networking.Connectivity.NetworkInformation]::GetInternetConnectionProfile(); if ($p) { $c=$p.GetConnectionCost(); \"$(($c.NetworkCostType))|$(($c.Roaming))|$(($c.OverDataLimit))\" }",
    ]);
    intentic_bounded::no_window(&mut command);
    match scripts::capture("metered", command, METERED_DEADLINE) {
        Ok(answer) if answer.success => parse_metered_winrt(answer.stdout.trim()),
        _ => false,
    }
}

/// NetworkManager's word for the connection it routes the internet through (the `Metered` property of
/// `/org/freedesktop/NetworkManager` on the system bus), as Windows' connection cost is read above. A desktop without
/// NetworkManager, or a system bus that does not answer in time, is unmetered: the download is not held back on a
/// guess.
#[cfg(target_os = "linux")]
pub(crate) fn metered() -> bool {
    let asked = tauri::async_runtime::block_on(async {
        tokio::time::timeout(METERED_DEADLINE, network_manager_metered()).await
    });
    match asked {
        Ok(Ok(value)) => metered_by_network_manager(value),
        Ok(Err(error)) => {
            eprintln!(
                "intentic: NetworkManager did not say whether the connection is metered: {error}"
            );
            false
        }
        Err(_) => false,
    }
}

#[cfg(target_os = "linux")]
async fn network_manager_metered() -> zbus::Result<u32> {
    let bus = zbus::Connection::system().await?;
    let reply = bus
        .call_method(
            Some("org.freedesktop.NetworkManager"),
            "/org/freedesktop/NetworkManager",
            Some("org.freedesktop.DBus.Properties"),
            "Get",
            &("org.freedesktop.NetworkManager", "Metered"),
        )
        .await?;
    let value = reply.body().deserialize::<zbus::OwnedVariant>()?;
    u32::try_from(value)
}

/// NetworkManager's `NMMetered`: 0 unknown, 1 yes, 2 no, 3 guess-yes (a phone's hotspot, a mobile modem), 4 guess-no.
/// Its guess counts, as Windows' cost does whether the reader set it or Windows inferred it from the adapter. Pure.
#[cfg(any(target_os = "linux", test))]
pub fn metered_by_network_manager(value: u32) -> bool {
    matches!(value, 1 | 3)
}

#[cfg(not(any(windows, target_os = "linux")))]
pub(crate) fn metered() -> bool {
    false
}

const PARK_FILE: &str = "onboarding-pc-parked.json";
/// The PC setup running right now: written when it starts, removed when this app sees it end. One still there at
/// launch is a setup the last run of the app never saw end (it quit, crashed, or Windows restarted under it).
const RUNNING_FILE: &str = "onboarding-pc-running.json";

/// `~/.intentic/<name>`: beside the setup's logs, and outliving the app's own data on an uninstall and reinstall.
fn ledger_path(name: &str) -> Option<PathBuf> {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .ok()?;
    Some(std::path::Path::new(&home).join(".intentic").join(name))
}

fn park_path() -> Option<PathBuf> {
    ledger_path(PARK_FILE)
}

fn write_ledger(name: &str, value: &Value) {
    if let Some(path) = ledger_path(name) {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = std::fs::write(path, value.to_string());
    }
}

/// Both waits lose this process when Windows ends the session, so both need the same durable resume.
fn parks_setup(wait: &str) -> bool {
    matches!(wait, "restart" | "signOut")
}

/// The setup stopped for a restart or sign-out: the next launch resumes it, and says when it parked (an older app wrote `1`).
fn park_pc_setup() {
    write_ledger(PARK_FILE, &json!({ "at": now_secs() }));
}

fn clear_pc_park() {
    if let Some(path) = park_path() {
        let _ = std::fs::remove_file(path);
    }
}

fn resume_wanted() -> bool {
    park_path().is_some_and(|path| path.is_file())
}

fn parked_at() -> Option<u64> {
    parse_parked(&std::fs::read_to_string(park_path()?).ok()?)
}

/// When a park was written, in seconds since the epoch: `{"at": …}`, or nothing for an older app's `1`. Pure.
fn parse_parked(text: &str) -> Option<u64> {
    serde_json::from_str::<Value>(text).ok()?["at"].as_u64()
}

/// Whether this PC's setup is parked for a restart or sign-out that has not come yet: what keeps the sign-in entry that resumes it
/// (resume.rs `settle`). The reader's "Restart later" writes that entry, and every launch after it used to take it away
/// again, since only a handed-over setup counted as parked: a reader who reopened Intentic before restarting, or whose
/// Intentic updated meanwhile, restarted to an app that never came back to finish the setup (2026-10-12).
pub fn waits_for_session_end() -> bool {
    park_path()
        .and_then(|path| std::fs::read_to_string(path).ok())
        .is_some_and(|text| park_waits(&text))
}

/// A park the restart it waited for has not yet answered: not marked `resumed` by the launch that restart made. One that
/// does not read (an older app's `1`, a file cut short) still waits, so the entry is kept until that launch. Pure.
fn park_waits(text: &str) -> bool {
    match serde_json::from_str::<Value>(text) {
        Ok(park) => park["resumed"].as_bool() != Some(true),
        Err(_) => true,
    }
}

fn write_running_ledger(started_at: u64, row: Option<&str>) {
    write_ledger(
        RUNNING_FILE,
        &json!({ "startedAt": started_at, "step": row }),
    );
}

fn clear_running_ledger() {
    if let Some(path) = ledger_path(RUNNING_FILE) {
        let _ = std::fs::remove_file(path);
    }
}

/// The setup the last run of the app left behind, if it did, as the page is told it; read once, then gone.
fn take_running_ledger() -> Option<Value> {
    let path = ledger_path(RUNNING_FILE)?;
    let text = std::fs::read_to_string(&path).ok()?;
    let _ = std::fs::remove_file(&path);
    Some(orphaned_from_ledger(&text))
}

/// A setup left behind as the page is told it: when it started and the requirement it was on, as far as the ledger
/// says (a ledger that cannot be read still says one was left behind). Pure.
fn orphaned_from_ledger(text: &str) -> Value {
    let ledger: Value = serde_json::from_str(text).unwrap_or(Value::Null);
    let mut orphaned = json!({});
    if let Some(at) = ledger["startedAt"].as_u64() {
        orphaned["startedAt"] = json!(at);
    }
    if let Some(step) = ledger["step"].as_str() {
        orphaned["step"] = json!(step);
    }
    orphaned
}

fn admin_refused(code: Option<i32>, reason: &str) -> bool {
    code == Some(EXIT_PREPARE_FAILED)
        && reason
            .to_ascii_lowercase()
            .contains("administrator permission")
}

/// Map `ic docker prepare --yes` exit code and summary into setup (and sometimes check) state.
pub fn setup_outcome(code: Option<i32>, summary: Option<&Value>, reason: String) -> SetupApply {
    if let Some(summary) = summary {
        if summary["state"].as_str() == Some("cantRun") {
            return SetupApply {
                setup: Setup::Idle,
                check_state: Some("cantRun".into()),
            };
        }
        if summary["state"].as_str() == Some("ready") {
            return SetupApply {
                setup: Setup::Ready,
                check_state: None,
            };
        }
    }
    if code == Some(EXIT_NEEDS_RESTART) {
        let restart = summary
            .and_then(|value| value["restart"].as_bool())
            .unwrap_or(false);
        return SetupApply {
            setup: Setup::Waiting {
                for_: if restart {
                    "restart".into()
                } else {
                    "signOut".into()
                },
                restart_at: None,
            },
            check_state: None,
        };
    }
    if admin_refused(code, &reason) {
        return SetupApply {
            setup: Setup::Waiting {
                for_: "admin".into(),
                restart_at: None,
            },
            check_state: None,
        };
    }
    if code == Some(EXIT_BUSY_MOVING) {
        return SetupApply {
            setup: Setup::Failed {
                reason: BUSY_MOVING_REASON.into(),
            },
            check_state: None,
        };
    }
    if code == Some(0) {
        return SetupApply {
            setup: Setup::Ready,
            check_state: None,
        };
    }
    SetupApply {
        setup: Setup::Failed { reason },
        check_state: None,
    }
}

/// Row-based overall percent while setup runs (ic's `requirementState` events).
pub fn setup_progress(
    track_ids: &[String],
    row_states: &HashMap<String, String>,
    current: Option<&Value>,
) -> (u8, Option<String>, bool) {
    let total = track_ids.len();
    if total == 0 {
        let percent = current
            .and_then(|value| value["percent"].as_u64())
            .unwrap_or(0) as u8;
        let step = current
            .and_then(|value| value["detail"].as_str())
            .map(str::to_string);
        let needs_you = current.is_some_and(|value| value["needs"].as_str() == Some("you"));
        return (percent, step, needs_you);
    }
    let mut done_rows = 0usize;
    for id in track_ids {
        if row_states
            .get(id)
            .is_some_and(|state| state == "done" || state == "met")
        {
            done_rows += 1;
        }
    }
    let current_pct = current
        .and_then(|value| value["percent"].as_u64())
        .unwrap_or(0);
    let overall = ((done_rows as f64 + current_pct as f64 / 100.0) / total as f64 * 100.0).round();
    let percent = overall.clamp(0.0, 100.0) as u8;
    let step = current
        .and_then(|value| value["detail"].as_str())
        .map(str::to_string);
    let needs_you = current.is_some_and(|value| value["needs"].as_str() == Some("you"));
    (percent, step, needs_you)
}

/// WinRT connection cost line: `NetworkCostType|Roaming|OverDataLimit`.
#[cfg(any(windows, test))]
pub fn parse_metered_winrt(line: &str) -> bool {
    let line = line.trim();
    if line.is_empty() {
        return false;
    }
    let mut parts = line.split('|');
    let cost = parts.next().unwrap_or("").trim();
    let roaming = parts
        .next()
        .unwrap_or("")
        .trim()
        .eq_ignore_ascii_case("true");
    let over = parts
        .next()
        .unwrap_or("")
        .trim()
        .eq_ignore_ascii_case("true");
    if roaming || over {
        return true;
    }
    matches!(cost, "Fixed" | "Variable")
}

/// Prefetch bar: engine totals in `base` plus the current phase's live bytes.
pub fn prefetch_display(
    base_done: u64,
    base_total: u64,
    phase_done: u64,
    phase_total: u64,
) -> (u64, u64) {
    let done = base_done.saturating_add(phase_done);
    let total = base_total.saturating_add(phase_total).max(done);
    (done, total)
}

#[cfg(test)]
mod tests {
    use super::*;
    use intentic_ic_client::StopReader;

    /// Only the waits that end the Windows session park the setup; how long a park waits is
    /// `a_park_waits_for_its_restart_until_the_launch_it_made_marks_it`.
    #[test]
    fn only_a_restart_or_a_sign_out_parks_the_setup() {
        assert!(parks_setup("restart"));
        assert!(parks_setup("signOut"));
        assert!(!parks_setup("admin"));
        assert!(!parks_setup("user"));
    }

    #[test]
    fn a_restart_called_off_takes_its_time_off_the_card() {
        let mut store = Store {
            restart_scheduled_at: Some(1_700_000_000),
            setup: Setup::Waiting {
                for_: "restart".into(),
                restart_at: Some(1_700_000_000),
            },
            ..Store::default()
        };
        forget_restart(&mut store);
        assert_eq!(store.restart_scheduled_at, None);
        assert_eq!(
            setup_json(&store.setup),
            json!({ "state": "waiting", "for": "restart" })
        );
    }

    #[test]
    fn an_image_nobody_asked_for_goes_on_trying_and_any_other_tries_once_more() {
        let waits = |ahead: bool| -> Vec<Option<u64>> {
            let each = (0..7).map(|failure| retry_after(failure, ahead));
            each.map(|delay| delay.map(|delay| delay.as_secs()))
                .collect()
        };
        assert_eq!(waits(false)[..2], [Some(30), None]);
        let ahead = [30, 60, 120, 240, 480, 600, 600];
        assert_eq!(waits(true), ahead.map(Some));
        assert_eq!(retry_after(u32::MAX, true), Some(Duration::from_secs(600)));
    }

    #[test]
    fn a_page_that_takes_longer_than_a_moment_has_the_network_to_itself() {
        let start = Instant::now();
        let after = |ms: u64| start + Duration::from_millis(ms);
        let mut pages = Pages::default();
        assert_eq!(pages.at(start), (false, None));
        pages.told(1, true, start);
        pages.told(1, true, after(500));
        let ms = Duration::from_millis;
        assert_eq!(pages.at(after(400)), (false, Some(ms(600))));
        assert_eq!(pages.at(after(1_000)), (true, Some(ms(29_000))));
        // It is there, and the page it leads to follows.
        pages.told(1, false, after(4_000));
        assert_eq!(pages.at(after(5_000)), (true, Some(ms(2_000))));
        assert_eq!(pages.at(after(7_000)), (false, None));
        // One that is there at once stops nothing.
        pages.told(2, true, after(10_000));
        pages.told(2, false, after(10_300));
        assert_eq!(pages.at(after(10_300)), (false, None));
        // One that never comes does not keep it for ever.
        pages.told(3, true, after(20_000));
        assert_eq!(pages.at(after(50_000)), (false, None));
    }

    #[test]
    fn prefetch_stop_waits_for_an_exited_child_to_leave_the_registry() {
        let active = AtomicBool::new(true);
        let mut attempts = 0;
        let result = wait_for_prefetch_stop(&active, Duration::from_secs(5), || {
            attempts += 1;
            if attempts == 2 {
                active.store(false, Ordering::SeqCst);
            }
            Err("the child has already exited".into())
        });
        assert_eq!(result, Ok(()));
        assert_eq!(attempts, 2);
        assert!(!active.load(Ordering::SeqCst));
    }

    #[test]
    fn prefetch_stop_refuses_an_active_worker_even_when_stop_succeeds() {
        let active = AtomicBool::new(true);
        assert_eq!(
            wait_for_prefetch_stop(&active, Duration::ZERO, || Ok(())),
            Err("The background download has not stopped yet. Try the update again.".into())
        );
        assert!(active.load(Ordering::SeqCst));
    }

    #[test]
    fn prefetch_stop_reports_why_an_active_worker_could_not_stop() {
        let active = AtomicBool::new(true);
        assert_eq!(
            wait_for_prefetch_stop(&active, Duration::ZERO, || Err("access denied".into())),
            Err(
                "The background download has not stopped yet: access denied. Try the update again."
                    .into()
            )
        );
        assert!(active.load(Ordering::SeqCst));
    }

    #[test]
    fn prepare_summary_and_requirements_become_a_check() {
        let text = "\
intentic-requirement: {\"id\":\"wsl-features\",\"title\":\"WSL\",\"problem\":\"off\",\"remedy\":\"on\",\"action\":\"install\",\"admin\":true,\"ours\":true}
intentic-prepare-summary: {\"state\":\"needsSetup\",\"engine\":\"intentic\",\"restart\":true,\"admin\":true,\"downloadBytes\":3000000000,\"minutes\":25,\"machine\":{\"os\":\"Windows 11\",\"build\":22631,\"memoryBytes\":16000000000,\"freeBytes\":200000000000,\"cpus\":8,\"virtualization\":true},\"met\":[{\"id\":\"virtualization\",\"title\":\"Virtualization\",\"detail\":null}]}
";
        let check = parse_prepare_output(text).expect("parsed");
        assert_eq!(check.state, "needsSetup");
        assert_eq!(check.engine.as_deref(), Some("intentic"));
        assert!(check.restart);
        assert_eq!(check.download_bytes, 3_000_000_000);
        assert_eq!(check.rows.len(), 2);
        assert!(check
            .rows
            .iter()
            .any(|row| row.id == "virtualization" && row.state == "met"));
        assert!(check.rows.iter().any(|row| row.id == "wsl-features"));
        assert_eq!(check.machine.as_ref().unwrap().build, 22631);
    }

    #[test]
    fn check_rows_keep_ics_title_for_the_page_to_fall_back_on() {
        let text = "\
intentic-requirement: {\"id\":\"wsl-kernel\",\"title\":\"Windows features for Docker\",\"problem\":\"the WSL kernel is missing\",\"remedy\":\"we install it\",\"action\":\"fixElevated\",\"detail\":null,\"admin\":true,\"ours\":true}
intentic-prepare-summary: {\"state\":\"needsSetup\",\"met\":[{\"id\":\"disk-space\",\"title\":\"Free disk space\",\"detail\":null},{\"id\":\"memory\",\"title\":\"\",\"detail\":null}]}
";
        let check = parse_prepare_output(text).expect("parsed");
        let titles: Vec<(&str, Option<&str>)> = check
            .rows
            .iter()
            .map(|row| (row.id.as_str(), row.title.as_deref()))
            .collect();
        assert_eq!(
            titles,
            vec![
                ("wsl-kernel", Some("Windows features for Docker")),
                ("disk-space", Some("Free disk space")),
                // An empty title is no title: the page's own words, else the id.
                ("memory", None),
            ]
        );
        // On the wire as `title`, beside the id the page looks its own words up by.
        let wire = serde_json::to_value(&check.rows[0]).expect("serialized");
        assert_eq!(wire["title"], "Windows features for Docker");
        assert_eq!(wire["state"], "ours");
    }

    #[test]
    fn check_rows_are_ours_yours_or_blocked_by_ics_action() {
        let state_of = |action: &str, ours: bool| {
            let requirement = Requirement {
                action: action.into(),
                ours,
                ..Requirement::default()
            };
            row_of(&requirement, false).state
        };
        // Intentic's own fixes, the one behind Windows' permission prompt included.
        assert_eq!(state_of("fix", true), "ours");
        assert_eq!(state_of("fixElevated", true), "ours");
        // The reader's: a restart, a sign-out, what only a person can do.
        assert_eq!(state_of("restart", false), "yours");
        assert_eq!(state_of("signOut", false), "yours");
        assert_eq!(state_of("user", false), "yours");
        // Nothing anybody can do on this PC.
        assert_eq!(state_of("firmware", false), "blocked");
        assert_eq!(state_of("hostVm", false), "blocked");
        assert_eq!(state_of("unsupported", false), "blocked");
        // An action this app has no word for: whose `ic` says it is.
        assert_eq!(state_of("someday", true), "ours");
        assert_eq!(state_of("someday", false), "yours");
        // Met is met, whatever the action.
        let met = Requirement {
            action: "firmware".into(),
            ..Requirement::default()
        };
        assert_eq!(row_of(&met, true).state, "met");
    }

    #[test]
    fn setup_outcome_ready_from_summary() {
        let summary: Value = serde_json::from_str(
            r#"{"state":"ready","engine":"intentic","restart":false,"admin":false}"#,
        )
        .unwrap();
        let apply = setup_outcome(Some(1), Some(&summary), "ignored".into());
        assert_eq!(apply.setup, Setup::Ready);
        assert!(apply.check_state.is_none());
    }

    #[test]
    fn setup_outcome_restart_vs_sign_out_on_exit_four() {
        let restart: Value =
            serde_json::from_str(r#"{"state":"needsSetup","restart":true}"#).unwrap();
        let apply = setup_outcome(Some(EXIT_NEEDS_RESTART), Some(&restart), String::new());
        assert_eq!(
            apply.setup,
            Setup::Waiting {
                for_: "restart".into(),
                restart_at: None,
            }
        );
        let sign_out: Value =
            serde_json::from_str(r#"{"state":"needsSetup","restart":false}"#).unwrap();
        let apply = setup_outcome(Some(EXIT_NEEDS_RESTART), Some(&sign_out), String::new());
        assert_eq!(
            apply.setup,
            Setup::Waiting {
                for_: "signOut".into(),
                restart_at: None,
            }
        );
    }

    #[test]
    fn setup_outcome_admin_refused_on_exit_one() {
        let apply = setup_outcome(
            Some(EXIT_PREPARE_FAILED),
            None,
            "waiting for administrator permission — try again".into(),
        );
        assert_eq!(
            apply.setup,
            Setup::Waiting {
                for_: "admin".into(),
                restart_at: None,
            }
        );
    }

    #[test]
    fn setup_outcome_on_exit_three_is_a_move_running_not_windows_permission() {
        // `ic docker prepare --yes` never stops for consent: its 3 is main.blood's guard while sandboxes are being moved.
        let summary: Value = serde_json::from_str(r#"{"state":"needsSetup"}"#).unwrap();
        for summary in [None, Some(&summary)] {
            let apply = setup_outcome(
                Some(EXIT_BUSY_MOVING),
                summary,
                "Nothing was changed: sandboxes are being moved between engines on this device."
                    .into(),
            );
            assert_eq!(
                apply.setup,
                Setup::Failed {
                    reason: BUSY_MOVING_REASON.into()
                }
            );
        }
    }

    #[test]
    fn setup_outcome_cant_run_updates_check() {
        let summary: Value = serde_json::from_str(r#"{"state":"cantRun"}"#).unwrap();
        let apply = setup_outcome(Some(1), Some(&summary), String::new());
        assert_eq!(apply.setup, Setup::Idle);
        assert_eq!(apply.check_state.as_deref(), Some("cantRun"));
    }

    /// A move that did not finish, as ic stopped on it in the 2026-11-20 report: the card carries why it stopped and what
    /// ic did about it, not the `fix:` line alone.
    #[test]
    fn a_failed_setup_says_ics_whole_stop_block() {
        let ended = ended(
            Some(1),
            &[
                "error: the move to the intentic engine did not finish",
                "   problem: sandbox-x: a volume named intentic-history-sandbox-x already exists on the other engine.",
                "   fix:     every sandbox is back on Docker Desktop as it was.",
            ],
        );
        let reason = ended.said.why().expect("why it stopped");
        assert_eq!(
            reason,
            "the move to the intentic engine did not finish\n\
             problem: sandbox-x: a volume named intentic-history-sandbox-x already exists on the other engine.\n\
             fix:     every sandbox is back on Docker Desktop as it was."
        );
        assert_eq!(
            setup_outcome(Some(1), None, reason.clone()).setup,
            Setup::Failed { reason }
        );
        // The download's reason carries it all too, a line each, so the page can read its problem and fix apart.
        let failure = phase_failure("image", "ic image prefetch", &ended);
        let lines: Vec<&str> = failure.reason.lines().collect();
        assert_eq!(lines[0], "the move to the intentic engine did not finish");
        assert!(lines[1].starts_with("problem: sandbox-x: a volume"));
        assert!(lines[2].starts_with("fix: every sandbox"));
    }

    /// A run that left with `code`, having said these lines on stderr.
    fn ended(code: Option<i32>, said: &[&str]) -> scripts::Ended {
        let mut reader = StopReader::default();
        for line in said {
            reader.hear(&Line::read(line), true);
        }
        scripts::Ended {
            code,
            success: false,
            timed_out: false,
            log: Some("/home/ann/.intentic/logs/desktop-pc-image-1.log".into()),
            said: reader,
        }
    }

    #[test]
    fn setup_outcome_failed_otherwise() {
        let apply = setup_outcome(Some(2), None, "something broke".into());
        assert_eq!(
            apply.setup,
            Setup::Failed {
                reason: "something broke".into()
            }
        );
    }

    #[test]
    fn setup_progress_counts_rows_and_current_percent() {
        let ids = vec!["a".into(), "b".into(), "c".into(), "d".into()];
        let mut rows = HashMap::new();
        rows.insert("a".into(), "done".into());
        rows.insert("b".into(), "done".into());
        let current: Value = serde_json::from_str(
            r#"{"id":"c","state":"running","detail":"turning on WSL","percent":50}"#,
        )
        .unwrap();
        let (percent, step, needs) = setup_progress(&ids, &rows, Some(&current));
        assert_eq!(percent, 63);
        assert_eq!(step.as_deref(), Some("turning on WSL"));
        assert!(!needs);
        let needs_you: Value =
            serde_json::from_str(r#"{"id":"c","state":"running","needs":"you","percent":0}"#)
                .unwrap();
        let (_, _, needs) = setup_progress(&ids, &rows, Some(&needs_you));
        assert!(needs);
    }

    #[test]
    fn prefetch_display_adds_base_and_phase() {
        assert_eq!(prefetch_display(100, 200, 50, 100), (150, 300));
        assert_eq!(prefetch_display(0, 0, 150, 200), (150, 200));
    }

    #[test]
    fn metered_winrt_parser() {
        assert!(parse_metered_winrt("Fixed|False|False"));
        assert!(parse_metered_winrt("Variable|False|False"));
        assert!(parse_metered_winrt("Unrestricted|True|False"));
        assert!(parse_metered_winrt("Unrestricted|False|True"));
        assert!(!parse_metered_winrt("Unrestricted|False|False"));
        assert!(!parse_metered_winrt(""));
        assert!(!parse_metered_winrt("Unknown|False|False"));
    }

    #[test]
    fn network_managers_yes_and_guess_yes_are_metered() {
        assert!(metered_by_network_manager(1), "yes");
        assert!(metered_by_network_manager(3), "guess-yes");
        for value in [0, 2, 4, 5] {
            assert!(
                !metered_by_network_manager(value),
                "{value}: unknown, no, guess-no or a value from a newer NetworkManager"
            );
        }
    }

    fn seen(state: &str) -> Seen<'_> {
        Seen {
            state,
            paused: false,
            active: false,
            installing: false,
            retry_due: None,
            wanted: true,
        }
    }

    /// The incident of 2026-10-12: the download held the image cache while the sandbox's own setup waited on it.
    #[test]
    fn the_download_steps_aside_while_a_setup_pulls_and_comes_back_after_it() {
        for state in ["idle", "running", "metered", "yielded"] {
            assert_eq!(
                prefetch_next(&Seen {
                    installing: true,
                    ..seen(state)
                }),
                Next::Yield,
                "{state}"
            );
        }
        // Its automatic retry, due or not, waits for the setup too.
        assert_eq!(
            prefetch_next(&Seen {
                installing: true,
                retry_due: Some(true),
                ..seen("failed")
            }),
            Next::Yield
        );
        // The setup has ended: fetch again only if there is still something to fetch.
        assert_eq!(prefetch_next(&seen("yielded")), Next::Recheck);
        // The reader's pause outranks everything but an end.
        assert_eq!(
            prefetch_next(&Seen {
                paused: true,
                installing: true,
                ..seen("paused")
            }),
            Next::Wait
        );
        assert_eq!(
            prefetch_next(&Seen {
                installing: true,
                ..seen("done")
            }),
            Next::Stop
        );
    }

    /// 2026-12-04, Ubuntu 24.04: 2.1 GB fetched at a first launch before anyone had signed in.
    #[test]
    fn the_download_waits_for_an_account_before_it_starts_and_never_after() {
        fn unwanted(state: &str) -> Seen<'_> {
            Seen {
                wanted: false,
                ..seen(state)
            }
        }
        assert_eq!(prefetch_next(&unwanted("idle")), Next::AwaitAccount);
        assert_eq!(prefetch_next(&seen("idle")), Next::Fetch);
        // Started already (a sign-out mid-download, a pause, a retry): the account no longer decides anything.
        assert_eq!(prefetch_next(&unwanted("yielded")), Next::Recheck);
        assert_eq!(prefetch_next(&unwanted("metered")), Next::Fetch);
        assert_eq!(prefetch_next(&unwanted("done")), Next::Stop);
        assert_eq!(
            prefetch_next(&Seen {
                retry_due: Some(true),
                ..unwanted("failed")
            }),
            Next::Fetch
        );
        // An update's pause before it ever started holds it as a pause does.
        assert_eq!(
            prefetch_next(&Seen {
                paused: true,
                ..unwanted("idle")
            }),
            Next::Wait
        );
    }

    #[test]
    fn a_failed_download_retries_once_when_due_then_stops() {
        assert_eq!(
            prefetch_next(&Seen {
                retry_due: Some(false),
                ..seen("failed")
            }),
            Next::Wait
        );
        assert_eq!(
            prefetch_next(&Seen {
                retry_due: Some(true),
                ..seen("failed")
            }),
            Next::Fetch
        );
        assert_eq!(prefetch_next(&seen("failed")), Next::Stop);
        assert_eq!(prefetch_next(&seen("skipped")), Next::Stop);
        assert_eq!(prefetch_next(&seen("idle")), Next::Fetch);
        // A try already going is waited for, never started twice.
        assert_eq!(
            prefetch_next(&Seen {
                active: true,
                ..seen("running")
            }),
            Next::Wait
        );
    }

    #[test]
    fn a_download_is_settled_once_done_skipped_or_given_up() {
        let with = |state: &str, retry_at: Option<u64>| Prefetch {
            state: state.into(),
            retry_at,
            ..Prefetch::default()
        };
        assert!(settled(&with("done", None)));
        assert!(settled(&with("skipped", None)));
        assert!(settled(&with("failed", None)));
        // Its retry is still to come: the office editor keeps waiting (sidecar.rs).
        assert!(!settled(&with("failed", Some(1))));
        for state in ["idle", "running", "paused", "metered", "yielded"] {
            assert!(!settled(&with(state, None)), "{state}");
        }
        assert_eq!(Prefetch::default().state, "idle");
    }

    #[test]
    fn a_setup_announced_counts_as_running_until_its_run_is_registered() {
        assert!(!install_announced(1_000_000, 0));
        assert!(install_announced(1_000_000, 1_000_000 - 1_000));
        let grace = INSTALL_ANNOUNCE_GRACE.as_millis() as u64;
        assert!(!install_announced(1_000_000, 1_000_000 - grace));
    }

    #[test]
    fn an_image_phase_that_fetched_nothing_says_why() {
        let said = |state: &str, total: u64| Said {
            state: Some(state.into()),
            total,
        };
        assert_eq!(nothing_fetched(&said("skipped", 0)), Some("dockerPulls"));
        assert_eq!(nothing_fetched(&said("elsewhere", 0)), Some("elsewhere"));
        assert_eq!(nothing_fetched(&said("ready", 0)), Some("imageInDocker"));
        assert_eq!(nothing_fetched(&said("ready", 2_200_000_000)), None);
        // An `ic` that exited 0 without a marker fetched what it fetched.
        assert_eq!(nothing_fetched(&Said::default()), None);
    }

    #[test]
    fn a_failed_phase_says_its_last_error_not_its_progress() {
        let stopped = ended(
            Some(1),
            &["error: could not fetch ghcr.io/intentic/sandbox:stable ahead: connection reset by peer"],
        );
        assert_eq!(
            phase_failure("image", "ic image prefetch", &stopped),
            PrefetchFailure {
                phase: "image".into(),
                exit_code: Some(1),
                reason: "could not fetch ghcr.io/intentic/sandbox:stable ahead: connection reset by peer"
                    .into(),
                log: stopped.log.clone(),
            }
        );
        // Nothing on stderr: the last thing it said at all, and never a line that was for this app.
        let mut quiet = ended(Some(2), &[]);
        for line in [
            "intentic: the cache is locked",
            r#"intentic-prefetch: {"state":"failed","done":0,"total":0}"#,
        ] {
            quiet.said.hear(&Line::read(line), false);
        }
        assert_eq!(
            phase_failure("image", "ic image prefetch", &quiet).reason,
            "the cache is locked"
        );
        // Nothing at all: the exit says it.
        let silent = |code| phase_failure("engine", "ic engine fetch", &ended(code, &[])).reason;
        assert_eq!(silent(Some(1)), "ic engine fetch exited with code 1");
        assert_eq!(
            silent(None),
            "ic engine fetch was stopped before it finished"
        );
    }

    #[test]
    fn a_reason_is_one_line_of_at_most_300_characters() {
        assert_eq!(tidy_reason("  error:   a\n   b  "), "a b");
        let long = "x".repeat(400);
        let tidy = tidy_reason(&long);
        assert_eq!(tidy.chars().count(), 300);
        assert!(tidy.ends_with('…'));
    }

    #[test]
    fn a_failed_download_reads_as_the_page_expects() {
        let prefetch = Prefetch {
            state: "failed".into(),
            done: 700,
            total: 900,
            attempt: 1,
            failure: Some(PrefetchFailure {
                phase: "image".into(),
                exit_code: Some(1),
                reason: "could not fetch".into(),
                log: None,
            }),
            retry_at: Some(42),
            skipped: None,
        };
        assert_eq!(
            serde_json::to_value(&prefetch).unwrap(),
            json!({
                "state": "failed",
                "done": 700,
                "total": 900,
                "attempt": 1,
                "failure": { "phase": "image", "exitCode": 1, "reason": "could not fetch" },
                "retryAt": 42,
            })
        );
    }

    #[test]
    fn a_setup_goes_quiet_after_twenty_minutes_without_a_line() {
        let last = 10_000_000;
        let after = SETUP_STALL_AFTER.as_millis() as u64;
        assert!(!quiet_too_long(last + after - 1, last));
        assert!(quiet_too_long(last + after, last));
        // Nothing heard yet is not a stall (the watch starts with the run).
        assert!(!quiet_too_long(last + after, 0));
    }

    /// The stall watch sleeps until the moment the setup would have gone quiet, not a tick at a time.
    #[test]
    fn the_stall_watch_looks_again_when_the_quiet_would_be_too_long() {
        let last = 10_000_000;
        let after = SETUP_STALL_AFTER.as_millis() as u64;
        assert_eq!(
            quiet_left(last + 1_000, last),
            Duration::from_millis(after - 1_000)
        );
        assert_eq!(
            quiet_left(last, 0),
            SETUP_STALL_AFTER,
            "nothing heard yet: a whole stretch from now"
        );
        assert_eq!(
            quiet_left(last + after, last),
            Duration::from_millis(1),
            "never a wait of nothing"
        );
    }

    /// The download's loop rests until something is said, or until the clock alone changes its mind: a retry falling
    /// due, an install's announcement lapsing. With neither, only a change wakes it.
    #[test]
    fn the_download_rests_until_a_retry_or_an_announcement_is_due() {
        let now = 1_000_000_000;
        let grace = INSTALL_ANNOUNCE_GRACE.as_millis() as u64;
        assert_eq!(clock_due(now, 0, None), None);
        assert_eq!(
            clock_due(now, now - grace - 1, None),
            None,
            "an announcement already lapsed"
        );
        assert_eq!(
            clock_due(now, now - 1_000, None),
            Some(Duration::from_millis(grace - 1_000))
        );
        assert_eq!(
            clock_due(now, 0, Some(now / 1000 + 30)),
            Some(Duration::from_secs(30))
        );
        assert_eq!(
            clock_due(now, 0, Some(now / 1000 - 5)),
            Some(Duration::from_millis(1)),
            "overdue: at once"
        );
        assert_eq!(
            clock_due(now, now - 1_000, Some(now / 1000 + 300)),
            Some(Duration::from_millis(grace - 1_000)),
            "the sooner of the two"
        );
    }

    #[test]
    fn a_quiet_setup_shows_its_newest_transcript() {
        let names = [
            "desktop-pc-setup-20261012-110700.log",
            "desktop-pc-setup-20261012-121500.log",
            "desktop-pc-setup-20261012-121500.out",
            "desktop-setup-20261012-130000.log",
            "prefetch-20261012-130000.log",
        ];
        assert_eq!(
            newest_log(names, RUN_SETUP),
            Some("desktop-pc-setup-20261012-121500.log")
        );
        assert_eq!(newest_log(["desktop-setup-1.log"], RUN_SETUP), None);
    }

    #[test]
    fn a_running_setup_says_it_resumed_and_that_it_went_quiet() {
        let running = Setup::Running {
            step: Some("installing the engine".into()),
            percent: 40,
            needs_you: None,
        };
        let store = Store {
            setup: running.clone(),
            setup_resumed: true,
            setup_parked_at: Some(100),
            setup_quiet_since: Some(200),
            setup_log: Some("/logs/desktop-pc-setup-1.log".into()),
            ..Store::default()
        };
        let payload = setup_payload(&store);
        assert_eq!(payload["resumed"], json!(true));
        assert_eq!(payload["parkedAt"], json!(100));
        assert_eq!(payload["quietSince"], json!(200));
        assert_eq!(payload["log"], json!("/logs/desktop-pc-setup-1.log"));
        // Once it has an outcome, neither is said.
        let ended = Store {
            setup: Setup::Ready,
            ..store
        };
        assert_eq!(setup_payload(&ended), json!({ "state": "ready" }));
        let fresh = Store {
            setup: running,
            ..Store::default()
        };
        assert!(setup_payload(&fresh).get("resumed").is_none());
        assert!(setup_payload(&fresh).get("quietSince").is_none());
    }

    /// A reader's setup, 2026-10-26: two rows to do, the engine done and the move running, sat at 50% and "8 min left" for the
    /// whole move. The move's own lines now carry its row, and the page is told which row it is and how the move stands.
    #[test]
    fn the_move_the_setup_carries_fills_its_row_and_says_how_it_stands() {
        let marker =
            |id: &str, detail: &str| json!({ "id": id, "state": "running", "detail": detail });
        let mut store = Store {
            setup_track_ids: vec!["engine".into(), MOVE_ROW.into()],
            setup_row_states: HashMap::from([("engine".into(), "done".into())]),
            setup_marker: Some(marker(
                MOVE_ROW,
                "moving this PC's sandboxes to the intentic engine...",
            )),
            setup_opening: Some("moving this PC's sandboxes to the intentic engine...".into()),
            ..Store::default()
        };
        store.setup = running_now(&store);
        assert!(matches!(store.setup, Setup::Running { percent: 50, .. }));
        let payload = setup_payload(&store);
        assert_eq!(payload["row"], json!(MOVE_ROW));
        assert_eq!(
            payload["moving"],
            json!({}),
            "the row has begun before ic says anything of the move"
        );
        assert!(
            payload.get("reading").is_none(),
            "the sentence the row opened with is no reading"
        );

        let mut moving = SetupMove::default();
        for line in [
            json!({ "slug": "work", "step": "begin", "index": 0, "count": 1, "bytes": 800 }),
            json!({ "slug": "work", "step": "volume", "volume": "work-data", "total": 800 }),
            json!({ "slug": "work", "step": "volume", "done": 350, "total": 800 }),
        ] {
            moving.hear(&serde_json::from_value(line).unwrap());
        }
        store.setup_move = Some(moving);
        store.setup = running_now(&store);
        // 350 of the one sandbox's 800 bytes: 40% of the move's row, which is the second half of the bar.
        assert!(matches!(store.setup, Setup::Running { percent: 70, .. }));
        assert_eq!(
            setup_payload(&store)["moving"],
            json!({ "slug": "work", "index": 0, "count": 1, "step": "volume", "done": 350, "total": 800 })
        );

        // Another row says nothing of the move, and a later sentence of its own is told as a reading.
        store.setup_marker = Some(marker(
            "docker-running",
            "still waiting for Docker's engine (120s before giving up)",
        ));
        store.setup_opening = Some("starting Docker Desktop in the system tray...".into());
        let payload = setup_payload(&store);
        assert_eq!(payload["row"], json!("docker-running"));
        assert_eq!(
            payload["reading"],
            json!("still waiting for Docker's engine (120s before giving up)")
        );
        assert!(payload.get("moving").is_none());

        // A row that is over is no row to say.
        store.setup_marker = Some(json!({ "id": MOVE_ROW, "state": "done", "detail": null }));
        assert!(setup_payload(&store).get("row").is_none());
    }

    #[test]
    fn a_park_says_when_it_was_written() {
        assert_eq!(parse_parked("{\"at\":1791000000}"), Some(1_791_000_000));
        // An older app's park says nothing of when; it still resumes.
        assert_eq!(parse_parked("1"), None);
        assert_eq!(parse_parked(""), None);
        // Marked by the launch its restart made, it still says when.
        assert_eq!(
            parse_parked("{\"at\":1791000000,\"resumed\":true}"),
            Some(1_791_000_000)
        );
    }

    /// A park keeps the sign-in entry until the launch its restart made marks it; one that does not read keeps it too.
    #[test]
    fn a_park_waits_for_its_restart_until_the_launch_it_made_marks_it() {
        assert!(park_waits("{\"at\":1791000000}"), "parked, no restart yet");
        assert!(!park_waits("{\"at\":1791000000,\"resumed\":true}"));
        assert!(park_waits("{\"at\":null,\"resumed\":false}"));
        assert!(park_waits("1"), "an older app's park");
        assert!(park_waits(""), "a park cut short");
    }

    #[test]
    fn a_setup_left_behind_says_when_it_started_and_where_it_was() {
        assert_eq!(
            orphaned_from_ledger("{\"startedAt\":1791000000,\"step\":\"wsl-features\"}"),
            json!({ "startedAt": 1_791_000_000u64, "step": "wsl-features" })
        );
        assert_eq!(
            orphaned_from_ledger("{\"startedAt\":1791000000,\"step\":null}"),
            json!({ "startedAt": 1_791_000_000u64 })
        );
        // Unreadable, it was still left behind.
        assert_eq!(orphaned_from_ledger("garbage"), json!({}));
    }
}
