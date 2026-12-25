//! Intentic OS's desktop shell. The compositor integration runs only in the Linux kiosk session.

pub mod lock;
pub mod screen;
pub mod status;

#[cfg(target_os = "linux")]
mod ipc;
#[cfg(target_os = "linux")]
mod places;

use tauri::Manager;

use crate::setup_link::{SandboxAt, ShellTarget};
use crate::windows::link_card::{self, Door};

pub fn start(app: &tauri::AppHandle) {
    if !crate::os::kiosk() {
        return;
    }
    #[cfg(target_os = "linux")]
    places::start(app);
    // The strip draws the system's signs, from what this reads for it.
    status::start(app);
}

/// Intentic Browser on the screen, in front of what floats there (places.rs). Nothing outside kiosk mode, where a window
/// comes to the front as any other does.
pub fn to_browser(app: &tauri::AppHandle) {
    #[cfg(target_os = "linux")]
    if crate::os::kiosk() {
        places::go(app, places::Place::Browser);
    }
    let _ = app;
}

/// This computer on the screen, whose window is the app's own ([`to_browser`]).
pub fn to_this_computer(app: &tauri::AppHandle) {
    #[cfg(target_os = "linux")]
    if crate::os::kiosk() {
        places::go(app, places::Place::Computer);
    }
    let _ = app;
}

/// Whether the reader sees page `label`, as far as which of Intentic OS's two places is on the screen goes.
pub fn shows(label: &str) -> bool {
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
pub fn open_link(app: &tauri::AppHandle, url: &str) -> Result<(), String> {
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
pub fn peek_link(app: &tauri::AppHandle, url: &str) -> Result<(), String> {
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
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|error| error.to_string())
}

/// sway's IPC for the system bar's panel (windows/os_panel.rs): a command list, Err unless sway ran all of it, and Err
/// with no sway to ask.
#[cfg(target_os = "linux")]
pub fn sway_command(command: &str) -> std::io::Result<()> {
    ipc::command(command)
}

/// sway's tree, every window in it, the scratchpad's included (windows/os_panel.rs).
#[cfg(target_os = "linux")]
pub fn sway_tree() -> std::io::Result<serde_json::Value> {
    ipc::request(ipc::GET_TREE, "")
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

/// The editor's path to `at` in the sandbox `id`: its home, its agents, or one of its apps at one of its views (the
/// editor's `/ext/:ext/:key?`). An app and a view are checked as a shell link reads them (setup_link.rs), so neither
/// can be a second segment or `..`. Pure.
pub(crate) fn sandbox_path(id: &str, at: &SandboxAt) -> String {
    let id: String = url::form_urlencoded::byte_serialize(id.as_bytes()).collect();
    match at {
        SandboxAt::Home => format!("/?sandbox={id}"),
        SandboxAt::Agents => format!("/agents?sandbox={id}"),
        SandboxAt::App { app, view: None } => format!("/ext/{app}?sandbox={id}"),
        SandboxAt::App {
            app,
            view: Some(view),
        } => format!("/ext/{app}/{view}?sandbox={id}"),
        SandboxAt::Page(page) => format!("/s/{id}/{page}"),
    }
}

pub fn open(app: &tauri::AppHandle, target: ShellTarget) {
    #[cfg(target_os = "linux")]
    if crate::os::kiosk() {
        places::open(app, target);
        return;
    }
    match target {
        // The bar's panels hang under Intentic OS's own system bar, which nothing draws anywhere else.
        ShellTarget::Panel { panel, .. } => eprintln!(
            "intentic: the system bar's {} panel opens on Intentic OS's screen only",
            panel.word()
        ),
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
                    Some(&sandbox_path(&id, &at)),
                );
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_sandbox_link_becomes_the_editors_own_path() {
        assert_eq!(sandbox_path("box_2", &SandboxAt::Home), "/?sandbox=box_2");
        assert_eq!(
            sandbox_path("box_2", &SandboxAt::Agents),
            "/agents?sandbox=box_2"
        );
        assert_eq!(
            sandbox_path(
                "box_2",
                &SandboxAt::App {
                    app: "pipelines".into(),
                    view: None
                }
            ),
            "/ext/pipelines?sandbox=box_2"
        );
        assert_eq!(
            sandbox_path(
                "box_2",
                &SandboxAt::App {
                    app: "pipelines".into(),
                    view: Some("runs.v2".into())
                }
            ),
            "/ext/pipelines/runs.v2?sandbox=box_2"
        );
        assert_eq!(
            sandbox_path("box_2", &SandboxAt::Page("ext/komodo/main".into())),
            "/s/box_2/ext/komodo/main"
        );
        // An id from the roster rather than a link is escaped, so it stays one query value.
        assert_eq!(
            sandbox_path("a&b=c", &SandboxAt::Home),
            "/?sandbox=a%26b%3Dc"
        );
    }
}
