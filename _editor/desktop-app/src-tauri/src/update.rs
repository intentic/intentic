use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

use serde::Serialize;
use tauri::menu::MenuItem;
use tauri::{AppHandle, Emitter, Manager, Wry};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::commands::VERSION;

mod pq;
mod quiet;
mod staging;

pub(crate) use quiet::PACE;
pub use quiet::{came_back, page_holds, returned};

/* This app is tray-resident by design — the × hides the workspace rather than ending the process (windows.rs) — and `main` cuts a release most days. */

/// Where a user goes when this app cannot update itself — the page that offers every artifact by name.
const DOWNLOADS_URL: &str = "https://intentic.dev/download";

/// Long enough for the first window to paint and for a handed-over setup to get going. The check is one small
/// JSON fetch, but a release-day launch would otherwise start a 100 MB download beside a container pull.
const FIRST_CHECK_AFTER: Duration = Duration::from_secs(20);

/// The resident cadence. A tray-resident app has to re-ask; this is the interval that made a machine left up
/// for a week check exactly once before.
const CHECK_EVERY: Duration = Duration::from_secs(6 * 60 * 60);

/// How stale the last check may be when the workspace comes back on screen before it is worth re-asking.
/// Cheaper than shortening `CHECK_EVERY` and it covers the case the interval cannot: a laptop that spent the
/// night asleep with this app in the tray wakes with a timer that has not fired.
const RECHECK_ON_SHOW_AFTER: Duration = Duration::from_secs(60 * 60);

/// How long a download waiting for its restart is offered before a newer release takes its place. A release comes out most
/// days, so an app left running fetched a hundred megabytes a day to swap one waiting update for the next, and nobody ran
/// any of them. A restart installs the one that waits, and the check after it finds the newest.
const WAITS_FOR: Duration = Duration::from_secs(7 * 24 * 60 * 60);

/// After this many consecutive failures that a retry cannot fix ([`lasting`]) the app stops trying and says so. The
/// population this exists for is not having a bad afternoon — it is holding a pubkey that can never verify another
/// release — and retrying forever would only mean never telling them. A failure that passes (no network, a server
/// that did not answer) is not counted: it used to be, so a laptop offline for an afternoon gave up updating for the
/// rest of the run and offered a download "because Intentic couldn't install its own update" (2026-10-12).
const GIVE_UP_AFTER: u32 = 3;

/* WHAT THE APP IS DOING ABOUT ITS OWN VERSION, as one value that every surface renders. */
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Stage {
    /// Nothing asked yet. The state every launch starts in and the only one with nothing to say.
    #[default]
    Idle,
    Checking,
    /// This build is the released one.
    Current,
    Downloading {
        version: String,
        percent: u8,
    },
    /// Downloaded, verified, on disk. The ONLY state that offers a button — an "Update" that then starts a
    /// download is the thing this module exists not to be.
    Ready {
        version: String,
        /// It waits for the app to be out of sight and says nothing meanwhile but its row in the tray (update/quiet.rs).
        quietly: bool,
    },
    /// This copy cannot replace itself: a deb/rpm install, or a manifest it will never be able to verify. The
    /// version is what we know of it, which for a failure may be nothing.
    Manual {
        version: Option<String>,
        reason: String,
        url: String,
    },
    /// A deb or rpm upgrade already replaced this app on disk while it ran ([`replaced_on_disk`]): only a restart onto
    /// it is left, and that is the offer, never a download of what is installed already.
    Installed {
        /// As for [`Stage::Ready`].
        quietly: bool,
    },
}

impl Stage {
    /// What the tray entry says, and whether it can be clicked. The tray is the backstop surface, so it states
    /// the same fact the banner does rather than only appearing when there is something to press. While nothing is
    /// on offer it also names the build running, the first thing asked when helping with a problem, and readable here
    /// when no window will draw (This device's foot says it too, `AppBuild.vue`).
    fn tray(&self) -> (String, bool) {
        match self {
            Stage::Idle | Stage::Checking => (checking_row(), false),
            Stage::Current => (format!("Intentic {VERSION} is up to date"), false),
            Stage::Downloading { version, percent } => {
                (format!("Downloading {version}… {percent}%"), false)
            }
            Stage::Ready { version, .. } => (format!("Restart to update to {version}"), true),
            Stage::Manual { version, .. } => match version {
                Some(version) => (format!("Download Intentic {version}"), true),
                None => ("Download the latest Intentic".into(), true),
            },
            Stage::Installed { .. } => ("Restart to use the new Intentic".into(), true),
        }
    }

    /// The version this app would move to, where one is downloaded.
    pub fn ready_version(&self) -> Option<&str> {
        match self {
            Stage::Ready { version, .. } => Some(version.as_str()),
            _ => None,
        }
    }

    /// The version the workspace's page is to offer: none while it waits quietly.
    pub fn offered_version(&self) -> Option<&str> {
        match self {
            Stage::Ready {
                version,
                quietly: false,
            } => Some(version.as_str()),
            _ => None,
        }
    }
}

/// Everything this app knows about its own next version. One managed value; `stage` is what the surfaces read
/// and the rest is what the worker needs to get from one to the next.
#[derive(Default)]
pub struct UpdateState {
    stage: Mutex<Stage>,
    /// The release `check()` returned, kept for as long as its download is staged — `install` is a method on
    /// it, so without this the bytes on disk could not be applied without asking the network again.
    ready: Mutex<Option<Staged>>,
    last_check: Mutex<Option<Instant>>,
    failures: Mutex<u32>,
    /// Set once, never cleared: the process is on its way out from the moment this is true, and a second
    /// installer racing the first is the one way this can leave a machine with no working app at all.
    installing: AtomicBool,
    /// The update is on disk and only the restart onto it is left, held because a local window had unsaved changes
    /// when it was due (Linux, the one platform `install` returns on). The offer then means that restart.
    restart_due: AtomicBool,
}

