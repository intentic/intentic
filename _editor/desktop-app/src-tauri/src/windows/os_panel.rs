/* THE SYSTEM BAR'S PANELS (2026-12-06): what a press on one of the bar's signs (network, sound, battery, the update
 * waiting) opens on Intentic OS's screen, a small card hanging under the sign, where it used to take the screen to This
 * computer's whole page at that card. The owner: "managing wired network or sound in the top-right corner should not
 * open a full-screen view; a neat overlay".
 *
 * The page that draws the bar is remote content with no IPC (shell/status.rs), so it cannot run a setting itself. The
 * panel is a window of the app's own bundle (index.html, told `window.__INTENTIC_OS_PANEL__`), which has the `os_*`
 * commands (os.rs, os_settings.rs) through IPC, as the quit card and the file picker's card are (close.rs,
 * picker_card.rs): off the taskbar, owned by the frame so sway floats it, transparent round a card that draws its own
 * shadow. The bar asks for it by link (`intentic://shell?panel=sound&x=…&y=…&w=…`, setup_link.rs `ShellTarget::Panel`):
 * `x` the sign's middle and `y` the bar's bottom edge, in the page's CSS pixels, which are the Space's own.
 *
 * Kept, not rebuilt for each press, so a press shows it at once: hidden in sway's scratchpad, and shown and placed in one
 * IPC message, which sway applies as one transaction, so it never shows anywhere but under its sign. A press is a
 * handshake with its page: the app hands the page the panel (`desktop://os-panel`, with the system's last reading),
 * the page draws it, fits the window to it (`fit_to_content`) and says `os_panel_ready`; only then is it shown. The
 * first press builds the window: mapped empty (its page draws nothing until it is handed a panel), then put in the
 * scratchpad, then handed the panel once its page says it listens (`os_panel_hello`).
 *
 * It closes on Escape or a press in its own transparent margin (`os_panel_close`), when it loses the keyboard (a click
 * anywhere else, a Space switch), and on the same link again. A press on the open panel's own sign takes the keyboard
 * first, closing it, and then its link arrives: that link is swallowed ([`TOGGLE_GRACE`]), so the second press closes
 * the panel rather than opening it again. The bar's pages are told which panel is up (`intentic-os-panel`), so the bar
 * can light its sign. Kiosk mode on Linux only ([`here`]): nothing anywhere else draws that bar. */

use super::bounds::{whole_pixels, window_work_area, work_area, CARD_GUTTER};
use super::close::{card_background, own_shadow, owned_by};
use super::mode::{face_init_script, settle_background};
use super::scripts::{launch_id_script, BROWSER_ARGS};
use super::shown_face;
use crate::setup_link::{DeviceCard, OsPanel, PanelAnchor, ShellTarget};
use serde::Serialize;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Webview, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

/// The panel's window: a card like the quit card (close.rs `CONFIRM_CLOSE`), and not a face.
pub const OS_PANEL: &str = "os-panel";

/// The window's own title, which nothing draws but sway reads: never the frame's "Intentic", since the kiosk shell finds
/// the frame by its title (shell/spaces.rs `app_node`) and would take the panel for it.
const PANEL_TITLE: &str = "Intentic panel";

/// The event the panel's page hears what to draw on: the panel and the system's last reading, or null for none.
const PAGE_EVENT: &str = "desktop://os-panel";

/// The card's width, in CSS pixels. The window is that and its gutter left and right ([`window_width`]).
const CARD_WIDTH: f64 = 360.0;

/// The window's height before its page has fitted it: about the shortest panel's.
const OPENING_HEIGHT: f64 = 240.0;

/// The least a fitted panel is: a card's header and a row.
const LEAST_HEIGHT: f64 = 120.0;

/// How far inside the page's edges the card stays, however near an edge its sign is; and the room left under it at the
/// bottom of the screen.
const EDGE: f64 = 8.0;

/// How soon after the panel lost the keyboard a press for the same panel is the press that took it: the bar's sign
/// pressed again while its panel is up closes it, rather than open it again.
const TOGGLE_GRACE: Duration = Duration::from_millis(400);

