use super::chrome::{announce_frame, arm_frame_fallback, forget_chrome};
use super::mode::{face_background, look_init_script};
use super::present::{Asked, Press};
use super::scripts::{update_told, workspace_init_script, PageIn, BROWSER_ARGS};
use super::{raise, WORKSPACE};
use crate::setup_link::Source;
use crate::state::AppState;
use tauri::webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, LogicalSize, Manager, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent};

/// The label prefix of a panel the page floated into a window of its own — `floating-chat` for
/// `/floating/chat` — built when the page's `window.open` names one (`page_window`'s new-window handler) and
/// destroyed when it is closed, however it is closed. As many as the page has panels, never two of one.
const FLOATING: &str = "floating-";

/// What a floating window opens at when the page names no size (it always does, from what it remembered),
/// and the least it can be dragged to: enough for the narrowest of the three panels to stay usable.
const FLOATING_SIZE: (f64, f64) = (1024.0, 720.0);

const FLOATING_MIN: (f64, f64) = (480.0, 320.0);

/// Whether a URL should stay inside the workspace webview. Everything else — a provider's token page, docs,
/// mailto — is opened in the user's default browser instead (on Intentic OS's screen, a web page on the app's link card).
fn stays_in_webview(url: &Url, app_origin: &Url) -> bool {
    match url.scheme() {
        "http" | "https" => url.origin() == app_origin.origin(),
        // intentic:// is handled before this is called.
        "about" | "blob" | "data" | "javascript" => true,
        _ => false,
    }
}

/// Whether a navigation stays in a page window of the hosted editor: its own origin ([`stays_in_webview`]), the app's
/// page for a workspace that cannot be reached (offline.rs), and its own copy of the editor on this computer's
/// sandboxes (machine_face.rs), which it offers.
fn page_keeps(url: &Url, origin: &Url) -> bool {
    stays_in_webview(url, origin)
        || crate::offline::is_offline_page(url)
        || crate::machine_face::is_face_page(url)
}

/* ON WEBKITGTK A WEB PAGE IS TAKEN OUT AT ITS ANSWER, NOT AT ITS NAVIGATION (2026-12-13). WebKitGTK asks the navigation
hook about a frame's load exactly as about the window's own, and wry hands the hook nothing but the address, so a frame
the page holds (a dev server's preview, a sandbox's app, a page an agent wrote) read as the window leaving: the frame
was refused and its address opened outside, on Intentic OS as a new tab in a browser each time the frame mounted, which
the owner met as previews of their site piling up in that browser while the pane stayed empty.
Only the answer says which frame it is for (`is_main_frame_main_resource`), so on Linux a web page's navigation is let
through and [`watch_leaving`] turns the window's own away there. WebView2's NavigationStarting is the window's alone,
so Windows still decides at the navigation. Measured on WebKitGTK 2.54.3: an iframe's load and a script's `src`
change on it each raise a NAVIGATION_ACTION indistinguishable from the window's. */

/// Whether the navigation hook lets a navigation it would take out go on, for [`watch_leaving`] to decide at its
/// answer: a web page's, where the engine asks about frames too (`frames_asked`, WebKitGTK). Anything else (mail, a
/// call) has no answer to wait for and is decided at once. Pure.
fn decided_at_answer(url: &Url, frames_asked: bool) -> bool {
    frames_asked && matches!(url.scheme(), "http" | "https")
}

