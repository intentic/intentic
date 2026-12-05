use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::Value;
use tauri::{AppHandle, Manager, Window};

use super::ipc;
use crate::setup_link::{DeviceCard, Roster, RosterEntry, SandboxAt, ShellTarget};
use crate::state::AppState;

/// The destination survives the face swap: the newly mapped home/workspace window must follow it too.
fn destination() -> &'static Mutex<Option<String>> {
    static DESTINATION: OnceLock<Mutex<Option<String>>> = OnceLock::new();
    DESTINATION.get_or_init(|| Mutex::new(None))
}

fn space_name(index: usize, sandbox: &RosterEntry) -> String {
    // A name is a label, never compositor syntax. Keep it on one line and make command separators harmless.
    let name: String = sandbox
        .name
        .chars()
        .filter(|c| !c.is_control())
        .map(|c| {
            if matches!(c, '"' | '\\' | ';' | ',' | '[' | ']') {
                ' '
            } else {
                c
            }
        })
        .take(80)
        .collect();
    format!(
        "{index}:{}",
        if name.trim().is_empty() {
            "Sandbox"
        } else {
            name.trim()
        }
    )
}

/// The desktop's Space: the system bar over the wallpaper, with no sandbox's windows on it (Super+D, the bar's first
/// press). Named, not numbered: Super+0–9 count This computer and the sandboxes.
const DESKTOP_SPACE: &str = "Desktop";

/// The desktop as the editor routes it (the web's features/home/osDesktop.ts `OS_DESKTOP_PATH`): Home, marked as the
/// desktop, which on this screen draws the wallpaper under the bar and nothing else, not even the rail.
const DESKTOP_PATH: &str = "/home?desktop=1";

fn named_space(roster: &Roster, number: usize) -> Option<String> {
    if number == 0 {
        return Some("0:This computer".into());
    }
    roster
        .sandboxes
        .get(number - 1)
        .map(|entry| space_name(number, entry))
}

fn quote(value: &str) -> String {
    serde_json::to_string(value).expect("IPC string")
}

fn binding(event: &Value) -> Option<usize> {
    let number = event["binding"]["command"]
        .as_str()?
        .strip_prefix("nop intentic-space ")?;
    // Exactly the configured decimal digit. A different nop is someone else's binding.
    (number.len() == 1)
        .then(|| number.parse::<usize>().ok())
        .flatten()
        .filter(|number| *number <= 9)
}

/// Super+D: the session's binding for the desktop.
fn desktop_binding(event: &Value) -> bool {
    event["binding"]["command"] == "nop intentic-desktop"
}

fn app_node(tree: &Value, title: &str) -> Option<i64> {
    if tree["pid"].as_u64() == Some(u64::from(std::process::id()))
        && tree["name"].as_str() == Some(title)
    {
        return tree["id"].as_i64();
    }
    ["nodes", "floating_nodes"]
        .iter()
        .filter_map(|key| tree[*key].as_array())
        .flatten()
        .find_map(|node| app_node(node, title))
}

fn move_face(title: &str, space: &str) -> bool {
    let Some(id) = ipc::request(ipc::GET_TREE, "")
        .ok()
        .and_then(|tree| app_node(&tree, title))
    else {
        return false;
    };
    ipc::command(&format!("[con_id={id}] fullscreen disable; [con_id={id}] floating disable; [con_id={id}] border none; [con_id={id}] move container to workspace {}; workspace {}; [con_id={id}] focus", quote(space), quote(space))).is_ok()
}

/// The web's Space, exactly as Super+B opens it (the session's sway config): sway starts the browser, so it is the
/// session's, not this app's, and stays up if the app restarts.
const OPEN_WEB: &str =
    "exec chromium-browser --ozone-platform=wayland --no-first-run; workspace \"Web\"";

/// The browser's Space, which the session's sway config assigns every Chromium window to.
const WEB_SPACE: &str = "Web";

/// The machine's browser has just been handed a page: the screen goes to its Space, where the window it opens or the
/// tab it adds will be. sway's `assign` places a browser window there WITHOUT showing it, so a sign-in handed to the
/// browser opened out of sight and the reader waited on a dialog saying "in your browser" with no browser anywhere
/// (2026-12-05, the owner; Chromium was up on Web with the page loaded). Shown before the window maps, the Space is
/// empty for that second, as after Super+B.
pub(super) fn show_web() {
    std::thread::spawn(|| {
        let _ = ipc::command(&format!("workspace {}", quote(WEB_SPACE)));
    });
}

