//! WINDOWS THAT STAND IN TABS, on Intentic OS's screen (2026-12-26): a program's that a sandbox on this computer runs, the
//! app's main window, on a page of the app's own, and one of the app's on a folder. No page of the browser's can draw another program's window, but the
//! screen can put that window where the page would be (seams.rs `Screen::stands`, shell/programs.rs), so each is a tab as
//! any other: in front it has the place under the strip, or its pane of a split; behind another it is out of sight.
//!
//! What opens by itself never takes the screen from something else: it comes to the front only beside what it is of. So does a
//! tab behind another whose window opens a dialog ([`asks`]).
//!
//! AN APP HAS ONE TAB FROM THE PRESS ON (2026-12-27). Its page asks for it (editor.rs) and says that a window is on its way
//! ([`Tab::awaits`]); the first one that comes stands in that tab, wherever it is by then, and the page goes. An app that shows
//! a small window before its own (Discord's updater) keeps the tab from the one to the other too (shell/places.rs). Until
//! then each of them had a tab of its own, and the strip lost one and got another twice before Discord was there.
//!
//! WHAT AN APP HAS ON THE BAR WHILE ITS WINDOW IS IN FRONT (2026-12-28) is what else it is opened with: a private window, a new
//! message. No page is there to say it, so it is what the app's sandbox was last said to have (pinned_apps.rs), read as the
//! strip is told and as one is pressed ([`equip`]). A press opens the app's page beside it, which asks for that command as it
//! asks for an app, and gives its tab to the window that comes.

use super::stage::{Cut, Place};
use super::tabs::{Drawn, Program, Tab};
use super::{bar, pinned_apps};
use super::{changed, editor, focus_front, forget, moving, screen, Browser, Host};
use crate::seams::{Area, InFront, Standing};
use crate::setup_link::apps::{Command, Installed};
use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, PoisonError};
use tauri::{AppHandle, Manager};

/// A window the screen has, for a tab.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub struct Window {
    /// The screen's number for it.
    pub window: i64,
    pub program: Program,
    pub title: String,
    /// Whose app it is, by the sandbox's id where the person's list has it.
    pub sandbox: Option<String>,
    /// What the program calls itself.
    pub app: Option<String>,
    /// The tab a window of the same app stood in, whose place it takes.
    pub tab: Option<u32>,
}

/// Whether `app`, as a program calls itself or a sandbox has it, is the one a sandbox has as `key`: `org.gimp.GIMP` is
/// `debian:gimp`. Pure.
pub(super) fn is_app(app: Option<&str>, key: &str) -> bool {
    app.is_some_and(|app| !own_name(app).is_empty() && own_name(app) == own_name(key))
}

/// What an app goes by, whoever names it. Pure.
pub(super) fn own_name(app: &str) -> String {
    let name = app.split_once(':').map_or(app, |(_, id)| id);
    name.rsplit('.').next().unwrap_or(name).to_lowercase()
}

/// The app `sandbox` has that is called `app`, by the sandbox or by itself. Pure.
fn known_as<'a>(apps: &'a pinned_apps::Apps, sandbox: &str, app: &str) -> Option<&'a Installed> {
    let installed = apps.get(sandbox).map_or(&[][..], Vec::as_slice);
    let known = installed.iter().find(|it| it.key == app);
    known.or_else(|| installed.iter().find(|it| is_app(Some(app), &it.key)))
}

/// Which of `tabs` are of an app that is opened with something else too, and has that on the bar: by its window, or by its
/// page until that is there, so the bar is over the one as it is over the other (fold.rs).
pub(super) fn with_more(app: &AppHandle, tabs: &[Tab]) -> Vec<u32> {
    let name_of = |tab: &Tab| match tab.program {
        Some(_) => tab.app.clone(),
        None => tab.drawn.and_then(|_| editor::app_at(&tab.url)),
    };
    let named: Vec<(u32, String, String)> = tabs
        .iter()
        .filter_map(|tab| Some((tab.id, tab.sandbox.clone()?, name_of(tab)?)))
        .collect();
    if named.is_empty() {
        return Vec::new();
    }
    let has = |apps: &pinned_apps::Apps| {
        let with = named.iter().filter(|(_, sandbox, name)| {
            known_as(apps, sandbox, name).is_some_and(|it| !it.commands.is_empty())
        });
        with.map(|(id, ..)| *id).collect()
    };
    pinned_apps::read(app, has).unwrap_or_default()
}

