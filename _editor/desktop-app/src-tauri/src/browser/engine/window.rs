//! A WINDOW OF THE BROWSER'S OWN, in the engine's program. It is filled by the page every such window has (`browser.html`),
//! which finds there what it finds in a webview of Tauri's: its commands ([`calls`]), what it is told, and the links by
//! which it works the window it is in.

use super::super::own_window::{self, Frame};
use super::super::{docking, editor, keys, screen, stage, Browser, NAME};
use super::{answer, answer_with, calls, send, sheet, Sheet};
use crate::browser::view::{Sight, Stood, View};
use crate::setup_link::{Source, WindowVerb};
use crate::state::AppState;
use crate::windows::scripts::PageIn;
use crate::windows::{bounds, chrome, close, hosted, local_pages, mode};
use intentic_browser_wire::{Area, Front, Order, Place, Press, Reply};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, Url, WindowEvent};

/// The page every one of them is filled by, among the app's own files.
pub const PAGE: &str = "files/browser.html";
const URL: &str = "tauri://localhost/files/browser";

/// Both are no file of the app's: what that page is handed before any script of its own runs, and what it wears here only.
const BEGIN: &str = "/__begin.js";
const WEAR: &str = "/__begin.css";

/// How a window stands on the screen, as the engine said last.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Stands {
    /// In pixels of which each is `scale` of the screens' own.
    pub area: Area,
    pub scale: f64,
    /// It is there, and not only asked for.
    pub shown: bool,
    pub maximized: bool,
    pub minimized: bool,
    pub fullscreen: bool,
    pub active: bool,
}

pub fn is(app: &AppHandle, label: &str) -> bool {
    app.try_state::<Browser>()
        .is_some_and(|browser| browser.engine.windows().contains_key(label))
}

fn standing(app: &AppHandle, label: &str) -> Stands {
    let browser = app.state::<Browser>();
    let stands = browser.engine.windows().get(label).copied();
    stands.unwrap_or_default()
}

pub fn sight(app: &AppHandle, label: &str) -> Sight {
    let stands = standing(app, label);
    Sight {
        seen: stands.shown && !stands.minimized,
        focused: stands.active,
    }
}

/// The windows there are.
pub fn all(app: &AppHandle) -> Vec<String> {
    app.try_state::<Browser>().map_or_else(Vec::new, |browser| {
        browser.engine.windows().keys().cloned().collect()
    })
}

/// How many of the screen's pixels one of window `label`'s is: as any other's until that one has said.
fn scale(app: &AppHandle, label: &str) -> f64 {
    let said = {
        let browser = app.state::<Browser>();
        let windows = browser.engine.windows();
        let own = windows.get(label).into_iter();
        let mut said = own.chain(windows.values()).map(|stands| stands.scale);
        said.find(|scale| *scale > 0.0)
    };
    said.or_else(|| Some(app.primary_monitor().ok()??.scale_factor()))
        .unwrap_or(1.0)
}

impl Stands {
    /// Pure. A window of the engine's has no edge round what is in it.
    fn stood(&self, scale: f64) -> Stood {
        let round = |value: f64| (value * scale).round();
        let corner = (round(self.area.x) as i32, round(self.area.y) as i32);
        Stood {
            corner,
            inner: corner,
            size: (
                round(self.area.width) as u32,
                round(self.area.height) as u32,
            ),
            scale,
        }
    }
}

pub fn stood(app: &AppHandle, label: &str) -> Stood {
    standing(app, label).stood(scale(app, label))
}

/// Opens window `label`, out of sight ([`reveal`], [`show`]); one of a single thing's at `frame`, unless a screen has gone
/// meanwhile and left it out of reach.
pub fn open(app: &AppHandle, label: &str, frame: Option<Frame>) {
    let scale = scale(app, label);
    let browser = app.state::<Browser>();
    browser
        .engine
        .windows()
        .insert(label.to_string(), Stands::default());
    let window = label.to_string();
    let logical = |size: u32| f64::from(size) / scale;
    let size = frame.map(|frame| (logical(frame.width), logical(frame.height)));
    let at = frame.filter(|frame| bounds::in_reach(app, *frame));
    // On Wayland nobody says what screen there is, and nobody needs a corner.
    let area =
        bounds::opening_area(app, size).or(size.map(|(width, height)| (0.0, 0.0, width, height)));
    let area = area.map(|(x, y, width, height)| Area {
        x: at.map_or(x, |at| f64::from(at.x) / scale),
        y: at.map_or(y, |at| f64::from(at.y) / scale),
        width,
        height,
    });
    send(
        app,
        Order::Open {
            window,
            url: URL.to_string(),
            title: NAME.to_string(),
            area,
            maximized: false,
            ground: ground(app),
        },
    );
}