/// Back from the browser's Space to the app's frame, in the Space it stands in, when the screen is still on the
/// browser's: a reader who has gone elsewhere since stays there. `emptied` asks only when the browser has no window
/// left there, so a closed browser does not leave the screen on an empty Space with no bar (the bar is the app's).
pub(super) fn leave_web(app: &AppHandle, emptied: bool) {
    let Some(title) = crate::frame::frame(app)
        .filter(|frame| frame.is_visible().unwrap_or(false))
        .and_then(|frame| frame.title().ok())
    else {
        return;
    };
    std::thread::spawn(move || {
        let Ok(tree) = ipc::request(ipc::GET_TREE, "") else {
            return;
        };
        let Some(web) = focused_space(&tree).filter(|space| space["name"] == WEB_SPACE) else {
            return;
        };
        if emptied && holds_window(web) {
            return;
        }
        if let Some(id) = app_node(&tree, &title) {
            let _ = ipc::command(&format!("[con_id={id}] focus"));
        }
    });
}

/// The workspace sway has focused, or the one holding the focused window. Pure.
fn focused_space(tree: &Value) -> Option<&Value> {
    fn within(node: &Value) -> bool {
        node["focused"] == true
            || ["nodes", "floating_nodes"]
                .iter()
                .filter_map(|key| node[*key].as_array())
                .flatten()
                .any(within)
    }
    fn find(node: &Value) -> Option<&Value> {
        if node["type"] == "workspace" {
            return within(node).then_some(node);
        }
        ["nodes", "floating_nodes"]
            .iter()
            .filter_map(|key| node[*key].as_array())
            .flatten()
            .find_map(find)
    }
    find(tree)
}

/// A browser window, by the app_id the session's `assign` matches it on. Pure.
fn browser_window(container: &Value) -> bool {
    container["app_id"]
        .as_str()
        .is_some_and(|app_id| app_id.starts_with("chromium"))
}

/// Whether a workspace still holds a window, tiled or floating. Pure.
fn holds_window(node: &Value) -> bool {
    ["nodes", "floating_nodes"]
        .iter()
        .filter_map(|key| node[*key].as_array())
        .flatten()
        .any(|child| child["pid"].as_u64().is_some() || holds_window(child))
}

/// Whether swaybar's text bar is put away for this run of the app.
static TEXT_BAR_AWAY: AtomicBool = AtomicBool::new(false);

/// swaybar's text bar is the fallback: it is put away once a page that draws the system bar itself says so, by its
/// first `intentic://shell?status=hello` (only the page's own bar sends one), and kiosk-app docks it again when the app
/// exits. Never on a face merely shown: an editor too old to draw the bar, or the offline page, would leave the screen
/// with none. Off the caller's thread; tried again at the next hello when sway did not take it.
pub(super) fn put_text_bar_away() {
    if TEXT_BAR_AWAY.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(|| {
        if ipc::command("bar mode invisible").is_err() {
            TEXT_BAR_AWAY.store(false, Ordering::SeqCst);
        }
    });
}

/// Called after the frame has drawn a face; sway may learn of its surface just after Tauri returns from show().
pub(super) fn face_shown(window: &Window) {
    if window.label() != crate::frame::FRAME {
        return;
    }
    let Some(space) = destination().lock().unwrap().clone() else {
        return;
    };
    let window = window.clone();
    std::thread::spawn(move || {
        for _ in 0..20 {
            // A later keypress wins over a delayed surface from the preceding one.
            if destination().lock().unwrap().as_ref() != Some(&space) {
                return;
            }
            // Read again each time: the frame wears the title of the face it draws (frame.rs), which the swap has
            // only just asked GTK for.
            if window.title().is_ok_and(|title| move_face(&title, &space)) {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    });
}

/// This computer's Space: at the card of This device the system bar's sign named, or with nothing opened in it yet.
fn activate_device(app: &AppHandle, card: Option<DeviceCard>) {
    activate_with(app, 0, SandboxAt::Home, false, card);
}

/// The desktop's Space, the workspace face drawing the desktop in it. The face is the workspace's, which draws the
/// desktop before there is any sandbox as well (the web's features/home/OsDesktop.vue).
fn activate_desktop(app: &AppHandle) {
    select_space(app, DESKTOP_SPACE);
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        crate::windows::show_workspace_at(
            &handle,
            crate::windows::present::Press::by(crate::windows::present::Asked::Shell),
            Some(DESKTOP_PATH),
        );
    });
}