/// Whether the bar's panels are drawn: Intentic OS's screen, in kiosk mode, the only place their bar is.
pub fn here() -> bool {
    cfg!(target_os = "linux") && crate::os::kiosk()
}

/* WHERE IT HANGS. */

/// The window's width: the card, and the gutter for its shadow on either side.
fn window_width() -> f64 {
    CARD_WIDTH + 2.0 * CARD_GUTTER
}

/// The card's left edge: centred under the sign, and at least [`EDGE`] inside the page on either side; on a page too
/// narrow for both, at the left one. Pure.
fn card_left(anchor: PanelAnchor) -> f64 {
    let centred = anchor.x - CARD_WIDTH / 2.0;
    centred.min(anchor.width - EDGE - CARD_WIDTH).max(EDGE)
}

/// Where the window's top-left goes, in whole pixels of the Space: its gutter left of the card, and its top on the bar's
/// bottom edge, with no gutter over the card, so its transparent margin never covers the bar's signs (the page leaves its
/// own gap). Pure.
fn window_at(anchor: PanelAnchor) -> (i32, i32) {
    (
        (card_left(anchor) - CARD_GUTTER).round() as i32,
        anchor.y.round() as i32,
    )
}

/// The window's height for a page that measured `content`: no less than a card's worth, and no lower than the screen
/// leaves under the bar, less [`EDGE`]. `top` is where the window's top is; `screen` the screen's height, when known.
/// Pure.
fn panel_height(content: f64, top: f64, screen: Option<f64>) -> f64 {
    let wanted = content.max(LEAST_HEIGHT);
    match screen {
        Some(screen) => wanted.min((screen - top - EDGE).max(LEAST_HEIGHT)),
        None => wanted,
    }
}

/* WHAT IS UP, AND WHAT A PRESS DOES TO IT. */

/// A panel asked for, and where.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Asked {
    panel: OsPanel,
    anchor: PanelAnchor,
}

/// The panel's whole state: one window, one panel at a time. Pure; the window follows what it says.
#[derive(Debug, Default)]
struct Panels {
    /// The panel on screen.
    up: Option<Asked>,
    /// The panel asked for and not yet shown: its page is drawing it.
    asked: Option<Asked>,
    /// Whether `asked` has been handed to the page.
    handed: bool,
    /// Whether the page listens (`os_panel_hello`).
    heard: bool,
    /// Whether the window is where nobody sees it, so its page may draw a panel into it unseen: in sway's scratchpad, or
    /// hidden. A window just built is mapped where sway puts it until it is moved there.
    parked: bool,
    /// Whether the window has had the keyboard since it was last shown: only then is losing it a close.
    focused: bool,
    /// The panel that last closed by losing the keyboard, and when ([`TOGGLE_GRACE`]).
    blurred: Option<(OsPanel, Instant)>,
}

/// What a press does ([`Panels::request`]).
#[derive(Debug, Clone, Copy, PartialEq)]
enum Press {
    /// Its panel is up: it closes.
    Close,
    /// It is the press that just closed its panel by taking the keyboard: nothing more.
    Swallowed,
    /// Its panel is on its way already: it hangs where this press says.
    Waiting,
    /// Its panel is asked for, the one up (`replacing`) closed first.
    Open { replacing: Option<OsPanel> },
}

impl Panels {
    fn request(&mut self, asked: Asked, now: Instant) -> Press {
        if self.up.is_some_and(|up| up.panel == asked.panel) {
            return Press::Close;
        }
        if let Some((panel, at)) = self.blurred.take() {
            if panel == asked.panel && now.saturating_duration_since(at) < TOGGLE_GRACE {
                return Press::Swallowed;
            }
        }
        if let Some(waiting) = self
            .asked
            .as_mut()
            .filter(|waiting| waiting.panel == asked.panel)
        {
            waiting.anchor = asked.anchor;
            return Press::Waiting;
        }
        let replacing = self.close();
        self.asked = Some(asked);
        self.handed = false;
        Press::Open { replacing }
    }

    /// The panel to hand the page now: the one asked, once, when the page listens and the window is out of sight.
    fn due(&mut self) -> Option<OsPanel> {
        if !self.heard || !self.parked || self.handed {
            return None;
        }
        let panel = self.asked?.panel;
        self.handed = true;
        Some(panel)
    }

