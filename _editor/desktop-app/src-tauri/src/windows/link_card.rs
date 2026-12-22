/* THE LINK CARD (2026-12-05): a web page a link out of the app asked for, on Intentic OS's screen, where the system has
 * no browser to hand it to (the desktop edition carries none). Everywhere else every link out still goes to the machine's
 * own opener (shell.rs `open_link`); this card is kiosk mode's alone.
 *
 * A QUICK PEEK SINCE 2026-12-08: a web link now opens as a new tab in the docked sandbox's own browser (shell/docked_browser.rs),
 * and the card is where it opens while no sandbox is docked, when that sandbox cannot open it (the workspace's page asks
 * for the card then, `intentic://shell?peek=…`), and for the app's own flows that come back to it as an `intentic://` link
 * (the sign-in, auth.rs, through shell.rs `peek_link`). While a sandbox is docked the strip offers Open in browser, which
 * hands the page's address on to that browser and closes the card.
 *
 * A dialog like the file picker's card (picker_card.rs): owned by the window that asked, so sway floats it centred over
 * the app, off the taskbar, and gone when it is closed. Unlike that card it is two webviews in one window, one above the
 * other: the strip, the app's own bundle (index.html handed `window.__INTENTIC_LINK__`, `src/link/LinkCard.vue`), which
 * says the page's title and address and offers Back and Close; and under it the page, an ordinary remote page granted
 * nothing at all. Only the strip has a capability (capabilities/link-card.json, named by WEBVIEW: naming the window
 * would grant it to the page too), and no capability names a remote origin, so the page cannot reach the app.
 *
 * What the page may do is a browser tab's, less what this screen has nowhere to put: it goes to web pages (http,
 * https); a popup or a `target=_blank` loads in the card itself; a download is refused, there being no folder to put it
 * in that the reader chose; every permission it asks (camera, microphone, location, notifications) is refused; and an
 * `intentic://` link it follows reaches the app as one from a browser would (`Source::External`, confirmed where such
 * links are). Anything else (a mail draft, a call, a file) is refused with a line in the log.
 *
 * One card at a time: a second link while one is up opens in that card, which comes to the Space on screen. */

use super::bounds::center_window_over;
use super::mode::{face_background, face_init_script};
use super::scripts::launch_id_script;
use super::shown_face;
use crate::setup_link::Source;
use crate::state::Mode;
use serde::{Deserialize, Serialize};
use std::sync::{Mutex, PoisonError};
use tauri::webview::{
    DownloadEvent, NewWindowResponse, PageLoadEvent, PermissionResponse, WebviewBuilder,
};
use tauri::window::WindowBuilder;
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, Url, Webview, WebviewUrl, Window, Wry,
};

/// The card's window: no page of its own, the two webviews below in it.
pub const LINK_CARD: &str = "link-card";

/// The strip over the page, the app's own bundle: the one webview of the card granted anything
/// (capabilities/link-card.json).
pub const LINK_STRIP: &str = "link-strip";

/// The page, remote, granted nothing.
pub const LINK_PAGE: &str = "link-page";

/// The card's window title, which nothing draws but sway reads: never a face's, since the kiosk shell finds the frame by
/// its title (shell/spaces.rs `app_node`), and finds the card by this one (`bring_here`).
pub const LINK_TITLE: &str = "Link";

/// The card: room for an ordinary page at a readable width, the strip included.
const CARD_WIDTH: f64 = 1024.0;
const CARD_HEIGHT: f64 = 720.0;

/// The strip's height: one line of title over one of address, and the buttons beside them.
const STRIP_HEIGHT: f64 = 48.0;

/// The room kept around the card inside the window it stands over, so it reads as a card over the app, never as the
/// app; and the least a card is, however small that window.
const SMALLER_BY: f64 = 96.0;
const LEAST: (f64, f64) = (480.0, 360.0);

/// The line round the card, the window's own colour showing between the two webviews' edges and the window's: sway
/// draws no border or shadow round a floating window on this screen (its config's `default_floating_border none`).
#[cfg(target_os = "linux")]
const EDGE: i32 = 1;

