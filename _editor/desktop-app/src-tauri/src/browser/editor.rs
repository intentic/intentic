//! THE PERSON'S SANDBOXES IN THE BROWSER'S OWN WINDOWS (2026-12-23; tabs since 2026-12-25): one opened there is a tab as a
//! website is, with a page, an address and a way back of its own. All of them are found on a new tab, and nothing is on the
//! strip that is not open.
//!
//! What is drawn in such a tab is the hosted editor, the page the workspace is (windows/hosted.rs), in a webview of the
//! window's (tabs.rs `Drawn`). It is on the app's own profile, signed in as the workspace is, never on the one web pages
//! have; no capability names its label, so it reaches the app only by the links every hosted page does.
//!
//! A SANDBOX HAS ONE TAB IN A WINDOW ([`open`]): asked for again, whatever asks, that one is come back to, and it is not left
//! for a website typed into its address bar, which opens beside it. Another of the editor's pages opened from it (an app of
//! the sandbox's, a panel) is a tab too, and so is an app opened from a new tab. One whose window comes to this screen gives
//! its tab to that ([`awaits`], programs.rs).
//!
//! ITS FILES HAVE ONE TAB OF THEIR OWN ([`place_at`], 2026-12-29), which every folder opens in: a folder asked for on a new tab
//! took the sandbox's own tab off whatever was open there until then. What is pressed in it that is no file goes to that tab.
//! Its contacts have one too (2026-12-31), which every conversation with one of them opens in.
//!
//! A private window has none of it, and neither has This computer, whose own rail holds the sandboxes.

use super::tabs::{Drawn, Side, Tab, Tabs};
use super::view::{self, View};
use super::{
    accounts, act_on, bar, changed, focus_front, own_folders, pages, pinned, pinned_apps, programs,
    room, screen, tell, Act, Beside, Browser, Host, Word, WINDOW,
};
use crate::own_sandbox::{self, Own};
use crate::presence::Presence;
use crate::setup_link::folders::Folder;
use crate::setup_link::{Roster, RosterEntry};
use crate::state::AppState;
use crate::windows::hosted::{app_origin, page_webview, watch_leaving};
use serde::Serialize;
use std::collections::HashMap;
use std::time::Duration;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Url};

const EVENT: &str = "browser://roster";

/// How long the page before it may be gone before the editor's is shown as it is, drawn or not.
const DRAWS_WITHIN: Duration = Duration::from_secs(8);

pub(super) fn label(id: u32) -> String {
    format!("{}{id}", crate::labels::EDITOR)
}

pub(super) use crate::labels::editor_tab as id_of;
pub use crate::labels::is_editor_tab as is;

/// The path of a sandbox on the editor, which opens it on the view the last one was left on (the web's shellGates.ts).
pub(super) fn path_of(sandbox: &str) -> String {
    format!("/?sandbox={sandbox}")
}

/// The sandbox `path` names, to go to or a page of (the web's lib/routes/links.ts, `/s/<id>/…`). Pure.
pub(super) fn sandbox_in(path: &str) -> Option<String> {
    let url = Url::parse("http://editor.invalid").ok()?.join(path).ok()?;
    let asked = url
        .query_pairs()
        .find(|(key, _)| key == "sandbox")
        .map(|(_, id)| id.into_owned());
    let mut segments = url.path_segments()?;
    let inside = (segments.next() == Some("s"))
        .then(|| segments.next().map(str::to_string))
        .flatten();
    asked
        .or(inside)
        .filter(|id| crate::setup_link::is_sandbox_id(id))
}

/// The shortest end of an id that a page's address names a sandbox by.
const SEGMENT_KEY_LENGTH: usize = 6;

/// `path` with its sandbox named by the whole of its id, which is what a tab knows it by: a page writes its name and the end of
/// its id instead (`/s/intentic-zi4n3i/…`, the contract's app-routes/sandbox-segment.ts). As it stands where none of
/// `sandboxes`, or more than one, ends so. Pure.
fn by_whole_id(path: &str, sandboxes: &[RosterEntry]) -> String {
    let named = path.strip_prefix("/s/").and_then(|rest| {
        let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
        let (segment, inside) = rest.split_at(end);
        let key = segment.rsplit('-').next()?;
        let is_whole = sandboxes.iter().any(|it| it.id == segment);
        if is_whole || key.len() < SEGMENT_KEY_LENGTH {
            return None;
        }
        let mut its = sandboxes.iter().filter(|it| it.id.ends_with(key));
        let (one, other) = (its.next()?, its.next());
        other.is_none().then(|| format!("/s/{}{inside}", one.id))
    });
    named.unwrap_or_else(|| path.to_string())
}

/// `path` of the editor as an address. Pure.
pub(super) fn url_at(base: &str, path: &str) -> String {
    format!("{}{path}", base.trim_end_matches('/'))
}

/// Where sandbox `id` is, by the editor served at `base`.
pub(super) fn address_of(base: &str, id: &str) -> String {
    url_at(base, &path_of(id))
}

/// Whether window `label`, which `host` is, has the person's sandboxes.
pub(super) fn has_them(label: &str, host: &Host) -> bool {
    label.starts_with(WINDOW) && host.private.is_none()
}

/// The page of the editor's that address `url` is, asked for in window `label`: none where that has no sandboxes, and it is
/// a website's address like any other.
pub(super) fn path_in(app: &AppHandle, label: &str, url: &Url) -> Option<String> {
    let origin = app_origin(&app.state::<AppState>());
    let browser = app.state::<Browser>();
    let has_them = browser
        .hosts()
        .get(label)
        .is_some_and(|host| has_them(label, host));
    (has_them && url.origin() == origin.origin()).then(|| path_under(url, &origin))
}

/* WHAT A HOST ASKS. */

/// The app of a sandbox's that `path` opens in a tab of its own (the web's lib/routes/windowPaths.ts `appWindowPath`), and what
/// that is called where it says so; no app, but the desktop they are on, by an empty name. Pure.
fn app_in(path: &str) -> Option<(String, Option<String>)> {
    let url = Url::parse("http://editor.invalid").ok()?.join(path).ok()?;
    if !url.path().ends_with("/floating/app") {
        return None;
    }
    let said = |name: &str| {
        let mut pairs = url.query_pairs();
        pairs
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.into_owned())
    };
    Some((said("app").unwrap_or_default(), said("name")))
}