    /// The page has drawn what it was handed: the panel it was is up now, where it was asked.
    fn ready(&mut self) -> Option<Asked> {
        if !self.handed {
            return None;
        }
        let asked = self.asked.take()?;
        self.handed = false;
        self.up = Some(asked);
        self.parked = false;
        self.focused = false;
        Some(asked)
    }

    /// Nothing up and nothing asked: the panel that was up, which the window then hides.
    fn close(&mut self) -> Option<OsPanel> {
        self.asked = None;
        self.handed = false;
        let up = self.up.take()?;
        self.parked = true;
        Some(up.panel)
    }

    fn focus(&mut self) {
        if self.up.is_some() {
            self.focused = true;
        }
    }

    /// The window lost the keyboard: the panel that closes with it, if one was up and had it.
    fn blur(&mut self, now: Instant) -> Option<OsPanel> {
        if !std::mem::replace(&mut self.focused, false) {
            return None;
        }
        let panel = self.close()?;
        self.blurred = Some((panel, now));
        Some(panel)
    }
}

static PANELS: Mutex<Panels> = Mutex::new(Panels {
    up: None,
    asked: None,
    handed: false,
    heard: false,
    parked: false,
    focused: false,
    blurred: None,
});

fn panels() -> MutexGuard<'static, Panels> {
    PANELS.lock().unwrap_or_else(PoisonError::into_inner)
}

/* THE WINDOW. */

/// What the page is handed: the panel to draw, and the system's last reading as the bar has it, or null for both.
#[derive(Debug, Clone, Serialize)]
struct Handed {
    panel: Option<OsPanel>,
    status: Option<crate::shell::status::OsStatus>,
}

fn hand(app: &AppHandle, panel: Option<OsPanel>) {
    let handed = Handed {
        panel,
        status: panel.and_then(|_| crate::shell::status::last()),
    };
    let _ = app.emit_to(OS_PANEL, PAGE_EVENT, handed);
}

/// Hand the page the panel asked, when it may draw it now.
fn hand_if_due(app: &AppHandle) {
    let due = panels().due();
    if let Some(panel) = due {
        hand(app, Some(panel));
    }
}

/// The bar's link, from any thread (shell/spaces.rs): the window's work is the main thread's.
pub fn requested(app: &AppHandle, panel: OsPanel, anchor: PanelAnchor) {
    if !here() {
        eprintln!(
            "intentic: the system bar's {} panel opens on Intentic OS's screen only",
            panel.word()
        );
        return;
    }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || request(&handle, Asked { panel, anchor }));
}

fn request(app: &AppHandle, asked: Asked) {
    let press = panels().request(asked, Instant::now());
    match press {
        Press::Close => {
            let panel = panels().close();
            closed(app, panel, true);
        }
        Press::Swallowed | Press::Waiting => {}
        Press::Open { replacing } => {
            if replacing.is_some() {
                closed(app, replacing, false);
            }
            if app.get_webview_window(OS_PANEL).is_none() {
                if let Err(error) = build(app) {
                    eprintln!("intentic: the system bar's panel could not be drawn: {error}");
                    panels().close();
                    return;
                }
            }
            hand_if_due(app);
        }
    }
}

/// `panel` has just closed (or nothing was up): the window hides, the bar's pages hear none is up, and the page is
/// handed nothing, so it draws nothing the next show could flash.
fn closed(app: &AppHandle, panel: Option<OsPanel>, tell_page: bool) {
    if panel.is_some() {
        if let Some(window) = app.get_webview_window(OS_PANEL) {
            hide(&window);
        }
        crate::shell::status::tell_panel(app, None);
    }
    if panel.is_some() || tell_page {
        hand(app, None);
    }
}

/// Close the panel, whatever is up or on its way.
fn close(app: &AppHandle) {
    let had_asked = panels().asked.is_some();
    let panel = panels().close();
    closed(app, panel, had_asked);
}

