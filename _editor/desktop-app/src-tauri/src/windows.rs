use self::bounds::{take_frame, window_on_screen};
use self::chrome::{
    arm_frame_fallback, fit_decorations, screen_drawn_within, screen_follows, screen_is_drawn,
};
use self::hosted::{app_origin, page_webview, watch_leaving};
use self::present::Press;
use self::scripts::open_in_place;
use self::warmth::WARM;
use crate::setup_link::SettingsSection;
use crate::state::{AppState, Face, Opening};
use std::time::Duration;
use tauri::{AppHandle, LogicalSize, Manager, Url, Webview, Window};

pub(crate) mod ask_card;
pub(crate) mod bounds;
pub(crate) mod chrome;
pub(crate) mod close;
#[cfg(target_os = "linux")]
pub(crate) mod glass;
pub(crate) mod hosted;
pub(crate) mod link_card;
pub(crate) mod links;
pub(crate) mod local_pages;
pub(crate) mod mode;
pub(crate) mod picker_card;
pub(crate) mod prefs;
pub(crate) mod present;
pub(crate) mod quit;
pub(crate) mod quit_card;
#[cfg(windows)]
pub(crate) mod rebuild;
pub(crate) mod scripts;
pub(crate) mod setup;
pub(crate) mod system_settings;
#[cfg(target_os = "linux")]
pub(crate) mod toolkit;
pub(crate) mod unsaved;
pub(crate) mod warmth;

pub(crate) use self::unsaved::is_local_window;

/* ONE WINDOW OF THE APP ON SCREEN — these two labels are two FACES of it, not two windows: the hosted workspace, and
the main local window (`HOME`), the editor's shell on a folder of this computer with This device beside it. They are two
webviews in the one window frame.rs builds, which shows one of them at a time (`swap_in`). A second window is one the
page asked for (a panel floated out, `FLOATING`) or one the reader did (a folder or a document opened on its own,
local.rs `FILES`). */
pub const WORKSPACE: &str = "workspace";

/// The main local window: where a first launch opens, and a launch with no sandbox to open (state.rs `opening`), and
/// what the launcher's card became (2026-09-30).
pub const HOME: &str = "home";

/// Draw the face `label` in the frame, the other stepping aside in the same turn (frame.rs `show`), with the platform's
/// title bar on the frame only while that face's page has none of its own ([`fit_decorations`]), and remember it as the
/// face the app is used through: only a reader's press draws a face (present.rs), so whatever it draws is the reader's
/// choice. The face, when there is one to draw.
fn swap_in(app: &AppHandle, label: &'static str, press: Press) -> Option<Webview> {
    let face = crate::frame::show(app, label, press)?;
    fit_decorations(app);
    app.state::<AppState>()
        .remember_last_face(if label == HOME {
            Face::Home
        } else {
            Face::Workspace
        });
    Some(face)
}

/// The longest a face is held back for its page to draw its first screen ([`when_drawn`]), from the press: then it is
/// drawn as it is. Not a guess at how long a page takes, which is anything from under a second to several on a cold
/// start (2026-11-29, rog: This computer's bar 691 ms after the press on one run and 2124 ms on the next, its screen
/// drawn a second after that), but how long a press may go unanswered when a page never says it. The same 8 s the app
/// gives a page to draw its bar before handing back the platform's frame (chrome.rs `CHROME_GRACE`); a page that draws no
/// bar, the app's offline page among them, is drawn at once (chrome.rs `screen_is_drawn`).
const FIRST_SCREEN_WAIT: Duration = Duration::from_secs(8);

/// How long a held-back face is given after its page says it is drawn, for the frames it has painted to reach the
/// screen: under the face on screen on Windows (frame.rs `underlay`). `drawn` goes after a painted frame, so two more
/// frames is margin; an older page's `ready` goes as the bar mounts, before the page has painted anything, so it is given
/// longer. The wait is once per face, and ends on the page's word (chrome.rs `screen_drawn_within`), not a look.
const DRAWN_GRACE: Duration = Duration::from_millis(32);
const BAR_GRACE: Duration = Duration::from_millis(150);

