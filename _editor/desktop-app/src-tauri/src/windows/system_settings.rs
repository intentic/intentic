/* SYSTEM SETTINGS (2026-12-22): Intentic OS's own settings, in a window of the app's over whichever Space is on screen. In
 * it is what still needs an answer with every sandbox stopped: the network, the sound, the screens, the keyboard and
 * pointer, the time zone, the screen lock, which sandboxes may open windows here, and the system itself (its version, its
 * updates, Restart and Shut down). Everything else is a sandbox's, or the account's Settings.
 *
 * The page is the app's own bundle (index.html), which draws `src/systemSettings/SystemSettings.vue` when it is handed
 * `window.__INTENTIC_SYSTEM_SETTINGS__`: a card like the file picker's (picker_card.rs), owned by the frame so sway floats
 * it. Unlike the bar's panels (os_panel.rs) it stays when it loses the keyboard, since a setting is judged against what is
 * behind it, and closes on its × or Escape.
 *
 * It opens at a section when one is named: a bar panel's way to everything else (os_panel.rs), a link of the page's
 * (`intentic://shell?open=settings&at=sound`, setup_link.rs), Super+I (shell/spaces.rs), This device's button
 * ([`system_settings_open`]). Up already, it comes to the Space on screen and goes to that section. Its commands are the
 * `os_*` ones, granted to it alone but for the bar panels' few (capabilities/system-settings.json). */

use super::bounds::{card_gutter, center_over};
use super::close::{card_background, card_edge_script, own_shadow, owned_by};
use super::mode::{face_init_script, settle_background};
use super::scripts::{launch_id_script, BROWSER_ARGS};
use super::shown_face;
use crate::setup_link::SettingsSection;
use serde::Serialize;
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, Webview, WebviewUrl, WebviewWindowBuilder, Window,
};

/// The settings' window: a card like the file picker's, and not a face.
pub const SYSTEM_SETTINGS: &str = "system-settings";

/// The window's own title, which nothing draws but sway reads: never the frame's "Intentic", since the kiosk shell finds
/// the frame by its title (shell/spaces.rs `app_node`), and what [`crate::shell::card_here`] finds this one by.
const TITLE: &str = "System settings";

/// The event the page hears a section asked for on, while it is up.
const PAGE_EVENT: &str = "desktop://system-settings";

/// The card: the sections beside the one open, wide enough for a row's words and its control on one line, and tall enough
/// that the index never scrolls (eight sections and its foot).
const CARD_WIDTH: f64 = 880.0;
const CARD_HEIGHT: f64 = 672.0;

/// The room kept around the card inside a screen smaller than it.
const SMALLER_BY: f64 = 16.0;

/// What the page is told: the section to open at, or none for wherever it is.
#[derive(Debug, Clone, Copy, Serialize)]
struct Asked {
    section: Option<&'static str>,
}

/// Whether there is a system here to set up: Intentic OS, whose screen this app draws.
pub fn here() -> bool {
    cfg!(target_os = "linux") && (crate::os::kiosk() || crate::os::is_intentic_os())
}

/// Open at `section`, or bring it to the reader at it. From any thread. Nothing where [`here`] is false.
pub fn requested(app: &AppHandle, section: Option<SettingsSection>) {
    if !here() {
        eprintln!("intentic: the system settings open on Intentic OS only");
        return;
    }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || show(&handle, section));
}

fn show(app: &AppHandle, section: Option<SettingsSection>) {
    let asked = Asked {
        section: section.map(SettingsSection::word),
    };
    if let Some(window) = app.get_webview_window(SYSTEM_SETTINGS) {
        let _ = app.emit_to(SYSTEM_SETTINGS, PAGE_EVENT, asked);
        if !crate::shell::card_here(TITLE) {
            let _ = window.show();
            let _ = window.set_focus();
        }
        return;
    }
    if let Err(error) = build(app, shown_face(app).as_ref(), asked) {
        eprintln!("intentic: the system settings could not be drawn: {error}");
    }
}