/// Built on the first press, and kept. Under sway it is mapped at once, empty, and moved to the scratchpad as soon as
/// sway has it ([`sway::park`]); without sway it is built hidden.
fn build(app: &AppHandle) -> Result<(), String> {
    let mode = app.state::<crate::state::AppState>().ui_mode();
    // Owned by the frame, so sway floats it: a window of its own that nothing owned would be tiled beside the app.
    let parent = shown_face(app)
        .ok_or_else(|| "there is no window of the app on screen for it to hang from".to_string())?;
    let swayed = sway::here();
    let builder = WebviewWindowBuilder::new(app, OS_PANEL, WebviewUrl::App("index.html".into()))
        .title(PANEL_TITLE)
        .inner_size(window_width(), OPENING_HEIGHT)
        // A card, as the quit card is (close.rs `show_card` says why each of these). Resizable as far as GTK knows, so
        // `fit_to_content` can size it (GTK pins a window that is not to its child's size); nothing on this screen lets
        // a person drag its edges, since sway draws it no border and the session binds no floating modifier.
        .decorations(false)
        .shadow(true)
        .maximizable(false)
        .minimizable(false)
        .skip_taskbar(true)
        .background_color(card_background(mode))
        .transparent(own_shadow())
        .initialization_script(launch_id_script())
        .initialization_script(face_init_script(mode))
        .initialization_script(if own_shadow() {
            "window.__INTENTIC_CARD_SHADOW__ = true;"
        } else {
            ""
        })
        .initialization_script("window.__INTENTIC_OS_PANEL__ = true;")
        .additional_browser_args(BROWSER_ARGS)
        .visible(swayed);
    let builder = owned_by(builder, &parent)
        .map_err(|error| format!("it could not be owned by the app's window: {error}"))?;
    {
        let mut panels = panels();
        panels.heard = false;
        panels.parked = !swayed;
        panels.focused = false;
    }
    let window = builder.build().map_err(|error| error.to_string())?;
    let handle = app.clone();
    window.on_window_event(move |event| match event {
        tauri::WindowEvent::Focused(true) => panels().focus(),
        tauri::WindowEvent::Focused(false) => {
            let panel = panels().blur(Instant::now());
            if panel.is_some() {
                closed(&handle, panel, false);
            }
        }
        tauri::WindowEvent::Destroyed => {
            let was_up = std::mem::take(&mut *panels()).up.is_some();
            sway::forget();
            if was_up {
                sway::follow_pointer_again();
                crate::shell::status::tell_panel(&handle, None);
            }
        }
        _ => {}
    });
    if !own_shadow() {
        settle_background(&window.as_ref().window(), mode);
    }
    if swayed {
        sway::park(app);
    }
    Ok(())
}

/// Show the window at `at`, in one go under sway, through Tauri without it.
fn show(window: &WebviewWindow, at: (i32, i32)) {
    if sway::show(at) {
        return;
    }
    let _ = window.set_position(LogicalPosition::new(f64::from(at.0), f64::from(at.1)));
    let _ = window.show();
    let _ = window.set_focus();
}

fn hide(window: &WebviewWindow) {
    if sway::hide() {
        return;
    }
    let _ = window.hide();
}

/// The page says how tall it is (bounds.rs `fit_to_content`): the window follows, as wide as ever, its top-left where
/// it is, so the card grows down from the bar. The height is the whole window's, as the page measures its document.
pub(super) fn fit(app: &AppHandle, window: &WebviewWindow, content_height: f64) {
    if !content_height.is_finite() {
        return;
    }
    let top = {
        let panels = panels();
        panels
            .asked
            .or(panels.up)
            .map_or(0.0, |asked| asked.anchor.y)
    };
    let screen = window_work_area(window)
        .or_else(|| work_area(app))
        .map(|area| area.size.1);
    let size = LogicalSize::new(window_width(), panel_height(content_height, top, screen));
    let _ = window.set_size(whole_pixels(size, window.scale_factor().unwrap_or(1.0)));
}

/* THE PAGE'S COMMANDS, granted to the panel alone (capabilities/os-panel.json), and refused to any other webview. */

/// The page listens: it is handed the panel asked, or the one up (a page that loaded again draws it again).
#[tauri::command]
pub fn os_panel_hello(webview: Webview) {
    if webview.label() != OS_PANEL {
        return;
    }
    let app = webview.app_handle();
    let again = {
        let mut panels = panels();
        panels.heard = true;
        panels.handed = false;
        panels.up.filter(|_| panels.asked.is_none())
    };
    match again {
        Some(up) => hand(app, Some(up.panel)),
        None => hand_if_due(app),
    }
}