/// `draw` the face `label`, just added to the frame, once its page has drawn the screen it will be seen with. Swapped in
/// before that, the reader watches that screen being built in the other face's place: the window's flash on the first
/// switch between a sandbox and This computer. So while `replacing` (the frame on screen with the other face in it, or a
/// window the face takes the place of), it is held until its page says its first screen is drawn (chrome.rs
/// `screen_is_drawn`), for [`FIRST_SCREEN_WAIT`] at most; and a face the reader had drawn meanwhile (frame.rs `shows`)
/// stands, as does the face on screen when its page says the reader stayed on it (frame.rs `stay`). Not replacing anything
/// (a launch, the tray), it is drawn at once. Every press that draws a face goes through here, not only the one that built
/// it: a second press while the page is still coming waits with the first.
///
/// _(2026-11-11) Held until the page's bar was up. (2026-11-25) Held under the face on screen on Windows rather than
/// hidden (frame.rs `underlay`), on the reading that the black was a child window shown for the first time. Recorded at
/// 240 fps on Windows (2026-11-29), neither was it: the bar's `ready` goes as the page's root mounts, before its route's
/// shell, so the swap showed the page's bare background with the window's three buttons on it for 116 ms, then a rail
/// with no sandbox on it for 340 ms more. The page now says when its screen is drawn (the web's
/// lib/windows/firstScreenDrawn.ts)._
fn when_drawn(
    app: &AppHandle,
    label: &'static str,
    replacing: bool,
    draw: impl FnOnce(&AppHandle) + Send + 'static,
) {
    if !replacing || screen_is_drawn(label) {
        draw(app);
        return;
    }
    let shows = crate::frame::shows();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if screen_drawn_within(label, FIRST_SCREEN_WAIT).await {
            let grace = if screen_follows(label) {
                DRAWN_GRACE
            } else {
                BAR_GRACE
            };
            tokio::time::sleep(grace).await;
        }
        if crate::frame::shows() == shows {
            draw(&app);
        }
    });
}

/// Whether a face swapped in now would replace what the reader sees: another face of the frame's, or on Intentic OS's
/// screen the browser.
fn frame_in_use(app: &AppHandle) -> bool {
    crate::machine::kiosk() || (crate::frame::on_screen(app) && crate::frame::shown().is_some())
}

/// The page the reader is typing into, by label: the face the frame draws while the frame has the focus, or the page of
/// the window of its own that has it.
pub(crate) fn focused_page(app: &AppHandle) -> Option<String> {
    if crate::frame::frame(app).is_some_and(|frame| frame.is_focused().unwrap_or(false)) {
        return crate::frame::shown().map(str::to_string);
    }
    // Not `webview_windows`, here and below: one with a web page in it (browser.rs) is none of those.
    app.windows()
        .into_iter()
        .find(|(_, window)| window.is_focused().unwrap_or(false))
        .map(|(label, _)| label)
}

/// The window a dialog of the app's stands over: the frame while it is shown, whichever face it draws, and on Intentic
/// OS's screen the browser's in its turn, where it is one of Tauri's.
fn shown_face(app: &AppHandle) -> Option<Window> {
    if !crate::seams::screen().shows(HOME) {
        return crate::seams::browser().window(app);
    }
    crate::frame::frame(app).filter(|frame| frame.is_visible().unwrap_or(false))
}

/// The room a card of the app's has: that of `over`, the window it stands over, or with none that of the browser's window
/// where it is the screen.
fn room_over(app: &AppHandle, over: Option<&Window>) -> Option<LogicalSize<f64>> {
    match over {
        Some(over) => logical_size_of(over),
        None => crate::seams::browser().room(app),
    }
}

fn logical_size_of(window: &Window) -> Option<LogicalSize<f64>> {
    let size = window.inner_size().ok()?;
    let scale = window.scale_factor().ok()?;
    Some(size.to_logical(scale))
}

