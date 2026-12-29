//! AN UPDATE THAT TAKES ITSELF (2026-12-29), for whoever did not choose to be asked at once (the web's
//! app/preferences/updatePace.ts, carried here by windows/prefs.rs).
//!
//! A release comes out most days, and each one asked every reader for a restart. Now the download waits, said by nothing but
//! the tray's row, until the app has been out of sight for [`EMPTY_FOR`] with nothing in it that a restart would end; then it
//! installs with no window of the installer's, and the app is back in the tray as it was. A quit still installs it on its way
//! out (update.rs `install_on_exit`), whichever comes first. It is offered after all once a newer Intentic has been out for a
//! week and no such moment came, or when the release running is one to leave at once ([`leaves_now`]).

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use super::{pq, Stage, WAITS_FOR};
use crate::commands::VERSION;
use crate::state::{read_json, write_json};
use crate::windows::WORKSPACE;

/// The preference, and its one value that is not this.
pub(crate) const PACE: &str = "ui-update-pace";
const AT_ONCE: &str = "asap";

const LOOK_EVERY: Duration = Duration::from_secs(60);

/// How long no window of the app has been up before it restarts: the reader who closed it to look at something else is not
/// met by an app that is still starting.
const EMPTY_FOR: Duration = Duration::from_secs(10 * 60);

/// The most often the app restarts itself this way. The release after the one it took is downloaded at once and waits, so an
/// app that lives in the tray fetches a hundred megabytes a day at most, whatever comes out.
const AT_MOST_EVERY: Duration = Duration::from_secs(24 * 60 * 60);

/// How soon after such a restart a launch is its return, rather than somebody opening the app.
const BACK_WITHIN: Duration = Duration::from_secs(10 * 60);

/// What outlives the process, in `update-quiet.json`.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Kept {
    /// The build that learned of a newer one, and when it first did, in milliseconds since the epoch: on disk, since an app
    /// quit every evening would never see a week go by.
    from: String,
    since: u64,
    /// When the app last restarted itself onto an update.
    went: Option<u64>,
    /// What the launch that follows is to find, once.
    back: Option<Back>,
}

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Back {
    /// The release it left for; none for one the package manager had installed already, whose version nobody read.
    version: Option<String>,
    /// The workspace's page was loaded, out of sight: what carries the sandboxes' notifications (notice.rs) and the icon's mark.
    workspace: bool,
}

const FILE: &str = "update-quiet.json";

fn file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|dir| dir.join(FILE))
}

fn kept(app: &AppHandle) -> Kept {
    file(app)
        .and_then(|path| read_json(&path))
        .unwrap_or_default()
}

fn keep(app: &AppHandle, kept: &Kept) -> bool {
    file(app).is_some_and(|path| write_json(&path, kept))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| {
            u64::try_from(since.as_millis()).unwrap_or(u64::MAX)
        })
}

/// How long ago `then` was; nothing for a moment still to come (the clock was set back). Pure.
fn ago(then: u64, now: u64) -> Option<Duration> {
    now.checked_sub(then).map(Duration::from_millis)
}

/* WHETHER IT IS ASKED ABOUT. */

/// Whether release `version` is one to leave at once, as the newest release's manifest says it: `leave` names the last such
/// release (`_editor/web/urgent.json`). Pure.
pub(super) fn leaves_now(manifest: &serde_json::Value, version: &str) -> bool {
    manifest
        .get("leave")
        .and_then(serde_json::Value::as_str)
        .is_some_and(|last| last != "0.0.0" && (version == last || pq::older(version, last)))
}

/// Whether an update waits without a word: not for a reader who asked to be told at once, nor for a release to leave now, nor
/// past a week. Pure.
fn waits_quietly(pace: Option<&str>, urgent: bool, waited: Duration) -> bool {
    pace != Some(AT_ONCE) && !urgent && waited < WAITS_FOR
}

fn at_once(app: &AppHandle) -> bool {
    crate::windows::prefs::value(app, PACE).as_deref() == Some(AT_ONCE)
}

/// Whether `held` has yet to say when `running` learned of a newer one: another build wrote it, or the clock was set back since
/// and its week would never end. Pure.
fn is_news(held: &Kept, running: &str, now: u64) -> bool {
    held.from != running || held.since > now
}

/// A newer Intentic is ready: when this build first learned that, if it had not, and whether to say nothing of it.
pub(super) fn quietly(app: &AppHandle, urgent: bool) -> bool {
    let now = now_ms();
    let mut held = kept(app);
    if is_news(&held, VERSION, now) {
        held = Kept {
            from: VERSION.to_string(),
            since: now,
            ..held
        };
        keep(app, &held);
    }
    let pace = crate::windows::prefs::value(app, PACE);
    waits_quietly(
        pace.as_deref(),
        urgent,
        ago(held.since, now).unwrap_or_default(),
    )
}

/* WHETHER THERE IS ANYTHING TO INTERRUPT. */

/// The pages that said a restart would end something of theirs (`intentic://window?do=holds`): a call, a file not saved, an
/// upload. By label, and only for as long as the page is there ([`held_by_a_page`]).
static HOLDS: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Mutex::default);

