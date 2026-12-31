//! A TAB TO ANOTHER STRIP (2026-12-26). A tab is on one strip and no other: dragged off a window, or by its menu, it goes to
//! the strip of another of the browser's windows, of another monitor's on Intentic OS's screen, or to a window made for it,
//! and leaves the one it was on. Its page goes with it as it stands: the webview is moved to the new window, never loaded
//! again.
//!
//! (Until then it was taken out to a window with no strip, and its place on the old one stayed, marked: a press there raised
//! that window, where every other tab's changes the page.)

use super::tabs::Tab;
use super::view::{self, Stood};
use super::{apart, changed, editor, screen, tell, Act, Browser, Host, WINDOW};
use crate::windows::bounds::Frame;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, PoisonError};
use tauri::{AppHandle, Manager, WindowEvent};

/// Where the pointer is over a strip's page, in that page's own pixels, of which it is `viewport` wide: outside of it too,
/// while a button held keeps the pointer that page's.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct Pointer {
    pub x: f64,
    pub y: f64,
    pub viewport: f64,
}

/// Another strip a tab can go to, as the menu of one names it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Other {
    id: String,
    name: String,
    /// It is a monitor's, called as that is.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    monitor: bool,
}

fn is_private(hosts: &HashMap<String, Host>, label: &str) -> Option<bool> {
    hosts.get(label).map(|host| host.private.is_some())
}

/// The browser's other windows with what window `label` may trade tabs with: a private window's go to private ones alone,
/// and the others' to the others.
fn others<'a>(hosts: &'a HashMap<String, Host>, label: &str) -> Vec<(&'a String, &'a Host)> {
    let private = is_private(hosts, label);
    let mut others: Vec<(&String, &Host)> = hosts
        .iter()
        .filter(|(other, host)| {
            *other != label && other.starts_with(WINDOW) && Some(host.private.is_some()) == private
        })
        .collect();
    // In the order they were opened: labels count up.
    others.sort_by_key(|(other, _)| (other.len(), other.as_str()));
    others
}

/// The tabs on the strips of the browser's other windows, each with its strip: what window `label` can go to beside its own.
pub(super) fn elsewhere(hosts: &HashMap<String, Host>, label: &str) -> Vec<(String, Tab)> {
    others(hosts, label)
        .into_iter()
        .flat_map(|(other, host)| host.tabs.list().iter().map(move |tab| (other, tab)))
        .filter(|(_, tab)| !tab.url.is_empty())
        .map(|(other, tab)| (other.clone(), tab.clone()))
        .collect()
}

/// The strips a tab of window `label` can go to: a monitor's by the name of that, a window's by what is in front in it.
pub(super) fn strips(app: &AppHandle, hosts: &HashMap<String, Host>, label: &str) -> Vec<Other> {
    if !label.starts_with(WINDOW) {
        return Vec::new();
    }
    let named = |(id, host): (&String, &Host)| {
        let monitor = screen::monitor_of(id);
        let front = host.tab().and_then(|front| host.tabs.get(front));
        let called = || {
            let front = front?;
            let sandbox = front.sandbox.as_deref().filter(|id| front.is_sandbox(id));
            let sandbox = sandbox.and_then(|id| editor::name_of(app, id));
            sandbox.or_else(|| front.title.clone())
        };
        Other {
            id: id.clone(),
            monitor: monitor.is_some(),
            name: monitor.or_else(called).unwrap_or_default(),
        }
    };
    others(hosts, label).into_iter().map(named).collect()
}

/* ON ITS WAY. */

/// A tab that is dragged off its strip and over another one, which shows it where it would come to stand: the window it is
/// from knows nothing of what lies past its own edges, and nothing of its is drawn there.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Carried {
    from: String,
    id: u32,
    over: String,
}

static CARRIED: Mutex<Option<Carried>> = Mutex::new(None);

fn carried() -> MutexGuard<'static, Option<Carried>> {
    CARRIED.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The strip what is under the pointer has, which window `from` has `at` this place of its page: a monitor's, or a window's.
