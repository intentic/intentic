//! Intentic OS's desktop shell. The compositor integration runs only in the Linux kiosk session.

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

/// Open `url` in the machine's browser, every door out of the app (a sign-in, a link) through here. On Intentic OS's
/// screen the screen goes to the browser's Space with it: the session puts the browser's windows there without showing
/// them (spaces.rs `show_web`). Anywhere else the machine's own browser comes forward by itself.
pub fn open_in_browser(
    app: &tauri::AppHandle,
    url: &str,
) -> Result<(), tauri_plugin_opener::Error> {
    use tauri_plugin_opener::OpenerExt;
    app.opener().open_url(url, None::<&str>)?;
    #[cfg(target_os = "linux")]
    if crate::os::kiosk() {
        spaces::show_web();
    }
    Ok(())
}

/// What the browser was opened for has come back (the sign-in): on Intentic OS's screen, back from the browser's Space
/// to the app, which takes it in where it stands. Nothing anywhere else, where the browser is a window like any other.
pub fn browser_done(app: &tauri::AppHandle) {
    #[cfg(target_os = "linux")]
    if crate::os::kiosk() {
        spaces::leave_web(app, false);
    }
    let _ = app;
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
    }
}

pub fn open(app: &tauri::AppHandle, target: ShellTarget) {
    #[cfg(target_os = "linux")]
    if crate::os::kiosk() {
        spaces::open(app, target);
        return;
    }
    match target {
        ShellTarget::Device { card } => crate::windows::show_device_card(
            app,
            crate::windows::present::Press::by(crate::windows::present::Asked::Shell),
            card,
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
        // The web's Space is the kiosk session's: anywhere else the reader has a browser of their own.
        ShellTarget::Web => {}
        // So is the desktop: anywhere else the operating system around the app has its own, and the workspace comes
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
        // An id from the roster rather than a link is escaped, so it stays one query value.
        assert_eq!(
            sandbox_path("a&b=c", &SandboxAt::Home),
            "/?sandbox=a%26b%3Dc"
        );
    }
}
