//! WHERE THE DOCK STANDS. Its window is sway's to place, as every other on that screen (browser/afloat.rs), and floats over
//! both of its places (shell/places.rs), along the bottom from side to side. sway leaves the strip it is on ([`STRIP`]) to
//! it by a gap no other window goes into; one that fills the screen lies over it.
//!
//! The window reaches higher than that strip, for what stands up out of it: the icon under the pointer, its name, a menu.
//! Nothing is drawn there otherwise, and a press there is for what is under it ([`reach`]).
//!
//! It never keeps the keyboard. On this screen that goes along with the pointer, and an address half typed is selected whole
//! as its window has the keyboard back, so a word went that was being typed as the pointer rested here: while there is a dock
//! the keyboard goes where a press says, and from the dock back to the window that had it ([`keyboard_went`]).

use crate::labels::DOCK;
use crate::sway;
use crate::windows::{bounds, local_pages};
use gtk::prelude::*;
use serde_json::Value;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Mutex, Once, PoisonError};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow, WindowEvent};

/// The window's own title, which nobody sees and it is found by.
const TITLE: &str = "Intentic dock";

/// How much of the bottom of the screen is its own, in the screen's own pixels.
pub(super) const STRIP: u32 = 84;

/// How high its window is: no higher than its strip where none can be seen through (rendering.rs), and what would stand up
/// out of it is then drawn in it, or not at all.
fn tall() -> u32 {
    if crate::rendering::see_through() {
        300
    } else {
        STRIP
    }
}

/// A window just built is sway's within this.
const TICKS: u32 = 200;
const TICK: Duration = Duration::from_millis(16);

fn say(command: &str) -> bool {
    let said = sway::command(command);
    if let Err(error) = &said {
        eprintln!("intentic: sway did not take `{command}`: {error}");
    }
    said.is_ok()
}

/* ITS LIFE, on the main thread. */

pub(super) fn put_up(app: &AppHandle) {
    if app.get_webview_window(DOCK).is_some() {
        return;
    }
    static SAID: Once = Once::new();
    SAID.call_once(|| {
        say(&format!("no_focus [title=\"^{TITLE}$\"]"));
        follow_screens();
    });
    // As wide as sway makes it a moment later (`stand`).
    let width = bounds::work_area(app).map_or(1280.0, |area| area.size.0);
    let size = (width, f64::from(tall()));
    let window = match local_pages::build_dock_window(app, DOCK, TITLE, size) {
        Ok(window) => window,
        Err(error) => {
            eprintln!("intentic: the dock could not be drawn: {error}");
            return;
        }
    };
    reach(&window, 0, false);
    window.on_window_event({
        let window = window.clone();
        move |event| {
            if matches!(event, WindowEvent::Resized(_)) {
                take_pointer(&window);
            }
        }
    });
    hear_pointer(&window);
    std::thread::spawn(|| {
        // allow(product-polling): bounded wait for sway to map a window just built, as browser/afloat.rs waits for its own
        for _ in 0..TICKS {
            if stand() {
                return;
            }
            std::thread::sleep(TICK);
        }
        eprintln!("intentic: sway never showed the dock");
    });
}

pub(super) fn take_down(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(DOCK) {
        holds(false);
        let _ = window.destroy();
    }
}

/* ITS PLACE. */

/// The gap along the bottom of the screen, on the workspaces there are and on one that is made later; and the keyboard not
/// along with the pointer for as long, which it is of sway's own (a test reads that the session leaves it so).
pub(super) fn has_room(has: bool) {
    let (gap, follows) = if has { (STRIP, "no") } else { (0, "yes") };
    say(&format!("gaps bottom {gap}; gaps bottom all set {gap}"));
    say(&format!("focus_follows_mouse {follows}"));
}

fn is_dock(window: &Value) -> bool {
    window["pid"].as_u64() == Some(u64::from(std::process::id()))
        && window["name"].as_str() == Some(TITLE)
}

#[derive(Debug, PartialEq, Eq)]
enum Stands {
    There,
    /// And this has it there.
    Elsewhere(String),
}

/// Whether the dock in `tree` stands along the bottom of the screen it is on; nothing where there is none. Pure, but for
/// whose window it is.
fn standing(tree: &Value, tall: u32, is_dock: impl Fn(&Value) -> bool) -> Option<Stands> {
    tree["nodes"].as_array()?.iter().find_map(|output| {
        let windows = intentic_sway_ipc::windows(output);
        let window = windows.into_iter().find(|window| is_dock(window))?;
        let id = window["id"].as_i64()?;
        let sides = |of: &Value| {
            let side = |side: &str| of["rect"][side].as_i64();
            Some((side("x")?, side("y")?, side("width")?, side("height")?))
        };
        let (x, y, width, height) = sides(output)?;
        let tall = i64::from(tall);
        let place = (x, y + height - tall, width, tall);
        if sides(window) == Some(place) {
            return Some(Stands::There);
        }
        Some(Stands::Elsewhere(format!(
            "[con_id={id}] resize set {width} px {tall} px, move absolute position {x} px {} px",
            place.1
        )))
    })
}

/// Has it stand where it is to, and answers whether sway has it.
fn stand() -> bool {
    let tree = sway::tree().ok();
    match tree.and_then(|tree| standing(&tree, tall(), is_dock)) {
        Some(Stands::Elsewhere(command)) => say(&command),
        there => there.is_some(),
    }
}