/// On screen once its strip is drawn in it (local_pages.rs `reveal_browser_window`). Blocks: for a thread of its own.
pub fn reveal(app: &AppHandle, label: &str) {
    let drawn = chrome::screen_drawn_within(label, local_pages::DRAWS_WITHIN);
    tauri::async_runtime::block_on(drawn);
    show(app, label, false);
    raise(app, label);
}

pub fn show(app: &AppHandle, label: &str, quiet: bool) {
    let window = label.to_string();
    send(app, Order::Show { window, quiet });
}

pub fn hide(app: &AppHandle, label: &str) {
    let window = label.to_string();
    send(app, Order::Hide { window });
}

pub fn put(app: &AppHandle, label: &str, at: (i32, i32)) {
    let scale = scale(app, label);
    let (x, y) = (f64::from(at.0) / scale, f64::from(at.1) / scale);
    let window = label.to_string();
    send(app, Order::Move { window, x, y });
}

pub fn entitle(app: &AppHandle, label: &str, title: &str) {
    let (window, title) = (label.to_string(), title.to_string());
    send(app, Order::Title { window, title });
}

pub fn raise(app: &AppHandle, label: &str) {
    let window = label.to_string();
    send(app, Order::Focus { window });
}

pub fn close(app: &AppHandle, label: &str) {
    let window = label.to_string();
    send(app, Order::Close { window });
}

/// What is seen of a window before its page has drawn, in the light that page will draw in.
pub fn ground(app: &AppHandle) -> u32 {
    let tauri::window::Color(red, green, blue, _) =
        mode::face_background(app.state::<AppState>().ui_mode());
    u32::from_be_bytes([0xFF, red, green, blue])
}

/// Lays the pages of window `label` as the stage has them (stage.rs).
pub fn laid(
    app: &AppHandle,
    label: &str,
    plan: &stage::Plan,
    place: Option<stage::Place>,
    cuts: &[stage::Cut],
) {
    let place = place.map(|place| Place {
        area: Area {
            x: place.x,
            y: place.y,
            width: place.width,
            height: place.height,
        },
        viewport: place.viewport,
        tall: place.tall,
    });
    let cuts = cuts.iter().map(|cut| Area {
        x: cut.x,
        y: cut.y,
        width: cut.width,
        height: cut.height,
    });
    send(
        app,
        Order::Lay {
            window: label.to_string(),
            front: plan.lay.map(|(page, seen)| Front { page, seen }),
            keep: plan.keep,
            place,
            cuts: cuts.collect(),
        },
    );
}

/* THE KEYS. */

/// Every press that is the browser's, of those `is_its` has. Pure but for that.
fn presses(is_its: impl Fn(keys::Key, keys::Chord) -> bool) -> Vec<Press> {
    let mut presses = Vec::new();
    for held in 0..8 {
        let held = keys::Held {
            ctrl: held & 1 != 0,
            shift: held & 2 != 0,
            alt: held & 4 != 0,
        };
        for code in 0..=0xFF {
            let pressed =
                keys::Key::of_code(code).and_then(|key| Some((key, keys::chord(key, held)?)));
            if pressed.is_some_and(|(key, chord)| is_its(key, chord)) {
                presses.push(Press {
                    code: i32::try_from(code).unwrap_or_default(),
                    ctrl: held.ctrl,
                    shift: held.shift,
                    alt: held.alt,
                });
            }
        }
    }
    presses
}

/// A press of the browser's is taken from the page before anybody could be asked about it, so the engine has them all
/// beforehand (browser.rs `is_taken`).
pub fn tell_keys(app: &AppHandle) {
    let sandboxes = app.state::<AppState>().roster().sandboxes.len();
    let is_there = |chord: keys::Chord| match chord {
        keys::Chord::Sandbox(digit) => usize::from(digit) <= sandboxes,
        _ => true,
    };
    let web = presses(|_, chord| is_there(chord));
    let workspace = presses(|key, chord| is_there(chord) && keys::leaves_a_sandbox(key, chord));
    send(app, Order::Keys { web, workspace });
}

/* WHAT THE ENGINE SAYS OF A WINDOW. */

