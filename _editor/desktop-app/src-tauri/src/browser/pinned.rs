//! THE SANDBOXES THE PERSON PINNED, ON EVERY COMPUTER THEY SIGN IN ON (2026-12-25). A sandbox's tab held at the strip's start,
//! or its tile on a new tab, is a choice of the person's and not of this computer's: it goes to their account as any
//! preference does (windows/prefs.rs, the web's accountPreferences.ts), and comes from there. So the screen of a computer
//! they sign in on for the first time has their sandbox on its strip before they look for it, and a new tab has the apps of
//! it (pinned_apps.rs).
//!
//! On that screen (screen.rs) each has a tab from the start, the first of them with its page up: a page of the editor's is
//! what tells the app who is signed in, how the sandboxes stand and what runs in them. Another window of the browser's pins
//! the ones that are open in it. Closing such a tab lets go of nothing: the sandbox opened again is pinned again.

use super::editor::{address_of, has_them, retell};
use super::tabs::{Drawn, Tab, Tabs};
use super::{pinned_apps, screen, Browser, Host};
use crate::setup_link::{is_sandbox_id, Roster};
use crate::state::AppState;
use crate::windows::prefs;
use tauri::{AppHandle, Manager};

/// The preference that names them (the web's accountPreferenceKeys.ts): the ids in the order they were pinned, a dot between
/// each, or [`NONE`]. Not set for a person who never pinned one.
pub(crate) const KEY: &str = "ui-pinned-sandboxes";
const NONE: &str = "none";

/// The sandboxes `value` names. Pure.
fn ids_of(value: &str) -> Vec<String> {
    let named = value.split('.');
    let ids = named.filter(|id| *id != NONE && is_sandbox_id(id));
    ids.map(str::to_string).collect()
}

/// What is kept once `sandbox` is one of `ids`, or no longer; as it was where there is no room for another. Pure.
fn with(ids: &[String], sandbox: &str, pinned: bool) -> String {
    let mut next: Vec<&str> = ids.iter().map(String::as_str).collect();
    if !pinned {
        next.retain(|id| *id != sandbox);
    } else if !next.contains(&sandbox) {
        next.push(sandbox);
        if next.join(".").len() > prefs::VALUE_MAX {
            next.pop();
        }
    }
    if next.is_empty() {
        NONE.to_string()
    } else {
        next.join(".")
    }
}

/// The person's pinned sandboxes, the one pinned first being the first.
pub(super) fn ids(app: &AppHandle) -> Vec<String> {
    prefs::value(app, KEY)
        .as_deref()
        .map(ids_of)
        .unwrap_or_default()
}

/// The person pinned `sandbox`, or let it go.
pub(super) fn keep(app: &AppHandle, sandbox: &str, pinned: bool) {
    prefs::choose(app, KEY, with(&ids(app), sandbox, pinned));
}

/// The same on a new tab of window `label`, on whose strip it is from then on.
pub(super) fn press(app: &AppHandle, label: &str, sandbox: &str, pinned: bool) {
    if !is_sandbox_id(sandbox) || !with_strip(app).iter().any(|strip| strip == label) {
        return;
    }
    keep(app, sandbox, pinned);
    if pinned {
        stand(app, label, &[sandbox.to_string()]);
    }
}

/// The choice is another than it was: made here, or on another computer and told by the account's page. A page that says
/// nobody made one (nobody is signed in) leaves the strips as they are.
pub(crate) fn changed(app: &AppHandle, was: Option<&str>, is: Option<&str>) {
    let Some(is) = is
        .map(ids_of)
        .filter(|_| app.try_state::<Browser>().is_some())
    else {
        return;
    };
    let was = was.map(ids_of).unwrap_or_default();
    for label in with_strip(app) {
        let is_moved = app
            .state::<Browser>()
            .hosts()
            .get_mut(&label)
            .is_some_and(|host| mark(&mut host.tabs, &was, &is));
        if is_moved {
            super::changed(app, &label);
        }
    }
    pinned_apps::keep_only(app, &is);
    if let Some(screen) = screen::label() {
        let new: Vec<String> = is.into_iter().filter(|id| !was.contains(id)).collect();
        stand(app, &screen, &new);
    }
    retell(app);
}

/// Every window of the browser's with a strip the person's sandboxes are on.
fn with_strip(app: &AppHandle) -> Vec<String> {
    let browser = app.state::<Browser>();
    let hosts = browser.hosts();
    let strips = hosts
        .iter()
        .filter(|(label, host)| has_them(label, host) && host.out.is_none());
    strips.map(|(label, _)| label.clone()).collect()
}

/// Pins the tabs of the sandboxes in `is`, and lets go of those only `was` has. Whether that moved any. Pure.
fn mark(tabs: &mut Tabs, was: &[String], is: &[String]) -> bool {
    let gone = was.iter().filter(|id| !is.contains(id));
    let each = gone
        .map(|id| (id, false))
        .chain(is.iter().map(|id| (id, true)));
    let mut is_moved = false;
    for (sandbox, pinned) in each {
        let tab = tabs.editor_on(Some(sandbox));
        if let Some(id) = tab.filter(|tab| tab.pinned != pinned).map(|tab| tab.id) {
            tabs.pin(id, pinned);
            is_moved = true;
        }
    }
    is_moved
}

