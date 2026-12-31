use super::bounds::fit_width;
use super::close::request_close;
use super::mode::announced;
use super::present::{Asked, Press};
use super::unsaved::{is_local_window, UNSAVED};
use super::warmth::workspace_shown;
use super::{raise, show_home, show_workspace, HOME, WORKSPACE};
use crate::setup_link::WindowVerb;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex, PoisonError};
use std::time::Duration;
use tauri::{AppHandle, Manager, Webview};

/* THE TITLE BAR THE PAGE DRAWS, AND THE FRAME THAT COMES BACK IF IT DOES NOT. */

/// What the page has said about one frameless window: that its bar is up (`Ready`), and the maximised state
/// last announced to it, so a resize that changes nothing sends nothing. One per window, by label — a floating
/// panel's page announces its own bar, and the workspace's answer must not stand in for it.
#[derive(Default)]
struct Chrome {
    ready: AtomicBool,
    /// The page said, with its `ready`, that it will say when its first screen is drawn (`drawn`).
    screen_follows: AtomicBool,
    /// The page's first screen is drawn and painted (setup_link.rs `WindowVerb::Drawn`).
    drawn: AtomicBool,
    maximized: AtomicBool,
    /// The page has no bar of its own to be moved and closed by (none drawn in time, or the app's offline page), so the
    /// window it is drawn in wears the platform's: a window of its own at once, the frame while it draws this face.
    bare: AtomicBool,
}

static CHROMES: LazyLock<Mutex<HashMap<String, Arc<Chrome>>>> = LazyLock::new(Mutex::default);

/// Rung whenever a page says something that may make its screen drawn ([`screen_is_drawn`]): its bar up, its `drawn`,
/// that it has no bar. A face held back for its page waits on it ([`screen_drawn_within`]) rather than looking again.
static SAID: tokio::sync::Notify = tokio::sync::Notify::const_new();

fn chrome_of(label: &str) -> Arc<Chrome> {
    CHROMES
        .lock()
        .unwrap()
        .entry(label.to_string())
        .or_default()
        .clone()
}

/// A face's page loading anew (a reload, the sidecar's new port, the app's copy of the editor put in its place): what the
/// page before it said about its first screen was that page's, so a press now waits for this one's
/// ([`screen_is_drawn`], windows.rs `when_drawn`) rather than drawing it half loaded. Its bar stays as it was told, which
/// the frame's decorations follow: this page says it again as it mounts. _(Until 2026-12-21) A face kept its `drawn` from
/// its first page for its whole life._
pub(crate) fn page_loading(label: &str) {
    if crate::frame::is_face(label) {
        chrome_of(label).drawn.store(false, Ordering::Relaxed);
    }
}

/// A destroyed window's record goes with it, so the next window under that label starts unannounced and gets
/// its own grace rather than inheriting a bar that was up in a window that no longer exists.
pub(crate) fn forget_chrome(label: &str) {
    CHROMES.lock().unwrap().remove(label);
}

/// The event the page listens on for what the window is doing to itself. A DOM event dispatched by `eval` —
/// the update banner's channel exactly (update.rs `announce_to_workspace`), and one-way for the same reason:
/// nothing is returned and nothing becomes callable.
const FRAME_EVENT: &str = "intentic-desktop-window";

/* The app and the SPA ship separately — a binary somebody installed once, against a page deployed continuously. */
const CHROME_GRACE: Duration = Duration::from_secs(8);

/// What a page that has drawn its bar carries on its root element: WindowControls sets it as it mounts, in the same
/// breath as it sends `ready`.
const BAR_DRAWN: &str = "document.documentElement.hasAttribute('data-frameless')";

/// How long a page gets to answer whether its bar is drawn, before the frame comes back anyway.
const BAR_ANSWER: Duration = Duration::from_secs(2);

/// Hand the platform's frame back if nothing draws a bar in time. Armed once, when the window is built (a spare's,
/// when it is worn); the record it holds is that build's, so a window destroyed and rebuilt within the grace is
/// judged by its own.
///
/// A missing `ready` is not yet a missing bar. `ready` is a link, and a page that sets two links in one task keeps
/// only the last: WebKit schedules each `location.href` and drops the one pending when the next is set, and the bar
/// announces its scheme right behind `ready` (a local window's unsaved-changes guard says its state in the same
/// breath). So the page is asked whether its bar is drawn, and only a page that says no, or says nothing, gets the
/// frame back.
pub(super) fn arm_frame_fallback(app: &AppHandle, label: &str) {
    let app = app.clone();
    let label = label.to_string();
    let chrome = chrome_of(&label);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(CHROME_GRACE).await;
        if chrome.ready.load(Ordering::Relaxed) || !Arc::ptr_eq(&chrome, &chrome_of(&label)) {
            return;
        }
        let Some(page) = app.get_webview(&label) else {
            return;
        };
        if bar_drawn(&page).await {
            chrome_is_up(&page);
            return;
        }
        eprintln!("no title bar from the page in {label}: handing back the platform's frame");
        wear_platform_bar(&page, true);
    });
}

