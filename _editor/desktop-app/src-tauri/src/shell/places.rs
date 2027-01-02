//! INTENTIC OS'S SCREEN, AS SWAY HAS IT. Each monitor shows one window of Intentic Browser, whose strip is the monitor's bar
//! (browser/screen.rs) and which fills a workspace of its own, known by the title that window wears. Everything else that is
//! open stands in a tab of a strip, put over the tab's room or out of sight (programs.rs): the app's main window (frame.rs),
//! on a page of its own, the windows of the sandboxes' programs, and the app's on a folder. Only its cards float over all of
//! it: the system settings, a link's, a question of its own.
//!
//! One thread hears sway and what the browser asks, and says to sway what follows, one command after another.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use serde_json::Value;
use tauri::{AppHandle, Manager};

use super::programs::{Kind, Known, Programs, Rect, Strip, APART};
use crate::browser::playing;
use crate::browser::programs::{self as tabs, Window};
use crate::browser::screen::{self, Monitor};
use crate::browser::Program;
use crate::seams::InFront;
use crate::setup_link::{SettingsSection, ShellTarget};
use crate::state::AppState;
use crate::sway as ipc;
use crate::windows::{HOME, WORKSPACE};

/// How long a tab is kept for the window that comes after a small one (Discord's updater has a moment between the two), and how
/// often it is seen meanwhile whether that program runs at all.
const PASSING: Duration = Duration::from_secs(8);
const LOOK_AT_PASSING: Duration = Duration::from_millis(250);

/// The most strips there are workspaces for: a monitor each, and the private tabs'.
const STRIPS: u8 = 9;

/// The workspace of strip `nth`, by which swaybar's text bar lists it where no page draws one.
fn workspace(nth: u8) -> String {
    format!("{}:{}", nth + 1, screen::STRIP)
}

/* WHAT IS SEEN, for whoever asks from another thread. */

#[derive(Default)]
struct Seen {
    strips: Vec<Strip>,
    /// The workspaces on the monitors.
    workspaces: HashSet<String>,
    /// Where the app's main window is on one.
    own: Option<String>,
    programs: Programs,
    /// The dialogs each strip's page has a picture of, or was told to draw, where they have a hole.
    drawn: HashMap<String, BTreeSet<i64>>,
}

static SEEN: Mutex<Option<Seen>> = Mutex::new(None);

fn seen() -> MutexGuard<'static, Option<Seen>> {
    SEEN.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Whether page `label` is on the screen, as far as the tab or the monitor it is drawn on goes.
pub(super) fn shows(label: &str) -> bool {
    let seen = seen();
    let Some(seen) = &*seen else {
        return true;
    };
    if label == HOME || label == WORKSPACE {
        return seen.own.is_some();
    }
    let strip = seen.strips.iter().find(|strip| strip.label == label);
    strip.is_none_or(|strip| seen.workspaces.contains(&strip.workspace))
}

/// Each strip's window: its page, sway's number for it and where it is.
pub(super) fn strips_now() -> Vec<(String, i64, Rect)> {
    let seen = seen();
    let strips = seen.iter().flat_map(|seen| &seen.strips);
    strips
        .map(|strip| (strip.label.clone(), strip.window, strip.rect))
        .collect()
}

/// The windows there are and the strips they are on, for whoever draws those as they are about to be.
pub(super) fn now() -> Option<(Programs, Vec<Strip>)> {
    let seen = seen();
    let seen = seen.as_ref()?;
    Some((seen.programs.clone(), seen.strips.clone()))
}

/// The page of strip `label` draws the dialogs `now`: whether those are others than before.
pub(super) fn draws(label: &str, now: BTreeSet<i64>) -> bool {
    let mut seen = seen();
    let Some(seen) = &mut *seen else {
        return false;
    };
    let before = seen.drawn.insert(label.to_string(), now.clone());
    before.unwrap_or_default() != now
}

/// The strip of the monitor under a pointer `at` this place of the page of strip `label`.
pub(super) fn strip_at(label: &str, at: (f64, f64)) -> Option<String> {
    let seen = seen();
    let strips = &seen.as_ref()?.strips;
    let from = strips.iter().find(|strip| strip.label == label)?.rect;
    let at = (from.x as f64 + at.0, from.y as f64 + at.1);
    let there = strips
        .iter()
        .find(|strip| strip.label != label && strip.rect.has(at))?;
    Some(there.label.clone())
}

/// Which of `strips`, one to a monitor and each where that is, comes `step` further to the right than `from`, or to the left:
/// past the last it is the first again. None where there is no other. Pure.
fn beside(mut strips: Vec<(String, Rect)>, from: &str, step: isize) -> Option<String> {
    strips.sort_by_key(|(_, rect)| (2 * rect.x + rect.width, 2 * rect.y + rect.height));
    let at = strips.iter().position(|(label, _)| label == from)?;
    let to = (at as isize + step).rem_euclid(strips.len() as isize) as usize;
    (to != at).then(|| strips.swap_remove(to).0)
}

/// What is in front on the monitor the person is at, to the one `step` along.
fn send(app: &AppHandle, step: isize) {
    let of_monitors: HashSet<String> = screen::all()
        .into_iter()
        .filter_map(|(label, _, on)| on.map(|_| label))
        .collect();
    let strips = strips_now()
        .into_iter()
        .filter(|(label, ..)| of_monitors.contains(label))
        .map(|(label, _, rect)| (label, rect))
        .collect();
    let Some(from) = screen::label() else {
        return;
    };
    if let Some(to) = beside(strips, &from, step) {
        screen::send(app, &from, &to);
    }
}

/* WHAT IS ASKED OF IT. */

enum Say {
    Sway(u32, Value),
    /// sway's session went, or came again.
    Gone,
    Began,
    Stands {
        label: String,
        front: InFront,
    },
    Strips,
    ToStrip(String),
    ToOwn,
    KeyboardTo(i64),
    Ends {
        window: i64,
        stays: bool,
    },
}

static SAY: OnceLock<Sender<Say>> = OnceLock::new();

fn say(what: Say) {
    if let Some(to) = SAY.get() {
        let _ = to.send(what);
    }
}

pub(super) fn stands(label: &str, front: InFront) {
    let label = label.to_string();
    say(Say::Stands { label, front });
}

pub(super) fn strips_changed() {
    say(Say::Strips);
}