/// What `tab`, which a window of an app stands in, has on the bar, of what the sandboxes have: each leads to the app's own page
/// (the web's `appWindowPath`), told which command it is to open it with. Pure.
fn commands_of(tab: &Tab, apps: &pinned_apps::Apps) -> Vec<bar::Item> {
    let its = tab.sandbox.as_ref().zip(tab.app.as_deref());
    let Some((sandbox, app)) = its.filter(|_| tab.program == Some(Program::App)) else {
        return Vec::new();
    };
    let Some(it) = known_as(apps, sandbox, app) else {
        return Vec::new();
    };
    let item = |command: &Command| bar::Item {
        id: command.id.clone(),
        label: command.label.clone(),
        to: Some(editor::path_of_app(sandbox, &it.key, &it.name, &command.id)),
        ..bar::Item::default()
    };
    it.commands.iter().map(item).collect()
}

/// `tabs` with what their programs have on the bar now.
pub(super) fn equip(app: &AppHandle, tabs: &mut [Tab]) {
    if tabs.iter().any(|tab| tab.program == Some(Program::App)) {
        pinned_apps::read(app, |apps| {
            for tab in tabs.iter_mut().filter(|tab| tab.program.is_some()) {
                tab.bar = commands_of(tab, apps);
            }
        });
    }
}

/// What is installed somewhere is news: every strip a program stands on is told.
pub(super) fn retell(app: &AppHandle) {
    let Some(browser) = app.try_state::<Browser>() else {
        return;
    };
    let is_on = |host: &Host| {
        let mut tabs = host.tabs.list().iter();
        tabs.any(|tab| tab.program == Some(Program::App))
    };
    let strips: Vec<String> = {
        let hosts = browser.hosts();
        let with = hosts.iter().filter(|(_, host)| is_on(host));
        with.map(|(label, _)| label.clone()).collect()
    };
    for label in strips {
        super::tell(app, &label);
    }
}

/// Whether a window of `sandbox`'s that opened by itself may come to the front of `host`: something of the same sandbox is
/// there, or a new tab, on which it may well have been asked for. Pure.
fn may_front(host: &Host, sandbox: Option<&str>) -> bool {
    let front = host.tab().and_then(|id| host.tabs.get(id));
    front.is_none_or(|front| {
        front.url.is_empty() || (sandbox.is_some() && front.sandbox.as_deref() == sandbox)
    })
}

/// Whether the tab of `window` may come to the front of `host` for the dialog that opened over it: as a window that opened by
/// itself may, though never over another program's, which somebody is in the middle of. Pure.
fn may_ask(host: &Host, window: i64) -> bool {
    let tab = tab_with(host, window).and_then(|id| host.tabs.get(id));
    let front = host.tab().and_then(|id| host.tabs.get(id));
    tab.is_some_and(|tab| !host.shows(tab.id) && may_front(host, tab.sandbox.as_deref()))
        && front.is_none_or(|front| front.program.is_none())
}

/// The tab that waits for `window`, and the strip that is on: of several, the one of the app it is of, else one that is in
/// front. Pure.
fn waiting(hosts: &HashMap<String, Host>, window: &Window) -> Option<(String, u32)> {
    let sandbox = window.sandbox.as_deref()?;
    let tabs = hosts.iter().flat_map(|(label, host)| {
        let tabs = host.tabs.list().iter().map(move |tab| (label, host, tab));
        tabs.filter(|(.., tab)| tab.awaits && tab.drawn == Some(Drawn::App))
    });
    let its = tabs.filter(|(.., tab)| tab.sandbox.as_deref() == Some(sandbox));
    let (label, _, tab) = its.max_by_key(|(_, host, tab)| {
        let key = editor::app_at(&tab.url);
        let is_its = key.is_some_and(|key| is_app(window.app.as_deref(), &key));
        (is_its, host.shows(tab.id), std::cmp::Reverse(tab.id))
    })?;
    Some((label.clone(), tab.id))
}

/// Whether a tab waits for an app's window of `sandbox`'s.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn awaits(app: &AppHandle, sandbox: &str) -> bool {
    let browser = app.state::<Browser>();
    let hosts = browser.hosts();
    let mut tabs = hosts.values().flat_map(|host| host.tabs.list());
    tabs.any(|tab| tab.awaits && tab.window.is_none() && tab.sandbox.as_deref() == Some(sandbox))
}