/// Whether an app is what the page at `url` is of, or the desktop they are on. Pure.
pub(super) fn is_app(url: &str) -> bool {
    app_in(url).is_some()
}

/// The app that the page at `url` is of, as its sandbox has it. Pure.
pub(super) fn app_at(url: &str) -> Option<String> {
    app_in(url)
        .map(|(app, _)| app)
        .filter(|app| !app.is_empty())
}

/// The path of the page that opens the app `sandbox` has as `key`, called `name`, with one of its commands (the web's
/// `appWindowPath`). Pure.
pub(super) fn path_of_app(sandbox: &str, key: &str, name: &str, command: &str) -> String {
    let said = [("app", key), ("name", name), ("command", command)];
    let query = url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs(said)
        .finish();
    format!("/s/{sandbox}/floating/app?{query}")
}

/// What of a sandbox has a tab to itself (the web's lib/routes/placeTab.ts), by the word its address has for it.
const PLACES: [&str; 2] = ["files", "contacts"];

/// The place of a sandbox that `path` shows in the tab it has to itself (the web's `filesTabPath`, `contactsTabPath`), and what
/// in it as the address writes that, a folder or a contact: empty for all of them. Pure.
fn place_in(path: &str) -> Option<(&'static str, String)> {
    let url = Url::parse("http://editor.invalid").ok()?.join(path).ok()?;
    let mut parts = url.path_segments()?.skip_while(|part| *part != "s").skip(2);
    if parts.next() != Some("floating") {
        return None;
    }
    let asked = parts.next()?;
    let place = PLACES.into_iter().find(|place| *place == asked)?;
    let inside: Vec<_> = parts.filter(|part| !part.is_empty()).collect();
    Some((place, inside.join("/")))
}

/// The place of a sandbox that the page at `url` is, in the tab that has to itself. Pure.
pub(super) fn place_at(url: &str) -> Option<&'static str> {
    place_in(url).map(|(place, _)| place)
}

/// Whether what `path` names is shown by the tab on it already, wherever in it the person went: a sandbox and a place of it are
/// left as they were, and an app's tab is on nothing else. A page of the sandbox, a folder or a contact is somewhere to go.
/// Pure.
fn is_come_back_to(path: &str) -> bool {
    let is_sandbox = || sandbox_in(path).is_some_and(|id| path == path_of(&id));
    app_in(path).is_some()
        || place_in(path).map_or_else(is_sandbox, |(_, inside)| inside.is_empty())
}

/// The tab that is on what `path` names: the app, by its page or its window, the place of the sandbox, or else the sandbox,
/// whichever page of it that is on. Pure.
pub(super) fn tab_on<'a>(tabs: &'a Tabs, path: &str) -> Option<&'a Tab> {
    let sandbox = sandbox_in(path);
    if let Some(place) = place_at(path) {
        let mut tabs = tabs.list().iter();
        return tabs.find(|tab| {
            tab.drawn == Some(Drawn::App)
                && tab.sandbox == sandbox
                && place_at(&tab.url) == Some(place)
        });
    }
    let Some((app, _)) = app_in(path) else {
        return tabs.editor_on(sandbox.as_deref());
    };
    tabs.list().iter().find(|tab| {
        let is_its = match tab.drawn {
            Some(Drawn::App) => app_in(&tab.url).is_some_and(|(its, _)| its == app),
            _ => programs::is_app(tab.app.as_deref(), &app),
        };
        is_its && tab.sandbox == sandbox
    })
}

/// Has the tab on what `path` names in front, one made for it where there is none; its id, and whether that one is on `path`
/// already ([`is_come_back_to`]). Pure.
fn turn_to(tabs: &mut Tabs, base: &str, path: &str, id: impl FnOnce() -> u32) -> (u32, bool) {
    let sandbox = sandbox_in(path);
    if let Some(there) = tab_on(tabs, path).map(|tab| tab.id) {
        tabs.select(there);
        return (there, is_come_back_to(path));
    }
    let url = url_at(base, path);
    let tab = match app_in(path) {
        Some((_, name)) => Tab {
            title: name,
            ..Tab::drawn(id(), &url, Drawn::App, sandbox)
        },
        None if place_at(path).is_some() => Tab::drawn(id(), &url, Drawn::App, sandbox),
        None => Tab::drawn(id(), &url, Drawn::Editor, sandbox),
    };
    (tabs.open_editor(tab), true)
}

/// The editor in front in window `host`, at `path`: a sandbox, a page of one, an app of one, or a page of the person's own;
/// `beside` another tab where there is room for it. A pinned sandbox is pinned there too.
pub(super) fn open(app: &AppHandle, host: &str, path: &str, beside: Option<Beside>) {
    let Some(path) = crate::machine_face::safe_face_path(Some(path)) else {
        return;
    };
    let path = &by_whole_id(path, &app.state::<AppState>().roster().sandboxes);
    if own_sandbox::own(app).is_some_and(|own| is_being_made(&own, path)) {
        // There is nothing to open yet; one that stopped is gone on with.
        return own_sandbox::pressed(app);
    }
    let base = app.state::<AppState>().app_url();
    let pinned = pinned::standing(app);
    let browser = app.state::<Browser>();
    let goes = {
        let mut hosts = browser.hosts();
        let Some(held) = hosts.get_mut(host).filter(|held| has_them(host, held)) else {
            return;
        };
        let was = held.tab();
        let (id, is_there) = turn_to(&mut held.tabs, &base, path, || browser.id());
        let is_beside =
            beside.is_some_and(|Beside { by, side }| held.tabs.join(id, by, side, browser.id()));
        if is_beside || held.tab() != was {
            held.stage.turned();
        }
        if pinned.iter().any(|it| is_pinned_in(&held.tabs, id, it)) {
            held.tabs.pin(id, true);
        }
        let page = view::of(app, &label(id));
        if let Some(tab) = held.tabs.get_mut(id).filter(|_| !is_there) {
            if page.is_none() {
                // Its page is made there instead.
                tab.url = url_at(&base, path);
            }
        }
        page.filter(|_| !is_there)
    };
    if let Some(page) = goes {
        go(&page, path);
    }
    changed(app, host);
}

