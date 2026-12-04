use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex};

use tauri::{Manager, Webview, Window, WindowEvent};

/* Report visible, non-minimized, active-face windows through intentic-desktop-shown { shown }, and seed the state at chrome_is_up.
 * WebView2's unchanged IsVisible makes document.visibilityState unreliable, otherwise hidden windows suppress phone push and loud notices.
 * Linux follows a window hidden in the tray; on Wayland a minimised one is known only when the app minimised it
 * (`MINIMIZED`). Missing events mean shown for compatibility with older apps. The same change sets how much memory
 * WebView2 keeps for the page (`memory_target`). */

/// The DOM event the page listens on, dispatched by `eval` like every other word the app says to a page.
const SHOWN_EVENT: &str = "intentic-desktop-shown";

/// What each window's page was last told, by label, so a resize or a focus change that moves nothing says nothing.
static TOLD: LazyLock<Mutex<HashMap<String, bool>>> = LazyLock::new(Mutex::default);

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
    crate::frame::drawn(page) && window.is_visible().unwrap_or(true) && !minimized(&window)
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

/// Record `shown` for `label`; whether that is a change from what was told before (a first telling is one).
fn changed(told: &Mutex<HashMap<String, bool>>, label: &str, shown: bool) -> bool {
    told.lock().unwrap().insert(label.to_string(), shown) != Some(shown)
}

/// Tell `window`'s page whether it is shown: when that changed, or `always` for a page that has just loaded. A window
/// coming back on screen also gets the app's mark back on its taskbar button, which Windows drops with the button
/// (badge.rs).
pub fn tell(window: &Webview, always: bool) {
    let shown = on_screen(window);
    let moved = changed(&TOLD, window.label(), shown);
    if moved {
        memory_target(window, shown);
    }
    if moved && shown {
        crate::badge::window_shown(window);
    }
    if !always && !moved {
        return;
    }
    let _ = window.eval(format!(
        "window.dispatchEvent(new CustomEvent('{SHOWN_EVENT}', {{ detail: {{ shown: {shown} }} }}));"
    ));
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
            }
            if let Some(window) = app.get_window(&label) {
                for page in window.webviews() {
                    tell(&page, false);
                }
            }
        }
        WindowEvent::Destroyed => {
            MINIMIZED.lock().unwrap().remove(&label);
            let mut told = TOLD.lock().unwrap();
            // A window's own page shares its label; the frame's faces go with the frame.
            told.remove(&label);
            if label == crate::frame::FRAME {
                told.remove(crate::windows::WORKSPACE);
                told.remove(crate::windows::HOME);
            }
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_is_told_once_per_change_and_first_of_all() {
        let told = Mutex::default();
        assert!(changed(&told, "workspace", true), "a first telling");
        assert!(!changed(&told, "workspace", true), "the same again");
        assert!(changed(&told, "workspace", false), "hidden in the tray");
        assert!(!changed(&told, "workspace", false));
        assert!(changed(&told, "workspace", true), "back from it");
    }

    #[test]
    fn each_window_is_told_about_itself() {
        let told = Mutex::default();
        assert!(changed(&told, "workspace", true));
        assert!(
            changed(&told, "floating-chat", true),
            "another window's first telling is its own"
        );
        assert!(changed(&told, "floating-chat", false));
        assert!(
            !changed(&told, "workspace", true),
            "the workspace has not moved"
        );
    }
}
