//! TABS AND SANDBOXES IN WINDOWS OF THEIR OWN (2026-12-24). A tab is taken out of the strip by hand, by its menu or by its
//! button, and its page goes with it as it stands: the webview is moved to the new window, never loaded again. The strip
//! keeps its place, drawn as out, where a press brings its window to the front and where it goes back to.
//!
//! Such a window is a host like any other (browser.rs) with one thing in it: a tab, which its strip mirrors
//! ([`Tabs::mirror`]), or the editor on one sandbox, whose tile every strip has anyway. What is asked for there that needs
//! a strip (a new tab, a link out of the page) is done on the strip it belongs to. A strip that closes leaves its windows
//! be, and the next one takes them on; the last of them put back where there is none becomes the browser's window itself.

use super::afloat;
use super::editor::{self, Editor};
pub use super::session::Frame;
use super::stage::Place;
use super::tabs::{Own, Tab};
use super::view::{self, Stood, View};
use super::{apart, changed, save_soon, screen, tell, Act, Browser, Host, WINDOW};
use crate::windows::local_pages::DRAWS_WITHIN;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use tauri::{AppHandle, Manager, WindowEvent};

/// How high the bar is that such a window draws over its page (the web's local/browser/OwnBar.vue): where the page goes
/// before the window's own page has laid itself out and said so.
const BAR: f64 = 40.0;

/// The least such a window is drawn at, in its own pixels.
pub const LEAST: (f64, f64) = (420.0, 280.0);

/// What such a window is to the strip it came from.
#[derive(Debug, Clone)]
pub(super) struct Out {
    /// The host whose strip it stands on; none while there is none.
    pub home: Option<String>,
    /// The tab in it, by the id it has on that strip too; none where a sandbox is.
    pub tab: Option<u32>,
    pub frame: Frame,
    /// It has the keyboard.
    pub front: bool,
    /// Let go of over the strip before its window was up: it goes back as soon as it is there.
    pub back: Option<Back>,
}

/// A way back to a strip: the place there, or the one it had.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Back {
    to: Option<usize>,
}

/// A sandbox in a window of its own, as every strip is told of it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(super) struct Away {
    pub sandbox: String,
    pub front: bool,
}

/// What is taken out, or put back.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Thing {
    Tab(u32),
    Sandbox(String),
}

/// Where the pointer is over a strip's page, in that page's own pixels, of which it is `viewport` wide: outside of it too,
/// while a button held keeps the pointer that page's.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct Pointer {
    pub x: f64,
    pub y: f64,
    pub viewport: f64,
}

/// A window on its way under the pointer that took its tab out.
#[derive(Debug)]
pub(super) struct Carried {
    /// Its window, up or not yet.
    label: String,
    home: String,
    /// Where in the window the pointer holds it, in the strip's pixels.
    grip: (f64, f64),
    at: Pointer,
    /// Over the strip again, where it is a tab among the others and no window is seen.
    over: bool,
    /// The strip's corner, on the screen of Intentic OS (afloat.rs).
    corner: Option<(i32, i32)>,
}

fn is_strip(label: &str, host: &Host) -> bool {
    label.starts_with(WINDOW) && host.out.is_none()
}

/// The browser's window opened last that has a strip, private or not.
fn newest_strip(hosts: &HashMap<String, Host>, private: bool) -> Option<String> {
    hosts
        .iter()
        .filter(|(label, host)| is_strip(label, host) && host.private.is_some() == private)
        .map(|(label, _)| label)
        // Labels count up.
        .max_by_key(|label| (label.len(), label.as_str().to_string()))
        .cloned()
}

/// The tabs on the strips of the browser's other windows, each with its strip: what window `label` can go to beside its own.
/// A private window's are told to private ones alone, and the others' to the others.
pub(super) fn elsewhere(hosts: &HashMap<String, Host>, label: &str) -> Vec<(String, Tab)> {
    let Some(own) = hosts.get(label) else {
        return Vec::new();
    };
    let mut others: Vec<(&String, &Host)> = hosts
        .iter()
        .filter(|(other, host)| {
            is_strip(other, host) && host.private.is_some() == own.private.is_some()
        })
        .collect();
    others.sort_by_key(|(other, _)| (other.len(), other.as_str()));
    others
        .into_iter()
        .flat_map(|(other, host)| host.tabs.list().iter().map(move |tab| (other, tab)))
        .filter(|(_, tab)| !tab.url.is_empty() && own.tabs.get(tab.id).is_none())
        .map(|(other, tab)| (other.clone(), tab.clone()))
        .collect()
}

