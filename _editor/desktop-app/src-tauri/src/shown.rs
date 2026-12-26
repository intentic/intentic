use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex};

use tauri::{AppHandle, Manager, Webview, Window, WindowEvent};

use crate::labels;
use crate::seams::{self, Page};
use crate::windows::{is_local_window, WORKSPACE};

/* Report visible, non-minimized, active-face windows through intentic-desktop-shown { shown, mirrored }, and seed the state at chrome_is_up.
 * WebView2's unchanged IsVisible makes document.visibilityState unreliable, otherwise hidden windows suppress phone push and loud notices.
 * Linux follows a window hidden in the tray; on Wayland a minimised one is known only when the app minimised it
 * (`MINIMIZED`). Missing events mean shown for compatibility with older apps. The same change sets how much memory
 * WebView2 keeps for the page (`memory_target`). */

/// The DOM event the page listens on, dispatched by `eval` like every other word the app says to a page.
const SHOWN_EVENT: &str = "intentic-desktop-shown";

/// What a page is told about being looked at.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Sight {
    /// It is on screen itself.
    shown: bool,
    /// One of the editor's pages only, the workspace's or a sandbox's tab in Intentic Browser ([`reads`]): a window on
    /// screen draws what this page reads of the sandboxes ([`draws_presence`]), so it goes on reading them though nobody
    /// sees the page itself. Until 2026-12-21 it stopped as This computer took its place, and nothing else in the app can
    /// ask a sandbox anything.
    mirrored: bool,
}

/// What each window's page was last told, by label, so a resize or a focus change that moves nothing says nothing.
static TOLD: LazyLock<Mutex<HashMap<String, Sight>>> = LazyLock::new(Mutex::default);

/// The windows the app minimised itself (its pages' own minimise button, chrome.rs), by label, until they next have the
/// focus. Linux only: GTK3 on Wayland is never told a window was minimised, so tao's `is_minimized` stays false and the
/// page went on being told it was on screen, while GNOME stops drawing it (2026-12-04, Ubuntu 24.04: the compositor's
/// frame callbacks stop, `document.visibilityState` stays `visible`). Nothing brings a minimised window back there but
/// the compositor's activation, which gives it the focus, so the focus is when this is forgotten. Super+H and the
/// dock's minimise go unseen; a page reads those as the keyboard gone (src/passwords/tauriEvents.ts).
static MINIMIZED: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Mutex::default);

/// Whether `page` is on screen. A window that cannot answer counts as shown: a page told it is unseen goes quiet
/// towards its sandbox, and the wrong way round that loses the reader's push rather than adding one. A face the frame
/// is not drawing is out of sight, which the app knows without asking anything.
fn on_screen(page: &Webview) -> bool {
    let window = page.window();
    crate::frame::drawn(page)
        && seams::screen().shows(page.label())
        && seams::browser().is_in_front(window.app_handle(), page.label())
        && window.is_visible().unwrap_or(true)
        && !minimized(&window)
}

impl Page for Webview {
    fn label(&self) -> &str {
        Webview::label(self)
    }

    fn app_handle(&self) -> &AppHandle {
        Manager::app_handle(self)
    }

    fn eval(&self, script: &str) {
        let _ = Webview::eval(self, script);
    }

    fn is_on_screen(&self) -> bool {
        on_screen(self)
    }

    fn webview(&self) -> Option<&Webview> {
        Some(self)
    }
}

/// Whether `window` is minimised, as the platform says or, where it says nothing, as the app did it ([`MINIMIZED`]).
pub fn minimized(window: &Window) -> bool {
    window.is_minimized().unwrap_or(false) || MINIMIZED.lock().unwrap().contains(window.label())
}

/// The app has just minimised `window` at its page's word: its pages are told they are out of sight (Linux, see
/// [`MINIMIZED`]; elsewhere the platform says so itself).
pub fn minimized_by_app(window: &Window) {
    if !cfg!(target_os = "linux") {
        return;
    }
    MINIMIZED.lock().unwrap().insert(window.label().to_string());
    for page in window.webviews() {
        tell(&page, false);
    }
}

/// `window` is coming back in front at a press (frame.rs `show`, windows.rs `raise`): no longer minimised by the app.
pub fn restored(window: &Window) {
    MINIMIZED.lock().unwrap().remove(window.label());
}

/// Whether the page `label` draws how the sandboxes stand, which only an editor's page can read: a local window's rail, and
/// the strip of Intentic Browser's windows.
fn draws_presence(label: &str) -> bool {
    is_local_window(label) || labels::is_browser_window(label)
}