pub fn stands(app: &AppHandle, label: &str, now: Stands) {
    let browser = app.state::<Browser>();
    let before = match browser.engine.windows().get_mut(label) {
        Some(stands) => std::mem::replace(stands, now),
        None => return,
    };
    if before.maximized != now.maximized {
        announce(app, label, now);
    }
    if now.active && !before.active {
        crate::handed_setup::app::reader_back(app);
    }
    if (before.shown, before.minimized) != (now.shown, now.minimized) {
        tell_shown(app, label);
    }
    if before.active != now.active {
        own_window::heard(app, label, &WindowEvent::Focused(now.active));
    }
    let (was, is) = (before.stood(before.scale), now.stood(now.scale));
    if was.corner != is.corner {
        let at = PhysicalPosition::new(is.corner.0, is.corner.1);
        own_window::heard(app, label, &WindowEvent::Moved(at));
        // It is dragged by its bar with no word from its page ([`WEARS`]), and says only that it went.
        if before.shown && now.shown && was.size == is.size {
            docking::taken_hold_of(app, label);
        }
    }
    if was.size != is.size {
        let size = PhysicalSize::new(is.size.0, is.size.1);
        own_window::heard(app, label, &WindowEvent::Resized(size));
    }
}

fn announce(app: &AppHandle, label: &str, stands: Stands) {
    if let Some(page) = sheet(app, label) {
        page.eval(&chrome::frame_script(stands.maximized));
    }
}

/// The window's own page and the sandboxes in it hear whether they are seen.
fn tell_shown(app: &AppHandle, label: &str) {
    let mut pages = vec![label.to_string()];
    if let Some(host) = app.state::<Browser>().hosts().get(label) {
        let own = host.tabs.here().filter(|tab| tab.drawn.is_some());
        pages.extend(own.map(|tab| editor::label(tab.id)));
    }
    for page in pages.into_iter().filter_map(|label| sheet(app, &label)) {
        crate::shown::tell_view(&View::Engine(page), false);
    }
}

pub fn gone(app: &AppHandle, label: &str) {
    let was = app.state::<Browser>().engine.windows().remove(label);
    if was.is_none() {
        return;
    }
    chrome::forget_chrome(label);
    crate::shown::window_gone(app, label);
    // The app may end with it, and then it comes back with the next one.
    if !close::quit_with_last_window(app, label) {
        super::super::window_gone(app, label);
    }
}

/// Its own page went to an address that is none of its own: a link of the app's, or one out of it.
pub fn link(app: &AppHandle, label: &str, url: String) {
    // Off the thread that hears the engine, which every other page waits for.
    let (app, label) = (app.clone(), label.to_string());
    tauri::async_runtime::spawn(async move {
        if Url::parse(&url).is_ok_and(|url| url.scheme() == "intentic") {
            crate::handle_intentic_link(&app, &url, Source::Files { window: &label });
        } else {
            hosted::open_in_browser(&app, &url);
        }
    });
}

/// A press on the title bar the page `label` draws, a window's own or a sandbox's in one (windows/chrome.rs
/// `work_the_window`).
pub fn work(app: &AppHandle, page: &Sheet, verb: WindowVerb) {
    let label = page.label();
    let window = match page.id() {
        None => label.to_string(),
        Some(id) => {
            let host = app
                .state::<Browser>()
                .with_host_of(id, |label, _| label.to_string());
            let Some(host) = host else {
                return;
            };
            host
        }
    };
    let order = match verb {
        WindowVerb::Ready { screen_follows } => {
            chrome::bar_is_up(label, screen_follows);
            announce(app, label, standing(app, &window));
            crate::launch::reached(crate::launch::Stage::Shown);
            return crate::shown::tell_view(&View::Engine(page.clone()), true);
        }
        WindowVerb::Drawn => return chrome::page_drew(app, label),
        WindowVerb::At(sandbox) => return editor::at(app, label, sandbox),
        WindowVerb::Bar(items) => return editor::has_on_bar(app, label, items),
        // sway does neither, and Intentic OS's screen stays (browser/screen.rs).
        WindowVerb::Minimize | WindowVerb::Maximize if crate::machine::kiosk() => return,
        WindowVerb::Minimize => Order::Minimize { window },
        WindowVerb::Maximize => Order::Maximize { window, on: None },
        // A tab's page closes itself, never the window every other tab is in.
        WindowVerb::Close { .. } if editor::closes(app, label) => return,
        WindowVerb::Close { .. } if screen::is(&window) => return,
        WindowVerb::Close { .. } => Order::Close { window },
        WindowVerb::Fullscreen(on) => {
            let on = Some(on);
            Order::Fullscreen { window, on }
        }
        WindowVerb::Raise => Order::Focus { window },
        // Moved by the engine itself, from wherever the page says it may be ([`WEARS`]); the rest is of windows that hold
        // a folder, or was answered before this.
        _ => return,
    };
    send(app, order);
}

