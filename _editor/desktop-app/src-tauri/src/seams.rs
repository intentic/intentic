//! WHAT THE DESKTOP APP ASKS OF THE LAYERS OVER IT. The app is layered (`src-tauri/layers.json`): its own windows, account
//! and folders are the desktop app, Intentic Browser is built on them, and Intentic OS's screen on both. None of them names
//! a layer over it. What one needs from there it asks through a trait here, and lib.rs says who answers ([`answered_by`]).
//!
//! Each question's default answer is an app without that layer, so the desktop app stands on its own.

use crate::setup_link::bar::Item;
use crate::setup_link::WindowVerb;
use crate::windows::prefs::Values;
use std::path::PathBuf;
use std::sync::OnceLock;
use tauri::{AppHandle, LogicalSize, Url, Webview, Window};

static BROWSER: OnceLock<&'static dyn Browser> = OnceLock::new();
static SCREEN: OnceLock<&'static dyn Screen> = OnceLock::new();

/// An app with nothing over it.
struct Nobody;
impl Browser for Nobody {}
impl Screen for Nobody {}

/// Who answers from here on, said once, before the app's first window.
pub fn answered_by(browser: &'static dyn Browser, screen: &'static dyn Screen) {
    let _ = BROWSER.set(browser);
    let _ = SCREEN.set(screen);
}

pub fn browser() -> &'static dyn Browser {
    BROWSER.get().copied().unwrap_or(&Nobody)
}

pub fn screen() -> &'static dyn Screen {
    SCREEN.get().copied().unwrap_or(&Nobody)
}

/// A page of the app's, whatever draws it: a webview of the system's, or the browser's own engine in a window that is none
/// of Tauri's.
pub trait Page {
    fn label(&self) -> &str;
    fn app_handle(&self) -> &AppHandle;
    fn eval(&self, script: &str);
    /// Whether the reader can see it.
    fn is_on_screen(&self) -> bool;
    /// The webview it is drawn by, where one draws it.
    fn webview(&self) -> Option<&Webview>;
}

/* INTENTIC BROWSER. */

/// Intentic Browser, to the app it is part of. A page is named by its label, and every question about one that is none of
/// the browser's is answered as its default is.
pub trait Browser: Sync {
    /* What it hears. */

    /// Somebody else is signed in to the app, or nobody is.
    fn account_changed(&self, _app: &AppHandle) {}
    /// How the person's sandboxes stand changed.
    fn sandboxes_changed(&self, _app: &AppHandle) {}
    /// Another of the frame's faces came up.
    fn faces_changed(&self, _app: &AppHandle) {}
    /// The app is drawn light or dark from now on.
    fn mode_changed(&self, _app: &AppHandle) {}
    /// The person's preferences `changed`, from what they were before.
    fn prefs_changed(&self, _app: &AppHandle, _before: &Values, _changed: &Values) {}
    /// The window page `label` is in is being moved by hand.
    fn taken_hold_of(&self, _app: &AppHandle, _label: &str) {}
    /// An update is about to replace the app, which comes up `again` after it or not.
    fn before_update(&self, _app: &AppHandle, _again: bool) {}
    /// The engine every page of the app's own was drawn by is gone, and the windows left are to be built again.
    #[cfg(windows)]
    fn rebuild(&self, _app: &AppHandle) {}

    /* What a page of its own does. */

    /// Page `label` started or finished loading.
    fn loads(&self, _app: &AppHandle, _label: &str, _loading: bool) {}
    /// Page `label` is on this sandbox, or on none.
    fn is_at(&self, _app: &AppHandle, _label: &str, _sandbox: Option<String>) {}
    /// Page `label` has these on the browser's bar.
    fn has_on_bar(&self, _app: &AppHandle, _label: &str, _items: Vec<Item>) {}
    /// Works the window page `label` is in; the verb again where that is a window of the app's to work.
    fn works(&self, _app: &AppHandle, _label: &str, verb: WindowVerb) -> Option<WindowVerb> {
        Some(verb)
    }
    /// Whether page `label` closing is the browser's to do, and done.
    fn closes(&self, _app: &AppHandle, _label: &str) -> bool {
        false
    }
    /// Whether a link out of page `label` was opened beside it.
    fn leaves(&self, _app: &AppHandle, _label: &str, _url: &Url) -> bool {
        false
    }
    /// Whether a panel page `label` has at `url` was given a window of the browser's, of that size.
    fn floats(
        &self,
        _app: &AppHandle,
        _label: &str,
        _url: &Url,
        _size: Option<(f64, f64)>,
    ) -> bool {
        false
    }
    /// Whether page `label` took the sign-in it had asked for, at `path`.
    fn signed_in(&self, _app: &AppHandle, _label: &str, _path: &str) -> bool {
        false
    }

    /* What it shows. */