/// Each of `sandboxes` that the account lists has a tab on the strip of window `label`, pinned, behind what is in front.
fn stand(app: &AppHandle, label: &str, sandboxes: &[String]) {
    let state = app.state::<AppState>();
    let (roster, base) = (state.roster(), state.app_url());
    let browser = app.state::<Browser>();
    let mut is_moved = false;
    if let Some(host) = browser.hosts().get_mut(label) {
        for sandbox in sandboxes.iter().filter(|id| lists(&roster, id)) {
            is_moved |= stand_in(host, sandbox, || {
                let url = address_of(&base, sandbox);
                Tab::drawn(browser.id(), &url, Drawn::Editor, Some(sandbox.clone()))
            });
        }
    }
    if is_moved {
        super::changed(app, label);
    }
}

/// `sandbox` has a tab there, pinned: `made` where it had none. Whether that is news. Pure.
fn stand_in(host: &mut Host, sandbox: &str, made: impl FnOnce() -> Tab) -> bool {
    if host.tabs.editor_on(Some(sandbox)).is_none() {
        host.tabs.open_behind(made());
    }
    mark(&mut host.tabs, &[], &[sandbox.to_string()])
}

fn lists(roster: &Roster, sandbox: &str) -> bool {
    roster.sandboxes.iter().any(|entry| entry.id == sandbox)
}

/// The screen's window `label` is made, its tabs as the last run left them.
pub(super) fn begins(app: &AppHandle, label: &str) {
    let sandboxes = ids(app);
    stand(app, label, &sandboxes);
    let browser = app.state::<Browser>();
    let mut hosts = browser.hosts();
    let tabs = hosts.get_mut(label).map(|host| &mut host.tabs);
    let Some((tabs, first)) = tabs.zip(sandboxes.first()) else {
        return;
    };
    let id = tabs.editor_on(Some(first)).map(|tab| tab.id);
    if let Some(tab) = id.and_then(|id| tabs.get_mut(id)) {
        tab.asleep = false;
    }
}

/// The account's list, which was `before`: a pinned sandbox that is new on it has its tab on the screen now.
pub(crate) fn listed(app: &AppHandle, before: &Roster) {
    let Some(screen) = screen::label() else {
        return;
    };
    let mut new = ids(app);
    new.retain(|id| !lists(before, id));
    stand(app, &screen, &new);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn all(ids: &[&str]) -> Vec<String> {
        ids.iter().map(ToString::to_string).collect()
    }

    fn on(id: u32, sandbox: &str) -> Tab {
        let sandbox = Some(sandbox.to_string());
        Tab::drawn(id, "https://app.test/", Drawn::Editor, sandbox)
    }

    #[test]
    fn what_is_kept_names_them_in_the_order_they_were_pinned() {
        assert_eq!(with(&[], "a", true), "a");
        assert_eq!(with(&all(&["a"]), "b_2-x", true), "a.b_2-x");
        assert_eq!(with(&all(&["a", "b"]), "a", true), "a.b", "pinned already");
        assert_eq!(with(&all(&["a", "b"]), "a", false), "b");
        assert_eq!(with(&all(&["a"]), "a", false), "none", "a choice of none");
        assert_eq!(ids_of("a.b_2-x"), all(&["a", "b_2-x"]));
        assert_eq!(ids_of("none"), all(&[]));
        assert_eq!(ids_of("a..b/c"), all(&["a"]));
        // As many as the account keeps, and the ones there stay.
        let long: Vec<String> = (0..8).map(|n| format!("{n}{}", "x".repeat(62))).collect();
        assert_eq!(long.join(".").len(), 511);
        assert_eq!(with(&long, "y", true), long.join("."));
    }

    #[test]
    fn a_choice_made_elsewhere_moves_the_tabs_there_are() {
        let mut tabs = Tabs::default();
        for (id, sandbox) in [(1, "a"), (2, "b"), (3, "c")] {
            tabs.open(on(id, sandbox));
        }
        assert!(mark(&mut tabs, &[], &all(&["b"])));
        let pinned = |tabs: &Tabs| -> Vec<(u32, bool)> {
            tabs.list().iter().map(|tab| (tab.id, tab.pinned)).collect()
        };
        assert_eq!(pinned(&tabs), vec![(2, true), (1, false), (3, false)]);
        assert!(!mark(&mut tabs, &all(&["b"]), &all(&["b", "elsewhere"])));
        assert!(mark(&mut tabs, &all(&["b"]), &all(&["c"])));
        assert_eq!(pinned(&tabs), vec![(3, true), (2, false), (1, false)]);
        assert_eq!(tabs.active(), Some(3), "what is in front stays there");
    }

    #[test]
    fn a_pinned_sandbox_has_one_tab_and_it_is_behind_what_is_in_front() {
        let mut host = Host::default();
        host.tabs.open(Tab::new(1, ""));
        assert!(stand_in(&mut host, "a", || on(2, "a")));
        assert_eq!(host.tabs.active(), Some(1));
        let first = &host.tabs.list()[0];
        assert_eq!((first.id, first.pinned), (2, true));
        assert!(!stand_in(&mut host, "a", || unreachable!("it has one")));
    }
}
