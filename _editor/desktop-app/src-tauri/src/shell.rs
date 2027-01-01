//! Intentic OS's desktop shell. The compositor integration runs only in the Linux kiosk session.

mod captive;
pub(crate) mod cover;
mod dock;
mod left_behind;
pub mod lock;
pub mod recording;
pub mod screen;
pub mod status;

#[cfg(target_os = "linux")]
mod calls;
#[cfg(target_os = "linux")]
pub mod capture;
#[cfg(target_os = "linux")]
mod cards;
#[cfg(target_os = "linux")]
pub mod identify;
#[cfg(target_os = "linux")]
pub mod new_screen;
#[cfg(target_os = "linux")]
mod picture;
#[cfg(target_os = "linux")]
mod places;
#[cfg(target_os = "linux")]
mod programs;

use tauri::Manager;

use crate::os_settings::printers;
use crate::setup_link::ShellTarget;
use crate::windows::link_card::{self, Door};

pub fn start(app: &tauri::AppHandle) {
    if !crate::os::kiosk() {
        return;
    }
    #[cfg(target_os = "linux")]
    places::start(app);
    left_behind::start(app);
    // The strip draws the system's signs, from what this reads for it.
    status::start(app);
}

/// Whether the reader sees page `label`, as far as which tab or monitor of Intentic OS's screen it is on goes.
fn shows(label: &str) -> bool {
    #[cfg(target_os = "linux")]
    if crate::os::kiosk() {
        return places::shows(label);
    }
    let _ = label;
    true
}

/// A page that draws the strip has started listening (`intentic://shell?status=hello`): it hears the system's status now,
/// swaybar's text bar, which it replaces, is put away (places.rs), and the Print Screen key gets its window (capture.rs).
/// Nothing outside kiosk mode.
pub fn status_hello(app: &tauri::AppHandle) {
    if !crate::os::kiosk() {
        return;
    }
    #[cfg(target_os = "linux")]
    {
        places::put_text_bar_away();
        capture::warm(app);
    }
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

    #[cfg(target_os = "linux")]
    fn to_strip(&self, _app: &tauri::AppHandle, label: &str) {
        places::to_strip(label);
    }

    #[cfg(target_os = "linux")]
    fn to_own_window(&self, _app: &tauri::AppHandle) {
        places::own_shown();
    }

    fn settings(&self, app: &tauri::AppHandle, section: crate::setup_link::SettingsSection) {
        crate::windows::system_settings::requested(app, Some(section));
    }

    fn settings_done(&self, app: &tauri::AppHandle) {
        crate::windows::system_settings::leave(app);
    }

    #[cfg(target_os = "linux")]
    fn strips_changed(&self, _app: &tauri::AppHandle) {
        places::strips_changed();
    }

    #[cfg(target_os = "linux")]
    fn strip_at(&self, _app: &tauri::AppHandle, label: &str, at: (f64, f64)) -> Option<String> {
        places::strip_at(label, at)
    }

    #[cfg(target_os = "linux")]
    fn stands(&self, _app: &tauri::AppHandle, label: &str, front: crate::seams::InFront) {
        places::stands(label, front);
    }

    #[cfg(target_os = "linux")]
    fn keyboard_to(&self, _app: &tauri::AppHandle, window: i64) {
        places::keyboard_to(window);
    }

    #[cfg(target_os = "linux")]
    fn ends(&self, _app: &tauri::AppHandle, window: i64, stays: bool) {
        places::ends(window, stays);
    }

    #[cfg(target_os = "linux")]
    fn picture_of(&self, _app: &tauri::AppHandle, window: i64) -> Option<Vec<u8>> {
        picture::of(window)
    }

    #[cfg(target_os = "linux")]
    fn picture_over(
        &self,
        _app: &tauri::AppHandle,
        label: &str,
        front: crate::seams::InFront,
    ) -> Option<Vec<u8>> {
        picture::over(label, front)
    }

    fn resized(&self, app: &tauri::AppHandle) {
        crate::windows::system_settings::refit(app);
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

    fn account_changed(&self, app: &tauri::AppHandle) {
        status::ask_pin(app);
    }

    fn language(&self) -> Option<String> {
        crate::os_settings::language::given()
    }

    fn reads_in(&self, language: &str) {
        crate::os_settings::language::follow(language);
    }

    fn drives(&self) -> Vec<(String, std::path::PathBuf)> {
        crate::os_settings::mounted_drives()
    }

    fn printers(&self) -> crate::seams::Later<Result<Option<serde_json::Value>, String>> {
        Box::pin(async {
            let printers = printers::os_printers_status().await?;
            let said = printers.map(serde_json::to_value).transpose();
            said.map_err(|error| error.to_string())
        })
    }

    fn print(
        &self,
        file: std::path::PathBuf,
        options: serde_json::Value,
    ) -> crate::seams::Later<Result<serde_json::Value, String>> {
        Box::pin(async move {
            let options =
                serde_json::from_value(options).map_err(|error| format!("options: {error}"))?;
            let file = file.to_string_lossy().into_owned();
            let printed = printers::os_printers_print(file, options).await?;
            serde_json::to_value(printed).map_err(|error| error.to_string())
        })
    }

    fn unprint(&self, job: u32) -> crate::seams::Later<Result<(), String>> {
        Box::pin(printers::os_printers_cancel(job))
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