/// Whether `page` has drawn its bar ([`BAR_DRAWN`]), within [`BAR_ANSWER`]; a page that does not answer has not. The
/// answer is awaited as it comes back, not looked for.
async fn bar_drawn(page: &Webview) -> bool {
    let (tell, heard) = tokio::sync::oneshot::channel::<String>();
    let tell = Mutex::new(Some(tell));
    let asked = page.eval_with_callback(BAR_DRAWN, move |answer| {
        if let Some(tell) = tell.lock().unwrap_or_else(PoisonError::into_inner).take() {
            let _ = tell.send(answer);
        }
    });
    if asked.is_err() {
        return false;
    }
    matches!(tokio::time::timeout(BAR_ANSWER, heard).await, Ok(Ok(answer)) if says_yes(&answer))
}

/// An evaluated script's answer, as the webview hands it back (JSON), read as a yes.
fn says_yes(answer: &str) -> bool {
    answer.trim() == "true"
}

/// Whether the page `label` has said it will say when its first screen is drawn ([`screen_is_drawn`]).
pub(crate) fn screen_follows(label: &str) -> bool {
    chrome_of(label).screen_follows.load(Ordering::Relaxed)
}

/// Whether the page `label` has drawn the screen it will be seen with: said so (`drawn`); or, from a page too old to say
/// it, its bar is up, which is all such a page says; or it is a page that draws no bar and will say nothing (the app's
/// offline page, a page whose bar never came), which is all there is to show. A bar that is up is not a screen: it
/// mounts with the page's root, before the route's shell, so only the window's three buttons are sure to be drawn by then.
pub(crate) fn screen_is_drawn(label: &str) -> bool {
    let chrome = chrome_of(label);
    screen_drawn(
        chrome.ready.load(Ordering::Relaxed),
        chrome.screen_follows.load(Ordering::Relaxed),
        chrome.drawn.load(Ordering::Relaxed),
        chrome.bare.load(Ordering::Relaxed),
    )
}

/// Whether the page `label` draws the screen it will be seen with within `limit`: answered as soon as it says so, from the
/// page's own word ([`SAID`]), or at the limit with how it stands then.
pub(crate) async fn screen_drawn_within(label: &str, limit: Duration) -> bool {
    let until = tokio::time::Instant::now() + limit;
    loop {
        // Listening before the look, so a word that lands between the two is not missed.
        let mut said = std::pin::pin!(SAID.notified());
        said.as_mut().enable();
        if screen_is_drawn(label) {
            return true;
        }
        if tokio::time::timeout_at(until, said).await.is_err() {
            return screen_is_drawn(label);
        }
    }
}

/// [`screen_is_drawn`], from what the page has said: its bar up, its promise of a `drawn`, the `drawn`, and whether it
/// is a page with no bar of its own. Pure.
fn screen_drawn(ready: bool, screen_follows: bool, drawn: bool, bare: bool) -> bool {
    drawn || bare || (ready && !screen_follows)
}

/// The page saying its bar is up. Taking the platform's frame off is a no-op in the ordinary case and the whole point
/// in the slow one: a page that arrives after the fallback fired takes the frame off again, so the window ends in the
/// state the page can actually drive either way round.
fn chrome_is_up(page: &Webview) {
    chrome_of(page.label()).ready.store(true, Ordering::Relaxed);
    SAID.notify_waiters();
    wear_platform_bar(page, false);
    // Unconditionally, because this is a page that has just loaded: it knows nothing yet about a window that
    // may have been maximised before it got here, or hidden.
    announce_frame(page, true);
    crate::shown::tell(page, true);
}

/// A page that has just loaded is in nobody's full screen, so a window still in it was left there by the page before
/// (one reloaded or navigated away mid-slideshow, whose way out went with it): it is put back as it was.
fn leave_stale_fullscreen(page: &Webview) {
    if crate::machine::kiosk() || !crate::frame::drawn(page) {
        return;
    }
    let window = page.window();
    if window.is_fullscreen().unwrap_or(false) {
        let _ = window.set_fullscreen(false);
    }
}

