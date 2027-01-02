//! THE BROWSER AS THE SCREEN OF INTENTIC OS (2026-12-25). The computer starts with one window of the browser's on each
//! monitor, which fills it and is there for as long as the monitor is: its strip is that monitor's bar (what is open there, the
//! computer and whose it is), and everything on the monitor is a tab of it, the app's own pages and the programs that run here
//! too (programs.rs). So a strip says what is on its own monitor and nothing else, and no window lies over another.
//!
//! A monitor that is unplugged hands its tabs to a strip that is left, and has them back when it returns.
//!
//! What is private has a strip of its own, which has the screen to itself while the person is at it ([`private`]): its tabs
//! share a session apart from every other's, and it is gone with the last of them.

use super::tabs::{Tab, Tabs};
use super::{
    accounts, act_on, apart, ask, changed, editor, moving, pinned, put_up, room, view, Act, Ask,
    Browser, Host, Kept, Permissions, WINDOW,
};
use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, PoisonError};
use tauri::{AppHandle, Manager, Url};

/// One there is, as the screen names it, and as the person would.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Monitor {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone)]
struct Strip {
    /// Its window's.
    label: String,
    /// The monitor it is the bar of; none for the private tabs'.
    on: Option<Monitor>,
    /// Which of them it is, the first being 0: its window is known to the compositor by it, whatever monitor that is on.
    nth: u8,
}

#[derive(Debug, Default)]
struct Screens {
    /// The monitors there are, the one the computer starts on first; none until that was said.
    monitors: Vec<Monitor>,
    strips: Vec<Strip>,
    /// The one the person is at.
    at: Option<String>,
}

static SCREENS: Mutex<Screens> = Mutex::new(Screens {
    monitors: Vec::new(),
    strips: Vec::new(),
    at: None,
});

/// Which strips there are is changed by one at a time: a monitor that is heard of while the first ones are opened has one
/// strip, not two.
static TURN: Mutex<()> = Mutex::new(());

fn turns() -> MutexGuard<'static, ()> {
    TURN.lock().unwrap_or_else(PoisonError::into_inner)
}

fn screens() -> MutexGuard<'static, Screens> {
    SCREENS.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Screens {
    fn strip(&self, label: &str) -> Option<&Strip> {
        self.strips.iter().find(|strip| strip.label == label)
    }

    /// The monitor's strip the person is at, or was before the private tabs.
    fn here(&self) -> Option<&Strip> {
        let at = self.at.as_deref().and_then(|at| self.strip(at));
        at.filter(|strip| strip.on.is_some())
            .or_else(|| self.strips.iter().find(|strip| strip.on.is_some()))
    }

    /// Goes from the monitors there were to the ones there are `now`: a strip whose monitor went takes the place of one that
    /// came. The strips left with none, and the monitors left with none. Pure.
    fn turn_to(&mut self, now: &[Monitor]) -> (Vec<Strip>, Vec<Monitor>) {
        self.monitors = now.to_vec();
        let has_strip = |monitor: &Monitor, strips: &[Strip]| {
            let mut on = strips.iter().filter_map(|strip| strip.on.as_ref());
            on.any(|on| on.id == monitor.id)
        };
        let mut new: Vec<Monitor> = now
            .iter()
            .filter(|monitor| !has_strip(monitor, &self.strips))
            .cloned()
            .collect();
        for strip in &mut self.strips {
            let gone = |on: &Monitor| !now.iter().any(|monitor| monitor.id == on.id);
            if strip.on.as_ref().is_some_and(gone) && !new.is_empty() {
                strip.on = Some(new.remove(0));
            }
        }
        let (left, stay) = std::mem::take(&mut self.strips)
            .into_iter()
            .partition(|strip| {
                let on = strip.on.as_ref();
                on.is_some_and(|on| !now.iter().any(|monitor| monitor.id == on.id))
            });
        self.strips = stay;
        (left, new)
    }

    /// A strip for `on`, under the first number that is free. Pure.
    fn add(&mut self, label: String, on: Option<Monitor>) {
        let is_free = |nth: &u8| self.strips.iter().all(|strip| strip.nth != *nth);
        let nth = (0..u8::MAX).find(is_free).unwrap_or(u8::MAX);
        self.strips.push(Strip { label, on, nth });
    }
}