/// Whether `path` is of the computer's own sandbox, and that is still being made. Pure.
fn is_being_made(own: &Own, path: &str) -> bool {
    own.making.is_some() && sandbox_in(path).as_ref() == Some(&own.id)
}

/// Whether tab `id` is sandbox `pinned`'s. Pure.
fn is_pinned_in(tabs: &Tabs, id: u32, pinned: &str) -> bool {
    tabs.get(id).is_some_and(|tab| tab.is_sandbox(pinned))
}

/// The page the editor draws in a tab, taken to `path` where it stands.
fn go(page: &View, path: &str) {
    let base = page.app_handle().state::<AppState>().app_url();
    let origin = Url::parse(&base)
        .map(|url| url.origin().ascii_serialization())
        .unwrap_or_default();
    let script = crate::windows::scripts::open_in_place(&origin, path, &url_at(&base, path));
    page.eval(&script);
}

/* ITS PAGE. */

/// The page of tab `id` in `host`'s window, one of the editor's at `url`, made out of sight as large as `size`. It is
/// called what it says it is. On the main thread.
pub(super) fn build(
    app: &AppHandle,
    host: &View,
    id: u32,
    url: Url,
    size: LogicalSize<f64>,
) -> tauri::Result<View> {
    let host = match host {
        View::Webview(host) => host,
        #[cfg(target_os = "linux")]
        View::Engine(host) => {
            use super::engine::{open, Kind};
            let page = open(app, host, id, Kind::Editor, url.as_str());
            return Ok(View::Engine(page));
        }
    };
    let origin = app_origin(&app.state::<AppState>());
    let window = host.window();
    let page = page_webview(app, &label(id), url)
        .focused(false)
        .on_document_title_changed({
            let app = app.clone();
            move |_, title| super::hear(&app, id, Word::Title(title))
        });
    let page = window.add_child(page, LogicalPosition::new(0.0, 0.0), size)?;
    let _ = page.hide();
    pages::lay_over(app, host, &page, id);
    pages::hear_steps(app, &page, id);
    crate::frame::borders(&window, &page);
    // As the workspace's page has them (windows.rs `build_workspace`).
    crate::offline::watch(&page, &origin);
    watch_leaving(&page, &origin);
    crate::drop_copy::watch(&page, &origin);
    crate::microphone::allow(&page, &origin);
    Ok(View::Webview(page))
}

/// Page `label` begins to load, or has: said of every page of the editor's (windows/hosted.rs), and heard of a tab's.
pub fn loads(app: &AppHandle, label: &str, loading: bool) {
    if let Some(id) = id_of(label) {
        super::hear(app, id, Word::Loading(loading));
    }
}

/// Answers once `page`, one of Intentic's own, has drawn what it is to be seen with: a page just made has its whole screen to
/// load first.
pub(super) async fn has_drawn(page: &View) {
    crate::windows::chrome::screen_drawn_within(page.label(), DRAWS_WITHIN).await;
    pages::has_drawn(page).await;
}

/// Whether page `label` is on screen in its window: any but an editor's that is behind another tab.
pub fn drawn(app: &AppHandle, label: &str) -> bool {
    let Some(id) = id_of(label) else {
        return true;
    };
    app.state::<Browser>()
        .with_host_of(id, |window, host| {
            (host.shows(id) || host.shows_room(id)) && crate::seams::screen().shows(window)
        })
        .unwrap_or_default()
}

/// The page that reads how the sandboxes stand while none is looked at (shown.rs): the sandbox open longest.
pub fn reader(app: &AppHandle) -> Option<String> {
    let browser = app.try_state::<Browser>()?;
    let hosts = browser.hosts();
    let tabs = hosts.values().flat_map(|host| host.tabs.list());
    let open = tabs.filter(|tab| tab.drawn == Some(Drawn::Editor) && !tab.asleep);
    let first = open.filter(|tab| tab.sandbox.is_some()).map(|tab| tab.id);
    first.min().map(label)
}

/// Tab `id` went: nothing said of a page of the editor's in it holds for another.
pub(super) fn gone(app: &AppHandle, id: u32) {
    let label = label(id);
    crate::windows::chrome::forget_chrome(&label);
    if crate::shown::forget(&label) {
        crate::shown::reader_gone(app);
    }
}

/* WHAT ITS PAGE SAYS. */

/// What page `label` says of its tab, and the window that is news to.
fn news_of(app: &AppHandle, label: &str, said: impl FnOnce(&mut Tab) -> bool) -> Option<String> {
    let id = id_of(label)?;
    let host = app.state::<Browser>().with_host_of(id, |label, host| {
        let is_news = host.tabs.get_mut(id).is_some_and(said);
        is_news.then(|| label.to_string())
    });
    host.flatten()
}

/// The same, kept with the tab.
fn hear_of(app: &AppHandle, label: &str, said: impl FnOnce(&mut Tab) -> bool) {
    if let Some(host) = news_of(app, label, said) {
        tell(app, &host);
        super::save_soon(app);
    }
}

/// The page `label` is on `sandbox` now, wherever it went from: its own menus and keys move it too.
pub fn at(app: &AppHandle, label: &str, sandbox: Option<String>) {
    hear_of(app, label, |tab| {
        // An app stays its sandbox's while its page says nothing of one.
        if sandbox.is_none() && tab.drawn == Some(Drawn::App) {
            return false;
        }
        std::mem::replace(&mut tab.sandbox, sandbox.clone()) != sandbox
    });
}

/// The page `label` has these on the bar from now on (bar.rs).
pub fn has_on_bar(app: &AppHandle, label: &str, items: Vec<bar::Item>) {
    // None of it is kept past the page (session.rs), which says it at every letter typed there.
    if let Some(host) = news_of(app, label, |tab| bar::put(tab, items)) {
        tell(app, &host);
    }
}

