//! A PAGE OF THE BROWSER'S, OR THE ONE ROUND THEM ALL, whichever engine draws it: the system's, in a webview of a window of
//! the app's (pages.rs), or the browser's own, which has a window to itself (engine.rs). What asks something of a page asks
//! it here, and is none the wiser.

#[cfg(target_os = "linux")]
use super::engine;
use crate::setup_link::WindowVerb;
use serde::Serialize;
use tauri::ipc::{CommandArg, CommandItem, InvokeError};
use tauri::{
    AppHandle, Emitter, EventTarget, Manager, PhysicalPosition, Url, Webview, Window, Wry,
};

#[derive(Clone)]
pub enum View {
    Webview(Webview),
    #[cfg(target_os = "linux")]
    Engine(engine::Sheet),
}

/// Whoever calls one of the browser's commands from a page of the app's.
impl<'a> CommandArg<'a, Wry> for View {
    fn from_command(command: CommandItem<'a, Wry>) -> Result<Self, InvokeError> {
        Webview::from_command(command).map(View::Webview)
    }
}

impl From<Webview> for View {
    fn from(page: Webview) -> Self {
        View::Webview(page)
    }
}

/// What the layers under the browser know such a page as.
impl crate::seams::Page for View {
    fn label(&self) -> &str {
        View::label(self)
    }

    fn app_handle(&self) -> &AppHandle {
        View::app_handle(self)
    }

    fn eval(&self, script: &str) {
        View::eval(self, script);
    }

    fn is_on_screen(&self) -> bool {
        match self {
            View::Webview(page) => page.is_on_screen(),
            #[cfg(target_os = "linux")]
            View::Engine(sheet) => sheet.is_seen(),
        }
    }

    fn webview(&self) -> Option<&Webview> {
        match self {
            View::Webview(page) => Some(page),
            #[cfg(target_os = "linux")]
            View::Engine(_) => None,
        }
    }
}

/// The page labelled `label`, while there is one.
pub fn of(app: &AppHandle, label: &str) -> Option<View> {
    #[cfg(target_os = "linux")]
    if let Some(sheet) = engine::sheet(app, label) {
        return Some(View::Engine(sheet));
    }
    app.get_webview(label).map(View::Webview)
}

impl View {
    /// Whether it is in the window page `host` is of.
    pub fn is_in(&self, host: &View) -> bool {
        match (self, host) {
            (View::Webview(page), View::Webview(host)) => {
                page.window().label() == host.window().label()
            }
            #[cfg(target_os = "linux")]
            (View::Engine(page), View::Engine(host)) => page.window() == host.window(),
            #[cfg(target_os = "linux")]
            _ => false,
        }
    }

    pub fn label(&self) -> &str {
        match self {
            View::Webview(page) => page.label(),
            #[cfg(target_os = "linux")]
            View::Engine(sheet) => sheet.label(),
        }
    }

    pub fn app_handle(&self) -> &AppHandle {
        match self {
            View::Webview(page) => page.app_handle(),
            #[cfg(target_os = "linux")]
            View::Engine(sheet) => sheet.app(),
        }
    }

    /// Whether the reader can see its window's face it is on: a page of the frame's may be behind the other face.
    pub fn is_drawn(&self) -> bool {
        match self {
            View::Webview(page) => crate::frame::drawn(page),
            #[cfg(target_os = "linux")]
            View::Engine(_) => true,
        }
    }

    pub fn eval(&self, script: &str) {
        let told = match self {
            View::Webview(page) => page.eval(script),
            #[cfg(target_os = "linux")]
            View::Engine(sheet) => {
                sheet.eval(script);
                Ok(())
            }
        };
        if let Err(error) = told {
            eprintln!(
                "intentic: {} could not be told something: {error}",
                self.label()
            );
        }
    }

    pub fn navigate(&self, url: Url) {
        match self {
            View::Webview(page) => {
                let _ = page.navigate(url);
            }
            #[cfg(target_os = "linux")]
            View::Engine(sheet) => sheet.go(url.as_str()),
        }
    }

    pub fn reload(&self) {
        match self {
            View::Webview(page) => {
                let _ = page.reload();
            }
            #[cfg(target_os = "linux")]
            View::Engine(sheet) => sheet.step(super::pages::Step::Reload),
        }
    }

    pub fn close(&self) {
        match self {
            View::Webview(page) => {
                let _ = page.close();
            }
            #[cfg(target_os = "linux")]
            View::Engine(sheet) => sheet.close(),
        }
    }