struct Staged {
    update: Update,
    file: PathBuf,
    /// When this run first offered it, by the wall clock: a monotonic one stands still while a laptop sleeps.
    since: SystemTime,
    /// The release running is one to leave at once, as the newest one says it (update/quiet.rs `leaves_now`).
    urgent: bool,
}

/// The update row before anything is known, which lib.rs builds the tray with.
pub fn checking_row() -> String {
    format!("Intentic {VERSION} · checking for updates…")
}

/// The tray's own row, held so its text can follow the state without rebuilding the menu (lib.rs builds it).
pub struct TrayUpdate(pub MenuItem<Wry>);

pub fn stage(app: &AppHandle) -> Stage {
    app.state::<UpdateState>().stage.lock().unwrap().clone()
}

/* The store and the three notifications are one function precisely so they cannot come apart. */
fn set(app: &AppHandle, next: Stage) {
    {
        let state = app.state::<UpdateState>();
        let mut held = state.stage.lock().unwrap();
        if *held == next {
            return;
        }
        *held = next.clone();
    }
    let _ = app.emit("desktop://update", next.clone());
    if let Some(tray) = app.try_state::<TrayUpdate>() {
        let (text, enabled) = next.tray();
        let _ = tray.0.set_text(text);
        let _ = tray.0.set_enabled(enabled);
    }
    announce_to_workspace(app, &next);
}

/* The workspace window is remote content with an empty capability list, and that does not change here. */
fn announce_to_workspace(app: &AppHandle, stage: &Stage) {
    let Some(window) = crate::frame::face(app, crate::windows::WORKSPACE) else {
        return;
    };
    // None, where the page may be offering this one: the reader chose to be asked no more.
    let version = match stage {
        Stage::Ready { .. } => stage.offered_version().unwrap_or_default(),
        _ => return,
    };
    let script = format!(
        "window.dispatchEvent(new CustomEvent('intentic-desktop-update', {{ detail: {{ version: \"{}\" }} }}));",
        escape_js(version)
    );
    let _ = window.eval(&script);
}

/// Everything that would end a JavaScript string literal early. Deliberately not a JSON encoder: the only
/// values that reach it are semver strings off a signed manifest, and the point is that a surprise cannot
/// become a statement.
pub fn escape_js(value: &str) -> String {
    value
        .chars()
        .filter(|character| !character.is_control())
        .flat_map(|character| match character {
            '\\' => vec!['\\', '\\'],
            '"' => vec!['\\', '"'],
            '\'' => vec!['\\', '\''],
            '<' => vec!['\\', 'u', '0', '0', '3', 'c'],
            other => vec![other],
        })
        .collect()
}

/* WHETHER THIS PROCESS CAN REPLACE ITSELF AT ALL, decided once, before anything is fetched. */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Updatable {
    /// An artifact `latest.json` names: the NSIS installer, or the AppImage.
    Yes,
    /// A `.deb` or `.rpm` — real installs, with no artifact of their own in the manifest. Asked anyway, so
    /// the fact is stated only when there is something being missed (`check_now`).
    OtherPackaging,
    /// Nothing bundled this: `tauri dev`, a bare `cargo run`. It has no release to be behind, so it is not
    /// told anything at all rather than told it cannot update.
    NotARelease,
}

fn updatable() -> Updatable {
    use tauri::utils::config::BundleType;
    match tauri::utils::platform::bundle_type() {
        Some(BundleType::Deb) | Some(BundleType::Rpm) => Updatable::OtherPackaging,
        Some(_) => Updatable::Yes,
        None => Updatable::NotARelease,
    }
}

/* AN UPGRADE THE PACKAGE MANAGER ALREADY INSTALLED (2026-10-05).
 *
 * A deb or an rpm carries no maintainer script that ends or restarts this app (tauri.conf.json has none to give), so
 * after `apt upgrade` the old app and its file server ran on until Quit, and the next check offered the very release the
 * package manager had just installed, as a download. Linux keeps a running binary's file alive under the process even
 * once its path names another one, so the app asks: is the file at the path it was started from (Tauri reads it before
 * main) still the one running (`/proc/self/exe`)? Another file there is a newer install, and the offer becomes a
 * restart onto it. Only for deb and rpm: the AppImage and the Windows installer replace the app through this module, and
 * know it. No version is read off the new file: running it to ask would start a second copy of the app. */

/// A file's identity: its device and inode.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
type FileId = (u64, u64);

/// Whether the binary at the path this process started from is another file than the one it runs: replaced on disk.
/// A path with nothing there any more (the app uninstalled under itself) is not an install to restart onto. Pure.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn replaced(running: Option<FileId>, on_disk: Option<FileId>) -> bool {
    matches!((running, on_disk), (Some(running), Some(on_disk)) if running != on_disk)
}

#[cfg(target_os = "linux")]
fn replaced_on_disk() -> bool {
    use std::os::unix::fs::MetadataExt;
    let id = |metadata: std::io::Result<std::fs::Metadata>| {
        metadata
            .ok()
            .map(|metadata| (metadata.dev(), metadata.ino()))
    };
    let Ok(started) = tauri::utils::platform::current_exe() else {
        return false;
    };
    replaced(
        id(std::fs::metadata("/proc/self/exe")),
        id(std::fs::metadata(started)),
    )
}