pub(super) fn to_strip(label: &str) {
    say(Say::ToStrip(label.to_string()));
}

/// The app's main window has a tab, in front, from when it is up.
pub(super) fn own_shown() {
    say(Say::ToOwn);
}

pub(super) fn keyboard_to(window: i64) {
    say(Say::KeyboardTo(window));
}

pub(super) fn ends(window: i64, stays: bool) {
    say(Say::Ends { window, stays });
}

fn sway(command: &str) -> bool {
    let said = ipc::command(command);
    if let Err(error) = &said {
        eprintln!("intentic: sway did not take `{command}`: {error}");
    }
    said.is_ok()
}

/// What sway is told before the first window is up. Each strip's window opens on its own workspace; the main one, and
/// every window of a sandbox's, known by who sway says drew it whatever it calls itself, where nobody sees it until it has a
/// tab; the app's others float. The commands of a rule are in quotes: sway ends a rule at a bare comma, and does what follows
/// at once. Pure.
fn rules(pid: u32) -> String {
    // The private tabs' window goes where any other of that number would.
    let private = format!(
        "({})?",
        screen::PRIVATE.replace('(', "[(]").replace(')', "[)]")
    );
    let strips = (0..STRIPS).map(|nth| {
        let (title, workspace) = (screen::title(nth, false), workspace(nth));
        format!("assign [title=\"^{title}{private}$\"] workspace \"{workspace}\"")
    });
    let browser = screen::STRIP;
    let strip = format!("{browser}( [0-9])?{private}");
    let class = crate::browser::engine::CLASS;
    // The browser's own come through a socket too, that of the container it is in.
    let engine = crate::browser::engine::container::ENGINE;
    let own = crate::frame::OWN;
    let floats = "\"floating enable, sticky enable\"";
    let small = format!("[sandbox_engine=\"^{engine}$\" app_id=\"^$\"]");
    strips
        .chain([
            format!("assign [pid={pid} title=\"^{own}$\"] workspace \"{APART}\""),
            format!("assign [sandbox_engine=\"^(?!{engine}$).+\"] workspace \"{APART}\""),
            format!("for_window [pid={pid} title=\"^(?!({strip}|{own})$)\"] {floats}"),
            // A sign-in of a page's, which stands over the tab of that.
            format!(
                "for_window [app_id=\"^{class}$\" title=\"^(?!{strip}$)\"] \"floating enable\""
            ),
            // The small window of a video whose tab was left (programs.rs), while the person types into another.
            format!("for_window {small} \"floating enable\""),
            format!("no_focus {small}"),
            // Whether a screen just plugged in has a picture (new_screen.rs), and each screen's number (identify.rs): whoever is
            // typing goes on.
            format!("no_focus [pid={pid} title=\"^(New screen|Screen number)\"]"),
            format!("for_window [app_id=\"^xdg-desktop-portal\"] {floats}"),
            // Where it is typed is for a press to say: with two windows side by side, the pointer only passes over one.
            "focus_follows_mouse no".to_string(),
        ])
        .collect::<Vec<_>>()
        .join("; ")
}

/* WHAT IS ASKED FOR BY NAME. */

pub(super) fn open(app: &AppHandle, target: ShellTarget) {
    match target {
        // This PC, to a page that would manage it: what is on it is its sandboxes.
        ShellTarget::Device => {
            crate::windows::system_settings::requested(app, Some(SettingsSection::Sandboxes));
        }
        ShellTarget::Settings { section } => {
            crate::windows::system_settings::requested(app, section)
        }
        ShellTarget::Sandbox { id, at } => {
            let sandboxes = app.state::<AppState>().roster().sandboxes;
            if sandboxes.iter().any(|entry| entry.id == id) {
                screen::show_sandbox(app, &at.path(&id));
            }
        }
    }
}

/// The app's card titled `title`, already up and asked for again, takes the keyboard where it stands. Whether sway was
/// asked: false with no sway to ask.
pub(super) fn bring_here(title: &'static str) -> bool {
    if std::env::var_os("SWAYSOCK").is_none() {
        return false;
    }
    let card = format!("[pid={} title=\"^{title}$\"] focus", std::process::id());
    std::thread::spawn(move || ipc::command(&card));
    true
}

/* THE KEYS, which the image binds to nops this app answers. */

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Key {
    /// Super+0 to 9: the sandbox this computer came with, and the others as the strip counts them.
    Place(u8),
    /// Super+Tab: the tab that was in front before this one.
    Back,
    /// Super+Right and Super+Left, along the strip: a program has every other key.
    Along(isize),
    /// Super+Shift+Right and Super+Shift+Left: the tab in front to the monitor beside this one.
    Send(isize),
    /// Super+D: to the desktop, and back.
    Desktop,
    /// Super+T: what Ctrl+T lists, over a program too, which has that key itself.
    NewTab,
    /// Super+Space: to write to the assistant, over whatever is in front.
    Room,
    /// Super+I.
    Settings,
    /// Print Screen, with whatever was held (capture.rs).
    Capture(super::capture::Press),
    /// The keyboard's own for what plays, or a headset's.
    Playing(playing::Press),
    Attention,
}

fn key(event: &Value) -> Option<Key> {
    let command = event["binding"]["command"].as_str()?;
    if attention_binding(event) {
        return Some(Key::Attention);
    }
    match command.strip_prefix("nop intentic-")? {
        "desktop" => Some(Key::Desktop),
        "new-tab" => Some(Key::NewTab),
        "chat" => Some(Key::Room),
        "settings" => Some(Key::Settings),
        "tab back" => Some(Key::Back),
        "tab next" => Some(Key::Along(1)),
        "tab previous" => Some(Key::Along(-1)),
        "tab to-next-monitor" => Some(Key::Send(1)),
        "tab to-previous-monitor" => Some(Key::Send(-1)),
        other => match other.split_once(' ')? {
            ("capture", asked) => super::capture::Press::of(asked).map(Key::Capture),
            ("playing", asked) => playing::Press::of(asked).map(Key::Playing),
            ("space", place) => match place.as_bytes() {
                [digit @ b'0'..=b'9'] => Some(Key::Place(digit - b'0')),
                _ => None,
            },
            _ => None,
        },
    }
}

