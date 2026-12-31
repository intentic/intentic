//! WHAT THE DESKTOP APP ASKS OF THE LAYERS OVER IT. The app is layered (`src-tauri/layers.json`): its own windows, account
//! and folders are the desktop app, Intentic Browser is built on them, and Intentic OS's screen on both. None of them names
//! a layer over it. What one needs from there it asks through a trait here, and lib.rs says who answers ([`answered_by`]).
//!
//! Each question's default answer is an app without that layer, so the desktop app stands on its own.

use crate::setup_link::bar::Item;
use crate::setup_link::{RoomWord, SettingsSection, WindowVerb};
use crate::windows::prefs::Values;
use std::path::PathBuf;
use std::sync::OnceLock;
use tauri::webview::cookie::Cookie;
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

/// What is asked of a page's engine, on its way.
pub type Later<T> = std::pin::Pin<Box<dyn std::future::Future<Output = T> + Send>>;

/// The cookies the browser's engine keeps for the app's own pages.
pub trait Jar: Send + Sync {
    /// Those a call to `url` is sent with.
    fn held(&self, url: Url) -> Later<Result<Vec<Cookie<'static>>, String>>;
    /// Writes `kept`, each in the place of one of its name, and forgets `gone`.
    fn change(&self, kept: Vec<Cookie<'static>>, gone: Vec<Cookie<'static>>) -> Later<()>;
}

/// Intentic Browser, to the app it is part of. A page is named by its label, and every question about one that is none of
/// the browser's is answered as its default is.
pub trait Browser: Sync {
    /* What it hears. */

    /// Somebody else is signed in to the app, or nobody is.
    fn account_changed(&self, _app: &AppHandle) {}
    /// The sandbox this computer came with is being made for somebody who has no other (own_sandbox.rs).
    fn own_sandbox_coming(&self, _app: &AppHandle) {}
    /// It is there, for the person signed in.
    fn own_sandbox_made(&self, _app: &AppHandle) {}
    /// How the person's sandboxes stand changed.
    fn sandboxes_changed(&self, _app: &AppHandle) {}
    /// Another of the frame's faces came up.
    fn faces_changed(&self, _app: &AppHandle) {}
    /// The app is in another look from now on, or in another light.
    fn look_changed(&self, _app: &AppHandle) {}
    /// The person's preferences `changed`, from what they were before.
    fn prefs_changed(&self, _app: &AppHandle, _before: &Values, _changed: &Values) {}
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
    /// Page `label` wants the keyboard in the field it has there as `item`.
    fn wants_bar_keys(&self, _app: &AppHandle, _label: &str, _item: &str) {}
    /// Page `label`, which the person's assistant is in, says this of itself.
    fn says_of_room(&self, _app: &AppHandle, _label: &str, _word: RoomWord) {}
    /// Works the window page `label` is in; the verb again where that is a window of the app's to work.
    fn works(&self, _app: &AppHandle, _label: &str, verb: WindowVerb) -> Option<WindowVerb> {
        Some(verb)
    }
    /// Page `label` waits for a window of the app it is of, or no longer.
    fn awaits(&self, _app: &AppHandle, _label: &str, _on: bool) {}
    /// Whether page `label` closing is the browser's to do, and done.
    fn closes(&self, _app: &AppHandle, _label: &str) -> bool {
        false
    }
    /// Whether a link out of page `label` was opened beside it.
    fn leaves(&self, _app: &AppHandle, _label: &str, _url: &Url) -> bool {
        false
    }
    /// Whether a panel page `label` has at `url` was given a tab of the browser's, side by side with that page.
    fn floats(&self, _app: &AppHandle, _label: &str, _url: &Url) -> bool {
        false
    }
    /// Page `label` took a sign-in and has nowhere to go with it.
    fn sign_in_ends(&self, _app: &AppHandle, _label: &str) {}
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
    /// What those are signed in by, where its engine draws them and no webview of the app's is (account.rs).
    fn jar(&self, _app: &AppHandle) -> Option<Box<dyn Jar>> {
        None
    }
    /// Whether page `label` is drawn where the app takes nobody's word (browser/engine/container.rs): what a link of its would
    /// do to this computer is asked about by the app itself.
    fn is_apart(&self, _app: &AppHandle, _label: &str) -> bool {
        false
    }
    /// The one of those that reads how the sandboxes stand while none is looked at, by its label.
    fn reader(&self, _app: &AppHandle) -> Option<String> {
        None
    }
    /// Whether there is a window of its engine's at all, a minimised one too.
    fn any_up(&self, _app: &AppHandle) -> bool {
        false
    }
    /// Whether a window of its engine's is on screen, leaving out `gone`.
    fn any_seen(&self, _app: &AppHandle, _gone: Option<&str>) -> bool {
        false
    }

    /* What brings it up. */

    /// Up, with what an agent asks of the person.
    fn asks(&self, _app: &AppHandle) {}
    /// Up, with `file`, a download, in a tab.
    fn opens(&self, _app: &AppHandle, _file: std::path::PathBuf) {}
    /// Whether a notification that leads to `path` was taken to the sandbox's page it was said by.
    fn takes(&self, _app: &AppHandle, _path: &str) -> bool {
        false
    }

    /* Where it is the screen (Intentic OS). */

