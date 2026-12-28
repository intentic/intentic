//! TERMINALS ON THIS COMPUTER (2026-12-22): the person's own shells, opened from a local
//! window's Terminal and drawn by the editor's own terminal panel. The shells are the ones `intentic-remoted` opens for a
//! sandbox (`_devices/remoted/crates/terminals`): the same programs, screen and hub, here with no sandbox, no uplink and
//! no port. They are in a library the app loads ([`library`], `_editor/desktop-app/terminals`), which keeps them, their
//! viewers and what each of those has yet to be sent. What is here is the app's: which folder a window shows, which page
//! may speak for a viewer, and the way to that page.
//!
//! A page reaches them over the app's own commands, which only the local windows are granted (capabilities/local.json),
//! so nothing listens for a connection another program or another page could make.
//!
//! WHOSE THEY ARE. A terminal belongs to the folder its window shows, which the app knows and the page never says
//! (local.rs `folder_of`): it starts there, and only a window on that folder lists, opens or ends it. A folder inside a
//! WSL distro opens that distro's own shell. A document opened alone has no folder, so no terminals.
//!
//! ON INTENTIC OS (2026-12-28) no window shows a folder of the PC's, and work is in its sandboxes. A terminal on the PC itself
//! starts in the person's home, once they turned it on in System settings ▸ System ([`own_terminal_set`]): until then there
//! is none, whatever a page asks.
//!
//! HOW LONG THEY LIVE. Past the page and past the window, as a sandbox's do, until their program exits, their tab is
//! closed, or the app quits, which ends every program they started ([`before_exit`]) and asks first while one is running
//! something (windows/quit_card.rs).

mod library;

use library::{Passed, Passing, Shells};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Manager, State, Webview};

/// The library, as stage-local-files.sh names it.
const FILE: &str = if cfg!(windows) {
    "intentic_terminals.dll"
} else {
    "libintentic_terminals.so"
};

/// One viewer: a terminal a page is drawing.
struct Viewer {
    /// The webview that opened it, the only one that may type in it.
    page: String,
    said: Channel<InvokeResponseBody>,
}

#[derive(Default)]
pub struct Terminals {
    /// The library's, from the first terminal on.
    shells: Mutex<Option<Shells>>,
    viewers: Mutex<HashMap<u64, Viewer>>,
    next: AtomicU64,
}