/// Ctrl+Alt+Delete, the attention key (the image's sandbox-windows.conf): its command list starts with this
/// nop, and sway has already taken every sandbox window out of fullscreen by the time the app hears it.
fn attention_binding(event: &Value) -> bool {
    event["binding"]["command"]
        .as_str()
        .and_then(|command| command.split(';').next())
        .is_some_and(|first| first.trim() == "nop intentic-attention")
}

fn pressed(app: &AppHandle, key: Key) {
    match key {
        Key::Place(0) => screen::show_own(app),
        Key::Place(digit) => screen::show_nth(app, digit),
        Key::Back => screen::turn(app, None),
        Key::Along(step) => screen::turn(app, Some(step)),
        Key::Send(step) => send(app, step),
        Key::Desktop => screen::desktop(app),
        Key::NewTab => screen::new_tab(app),
        Key::Room => screen::room(app),
        Key::Settings => {
            // A trusted sandbox's window filling the screen would hide them; nothing happens to any other.
            let _ = ipc::command("fullscreen disable");
            crate::windows::system_settings::requested(app, None);
        }
        Key::Capture(press) => super::capture::pressed(app, press),
        Key::Playing(press) => playing::pressed(app, press),
        // What the app draws the system on, in front with the keyboard, whatever had it.
        Key::Attention => match screen::label() {
            Some(label) => to_strip(&label),
            None => screen::show(app),
        },
    }
}

/// Whether swaybar's text bar is put away for this run of the app.
static TEXT_BAR_AWAY: AtomicBool = AtomicBool::new(false);

/// swaybar's text bar is the fallback: it is put away once a page that draws the system bar itself says so, by its
/// first `intentic://shell?status=hello` (only the page's own bar sends one), and the session's `keep` docks it again when the app
/// exits. Never on a face merely shown: an editor too old to draw the bar, or the offline page, would leave the screen
/// with none. Off the caller's thread; tried again at the next hello when sway did not take it.
pub(super) fn put_text_bar_away() {
    if TEXT_BAR_AWAY.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(|| {
        if ipc::command("bar mode invisible").is_err() {
            TEXT_BAR_AWAY.store(false, Ordering::SeqCst);
        }
    });
}

/* THE SANDBOXES ON THIS COMPUTER, as `ic` has them. */

/// The platform id `ic sandbox list --json` gives the sandbox `slug` on this machine. Pure.
fn platform_of<'a>(slug: &str, local: &'a Value) -> Option<&'a str> {
    local
        .as_array()?
        .iter()
        .find(|row| row["slug"].as_str() == Some(slug))?["platformId"]
        .as_str()
}

pub(super) fn local_sandboxes() -> Value {
    let mut command = std::process::Command::new("/usr/bin/ic");
    command.args(["sandbox", "list", "--json"]);
    intentic_bounded::capture(
        command,
        Duration::from_secs(5),
        intentic_bounded::Reach::Tree,
    )
    .ok()
    .filter(|ran| ran.success())
    .and_then(|ran| serde_json::from_str(&ran.stdout).ok())
    .unwrap_or(Value::Null)
}

/* THE MONITORS. */

/// The monitors that are on, left to right, the computer's own screen first. Pure.
fn monitors(outputs: &Value) -> Vec<Monitor> {
    let mut on: Vec<(bool, i64, Monitor)> = outputs
        .as_array()
        .into_iter()
        .flatten()
        .filter(|output| output["active"] == true)
        .filter_map(|output| {
            let id = output["name"].as_str()?;
            let own = ["eDP", "LVDS", "DSI"]
                .iter()
                .any(|kind| id.starts_with(kind));
            // A panel says a number for its model, which is no name to anybody.
            let model = output["model"].as_str().map(str::trim).unwrap_or_default();
            let is_name =
                !own && !model.is_empty() && !model.starts_with("0x") && model != "Unknown";
            let name = if is_name { model } else { "" };
            Some((
                !own,
                output["rect"]["x"].as_i64().unwrap_or_default(),
                Monitor {
                    id: id.to_string(),
                    name: name.to_string(),
                },
            ))
        })
        .collect();
    on.sort_by_key(|(is_other, x, _)| (*is_other, *x));
    on.into_iter().map(|(.., monitor)| monitor).collect()
}

/// How often sway is asked. It answers nobody while it lights a screen, which takes a slow computer with a USB dock longer than
/// an answer is waited for, and no more news comes of that screen.
const MONITOR_TRIES: u32 = 5;

fn look_at_monitors(app: &AppHandle) {
    for _ in 0..MONITOR_TRIES {
        match ipc::request(ipc::GET_OUTPUTS, "") {
            Ok(outputs) => return screen::monitors(app, &monitors(&outputs)),
            Err(error) => eprintln!("intentic: sway did not say which monitors there are: {error}"),
        }
    }
}

/// The monitor window `id` is on in `tree`. Pure.
fn output_of(tree: &Value, id: i64) -> Option<&str> {
    let outputs = tree["nodes"].as_array()?;
    let has = |output: &&Value| {
        let windows = intentic_sway_ipc::windows(output);
        windows
            .iter()
            .any(|window| window["id"].as_i64() == Some(id))
    };
    outputs.iter().find(has)?["name"].as_str()
}

/// The workspaces to go to where a monitor shows one that is no strip's: the one of its own strip. Pure.
fn left(workspaces: &Value, all: &[(String, u8, Option<String>)]) -> Vec<String> {
    let rows = workspaces.as_array().into_iter().flatten();
    rows.filter(|row| row["visible"] == true)
        .filter(|row| {
            let is_its = |nth: &u8| row["name"] == workspace(*nth).as_str();
            !all.iter().any(|(_, nth, _)| is_its(nth))
        })
        .filter_map(|row| {
            let output = row["output"].as_str()?;
            let own = all.iter().find(|(.., on)| on.as_deref() == Some(output))?;
            Some(workspace(own.1))
        })
        .collect()
}

/// The strips' windows in `tree`, each known by its title: never a sandbox's window that calls itself so, nor one that
/// floats. Pure.
fn strips(tree: &Value, all: &[(String, u8, Option<String>)]) -> Vec<Strip> {
    let windows = intentic_sway_ipc::windows(tree);
    let strip = |(label, nth, on): &(String, u8, Option<String>)| {
        let title = screen::title(*nth, on.is_none());
        let window = windows.iter().find(|window| {
            window["type"] == "con"
                && window["name"] == title.as_str()
                && intentic_sway_ipc::sandbox_tier(window).is_none()
        })?;
        Some(Strip {
            label: label.clone(),
            workspace: workspace(*nth),
            window: window["id"].as_i64()?,
            rect: Rect::of(window)?,
        })
    };
    all.iter().filter_map(strip).collect()
}

