//! A tab's page: a webview of its own, laid over the rectangle the app's page leaves for it, and granted nothing (no
//! capability names a `page-` label, so it reaches no command of the app). Its profile is the browser's own, apart from
//! every page of the app: a site's cookies and the workspace's session never share a store.
//!
//! The engine is the system's: WebView2 on Windows, WebKitGTK on Linux. Everything that differs between the two is in
//! this file, so another engine is another version of it.

use super::address::{goes, Goes};
use super::drops::{self, Onto};
use super::find::Way;
use super::keys::{self, Held, Key};
use super::stage::{Cut, Place};
use super::view::View;
use super::{hear, opened_by_page, pressed, Word};
use std::path::PathBuf;
use tauri::webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Url, Webview, WebviewUrl, Wry};

pub use crate::labels::SITE as LABEL;

/// The label of tab `id`'s webview.
pub fn label(id: u32) -> String {
    format!("{LABEL}{id}")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    Back,
    Forward,
    Reload,
    Stop,
}

/// Where a page keeps its cookies, its storage and its cache.
pub enum Session {
    /// The browser's own folder.
    Kept(PathBuf),
    /// Nowhere: in memory, shared by the private tabs, these among them, and gone with the last of them.
    Private(Vec<u32>),
}

/// The engine's switches. Said whole, since the ones wry says by itself turn Windows' check of dangerous sites and
/// downloads off and let every site play sound unasked, neither of which a browser does; what is left of them hides
/// two of Edge's own buttons over a page.
#[cfg(windows)]
const SWITCHES: &str = "--disable-features=msWebOOUI,msPdfOOUI";

fn builder(
    app: &AppHandle,
    id: u32,
    url: Url,
    session: &Session,
    profile: PathBuf,
) -> WebviewBuilder<Wry> {
    let page = WebviewBuilder::new(label(id), WebviewUrl::External(url));
    let page = match session {
        Session::Kept(folder) => page.data_directory(folder.clone()),
        // WebView2 keeps one private session beside each folder, which every private page on it shares.
        Session::Private(_) if cfg!(windows) => page.data_directory(profile).incognito(true),
        Session::Private(others) => native::joined(app, page.incognito(true), others),
    };
    // The same for every page of the profile, or the engine makes none.
    #[cfg(windows)]
    let page = page
        .additional_browser_args(SWITCHES)
        .browser_extensions_enabled(true)
        .initialization_script(super::extensions::store::SCRIPT);
    // Here and not once the page is up: only of these is the engine waited for until it has them.
    #[cfg(windows)]
    let page = {
        let private = matches!(session, Session::Private(_));
        match super::blocker::disguise::for_every_page(app, private) {
            Some(script) => page.initialization_script_for_all_frames(script),
            None => page,
        }
    };
    let page = page
        // A file dropped on a page is the page's, as in any browser.
        .disable_drag_drop_handler()
        .zoom_hotkeys_enabled(true)
        .focused(false)
        .on_document_title_changed({
            let app = app.clone();
            move |_, title| hear(&app, id, Word::Title(title))
        })
        .on_page_load({
            let app = app.clone();
            move |_, payload| {
                hear(&app, id, Word::Address(payload.url().to_string()));
                hear(
                    &app,
                    id,
                    Word::Loading(matches!(payload.event(), PageLoadEvent::Started)),
                );
            }
        })
        .on_navigation({
            let app = app.clone();
            move |url| match goes(url) {
                Goes::Here => true,
                Goes::App => {
                    // Off the navigation callback, as every intentic:// link is (windows/hosted.rs).
                    let (app, link) = (app.clone(), url.to_string());
                    tauri::async_runtime::spawn(async move {
                        crate::handle_intentic_link(
                            &app,
                            &link,
                            crate::setup_link::Source::External,
                        );
                    });
                    false
                }
                Goes::System => {
                    use tauri_plugin_opener::OpenerExt;
                    let _ = app.opener().open_url(url.as_str(), None::<&str>);
                    false
                }
                Goes::Refused => {
                    drops::left_to_engine(&app, id, url);
                    false
                }
            }
        })
        .on_new_window({
            let app = app.clone();
            move |url, features| {
                if super::blocker::is_advert(&app, id, url.as_str()) {
                    return NewWindowResponse::Deny;
                }
                // A window asked for with a size is a popup, most often a sign-in that answers the page that opened it
                // (`window.opener`), which only the engine's own window keeps. Anything else is a tab.
                if features.size().is_some() {
                    // Which has nobody to answer once the page has gone.
                    use tauri::Manager;
                    app.state::<super::Browser>().stands().busy(id);
                    return NewWindowResponse::Allow;
                }
                opened_by_page(&app, id, url.as_str());
                drops::left_to_engine(&app, id, &url);
                NewWindowResponse::Deny
            }
        });
    saves(app, page)
}

/// `page` with somewhere to keep what is downloaded from it. WebKitGTK draws no downloads and asks where; WebView2 is heard
/// once the page is there (`lay_over`), since only its own object for one says how far it is.
#[cfg(not(target_os = "linux"))]
pub fn saves(_app: &AppHandle, page: WebviewBuilder<Wry>) -> WebviewBuilder<Wry> {
    page
}

#[cfg(target_os = "linux")]
pub fn saves(app: &AppHandle, page: WebviewBuilder<Wry>) -> WebviewBuilder<Wry> {
    page.on_download({
        let app = app.clone();
        move |page, event| {
            use super::downloads;
            use tauri::webview::DownloadEvent;
            match event {
                DownloadEvent::Requested { url, destination } => {
                    let name = destination
                        .file_name()
                        .map_or_else(|| "download".into(), std::ffi::OsStr::to_os_string);
                    // A tab's page and a document's both end in the tab's number.
                    let tab = page
                        .label()
                        .rsplit('-')
                        .next()
                        .and_then(|id| id.parse().ok());
                    let to = downloads::begin(&app, tab, url.as_str(), std::path::Path::new(&name));
                    if let Some(to) = to {
                        *destination = to;
                    }
                }
                // How much there was of it is not said, and its file says it as well.
                DownloadEvent::Finished {
                    path: Some(file),
                    success,
                    ..
                } => {
                    let state = if success {
                        downloads::State::Done
                    } else {
                        downloads::State::Failed
                    };
                    let size = std::fs::metadata(&file).map_or(0, |file| file.len());
                    downloads::heard(&app, &file, size, None, state);
                }
                _ => {}
            }
            true
        }
    })
}

/// Tab `id`'s page, built in `host`'s window and out of sight until it is placed, as large as it will be there: a page laid
/// out at another size is laid out twice. On the main thread.
pub fn build(
    app: &AppHandle,
    host: &View,
    id: u32,
    url: Url,
    session: &Session,
    place: Option<Place>,
) -> tauri::Result<View> {
    // The lists are read while the engine makes the page.
    super::blocker::start(app);
    match host {
        View::Webview(host) => in_webview(app, host, id, url, session, place).map(View::Webview),
        #[cfg(target_os = "linux")]
        View::Engine(host) => {
            let private = matches!(session, Session::Private(_));
            if !private {
                super::passwords::page_up(app);
            }
            let kind = super::engine::Kind::Web { private };
            let page = super::engine::open(app, host, id, kind, url.as_str());
            Ok(View::Engine(page))
        }
    }
}

fn in_webview(
    app: &AppHandle,
    host: &Webview,
    id: u32,
    url: Url,
    session: &Session,
    place: Option<Place>,
) -> tauri::Result<Webview> {
    let window = host.window();
    let profile = {
        use tauri::Manager;
        app.state::<super::Browser>().profile.clone()
    };
    // WebView2 goes nowhere yet: what is asked for before its requests are heard is asked for as it is.
    #[cfg(windows)]
    let (url, to) = (
        Url::parse("about:blank").map_err(tauri::Error::InvalidUrl)?,
        url,
    );
    let page = window.add_child(
        drops::taught(builder(app, id, url, session, profile)),
        LogicalPosition::new(0.0, 0.0),
        size_at(place),
    )?;
    let _ = page.hide();
    lay_over(app, host, &page, id);
    native::listen(app, &page, id);
    super::menu::watch(app, &page, Some(id));
    drops::watch(app, &page, Onto::Tab(id));
    crate::frame::borders(&window, &page);
    let private = matches!(session, Session::Private(_));
    super::looks::page_up(app, &page, id, private);
    super::blocker::page_up(app, &page, id, private);
    if let Some(script) = super::passwords::script(app, private) {
        native::with_passwords(app, &page, id, script);
    }
    if !private {
        #[cfg(windows)]
        super::extensions::store::listen(app, &page, id);
        super::extensions::page_up(app);
        super::passwords::page_up(app);
    }
    #[cfg(windows)]
    super::blocker::set_out(app, &page, id, private, to);
    Ok(page)
}

