//! Intentic OS's desktop shell. The compositor integration runs only in the Linux kiosk session.

pub mod lock;
pub mod screen;
pub mod status;

#[cfg(target_os = "linux")]
mod calls;
#[cfg(target_os = "linux")]
mod places;

use tauri::Manager;

use crate::setup_link::ShellTarget;
use crate::windows::link_card::{self, Door};

pub fn start(app: &tauri::AppHandle) {
    if !crate::os::kiosk() {
        return;
    }
    #[cfg(target_os = "linux")]
    places::start(app);
    crate::dock::start(app);
    // The strip draws the system's signs, from what this reads for it.
    status::start(app);
}

/// Intentic Browser on the screen, in front of what floats there (places.rs). Nothing outside kiosk mode, where a window
/// comes to the front as any other does.
fn to_browser(app: &tauri::AppHandle) {
    #[cfg(target_os = "linux")]
    if crate::os::kiosk() {
        places::go(app, places::Place::Browser);
    }
    let _ = app;
}

/// This computer on the screen, whose window is the app's own ([`to_browser`]).
fn to_this_computer(app: &tauri::AppHandle) {
    #[cfg(target_os = "linux")]
    if crate::os::kiosk() {
        places::go(app, places::Place::Computer);
    }
    let _ = app;
}

/// Whether the reader sees page `label`, as far as which of Intentic OS's two places is on the screen goes.
fn shows(label: &str) -> bool {
    #[cfg(target_os = "linux")]
    if crate::os::kiosk() {
        return places::shows(label);
    }
    let _ = label;
    true
}

/// A page that draws the strip has started listening (`intentic://shell?status=hello`): it hears the system's status now,
/// and swaybar's text bar, which it replaces, is put away (places.rs). Nothing outside kiosk mode.
pub fn status_hello(app: &tauri::AppHandle) {
    if !crate::os::kiosk() {
        return;
    }
    #[cfg(target_os = "linux")]
    places::put_text_bar_away();
    status::push(app);
}

/// Open `url` where this computer opens a link out of the app: in a tab of Intentic Browser on Intentic OS's screen, by the
/// machine's own opener everywhere else.
fn open_link(app: &tauri::AppHandle, url: &str) -> Result<(), String> {
    match link_card::door(url, link_card::here()) {
        Door::Web(page) => {
            crate::browser::screen::open_page(app, &page);
            Ok(())
        }
        door => open_by(app, url, door),
    }
}

/// Open `url` as [`open_link`] does, but on Intentic OS's screen on the link card: the app's own flows that come back to it
/// as an `intentic://` link from the page (the sign-in, auth.rs, whose finish also closes the card).
fn peek_link(app: &tauri::AppHandle, url: &str) -> Result<(), String> {
    match link_card::door(url, link_card::here()) {
        Door::Web(page) => {
            let handle = app.clone();
            app.run_on_main_thread(move || link_card::show(&handle, page))
                .map_err(|error| error.to_string())
        }
        door => open_by(app, url, door),
    }
}

fn open_by(app: &tauri::AppHandle, url: &str, door: Door) -> Result<(), String> {
    if door == Door::Refused {
        eprintln!("intentic: refused to open {url}: Intentic OS's screen opens only web pages");
        return Err(format!(
            "{url} is not a web page, and this screen has nothing else to open it with"
        ));
    }
    crate::seams::open_outside(app, url)
}

/// A card is up already and asked for again, the link card (windows/link_card.rs) or the system settings
/// (windows/system_settings.rs): on Intentic OS's screen sway gives it the keyboard. Whether sway was asked; nothing
/// anywhere else, where the card is brought forward as any window is.
pub fn card_here(title: &'static str) -> bool {
    #[cfg(target_os = "linux")]
    if crate::os::kiosk() {
        return places::bring_here(title);
    }
    let _ = title;
    false
}

pub fn open(app: &tauri::AppHandle, target: ShellTarget) {
    #[cfg(target_os = "linux")]
    if crate::os::kiosk() {
        places::open(app, target);
        return;
    }
    match target {
        ShellTarget::Settings { section } if crate::windows::system_settings::here() => {
            crate::windows::system_settings::requested(app, section)
        }
        // Not Intentic OS: this computer has settings of its own, and what this app knows of it is on This device.
        ShellTarget::Device | ShellTarget::Settings { .. } => crate::windows::show_device(
            app,
            crate::windows::present::Press::by(crate::windows::present::Asked::Shell),
        ),
        ShellTarget::Sandbox { id, at } => {
            // A stale bar cannot take the account somewhere it no longer lists.
            if app
                .state::<crate::state::AppState>()
                .roster()
                .sandboxes
                .iter()
                .any(|s| s.id == id)
            {
                crate::windows::show_workspace_at(
                    app,
                    crate::windows::present::Press::by(crate::windows::present::Asked::Shell),
                    Some(&at.path(&id)),
                );
            }
        }
    }
}

/// Intentic OS's screen, or any other desktop's, as the layers under it ask for it (seams.rs).
pub struct Answers;

impl crate::seams::Screen for Answers {
    fn shows(&self, label: &str) -> bool {
        shows(label)
    }

    fn to_browser(&self, app: &tauri::AppHandle) {
        to_browser(app);
    }

    fn to_this_computer(&self, app: &tauri::AppHandle) {
        to_this_computer(app);
    }

    fn resized(&self, app: &tauri::AppHandle) {
        crate::windows::system_settings::refit(app);
        crate::dock::arranged(app);
    }

    fn tabs_changed(&self, app: &tauri::AppHandle) {
        crate::dock::changed(app);
    }

    fn dock_room(&self) -> Option<u32> {
        crate::dock::room()
    }

    fn in_dock(&self, app: &tauri::AppHandle, sandbox: &str) -> bool {
        crate::dock::has(app, sandbox)
    }

    fn dock(&self, app: &tauri::AppHandle, sandbox: String, on: bool) {
        crate::dock::turn(app, sandbox, on);
    }

    fn over_dock(&self, app: &tauri::AppHandle, sandbox: Option<String>, x: f64) {
        crate::dock::carried(app, sandbox, x);
    }

    fn open_link(&self, app: &tauri::AppHandle, url: &str) -> Result<(), String> {
        open_link(app, url)
    }

    fn peek_link(&self, app: &tauri::AppHandle, url: &str) -> Result<(), String> {
        peek_link(app, url)
    }

    fn peeked(&self, app: &tauri::AppHandle) {
        link_card::close(app);
    }

    fn drives(&self) -> Vec<(String, std::path::PathBuf)> {
        crate::os_settings::mounted_drives()
    }

    #[cfg(target_os = "linux")]
    fn call(
        &self,
        app: &tauri::AppHandle,
        command: &str,
        given: &mut serde_json::Map<String, serde_json::Value>,
    ) -> Option<crate::seams::Saying> {
        calls::call(app, command, given)
    }
}
