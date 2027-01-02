/* SYSTEM SETTINGS (2026-12-22): Intentic OS's own settings, in a window of the app's over whatever is on the screen. In
 * it is what still needs an answer with every sandbox stopped: the network, the sound, the screens, the keyboard and
 * pointer, the time zone, the screen lock, the sandboxes on this PC and which of them may open windows here, the drives, what
 * uses this computer, and the system itself (its version and its updates). Restarting and shutting down are behind the
 * system's sign on the bar (src/systemPanel/PowerPanel.vue), above this card. Everything else is a sandbox's, or the
 * account's Settings.
 *
 * The page is the app's own bundle (index.html), which draws `src/systemSettings/SystemSettings.vue` when it is handed
 * `window.__INTENTIC_SYSTEM_SETTINGS__`: a card like the file picker's (picker_card.rs), over the app's window. Unlike the
 * panels under the bar's signs (src/systemPanel) it stays when it loses the keyboard, since a setting is judged against what
 * is behind it, and closes on its × or Escape.
 *
 * The same window asks the first person at the screen for its PIN (`src/systemSettings/PinQuestion.vue`, [`ask_for_a_pin`]):
 * a card of that one question, since a page from the web is never what a PIN is typed into.
 *
 * It opens at a section when one is named: a link of the page's, which such a panel has at its foot
 * (`intentic://shell?open=settings&at=sound`, setup_link.rs), Super+I (shell/places.rs), a page of the app's own
 * ([`system_settings_open`]), or whatever would have opened Devices (windows.rs `on_intentic_os`). Up already, it comes to
 * the front and goes to that section. Its commands are the `os_*` ones, granted to it alone but for the bar panels' few, and
 * what the sandboxes' rows press (capabilities/system-settings.json). */

use super::bounds::{card_gutter, center_over};
use super::close::{card_background, card_edge_script, own_shadow, owned_by};
use super::mode::card_init_script;
use super::scripts::{launch_id_script, BROWSER_ARGS};
use super::shown_face;
use crate::setup_link::SettingsSection;
use serde::Serialize;
use std::sync::{Mutex, PoisonError};
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, Webview, WebviewUrl, WebviewWindowBuilder, Window,
};

/// The settings' window: a card like the file picker's, and not a face.
pub use crate::labels::SYSTEM_SETTINGS;

/// The window's own title, which nothing draws but sway reads: what [`crate::shell::card_here`] finds it by.
const TITLE: &str = "System settings";

/// The event the page hears a section asked for on, while it is up.
const PAGE_EVENT: &str = "desktop://system-settings";

/// The card: the sections beside the one open, wide enough for a row's words and its control on one line, and tall enough for
/// ten sections of the index and its foot. The rest scroll: all of them would be taller than many a screen.
const CARD: (f64, f64) = (880.0, 772.0);

/// The card that is up, or was last.
static UP: Mutex<(f64, f64)> = Mutex::new(CARD);

/// The room kept around the card inside a screen smaller than it.
const SMALLER_BY: f64 = 16.0;

/// What the page is told: the section to open at, or none for wherever it is.
#[derive(Debug, Clone, Copy, Serialize)]
struct Asked {
    section: Option<&'static str>,
    /// Only the PIN this screen is still to have.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pin: bool,
}

/// The PIN's question, as big as its words and two fields.
const PIN_CARD: (f64, f64) = (400.0, 332.0);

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

/// Asks whoever is signed in for the PIN this screen is to have. Not over System settings, which has it too.
pub fn ask_for_a_pin(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if handle.get_webview_window(SYSTEM_SETTINGS).is_some() {
            return;
        }
        let asked = Asked {
            section: None,
            pin: true,
        };
        if let Err(error) = build(&handle, shown_face(&handle).as_ref(), asked) {
            eprintln!("intentic: the screen's PIN could not be asked for: {error}");
        }
    });
}