/// Whether `window` is the one a video of a page's plays on in: the engine has an app's name for every other. Pure.
fn is_small(window: &Value) -> bool {
    window["sandbox_engine"] == crate::browser::engine::container::ENGINE && window["app_id"] == ""
}

/// A small window that closed while its program runs on ([`Programs::passes`]), and whose tab is for the next one of that.
#[derive(Debug)]
struct Passing {
    tab: u32,
    was: Known,
    until: Instant,
}

impl Passing {
    /// Whether `next` is what the program is about: its own, or by what it calls itself where it started another for that. Pure.
    fn is_for(&self, next: &Known) -> bool {
        let is_same_app = self.was.app.is_some() && self.was.app == next.app;
        self.was.slug == next.slug && (self.was.pid == next.pid || is_same_app)
    }

    /// Whether it may come yet.
    fn may_come(&self) -> bool {
        Instant::now() < self.until && is_running(self.was.pid)
    }
}

fn is_running(pid: i64) -> bool {
    Path::new("/proc").join(pid.to_string()).exists()
}

/* THE ONE THREAD. */

struct Shell {
    app: AppHandle,
    programs: Programs,
    strips: Vec<Strip>,
    /// What sway was told of each strip's monitor.
    ruled: HashMap<String, String>,
    /// The strips' windows that were brought in sight on their monitors.
    in_sight: HashSet<i64>,
    local: Value,
    /// The app's main window was asked for, which may not be up yet.
    wants_own: bool,
    own: Option<i64>,
    /// The windows that have a tab, or had one that was closed.
    offered: HashSet<i64>,
    /// Asked to end by their tab, which stays until they do.
    ending: HashSet<i64>,
    passing: Vec<Passing>,
    /// The window that has the keyboard.
    typed_in: Option<i64>,
    /// Where the windows have holes, as sway was told last ([`Programs::holes`]).
    holes: Option<String>,
}

impl Shell {
    fn new(app: &AppHandle) -> Self {
        Shell {
            app: app.clone(),
            programs: Programs::default(),
            strips: Vec::new(),
            ruled: HashMap::new(),
            in_sight: HashSet::new(),
            local: Value::Null,
            wants_own: false,
            own: None,
            offered: HashSet::new(),
            ending: HashSet::new(),
            passing: Vec::new(),
            typed_in: None,
            holes: None,
        }
    }

    fn run(mut self, heard: &Receiver<Say>) {
        loop {
            // allow(product-polling): sway says nothing of a program that ended without a window. That is looked at for as long as
            // a tab is kept for it.
            let what = if self.passing.is_empty() {
                heard.recv().map_err(RecvTimeoutError::from)
            } else {
                heard.recv_timeout(LOOK_AT_PASSING)
            };
            let mut next = match what {
                Ok(what) => Some(what),
                Err(RecvTimeoutError::Timeout) => None,
                Err(RecvTimeoutError::Disconnected) => return,
            };
            // Whatever waits is heard before any of it is acted on: a drag of what divides two panes says a lot.
            while let Some(what) = next {
                self.hear(what);
                next = heard.try_recv().ok();
            }
            self.look_at_passing();
            self.settle();
        }
    }

    fn hear(&mut self, what: Say) {
        match what {
            Say::Sway(kind, event) => self.heard(kind, &event),
            Say::Began => {
                look_at_monitors(&self.app);
                super::new_screen::outputs_changed();
                self.look();
                self.look_at_workspaces();
            }
            Say::Gone => {
                for (window, _) in tabs::all(&self.app) {
                    tabs::gone(&self.app, window);
                }
                for passing in &self.passing {
                    tabs::none_came(&self.app, passing.tab);
                }
                *self = Shell::new(&self.app);
            }
            Say::Stands { label, front } => self.programs.stand(&label, front),
            Say::Strips => {
                self.look();
                self.look_at_workspaces();
            }
            Say::ToStrip(label) => {
                // What stands there is first where it is to be: a window that fills the screen is left by going to another.
                self.settle();
                self.go_to(&label);
            }
            Say::ToOwn => {
                self.wants_own = true;
                self.look();
            }
            Say::KeyboardTo(window) => {
                self.settle();
                // Once its dialog is gone, the keyboard is back at what had it before that.
                let mut to = vec![window, self.programs.typed_in(window)];
                to.dedup();
                let to = to.iter().map(|id| format!("[con_id={id}] focus"));
                sway(&to.collect::<Vec<_>>().join("; "));
            }
            Say::Ends { window, stays } => {
                if stays {
                    self.programs.gone(window);
                    self.offered.remove(&window);
                    sway(&format!(
                        "[con_id={window}] unmark, move container to workspace \"{APART}\""
                    ));
                } else {
                    self.ending.insert(window);
                    sway(&format!("[con_id={window}] kill"));
                }
            }
        }
    }