/// Makes `space` the one on screen, the frame moved into it first when it is up.
fn select_space(app: &AppHandle, space: &str) {
    *destination().lock().unwrap() = Some(space.to_string());
    // Move the frame already on screen before asking Tauri to focus it: otherwise it could pull focus back to its
    // previous Space while the in-page navigation is being handed over.
    if let Some(window) =
        crate::frame::frame(app).filter(|frame| frame.is_visible().unwrap_or(false))
    {
        if let Ok(title) = window.title() {
            let _ = move_face(&title, space);
        }
    }
    // Select the destination before mapping a cold face. No process is spawned for this keypress.
    let _ = ipc::command(&format!("workspace {}", quote(space)));
}

fn activate(app: &AppHandle, number: usize, at: SandboxAt, chat: bool) {
    activate_with(app, number, at, chat, None);
}

fn activate_with(
    app: &AppHandle,
    number: usize,
    at: SandboxAt,
    chat: bool,
    card: Option<DeviceCard>,
) {
    let roster = app.state::<AppState>().roster();
    let Some(space) = named_space(&roster, number) else {
        return;
    };
    select_space(app, &space);
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let press = crate::windows::present::Press::by(crate::windows::present::Asked::Shell);
        if number == 0 {
            match card {
                Some(card) => crate::windows::show_device_card(&handle, press, Some(card)),
                // Going into This computer opens nothing in it yet: its rail over the wallpaper, as going into a
                // sandbox does (the web's features/home/osDesktop.ts). The bar's press while there opens Devices.
                None => crate::windows::show_home_route(
                    &handle,
                    press,
                    crate::windows::THIS_COMPUTER_DESKTOP_ROUTE,
                ),
            }
        } else if let Some(sandbox) = roster.sandboxes.get(number - 1) {
            let path = if chat {
                format!(
                    "/chat?sandbox={}&shellChat={}",
                    sandbox.id,
                    uuid::Uuid::new_v4()
                )
            } else {
                super::sandbox_path(&sandbox.id, &at)
            };
            crate::windows::show_workspace_at(&handle, press, Some(&path));
        }
    });
}

pub(super) fn open(app: &AppHandle, target: ShellTarget) {
    match target {
        ShellTarget::Desktop => activate_desktop(app),
        ShellTarget::Device { card } => activate_device(app, card),
        ShellTarget::Sandbox { id, at } => {
            let roster = app.state::<AppState>().roster();
            if let Some(index) = roster.sandboxes.iter().position(|entry| entry.id == id) {
                activate(app, index + 1, at, false);
            }
        }
        ShellTarget::Web => {
            let _ = ipc::command(OPEN_WEB);
        }
    }
}

/// Rename existing spaces in place so a sandbox window follows its sandbox across a reordered roster.
fn rename_spaces(before: &Roster, after: &Roster, workspaces: &Value) -> Vec<String> {
    let mut moves = Vec::new();
    for row in workspaces.as_array().into_iter().flatten() {
        let Some(name) = row["name"].as_str() else {
            continue;
        };
        let Some(number) = row["num"].as_u64().filter(|number| *number > 0) else {
            continue;
        };
        let old = before.sandboxes.get(number as usize - 1);
        let next = old
            .and_then(|old| after.sandboxes.iter().position(|entry| entry.id == old.id))
            .map(|index| space_name(index + 1, &after.sandboxes[index]));
        if let Some(next) = next.filter(|next| next != name) {
            // Temporary names let two occupied Spaces exchange numbers without colliding.
            moves.push((name.to_string(), next));
        }
    }
    moves
        .iter()
        .enumerate()
        .map(|(i, (old, _))| {
            format!(
                "rename workspace {} to {}",
                quote(old),
                quote(&format!("intentic-moving-{i}"))
            )
        })
        .chain(moves.iter().enumerate().map(|(i, (_, next))| {
            format!(
                "rename workspace {} to {}",
                quote(&format!("intentic-moving-{i}")),
                quote(next)
            )
        }))
        .collect()
}

