use super::bounds::{card_gutter, center_over, confirm_window, window_on_screen};
use super::mode::{card_init_script, face_background};
use super::scripts::{launch_id_script, BROWSER_ARGS};
use super::unsaved::forget_unsaved;
use super::{folder_window_on_screen, shown_face};
use crate::state::CloseAction;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, Window};

/// The third label, and NOT a third face: the quit card (quit_card.rs), a dialog the app draws about the window it is
/// standing in front of. It keeps to the one-window rule the way a dialog does — off the taskbar, owned by the frame it
/// is about, and gone the moment it is answered.
pub const CONFIRM_CLOSE: &str = "confirm-close";

/* THE × IS A QUESTION, ASKED BEFORE ANYTHING HAPPENS — and asked in this app's own voice. */
pub(crate) fn request_close(app: &AppHandle) {
    // In kiosk mode this app is the screen (os.rs `kiosk`): hiding the frame to a tray leaves it empty, and a Quit only has
    // the session start the app again. This computer stays (2026-10-13), and any other face gives way to it.
    if crate::machine::kiosk() {
        if crate::frame::shown() == Some(super::WORKSPACE) {
            super::show_home(app, super::Press::by(super::present::Asked::Page));
        }
        return;
    }
    let chosen = app.state::<crate::state::AppState>().close_action();
    match face_close(folder_window_on_screen(app, None), chosen) {
        Some(action) => apply_close(app, action),
        // Asked on the quit card, with what a quit would interrupt on it too, so choosing Quit there asks nothing more.
        None => {
            super::quit_card::ask(app, true, 0);
        }
    }
}

/// What a face's × comes to. Beside a folder or document window still on screen it closes the face alone, as the × of
/// one of an app's windows does, and asks nothing, since the app is not closing; the app ends, when the reader chose
/// "Quit", with its last window (`quit_with_last_window`). Otherwise it is what the reader chose, and `None` asks.
/// _(2026-10-16) "Quit" ended the app from any face's ×, and took every folder window open beside it down too._
fn face_close(folder_window_on_screen: bool, chosen: Option<CloseAction>) -> Option<CloseAction> {
    if folder_window_on_screen {
        Some(CloseAction::Tray)
    } else {
        chosen
    }
}

/// The reader closed the folder or document window `own`. When it was the last window of the app on screen, the app does
/// what the reader chose the × to do: "Quit" ends it, as a face's × would; the tray, or nothing chosen yet, leaves it
/// running there as before. Never in kiosk mode, where the session would only start the app again. Whether the app ends.
pub(crate) fn quit_with_last_window(app: &AppHandle, own: &str) -> bool {
    if crate::machine::kiosk() {
        return false;
    }
    let another_on_screen = crate::frame::on_screen(app) || folder_window_on_screen(app, Some(own));
    let chosen = app.state::<crate::state::AppState>().close_action();
    let quits = quits_with_last_window(another_on_screen, chosen);
    if quits {
        // Its close goes ahead (nothing unsaved, or the reader let it go), so the Quit does not ask about it again.
        forget_unsaved(own);
        app.exit(0);
    }
    quits
}

/// Pure, for the tests: whether a folder or document window's close ends the app.
fn quits_with_last_window(another_on_screen: bool, chosen: Option<CloseAction>) -> bool {
    !another_on_screen && chosen == Some(CloseAction::Quit)
}

/// Both answers, once one has been kept. Hiding rather than destroying is what makes the tray instant, and
/// `exit` is the tray menu's own Quit reached from the × instead — same exit, so a downloaded update installs
/// on the way out exactly as it would there. The frame steps aside with both faces in it, and the × was its.
fn apply_close(app: &AppHandle, action: CloseAction) {
    match action {
        CloseAction::Tray => hide_faces(app),
        CloseAction::Quit => app.exit(0),
    }
}

/// The frame to the tray, from where "Open Intentic" brings back the face last in use.
pub(super) fn hide_faces(app: &AppHandle) {
    crate::frame::hide(app);
}

