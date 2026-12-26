//! THE BROWSER'S WINDOWS ON INTENTIC OS'S SCREEN. All but the one that is the screen (screen.rs) float over it, and over
//! This computer in its turn. sway lets no program place its windows, so one taken out of the strip, which is to be where
//! the pointer that took it is, is asked for by sway's own name for it. That is found by the title it is given before it is
//! first on screen, its label, which nobody sees: no frame is drawn there.

use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::Duration;
use tauri::AppHandle;

/// A window built is on screen within this.
const TICKS: u32 = 100;
const TICK: Duration = Duration::from_millis(16);

/// Out of every screen's sight, and back by a move alone: taken off the screen, it would be another window to sway.
const AWAY: (i32, i32) = (-20_000, -20_000);

static NODES: Mutex<BTreeMap<String, i64>> = Mutex::new(BTreeMap::new());

/* THE TWO WORDS WITH SWAY, which there is on Linux alone. */

#[cfg(target_os = "linux")]
pub(super) fn say(command: &str) -> bool {
    match crate::sway::command(command) {
        Ok(()) => true,
        Err(error) => {
            eprintln!("intentic: sway did not take `{command}`: {error}");
            false
        }
    }
}

#[cfg(not(target_os = "linux"))]
pub(super) fn say(_command: &str) -> bool {
    false
}

/// What `pick` finds among the windows on every screen, and in the tree sway keeps them in.
#[cfg(target_os = "linux")]
pub(super) fn among<T>(pick: impl Fn(&[&Value], &Value) -> Option<T>) -> Option<T> {
    let tree = crate::sway::tree().ok()?;
    pick(&intentic_sway_ipc::windows(&tree), &tree)
}

#[cfg(not(target_os = "linux"))]
pub(super) fn among<T>(_pick: impl Fn(&[&Value], &Value) -> Option<T>) -> Option<T> {
    None
}

fn nodes() -> MutexGuard<'static, BTreeMap<String, i64>> {
    NODES.lock().unwrap_or_else(PoisonError::into_inner)
}

pub(super) fn here() -> bool {
    crate::machine::kiosk() && std::env::var_os("SWAYSOCK").is_some()
}

/// Whether window `label` is still to be found by its label.
pub(super) fn is_sought(label: &str) -> bool {
    here() && !super::screen::is(label) && !nodes().contains_key(label)
}

/// Before the first of them is on screen: none takes the keyboard by coming up.
pub(super) fn expect() {
    static SAID: OnceLock<()> = OnceLock::new();
    SAID.get_or_init(|| {
        say(&format!("no_focus [title=\"^{}[0-9]+$\"]", super::WINDOW));
    });
}

/// Waits for the window `label`, just shown by program `pid`, to be sway's.
pub(super) fn find(label: &str, pid: u32) -> bool {
    // allow(product-polling): bounded wait for sway to map a window just shown, which it says to nobody that asks once
    for _ in 0..TICKS {
        if let Some(node) = among(|windows, _| node_of(windows, pid, label)) {
            nodes().insert(label.to_string(), node);
            return true;
        }
        std::thread::sleep(TICK);
    }
    false
}

/// The one of `windows` that is process `pid`'s and titled `title`. Pure.
fn node_of(windows: &[&Value], pid: u32, title: &str) -> Option<i64> {
    windows.iter().find(|node| {
        node["pid"].as_u64() == Some(u64::from(pid)) && node["name"].as_str() == Some(title)
    })?["id"]
        .as_i64()
}

/// The corner of the window that has the keyboard: the strip a pointer is down on.
pub(super) fn focused_corner() -> Option<(i32, i32)> {
    among(|windows, _| corner_of(windows))
}

/// Pure half of [`focused_corner`].
fn corner_of(windows: &[&Value]) -> Option<(i32, i32)> {
    let focused = windows.iter().find(|node| node["focused"] == true)?;
    let at = |side: &str| {
        focused["rect"][side]
            .as_i64()
            .and_then(|at| i32::try_from(at).ok())
    };
    Some((at("x")?, at("y")?))
}

fn on(label: &str, command: &str) {
    let node = nodes().get(label).copied();
    if let Some(node) = node {
        say(&format!("[con_id={node}] {command}"));
    }
}

pub(super) fn size(label: &str, (width, height): (u32, u32)) {
    on(label, &format!("resize set {width} px {height} px"));
}

/// Its corner at `at`, in the pixels of the whole desktop.
pub(super) fn place(label: &str, at: (i32, i32)) {
    on(
        label,
        &format!("move absolute position {} px {} px", at.0, at.1),
    );
}

pub(super) fn put_away(label: &str) {
    place(label, AWAY);
}

/// The keyboard to window `label`, which comes to the front with it.
pub(super) fn focus(app: &AppHandle, label: &str) {
    if super::screen::is(label) {
        crate::seams::screen().to_browser(app);
    } else {
        on(label, "focus");
    }
}

pub(super) fn forget(label: &str) {
    nodes().remove(label);
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn window(id: i64, pid: u32, name: &str, focused: bool) -> Value {
        json!({
            "id": id, "pid": pid, "name": name, "focused": focused,
            "rect": { "x": 1920, "y": 0, "width": 1920, "height": 1080 },
        })
    }

    #[test]
    fn a_window_is_this_apps_own_of_its_label() {
        let (another, own) = (
            window(5, 9, "browser-12", false),
            window(6, 7, "browser-12", false),
        );
        assert_eq!(node_of(&[&another, &own], 7, "browser-12"), Some(6));
        assert_eq!(node_of(&[&another, &own], 7, "browser-13"), None);
    }

    #[test]
    fn the_strip_stands_where_its_screen_does() {
        let (strip, other) = (
            window(4, 7, "Intentic Browser", true),
            window(5, 9, "Files", false),
        );
        assert_eq!(corner_of(&[&other, &strip]), Some((1920, 0)));
        assert_eq!(corner_of(&[&other]), None);
    }
}