/// Open the workspace window, optionally at a path under the app origin rather than its root — which is how
/// the sign-in handoff lands (`/desktop-auth/complete?handoff=…`): the webview does an ordinary HTTP round
/// trip and the platform sets its session cookie on that origin, so no cookie is ever injected from Rust.
///
/// There is no user-agent override here any more. The archived version spoofed Safari on WebKitGTK because
/// Google refuses OAuth from an embedded webview — a workaround that only ever held until Google's next
/// heuristic. Sign-in now happens in the real browser (auth.rs), so nothing in this window ever talks to
/// Google and the webview can present itself honestly.
pub fn show_workspace_at(app: &AppHandle, press: Press, path: Option<&str>) {
    show_workspace_over(app, press, path, None);
}

/// The workspace opened by a press in `asked_in`, a local window's place chip (a sandbox, "Add a sandbox", the way to
/// agents) or its Settings: [`show_workspace_at`], in the place of the window that was pressed. The main window is the
/// workspace's other face and is swapped as always. A folder or document window (local.rs `FILES`) is a window of its
/// own, so the workspace takes ITS frame and the folder window goes ([`close_replaced`]): the reader sees the window they
/// pressed in change what it shows. _(2026-10-16) The workspace only ever took the main window's frame: a sandbox picked
/// in a window `intentic .` opened came up as a second window beside it, and the × of that one, answered "Quit", took
/// both down._
pub fn show_workspace_from(app: &AppHandle, press: Press, path: Option<&str>, asked_in: &Webview) {
    let replaced = is_folder_window(asked_in.label()).then(|| asked_in.window());
    show_workspace_over(app, press, path, replaced);
}

/// A folder or document window (local.rs `FILES`): a window of the app's own beside its one window of two faces. The
/// workspace opened from one takes its place (`show_workspace_from`), and while one is on screen a face's × closes that
/// face alone (`face_close`). The main window is already the workspace's other face, and a floating panel is a part of
/// the workspace's page.
fn is_folder_window(label: &str) -> bool {
    label.starts_with(crate::local::FILES)
}

/// Whether a folder or document window other than `except` is where the reader can see it. A spare is never on screen.
fn folder_window_on_screen(app: &AppHandle, except: Option<&str>) -> bool {
    app.windows().into_iter().any(|(label, window)| {
        is_folder_window(&label) && Some(label.as_str()) != except && window_on_screen(&window)
    })
}

/// The folder window the workspace has just taken the place of goes as its own × would close it: hidden first, so the
/// two are never on screen together, then closed, which revokes its folder (local.rs `window_closed`). Unsaved edits
/// hold the close as they hold any other (`close_turn`): the window comes back in front with its page's question.
fn close_replaced(window: Option<Window>) {
    let Some(window) = window else {
        return;
    };
    let _ = window.hide();
    let _ = window.close();
}