/// The page has drawn the panel it was handed and fitted the window to it: it shows, under its sign.
#[tauri::command]
pub fn os_panel_ready(webview: Webview) {
    if webview.label() != OS_PANEL {
        return;
    }
    let app = webview.app_handle();
    let Some(asked) = panels().ready() else {
        return;
    };
    let Some(window) = app.get_webview_window(OS_PANEL) else {
        panels().close();
        return;
    };
    show(&window, window_at(asked.anchor));
    crate::shell::status::tell_panel(app, Some(asked.panel));
}

/// Escape, or a press in the page's own transparent margin.
#[tauri::command]
pub fn os_panel_close(webview: Webview) {
    if webview.label() != OS_PANEL {
        return;
    }
    close(webview.app_handle());
}

/// "Settings" on a panel: the panel closes and This computer opens at its card (`system`, `network`, `sound`, `screen`)
/// or at none, as the bar's sign did before it had a panel (`ShellTarget::Device`).
#[tauri::command]
pub fn os_panel_settings(webview: Webview, card: Option<String>) -> Result<(), String> {
    if webview.label() != OS_PANEL {
        return Ok(());
    }
    let card = match card.as_deref() {
        Some(word) => {
            Some(DeviceCard::of(word).ok_or_else(|| format!("This device has no card {word:?}"))?)
        }
        None => None,
    };
    let app = webview.app_handle();
    close(app);
    crate::shell::open(app, ShellTarget::Device { card });
    Ok(())
}

/* SWAY: the window hidden in its scratchpad and shown from it, found by its node's id. */

#[cfg(target_os = "linux")]
mod sway {
    use super::{hand_if_due, panels, PANEL_TITLE};
    use serde_json::Value;
    use std::sync::{Mutex, PoisonError};
    use std::time::Duration;
    use tauri::AppHandle;

    /// How long a window just built is looked for in sway's tree, and how often.
    const MAP_TRIES: u32 = 60;
    const MAP_TICK: Duration = Duration::from_millis(50);

    /// What `focus_follows_mouse` is on this screen, put back when the panel closes: sway's own default, which the
    /// session's config leaves as it is (a test reads it). While the panel is up, the pointer passing over the bar does
    /// not take the keyboard from it, which would close it: only a click does.
    const FOLLOWS: &str = "yes";

    /// The panel's node, once found: sway's id for the window, for as long as the window lives.
    static NODE: Mutex<Option<i64>> = Mutex::new(None);

    pub(super) fn here() -> bool {
        std::env::var_os("SWAYSOCK").is_some()
    }

    pub(super) fn forget() {
        *NODE.lock().unwrap_or_else(PoisonError::into_inner) = None;
    }

    /// The panel's node in sway's tree (`tree`): this process's floating window titled [`PANEL_TITLE`], on a Space or in
    /// the scratchpad. Floating, so never the frame, which is tiled whatever its title says. Pure.
    pub(super) fn node_in(tree: &Value, pid: u32) -> Option<i64> {
        intentic_sway_ipc::windows(tree).into_iter().find(|node| {
            node["type"] == "floating_con"
                && node["pid"].as_u64() == Some(u64::from(pid))
                && node["name"].as_str() == Some(PANEL_TITLE)
        })?["id"]
            .as_i64()
    }

    fn node() -> Option<i64> {
        let mut known = NODE.lock().unwrap_or_else(PoisonError::into_inner);
        if known.is_none() {
            let tree = crate::shell::sway_tree().ok()?;
            *known = node_in(&tree, std::process::id());
        }
        *known
    }

    /// Show the panel's node at `at` and give it the keyboard, in one message: sway takes it out of the scratchpad and
    /// places it in one transaction, so it is never on screen anywhere else. Moved to the scratchpad first, which is
    /// nothing for a node there already and parks one that is not, so the show always shows. Pure.
    pub(super) fn show_command(node: i64, at: (i32, i32)) -> String {
        format!(
            "[con_id={node}] move scratchpad, scratchpad show, move position {} px {} px, focus",
            at.0, at.1
        )
    }