/// Whether links out of the app open on this card: Intentic OS's screen, the only place the card is built for (its
/// layout is GTK's, below), and kiosk mode only. Everywhere else the machine's own opener has them.
pub fn here() -> bool {
    cfg!(target_os = "linux") && crate::os::kiosk()
}

/// Where a link out of the app goes ([`door`]).
#[derive(Debug, Clone, PartialEq)]
pub enum Door {
    /// The machine's own opener, as always: anywhere but the kiosk screen.
    Opener,
    /// The docked sandbox's own browser, as a new tab, by way of the workspace's page (shell/docked_browser.rs).
    Browser(Url),
    /// This card, with the page.
    Card(Url),
    /// Nowhere: on the kiosk screen, anything that is not a web page has nothing to open it.
    Refused,
}

/// Where `url` goes: on the kiosk screen (`card`, [`here`]) or not, and there to the docked sandbox's browser while it is
/// at hand (`browser`, shell/docked_browser.rs `at_hand`, false for a peek, shell.rs `peek_link`), else on the card. Pure.
pub fn door(url: &str, card: bool, browser: bool) -> Door {
    if !card {
        return Door::Opener;
    }
    match Url::parse(url) {
        Ok(page) if is_web(&page) && browser => Door::Browser(page),
        Ok(page) if is_web(&page) => Door::Card(page),
        _ => Door::Refused,
    }
}

fn is_web(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
}

/// What becomes of a navigation inside the card's page ([`navigation`]).
#[derive(Debug, Clone, Copy, PartialEq)]
enum Navigation {
    /// The page goes there, in the card.
    Load,
    /// An `intentic://` link, handed to the app as one from a browser.
    App,
    /// Nothing happens, and the log says so.
    Refused,
}

/// A page's navigation, its frames' included: to a web page, or what a page builds its own frames from (`about:blank`,
/// a `blob:` or `data:` frame, a `javascript:` link, none of which leaves the page). Pure.
fn navigation(url: &Url) -> Navigation {
    match url.scheme() {
        "http" | "https" | "about" | "blob" | "data" | "javascript" => Navigation::Load,
        "intentic" => Navigation::App,
        _ => Navigation::Refused,
    }
}

/// Where a popup or a `target=_blank` the page opens goes: a web page loads in the card itself; anything else is
/// dropped. Pure.
fn popup(url: &Url) -> Option<Url> {
    is_web(url).then(|| url.clone())
}

/// The card's window, as big as [`CARD_WIDTH`] by [`CARD_HEIGHT`], less where the window it stands over is smaller.
/// Pure.
fn size_within(over: Option<LogicalSize<f64>>) -> LogicalSize<f64> {
    match over {
        Some(over) => LogicalSize::new(
            CARD_WIDTH.min((over.width - SMALLER_BY).max(LEAST.0)),
            CARD_HEIGHT.min((over.height - SMALLER_BY).max(LEAST.1)),
        ),
        None => LogicalSize::new(CARD_WIDTH, CARD_HEIGHT),
    }
}

fn logical_size_of(window: &Window) -> Option<LogicalSize<f64>> {
    let size = window.inner_size().ok()?;
    let scale = window.scale_factor().ok()?;
    Some(size.to_logical(scale))
}

/// The line round the card ([`EDGE`]): a shade off the canvas the strip paints, in either light.
fn edge_colour(mode: Option<Mode>) -> tauri::window::Color {
    match mode {
        Some(Mode::Dark) => tauri::window::Color(62, 57, 50, 255),
        _ => tauri::window::Color(206, 199, 189, 255),
    }
}

/* WHAT THE STRIP SAYS. */

/// What the strip draws (`src/link/link.ts` `LinkShown`): the page's address, its title once it has one, whether Back
/// goes anywhere, whether it is loading, and whether a docked sandbox's browser could take it (Open in browser), as it
/// stood when the card was asked for.
#[derive(Debug, Clone, PartialEq, Serialize)]
struct Shown {
    url: String,
    title: Option<String>,
    back: bool,
    loading: bool,
    browser: bool,
}