/// Linux: the window's own navigation away from the page, turned away at its answer and opened outside as the
/// navigation hook did before (see above), while a frame's load goes on in its frame. A navigation away that gets no
/// answer at all (a name that does not resolve) is opened outside too, and WebKitGTK draws no error page over the
/// editor for it. Called once per window, after the window is built.
#[cfg(target_os = "linux")]
pub(crate) fn watch_leaving(window: &tauri::Webview, origin: &Url) {
    use webkit2gtk::glib::prelude::*;
    use webkit2gtk::{
        PolicyDecisionExt, PolicyDecisionType, ResponsePolicyDecision, ResponsePolicyDecisionExt,
        URIRequestExt, WebViewExt,
    };

    let app = window.app_handle().clone();
    let label = window.label().to_string();
    let origin = origin.clone();
    let _ = window.with_webview(move |webview| {
        let view = webview.inner();
        let answered = (app.clone(), label.clone(), origin.clone());
        view.connect_decide_policy(move |_view, decision, kind| {
            let (app, label, origin) = &answered;
            if kind != PolicyDecisionType::Response {
                return false;
            }
            let Some(answer) = decision.downcast_ref::<ResponsePolicyDecision>() else {
                return false;
            };
            let url = answer
                .request()
                .and_then(|request| request.uri())
                .and_then(|uri| Url::parse(&uri).ok());
            let Some(url) =
                url.filter(|url| answer.is_main_frame_main_resource() && !page_keeps(url, origin))
            else {
                return false;
            };
            decision.ignore();
            take_out(app, label, &url);
            true
        });
        view.connect_load_failed(move |_view, _event, failing, error| {
            let Ok(url) = Url::parse(failing) else {
                return false;
            };
            // One turned away at its answer has opened already (a policy error), and a cancelled one went nowhere.
            if page_keeps(&url, &origin)
                || !decided_at_answer(&url, true)
                || !crate::offline::unreachable_on_webkit(error)
            {
                return false;
            }
            take_out(&app, &label, &url);
            true
        });
    });
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn watch_leaving(_window: &tauri::Webview, _origin: &Url) {}

/// A link out of page `label`: a tab beside a sandbox in Intentic Browser's own window (browser/editor.rs), and the
/// reader's default browser from every other page.
pub(crate) fn take_out(app: &AppHandle, label: &str, url: &Url) {
    if !crate::seams::browser().leaves(app, label, url) {
        open_in_browser(app, url.as_str());
    }
}

/// Open a link in the default browser (on Intentic OS's screen, a web page on the app's link card: shell.rs
/// `open_link`), off the webview thread. The workspace webview has no IPC surface, so this is the only way out for a
/// link that leaves the app.
///
/// What arrives here is a navigation or a `window.open`, NEVER a `target="_blank"` press: WebView2 raises its
/// new-window event for `window.open` and for a named target, and for `_blank` raises nothing at all, so that
/// press dies inside the webview. The page re-issues those as `window.open` before they are lost (`_editor/web`,
/// `environments/desktop.ts` `installDesktopLinks`), which is why every `target="_blank"` in the app reaches
/// this function at all.
pub(crate) fn open_in_browser(app: &AppHandle, url: &str) {
    if !openable(url) {
        eprintln!("refused to hand a link to the machine: {url} (only http, https, mailto and tel leave the app)");
        return;
    }
    let app = app.clone();
    let url = url.to_string();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = crate::seams::screen().open_link(&app, &url) {
            eprintln!("could not open link: {url} ({error})");
        }
    });
}

/// Whether a link may be handed to the machine's own opener: a web page, a mail draft, a call. Any other scheme
/// names a handler on the machine (`file:`, `search-ms:`, `ms-msdt:`, an app's own protocol), and a page this app
/// frames (an agent-written HTML preview, a dev server's preview, both allowed popups) can raise a navigation or a
/// `window.open` for one. The page's own filter (`_editor/web` `environments/desktop.ts` `OPENABLE`) covers only
/// its Ctrl/Shift-click and never runs inside a framed preview, so this is the one check every link out passes.
/// 2026-11-25: there was none, and every off-origin navigation and `window.open` reached the opener as it came.
pub(crate) fn openable(url: &str) -> bool {
    Url::parse(url).is_ok_and(|url| matches!(url.scheme(), "http" | "https" | "mailto" | "tel"))
}

/// The origin the page is served from, which is also the one origin whose links stay inside a page window.
pub(crate) fn app_origin(state: &AppState) -> Url {
    state.app_url().parse().unwrap_or_else(|_| {
        crate::state::APP_URL
            .parse()
            .expect("static app url parses")
    })
}