/// The strip the window `label` stands on, or would go back to.
fn strip_of(hosts: &HashMap<String, Host>, label: &str) -> Option<String> {
    let host = hosts.get(label)?;
    let out = host.out.as_ref()?;
    out.home
        .clone()
        .filter(|home| hosts.contains_key(home))
        .or_else(|| newest_strip(hosts, host.private.is_some()))
}

/// The strip window `label` stands on, or would go back to, and what it has in it; none for a window that is no such.
pub(super) fn strip_with(app: &AppHandle, label: &str) -> Option<(String, Thing)> {
    let browser = app.state::<Browser>();
    let hosts = browser.hosts();
    let host = hosts.get(label)?;
    let thing = match host.out.as_ref()?.tab {
        Some(tab) => Thing::Tab(tab),
        None => Thing::Sandbox(host.editor.as_ref()?.sandbox.clone()?),
    };
    Some((strip_of(&hosts, label)?, thing))
}

/// The window sandbox `id` is in, where it is in one of its own.
fn window_with(hosts: &HashMap<String, Host>, id: &str) -> Option<String> {
    hosts
        .iter()
        .filter(|(_, host)| host.out.is_some())
        .find(|(_, host)| {
            host.editor
                .as_ref()
                .is_some_and(|editor| editor.sandbox.as_deref() == Some(id))
        })
        .map(|(label, _)| label.clone())
}

/// The sandboxes in windows of their own.
pub(super) fn away(hosts: &HashMap<String, Host>) -> Vec<Away> {
    let mut away: Vec<Away> = hosts
        .values()
        .filter_map(|host| {
            Some(Away {
                front: host.out.as_ref()?.front,
                sandbox: host.editor.as_ref()?.sandbox.clone()?,
            })
        })
        .collect();
    away.sort_by(|a, b| a.sandbox.cmp(&b.sandbox));
    away
}

/* WHAT THE STRIPS ARE TOLD. */

/// The strip `label`'s window stands on hears how it stands now; every one of them where that is a sandbox's.
pub(super) fn retell(app: &AppHandle, label: &str) {
    let strips: Vec<String> = {
        let browser = app.state::<Browser>();
        let mut hosts = browser.hosts();
        let Some(host) = hosts.get(label) else {
            return;
        };
        let Some(out) = host.out.clone() else {
            return;
        };
        let tab = out.tab.and_then(|id| host.tabs.get(id)).map(|tab| Tab {
            frame: Some(out.frame),
            ..tab.clone()
        });
        match (tab, out.home) {
            (Some(tab), Some(home)) => {
                let own = Own { front: out.front };
                let moved = hosts
                    .get_mut(&home)
                    .is_some_and(|home| home.tabs.mirror(&tab, own));
                moved.then_some(home).into_iter().collect()
            }
            (Some(_), None) => Vec::new(),
            _ => strips(&hosts),
        }
    };
    for strip in strips {
        tell(app, &strip);
    }
}

fn strips(hosts: &HashMap<String, Host>) -> Vec<String> {
    hosts
        .iter()
        .filter(|(label, host)| is_strip(label, host) && host.private.is_none())
        .map(|(label, _)| label.clone())
        .collect()
}

fn tell_strips(app: &AppHandle) {
    let strips = strips(&app.state::<Browser>().hosts());
    for strip in strips {
        tell(app, &strip);
    }
}

/* OUT. */

/// Takes `thing` out of the strip of window `from`, to a window where it last had one, or under the pointer that `held` it
/// at that place in the window.
pub(super) fn take_out(
    app: &AppHandle,
    from: &str,
    thing: Thing,
    held: Option<(Pointer, (f64, f64))>,
) {
    let Some(strip) = view::stood(app, from) else {
        return;
    };
    let last = {
        let browser = app.state::<Browser>();
        let hosts = browser.hosts();
        let Some(host) = hosts.get(from).filter(|host| host.out.is_none()) else {
            return;
        };
        match &thing {
            Thing::Tab(id) => match host.tabs.here().find(|tab| tab.id == *id) {
                Some(tab) => tab.frame,
                None => return,
            },
            Thing::Sandbox(id) => {
                if !is_strip(from, host)
                    || host.private.is_some()
                    || !crate::setup_link::is_sandbox_id(id)
                    || window_with(&hosts, id).is_some()
                {
                    return;
                }
                None
            }
        }
    };
    let mut frame = last.unwrap_or_else(|| beside(&strip));
    if let Some((at, grip)) = held {
        (frame.x, frame.y) = under(&strip, at, grip);
    }
    let browser = app.state::<Browser>();
    let label = format!("{WINDOW}{}", browser.id());
    let corner = held
        .filter(|_| afloat::here())
        .and_then(|_| afloat::focused_corner());
    {
        let mut hosts = browser.hosts();
        let Some(home) = hosts.get(from) else {
            return;
        };
        let host = Host {
            private: home.private.clone(),
            out: Some(Out {
                home: Some(from.to_string()),
                tab: None,
                frame,
                front: false,
                back: None,
            }),
            ..Host::default()
        };
        hosts.insert(label.clone(), host);
        *browser.carried() = held.map(|(at, grip)| Carried {
            label: label.clone(),
            home: from.to_string(),
            grip,
            at,
            over: false,
            corner,
        });
    }
    let from = from.to_string();
    super::build_host(app, label, Some(frame), move |app, label| {
        if !move_in(app, label, &from, &thing) {
            app.state::<Browser>().hosts().remove(label);
            return view::destroy(app, label);
        }
        if let Some(back) = let_go_of(app, label) {
            return put_back(app, label, back.to);
        }
        changed(app, &from);
        changed(app, label);
        tell_strips(app);
        come_up(app, label);
    });
}