fn strip_under(app: &AppHandle, from: &str, strip: &Stood, at: Pointer) -> Option<String> {
    crate::seams::screen()
        .strip_at(app, from, (at.x, at.y))
        .or_else(|| under(app, from, on_screens(strip, at)))
}

/// The pointer has tab `id` of window `from` `at` this place, or no longer anywhere past that window's edges.
pub(super) fn carry(app: &AppHandle, from: &str, id: u32, at: Option<Pointer>) {
    let over = at.and_then(|at| strip_under(app, from, &view::stood(app, from)?, at));
    let now = over.map(|over| Carried {
        from: from.to_string(),
        id,
        over,
    });
    let before = std::mem::replace(&mut *carried(), now.clone());
    if before == now {
        return;
    }
    for strip in [before, now].into_iter().flatten() {
        tell(app, &strip.over);
    }
}

/// What is about to come to the strip of window `label`, were it let go now.
pub(super) fn arriving(hosts: &HashMap<String, Host>, label: &str) -> Option<Tab> {
    let carried = carried().clone().filter(|carried| carried.over == label)?;
    if is_private(hosts, &carried.from) != is_private(hosts, label) {
        return None;
    }
    let tab = hosts.get(&carried.from)?.tabs.get(carried.id)?;
    // By itself, whatever it stands beside where it is.
    Some(Tab {
        split: None,
        pinned: false,
        ..tab.clone()
    })
}

/* THERE. */

/// Tab `id` of window `from` to the strip of `window`, or to what is under the pointer that let go of it `at` this place of
/// the page; to a window of its own with neither, or where nothing of the browser's is there.
pub(super) fn to_window(
    app: &AppHandle,
    from: &str,
    id: u32,
    window: Option<String>,
    at: Option<Pointer>,
) {
    let shown = carried().take();
    let Some(strip) = view::stood(app, from) else {
        return;
    };
    let there = window.or_else(|| strip_under(app, from, &strip, at?));
    if let Some(shown) = shown.filter(|shown| there.as_ref() != Some(&shown.over)) {
        tell(app, &shown.over);
    }
    if let Some(there) = there {
        return go(app, from, &there, id);
    }
    // Intentic OS's screen has a strip for each monitor, and no window beside them.
    let alone = {
        let browser = app.state::<Browser>();
        let hosts = browser.hosts();
        hosts
            .get(from)
            .is_none_or(|host| host.tabs.list().len() < 2)
    };
    if screen::is(from) || alone {
        return;
    }
    let corner = at.map(|at| on_screens(&strip, at));
    let frame = beside(&strip, corner);
    let label = {
        let browser = app.state::<Browser>();
        let label = format!("{WINDOW}{}", browser.id());
        let mut hosts = browser.hosts();
        let Some(home) = hosts.get(from) else {
            return;
        };
        let host = Host {
            private: home.private.clone(),
            ..Host::default()
        };
        hosts.insert(label.clone(), host);
        label
    };
    let from = from.to_string();
    super::build_host(app, label, Some(frame), move |app, label| {
        if !hand_over(app, &from, label, id) {
            app.state::<Browser>().hosts().remove(label);
            return view::destroy(app, label);
        }
        changed(app, &from);
        changed(app, label);
        view::reveal(app, label);
    });
}

/// Tab `id` of window `from` to the end of the strip of `to`, which comes to the front with it.
pub(super) fn go(app: &AppHandle, from: &str, to: &str, id: u32) {
    if from == to || !hand_over(app, from, to, id) {
        return;
    }
    changed(app, to);
    raise(app, to);
    let emptied = {
        let browser = app.state::<Browser>();
        let mut hosts = browser.hosts();
        let is_empty = hosts.get(from).is_some_and(|host| host.tab().is_none());
        if is_empty {
            hosts.remove(from);
        }
        is_empty
    };
    if !emptied {
        return changed(app, from);
    }
    // Emptied by the drawing just asked for, on the thread both run on.
    let (handle, from) = (app.clone(), from.to_string());
    let _ = app.run_on_main_thread(move || view::destroy(&handle, &from));
}

