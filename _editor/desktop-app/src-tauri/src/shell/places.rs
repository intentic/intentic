//! INTENTIC OS'S TWO PLACES. The whole screen is one of two windows at a time: Intentic Browser, which the computer starts
//! with (browser/screen.rs), and This computer, the app's own window (frame.rs). Each fills a workspace of sway's that is its
//! own, is known there by the title it wears for as long as it runs, and is what a press on the strip or a key goes to.
//! Everything else on the screen floats over both and stays as the reader goes from one to the other: the browser's other
//! windows, the app's cards, a folder's window, the windows of the sandboxes' own programs.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::browser::native::Native;
use crate::browser::screen;
use crate::setup_link::ShellTarget;
use crate::state::AppState;
use crate::sway as ipc;
use crate::windows::present::{Asked, Press};
use crate::windows::{HOME, WORKSPACE};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Place {
    Browser,
    Computer,
}

impl Place {
    /// Its workspace's name, by which swaybar's text bar lists it where no page draws one. The image binds Super+0 to 9.
    fn workspace(self) -> &'static str {
        match self {
            Place::Browser => "1:Intentic Browser",
            Place::Computer => "0:This computer",
        }
    }

    /// The title of the window that fills it.
    fn window(self) -> &'static str {
        match self {
            Place::Browser => crate::browser::NAME,
            Place::Computer => crate::frame::PLACE,
        }
    }

    fn of(workspace: &str) -> Option<Self> {
        [Place::Browser, Place::Computer]
            .into_iter()
            .find(|place| place.workspace() == workspace)
    }

    /// The place page `label` is drawn in, where it is drawn in one of them only.
    fn drawing(label: &str) -> Option<Self> {
        if label == HOME || label == WORKSPACE {
            Some(Place::Computer)
        } else {
            screen::is(label).then_some(Place::Browser)
        }
    }
}

/// The place on the screen, or on its way there.
static HERE: Mutex<Option<Place>> = Mutex::new(None);