    fn heard(&mut self, kind: u32, event: &Value) {
        let change = event["change"].as_str().unwrap_or_default();
        let window = event["container"]["id"].as_i64();
        if kind == ipc::EVENT_WINDOW && matches!(change, "new" | "title") {
            super::cards::window_named(event["container"]["name"].as_str().unwrap_or_default());
        }
        match (kind, change) {
            (ipc::EVENT_BINDING, _) => {
                if let Some(key) = key(event) {
                    pressed(&self.app, key);
                }
            }
            (ipc::EVENT_OUTPUT, _) => {
                look_at_monitors(&self.app);
                super::new_screen::outputs_changed();
                self.programs.monitors_changed();
            }
            (ipc::EVENT_WORKSPACE, _) => self.look_at_workspaces(),
            (ipc::EVENT_WINDOW, "new") => self.look(),
            (ipc::EVENT_WINDOW, "close") => {
                let Some(window) = window else {
                    return;
                };
                self.offered.remove(&window);
                let was_asked = self.ending.remove(&window);
                if self.own == Some(window) {
                    self.own = None;
                }
                let passes = !was_asked && self.programs.passes(window);
                let passes = self.programs.get(window).filter(|_| passes).cloned();
                if self.programs.gone(window) && !passes.is_some_and(|was| self.pass(window, was)) {
                    tabs::gone(&self.app, window);
                }
                self.offer();
            }
            (ipc::EVENT_WINDOW, "title") => {
                let title = super::programs::called(&event["container"]);
                let Some(window) = window else {
                    return;
                };
                if self.programs.renamed(window, title.clone()) {
                    tabs::called(&self.app, window, &title, None);
                }
                // A strip is known by its title, which it may only have now.
                if self.strips.len() < screen::all().len() {
                    self.look();
                }
            }
            (ipc::EVENT_WINDOW, "fullscreen_mode") => {
                if let (Some(window), Some(mode)) =
                    (window, event["container"]["fullscreen_mode"].as_i64())
                {
                    self.programs.fullscreen(window, mode != 0);
                }
            }
            // The OS compositor's own (sway-tabs.patch).
            (ipc::EVENT_WINDOW, "size") => self.programs.took_size(&event["container"]),
            (ipc::EVENT_WINDOW, "focus") => {
                let Some(window) = window else {
                    return;
                };
                self.typed_in = Some(window);
                if let Some(strip) = self.strips.iter().find(|strip| strip.window == window) {
                    self.is_at(strip);
                } else if let Some(window) = self.programs.has_keys(window) {
                    tabs::has_keys(&self.app, window);
                }
            }
            _ => {}
        }
    }

    /// The tab of `window`, which is gone, is for the next one of its program's, where that may come. Whether it is.
    fn pass(&mut self, window: i64, was: Known) -> bool {
        if !is_running(was.pid) {
            return false;
        }
        let Some(tab) = tabs::gives_way(&self.app, window) else {
            return false;
        };
        let until = Instant::now() + PASSING;
        self.passing.push(Passing { tab, was, until });
        true
    }

    /// The tabs kept for a window that does not come go.
    fn look_at_passing(&mut self) {
        let app = &self.app;
        self.passing.retain(|passing| {
            let may_come = passing.may_come();
            if !may_come {
                tabs::none_came(app, passing.tab);
            }
            may_come
        });
    }

    /// The person is at `strip` now: unless the one they are to be at is on its way, and the keyboard with whatever is up yet.
    fn is_at(&self, strip: &Strip) {
        let is_up = |label: &String| self.strips.iter().any(|strip| strip.label == *label);
        if screen::label().as_ref().is_none_or(is_up) {
            screen::is_at(&strip.label);
        }
    }

    /// Every window sway has: the strips, and what is new among the others.
    fn look(&mut self) {
        let Ok(mut tree) = ipc::tree() else {
            return;
        };
        self.strips = strips(&tree, &screen::all());
        if self.put_on_monitors(&tree) {
            let Ok(now) = ipc::tree() else {
                return;
            };
            tree = now;
            self.strips = strips(&tree, &screen::all());
        }
        for window in intentic_sway_ipc::windows(&tree) {
            let Some(id) = window["id"].as_i64() else {
                continue;
            };
            let added = if intentic_sway_ipc::sandbox_tier(window).is_some() {
                let awaited = self.is_awaited(id, window);
                self.programs.opened(window, awaited)
            } else {
                self.own(id, window)
            };
            if added.is_none() {
                continue;
            }
            // What asks something of whoever closed its window's tab is to be seen, and what asks behind another tab where it may.
            if let Some(Kind::OverWindow(of)) = self.programs.get(id).map(|known| &known.kind) {
                if self.ending.contains(of) {
                    tabs::select(&self.app, *of);
                } else {
                    tabs::asks(&self.app, *of);
                }
            }
        }
        self.offer();
    }

    /// Whether a tab waits for `window`, a small one that would be taken for a dialog of whatever else its sandbox has open.
    fn is_awaited(&mut self, id: i64, window: &Value) -> bool {
        if window["type"] != "floating_con" || self.programs.get(id).is_some() {
            return false;
        }
        let slug = window["sandbox_app_id"].as_str();
        let sandbox = slug.and_then(|slug| self.platform(slug));
        sandbox.is_some_and(|sandbox| tabs::awaits(&self.app, &sandbox))
    }

    /// What is no sandbox's: the main window once it is asked for, a folder's window, and of the browser's engine a sign-in a
    /// page opened and a video's small window.
    fn own(&mut self, id: i64, window: &Value) -> Option<()> {
        let title = window["name"].as_str().unwrap_or_default();
        let in_tab = Kind::Tab { fixed: false };
        if window["pid"].as_u64() == Some(u64::from(std::process::id())) {
            if title == crate::frame::OWN {
                self.own = Some(id);
                let wanted = std::mem::take(&mut self.wants_own);
                if wanted && self.offered.contains(&id) {
                    tabs::select(&self.app, id);
                }
                return wanted.then(|| self.programs.add(window, in_tab, None))?;
            }
            let mut windows = self.app.webview_windows().into_iter();
            let is_folder = windows.any(|(label, window)| {
                crate::windows::is_local_window(&label)
                    && window.title().is_ok_and(|its| its == title)
            });
            return is_folder.then(|| self.programs.add(window, in_tab, None))?;
        }
        if is_small(window) {
            let (strip, _) = screen::front(&self.app)?;
            return self.programs.add(window, Kind::Small { strip }, None);
        }
        let is_strip = self.strips.iter().any(|strip| strip.window == id);
        let is_browsers = window["app_id"] == crate::browser::engine::CLASS;
        if !is_browsers || is_strip || title.starts_with(screen::STRIP) {
            return None;
        }
        let (strip, tab) = screen::front(&self.app)?;
        self.programs
            .add(window, Kind::OverTab { strip, tab }, None)
    }

    /// Each window that is to have a tab and has none yet, once there is a strip for it.
    fn offer(&mut self) {
        if self.strips.is_empty() {
            return;
        }
        let tabs = self.programs.tabs();
        let new = tabs.filter(|(window, _)| !self.offered.contains(window));
        let new: Vec<(i64, Known)> = new.map(|(window, known)| (window, known.clone())).collect();
        for (window, known) in new {
            let is_own = self.own == Some(window);
            let sandbox = known.slug.as_deref().and_then(|slug| self.platform(slug));
            let program = match &known.slug {
                Some(_) => Program::App,
                None if is_own => Program::Own,
                None => Program::Folder,
            };
            let asked = program != Program::App;
            let tab = self.tab_for(window, &known);
            let opened = Window {
                window,
                program,
                title: known.title,
                sandbox,
                app: known.app,
                tab,
            };
            tabs::opened(&self.app, &opened, asked);
            self.offered.insert(window);
        }
    }