/// [`show_workspace_at`], in the place of `replaced` when it is given (`show_workspace_from`), else where the frame is.
fn show_workspace_over(
    app: &AppHandle,
    press: Press,
    path: Option<&str>,
    replaced: Option<Window>,
) {
    if crate::machine::kiosk() {
        // The person's sandboxes are pages of the browser there, and a window they are opened from stays.
        return crate::seams::browser().show(app, path);
    }
    let state = app.state::<AppState>();
    state.remember_workspace_seen();
    crate::tray::offer_workspace(app);
    let base = state.app_url();
    let origin = url::Url::parse(&base)
        .map(|url| url.origin().ascii_serialization())
        .unwrap_or_default();
    // A setup started here offers, once its sandbox is up, the subscriptions this computer is signed in to (found.rs).
    let found_path = path.map(|path| crate::found::with_found(app, path));
    let path = found_path.as_deref();
    let target = match path {
        Some(path) => format!("{}{path}", base.trim_end_matches('/')),
        None => base,
    };
    // A face already in the frame is told where to go; one added now loads there.
    let loaded = crate::frame::face(app, WORKSPACE);
    let face = match &loaded {
        Some(face) => face.clone(),
        None => {
            WARM.lock().unwrap().clear();
            let url: tauri::Url = target.parse().unwrap_or_else(|_| {
                crate::state::APP_URL
                    .parse()
                    .expect("static app url parses")
            });
            let Some(face) = build_workspace(app, url) else {
                return;
            };
            face
        }
    };
    if loaded.is_none() {
        // Just added: drawn once its page has drawn something, so the frame never shows its bare background between
        // the face on screen and this one ([`when_drawn`]).
        let replacing = frame_in_use(app) || replaced.is_some();
        when_drawn(app, WORKSPACE, replacing, move |app| {
            if let Some(frame) = crate::frame::frame(app) {
                take_frame(&frame, replaced.as_ref());
            }
            swap_in(app, WORKSPACE, press);
            close_replaced(replaced);
        });
        return;
    }
    // Told where to go before it is drawn, as This computer is (`show_home_at`), so the page starts on the sandbox pressed
    // while still out of sight. _(Until 2026-12-14 it was drawn first and told after: for the frames between, the reader
    // saw the workspace as they had left it, another sandbox lit, then its rail change under the pointer.)_
    if let Some(path) = path {
        tell_loaded_workspace(&face, &origin, path, &target);
    }
    // A face whose page is still coming (a press before the first one's page was drawn, a page loaded out of sight) waits
    // for it as the one just added does; one drawn already is drawn at once.
    let replacing = frame_in_use(app) || replaced.is_some();
    when_drawn(app, WORKSPACE, replacing, move |app| {
        if let Some(frame) = crate::frame::frame(app) {
            take_frame(&frame, replaced.as_ref());
        }
        swap_in(app, WORKSPACE, press);
        close_replaced(replaced);
    });
    // The workspace coming back is the cheapest evidence this machine is awake and being used, which the six-hourly
    // timer cannot see through a night of sleep (update.rs).
    crate::update::nudge(app);
}

/// The workspace's page, already loaded, told to go to `path` (`target` in full).
fn tell_loaded_workspace(face: &Webview, origin: &str, path: &str, target: &str) {
    // A page put up ahead of this open ([`warm_workspace`]) is at this very address already: told it again, it would
    // route again and could flash what it has drawn. Anywhere else, the page is going elsewhere, and what it said it
    // shows no longer holds.
    if !WARM.lock().unwrap().must_tell(path) {
        return;
    }
    // Told to the page already loaded, which routes there itself: a sandbox picked in a local window's switcher is a
    // switch, not a reload of the whole workspace (`open_in_place`).
    if let Err(error) = face.eval(open_in_place(origin, path, target)) {
        eprintln!("the workspace could not be told where to go ({error}); loading {target}");
        match target.parse() {
            Ok(url) => {
                let _ = face.navigate(url);
            }
            Err(error) => eprintln!("workspace path is not a url: {target} ({error})"),
        }
    }
}

pub fn show_workspace(app: &AppHandle, press: Press) {
    show_workspace_at(app, press, None);
}

/// Whether the workspace webview is currently showing the app's offline copy of the editor on this computer's sandboxes
/// (machine_face.rs).
pub fn workspace_is_machine_face(app: &AppHandle) -> bool {
    crate::frame::face(app, WORKSPACE)
        .and_then(|face| face.url().ok())
        .is_some_and(|url| crate::machine_face::is_face_page(&url))
}

/// Whether the workspace webview is absent or currently sitting on the app's offline page: no live hosted workspace to
/// disturb, so a local window's press on a sandbox can fall back to the machine face when the platform does not answer.
pub fn workspace_is_offline_or_absent(app: &AppHandle) -> bool {
    match crate::frame::face(app, WORKSPACE) {
        None => true,
        Some(face) => face
            .url()
            .ok()
            .is_some_and(|url| crate::offline::is_offline_page(&url)),
    }
}