/// How large a page is made that will be laid at `place`, or before anything says where.
pub fn size_at(place: Option<Place>) -> LogicalSize<f64> {
    place.map_or(LogicalSize::new(800.0, 600.0), |place| {
        LogicalSize::new(place.width, place.height)
    })
}

/// Page `id`, just made in `host`'s window, over the host's own, the browser's keys heard in it, and on WebView2 what it has
/// the person keep.
pub fn lay_over(app: &AppHandle, host: &Webview, page: &Webview, id: u32) {
    native::settle(host, page);
    native::hear_keys(app, page, id);
    #[cfg(windows)]
    super::downloads::watch(app, page, Some(id));
}

/// Where tab `id`'s page is and has been is heard from here on, of one that nothing else of a site's is heard of: the
/// editor's (editor.rs).
pub fn hear_steps(app: &AppHandle, page: &Webview, id: u32) {
    native::hear_steps(app, page, id);
}

/// `page` in `host`'s window, as it stands where it comes from another: what it shows, plays and has typed in it goes on.
/// Whether it is there: a page of one engine's in a window of another's is closed, to be built again. On the main thread.
pub fn rehost(host: &View, page: &View) -> bool {
    if page.is_in(host) {
        return true;
    }
    match (host, page) {
        (View::Webview(host), View::Webview(page)) => {
            let window = host.window();
            if let Err(error) = page.reparent(&window) {
                eprintln!("intentic: a page could not be moved to another window: {error}");
                return true;
            }
            native::settle(host, page);
            crate::frame::borders(&window, page);
            true
        }
        #[cfg(target_os = "linux")]
        (View::Engine(host), View::Engine(page)) => {
            page.go_to(host);
            true
        }
        #[cfg(target_os = "linux")]
        _ => {
            page.close();
            false
        }
    }
}

/// Lays `page` at `place` of `host` with `cuts` out of it; not `seen`, it is there and draws, and is not to be seen yet.
pub fn draw(host: &View, page: &View, place: Place, cuts: &[Cut], seen: bool) {
    match (host, page) {
        (View::Webview(host), View::Webview(page)) => native::place(host, page, place, cuts, seen),
        // The engine lays all of a window's pages at once (engine/window.rs `laid`).
        #[cfg(target_os = "linux")]
        _ => {}
    }
}

/// Answers once the page has drawn what it shows: two frames, once it has a first word or picture of its own or is read to
/// its end. Before its site has answered there is no page to ask, which it says at once.
const DRAWN: &str = r#"
if (location.href === "about:blank") return "blank";
const frame = () => new Promise((drawn) => requestAnimationFrame(drawn));
const until = performance.now() + 2000;
while (performance.now() < until && document.readyState !== "complete" && performance.getEntriesByType("paint").length === 0) await frame();
await frame();
await frame();
return "drawn";
"#;

/// Whether `page` has something to be seen now. One that never answers is taken to, better seen late than never; one that
/// went on to another page as it was asked is not, and is asked again as that one comes (`hear`).
pub async fn has_drawn(page: &View) -> bool {
    let (say, heard) = tokio::sync::oneshot::channel();
    run(page, DRAWN.to_string(), say);
    let limit = std::time::Duration::from_millis(2500);
    match tokio::time::timeout(limit, heard).await {
        Ok(answer) => matches!(answer, Ok(Ok(said)) if said == "drawn"),
        Err(_) => true,
    }
}

/// How large `host` is drawn, in the window's own pixels; 0 when it does not say.
#[cfg(not(target_os = "linux"))]
pub fn size_of(host: &Webview) -> (f64, f64) {
    let scale = host.window().scale_factor().unwrap_or(1.0);
    host.size().map_or((0.0, 0.0), |size| {
        let size = size.to_logical::<f64>(scale);
        (size.width, size.height)
    })
}

/// Says whether nothing is heard from `page` and it hears and sees nothing; `said` is dropped unheard where it goes away
/// first, or its engine cannot tell.
pub fn quiet(page: &View, said: Quiet) {
    match page {
        View::Webview(page) => native::quiet(page, said),
        #[cfg(target_os = "linux")]
        View::Engine(sheet) => {
            let _ = said.send(sheet.is_quiet());
        }
    }
}

/// The process `page` runs in ends now, on an engine that would keep it for the next page of the same site, with all the
/// memory it had, for half an hour. Any other's goes with the page. On the main thread.
pub fn end(page: &View) {
    match page {
        View::Webview(page) => native::end(page),
        #[cfg(target_os = "linux")]
        View::Engine(_) => {}
    }
}

/// Where a page has been, by what Chromium answers `Page.getNavigationHistory`. Pure.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
pub fn stops_in(been: &serde_json::Value) -> Option<Word> {
    let at = usize::try_from(been["currentIndex"].as_u64()?).ok()?;
    let list: Vec<&str> = been["entries"]
        .as_array()?
        .iter()
        .map(|stop| stop["url"].as_str().unwrap_or_default())
        .collect();
    // Every page begins on a blank one here, which is no place it has been.
    let blank = |url: &&str| url.is_empty() || *url == "about:blank";
    let before = list.iter().take(at).filter(|url| blank(url)).count();
    let list = list.iter().filter(|url| !blank(url));
    Some(Word::Stops {
        list: list.map(ToString::to_string).collect(),
        at: at - before,
    })
}

/// The label of an extension's panel (extensions/popup.rs): a page's too, so granted nothing either.
#[cfg(windows)]
pub fn panel_label(id: u32) -> String {
    format!("{LABEL}panel-{id}")
}

/// A page on the browser's own profile that is no tab.
#[cfg(windows)]
pub fn panel(app: &AppHandle, label: &str, url: Url) -> WebviewBuilder<Wry> {
    use tauri::Manager;
    WebviewBuilder::new(label, WebviewUrl::External(url))
        .data_directory(app.state::<super::Browser>().profile.clone())
        .additional_browser_args(SWITCHES)
        .browser_extensions_enabled(true)
        .disable_drag_drop_handler()
        .focused(false)
}

#[cfg(windows)]
pub fn watch_keys(app: &AppHandle, host: &Webview) {
    native::watch_keys(app, host);
}

pub fn step(page: &View, step: Step) {
    match page {
        View::Webview(page) => native::step(page, step),
        #[cfg(target_os = "linux")]
        View::Engine(sheet) => sheet.step(step),
    }
}

/// A page as large as it was made. WebKitGTK does not say how large one is, so nobody is offered it there.
pub fn reset_zoom(page: &View) {
    match page {
        View::Webview(page) => {
            let _ = page.set_zoom(1.0);
        }
        #[cfg(target_os = "linux")]
        View::Engine(sheet) => sheet.reset_zoom(),
    }
}

/// Marks `text` wherever it stands in tab `id`'s page, and goes to one of them: a `step` on from the last, or anew. What it
/// finds is said to find.rs `found`.
pub fn find(page: &View, id: u32, text: &str, step: Option<Way>) {
    match page {
        View::Webview(page) => native::find(page, id, text.to_string(), step),
        #[cfg(target_os = "linux")]
        View::Engine(sheet) => sheet.find(text, step),
    }
}

/// No more of it. The one it was at last stays selected.
pub fn find_end(page: &View) {
    match page {
        View::Webview(page) => native::find_end(page),
        #[cfg(target_os = "linux")]
        View::Engine(sheet) => sheet.find_end(),
    }
}

/// Whether the engine has a field of its own for that, with the keys to it.
pub fn finds_itself(_page: &View) -> bool {
    cfg!(not(target_os = "linux"))
}

/// Puts that field up. On the main thread.
pub fn find_own(page: &View) {
    #[cfg(windows)]
    {
        let View::Webview(page) = page;
        native::find_own(page);
    }
    #[cfg(not(windows))]
    let _ = page;
}

/// What the page shows now, as a JPEG: drawn by the host in the page's place while something of its own lies over it,
/// which no HTML of the app's can do over another webview. None where the engine has no picture to give.
pub async fn picture(page: &View) -> Option<Vec<u8>> {
    let (said, heard) = tokio::sync::oneshot::channel();
    match page {
        View::Webview(page) => native::picture(page, said),
        #[cfg(target_os = "linux")]
        View::Engine(sheet) => return sheet.picture().await,
    }
    heard.await.ok().flatten()
}