    /// Hide the panel's node: back in the scratchpad, nothing if it is there already. Pure.
    pub(super) fn hide_command(node: i64) -> String {
        format!("[con_id={node}] move scratchpad")
    }

    /// Run `command` on the panel's node, looked for again once when sway no longer knows the one kept. Whether sway
    /// ran it.
    fn on_node(command: impl Fn(i64) -> String) -> bool {
        for _ in 0..2 {
            let Some(node) = node() else {
                return false;
            };
            if crate::shell::sway_command(&command(node)).is_ok() {
                return true;
            }
            forget();
        }
        false
    }

    pub(super) fn show(at: (i32, i32)) -> bool {
        if !here() || !on_node(|node| show_command(node, at)) {
            return false;
        }
        // On its own: a session that refused it would refuse the show with it.
        let _ = crate::shell::sway_command("focus_follows_mouse no");
        true
    }

    pub(super) fn hide() -> bool {
        if !here() || !on_node(hide_command) {
            return false;
        }
        follow_pointer_again();
        true
    }

    /// The keyboard follows the pointer again, as it does on this screen while no panel is up.
    pub(super) fn follow_pointer_again() {
        if here() {
            let _ = crate::shell::sway_command(&format!("focus_follows_mouse {FOLLOWS}"));
        }
    }

    /// The window just built, mapped empty where sway put it: moved to the scratchpad once sway has it, and then handed
    /// the panel asked, which its page may draw there unseen. Off the main thread, which maps it.
    pub(super) fn park(app: &AppHandle) {
        let app = app.clone();
        std::thread::spawn(move || {
            let mut parked = false;
            // allow(product-polling): bounded wait for sway to map a window just built (MAP_TRIES ticks, once per panel); sway's window event is on the shell's IPC socket (shell/ipc.rs), not reachable from here yet
            for _ in 0..MAP_TRIES {
                if on_node(hide_command) {
                    parked = true;
                    break;
                }
                std::thread::sleep(MAP_TICK);
            }
            if !parked {
                eprintln!(
                    "intentic: sway never showed the system bar's panel; it is shown without sway's help"
                );
            }
            panels().parked = true;
            hand_if_due(&app);
        });
    }
}

#[cfg(not(target_os = "linux"))]
mod sway {
    pub(super) fn here() -> bool {
        false
    }
    pub(super) fn forget() {}
    pub(super) fn show(_at: (i32, i32)) -> bool {
        false
    }
    pub(super) fn hide() -> bool {
        false
    }
    pub(super) fn follow_pointer_again() {}
    pub(super) fn park(_app: &tauri::AppHandle) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(x: f64, width: f64) -> PanelAnchor {
        PanelAnchor { x, y: 36.0, width }
    }

    fn asked(panel: OsPanel) -> Asked {
        Asked {
            panel,
            anchor: at(1700.0, 1920.0),
        }
    }

    /// The card hangs centred under its sign, and stays [`EDGE`] inside the page by a sign near either edge.
    #[test]
    fn the_card_hangs_under_its_sign_and_inside_the_page() {
        assert_eq!(card_left(at(1000.0, 1920.0)), 1000.0 - CARD_WIDTH / 2.0);
        // The rightmost sign: pulled in to end EDGE short of the page's right edge.
        assert_eq!(card_left(at(1900.0, 1920.0)), 1920.0 - EDGE - CARD_WIDTH);
        assert_eq!(card_left(at(0.0, 1920.0)), EDGE);
        // A page narrower than the card: its left edge wins.
        assert_eq!(card_left(at(100.0, 300.0)), EDGE);
        assert_eq!(card_left(at(100.0, 0.0)), EDGE);
    }

    /// The window is the card with its gutter left and right, its top on the bar's bottom edge with none over it.
    #[test]
    fn the_window_wears_its_gutter_beside_the_card_and_none_over_it() {
        assert_eq!(window_width(), CARD_WIDTH + 2.0 * CARD_GUTTER);
        let anchor = PanelAnchor {
            x: 1000.4,
            y: 35.6,
            width: 1920.0,
        };
        assert_eq!(
            window_at(anchor),
            ((1000.4 - CARD_WIDTH / 2.0 - CARD_GUTTER).round() as i32, 36)
        );
        // By the left edge the gutter hangs off the screen, where it is only transparent.
        assert_eq!(window_at(at(0.0, 1920.0)).0, (EDGE - CARD_GUTTER) as i32);
    }