    /// In front, at `path` of the editor's, or as it was left.
    fn show(&self, _app: &AppHandle, _path: Option<&str>) {}
    /// In front, on the sandbox this computer came with, or on a new tab for a person who has none here.
    fn show_own_sandbox(&self, _app: &AppHandle) {}
    /// The tab the main window stands in is on `page`, which is called `title` (windows.rs `own_tab_shows`).
    fn own_tab_shows(&self, _app: &AppHandle, _page: &str, _title: &str) {}
    /// That tab goes.
    fn own_tab_done(&self, _app: &AppHandle) {}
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
        Err("There is no browser in this app.".to_string())
    }
}

/* THE SCREEN. */

/// A command's answer to a page the browser's engine draws: a status, a kind of file, and the bytes.
#[cfg(target_os = "linux")]
pub type Said = (i32, &'static str, Vec<u8>);

/// One on its way.
#[cfg(target_os = "linux")]
pub type Saying = std::pin::Pin<Box<dyn std::future::Future<Output = Said> + Send>>;

/// A part of a strip's window, in the pixels of that.
#[derive(Debug, Clone, Copy, PartialEq)]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub struct Area {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// A window that stands in a tab, and where.
#[derive(Debug, Clone, Copy, PartialEq)]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub struct Standing {
    /// The screen's number for it.
    pub window: i64,
    pub at: Area,
}

/// What a strip has in front.
#[derive(Debug, Clone, Default, PartialEq)]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub struct InFront {
    pub tabs: Vec<u32>,
    /// The windows that stand in them.
    pub windows: Vec<Standing>,
    /// Those the strip's page has a picture of instead, for as long as something of its own hangs over them.
    pub pictured: Vec<Standing>,
    /// And where that hangs.
    pub hanging: Vec<Area>,
}

/// The screen the app's windows stand on. Unanswered, it is any desktop's: every window of the app's is where the reader
/// put it, and a link opens by the machine's own opener. On Intentic OS the app draws the screen itself (shell.rs).
pub trait Screen: Sync {
    /// Whether the reader sees page `label`, as far as what the screen shows goes.
    fn shows(&self, _label: &str) -> bool {
        true
    }
    /// The browser's window `label`, the strip of a monitor of its, comes to the front with the keyboard.
    fn to_strip(&self, _app: &AppHandle, _label: &str) {}
    /// The main window does, in a tab.
    fn to_own_window(&self, _app: &AppHandle) {}
    /// Its settings open, at `section`.
    fn settings(&self, _app: &AppHandle, _section: SettingsSection) {}
    /// They close, for what they would stand over. Nothing where they are closed.
    fn settings_done(&self, _app: &AppHandle) {}
    /// Which strips there are, and which monitor each is on, changed.
    fn strips_changed(&self, _app: &AppHandle) {}
    /// The strip of the monitor that is under a pointer which strip `label`'s page has `at` this place of it, outside of it.
    fn strip_at(&self, _app: &AppHandle, _label: &str, _at: (f64, f64)) -> Option<String> {
        None
    }

    /* The windows that stand in the browser's tabs (browser/programs.rs). */

    /// The strip of `label` has this in front: every other window of its tabs is out of sight.
    fn stands(&self, _app: &AppHandle, _label: &str, _front: InFront) {}
    /// The keyboard to one of them.
    fn keyboard_to(&self, _app: &AppHandle, _window: i64) {}
    /// The tab of one was closed: it is to end, or, `stays`, only to be out of sight.
    fn ends(&self, _app: &AppHandle, _window: i64, _stays: bool) {}
    /// What one shows now, in its frame, as image bytes. Blocks.
    fn picture_of(&self, _app: &AppHandle, _window: i64) -> Option<Vec<u8>> {
        None
    }
    /// The same of every dialog that is out of sight on the strip of `label` once it has this in `front`, though its window's tab
    /// is there: one picture as large as that strip, seen through everywhere else, or none. Blocks.
    fn picture_over(&self, _app: &AppHandle, _label: &str, _front: InFront) -> Option<Vec<u8>> {
        None
    }

    /// Its size may have changed: a window that fills it has another.
    fn resized(&self, _app: &AppHandle) {}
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
    /// Who is signed in changed.
    fn account_changed(&self, _app: &AppHandle) {}
    /// The language this computer was set up in, where a page does not learn it from its engine.
    fn language(&self) -> Option<String> {
        None
    }
    /// The reader chose the language the app is read in.
    fn reads_in(&self, _language: &str) {}
    /// The drives plugged in to this computer and open: what each is called, and where it is.
    fn drives(&self) -> Vec<(String, PathBuf)> {
        Vec::new()
    }

    /* ITS PRINTERS (browser/printing.rs), each answer as the contract's intentic-os-printers.ts has it. */

    /// Those added to this computer; none where it has no such setting.
    fn printers(&self) -> Later<Result<Option<serde_json::Value>, String>> {
        Box::pin(std::future::ready(Ok(None)))
    }
    /// Puts `file`, a PDF, on paper as `options` say: what it became there.
    fn print(
        &self,
        _file: PathBuf,
        _options: serde_json::Value,
    ) -> Later<Result<serde_json::Value, String>> {
        Box::pin(std::future::ready(Err(
            "There is no printer here.".to_string()
        )))
    }
    /// Takes back what a `print` became, unless it is on paper already.
    fn unprint(&self, _job: u32) -> Later<Result<(), String>> {
        Box::pin(std::future::ready(Ok(())))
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