type Said = tokio::sync::oneshot::Sender<Option<Vec<u8>>>;

type Quiet = tokio::sync::oneshot::Sender<bool>;

type Cleared = tokio::sync::oneshot::Sender<Result<(), String>>;

/// Forgets everything `site` keeps in the session `page` is in: its cookies, its storage and what it cached.
pub async fn clear(page: &View, site: &str) -> Result<(), String> {
    let (said, heard) = tokio::sync::oneshot::channel();
    match page {
        View::Webview(page) => native::clear(page, site.to_string(), said),
        #[cfg(target_os = "linux")]
        View::Engine(sheet) => return super::cookies::clear(sheet, site).await,
    }
    heard
        .await
        .unwrap_or_else(|_| Err("The page went away before it was cleared.".into()))
}

/// The world agents' scripts run in (agent_access.rs): the page's document, and none of the page's own variables.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
pub const WORLD: &str = "intentic";

pub type Ran = tokio::sync::oneshot::Sender<Result<String, String>>;

/// Runs `body`, that of an async function answering text, in the page's document and a world of its own. `said` is dropped
/// unheard where the page goes away first.
pub fn run(page: &View, body: String, said: Ran) {
    match page {
        View::Webview(page) => native::run(page, body, said),
        #[cfg(target_os = "linux")]
        View::Engine(sheet) => sheet.run(WORLD, body, said),
    }
}

#[cfg(any(windows, target_os = "linux"))]
pub fn inline_png(bytes: &[u8]) -> String {
    use base64::Engine;
    format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    )
}

#[cfg(target_os = "linux")]
mod native {
    use super::super::permissions::{any_allowed, asked, Permission};
    use super::super::stands;
    use super::*;
    use gtk::glib::translate::ToGlibPtr;
    use gtk::prelude::*;
    use webkit2gtk::{
        BackForwardListExt, BackForwardListItemExt, FindControllerExt, MediaCaptureState,
        PermissionRequest, PermissionRequestExt, SettingsExt, UserMediaPermissionRequest,
        UserMediaPermissionRequestExt, WebContextExt, WebViewExt, WebsiteDataManagerExt,
        WebsiteDataManagerExtManual,
    };

    /// The window's own box stacks its children one above another, so the first page puts an overlay where the app's page
    /// was and both in it: the app's page fills it, each tab's lies over it.
    ///
    /// The app's page is drawn a second time, over the tab's, in each of the cuts: the one way it can be seen through a page
    /// that lies over it.
    fn overlay(host: &webkit2gtk::WebView) -> Option<gtk::Overlay> {
        let parent = host.parent()?;
        if let Ok(overlay) = parent.clone().downcast::<gtk::Overlay>() {
            return Some(overlay);
        }
        let column = parent.downcast::<gtk::Box>().ok()?;
        let at = column.child_position(host);
        let overlay = gtk::Overlay::new();
        overlay.set_no_show_all(true);
        column.remove(host);
        overlay.add(host);
        column.pack_start(&overlay, true, true, 0);
        column.reorder_child(&overlay, at);
        overlay.connect_local("draw", true, |given| {
            let overlay = given.first()?.get::<gtk::Overlay>().ok()?;
            let pen = given.get(1)?.get::<gtk::cairo::Context>().ok()?;
            let host = overlay.child()?;
            let cuts = CUTS.with_borrow(|cuts| cuts.get(&overlay.as_ptr().addr()).cloned());
            for cut in cuts.into_iter().flatten() {
                if pen.save().is_ok() {
                    rounded(&pen, cut);
                    pen.clip();
                    overlay.propagate_draw(&host, &pen);
                    let _ = pen.restore();
                }
            }
            Some(false.to_value())
        });
        // A face put out of sight hides its own widget (frame.rs), which must take the space and the tabs with it.
        host.bind_property("visible", &overlay, "visible")
            .flags(gtk::glib::BindingFlags::SYNC_CREATE)
            .build();
        Some(overlay)
    }

    thread_local! {
        /// The cuts in the page over each overlay's own, in the overlay's pixels.
        static CUTS: std::cell::RefCell<std::collections::HashMap<usize, Vec<Cut>>> =
            std::cell::RefCell::default();
    }

    fn rounded(pen: &gtk::cairo::Context, cut: Cut) {
        use std::f64::consts::{FRAC_PI_2, PI};
        let round = cut
            .round
            .min(cut.width / 2.0)
            .min(cut.height / 2.0)
            .max(0.0);
        let (left, top) = (cut.x + round, cut.y + round);
        let (right, bottom) = (cut.x + cut.width - round, cut.y + cut.height - round);
        pen.new_path();
        pen.arc(right, top, round, -FRAC_PI_2, 0.0);
        pen.arc(right, bottom, round, 0.0, FRAC_PI_2);
        pen.arc(left, bottom, round, FRAC_PI_2, PI);
        pen.arc(left, top, round, PI, PI + FRAC_PI_2);
        pen.close_path();
    }

    /// The page takes no press where it is cut, which the app's own under it does.
    fn pressed_through(view: &webkit2gtk::WebView, place: Place, cuts: &[Cut], seen: bool) {
        use gtk::cairo::{RectangleInt, Region};
        let Some(window) = view.window() else {
            return;
        };
        let whole = if seen {
            RectangleInt::new(0, 0, place.width as i32, place.height as i32)
        } else {
            RectangleInt::new(0, 0, 0, 0)
        };
        let region = Region::create_rectangle(&whole);
        for cut in cuts {
            let _ = region.subtract_rectangle(&RectangleInt::new(
                cut.x as i32,
                cut.y as i32,
                cut.width as i32,
                cut.height as i32,
            ));
        }
        window.input_shape_combine_region(&region, 0, 0);
    }

    pub fn settle(host: &Webview, page: &Webview) {
        let page = page.clone();
        let _ = host.with_webview(move |host| {
            // Both closures run on the main thread, which is the only one that may touch a widget: the guard holds it to that.
            let host = gtk::glib::thread_guard::ThreadGuard::new(host.inner());
            let _ = page.with_webview(move |page| {
                let page = page.inner();
                let Some(overlay) = overlay(host.get_ref()) else {
                    return;
                };
                if let Some(column) = page
                    .parent()
                    .and_then(|parent| parent.downcast::<gtk::Container>().ok())
                {
                    column.remove(&page);
                }
                page.set_size_request(-1, -1);
                page.set_halign(gtk::Align::Fill);
                page.set_valign(gtk::Align::Fill);
                // Out of a `show_all` over its window, which would bring every tab up at once.
                page.set_no_show_all(true);
                overlay.add_overlay(&page);
                overlay.set_overlay_pass_through(&page, true);
            });
        });
    }

    pub fn place(_host: &Webview, page: &Webview, place: Place, cuts: &[Cut], seen: bool) {
        let cuts = cuts.to_vec();
        let _ = page.with_webview(move |view| {
            let view = view.inner();
            // The window's own box, which the overlay both lie in fills: an overlay made a moment ago has no size yet.
            let (width, height) = view
                .parent()
                .and_then(|overlay| overlay.parent())
                .map_or((0, 0), |column| {
                    (column.allocated_width(), column.allocated_height())
                });
            let said = place;
            let place = said.over(f64::from(width));
            let cuts: Vec<Cut> = cuts
                .into_iter()
                .map(|cut| cut.over(said, f64::from(width)))
                .collect();
            // Held off all four sides: a web view asks for the width of what it shows, and one given a size to start from
            // is let grow to that, over whatever the app drew beside the page.
            let right = width - (place.x + place.width) as i32;
            let below = height - (place.y + place.height) as i32;
            view.set_margin_start(place.x as i32);
            view.set_margin_top(place.y as i32);
            view.set_margin_end(right.max(0));
            view.set_margin_bottom(below.max(0));
            // There and drawing, for what is not to be seen yet: a widget out of sight draws nothing.
            view.set_opacity(if seen { 1.0 } else { 0.0 });
            // By itself: `show_all`, which Tauri's own `show` calls, passes over a widget settled as this one is.
            view.show();
            pressed_through(&view, place, &cuts, seen);
            if let Some(overlay) = view.parent().filter(|_| seen) {
                let over: Vec<Cut> = cuts
                    .into_iter()
                    .map(|cut| Cut {
                        x: cut.x + place.x,
                        y: cut.y + place.y,
                        ..cut
                    })
                    .collect();
                CUTS.with_borrow_mut(|cuts| cuts.insert(overlay.as_ptr().addr(), over));
                overlay.queue_draw();
            }
        });
    }