/// A link out of page `label` opens as a tab beside it, and so does another of the editor's own pages. Whether it did: a
/// page that is no editor's, and mail or a call, go where they always have.
pub fn leaves(app: &AppHandle, label: &str, url: &Url) -> bool {
    let Some(id) = id_of(label) else {
        return false;
    };
    let host = app
        .state::<Browser>()
        .with_host_of(id, |label, _| label.to_string());
    let (Some(host), "http" | "https") = (host, url.scheme()) else {
        return false;
    };
    // Off the page's own event: each of these builds a webview.
    let (app, url) = (app.clone(), url.clone());
    tauri::async_runtime::spawn(async move {
        let origin = app_origin(&app.state::<AppState>());
        if url.origin() == origin.origin() {
            open_page(&app, id, &url, false);
        } else {
            let url = Some(url.to_string());
            act_on(
                &app,
                &host,
                Act::Open {
                    url,
                    beside: None,
                    account: Some(accounts::USUAL),
                },
            );
        }
    });
    true
}

/// The page `label` asked for an app whose window may come to this screen, and take its tab; or, not `on`, has it itself.
pub fn awaits(app: &AppHandle, label: &str, on: bool) {
    hear_of(app, label, |tab| {
        let on = on && tab.drawn == Some(Drawn::App);
        std::mem::replace(&mut tab.awaits, on) != on
    });
}

/// The tab page `label` is goes, as its × would have it. Whether it is one.
///
/// One that waits for the window of its app is done, and stays for that. A program that was open already has no other to show:
/// it is gone to in its own tab.
pub fn closes(app: &AppHandle, label: &str) -> bool {
    let tab = id_of(label).and_then(|id| {
        let browser = app.state::<Browser>();
        let tab = browser.with_host_of(id, |host, held| {
            held.tabs.get(id).map(|tab| (host.to_string(), tab.clone()))
        });
        tab.flatten()
    });
    let Some((host, tab)) = tab else {
        return false;
    };
    if tab.awaits && screen::is(&host) {
        let its = tab.sandbox.zip(app_at(&tab.url));
        let window = its.and_then(|(sandbox, key)| programs::of_app(app, &sandbox, &key));
        let Some(window) = window else {
            return true;
        };
        programs::select(app, window);
    }
    act_on(app, &host, Act::Close { id: tab.id });
    true
}

/// A panel page `label` has of its own at `url`, which would float over any other window (windows/hosted.rs): a tab here, side
/// by side with that page. Whether `label` is an editor's.
pub fn floats(app: &AppHandle, label: &str, url: &Url) -> bool {
    let Some(id) = id_of(label) else {
        return false;
    };
    open_page(app, id, url, true);
    true
}

/// The editor's own page at `url`, opened from page `opener`: a tab next to it, or side by side with it where it goes
/// `beside` and there is room. A page that is no sandbox's has a window of the browser's, as it has nothing to be called by
/// on a strip. A place of a sandbox has the one tab, and what is opened from that, or from the assistant on the desktop, is
/// the sandbox's own to show.
fn open_page(app: &AppHandle, opener: u32, url: &Url, beside: bool) {
    let state = app.state::<AppState>();
    let path = path_under(url, &app_origin(&state));
    let path = by_whole_id(&path, &state.roster().sandboxes);
    let browser = app.state::<Browser>();
    let from = browser.with_host_of(opener, |label, host| {
        let tab = host.tabs.get(opener);
        // The assistant is no tab, and what is pressed there has nothing to stand next to (room.rs).
        let is_place = tab.is_none_or(|tab| place_at(&tab.url).is_some());
        (
            label.to_string(),
            tab.and_then(|tab| tab.sandbox.clone()),
            is_place,
        )
    });
    let Some((strip, on, from_place)) = from else {
        return;
    };
    let is_place = place_at(&path).is_some();
    if is_place || from_place && app_in(&path).is_none() && sandbox_in(&path).is_some() {
        open(app, &strip, &path, None);
        focus_front(app, &strip);
        return;
    }
    let Some(sandbox) = sandbox_in(&path).or(on) else {
        return open_window(app, &path);
    };
    let id = browser.id();
    let tab = Tab::drawn(id, url.as_str(), Drawn::App, Some(sandbox));
    if let Some(host) = browser.hosts().get_mut(&strip) {
        host.tabs.open_from(opener, tab, true);
        if beside {
            host.tabs.join(id, opener, Side::Right, browser.id());
        }
        host.stage.turned();
    }
    changed(app, &strip);
    focus_front(app, &strip);
}

/// The editor's page at `path` in a tab next to tab `opener`.
pub(super) fn open_next_to(app: &AppHandle, opener: u32, path: &str) {
    let url = Url::parse(&url_at(&app.state::<AppState>().app_url(), path));
    if let Ok(url) = url {
        open_page(app, opener, &url, false);
    }
}

/// `url` as a path of the editor served at `base`. Pure.
fn path_under(url: &Url, base: &Url) -> String {
    let path = url.path();
    let path = path
        .strip_prefix(base.path().trim_end_matches('/'))
        .unwrap_or(path);
    format!("{path}{}", &url[url::Position::AfterPath..])
}

/// Another window of the browser's with the editor in it at `path`.
pub(super) fn open_window(app: &AppHandle, path: &str) {
    let base = app.state::<AppState>().app_url();
    let browser = app.state::<Browser>();
    let mut host = Host::default();
    turn_to(&mut host.tabs, &base, path, || browser.id());
    super::open_host(app, host);
}

/* WHOSE SANDBOXES THEY ARE. */

/// A sign-in asked for on page `label` came back: that page redeems it at `path` and is in front again. Not where its window
/// has gone meanwhile.
pub fn signed_in(app: &AppHandle, label: &str, path: &str) -> bool {
    let Some((id, page)) = id_of(label).zip(view::of(app, label)) else {
        return false;
    };
    let host = app.state::<Browser>().with_host_of(id, |label, host| {
        let was = host.tab();
        host.tabs.select(id);
        if host.tab() != was {
            host.stage.turned();
        }
        label.to_string()
    });
    let Some(host) = host else {
        return false;
    };
    go(&page, path);
    changed(app, &host);
    focus_front(app, &host);
    true
}