    /// Out of sight. The engine's own hides what is not laid (engine/window.rs `laid`).
    pub fn hide(&self) {
        match self {
            View::Webview(page) => {
                let _ = page.hide();
            }
            #[cfg(target_os = "linux")]
            View::Engine(_) => {}
        }
    }

    /// Whether it has the keyboard now.
    pub fn set_focus(&self) -> bool {
        match self {
            View::Webview(page) => page.set_focus().is_ok(),
            #[cfg(target_os = "linux")]
            View::Engine(sheet) => {
                sheet.focus();
                true
            }
        }
    }
}

/// `event` to the app's own page labelled `label`, and to no other but the one that draws its strip beside it (screen.rs).
pub fn say(app: &AppHandle, label: &str, event: &str, said: impl Serialize + Clone) {
    if let Some(mirror) = super::screen::mirror_of(label) {
        let _ = app.emit_to(EventTarget::webview(mirror), event, said.clone());
    }
    #[cfg(target_os = "linux")]
    if let Some(sheet) = engine::sheet(app, label) {
        return sheet.say(event, &said);
    }
    let _ = app.emit_to(EventTarget::webview(label), event, said);
}

/// Runs `script` in each page of the app's own whose label `is` one to hear it.
pub fn tell_all(app: &AppHandle, is: impl Fn(&str) -> bool, script: &str) {
    let pages = app.webviews().into_values().map(View::Webview);
    #[cfg(target_os = "linux")]
    let pages = pages.chain(
        engine::window::all(app)
            .into_iter()
            .filter_map(|label| of(app, &label)),
    );
    for page in pages.filter(|page| is(page.label())) {
        page.eval(script);
    }
}

/* THE WINDOW ROUND THEM, of the browser's own. */

/// Tauri's window that page `label` is in: by the page, as one of the frame's is in the frame's, or, where a window has
/// other pages in it too, by the window's own label.
fn window(app: &AppHandle, label: &str) -> Option<Window> {
    app.get_webview(label)
        .map(|page| page.window())
        .or_else(|| app.get_window(label))
}

pub fn entitle(app: &AppHandle, label: &str, title: &str) {
    #[cfg(target_os = "linux")]
    if engine::window::is(app, label) {
        return engine::window::entitle(app, label, title);
    }
    if let Some(window) = app.get_window(label) {
        let _ = window.set_title(title);
    }
}

/// In front of every other, wherever it was put away.
pub fn raise(app: &AppHandle, label: &str) {
    #[cfg(target_os = "linux")]
    if engine::window::is(app, label) {
        return engine::window::raise(app, label);
    }
    if let Some(window) = window(app, label) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// A window just made comes up, once its page is drawn.
pub fn reveal(app: &AppHandle, label: &str) {
    #[cfg(target_os = "linux")]
    if engine::window::is(app, label) {
        return engine::window::reveal(app, label);
    }
    if let Some(window) = app.get_webview_window(label) {
        crate::windows::local_pages::reveal_browser_window(&window);
    }
}

/// On screen as it is, drawn or not; `quiet`, over the others and the keyboard where it is.
pub fn show(app: &AppHandle, label: &str, quiet: bool) {
    #[cfg(target_os = "linux")]
    if engine::window::is(app, label) {
        return engine::window::show(app, label, quiet);
    }
    if let Some(window) = app.get_window(label) {
        if quiet {
            comes_quietly(&window);
        }
        let _ = window.show();
    }
}

fn comes_quietly(window: &Window) {
    #[cfg(windows)]
    {
        use windows::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, HWND_TOP, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW,
        };
        if let Ok(own) = window.hwnd() {
            // SAFETY: a plain z-order call on this app's own window.
            let _ = unsafe {
                SetWindowPos(
                    own,
                    Some(HWND_TOP),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
                )
            };
        }
    }
    // Said before it is up, on the thread that brings it up.
    #[cfg(target_os = "linux")]
    {
        use gtk::prelude::GtkWindowExt as _;
        let own = window.clone();
        let _ = window.run_on_main_thread(move || {
            if let Ok(own) = own.gtk_window() {
                own.set_focus_on_map(false);
            }
        });
    }
}

pub fn hide_window(app: &AppHandle, label: &str) {
    #[cfg(target_os = "linux")]
    if engine::window::is(app, label) {
        return engine::window::hide(app, label);
    }
    if let Some(window) = app.get_window(label) {
        let _ = window.hide();
    }
}