/// Whether the window `page` is drawn in wears the platform's title bar, because the page has none (`bare`) or not.
/// A window of its own takes it at once; the frame takes what the face it draws needs ([`fit_decorations`]), so a
/// face out of sight never puts a bar over the one on screen.
fn wear_platform_bar(page: &Webview, bare: bool) {
    chrome_of(page.label()).bare.store(bare, Ordering::Relaxed);
    SAID.notify_waiters();
    if crate::frame::is_face(page.label()) {
        fit_decorations(page.app_handle());
    } else if !crate::labels::is_editor_tab(page.label()) {
        // A sandbox in Intentic Browser's window stands under the strip, which is the window's bar whatever it shows.
        let _ = page.window().set_decorations(bare);
    }
}

/// The workspace face is on a page of the app's own that draws no bar (offline.rs): the frame wears the platform's
/// while it shows it, until a page that draws one says so (`chrome_is_up`).
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn page_has_no_bar(page: &Webview) {
    wear_platform_bar(page, true);
}

/// The frame wears the platform's title bar while the face it draws has no bar of its own, and only then. Asked only
/// when it would change: taking a frame off that is already off still makes Windows recompute the window's frame.
pub(super) fn fit_decorations(app: &AppHandle) {
    let (Some(frame), Some(shown)) = (crate::frame::frame(app), crate::frame::shown()) else {
        return;
    };
    let bare = chrome_of(shown).bare.load(Ordering::Relaxed);
    if frame.is_decorated().unwrap_or(!bare) != bare {
        let _ = frame.set_decorations(bare);
    }
}

/// Tell the page whether the window it is drawn in is maximised. `always` is for a page that has just announced itself
/// and has no state at all; every other caller is an event, and sends only what CHANGED.
pub(crate) fn announce_frame(page: &Webview, always: bool) {
    let maximized = page.window().is_maximized().unwrap_or(false);
    let changed = chrome_of(page.label())
        .maximized
        .swap(maximized, Ordering::Relaxed)
        != maximized;
    if !always && !changed {
        return;
    }
    let _ = page.eval(frame_script(maximized));
}

/// What a page is told of the window it is in. Pure.
pub(crate) fn frame_script(maximized: bool) -> String {
    format!(
        "window.dispatchEvent(new CustomEvent('{FRAME_EVENT}', {{ detail: {{ maximized: {maximized} }} }}));"
    )
}

/// The page `label`, in a window that is none of Tauri's, says its bar is up.
#[cfg(target_os = "linux")]
pub(crate) fn bar_is_up(label: &str, screen_follows: bool) {
    let chrome = chrome_of(label);
    if screen_follows {
        chrome.screen_follows.store(true, Ordering::Relaxed);
    }
    chrome.ready.store(true, Ordering::Relaxed);
    SAID.notify_waiters();
}

/// The page `label` has drawn its first screen.
pub(crate) fn page_drew(app: &AppHandle, label: &str) {
    chrome_of(label).drawn.store(true, Ordering::Relaxed);
    SAID.notify_waiters();
    if label == WORKSPACE {
        crate::processes::page_came_up(app);
    }
    if crate::labels::is_editor_tab(label) || crate::labels::is_document(label) {
        // It draws no bar to say `ready` with, which is when every other page first hears whether it is seen.
        if let Some(page) = crate::seams::browser().page(app, label) {
            crate::shown::tell_view(page.as_ref(), true);
        }
    }
}

