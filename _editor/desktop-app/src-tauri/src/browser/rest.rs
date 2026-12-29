//! A TAB NOBODY LOOKS AT LETS GO OF ITS PAGE (2026-12-25), which costs what a program costs for as long as it is there, and
//! comes back as it was when it is looked at again (stands.rs has what it comes back from).
//!
//! After an hour behind others; where the computer runs short of memory after five minutes, the one unseen for longest
//! first, until it is short no more. A page is let go of only where everything is known: its app and its engine said that
//! nothing plays, nothing typed waits and nothing would be lost, and the page itself, asked as leaving it would ask, had
//! nothing against it. A page that does not say is one that stays.
//!
//! Never one the person pinned, an agent opened or is at work on, a private window's (nothing of those is kept), a sandbox's
//! or a file's (the app draws those), nor one of a site that may notify, or use the camera or the microphone: that is there to
//! be heard from. Nor is one that sees the screen.

use super::permissions::{any_allowed, Permission};
use super::tabs::Tab;
use super::view::{self, View};
use super::{
    address, blocker, changed, focus_page, logins, looks, pages, permissions, playing, Browser,
    Host,
};
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

const LOOKS_EVERY: Duration = Duration::from_secs(60);
const UNSEEN: Duration = Duration::from_secs(60 * 60);
const UNSEEN_IN_NEED: Duration = Duration::from_secs(5 * 60);
/// How long the computer is given to take back what a page had, before the next one goes for want of it.
const TAKES_BACK: Duration = Duration::from_secs(1);
const ANSWERS_WITHIN: Duration = Duration::from_secs(2);
/// More than this kept by a site for one tab is an app's own data, which is not carried about.
const STORED: usize = 256 * 1024;

/// Whether somebody watches the tabs, which is while a page is behind another.
static WATCHED: AtomicBool = AtomicBool::new(false);

/// What is in front may be another now: the tabs are watched where a page is behind it, and by one watch.
pub(super) fn begin(app: &AppHandle) {
    if is_any_behind(app) && !WATCHED.swap(true, Ordering::SeqCst) {
        tauri::async_runtime::spawn(watch(app.clone()));
    }
}

async fn watch(app: AppHandle) {
    let mut unseen: HashMap<u32, Instant> = HashMap::new();
    // allow(product-polling): what is waited for is an hour going by with nobody looking, and memory running short, of which
    // Windows and Linux have no event in common. Once a minute, over a list of tabs in memory, while a page is behind another.
    loop {
        tokio::time::sleep(LOOKS_EVERY).await;
        if !is_any_behind(&app) {
            WATCHED.store(false, Ordering::SeqCst);
            // One that came between the two found the tabs watched still.
            return begin(&app);
        }
        let behind = behind(&app);
        unseen.retain(|id, _| behind.contains(id));
        for id in behind {
            unseen.entry(id).or_insert_with(Instant::now);
        }
        let mut waiting: Vec<(Instant, u32)> = unseen
            .iter()
            .map(|(id, since)| {
                let used = app.state::<Browser>().stands().used_at(*id);
                (used.map_or(*since, |used| used.max(*since)), *id)
            })
            .collect();
        waiting.sort_unstable();
        for (since, id) in waiting {
            let in_need = is_short();
            if since.elapsed() < if in_need { UNSEEN_IN_NEED } else { UNSEEN } {
                break;
            }
            if let_rest(&app, id).await.is_none() {
                // It has a reason to stay, and is asked again once it has been behind for as long again.
                unseen.insert(id, Instant::now());
            } else if in_need {
                tokio::time::sleep(TAKES_BACK).await;
            }
        }
    }
}

fn is_any_behind(app: &AppHandle) -> bool {
    let browser = app.state::<Browser>();
    let hosts = browser.hosts();
    let is_any = |host: &Host| host.tabs.list().iter().any(|tab| is_behind(host, tab));
    hosts.values().any(is_any)
}

/// The tabs whose pages might be let go of, each behind another in its window.
fn behind(app: &AppHandle) -> Vec<u32> {
    let browser = app.state::<Browser>();
    let hosts = browser.hosts();
    hosts
        .values()
        .flat_map(|host| host.tabs.list().iter().filter(|tab| may_rest(host, tab)))
        .map(|tab| tab.id)
        .collect()
}

/// Whether `tab` of `host` has a page of a site's that nobody looks at, and that may be let go of now or later. Pure.
fn is_behind(host: &Host, tab: &Tab) -> bool {
    // Read as a document, it is not the page that is looked at (reading.rs).
    let is_seen = tab.reading.is_none()
        && (host.shows(tab.id) || host.stage.shows(tab.id) || host.stage.waits_for(tab.id));
    // A private window's page holds the session.
    !is_seen && !tab.asleep && host.private.is_none() && address::web(&tab.url).is_some()
}