/// The strip the person is at.
pub fn label() -> Option<String> {
    screens().here().map(|strip| strip.label.clone())
}

pub fn is(label: &str) -> bool {
    screens().strip(label).is_some()
}

/// Whether the person is at it, and at no other of them.
pub(super) fn has_person(label: &str) -> bool {
    screens().at.as_ref().is_none_or(|at| at == label)
}

/// Whether it is there for as long as its monitor is, with something on it whatever is closed.
pub(super) fn stays(label: &str) -> bool {
    screens()
        .strip(label)
        .is_some_and(|strip| strip.on.is_some())
}

/// The person is at the strip of window `label` now.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn is_at(label: &str) {
    let mut screens = screens();
    if screens.strip(label).is_some() {
        screens.at = Some(label.to_string());
    }
}

/// What the compositor knows a strip's window by, which nobody sees: Intentic OS's own sway.conf names the first strip's
/// workspace after it.
pub const STRIP: &str = "Intentic Browser";

/// What the private tabs' window says after its name. Whatever keeps pictures of the screen leaves one that says so out
/// (`ic os past`), so the window has it before it is there to be seen.
pub const PRIVATE: &str = " (private)";

/// What the window that is strip `nth` is called, by which the compositor knows where it goes. Pure.
pub fn title(nth: u8, is_private: bool) -> String {
    let number = if nth == 0 {
        String::new()
    } else {
        format!(" {}", nth + 1)
    };
    let private = if is_private { PRIVATE } else { "" };
    format!("{STRIP}{number}{private}")
}

pub(super) fn title_of(label: &str) -> Option<String> {
    screens()
        .strip(label)
        .map(|strip| title(strip.nth, strip.on.is_none()))
}

/// Every strip's window, by the number it is known by, with the monitor it is on.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn all() -> Vec<(String, u8, Option<String>)> {
    let screens = screens();
    let strips = screens.strips.iter();
    let of = |strip: &Strip| {
        let on = strip.on.as_ref().map(|on| on.id.clone());
        (strip.label.clone(), strip.nth, on)
    };
    strips.map(of).collect()
}

/// What the person would call the monitor whose bar the strip of `label` is, where there is another.
pub(super) fn monitor_of(label: &str) -> Option<String> {
    let screens = screens();
    screens.strip(label)?.on.as_ref().map(|on| on.name.clone())
}

/// That monitor, as the screen names it.
pub(super) fn monitor_id(label: &str) -> Option<String> {
    let screens = screens();
    let on = screens.strip(label)?.on.as_ref()?;
    Some(on.id.clone()).filter(|id| !id.is_empty())
}

/// How many private tabs there are, for the strip of `label` to say; none where that is no monitor's bar.
pub(super) fn private_tabs(hosts: &HashMap<String, Host>, label: &str) -> Option<usize> {
    let screens = screens();
    screens.strip(label)?;
    let private = screens.strips.iter().find(|strip| strip.on.is_none())?;
    let tabs = &hosts.get(&private.label)?.tabs;
    Some(tabs.list().len())
}

/* THEIR LIVES. */