/// Puts `window` in the tab that is its already, a page's that waited or the one a window of the same app stood in; `next` is
/// the id of the one that takes a page's place. The strip that is on, and the page that is done. Pure.
fn take(
    hosts: &mut HashMap<String, Host>,
    window: &Window,
    next: u32,
) -> Option<(String, Option<u32>)> {
    if hosts
        .values()
        .any(|host| tab_with(host, window.window).is_some())
    {
        return None;
    }
    let stood = window.tab.and_then(|id| {
        let mut there = hosts.iter();
        there.find_map(|(label, host)| host.has(id).then(|| (label.clone(), id)))
    });
    if let Some((label, id)) = stood {
        let tab = hosts.get_mut(&label)?.tabs.get_mut(id)?;
        tab.window = Some(window.window);
        tab.title = Some(window.title.clone());
        tab.awaits = false;
        return Some((label, None));
    }
    let (label, id) = waiting(hosts, window)?;
    let host = hosts.get_mut(&label)?;
    let tab = Tab {
        sandbox: window.sandbox.clone(),
        app: host.tabs.get(id).and_then(|tab| editor::app_at(&tab.url)),
        ..Tab::standing(next, window.program, window.window, &window.title)
    };
    host.tabs.swap(id, tab);
    host.typed.remove(&id);
    host.stage.closed(id);
    if host.shows(next) {
        host.stage.turned();
    }
    Some((label, Some(id)))
}

/// Puts `window` in a tab of `host` numbered `id`, in front where it was `asked` for or may be. Whether it is.
fn put(host: &mut Host, id: u32, window: &Window, asked: bool) -> bool {
    let tab = Tab {
        sandbox: window.sandbox.clone(),
        app: window.app.clone(),
        ..Tab::standing(id, window.program, window.window, &window.title)
    };
    let front = asked || may_front(host, window.sandbox.as_deref());
    let new = host.tab().and_then(|front| host.tabs.get(front));
    let new = new.filter(|new| new.url.is_empty()).map(|new| new.id);
    match (host.tab(), front) {
        (Some(_), true) if new.is_some() => {
            // The new tab it was asked for on is this.
            host.tabs.swap(new.unwrap_or(id), tab);
        }
        (Some(opener), _) => host.tabs.open_from(opener, tab, front),
        (None, _) => host.tabs.open(tab),
    }
    if let (Program::Own, Some(page)) = (window.program, &*own()) {
        if let Some(tab) = host.tabs.get_mut(id) {
            wears(tab, page);
        }
    }
    if front {
        host.stage.turned();
    }
    front
}

/// `window` has a tab from now on: the one that waited for it, or else one on the strip the person is at. In front where they
/// `asked` for it.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn opened(app: &AppHandle, window: &Window, asked: bool) {
    let taken = {
        let browser = app.state::<Browser>();
        let id = browser.id();
        let mut hosts = browser.hosts();
        take(&mut hosts, window, id)
    };
    if let Some((label, page)) = taken {
        if let Some(page) = page {
            forget(app, page);
        }
        changed(app, &label);
        // Nobody who went on to something else is taken from it.
        if screen::front(app).is_some_and(|front| at(app, window.window) == Some(front)) {
            focus_front(app, &label);
        }
        return;
    }
    let Some(label) = screen::label() else {
        return;
    };
    let front = {
        let browser = app.state::<Browser>();
        let id = browser.id();
        let mut hosts = browser.hosts();
        let is_there = |host: &Host| tab_with(host, window.window).is_some();
        if hosts.values().any(is_there) {
            None
        } else {
            hosts
                .get_mut(&label)
                .map(|host| put(host, id, window, asked))
        }
    };
    match front {
        // Its tab is there: come back to.
        None if asked => select(app, window.window),
        None => {}
        Some(front) => {
            changed(app, &label);
            if front {
                focus_front(app, &label);
            }
        }
    }
}

fn tab_with(host: &Host, window: i64) -> Option<u32> {
    let mut tabs = host.tabs.list().iter();
    tabs.find(|tab| tab.window == Some(window))
        .map(|tab| tab.id)
}