/* EVERY PAGE OF THE HOSTED EDITOR IS BUILT HERE — the workspace face, and each panel of it floating on its own. */

/// What a page of the hosted editor finds there before any script of its own runs, whatever draws it (browser/engine/page.rs
/// has another way to hand it over).
pub(crate) fn init_scripts(app: &AppHandle, label: &str, origin: &Url) -> Vec<String> {
    let state = app.state::<AppState>();
    let at = if crate::labels::is_editor_tab(label) {
        PageIn::Browser
    } else if label == WORKSPACE {
        PageIn::Frame {
            // Read as the page is built: a computer that takes up hosting later tells a workspace built after it.
            machine_face: crate::machine_face::FACE_BUILT && state.hosts_sandboxes(),
        }
    } else {
        PageIn::Window
    };
    let told = update_told(&crate::update::stage(app), false).map(str::to_string);
    let mut scripts = vec![
        workspace_init_script(&state.install_id(), told.as_deref(), at),
        // The look the reader was last seen in, on whichever of the app's pages: this origin's storage is not theirs, and
        // a first sandbox opened in a profile's daylight under a reader the app had just shown sanctum.
        look_init_script(state.ui_look()),
        crate::offline::init_script(origin),
    ];
    if label == WORKSPACE || at == PageIn::Browser {
        // A choice made on a local page while no such page was up, for it to take as its own (prefs.rs).
        scripts.push(super::prefs::workspace_init_script(app));
    }
    scripts
}

/// What the workspace and a floating panel have in common, which is everything but their window: the page's own dark
/// under it, the browser arguments, the page told what window it is in, and the same answer for every link out of it.
/// One chain for two builders, since the workspace is a webview in the frame ([`page_webview`]) and a floating panel a
/// window of its own ([`page_window`]), and Tauri's two builders share their methods but no trait.
macro_rules! hosted_page {
    ($builder:expr, $app:expr, $label:expr) => {{
        let app: &AppHandle = $app;
        let label: &str = $label;
        let state = app.state::<AppState>();
        let origin = app_origin(&state);
        let mut builder = $builder;
        for script in init_scripts(app, label, &origin) {
            builder = builder.initialization_script(script);
        }
        builder
            // The frame between "window mapped" and the REMOTE page's first paint, which is white by default and is
            // longest on the launch that has no HTTP cache to open from. The two local faces have always had this;
            // the windows that wait on a network were the ones without it. In the scheme the page was last seen in,
            // never a fixed one: this window used to open on near-black under a reader who had chosen daylight.
            .background_color(face_background(state.ui_mode()))
            // Windows uses either Tauri drag-drop or HTML5 drag-drop, never both.
            .disable_drag_drop_handler()
            // The windows this is actually for — see BROWSER_ARGS, and `loopbackUngated` in the init script, which
            // tells the page it was done.
            .additional_browser_args(BROWSER_ARGS)
            .on_navigation({
                let app = app.clone();
                let label = label.to_string();
                let origin = origin.clone();
                move |url| {
                    if url.scheme() == "intentic" {
                        // Handle off the navigation callback — creating a window inside the webview's navigation
                        // event would re-enter the webview (WebView2 COM re-entrancy).
                        let app = app.clone();
                        let label = label.clone();
                        let link = url.to_string();
                        tauri::async_runtime::spawn(async move {
                            // The one direction that is this app's own window navigating — the SPA's button.
                            crate::handle_intentic_link(&app, &link, Source::App { window: &label });
                        });
                        return false;
                    }
                    // The app's own pages stay ([`page_keeps`]); so, on WebKitGTK, does a web page until its answer says
                    // whether it is a frame's or the window's ([`watch_leaving`] takes the window's out there).
                    if page_keeps(url, &origin) || decided_at_answer(url, cfg!(target_os = "linux")) {
                        return true;
                    }
                    take_out(&app, &label, url);
                    false
                }
            })
            // Something on screen: this launch has reached the reader, even if what it shows is an error.
            .on_page_load({
                let origin = origin.clone();
                move |page, payload| match payload.event() {
                    PageLoadEvent::Started => {
                        crate::seams::browser().loads(page.app_handle(), page.label(), true);
                        super::chrome::page_loading(page.label());
                        crate::presence::page_loading(
                            page.app_handle(),
                            page.label(),
                            payload.url(),
                            &origin,
                        );
                    }
                    PageLoadEvent::Finished => {
                        crate::seams::browser().loads(page.app_handle(), page.label(), false);
                        crate::launch::reached(crate::launch::Stage::Shown);
                    }
                }
            })
            // A `window.open`: the page floating one of its own panels gets a window of this app's (its browser
            // popup, done natively); anything else opened this way leaves for the browser. Denied either way — the
            // window the page gets is built by this app, off the callback, for the same re-entrancy reason as above.
            .on_new_window({
                let app = app.clone();
                let label = label.to_string();
                move |url, features| {
                    let (size, position) = (features.size(), features.position());
                    new_window(&app, &label, url, &origin, size, position);
                    NewWindowResponse::Deny
                }
            })
    }};
}