/// Tab `id` off the strip of window `from` and on that of `to`, whose page draws it from now on. Whether it was there to
/// take: a private window's goes to private ones alone.
fn hand_over(app: &AppHandle, from: &str, to: &str, id: u32) -> bool {
    let browser = app.state::<Browser>();
    let mut hosts = browser.hosts();
    if is_private(&hosts, from) != is_private(&hosts, to) || !hosts.contains_key(to) {
        return false;
    }
    let Some(home) = hosts.get_mut(from) else {
        return false;
    };
    let Some(tab) = home.tabs.take(id) else {
        return false;
    };
    let was_typed = home.typed.remove(&id);
    let drawn = home.stage.shows(id);
    home.stage.left(id);
    // There is always something on the screen.
    if home.tab().is_none() && screen::stays(from) {
        home.tabs.open(Tab::new(browser.id(), ""));
    }
    home.stage.turned();
    let Some(host) = hosts.get_mut(to) else {
        return false;
    };
    host.tabs.arrive(tab, None);
    if was_typed {
        host.typed.insert(id);
    }
    if drawn {
        host.stage.arrived(id, &host.front());
    } else {
        host.stage.turned();
    }
    true
}

/// A place of the strip's page in the screens' own pixels.
fn on_screens(strip: &Stood, at: Pointer) -> (i32, i32) {
    let scale = if at.viewport > 0.0 {
        f64::from(strip.size.0) / at.viewport
    } else {
        1.0
    };
    (
        strip.inner.0 + (at.x * scale).round() as i32,
        strip.inner.1 + (at.y * scale).round() as i32,
    )
}

/// Pure.
fn is_over(stood: &Stood, at: (i32, i32)) -> bool {
    let within = |at: i32, from: i32, size: u32| {
        (i64::from(from)..i64::from(from) + i64::from(size)).contains(&i64::from(at))
    };
    within(at.0, stood.inner.0, stood.size.0) && within(at.1, stood.inner.1, stood.size.1)
}

/// The window of the browser's on screen there that window `from` may trade tabs with, the newest where several are. On a
/// desktop that does not say where a window is (Wayland) none is.
fn under(app: &AppHandle, from: &str, at: (i32, i32)) -> Option<String> {
    let others: Vec<String> = {
        let browser = app.state::<Browser>();
        let hosts = browser.hosts();
        let others = others(&hosts, from).into_iter().rev();
        others.map(|(label, _)| label.clone()).collect()
    };
    others.into_iter().find(|label| {
        let is_seen = view::sight(app, label).is_some_and(|sight| sight.seen);
        is_seen && view::stood(app, label).is_some_and(|stood| is_over(&stood, at))
    })
}

/// A frame as large as the strip's own window, a little off it, or with its bar under the pointer that let go of the tab.
fn beside(strip: &Stood, at: Option<(i32, i32)>) -> Frame {
    let off = (40.0 * strip.scale).round() as i32;
    let (x, y) = at.map_or((strip.corner.0 + off, strip.corner.1 + off), |(x, y)| {
        (x - 3 * off, y - off / 2)
    });
    Frame {
        x,
        y,
        width: strip.size.0,
        height: strip.size.1,
    }
}

/* WHAT IS ASKED OF ONE. */

/// Window `label` in front of the others, with the keyboard.
pub(super) fn raise(app: &AppHandle, label: &str) {
    let label = label.to_string();
    apart(app, move |app| {
        // Where nothing but the compositor gives a window the keyboard.
        if screen::is(&label) {
            crate::seams::screen().to_strip(app, &label);
        } else {
            view::raise(app, &label);
        }
        super::focus_drawn(app, &label);
    });
}