/// The strip `window` stands on, and its tab there.
fn at(app: &AppHandle, window: i64) -> Option<(String, u32)> {
    let browser = app.state::<Browser>();
    let hosts = browser.hosts();
    let mut there = hosts.iter();
    there.find_map(|(label, host)| Some((label.clone(), tab_with(host, window)?)))
}

/// Every window that stands in a tab, with what it is.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn all(app: &AppHandle) -> Vec<(i64, Program)> {
    let browser = app.state::<Browser>();
    let hosts = browser.hosts();
    let tabs = hosts.values().flat_map(|host| host.tabs.list());
    tabs.filter_map(|tab| tab.window.zip(tab.program)).collect()
}

/// The tab `window` stands in comes to the front, and its strip with it.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn select(app: &AppHandle, window: i64) {
    if let Some((label, id)) = at(app, window) {
        super::act_on(app, &label, super::Act::Select { id });
        moving::raise(app, &label);
    }
}

/// A dialog opened over `window`, which is out of sight with it: its tab comes to the front where it may ([`may_ask`]). Steam
/// asks how to start a game that was opened from its sandbox's own page, and nobody saw it (jurek, 2026-12-28).
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn asks(app: &AppHandle, window: i64) {
    let may = {
        let browser = app.state::<Browser>();
        let hosts = browser.hosts();
        let host = screen::label().and_then(|label| hosts.get(&label));
        host.is_some_and(|host| may_ask(host, window))
    };
    if may {
        select(app, window);
    }
}

const DIALOGS_EVENT: &str = "browser://dialogs";

/// The dialogs the page of strip `label` is to draw are others than it has a picture of.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn dialogs_changed(app: &AppHandle, label: &str) {
    super::view::say(app, label, DIALOGS_EVENT, ());
}

/// What `host`, which is `width` wide, has in front once its page has a picture of the windows in the tabs `own`, over which
/// this hangs. Pure.
pub(super) fn under(host: &Host, own: &[u32], hanging: &[Cut], width: f64) -> InFront {
    let panes = host.tabs.panes();
    let place = |(id, _): &(u32, f64)| Some((*id, host.stage.pane_of(*id, &panes)?));
    let places = panes.iter().filter_map(place);
    let (pictured, programs): (Vec<_>, Vec<_>) = places.partition(|(id, _)| own.contains(id));
    in_front(host, &programs, &pictured, hanging, width)
}

/// The same with the windows in these places of it, and the pictures in those.
pub(super) fn in_front(
    host: &Host,
    programs: &[(u32, Place)],
    pictured: &[(u32, Place)],
    hanging: &[Cut],
    width: f64,
) -> InFront {
    let whole = host.stage.place().unwrap_or_default();
    let area = |cut: &Cut| {
        let Cut {
            x,
            y,
            width: across,
            height,
            ..
        } = *cut;
        let place = Place {
            x,
            y,
            width: across,
            height,
            ..whole
        };
        area_of(place.over(width))
    };
    InFront {
        tabs: host.front(),
        windows: laid(host, programs, width),
        pictured: laid(host, pictured, width),
        hanging: hanging.iter().map(area).collect(),
    }
}

/* THE APP'S MAIN WINDOW (2026-12-28), whose tab is called after the page that is in it, and has that page's mark. */

/// What that window last said it is on: its page, and what that is called. Said before the window has a tab too.
static OWN: Mutex<Option<(String, String)>> = Mutex::new(None);

fn own() -> MutexGuard<'static, Option<(String, String)>> {
    OWN.lock().unwrap_or_else(PoisonError::into_inner)
}

/// `tab`, which that window stands in, says so. Pure.
fn wears(tab: &mut Tab, (page, title): &(String, String)) {
    (tab.page, tab.title) = (Some(page.clone()), Some(title.clone()));
}

/// That window is on `page` now, which is called `title`.
pub(super) fn own_shows(app: &AppHandle, page: &str, title: &str) {
    let now = (page.to_string(), title.to_string());
    *own() = Some(now.clone());
    let label = {
        let browser = app.state::<Browser>();
        let mut hosts = browser.hosts();
        hosts.iter_mut().find_map(|(label, host)| {
            let id = own_tab(host)?;
            wears(host.tabs.get_mut(id)?, &now);
            Some(label.clone())
        })
    };
    if let Some(label) = label {
        super::tell(app, &label);
    }
}