/// The workspace face's webview, added to the frame (frame.rs `add_face`), whose window draws no platform title bar.
pub(crate) fn page_webview(app: &AppHandle, label: &str, url: Url) -> WebviewBuilder<tauri::Wry> {
    hosted_page!(
        WebviewBuilder::new(label, WebviewUrl::External(url)),
        app,
        label
    )
}

/// A floating panel's window.
fn page_window<'a>(
    app: &'a AppHandle,
    label: &str,
    url: Url,
) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    hosted_page!(
        WebviewWindowBuilder::new(app, label, WebviewUrl::External(url)),
        app,
        label
    )
    .title("Intentic")
    /* NO PLATFORM TITLE BAR ON ANY WINDOW OF THE PAGE — see [`WindowVerb`] for the bar the page draws in its place. */
    .decorations(false)
    .shadow(true)
}

/* A PANEL IN A WINDOW OF ITS OWN. */

/// Page `label`, one of `origin`'s, opens a window on `url`, off the callback it says so in.
pub(crate) fn new_window(
    app: &AppHandle,
    label: &str,
    url: Url,
    origin: &Url,
    size: Option<LogicalSize<f64>>,
    position: Option<tauri::LogicalPosition<f64>>,
) {
    let Some(panel) = floating_panel(&url, origin) else {
        return take_out(app, label, &url);
    };
    let (app, label) = (app.clone(), label.to_string());
    tauri::async_runtime::spawn(async move {
        // In the browser's window, where a sandbox's own pages are tabs, this is one too.
        let own = size.map(|size| (size.width, size.height));
        if !crate::seams::browser().floats(&app, &label, &url, own) {
            show_floating(&app, &panel, url, size, position);
        }
    });
}

/// The panel a `window.open` names, when it is the page floating one of its own panels: `/floating/<panel>`
/// under the app's origin (and under its path, where the page is served under one). Anything else — another
/// origin, a page of the app opened "in a new tab" — is not one, and goes to the browser as it always has.
fn floating_panel(url: &Url, app_origin: &Url) -> Option<String> {
    if !matches!(url.scheme(), "http" | "https") || url.origin() != app_origin.origin() {
        return None;
    }
    let panel = url
        .path()
        .strip_prefix(app_origin.path().trim_end_matches('/'))?
        .strip_prefix("/floating/")?;
    // One lowercase word: the route's own regex admits exactly that, and the label is built from it.
    (!panel.is_empty() && panel.bytes().all(|byte| byte.is_ascii_lowercase()))
        .then(|| panel.to_string())
}

fn floating_label(panel: &str) -> String {
    format!("{FLOATING}{panel}")
}

/// "Intentic · Chat": what the taskbar and alt-tab call the window, since a frameless window has no bar of its
/// own to read the page's `document.title` off.
fn floating_title(panel: &str) -> String {
    let mut letters = panel.chars();
    match letters.next() {
        Some(first) => format!(
            "Intentic · {}{}",
            first.to_ascii_uppercase(),
            letters.as_str()
        ),
        None => "Intentic".to_string(),
    }
}