/// Whether one that does is on screen, leaving out `gone`, one being destroyed.
fn presence_on_screen(app: &AppHandle, gone: Option<&str>) -> bool {
    seams::browser().any_seen(app, gone)
        || app.webviews().into_values().any(|page| {
            draws_presence(page.label()) && Some(page.label()) != gone && on_screen(&page)
        })
}

/// Whether page `label` is the one that goes on reading how all the sandboxes stand while it is not seen itself: every tab
/// with a sandbox in it can, and one asking them is enough.
fn reads(app: &AppHandle, label: &str) -> bool {
    if crate::frame::face(app, WORKSPACE).is_some() {
        return label == WORKSPACE;
    }
    seams::browser().reader(app).as_deref() == Some(label)
}

/// A tab of the browser's with the editor in it went, which may have been the one that reads. With none left that can,
/// what the last one said is nobody's word any more.
pub fn reader_gone(app: &AppHandle) {
    let is_read =
        crate::frame::face(app, WORKSPACE).is_some() || seams::browser().reader(app).is_some();
    if is_read {
        tell_readers(app, None);
    } else {
        crate::presence::heard(app, Vec::new());
    }
}

/// The pages that read how the sandboxes stand hear whether anything on screen draws it ([`Sight::mirrored`]).
fn tell_readers(app: &AppHandle, gone: Option<&str>) {
    if let Some(workspace) = crate::frame::face(app, WORKSPACE) {
        tell_without(&workspace, false, gone);
    }
    for page in seams::browser().editors(app) {
        tell_without(page.as_ref(), false, gone);
    }
}

/// The page `label` is gone: one built under the same name is told afresh. Whether there was one.
pub fn forget(label: &str) -> bool {
    TOLD.lock().unwrap().remove(label).is_some()
}

/// Record `sight` for `label` and answer what it was told before; nothing before its first telling.
fn record(told: &Mutex<HashMap<String, Sight>>, label: &str, sight: Sight) -> Option<Sight> {
    told.lock().unwrap().insert(label.to_string(), sight)
}

/// Tell `window`'s page whether it is shown: when that changed, or `always` for a page that has just loaded. A window
/// coming back on screen also gets the app's mark back on its taskbar button, which Windows drops with the button
/// (badge.rs).
///
/// A window that draws the sandboxes coming on screen or leaving it is news to the pages that read them as well
/// ([`Sight::mirrored`]). A web page (browser/pages.rs) is counted and told nothing: it is no page of the app's.
///
/// Never with the browser's windows held (browser.rs `hosts`): it asks them which page is in front.
pub fn tell(window: &Webview, always: bool) {
    tell_view(window, always);
}

/// [`tell`], for a page whatever draws it.
pub fn tell_view(page: &dyn Page, always: bool) {
    tell_without(page, always, None);
}

/// Another of Intentic OS's two places is on the screen (shell/places.rs): the pages of both hear which of them is seen.
#[cfg(target_os = "linux")]
pub fn place_changed(app: &AppHandle) {
    for face in crate::frame::faces(app) {
        tell(&face, false);
    }
    let browser = seams::browser();
    for page in browser.strip(app).into_iter().chain(browser.editors(app)) {
        tell_view(page.as_ref(), false);
    }
}

/// The window that page `label` filled went, one of the browser's own that is none of Tauri's ([`watch`] says it of those).
#[cfg(target_os = "linux")]
pub fn window_gone(app: &AppHandle, label: &str) {
    forget(label);
    // It may have been the last one drawing what the editor's pages read.
    tell_readers(app, Some(label));
}

/// [`tell`], with the local window `gone` no longer counted: it is being destroyed, and may still be listed.
fn tell_without(page: &dyn Page, always: bool, gone: Option<&str>) {
    let app = page.app_handle();
    let sight = Sight {
        shown: page.is_on_screen(),
        mirrored: reads(app, page.label()) && presence_on_screen(app, gone),
    };
    let before = record(&TOLD, page.label(), sight);
    let moved = before.map(|before| before.shown) != Some(sight.shown);
    if let Some(webview) = page.webview().filter(|_| moved) {
        memory_target(webview, sight.shown);
        if sight.shown {
            crate::badge::window_shown(webview);
        }
    }
    if (always || before != Some(sight)) && !labels::is_site(page.label()) {
        page.eval(&told_script(sight));
    }
    if moved && draws_presence(page.label()) {
        tell_readers(app, gone);
    }
}