/// A window `thing` was moved to comes up: under the pointer that took it there without the keyboard, which the strip's
/// page has with the pointer until that lets go, and not at all while it is over the strip.
fn come_up(app: &AppHandle, label: &str) {
    let carried = {
        let browser = app.state::<Browser>();
        let carried = browser.carried();
        carried
            .as_ref()
            .filter(|carried| carried.label == label)
            .map(|carried| carried.over)
    };
    if comes_afloat(app, label) {
        return;
    }
    match carried {
        Some(true) => {}
        Some(false) => {
            follow_pointer(app);
            view::show(app, label, true);
        }
        None => view::raise(app, label),
    }
    drawn_anew(app, label);
}

fn drawn_anew(app: &AppHandle, label: &str) {
    if let Some(page) = app.get_webview(label) {
        crate::webview_sync::shown(&page);
    }
}

/// [`come_up`] on the screen of Intentic OS, where a window is on screen before it can be put anywhere, for any window of
/// the browser's that floats over it. Whether it is that screen. Blocks for one with a strip, until that is drawn.
pub(super) fn comes_afloat(app: &AppHandle, label: &str) -> bool {
    if !afloat::here() {
        return false;
    }
    afloat::expect();
    super::entitle(app, label);
    let out = {
        let browser = app.state::<Browser>();
        let hosts = browser.hosts();
        hosts.get(label).is_some_and(|host| host.out.is_some())
    };
    if !out {
        let drawn = crate::windows::chrome::screen_drawn_within(label, DRAWS_WITHIN);
        tauri::async_runtime::block_on(drawn);
    }
    view::show(app, label, false);
    drawn_anew(app, label);
    let (app, label) = (app.clone(), label.to_string());
    std::thread::spawn(move || {
        let label = label.as_str();
        if !afloat::find(label, view::program(&app, label)) {
            eprintln!("intentic: sway has no window for {label}");
            return;
        }
        super::entitle(&app, label);
        let scale = view::scale(&app, label);
        let frame = {
            let browser = app.state::<Browser>();
            let hosts = browser.hosts();
            hosts
                .get(label)
                .and_then(|host| host.out.as_ref())
                .map(|out| out.frame)
        };
        if let Some(frame) = frame {
            let logical = |size: u32| (f64::from(size) / scale).round() as u32;
            afloat::size(label, (logical(frame.width), logical(frame.height)));
        }
        let over = {
            let browser = app.state::<Browser>();
            let carried = browser.carried();
            carried
                .as_ref()
                .filter(|carried| carried.label == label)
                .map(|carried| carried.over)
        };
        match over {
            Some(true) => afloat::put_away(label),
            Some(false) => follow_pointer(&app),
            None => raise(&app, label),
        }
    });
    true
}

/// Moves `thing` from the strip of `from` to window `label`, whose page draws it from now on. Whether it was there to take.
fn move_in(app: &AppHandle, label: &str, from: &str, thing: &Thing) -> bool {
    let browser = app.state::<Browser>();
    let mut hosts = browser.hosts();
    let Some(home) = hosts.get_mut(from) else {
        return false;
    };
    let mut own = Host::default();
    let id = match thing {
        Thing::Tab(id) => {
            let Some(tab) = home.tabs.take_out(*id) else {
                return false;
            };
            if home.typed.remove(id) {
                own.typed.insert(*id);
            }
            own.tabs.open(tab);
            *id
        }
        Thing::Sandbox(sandbox) => {
            let here = |editor: &Editor| editor.sandbox.as_deref() == Some(sandbox);
            let mut editor = home
                .editor
                .take_if(|editor| here(editor))
                .unwrap_or_else(|| Editor::on(browser.id(), sandbox));
            editor.front = true;
            let id = editor.id;
            own.editor = Some(editor);
            id
        }
    };
    let drawn = home.stage.shows(id);
    home.stage.left(id);
    // Something stands where it did: the tab beside it, or a new one.
    if home.front().is_none() {
        home.tabs.open(Tab::new(browser.id(), ""));
    }
    home.stage.turned();
    let Some(host) = hosts.get_mut(label) else {
        return false;
    };
    (host.tabs, host.editor, host.typed) = (own.tabs, own.editor, own.typed);
    if drawn {
        host.stage.arrived(id);
    }
    if let Some(out) = &mut host.out {
        out.tab = matches!(thing, Thing::Tab(_)).then_some(id);
    }
    true
}