/// Whether `tab` of `host` is one that can be done without, for all the app knows of it. Pure.
fn may_rest(host: &Host, tab: &Tab) -> bool {
    // Pinned, it is to be there with whatever comes to it, until it is a document.
    let is_spared = (tab.pinned && tab.reading.is_none()) || tab.agent || tab.drawn.is_some();
    let is_there = !tab.loading && !tab.crashed && tab.trouble.is_none();
    is_behind(host, tab) && !is_spared && is_there
}

/// What a page says when it is asked whether it can go: the words of `ASKED`.
#[derive(Debug, Deserialize, PartialEq)]
struct Answer {
    /// Leaving it would lose something, by its own word or because it fills the screen.
    stays: bool,
    /// Only a document that was written comes back from its address as it was: not a film, nor a file of the site's.
    kind: String,
    kept: Vec<(String, String)>,
}

/// Asks the page what the engine would ask it as it is left, which is where a page that has something unsaved says so.
const ASKED: &str = r#"
const kept = [];
try {
    for (let at = 0; at < sessionStorage.length; at += 1) {
        const key = sessionStorage.key(at);
        kept.push([key, sessionStorage.getItem(key)]);
    }
} catch {}
const full = document.fullscreenElement ?? document.pictureInPictureElement ?? null;
const leaving = document.createEvent("BeforeUnloadEvent");
leaving.initEvent("beforeunload", false, true);
if (full === null) window.dispatchEvent(leaving);
return JSON.stringify({ stays: full !== null || leaving.defaultPrevented || leaving.returnValue !== "", kind: document.contentType, kept });
"#;

async fn ask(page: &View) -> Option<Answer> {
    let (say, heard) = tokio::sync::oneshot::channel();
    pages::run(page, ASKED.to_string(), say);
    let said = tokio::time::timeout(ANSWERS_WITHIN, heard).await;
    serde_json::from_str(&said.ok()?.ok()?.ok()?).ok()
}

/// Whether what a page answered lets it go, and what is kept for it then. Pure.
fn goes(answer: Answer) -> Option<Vec<(String, String)>> {
    let size: usize = answer
        .kept
        .iter()
        .map(|(key, value)| key.len() + value.len())
        .sum();
    let is_written = matches!(answer.kind.as_str(), "text/html" | "application/xhtml+xml");
    (!answer.stays && is_written && size <= STORED).then_some(answer.kept)
}

/// Whether nothing is against letting go of tab `id`'s page.
pub(super) async fn could(app: &AppHandle, id: u32) -> bool {
    let is_free = app.state::<Browser>().with_host_of(id, |_, host| {
        host.tabs.get(id).is_some_and(|tab| may_rest(host, tab))
    });
    is_free == Some(true) && leave_of(app, id).await.is_some()
}

/// Lets go of tab `id`'s page where nothing is against it; whether it did.
pub(super) async fn let_rest(app: &AppHandle, id: u32) -> Option<()> {
    let (url, kept) = leave_of(app, id).await?;
    let (say, heard) = tokio::sync::oneshot::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = say.send(lay_down(&handle, id, &url, kept));
    })
    .ok()?;
    heard.await.ok()?
}

/// What a site keeps for one tab of its own, thing by thing.
type Kept = Vec<(String, String)>;

/// Asks everybody who may have something against tab `id`'s page being let go of. The page it is on, and what is kept of it.
async fn leave_of(app: &AppHandle, id: u32) -> Option<(String, Kept)> {
    let browser = app.state::<Browser>();
    let page = view::of(app, &pages::label(id))?;
    let url = browser
        .with_host_of(id, |_, host| host.tabs.get(id).map(|tab| tab.url.clone()))
        .flatten()?;
    let heard_from = [
        Permission::Notifications,
        Permission::Camera,
        Permission::Microphone,
    ];
    #[cfg(target_os = "linux")]
    if browser.engine.sharing().iter().any(|one| one.is_of(id)) {
        return None;
    }
    if !browser.stands().is_settled(id, &url) || any_allowed(app, id, &url, &heard_from) {
        return None;
    }
    if !is_quiet(&page).await {
        return None;
    }
    let kept = goes(ask(&page).await?)?;
    Some((url, kept))
}