fn own_tab(host: &Host) -> Option<u32> {
    let mut tabs = host.tabs.list().iter();
    tabs.find(|tab| tab.program == Some(Program::Own))
        .map(|tab| tab.id)
}

/// Its page is done with: its tab goes, where it has one.
pub(super) fn own_done(app: &AppHandle) {
    let there = {
        let browser = app.state::<Browser>();
        let hosts = browser.hosts();
        let mut hosts = hosts.iter();
        hosts.find_map(|(label, host)| Some((label.clone(), own_tab(host)?)))
    };
    if let Some((label, id)) = there {
        super::act_on(app, &label, super::Act::Close { id });
    }
}

/// `window` is called `title` now, or is of `sandbox`, which was not known as it opened.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn called(app: &AppHandle, window: i64, title: &str, sandbox: Option<&str>) {
    let Some((label, id)) = at(app, window) else {
        return;
    };
    let is_news = {
        let browser = app.state::<Browser>();
        let mut hosts = browser.hosts();
        let host = hosts.get_mut(&label);
        host.and_then(|host| host.tabs.get_mut(id))
            .is_some_and(|tab| {
                let was = (tab.title.clone(), tab.sandbox.clone());
                tab.title = Some(title.to_string());
                if let Some(sandbox) = sandbox {
                    tab.sandbox = Some(sandbox.to_string());
                }
                was != (tab.title.clone(), tab.sandbox.clone())
            })
    };
    if is_news {
        super::tell(app, &label);
    }
}

/// The window of the app that `sandbox` has as `key`, where one stands in a tab.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(super) fn of_app(app: &AppHandle, sandbox: &str, key: &str) -> Option<i64> {
    let browser = app.state::<Browser>();
    let hosts = browser.hosts();
    let mut tabs = hosts.values().flat_map(|host| host.tabs.list());
    tabs.find(|tab| tab.sandbox.as_deref() == Some(sandbox) && is_app(tab.app.as_deref(), key))?
        .window
}

/// The tab `window` stands in.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn tab_of(app: &AppHandle, window: i64) -> Option<u32> {
    at(app, window).map(|(_, id)| id)
}

/// `window` is gone, and another of its app's is on its way: its tab waits for that. The tab.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn gives_way(app: &AppHandle, window: i64) -> Option<u32> {
    let (label, id) = at(app, window)?;
    {
        let browser = app.state::<Browser>();
        let mut hosts = browser.hosts();
        let tab = hosts.get_mut(&label)?.tabs.get_mut(id)?;
        (tab.window, tab.awaits) = (None, true);
    }
    changed(app, &label);
    Some(id)
}

/// None came to tab `id`, which goes: unless it has one after all, or is gone.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn none_came(app: &AppHandle, id: u32) {
    let label = app.state::<Browser>().with_host_of(id, |label, host| {
        let waits = host.tabs.get(id).is_some_and(|tab| tab.window.is_none());
        waits.then(|| label.to_string())
    });
    if let Some(label) = label.flatten() {
        ends(app, &label, id);
    }
}

/// `window` is gone, and its tab with it.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn gone(app: &AppHandle, window: i64) {
    if let Some((label, id)) = at(app, window) {
        ends(app, &label, id);
    }
}

/// Tab `id` of the strip of `label` goes, with the window that stood in it.
fn ends(app: &AppHandle, label: &str, id: u32) {
    {
        let browser = app.state::<Browser>();
        let mut hosts = browser.hosts();
        let Some(host) = hosts.get_mut(label) else {
            return;
        };
        let was = host.tab();
        host.tabs.close(id);
        if host.tab().is_none() {
            host.tabs.open(Tab::new(browser.id(), ""));
        }
        if host.tab() != was {
            host.stage.turned();
        }
    }
    changed(app, label);
    focus_front(app, label);
}

/// The person is in `window`: in a split, the bar is about it from now on.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn has_keys(app: &AppHandle, window: i64) {
    if let Some((_, id)) = at(app, window) {
        super::keys_in_pane(app, id);
    }
}

/// What the screen is to put where on the strip of `label`, of what its stage has for windows.
fn laid(host: &Host, programs: &[(u32, Place)], width: f64) -> Vec<Standing> {
    let standing = |(id, place): &(u32, Place)| {
        let window = host.tabs.get(*id)?.window?;
        let at = area_of(place.over(width));
        Some(Standing { window, at })
    };
    programs.iter().filter_map(standing).collect()
}