/// A page the editor asked for, as a tab of `strip` that is in a window of its own from the start.
pub(super) fn open_out(app: &AppHandle, strip: &str, tab: Tab, size: Option<(f64, f64)>) {
    let Some(home) = view::stood(app, strip) else {
        return;
    };
    let mut frame = beside(&home);
    if let Some((width, height)) = size {
        frame.width = (width.max(LEAST.0) * home.scale) as u32;
        frame.height = ((height + BAR).max(LEAST.1) * home.scale) as u32;
    }
    if let Some(host) = app.state::<Browser>().hosts().get_mut(strip) {
        host.tabs.stand_in(Tab {
            frame: Some(frame),
            ..tab
        });
    }
    restore(app, strip);
    tell(app, strip);
}

/// The windows of `strip`'s own that its tabs were in when they were kept, there again.
pub(super) fn restore(app: &AppHandle, strip: &str) {
    let browser = app.state::<Browser>();
    let missing: Vec<(Tab, bool)> = {
        let hosts = browser.hosts();
        let Some(host) = hosts.get(strip) else {
            return;
        };
        host.tabs
            .list()
            .iter()
            .filter(|tab| tab.window.is_some())
            .filter(|tab| !hosts.values().any(|host| host.has(tab.id)))
            .map(|tab| (tab.clone(), host.private.is_some()))
            .collect()
    };
    for (tab, private) in missing {
        let Some(frame) = tab.frame else {
            continue;
        };
        let mut own = Host {
            private: private.then(super::Permissions::default),
            out: Some(Out {
                home: Some(strip.to_string()),
                tab: Some(tab.id),
                frame,
                front: false,
                back: None,
            }),
            ..Host::default()
        };
        own.tabs.open(Tab {
            window: None,
            ..tab
        });
        super::open_host(app, own);
    }
}

/// The strip `label` takes on the windows whose own strip is gone.
pub(super) fn take_on(app: &AppHandle, label: &str) {
    let browser = app.state::<Browser>();
    let mut hosts = browser.hosts();
    let Some(private) = hosts
        .get(label)
        .filter(|host| is_strip(label, host))
        .map(|host| host.private.is_some())
    else {
        return;
    };
    let mut stray: Vec<(String, Option<Tab>)> = hosts
        .iter_mut()
        .filter(|(_, host)| host.private.is_some() == private)
        .filter_map(|(own, host)| {
            let out = host.out.as_mut().filter(|out| out.home.is_none())?;
            out.home = Some(label.to_string());
            let tab = out.tab.and_then(|id| host.tabs.get(id)).map(|tab| Tab {
                frame: Some(out.frame),
                ..tab.clone()
            });
            Some((own.clone(), tab))
        })
        .collect();
    stray.sort_by_key(|(own, _)| (own.len(), own.clone()));
    if let Some(host) = hosts.get_mut(label) {
        for (_, tab) in stray {
            tab.into_iter().for_each(|tab| host.tabs.stand_in(tab));
        }
    }
}

/// The host `label` is gone, and was `host`: its strip closes the tab it had, or the windows that stood on its own strip
/// go to another's.
pub(super) fn gone(app: &AppHandle, label: &str, host: &mut Host) {
    if let Some(out) = &host.out {
        afloat::forget(label);
        let home = out.home.clone();
        if let (Some(home), Some(tab)) = (home, out.tab) {
            if let Some(strip) = app.state::<Browser>().hosts().get_mut(&home) {
                strip.tabs.close(tab);
            }
            tell(app, &home);
        }
        if host.editor.is_some() {
            tell_strips(app);
        }
        return;
    }
    host.tabs.let_go();
    let heir = {
        let browser = app.state::<Browser>();
        let mut hosts = browser.hosts();
        for other in hosts.values_mut() {
            if let Some(out) = other
                .out
                .as_mut()
                .filter(|out| out.home.as_deref() == Some(label))
            {
                out.home = None;
            }
        }
        newest_strip(&hosts, host.private.is_some())
    };
    if let Some(heir) = heir {
        take_on(app, &heir);
        tell(app, &heir);
    }
}

