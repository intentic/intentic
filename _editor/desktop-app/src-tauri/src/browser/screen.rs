//! THE BROWSER AS THE SCREEN OF INTENTIC OS (2026-12-25). The computer starts with one window of the browser's, which fills
//! it and is there for as long as the app runs: its strip is the system's bar (the places, what is open, the computer and
//! whose it is), and a website, a sandbox and a new tab are all pages of it.
//!
//! This computer is the one place that is no page of that window. It is the app's own window (frame.rs), which fills the
//! screen in its turn, a press on the strip away (shell/places.rs), and draws the same strip over itself: what it asks there
//! is asked of this window ([`strip_of`]), and what this window is told of its tabs it is told too ([`mirror_of`]).
//!
//! Every other window of the browser's floats over both, as one taken out of the strip does (own_window.rs).

use super::tabs::Tab;
use super::{
    act_on, ask, editor, open_host, open_host_as, own_window, pinned, view, Act, Ask, Browser,
    Host, WINDOW,
};
use crate::state::AppState;
use crate::windows::HOME;
use std::collections::HashSet;
use std::sync::{Mutex, MutexGuard, PoisonError};
use tauri::{AppHandle, Manager, Url};

/// The label of the window that is the screen, while there is one.
static SCREEN: Mutex<Option<String>> = Mutex::new(None);

fn screen() -> MutexGuard<'static, Option<String>> {
    SCREEN.lock().unwrap_or_else(PoisonError::into_inner)
}

pub fn label() -> Option<String> {
    screen().clone()
}

pub fn is(label: &str) -> bool {
    screen().as_deref() == Some(label)
}

/// The window whose strip the page labelled `label` draws: its own, but for This computer's on Intentic OS.
pub(super) fn strip_of(label: &str) -> String {
    stands_for(label, crate::machine::kiosk())
        .then(self::label)
        .flatten()
        .unwrap_or_else(|| label.to_string())
}

/// Whether what the page `label` asks of a browser is asked of the screen. Pure.
fn stands_for(label: &str, os: bool) -> bool {
    os && label == HOME
}

/// The page that draws the strip of window `label` beside its own.
pub(super) fn mirror_of(label: &str) -> Option<&'static str> {
    is(label).then_some(HOME)
}

/* ITS LIFE. */

/// The windows the last run left, each as it was, the first of them being the screen; one on a new tab
/// where there is none. The person's pinned sandboxes are on it either way (pinned.rs).
fn begin(app: &AppHandle) {
    let browser = app.state::<Browser>();
    let mut left = browser.session().take_left();
    let first = (!left.is_empty()).then(|| left.remove(0));
    let host = first.map(|kept| Host::restored(&browser, kept));
    open(
        app,
        host.unwrap_or_else(|| Host::on_new_tab(&browser, None)),
    );
    if let Some(label) = label() {
        pinned::begins(app, &label);
    }
    for kept in left {
        open_host(app, Host::restored(&browser, kept));
    }
}

/// `host` in a window that is the screen, unless there is one already.
fn open(app: &AppHandle, host: Host) {
    let label = {
        let mut screen = screen();
        if screen.is_some() {
            return;
        }
        let label = format!("{WINDOW}{}", app.state::<Browser>().id());
        *screen = Some(label.clone());
        label
    };
    open_host_as(app, label, host, |_| ());
}

/// Its window just built comes up, where it fills the screen.
pub(super) fn comes_up(app: &AppHandle, label: &str) {
    crate::seams::screen().to_browser(app);
    view::reveal(app, label);
}

/// Its window went, which nothing here asks for: `left`, what was in it, is in another. A page cannot leave the computer
/// with no screen.
pub(super) fn gone(app: &AppHandle, label: &str, left: Host) {
    failed(label);
    open(app, left);
}

/// Its window could not be made: whatever asks for it next tries again.
pub(super) fn failed(label: &str) {
    let mut screen = screen();
    if screen.as_deref() == Some(label) {
        *screen = None;
    }
}

/// The app is ending, and its windows with it: none of them is made again.
pub(super) fn ends() {
    *screen() = None;
}

