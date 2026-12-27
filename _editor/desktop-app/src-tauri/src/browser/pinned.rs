//! THE SANDBOXES THE PERSON PINNED, ON EVERY COMPUTER THEY SIGN IN ON (2026-12-25). A sandbox's tab held at the strip's start,
//! or its tile on a new tab, is a choice of the person's and not of this computer's: it goes to their account as any
//! preference does (windows/prefs.rs, the web's accountPreferences.ts), and comes from there. So the screen of a computer
//! they sign in on for the first time has their sandbox on its strip before they look for it, and a new tab has the apps of
//! it (pinned_apps.rs).
//!
//! On that screen (screen.rs) each has a tab from the start, the first of them with its page up: a page of the editor's is
//! what tells the app who is signed in, how the sandboxes stand and what runs in them. Another window of the browser's pins
//! the ones that are open in it. Closing such a tab lets go of nothing: the sandbox opened again is pinned again.
//!
//! The sandbox a computer came with (own_sandbox.rs) stands there with them, on that computer alone: it is no choice of the
//! person's, and is never written among theirs.

use super::editor::{address_of, has_them, label as page_label, retell, roster};
use super::tabs::{Drawn, Tab, Tabs};
use super::{ask, pinned_apps, screen, view, Ask, Browser, Host};
use crate::setup_link::{is_sandbox_id, Roster};
use crate::state::AppState;
use crate::windows::prefs;
use std::sync::{Mutex, PoisonError};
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

/// Those, and the computer's own once it is there: the sandboxes that stand on this computer's strips.
pub(super) fn standing(app: &AppHandle) -> Vec<String> {
    and_own(app, ids(app))
}

fn and_own(app: &AppHandle, mut ids: Vec<String>) -> Vec<String> {
    let own = crate::own_sandbox::own(app).filter(|own| own.making.is_none());
    if let Some(own) = own.filter(|own| !ids.contains(&own.id)) {
        ids.push(own.id);
    }
    ids
}

/// The person pinned `sandbox`, or let it go. What is so already is no choice: letting go of a tab the computer's own stands
/// in says nothing of theirs.
pub(super) fn keep(app: &AppHandle, sandbox: &str, pinned: bool) {
    let ids = ids(app);
    if ids.iter().any(|id| id == sandbox) != pinned {
        prefs::choose(app, KEY, with(&ids, sandbox, pinned));
    }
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
        .map(|ids| and_own(app, ids))
    else {
        return;
    };
    let was = was.map(ids_of).unwrap_or_default();
    mark_all(app, &was, &is);
    pinned_apps::keep_only(app, &is);
    if let Some(screen) = screen::label() {
        let new: Vec<String> = is.into_iter().filter(|id| !was.contains(id)).collect();
        stand(app, &screen, &new);
    }
    retell(app);
}

/// [`mark`] on every strip.
fn mark_all(app: &AppHandle, was: &[String], is: &[String]) {
    for label in with_strip(app) {
        let is_moved = app
            .state::<Browser>()
            .hosts()
            .get_mut(&label)
            .is_some_and(|host| mark(&mut host.tabs, was, is));
        if is_moved {
            super::changed(app, &label);
        }
    }
}