/// Page `label` holds such work, or no longer.
pub fn page_holds(label: &str, holds: bool) {
    let mut held = HOLDS.lock().unwrap_or_else(PoisonError::into_inner);
    if holds {
        held.insert(label.to_string());
    } else {
        held.remove(label);
    }
}

fn held_by_a_page(app: &AppHandle) -> bool {
    let mut held = HOLDS.lock().unwrap_or_else(PoisonError::into_inner);
    held.retain(|label| {
        app.get_webview(label).is_some() || crate::seams::browser().page(app, label).is_some()
    });
    !held.is_empty()
}

/// Whether a window of the app's is up, a minimised one too: a restart would take it away from where the reader left it. One
/// that cannot answer counts.
fn anything_up(app: &AppHandle) -> bool {
    app.windows()
        .values()
        .any(|window| window.is_visible().unwrap_or(true))
        || crate::seams::browser().any_up(app)
}

/// Since when nothing of the app has been up.
#[derive(Default)]
struct Empty(Option<Instant>);

impl Empty {
    /// One look, at `now`: whether it has been empty for [`EMPTY_FOR`] by then.
    fn long_enough(&mut self, up: bool, now: Instant) -> bool {
        if up {
            self.0 = None;
            return false;
        }
        now.saturating_duration_since(*self.0.get_or_insert(now)) >= EMPTY_FOR
    }
}

/// Whether enough time has gone by since the app last did this; always for a release to leave now. Pure.
fn spaced(went: Option<u64>, urgent: bool, now: u64) -> bool {
    urgent || went.is_none_or(|went| ago(went, now).is_none_or(|ago| ago >= AT_MOST_EVERY))
}

/// Looks once a minute, for as long as the app runs.
pub(super) fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut empty = Empty::default();
        // allow(product-polling): a moment made of what is up, running and unsaved across the whole app, which no one event says; one look a minute at this process's own state, and the network is not asked
        loop {
            tokio::time::sleep(LOOK_EVERY).await;
            super::said_again(&app);
            let nobody_here = empty.long_enough(anything_up(&app), Instant::now());
            let ready = matches!(
                super::stage(&app),
                Stage::Ready { .. } | Stage::Installed { .. }
            );
            if !ready
                || !nobody_here
                || at_once(&app)
                || !spaced(kept(&app).went, super::urgent(&app), now_ms())
                || held_by_a_page(&app)
                || crate::windows::quit_card::ends_something(&app)
            {
                continue;
            }
            let taking = app.clone();
            let _ =
                tauri::async_runtime::spawn_blocking(move || super::take_quietly(&taking)).await;
        }
    });
}

/* THERE AND BACK. */

/// What was kept before the app left, to put back where it did not go after all ([`stayed`]).
pub(super) struct Before(Kept);

/// The app is about to restart itself onto `version`: what the launch after it goes by. Nothing where that could not be
/// written down, since a launch that knows nothing of it would put a window in front of somebody who asked for none.
pub(super) fn leaving(app: &AppHandle, version: Option<&str>) -> Option<Before> {
    let workspace = crate::frame::face(app, WORKSPACE).is_some();
    let before = kept(app);
    let held = Kept {
        went: Some(now_ms()),
        back: Some(Back {
            version: version.map(str::to_string),
            workspace,
        }),
        ..before.clone()
    };
    keep(app, &held).then_some(Before(before))
}

/// It did not go after all: the next moment is as good as this one was.
pub(super) fn stayed(app: &AppHandle, Before(before): &Before) {
    keep(app, before);
}

/// Whether a launch of `running` at `now` is the return [`leaving`] wrote down. Pure.
fn is_return(back: &Back, went: Option<u64>, running: &str, now: u64) -> bool {
    back.version
        .as_deref()
        .is_none_or(|version| version == running)
        && went
            .and_then(|went| ago(went, now))
            .is_some_and(|ago| ago < BACK_WITHIN)
}

/// This process came up on an update by itself.
static CAME_BACK: AtomicBool = AtomicBool::new(false);

/// Whether it did: the first page somebody looks at says so, once (the web's shell/quietUpdate.ts).
pub fn came_back() -> bool {
    CAME_BACK.load(Ordering::Relaxed)
}

/// What a launch that is such a return does in place of opening a window.
pub struct Return {
    /// The workspace's page was loaded in the tray, and is again.
    pub workspace: bool,
}

