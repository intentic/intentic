//! A WINDOW WITH NOTHING BEHIND ITS PAGE: the app's own bundle in the reader's look, drawn on whatever is under it. A plain one
//! where WebKit cannot draw a clear window (rendering.rs `see_through`), as the cards are, which the page is told the same
//! way (close.rs `card_edge_script`). What puts it on the screen, and where, is its owner's (shell/capture.rs).

use super::bounds::card_gutter;
use super::close::{card_background, card_edge_script, own_shadow};
use super::mode::{card_init_script, wear_script};
use super::scripts::{launch_id_script, BROWSER_ARGS};
use crate::state::AppState;
use gtk::glib::thread_guard::ThreadGuard;
use gtk::glib::translate::ToGlibPtrMut;
use gtk::glib::Propagation;
use gtk::prelude::*;
use tauri::{AppHandle, Manager, Webview, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// The window `label`, not shown yet, whose page is told `drawn`: a script saying what it is to draw. Its page runs in the
/// process of `beside`, where there is one, rather than in one of its own. On the main thread.
pub(crate) fn build(
    app: &AppHandle,
    label: &str,
    title: &str,
    drawn: &str,
    beside: Option<&Webview>,
) -> Result<WebviewWindow, String> {
    let worn = app.state::<AppState>().worn();
    let mut window = WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
        .title(title)
        .decorations(false)
        .skip_taskbar(true)
        .background_color(card_background(worn))
        .transparent(own_shadow())
        .initialization_script(launch_id_script())
        .initialization_script(card_init_script(app, worn))
        .initialization_script(card_edge_script())
        .initialization_script(drawn)
        .additional_browser_args(BROWSER_ARGS)
        .visible(false);
    if let Some(page) = beside.and_then(page_of) {
        window = window.with_related_view(page);
    }
    let window = window.build().map_err(|error| error.to_string())?;
    let _ = window.with_webview(|page| says_it_left(&page.inner()));
    Ok(window)
}

/// WebKit's own handle on `webview`. On the main thread, where what asks for it is run before the call returns.
fn page_of(webview: &Webview) -> Option<webkit2gtk::WebView> {
    let (say, heard) = std::sync::mpsc::channel();
    let ours = move |page: tauri::webview::PlatformWebview| {
        let _ = say.send(ThreadGuard::new(page.inner()));
    };
    webview.with_webview(ours).ok()?;
    heard.try_recv().ok().map(ThreadGuard::into_inner)
}

/// Tells the page of a pointer that left it. A quick one is off the window between two places it was seen at, and Wayland says
/// it left from the first of them, which is on the page: WebKit took it to be there still, and a card that waits for the
/// pointer to go never went.
fn says_it_left(page: &impl IsA<gtk::Widget>) {
    page.connect_leave_notify_event(|page, event| {
        if event.position().0 < 0.0 {
            return Propagation::Proceed;
        }
        let mut event = event.clone();
        let raw: *mut gtk::gdk::ffi::GdkEventCrossing = event.to_glib_none_mut().0;
        // SAFETY: a copy of ours of the event it is, alive until the end of this.
        unsafe {
            (*raw).x = -8.0;
            (*raw).y = -8.0;
        }
        page.event(&event);
        Propagation::Stop
    });
}

/// The clear room round what the page draws, for its shadow: none in a plain window, which is all page.
pub(crate) fn gutter() -> i32 {
    card_gutter() as i32
}

/// Puts the reader's look of now on a page that was built in another.
pub(crate) fn wear(window: &WebviewWindow) {
    let worn = window.state::<AppState>().worn();
    let _ = window.eval(wear_script(worn));
}