    /// Whether page `label` is the one in front in its window: only a tab can be behind another.
    fn is_in_front(&self, _app: &AppHandle, _label: &str) -> bool {
        true
    }
    /// The page labelled `label`.
    fn page(&self, _app: &AppHandle, _label: &str) -> Option<Box<dyn Page>> {
        None
    }
    /// Every tab's page the editor draws.
    fn editors(&self, _app: &AppHandle) -> Vec<Box<dyn Page>> {
        Vec::new()
    }
    /// The one of those that reads how the sandboxes stand while none is looked at, by its label.
    fn reader(&self, _app: &AppHandle) -> Option<String> {
        None
    }
    /// Whether a window of its engine's is on screen, leaving out `gone`.
    fn any_seen(&self, _app: &AppHandle, _gone: Option<&str>) -> bool {
        false
    }

    /* What brings it up. */

    /// Up, with what an agent asks of the person.
    fn asks(&self, _app: &AppHandle) {}
    /// Whether a notification that leads to `path` was taken to the sandbox's page it was said by.
    fn takes(&self, _app: &AppHandle, _path: &str) -> bool {
        false
    }

    /* Where it is the screen (Intentic OS). */

    /// In front, at `path` of the editor's, or as it was left.
    fn show(&self, _app: &AppHandle, _path: Option<&str>) {}
    /// The page that draws that window's strip.
    #[cfg(target_os = "linux")]
    fn strip(&self, _app: &AppHandle) -> Option<Box<dyn Page>> {
        None
    }
    /// That window, where it is one of Tauri's.
    fn window(&self, _app: &AppHandle) -> Option<Window> {
        None
    }
    /// The room in it.
    fn room(&self, _app: &AppHandle) -> Option<LogicalSize<f64>> {
        None
    }

    /* The sandboxes whose agents work in it, by way of the file server (sidecar.rs). */

    /// The line a file server just started is told of them.
    fn sidecar_line(&self, _app: &AppHandle) -> Option<String> {
        None
    }
    /// Whether the file server is needed for them, with no folder open.
    fn needs_sidecar(&self, _app: &AppHandle) -> bool {
        false
    }
    /// What an agent asks of a page.
    fn agent_asks(
        &self,
        _app: &AppHandle,
        _body: serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        Err("Intentic Browser isn't in this app.".to_string())
    }
}

/* THE SCREEN. */

/// A command's answer to a page the browser's engine draws: a status, a kind of file, and the bytes.
#[cfg(target_os = "linux")]
pub type Said = (i32, &'static str, Vec<u8>);

/// One on its way.
#[cfg(target_os = "linux")]
pub type Saying = std::pin::Pin<Box<dyn std::future::Future<Output = Said> + Send>>;

/// The screen the app's windows stand on. Unanswered, it is any desktop's: every window of the app's is where the reader
/// put it, and a link opens by the machine's own opener. On Intentic OS the app draws the screen itself (shell.rs).
pub trait Screen: Sync {
    /// Whether the reader sees page `label`, as far as what the screen shows goes.
    fn shows(&self, _label: &str) -> bool {
        true
    }
    /// The browser comes to the front of it.
    fn to_browser(&self, _app: &AppHandle) {}
    /// This computer does.
    fn to_this_computer(&self, _app: &AppHandle) {}
    /// Its size may have changed: a window that fills it has another.
    fn resized(&self, _app: &AppHandle) {}
    /// What is open, or how the person's sandboxes stand, is drawn anew.
    fn tabs_changed(&self, _app: &AppHandle) {}

    /* Its dock, along the bottom (dock.rs, on Intentic OS). */

    /// How much of the screen's bottom that has now; none where a screen has no dock.
    fn dock_room(&self) -> Option<u32> {
        None
    }
    /// Whether `sandbox` is in it.
    fn in_dock(&self, _app: &AppHandle, _sandbox: &str) -> bool {
        false
    }
    /// Has `sandbox` in it, where the pointer that let go of it was, or no longer.
    fn dock(&self, _app: &AppHandle, _sandbox: String, _on: bool) {}
    /// `sandbox` is carried over it at `x` of the screen's width, or nothing is any more.
    fn over_dock(&self, _app: &AppHandle, _sandbox: Option<String>, _x: f64) {}

    /* What it opens. */

    /// Opens `url` where a link out of the app goes.
    fn open_link(&self, app: &AppHandle, url: &str) -> Result<(), String> {
        open_outside(app, url)
    }
    /// The same for a page whose way back is an `intentic://` link: the sign-in's.
    fn peek_link(&self, app: &AppHandle, url: &str) -> Result<(), String> {
        open_outside(app, url)
    }
    /// That page is done with.
    fn peeked(&self, _app: &AppHandle) {}
    /// The drives plugged in to this computer and open: what each is called, and where it is.
    fn drives(&self) -> Vec<(String, PathBuf)> {
        Vec::new()
    }
    /// Answers `command` of the system's, called by a page of the browser's engine with `given`; none where the system has
    /// no such command.
    #[cfg(target_os = "linux")]
    fn call(
        &self,
        _app: &AppHandle,
        _command: &str,
        _given: &mut serde_json::Map<String, serde_json::Value>,
    ) -> Option<Saying> {
        None
    }
}

/// `url` by the machine's own opener.
pub fn open_outside(app: &AppHandle, url: &str) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|error| error.to_string())
}