/// The face (machine_face.rs), the app's own copy of the editor on this computer's sandboxes, in the workspace's place,
/// on `sandbox` when it names one by its key there: what the offline page's "Use this computer's sandboxes" does, asked
/// for by the hosted page itself (`intentic://machine-face`) or by Devices' Open while the workspace does not answer
/// (`local_sandbox_open`).
pub fn show_machine_face_from(
    app: &AppHandle,
    press: Press,
    sandbox: Option<&str>,
    asked_in: Option<&Webview>,
) {
    let path = crate::machine_face::sandbox_path_for(sandbox);
    show_machine_face_at(app, press, path.as_deref(), asked_in);
}

/// The face (machine_face.rs) in the workspace's place, routed to an in-app `path` (such as `/?sandbox=<key>` or
/// `/?sandbox=<key>&rail=unrolled`) when given. A workspace face ALREADY showing the face is told where to go in place
/// (`open_in_place`, which calls `window.__INTENTIC_OPEN__` -> `openInPage` -> `openNamedSandbox`) rather than through
/// `face.navigate(url)`: on the same document, `face.navigate("http://tauri.localhost/files/sandbox#/?sandbox=...")` is
/// a hash-only change inside Vue Router's already-entered `/` shell, so the shell's `beforeEnter` guard never re-ran and
/// every Open click stayed stuck on the previous sandbox (2026-12-18). A workspace face showing another page (hosted or
/// offline) is navigated to the face URL, and none yet is built there directly.
pub fn show_machine_face_at(
    app: &AppHandle,
    press: Press,
    path: Option<&str>,
    asked_in: Option<&Webview>,
) {
    let safe_path = crate::machine_face::safe_face_path(path);
    let target = crate::machine_face::face_url_for_path(safe_path);
    let Ok(url) = target.parse::<Url>() else {
        return;
    };
    let replaced = asked_in
        .filter(|window| is_folder_window(window.label()))
        .map(|window| window.window());
    WARM.lock().unwrap().clear();
    match crate::frame::face(app, WORKSPACE) {
        Some(face)
            if face
                .url()
                .is_ok_and(|current| crate::machine_face::is_face_page(&current)) =>
        {
            if let Some(path) = safe_path {
                let origin = crate::machine_face::face_origin();
                if let Err(error) = face.eval(open_in_place(&origin, path, &target)) {
                    eprintln!("the sandbox face could not be told where to go ({error}); loading {target}");
                    chrome::page_loading(WORKSPACE);
                    let _ = face.navigate(url);
                }
            }
        }
        Some(face) => {
            // A page of its own from here: what the one leaving said about its screen is no word on this one's, and the
            // load that would say so starts after this turn.
            chrome::page_loading(WORKSPACE);
            if let Err(error) = face.navigate(url) {
                eprintln!("the workspace could not be sent to this computer's sandboxes ({error})");
                return;
            }
        }
        None => {
            if build_workspace(app, url).is_none() {
                return;
            }
        }
    }
    // Drawn once its page has drawn its screen ([`when_drawn`]), as every other press on the workspace is: from Devices'
    // Open (the frame on This computer) or a folder window, the reader watched the hosted page leave and the editor load
    // in its place. _(Until 2026-12-21) Swapped in at once, whatever the page was doing._
    let replacing = frame_in_use(app) || replaced.is_some();
    when_drawn(app, WORKSPACE, replacing, move |app| {
        if let Some(frame) = crate::frame::frame(app) {
            take_frame(&frame, replaced.as_ref());
        }
        swap_in(app, WORKSPACE, press);
        close_replaced(replaced);
    });
}

/* THE WORKSPACE'S PAGE, LOADED WHERE NOBODY SEES IT (2026-10-13) — for the wake word, which it listens for (wake.rs). */

/// Add the workspace to the frame at the app's address, out of sight, when there is none: a launch whose page was
/// listening when the app last ran (wake.rs `resume_on_launch`), and the tray's "Listen for …" with no page to tell. It
/// is the face the reader would get from the tray, with nothing put on screen, nothing focused and nothing remembered:
/// the face this app was last used through (`last-face.json`) and whether the workspace was ever shown are about what
/// somebody looked at, and nobody looked at this. Showing it later is the swap every other road takes
/// (`show_workspace_at`), onto a page that is already there.
pub fn load_workspace_hidden(app: &AppHandle) {
    if crate::frame::face(app, WORKSPACE).is_some() {
        return;
    }
    let url = app_origin(&app.state::<AppState>());
    let _ = build_workspace(app, url);
}