#[cfg(not(target_os = "linux"))]
fn replaced_on_disk() -> bool {
    false
}

/// Say so when a deb or rpm upgrade replaced this app on disk: true when it did (the stage is then [`Stage::Installed`]).
fn installed_anew(app: &AppHandle) -> bool {
    if updatable() != Updatable::OtherPackaging || !replaced_on_disk() {
        return false;
    }
    let quietly = quiet::quietly(app, false);
    set(app, Stage::Installed { quietly });
    true
}

/// Where a verified download waits. The app's own cache directory: discardable by definition, per OS user like
/// everything else this app keeps.
fn staging_dir(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_cache_dir().ok()?.join("updates"))
}

/// Throw away everything staged: this copy is on the newest release, or is one that installs none itself. An install
/// takes its own file away before it starts, so a build that failed to apply cannot be retried on every launch forever,
/// the same take-once rule the parked setup has (state.rs), and for the same reason.
fn clear_staging(app: &AppHandle) {
    if let Some(dir) = staging_dir(app) {
        let _ = std::fs::remove_dir_all(&dir);
    }
    *app.state::<UpdateState>().ready.lock().unwrap() = None;
}

/* THE RESIDENT LOOP. */
pub fn start(app: &AppHandle) {
    // The one build that is told nothing at all: nobody bundled it, so it has no release to be behind and no
    // artifact it could be moved onto. Everything else checks — INCLUDING deb and rpm, which cannot install
    // what they find and are asked anyway, so a machine that is already current is not nagged about a swap it
    // does not need. Being unable to update yourself only matters when there is something to update to.
    // Nor is a copy the OS image carries (Intentic OS, os.rs): the image updates it with everything else, and a copy
    // under /usr could not replace itself anyway.
    if updatable() == Updatable::NotARelease || crate::machine::image_carries_app() {
        return;
    }
    quiet::start(app);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        // What a previous session staged is left for the check: `install` is a method on the `Update` those bytes came
        // with, which died with that process, and the check is what produces a fresh one to verify them against.
        tokio::time::sleep(FIRST_CHECK_AFTER).await;
        // allow(product-polling): a wall-clock schedule: the release feed has no push, so it is asked every few hours (and at once when the workspace comes back on screen, `nudge`)
        loop {
            check_now(&app).await;
            tokio::time::sleep(CHECK_EVERY).await;
        }
    });
}

/// The workspace coming back on screen is the cheapest signal that this machine is awake and in use. Nothing
/// is checked if the timer has already done it recently — this is a backstop for the sleep the interval cannot
/// see, not a second schedule.
pub fn nudge(app: &AppHandle) {
    // A copy the OS image carries checks nothing, here as at `start`.
    if crate::machine::image_carries_app() {
        return;
    }
    // Two file reads, so asked every time rather than on the check's schedule.
    if installed_anew(app) {
        return;
    }
    let due = {
        let state = app.state::<UpdateState>();
        let last = *state.last_check.lock().unwrap();
        last.is_none_or(|last| last.elapsed() > RECHECK_ON_SHOW_AFTER)
    };
    if !due || busy_or_installing(app) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move { check_now(&app).await });
}

/// Whether anything at all is going on that an install must not interrupt. A script run is a `connect.ps1`
/// somebody is watching; an install already under way is the one race that could leave this machine with two
/// installers writing over each other.
fn busy_or_installing(app: &AppHandle) -> bool {
    app.state::<UpdateState>().installing.load(Ordering::SeqCst) || crate::scripts::busy()
}