/// Raise the quit card over the window it is about, `card` being the script that hands the page what to ask. Built
/// hidden and placed before it is ever shown, the same as the frame, so nothing appears in the wrong spot for a frame.
/// Already up, it is put back over the face as it is (`card` is not drawn again).
///
/// A failure is the caller's to answer (quit_card.rs `fall_back`): a close that seems to be ignored is the worst outcome
/// available, so a close falls through to the tray.
pub(super) fn show_card(app: &AppHandle, card: Option<String>) -> Result<(), String> {
    let (face, was_minimized) = match face_to_ask_over(app) {
        Some(pair) => (Some(pair.0), pair.1),
        None => (None, false),
    };
    if let Some(window) = app.get_webview_window(CONFIRM_CLOSE) {
        // Asked again while the question is up: put it back over the face, on screen, rather than only focusing it
        // wherever it is. A question nobody can see that every × only focuses is a × that does nothing.
        let size = window
            .outer_size()
            .ok()
            .zip(window.scale_factor().ok())
            .map(|(size, scale)| size.to_logical::<f64>(scale))
            .unwrap_or_else(confirm_window);
        center_over(&window, face.as_ref(), size);
        let _ = window.show();
        let _ = window.set_focus();
        return Ok(());
    }
    let Some(card) = card else {
        return Err("the quit card is not up, and nothing was handed to draw".into());
    };
    // Owned by the frame only while it is on screen: a dialog owned by a minimised window is hidden with it.
    // When the face was just unminimized, `is_minimized()` can still read true because Windows restores
    // asynchronously — but the face WILL be on screen, so the dialog must be owned by it: ownership is what
    // keeps the dialog above the face. Without it, the face's restore animation and the dialog fight for the
    // foreground, and the dialog flickers behind the face (2026-10-24).
    let parent = if was_minimized {
        face
    } else {
        face.filter(window_on_screen)
    };
    let worn = app.state::<crate::state::AppState>().worn();
    let opening = confirm_window();
    let mut builder =
        WebviewWindowBuilder::new(app, CONFIRM_CLOSE, WebviewUrl::App("index.html".into()))
            .title("Intentic")
            .inner_size(opening.width, opening.height)
            // A card, not a window: the page draws its own header and ×, and there is nothing in a two-answer
            // question for an OS title bar to add. Its shadow is what separates it from the workspace under
            // it once the frame is gone: Windows' own, and on Linux the card's, in a transparent window with
            // room around it (`own_shadow`). Resizable so `fit_to_content` can size it to its rendered content:
            // GTK pins a non-resizable window to its child's requisition and ignores a resize.
            .decorations(false)
            .shadow(true)
            .maximizable(false)
            .minimizable(false)
            // No second taskbar entry and no second alt-tab stop: this app is one window, and a dialog is
            // something you answer, not something you switch to.
            .skip_taskbar(true)
            // The frame between "window mapped" and "webview painted", which is white by default and reads as
            // a flash on a dark dialog — the exact impression of malfunction this whole change is about. Clear
            // where the card draws its own shadow: nothing is drawn until the card is.
            .background_color(card_background(worn))
            .transparent(own_shadow())
            .initialization_script(launch_id_script())
            .initialization_script(card_init_script(app, worn))
            .initialization_script(card_edge_script())
            .initialization_script(card)
            // Nothing here reaches loopback. It carries the arguments so every window in this process agrees
            // on them, because the first one built is the one that configures the environment (BROWSER_ARGS).
            .additional_browser_args(BROWSER_ARGS)
            .visible(false)
            // When the face was just unminimized from the taskbar, Windows restores it with a foreground
            // activation that races the dialog's own `set_focus`. Always-on-top keeps the dialog above the
            // face throughout the restore animation; `fit_to_content` clears it once the dialog's content has
            // rendered and the restore is over (2026-10-24).
            .always_on_top(was_minimized);
    if let Some(parent) = &parent {
        builder = owned_by(builder, parent)
            .map_err(|error| format!("it could not be owned by the app's window: {error}"))?;
    }
    let window = builder.build().map_err(|error| error.to_string())?;
    // Closed without an answer (its ×, Escape, Alt+F4): the app stays as it was.
    window.on_window_event(|event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            super::quit_card::gone();
        }
    });
    center_over(&window, parent.as_ref(), opening);
    let _ = window.show();
    let _ = window.set_focus();
    Ok(())
}

/// Whether the card draws its own shadow in a transparent window with room around it ([`card_gutter`]): on Linux, where
/// WebKit can draw such a window.
pub(super) fn own_shadow() -> bool {
    card_gutter() > 0.0
}