/* WHAT ITS PAGE ASKS THE APP FOR. */

/// What a page of the bundle finds in a webview of Tauri's, with the engine's program in between: commands go to an address
/// of the page's own, and what the app says comes by [`told`].
const SHIM: &str = r#"(() => {
    const label = __LABEL__;
    const kept = new Map();
    const heard = new Map();
    let last = 0;
    const said = async (response) => {
        const type = response.headers.get("content-type") ?? "";
        const body = type.startsWith("application/json") ? await response.json() : await response.arrayBuffer();
        if (!response.ok) {
            throw body;
        }
        return body;
    };
    const own = {
        "plugin:event|listen": ({ event, handler }) => {
            const id = ++last;
            heard.set(id, { event, handler });
            return id;
        },
        "plugin:event|unlisten": ({ eventId }) => void heard.delete(eventId),
    };
    window.isTauri = true;
    window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label }, currentWebview: { windowLabel: label, label } },
        plugins: {},
        transformCallback: (callback, once = false) => {
            const id = ++last;
            kept.set(id, (said) => {
                if (once) {
                    kept.delete(id);
                }
                return callback?.(said);
            });
            return id;
        },
        unregisterCallback: (id) => void kept.delete(id),
        runCallback: (id, said) => kept.get(id)?.(said),
        callbacks: kept,
        convertFileSrc: (path) => path,
        invoke: async (command, args = {}) =>
            command in own
                ? own[command](args)
                : said(await fetch(`/__call/${command}`, { method: "POST", body: JSON.stringify(args) })),
    };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: (_event, id) => void heard.delete(id) };
    // Files let go on this page: where they are is told by the engine to the app, and to no page.
    window.__INTENTIC_DROPPED__ = () => void fetch("/__dropped", { method: "POST" });
    // Files over the window, which the engine says; no pointer moves meanwhile, so the first that does is after.
    const filesOver = (over) => document.documentElement?.toggleAttribute("data-files-over", over);
    window.__INTENTIC_FILES_OVER__ = () => filesOver(true);
    addEventListener("pointermove", () => filesOver(false), true);
    window.__INTENTIC_HEARD__ = (event, payload) => {
        for (const [id, { event: wanted, handler }] of [...heard]) {
            if (wanted === event) {
                kept.get(handler)?.({ event, id, payload });
            }
        }
    };
})();
"#;