/* ONE PASS: ask, and download what comes back. */
async fn check_now(app: &AppHandle) {
    if app.state::<UpdateState>().installing.load(Ordering::SeqCst) {
        return;
    }
    if *app.state::<UpdateState>().failures.lock().unwrap() >= GIVE_UP_AFTER {
        return;
    }
    // Installed already, by the package manager: nothing to ask the network about.
    if installed_anew(app) {
        return;
    }
    /* What was true before this pass, so a failure can put it back. */
    let settled = stage(app);
    set(app, Stage::Checking);
    *app.state::<UpdateState>().last_check.lock().unwrap() = Some(Instant::now());

    let updater = match app.updater() {
        Ok(updater) => updater,
        Err(error) => {
            return record_failure(app, settled, None, &error.to_string(), lasting(&error))
        }
    };
    let found = match updater.check().await {
        Ok(Some(update)) => update,
        Ok(None) => {
            *app.state::<UpdateState>().failures.lock().unwrap() = 0;
            clear_staging(app);
            return set(app, Stage::Current);
        }
        Err(error) => {
            return record_failure(app, settled, None, &error.to_string(), lasting(&error))
        }
    };

    // Already holding this one, or one staged lately: the check must not download again, and must not drop the `Update`
    // the staged bytes belong to. One that is itself to be left at once is no update to hold.
    if let Some(waiting) = settled.ready_version() {
        let since = {
            let state = app.state::<UpdateState>();
            let mut ready = state.ready.lock().unwrap();
            ready.as_mut().map(|staged| {
                staged.urgent = quiet::leaves_now(&found.raw_json, VERSION);
                staged.since
            })
        };
        let spoiled = waiting != found.version && quiet::leaves_now(&found.raw_json, waiting);
        if !spoiled && still_offered(waiting, since, &found.version, SystemTime::now()) {
            set(app, settled);
            return said_again(app);
        }
    }

    let version = found.version.clone();

    /* `latest.json` names an AppImage for `linux-x86_64`, so this copy has no artifact of its own to be moved onto. */
    if updatable() == Updatable::OtherPackaging {
        clear_staging(app);
        return set(
            app,
            Stage::Manual {
                version: Some(version),
                reason: "A newer Intentic is out. This one was installed from a .deb or .rpm, which \
                         can't replace itself — download the new version, or switch to the AppImage, \
                         which updates on its own."
                    .to_string(),
                url: DOWNLOADS_URL.to_string(),
            },
        );
    }
    /* A DOWNLOAD THE LAST RUN FINISHED AND NEVER INSTALLED (2026-12-22): the app ended by the computer's shutdown, a crash,
     * or a Quit with work under way. It used to be thrown away at every launch and the same hundred megabytes fetched
     * again twenty seconds later. It passes the same two signatures as a download, or it is not used. */
    let waiting = staging_dir(app).and_then(|dir| {
        staging::kept(&dir, &version, |bytes| {
            found.verify(bytes).map_err(|error| error.to_string())?;
            pq_checked(&found, bytes)
        })
    });
    if let Some(file) = waiting {
        return offer(app, found, file);
    }
    set(
        app,
        Stage::Downloading {
            version: version.clone(),
            percent: 0,
        },
    );

    let progress = app.clone();
    let announced = AtomicU8::new(0);
    let seen = AtomicU64::new(0);
    let reporting = version.clone();
    let bytes = found
        .download(
            move |chunk, total| {
                let so_far = seen.fetch_add(chunk as u64, Ordering::Relaxed) + chunk as u64;
                let Some(total) = total.filter(|total| *total > 0) else {
                    return;
                };
                let percent = ((so_far.min(total) * 100) / total) as u8;
                /* Whole percents only, and only forwards. */
                if percent > announced.load(Ordering::Relaxed) {
                    announced.store(percent, Ordering::Relaxed);
                    set(
                        &progress,
                        Stage::Downloading {
                            version: reporting.clone(),
                            percent,
                        },
                    );
                }
            },
            || {},
        )
        .await;
    let bytes = match bytes {
        Ok(bytes) => bytes,
        Err(error) => {
            return record_failure(
                app,
                settled,
                Some(version),
                &error.to_string(),
                lasting(&error),
            )
        }
    };
    // The plugin checked the minisign signature; the release's post-quantum one is checked here, before anything is
    // staged (update/pq.rs). A refusal is lasting, as a minisign one is: the same bytes will not verify next time.
    if let Err(reason) = pq_checked(&found, &bytes) {
        return record_failure(app, settled, Some(version), &reason, true);
    }

    // A disk with no room or no cache directory is this machine's, and passes: the next check tries again. The version
    // staged before is given up only once this one is on disk, so a pass that fails leaves the offer it found.
    let Some(dir) = staging_dir(app) else {
        return record_failure(
            app,
            settled,
            Some(version),
            "this device has no writable cache directory",
            false,
        );
    };
    match staging::put(&dir, &version, &bytes) {
        Ok(file) => offer(app, found, file),
        Err(error) => record_failure(app, settled, Some(version), &error.to_string(), false),
    }
}

/// Whether the download of `waiting`, offered `since`, stays the offer now that `found` is out: it is the same release, or
/// has waited less than [`WAITS_FOR`]. One offered in the future (the clock was set back) does not. Pure.
fn still_offered(waiting: &str, since: Option<SystemTime>, found: &str, now: SystemTime) -> bool {
    waiting == found
        || since
            .and_then(|since| now.duration_since(since).ok())
            .is_some_and(|waited| waited < WAITS_FOR)
}

/// The release's post-quantum signature over `bytes`, the download of `update` (update/pq.rs).
fn pq_checked(update: &Update, bytes: &[u8]) -> Result<(), String> {
    let version = &update.version;
    let checked = pq::check(
        &update.raw_json,
        update.download_url.as_str(),
        version,
        bytes,
    )?;
    if checked == pq::Checked::Verified {
        eprintln!("intentic: update v{version}: post-quantum signature verified");
    }
    Ok(())
}

/// The verified download in `file` is ready to install.
fn offer(app: &AppHandle, update: Update, file: PathBuf) {
    let version = update.version.clone();
    let urgent = quiet::leaves_now(&update.raw_json, VERSION);
    *app.state::<UpdateState>().failures.lock().unwrap() = 0;
    *app.state::<UpdateState>().ready.lock().unwrap() = Some(Staged {
        update,
        file,
        since: SystemTime::now(),
        urgent,
    });
    let quietly = quiet::quietly(app, urgent);
    set(app, Stage::Ready { version, quietly });
}

/// Whether the release running is one to leave at once, as far as this run has heard.
fn urgent(app: &AppHandle) -> bool {
    let state = app.state::<UpdateState>();
    let ready = state.ready.lock().unwrap();
    ready.as_ref().is_some_and(|staged| staged.urgent)
}

/// The offer as it stands now that the reader chose otherwise, or a week went by: every surface is told where that changes
/// whether it is made. Nothing where nothing is ready.
pub fn said_again(app: &AppHandle) {
    let quietly = || quiet::quietly(app, urgent(app));
    let next = match stage(app) {
        Stage::Ready { version, .. } => Stage::Ready {
            version,
            quietly: quietly(),
        },
        Stage::Installed { .. } => Stage::Installed { quietly: quietly() },
        _ => return,
    };
    set(app, next);
}