/// The windows the last run left, each on the monitor it was on, or on the first; one on a new tab for a monitor that had
/// none. The person's pinned sandboxes are on the first either way (pinned.rs).
fn begin(app: &AppHandle) {
    let _turn = turns();
    let monitors = {
        let mut screens = screens();
        if !screens.strips.is_empty() {
            return;
        }
        if screens.monitors.is_empty() {
            screens.monitors.push(Monitor::default());
        }
        screens.monitors.clone()
    };
    let browser = app.state::<Browser>();
    let mut left = browser.session().take_left();
    let mut hosts: Vec<(Monitor, Option<Kept>)> = monitors
        .into_iter()
        .map(|monitor| {
            let its = left
                .iter()
                .position(|kept| kept.monitor.as_deref() == Some(monitor.id.as_str()));
            (monitor, its.map(|at| left.remove(at)))
        })
        .collect();
    if let Some((_, first)) = hosts.first_mut().filter(|(_, kept)| kept.is_none()) {
        *first = (!left.is_empty()).then(|| left.remove(0));
    }
    for (at, (monitor, kept)) in hosts.into_iter().enumerate() {
        let host = kept.map(|kept| {
            let on_new = kept.on_new;
            let mut host = Host::restored(&browser, kept);
            if on_new {
                host.tabs.open(Tab::new(browser.id(), ""));
            }
            host
        });
        let mut host = host.unwrap_or_else(|| Host::on_new_tab(&browser, None));
        if at == 0 {
            // What was open on a monitor that is not here is not lost with it.
            for kept in left.drain(..) {
                let of = kept.monitor.clone();
                host.tabs.join_end(super::tabs_of(&browser, kept).leave(of));
            }
        }
        open(app, host, Some(monitor));
        if let Some(label) = label().filter(|_| at == 0) {
            pinned::begins(app, &label);
        }
    }
}

/// `host` in a window that is the bar of monitor `on`, or the private tabs'. Its label.
fn open(app: &AppHandle, host: Host, on: Option<Monitor>) -> String {
    let browser = app.state::<Browser>();
    let label = format!("{WINDOW}{}", browser.id());
    let mut host = host;
    if on.is_some() {
        host.tabs.with_desktop();
    }
    // Whoever finds the strip finds its tabs.
    browser.hosts().insert(label.clone(), host);
    screens().add(label.clone(), on);
    put_up(app, label.clone(), |_| ());
    label
}

/// Its window just built comes up, where it fills its monitor: with the keyboard where it is the one the person is at.
pub(super) fn comes_up(app: &AppHandle, label: &str) {
    super::entitle(app, label);
    crate::seams::screen().strips_changed(app);
    if self::label().as_deref() == Some(label) || !stays(label) {
        view::reveal(app, label);
        crate::seams::screen().to_strip(app, label);
    } else {
        view::show(app, label, true);
    }
    returns(app, label);
}

/// These are the monitors there are now, the one the computer starts on first.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn monitors(app: &AppHandle, now: &[Monitor]) {
    // While every one of them is off there is none, and nothing to change for that.
    if now.is_empty() {
        return;
    }
    let _turn = turns();
    let (gone, new) = {
        let mut screens = screens();
        if screens.strips.is_empty() {
            screens.monitors = now.to_vec();
            return;
        }
        screens.turn_to(now)
    };
    for strip in gone {
        hands_over(app, &strip);
    }
    for monitor in new {
        let host = Host::on_new_tab(&app.state::<Browser>(), None);
        open(app, host, Some(monitor));
    }
    crate::seams::screen().strips_changed(app);
    let labels: Vec<String> = all().into_iter().map(|(label, ..)| label).collect();
    for label in labels {
        super::tell(app, &label);
    }
}

/// The monitor of `strip` is gone: its tabs are at the end of a strip that is left, behind what is in front there.
fn hands_over(app: &AppHandle, strip: &Strip) {
    let Some(heir) = label() else {
        return;
    };
    let browser = app.state::<Browser>();
    let room;
    {
        let mut hosts = browser.hosts();
        let Some(mut gone) = hosts.remove(&strip.label) else {
            return;
        };
        room = gone.room_page();
        let of = strip.on.as_ref().map(|on| on.id.clone());
        if let Some(host) = hosts.get_mut(&heir) {
            host.typed.extend(gone.typed.drain());
            host.tabs.join_end(std::mem::take(&mut gone.tabs).leave(of));
        }
    }
    if let Some(id) = room {
        room::gone(app, id);
    }
    changed(app, &heir);
    // Emptied by the drawing just asked for, on the thread both run on.
    let (handle, label) = (app.clone(), strip.label.clone());
    let _ = app.run_on_main_thread(move || view::destroy(&handle, &label));
}