/// What tells the card's page how it is set off from what is under it: by its own shadow, by a line along its window's
/// edge where Linux gives it neither shadow nor room for one (styles.css `data-card-edge`), or by Windows, which does it
/// itself. Pure.
pub(super) fn card_edge_script() -> &'static str {
    if own_shadow() {
        "window.__INTENTIC_CARD_SHADOW__ = true;"
    } else if cfg!(target_os = "linux") {
        "window.__INTENTIC_CARD_EDGE__ = true;"
    } else {
        ""
    }
}

/// A window of the app's own page as a card: without a frame, set off by its shadow, in the reader's look and language.
pub(crate) fn as_card<'a>(
    builder: WebviewWindowBuilder<'a, tauri::Wry, AppHandle>,
    app: &AppHandle,
) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    let worn = app.state::<crate::state::AppState>().worn();
    builder
        .decorations(false)
        .shadow(true)
        .maximizable(false)
        .minimizable(false)
        .skip_taskbar(true)
        .background_color(card_background(worn))
        .transparent(own_shadow())
        .initialization_script(launch_id_script())
        .initialization_script(card_init_script(app, worn))
        .initialization_script(card_edge_script())
        .additional_browser_args(BROWSER_ARGS)
}

/// What the card's window shows before its page paints: the canvas the card will paint, or nothing at all where the
/// window is transparent around a card that draws its own shadow.
pub(super) fn card_background(worn: crate::state::Worn) -> tauri::window::Color {
    if own_shadow() {
        tauri::window::Color(0, 0, 0, 0)
    } else {
        face_background(worn)
    }
}

/// The face a close question stands over, brought back from the taskbar first. A × reaches a minimised face from its
/// taskbar button ("Close window"), and the question used to be centred on where Windows parks a minimised window,
/// (-32000, -32000): off every screen, and every × after it only focused that question again, so the × did nothing for
/// the rest of the run (2026-10-12). The reader asked about this window, so it comes back to be asked about.
///
/// Returns `(face, was_minimized)`: the caller needs to know whether the face was just unminimized, because
/// `is_minimized()` answers from the OS and can still read `true` for a window whose restore animation has not
/// finished yet — on Windows `unminimize()` is asynchronous. When it was, the dialog must still be owned by the
/// face (ownership is what keeps it on top), and it must not test `window_on_screen` against a state the OS has
/// not committed to yet (2026-10-24).
fn face_to_ask_over(app: &AppHandle) -> Option<(Window, bool)> {
    let face = shown_face(app)?;
    let was_minimized = !matches!(face.is_minimized(), Ok(false));
    if was_minimized {
        let _ = face.unminimize();
    }
    Some((face, was_minimized))
}

/// The dialog `builder` makes, owned by `parent` as Tauri's own `parent` would own it by a window of a page: on
/// Windows always above it and minimised with it, on Linux transient for it. The frame is a window with no page of
/// its own, which that `parent` cannot take.
pub(super) fn owned_by<'a>(
    builder: WebviewWindowBuilder<'a, tauri::Wry, AppHandle>,
    parent: &Window,
) -> tauri::Result<WebviewWindowBuilder<'a, tauri::Wry, AppHandle>> {
    #[cfg(windows)]
    let owned = builder.owner_raw(parent.hwnd()?);
    #[cfg(target_os = "linux")]
    let owned = builder.transient_for_raw(&parent.gtk_window()?);
    #[cfg(not(any(windows, target_os = "linux")))]
    let owned = {
        let _ = parent;
        builder
    };
    Ok(owned)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Beside a folder window on screen, a face's × closes the face alone and asks nothing, whatever was chosen; on its
    /// own, it does what was chosen, and asks when nothing was.
    #[test]
    fn a_face_closes_alone_beside_a_folder_window() {
        for chosen in [None, Some(CloseAction::Tray), Some(CloseAction::Quit)] {
            assert_eq!(
                face_close(true, chosen),
                Some(CloseAction::Tray),
                "{chosen:?}"
            );
            assert_eq!(face_close(false, chosen), chosen, "{chosen:?}");
        }
    }

    /// "Quit" ends the app with its last window on screen, and never while another is up; the tray, or nothing chosen,
    /// never ends it from a folder window.
    #[test]
    fn quit_ends_the_app_with_its_last_window() {
        assert!(quits_with_last_window(false, Some(CloseAction::Quit)));
        assert!(!quits_with_last_window(true, Some(CloseAction::Quit)));
        for another in [false, true] {
            assert!(!quits_with_last_window(another, Some(CloseAction::Tray)));
            assert!(!quits_with_last_window(another, None));
        }
    }
}