    pub fn step(page: &Webview, step: Step) {
        let _ = page.with_webview(move |view| {
            let view = view.inner();
            match step {
                Step::Back => view.go_back(),
                Step::Forward => view.go_forward(),
                Step::Reload => view.reload(),
                Step::Stop => view.stop_loading(),
            }
        });
    }

    /// How WebKit is asked to look: whatever the case, and round from the end to the start.
    fn looks() -> u32 {
        (webkit2gtk::FindOptions::CASE_INSENSITIVE | webkit2gtk::FindOptions::WRAP_AROUND).bits()
    }

    pub fn find(page: &Webview, _id: u32, text: String, step: Option<Way>) {
        let _ = page.with_webview(move |view| {
            let Some(finder) = view.inner().find_controller() else {
                return;
            };
            match step {
                Some(Way::Next) => finder.search_next(),
                Some(Way::Back) => finder.search_previous(),
                None => finder.search(&text, looks(), u32::MAX),
            }
        });
    }

    /// What WebKit found, which it says of every look and step: how many there are, and never which of them it is at. Asked
    /// to count them besides, it leaves the marks of the words before where they were.
    fn hear_found(app: &AppHandle, view: &webkit2gtk::WebView, id: u32) {
        let Some(finder) = view.find_controller() else {
            return;
        };
        let on_none = app.clone();
        finder.connect_failed_to_find_text(move |_| {
            super::super::find::found(&on_none, id, 0, 0, true);
        });
        let app = app.clone();
        finder.connect_found_text(move |_, count| {
            super::super::find::found(&app, id, count, 0, true);
        });
    }

    pub fn find_end(page: &Webview) {
        let _ = page.with_webview(|view| {
            if let Some(finder) = view.inner().find_controller() {
                finder.search_finish();
            }
        });
    }

    fn encoded(
        surface: gtk::cairo::Surface,
        kind: &str,
        options: &[(&str, &str)],
    ) -> Option<Vec<u8>> {
        let image = gtk::cairo::ImageSurface::try_from(surface).ok()?;
        gtk::gdk::pixbuf_get_from_surface(&image, 0, 0, image.width(), image.height())?
            .save_to_bufferv(kind, options)
            .ok()
    }

    pub fn picture(page: &Webview, said: Said) {
        let _ = page.with_webview(move |view| {
            view.inner().snapshot(
                webkit2gtk::SnapshotRegion::Visible,
                webkit2gtk::SnapshotOptions::NONE,
                None::<&gtk::gio::Cancellable>,
                move |surface| {
                    let _ = said.send(
                        surface
                            .ok()
                            .and_then(|surface| encoded(surface, "jpeg", &[("quality", "85")])),
                    );
                },
            );
        });
    }

    pub fn end(page: &Webview) {
        let _ = page.with_webview(|view| view.inner().terminate_web_process());
    }

    pub fn quiet(page: &Webview, said: Quiet) {
        let _ = page.with_webview(move |view| {
            let view = view.inner();
            let off = |state| state == MediaCaptureState::None;
            let _ = said.send(
                !view.is_playing_audio()
                    && off(view.camera_capture_state())
                    && off(view.microphone_capture_state())
                    && off(view.display_capture_state()),
            );
        });
    }

    thread_local! {
        /// WebKit forgets a world the moment nothing refers to it, and what a script left there for the next one (the
        /// elements a snapshot numbered) with it. A script for that world, added to no page, refers to it.
        static WORLD_HELD: webkit2gtk::UserScript = webkit2gtk::UserScript::for_world(
            "",
            webkit2gtk::UserContentInjectedFrames::TopFrame,
            webkit2gtk::UserScriptInjectionTime::End,
            WORLD,
            &[],
            &[],
        );
    }

    pub fn run(page: &Webview, body: String, said: Ran) {
        let _ = page.with_webview(move |view| {
            WORLD_HELD.with(|_| ());
            view.inner().call_async_javascript_function(
                &body,
                None,
                Some(WORLD),
                None,
                None::<&gtk::gio::Cancellable>,
                move |answer| {
                    let _ = said.send(
                        answer
                            .map(|value| value.to_string())
                            .map_err(|error| error.to_string()),
                    );
                },
            );
        });
    }

    fn key_of(value: gtk::gdk::keys::Key) -> Option<Key> {
        use gtk::gdk::keys::constants as gdk;
        Some(match value {
            gdk::Tab | gdk::ISO_Left_Tab => Key::Tab,
            gdk::Page_Up => Key::PageUp,
            gdk::Page_Down => Key::PageDown,
            gdk::Left => Key::Left,
            gdk::Right => Key::Right,
            gdk::F3 => Key::F3,
            gdk::F5 => Key::F5,
            gdk::F6 => Key::F6,
            gdk::F9 => Key::F9,
            other => Key::Char(other.to_unicode()?.to_ascii_lowercase()),
        })
    }

    /// Runs the Passwords script on each page once it is read, and hears it (passwords.rs).
    pub fn with_passwords(app: &AppHandle, page: &Webview, id: u32, script: String) {
        use super::super::passwords::{heard, SAY, WORLD};
        use webkit2gtk::UserContentManagerExt;
        let (app, own) = (app.clone(), page.clone());
        let _ = page.with_webview(move |view| {
            let Some(manager) = view.inner().user_content_manager() else {
                return;
            };
            manager.connect_script_message_received(Some(SAY), move |_, said| {
                let Some(text) = said.js_value().map(|text| text.to_string()) else {
                    return;
                };
                let page = own.clone();
                heard(&app, id, &text, move |answer| {
                    let _ = page.with_webview(move |view| {
                        view.inner().call_async_javascript_function(
                            &answer,
                            None,
                            Some(WORLD),
                            None,
                            None::<&gtk::gio::Cancellable>,
                            |_| {},
                        );
                    });
                });
            });
            manager.register_script_message_handler_in_world(SAY, WORLD);
            manager.add_script(&webkit2gtk::UserScript::for_world(
                &script,
                webkit2gtk::UserContentInjectedFrames::TopFrame,
                webkit2gtk::UserScriptInjectionTime::End,
                WORLD,
                &[],
                &[],
            ));
        });
    }

    /// WebKit gives each private page a session of its own unless it is made related to one that has it.
    pub fn joined(
        app: &AppHandle,
        page: WebviewBuilder<Wry>,
        others: &[u32],
    ) -> WebviewBuilder<Wry> {
        use gtk::glib::thread_guard::ThreadGuard;
        use std::sync::{Arc, Mutex, PoisonError};
        use tauri::Manager;
        let Some(other) = others.iter().find_map(|id| app.get_webview(&label(*id))) else {
            return page;
        };
        // On the main thread already, where the closure runs before the call returns.
        let found = Arc::new(Mutex::new(None));
        let held = found.clone();
        let _ = other.with_webview(move |view| {
            *held.lock().unwrap_or_else(PoisonError::into_inner) =
                Some(ThreadGuard::new(view.inner()));
        });
        let view = found
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take()
            .map(ThreadGuard::into_inner);
        match view {
            Some(view) => page.with_related_view(view),
            None => page,
        }
    }

    /// The domain WebKit files a site's data under: the last labels of its host that one owner registers. WebKit names
    /// what it holds, so the site's is whichever of those names its host is, or is under.
    fn files_under(host: &str, name: &str) -> bool {
        host == name
            || host
                .strip_suffix(name)
                .is_some_and(|rest| rest.ends_with('.'))
    }

    pub fn clear(page: &Webview, site: String, said: Cleared) {
        let _ = page.with_webview(move |view| {
            let host = Url::parse(&site)
                .ok()
                .and_then(|url| url.host_str().map(str::to_string))
                .unwrap_or_default();
            let Some(manager) = view
                .inner()
                .context()
                .and_then(|context| context.website_data_manager())
            else {
                let _ = said.send(Err("This browser keeps nothing to clear.".into()));
                return;
            };
            let kinds = webkit2gtk::WebsiteDataTypes::ALL;
            let own = manager.clone();
            WebsiteDataManagerExt::fetch(
                &manager,
                kinds,
                None::<&gtk::gio::Cancellable>,
                move |held| {
                    let held = match held {
                        Ok(held) => held,
                        Err(error) => return drop(said.send(Err(error.to_string()))),
                    };
                    let of_site: Vec<_> = held
                        .into_iter()
                        .filter(|data| data.name().is_some_and(|name| files_under(&host, &name)))
                        .collect();
                    if of_site.is_empty() {
                        return drop(said.send(Ok(())));
                    }
                    own.remove(
                        kinds,
                        &of_site.iter().collect::<Vec<_>>(),
                        None::<&gtk::gio::Cancellable>,
                        move |done| {
                            let _ = said.send(done.map_err(|error| error.to_string()));
                        },
                    );
                },
            );
        });
    }