/// The window `act` is done in, asked for in window `label`: that one; or, of a tab on another window's strip, that one,
/// which comes to the front. So is a sandbox that is open on another monitor of Intentic OS's screen: it is in one tab, which
/// comes over from there only where it is asked for beside another of this one.
pub(super) fn done_in(app: &AppHandle, label: &str, act: &Act) -> Option<String> {
    let (there, comes) = {
        let browser = app.state::<Browser>();
        let hosts = browser.hosts();
        let Some(host) = hosts.get(label) else {
            return Some(label.to_string());
        };
        match act {
            Act::Select { id } | Act::LookAt { id } if host.tabs.get(*id).is_none() => {
                let mut there = elsewhere(&hosts, label).into_iter();
                (there.find(|(_, tab)| tab.id == *id)?.0, None)
            }
            Act::Sandbox { path, beside }
                if screen::is(label) && editor::tab_on(&host.tabs, path).is_none() =>
            {
                let mut others = others(&hosts, label).into_iter();
                let there = others.find_map(|(other, held)| {
                    Some((other.clone(), editor::tab_on(&held.tabs, path)?.id))
                });
                let Some((other, id)) = there else {
                    return Some(label.to_string());
                };
                (other, beside.map(|_| id))
            }
            _ => return Some(label.to_string()),
        }
    };
    if let Some(id) = comes {
        if hand_over(app, &there, label, id) {
            changed(app, &there);
        }
        return Some(label.to_string());
    }
    raise(app, &there);
    Some(there)
}

/// What happens to a host's window.
pub(super) fn heard(app: &AppHandle, label: &str, event: &WindowEvent) {
    if screen::is(label) && matches!(event, WindowEvent::Resized(_)) {
        crate::seams::screen().resized(app);
        // What stands in its tabs is laid by the size it has (programs.rs).
        super::draw(app, label);
    }
}

#[cfg(test)]
mod tests {
    use super::super::Permissions;
    use super::*;

    fn window(ids: &[u32], private: bool) -> Host {
        let mut host = Host {
            private: private.then(Permissions::default),
            ..Host::default()
        };
        for id in ids {
            host.tabs
                .open(Tab::new(*id, &format!("https://{id}.test/")));
        }
        host
    }

    #[test]
    fn a_window_is_offered_the_tabs_of_the_others_and_never_a_private_ones() {
        let mut hosts = HashMap::from([
            ("browser-1".to_string(), window(&[1, 2], false)),
            ("browser-10".to_string(), window(&[10], false)),
            ("browser-20".to_string(), window(&[20], true)),
            ("browser-30".to_string(), window(&[30], true)),
            ("home".to_string(), window(&[40], false)),
        ]);
        hosts
            .get_mut("browser-10")
            .unwrap()
            .tabs
            .open(Tab::new(11, ""));
        let ids = |label: &str| -> Vec<u32> {
            let there = elsewhere(&hosts, label);
            there.iter().map(|(_, tab)| tab.id).collect()
        };
        assert_eq!(ids("browser-1"), [10]);
        assert_eq!(ids("browser-10"), [1, 2]);
        assert_eq!(ids("browser-20"), [30]);
        assert_eq!(ids("home"), [1, 2, 10]);
        assert_eq!(ids("browser-99"), Vec::<u32>::new());
    }

    const STRIP: Stood = Stood {
        corner: (90, 40),
        inner: (100, 50),
        size: (2000, 1200),
        scale: 2.0,
    };

    #[test]
    fn a_tab_let_go_of_outside_its_window_is_where_the_pointer_was() {
        let at = Pointer {
            x: 1100.0,
            y: -20.0,
            viewport: 1000.0,
        };
        let at = on_screens(&STRIP, at);
        assert_eq!(at, (2300, 10));
        assert!(!is_over(&STRIP, at));
        assert!(is_over(&STRIP, (100, 50)) && is_over(&STRIP, (2099, 1249)));
        assert!(!is_over(&STRIP, (2100, 60)));
        let frame = beside(&STRIP, Some(at));
        assert_eq!((frame.x, frame.y, frame.width), (2060, -30, 2000));
        assert_eq!(beside(&STRIP, None).x, 170);
    }
}