/* One failed check is a laptop on a train. */
fn record_failure(
    app: &AppHandle,
    settled: Stage,
    version: Option<String>,
    reason: &str,
    lasting: bool,
) {
    eprintln!("intentic: update check failed: {reason}");
    let give_up = {
        let state = app.state::<UpdateState>();
        let mut count = state.failures.lock().unwrap();
        let (failures, give_up) = counted(*count, lasting);
        *count = failures;
        give_up
    };
    if !give_up {
        // Back to whatever was true before this pass — an unfinished check is not a fact about the version.
        set(app, settled);
        return;
    }
    set(
        app,
        Stage::Manual {
            version,
            reason: UNVERIFIED.to_string(),
            url: DOWNLOADS_URL.to_string(),
        },
    );
}

/// What the offer says once the app has stopped trying: the one kind of failure it stops for, said as what it is.
const UNVERIFIED: &str =
    "Intentic couldn't verify the update it downloaded, so it won't install it. Download the new version instead.";

/// Whether an updater error is one a later try cannot fix: the release's signature does not verify against the key this
/// build carries, or does not decode, or names another version. Everything else (no network, a timeout, a server error,
/// a manifest that did not arrive whole) passes, and the next check tries again.
fn lasting(error: &tauri_plugin_updater::Error) -> bool {
    use tauri_plugin_updater::Error;
    matches!(
        error,
        Error::Minisign(_)
            | Error::Base64(_)
            | Error::SignatureUtf8(_)
            | Error::SignedVersionMismatch { .. }
            | Error::MissingSignedVersion
    )
}

/// A failed pass, counted: the lasting failures in a row after it, and whether the app stops trying. A failure that
/// passes leaves the count as it was, neither closer to giving up nor further from it. Pure.
fn counted(failures: u32, lasting: bool) -> (u32, bool) {
    if !lasting {
        return (failures, false);
    }
    let failures = failures.saturating_add(1);
    (failures, failures >= GIVE_UP_AFTER)
}

/// What the refusal for unsaved changes says, compared by [`act`] to know it is one the user can act on.
const UNSAVED: &str = "Save or close the windows with unsaved changes first.";

/// What the refusal for work under way says. It used to promise "Intentic will update once it finishes", which
/// nothing did: an install is only ever started by the offer being taken, or by a Quit on its way out.
const BUSY: &str = "Something is still running on this computer. Update again once it has finished, or quit Intentic then and it updates on its way out.";

/// What an update that is installed but held from restarting says: the restart is the user's to give once their
/// changes are saved, from the same offer.
const RESTART_HELD: &str = "The update is installed. Save or close the windows with unsaved changes, then restart Intentic to use it.";

/// Why an install was refused, in the words the screen shows. Refusals rather than queues: an update is
/// offered again a moment later, and holding one to run behind somebody's back is exactly what this must not do.
///
/// Unsaved changes in a local window refuse it too, and here rather than at the exit: the Windows installer ends
/// this process with `std::process::exit`, which no exit handler hears, and a restart cannot be held (windows.rs
/// `hold_quit`). After "Quit anyway" nothing counts as unsaved, so an update staged for the way out still installs.
pub fn refusal(app: &AppHandle) -> Option<&'static str> {
    if app.state::<UpdateState>().installing.load(Ordering::SeqCst) {
        return Some("Intentic is already installing an update.");
    }
    if crate::scripts::busy_except(&crate::onboarding::PREFETCH_RUNS) || crate::project::busy() {
        // The screen says it plainly; the log says what, so whoever reads it knows which run to wait for or stop.
        let folders: Vec<String> = crate::project::working()
            .iter()
            .map(|folder| format!("a project change in {}", folder.display()))
            .collect();
        eprintln!(
            "intentic: update held back by: {}",
            held_by(
                &crate::scripts::busy_runs_except(&crate::onboarding::PREFETCH_RUNS),
                &folders
            )
        );
        return Some(BUSY);
    }
    if crate::windows::unsaved::unsaved_windows() > 0 {
        return Some(UNSAVED);
    }
    None
}

/// What holds an update back, as the log names it: each run, then each folder a project change is under way for. Pure.
fn held_by(runs: &[String], folders: &[String]) -> String {
    let all: Vec<&str> = runs.iter().chain(folders).map(String::as_str).collect();
    if all.is_empty() {
        // A poisoned lock answers busy and names nothing.
        "a run this app could not name (its record of runs is unreadable)".to_string()
    } else {
        all.join(", ")
    }
}

/// What follows an install.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum After {
    /// The app comes back in front, with the browser's windows as they were: somebody pressed for it.
    Restart,
    /// It comes back in the tray, which is where it was (update/quiet.rs).
    Tray,
    /// It stays gone: this is its way out.
    Nothing,
}

/// The staged release as the installer is to run where nobody asked for it: with no window, where the ordinary one shows its
/// progress (tauri.conf.json's `passive`). Elsewhere, and where it cannot be read back or would refuse these `bytes`, the one
/// that was staged.
fn unseen(app: &AppHandle, staged: Update, bytes: &[u8]) -> Update {
    if !cfg!(windows) {
        return staged;
    }
    let read_back = app
        .updater_builder()
        .installer_args(["/S"])
        .build()
        .and_then(|updater| updater.restore_update(staged.raw_json.clone()))
        .and_then(|update| match update {
            Some(update) => update.verify(bytes).map(|()| Some(update)),
            None => Ok(None),
        });
    match read_back {
        Ok(update) => update.unwrap_or(staged),
        Err(error) => {
            eprintln!("intentic: the installer will show its progress: {error}");
            staged
        }
    }
}

