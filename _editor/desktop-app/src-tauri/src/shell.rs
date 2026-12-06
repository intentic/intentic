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

/// Open `url`, every door out of the app (a sign-in, a link) through here. Anywhere but Intentic OS's screen it goes to
/// the machine's own opener, as it always has. On that screen there is no browser (the desktop edition carries none), so
/// a web page opens on the app's own link card over the app (windows/link_card.rs), and anything that is not a web page
/// (a mail draft, a call) is refused with a line in the log: there is nothing there to hand it to.
pub fn open_link(app: &tauri::AppHandle, url: &str) -> Result<(), String> {
    use crate::windows::link_card::{self, Door};
    match link_card::door(url, link_card::here()) {
        Door::Opener => {
            use tauri_plugin_opener::OpenerExt;
            app.opener()
                .open_url(url, None::<&str>)
                .map_err(|error| error.to_string())
        }
        Door::Card(page) => {
            let handle = app.clone();
            app.run_on_main_thread(move || link_card::show(&handle, page))
                .map_err(|error| error.to_string())
        }
        Door::Refused => {
            eprintln!(
                "intentic: refused to open {url}: Intentic OS's screen opens only web pages, on the app's link card"
            );
            Err(format!(
                "{url} is not a web page, and this screen has nothing else to open it with"
            ))
        }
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

/// The link card is up already and a link asks for it again (windows/link_card.rs): on Intentic OS's screen it comes to
/// the Space on screen rather than taking the screen to the Space it was left on. Whether sway was asked; nothing
/// anywhere else, where the card is brought forward as any window is.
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
        // An id from the roster rather than a link is escaped, so it stays one query value.
        assert_eq!(
            sandbox_path("a&b=c", &SandboxAt::Home),
            "/?sandbox=a%26b%3Dc"
        );
    }
}