impl Shown {
    fn opening(page: &Url, browser: bool) -> Shown {
        Shown {
            url: page.to_string(),
            title: None,
            back: false,
            loading: true,
            browser,
        }
    }
}

/// The card up, as the strip should show it: the strip's page may load after a change, so it is told again then.
static SHOWN: Mutex<Option<Shown>> = Mutex::new(None);

fn shown() -> Option<Shown> {
    SHOWN.lock().unwrap_or_else(PoisonError::into_inner).clone()
}

fn set_shown(next: Option<Shown>) {
    *SHOWN.lock().unwrap_or_else(PoisonError::into_inner) = next;
}

/// The script that hands the strip what it shows: kept on the window, where the strip reads it as it mounts, and
/// announced, for a strip already listening. Pure.
fn told_script(shown: &Shown) -> String {
    let handed = serde_json::to_string(shown).unwrap_or_else(|_| "null".into());
    format!(
        "window.__INTENTIC_LINK__ = {handed}; window.dispatchEvent(new Event(\"intentic-link\"));"
    )
}

/// Tell the strip what the card shows now.
fn tell(app: &AppHandle) {
    let (Some(shown), Some(strip)) = (shown(), app.get_webview(LINK_STRIP)) else {
        return;
    };
    let _ = strip.eval(told_script(&shown));
}

/* THE CARD. */

/// Show `page` on the card: in the one up, brought to the Space on screen, or on a new one over the app. On the main
/// thread (shell.rs `open_link`).
pub fn show(app: &AppHandle, page: Url) {
    let browser =
        crate::shell::personal_browser().is_some() || crate::shell::docked_browser::at_hand(app);
    if let (Some(window), Some(view)) = (app.get_window(LINK_CARD), app.get_webview(LINK_PAGE)) {
        set_shown(Some(Shown {
            back: shown().is_some_and(|shown| shown.back),
            ..Shown::opening(&page, browser)
        }));
        tell(app);
        let _ = view.navigate(page);
        if !crate::shell::card_here(LINK_TITLE) {
            let _ = window.show();
            let _ = window.set_focus();
        }
        let _ = view.set_focus();
        return;
    }
    set_shown(Some(Shown::opening(&page, browser)));
    if let Err(error) = build(app, page, browser) {
        eprintln!("intentic: the link card could not be drawn: {error}");
        close(app);
        set_shown(None);
    }
}

/// Close the card, if it is up: its Close, and a sign-in finished on it (auth.rs).
pub fn close(app: &AppHandle) {
    if let Some(window) = app.get_window(LINK_CARD) {
        let _ = window.destroy();
    }
}

/// Back a page in the card, when there is one to go back to.
fn back(app: &AppHandle) {
    let Some(page) = app.get_webview(LINK_PAGE) else {
        return;
    };
    #[cfg(target_os = "linux")]
    {
        let _ = page.with_webview(|view| {
            use webkit2gtk::WebViewExt;
            let view = view.inner();
            if view.can_go_back() {
                view.go_back();
            }
        });
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = page.eval("history.back()");
    }
}

/// Use the same personal browser as external links. Only older desktops offer the docked browser here.
fn to_browser(app: &AppHandle) {
    let Some(page) = shown()
        .and_then(|shown| Url::parse(&shown.url).ok())
        .filter(is_web)
    else {
        return;
    };
    let opened = if crate::shell::personal_browser().is_some() {
        crate::shell::open_link(app, page.as_str()).is_ok()
    } else {
        crate::shell::docked_browser::at_hand(app)
            && crate::shell::docked_browser::hand(app, &page, true)
    };
    if opened {
        close(app);
    }
}

/// What the strip asks of the card.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Act {
    Back,
    Close,
    Browser,
}

/// The strip's presses, Back, Open in browser and Close: granted to the strip alone (capabilities/link-card.json), and
/// refused to any other webview that could somehow call it.
#[tauri::command]
pub fn link_card_act(webview: Webview, act: Act) {
    if webview.label() != LINK_STRIP {
        return;
    }
    let app = webview.app_handle();
    match act {
        Act::Back => back(app),
        Act::Close => close(app),
        Act::Browser => to_browser(app),
    }
}