fn area_of(place: Place) -> Area {
    Area {
        x: place.x,
        y: place.y,
        width: place.width,
        height: place.height,
    }
}

#[cfg(test)]
mod tests {
    use super::super::tabs::Side;
    use super::*;

    fn game(sandbox: Option<&str>) -> Window {
        Window {
            window: 41,
            program: Program::App,
            title: "SuperTuxKart".into(),
            sandbox: sandbox.map(str::to_string),
            app: Some("supertuxkart".into()),
            tab: None,
        }
    }

    fn on(url: &str, sandbox: Option<&str>) -> Host {
        let mut host = Host::default();
        host.tabs.open(Tab {
            sandbox: sandbox.map(str::to_string),
            ..Tab::new(1, url)
        });
        host
    }

    #[test]
    fn a_window_that_opens_by_itself_comes_up_beside_its_own_sandbox_alone() {
        let mut host = on("https://app.test/", Some("box-a"));
        assert!(put(&mut host, 2, &game(Some("box-a")), false));
        assert_eq!(host.tab(), Some(2));
        // Over somebody's reading it does not.
        let mut host = on("https://news.test/", None);
        assert!(!put(&mut host, 2, &game(Some("box-a")), false));
        assert!(
            !put(&mut host, 3, &game(None), false),
            "nobody's in particular"
        );
        assert_eq!((host.tab(), host.tabs.list().len()), (Some(1), 3));
        assert!(put(&mut host, 4, &game(None), true), "asked for");
        // A new tab it may have been asked for on is it.
        let mut host = on("", None);
        assert!(put(&mut host, 2, &game(Some("box-a")), false));
        assert_eq!((host.tab(), host.tabs.list().len()), (Some(2), 1));
        assert_eq!(tab_with(&host, 41), Some(2));
    }

    #[test]
    fn a_dialog_brings_its_tab_to_the_front_from_a_page_of_its_own_sandbox_alone() {
        let behind = |url: &str, sandbox: Option<&str>| {
            let mut host = on(url, sandbox);
            let steam = Tab {
                sandbox: Some("box-a".into()),
                ..Tab::standing(2, Program::App, 41, "Steam")
            };
            host.tabs.open_from(1, steam, false);
            host
        };
        let mut host = behind("https://app.test/", Some("box-a"));
        assert!(may_ask(&host, 41));
        assert!(!may_ask(&host, 42), "no tab has it");
        assert!(may_ask(&behind("", None), 41), "a new tab");
        assert!(!may_ask(&behind("https://news.test/", None), 41));
        // Not over a game that is on, of the same sandbox though it is.
        let game = Tab {
            sandbox: Some("box-a".into()),
            ..Tab::standing(3, Program::App, 43, "SuperTuxKart")
        };
        host.tabs.open_from(1, game, true);
        assert!(!may_ask(&host, 41));
        // It is in front already.
        host.tabs.select(2);
        assert!(!may_ask(&host, 41));
    }

    /// The page of app `key` of box-a, which said that a window is on its way.
    fn page(id: u32, key: &str) -> Tab {
        let url = format!("https://app.test/s/box-a/floating/app?app={key}");
        Tab {
            awaits: true,
            ..Tab::drawn(id, &url, Drawn::App, Some("box-a".to_string()))
        }
    }

    fn taken(host: Host, window: &Window, next: u32) -> (Host, Option<Option<u32>>) {
        let mut hosts = HashMap::from([("browser-1".to_string(), host)]);
        let taken = take(&mut hosts, window, next);
        let host = hosts.remove("browser-1").expect("it is there");
        (host, taken.map(|(_, page)| page))
    }

    fn ids(host: &Host) -> Vec<u32> {
        host.tabs.list().iter().map(|tab| tab.id).collect()
    }