/// The strip of window `label` is up: the tabs its monitor had when it was here last are on it again.
fn returns(app: &AppHandle, label: &str) {
    let Some(id) = screens()
        .strip(label)
        .and_then(|strip| strip.on.as_ref().map(|on| on.id.clone()))
    else {
        return;
    };
    let browser = app.state::<Browser>();
    let from: Vec<String> = {
        let mut hosts = browser.hosts();
        let mut back = Vec::new();
        let mut from = Vec::new();
        for (other, host) in hosts.iter_mut().filter(|(other, _)| *other != label) {
            let its = host.tabs.of_monitor(&id);
            if its.is_empty() {
                continue;
            }
            for tab in its {
                host.stage.left(tab.id);
                back.push(tab);
            }
            if host.tab().is_none() && stays(other) {
                host.tabs.open(Tab::new(browser.id(), ""));
            }
            from.push(other.clone());
        }
        match hosts.get_mut(label).filter(|_| !back.is_empty()) {
            Some(host) => {
                let is_new = host.tabs.list().iter().all(|tab| tab.url.is_empty());
                let first = back[0].id;
                host.tabs.join_end(back);
                if is_new {
                    host.tabs.drop_new();
                    host.tabs.select(first);
                }
                host.stage.turned();
            }
            None => return,
        }
        from
    };
    changed(app, label);
    for other in from {
        changed(app, &other);
    }
}

/// Its window went, which nothing here asks for but for the private tabs' last: `left`, what was in it, is in another. A page
/// cannot leave a monitor with nothing on it.
pub(super) fn gone(app: &AppHandle, label: &str, left: Host) {
    let on = {
        let mut screens = screens();
        let at = screens.strips.iter().position(|strip| strip.label == label);
        at.and_then(|at| screens.strips.remove(at).on)
    };
    match on {
        Some(monitor) => {
            open(app, left, Some(monitor));
        }
        None => show(app),
    }
}

/// Its window could not be made: whatever asks for it next tries again.
pub(super) fn failed(label: &str) {
    screens().strips.retain(|strip| strip.label != label);
}

/// The app is ending, and its windows with it: none of them is made again.
pub(super) fn ends() {
    screens().strips.clear();
}

/* WHAT IS PRIVATE. */

/// From the strip of window `from` to the private tabs, or back from them to the monitor's own.
pub(super) fn private(app: &AppHandle, from: &str) {
    if !is(from) {
        return;
    }
    if !stays(from) {
        return show(app);
    }
    match private_strip() {
        Some(label) => moving::raise(app, &label),
        None => open_private(app, None),
    }
}

/// The private tabs' window, while there are any.
fn private_strip() -> Option<String> {
    let screens = screens();
    let private = screens.strips.iter().find(|strip| strip.on.is_none());
    private.map(|strip| strip.label.clone())
}

fn open_private(app: &AppHandle, url: Option<&Url>) {
    let host = Host {
        private: Some(Permissions::default()),
        ..Host::on_new_tab(&app.state::<Browser>(), url)
    };
    open(app, host, None);
}

/// What asks for another window of the browser's from the strip of `label`, on `url` or a new tab: a tab there, or among the
/// private ones.
pub(super) fn open_in(app: &AppHandle, label: &str, url: Option<Url>, is_private: bool) {
    let there = match private_strip().filter(|_| is_private) {
        None if is_private => return open_private(app, url.as_ref()),
        Some(private) => private,
        None => label.to_string(),
    };
    let new_tab = url.is_none();
    let url = url.map(|url| url.to_string());
    act_on(
        app,
        &there,
        Act::Open {
            url,
            beside: None,
            account: Some(accounts::USUAL),
        },
    );
    moving::raise(app, &there);
    if new_tab {
        ask(app, &there, Ask::Address);
    }
}