/// The workspace face at `url`, added to the frame out of sight: its page and its handlers. Its caller draws it
/// (`show_workspace_over`) or leaves it there (`load_workspace_hidden`).
fn build_workspace(app: &AppHandle, url: Url) -> Option<Webview> {
    let builder = page_webview(app, WORKSPACE, url);
    let face = crate::frame::add_face(app, WORKSPACE, builder)?;
    crate::frame::set_title(app, WORKSPACE, "Intentic");
    let origin = app_origin(&app.state::<AppState>());
    // A page that cannot be reached gets the app's own screen, not the browser's (offline.rs).
    crate::offline::watch(&face, &origin);
    // A frame of the page stays in its frame; only the window leaving the page goes outside (hosted.rs).
    watch_leaving(&face, &origin);
    // A big drop on the explorer, copied into a sandbox on this computer by the app (drop_copy.rs).
    crate::drop_copy::watch(&face, &origin);
    // The microphone for the wake word, and with the camera and the screen for a call, granted to the workspace's own page
    // and to nothing else (microphone.rs).
    crate::microphone::allow(&face, &origin);
    arm_frame_fallback(app, WORKSPACE);
    Some(face)
}

/// This computer, because the reader asked for it (a launch into it, the tray's "This computer", "Open Intentic" on an
/// install last used through it, the workspace's own way back), on whichever screen it was left on.
pub fn show_home(app: &AppHandle, press: Press) {
    show_home_at(app, press, None);
}

/// Devices, in the main window: the tray's agent row, a notification about this computer, a page's way back to the work it
/// handed over. Asked for by name, as every face is.
pub fn show_device(app: &AppHandle, press: Press) {
    show_home_at(app, press, Some(DEVICE_ROUTE));
}

/// The route of This device in the local shell (the web's router, from the app's host view `device`).
pub const DEVICE_ROUTE: &str = "/device";

/// The route of the folder itself.
pub const FILES_ROUTE: &str = "/workspace";

/// The route of the agents that run on this computer, in the main window's folder (the web's local/agents/LocalAgents.vue,
/// which goes on to the folder where the sidecar runs none): This computer's first screen, as a sandbox's is its board.
pub const AGENTS_ROUTE: &str = "/agents";

/// The route of a process's own page in the local shell (the web's local routes, shell/rail/processes/), which hands a
/// process with a page of its own (a folder's setup, Repair, Devices' runs) to that page.
pub const PROCESS_ROUTE: &str = "/process";

/// The main window in front, at a route of its own shell (`/repair?from=tray`): the way the tray, a page's "Manage on
/// this computer" or a notification opens one of the local shell's views.
pub(crate) fn show_home_route(app: &AppHandle, press: Press, route: &str) {
    show_home_at(app, press, Some(route));
}

/* THE MAIN WINDOW ON INTENTIC OS (2026-12-28, the owner: "What's even the point of this computer?"). Such a PC starts with
 * nothing on it outside its sandboxes, so there is no This computer to go into there: no files, agents or rail of it. Work
 * is its own sandbox's, the PC itself is in System settings, and the window is only what neither can be: a tab on a page of
 * the app's, called after that page (`own_tab_shows`). */

/// Those pages, by the routes of the web's local shell (its router/localRoutes.ts `osRoutes`): Passwords and Repair, which
/// are outside every sandbox, a run of the app's, a new sandbox, and the PC's own terminal where that is let (terminals.rs).
const TAB_PAGES: [&str; 5] = [
    "/passwords",
    "/repair",
    PROCESS_ROUTE,
    "/sandbox-new",
    "/terminal",
];