/* APPLYING IT — the swap, and the only part of this that the user can feel. */
fn install(app: &AppHandle, after: After) -> Result<(), String> {
    let restart = after != After::Nothing;
    if let Some(refusal) = refusal(app) {
        return Err(refusal.to_string());
    }
    let staged = app.state::<UpdateState>().ready.lock().unwrap().take();
    let Some(staged) = staged else {
        return Err("there is no downloaded update to install".to_string());
    };
    let version = staged.update.version.clone();
    let bytes = match std::fs::read(&staged.file) {
        Ok(bytes) => bytes,
        Err(error) => return Err(abandon(app, version, &error.to_string())),
    };
    // Asked again at the last moment the install can still be put back: reading a bundle of a hundred megabytes
    // takes a while, and a window edited meanwhile would be lost to the Windows installer, which ends this process
    // where nothing can ask (windows.rs `hold_quit`). The staged update goes back to be offered again.
    if crate::windows::unsaved::unsaved_windows() > 0 {
        *app.state::<UpdateState>().ready.lock().unwrap() = Some(staged);
        return Err(UNSAVED.to_string());
    }
    // First-launch cache downloads can run for minutes. They are resumable, so pause and join them rather than
    // treating them like a setup someone asked for. Recheck the real work after the pause, before spending the update.
    let resume_prefetch = match crate::onboarding::pause_for_update(app) {
        Ok(resume) => resume,
        Err(error) => {
            *app.state::<UpdateState>().ready.lock().unwrap() = Some(staged);
            return Err(error);
        }
    };
    if let Some(refusal) = refusal(app) {
        *app.state::<UpdateState>().ready.lock().unwrap() = Some(staged);
        if resume_prefetch {
            let _ = crate::onboarding::onboarding_pause(app.clone(), false);
        }
        return Err(refusal.to_string());
    }
    app.state::<UpdateState>()
        .installing
        .store(true, Ordering::SeqCst);
    let _ = std::fs::remove_file(&staged.file);
    // Windows' installer starts the app again by itself unless told not to (the updater's default hands the passive
    // installer `/R`): right for "Restart to update", wrong for the install a Quit carries out on its way out, after which
    // Intentic came back on its own half a minute after the reader had quit it (2026-10-12). Elsewhere this changes
    // nothing: Linux restarts below, and only when asked.
    let update = match after {
        After::Tray => unseen(app, staged.update, &bytes),
        After::Restart | After::Nothing => staged.update,
    }
    .restart_after_install(restart);
    // The Windows updater exits the process itself; it does not emit RunEvent::Exit.
    let before_update = crate::launch::updater_exit();
    crate::seams::browser().before_update(app, after == After::Restart);
    if let Err(error) = update.install(bytes) {
        crate::launch::updater_refused(before_update);
        crate::seams::browser().before_update(app, false);
        if resume_prefetch {
            let _ = crate::onboarding::onboarding_pause(app.clone(), false);
        }
        return Err(abandon(app, version, &error.to_string()));
    }
    // Windows never reaches this line. Linux does, having just replaced the file this process is running from.
    if restart {
        if let Err(error) = restart_onto_update(app, after) {
            if resume_prefetch {
                let _ = crate::onboarding::onboarding_pause(app.clone(), false);
            }
            return Err(error);
        }
    }
    Ok(())
}

/// The restart onto an update already on disk, unless a local window has unsaved changes now: a restart cannot be
/// held once asked for (windows.rs `hold_quit`), so it is not asked for. It waits, and the offer means it from then
/// on (`take_offer`); a quit meanwhile lands on the new version at the next launch all the same.
fn restart_onto_update(app: &AppHandle, after: After) -> Result<(), String> {
    if crate::windows::unsaved::unsaved_windows() > 0 {
        app.state::<UpdateState>()
            .restart_due
            .store(true, Ordering::SeqCst);
        return Err(RESTART_HELD.to_string());
    }
    crate::onboarding::pause_for_update(app)?;
    crate::launch::exiting(crate::launch::ExitCause::Update);
    crate::seams::browser().before_update(app, after == After::Restart);
    app.restart();
}

/// The update taken with nobody pressing for it, at a moment update/quiet.rs found. A refusal is no news: it is tried again at
/// the next such moment.
fn take_quietly(app: &AppHandle) {
    let due = app
        .state::<UpdateState>()
        .restart_due
        .load(Ordering::SeqCst);
    let leaving_for = match stage(app) {
        Stage::Ready { version, .. } => Some(version),
        Stage::Installed { .. } => None,
        _ => return,
    };
    if let Some(refusal) = refusal(app) {
        return eprintln!("intentic: update not taken by itself: {refusal}");
    }
    let Some(before) = quiet::leaving(app, leaving_for.as_deref()) else {
        return eprintln!("intentic: update not taken by itself: its return could not be noted");
    };
    let taken = if due || leaving_for.is_none() {
        restart_onto_update(app, After::Tray)
    } else {
        install(app, After::Tray)
    };
    if let Err(error) = taken {
        quiet::stayed(app, &before);
        eprintln!("intentic: update not taken by itself: {error}");
    }
}

/// An install that failed has spent its staged bytes, so the offer becomes the download page with the reason on
/// it, and `installing` is released so a later check can stage the next release. Answers that sentence.
fn abandon(app: &AppHandle, version: String, error: &str) -> String {
    let reason = format!("Intentic couldn't install {version} ({error}). Download it instead.");
    eprintln!("intentic: {reason}");
    app.state::<UpdateState>()
        .installing
        .store(false, Ordering::SeqCst);
    set(
        app,
        Stage::Manual {
            version: Some(version),
            reason: reason.clone(),
            url: DOWNLOADS_URL.to_string(),
        },
    );
    reason
}

/* WHAT THE OFFER DOES WHEN IT IS TAKEN — one entry point for all three surfaces. BLOCKING: the install reads and
 * unpacks the whole download before it hands over, so every caller runs this off the main thread. */
