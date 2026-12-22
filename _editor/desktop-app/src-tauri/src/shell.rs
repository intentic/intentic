//! Intentic OS's desktop shell. The compositor integration runs only in the Linux kiosk session.

pub mod docked_browser;
pub mod lock;
pub mod screen;
pub mod status;

#[cfg(target_os = "linux")]
mod ipc;
#[cfg(target_os = "linux")]
mod spaces;

use tauri::Manager;

use crate::setup_link::{SandboxAt, ShellTarget};

pub fn start(app: &tauri::AppHandle) {
    if !crate::os::kiosk() {
        return;
    }
    // The page draws the system bar, from what this reads for it.
    status::start(app);
    #[cfg(target_os = "linux")]
    spaces::start(app);
}

pub fn roster_changed(app: &tauri::AppHandle) {
    #[cfg(target_os = "linux")]
    if crate::os::kiosk() {
        spaces::roster_changed(app);
    }
    let _ = app;
}

/// The frame has just drawn a face (frame.rs `show`).
pub fn face_shown(window: &tauri::Window) {
    if !crate::os::kiosk() {
        return;
    }
    #[cfg(target_os = "linux")]
    spaces::face_shown(window);
    // The face drawn hears the system's status again, in case its page loaded after it was last told.
    if window.label() == crate::frame::FRAME {
        status::push(window.app_handle());
    }
}

/// A page that draws the system bar has started listening (`intentic://shell?status=hello`): it hears the system's
/// status now, and swaybar's text bar, which it replaces, is put away (spaces.rs). Nothing outside kiosk mode.
pub fn status_hello(app: &tauri::AppHandle) {
    if !crate::os::kiosk() {
        return;
    }
    #[cfg(target_os = "linux")]
    spaces::put_text_bar_away();
    status::push(app);
}

/// Older desktops lack the personal launcher. Preserve their link handling.
pub(crate) fn personal_browser() -> Option<&'static std::path::Path> {
    let launcher = std::path::Path::new("/usr/libexec/intentic-os/personal-browser");
    (cfg!(target_os = "linux") && crate::os::kiosk() && launcher.is_file()).then_some(launcher)
}

/// The app's own sign-in callback stays on the link card via peek_link.
pub fn open_link(app: &tauri::AppHandle, url: &str) -> Result<(), String> {
    if let Some(launcher) = personal_browser() {
        let page = tauri::Url::parse(url).map_err(|error| error.to_string())?;
        if !matches!(page.scheme(), "http" | "https") || !page.has_host() {
            return Err("The personal browser opens only HTTP and HTTPS links".into());
        }
        let mut child = std::process::Command::new(launcher)
            .arg(page.as_str())
            .stdin(std::process::Stdio::null())
            .spawn()
            .map_err(|error| error.to_string())?;
        std::thread::spawn(move || {
            if !child.wait().is_ok_and(|status| status.success()) {
                eprintln!("intentic: the isolated browser could not open the link");
            }
        });
        return Ok(());
    }
    open_by(app, url, docked_browser::at_hand(app))
}

/// Open `url` as [`open_link`] does, but on Intentic OS's screen always on the link card, never in the docked sandbox's
/// browser: the app's own flows that come back to it as an `intentic://` link from the page (the sign-in, auth.rs, whose
/// finish also closes the card), which a browser in a sandbox has no way to hand back; and a page the workspace's page
/// could not open in that browser (`intentic://shell?peek=…`, setup_link.rs `peek_of`).
pub fn peek_link(app: &tauri::AppHandle, url: &str) -> Result<(), String> {
    open_by(app, url, false)
}

fn open_by(app: &tauri::AppHandle, url: &str, to_browser: bool) -> Result<(), String> {
    use crate::windows::link_card::{self, Door};
    let card = |page: tauri::Url| {
        let handle = app.clone();
        app.run_on_main_thread(move || link_card::show(&handle, page))
            .map_err(|error| error.to_string())
    };
    match link_card::door(url, link_card::here(), to_browser) {
        Door::Opener => {
            use tauri_plugin_opener::OpenerExt;
            app.opener()
                .open_url(url, None::<&str>)
                .map_err(|error| error.to_string())
        }
        Door::Browser(page) => {
            if docked_browser::hand(app, &page, false) {
                Ok(())
            } else {
                card(page)
            }
        }
        Door::Card(page) => card(page),
        Door::Refused => {
            eprintln!(
                "intentic: refused to open {url}: Intentic OS's screen opens only web pages, in the docked sandbox's browser or on the app's link card"
            );
            Err(format!(
                "{url} is not a web page, and this screen has nothing else to open it with"
            ))
        }
    }
}

/// The page the workspace's page could not open in the docked sandbox's browser (`intentic://shell?peek=…`), on the card.
pub fn peek(app: &tauri::AppHandle, page: tauri::Url) {
    if let Err(error) = peek_link(app, page.as_str()) {
        eprintln!("intentic: could not peek at {page}: {error}");
    }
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
/// (windows/system_settings.rs): on Intentic OS's screen it comes to the Space on screen rather than taking the screen to
/// the Space it was left on. Whether sway was asked; nothing anywhere else, where the card is brought forward as any
/// window is.
pub fn card_here(title: &'static str) -> bool {
    #[cfg(target_os = "linux")]
    if crate::os::kiosk() {
        return spaces::bring_here(title);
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
        spaces::open(app, target);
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
        // The desktop is the kiosk session's: anywhere else the operating system around the app has its own, and the workspace comes
        // forward as it stands.
        ShellTarget::Desktop => crate::windows::show_workspace_at(
            app,
            crate::windows::present::Press::by(crate::windows::present::Asked::Shell),
            None,
        ),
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