/* BACK. */

/// The window `label`'s tab or sandbox back on its strip, at place `to` of the tabs there, and in front of them.
pub(super) fn put_back(app: &AppHandle, label: &str, to: Option<usize>) {
    let browser = app.state::<Browser>();
    let strip = {
        let mut hosts = browser.hosts();
        if hosts.get(label).is_none_or(|host| host.out.is_none()) {
            return;
        }
        let strip = strip_of(&hosts, label);
        match &strip {
            Some(strip) => {
                if let Some(host) = hosts.remove(label) {
                    if let Some(home) = hosts.get_mut(strip) {
                        come_home(home, host, to);
                    }
                }
            }
            // No strip anywhere: this window has one from now on.
            None => {
                if let Some(host) = hosts.get_mut(label) {
                    host.out = None;
                    host.stage.turned();
                }
            }
        }
        strip
    };
    let Some(strip) = strip else {
        view::is_strip_now(app, label);
        take_on(app, label);
        return changed(app, label);
    };
    changed(app, &strip);
    tell_strips(app);
    // Emptied by the drawing just asked for, on the thread both run on.
    afloat::forget(label);
    let own = label.to_string();
    let _ = app.clone().run_on_main_thread({
        let app = app.clone();
        move || view::destroy(&app, &own)
    });
    raise(app, &strip);
}

fn come_home(home: &mut Host, host: Host, to: Option<usize>) {
    let front = host.front();
    let drawn = front.filter(|id| host.stage.shows(*id));
    home.typed.extend(host.typed);
    if let Some(mut editor) = host.editor {
        editor.front = true;
        if let Some(before) = home.editor.replace(editor) {
            editor::gone(&before);
            home.stage.closed(before.id);
        }
    } else {
        for tab in host.tabs.here() {
            home.tabs.put_back(tab.clone(), to);
        }
        if let Some(editor) = &mut home.editor {
            editor.front = false;
        }
    }
    match drawn {
        Some(id) => home.stage.arrived(id),
        None => home.stage.turned(),
    }
}

/* WHAT IS ASKED OF ONE. */

/// Window `label` in front of the others, with the keyboard.
pub(super) fn raise(app: &AppHandle, label: &str) {
    let label = label.to_string();
    apart(app, move |app| {
        view::raise(app, &label);
        // Where nothing but sway gives a window the keyboard.
        afloat::focus(app, &label);
        super::focus_drawn(app, &label);
    });
}

/// The window `act` is done in, asked for in window `label`: that one; or, of a tab of another window's strip, that one,
/// which comes to the front; or, of what is in a window of its own, nothing but that window coming to the front or closing;
/// or, in such a window, of what needs a strip, the strip's.
pub(super) fn done_in(app: &AppHandle, label: &str, act: &Act) -> Option<String> {
    let browser = app.state::<Browser>();
    let hosts = browser.hosts();
    let Some(host) = hosts.get(label) else {
        return Some(label.to_string());
    };
    if let Act::Select { id } = act {
        if host.tabs.get(*id).is_none() {
            let there = elsewhere(&hosts, label);
            drop(hosts);
            let (strip, _) = there.into_iter().find(|(_, tab)| tab.id == *id)?;
            raise(app, &strip);
            return done_in(app, &strip, act);
        }
    }
    if let Some(out) = &host.out {
        let needs_strip = match act {
            Act::Open { .. } | Act::Reopen { .. } => true,
            // Its own sandbox's other pages are its own to go to.
            Act::Sandbox { path } => {
                let asked = editor::sandbox_in(path);
                let own = host.editor.as_ref();
                out.tab.is_some() || asked.is_some() && own.is_some_and(|own| own.sandbox != asked)
            }
            _ => false,
        };
        if !needs_strip {
            return Some(label.to_string());
        }
        let private = host.private.is_some();
        let strip = strip_of(&hosts, label);
        drop(hosts);
        let Some(strip) = strip else {
            match act {
                Act::Sandbox { path } => editor::open_window(app, path),
                Act::Open { url } => {
                    let url = url.as_deref().and_then(super::address::web);
                    super::open_window(app, url, private);
                }
                _ => super::open_window(app, None, private),
            }
            return None;
        };
        raise(app, &strip);
        return done_in(app, &strip, act);
    }
    let holder = |id: u32| {
        hosts
            .iter()
            .find(|(_, other)| other.out.is_some() && other.tabs.get(id).is_some())
            .map(|(own, _)| own.clone())
            .filter(|_| host.tabs.get(id).is_some_and(|tab| tab.window.is_some()))
    };
    let (own, act) = match act {
        Act::Select { id } | Act::Close { id } => (holder(*id), act),
        Act::Sandbox { path } => {
            let sandbox = editor::sandbox_in(path).filter(|_| host.private.is_none());
            (
                sandbox.and_then(|sandbox| window_with(&hosts, &sandbox)),
                act,
            )
        }
        _ => (None, act),
    };
    drop(hosts);
    let Some(own) = own else {
        return Some(label.to_string());
    };
    match act {
        Act::Close { .. } => view::close_window(app, &own),
        Act::Sandbox { path } => {
            editor::open(app, &own, path);
            raise(app, &own);
        }
        _ => raise(app, &own),
    }
    None
}