/// The sign-in page `label` took leads nowhere in particular (2026-12-27): its tab is the new tab it was asked for on again,
/// which has the person's sandboxes by then. It went on to one of them until then, which the person had not asked for.
pub fn sign_in_ends(app: &AppHandle, label: &str) {
    let Some(id) = id_of(label) else {
        return;
    };
    let browser = app.state::<Browser>();
    let next = browser.id();
    let host = browser.with_host_of(id, |label, host| {
        to_new(&mut host.tabs, id, next).then(|| {
            host.typed.remove(&id);
            host.stage.closed(id);
            if host.tab() == Some(next) {
                host.stage.turned();
            }
            label.to_string()
        })
    });
    let Some(host) = host.flatten() else {
        return;
    };
    super::forget(app, id);
    // One of the pinned sandboxes may have been the page's already, and has a tab of its own now.
    pinned::all_stand(app, &host);
    changed(app, &host);
    focus_front(app, &host);
}

/// The editor's page in tab `id` gives its place to a new tab, `next`, which no sandbox pins: the other way round than
/// [`Tabs::open_editor`]. Not one an app of a sandbox's is in. Pure.
fn to_new(tabs: &mut Tabs, id: u32, next: u32) -> bool {
    let tab = tabs.get(id);
    if !tab.is_some_and(|tab| tab.drawn == Some(Drawn::Editor)) {
        return false;
    }
    tabs.pin(id, false);
    tabs.swap(id, Tab::new(next, ""))
}

/// Somebody else is signed in, or nobody: every editor's page but the one that said so finds out now rather than at its next
/// call, which would be refused.
pub fn account_changed(app: &AppHandle, said_by: Option<&str>) {
    for page in pages_up(app) {
        if Some(page.label()) != said_by {
            page.eval("location.reload()");
        }
    }
}

/// Every editor's page there is.
pub fn pages_up(app: &AppHandle) -> Vec<View> {
    let mut up: Vec<View> = app.webviews().into_values().map(View::Webview).collect();
    up.retain(|page| is(page.label()));
    #[cfg(target_os = "linux")]
    up.extend(super::engine::editors(app).into_iter().map(View::Engine));
    up
}

/// How far the computer's own sandbox is, while it is being made.
#[derive(Debug, Clone, PartialEq, Serialize)]
struct Making {
    #[serde(skip_serializing_if = "Option::is_none")]
    share: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    failed: Option<String>,
}

/// One of the person's sandboxes, as the strip draws it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Listed {
    id: String,
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    image: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    presence: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    needs_you: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    working: Option<u32>,
    /// The folders of the one this computer came with, once a page of its has said them (own_folders.rs).
    #[serde(skip_serializing_if = "Option::is_none")]
    folders: Option<Vec<Folder>>,
    /// It runs on this computer.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    here: bool,
    /// The person pinned it (pinned.rs), and these are the apps in it.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pinned: bool,
    /// The one this computer came with (own_sandbox.rs), which stands among the pinned ones on it.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    own: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    making: Option<Making>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    apps: Vec<crate::setup_link::apps::Installed>,
}