/// Raise the floating window for `panel`, building it if there is none: the page never asks twice while one
/// is up (it raises the one it can see instead), so a second ask is a page that lost sight of it. Size and
/// position are what the page put in `window.open`'s features — the frame it remembered for that panel.
fn show_floating(
    app: &AppHandle,
    panel: &str,
    url: Url,
    size: Option<LogicalSize<f64>>,
    position: Option<tauri::LogicalPosition<f64>>,
) {
    let label = floating_label(panel);
    if let Some(window) = app.get_webview_window(&label) {
        raise(Press::by(Asked::Page), window.as_ref());
        return;
    }
    let size = size.unwrap_or_else(|| LogicalSize::new(FLOATING_SIZE.0, FLOATING_SIZE.1));
    let mut builder = page_window(app, &label, url)
        .title(floating_title(panel))
        .inner_size(size.width, size.height)
        .min_inner_size(FLOATING_MIN.0, FLOATING_MIN.1);
    builder = match position {
        Some(position) => builder.position(position.x, position.y),
        None => builder.center(),
    };
    match builder.build() {
        Ok(window) => {
            crate::webview_sync::watch(&window.as_ref().window());
            crate::shown::watch(&window.as_ref().window());
            // A page that cannot be reached gets the app's own screen, not the browser's (offline.rs).
            crate::offline::watch(window.as_ref(), &app_origin(&app.state::<AppState>()));
            // A frame of the page stays in its frame; only the window leaving the page goes outside.
            watch_leaving(window.as_ref(), &app_origin(&app.state::<AppState>()));
            // A big drop on the explorer, copied into a sandbox on this computer by the app (drop_copy.rs).
            crate::drop_copy::watch(window.as_ref(), &app_origin(&app.state::<AppState>()));
            let handle = app.clone();
            let own = label.clone();
            window.on_window_event(move |event| match event {
                /* WHAT THE PAGE'S MAXIMISE BUTTON DRAWS FOLLOWS THE WINDOW, NOT THE PRESS. */
                WindowEvent::Resized(_) => {
                    if let Some(page) = handle.get_webview(&own) {
                        announce_frame(&page, false);
                    }
                }
                // Closing IS docking: the page in it stops announcing its claim and the workspace draws the
                // panel again (the SPA's floating.ts). Nothing is asked and nothing is hidden — a panel is
                // reopened by popping it out again, not from the tray.
                WindowEvent::Destroyed => forget_chrome(&own),
                _ => {}
            });
            arm_frame_fallback(app, &label);
            let _ = window.set_focus();
        }
        Err(error) => eprintln!("floating window for {panel} failed to open: {error}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn origin(url: &str) -> Url {
        url.parse().unwrap()
    }

    #[test]
    fn same_origin_http_stays_in_the_webview() {
        let app = origin("https://app.intentic.dev");
        assert!(stays_in_webview(
            &origin("https://app.intentic.dev/capabilities/github"),
            &app
        ));
    }

    #[test]
    fn a_provider_token_page_leaves_the_webview() {
        let app = origin("https://app.intentic.dev");
        assert!(!stays_in_webview(
            &origin("https://github.com/settings/tokens/new"),
            &app
        ));
    }

    #[test]
    fn localhost_dev_origin_matches_itself() {
        let app = origin("http://localhost:47146");
        assert!(stays_in_webview(
            &origin("http://localhost:47146/capabilities/github"),
            &app
        ));
        assert!(!stays_in_webview(
            &origin("https://github.com/settings/tokens/new"),
            &app
        ));
    }

    #[test]
    fn only_web_mail_and_call_links_reach_the_machine() {
        for url in [
            "https://github.com/settings/tokens/new",
            "http://localhost:3000/",
            "mailto:support@intentic.dev",
            "tel:+48123456789",
        ] {
            assert!(openable(url), "{url} should open");
        }
        for url in [
            "file://///attacker.example/share/run.exe",
            "file:///C:/Windows/System32/calc.exe",
            "search-ms:query=x&crumb=location:\\\\attacker.example\\share",
            "ms-msdt:/id PCWDiagnostic",
            "vscode://file/etc/passwd",
            "javascript:alert(1)",
            "not a url",
        ] {
            assert!(!openable(url), "{url} should be refused");
        }
    }

    /* ON WEBKITGTK A WEB PAGE WAITS FOR ITS ANSWER: a frame's load is asked about as the window's own is. */
    #[test]
    fn a_web_page_waits_for_its_answer_where_frames_are_asked_about_too() {
        for url in [
            "https://preview-site--landing-6e770be08898.sbx.intentic.dev/",
            "http://localhost:3000/",
        ] {
            assert!(decided_at_answer(&origin(url), true), "{url}");
            // WebView2 asks about the window's navigations alone: decided at once, as before.
            assert!(!decided_at_answer(&origin(url), false), "{url}");
        }
        // Nothing answers a mail or a call: decided at once everywhere.
        for url in [
            "mailto:support@intentic.dev",
            "tel:+48123456789",
            "file:///etc/passwd",
        ] {
            assert!(!decided_at_answer(&origin(url), true), "{url}");
        }
    }

    #[test]
    fn the_page_keeps_its_own_origin_and_nothing_else_of_the_web() {
        let app = origin("https://app.intentic.dev");
        assert!(page_keeps(
            &origin("https://app.intentic.dev/browsers/yours"),
            &app
        ));
        assert!(page_keeps(&origin("about:blank"), &app));
        assert!(!page_keeps(
            &origin("https://preview-site--landing-6e770be08898.sbx.intentic.dev/"),
            &app
        ));
        assert!(!page_keeps(&origin("https://www.wp.pl/"), &app));
    }

    #[test]
    fn mailto_leaves_the_webview() {
        let app = origin("https://app.intentic.dev");
        assert!(!stays_in_webview(
            &origin("mailto:support@intentic.dev"),
            &app
        ));
    }

    /* THE ONE `window.open` THAT GETS A WINDOW OF THIS APP'S: the page floating a panel of its own. */
    #[test]
    fn a_panel_of_the_page_floats_into_a_window_of_this_app() {
        let app = origin("https://app.intentic.dev");
        assert_eq!(
            floating_panel(&origin("https://app.intentic.dev/floating/chat"), &app).as_deref(),
            Some("chat")
        );
        assert_eq!(
            floating_panel(
                &origin("http://localhost:47146/floating/terminal"),
                &origin("http://localhost:47146")
            )
            .as_deref(),
            Some("terminal")
        );
        // Served under a path, the panel is under that path too.
        assert_eq!(
            floating_panel(
                &origin("https://example.dev/app/floating/browsers"),
                &origin("https://example.dev/app/")
            )
            .as_deref(),
            Some("browsers")
        );
    }

    #[test]
    fn every_other_new_window_is_the_browsers() {
        let app = origin("https://app.intentic.dev");
        for url in [
            // A page of the app opened "in a new tab" is still a tab, not a panel.
            "https://app.intentic.dev/agents",
            "https://app.intentic.dev/floating/",
            "https://app.intentic.dev/floating/chat/extra",
            "https://app.intentic.dev/floating/Chat",
            "https://app.intentic.dev/floating/chat-2",
            // The same path on somebody else's origin is somebody else's page.
            "https://evil.example/floating/chat",
            "http://app.intentic.dev/floating/chat",
            "https://app.intentic.dev/app/floating/chat",
        ] {
            assert_eq!(floating_panel(&origin(url), &app), None, "{url}");
        }
    }

    #[test]
    fn a_floating_window_is_labelled_and_titled_after_its_panel() {
        assert_eq!(floating_label("chat"), "floating-chat");
        assert_eq!(floating_title("chat"), "Intentic · Chat");
        assert_eq!(floating_title("browsers"), "Intentic · Browsers");
    }
}