pub(super) fn roster_changed(app: &AppHandle) {
    let handle = app.clone();
    std::thread::spawn(move || {
        let mut before = last_roster().lock().unwrap();
        let after = handle.state::<AppState>().roster();
        let mut desired = destination().lock().unwrap();
        if let Some(number) = desired
            .as_ref()
            .and_then(|name| name.split(':').next()?.parse::<usize>().ok())
            .filter(|n| *n > 0)
        {
            if let Some(old) = before.sandboxes.get(number - 1) {
                *desired = after
                    .sandboxes
                    .iter()
                    .position(|entry| entry.id == old.id)
                    .map(|index| space_name(index + 1, &after.sandboxes[index]));
            }
        }
        drop(desired);
        if let Ok(workspaces) = ipc::request(ipc::GET_WORKSPACES, "") {
            for command in rename_spaces(&before, &after, &workspaces) {
                let _ = ipc::command(&command);
            }
        }
        *before = after;
        // A window may have opened before the account's roster arrived, or before its platform id was known.
        // Reconcile existing attested windows as well as new-window events when the account changes.
        if let Ok(tree) = ipc::request(ipc::GET_TREE, "") {
            let local = local_sandboxes();
            for command in tree_commands(&tree, &before, &local) {
                let _ = ipc::command(&command);
            }
        }
    });
}

fn last_roster() -> &'static Mutex<Roster> {
    static ROSTER: OnceLock<Mutex<Roster>> = OnceLock::new();
    ROSTER.get_or_init(|| Mutex::new(Roster::default()))
}

/// A sandbox window joins its sandbox's Space. Its security context is supplied by sway, never inferred from its title
/// or app_id alone. The rules it is held to (never fullscreen, closed when its sandbox may not draw) are the screen
/// service's, which hands its sandbox the socket (`ic os screen serve`); this only places it.
fn sandbox_commands(event: &Value, roster: &Roster, local: &Value) -> Vec<String> {
    let window = &event["container"];
    if window["sandbox_engine"] != "dev.intentic.sandbox" {
        return Vec::new();
    }
    let Some(id) = window["id"].as_i64().filter(|id| *id > 0) else {
        return Vec::new();
    };
    let mut commands = Vec::new();
    // Sway reports the security context's app_id as sandbox_app_id. The ordinary app_id is client-controlled.
    let platform = window["sandbox_app_id"].as_str().and_then(|slug| {
        local
            .as_array()?
            .iter()
            .find(|row| row["slug"].as_str() == Some(slug))?["platformId"]
            .as_str()
    });
    if matches!(event["change"].as_str(), Some("new" | "app_id")) {
        if let Some(index) =
            platform.and_then(|platform| roster.sandboxes.iter().position(|s| s.id == platform))
        {
            commands.push(format!(
                "[con_id={id}] move container to workspace {}",
                quote(&space_name(index + 1, &roster.sandboxes[index]))
            ));
        }
    }
    commands
}

fn tree_commands(tree: &Value, roster: &Roster, local: &Value) -> Vec<String> {
    let mut commands = sandbox_commands(
        &serde_json::json!({"change":"new","container":tree}),
        roster,
        local,
    );
    for node in ["nodes", "floating_nodes"]
        .iter()
        .filter_map(|key| tree[*key].as_array())
        .flatten()
    {
        commands.extend(tree_commands(node, roster, local));
    }
    commands
}

fn local_sandboxes() -> Value {
    let mut command = std::process::Command::new("/usr/bin/ic");
    command.args(["sandbox", "list", "--json"]);
    intentic_bounded::capture(
        command,
        Duration::from_secs(5),
        intentic_bounded::Reach::Tree,
    )
    .ok()
    .filter(|ran| ran.success())
    .and_then(|ran| serde_json::from_str(&ran.stdout).ok())
    .unwrap_or(Value::Null)
}

fn focused_number() -> Option<usize> {
    ipc::request(ipc::GET_WORKSPACES, "")
        .ok()?
        .as_array()?
        .iter()
        .find(|row| row["focused"] == true)?["num"]
        .as_u64()
        .map(|n| n as usize)
}