/// Who is signed in, whose face the strip has at its right end.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
struct Account {
    email: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    image: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sandboxes {
    signed_in: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    account: Option<Account>,
    /// In the person's own order, which Alt+1–9 counts.
    sandboxes: Vec<Listed>,
    /// The address of this computer's Downloads, on Intentic OS alone: anywhere else the system has its own way there.
    #[serde(skip_serializing_if = "Option::is_none")]
    downloads: Option<String>,
}

/// The list the workspace told last, with the computer's `own` sandbox on it from its first moment, which the account may
/// not have a row for. Pure.
fn with_own(mut roster: Roster, own: Option<&Own>) -> Roster {
    if let Some(own) = own.filter(|own| roster.sandboxes.iter().all(|entry| entry.id != own.id)) {
        roster.sandboxes.push(RosterEntry {
            id: own.id.clone(),
            name: own.name.clone(),
            place: "device".into(),
            shared: false,
            here: true,
            image: None,
            address: None,
        });
    }
    roster
}

/// The same as it is now.
pub(super) fn roster(app: &AppHandle) -> Roster {
    let own = own_sandbox::own(app);
    with_own(app.state::<AppState>().roster(), own.as_ref())
}

/// Every row of that `roster` as its sandbox stands, with what the ones in `pinned` have in them, and who is signed in. Pure.
fn listed(
    roster: Roster,
    own: Option<Own>,
    stand: Vec<Presence>,
    pinned: &[String],
    mut apps: pinned_apps::Apps,
) -> Sandboxes {
    let (own, making) = own.map(|own| (own.id, own.making)).unzip();
    let mut making = making.flatten().map(|making| Making {
        share: making.share,
        failed: making.failed,
    });
    let mut stand: HashMap<String, Presence> = stand
        .into_iter()
        .map(|presence| (presence.id.clone(), presence))
        .collect();
    Sandboxes {
        downloads: None,
        signed_in: roster.account.is_some(),
        account: roster.account.map(|account| Account {
            email: account.email,
            name: account.name,
            image: account.image,
        }),
        sandboxes: roster
            .sandboxes
            .into_iter()
            .map(|entry| {
                let stands = stand.remove(&entry.id);
                let is_own = own.as_ref() == Some(&entry.id);
                Listed {
                    presence: stands.as_ref().map(|stands| stands.presence.clone()),
                    needs_you: stands.as_ref().and_then(|stands| stands.needs_you),
                    working: stands.and_then(|stands| stands.working),
                    here: entry.here || is_own,
                    pinned: pinned.contains(&entry.id),
                    own: is_own,
                    making: making.take_if(|_| is_own),
                    folders: None,
                    apps: apps.remove(&entry.id).unwrap_or_default(),
                    id: entry.id,
                    name: entry.name,
                    image: entry.image,
                }
            })
            .collect(),
    }
}

fn now(app: &AppHandle) -> Sandboxes {
    let own = own_sandbox::own(app);
    let mut listed = listed(
        with_own(app.state::<AppState>().roster(), own.as_ref()),
        own,
        crate::presence::local_presence(),
        &pinned::ids(app),
        pinned_apps::all(app),
    );
    if let Some(own) = listed.sandboxes.iter_mut().find(|entry| entry.own) {
        own.folders = own_folders::of(app, &own.id);
    }
    Sandboxes {
        downloads: downloads(app),
        ..listed
    }
}

#[cfg(target_os = "linux")]
fn downloads(app: &AppHandle) -> Option<String> {
    super::screen::label()?;
    let folder = super::downloads::folder(app, false)?;
    Some(Url::from_directory_path(folder).ok()?.to_string())
}

#[cfg(not(target_os = "linux"))]
fn downloads(_app: &AppHandle) -> Option<String> {
    None
}

/// The browser's windows that say something of the sandboxes: the ones with a strip, and each with one taken out.
fn windows(app: &AppHandle) -> Vec<String> {
    app.state::<Browser>()
        .hosts()
        .iter()
        .filter(|(label, host)| has_them(label, host))
        .map(|(label, _)| label.clone())
        .collect()
}

/// Every such window hears the list as it is now, and is named after the sandbox in front as that is called now.
pub fn retell(app: &AppHandle) {
    if app.try_state::<Browser>().is_none() {
        return;
    }
    for label in windows(app) {
        view::say(app, &label, EVENT, now(app));
        super::entitle(app, &label);
        if room::is_due(app, &label) {
            super::draw(app, &label);
        }
    }
    #[cfg(target_os = "linux")]
    super::engine::tell_keys(app);
}

/// The person's sandboxes, for the strip of a window of the browser's own; none in a private one.
#[tauri::command]
pub async fn browser_roster(webview: View) -> Result<Option<Sandboxes>, String> {
    super::refused(&webview)?;
    let app = webview.app_handle();
    let has_them = windows(app).iter().any(|label| label == webview.label());
    Ok(has_them.then(|| now(app)))
}

/// The person's `digit`th sandbox, as the strip counts them, for its key.
pub(super) fn nth(app: &AppHandle, host: &str, digit: u8) -> Option<String> {
    let at = usize::from(digit).checked_sub(1)?;
    let has_them = windows(app).iter().any(|label| label == host);
    roster(app)
        .sandboxes
        .into_iter()
        .nth(at)
        .filter(|_| has_them)
        .map(|entry| entry.id)
}

/// What the sandbox `id` is called, where the account still lists it.
pub(super) fn name_of(app: &AppHandle, id: &str) -> Option<String> {
    let mut sandboxes = roster(app).sandboxes.into_iter();
    sandboxes
        .find(|entry| entry.id == id)
        .map(|entry| entry.name)
}

/// Whether a press on something of the workspace's (a notification) opens here: a sandbox is up in one of the browser's
/// windows, and there is no workspace to open it in.
pub fn takes(app: &AppHandle, path: &str) -> bool {
    if crate::frame::face(app, crate::windows::WORKSPACE).is_some() {
        return false;
    }
    let host = {
        let browser = app.state::<Browser>();
        let hosts = browser.hosts();
        let has_one = |host: &Host| {
            let mut tabs = host.tabs.list().iter();
            tabs.any(|tab| tab.drawn == Some(Drawn::Editor))
        };
        let mut up: Vec<(&String, &Host)> =
            hosts.iter().filter(|(_, host)| has_one(host)).collect();
        // The newest: labels count up.
        up.sort_by_key(|(label, _)| (label.len(), label.as_str().to_string()));
        up.last().map(|(label, _)| (*label).clone())
    };
    let Some(host) = host else {
        return false;
    };
    act_on(
        app,
        &host,
        Act::Sandbox {
            path: path.to_string(),
            beside: None,
        },
    );
    view::raise(app, &host);
    true
}

#[cfg(test)]
mod tests {
    use super::super::tabs::Program;
    use super::*;
    use crate::setup_link::{RosterAccount, RosterEntry};

    #[test]
    fn a_sign_in_ends_on_the_new_tab_it_was_asked_for_on() {
        let mut tabs = Tabs::default();
        tabs.open(Tab::new(1, "https://example.com/"));
        tabs.open(Tab::new(2, ""));
        let (id, _) = turn_to(&mut tabs, "https://app.test/", "/login", || 3);
        assert_eq!(id, 2, "in the new tab's place");
        assert!(to_new(&mut tabs, id, 4));
        let strip: Vec<_> = tabs
            .list()
            .iter()
            .map(|tab| (tab.id, tab.url.as_str()))
            .collect();
        assert_eq!(strip, vec![(1, "https://example.com/"), (4, "")]);
        assert_eq!(tabs.active(), Some(4));
        assert_eq!(tabs.get(4).unwrap().drawn, None);
        assert!(!to_new(&mut tabs, 1, 5), "a site is nobody's sign-in");

        let (id, _) = turn_to(&mut tabs, "https://app.test/", "/?sandbox=a", || 5);
        tabs.pin(id, true);
        assert!(to_new(&mut tabs, id, 6));
        assert!(tabs.get(6).is_some_and(|tab| !tab.pinned));
    }