/// What a route of the main window is there.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum OnIntenticOs {
    /// A page of its own, in a tab.
    Page,
    /// Devices: the sandboxes on this PC, in System settings.
    Sandboxes,
    /// The folder, its agents, or nothing named: the PC's own sandbox is where that is done.
    Gone,
}

/// Pure.
fn on_intentic_os(route: Option<&str>) -> OnIntenticOs {
    let path = route.map(|route| route.split(['?', '#']).next().unwrap_or(route));
    let is_at = |page: &str| {
        path.and_then(|path| path.strip_prefix(page))
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
    };
    if TAB_PAGES.into_iter().any(is_at) {
        OnIntenticOs::Page
    } else if is_at(DEVICE_ROUTE) {
        OnIntenticOs::Sandboxes
    } else {
        OnIntenticOs::Gone
    }
}

#[cfg(test)]
fn is_page_on_intentic_os(route: &str) -> bool {
    on_intentic_os(Some(route)) == OnIntenticOs::Page
}

/// The main window's page says what it shows, for the tab it stands in on Intentic OS's screen: `page`, the last word of its
/// route, and what that is called. Heard nowhere else, where the window has a title of its own ([`crate::local::local_title`]).
#[tauri::command]
pub fn own_tab_shows(app: AppHandle, webview: Webview, page: String, title: String) {
    if webview.label() == HOME && crate::machine::kiosk() {
        crate::seams::browser().own_tab_shows(&app, &page, &title);
    }
}

/// That page is done with: its tab goes, as it does on its ×.
#[tauri::command]
pub fn own_tab_done(app: AppHandle, webview: Webview) {
    if webview.label() == HOME && crate::machine::kiosk() {
        crate::seams::browser().own_tab_done(&app);
    }
}

/// The main window in the workspace's place, at `route` when given: added to the frame on its folder the first time
/// (local.rs `open_home`, which draws it once it is up), taken there and drawn every time after. Only a press takes it
/// anywhere: a process says what it needs on its tile and leaves the screen the reader is on alone (present.rs).
/// Taken there before it is drawn, so the page changes (its screen, the rail it arrives with) while still out of sight:
/// drawn first, the reader watched the screen they had left it on turn into the one they asked for.
fn show_home_at(app: &AppHandle, press: Press, route: Option<&str>) {
    if crate::machine::kiosk() {
        match on_intentic_os(route) {
            OnIntenticOs::Page => {}
            OnIntenticOs::Sandboxes => {
                return crate::seams::screen().settings(app, SettingsSection::Sandboxes)
            }
            OnIntenticOs::Gone => return crate::seams::browser().show_own_sandbox(app),
        }
    }
    let Some(face) = crate::frame::face(app, HOME) else {
        crate::local::open_home_later(app, press, route.map(str::to_string));
        return;
    };
    if let Some(route) = route {
        crate::local::navigate(&face, route);
    }
    // A page still coming (a second press while the first one's page is drawn, a window built out of sight for a setup)
    // is waited for as the one just added is; one drawn already is drawn at once.
    when_drawn(app, HOME, frame_in_use(app), move |app| {
        swap_in(app, HOME, press);
    });
}

/// The face this app was last used through, as a launch, a bare second launch and the tray's "Open Intentic" open it
/// (state.rs `opening`): This computer's Agents in place of a workspace with no sandbox to open, whose Home would greet
/// the reader with its first run. The main window starts the file server itself, since it is a window on a folder.
///
/// Intentic OS starts straight into the browser, whatever was last in front there.
pub fn show_last_face(app: &AppHandle, press: Press) {
    if crate::machine::kiosk() {
        return crate::seams::browser().show(app, None);
    }
    match app.state::<AppState>().opening() {
        Opening::Home => show_home(app, press),
        Opening::Agents => show_home_at(app, press, Some(AGENTS_ROUTE)),
        Opening::Workspace => show_workspace(app, press),
    }
}