/// The event as the page hears it (the web's workbench/window/onScreen.ts). Pure.
fn told_script(Sight { shown, mirrored }: Sight) -> String {
    format!(
        "window.dispatchEvent(new CustomEvent('{SHOWN_EVENT}', {{ detail: {{ shown: {shown}, mirrored: {mirrored} }} }}));"
    )
}

/// What WebView2 keeps in memory for a page out of sight: as little as it can (`MemoryUsageTargetLevel` low), and as
/// usual once the page is back on screen. Low is what Chromium does under memory pressure: a full collection of V8 and
/// Blink's heaps, and its caches let go. The page keeps running (its sandbox streams, the wake word, notices), which a
/// suspended page would not; and a face that stepped aside, a window in the tray or on the taskbar, and a spare built
/// ahead of its folder are all most of what the app holds while nobody looks at it. A WebView2 runtime too old to have
/// the setting leaves the page at the usual target.
#[cfg(windows)]
fn memory_target(page: &Webview, shown: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    };
    use windows::core::Interface;
    let level = if shown {
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
    } else {
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
    };
    let _ = page.with_webview(move |webview| {
        // SAFETY: plain COM calls on the controller this webview owns, made on the thread that created it
        // (`with_webview` runs there).
        unsafe {
            let Ok(core) = webview.controller().CoreWebView2() else {
                return;
            };
            if let Ok(core) = core.cast::<ICoreWebView2_19>() {
                let _ = core.SetMemoryUsageTargetLevel(level);
            }
        }
    });
}

/// WebKitGTK has no such setting; it already follows the window's visibility.
#[cfg(not(windows))]
fn memory_target(_page: &Webview, _shown: bool) {}

/// Keep the pages in `window` told for the life of the window: the two faces in the frame, or a window's own page. A
/// minimise or a restore arrives as a resize (tao reports the minimised one with a zero size), and a window the app
/// hides or shows itself loses or takes the focus; the app's own `show` and `hide` say it too (frame.rs, windows.rs), so
/// this is the catch for what the platform did on its own.
pub fn watch(window: &Window) {
    let app = window.app_handle().clone();
    let label = window.label().to_string();
    window.on_window_event(move |event| match event {
        WindowEvent::Resized(_) | WindowEvent::Focused(_) => {
            if matches!(event, WindowEvent::Focused(true)) {
                MINIMIZED.lock().unwrap().remove(&label);
                crate::handed_setup::app::reader_back(&app);
            }
            if let Some(window) = app.get_window(&label) {
                for page in window.webviews() {
                    tell(&page, false);
                }
            }
        }
        WindowEvent::Destroyed => {
            MINIMIZED.lock().unwrap().remove(&label);
            {
                let mut told = TOLD.lock().unwrap();
                // A window's own page shares its label; the frame's faces go with the frame.
                told.remove(&label);
                if label == crate::frame::FRAME {
                    told.remove(WORKSPACE);
                    told.remove(crate::windows::HOME);
                    return;
                }
            }
            // It may have been the last one drawing what the editor's pages read.
            if draws_presence(&label) {
                tell_readers(&app, Some(&label));
            }
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const ON_SCREEN: Sight = Sight {
        shown: true,
        mirrored: false,
    };
    const HIDDEN: Sight = Sight {
        shown: false,
        mirrored: false,
    };

    #[test]
    fn a_page_is_told_once_per_change_and_first_of_all() {
        let told = Mutex::default();
        assert_eq!(record(&told, "workspace", ON_SCREEN), None);
        assert_eq!(record(&told, "workspace", ON_SCREEN), Some(ON_SCREEN));
        assert_eq!(record(&told, "workspace", HIDDEN), Some(ON_SCREEN));
        assert_eq!(record(&told, "workspace", HIDDEN), Some(HIDDEN));
    }

    #[test]
    fn each_window_is_told_about_itself() {
        let told = Mutex::default();
        assert_eq!(record(&told, "workspace", ON_SCREEN), None);
        assert_eq!(
            record(&told, "floating-chat", HIDDEN),
            None,
            "another window's first telling is its own"
        );
        assert_eq!(
            record(&told, "workspace", ON_SCREEN),
            Some(ON_SCREEN),
            "the workspace has not moved"
        );
    }

    /// This computer coming up over the workspace: the page is out of sight and still read from, which is news of its own.
    #[test]
    fn the_workspace_behind_this_computer_is_told_its_readings_are_drawn() {
        let behind = Sight {
            shown: false,
            mirrored: true,
        };
        assert_ne!(behind, HIDDEN);
        assert_eq!(
            told_script(behind),
            "window.dispatchEvent(new CustomEvent('intentic-desktop-shown', { detail: { shown: false, mirrored: true } }));"
        );
    }
}