    #[test]
    fn an_app_that_was_asked_for_has_its_window_in_the_tab_it_was_asked_for_in() {
        let mut host = on("https://news.test/", None);
        host.tabs.open(page(2, "debian:supertuxkart"));
        host.tabs.open(Tab::new(3, "https://mail.test/"));
        host.tabs.select(2);
        let (host, page_gone) = taken(host, &game(Some("box-a")), 4);
        assert_eq!(page_gone, Some(Some(2)));
        assert_eq!((ids(&host), host.tab()), (vec![1, 4, 3], Some(4)));
        let tab = host.tabs.get(4).expect("it is there");
        assert_eq!(
            (tab.window, tab.key, tab.awaits),
            (Some(41), Some(2), false)
        );
        assert_eq!(tab.app.as_deref(), Some("debian:supertuxkart"));
        // It has one now: nothing more to take.
        let (host, again) = taken(host, &game(Some("box-a")), 5);
        assert_eq!((again, ids(&host)), (None, vec![1, 4, 3]));
    }

    #[test]
    fn a_window_that_was_waited_for_takes_nobody_from_what_they_went_on_to() {
        let mut host = on("https://news.test/", None);
        host.tabs.open(page(2, "debian:supertuxkart"));
        host.tabs.join(2, 1, Side::Right, 90);
        host.tabs.select(1);
        let (host, page_gone) = taken(host, &game(Some("box-a")), 3);
        assert_eq!(page_gone, Some(Some(2)));
        assert_eq!((host.tab(), host.front()), (Some(1), vec![1, 3]));
        let mut host = on("https://news.test/", None);
        host.tabs.open(page(2, "debian:supertuxkart"));
        host.tabs.select(1);
        let (host, _) = taken(host, &game(Some("box-a")), 3);
        assert_eq!((host.tab(), ids(&host)), (Some(1), vec![1, 3]));
    }

    #[test]
    fn of_several_tabs_that_wait_a_window_has_that_of_its_own_app() {
        let waiting = || {
            let mut host = on("https://news.test/", None);
            host.tabs.open(page(2, "debian:supertuxkart"));
            host.tabs.open(page(3, "debian:org.gimp.GIMP"));
            host
        };
        assert_eq!(taken(waiting(), &game(Some("box-a")), 4).1, Some(Some(2)));
        // One that calls itself something else is most likely what is being looked at.
        let other = Window {
            app: Some("stk-launcher".into()),
            ..game(Some("box-a"))
        };
        assert_eq!(taken(waiting(), &other, 4).1, Some(Some(3)));
        // One of another sandbox's has nothing waiting there, nor has one of nobody's in particular.
        assert_eq!(taken(waiting(), &game(Some("box-b")), 4).1, None);
        assert_eq!(taken(waiting(), &game(None), 4).1, None);
        // A page that has the app itself waits for none.
        let mut host = waiting();
        for id in [2, 3] {
            host.tabs.get_mut(id).expect("it is there").awaits = false;
        }
        assert_eq!(taken(host, &game(Some("box-a")), 4).1, None);
    }

    /// Discord's updater, then Discord.
    #[test]
    fn a_window_that_follows_another_of_its_app_stands_in_the_same_tab() {
        let mut host = on("https://news.test/", None);
        host.tabs
            .open(Tab::standing(2, Program::App, 40, "Updater"));
        let next = Window {
            tab: Some(2),
            ..game(Some("box-a"))
        };
        let (host, page_gone) = taken(host, &next, 5);
        assert_eq!(page_gone, Some(None), "no page was there");
        assert_eq!((ids(&host), host.tab()), (vec![1, 2], Some(2)));
        let tab = host.tabs.get(2).expect("it is there");
        assert_eq!(
            (tab.window, tab.title.as_deref()),
            (Some(41), Some("SuperTuxKart"))
        );
        // Closed meanwhile, it has none.
        let mut host = host;
        host.tabs.close(2);
        assert_eq!(taken(host, &next, 6).1, None);
    }

    #[test]
    fn an_app_is_known_by_what_its_program_calls_itself() {
        assert!(is_app(Some("org.gimp.GIMP"), "debian:gimp"));
        assert!(is_app(Some("discord"), "debian:discord"));
        assert!(is_app(Some("debian:discord"), "debian:discord"));
        assert!(!is_app(Some("discord"), "debian:gimp"));
        assert!(!is_app(Some(""), "debian:"));
        assert!(!is_app(None, "debian:gimp"));
    }