/// Where the window is dragged by. On Wayland no program moves its own window at a press it is told of too late, so the
/// engine has to know beforehand: the strip and the bar with the address, which is all there is of a strip in a window of a
/// tab's own, but for what is pressed there (the web's window/windowGesture.ts `CONTROLS`), and nothing that hangs over it.
/// The engine lets no file fall where a window is dragged by, so there is no such place while files are over it.
const WEARS: &str = r#"html, body { background: transparent !important; }
[data-window-bar], .view-header { app-region: drag; }
:is([data-window-bar], .view-header) :is(a, button, input, select, textarea, label, summary, [contenteditable], [draggable="true"], [tabindex]:not([tabindex="-1"]), [role="button"], [role="tab"], [role="link"], [role="combobox"], [role="separator"], iframe, img, canvas, svg, [data-window-no-drag], .ui-field-shell),
.window-controls, [data-over-page], body > :not(#app), [data-files-over] :is([data-window-bar], .view-header) { app-region: no-drag; }
"#;

/// `event` as [`SHIM`] hears it, with `said`, which is JSON. Pure.
pub fn told(event: &str, said: &str) -> String {
    format!("window.__INTENTIC_HEARD__?.({event:?}, {said});")
}

/// The page with what it begins with in its head, before anything else of it. Pure.
fn begun(page: &str) -> String {
    const HEAD: &str = "<head>";
    let begins =
        format!("{HEAD}<script src=\"{BEGIN}\"></script><link rel=\"stylesheet\" href=\"{WEAR}\">");
    page.replacen(HEAD, &begins, 1)
}

fn begin_script(app: &AppHandle, label: &str) -> String {
    let own = SHIM.replacen("__LABEL__", &serde_json::json!(label).to_string(), 1);
    let handed = local_pages::init_scripts(app, PageIn::of(label));
    // Each by itself, as it is in a webview: one that fails stops no other.
    std::iter::once(own)
        .chain(handed)
        .map(|script| format!("try {{\n{script}\n}} catch (error) {{ console.error(error); }}\n"))
        .collect()
}

/// A file of the app's own, for the page of window `label`.
pub fn asset(app: &AppHandle, ask: u64, label: &str, path: &str) {
    let label = label.to_string();
    served(app, ask, path, move |app, path| {
        let text = |mime: &str, text: String| (mime.to_string(), None, text.into_bytes());
        match path {
            BEGIN => Some(text("text/javascript", begin_script(app, &label))),
            WEAR => Some(text("text/css", WEARS.to_string())),
            _ => own_file(app, path).map(|(mime, policy, bytes)| {
                let is_page = mime.starts_with("text/html");
                let bytes = if is_page {
                    begun(&String::from_utf8_lossy(&bytes)).into_bytes()
                } else {
                    bytes
                };
                (mime, policy, bytes)
            }),
        }
    });
}

/// What one of the app's files is, what a page of it may run, and what is in it.
type OwnFile = (String, Option<String>, Vec<u8>);

pub fn own_file(app: &AppHandle, path: &str) -> Option<OwnFile> {
    let asset = app.asset_resolver().get(path.to_string())?;
    Some((asset.mime_type, asset.csp_header, asset.bytes))
}

/// Answers `ask` with what `find` has at `path`.
pub fn served(
    app: &AppHandle,
    ask: u64,
    path: &str,
    find: impl FnOnce(&AppHandle, &str) -> Option<OwnFile> + Send + 'static,
) {
    let (app, path) = (app.clone(), path.to_string());
    tauri::async_runtime::spawn_blocking(move || {
        let Some((mime, policy, bytes)) = find(&app, &path) else {
            let status = 404;
            return answer(
                &app,
                ask,
                Reply {
                    status,
                    ..Reply::default()
                },
            );
        };
        // The app's files are of the app that runs: the next one's are at the same addresses.
        let mut headers = vec![("Cache-Control".to_string(), "no-store".to_string())];
        headers.extend(policy.map(|policy| ("Content-Security-Policy".to_string(), policy)));
        let reply = Reply {
            status: 200,
            mime,
            headers,
            ..Reply::default()
        };
        answer_with(&app, ask, reply, bytes);
    });
}

/// The page of window `label` calls one of the app's commands.
pub fn called(app: &AppHandle, ask: u64, label: &str, command: String, bytes: Vec<u8>) {
    let Some(page) = sheet(app, label) else {
        return answer(app, ask, Reply::default());
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let (status, mime, said) = calls::call(&command, View::Engine(page), &bytes).await;
        let reply = Reply {
            status,
            mime: mime.to_string(),
            ..Reply::default()
        };
        answer_with(&app, ask, reply, said);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_begins_with_what_the_app_hands_it() {
        let page = begun("<!doctype html><html><head><script>own()</script></head></html>");
        let (handed, own) = (page.find(BEGIN).unwrap(), page.find("own()").unwrap());
        assert!(handed < own, "{page}");
    }

    #[test]
    fn what_is_said_is_said_as_data() {
        assert_eq!(
            told("browser://state", r#"{"a":"x"}"#),
            r#"window.__INTENTIC_HEARD__?.("browser://state", {"a":"x"});"#
        );
    }

    /// The engine takes these from a page without asking, so none of a page's own may be among them.
    #[test]
    fn the_engine_is_given_the_browsers_keys_and_no_others() {
        let web = presses(|_, _| true);
        let press = |code, ctrl, shift, alt| Press {
            code,
            ctrl,
            shift,
            alt,
        };
        for own in [
            press(0x54, true, false, false),
            press(0x09, true, true, false),
            press(0x74, false, false, false),
            press(0x25, false, false, true),
        ] {
            assert!(web.contains(&own), "{own:?}");
        }
        // Ctrl+C, a plain T, and AltGr+1.
        for pages in [
            press(0x43, true, false, false),
            press(0x54, false, false, false),
            press(0x31, true, false, true),
        ] {
            assert!(!web.contains(&pages), "{pages:?}");
        }
        let workspace = presses(keys::leaves_a_sandbox);
        assert!(workspace.len() < web.len());
        assert!(!workspace.contains(&press(0x57, true, false, false)));
        // The address bar over a sandbox.
        assert!(workspace.contains(&press(0x75, false, false, false)));
    }
}