/// `host`, which would have a window of its own on any other computer: its tabs are on the strip the person is at, or among
/// the private ones.
pub(super) fn takes_in(app: &AppHandle, host: Host) {
    let there = if host.private.is_some() {
        private_strip()
    } else {
        up(app)
    };
    let Some(label) = there else {
        if host.private.is_some() {
            open(app, host, None);
        }
        return;
    };
    let mut new_tab = false;
    {
        let browser = app.state::<Browser>();
        let mut hosts = browser.hosts();
        if let Some(there) = hosts.get_mut(&label) {
            let front = host.tab();
            there.tabs.join_end(host.tabs.leave(None));
            if let Some(front) = front {
                there.tabs.select(front);
                let is_new = |tab: &Tab| tab.url.is_empty();
                new_tab = there.tabs.get(front).is_some_and(is_new);
            }
            there.stage.turned();
        }
    }
    changed(app, &label);
    moving::raise(app, &label);
    if new_tab {
        ask(app, &label, Ask::Address);
    }
}

/* WHAT IS SHOWN THERE. */

/// Its label, the window opened where there was none.
fn up(app: &AppHandle) -> Option<String> {
    if label().is_none() {
        begin(app);
    }
    label()
}

/// The tab in front on the strip the person is at, private or not: what a page there opens over itself is over that.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn front(app: &AppHandle) -> Option<(String, u32)> {
    let label = {
        let screens = screens();
        let at = screens.at.clone();
        at.or_else(|| screens.here().map(|strip| strip.label.clone()))?
    };
    let browser = app.state::<Browser>();
    let hosts = browser.hosts();
    let front = hosts.get(&label)?.tab()?;
    Some((label, front))
}

/// In front, as it was left.
pub fn show(app: &AppHandle) {
    if let Some(label) = up(app) {
        moving::raise(app, &label);
    }
}

/// `act` done there, and the window it was done in brought to the front.
fn act(app: &AppHandle, act: Act) {
    let done_in = up(app).and_then(|label| act_on(app, &label, act));
    if let Some(label) = done_in {
        moving::raise(app, &label);
    }
}

/// The person's sandboxes, at `path` of the editor's.
pub fn show_sandbox(app: &AppHandle, path: &str) {
    let path = path.to_string();
    act(app, Act::Sandbox { path, beside: None });
}

/// The sandbox this computer came with, on its way or there; for a person who has none here, what a new tab can be.
pub fn show_own(app: &AppHandle) {
    match crate::own_sandbox::own(app) {
        Some(own) => show_sandbox(app, &editor::path_of(&own.id)),
        None => new_tab(app),
    }
}

/// The person's `digit`th sandbox, as the strip counts them.
pub fn show_nth(app: &AppHandle, digit: u8) {
    let id = up(app).and_then(|label| editor::nth(app, &label, digit));
    if let Some(id) = id {
        show_sandbox(app, &editor::path_of(&id));
    }
}

/// A web page, in a tab of its own.
pub fn open_page(app: &AppHandle, url: &Url) {
    let url = Some(url.to_string());
    act(
        app,
        Act::Open {
            url,
            beside: None,
            account: Some(accounts::USUAL),
        },
    );
}

/// The page of a network that wants a sign-in first (shell/captive.rs), in a tab in front: which that is.
pub fn open_sign_in(app: &AppHandle, page: &Url) -> Option<u32> {
    open_page(app, page);
    let (_, tab) = front(app)?;
    site_in(app, tab).map(|_| tab)
}

/// The host tab `id` is on, while it is there.
pub fn site_in(app: &AppHandle, id: u32) -> Option<String> {
    let at = app.state::<Browser>().with_host_of(id, |_, host| {
        let url = Url::parse(&host.tabs.get(id)?.url).ok()?;
        url.host_str().map(str::to_string)
    });
    at.flatten()
}

pub fn close(app: &AppHandle, id: u32) {
    let label = app
        .state::<Browser>()
        .with_host_of(id, |label, _| label.to_string());
    if let Some(label) = label {
        act_on(app, &label, Act::Close { id });
    }
}