/* A PRESS ON THE PAGE'S OWN TITLE BAR — answered on the window it was pressed in. */
///
/// A face's page works the frame it is drawn in.
pub(super) fn work_the_window(app: &AppHandle, label: &str, verb: WindowVerb) {
    let Some(verb) = crate::seams::browser().works(app, label, verb) else {
        return;
    };
    let Some(page) = app.get_webview(label) else {
        return;
    };
    let window = page.window();
    let face = crate::frame::is_face(label);
    match verb {
        WindowVerb::Ready { screen_follows } => {
            // Before the bar is marked up, so a face waiting on this page never reads it as an old page's whole word.
            if screen_follows {
                chrome_of(label)
                    .screen_follows
                    .store(true, Ordering::Relaxed);
            }
            leave_stale_fullscreen(&page);
            chrome_is_up(&page);
            if label == WORKSPACE {
                crate::processes::page_came_up(app);
            }
        }
        WindowVerb::Drawn => page_drew(app, label),
        WindowVerb::Shown(sandbox) if label == WORKSPACE => workspace_shown(app, sandbox),
        WindowVerb::Shown(_) => {}
        WindowVerb::At(sandbox) => crate::seams::browser().is_at(app, label, sandbox),
        WindowVerb::Bar(items) => crate::seams::browser().has_on_bar(app, label, items),
        WindowVerb::Room(word) => crate::seams::browser().says_of_room(app, label, word),
        WindowVerb::BarKeys(item) => crate::seams::browser().wants_bar_keys(app, label, &item),
        WindowVerb::Awaits(on) => crate::seams::browser().awaits(app, label, on),
        // sway does neither on Intentic OS's screen.
        WindowVerb::Minimize | WindowVerb::Maximize if crate::machine::kiosk() => {}
        WindowVerb::Minimize => {
            let _ = window.minimize();
            crate::shown::minimized_by_app(&window);
        }
        WindowVerb::Maximize => {
            let _ = if window.is_maximized().unwrap_or(false) {
                window.unmaximize()
            } else {
                window.maximize()
            };
            // The resize event says the same thing a moment later and is deduplicated against this; sending it
            // here is what makes the glyph flip on the press rather than on the platform's next frame.
            announce_frame(&page, false);
        }
        // A face's × is a question and hides (`request_close`), the workspace's and the main window's alike; a
        // floating panel's × is its dock, and the window simply goes. Any other local window's goes through its
        // CloseRequested, where unsaved changes hold it until its page has asked (`close_turn`), which `confirmed`
        // says it has.
        WindowVerb::Close { .. } if face => request_close(app),
        // A tab's page closes itself, never the window every other tab is in; and the browser's that is the screen stays.
        WindowVerb::Close { .. } if crate::seams::browser().closes(app, label) => {}
        WindowVerb::Close { confirmed } => {
            if confirmed && is_local_window(label) {
                UNSAVED.lock().unwrap().confirmed.insert(label.to_string());
            }
            let _ = window.close();
        }
        WindowVerb::Dirty(dirty) => {
            if is_local_window(label) {
                UNSAVED.lock().unwrap().mark_dirty(label, dirty);
            }
        }
        // The platform's own move loop, started while the button is still down — the same call a Tauri drag
        // region makes, reached by a link instead of by a command.
        WindowVerb::Drag => {
            let _ = window.start_dragging();
        }
        // A face comes back the way the tray brings it back, in the other face's place.
        WindowVerb::Raise if label == WORKSPACE => show_workspace(app, Press::by(Asked::Page)),
        WindowVerb::Raise if label == HOME => show_home(app, Press::by(Asked::Page)),
        WindowVerb::Raise => raise(Press::by(Asked::Page), &page),
        WindowVerb::Fit(width) => fit_width(&window, f64::from(width)),
        // Sway owns the kiosk's screen (frame.rs keeps the frame out of full screen there), and a face out of sight
        // does not get to take the screen from the one on it.
        WindowVerb::Fullscreen(_)
            if (crate::machine::kiosk() && face) || !crate::frame::drawn(&page) => {}
        WindowVerb::Fullscreen(on) => {
            if window.is_fullscreen().unwrap_or(!on) != on {
                let _ = window.set_fullscreen(on);
            }
        }
        // Answered before this is reached (`handle_link`); it is about the app's faces, not this window.
        WindowVerb::Mode(mode, look) => announced(app, mode, look),
        // Answered before this is reached too (`handle_link`): about every page of the app, not this window.
        WindowVerb::Prefs(values) => super::prefs::heard(app, label, values),
        WindowVerb::Holds(holds) => crate::update::page_holds(label, holds),
        // Only the face the reader is looking at speaks for them.
        WindowVerb::Stay if crate::frame::shown() == Some(label) => crate::frame::stay(),
        WindowVerb::Stay => {}
        // Answered before this is reached (`handle_link`).
        WindowVerb::OwnAgain => crate::own_sandbox::pressed(app),
        // The same for a tab of the browser's.
        WindowVerb::SignedIn => crate::seams::browser().sign_in_ends(app, label),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The page's answer to whether its bar is drawn, as a webview hands an evaluated boolean back.
    #[test]
    fn a_page_says_its_bar_is_drawn_with_a_plain_true() {
        assert!(says_yes("true"));
        assert!(says_yes(" true\n"));
        assert!(!says_yes("false"));
        assert!(!says_yes("null"));
        assert!(!says_yes(""));
        assert_eq!(
            BAR_DRAWN,
            "document.documentElement.hasAttribute('data-frameless')"
        );
    }

    /// A page that promised to say when its screen is drawn is waited on until it does; its bar alone is not its screen.
    /// A page from before the promise is taken at its bar's word, as every page was.
    #[test]
    fn a_screen_is_drawn_when_the_page_says_so_or_an_older_page_has_its_bar_up() {
        assert!(
            !screen_drawn(false, false, false, false),
            "nothing said yet"
        );
        assert!(
            screen_drawn(true, false, false, false),
            "an older page: its bar is all it says"
        );
        assert!(
            !screen_drawn(true, true, false, false),
            "the bar is up, the screen not yet"
        );
        assert!(screen_drawn(true, true, true, false));
        assert!(
            screen_drawn(false, false, true, false),
            "a drawn that overtook its ready"
        );
        assert!(
            screen_drawn(false, false, false, true),
            "the app's offline page, which says nothing"
        );
    }
}