    /// The tab that is `window`'s already: of a small one that stands over it from now on, or that made way for it.
    fn tab_for(&mut self, window: i64, known: &Known) -> Option<u32> {
        let offered = &mut self.offered;
        let small = self
            .programs
            .over(window)
            .find(|small| offered.remove(small));
        if let Some(tab) = small.and_then(|small| tabs::tab_of(&self.app, small)) {
            return Some(tab);
        }
        let at = self
            .passing
            .iter()
            .position(|passing| passing.is_for(known))?;
        Some(self.passing.remove(at).tab)
    }

    /// The person's sandbox that `ic` has as `slug`, asked of it again for one it did not know.
    fn platform(&mut self, slug: &str) -> Option<String> {
        let is_known = |local: &Value| {
            let mut rows = local.as_array().into_iter().flatten();
            rows.any(|row| row["slug"].as_str() == Some(slug))
        };
        if !is_known(&self.local) {
            self.local = local_sandboxes();
        }
        platform_of(slug, &self.local).map(str::to_string)
    }

    fn look_at_workspaces(&mut self) {
        let Ok(workspaces) = ipc::request(ipc::GET_WORKSPACES, "") else {
            return;
        };
        let rows = || workspaces.as_array().into_iter().flatten();
        let name = |row: &Value| row["name"].as_str().map(str::to_string);
        let up = rows().filter(|row| row["visible"] == true).filter_map(name);
        let up: HashSet<String> = up.collect();
        let at = rows().find(|row| row["focused"] == true).and_then(name);
        if let Some(strip) = self
            .strips
            .iter()
            .find(|strip| Some(&strip.workspace) == at.as_ref())
        {
            self.is_at(strip);
        }
        self.leave_what_is_no_strips(&workspaces);
        let is_news = {
            let mut seen = seen();
            let seen = seen.get_or_insert_with(Seen::default);
            std::mem::replace(&mut seen.workspaces, up.clone()) != up
        };
        if is_news {
            crate::shown::place_changed(&self.app);
        }
    }

    /// A monitor is left with a workspace that nothing is on where the strip of it went, with a monitor that did, say: what it
    /// shows is its own strip.
    fn leave_what_is_no_strips(&self, workspaces: &Value) {
        let left = left(workspaces, &screen::all());
        for workspace in &left {
            sway(&format!("workspace \"{workspace}\""));
        }
        if let Some(label) = screen::label().filter(|_| !left.is_empty()) {
            self.go_to(&label);
        }
    }

    /// Each strip's workspace on the monitor whose bar it is, and in sight there from when its window is up; the keyboard stays
    /// where it is. Whether anything was moved.
    fn put_on_monitors(&mut self, tree: &Value) -> bool {
        let mut moved = false;
        for (label, nth, monitor) in screen::all() {
            let Some(monitor) = monitor.filter(|id| !id.is_empty()) else {
                continue;
            };
            let workspace = workspace(nth);
            let rule = format!("workspace \"{workspace}\" output \"{monitor}\"");
            if self.ruled.get(&label) != Some(&rule) {
                sway(&rule);
                self.ruled.insert(label.clone(), rule);
            }
            let window = self.strips.iter().find(|strip| strip.label == label);
            let Some(window) = window.map(|strip| strip.window) else {
                continue;
            };
            if output_of(tree, window) != Some(monitor.as_str()) {
                sway(&format!(
                    "[con_id={window}] move workspace to output \"{monitor}\""
                ));
                moved = true;
            }
            if self.in_sight.insert(window) {
                sway(&format!("workspace \"{workspace}\""));
                moved = true;
            }
        }
        if moved {
            let windows = intentic_sway_ipc::windows(tree);
            let has_keys = windows.iter().find(|window| window["focused"] == true);
            match has_keys.and_then(|window| window["id"].as_i64()) {
                Some(window) => {
                    sway(&format!("[con_id={window}] focus"));
                }
                None => {
                    if let Some(label) = screen::label() {
                        self.go_to(&label);
                    }
                }
            }
        }
        moved
    }

    /// The strip of window `label` on the screen, with the keyboard; the window that fills its monitor meanwhile, a game say,
    /// is left to do so.
    fn go_to(&self, label: &str) {
        let Some((_, nth, _)) = screen::all().into_iter().find(|(own, ..)| own == label) else {
            return;
        };
        sway(&format!("workspace \"{}\"", workspace(nth)));
        let Ok(tree) = ipc::tree() else {
            return;
        };
        let is_full = intentic_sway_ipc::windows(&tree).into_iter().any(|window| {
            let id = window["id"].as_i64().unwrap_or_default();
            window["fullscreen_mode"].as_i64().unwrap_or_default() != 0
                && self.programs.stands_on(label, id)
        });
        let strip = self.strips.iter().find(|strip| strip.label == label);
        if let Some(strip) = strip.filter(|_| !is_full) {
            sway(&format!("[con_id={}] focus", strip.window));
        }
    }

    /// Every window where it is to be, and whoever asks told where that is.
    fn settle(&mut self) {
        let holes = Some(self.programs.holes(&self.strips));
        // Which of the dialogs something hangs over is by where they are.
        let hangs = holes != self.holes && self.programs.dialogs().next().is_some();
        if hangs || self.programs.moves_a_dialog(&self.strips) {
            if let Ok(tree) = ipc::tree() {
                self.programs.dragged(&intentic_sway_ipc::windows(&tree));
            }
        }
        self.programs.arrange(&self.strips, sway);
        if holes != self.holes && holes.as_deref().is_some_and(sway) {
            self.holes = holes;
            let typed_in = self.typed_in;
            if let Some(strip) = typed_in.and_then(|id| self.programs.covered(id, &self.strips)) {
                sway(&format!("[con_id={strip}] focus"));
            }
        }
        let own = self.own.and_then(|window| self.programs.seen(window));
        let own = own.map(|(workspace, _)| workspace.clone());
        let is_news = {
            let mut seen = seen();
            let seen = seen.get_or_insert_with(Seen::default);
            seen.strips.clone_from(&self.strips);
            seen.programs.clone_from(&self.programs);
            std::mem::replace(&mut seen.own, own.clone()) != own
        };
        for strip in &self.strips {
            let drawn = self.programs.drawn_on(strip, &self.strips);
            if draws(&strip.label, drawn.into_keys().collect()) {
                tabs::dialogs_changed(&self.app, &strip.label);
            }
        }
        if is_news {
            crate::shown::place_changed(&self.app);
        }
    }
}