/// The window `thing` is in, asked for in window `label`: that one, with nothing said.
pub(super) fn window_of(app: &AppHandle, label: &str, thing: Option<Thing>) -> String {
    let browser = app.state::<Browser>();
    let hosts = browser.hosts();
    let own = match thing {
        Some(Thing::Tab(id)) => hosts
            .iter()
            .find(|(_, host)| host.out.is_some() && host.has(id))
            .map(|(label, _)| label.clone()),
        Some(Thing::Sandbox(id)) => window_with(&hosts, &id),
        None => None,
    };
    own.unwrap_or_else(|| label.to_string())
}

/// The strip a page opened by page `opener` is a tab of, where `opener` is in a window of its own: none, and that is a
/// window of the browser's, where there is no strip.
pub(super) fn strip_for(app: &AppHandle, opener: u32) -> Option<Result<String, bool>> {
    let browser = app.state::<Browser>();
    let hosts = browser.hosts();
    let (label, _) = hosts.iter().find(|(_, host)| host.has(opener))?;
    strip_from(&hosts, label)
}

/// The same for what is opened from window `label`.
pub(super) fn strip_from(
    hosts: &HashMap<String, Host>,
    label: &str,
) -> Option<Result<String, bool>> {
    let host = hosts.get(label).filter(|host| host.out.is_some())?;
    Some(strip_of(hosts, label).ok_or(host.private.is_some()))
}

/// Tab `id`, in window `label`, goes on as `next`: in a window of its own, at its place on its strip too.
pub(super) fn goes_on_as(hosts: &mut HashMap<String, Host>, label: &str, id: u32, next: u32) {
    let out = hosts.get_mut(label).and_then(|host| host.out.as_mut());
    let Some(out) = out.filter(|out| out.tab == Some(id)) else {
        return;
    };
    out.tab = Some(next);
    let home = out.home.clone();
    if let Some(tab) = home
        .and_then(|home| hosts.get_mut(&home))
        .and_then(|home| home.tabs.get_mut(id))
    {
        tab.id = next;
    }
}

/* ITS WINDOW. */

/// What happens to a host's window, for one of these: where it stands and whether it has the keyboard are the strip's to
/// draw, and its page is laid by the size it has.
pub(super) fn heard(app: &AppHandle, label: &str, event: &WindowEvent) {
    if !matches!(
        event,
        WindowEvent::Focused(_) | WindowEvent::Moved(_) | WindowEvent::Resized(_)
    ) {
        return;
    }
    if screen::is(label) && matches!(event, WindowEvent::Resized(_)) {
        crate::windows::system_settings::refit(app);
    }
    let mut turned = false;
    {
        let browser = app.state::<Browser>();
        let mut hosts = browser.hosts();
        let Some(out) = hosts.get_mut(label).and_then(|host| host.out.as_mut()) else {
            return;
        };
        match event {
            WindowEvent::Focused(front) => {
                turned = std::mem::replace(&mut out.front, *front) != *front;
            }
            // Windows says of a window in the taskbar that it stands far off every screen, with no size.
            WindowEvent::Moved(at) if at.x > -30_000 => (out.frame.x, out.frame.y) = (at.x, at.y),
            WindowEvent::Resized(size) if size.width > 0 && size.height > 0 => {
                (out.frame.width, out.frame.height) = (size.width, size.height);
            }
            _ => {}
        }
    }
    if turned {
        retell(app, label);
    } else {
        save_soon(app);
    }
    // Its margins hold it to a size it had before it was on screen.
    #[cfg(target_os = "linux")]
    if matches!(event, WindowEvent::Resized(_)) {
        super::draw(app, label);
    }
}

/// Where the page goes in window `label` before its own page has drawn a bar and said so.
pub(super) fn first_place(width: f64, height: f64) -> Place {
    Place {
        x: 0.0,
        y: BAR,
        width,
        height: (height - BAR).max(1.0),
        viewport: width,
        tall: height,
    }
}