/// sway arranged the screen anew, of which it says nothing itself: a window that fills a place of it has another size, or
/// the other place is in front. It moves what floats by as much as a bar gone leaves more room, and the dock off its strip.
pub(crate) fn arranged(app: &AppHandle) {
    if app.get_webview_window(DOCK).is_some() {
        std::thread::spawn(stand);
    }
}

/// A screen plugged in, turned or set to another size: the dock goes along with it. On the main thread.
fn follow_screens() {
    let Some(screen) = gtk::gdk::Screen::default() else {
        return;
    };
    let again = |_: &gtk::gdk::Screen| {
        std::thread::spawn(stand);
    };
    screen.connect_monitors_changed(again);
    screen.connect_size_changed(again);
}

/* THE POINTER AND THE KEYBOARD. */

/// How far up from the bottom the pointer is the dock's.
static REACH: AtomicU32 = AtomicU32::new(0);

/// It has the keyboard until it is done with it.
static HOLDS: AtomicBool = AtomicBool::new(false);

/// The window that has the keyboard, or had it before the dock did.
static KEYBOARD: Mutex<Option<i64>> = Mutex::new(None);

/// On the main thread.
pub(super) fn reach(window: &WebviewWindow, height: u32, keyboard: bool) {
    REACH.store(height, Ordering::SeqCst);
    take_pointer(window);
    holds(keyboard);
}

fn take_pointer(window: &WebviewWindow) {
    use gtk::cairo::{RectangleInt, Region};
    let Ok(window) = window.gtk_window() else {
        return;
    };
    let (width, tall) = window.size();
    let height = i32::try_from(REACH.load(Ordering::SeqCst)).map_or(tall, |own| own.min(tall));
    let own = RectangleInt::new(0, tall - height, width, height);
    window.input_shape_combine_region(Some(&Region::create_rectangle(&own)));
}

/// The page hears where along it the pointer came in, and when that is gone: WebKit tells it of a pointer that went as of
/// one more move to where it last was, so what was under it would stay large.
fn hear_pointer(window: &WebviewWindow) {
    let app = window.app_handle().clone();
    let tell = move |at: Option<f64>| {
        let _ = app.emit_to(DOCK, super::POINTER_EVENT, at);
        gtk::glib::Propagation::Proceed
    };
    let heard = window.with_webview(move |view| {
        let view = view.inner();
        let came = tell.clone();
        view.connect_enter_notify_event(move |_, event| came(Some(event.position().0)));
        view.connect_leave_notify_event(move |_, _| tell(None));
    });
    if let Err(error) = heard {
        eprintln!("intentic: the dock does not hear the pointer leave: {error}");
    }
}

fn holds(keyboard: bool) {
    if HOLDS.swap(keyboard, Ordering::SeqCst) == keyboard {
        return;
    }
    std::thread::spawn(move || {
        if keyboard {
            let own = format!("[pid={} title=\"^{TITLE}$\"] focus", std::process::id());
            say(&own);
        } else {
            give_back();
        }
    });
}

fn give_back() {
    let had = *KEYBOARD.lock().unwrap_or_else(PoisonError::into_inner);
    // Gone meanwhile, maybe, and then sway keeps it where it is.
    if let Some(id) = had {
        let _ = sway::command(&format!("[con_id={id}] focus"));
    }
}

/// sway gave the keyboard to `window`, or, with none, to a workspace with nothing on it.
pub(crate) fn keyboard_went(window: Option<&Value>) {
    if window.is_some_and(is_dock) {
        if !HOLDS.load(Ordering::SeqCst) {
            give_back();
        }
        return;
    }
    *KEYBOARD.lock().unwrap_or_else(PoisonError::into_inner) =
        window.and_then(|window| window["id"].as_i64());
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// What is put back once the dock is gone is the session's own: its config leaves sway's default alone.
    #[test]
    fn the_session_leaves_focus_following_the_pointer_at_sways_default() {
        let config =
            include_str!("../../../../../_hosts/os/image/desktop/usr/lib/os/desktop/sway.conf");
        assert!(!config.contains("focus_follows_mouse"));
    }

    #[test]
    fn it_stands_along_the_bottom_of_the_screen_it_is_on() {
        let window = |id: i64, name: &str| {
            let rect = json!({ "x": 1920, "y": 829, "width": 1600, "height": 300 });
            json!({ "type": "floating_con", "pid": 7, "id": id, "name": name, "rect": rect })
        };
        let mut tree = json!({ "nodes": [
            {
                "rect": { "x": 0, "y": 0, "width": 1920, "height": 1080 },
                "nodes": [{ "type": "workspace", "floating_nodes": [window(3, "Files")] }],
            },
            {
                "rect": { "x": 1920, "y": 40, "width": 1600, "height": 1000 },
                "nodes": [{ "type": "workspace", "floating_nodes": [window(4, TITLE)] }],
            },
        ] });
        let own = |window: &Value| window["name"] == TITLE;
        let command = "[con_id=4] resize set 1600 px 300 px, move absolute position 1920 px 740 px";
        assert_eq!(
            standing(&tree, 300, own),
            Some(Stands::Elsewhere(command.into()))
        );
        assert_eq!(standing(&tree, 300, |_| false), None);
        tree["nodes"][1]["nodes"][0]["floating_nodes"][0]["rect"]["y"] = json!(740);
        assert_eq!(standing(&tree, 300, own), Some(Stands::There));
    }
}