pub(super) fn start(app: &AppHandle) {
    if std::env::var_os("SWAYSOCK").is_none() {
        return;
    }
    *last_roster().lock().unwrap() = app.state::<AppState>().roster();
    let handle = app.clone();
    std::thread::spawn(move || loop {
        if let Ok(mut events) = ipc::subscribe() {
            let mut current = focused_number();
            let mut local = Value::Null;
            let mut local_at = Instant::now()
                .checked_sub(Duration::from_secs(10))
                .unwrap_or_else(Instant::now);
            while let Ok((kind, event)) = ipc::read_frame(&mut events) {
                match kind {
                    ipc::EVENT_BINDING => {
                        if let Some(number) = binding(&event) {
                            current = Some(number);
                            activate(&handle, number, SandboxAt::Home, false);
                        } else if desktop_binding(&event) {
                            current = None;
                            activate_desktop(&handle);
                        } else if event["binding"]["command"] == "nop intentic-chat" {
                            if let Some(number) = focused_number() {
                                activate(&handle, number, SandboxAt::Home, number > 0);
                            }
                        }
                    }
                    ipc::EVENT_WORKSPACE if event["change"] == "focus" => {
                        let name = event["current"]["name"].as_str();
                        let number = event["current"]["num"].as_u64().map(|n| n as usize);
                        if name == Some(WEB_SPACE) {
                            // The browser's, and nothing of the app's moves into it: the Space left keeps what it
                            // showed, so coming back to it (the sign-in returning, Super+Tab) routes nothing. Taken
                            // as leaving, the way back sent This computer's Space to its own page over the workspace
                            // redeeming the sign-in.
                        } else if name == Some(DESKTOP_SPACE) {
                            // Come back to by Super+Tab: the desktop is the frame's to draw, or the Space is empty.
                            current = None;
                            let selected = destination().lock().unwrap().clone();
                            if selected.as_deref() != Some(DESKTOP_SPACE) {
                                activate_desktop(&handle);
                            }
                        } else if current != number {
                            current = number;
                            if let Some(number) = number {
                                // The selected Space may have come from a shell link with a more precise route
                                // (Agents or a new chat). Its focus event must not replace that route with `/`.
                                let selected = destination().lock().unwrap().clone();
                                if selected.as_deref() != event["current"]["name"].as_str() {
                                    activate(&handle, number, SandboxAt::Home, false);
                                }
                            }
                        }
                    }
                    ipc::EVENT_WINDOW => {
                        if event["change"] == "close" && browser_window(&event["container"]) {
                            leave_web(&handle, true);
                        }
                        let roster = handle.state::<AppState>().roster();
                        if event["container"]["sandbox_engine"] == "dev.intentic.sandbox"
                            && local_at.elapsed() >= Duration::from_secs(10)
                        {
                            local = local_sandboxes();
                            local_at = Instant::now();
                        }
                        for command in sandbox_commands(&event, &roster, &local) {
                            let _ = ipc::command(&command);
                        }
                    }
                    _ => {}
                }
            }
        }
        std::thread::sleep(Duration::from_secs(3));
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn roster() -> Roster {
        Roster {
            account: None,
            sandboxes: vec![RosterEntry {
                id: "box-a".into(),
                name: "My work; exec bad".into(),
                place: "own".into(),
                shared: false,
                image: None,
            }],
        }
    }

    #[test]
    fn only_the_shells_digit_bindings_select_roster_order() {
        assert_eq!(
            binding(&json!({"binding":{"command":"nop intentic-space 1"}})),
            Some(1)
        );
        assert_eq!(
            binding(&json!({"binding":{"command":"nop intentic-space 10"}})),
            None
        );
        assert_eq!(
            binding(&json!({"binding":{"command":"exec intentic-space 1"}})),
            None
        );
        assert_eq!(
            named_space(&roster(), 1),
            Some("1:My work  exec bad".into())
        );
        assert_eq!(named_space(&roster(), 0), Some("0:This computer".into()));
        assert_eq!(named_space(&roster(), 2), None);
    }

    #[test]
    fn only_attested_sandbox_windows_move_to_their_sandboxs_space() {
        let event = json!({"change":"new","container":{"id":42,"sandbox_engine":"dev.intentic.sandbox","sandbox_app_id":"work","app_id":"untrusted-other-name","fullscreen_mode":1}});
        let local = json!([{"slug":"work","platformId":"box-a"}]);
        // Fullscreen is the screen service's to take back (ic os screen serve), not this app's.
        assert_eq!(
            sandbox_commands(&event, &roster(), &local),
            vec!["[con_id=42] move container to workspace \"1:My work  exec bad\""]
        );
        assert_eq!(
            sandbox_commands(
                &event,
                &roster(),
                &json!([{"slug":"work","platformId":null}])
            ),
            Vec::<String>::new()
        );
        let mut impostor = event.clone();
        impostor["container"]["sandbox_engine"] = Value::Null;
        assert_eq!(
            sandbox_commands(&impostor, &roster(), &local),
            Vec::<String>::new()
        );
        let mut missing_context = event.clone();
        missing_context["container"]["sandbox_app_id"] = Value::Null;
        missing_context["container"]["app_id"] = json!("work");
        assert_eq!(
            sandbox_commands(&missing_context, &roster(), &local),
            Vec::<String>::new()
        );
    }

    #[test]
    fn a_roster_change_reconciles_existing_tiled_and_floating_windows() {
        let tree = json!({"nodes":[{"id":42,"sandbox_engine":"dev.intentic.sandbox","sandbox_app_id":"work","fullscreen_mode":0}],"floating_nodes":[{"id":43,"sandbox_engine":"dev.intentic.sandbox","sandbox_app_id":"work","fullscreen_mode":1}]});
        assert_eq!(
            tree_commands(
                &tree,
                &roster(),
                &json!([{"slug":"work","platformId":"box-a"}])
            ),
            vec![
                "[con_id=42] move container to workspace \"1:My work  exec bad\"",
                "[con_id=43] move container to workspace \"1:My work  exec bad\""
            ]
        );
    }

    #[test]
    fn super_d_is_the_desktop_and_the_session_binds_it() {
        assert!(desktop_binding(
            &json!({"binding":{"command":"nop intentic-desktop"}})
        ));
        assert!(!desktop_binding(
            &json!({"binding":{"command":"nop intentic-space 0"}})
        ));
        assert_eq!(
            binding(&json!({"binding":{"command":"nop intentic-desktop"}})),
            None
        );
        let config = include_str!(
            "../../../../../_hosts/os-image/desktop/rootfs/usr/share/intentic-os/sway/config"
        );
        assert!(config.contains("bindsym --to-code Mod4+d nop intentic-desktop\n"));
    }

    /// The editor reads this address as the desktop (the web's features/home/osDesktop.test.ts holds the same string).
    #[test]
    fn the_desktop_is_homes_address_marked_as_the_desktop() {
        assert_eq!(DESKTOP_PATH, "/home?desktop=1");
    }

    /// The shell link's web is Super+B's, to the letter: the session's binding runs the same command.
    #[test]
    fn the_web_link_runs_what_super_b_runs() {
        let config = include_str!(
            "../../../../../_hosts/os-image/desktop/rootfs/usr/share/intentic-os/sway/config"
        );
        assert!(
            config.contains(&format!("bindsym --to-code Mod4+b {OPEN_WEB}\n")),
            "{OPEN_WEB}"
        );
    }

    /// The Space a page handed to the browser shows is the one the session assigns the browser's windows to.
    #[test]
    fn the_browsers_space_is_the_one_its_windows_are_assigned_to() {
        let config = include_str!(
            "../../../../../_hosts/os-image/desktop/rootfs/usr/share/intentic-os/sway/config"
        );
        assert!(config.contains(&format!(
            "assign [app_id=\"^chromium\"] workspace {}\n",
            quote(WEB_SPACE)
        )));
        assert!(browser_window(&json!({"app_id":"chromium-browser"})));
        assert!(!browser_window(&json!({"app_id":"intentic-desktop"})));
        assert!(!browser_window(&json!({"app_id":null})));
    }

    /// The way back from the browser's Space looks for the Space in front and whether the browser left a window in it.
    #[test]
    fn the_focused_space_is_found_and_read_for_windows() {
        let tree = json!({"type":"root","nodes":[{"type":"output","nodes":[
            {"type":"workspace","name":"0:This computer","focused":false,"nodes":[{"pid":7,"focused":false}]},
            {"type":"workspace","name":"Web","focused":false,"nodes":[
                {"type":"con","nodes":[{"pid":9,"app_id":"chromium-browser","focused":true}]}
            ]}
        ]}]});
        let web = focused_space(&tree).expect("a focused space");
        assert_eq!(web["name"], "Web");
        assert!(holds_window(web));

        // The browser's last window closed: sway focuses the empty Space itself.
        let emptied = json!({"type":"root","nodes":[{"type":"output","nodes":[
            {"type":"workspace","name":"0:This computer","focused":false,"nodes":[{"pid":7}]},
            {"type":"workspace","name":"Web","focused":true,"nodes":[],"floating_nodes":[]}
        ]}]});
        let web = focused_space(&emptied).expect("a focused space");
        assert_eq!(web["name"], "Web");
        assert!(!holds_window(web));
    }

    #[test]
    fn renamed_spaces_keep_their_sandbox_identity() {
        let before = roster();
        let mut after = before.clone();
        after.sandboxes[0].name = "New name".into();
        assert_eq!(
            rename_spaces(&before, &after, &json!([{"num":1,"name":"1:Old name"}])),
            vec![
                "rename workspace \"1:Old name\" to \"intentic-moving-0\"",
                "rename workspace \"intentic-moving-0\" to \"1:New name\""
            ]
        );
    }
}