/// A frame beside the strip's own window, a little smaller, for what never had one.
fn beside(strip: &Stood) -> Frame {
    let Stood {
        corner,
        size,
        scale,
        ..
    } = *strip;
    let part = |whole: u32, share: f64, least: f64| {
        (f64::from(whole) * share).max(least * scale).round() as u32
    };
    let off = (56.0 * scale).round() as i32;
    Frame {
        x: corner.0 + off,
        y: corner.1 + off,
        width: part(size.0, 0.75, LEAST.0),
        height: part(size.1, 0.8, LEAST.1),
    }
}

/// The corner of a window held at `grip` by a pointer that is `at` this place of the strip.
fn under(strip: &Stood, at: Pointer, grip: (f64, f64)) -> (i32, i32) {
    held_at(strip.inner, strip.size.0, at, grip)
}

/// Pure half of [`under`].
fn held_at(corner: (i32, i32), width: u32, at: Pointer, grip: (f64, f64)) -> (i32, i32) {
    let scale = if at.viewport > 0.0 {
        f64::from(width) / at.viewport
    } else {
        1.0
    };
    (
        corner.0 + ((at.x - grip.0) * scale).round() as i32,
        corner.1 + ((at.y - grip.1) * scale).round() as i32,
    )
}

/* UNDER THE POINTER. */

/// What the strip's page says of the tab it is dragging, while the button is down.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "do", rename_all = "camelCase")]
pub enum Carry {
    /// It left the strip: a window of its own from here on, held at `grip` from its corner.
    Lift {
        thing: Thing,
        at: Pointer,
        grip: (f64, f64),
    },
    Move {
        at: Pointer,
        /// Over the strip again, as a tab among the others.
        over: bool,
    },
    /// Let go: a window where it is, or at place `to` of the strip.
    Drop { to: Option<usize> },
    /// Escape, or a hand the system took away: back where it was.
    Cancel,
}

pub(super) fn carry(app: &AppHandle, from: &str, step: Carry) {
    let browser = app.state::<Browser>();
    match step {
        Carry::Lift { thing, at, grip } => take_out(app, from, thing, Some((at, grip))),
        Carry::Move { at, over } => {
            let turned = {
                let mut carried = browser.carried();
                let Some(carried) = carried.as_mut().filter(|carried| carried.home == from) else {
                    return;
                };
                carried.at = at;
                (std::mem::replace(&mut carried.over, over) != over).then(|| carried.label.clone())
            };
            // Its window may still be on its way, and comes up as this left it (`come_up`).
            match turned.filter(|label| is_moved_in(&browser, label)) {
                Some(label) if over && afloat::here() => afloat::put_away(&label),
                Some(label) if over => view::hide_window(app, &label),
                Some(label) => {
                    follow_pointer(app);
                    if !afloat::here() {
                        view::show(app, &label, true);
                    }
                }
                None if !over => follow_pointer(app),
                None => {}
            }
        }
        Carry::Drop { to } => {
            let Some(carried) = browser.carried().take() else {
                return;
            };
            if carried.over {
                back_once_up(app, &carried.label, to);
            } else if is_moved_in(&browser, &carried.label) {
                raise(app, &carried.label);
            }
        }
        Carry::Cancel => {
            if let Some(carried) = browser.carried().take() {
                back_once_up(app, &carried.label, None);
            }
        }
    }
}

/// Whether window `label` has what was taken out for it.
fn is_moved_in(browser: &Browser, label: &str) -> bool {
    browser
        .hosts()
        .get(label)
        .is_some_and(|host| host.front().is_some())
}

/// Put back at once, or, let go of before its window was even up, as soon as it is (`take_out`).
fn back_once_up(app: &AppHandle, label: &str, to: Option<usize>) {
    let is_up = {
        let browser = app.state::<Browser>();
        let mut hosts = browser.hosts();
        let Some(host) = hosts.get_mut(label) else {
            return;
        };
        let is_up = host.front().is_some();
        if let Some(out) = host.out.as_mut().filter(|_| !is_up) {
            out.back = Some(Back { to });
        }
        is_up
    };
    if is_up {
        put_back(app, label, to);
    }
}

/// The way back what is in window `label` was let go on before it was there, said once.
fn let_go_of(app: &AppHandle, label: &str) -> Option<Back> {
    let browser = app.state::<Browser>();
    let mut hosts = browser.hosts();
    hosts.get_mut(label)?.out.as_mut()?.back.take()
}