pub fn take_offer(app: &AppHandle) -> Result<(), String> {
    // Installed already, with the restart held for unsaved changes: the offer is that restart.
    if app
        .state::<UpdateState>()
        .restart_due
        .load(Ordering::SeqCst)
    {
        return restart_onto_update(app, After::Restart);
    }
    match stage(app) {
        Stage::Ready { .. } => install(app, After::Restart),
        // The package manager installed it already: the offer is the restart onto it, once nothing runs that a
        // restart would leave behind.
        Stage::Installed { .. } => match refusal(app) {
            Some(refusal) => Err(refusal.to_string()),
            None => restart_onto_update(app, After::Restart),
        },
        Stage::Manual { url, .. } => {
            use tauri_plugin_opener::OpenerExt;
            app.opener()
                .open_url(url, None::<&str>)
                .map_err(|error| format!("could not open your browser: {error}"))
        }
        // A press this state has nothing to answer with — a banner from a moment ago, a download still being
        // written to disk. Answered rather than dropped, so the surface that pressed it can say so.
        other => Err(format!(
            "there is nothing to install yet (the update is {other:?})"
        )),
    }
}

/// The tray row and the `intentic://update` link, which have nowhere to show a refusal but a dialog of their own. The
/// ones the reader can act on are said there: unsaved changes, and work under way, which used to go to the log alone,
/// so a press on "Restart to update" while a setup ran did nothing anyone could see (2026-10-12).
pub fn act(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(error) = take_offer(&app) {
            eprintln!("intentic: {error}");
            if let Some(title) = refusal_title(&error) {
                use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
                app.dialog()
                    .message(error)
                    .title(title)
                    .kind(MessageDialogKind::Info)
                    .show(|_| {});
            }
        }
    });
}

/// The dialog's title for a refusal the reader can act on, or none for one that is the log's alone. Pure.
fn refusal_title(error: &str) -> Option<&'static str> {
    match error {
        UNSAVED | RESTART_HELD => Some("Save your changes first"),
        BUSY => Some("Intentic is still busy"),
        _ => None,
    }
}