    #[test]
    fn a_sandbox_asked_for_again_is_come_back_to_as_it_was_left() {
        let mut tabs = Tabs::default();
        let mut next = 0;
        let mut to = |tabs: &mut Tabs, path: &str| {
            turn_to(tabs, "https://app.test/", path, || {
                next += 1;
                next
            })
        };
        let of = |tabs: &Tabs, id: u32| tabs.get(id).unwrap().sandbox.clone();
        assert_eq!(to(&mut tabs, "/?sandbox=a"), (1, true));
        assert_eq!(tabs.get(1).unwrap().url, "https://app.test/?sandbox=a");
        assert_eq!(of(&tabs, 1).as_deref(), Some("a"));
        assert_eq!(to(&mut tabs, "/s/b/board"), (2, true));
        assert_eq!(to(&mut tabs, "/?sandbox=a"), (1, true), "left as it was");
        assert_eq!(tabs.active(), Some(1));
        assert_eq!(
            to(&mut tabs, "/s/a/settings"),
            (1, false),
            "another page of the same sandbox is somewhere to go"
        );
        // The person's own pages have one between them, whichever sandbox was in front.
        assert_eq!(to(&mut tabs, "/home?add=sandbox"), (3, true));
        assert_eq!(of(&tabs, 3), None);
        assert_eq!(to(&mut tabs, "/login"), (3, false));
        // An app of a sandbox's is a tab beside it, one for each of its apps, called what it is.
        let gimp = "/s/a/floating/app?app=debian%3Agimp&name=GIMP";
        assert_eq!(to(&mut tabs, gimp), (4, true));
        let tab = tabs.get(4).unwrap();
        assert_eq!(
            (tab.drawn, tab.title.as_deref()),
            (Some(Drawn::App), Some("GIMP"))
        );
        assert_eq!(of(&tabs, 4).as_deref(), Some("a"));
        assert_eq!(
            to(&mut tabs, "/s/a/floating/app?app=debian%3Acode"),
            (5, true)
        );
        assert_eq!(to(&mut tabs, gimp), (4, true), "open already");
        assert_eq!(
            to(&mut tabs, "/s/b/floating/app?app=debian%3Agimp"),
            (6, true)
        );
        assert_eq!(to(&mut tabs, "/?sandbox=a"), (1, true));
        // Its window has taken the tab since: it is that app's still, and another sandbox's is another.
        let window = Tab {
            sandbox: Some("a".into()),
            app: Some("debian:gimp".into()),
            ..Tab::standing(40, Program::App, 41, "GNU Image Manipulation Program")
        };
        assert!(tabs.swap(4, window));
        assert_eq!(to(&mut tabs, gimp), (40, true));
        assert_eq!(
            to(&mut tabs, "/s/b/floating/app?app=debian%3Agimp"),
            (6, true)
        );
        assert_eq!(
            to(&mut tabs, "/s/a/floating/app"),
            (7, true),
            "the whole desktop is no app's"
        );
    }

    #[test]
    fn a_sandboxes_files_have_one_tab_beside_its_own_which_every_folder_opens_in() {
        let mut tabs = Tabs::default();
        let mut next = 0;
        let mut to = |tabs: &mut Tabs, path: &str| {
            turn_to(tabs, "https://app.test/", path, || {
                next += 1;
                next
            })
        };
        let drawn = |tabs: &Tabs, id: u32| tabs.get(id).unwrap().drawn;
        assert_eq!(to(&mut tabs, "/?sandbox=a"), (1, true));
        assert_eq!(
            to(&mut tabs, "/s/a/floating/files/Invoices/2026"),
            (2, true)
        );
        assert_eq!(drawn(&tabs, 2), Some(Drawn::App), "a tab beside it");
        assert_eq!(
            to(&mut tabs, "/s/a/floating/files/notes"),
            (2, false),
            "another folder is somewhere to go in it"
        );
        assert_eq!(to(&mut tabs, "/?sandbox=a"), (1, true), "left as it was");
        assert_eq!(
            to(&mut tabs, "/s/a/floating/files"),
            (2, true),
            "all of them is the tab as it was left"
        );
        assert_eq!(to(&mut tabs, "/s/b/floating/files"), (3, true));
        // The same folder on the sandbox's own page is that page, and an app is an app.
        assert_eq!(to(&mut tabs, "/s/a/workspace/notes"), (1, false));
        assert_eq!(
            to(&mut tabs, "/s/a/floating/app?app=debian%3Agimp"),
            (4, true)
        );
        assert_eq!(to(&mut tabs, "/s/a/floating/files/notes"), (2, false));
        // So have its contacts, which are in neither.
        assert_eq!(to(&mut tabs, "/s/a/floating/contacts"), (5, true));
        assert_eq!(to(&mut tabs, "/s/a/floating/contacts/c-ada"), (5, false));
        assert_eq!(to(&mut tabs, "/s/a/floating/files"), (2, true));
        assert_eq!(to(&mut tabs, "/s/a/contacts"), (1, false));
    }

    #[test]
    fn the_tab_of_a_place_is_known_by_its_address_alone() {
        let place = |url: &str| place_in(url);
        let at = |place, inside: &str| Some((place, inside.to_string()));
        assert_eq!(place("/s/a/floating/files"), at("files", ""));
        assert_eq!(place("/s/a/floating/files/"), at("files", ""));
        assert_eq!(
            place("https://a.test/demo/s/a/floating/files/My%20notes/x?q=1"),
            at("files", "My%20notes/x")
        );
        assert_eq!(
            place("/s/a/floating/contacts/c-ada?call=1"),
            at("contacts", "c-ada")
        );
        for other in [
            "/s/a/floating/app",
            "/s/a/floating/filesystem",
            "/s/a/workspace/floating/files",
            "/s/floating/files",
            "/floating/files",
            "https://example.com/files",
            "",
        ] {
            assert_eq!(place(other), None, "{other}");
        }
    }

    #[test]
    fn the_editors_addresses_are_its_own_wherever_it_is_served() {
        let base = "https://app.intentic.dev";
        assert_eq!(address_of(base, "a"), "https://app.intentic.dev/?sandbox=a");
        assert_eq!(
            url_at("https://a.test/demo/", "/s/a"),
            "https://a.test/demo/s/a"
        );
    }

    #[test]
    fn only_an_editors_own_label_is_one() {
        assert!(is(&label(7)));
        for other in [
            "page-7",
            "browser-7",
            "workspace",
            "editor-",
            "editor-x",
            "home",
        ] {
            assert!(!is(other), "{other}");
        }
    }

    #[test]
    fn a_path_names_a_sandbox_only_by_a_well_formed_id() {
        assert_eq!(sandbox_in("/?sandbox=a1_b-2").as_deref(), Some("a1_b-2"));
        assert_eq!(
            sandbox_in("/settings/people?x=1&sandbox=b").as_deref(),
            Some("b")
        );
        assert_eq!(sandbox_in("/s/a1_b-2/settings").as_deref(), Some("a1_b-2"));
        assert_eq!(sandbox_in("/s/a.b/board"), None);
        assert_eq!(sandbox_in("/?sandbox=../x"), None);
        assert_eq!(sandbox_in("/home"), None);
    }