    /// What `request` wants, in this file's words; none for what is no question for a person.
    fn wanted(request: &PermissionRequest) -> Vec<Permission> {
        if let Some(media) = request.downcast_ref::<UserMediaPermissionRequest>() {
            // SAFETY: a plain getter on the request being delivered (microphone.rs, which has why).
            let screen = unsafe {
                webkit2gtk::ffi::webkit_user_media_permission_is_for_display_device(
                    media.to_glib_none().0,
                )
            } != 0;
            // A screen is picked in the desktop's own dialog, which is the question.
            return [
                (media.is_for_video_device() && !screen, Permission::Camera),
                (media.is_for_audio_device(), Permission::Microphone),
            ]
            .into_iter()
            .filter_map(|(wants, permission)| wants.then_some(permission))
            .collect();
        }
        if request.is::<webkit2gtk::GeolocationPermissionRequest>() {
            return vec![Permission::Geolocation];
        }
        if request.is::<webkit2gtk::NotificationPermissionRequest>() {
            return vec![Permission::Notifications];
        }
        Vec::new()
    }

    /// WebKit refuses whatever nobody answers.
    fn ask(
        app: &AppHandle,
        view: &webkit2gtk::WebView,
        id: u32,
        request: &PermissionRequest,
    ) -> bool {
        let page = view.uri().map(|uri| uri.to_string()).unwrap_or_default();
        // A page may name the cameras and the microphones once it may use one.
        if request.is::<webkit2gtk::DeviceInfoPermissionRequest>() {
            let known = [Permission::Camera, Permission::Microphone];
            if any_allowed(app, id, &page, &known) {
                request.allow();
            } else {
                request.deny();
            }
            return true;
        }
        // A game's hold on the pointer, let go with Escape, which every browser gives to a page that was clicked.
        if request.is::<webkit2gtk::PointerLockPermissionRequest>() {
            request.allow();
            return true;
        }
        let wants = wanted(request);
        if wants.is_empty() {
            return false;
        }
        let request = request.clone();
        asked(
            app,
            id,
            &page,
            wants,
            Box::new(move |yes| if yes { request.allow() } else { request.deny() }),
        );
        true
    }

    /// The sites that may notify, told to an engine that knows none of it: `Notification.permission` is read from this.
    fn know_notifying(app: &AppHandle, context: &webkit2gtk::WebContext) {
        use super::super::permissions::Setting;
        use tauri::Manager;
        let origins = |setting| -> Vec<webkit2gtk::SecurityOrigin> {
            app.state::<super::super::Browser>()
                .permissions()
                .with(Permission::Notifications, setting)
                .iter()
                .map(|site| webkit2gtk::SecurityOrigin::for_uri(site))
                .collect()
        };
        let (yes, no) = (origins(Setting::Allow), origins(Setting::Block));
        context.initialize_notification_permissions(
            &yes.iter().collect::<Vec<_>>(),
            &no.iter().collect::<Vec<_>>(),
        );
    }

    /// Where the page is, and where it has been.
    fn moved(app: &AppHandle, view: &webkit2gtk::WebView, id: u32) {
        if let Some(address) = view.uri() {
            hear(app, id, Word::Address(address.to_string()));
        }
        let Some(been) = view.back_forward_list() else {
            return;
        };
        // Each way the nearest is first.
        let before = been.back_list_with_limit(stands::BACK as u32);
        let after = been.forward_list_with_limit(stands::FORWARD as u32);
        let here = been.current_item();
        let list = before.iter().rev().chain(&here);
        let list = list.chain(&after);
        let list = list.filter_map(|stop| Some(stop.uri()?.to_string()));
        let (list, at) = (list.collect(), before.len());
        hear(app, id, Word::Stops { list, at });
    }

    pub fn hear_steps(app: &AppHandle, page: &Webview, id: u32) {
        let app = app.clone();
        let _ = page.with_webview(move |view| {
            let view = view.inner();
            // What a page does without loading (`history.pushState`) moves these too, where Tauri's events are silent.
            view.connect_uri_notify({
                let app = app.clone();
                move |view| moved(&app, view, id)
            });
            view.connect_is_loading_notify({
                let app = app.clone();
                move |view| moved(&app, view, id)
            });
            view.connect_web_process_terminated(move |_, _| hear(&app, id, Word::Crashed));
        });
    }

    pub fn listen(app: &AppHandle, page: &Webview, id: u32) {
        let icons = {
            use tauri::Manager;
            app.state::<super::super::Browser>().profile.join("icons")
        };
        let app = app.clone();
        let _ = page.with_webview(move |view| {
            let view = view.inner();
            // WebKit fetches no site icon until it is told where to keep them, once for the profile every tab shares.
            if let Some(context) = view.context() {
                if context.favicon_database_directory().is_none() {
                    context.set_favicon_database_directory(icons.to_str());
                    // Once for a session, as its icons are.
                    if !context.is_ephemeral() {
                        know_notifying(&app, &context);
                    }
                }
            }
            // Calls and meetings, which WebKit has and keeps from a page until it is told to.
            if let Some(settings) = WebViewExt::settings(&view) {
                settings.set_enable_media_stream(true);
                settings.set_enable_webrtc(true);
            }
            view.connect_permission_request({
                let app = app.clone();
                move |view, request| ask(&app, view, id, request)
            });
            view.connect_favicon_notify({
                let app = app.clone();
                move |view| {
                    let icon = view.favicon().and_then(|icon| encoded(icon, "png", &[]));
                    hear(
                        &app,
                        id,
                        Word::Icon(icon.as_deref().map_or_else(String::new, inline_png)),
                    );
                }
            });
            view.connect_web_process_terminated({
                let app = app.clone();
                move |_, _| hear(&app, id, Word::Crashed)
            });
            view.connect_load_changed({
                let app = app.clone();
                move |view, event| {
                    if event == webkit2gtk::LoadEvent::Started {
                        let to = view.uri().map(|uri| uri.to_string()).unwrap_or_default();
                        hear(&app, id, Word::Going(to));
                    }
                }
            });
            // What a page does without loading (`history.pushState`) moves this too, where Tauri's events are silent.
            view.connect_uri_notify({
                let app = app.clone();
                move |view| moved(&app, view, id)
            });
            view.connect_is_loading_notify({
                let app = app.clone();
                move |view| {
                    moved(&app, view, id);
                    hear(&app, id, Word::Loading(view.is_loading()));
                }
            });
        });
    }

    pub fn hear_keys(app: &AppHandle, page: &Webview, id: u32) {
        let app = app.clone();
        let _ = page.with_webview(move |view| {
            hear_found(&app, &view.inner(), id);
            let on_keys = app.clone();
            view.inner().connect_focus_in_event(move |_, _| {
                // Off the event: the window it is in is held by whoever moved the keyboard.
                let app = on_keys.clone();
                tauri::async_runtime::spawn(async move {
                    super::super::keys_in_pane(&app, id);
                });
                gtk::glib::Propagation::Proceed
            });
            let takes = move |event: &gtk::gdk::EventKey, is_left: bool| {
                let state = event.state();
                let held = Held {
                    ctrl: state.contains(gtk::gdk::ModifierType::CONTROL_MASK),
                    shift: state.contains(gtk::gdk::ModifierType::SHIFT_MASK),
                    alt: state.contains(gtk::gdk::ModifierType::MOD1_MASK),
                };
                key_of(event.keyval()).is_some_and(|key| {
                    keys::is_left_by_page(key, held) == is_left && pressed(&app, id, key, held)
                })
            };
            view.inner().connect_key_press_event({
                let takes = takes.clone();
                move |_, event| {
                    if takes(event, false) {
                        gtk::glib::Propagation::Stop
                    } else {
                        gtk::glib::Propagation::Proceed
                    }
                }
            });
            // WebKit takes every press to its page, and lets one through a second time that the page had no use for.
            view.inner()
                .connect_local("key-press-event", true, move |said| {
                    let event = said.get(1)?.get::<gtk::gdk::Event>().ok()?;
                    let event = event.downcast_ref::<gtk::gdk::EventKey>()?;
                    Some(takes(event, true).to_value())
                });
        });
    }
}