fn show(app: &AppHandle, section: Option<SettingsSection>) {
    let asked = Asked {
        section: section.map(SettingsSection::word),
        pin: false,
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

/// The window, as big as its `card` with its gutter, less where the app's own window is smaller. Pure.
fn size_within(card: (f64, f64), over: Option<LogicalSize<f64>>) -> LogicalSize<f64> {
    let (width, height) = (card.0 + 2.0 * card_gutter(), card.1 + 2.0 * card_gutter());
    match over {
        Some(over) => LogicalSize::new(
            width.min((over.width - SMALLER_BY).max(360.0)),
            height.min((over.height - SMALLER_BY).max(320.0)),
        ),
        None => LogicalSize::new(width, height),
    }
}

/// The app's own window changed size, so the screen may have: a higher size chosen in Displays leaves fewer pixels to
/// draw in, and a card that no longer fits hides the very button that goes back. Fitted to the screen again, back in its
/// middle. Nothing while the settings are closed, or fit already.
pub fn refit(app: &AppHandle) {
    let Some(window) = app.get_webview_window(SYSTEM_SETTINGS) else {
        return;
    };
    let over = shown_face(app);
    let card = *UP.lock().unwrap_or_else(PoisonError::into_inner);
    let size = size_within(card, super::room_over(app, over.as_ref()));
    let own = window.as_ref().window();
    if super::logical_size_of(&own).is_some_and(|now| same_size(now, size)) {
        return;
    }
    #[cfg(target_os = "linux")]
    if crate::os::kiosk() {
        // sway places a floating window, not its client. Off the UI thread: the answer waits on sway.
        std::thread::spawn(move || {
            let _ = crate::sway::command(&refit_command(std::process::id(), size));
        });
        return;
    }
    let _ = window.set_size(size);
    center_over(&window, over.as_ref(), size);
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
    let worn = app.state::<crate::state::AppState>().worn();
    let card = if asked.pin { PIN_CARD } else { CARD };
    *UP.lock().unwrap_or_else(PoisonError::into_inner) = card;
    let size = size_within(card, super::room_over(app, parent));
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
            .background_color(card_background(worn))
            .transparent(own_shadow())
            .initialization_script(launch_id_script())
            .initialization_script(card_init_script(app, worn))
            .initialization_script(card_edge_script())
            .initialization_script(format!("window.__INTENTIC_SYSTEM_SETTINGS__ = {handed};"))
            .initialization_script(crate::shown_passwords::script_of_own(app))
            .additional_browser_args(BROWSER_ARGS)
            .visible(false);
    if let Some(parent) = parent {
        builder = owned_by(builder, parent)
            .map_err(|error| format!("it could not be owned by the app's window: {error}"))?;
    }
    let window = builder.build().map_err(|error| error.to_string())?;
    window.on_window_event(|event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            crate::shown_passwords::over(SYSTEM_SETTINGS);
        }
    });
    center_over(&window, parent, size);
    let _ = window.show();
    let _ = window.set_focus();
    Ok(())
}

/// The way here from a page of the app's own: the settings, at a section when it names one.
#[tauri::command]
pub fn system_settings_open(webview: Webview, section: Option<String>) -> Result<(), String> {
    let section = SettingsSection::asked(section.as_deref())?;
    requested(webview.app_handle(), section);
    Ok(())
}

/// The page of the app's own that System settings leads to as `to`, by the main window's route. Pure.
fn led_to(to: &str) -> Option<&'static str> {
    match to {
        "repair" => Some("/repair"),
        "new-sandbox" => Some("/sandbox-new"),
        "terminal" => Some("/terminal"),
        _ => None,
    }
}

/// A press here that goes on in a tab of the app's own: Repair, a new sandbox, or this PC's terminal. The settings go with
/// it, which would stand over that tab.
#[tauri::command]
pub fn system_settings_leads(webview: Webview, to: String) -> Result<(), String> {
    let route = led_to(&to).ok_or_else(|| format!("The system settings lead to no page {to:?}"))?;
    let app = webview.app_handle();
    let press = super::present::Press::by(super::present::Asked::Shell);
    super::show_home_route(app, press, route);
    leave(app);
    Ok(())
}

/// The settings go, for what they would stand over. Nothing where they are closed.
pub fn leave(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(SYSTEM_SETTINGS) {
        let _ = window.close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The kiosk shell finds each window by its title.
    #[test]
    fn the_settings_are_never_titled_as_another_window() {
        for other in [crate::browser::screen::STRIP, crate::frame::OWN, "Link"] {
            assert_ne!(TITLE, other);
        }
    }

    /// Each is a page of the main window's that has a tab there.
    #[test]
    fn the_settings_lead_to_pages_that_have_a_tab() {
        for to in ["repair", "new-sandbox", "terminal"] {
            let route = led_to(to).expect(to);
            assert!(super::super::is_page_on_intentic_os(route), "{route}");
        }
        assert_eq!(led_to("files"), None);
    }

    /// Full size over a screen with room for it, and inside one without.
    #[test]
    fn the_settings_fit_the_screen_they_stand_on() {
        let full = size_within(CARD, None);
        assert_eq!(full.width, CARD.0 + 2.0 * card_gutter());
        assert_eq!(full.height, CARD.1 + 2.0 * card_gutter());
        assert_eq!(
            size_within(CARD, Some(LogicalSize::new(1920.0, 1080.0))),
            full
        );
        let small = size_within(CARD, Some(LogicalSize::new(800.0, 480.0)));
        assert_eq!((small.width, small.height), (784.0, 464.0));
        let tiny = size_within(CARD, Some(LogicalSize::new(100.0, 100.0)));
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
                pin: false,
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