/// What a new tab can be, listed over what is in front there; a new tab that stands there has all of it itself, and the
/// keyboard in its address bar.
pub fn new_tab(app: &AppHandle) {
    let Some(label) = up(app) else {
        return;
    };
    let is_new = {
        let browser = app.state::<Browser>();
        let hosts = browser.hosts();
        let host = hosts.get(&label);
        let front = host.and_then(|host| host.tabs.get(host.tab()?));
        // The desktop has the apps, and not the rest of what is listed.
        let is_desktop = host.is_some_and(|host| host.tabs.on_desktop());
        !is_desktop && front.is_none_or(|front| front.url.is_empty())
    };
    moving::raise(app, &label);
    // After that, which gives the keyboard to the page in front.
    apart(app, move |app| {
        ask(app, &label, if is_new { Ask::Address } else { Ask::NewTab });
    });
}

/// The desktop of the monitor the person is at, with the keyboard where they write to their assistant; asked for there, what
/// it came over is back. From the private tabs it is the way out as well.
pub fn desktop(app: &AppHandle) {
    let Some(label) = up(app) else {
        return;
    };
    let is_there = has_person(&label);
    let asked = {
        let browser = app.state::<Browser>();
        let hosts = browser.hosts();
        hosts
            .get(&label)
            .and_then(|host| to_desktop(&host.tabs, is_there))
    };
    let is_back = matches!(asked, Some(Act::Select { .. }));
    if let Some(asked) = asked {
        act_on(app, &label, asked);
    }
    moving::raise(app, &label);
    if !is_back {
        // After that, which gives the keyboard to the page in front.
        apart(app, move |app| on_desktop(app, &label));
    }
}

/// The keyboard on the desktop of `label`: where the person writes to their assistant, which has it itself once it is there;
/// and in the address bar while there is none to write to. On the main thread.
fn on_desktop(app: &AppHandle, label: &str) {
    if !room::keys(app, label) && !room::comes(app, label) {
        ask(app, label, Ask::Address);
    }
}

/// Super+Space: where the person writes to their assistant, over whatever is in front, or put away again there. On the
/// desktop, which is that place, it has the keyboard.
pub fn room(app: &AppHandle) {
    let Some(label) = up(app) else {
        return;
    };
    let is_there = {
        let browser = app.state::<Browser>();
        let hosts = browser.hosts();
        hosts.get(&label).is_some_and(|host| host.tabs.on_desktop())
    };
    moving::raise(app, &label);
    apart(app, move |app| {
        if is_there {
            on_desktop(app, &label);
        } else {
            ask(app, &label, Ask::Room);
        }
    });
}

/// What the desktop's mark does to `tabs`, pressed by somebody who `is_there` or is among the private ones; nothing where the
/// desktop is there already and came over nothing. The person's usual account has it, whatever the tab in front is signed in
/// with. Pure.
fn to_desktop(tabs: &Tabs, is_there: bool) -> Option<Act> {
    if tabs.on_desktop() {
        let back = tabs.before().filter(|_| is_there);
        return back.map(|id| Act::Select { id });
    }
    Some(Act::Open {
        url: None,
        beside: None,
        account: Some(accounts::USUAL),
    })
}

/// The tab along from the one in front there, or the one that was before it.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn turn(app: &AppHandle, along: Option<isize>) {
    let there = up(app).and_then(|label| {
        let browser = app.state::<Browser>();
        let hosts = browser.hosts();
        let tabs = &hosts.get(&label)?.tabs;
        match along {
            Some(step) => tabs.along(step),
            None => tabs.before().or_else(|| tabs.along(1)),
        }
    });
    if let Some(id) = there {
        act(app, Act::Select { id });
    }
}