fn here() -> Option<Place> {
    *HERE.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Whether page `label` is on the screen, as far as the place it is drawn in goes.
pub(super) fn shows(label: &str) -> bool {
    match (Place::drawing(label), here()) {
        (Some(drawn_in), Some(here)) => drawn_in == here,
        _ => true,
    }
}

/// `place` is the one on the screen now: whether it was not.
fn arrive(app: &AppHandle, place: Place) -> bool {
    let before = HERE
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .replace(place);
    if before == Some(place) {
        return false;
    }
    crate::shown::place_changed(app);
    // What is in front there is not here.
    crate::dock::changed(app);
    true
}

/// What sway is told before the first window is up: each place's window opens in its own workspace, whichever is on the
/// screen, and any other floats and stays as the places change. A sandbox's is known by who sway says drew it, whatever
/// it calls itself. The commands of a rule are in quotes: sway ends a rule at a bare comma, and does what follows at once.
fn rules() -> String {
    let of = |place: Place| {
        format!(
            "assign [title=\"^{}$\"] workspace \"{}\"",
            place.window(),
            place.workspace()
        )
    };
    let floats = "\"floating enable, sticky enable\"";
    [
        of(Place::Browser),
        of(Place::Computer),
        format!(
            "for_window [title=\"^(?!({}|{})$)\"] {floats}",
            Place::Browser.window(),
            Place::Computer.window()
        ),
        format!("for_window [sandbox_engine=\".+\"] {floats}"),
    ]
    .join("; ")
}

/// The window that fills `place` in a tree from `GET_TREE`. Pure.
fn window_of(tree: &Value, place: Place) -> Option<i64> {
    intentic_sway_ipc::windows(tree)
        .into_iter()
        .find(|window| {
            window["type"] == "con"
                && window["name"] == place.window()
                && intentic_sway_ipc::sandbox_tier(window).is_none()
        })?["id"]
        .as_i64()
}

/// The commands that put `place` on the screen, the keyboard in its `window` where it has one yet. A window that fills the
/// screen on its own, as a trusted sandbox's may, would hide it.
fn there(place: Place, window: Option<i64>) -> String {
    let mut commands = format!("fullscreen disable; workspace \"{}\"", place.workspace());
    if let Some(id) = window {
        commands.push_str(&format!("; [con_id={id}] focus"));
    }
    commands
}

/// `place` on the screen, in front of whatever floats there.
pub(super) fn go(app: &AppHandle, place: Place) {
    arrive(app, place);
    let window = ipc::request(ipc::GET_TREE, "")
        .ok()
        .and_then(|tree| window_of(&tree, place));
    if let Err(error) = ipc::command(&there(place, window)) {
        eprintln!("intentic: sway did not go to {place:?}: {error}");
    }
}

/// What a place holds opened, where its window is not up.
fn open_place(app: &AppHandle, place: Place) {
    match place {
        Place::Browser => screen::show(app),
        Place::Computer => to_computer(app),
    }
}

/// This computer: its first visit opens nothing there yet, each one after finds it as it was left, and asked for while it
/// is on the screen it is its devices.
fn to_computer(app: &AppHandle) {
    static VISITED: AtomicBool = AtomicBool::new(false);
    let app = app.clone();
    let _ = app.clone().run_on_main_thread(move || {
        let press = Press::by(Asked::Shell);
        let there = here() == Some(Place::Computer) && crate::frame::shown() == Some(HOME);
        if there {
            crate::windows::show_device(&app, press);
        } else if VISITED.swap(true, Ordering::SeqCst) {
            crate::windows::show_home(&app, press);
        } else {
            let route = crate::windows::THIS_COMPUTER_DESKTOP_ROUTE;
            crate::windows::show_home_route(&app, press, route);
        }
    });
}

pub(super) fn open(app: &AppHandle, target: ShellTarget) {
    match target {
        ShellTarget::Device => to_computer(app),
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
    /// Super+0 to 9: This computer, and the sandboxes as the strip counts them.
    Place(u8),
    /// Super+D.
    NewTab,
    /// Super+Space.
    NewChat,
    /// Super+I.
    Settings,
    Attention,
}

fn key(event: &Value) -> Option<Key> {
    let command = event["binding"]["command"].as_str()?;
    if attention_binding(event) {
        return Some(Key::Attention);
    }
    match command.strip_prefix("nop intentic-")? {
        "desktop" => Some(Key::NewTab),
        "chat" => Some(Key::NewChat),
        "settings" => Some(Key::Settings),
        other => match other.strip_prefix("space ")?.as_bytes() {
            [digit @ b'0'..=b'9'] => Some(Key::Place(digit - b'0')),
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
        Key::Place(0) => to_computer(app),
        Key::Place(digit) => screen::show_nth(app, digit),
        Key::NewTab => screen::new_tab(app),
        Key::NewChat => screen::new_chat(app),
        Key::Settings => {
            // A trusted sandbox's window filling the screen would hide them; nothing happens to any other.
            let _ = ipc::command("fullscreen disable");
            crate::windows::system_settings::requested(app, None);
        }
        // What the app draws the system on, in front with the keyboard, whatever had it.
        Key::Attention => match here() {
            Some(place) => go(app, place),
            None => screen::show(app),
        },
    }
}

/// sway put another workspace on the screen: a place gone to by sway's own key (Super+Tab), opened where nothing of it is up
/// yet. One this app went to is there already.
fn switched(app: &AppHandle) {
    let Some(place) = focused_name().as_deref().and_then(Place::of) else {
        return;
    };
    if !arrive(app, place) {
        return;
    }
    let up = ipc::request(ipc::GET_TREE, "").is_ok_and(|tree| window_of(&tree, place).is_some());
    if !up {
        open_place(app, place);
    }
}

fn focused_name() -> Option<String> {
    ipc::request(ipc::GET_WORKSPACES, "")
        .ok()?
        .as_array()?
        .iter()
        .find(|row| row["focused"] == true)?["name"]
        .as_str()
        .map(str::to_string)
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

/* THE WINDOWS OF THE SANDBOXES' PROGRAMS. */

/// The platform id `ic sandbox list --json` gives the sandbox `slug` on this machine. Pure.
fn platform_of<'a>(slug: &str, local: &'a Value) -> Option<&'a str> {
    local
        .as_array()?
        .iter()
        .find(|row| row["slug"].as_str() == Some(slug))?["platformId"]
        .as_str()
}

/// The windows of the sandboxes' apps on the screen, as sway attests whose each is, for the strip. Pure.
fn native_windows(tree: &Value, local: &Value) -> Vec<Native> {
    const LONGEST: usize = 200;
    intentic_sway_ipc::windows(tree)
        .into_iter()
        .filter(|window| intentic_sway_ipc::sandbox_tier(window).is_some())
        .filter_map(|window| {
            let slug = window["sandbox_app_id"].as_str()?;
            let called = [
                &window["name"],
                &window["app_id"],
                &window["sandbox_app_id"],
            ]
            .into_iter()
            .find_map(|name| name.as_str().map(str::trim).filter(|name| !name.is_empty()))?;
            Some(Native {
                window: window["id"].as_i64()?,
                sandbox: platform_of(slug, local).map(str::to_string),
                name: called.chars().take(LONGEST).collect(),
                front: window["focused"] == true,
            })
        })
        .collect()
}

/// Whether a sway event can hand the keyboard to another window: focus itself, a window opening, closing or moving
/// away, a place chosen. Pure.
fn moves_focus(kind: u32, event: &Value) -> bool {
    match kind {
        ipc::EVENT_WINDOW => matches!(
            event["change"].as_str(),
            Some("focus" | "new" | "close" | "move")
        ),
        ipc::EVENT_WORKSPACE => event["change"] == "focus",
        _ => false,
    }
}

/// Whether an app's window is called something else now, which its tab says. Pure.
fn renames(kind: u32, event: &Value) -> bool {
    kind == ipc::EVENT_WINDOW
        && matches!(event["change"].as_str(), Some("title" | "app_id"))
        && intentic_sway_ipc::sandbox_tier(&event["container"]).is_some()
}

fn local_sandboxes() -> Value {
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

/// How long what `ic` said of the sandboxes here is taken for true.
const LOCAL_FOR: Duration = Duration::from_secs(10);

/// The sandboxes on this computer, asked of `ic` when a window of theirs says something and the last answer is old.
#[derive(Default)]
struct Local {
    known: Value,
    asked: Option<Instant>,
}

impl Local {
    fn refresh(&mut self) {
        if self.asked.is_none_or(|asked| asked.elapsed() >= LOCAL_FOR) {
            self.known = local_sandboxes();
            self.asked = Some(Instant::now());
        }
    }

    /// Tell the strip which windows they have open, and which has the keyboard.
    fn tell_windows(&mut self, app: &AppHandle) {
        let Ok(tree) = ipc::request(ipc::GET_TREE, "") else {
            return;
        };
        if !native_windows(&tree, &self.known).is_empty() {
            self.refresh();
        }
        crate::browser::native::heard(app, native_windows(&tree, &self.known));
    }
}

/// Before the first window of the app is up.
pub(super) fn start(app: &AppHandle) {
    if std::env::var_os("SWAYSOCK").is_none() {
        return;
    }
    if let Err(error) = ipc::command(&rules()) {
        eprintln!("intentic: sway did not take where the windows go: {error}");
    }
    let handle = app.clone();
    // allow(product-polling): blocks on sway's events; the sleep is the retry after the subscription failed or the
    // session's socket went, until sway answers again (nothing announces it).
    std::thread::spawn(move || loop {
        if let Ok(mut events) = ipc::subscribe() {
            let mut local = Local::default();
            // Those open since before this app was.
            local.tell_windows(&handle);
            while let Ok((kind, event)) = ipc::read_frame(&mut events) {
                match kind {
                    ipc::EVENT_BINDING => {
                        if let Some(key) = key(&event) {
                            pressed(&handle, key);
                        }
                    }
                    ipc::EVENT_WORKSPACE if event["change"] == "focus" => {
                        crate::dock::keyboard_went(None);
                        crate::dock::arranged(&handle);
                        switched(&handle);
                    }
                    ipc::EVENT_WINDOW if event["change"] == "focus" => {
                        crate::dock::keyboard_went(Some(&event["container"]));
                    }
                    _ => {}
                }
                if moves_focus(kind, &event) || renames(kind, &event) {
                    local.tell_windows(&handle);
                }
            }
            // The session is gone, and with it whatever window had the keyboard.
            crate::browser::native::heard(&handle, Vec::new());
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

    fn pressed_as(command: &str) -> Option<Key> {
        key(&json!({ "binding": { "command": command } }))
    }

    /// The image binds each, and the app answers exactly those.
    #[test]
    fn every_key_the_session_binds_is_one_the_app_answers() {
        for (bound, key) in [
            ("Mod4+0 nop intentic-space 0", Key::Place(0)),
            ("Mod4+9 nop intentic-space 9", Key::Place(9)),
            ("Mod4+d nop intentic-desktop", Key::NewTab),
            ("Mod4+space nop intentic-chat", Key::NewChat),
            ("Mod4+i nop intentic-settings", Key::Settings),
        ] {
            assert!(
                CONFIG.contains(&format!("bindsym --to-code {bound}\n")),
                "{bound}"
            );
            let (_, command) = bound.split_once(' ').unwrap();
            assert_eq!(pressed_as(command), Some(key));
        }
        for other in [
            "nop intentic-space 10",
            "nop intentic-space x",
            "nop intentic-space",
            "nop intentic-settings-other",
            "exec nop intentic-desktop",
        ] {
            assert_eq!(pressed_as(other), None, "{other}");
        }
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

    #[test]
    fn a_place_is_a_workspace_and_the_window_that_fills_it() {
        for place in [Place::Browser, Place::Computer] {
            assert_eq!(Place::of(place.workspace()), Some(place));
        }
        assert_eq!(Place::of("1"), None);
        assert_eq!(Place::drawing(HOME), Some(Place::Computer));
        assert_eq!(Place::drawing("files-1"), None, "it floats over both");
        assert_eq!(
            there(Place::Computer, Some(7)),
            "fullscreen disable; workspace \"0:This computer\"; [con_id=7] focus"
        );
        assert_eq!(
            there(Place::Browser, None),
            "fullscreen disable; workspace \"1:Intentic Browser\""
        );
    }

    /// The window that fills a place is a host program's, tiled there: never one that floats, nor a sandbox's that calls
    /// itself so.
    #[test]
    fn a_window_that_only_calls_itself_a_place_is_none() {
        let window = |id: i64, kind: &str, sandbox: Value| json!({"type":kind,"id":id,"pid":3,"name":"This computer","sandbox_engine":sandbox});
        let tree = |windows: Vec<Value>| json!({"type":"root","nodes":[{"type":"workspace","nodes":windows}]});
        let impostors = vec![
            window(5, "con", json!("dev.intentic.sandbox")),
            window(6, "floating_con", Value::Null),
        ];
        assert_eq!(window_of(&tree(impostors.clone()), Place::Computer), None);
        let mut with_it = impostors;
        with_it.push(window(7, "con", Value::Null));
        assert_eq!(window_of(&tree(with_it.clone()), Place::Computer), Some(7));
        assert_eq!(window_of(&tree(with_it), Place::Browser), None);
    }

    #[test]
    fn each_place_keeps_its_own_window_and_the_rest_float_over_both() {
        assert_eq!(
            rules(),
            "assign [title=\"^Intentic Browser$\"] workspace \"1:Intentic Browser\"; \
             assign [title=\"^This computer$\"] workspace \"0:This computer\"; \
             for_window [title=\"^(?!(Intentic Browser|This computer)$)\"] \"floating enable, sticky enable\"; \
             for_window [sandbox_engine=\".+\"] \"floating enable, sticky enable\""
        );
    }

    #[test]
    fn the_strip_hears_every_window_of_a_sandboxs_app_and_no_other() {
        let local = json!([{"slug":"home","platformId":"box-a"},{"slug":"lab","platformId":null}]);
        let tree = json!({"type":"root","nodes":[{"type":"workspace","nodes":[
            {"type":"con","id":7,"pid":3,"name":"Blender","focused":true,"sandbox_engine":"dev.intentic.trusted-sandbox","sandbox_app_id":"home"},
            {"type":"con","id":8,"pid":4,"name":" ","app_id":"doom","sandbox_engine":"dev.intentic.sandbox","sandbox_app_id":"lab"},
            {"type":"floating_con","id":9,"pid":5,"name":"home","app_id":"dev.intentic.sandbox"},
        ]}]});
        assert_eq!(
            native_windows(&tree, &local),
            vec![
                Native {
                    window: 7,
                    sandbox: Some("box-a".into()),
                    name: "Blender".into(),
                    front: true
                },
                Native {
                    window: 8,
                    sandbox: None,
                    name: "doom".into(),
                    front: false
                },
            ]
        );
        let titled = |container: Value| json!({"change":"title","container":container});
        assert!(renames(
            ipc::EVENT_WINDOW,
            &titled(tree["nodes"][0]["nodes"][0].clone())
        ));
        assert!(!renames(
            ipc::EVENT_WINDOW,
            &titled(tree["nodes"][0]["nodes"][2].clone())
        ));
    }

    #[test]
    fn the_keyboard_moves_as_windows_and_places_do() {
        assert!(moves_focus(ipc::EVENT_WINDOW, &json!({"change":"focus"})));
        assert!(moves_focus(
            ipc::EVENT_WORKSPACE,
            &json!({"change":"focus"})
        ));
        assert!(!moves_focus(ipc::EVENT_WINDOW, &json!({"change":"title"})));
        assert!(!moves_focus(ipc::EVENT_BINDING, &json!({"change":"run"})));
    }
}