/// Asked once, by the launch, before it opens anything: whether nobody asked for it.
pub fn returned(app: &AppHandle) -> Option<Return> {
    let mut held = kept(app);
    let back = held.back.take()?;
    keep(app, &held);
    if !is_return(&back, held.went, VERSION, now_ms()) {
        return None;
    }
    CAME_BACK.store(true, Ordering::Relaxed);
    Some(Return {
        workspace: back.workspace,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const MINUTE: Duration = Duration::from_secs(60);

    fn ms(duration: Duration) -> u64 {
        u64::try_from(duration.as_millis()).unwrap()
    }

    /// The default is to say nothing; a week, an urgent release or the reader's own choice is what it takes to be asked.
    #[test]
    fn an_update_is_asked_about_at_once_only_by_choice_or_need() {
        assert!(waits_quietly(None, false, Duration::ZERO));
        assert!(waits_quietly(Some("away"), false, WAITS_FOR - MINUTE));
        assert!(!waits_quietly(Some("away"), false, WAITS_FOR));
        assert!(!waits_quietly(None, true, Duration::ZERO));
        assert!(!waits_quietly(Some("asap"), false, Duration::ZERO));
    }

    #[test]
    fn a_release_is_left_now_up_to_the_last_one_named() {
        let manifest = serde_json::json!({ "version": "1.216.0", "leave": "1.214.0" });
        assert!(leaves_now(&manifest, "1.213.9"));
        assert!(leaves_now(&manifest, "1.214.0"));
        assert!(!leaves_now(&manifest, "1.215.0"));
        // The file's resting value names no release, a word that is no version neither, and an older manifest has none.
        for manifest in [
            serde_json::json!({ "leave": "0.0.0" }),
            serde_json::json!({ "leave": "soon" }),
            serde_json::json!({ "leave": 3 }),
            serde_json::json!({}),
        ] {
            assert!(!leaves_now(&manifest, "1.214.0"), "{manifest}");
            assert!(!leaves_now(&manifest, "0.0.0"), "{manifest}");
        }
    }

    /// The week is counted by the build that waits it out, from a moment that has been.
    #[test]
    fn the_week_starts_with_each_build_and_again_after_a_clock_set_back() {
        let held = Kept {
            from: "1.2.3".into(),
            since: 1_000,
            ..Kept::default()
        };
        assert!(!is_news(&held, "1.2.3", 2_000));
        assert!(is_news(&held, "1.2.4", 2_000));
        assert!(is_news(&held, "1.2.3", 999));
        assert!(is_news(&Kept::default(), "1.2.3", 2_000));
    }

    /// Ten minutes in a row: a window put up for a moment starts them again.
    #[test]
    fn the_app_is_out_of_sight_for_ten_minutes_without_a_break() {
        let start = Instant::now();
        let mut empty = Empty::default();
        assert!(!empty.long_enough(false, start));
        assert!(!empty.long_enough(false, start + 9 * MINUTE));
        assert!(!empty.long_enough(true, start + 10 * MINUTE));
        assert!(!empty.long_enough(false, start + 11 * MINUTE));
        assert!(!empty.long_enough(false, start + 20 * MINUTE));
        assert!(empty.long_enough(false, start + 21 * MINUTE));
    }

    #[test]
    fn the_app_restarts_itself_once_a_day_at_most_unless_it_must() {
        let now = 1_000 * ms(AT_MOST_EVERY);
        assert!(spaced(None, false, now));
        assert!(!spaced(Some(now - ms(MINUTE)), false, now));
        assert!(spaced(Some(now - ms(MINUTE)), true, now));
        assert!(spaced(Some(now - ms(AT_MOST_EVERY)), false, now));
        // A clock set back since does not hold every update until it has caught up.
        assert!(spaced(Some(now + ms(MINUTE)), false, now));
    }

    /// A launch by hand after an installer that never finished opens its window as any other does.
    #[test]
    fn only_a_launch_soon_after_on_the_release_it_left_for_is_the_return() {
        let now = 1_000_000_000;
        let soon = Some(now - ms(MINUTE));
        let back = |version: Option<&str>| Back {
            version: version.map(str::to_string),
            workspace: true,
        };
        assert!(is_return(&back(Some("1.2.4")), soon, "1.2.4", now));
        assert!(!is_return(&back(Some("1.2.4")), soon, "1.2.3", now));
        assert!(is_return(&back(None), soon, "1.2.9", now));
        let late = Some(now - ms(BACK_WITHIN));
        assert!(!is_return(&back(Some("1.2.4")), late, "1.2.4", now));
        assert!(!is_return(&back(Some("1.2.4")), None, "1.2.4", now));
    }

    /// The file of an app from before a field was there, or of none at all, reads as nothing kept.
    #[test]
    fn what_is_kept_reads_with_any_part_missing() {
        assert_eq!(serde_json::from_str::<Kept>("{}").unwrap(), Kept::default());
        let written = serde_json::to_string(&Kept {
            from: "1.2.3".into(),
            since: 7,
            went: Some(9),
            back: Some(Back {
                version: None,
                workspace: true,
            }),
        })
        .unwrap();
        let read: Kept = serde_json::from_str(&written).unwrap();
        assert_eq!((read.since, read.went), (7, Some(9)));
        assert!(read.back.unwrap().workspace);
    }

    #[test]
    fn a_page_holds_until_it_says_otherwise() {
        let holds = |label: &str| HOLDS.lock().unwrap().contains(label);
        page_holds("test-page", true);
        page_holds("test-page", true);
        assert!(holds("test-page"));
        page_holds("test-page", false);
        assert!(!holds("test-page"));
    }
}