/// Before the first window of the app is up.
pub(super) fn start(app: &AppHandle) {
    if std::env::var_os("SWAYSOCK").is_none() {
        return;
    }
    sway(&rules(std::process::id()));
    // How many strips the browser begins with.
    look_at_monitors(app);
    let (to, from) = std::sync::mpsc::channel();
    if SAY.set(to).is_err() {
        return;
    }
    super::new_screen::start(app);
    let shell = Shell::new(app);
    std::thread::spawn(move || shell.run(&from));
    // allow(product-polling): blocks on sway's events; the sleep is the retry after the subscription failed or the
    // session's socket went, until sway answers again (nothing announces it).
    std::thread::spawn(move || loop {
        if let Ok(mut events) = ipc::subscribe() {
            // Those open since before this app was.
            say(Say::Began);
            while let Ok((kind, event)) = ipc::read_frame(&mut events) {
                say(Say::Sway(kind, event));
            }
            say(Say::Gone);
        }
        std::thread::sleep(Duration::from_secs(3));
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const CONFIG: &str =
        include_str!("../../../../../_hosts/os/image/desktop/usr/lib/os/desktop/sway.conf");
    const SANDBOXES: &str = include_str!(
        "../../../../../_hosts/os/image/desktop/usr/lib/os/desktop/sandbox-windows.conf"
    );

    /// By the program itself, or by another that it started before it ended: the same app of the same sandbox.
    #[test]
    fn a_tab_is_kept_for_the_program_whose_small_window_closed_while_that_runs() {
        let known = |pid: i64, slug: &str, app: &str| {
            let mut programs = Programs::default();
            let window = json!({
                "id": 41, "pid": pid, "type": "con", "name": app, "app_id": app,
                "sandbox_engine": "dev.intentic.trusted-sandbox", "sandbox_app_id": slug,
                "rect": { "x": 0, "y": 0, "width": 300, "height": 350 },
            });
            programs.opened(&window, false).unwrap();
            programs.get(41).unwrap().clone()
        };
        let own = i64::from(std::process::id());
        let mut passing = Passing {
            tab: 3,
            was: known(own, "home", "discord"),
            until: Instant::now() + PASSING,
        };
        assert!(passing.is_for(&known(own, "home", "Discord (main)")));
        assert!(passing.is_for(&known(own + 1, "home", "discord")));
        assert!(!passing.is_for(&known(own + 1, "home", "gimp")));
        assert!(!passing.is_for(&known(own + 1, "lab", "discord")));
        assert!(passing.may_come());
        passing.until = Instant::now();
        assert!(!passing.may_come(), "it had its time");
        passing.until += PASSING;
        passing.was.pid = i64::MAX;
        assert!(!passing.may_come(), "no such process");
    }

    fn pressed_as(command: &str) -> Option<Key> {
        key(&json!({ "binding": { "command": command } }))
    }

    /// The image binds each, and the app answers exactly those.
    #[test]
    fn every_key_the_session_binds_is_one_the_app_answers() {
        for (bound, key) in [
            ("Mod4+0 nop intentic-space 0", Key::Place(0)),
            ("Mod4+9 nop intentic-space 9", Key::Place(9)),
            ("Mod4+Tab nop intentic-tab back", Key::Back),
            ("Mod4+Right nop intentic-tab next", Key::Along(1)),
            ("Mod4+Left nop intentic-tab previous", Key::Along(-1)),
            (
                "Mod4+Shift+Right nop intentic-tab to-next-monitor",
                Key::Send(1),
            ),
            (
                "Mod4+Shift+Left nop intentic-tab to-previous-monitor",
                Key::Send(-1),
            ),
            ("Mod4+d nop intentic-desktop", Key::Desktop),
            ("Mod4+t nop intentic-new-tab", Key::NewTab),
            ("Mod4+space nop intentic-chat", Key::Room),
            ("Mod4+i nop intentic-settings", Key::Settings),
        ] {
            assert!(
                CONFIG.contains(&format!("bindsym --to-code {bound}\n")),
                "{bound}"
            );
            let (_, command) = bound.split_once(' ').unwrap();
            assert_eq!(pressed_as(command), Some(key));
        }
        for (key, press) in [
            ("Play", playing::Press::Toggle),
            ("Pause", playing::Press::Stop),
            ("Stop", playing::Press::Stop),
            ("Next", playing::Press::Next),
            ("Prev", playing::Press::Previous),
        ] {
            let bound = format!("bindsym --locked XF86Audio{key} ");
            let line = CONFIG.lines().find_map(|line| line.strip_prefix(&bound));
            assert_eq!(line.and_then(pressed_as), Some(Key::Playing(press)));
        }
        for other in [
            "nop intentic-playing",
            "nop intentic-playing louder",
            "nop intentic-space 10",
            "nop intentic-space x",
            "nop intentic-space",
            "nop intentic-tab",
            "nop intentic-settings-other",
            "exec nop intentic-desktop",
        ] {
            assert_eq!(pressed_as(other), None, "{other}");
        }
    }

    #[test]
    fn a_tab_goes_from_monitor_to_monitor_as_they_stand() {
        let at = |x, y| Rect {
            x,
            y,
            width: 1920,
            height: 1080,
        };
        // A laptop with one screen at its left and one over it, a little to the right.
        let strips = || {
            vec![
                ("laptop".to_string(), at(0, 0)),
                ("left".to_string(), at(-1920, 0)),
                ("over".to_string(), at(10, -1080)),
            ]
        };
        let to = |from: &str, step| beside(strips(), from, step);
        assert_eq!(to("laptop", 1).as_deref(), Some("over"));
        assert_eq!(to("laptop", -1).as_deref(), Some("left"));
        assert_eq!(to("over", 1).as_deref(), Some("left"));
        assert_eq!(to("left", -1).as_deref(), Some("over"));
        assert_eq!(to("gone", 1), None);
        assert_eq!(beside(strips()[..1].to_vec(), "laptop", 1), None);
    }

    /// The image binds the attention key so no window can hold it, and the app answers its nop.
    #[test]
    fn the_attention_key_is_bound_past_any_window_and_the_app_answers_it() {
        let line = SANDBOXES
            .lines()
            .find(|line| line.contains("nop intentic-attention"))
            .expect("the attention key is bound");
        assert!(line.starts_with(
            "bindsym --to-code --inhibited --locked Ctrl+Mod1+Delete nop intentic-attention;"
        ));
        let command = line.split_once("Ctrl+Mod1+Delete ").unwrap().1;
        assert_eq!(pressed_as(command), Some(Key::Attention));
        assert_eq!(pressed_as("nop intentic-attention"), Some(Key::Attention));
        assert_eq!(pressed_as("nop intentic-attention-other"), None);
        assert_eq!(pressed_as("exec nop intentic-attention"), None);
    }

    /// A strip's window is a host program's, tiled: never one that floats, nor a sandbox's that calls itself so.
    #[test]
    fn a_window_that_only_calls_itself_a_strip_is_none() {
        let window = |id: i64, kind: &str, sandbox: Value| {
            json!({
                "type": kind, "id": id, "pid": 3, "name": "Intentic Browser 2", "sandbox_engine": sandbox,
                "rect": { "x": 1920, "y": 0, "width": 1280, "height": 1024 },
            })
        };
        let tree = |windows: Vec<Value>| json!({ "type": "root", "nodes": [{ "type": "output", "name": "DP-2", "nodes": windows }] });
        let all = vec![("browser-7".to_string(), 1, Some("DP-2".to_string()))];
        let impostors = vec![
            window(5, "con", json!("dev.intentic.sandbox")),
            window(6, "floating_con", Value::Null),
        ];
        assert_eq!(strips(&tree(impostors.clone()), &all), Vec::new());
        let mut with_it = impostors;
        with_it.push(window(7, "con", Value::Null));
        let tree = tree(with_it);
        let strips = strips(&tree, &all);
        assert_eq!(
            (strips.len(), strips[0].window, strips[0].rect.x),
            (1, 7, 1920)
        );
        assert_eq!(strips[0].workspace, "2:Intentic Browser");
        // The private tabs' window says so in its title, which is how it is left out of what is kept of the screen.
        let private = vec![("browser-8".to_string(), 1, None)];
        assert_eq!(self::strips(&tree, &private), Vec::new());
        assert_eq!(output_of(&tree, 7), Some("DP-2"));
        assert_eq!(output_of(&tree, 8), None);
    }

    /// The strip of a monitor that went leaves its workspace on one that is left, empty.
    #[test]
    fn a_monitor_shows_its_own_strip_where_another_ones_is_gone() {
        let row = |name: &str, output: &str, visible: bool| json!({ "name": name, "output": output, "visible": visible });
        let on = |id: &str| Some(id.to_string());
        let strip = |nth: u8, on: Option<String>| (format!("browser-{nth}"), nth, on);
        let left_over = json!([
            row("1:Intentic Browser", "DP-1", false),
            row("2:Intentic Browser", "DP-1", true),
        ]);
        let one = [strip(0, on("DP-1"))];
        assert_eq!(left(&left_over, &one), ["1:Intentic Browser"]);
        // The other monitor's own, and the private tabs' wherever they are up.
        let two = [strip(0, on("DP-2")), strip(1, on("DP-1"))];
        assert!(left(&left_over, &two).is_empty());
        let private = [strip(0, on("DP-1")), strip(1, None)];
        assert!(left(&left_over, &private).is_empty());
        assert!(left(&Value::Null, &one).is_empty());
    }

    #[test]
    fn the_computers_own_screen_comes_first_and_the_others_as_they_stand() {
        let output = |name: &str, model: &str, x: i64, active: bool| json!({ "name": name, "model": model, "active": active, "rect": { "x": x } });
        let said = monitors(&json!([
            output("DP-3", "DELL U2720Q", 3840, true),
            output("DP-1", "0x0A3B", 0, true),
            output("eDP-1", "ATNA33", 1920, true),
            output("HDMI-A-1", "TV", 0, false),
        ]));
        let said: Vec<(&str, &str)> = said
            .iter()
            .map(|monitor| (monitor.id.as_str(), monitor.name.as_str()))
            .collect();
        assert_eq!(said, [("eDP-1", ""), ("DP-1", ""), ("DP-3", "DELL U2720Q")]);
        assert!(monitors(&Value::Null).is_empty());
    }

    #[test]
    fn each_strip_has_a_workspace_and_every_other_window_waits_out_of_sight_or_floats() {
        let rules = rules(12);
        for rule in [
            "assign [title=\"^Intentic Browser( [(]private[)])?$\"] workspace \"1:Intentic Browser\"",
            "assign [title=\"^Intentic Browser 9( [(]private[)])?$\"] workspace \"9:Intentic Browser\"",
            "title=\"^(?!(Intentic Browser( [0-9])?( [(]private[)])?|Intentic page)$)\"]",
            "assign [pid=12 title=\"^Intentic page$\"] workspace \"99:Out of sight\"",
            "assign [sandbox_engine=\"^(?!dev.intentic.browser$).+\"] workspace \"99:Out of sight\"",
            "for_window [sandbox_engine=\"^dev.intentic.browser$\" app_id=\"^$\"] \"floating enable\"",
            "no_focus [sandbox_engine=\"^dev.intentic.browser$\" app_id=\"^$\"]",
        ] {
            assert!(rules.contains(rule), "{rule}");
        }
        // Whether a sandbox's window is a dialog is sway's word, which no rule of this app's writes over.
        assert!(!rules.contains("$).+\"] \"floating"));
        assert!(!SANDBOXES.contains("floating disable"));
    }

    #[test]
    fn a_sandbox_is_known_by_the_name_ic_has_for_it() {
        let local = json!([{ "slug": "home", "platformId": "box-a" }, { "slug": "lab", "platformId": null }]);
        assert_eq!(platform_of("home", &local), Some("box-a"));
        assert_eq!(
            (platform_of("lab", &local), platform_of("x", &local)),
            (None, None)
        );
    }
}