async fn is_quiet(page: &View) -> bool {
    let (say, heard) = tokio::sync::oneshot::channel();
    pages::quiet(page, say);
    matches!(
        tokio::time::timeout(ANSWERS_WITHIN, heard).await,
        Ok(Ok(true))
    )
}

/// The last look, on the thread every page is made and shown on: nobody came to the tab while it was asked.
fn lay_down(app: &AppHandle, id: u32, url: &str, kept: Vec<(String, String)>) -> Option<()> {
    let browser = app.state::<Browser>();
    let rests = browser.with_host_of(id, |_, host| {
        let is_same = host
            .tabs
            .get(id)
            .is_some_and(|tab| tab.url == url && may_rest(host, tab));
        let mut stands = browser.stands();
        if !is_same || !stands.is_settled(id, url) {
            return None;
        }
        stands.rests(id, kept);
        let tab = host.tabs.get_mut(id)?;
        tab.asleep = true;
        if tab.reading.is_some() {
            // It may go on before it has a page again.
            stands.made(id);
        }
        Some(())
    });
    rests.flatten()?;
    if let Some(page) = view::of(app, &pages::label(id)) {
        pages::end(&page);
    }
    let_go(app, id);
    Some(())
}

/// Closes the page of tab `id`, which goes on without one (`Tab::asleep`). On the main thread.
pub(super) fn let_go(app: &AppHandle, id: u32) {
    if let Some(page) = view::of(app, &pages::label(id)) {
        looks::hush(&page);
        page.close();
    }
    looks::page_gone(app, id);
    blocker::page_gone(app, id);
    playing::over(app, id, None);
    app.state::<Browser>().passwords.forget(id);
}

/// Tab `id` goes back or forward past what its page's engine has been through, to where it was before that page was made:
/// that page goes, and another is made there. One with something unsaved is left as it is left for any address, which is
/// the engine's to ask about.
pub(super) fn step_past(app: &AppHandle, id: u32, forward: bool) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let page = view::of(&app, &pages::label(id));
        let said = match &page {
            Some(page) => ask(page).await,
            None => None,
        };
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            if said.as_ref().is_some_and(|answer| answer.stays) {
                let to = handle.state::<Browser>().stands().past(id, forward);
                let to = to.and_then(|to| address::page(&to));
                if let (Some(page), Some(to)) = (page, to) {
                    page.navigate(to);
                }
                return;
            }
            let kept = said.map(|answer| answer.kept);
            if let Some((label, is_in_front)) = turn(&handle, id, forward, kept) {
                permissions::moved(&handle, id, None);
                logins::moved(&handle, id, None);
                let_go(&handle, id);
                changed(&handle, &label);
                // The keyboard was in the page that went.
                if is_in_front {
                    focus_page(&handle, &label);
                }
            }
        });
    });
}

/// The tab itself, put on where it goes, `kept` being what the site it leaves kept for it, where it had a page to say so.
/// The window it is in, and whether it is in front there.
fn turn(
    app: &AppHandle,
    id: u32,
    forward: bool,
    kept: Option<Vec<(String, String)>>,
) -> Option<(String, bool)> {
    let browser = app.state::<Browser>();
    let turned = browser.with_host_of(id, |label, host| {
        let tab = host.tabs.get_mut(id)?;
        let mut stands = browser.stands();
        let to = stands.past(id, forward)?;
        let is_same = address::origin(&to) == address::origin(&tab.url);
        let to = stands.step(id, forward, if is_same { kept } else { Some(Vec::new()) })?;
        if !is_same {
            tab.favicon = None;
        }
        // A stop that was read as a document is one again.
        tab.reading = browser.readings().of(id, &to);
        (tab.url, tab.title, tab.going, tab.find) = (to, None, None, None);
        (tab.loading, tab.crashed) = (tab.reading.is_none_or(|reading| !reading.here), false);
        tab.asleep = tab.reading.is_some();
        tab.readable = tab.asleep;
        host.stage.left(id);
        Some((label.to_string(), host.tab() == Some(id)))
    });
    turned.flatten()
}

/// Tab `id` is about to have a page again.
pub(super) fn wakes(app: &AppHandle, id: u32) {
    let browser = app.state::<Browser>();
    browser.with_host_of(id, |_, host| {
        if let Some(tab) = host.tabs.get_mut(id) {
            tab.asleep = false;
            if let Some(find) = &mut tab.find {
                find.stale = true;
            }
        }
        browser.stands().made(id);
    });
}

/// Whether less than a tenth of the computer's memory is free, by what Linux says of it. Pure.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn is_short_by(said: &str) -> bool {
    let of = |name: &str| -> Option<u64> {
        let line = said.lines().find_map(|line| line.strip_prefix(name))?;
        line.split_whitespace().next()?.parse().ok()
    };
    matches!((of("MemAvailable:"), of("MemTotal:")), (Some(free), Some(all)) if free < all / 10)
}