    #[test]
    fn a_window_has_the_commands_of_its_own_app_on_the_bar_each_leading_to_its_page() {
        let told = r##"[
            {"key":"debian:gimp","name":"GIMP","mark":{"color":"#5c5543"}},
            {"key":"debian:firefox-esr","name":"Firefox & co","mark":{"color":"#ff7139"},
             "commands":[{"id":"new-window","label":"New window"},{"id":"new-private-window","label":"New private window"}]}
        ]"##;
        let apps = crate::setup_link::apps::list_of(told).expect("a list");
        let apps = pinned_apps::Apps::from([("box-a".to_string(), apps)]);
        let of = |app: &str, sandbox: &str| {
            let tab = Tab {
                sandbox: Some(sandbox.into()),
                app: Some(app.into()),
                ..Tab::standing(2, Program::App, 41, "Firefox")
            };
            commands_of(&tab, &apps)
        };
        // Asked for by its key, or come by itself under the name its program has.
        for app in ["debian:firefox-esr", "firefox-esr"] {
            let items = of(app, "box-a");
            let labels: Vec<_> = items.iter().map(|item| item.label.as_str()).collect();
            assert_eq!(labels, ["New window", "New private window"]);
            let to = items[1].to.as_deref().expect("it leads somewhere");
            assert_eq!(to, "/s/box-a/floating/app?app=debian%3Afirefox-esr&name=Firefox+%26+co&command=new-private-window");
            assert_eq!(editor::sandbox_in(to).as_deref(), Some("box-a"));
            assert_eq!(editor::app_at(to).as_deref(), Some("debian:firefox-esr"));
        }
        assert_eq!(of("gimp", "box-a"), [], "it has none");
        assert_eq!(of("firefox-esr", "box-b"), [], "another sandbox's");
        let own = Tab {
            sandbox: Some("box-a".into()),
            app: Some("firefox-esr".into()),
            ..Tab::standing(3, Program::Own, 7, "Passwords")
        };
        assert_eq!(commands_of(&own, &apps), []);
    }

    /// What the screen knows the app's window by is never what its tab is called.
    #[test]
    fn the_apps_own_window_has_a_tab_that_is_called_after_its_page() {
        *own() = Some(("passwords".into(), "Hasła".into()));
        let window = Window {
            window: 7,
            program: Program::Own,
            title: crate::frame::OWN.into(),
            sandbox: None,
            app: None,
            tab: None,
        };
        let mut host = on("https://news.test/", None);
        assert!(put(&mut host, 2, &window, true));
        let id = own_tab(&host).expect("it has a tab");
        let tab = host.tabs.get_mut(id).expect("it is there");
        assert_eq!(
            (tab.page.as_deref(), tab.title.as_deref()),
            (Some("passwords"), Some("Hasła"))
        );
        wears(tab, &("repair".into(), "Naprawa".into()));
        assert_eq!(tab.title.as_deref(), Some("Naprawa"));
        // Anything else that stands in a tab goes by its own name.
        assert!(put(&mut host, 3, &game(None), true));
        let game = host.tabs.get(3).expect("it is there");
        assert_eq!(
            (game.page.as_deref(), game.title.as_deref()),
            (None, Some("SuperTuxKart"))
        );
    }

    #[test]
    fn a_window_is_laid_in_the_pixels_of_the_strips_own_window() {
        let mut host = Host::default();
        host.tabs.open(Tab::standing(1, Program::App, 41, "GIMP"));
        let place = Place {
            x: 0.0,
            y: 80.0,
            width: 1000.0,
            height: 520.0,
            viewport: 1000.0,
            tall: 600.0,
            ..Default::default()
        };
        let laid = laid(&host, &[(1, place), (9, place)], 2000.0);
        assert_eq!(laid.len(), 1);
        assert_eq!(
            (laid[0].window, laid[0].at.y, laid[0].at.width),
            (41, 160.0, 2000.0)
        );
        // So is what hangs over it, while the page has a picture of it.
        host.stage
            .said(Some(place), Vec::new(), &[1], &[], &[], &[1]);
        let menu = Cut {
            x: 700.0,
            y: 60.0,
            width: 200.0,
            height: 100.0,
            round: 8.0,
        };
        let front = under(&host, &[1], &[menu], 2000.0);
        assert_eq!((front.windows, front.pictured), (Vec::new(), laid));
        let menu = front.hanging[0];
        assert_eq!((menu.x, menu.y, menu.width), (1400.0, 120.0, 400.0));
    }
}