/* THE INVISIBLE PATH, AND THE ONE THAT MAKES "ALWAYS ON THE NEWEST VERSION" TRUE. */
pub fn install_on_exit(app: &AppHandle) {
    // An install already under way is what an "Update" click a moment ago started, and it is on its way to
    // ending this process by itself. Reaching the installer twice is the one race here that could leave a
    // machine with two installers writing over each other and no working app at the end of it.
    if app.state::<UpdateState>().installing.load(Ordering::SeqCst) {
        return;
    }
    if !matches!(stage(app), Stage::Ready { .. }) {
        return;
    }
    if let Err(error) = install(app, After::Nothing) {
        eprintln!("intentic: update not installed on quit: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_held_update_names_what_holds_it() {
        let runs = vec!["pc-setup (pid 42, running for 9 s)".to_string()];
        let folders = vec!["a project change in /home/me/app".to_string()];
        assert_eq!(
            held_by(&runs, &folders),
            "pc-setup (pid 42, running for 9 s), a project change in /home/me/app"
        );
        assert!(held_by(&[], &[]).contains("could not name"));
    }

    /// One download a week at most for an app left running, whatever comes out meanwhile.
    #[test]
    fn a_waiting_download_stays_the_offer_for_a_week_of_newer_releases() {
        let now = SystemTime::now();
        let offered = |ago: Duration| Some(now - ago);
        let minute = Duration::from_secs(60);
        assert!(still_offered("1.2.3", offered(minute), "1.2.4", now));
        assert!(still_offered(
            "1.2.3",
            offered(WAITS_FOR - minute),
            "1.2.9",
            now
        ));
        assert!(!still_offered("1.2.3", offered(WAITS_FOR), "1.2.10", now));
        // The release it holds already is never fetched twice, however long it waits.
        assert!(still_offered("1.2.3", offered(WAITS_FOR * 9), "1.2.3", now));
        // A clock set back, or an offer with no time to it, holds nothing up.
        assert!(!still_offered("1.2.3", Some(now + minute), "1.2.4", now));
        assert!(!still_offered("1.2.3", None, "1.2.4", now));
    }

    /* WHAT EACH STATE OFFERS. */
    #[test]
    fn the_row_names_the_running_build_while_nothing_is_on_offer() {
        for stage in [Stage::Idle, Stage::Checking, Stage::Current] {
            let (text, _) = stage.tray();
            assert!(text.starts_with(&format!("Intentic {VERSION} ")), "{text}");
        }
    }

    #[test]
    fn only_a_finished_download_is_offered_as_an_action() {
        for stage in [
            Stage::Idle,
            Stage::Checking,
            Stage::Current,
            Stage::Downloading {
                version: "1.2.3".into(),
                percent: 40,
            },
        ] {
            assert!(!stage.tray().1, "{stage:?} must not be clickable");
        }
        assert!(
            Stage::Ready {
                version: "1.2.3".into(),
                quietly: true,
            }
            .tray()
            .1
        );
    }

    /// The two populations that can never update themselves — a deb/rpm install, and a copy whose pubkey can
    /// no longer verify a release — get a row that DOES something, because the alternative they have today is
    /// being told nothing at all.
    #[test]
    fn a_copy_that_cannot_update_itself_still_offers_the_download() {
        let manual = Stage::Manual {
            version: Some("1.2.3".into()),
            reason: "…".into(),
            url: DOWNLOADS_URL.into(),
        };
        let (text, enabled) = manual.tray();
        assert!(enabled);
        assert!(text.contains("1.2.3"));

        // A failure this app could not even name a version for still has to lead somewhere.
        let unknown = Stage::Manual {
            version: None,
            reason: "…".into(),
            url: DOWNLOADS_URL.into(),
        };
        assert!(unknown.tray().1);
    }

    /// A deb or rpm upgraded under the running app: the offer is the restart, and it is one.
    #[test]
    fn an_upgrade_already_installed_is_offered_as_a_restart() {
        let (text, enabled) = Stage::Installed { quietly: false }.tray();
        assert!(enabled);
        assert!(text.starts_with("Restart"), "{text}");
        assert_eq!(Stage::Installed { quietly: false }.ready_version(), None);
        assert_eq!(
            serde_json::to_value(Stage::Installed { quietly: true }).unwrap(),
            serde_json::json!({ "kind": "installed", "quietly": true })
        );
    }

    /// The file at the path the app started from is another one than it runs: a newer install. The same file, or none
    /// at all there any more, is not.
    #[test]
    fn a_binary_replaced_on_disk_is_told_from_one_still_in_place() {
        assert!(replaced(Some((1, 10)), Some((1, 11))));
        assert!(replaced(Some((1, 10)), Some((2, 10))));
        assert!(!replaced(Some((1, 10)), Some((1, 10))));
        assert!(!replaced(Some((1, 10)), None));
        assert!(!replaced(None, Some((1, 10))));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_running_binary_still_in_place_is_not_replaced() {
        assert!(!replaced_on_disk());
    }

    /// Only a release that cannot verify against this build's key is a failure a retry cannot fix; a network that
    /// is not there, a timeout or a manifest that did not arrive is tried again at the next check.
    #[test]
    fn only_a_signature_that_cannot_verify_is_a_lasting_failure() {
        use tauri_plugin_updater::Error;
        assert!(lasting(&Error::SignatureUtf8("not base64".into())));
        assert!(lasting(&Error::MissingSignedVersion));
        assert!(lasting(&Error::SignedVersionMismatch {
            signed: "1.0.0".into(),
            announced: "1.0.1".into(),
        }));
        assert!(!lasting(&Error::Network("connection timed out".into())));
        assert!(!lasting(&Error::ReleaseNotFound));
        assert!(!lasting(&Error::Io(std::io::Error::other("disk full"))));
    }

    /// Failures that pass never add up to giving up, however many; three lasting ones in a row do.
    #[test]
    fn a_day_offline_never_gives_up_and_three_unverifiable_releases_do() {
        let mut failures = 0;
        for _ in 0..50 {
            let (count, give_up) = counted(failures, false);
            assert!(!give_up);
            failures = count;
        }
        assert_eq!(failures, 0);
        assert_eq!(counted(0, true), (1, false));
        assert_eq!(counted(1, true), (2, false));
        assert_eq!(counted(2, true), (3, true));
        // A network failure between two that did not verify neither resets the count nor adds to it.
        assert_eq!(counted(2, false), (2, false));
        assert!(UNVERIFIED.contains("verify"), "{UNVERIFIED}");
    }

    /// The refusals the reader can do something about are said in a dialog from the tray, work under way among them.
    #[test]
    fn the_tray_says_why_an_update_is_held() {
        assert_eq!(refusal_title(BUSY), Some("Intentic is still busy"));
        assert_eq!(refusal_title(UNSAVED), Some("Save your changes first"));
        assert_eq!(refusal_title(RESTART_HELD), Some("Save your changes first"));
        assert_eq!(
            refusal_title("there is no downloaded update to install"),
            None
        );
    }

    #[test]
    fn a_downloading_row_says_how_far_it_has_got() {
        let (text, _) = Stage::Downloading {
            version: "1.2.3".into(),
            percent: 42,
        }
        .tray();
        assert!(text.contains("42%"), "{text}");
        assert!(text.contains("1.2.3"), "{text}");
    }

    /// Only `Ready` names a version to the workspace page: the banner exists to offer a swap that is already
    /// downloaded, and a page told about a version mid-download would draw a button that starts a wait.
    #[test]
    fn the_page_is_told_about_a_version_only_once_it_is_downloaded() {
        assert_eq!(
            Stage::Ready {
                version: "1.2.3".into(),
                quietly: false,
            }
            .offered_version(),
            Some("1.2.3")
        );
        // Nor about one that waits for the app to be out of sight, though it is ready all the same.
        let waiting = Stage::Ready {
            version: "1.2.3".into(),
            quietly: true,
        };
        assert_eq!(waiting.offered_version(), None);
        assert_eq!(waiting.ready_version(), Some("1.2.3"));
        assert_eq!(
            Stage::Downloading {
                version: "1.2.3".into(),
                percent: 99
            }
            .ready_version(),
            None
        );
        assert_eq!(Stage::Current.ready_version(), None);
    }

    /* It arrives on a minisign-verified manifest this repo publishes, so nothing hostile is expected in it. */
    #[test]
    fn nothing_can_end_the_string_it_is_injected_into() {
        assert_eq!(escape_js("1.2.3"), "1.2.3");
        assert_eq!(escape_js("a\"b"), "a\\\"b");
        assert_eq!(escape_js("a\\b"), "a\\\\b");
        assert_eq!(escape_js("a'b"), "a\\'b");
        // The one that closes a <script> block rather than a string literal.
        assert_eq!(escape_js("</script>"), "\\u003c/script>");
        // Newlines end a statement, so they do not survive at all.
        assert_eq!(escape_js("1.2\n.3"), "1.2.3");
    }
}