/// The window, as big as the card with its gutter, less where the app's own window is smaller. Pure.
fn size_within(over: Option<LogicalSize<f64>>) -> LogicalSize<f64> {
    let (width, height) = (
        CARD_WIDTH + 2.0 * card_gutter(),
        CARD_HEIGHT + 2.0 * card_gutter(),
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

/// The app's own window changed size, so the screen may have: a higher size chosen in Displays leaves fewer pixels to
/// draw in, and a card that no longer fits hides the very button that goes back. Fitted to the screen again, back in its
/// middle. Nothing while the settings are closed, or fit already.
pub fn refit(app: &AppHandle, frame: &Window) {
    let Some(window) = app.get_webview_window(SYSTEM_SETTINGS) else {
        return;
    };
    let size = size_within(logical_size_of(frame));
    if logical_size_of(&window.as_ref().window()).is_some_and(|now| same_size(now, size)) {
        return;
    }
    #[cfg(target_os = "linux")]
    if crate::os::kiosk() {
        // sway places a floating window, not its client. Off the UI thread: the answer waits on sway.
        std::thread::spawn(move || {
            let _ = crate::shell::sway_command(&refit_command(std::process::id(), size));
        });
        return;
    }
    let _ = window.set_size(size);
    center_over(&window, Some(frame), size);
}

/// Equal to a pixel's rounding. Pure.
fn same_size(one: LogicalSize<f64>, other: LogicalSize<f64>) -> bool {
    (one.width - other.width).abs() < 1.0 && (one.height - other.height).abs() < 1.0
}

/// The command that makes process `pid`'s settings `size` and puts them in the middle of their screen. Pure.
#[cfg(target_os = "linux")]
fn refit_command(pid: u32, size: LogicalSize<f64>) -> String {
    format!(
        "[pid={pid} title=\"^{TITLE}$\"] resize set width {} px height {} px, move position center",
        size.width.round(),
        size.height.round()
    )
}

fn build(app: &AppHandle, parent: Option<&Window>, asked: Asked) -> Result<(), String> {
    let mode = app.state::<crate::state::AppState>().ui_mode();
    let size = size_within(parent.and_then(logical_size_of));
    let handed = serde_json::to_string(&asked).map_err(|error| error.to_string())?;
    let mut builder =
        WebviewWindowBuilder::new(app, SYSTEM_SETTINGS, WebviewUrl::App("index.html".into()))
            .title(TITLE)
            .inner_size(size.width, size.height)
            // A card, as the quit card is (close.rs `show_card` says why each of these): it draws its own header and ×,
            // and on Linux its own shadow in a transparent window with room around it.
            .decorations(false)
            .shadow(true)
            .maximizable(false)
            .minimizable(false)
            .skip_taskbar(true)
            .background_color(card_background(mode))
            .transparent(own_shadow())
            .initialization_script(launch_id_script())
            .initialization_script(face_init_script(mode))
            .initialization_script(card_edge_script())
            .initialization_script(format!("window.__INTENTIC_SYSTEM_SETTINGS__ = {handed};"))
            .additional_browser_args(BROWSER_ARGS)
            .visible(false);
    if let Some(parent) = parent {
        builder = owned_by(builder, parent)
            .map_err(|error| format!("it could not be owned by the app's window: {error}"))?;
    }
    let window = builder.build().map_err(|error| error.to_string())?;
    if !own_shadow() {
        settle_background(&window.as_ref().window(), mode);
    }
    center_over(&window, parent, size);
    let _ = window.show();
    let _ = window.set_focus();
    Ok(())
}

/// This device's button for the system (device/intenticOs/SystemRow.vue): the settings, at a section when it names one.
#[tauri::command]
pub fn system_settings_open(webview: Webview, section: Option<String>) -> Result<(), String> {
    let section = SettingsSection::asked(section.as_deref())?;
    requested(webview.app_handle(), section);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Never "Intentic", the frame's title, which the kiosk shell finds the frame by; nor the panel's or the link card's,
    /// which it finds those by.
    #[test]
    fn the_settings_are_never_titled_as_another_window() {
        for other in ["Intentic", "Intentic panel", "Link"] {
            assert_ne!(TITLE, other);
        }
    }

    /// Full size over a screen with room for it, and inside one without.
    #[test]
    fn the_settings_fit_the_screen_they_stand_on() {
        let full = size_within(None);
        assert_eq!(full.width, CARD_WIDTH + 2.0 * card_gutter());
        assert_eq!(full.height, CARD_HEIGHT + 2.0 * card_gutter());
        assert_eq!(size_within(Some(LogicalSize::new(1920.0, 1080.0))), full);
        let small = size_within(Some(LogicalSize::new(800.0, 480.0)));
        assert_eq!((small.width, small.height), (784.0, 464.0));
        let tiny = size_within(Some(LogicalSize::new(100.0, 100.0)));
        assert_eq!((tiny.width, tiny.height), (360.0, 320.0));
    }

    /// One command, so the middle is worked out from the new size, and found as the shell finds it.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_smaller_screen_makes_the_settings_smaller_in_its_middle() {
        assert_eq!(
            refit_command(41, LogicalSize::new(784.0, 463.6)),
            "[pid=41 title=\"^System settings$\"] resize set width 784 px height 464 px, move position center"
        );
        assert!(same_size(
            LogicalSize::new(784.0, 464.0),
            LogicalSize::new(784.4, 463.6)
        ));
        assert!(!same_size(
            LogicalSize::new(928.0, 668.0),
            LogicalSize::new(784.0, 464.0)
        ));
    }

    /// The page reads exactly this (src/systemSettings/systemSettings.ts `askedSection`).
    #[test]
    fn the_page_is_handed_the_section_by_its_word() {
        let handed = |section: Option<SettingsSection>| {
            serde_json::to_string(&Asked {
                section: section.map(SettingsSection::word),
            })
            .unwrap()
        };
        assert_eq!(
            handed(Some(SettingsSection::Sound)),
            r#"{"section":"sound"}"#
        );
        assert_eq!(handed(None), r#"{"section":null}"#);
    }
}