/// Every window of the browser's with a strip the person's sandboxes are on.
fn with_strip(app: &AppHandle) -> Vec<String> {
    let browser = app.state::<Browser>();
    let hosts = browser.hosts();
    let strips = hosts.iter().filter(|(label, host)| has_them(label, host));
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
    let (roster, base) = (roster(app), app.state::<AppState>().app_url());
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

/// The pinned sandboxes each have a tab on the strip of window `label` where that is the screen's.
pub(super) fn all_stand(app: &AppHandle, label: &str) {
    if screen::label().as_deref() == Some(label) {
        stand(app, label, &standing(app));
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
    if let Some(account) = app.state::<AppState>().roster().account {
        is_other(&account.email);
    }
    let sandboxes = standing(app);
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

/* THE COMPUTER'S OWN (own_sandbox.rs). */

/// It is being made for somebody who just signed in and has no other: the page they did it on has nothing to show them, and
/// a new tab says how far it is.
pub(super) fn own_coming(app: &AppHandle) {
    leads_to_new_tab(app, is_on_none);
}

/// Who the screen last had signed in, as long as the app runs.
static LAST: Mutex<Option<String>> = Mutex::new(None);

/// `email` is who is signed in now. Whether that is somebody else than the last.
fn is_other(email: &str) -> bool {
    let mut last = LAST.lock().unwrap_or_else(PoisonError::into_inner);
    last.replace(email.to_lowercase()).as_deref() != Some(&email.to_lowercase())
}

/// `email` is signed in. Somebody who signs in at the screen begins on a new tab, with what they can open, and the page they
/// did it on goes on behind it. Whoever was asked to sign in once more goes on where they were.
pub(crate) fn signed_in(app: &AppHandle, email: &str) {
    if app.try_state::<Browser>().is_some() && is_other(email) {
        leads_to_new_tab(app, |tab| tab.drawn == Some(Drawn::Editor));
    }
}

/// The screen goes from the page in front to a new tab, its address bar with the keyboard, where that page is one to leave.
fn leads_to_new_tab(app: &AppHandle, leaves: impl Fn(&Tab) -> bool) {
    let Some(screen) = screen::label() else {
        return;
    };
    let browser = app.state::<Browser>();
    let is_moved = browser.hosts().get_mut(&screen).is_some_and(|host| {
        let is_moved = to_new_tab(&mut host.tabs, leaves, || browser.id());
        if is_moved {
            host.stage.turned();
        }
        is_moved
    });
    if is_moved {
        super::changed(app, &screen);
        ask(app, &screen, Ask::Address);
    }
}

/// From a page of the editor's that is one to leave, to a new tab. Pure.
fn to_new_tab(tabs: &mut Tabs, leaves: impl Fn(&Tab) -> bool, id: impl FnOnce() -> u32) -> bool {
    let front = tabs.active().and_then(|id| tabs.get(id));
    if !front.is_some_and(leaves) {
        return false;
    }
    match tabs
        .list()
        .iter()
        .find(|tab| tab.is_new())
        .map(|tab| tab.id)
    {
        Some(new) => tabs.select(new),
        None => {
            tabs.open(Tab::new(id(), ""));
            true
        }
    }
}

fn is_on_none(tab: &Tab) -> bool {
    tab.drawn == Some(Drawn::Editor) && tab.sandbox.is_none()
}

/// It is there: its tab stands on the screen. Where that has a page of the editor's on no sandbox, which a first sign-in
/// leaves, it is that one's.
pub(super) fn own_made(app: &AppHandle) {
    let own = crate::own_sandbox::own(app).filter(|own| own.making.is_none());
    let Some((own, screen)) = own.zip(screen::label()) else {
        return;
    };
    let is_only = roster(app).sandboxes.len() == 1;
    let browser = app.state::<Browser>();
    let taken = browser.hosts().get_mut(&screen).and_then(|host| {
        let has_tab = host.tabs.editor_on(Some(&own.id)).is_some();
        let free = host.tabs.editor_on(None).filter(|_| is_only && !has_tab)?;
        let id = free.id;
        host.tabs.get_mut(id)?.sandbox = Some(own.id.clone());
        Some(id)
    });
    if let Some(page) = taken.and_then(|id| view::of(app, &page_label(id))) {
        let address = address_of(&app.state::<AppState>().app_url(), &own.id);
        // Loaded and not told: the list it has is from before there was one.
        if let Ok(address) = address.parse() {
            page.navigate(address);
        }
    }
    stand(app, &screen, &[own.id]);
}

/// The account's list, which was `before`. A pinned sandbox that is new on it has its tab on the screen now, and the tab of
/// one that was removed is a tab like any other, since its page is on another sandbox by then. The person's choice stays as
/// it is: brought back, that sandbox is pinned again.
pub(crate) fn listed(app: &AppHandle, before: &Roster) {
    if app.try_state::<Browser>().is_none() {
        return;
    }
    let gone = gone(before, &app.state::<AppState>().roster());
    if !gone.is_empty() {
        mark_all(app, &gone, &[]);
    }
    let Some(screen) = screen::label() else {
        return;
    };
    let mut new = standing(app);
    new.retain(|id| !lists(before, id));
    stand(app, &screen, &new);
}

/// The sandboxes the same account had `before` and has no more. Pure.
fn gone(before: &Roster, now: &Roster) -> Vec<String> {
    let who = |roster: &Roster| roster.account.as_ref().map(|account| account.email.clone());
    if who(now).is_none() || who(before) != who(now) {
        return Vec::new();
    }
    let all = before.sandboxes.iter().map(|entry| &entry.id);
    all.filter(|id| !lists(now, id)).cloned().collect()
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
    fn a_sandbox_that_was_removed_lets_go_of_its_tab_and_a_sign_out_of_none() {
        let list = |email: Option<&str>, ids: &[&str]| -> Roster {
            serde_json::from_value(serde_json::json!({
                "account": email.map(|email| serde_json::json!({ "email": email })),
                "sandboxes": ids
                    .iter()
                    .map(|id| serde_json::json!({ "id": id, "name": id, "place": "device", "shared": false }))
                    .collect::<Vec<_>>(),
            }))
            .unwrap()
        };
        let before = list(Some("me@a.test"), &["a", "b"]);
        assert_eq!(gone(&before, &list(Some("me@a.test"), &["a"])), all(&["b"]));
        assert_eq!(gone(&before, &before), all(&[]));
        assert_eq!(gone(&before, &list(None, &[])), all(&[]));
        assert_eq!(gone(&before, &list(Some("other@a.test"), &["c"])), all(&[]));

        let mut tabs = Tabs::default();
        tabs.open(on(1, "a"));
        tabs.open(on(2, "b"));
        assert!(mark(&mut tabs, &[], &all(&["a", "b"])));
        assert!(mark(&mut tabs, &all(&["b"]), &[]));
        let pinned = |id: u32| tabs.get(id).is_some_and(|tab| tab.pinned);
        assert_eq!((pinned(1), pinned(2)), (true, false));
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

    #[test]
    fn a_first_sign_in_leads_to_a_new_tab_and_not_from_a_sandbox() {
        let mut tabs = Tabs::default();
        let login = Tab::drawn(1, "https://app.test/login", Drawn::Editor, None);
        tabs.open(login.clone());
        assert!(to_new_tab(&mut tabs, is_on_none, || 2));
        assert_eq!(tabs.active(), Some(2));
        assert!(!to_new_tab(&mut tabs, is_on_none, || unreachable!(
            "it is on one"
        )));
        tabs.select(1);
        assert!(to_new_tab(&mut tabs, is_on_none, || unreachable!(
            "there is one"
        )));
        assert_eq!(tabs.active(), Some(2));
        tabs.open(on(3, "a"));
        assert!(!to_new_tab(&mut tabs, is_on_none, || unreachable!(
            "it is at work"
        )));
        // Somebody else who signs in on it starts on a new tab all the same.
        let any = |tab: &Tab| tab.drawn == Some(Drawn::Editor);
        assert!(to_new_tab(&mut tabs, any, || unreachable!("there is one")));
        assert_eq!((tabs.active(), tabs.list().len()), (Some(2), 3));
    }

    #[test]
    fn whoever_signs_in_again_is_no_other() {
        assert!(is_other("Ann@a.test"));
        assert!(!is_other("ann@a.test"));
        assert!(is_other("bob@a.test"));
    }
}