fn held<T>(lock: &Mutex<T>) -> MutexGuard<'_, T> {
    lock.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Terminals {
    /// The library's terminals, if any was ever opened.
    fn opened(&self) -> Option<Shells> {
        *held(&self.shells)
    }

    /// Hands a viewer's page a message. One whose page is gone leaves.
    fn tell(&self, viewer: u64, message: InvokeResponseBody) {
        let page = held(&self.viewers).get(&viewer).map(|it| it.said.clone());
        if page.is_some_and(|page| page.send(message).is_err()) {
            if let Some(shells) = self.opened() {
                shells.say(viewer, r#"[{"type":"leave"}]"#);
            }
        }
    }

    fn pass_on(&self, passed: Passed) {
        match passed {
            Passed::Bytes(viewer, bytes) => self.tell(viewer, InvokeResponseBody::Raw(bytes)),
            Passed::Told(viewer, json) => self.tell(viewer, InvokeResponseBody::Json(json)),
            Passed::Last(viewer, last) => {
                let gone = held(&self.viewers).remove(&viewer);
                if let (Some(gone), Some(json)) = (gone, last) {
                    let _ = gone.said.send(InvokeResponseBody::Json(json));
                }
            }
            // A quit that waits, or asks, about running terminals looks again.
            Passed::Ended => crate::changes::said(),
        }
    }

    /// The library failed, and its terminals with it: their pages are let go of, and the next one that is opened starts
    /// it anew.
    fn lost(&self, why: &str) {
        eprintln!("intentic: the terminals failed: {why}");
        *held(&self.shells) = None;
        let viewers = std::mem::take(&mut *held(&self.viewers));
        for viewer in viewers.into_values() {
            let _ = viewer
                .said
                .send(InvokeResponseBody::Json(r#"{"type":"closed"}"#.into()));
        }
        crate::changes::said();
    }
}

/// The library's terminals, started if they are not, with a thread that passes on what they say.
fn shells(app: &AppHandle) -> Result<Shells, String> {
    let state = app.state::<Terminals>();
    let mut kept = held(&state.shells);
    if let Some(shells) = *kept {
        return Ok(shells);
    }
    let unavailable = |why: String| format!("This computer's terminals did not start: {why}");
    let file = app
        .path()
        .resource_dir()
        .map_err(|error| unavailable(error.to_string()))?
        .join("terminals")
        .join(FILE);
    let (shells, passing) = library::start(&file).map_err(unavailable)?;
    let app = app.clone();
    std::thread::Builder::new()
        .name("terminals".into())
        .spawn(move || pass_on(&app, passing))
        .map_err(|error| unavailable(error.to_string()))?;
    *kept = Some(shells);
    Ok(shells)
}

fn pass_on(app: &AppHandle, mut passing: Passing) {
    let state = app.state::<Terminals>();
    loop {
        match passing.next() {
            Ok(passed) => state.pass_on(passed),
            Err(why) => return state.lost(&why),
        }
    }
}

/// An AppImage starts the app with its own files put in front of the system's (`LD_LIBRARY_PATH`, `GTK_PATH`,
/// `XDG_DATA_DIRS`…), which a program the person runs from their shell would load instead of the system's. What each
/// variable reads without the image's folder: `None` for one that was only ever the image's.
pub(crate) fn outside_the_image(
    vars: impl IntoIterator<Item = (OsString, OsString)>,
    image: &Path,
) -> Vec<(OsString, Option<OsString>)> {
    let own = ["APPDIR", "APPIMAGE", "ARGV0", "OWD"];
    vars.into_iter()
        .filter_map(|(name, value)| {
            if own.iter().any(|own| name == *own) {
                return Some((name, None));
            }
            let parts: Vec<PathBuf> = std::env::split_paths(&value).collect();
            let kept: Vec<&PathBuf> = parts
                .iter()
                .filter(|part| !part.starts_with(image))
                .collect();
            if kept.len() == parts.len() {
                return None;
            }
            let left = std::env::join_paths(kept)
                .ok()
                .filter(|left| !left.is_empty());
            Some((name, left))
        })
        .collect()
}

/// What a shell's environment has that the app's own has not: nothing of the AppImage it may run from, nor of what the app
/// set for its own pages.
fn variables() -> Vec<Value> {
    let mut changed = Vec::new();
    if let Some(image) = std::env::var_os("APPDIR").filter(|dir| !dir.is_empty()) {
        for (name, value) in outside_the_image(std::env::vars_os(), Path::new(&image)) {
            let value = value.map(|value| value.to_string_lossy().into_owned());
            changed.push(json!({ "name": name.to_string_lossy(), "value": value }));
        }
    }
    #[cfg(target_os = "linux")]
    if let Some(name) = crate::page_sandbox::own_variable() {
        changed.push(json!({ "name": name, "value": null }));
    }
    changed
}

const NO_FOLDER: &str =
    "This window shows a document, which has no terminals. Open its folder first.";

const OFF: &str = "The terminal on this PC is off. It is turned on in System settings ▸ System.";

/// Where a terminal on the PC itself starts, on Intentic OS.
fn own_home() -> Result<String, String> {
    crate::repair::user_home()
        .map(|home| home.to_string_lossy().into_owned())
        .ok_or_else(|| "This PC names no home folder to start a terminal in.".to_string())
}

fn folder(app: &AppHandle, page: &Webview) -> Result<String, String> {
    if crate::machine::kiosk() {
        let is_on = app.state::<crate::state::AppState>().own_terminal();
        return is_on.then(own_home).unwrap_or_else(|| Err(OFF.into()));
    }
    crate::local::folder_of(app, page.label())
        .map(|folder| folder.to_string_lossy().into_owned())
        .ok_or_else(|| NO_FOLDER.to_string())
}

/// The terminals of the folder this window shows, oldest first (`Listed` of the library's src/wire.blood).
#[tauri::command]
pub fn terminals_list(app: AppHandle, webview: Webview, state: State<'_, Terminals>) -> Value {
    let (Ok(folder), Some(shells)) = (folder(&app, &webview), state.opened()) else {
        return json!([]);
    };
    serde_json::from_slice(&shells.list(&folder)).unwrap_or_else(|_| json!([]))
}

/// Draws the terminal `name` on this page from now on, opening it in the window's folder when there is none of that name.
/// Its bytes and what is said of it arrive on `said`; the answer is the viewer the page speaks as.
#[tauri::command]
pub async fn terminal_attach(
    app: AppHandle,
    webview: Webview,
    name: String,
    cols: u16,
    rows: u16,
    away: bool,
    said: Channel<InvokeResponseBody>,
) -> Result<u64, String> {
    let folder = folder(&app, &webview)?;
    let page = webview.label().to_string();
    // A shell takes a while to start, a distro's the longest.
    tauri::async_runtime::spawn_blocking(move || {
        let shells = shells(&app)?;
        let state = app.state::<Terminals>();
        let viewer = state.next.fetch_add(1, Ordering::Relaxed) + 1;
        // Before the first thing it is told.
        held(&state.viewers).insert(viewer, Viewer { page, said });
        let asked = json!({
            "viewer": viewer,
            "terminal": { "folder": folder, "name": name },
            "cols": cols.max(1),
            "rows": rows.max(1),
            "away": away,
            "variables": variables(),
        });
        shells
            .attach(&asked.to_string())
            .map(|()| viewer)
            .inspect_err(|_| {
                held(&state.viewers).remove(&viewer);
            })
    })
    .await
    .map_err(|error| error.to_string())?
}

/// What a page says on a terminal it draws (`Said` of the library's src/wire.blood), in the order it was said. Only the
/// page that opened the viewer is heard.
#[tauri::command]
pub fn terminal_say(
    webview: Webview,
    state: State<'_, Terminals>,
    viewer: u64,
    said: Value,
) -> Result<(), String> {
    let is_its_own = held(&state.viewers)
        .get(&viewer)
        .is_some_and(|viewer| viewer.page == webview.label());
    let Some(shells) = state.opened().filter(|_| is_its_own) else {
        return Ok(());
    };
    if shells.say(viewer, &said.to_string()) {
        Ok(())
    } else {
        Err("A terminal is not told such a thing.".into())
    }
}

/// Ends the terminal `name` of the folder this window shows, with everything its shell started.
#[tauri::command]
pub fn terminal_close(app: AppHandle, webview: Webview, state: State<'_, Terminals>, name: String) {
    if let (Ok(folder), Some(shells)) = (folder(&app, &webview), state.opened()) {
        shells.end(&json!({ "folder": folder, "name": name }).to_string());
    }
}

/// Whether the terminal on this PC itself is on, for System settings.
#[tauri::command]
pub fn own_terminal(app: AppHandle) -> bool {
    app.state::<crate::state::AppState>().own_terminal()
}

/// Turns it on or off. Off, those that are open end, with everything they started.
#[tauri::command]
pub fn own_terminal_set(app: AppHandle, state: State<'_, Terminals>, on: bool) {
    app.state::<crate::state::AppState>()
        .remember_own_terminal(on);
    let (Some(shells), Ok(home)) = (state.opened().filter(|_| !on), own_home()) else {
        return;
    };
    for name in names(&shells.list(&home)) {
        shells.end(&json!({ "folder": home, "name": name }).to_string());
    }
}

/// The names in what the library lists. Pure.
fn names(listed: &[u8]) -> Vec<String> {
    let listed: Vec<Value> = serde_json::from_slice(listed).unwrap_or_default();
    let name = |each: &Value| each["name"].as_str().map(str::to_string);
    listed.iter().filter_map(name).collect()
}

/// How many terminals are running something, which a quit would end: none at their prompts.
pub fn running(app: &AppHandle) -> usize {
    app.state::<Terminals>()
        .opened()
        .map_or(0, |shells| shells.running())
}

/// The app is going: every terminal ends, and what one leaves running past a moment is killed.
pub fn before_exit(app: &AppHandle) {
    if let Some(shells) = app.state::<Terminals>().opened() {
        shells.quit();
    }
}

#[cfg(all(test, not(windows)))]
mod tests {
    use super::*;

    #[test]
    fn the_terminals_that_are_open_are_named_by_the_library() {
        let listed = br#"[{"name":"1","running":false},{"name":"build","running":true}]"#;
        assert_eq!(names(listed), ["1", "build"]);
        assert!(names(b"[]").is_empty());
    }

    #[test]
    fn a_shell_started_from_an_appimage_reads_none_of_the_images_files() {
        let vars = [
            ("HOME", "/home/me"),
            ("APPDIR", "/tmp/.mount_int1"),
            ("GTK_PATH", "/tmp/.mount_int1/usr/lib/gtk-3.0"),
            (
                "XDG_DATA_DIRS",
                "/tmp/.mount_int1/usr/share:/usr/local/share:/usr/share",
            ),
            ("PATH", "/usr/local/bin:/usr/bin"),
        ]
        .map(|(name, value)| (OsString::from(name), OsString::from(value)));
        let mut changed = outside_the_image(vars, Path::new("/tmp/.mount_int1"));
        changed.sort();
        assert_eq!(
            changed,
            [
                ("APPDIR".into(), None),
                ("GTK_PATH".into(), None),
                (
                    "XDG_DATA_DIRS".into(),
                    Some("/usr/local/share:/usr/share".into())
                ),
            ]
        );
    }
}