/// Its corner to `at`, in the screens' own pixels.
pub fn put(app: &AppHandle, label: &str, at: (i32, i32)) {
    #[cfg(target_os = "linux")]
    if engine::window::is(app, label) {
        return engine::window::put(app, label, at);
    }
    if let Some(window) = app.get_window(label) {
        let _ = window.set_position(PhysicalPosition::new(at.0, at.1));
    }
}

/// Where a window stands, in the screens' own pixels.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Stood {
    pub corner: (i32, i32),
    /// The corner and the size of what is in it.
    pub inner: (i32, i32),
    pub size: (u32, u32),
    /// How many of those pixels one of its pages' is.
    pub scale: f64,
}

/// Where the window page `label` is in stands.
pub fn stood(app: &AppHandle, label: &str) -> Option<Stood> {
    #[cfg(target_os = "linux")]
    if engine::window::is(app, label) {
        return Some(engine::window::stood(app, label));
    }
    let window = window(app, label)?;
    let corner = window.outer_position().unwrap_or_default();
    let inner = window.inner_position().unwrap_or(corner);
    let size = window.inner_size().unwrap_or_default();
    Some(Stood {
        corner: (corner.x, corner.y),
        inner: (inner.x, inner.y),
        size: (size.width, size.height),
        scale: window.scale_factor().unwrap_or(1.0),
    })
}

/// How many of the screen's pixels one of window `label`'s pages' is.
pub fn scale(app: &AppHandle, label: &str) -> f64 {
    stood(app, label).map_or(1.0, |stood| stood.scale)
}

/// The program that draws window `label`, by the system's number for it.
pub fn program(app: &AppHandle, label: &str) -> u32 {
    #[cfg(target_os = "linux")]
    if engine::window::is(app, label) {
        return engine::pid(app);
    }
    let _ = (app, label);
    std::process::id()
}

/// A window that was one thing's has a strip from now on, and with it the least size of one.
pub fn is_strip_now(app: &AppHandle, label: &str) {
    if let Some(window) = app.get_window(label) {
        let least = crate::windows::bounds::least(app);
        let _ = window.set_min_size(Some(tauri::LogicalSize::new(least.0, least.1)));
    }
}

/// How a window stands to the person.
pub struct Sight {
    /// It is on their screen, with this page of it in front.
    pub seen: bool,
    /// They are typing in it.
    pub focused: bool,
}

/// How the window page `label` fills stands to the person; none where there is no such page.
pub fn sight(app: &AppHandle, label: &str) -> Option<Sight> {
    #[cfg(target_os = "linux")]
    if engine::window::is(app, label) {
        return Some(engine::window::sight(app, label));
    }
    let page = app.get_webview(label)?;
    let window = page.window();
    Some(Sight {
        seen: crate::frame::drawn(&page) && crate::windows::bounds::window_on_screen(&window),
        focused: window.is_focused().unwrap_or(false),
    })
}

/// Asks for the person's eye, whatever they are at. The engine has no way to: its windows are asked for in the page alone.
pub fn beckon(app: &AppHandle, label: &str) {
    if let Some(window) = app.get_window(label) {
        let _ = window.request_user_attention(Some(tauri::UserAttentionType::Critical));
    }
}

/// Whether a window of the browser's own that is no window of Tauri's is on screen, leaving out `gone`.
pub fn any_seen(app: &AppHandle, gone: Option<&str>) -> bool {
    #[cfg(target_os = "linux")]
    {
        engine::window::all(app)
            .iter()
            .any(|label| Some(label.as_str()) != gone && engine::window::sight(app, label).seen)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (app, gone);
        false
    }
}

/// Works the window page `label` is in, at a press on the bar that page draws; the verb again where no window of the
/// engine's holds it.
pub fn work(app: &AppHandle, label: &str, verb: WindowVerb) -> Option<WindowVerb> {
    #[cfg(target_os = "linux")]
    if let Some(sheet) = engine::sheet(app, label) {
        engine::window::work(app, &sheet, verb);
        return None;
    }
    let _ = (app, label);
    Some(verb)
}

/// Gone, whatever its page would say to that.
pub fn destroy(app: &AppHandle, label: &str) {
    #[cfg(target_os = "linux")]
    if engine::window::is(app, label) {
        return engine::window::close(app, label);
    }
    if let Some(window) = app.get_window(label) {
        let _ = window.destroy();
    }
}

pub fn close_window(app: &AppHandle, label: &str) {
    #[cfg(target_os = "linux")]
    if engine::window::is(app, label) {
        return engine::window::close(app, label);
    }
    if let Some(window) = app.get_window(label) {
        let _ = window.close();
    }
}