/* WHAT IS SHOWN THERE. */

/// Its label, the window opened where there was none.
fn up(app: &AppHandle) -> Option<String> {
    if label().is_none() {
        begin(app);
    }
    label()
}

/// In front, as it was left.
pub fn show(app: &AppHandle) {
    if let Some(label) = up(app) {
        own_window::raise(app, &label);
    }
}

/// `act` done there, and the window it was done in brought to the front.
fn act(app: &AppHandle, act: Act) {
    let done_in = up(app).and_then(|label| act_on(app, &label, act));
    if let Some(label) = done_in {
        own_window::raise(app, &label);
    }
}

/// The person's sandboxes, at `path` of the editor's.
pub fn show_sandbox(app: &AppHandle, path: &str) {
    let path = path.to_string();
    act(app, Act::Sandbox { path });
}

/// App `key` of sandbox `id`, at `path` of the editor's: the tab it is in, or one of its own.
pub fn show_app(app: &AppHandle, id: &str, key: &str, path: &str) {
    let Some(label) = up(app) else {
        return;
    };
    let there = {
        let browser = app.state::<Browser>();
        let hosts = browser.hosts();
        let mut tabs = hosts
            .get(&label)
            .into_iter()
            .flat_map(|host| host.tabs.list());
        tabs.find(|tab| editor::is_app(tab, id, key))
            .map(|tab| tab.id)
    };
    if let Some(id) = there {
        return act(app, Act::Select { id });
    }
    editor::open_app(app, &label, id, path);
    own_window::raise(app, &label);
}

/// The sandboxes something is open of there, and the one that is in front of the person.
pub fn sandboxes_up(app: &AppHandle) -> (HashSet<String>, Option<String>) {
    let (Some(label), Some(browser)) = (label(), app.try_state::<Browser>()) else {
        return Default::default();
    };
    let hosts = browser.hosts();
    let Some(host) = hosts.get(&label) else {
        return Default::default();
    };
    let of = |tab: &Tab| tab.sandbox.clone();
    let front = host.tab().filter(|_| crate::seams::screen().shows(&label));
    (
        host.tabs.list().iter().filter_map(of).collect(),
        front.and_then(|id| host.tabs.get(id)).and_then(of),
    )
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
    act(app, Act::Open { url });
}

/// A new tab, the one there is where one stands empty, with the keyboard in its address bar.
pub fn new_tab(app: &AppHandle) {
    let Some(label) = up(app) else {
        return;
    };
    let empty = {
        let browser = app.state::<Browser>();
        let hosts = browser.hosts();
        let host = hosts.get(&label);
        host.and_then(|host| Some(host.tabs.here().find(|tab| tab.url.is_empty())?.id))
    };
    act(
        app,
        match empty {
            Some(id) => Act::Select { id },
            None => Act::Open { url: None },
        },
    );
    ask(app, &label, Ask::Address);
}

/// A new conversation in the sandbox in front there, or the first one open; in the person's first where there is none.
pub fn new_chat(app: &AppHandle) {
    let last = up(app).and_then(|label| {
        let browser = app.state::<Browser>();
        let hosts = browser.hosts();
        let host = hosts.get(&label)?;
        let front = host.tab().and_then(|id| host.tabs.get(id));
        let mut there = front.into_iter().chain(host.tabs.list());
        there.find_map(|tab| tab.sandbox.clone())
    });
    let first = || {
        let sandboxes = app.state::<AppState>().roster().sandboxes;
        sandboxes.into_iter().next().map(|entry| entry.id)
    };
    if let Some(id) = last.or_else(first) {
        let chat = uuid::Uuid::new_v4();
        show_sandbox(app, &format!("/chat?sandbox={id}&shellChat={chat}"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn this_computer_draws_the_screens_strip_on_intentic_os_alone() {
        assert!(stands_for("home", true));
        assert!(!stands_for("home", false), "it has a browser of its own");
        for label in ["browser-1", "files-1", "workspace"] {
            assert!(!stands_for(label, true), "{label}");
        }
    }
}