/// The workspace's page told to go to `path` where nobody sees it, the face in the frame left as it is: a sign-in's
/// completion (auth.rs), which only that page can redeem, since its session cookie is set on that page's origin. A page
/// already up is told in place (its own sign-in dialog redeems it there, the web's signInDialog.ts) and routes there
/// itself; none yet is built there, out of sight. Nothing is shown, focused or remembered (present.rs).
pub fn tell_workspace(app: &AppHandle, path: &str) {
    let state = app.state::<AppState>();
    let base = state.app_url();
    let origin = url::Url::parse(&base)
        .map(|url| url.origin().ascii_serialization())
        .unwrap_or_default();
    let target = format!("{}{path}", base.trim_end_matches('/'));
    match crate::frame::face(app, WORKSPACE) {
        Some(face) => {
            WARM.lock().unwrap().clear();
            if let Err(error) = face.eval(open_in_place(&origin, path, &target)) {
                eprintln!("the workspace could not be told where to go ({error})");
            }
        }
        None => {
            let Ok(url) = target.parse::<Url>() else {
                return;
            };
            let _ = build_workspace(app, url);
        }
    }
}

/// Bring a local window back in front of the reader, as the tray or a second double-click on the same file asks. The
/// main window is a face, so it comes up in the workspace's place, as the tray's "This computer" brings it (2026-10-12:
/// raised on its own, it stood beside the workspace). Shown by the reader's own doing, so it is the face in use from
/// then.
pub fn raise_window(app: &AppHandle, press: Press, window: &Webview) {
    if window.label() == HOME {
        show_home(app, press);
        return;
    }
    raise(press, window);
}

/// In front of the reader, whatever it was doing: hidden, minimised, or under the window that asked. A face is drawn
/// in the frame as well, since a frame raised over the other face would show the reader the wrong one.
fn raise(press: Press, page: &Webview) {
    if let Some(face) = crate::frame::face_label(page.label()) {
        swap_in(page.app_handle(), face, press);
        return;
    }
    let window = page.window();
    crate::shown::restored(&window);
    #[cfg(target_os = "linux")]
    {
        // On the main thread, where GTK takes the desktop's token for the press, and in this order (activation.rs).
        let (held, shown_page) = (window.clone(), page.clone());
        let _ = window.run_on_main_thread(move || {
            let _ = held.unminimize();
            crate::activation::before_show(&held);
            let _ = held.show();
            let _ = held.set_focus();
            crate::shown::tell(&shown_page, false);
        });
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        crate::webview_sync::shown(page);
        crate::shown::tell(page, false);
    }
}

#[cfg(test)]
mod tests {
    use super::close::CONFIRM_CLOSE;
    use super::*;

    /// A sandbox picked in a folder or document window opens the workspace in that window's place; picked in the main
    /// window, it is the usual swap of the two faces.
    #[test]
    fn the_workspace_takes_the_place_of_the_folder_window_it_was_opened_from() {
        assert!(is_folder_window("files-1"));
        assert!(is_folder_window("files-12"));
        assert!(!is_folder_window(HOME));
        assert!(!is_folder_window(WORKSPACE));
        assert!(!is_folder_window("floating-chat"));
        assert!(!is_folder_window(CONFIRM_CLOSE));
    }

    #[test]
    fn on_intentic_os_the_main_window_is_a_page_and_everything_else_is_elsewhere() {
        for page in [
            "/passwords?filter=bring-in",
            "/repair",
            "/repair?from=tray",
            "/process/sandbox-setup%3Abox",
            "/sandbox-new",
            "/terminal",
        ] {
            assert_eq!(on_intentic_os(Some(page)), OnIntenticOs::Page, "{page}");
        }
        assert_eq!(on_intentic_os(Some(DEVICE_ROUTE)), OnIntenticOs::Sandboxes);
        for gone in [
            None,
            Some(FILES_ROUTE),
            Some("/workspace?rail=wide"),
            Some(AGENTS_ROUTE),
            Some("/desktop"),
            Some("/passwords-of-mine"),
            Some("/account/settings"),
        ] {
            assert_eq!(on_intentic_os(gone), OnIntenticOs::Gone, "{gone:?}");
        }
    }
}
