/* THE FILE PICKER'S CARD (2026-12-05): the folder or file a pick asks for on Intentic OS (picker.rs), chosen on a card
 * the app draws in its own look over the window that asked, where GTK's stock "Select Folder" dialog used to stand. The
 * page is the app's own bundle (index.html), which draws `src/picker/FilePicker.vue` when it is handed a pick on
 * `window.__INTENTIC_PICK__`, and the quit card otherwise.
 *
 * Like the quit card it is a dialog, not a window to switch to: off the taskbar, owned by the window it is about (on
 * sway a window with a parent floats, centred over the app), and gone the moment it is answered. One at a time: a second
 * pick while one is up brings that one forward and is answered with nothing. A card that cannot be built falls back to
 * the system's dialog, so a pick is never lost to it. */

use super::bounds::{center_over, CARD_GUTTER};
use super::close::{card_background, own_shadow, owned_by};
use super::mode::{face_init_script, settle_background};
use super::scripts::{launch_id_script, BROWSER_ARGS};
use super::shown_face;
use crate::picker::{self, Ask, Card, Chosen, Want};
use tauri::{AppHandle, LogicalSize, Manager, WebviewUrl, WebviewWindowBuilder, Window};

/// The picker's window, a dialog like the quit card (close.rs `CONFIRM_CLOSE`), and not a face.
pub const PICKER: &str = "picker";

/// The card: dense rows for a folder of a few dozen entries beside the places, the path over them, the answer under.
const CARD_WIDTH: f64 = 760.0;
const CARD_HEIGHT: f64 = 520.0;

/// The room kept around the card inside a window smaller than it, so it never covers the window it is about entirely.
const SMALLER_BY: f64 = 32.0;

/// Ask on the card. `done` hears the answer once: the path chosen, or none.
pub fn show(app: &AppHandle, ask: Ask, done: Chosen) {
    if let Some(window) = app.get_webview_window(PICKER) {
        let _ = window.show();
        let _ = window.set_focus();
        done(None);
        return;
    }
    let parent = ask.parent.clone().or_else(|| shown_face(app));
    let card = Card::of(&ask, picker::start_of(app).as_deref());
    // Held before the window exists, so a card closed the instant it appears still answers.
    picker::hold(ask.want, done);
    if let Err(error) = build(app, parent.as_ref(), &card) {
        eprintln!(
            "intentic: the file picker could not be drawn, so the system's dialog asks instead: {error}"
        );
        if let Some(done) = picker::take_done() {
            picker::system(app, ask, done);
        }
    }
}

/// The card's window, as big as [`CARD_WIDTH`] by [`CARD_HEIGHT`] with its gutter, less where the window it stands over
/// is smaller. Pure.
fn size_within(over: Option<LogicalSize<f64>>) -> LogicalSize<f64> {
    let (width, height) = (
        CARD_WIDTH + 2.0 * CARD_GUTTER,
        CARD_HEIGHT + 2.0 * CARD_GUTTER,
    );
    match over {
        Some(over) => LogicalSize::new(
            width.min((over.width - SMALLER_BY).max(360.0)),
            height.min((over.height - SMALLER_BY).max(320.0)),
        ),
        None => LogicalSize::new(width, height),
    }
}

fn logical_size_of(window: &Window) -> Option<LogicalSize<f64>> {
    let size = window.inner_size().ok()?;
    let scale = window.scale_factor().ok()?;
    Some(size.to_logical(scale))
}

/// The window's own title, which nothing draws (the card has its header) but sway reads: never the frame's "Intentic",
/// since the kiosk shell finds the frame by its title (shell/spaces.rs `app_node`) and would take the card for it. Pure.
fn window_title(card: &Card) -> String {
    card.title.clone().unwrap_or_else(|| {
        match card.want {
            Want::Folder => "Choose a folder",
            Want::File => "Choose a file",
        }
        .into()
    })
}

fn build(app: &AppHandle, parent: Option<&Window>, card: &Card) -> Result<(), String> {
    let mode = app.state::<crate::state::AppState>().ui_mode();
    let size = size_within(parent.and_then(logical_size_of));
    let handed = serde_json::to_string(card).map_err(|error| error.to_string())?;
    let mut builder = WebviewWindowBuilder::new(app, PICKER, WebviewUrl::App("index.html".into()))
        .title(window_title(card))
        .inner_size(size.width, size.height)
        // A card, as the quit card is (close.rs `show_card` says why each of these): it draws its own header and ×, and
        // on Linux its own shadow in a transparent window with room around it.
        .decorations(false)
        .shadow(true)
        .maximizable(false)
        .minimizable(false)
        .skip_taskbar(true)
        .background_color(card_background(mode))
        .transparent(own_shadow())
        .initialization_script(launch_id_script())
        .initialization_script(face_init_script(mode))
        .initialization_script(if own_shadow() {
            "window.__INTENTIC_CARD_SHADOW__ = true;"
        } else {
            ""
        })
        .initialization_script(format!("window.__INTENTIC_PICK__ = {handed};"))
        .additional_browser_args(BROWSER_ARGS)
        .visible(false);
    if let Some(parent) = parent {
        builder = owned_by(builder, parent)
            .map_err(|error| format!("it could not be owned by the app's window: {error}"))?;
    }
    let window = builder.build().map_err(|error| error.to_string())?;
    // Closed without an answer (its ×, Escape, Alt+F4): nothing was chosen.
    window.on_window_event(|event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            picker::gone();
        }
    });
    if !own_shadow() {
        settle_background(&window.as_ref().window(), mode);
    }
    center_over(&window, parent, size);
    let _ = window.show();
    let _ = window.set_focus();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Never "Intentic", the frame's title, which the kiosk shell finds the frame by.
    #[test]
    fn the_card_is_never_titled_as_the_frame() {
        let card = |want, title: Option<&str>| Card {
            want,
            title: title.map(str::to_string),
            start: None,
        };
        assert_eq!(window_title(&card(Want::Folder, None)), "Choose a folder");
        assert_eq!(window_title(&card(Want::File, None)), "Choose a file");
        assert_eq!(
            window_title(&card(
                Want::Folder,
                Some("Choose the folder to work on as shop")
            )),
            "Choose the folder to work on as shop"
        );
    }

    /// Full size over a window with room for it, smaller over a small one, never smaller than a usable card.
    #[test]
    fn the_card_fits_the_window_it_stands_over() {
        let full = size_within(None);
        assert_eq!(full.width, CARD_WIDTH + 2.0 * CARD_GUTTER);
        assert_eq!(full.height, CARD_HEIGHT + 2.0 * CARD_GUTTER);
        assert_eq!(size_within(Some(LogicalSize::new(1920.0, 1080.0))), full);
        let small = size_within(Some(LogicalSize::new(640.0, 480.0)));
        assert_eq!((small.width, small.height), (608.0, 448.0));
        let tiny = size_within(Some(LogicalSize::new(100.0, 100.0)));
        assert_eq!((tiny.width, tiny.height), (360.0, 320.0));
    }
}