    /// As tall as its page, never shorter than a card, never past the screen's bottom.
    #[test]
    fn the_panel_is_as_tall_as_its_page_and_no_lower_than_the_screen() {
        assert_eq!(panel_height(300.0, 36.0, Some(1080.0)), 300.0);
        assert_eq!(panel_height(10.0, 36.0, Some(1080.0)), LEAST_HEIGHT);
        assert_eq!(
            panel_height(2000.0, 36.0, Some(1080.0)),
            1080.0 - 36.0 - EDGE
        );
        assert_eq!(panel_height(2000.0, 36.0, None), 2000.0);
        assert_eq!(panel_height(2000.0, 900.0, Some(800.0)), LEAST_HEIGHT);
    }

    /// A press shows its panel only once the page listens, the window is out of sight, and the page drew it.
    #[test]
    fn a_panel_shows_once_its_page_has_drawn_it_out_of_sight() {
        let now = Instant::now();
        let mut panels = Panels::default();
        assert_eq!(
            panels.request(asked(OsPanel::Sound), now),
            Press::Open { replacing: None }
        );
        // A window just built: neither listening nor parked yet.
        assert_eq!(panels.due(), None);
        panels.heard = true;
        assert_eq!(panels.due(), None);
        panels.parked = true;
        assert_eq!(panels.due(), Some(OsPanel::Sound));
        // Handed once.
        assert_eq!(panels.due(), None);
        assert_eq!(panels.ready(), Some(asked(OsPanel::Sound)));
        assert_eq!(panels.up, Some(asked(OsPanel::Sound)));
        assert!(!panels.parked);
        // A second ready, from a page that drew again, shows nothing more.
        assert_eq!(panels.ready(), None);
        // Nothing handed, nothing ready.
        let mut fresh = Panels::default();
        assert_eq!(fresh.ready(), None);
    }

    /// The same press again closes it; a press of another sign closes it and asks for that one.
    #[test]
    fn the_same_link_closes_it_and_another_replaces_it() {
        let now = Instant::now();
        let mut panels = Panels {
            heard: true,
            parked: true,
            ..Panels::default()
        };
        panels.request(asked(OsPanel::Sound), now);
        panels.due();
        panels.ready();
        assert_eq!(panels.request(asked(OsPanel::Sound), now), Press::Close);
        assert_eq!(panels.close(), Some(OsPanel::Sound));
        assert!(panels.parked);

        panels.request(asked(OsPanel::Sound), now);
        panels.due();
        panels.ready();
        assert_eq!(
            panels.request(asked(OsPanel::Network), now),
            Press::Open {
                replacing: Some(OsPanel::Sound)
            }
        );
        assert_eq!(panels.up, None);
        assert_eq!(panels.due(), Some(OsPanel::Network));
    }

    /// The sign of the open panel pressed: the click takes the keyboard, closing it, and its link that follows is
    /// swallowed; later, or for another sign, a press opens as ever.
    #[test]
    fn a_second_press_on_its_sign_closes_the_panel() {
        let now = Instant::now();
        let mut panels = Panels {
            heard: true,
            parked: true,
            ..Panels::default()
        };
        panels.request(asked(OsPanel::Sound), now);
        panels.due();
        panels.ready();
        // Not closed by losing a keyboard it never had (the window's own shuffle on the way up).
        assert_eq!(panels.blur(now), None);
        assert!(panels.up.is_some());
        panels.focus();
        assert_eq!(panels.blur(now), Some(OsPanel::Sound));
        assert_eq!(panels.up, None);
        assert_eq!(
            panels.request(asked(OsPanel::Sound), now + Duration::from_millis(120)),
            Press::Swallowed
        );
        // Swallowed once: the next press opens it.
        assert_eq!(
            panels.request(asked(OsPanel::Sound), now + Duration::from_millis(200)),
            Press::Open { replacing: None }
        );

        let mut panels = Panels {
            up: Some(asked(OsPanel::Sound)),
            ..Panels::default()
        };
        panels.focus();
        panels.blur(now);
        assert_eq!(
            panels.request(asked(OsPanel::Sound), now + TOGGLE_GRACE),
            Press::Open { replacing: None }
        );

        let mut panels = Panels {
            up: Some(asked(OsPanel::Sound)),
            ..Panels::default()
        };
        panels.focus();
        panels.blur(now);
        assert_eq!(
            panels.request(asked(OsPanel::Network), now + Duration::from_millis(50)),
            Press::Open { replacing: None }
        );
    }