#[cfg(windows)]
mod native {
    use super::super::permissions::{asked, Permission};
    use super::super::pinned_site;
    use super::*;
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::{
        take_pwstr, AcceleratorKeyPressedEventHandler, CallDevToolsProtocolMethodCompletedHandler,
        CapturePreviewCompletedHandler, DOMContentLoadedEventHandler,
        DevToolsProtocolEventReceivedEventHandler, FaviconChangedEventHandler,
        FindStartCompletedHandler, FocusChangedEventHandler, GetFaviconCompletedHandler,
        HistoryChangedEventHandler, NavigationCompletedEventHandler,
        NavigationStartingEventHandler, PermissionRequestedEventHandler, ProcessFailedEventHandler,
        SourceChangedEventHandler, ZoomFactorChangedEventHandler,
    };
    use windows::core::{Interface, BOOL, HSTRING, PWSTR};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Com::{IStream, STREAM_SEEK_SET};

    // SAFETY, for every unsafe block here: calls on the controller this webview owns, on the thread that created it,
    // which is where `with_webview` runs its closure and where WebView2 raises its events.

    /// Tauri lays each child webview in a window of its own already.
    pub fn settle(_host: &Webview, _page: &Webview) {}

    pub fn place(host: &Webview, page: &Webview, place: Place, cuts: &[Cut], seen: bool) {
        let width = super::size_of(host).0;
        let scale = host.window().scale_factor().unwrap_or(1.0);
        let cuts: Vec<Cut> = cuts.iter().map(|cut| cut.over(place, width)).collect();
        let place = place.over(width);
        let _ = page.set_bounds(tauri::Rect {
            position: LogicalPosition::new(place.x, place.y).into(),
            size: LogicalSize::new(place.width, place.height).into(),
        });
        let _ = page.with_webview(move |view| {
            let mut window = HWND::default();
            if unsafe { view.controller().ParentWindow(&mut window) }.is_ok() {
                shape(window, scale, &cuts, seen);
            }
        });
        let _ = page.show();
    }

    /// Cuts the page's own window: the parts of the host under the cuts are seen through it and take their presses. One not
    /// to be seen yet is cut away whole, and draws all the same, which a hidden one does not.
    fn shape(window: HWND, scale: f64, cuts: &[Cut], seen: bool) {
        use windows::Win32::Graphics::Gdi::{
            CombineRgn, CreateRectRgn, CreateRoundRectRgn, DeleteObject, SetWindowRgn, RGN_DIFF,
        };
        let px = |value: f64| (value * scale).round() as i32;
        // SAFETY: plain window and region calls on the window this webview was given. The system owns a region once a window
        // has it; each cut's is this function's own to free.
        unsafe {
            if seen && cuts.is_empty() {
                SetWindowRgn(window, None, true);
                return;
            }
            let far = if seen { i32::from(i16::MAX) } else { 0 };
            let region = CreateRectRgn(0, 0, far, far);
            for cut in cuts.iter().filter(|_| seen) {
                let (left, top) = (px(cut.x), px(cut.y));
                let (right, bottom) = (px(cut.x + cut.width), px(cut.y + cut.height));
                // One more: a region ends before its right and bottom edges.
                let round = px(cut.round * 2.0);
                let hole = CreateRoundRectRgn(left, top, right + 1, bottom + 1, round, round);
                CombineRgn(Some(region), Some(region), Some(hole), RGN_DIFF);
                let _ = DeleteObject(hole.into());
            }
            SetWindowRgn(window, Some(region), true);
        }
    }

    /// Hears whether the keyboard is in the host's own page (browser.rs `keys_came`); each tab's says so itself (`listen`).
    pub fn watch_keys(app: &AppHandle, host: &Webview) {
        let (app, label) = (app.clone(), host.label().to_string());
        let _ = host.with_webview(move |view| unsafe {
            let mut token = 0i64;
            let _ = view.controller().add_GotFocus(
                &FocusChangedEventHandler::create(Box::new(move |_, _| {
                    super::super::keys_came(&app, &label, false);
                    Ok(())
                })),
                &mut token,
            );
        });
    }

    pub fn step(page: &Webview, step: Step) {
        let _ = page.with_webview(move |view| unsafe {
            let Ok(core) = view.controller().CoreWebView2() else {
                return;
            };
            let _ = match step {
                Step::Back => core.GoBack(),
                Step::Forward => core.GoForward(),
                Step::Reload => core.Reload(),
                Step::Stop => core.Stop(),
            };
        });
    }

    /// Nothing asks: WebView2's own field looks, and what that says is said in it.
    pub fn find(_page: &Webview, _id: u32, _text: String, _step: Option<Way>) {}
    pub fn find_end(_page: &Webview) {}

    /// The field Ctrl+F puts up in a page of WebView2's.
    pub fn find_own(page: &Webview) {
        let _ = page.with_webview(|view| unsafe {
            let put_up = || -> windows::core::Result<()> {
                let core = view.controller().CoreWebView2()?;
                let environment = view.environment().cast::<ICoreWebView2Environment15>()?;
                let options = environment.CreateFindOptions()?;
                core.cast::<ICoreWebView2_28>()?.Find()?.Start(
                    &options,
                    &FindStartCompletedHandler::create(Box::new(|_| Ok(()))),
                )
            };
            if let Err(error) = put_up() {
                eprintln!("intentic: a page could not be looked through: {error}");
            }
        });
    }

    fn read(stream: &IStream) -> Option<Vec<u8>> {
        let mut bytes = Vec::new();
        let mut part = [0u8; 64 * 1024];
        unsafe {
            stream.Seek(0, STREAM_SEEK_SET, None).ok()?;
            loop {
                let mut got = 0u32;
                let room = u32::try_from(part.len()).ok()?;
                stream
                    .Read(part.as_mut_ptr().cast(), room, Some(&mut got))
                    .ok()
                    .ok()?;
                if got == 0 {
                    return (!bytes.is_empty()).then_some(bytes);
                }
                bytes.extend_from_slice(&part[..got as usize]);
            }
        }
    }

    pub fn picture(page: &Webview, said: Said) {
        let _ = page.with_webview(move |view| unsafe {
            let Ok(core) = view.controller().CoreWebView2() else {
                return;
            };
            let Some(stream) = windows::Win32::UI::Shell::SHCreateMemStream(None) else {
                return;
            };
            let drawn = stream.clone();
            let _ = core.CapturePreview(
                COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_JPEG,
                &stream,
                &CapturePreviewCompletedHandler::create(Box::new(move |done| {
                    let _ = said.send(done.ok().and_then(|()| read(&drawn)));
                    Ok(())
                })),
            );
        });
    }

    pub fn end(_page: &Webview) {}

    pub fn quiet(page: &Webview, said: Quiet) {
        let _ = page.with_webview(move |view| unsafe {
            let Ok(core) = view.controller().CoreWebView2() else {
                return;
            };
            let mut is_heard = BOOL(0);
            let asked = core
                .cast::<ICoreWebView2_8>()
                .and_then(|core| core.IsDocumentPlayingAudio(&mut is_heard));
            // A camera or a microphone is only ever used by a site that was allowed one, which rest.rs lets be.
            if asked.is_ok() {
                let _ = said.send(!is_heard.as_bool());
            }
        });
    }