fn build(app: &AppHandle, page: Url, browser: bool) -> Result<(), String> {
    let mode = app.state::<crate::state::AppState>().ui_mode();
    let parent = shown_face(app);
    let size = size_within(parent.as_ref().and_then(logical_size_of));
    let builder = WindowBuilder::new(app, LINK_CARD)
        .title(LINK_TITLE)
        .inner_size(size.width, size.height)
        .min_inner_size(LEAST.0, LEAST.1)
        // A card, as the picker's is: the strip is its title bar, and it is a dialog rather than a window to switch to.
        .decorations(false)
        .shadow(true)
        .maximizable(false)
        .minimizable(false)
        .skip_taskbar(true)
        .background_color(edge_colour(mode))
        .visible(false);
    // Transient for the frame, so sway floats it over the app (close.rs `owned_by`, for a window with no page).
    #[cfg(target_os = "linux")]
    let builder = match &parent {
        Some(parent) => builder
            .transient_for(parent)
            .map_err(|error| format!("it could not be owned by the app's window: {error}"))?,
        None => builder,
    };
    let window = builder.build().map_err(|error| error.to_string())?;
    // Closed however it is closed (its Close, Alt+F4, the compositor): nothing is shown any more.
    window.on_window_event(|event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            set_shown(None);
        }
    });
    let strip = window
        .add_child(
            strip_webview(&page, mode, browser),
            LogicalPosition::new(0.0, 0.0),
            LogicalSize::new(size.width, STRIP_HEIGHT),
        )
        .map_err(|error| format!("its strip could not be drawn: {error}"))?;
    let shown = window
        .add_child(
            page_webview(app, page),
            LogicalPosition::new(0.0, STRIP_HEIGHT),
            LogicalSize::new(size.width, size.height - STRIP_HEIGHT),
        )
        .map_err(|error| format!("its page could not be drawn: {error}"))?;
    lay_out(&strip, &shown);
    watch(app, &shown);
    center_window_over(&window, parent.as_ref(), size);
    let _ = window.show();
    let _ = window.set_focus();
    let _ = shown.set_focus();
    Ok(())
}

/// The strip: the app's own bundle, told what the card shows before it paints, and again once it has loaded.
fn strip_webview(page: &Url, mode: Option<Mode>, browser: bool) -> WebviewBuilder<Wry> {
    WebviewBuilder::new(LINK_STRIP, WebviewUrl::App("index.html".into()))
        .background_color(face_background(mode))
        .focused(false)
        .initialization_script(launch_id_script())
        .initialization_script(face_init_script(mode))
        .initialization_script(format!(
            "window.__INTENTIC_LINK__ = {};",
            serde_json::to_string(&Shown::opening(page, browser)).unwrap_or_else(|_| "null".into())
        ))
        .on_page_load(|strip, payload| {
            if matches!(payload.event(), PageLoadEvent::Finished) {
                tell(strip.app_handle());
            }
        })
}

/// The page: remote, and granted nothing (no capability names this webview or any remote origin).
fn page_webview(app: &AppHandle, page: Url) -> WebviewBuilder<Wry> {
    WebviewBuilder::new(LINK_PAGE, WebviewUrl::External(page))
        // A file dropped on the page is the page's, as in a browser: Tauri's own handler would take it for the app.
        .disable_drag_drop_handler()
        .on_navigation({
            let app = app.clone();
            move |url| match navigation(url) {
                Navigation::Load => true,
                Navigation::App => {
                    // Off the navigation callback, as every intentic:// link the app's pages raise (hosted.rs).
                    let app = app.clone();
                    let link = url.to_string();
                    tauri::async_runtime::spawn(async move {
                        crate::handle_intentic_link(&app, &link, Source::External);
                    });
                    false
                }
                Navigation::Refused => {
                    eprintln!("intentic: the link card refused to open {url}: it opens web pages only");
                    false
                }
            }
        })
        .on_new_window({
            let app = app.clone();
            move |url, _features| {
                match popup(&url) {
                    Some(url) => {
                        let app = app.clone();
                        tauri::async_runtime::spawn(async move {
                            if let Some(page) = app.get_webview(LINK_PAGE) {
                                let _ = page.navigate(url);
                            }
                        });
                    }
                    None => eprintln!("intentic: the link card dropped a popup for {url}"),
                }
                NewWindowResponse::Deny
            }
        })
        .on_download(|_, event| match event {
            DownloadEvent::Requested { url, .. } => {
                eprintln!(
                    "intentic: the link card refused a download of {url}: there is nowhere on this screen to keep it"
                );
                false
            }
            _ => true,
        })
        .on_permission_request(|_, _| PermissionResponse::Deny)
}