fn follow_pointer(app: &AppHandle) {
    let held = {
        let browser = app.state::<Browser>();
        let carried = browser.carried();
        carried.as_ref().map(|carried| {
            (
                carried.label.clone(),
                carried.home.clone(),
                carried.at,
                carried.grip,
                carried.corner,
            )
        })
    };
    let Some((label, home, at, grip, corner)) = held else {
        return;
    };
    let Some(strip) = view::stood(app, &home) else {
        return;
    };
    if !afloat::here() {
        return view::put(app, &label, under(&strip, at, grip));
    }
    if let Some(corner) = corner {
        let width = f64::from(strip.size.0) / strip.scale;
        afloat::place(&label, held_at(corner, width.round() as u32, at, grip));
    }
}

#[tauri::command]
pub async fn browser_carry(webview: View, step: Carry) -> Result<(), String> {
    super::refused(&webview)?;
    let strip = screen::strip_of(webview.label());
    carry(webview.app_handle(), &strip, step);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::Permissions;
    use super::*;

    fn out_of(home: Option<&str>, tab: u32) -> Host {
        Host {
            out: Some(Out {
                home: home.map(str::to_string),
                tab: Some(tab),
                frame: Frame {
                    x: 0,
                    y: 0,
                    width: 900,
                    height: 600,
                },
                front: false,
                back: None,
            }),
            ..Host::default()
        }
    }

    /// A strip with tab 1 on it and tab 2 in a window of its own.
    fn hosts() -> HashMap<String, Host> {
        let mut strip = Host::default();
        strip.tabs.open(Tab::new(1, "https://1.test/"));
        strip.tabs.open(Tab::new(2, "file:///trip.zip"));
        let mut own = out_of(Some("browser-1"), 2);
        own.tabs.open(strip.tabs.take_out(2).unwrap());
        HashMap::from([
            ("browser-1".to_string(), strip),
            ("browser-2".to_string(), own),
        ])
    }

    #[test]
    fn what_a_window_of_one_thing_opens_goes_on_its_strip() {
        let mut hosts = hosts();
        assert_eq!(
            strip_from(&hosts, "browser-2"),
            Some(Ok("browser-1".to_string()))
        );
        assert_eq!(strip_from(&hosts, "browser-1"), None);
        // With no strip left it is a window of the browser's own, private as that one is.
        hosts.remove("browser-1");
        assert_eq!(strip_from(&hosts, "browser-2"), Some(Err(false)));
    }

    #[test]
    fn a_window_is_offered_the_tabs_of_the_others_and_never_a_private_ones() {
        let mut hosts = hosts();
        let ids = |hosts: &HashMap<String, Host>, label: &str| -> Vec<u32> {
            let there = elsewhere(hosts, label);
            there.iter().map(|(_, tab)| tab.id).collect()
        };
        assert_eq!(ids(&hosts, "browser-1"), Vec::<u32>::new());
        assert_eq!(ids(&hosts, "browser-2"), [1], "the strip's it stands on");
        let one = |id: u32, private: bool| {
            let mut host = Host {
                private: private.then(Permissions::default),
                ..Host::default()
            };
            host.tabs.open(Tab::new(id, "https://a.test/"));
            host.tabs.open(Tab::new(id + 1, ""));
            host
        };
        hosts.insert("browser-10".into(), one(10, false));
        hosts.insert("browser-20".into(), one(20, true));
        hosts.insert("browser-30".into(), one(30, true));
        hosts.insert("home".into(), one(40, false));
        assert_eq!(ids(&hosts, "browser-1"), [10]);
        assert_eq!(ids(&hosts, "browser-10"), [1, 2]);
        assert_eq!(ids(&hosts, "browser-20"), [30]);
        assert_eq!(ids(&hosts, "home"), [1, 2, 10]);
    }

    #[test]
    fn a_tab_read_anew_in_its_own_window_is_still_the_one_on_its_strip() {
        let mut hosts = hosts();
        let own = &mut hosts.get_mut("browser-2").unwrap().tabs;
        own.swap(2, Tab::new(3, "file:///trip.zip"));
        goes_on_as(&mut hosts, "browser-2", 2, 3);
        assert_eq!(hosts["browser-2"].out.as_ref().unwrap().tab, Some(3));
        let ids = |hosts: &HashMap<String, Host>| -> Vec<u32> {
            let strip = &hosts["browser-1"];
            strip.tabs.list().iter().map(|tab| tab.id).collect()
        };
        assert_eq!(ids(&hosts), [1, 3]);
        // One on the strip itself is no other window's.
        goes_on_as(&mut hosts, "browser-1", 1, 4);
        assert_eq!(ids(&hosts), [1, 3]);
    }
}