/// The tab in front on strip `from` to that of another monitor, where it is in front with the keyboard. The desktop stays: each
/// monitor has its own.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn send(app: &AppHandle, from: &str, to: &str) {
    let front = {
        let browser = app.state::<Browser>();
        let hosts = browser.hosts();
        let host = hosts.get(from).filter(|host| !host.tabs.on_desktop());
        host.and_then(Host::tab)
    };
    if let Some(id) = front {
        moving::go(app, from, to, id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn monitor(id: &str) -> Monitor {
        Monitor {
            id: id.into(),
            name: format!("Monitor {id}"),
        }
    }

    fn on(screens: &Screens) -> Vec<(&str, u8, Option<&str>)> {
        screens
            .strips
            .iter()
            .map(|strip| {
                let on = strip.on.as_ref().map(|on| on.id.as_str());
                (strip.label.as_str(), strip.nth, on)
            })
            .collect()
    }

    #[test]
    fn the_desktops_mark_goes_there_and_back() {
        let mut tabs = Tabs::default();
        tabs.with_desktop();
        tabs.open(Tab::new(1, "https://example.com/"));
        let there = Act::Open {
            url: None,
            beside: None,
            account: Some(accounts::USUAL),
        };
        assert_eq!(to_desktop(&tabs, true), Some(there));
        tabs.open(Tab::new(2, ""));
        assert_eq!(to_desktop(&tabs, true), Some(Act::Select { id: 1 }));
        assert_eq!(to_desktop(&tabs, false), None, "it is shown, not left");
        tabs.close(1);
        assert_eq!(to_desktop(&tabs, true), None, "there is nothing under it");
    }

    #[test]
    fn each_monitor_has_a_strip_and_one_that_goes_leaves_its_tabs_to_another() {
        let mut screens = Screens::default();
        screens.add("browser-1".into(), Some(monitor("A")));
        screens.add("browser-2".into(), None);
        let (gone, new) = screens.turn_to(&[monitor("A"), monitor("B")]);
        assert!(gone.is_empty());
        assert_eq!(new, [monitor("B")]);
        screens.add("browser-3".into(), Some(monitor("B")));
        assert_eq!(
            on(&screens),
            [
                ("browser-1", 0, Some("A")),
                ("browser-2", 1, None),
                ("browser-3", 2, Some("B"))
            ]
        );
        let (gone, new) = screens.turn_to(&[monitor("B")]);
        assert_eq!(
            (gone.len(), gone[0].label.as_str(), new.len()),
            (1, "browser-1", 0)
        );
        // The private ones are on no monitor, and stay.
        assert_eq!(
            on(&screens),
            [("browser-2", 1, None), ("browser-3", 2, Some("B"))]
        );
        // The first number is free again.
        screens.add("browser-4".into(), Some(monitor("A")));
        assert_eq!(on(&screens)[2], ("browser-4", 0, Some("A")));
    }

    #[test]
    fn a_monitor_in_the_place_of_the_only_one_has_that_ones_strip() {
        let mut screens = Screens::default();
        screens.add("browser-1".into(), Some(monitor("A")));
        let (gone, new) = screens.turn_to(&[monitor("B")]);
        assert!(gone.is_empty() && new.is_empty());
        assert_eq!(on(&screens), [("browser-1", 0, Some("B"))]);
    }

    #[test]
    fn what_is_opened_goes_to_the_monitor_the_person_is_at() {
        let mut screens = Screens::default();
        screens.add("browser-1".into(), Some(monitor("A")));
        screens.add("browser-2".into(), Some(monitor("B")));
        screens.add("browser-3".into(), None);
        let here = |screens: &Screens| screens.here().map(|strip| strip.label.clone());
        assert_eq!(here(&screens).as_deref(), Some("browser-1"));
        screens.at = Some("browser-2".into());
        assert_eq!(here(&screens).as_deref(), Some("browser-2"));
        // Nothing but what is private is put among the private ones.
        screens.at = Some("browser-3".into());
        assert_eq!(here(&screens).as_deref(), Some("browser-1"));
    }

    #[test]
    fn a_strips_window_is_called_as_the_compositor_knows_it() {
        assert_eq!(
            [title(0, false), title(1, false), title(2, true)],
            [
                "Intentic Browser",
                "Intentic Browser 2",
                "Intentic Browser 3 (private)"
            ]
        );
    }
}