/// The strip over the page, at its own height, and the page taking the rest, with the window's colour round both as the
/// card's edge. Tauri packs a window's webviews into one GTK column, each taking an even share (frame.rs does not mind:
/// it shows one face at a time), so the strip is told to take only its height.
#[cfg(target_os = "linux")]
fn lay_out(strip: &Webview, page: &Webview) {
    let _ = strip.with_webview(|view| {
        use gtk::prelude::*;
        let view = view.inner();
        view.set_size_request(-1, STRIP_HEIGHT as i32);
        if let Some(column) = view
            .parent()
            .and_then(|parent| parent.downcast::<gtk::Box>().ok())
        {
            column.set_child_packing(&view, false, true, 0, gtk::PackType::Start);
        }
        view.set_margin_top(EDGE);
        view.set_margin_start(EDGE);
        view.set_margin_end(EDGE);
    });
    let _ = page.with_webview(|view| {
        use gtk::prelude::*;
        let view = view.inner();
        view.set_margin_start(EDGE);
        view.set_margin_end(EDGE);
        view.set_margin_bottom(EDGE);
    });
}

#[cfg(not(target_os = "linux"))]
fn lay_out(_strip: &Webview, _page: &Webview) {}

/// The page's address, title, history and loading, told to the strip as each changes: WebKit's own notices, which also
/// hear what a page does without loading (`history.pushState`), where Tauri's page-load events do not.
#[cfg(target_os = "linux")]
fn watch(app: &AppHandle, page: &Webview) {
    let app = app.clone();
    let _ = page.with_webview(move |view| {
        use std::rc::Rc;
        use webkit2gtk::WebViewExt;
        let view = view.inner();
        let heard: Rc<dyn Fn(&webkit2gtk::WebView)> = Rc::new(move |view| {
            let Some(mut shown) = shown() else {
                return;
            };
            if let Some(uri) = view.uri() {
                shown.url = uri.to_string();
            }
            shown.title = view
                .title()
                .map(|title| title.trim().to_string())
                .filter(|title| !title.is_empty());
            shown.back = view.can_go_back();
            shown.loading = view.is_loading();
            set_shown(Some(shown));
            tell(&app);
        });
        let on_uri = Rc::clone(&heard);
        view.connect_uri_notify(move |view| on_uri(view));
        let on_title = Rc::clone(&heard);
        view.connect_title_notify(move |view| on_title(view));
        view.connect_is_loading_notify(move |view| heard(view));
    });
}

#[cfg(not(target_os = "linux"))]
fn watch(_app: &AppHandle, _page: &Webview) {}

#[cfg(test)]
mod tests {
    use super::*;

    /// Anywhere but the kiosk screen every link goes where it always went, whatever it is, docked sandbox or not; on it, a
    /// web page goes to the card and anything else nowhere.
    #[test]
    fn a_link_goes_to_the_card_only_on_the_kiosk_screen_and_only_a_web_page() {
        for url in [
            "https://intentic.dev/terms/",
            "mailto:hello@intentic.dev",
            "tel:+48123",
            "not a url",
        ] {
            assert_eq!(door(url, false, false), Door::Opener, "{url}");
            assert_eq!(door(url, false, true), Door::Opener, "{url}");
        }
        assert_eq!(
            door("https://intentic.dev/terms/", true, false),
            Door::Card(Url::parse("https://intentic.dev/terms/").unwrap())
        );
        assert_eq!(
            door("http://example.test/a?b=c", true, false),
            Door::Card(Url::parse("http://example.test/a?b=c").unwrap())
        );
        for url in [
            "mailto:hello@intentic.dev",
            "tel:+48123",
            "file:///etc/passwd",
            "intentic://shell?open=desktop",
            "javascript:alert(1)",
            "data:text/html,hi",
            "ftp://example.test/",
            "not a url",
            "",
        ] {
            assert_eq!(door(url, true, false), Door::Refused, "{url}");
            assert_eq!(door(url, true, true), Door::Refused, "{url}");
        }
    }

