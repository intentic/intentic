use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::Value;
use tauri::{AppHandle, Manager, Window};

use super::ipc;
use crate::browser::native::Native;
use crate::setup_link::{Roster, RosterEntry, SandboxAt, ShellTarget};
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

/// Super+I: the session's binding for the system settings.
fn settings_binding(event: &Value) -> bool {
    event["binding"]["command"] == "nop intentic-settings"
}

/// Ctrl+Alt+Delete, the attention key (the image's config.d/50-sandbox-windows.conf): its command list starts with this
/// nop, and sway has already taken every sandbox window out of fullscreen by the time the app hears it.
fn attention_binding(event: &Value) -> bool {
    event["binding"]["command"]
        .as_str()
        .and_then(|command| command.split(';').next())
        .is_some_and(|first| first.trim() == "nop intentic-attention")
}

/// The attention key's answer: the frame, which draws the bar and the shell, comes to the Space on screen and takes the
/// keyboard, whatever had it. The page keeps the route it shows: this moves the window, never navigates it.
fn attend(app: &AppHandle) {
    if let Some(space) = focused_name() {
        select_space(app, &space);
    }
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

/// The app's link card (windows/link_card.rs), already up and asked for again: moved to the Space on screen and focused
/// there. Floating, it stays on the Space it opened on, and focusing it where it stands would take the screen to that
/// Space instead. Matched by this process and the card's own title, which no face wears. Whether sway was asked: false
/// with no sway to ask.
pub(super) fn bring_here(title: &'static str) -> bool {
    if std::env::var_os("SWAYSOCK").is_none() {
        return false;
    }
    std::thread::spawn(move || {
        let Some(space) = focused_name() else {
            return;
        };
        let _ = ipc::command(&card_here_command(std::process::id(), title, &space));
    });
    true
}

/// The command that brings the window titled `title` of process `pid` to `space` and focuses it. Pure.
fn card_here_command(pid: u32, title: &str, space: &str) -> String {
    let criteria = format!("[pid={pid} title={}]", quote(&format!("^{title}$")));
    format!(
        "{criteria} move container to workspace {}; {criteria} focus",
        quote(space)
    )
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

/// A frame shown before sway knew it by the title it now wears: moved to its Space at sway's next window event that can
/// say it does, for a second at most.
struct PendingFace {
    window: Window,
    space: String,
    until: Instant,
}

/// How long a shown frame waits for sway to know it before it is left where it is.
const FACE_WAIT: Duration = Duration::from_secs(1);

fn pending_face() -> &'static Mutex<Option<PendingFace>> {
    static PENDING: OnceLock<Mutex<Option<PendingFace>>> = OnceLock::new();
    PENDING.get_or_init(|| Mutex::new(None))
}

/// Called after the frame has drawn a face. sway may learn of its surface, or of the title the swap has only just asked
/// GTK for (the frame wears the title of the face it draws, frame.rs), just after Tauri returns from show(): then the
/// move waits for sway's window event that says so ([`face_known`]). _(Until 2026-12-07) it was tried again every 50 ms,
/// twenty times._
pub(super) fn face_shown(window: &Window) {
    if window.label() != crate::frame::FRAME {
        return;
    }
    let Some(space) = destination().lock().unwrap().clone() else {
        return;
    };
    // Waiting before the first try, so an event that lands while it runs is not missed; a move made twice is one move.
    *pending_face().lock().unwrap() = Some(PendingFace {
        window: window.clone(),
        space: space.clone(),
        until: Instant::now() + FACE_WAIT,
    });
    let window = window.clone();
    std::thread::spawn(move || {
        if window.title().is_ok_and(|title| move_face(&title, &space)) {
            let mut pending = pending_face().lock().unwrap();
            if pending.as_ref().is_some_and(|face| face.space == space) {
                *pending = None;
            }
        }
    });
}

/// Whether a window event can be sway coming to know the frame: a window mapped, retitled, focused or moved. Pure.
fn may_know_face(event: &Value) -> bool {
    matches!(
        event["change"].as_str(),
        Some("new" | "title" | "focus" | "move")
    )
}

/// At a window event, the frame waiting for sway to know it moves to its Space. A later keypress wins over a delayed
/// surface from the preceding one, and a wait over a second is given up.
fn face_known(event: &Value) {
    if !may_know_face(event) {
        return;
    }
    let mut pending = pending_face().lock().unwrap();
    let Some(face) = pending.as_ref() else {
        return;
    };
    if Instant::now() > face.until || destination().lock().unwrap().as_ref() != Some(&face.space) {
        *pending = None;
        return;
    }
    if face
        .window
        .title()
        .is_ok_and(|title| move_face(&title, &face.space))
    {
        *pending = None;
    }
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
    let roster = app.state::<AppState>().roster();
    let Some(space) = named_space(&roster, number) else {
        return;
    };
    select_space(app, &space);
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let press = crate::windows::present::Press::by(crate::windows::present::Asked::Shell);
        if number == 0 {
            // Going into This computer opens nothing in it yet: its rail over the wallpaper, as going into a sandbox does
            // (the web's features/home/osDesktop.ts). The bar's press while there opens Devices.
            crate::windows::show_home_route(
                &handle,
                press,
                crate::windows::THIS_COMPUTER_DESKTOP_ROUTE,
            );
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
        // This computer's Space, with nothing opened in it yet.
        ShellTarget::Device => activate(app, 0, SandboxAt::Home, false),
        // Over the Space on screen, which it does not change (windows/system_settings.rs).
        ShellTarget::Settings { section } => {
            crate::windows::system_settings::requested(app, section)
        }
        // Over the Space on screen, which it does not change (windows/os_panel.rs).
        ShellTarget::Panel { panel, anchor } => {
            crate::windows::os_panel::requested(app, panel, anchor)
        }
        ShellTarget::Sandbox { id, at } => {
            let roster = app.state::<AppState>().roster();
            if let Some(index) = roster.sandboxes.iter().position(|entry| entry.id == id) {
                activate(app, index + 1, at, false);
            }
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

/// A sandbox window joins its sandbox's Space, trusted or not. Its security context is supplied by sway, never inferred
/// from its title or app_id alone. The rules it is held to (an ordinary sandbox's never fullscreen, closed when its
/// sandbox may not draw) are the screen service's, which hands its sandbox the socket (`ic os screen serve`); this only
/// places it. The sandbox in the dock (`roster.docked`) is the exception: the reader keeps it at hand to start its apps
/// from whatever Space they are in, so its windows stay on the Space sway opened them on, the one on screen.
fn sandbox_commands(event: &Value, roster: &Roster, local: &Value) -> Vec<String> {
    let window = &event["container"];
    if intentic_sway_ipc::sandbox_tier(window).is_none() {
        return Vec::new();
    }
    let Some(id) = window["id"].as_i64().filter(|id| *id > 0) else {
        return Vec::new();
    };
    let mut commands = Vec::new();
    // Sway reports the security context's app_id as sandbox_app_id. The ordinary app_id is client-controlled.
    let platform = window["sandbox_app_id"]
        .as_str()
        .and_then(|slug| platform_of(slug, local))
        .filter(|platform| roster.docked.as_deref() != Some(*platform));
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

/// The platform id `ic sandbox list --json` gives the sandbox `slug` on this machine. Pure.
fn platform_of<'a>(slug: &str, local: &'a Value) -> Option<&'a str> {
    local
        .as_array()?
        .iter()
        .find(|row| row["slug"].as_str() == Some(slug))?["platformId"]
        .as_str()
}

/// The sandbox that owns the window with the keyboard in a tree from `GET_TREE`, as sway attests it, for the bar to
/// name; None for the app's own windows or a Space with none. Pure.
fn focused_sandbox(tree: &Value, local: &Value) -> Option<crate::shell::status::FocusedSandbox> {
    let window = intentic_sway_ipc::focused(tree)?;
    let tier = intentic_sway_ipc::sandbox_tier(window)?;
    let slug = window["sandbox_app_id"]
        .as_str()
        .filter(|slug| crate::setup_link::is_slug(slug))?;
    Some(crate::shell::status::FocusedSandbox {
        slug: slug.to_string(),
        id: platform_of(slug, local).map(str::to_string),
        trusted: tier == intentic_sway_ipc::Tier::Trusted,
    })
}

/// The windows of the sandboxes' apps on every Space, as sway attests whose each is, for the browser's strip. Pure.
fn native_windows(tree: &Value, local: &Value) -> Vec<Native> {
    const LONGEST: usize = 200;
    intentic_sway_ipc::windows(tree)
        .into_iter()
        .filter(|window| intentic_sway_ipc::sandbox_tier(window).is_some())
        .filter_map(|window| {
            let slug = window["sandbox_app_id"].as_str()?;
            let called = [
                &window["name"],
                &window["app_id"],
                &window["sandbox_app_id"],
            ]
            .into_iter()
            .find_map(|name| name.as_str().map(str::trim).filter(|name| !name.is_empty()))?;
            Some(Native {
                window: window["id"].as_i64()?,
                sandbox: platform_of(slug, local).map(str::to_string),
                name: called.chars().take(LONGEST).collect(),
                front: window["focused"] == true,
            })
        })
        .collect()
}

/// Whether a sway event can hand the keyboard to another window: focus itself, a window opening, closing or moving
/// away, a Space chosen. Pure.
fn moves_focus(kind: u32, event: &Value) -> bool {
    match kind {
        ipc::EVENT_WINDOW => matches!(
            event["change"].as_str(),
            Some("focus" | "new" | "close" | "move")
        ),
        ipc::EVENT_WORKSPACE => event["change"] == "focus",
        _ => false,
    }
}

/// Whether an app's window is called something else now, which its tab says. Pure.
fn renames(kind: u32, event: &Value) -> bool {
    kind == ipc::EVENT_WINDOW
        && matches!(event["change"].as_str(), Some("title" | "app_id"))
        && intentic_sway_ipc::sandbox_tier(&event["container"]).is_some()
}

/// Tell the bar whose window has the keyboard now, and which the sandboxes' apps have open.
fn follow_windows(app: &AppHandle, local: &Value) {
    if let Ok(tree) = ipc::request(ipc::GET_TREE, "") {
        tell_windows(app, &tree, local);
    }
}

fn tell_windows(app: &AppHandle, tree: &Value, local: &Value) {
    crate::shell::status::tell_focus(app, focused_sandbox(tree, local));
    crate::browser::native::heard(app, native_windows(tree, local));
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

fn focused_name() -> Option<String> {
    ipc::request(ipc::GET_WORKSPACES, "")
        .ok()?
        .as_array()?
        .iter()
        .find(|row| row["focused"] == true)?["name"]
        .as_str()
        .map(str::to_string)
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
    // allow(product-polling): blocks on sway's events; the sleep is the retry after the subscription failed or the
    // session's socket went, until sway answers again (nothing announces it).
    std::thread::spawn(move || loop {
        if let Ok(mut events) = ipc::subscribe() {
            let mut current = focused_number();
            let mut local = Value::Null;
            let mut local_at = Instant::now()
                .checked_sub(Duration::from_secs(10))
                .unwrap_or_else(Instant::now);
            // Those open since before this app was.
            if let Ok(tree) = ipc::request(ipc::GET_TREE, "") {
                if !native_windows(&tree, &local).is_empty() {
                    local = local_sandboxes();
                    local_at = Instant::now();
                }
                tell_windows(&handle, &tree, &local);
            }
            while let Ok((kind, event)) = ipc::read_frame(&mut events) {
                // Whose window has the keyboard, for the bar: after this event's own work, below.
                let refocus = moves_focus(kind, &event) || renames(kind, &event);
                match kind {
                    ipc::EVENT_BINDING => {
                        if attention_binding(&event) {
                            attend(&handle);
                        } else if let Some(number) = binding(&event) {
                            current = Some(number);
                            activate(&handle, number, SandboxAt::Home, false);
                        } else if settings_binding(&event) {
                            // A trusted sandbox's window filling the screen would hide them; nothing happens to any other.
                            let _ = ipc::command("fullscreen disable");
                            crate::windows::system_settings::requested(&handle, None);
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
                        if name == Some(DESKTOP_SPACE) {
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
                        face_known(&event);
                        let roster = handle.state::<AppState>().roster();
                        if intentic_sway_ipc::sandbox_tier(&event["container"]).is_some()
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
                if refocus {
                    follow_windows(&handle, &local);
                }
            }
            // The session is gone, and with it whatever window had the keyboard.
            tell_windows(&handle, &Value::Null, &Value::Null);
        }
        std::thread::sleep(Duration::from_secs(3));
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// The frame shown before sway knew it waits for the event that says sway does: a window mapped, retitled, focused or
    /// moved; a window closing or going fullscreen says nothing of it.
    #[test]
    fn a_shown_frame_waits_for_the_window_event_that_says_sway_knows_it() {
        for change in ["new", "title", "focus", "move"] {
            assert!(may_know_face(&json!({ "change": change })), "{change}");
        }
        for change in ["close", "fullscreen_mode", "urgent", "mark"] {
            assert!(!may_know_face(&json!({ "change": change })), "{change}");
        }
        assert!(!may_know_face(&json!({})));
    }

    fn roster() -> Roster {
        Roster {
            account: None,
            sandboxes: vec![RosterEntry {
                id: "box-a".into(),
                name: "My work; exec bad".into(),
                place: "own".into(),
                shared: false,
                here: false,
                image: None,
            }],
            docked: None,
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

    /// The docked sandbox's windows open where the reader is and stay there; every other sandbox's still go home.
    #[test]
    fn the_docked_sandboxs_windows_stay_on_the_space_on_screen() {
        let event = |slug: &str| json!({"change":"new","container":{"id":42,"sandbox_engine":"dev.intentic.sandbox","sandbox_app_id":slug}});
        let local =
            json!([{"slug":"work","platformId":"box-a"},{"slug":"lab","platformId":"box-b"}]);
        let mut docked = roster();
        docked.sandboxes.push(RosterEntry {
            id: "box-b".into(),
            name: "Lab".into(),
            place: "own".into(),
            shared: false,
            here: false,
            image: None,
        });
        docked.docked = Some("box-a".into());
        assert_eq!(
            sandbox_commands(&event("work"), &docked, &local),
            Vec::<String>::new()
        );
        assert_eq!(
            sandbox_commands(&event("lab"), &docked, &local),
            vec!["[con_id=42] move container to workspace \"2:Lab\""]
        );
        // Taken off the dock, it goes home again.
        docked.docked = None;
        assert_eq!(
            sandbox_commands(&event("work"), &docked, &local),
            vec!["[con_id=42] move container to workspace \"1:My work  exec bad\""]
        );
        // Only sway's word for whose a window is counts: one that merely names the docked sandbox in its app id goes
        // nowhere, as before.
        let mut impostor = event("lab");
        impostor["container"]["app_id"] = json!("work");
        docked.docked = Some("box-a".into());
        assert_eq!(
            sandbox_commands(&impostor, &docked, &local),
            vec!["[con_id=42] move container to workspace \"2:Lab\""]
        );
    }

    #[test]
    fn a_trusted_sandboxs_windows_join_its_space_too() {
        let event = json!({"change":"new","container":{"id":42,"sandbox_engine":"dev.intentic.trusted-sandbox","sandbox_app_id":"work","fullscreen_mode":1}});
        let local = json!([{"slug":"work","platformId":"box-a"}]);
        assert_eq!(
            sandbox_commands(&event, &roster(), &local),
            vec!["[con_id=42] move container to workspace \"1:My work  exec bad\""]
        );
    }

    #[test]
    fn the_bar_is_told_whose_window_has_the_keyboard_as_sway_attests_it() {
        let local = json!([{"slug":"home","platformId":"box-a"},{"slug":"lab","platformId":null}]);
        let tree = |window: Value| json!({"type":"root","nodes":[{"type":"workspace","focused":false,"nodes":[window]}]});
        assert_eq!(
            focused_sandbox(
                &tree(
                    json!({"id":7,"pid":3,"focused":true,"sandbox_engine":"dev.intentic.trusted-sandbox","sandbox_app_id":"home"})
                ),
                &local
            ),
            Some(crate::shell::status::FocusedSandbox {
                slug: "home".into(),
                id: Some("box-a".into()),
                trusted: true
            })
        );
        assert_eq!(
            focused_sandbox(
                &tree(
                    json!({"id":7,"pid":3,"focused":true,"sandbox_engine":"dev.intentic.sandbox","sandbox_app_id":"lab"})
                ),
                &local
            ),
            Some(crate::shell::status::FocusedSandbox {
                slug: "lab".into(),
                id: None,
                trusted: false
            })
        );
        // The app's own window, one that only names a sandbox in its app id, and a Space with nothing focused in it.
        for window in [
            json!({"id":7,"pid":3,"focused":true,"app_id":"intentic"}),
            json!({"id":7,"pid":3,"focused":true,"app_id":"dev.intentic.trusted-sandbox","title":"home"}),
            json!({"id":7,"pid":3,"focused":false,"sandbox_engine":"dev.intentic.sandbox","sandbox_app_id":"lab"}),
        ] {
            assert_eq!(
                focused_sandbox(&tree(window.clone()), &local),
                None,
                "{window}"
            );
        }
        assert!(moves_focus(ipc::EVENT_WINDOW, &json!({"change":"focus"})));
        assert!(moves_focus(
            ipc::EVENT_WORKSPACE,
            &json!({"change":"focus"})
        ));
        assert!(!moves_focus(ipc::EVENT_WINDOW, &json!({"change":"title"})));
        assert!(!moves_focus(ipc::EVENT_BINDING, &json!({"change":"run"})));
    }

    #[test]
    fn the_strip_hears_every_window_of_a_sandboxs_app_and_no_other() {
        let local = json!([{"slug":"home","platformId":"box-a"},{"slug":"lab","platformId":null}]);
        let tree = json!({"type":"root","nodes":[{"type":"workspace","nodes":[
            {"type":"con","id":7,"pid":3,"name":"Blender","focused":true,"sandbox_engine":"dev.intentic.trusted-sandbox","sandbox_app_id":"home"},
            {"type":"con","id":8,"pid":4,"name":" ","app_id":"doom","sandbox_engine":"dev.intentic.sandbox","sandbox_app_id":"lab"},
            {"type":"floating_con","id":9,"pid":5,"name":"home","app_id":"dev.intentic.sandbox"},
        ]}]});
        assert_eq!(
            native_windows(&tree, &local),
            vec![
                Native {
                    window: 7,
                    sandbox: Some("box-a".into()),
                    name: "Blender".into(),
                    front: true
                },
                Native {
                    window: 8,
                    sandbox: None,
                    name: "doom".into(),
                    front: false
                },
            ]
        );
        let titled = |container: Value| json!({"change":"title","container":container});
        assert!(renames(
            ipc::EVENT_WINDOW,
            &titled(tree["nodes"][0]["nodes"][0].clone())
        ));
        assert!(!renames(
            ipc::EVENT_WINDOW,
            &titled(tree["nodes"][0]["nodes"][2].clone())
        ));
    }

    /// The image binds the attention key so no window can hold it, and the app answers its nop.
    #[test]
    fn the_attention_key_is_bound_past_any_window_and_the_app_answers_it() {
        let rules = include_str!(
            "../../../../../_hosts/os-image/desktop/rootfs/usr/share/intentic-os/sway/config.d/50-sandbox-windows.conf"
        );
        let line = rules
            .lines()
            .find(|line| line.contains("nop intentic-attention"))
            .expect("the attention key is bound");
        assert!(line.starts_with(
            "bindsym --to-code --inhibited --locked Ctrl+Mod1+Delete nop intentic-attention;"
        ));
        let command = line.split_once("Ctrl+Mod1+Delete ").unwrap().1;
        assert!(attention_binding(&json!({"binding":{"command":command}})));
        assert!(attention_binding(
            &json!({"binding":{"command":"nop intentic-attention"}})
        ));
        assert!(!attention_binding(
            &json!({"binding":{"command":"nop intentic-attention-other"}})
        ));
        assert!(!attention_binding(
            &json!({"binding":{"command":"exec nop intentic-attention"}})
        ));
        assert_eq!(binding(&json!({"binding":{"command":command}})), None);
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
        // Docked, its windows are left where they are, tiled or floating.
        let docked = Roster {
            docked: Some("box-a".into()),
            ..roster()
        };
        assert_eq!(
            tree_commands(
                &tree,
                &docked,
                &json!([{"slug":"work","platformId":"box-a"}])
            ),
            Vec::<String>::new()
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

    #[test]
    fn super_i_is_the_system_settings_and_the_session_binds_it() {
        let pressed = json!({"binding":{"command":"nop intentic-settings"}});
        assert!(settings_binding(&pressed));
        assert!(!desktop_binding(&pressed));
        assert_eq!(binding(&pressed), None);
        assert!(!settings_binding(
            &json!({"binding":{"command":"nop intentic-settings-other"}})
        ));
        let config = include_str!(
            "../../../../../_hosts/os-image/desktop/rootfs/usr/share/intentic-os/sway/config"
        );
        assert!(config.contains("bindsym --to-code Mod4+i nop intentic-settings\n"));
    }

    /// The editor reads this address as the desktop (the web's features/home/osDesktop.test.ts holds the same string).
    #[test]
    fn the_desktop_is_homes_address_marked_as_the_desktop() {
        assert_eq!(DESKTOP_PATH, "/home?desktop=1");
    }

    /// The link card is found by this process and its own title, exactly, and comes to the Space named as a value.
    #[test]
    fn the_link_card_comes_to_the_space_on_screen() {
        assert_eq!(
            card_here_command(41, "Link", "1:My work"),
            "[pid=41 title=\"^Link$\"] move container to workspace \"1:My work\"; [pid=41 title=\"^Link$\"] focus"
        );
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