    /// 2026-12-28: Steam's tab was of sandbox `rog-strix-g731gv-de96e6`, which nobody has, and its window opened another.
    #[test]
    fn a_page_that_names_its_sandbox_by_the_end_of_its_id_is_of_that_sandbox() {
        let row = |id: &str| RosterEntry {
            id: id.to_string(),
            name: "ROG Strix".to_string(),
            place: "device".to_string(),
            shared: false,
            here: true,
            image: None,
            address: None,
        };
        let rows = [
            row("849bf8f3af4de96e6"),
            row("cmtu1eqyv0001zi4n3i"),
            row("a1_b-2"),
        ];
        let whole = |path: &str| by_whole_id(path, &rows);
        let page = whole("/s/rog-strix-g731gv-de96e6/floating/app?app=debian:gimp");
        assert_eq!(page, "/s/849bf8f3af4de96e6/floating/app?app=debian:gimp");
        assert_eq!(sandbox_in(&page).as_deref(), Some("849bf8f3af4de96e6"));
        assert_eq!(whole("/s/zi4n3i"), "/s/cmtu1eqyv0001zi4n3i");
        for as_it_stands in [
            "/s/849bf8f3af4de96e6/agents",
            "/s/a1_b-2/settings",
            "/s/other-abcdef/agents",
            "/s/rog-96e6",
            "/?sandbox=a1_b-2",
            "/home",
        ] {
            assert_eq!(whole(as_it_stands), as_it_stands);
        }
        let two = [row("111de96e6"), row("222de96e6")];
        assert_eq!(by_whole_id("/s/rog-de96e6", &two), "/s/rog-de96e6");
    }

    #[test]
    fn a_page_of_the_editors_is_a_path_of_it_wherever_it_is_served() {
        let path =
            |url: &str, base: &str| path_under(&url.parse().unwrap(), &base.parse().unwrap());
        let base = "https://app.intentic.dev";
        assert_eq!(
            path("https://app.intentic.dev/s/a/board?x=1#y", base),
            "/s/a/board?x=1#y"
        );
        assert_eq!(
            path("https://a.test/demo/s/a", "https://a.test/demo/"),
            "/s/a"
        );
    }

    #[test]
    fn the_strip_hears_the_sandboxes_as_they_stand_and_who_is_signed_in() {
        let entry = |id: &str, name: &str| RosterEntry {
            id: id.into(),
            name: name.into(),
            place: "cloud".into(),
            shared: false,
            here: false,
            image: None,
            address: None,
        };
        let roster = Roster {
            account: Some(RosterAccount {
                email: "me@a.test".into(),
                name: Some("Mia".into()),
                image: None,
            }),
            sandboxes: vec![
                RosterEntry {
                    here: true,
                    ..entry("b", "Bright Harbor")
                },
                entry("a", "Quiet Meadow"),
            ],
        };
        let stand = vec![Presence {
            id: "a".into(),
            presence: "working".into(),
            needs_you: Some(2),
            working: Some(1),
        }];
        let apps = crate::setup_link::apps::list_of(
            r##"[{"key":"debian:gimp","name":"GIMP","mark":{"color":"#5c5543"},"running":true}]"##,
        );
        let apps = pinned_apps::Apps::from([("a".to_string(), apps.unwrap())]);
        let pinned = ["a".to_string(), "gone".to_string()];
        assert_eq!(
            serde_json::to_value(listed(roster, None, stand, &pinned, apps)).unwrap(),
            serde_json::json!({
                "signedIn": true,
                "account": { "email": "me@a.test", "name": "Mia" },
                "sandboxes": [
                    { "id": "b", "name": "Bright Harbor", "here": true },
                    {
                        "id": "a", "name": "Quiet Meadow", "presence": "working", "needsYou": 2, "working": 1,
                        "pinned": true,
                        "apps": [{ "key": "debian:gimp", "name": "GIMP", "mark": { "color": "#5c5543" }, "running": true }],
                    },
                ],
            })
        );
        assert_eq!(
            listed(
                Roster::default(),
                None,
                Vec::new(),
                &[],
                pinned_apps::Apps::default()
            ),
            Sandboxes {
                downloads: None,
                signed_in: false,
                account: None,
                sandboxes: Vec::new()
            }
        );
    }

    #[test]
    fn the_computers_own_is_on_the_list_from_its_first_moment_and_says_how_far_it_is() {
        let theirs = || Roster {
            account: Some(RosterAccount {
                email: "me@a.test".into(),
                name: None,
                image: None,
            }),
            sandboxes: vec![RosterEntry {
                id: "a".into(),
                name: "Quiet Meadow".into(),
                place: "cloud".into(),
                shared: false,
                here: false,
                image: None,
                address: None,
            }],
        };
        let own = |id: &str, making: Option<own_sandbox::Making>| Own {
            id: id.into(),
            name: "ThinkPad T14s".into(),
            making,
        };
        let rows = |own: Own| {
            let all = with_own(theirs(), Some(&own));
            let said = listed(
                all,
                Some(own),
                Vec::new(),
                &[],
                pinned_apps::Apps::default(),
            );
            serde_json::to_value(said).unwrap()["sandboxes"].take()
        };
        let making = |share, failed: Option<&str>| {
            Some(own_sandbox::Making {
                share,
                failed: failed.map(str::to_string),
            })
        };
        let other = serde_json::json!({ "id": "a", "name": "Quiet Meadow" });
        let row = |making: serde_json::Value| {
            serde_json::json!([other, {
                "id": "own", "name": "ThinkPad T14s", "here": true, "own": true, "making": making,
            }])
        };
        assert_eq!(
            rows(own("own", making(None, None))),
            row(serde_json::json!({}))
        );
        assert_eq!(
            rows(own("own", making(Some(0.25), None))),
            row(serde_json::json!({ "share": 0.25 }))
        );
        assert_eq!(
            rows(own("own", making(None, Some("No room left.")))),
            row(serde_json::json!({ "failed": "No room left." }))
        );
        // The account's own row for it, once it is there and listed.
        assert_eq!(
            rows(own("a", None)),
            serde_json::json!([{ "id": "a", "name": "Quiet Meadow", "here": true, "own": true }])
        );
        let half = own("s1", making(None, None));
        assert!(is_being_made(&half, "/?sandbox=s1"));
        assert!(is_being_made(&half, "/s/s1/board"));
        assert!(!is_being_made(&half, "/?sandbox=a"));
        assert!(!is_being_made(&own("s1", None), "/?sandbox=s1"));
    }
}