    /// With a docked sandbox's browser at hand a web page goes there instead of the card; anything else still goes
    /// nowhere, the browser being for web pages too.
    #[test]
    fn a_web_page_goes_to_the_docked_sandboxs_browser_while_it_is_at_hand() {
        assert_eq!(
            door("https://intentic.dev/terms/", true, true),
            Door::Browser(Url::parse("https://intentic.dev/terms/").unwrap())
        );
        assert_eq!(
            door("http://localhost:8080/", true, true),
            Door::Browser(Url::parse("http://localhost:8080/").unwrap())
        );
    }

    /// A page in the card goes to web pages and builds its own frames; an intentic:// link is the app's, as from a
    /// browser; nothing else leaves it.
    #[test]
    fn the_page_goes_only_to_web_pages() {
        let of = |url: &str| navigation(&Url::parse(url).unwrap());
        assert_eq!(of("https://example.test/next"), Navigation::Load);
        assert_eq!(of("http://example.test/next"), Navigation::Load);
        assert_eq!(of("about:blank"), Navigation::Load);
        assert_eq!(of("blob:https://example.test/1"), Navigation::Load);
        assert_eq!(of("data:text/html,frame"), Navigation::Load);
        assert_eq!(of("intentic://auth?handoff=h"), Navigation::App);
        for url in [
            "mailto:a@b.test",
            "tel:+48123",
            "file:///etc/passwd",
            "search-ms:query=x",
            "steam://run/1",
        ] {
            assert_eq!(of(url), Navigation::Refused, "{url}");
        }
    }

    /// A popup of a web page loads in the card; anything else is dropped.
    #[test]
    fn a_popup_loads_in_the_card_or_nowhere() {
        let of = |url: &str| popup(&Url::parse(url).unwrap());
        assert_eq!(
            of("https://example.test/popup"),
            Some(Url::parse("https://example.test/popup").unwrap())
        );
        assert_eq!(of("about:blank"), None);
        assert_eq!(of("mailto:a@b.test"), None);
        assert_eq!(of("javascript:void(0)"), None);
    }

    /// Full size over a window with room for it, smaller over a small one, never smaller than a usable card.
    #[test]
    fn the_card_fits_the_window_it_stands_over() {
        let full = size_within(None);
        assert_eq!((full.width, full.height), (CARD_WIDTH, CARD_HEIGHT));
        assert_eq!(size_within(Some(LogicalSize::new(1920.0, 1080.0))), full);
        let small = size_within(Some(LogicalSize::new(1024.0, 768.0)));
        assert_eq!((small.width, small.height), (928.0, 672.0));
        let tiny = size_within(Some(LogicalSize::new(200.0, 200.0)));
        assert_eq!((tiny.width, tiny.height), LEAST);
    }

    /// The strip reads these five (src/link/link.ts `LinkShown`), off the window, where the app keeps them.
    #[test]
    fn the_strip_is_told_what_it_reads() {
        let shown = Shown {
            title: Some("Terms \"of\" use".into()),
            ..Shown::opening(&Url::parse("https://intentic.dev/terms/").unwrap(), true)
        };
        assert_eq!(
            told_script(&shown),
            "window.__INTENTIC_LINK__ = {\"url\":\"https://intentic.dev/terms/\",\"title\":\"Terms \\\"of\\\" use\",\"back\":false,\"loading\":true,\"browser\":true}; window.dispatchEvent(new Event(\"intentic-link\"));"
        );
    }
}