#[cfg(target_os = "linux")]
fn is_short() -> bool {
    std::fs::read_to_string("/proc/meminfo").is_ok_and(|said| is_short_by(&said))
}

#[cfg(windows)]
fn is_short() -> bool {
    use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut status = MEMORYSTATUSEX {
        dwLength: u32::try_from(size_of::<MEMORYSTATUSEX>()).unwrap_or_default(),
        ..MEMORYSTATUSEX::default()
    };
    // SAFETY: a plain question, answered into this function's own.
    unsafe { GlobalMemoryStatusEx(&mut status) }.is_ok() && status.dwMemoryLoad > 90
}

#[cfg(not(any(windows, target_os = "linux")))]
fn is_short() -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::super::permissions::Permissions;
    use super::super::reading::Reading;
    use super::*;

    fn host() -> Host {
        let mut host = Host::default();
        for id in 1..=3 {
            host.tabs.open(Tab {
                loading: false,
                ..Tab::new(id, &format!("https://{id}.test/"))
            });
        }
        host
    }

    fn resting(host: &Host) -> Vec<u32> {
        host.tabs
            .list()
            .iter()
            .filter(|tab| may_rest(host, tab))
            .map(|tab| tab.id)
            .collect()
    }

    #[test]
    fn only_a_page_behind_another_that_nobody_holds_on_to_is_done_without() {
        let mut held = host();
        assert_eq!(resting(&held), vec![1, 2], "the third is in front");
        let spared: [fn(&mut Tab); 8] = [
            |tab| tab.pinned = true,
            |tab| tab.agent = true,
            |tab| tab.drawn = Some(crate::browser::tabs::Drawn::Editor),
            |tab| tab.asleep = true,
            |tab| tab.loading = true,
            |tab| tab.crashed = true,
            |tab| tab.url = String::new(),
            |tab| tab.url = "file:///tmp/a.pdf".into(),
        ];
        for spare in spared {
            let mut held = host();
            spare(held.tabs.get_mut(1).unwrap());
            assert_eq!(resting(&held), vec![2]);
        }
        // One in front that is read as a document is not looked at itself, pinned or not.
        let front = held.tabs.get_mut(3).unwrap();
        (front.pinned, front.reading) = (
            true,
            Some(Reading {
                at: 0.0,
                here: true,
            }),
        );
        assert_eq!(resting(&held), vec![1, 2, 3]);
        held.private = Some(Permissions::default());
        assert_eq!(resting(&held), Vec::<u32>::new());
    }

    #[test]
    fn tabs_are_watched_while_a_page_is_behind_another() {
        let is_watched = |host: &Host| host.tabs.list().iter().any(|tab| is_behind(host, tab));
        let mut held = host();
        // Not to go now, they may be later: with nothing said of it when.
        held.tabs.get_mut(1).unwrap().loading = true;
        held.tabs.get_mut(2).unwrap().pinned = true;
        assert!(resting(&held).is_empty() && is_watched(&held));
        for id in [1, 2] {
            held.tabs.get_mut(id).unwrap().asleep = true;
        }
        assert!(!is_watched(&held), "the one in front alone has a page");
        held.tabs.select(1);
        assert!(is_watched(&held));
    }

    #[test]
    fn a_page_goes_only_where_it_said_that_nothing_is_lost() {
        let said = |stays: bool, kind: &str, kept: &str| {
            goes(Answer {
                stays,
                kind: kind.into(),
                kept: vec![("key".into(), kept.into())],
            })
        };
        assert_eq!(
            said(false, "text/html", "value"),
            Some(vec![("key".into(), "value".into())])
        );
        assert_eq!(said(true, "text/html", "value"), None);
        assert_eq!(said(false, "application/pdf", "value"), None);
        assert_eq!(said(false, "text/html", &"x".repeat(STORED)), None);
        // One that does not say all of it has said nothing.
        assert!(serde_json::from_str::<Answer>(r#"{"stays":false}"#).is_err());
    }

    #[test]
    fn a_computer_with_less_than_a_tenth_free_is_short() {
        let said = |free: u64| {
            format!("MemTotal:       16000000 kB\nMemFree: 1 kB\nMemAvailable:   {free} kB\n")
        };
        assert!(is_short_by(&said(1_500_000)));
        assert!(!is_short_by(&said(1_600_000)));
        assert!(!is_short_by("nothing of the kind"));
    }
}