    /// One call of the engine's DevTools protocol, which needs no debugging port open to it.
    fn call(
        core: &ICoreWebView2,
        method: &str,
        given: &serde_json::Value,
        then: impl FnOnce(Result<serde_json::Value, String>) + 'static,
    ) {
        let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
            move |done, answer: String| {
                then(done.map_err(|error| error.to_string()).and_then(|()| {
                    serde_json::from_str(&answer).map_err(|error| error.to_string())
                }));
                Ok(())
            },
        ));
        unsafe {
            let _ = core.CallDevToolsProtocolMethod(
                &HSTRING::from(method),
                &HSTRING::from(given.to_string()),
                &handler,
            );
        }
    }

    /// Runs the Passwords script on each page once it is read, and hears it (passwords.rs). Never by turning the protocol's
    /// `Runtime` on, which a page can tell and some refuse: the world is asked for by name, and its way out is bound to it.
    pub fn with_passwords(app: &AppHandle, page: &Webview, id: u32, script: String) {
        use super::super::passwords::{heard, SAY, WORLD};
        use serde_json::json;
        let (app, own) = (app.clone(), page.clone());
        let _ = page.with_webview(move |view| unsafe {
            let Ok(core) = view.controller().CoreWebView2() else {
                return;
            };
            let mut token = 0i64;
            if let Ok(bound) =
                core.GetDevToolsProtocolEventReceiver(&HSTRING::from("Runtime.bindingCalled"))
            {
                let _ = bound.add_DevToolsProtocolEventReceived(
                    &DevToolsProtocolEventReceivedEventHandler::create(Box::new(
                        move |_, args| {
                            let Some(args) = args else {
                                return Ok(());
                            };
                            let mut said = PWSTR::null();
                            args.ParameterObjectAsJson(&mut said)?;
                            let said: serde_json::Value =
                                serde_json::from_str(&take_pwstr(said)).unwrap_or_default();
                            if said["name"] != SAY {
                                return Ok(());
                            }
                            // Back into the very world that asked, which is gone with its page.
                            let world = said["executionContextId"].clone();
                            let text = said["payload"].as_str().unwrap_or_default();
                            let page = own.clone();
                            heard(&app, id, text, move |answer| {
                                let _ = page.with_webview(move |view| {
                                    if let Ok(core) = view.controller().CoreWebView2() {
                                        let given =
                                            json!({ "expression": answer, "contextId": world });
                                        call(&core, "Runtime.evaluate", &given, |_| {});
                                    }
                                });
                            });
                            Ok(())
                        },
                    )),
                    &mut token,
                );
            }
            let Ok(core) = core.cast::<ICoreWebView2_2>() else {
                return;
            };
            let _ = core.add_DOMContentLoaded(
                &DOMContentLoadedEventHandler::create(Box::new(move |core, _| {
                    let Some(core) = core else {
                        return Ok(());
                    };
                    let script = script.clone();
                    let first = core.clone();
                    call(&first, "Page.getFrameTree", &json!({}), move |tree| {
                        let Ok(tree) = tree else {
                            return;
                        };
                        let world =
                            json!({ "frameId": tree["frameTree"]["frame"]["id"], "worldName": WORLD });
                        let second = core.clone();
                        call(&second, "Page.createIsolatedWorld", &world, move |world| {
                            let Ok(world) = world else {
                                return;
                            };
                            let world = world["executionContextId"].clone();
                            let bound = json!({ "name": SAY, "executionContextId": world });
                            let third = core.clone();
                            call(&third, "Runtime.addBinding", &bound, move |_| {
                                let run = json!({ "expression": script, "contextId": world });
                                call(&core, "Runtime.evaluate", &run, |_| {});
                            });
                        });
                    });
                    Ok(())
                })),
                &mut token,
            );
        });
    }

    /// WebView2's private pages share a session by themselves.
    pub fn joined(
        _app: &AppHandle,
        page: WebviewBuilder<Wry>,
        _others: &[u32],
    ) -> WebviewBuilder<Wry> {
        page
    }

    pub fn clear(page: &Webview, site: String, said: Cleared) {
        let _ = page.with_webview(move |view| {
            let Ok(core) = (unsafe { view.controller().CoreWebView2() }) else {
                return;
            };
            let given = serde_json::json!({ "origin": site, "storageTypes": "all" });
            call(&core, "Storage.clearDataForOrigin", &given, move |done| {
                let _ = said.send(done.map(|_| ()));
            });
        });
    }

    /// The kinds the browser asks about itself; WebView2 has a question of its own for the rest.
    fn wanted(kind: COREWEBVIEW2_PERMISSION_KIND) -> Option<Permission> {
        Some(match kind {
            COREWEBVIEW2_PERMISSION_KIND_MICROPHONE => Permission::Microphone,
            COREWEBVIEW2_PERMISSION_KIND_CAMERA => Permission::Camera,
            COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION => Permission::Geolocation,
            COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS => Permission::Notifications,
            COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ => Permission::ClipboardRead,
            _ => return None,
        })
    }

    /// Each ask to the person, or answered as they decided; WebView2 keeps none of it, so what is decided is in one place.
    unsafe fn ask_first(app: &AppHandle, core: &ICoreWebView2, id: u32) {
        let app = app.clone();
        let mut token = 0i64;
        let _ = core.add_PermissionRequested(
            &PermissionRequestedEventHandler::create(Box::new(move |core, args| {
                let (Some(core), Some(args)) = (core, args) else {
                    return Ok(());
                };
                let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
                args.PermissionKind(&mut kind)?;
                let Some(permission) = wanted(kind) else {
                    return Ok(());
                };
                if let Ok(args) = args.cast::<ICoreWebView2PermissionRequestedEventArgs3>() {
                    args.SetSavesInProfile(false)?;
                }
                if let Ok(args) = args.cast::<ICoreWebView2PermissionRequestedEventArgs2>() {
                    args.SetHandled(true)?;
                }
                let mut source = PWSTR::null();
                core.Source(&mut source)?;
                let page = take_pwstr(source);
                let later = args.GetDeferral()?;
                asked(
                    &app,
                    id,
                    &page,
                    vec![permission],
                    Box::new(move |yes| {
                        let state = if yes {
                            COREWEBVIEW2_PERMISSION_STATE_ALLOW
                        } else {
                            COREWEBVIEW2_PERMISSION_STATE_DENY
                        };
                        let _ = args.SetState(state);
                        let _ = later.Complete();
                    }),
                );
                Ok(())
            })),
            &mut token,
        );
    }

    pub fn run(page: &Webview, body: String, said: Ran) {
        use serde_json::json;
        let _ = page.with_webview(move |view| {
            let Ok(core) = (unsafe { view.controller().CoreWebView2() }) else {
                return;
            };
            let first = core.clone();
            call(&first, "Page.getFrameTree", &json!({}), move |tree| {
                let frame = match tree {
                    Ok(tree) => tree["frameTree"]["frame"]["id"].clone(),
                    Err(error) => return drop(said.send(Err(error))),
                };
                // The same world each time, by its name, for as long as the document is there.
                let world = json!({ "frameId": frame, "worldName": WORLD });
                let second = core.clone();
                call(&second, "Page.createIsolatedWorld", &world, move |world| {
                    let context = match world {
                        Ok(world) => world["executionContextId"].clone(),
                        Err(error) => return drop(said.send(Err(error))),
                    };
                    let script = json!({
                        "expression": format!("(async () => {{ {body}\n }})()"),
                        "contextId": context,
                        "awaitPromise": true,
                        "returnByValue": true,
                        "userGesture": true,
                    });
                    call(&core, "Runtime.evaluate", &script, move |ran| {
                        let _ = said.send(ran.and_then(|ran| {
                            ran["result"]["value"]
                                .as_str()
                                .map(str::to_string)
                                .ok_or_else(|| {
                                    ran["exceptionDetails"]["text"]
                                        .as_str()
                                        .unwrap_or("The page did not run it.")
                                        .to_string()
                                })
                        }));
                    });
                });
            });
        });
    }

    fn held() -> Held {
        use windows::Win32::UI::Input::KeyboardAndMouse::{
            GetKeyState, VK_CONTROL, VK_MENU, VK_SHIFT,
        };
        let down = |key: u16| unsafe { GetKeyState(i32::from(key)) } < 0;
        Held {
            ctrl: down(VK_CONTROL.0),
            shift: down(VK_SHIFT.0),
            alt: down(VK_MENU.0),
        }
    }

    /// Where the page has been, or only whether it has been anywhere, where the engine does not list it.
    fn stops(app: &AppHandle, id: u32, core: &ICoreWebView2) {
        let (app, own) = (app.clone(), core.clone());
        let given = serde_json::json!({});
        call(
            core,
            "Page.getNavigationHistory",
            &given,
            move |been| match been.ok().as_ref().and_then(stops_in) {
                Some(been) => hear(&app, id, been),
                None => steps(&app, id, &own),
            },
        );
    }

    fn steps(app: &AppHandle, id: u32, core: &ICoreWebView2) {
        let (mut back, mut forward) = (BOOL(0), BOOL(0));
        unsafe {
            let _ = core.CanGoBack(&mut back);
            let _ = core.CanGoForward(&mut forward);
        }
        hear(
            app,
            id,
            Word::Steps {
                back: back.as_bool(),
                forward: forward.as_bool(),
            },
        );
    }

    /// Hears where the page is and has been. What a page does without loading (`history.pushState`) moves these too, where
    /// Tauri's events are silent.
    unsafe fn moves(app: &AppHandle, core: &ICoreWebView2, id: u32) {
        let mut token = 0i64;
        let on_source = app.clone();
        let _ = core.add_SourceChanged(
            &SourceChangedEventHandler::create(Box::new(move |core, _| {
                if let Some(core) = core {
                    let mut source = PWSTR::null();
                    core.Source(&mut source)?;
                    hear(&on_source, id, Word::Address(take_pwstr(source)));
                }
                Ok(())
            })),
            &mut token,
        );
        let on_history = app.clone();
        let _ = core.add_HistoryChanged(
            &HistoryChangedEventHandler::create(Box::new(move |core, _| {
                if let Some(core) = core {
                    stops(&on_history, id, &core);
                }
                Ok(())
            })),
            &mut token,
        );
    }

    pub fn hear_steps(app: &AppHandle, page: &Webview, id: u32) {
        let app = app.clone();
        let _ = page.with_webview(move |view| unsafe {
            if let Ok(core) = view.controller().CoreWebView2() {
                moves(&app, &core, id);
            }
        });
    }

    pub fn listen(app: &AppHandle, page: &Webview, id: u32) {
        let app = app.clone();
        let _ = page.with_webview(move |view| unsafe {
            let controller = view.controller();
            let Ok(core) = controller.CoreWebView2() else {
                return;
            };
            ask_first(&app, &core, id);
            moves(&app, &core, id);
            let mut token = 0i64;
            // Tauri's own events begin with the answer: until it comes, a slow site's link looks as if nothing pressed it.
            let on_start = app.clone();
            let _ = core.add_NavigationStarting(
                &NavigationStartingEventHandler::create(Box::new(move |_, args| {
                    if let Some(args) = args {
                        let (mut url, mut pressed, mut sent) = (PWSTR::null(), BOOL(0), BOOL(0));
                        args.Uri(&mut url)?;
                        args.IsUserInitiated(&mut pressed)?;
                        args.IsRedirected(&mut sent)?;
                        let url = take_pwstr(url);
                        // A form that is sent somewhere brings what was filled in, which another tab would not.
                        let mut filled_in = BOOL(0);
                        args.RequestHeaders()?
                            .Contains(&HSTRING::from("Content-Type"), &mut filled_in)?;
                        if pressed.as_bool()
                            && !sent.as_bool()
                            && !filled_in.as_bool()
                            && pinned_site::leaves(&on_start, id, &url)
                        {
                            args.SetCancel(true)?;
                            // Off its own event: another page is made for it.
                            let app = on_start.clone();
                            tauri::async_runtime::spawn(async move {
                                super::super::opened_by_page(&app, id, &url);
                            });
                            return Ok(());
                        }
                        hear(&on_start, id, Word::Going(url));
                    }
                    Ok(())
                })),
                &mut token,
            );
            let on_zoom = app.clone();
            let _ = view.controller().add_ZoomFactorChanged(
                &ZoomFactorChangedEventHandler::create(Box::new(move |controller, _| {
                    if let Some(controller) = controller {
                        let mut size = 1.0f64;
                        controller.ZoomFactor(&mut size)?;
                        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
                        let size = (size * 100.0).round() as u32;
                        hear(&on_zoom, id, Word::Zoom(size));
                    }
                    Ok(())
                })),
                &mut token,
            );
            let on_end = app.clone();
            let _ = core.add_NavigationCompleted(
                &NavigationCompletedEventHandler::create(Box::new(move |_, _| {
                    hear(&on_end, id, Word::Loading(false));
                    Ok(())
                })),
                &mut token,
            );
            let on_failed = app.clone();
            let _ = core.add_ProcessFailed(
                &ProcessFailedEventHandler::create(Box::new(move |_, args| {
                    let Some(args) = args else {
                        return Ok(());
                    };
                    let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                    args.ProcessFailedKind(&mut kind)?;
                    let gone = kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED;
                    if gone || kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                        hear(&on_failed, id, Word::Crashed);
                    }
                    if gone {
                        // The engine itself ended and this webview with it: a reload builds another. Off its own event.
                        let app = on_failed.clone();
                        tauri::async_runtime::spawn(async move {
                            use tauri::Manager;
                            if let Some(page) = app.get_webview(&label(id)) {
                                let _ = page.close();
                            }
                        });
                    }
                    Ok(())
                })),
                &mut token,
            );
            if let Ok(core) = core.cast::<ICoreWebView2_15>() {
                let on_icon = app.clone();
                let _ = core.add_FaviconChanged(
                    &FaviconChangedEventHandler::create(Box::new(move |core, _| {
                        if let Some(core) =
                            core.and_then(|core| core.cast::<ICoreWebView2_15>().ok())
                        {
                            let app = on_icon.clone();
                            core.GetFavicon(
                                COREWEBVIEW2_FAVICON_IMAGE_FORMAT_PNG,
                                &GetFaviconCompletedHandler::create(Box::new(move |_, icon| {
                                    let icon = icon.as_ref().and_then(read);
                                    hear(
                                        &app,
                                        id,
                                        Word::Icon(
                                            icon.as_deref().map_or_else(String::new, inline_png),
                                        ),
                                    );
                                    Ok(())
                                })),
                            )?;
                        }
                        Ok(())
                    })),
                    &mut token,
                );
            }
        });
    }

    pub fn hear_keys(app: &AppHandle, page: &Webview, id: u32) {
        let app = app.clone();
        let _ = page.with_webview(move |view| unsafe {
            let controller = view.controller();
            let mut token = 0i64;
            let on_keys = app.clone();
            let _ = controller.add_GotFocus(
                &FocusChangedEventHandler::create(Box::new(move |_, _| {
                    let label = {
                        use tauri::Manager;
                        on_keys
                            .state::<super::super::Browser>()
                            .with_host_of(id, |label, _| label.to_string())
                    };
                    if let Some(label) = label {
                        super::super::keys_came(&on_keys, &label, true);
                    }
                    super::super::keys_in_pane(&on_keys, id);
                    Ok(())
                })),
                &mut token,
            );
            let _ = controller.add_AcceleratorKeyPressed(
                &AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
                    let Some(args) = args else {
                        return Ok(());
                    };
                    let mut kind = COREWEBVIEW2_KEY_EVENT_KIND::default();
                    let mut code = 0u32;
                    args.KeyEventKind(&mut kind)?;
                    args.VirtualKey(&mut code)?;
                    // Alt's chords arrive as system keys.
                    let down = kind == COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
                        || kind == COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN;
                    // Those a page has first are the engine's own too, and it answers them once the page has not.
                    let is_ours = |key| {
                        let held = held();
                        !keys::is_left_by_page(key, held) && pressed(&app, id, key, held)
                    };
                    if down && Key::of_code(code).is_some_and(is_ours) {
                        args.SetHandled(true)?;
                    }
                    Ok(())
                })),
                &mut token,
            );
        });
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
mod native {
    use super::*;
    pub fn settle(_host: &Webview, _page: &Webview) {}
    pub fn place(host: &Webview, page: &Webview, place: Place, _cuts: &[Cut], _seen: bool) {
        let place = place.over(super::size_of(host).0);
        let _ = page.set_bounds(tauri::Rect {
            position: LogicalPosition::new(place.x, place.y).into(),
            size: LogicalSize::new(place.width, place.height).into(),
        });
        let _ = page.show();
    }
    pub fn step(page: &Webview, step: Step) {
        let _ = match step {
            Step::Back => page.eval("history.back()"),
            Step::Forward => page.eval("history.forward()"),
            Step::Reload => page.reload(),
            Step::Stop => page.eval("window.stop()"),
        };
    }
    pub fn find(_page: &Webview, _id: u32, _text: String, _step: Option<Way>) {}
    pub fn find_end(_page: &Webview) {}
    pub fn picture(_page: &Webview, said: Said) {
        let _ = said.send(None);
    }
    pub fn end(_page: &Webview) {}
    pub fn quiet(_page: &Webview, _said: Quiet) {}
    pub fn run(_page: &Webview, _body: String, said: Ran) {
        let _ = said.send(Err(
            "This computer's browser takes no agents yet.".to_string()
        ));
    }
    pub fn listen(_app: &AppHandle, _page: &Webview, _id: u32) {}
    pub fn hear_steps(_app: &AppHandle, _page: &Webview, _id: u32) {}
    pub fn hear_keys(_app: &AppHandle, _page: &Webview, _id: u32) {}
    pub fn with_passwords(_app: &AppHandle, _page: &Webview, _id: u32, _script: String) {}
    pub fn joined(
        _app: &AppHandle,
        page: WebviewBuilder<Wry>,
        _others: &[u32],
    ) -> WebviewBuilder<Wry> {
        page
    }
    pub fn clear(_page: &Webview, _site: String, said: Cleared) {
        let _ = said.send(Err(
            "This computer's browser clears no site yet.".to_string()
        ));
    }
}