    /// A press for the panel already on its way moves where it will hang, and is not handed again.
    #[test]
    fn a_press_for_the_panel_on_its_way_moves_it() {
        let now = Instant::now();
        let mut panels = Panels {
            heard: true,
            parked: true,
            ..Panels::default()
        };
        panels.request(asked(OsPanel::Power), now);
        assert_eq!(panels.due(), Some(OsPanel::Power));
        let moved = Asked {
            panel: OsPanel::Power,
            anchor: at(1200.0, 1920.0),
        };
        assert_eq!(panels.request(moved, now), Press::Waiting);
        assert_eq!(panels.due(), None);
        assert_eq!(panels.ready(), Some(moved));
    }

    /// What the page reads (the desktop app's os panel): the panel's word and the reading, or null for both.
    #[test]
    fn the_page_is_handed_the_panel_and_the_reading() {
        assert_eq!(
            serde_json::to_value(Handed {
                panel: Some(OsPanel::Update),
                status: None
            })
            .unwrap(),
            serde_json::json!({"panel": "update", "status": null})
        );
        assert_eq!(
            serde_json::to_value(Handed {
                panel: None,
                status: None
            })
            .unwrap(),
            serde_json::json!({"panel": null, "status": null})
        );
    }

    /// Never "Intentic", the frame's title, which the kiosk shell finds the frame by.
    #[test]
    fn the_panel_is_never_titled_as_the_frame() {
        assert_ne!(PANEL_TITLE, "Intentic");
    }

    #[cfg(target_os = "linux")]
    mod on_sway {
        use super::super::sway::{hide_command, node_in, show_command};
        use serde_json::json;

        /// Found as this process's floating window by its title, on a Space or in the scratchpad; never the frame,
        /// tiled, whatever its title, nor another program's window.
        #[test]
        fn the_panel_is_this_processs_floating_window_of_its_title() {
            let tree = json!({"nodes": [
                {"type": "output", "name": "__i3", "nodes": [{"type": "workspace", "name": "__i3_scratch",
                    "floating_nodes": [{"type": "floating_con", "id": 9, "pid": 41, "name": "Intentic panel"}]}]},
                {"type": "output", "nodes": [{"type": "workspace", "name": "1:Work",
                    "nodes": [{"type": "con", "id": 4, "pid": 41, "name": "Intentic panel"}],
                    "floating_nodes": [{"type": "floating_con", "id": 7, "pid": 99, "name": "Intentic panel"}]}]}
            ]});
            assert_eq!(node_in(&tree, 41), Some(9));
            assert_eq!(node_in(&tree, 99), Some(7));
            assert_eq!(node_in(&tree, 5), None);
            let tiled_only =
                json!({"nodes": [{"type": "con", "id": 4, "pid": 41, "name": "Intentic panel"}]});
            assert_eq!(node_in(&tiled_only, 41), None);
        }

        /// Out of the scratchpad and onto its place in one message, the keyboard with it; and back.
        #[test]
        fn the_panel_shows_where_it_hangs_in_one_message() {
            assert_eq!(
                show_command(9, (-16, 36)),
                "[con_id=9] move scratchpad, scratchpad show, move position -16 px 36 px, focus"
            );
            assert_eq!(hide_command(9), "[con_id=9] move scratchpad");
        }

        /// What the panel puts back when it closes is the session's own: its config leaves sway's default alone.
        #[test]
        fn the_session_leaves_focus_following_the_pointer_at_sways_default() {
            let config = include_str!(
                "../../../../../_hosts/os-image/desktop/rootfs/usr/share/intentic-os/sway/config"
            );
            assert!(!config.contains("focus_follows_mouse"));
        }
    }
}
