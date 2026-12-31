//! WHAT THE ENGINE SAYS OF A PAGE, passed on to the app, and what it asks about one, answered by it. Nothing is decided
//! here but what has to be there before the app could answer.

use crate::asks::{ask, ask_now};
use crate::assets::{Answers, Given, is_own};
use crate::fetches::{self, Downloads};
use crate::menu;
use crate::popup;
use crate::prints;
use crate::profiles;
use crate::strays::Tools;
use crate::ui::{lent, on_ui, some, text};
use crate::windows::{self, Who, born, died, who};
use crate::wire::{About, Area, Press, Word, say, say_with};
use cef::sys::cef_event_flags_t as flags;
use cef::*;
use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, Mutex, PoisonError, RwLock};

/// What was on the screen on its way out, held until the engine has let go of it.
pub struct Shut<T>(pub T);

impl<T> Shut<T> {
    pub fn let_go(self) {
        drop(self.0);
    }
}

// SAFETY: it only goes round the engine's own thread, by its queue.
unsafe impl<T> Send for Shut<T> {}

/// The app is asked about each request, and not of the pages themselves alone.
static JUDGES: AtomicBool = AtomicBool::new(false);

/// The presses that are the browser's: in a web page, in a sandbox, and in a web page that had no use for them.
static TAKEN: LazyLock<RwLock<[HashSet<Press>; 3]>> = LazyLock::new(RwLock::default);
const IN_WEB: usize = 0;
const IN_WORKSPACE: usize = 1;
const AFTER_WEB: usize = 2;

/// What the app answered a request with, until the engine comes for it.
static INSTEAD: LazyLock<Mutex<HashMap<u64, Given>>> = LazyLock::new(Mutex::default);

fn instead() -> std::sync::MutexGuard<'static, HashMap<u64, Given>> {
    INSTEAD.lock().unwrap_or_else(PoisonError::into_inner)
}

pub fn judge(on: bool) {
    JUDGES.store(on, Ordering::Relaxed);
}

pub fn take_keys(web: Vec<Press>, workspace: Vec<Press>, after: Vec<Press>) {
    *TAKEN.write().unwrap_or_else(PoisonError::into_inner) =
        [web, workspace, after].map(|presses| presses.into_iter().collect());
}

/// Whether `press` is among those `of`, and if so tells the app that it was pressed in `page`.
fn takes_key(of: usize, page: u32, press: Press) -> bool {
    let is_taken = TAKEN.read().unwrap_or_else(PoisonError::into_inner)[of].contains(&press);
    if is_taken {
        say(Word::Key { page, press });
    }
    is_taken
}

fn whose(browser: Option<&mut Browser>) -> Option<Who> {
    who(browser?.identifier())
}

/// The page `browser` is, once it was sent somewhere.
fn went(browser: Option<&mut Browser>) -> Option<u32> {
    match whose(browser) {
        Some(Who::Page(page)) if windows::went(page) => Some(page),
        _ => None,
    }
}

/// The page a browser is, or the one that opened it.
pub fn of_page(browser: Option<&mut Browser>) -> Option<u32> {
    match whose(browser)? {
        Who::Page(id) | Who::Popup(id) => Some(id),
        Who::Window(_) | Who::Gone => None,
    }
}

fn is_main(frame: Option<&mut Frame>) -> bool {
    frame.is_some_and(|frame| frame.is_main() == 1)
}

wrap_browser_view_delegate! {
    struct Views {
        whose: Who,
    }

    impl ViewDelegate {}

    impl BrowserViewDelegate {
        fn browser_runtime_style(&self) -> RuntimeStyle {
            RuntimeStyle::ALLOY
        }

        fn on_popup_browser_view_created(
            &self,
            _browser_view: Option<&mut BrowserView>,
            popup: Option<&mut BrowserView>,
            is_devtools: i32,
        ) -> i32 {
            // The developer tools bring a window of their own.
            if is_devtools == 1 {
                return 0;
            }
            match popup {
                Some(view) => {
                    let is_seen = !matches!(self.whose, Who::Page(page) if !popup::are_seen(page));
                    popup::open(view, is_seen);
                    1
                }
                None => 0,
            }
        }
    }
}

/// What a page is made on: on nothing at all it has no document, and one is what hears the DevTools protocol.
pub const BLANK: &str = "about:blank";

/// A page of `whose` on `url`. `ground` is seen where it draws nothing; none of it, what is
/// under it is.
pub fn view(
    whose: Who,
    url: &str,
    ground: u32,
    context: &mut RequestContext,
) -> Option<BrowserView> {
    let settings = BrowserSettings {
        background_color: ground,
        ..Default::default()
    };
    let view = browser_view_create(
        Some(&mut Pages::new(whose.clone())),
        Some(&CefString::from(url)),
        Some(&settings),
        None,
        Some(context),
        Some(&mut Views::new(whose)),
    )?;
    if ground == 0 {
        view.set_background_color(0);
    }
    Some(view)
}

wrap_client! {
    pub struct Pages {
        whose: Who,
    }

    impl Client {
        fn context_menu_handler(&self) -> Option<ContextMenuHandler> {
            Some(menu::Menus::new(self.whose.clone()))
        }

        fn audio_handler(&self) -> Option<AudioHandler> {
            Some(Sounds::new())
        }

        fn dialog_handler(&self) -> Option<DialogHandler> {
            crate::picks::handler()
        }

        fn display_handler(&self) -> Option<DisplayHandler> {
            Some(Displays::new())
        }

        fn download_handler(&self) -> Option<DownloadHandler> {
            Some(Downloads::new())
        }

        fn drag_handler(&self) -> Option<DragHandler> {
            Some(Drags::new())
        }

        fn find_handler(&self) -> Option<FindHandler> {
            Some(Finds::new())
        }

        fn focus_handler(&self) -> Option<FocusHandler> {
            Some(Focuses::new())
        }

        fn permission_handler(&self) -> Option<PermissionHandler> {
            Some(Asks::new())
        }

        fn keyboard_handler(&self) -> Option<KeyboardHandler> {
            Some(Keys::new())
        }

        fn life_span_handler(&self) -> Option<LifeSpanHandler> {
            Some(Lives::new(self.whose.clone()))
        }

        fn load_handler(&self) -> Option<LoadHandler> {
            Some(Loads::new())
        }

        fn print_handler(&self) -> Option<PrintHandler> {
            prints::handler()
        }

        fn request_handler(&self) -> Option<RequestHandler> {
            Some(Requests::new())
        }
    }
}

/* ITS LIFE. */

thread_local! {
    /// The size and place a page asked for its window, until that is made.
    static ASKED: RefCell<Option<Area>> = const { RefCell::new(None) };
    /// What hears each browser's DevTools protocol.
    static HEARING: RefCell<HashMap<i32, Registration>> = RefCell::default();
}

/// `browser` says nothing by the DevTools protocol any more.
pub fn unheard(browser: i32) {
    let hears = HEARING.with_borrow_mut(|hearing| hearing.remove(&browser));
    drop(hears);
}

pub fn asked_area() -> Option<Area> {
    ASKED.take()
}

wrap_dev_tools_message_observer! {
    struct Protocol {
        page: u32,
    }

    impl DevToolsMessageObserver {
        fn on_dev_tools_message(&self, _browser: Option<&mut Browser>, message: Option<&[u8]>) -> i32 {
            if let Some(message) = message {
                say_with(Word::Protocol { page: self.page }, message.to_vec());
            }
            1
        }
    }
}

wrap_life_span_handler! {
    struct Lives {
        whose: Who,
    }

    impl LifeSpanHandler {
        fn on_before_popup(
            &self,
            browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            _popup_id: i32,
            target_url: Option<&CefString>,
            _target_frame_name: Option<&CefString>,
            disposition: WindowOpenDisposition,
            _user_gesture: i32,
            features: Option<&PopupFeatures>,
            _window_info: Option<&mut WindowInfo>,
            client: Option<&mut Option<Client>>,
            _settings: Option<&mut BrowserSettings>,
            _extra_info: Option<&mut Option<DictionaryValue>>,
            _no_javascript_access: Option<&mut i32>,
        ) -> i32 {
            let url = lent(target_url);
            let page = match whose(browser) {
                Some(Who::Page(id) | Who::Popup(id)) => id,
                Some(Who::Window(window)) => {
                    say(Word::WindowLink { window, url });
                    return 1;
                }
                Some(Who::Gone) | None => return 1,
            };
            let area = features.filter(|features| features.is_popup == 1).map(|features| Area {
                x: f64::from(features.x),
                y: f64::from(features.y),
                width: if features.width_set == 1 { f64::from(features.width) } else { 0.0 },
                height: if features.height_set == 1 { f64::from(features.height) } else { 0.0 },
            });
            let Some(area) = area else {
                let front = disposition != WindowOpenDisposition::NEW_BACKGROUND_TAB;
                say(Word::Opens { page, url, front });
                return 1;
            };
            // Late, the app is taken to have nothing against it: a sign-in held back is worse than an advert.
            let size = (area.width > 0.0 && area.height > 0.0).then_some((area.width, area.height));
            if ask_now(About::Popup { page, url, size }).is_some_and(|(_, reply)| !reply.yes) {
                return 1;
            }
            ASKED.set(Some(area));
            if let Some(client) = client {
                *client = Some(Pages::new(Who::Popup(page)));
            }
            0
        }

        fn on_after_created(&self, browser: Option<&mut Browser>) {
            let Some(browser) = browser else {
                return;
            };
            born(browser.identifier(), self.whose.clone());
            if let (Who::Page(page), Some(host)) = (&self.whose, browser.host()) {
                let hears = host.add_dev_tools_message_observer(Some(&mut Protocol::new(*page)));
                if let Some(hears) = hears {
                    HEARING.with_borrow_mut(|hearing| hearing.insert(browser.identifier(), hears));
                }
                say(Word::Ready { page: *page });
            }
            // Asked for before the end and come after it, it would hold the engine up.
            if let (Who::Popup(_), true, Some(host)) = (&self.whose, windows::is_ending(), browser.host()) {
                on_ui(move || host.close_browser(1));
            }
            // The view does not say yet that it has this browser.
            let whose = self.whose.clone();
            let browser = browser.clone();
            on_ui(move || windows::is_up(&whose, &browser));
        }

        // The engine closes a whole window with a page that closes itself, which is only right for a window of its own.
        // And one that is being printed stays, out of sight, until that is over.
        fn do_close(&self, browser: Option<&mut Browser>) -> i32 {
            i32::from(!matches!(self.whose, Who::Popup(_)) || browser.is_some_and(|browser| prints::holds(browser)))
        }

        fn on_before_close(&self, browser: Option<&mut Browser>) {
            let Some(browser) = browser else {
                return;
            };
            let browser = browser.identifier();
            let was = who(browser);
            died(browser);
            unheard(browser);
            fetches::left(browser);
            prints::left(browser);
            // One the app closed and has another of already is not said to be gone: that would be the other.
            if let Who::Page(page) = self.whose
                && (was != Some(Who::Gone) || !windows::is_there(page))
            {
                say(Word::PageGone { page });
            }
            on_ui(|| {
                profiles::page_went();
                windows::ended();
            });
        }
    }
}

/* WHETHER IT IS HEARD. */

wrap_audio_handler! {
    struct Sounds;

    impl AudioHandler {
        /// Asked each time a page that was silent is heard, for whoever would have the sound in the loudspeakers' place:
        /// nobody, so it is played. That it is silent again the engine tells only who took it.
        fn audio_parameters(&self, browser: Option<&mut Browser>, _params: Option<&mut AudioParameters>) -> i32 {
            if let Some(Who::Page(page)) = whose(browser) {
                say(Word::Sounds { page });
            }
            0
        }
    }
}

/* WHAT IT SHOWS. */

/// A tab's icon is drawn at sixteen, on a screen twice as fine too.
const ICON: u32 = 32;

wrap_download_image_callback! {
    struct Icon {
        page: u32,
    }

    impl DownloadImageCallback {
        fn on_download_image_finished(&self, _url: Option<&CefString>, _status: i32, image: Option<&mut Image>) {
            let bytes = image
                .filter(|image| image.is_empty() == 0)
                .and_then(|image| image.as_png(2.0, 1, Some(&mut 0), Some(&mut 0)))
                .map(|png| {
                    let mut bytes = vec![0; png.size()];
                    png.data(Some(&mut bytes), 0);
                    bytes
                })
                .unwrap_or_default();
            say_with(Word::Icon { page: self.page }, bytes);
        }
    }
}

wrap_display_handler! {
    struct Displays;

    impl DisplayHandler {
        /// That it loads is not said here: a page that only moves on in itself counts as loading for that moment too, and one
        /// that came has been said to (`on_load_start`), gone back to or not.
        fn on_address_change(&self, browser: Option<&mut Browser>, frame: Option<&mut Frame>, url: Option<&CefString>) {
            if let (Some(page), true) = (went(browser), is_main(frame)) {
                say(Word::Address { page, url: lent(url) });
            }
        }

        fn on_title_change(&self, browser: Option<&mut Browser>, title: Option<&CefString>) {
            let Some(browser) = browser else {
                return;
            };
            match who(browser.identifier()) {
                // What it was made on is called by its address, heard as the page itself is on its way.
                Some(Who::Page(page)) => {
                    let title = lent(title);
                    if title != BLANK {
                        say(Word::Title { page, title });
                    }
                }
                Some(Who::Popup(_)) => popup::titled(browser, title),
                _ => {}
            }
        }

        fn on_favicon_urlchange(&self, browser: Option<&mut Browser>, icon_urls: Option<&mut CefStringList>) {
            let Some(browser) = browser else {
                return;
            };
            let Some(Who::Page(page)) = who(browser.identifier()) else {
                return;
            };
            let first = icon_urls.and_then(|urls| std::mem::take(urls).into_iter().next());
            match (first, browser.host()) {
                (Some(url), Some(host)) => host.download_image(
                    Some(&CefString::from(url.as_str())),
                    1,
                    ICON,
                    0,
                    Some(&mut Icon::new(page)),
                ),
                _ => say(Word::Icon { page }),
            }
        }

        fn on_fullscreen_mode_change(&self, browser: Option<&mut Browser>, fullscreen: i32) {
            if let Some(Who::Page(page)) = whose(browser) {
                on_ui(move || windows::fill(page, fullscreen == 1));
            }
        }

        /// Of all it is given at once: of two pictures, the end of one is not said.
        fn on_media_access_change(&self, browser: Option<&mut Browser>, has_video_access: i32, _has_audio_access: i32) {
            if let Some(page) = of_page(browser) {
                say(Word::Watches { page, on: has_video_access == 1 });
            }
        }

        fn on_console_message(
            &self,
            browser: Option<&mut Browser>,
            level: LogSeverity,
            message: Option<&CefString>,
            source: Option<&CefString>,
            line: i32,
        ) -> i32 {
            // What goes wrong in the browser's own page is the app's to know; a site's is for its developer tools.
            if let (Some(Who::Window(window)), LogSeverity::ERROR) = (whose(browser), level) {
                eprintln!("intentic: {window}: {} ({}:{line})", lent(message), lent(source));
            }
            1
        }
    }
}

wrap_find_handler! {
    struct Finds;

    impl FindHandler {
        fn on_find_result(
            &self,
            browser: Option<&mut Browser>,
            _identifier: i32,
            count: i32,
            _selection_rect: Option<&Rect>,
            active_match_ordinal: i32,
            final_update: i32,
        ) {
            if let Some(Who::Page(page)) = whose(browser) {
                // Either is less than nothing where the engine has not come to it.
                let known = |number: i32| u32::try_from(number).unwrap_or(0);
                say(Word::Found { page, count: known(count), at: known(active_match_ordinal), whole: final_update == 1 });
            }
        }
    }
}

/// A download that ended at once with the page still where it was, or a page left for another: nobody's mistake.
const LET_GO: [i32; 2] = [-3, -27];

wrap_load_handler! {
    struct Loads;

    impl LoadHandler {
        fn on_loading_state_change(&self, browser: Option<&mut Browser>, is_loading: i32, can_go_back: i32, can_go_forward: i32) {
            let stands = browser.as_ref().and_then(|browser| browser.main_frame());
            let Some(page) = went(browser) else {
                return;
            };
            say(Word::Steps { page, back: can_go_back == 1, forward: can_go_forward == 1 });
            // That it begins is said by where it goes, and that it came by the page itself (`on_load_start`).
            if is_loading == 0 {
                // What it was sent to may have been a download, with the page still where it was.
                if let Some(frame) = stands {
                    say(Word::Address { page, url: text(&frame.url()) });
                }
                say(Word::Loading { page, loading: false });
            }
        }

        fn on_load_start(&self, browser: Option<&mut Browser>, frame: Option<&mut Frame>, _transition: TransitionType) {
            let Some(url) = frame.filter(|frame| frame.is_main() == 1).map(|frame| text(&frame.url())) else {
                return;
            };
            match whose(browser) {
                Some(Who::Window(window)) if url != BLANK => windows::own_came(&window, false),
                Some(Who::Page(page)) if windows::went(page) => {
                    // In this order: an address said of a page that does not load is one it moved to.
                    say(Word::Loading { page, loading: true });
                    say(Word::Address { page, url });
                }
                _ => {}
            }
        }

        fn on_load_end(&self, browser: Option<&mut Browser>, frame: Option<&mut Frame>, _status: i32) {
            let is_page = frame.is_some_and(|frame| frame.is_main() == 1 && text(&frame.url()) != BLANK);
            if let (true, Some(Who::Window(window))) = (is_page, whose(browser)) {
                windows::own_came(&window, true);
            }
        }

        fn on_load_error(
            &self,
            browser: Option<&mut Browser>,
            frame: Option<&mut Frame>,
            error_code: Errorcode,
            error_text: Option<&CefString>,
            failed_url: Option<&CefString>,
        ) {
            let code = error_code.get_raw();
            if LET_GO.contains(&code) || !is_main(frame) {
                return;
            }
            match whose(browser) {
                Some(Who::Page(page)) => say(Word::Failed { page, url: lent(failed_url), code, name: lent(error_text) }),
                Some(Who::Window(window)) => {
                    eprintln!("intentic: {window} did not load {}: {}", lent(failed_url), lent(error_text));
                }
                _ => {}
            }
        }
    }
}

/* WHERE IT GOES, AND WHAT IT ASKS FOR. */

/// What a page may be on, and its frames.
const LOADS: [&str; 6] = ["http", "https", "about", "blob", "data", "chrome-extension"];

fn scheme(url: &str) -> &str {
    url.split_once(':').map_or("", |(scheme, _)| scheme)
}

/// Whether `request` is where a link leads, or a script of the page's: no form, no address the app sent the page to, and no
/// step back or forward.
fn is_link(request: &Request) -> bool {
    const KIND: u32 = 0xFF;
    const LINK: u32 = 0;
    const STEP: u32 = 0x0100_0000;
    const ADDRESS_BAR: u32 = 0x0200_0000;
    let how = request.transition_type().get_raw();
    how & KIND == LINK && how & (STEP | ADDRESS_BAR) == 0
}

wrap_request_handler! {
    struct Requests;

    impl RequestHandler {
        fn on_before_browse(
            &self,
            browser: Option<&mut Browser>,
            frame: Option<&mut Frame>,
            request: Option<&mut Request>,
            user_gesture: i32,
            is_redirect: i32,
        ) -> i32 {
            let over = browser.as_ref().map(|browser| browser.identifier());
            let (Some(whose), Some(request)) = (whose(browser), request) else {
                return 1;
            };
            let url = text(&request.url());
            let is_main = is_main(frame);
            let is_pressed = user_gesture == 1 && is_redirect == 0 && is_link(request);
            match whose {
                Who::Window(window) => {
                    let stays = is_own(&url) || (!is_main && url.starts_with("about:"));
                    if !stays {
                        say(Word::WindowLink { window, url });
                    }
                    i32::from(!stays)
                }
                Who::Page(page) if takes(over, page, &url) => 1,
                Who::Page(page) if is_own(&url) && windows::is_file(page) => 0,
                Who::Page(page) | Who::Popup(page) if !LOADS.contains(&scheme(&url)) => {
                    say(Word::Link { page, url });
                    1
                }
                // What leaves the sandboxes' own site is the app's to open, and not in the place of them.
                Who::Page(page) if is_main && !windows::stays(page, &url) => {
                    say(Word::Link { page, url });
                    1
                }
                Who::Page(page) if is_main && is_pressed && windows::leaves(page, &url) => {
                    say(Word::Link { page, url });
                    1
                }
                Who::Page(page) => {
                    if is_main && windows::went(page) {
                        say(Word::Going { page, url });
                    }
                    0
                }
                Who::Popup(_) => 0,
                Who::Gone => 1,
            }
        }

        fn on_open_urlfrom_tab(
            &self,
            browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            target_url: Option<&CefString>,
            disposition: WindowOpenDisposition,
            _user_gesture: i32,
        ) -> i32 {
            let over = browser.as_ref().map(|browser| browser.identifier());
            let url = lent(target_url);
            if let Some(page) = of_page(browser).filter(|page| !takes(over, *page, &url)) {
                let front = disposition != WindowOpenDisposition::NEW_BACKGROUND_TAB;
                say(Word::Opens { page, url, front });
            }
            1
        }

        fn resource_request_handler(
            &self,
            browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            request: Option<&mut Request>,
            _is_navigation: i32,
            is_download: i32,
            initiator: Option<&CefString>,
            _disable_default_handling: Option<&mut i32>,
        ) -> Option<ResourceRequestHandler> {
            let (page, popup) = match whose(browser)? {
                Who::Page(page) => (page, false),
                Who::Popup(page) => (page, true),
                Who::Window(_) | Who::Gone => return None,
            };
            let request = request?;
            let is_judged = (kind(request.resource_type()) == "document" || (JUDGES.load(Ordering::Relaxed) && !popup))
                && is_download == 0
                && matches!(scheme(&text(&request.url())), "http" | "https");
            is_judged.then(|| Judged::new(page, popup, some(lent(initiator)).filter(|from| from != "null")))
        }

        fn auth_credentials(
            &self,
            browser: Option<&mut Browser>,
            origin_url: Option<&CefString>,
            is_proxy: i32,
            host: Option<&CefString>,
            port: i32,
            realm: Option<&CefString>,
            _scheme: Option<&CefString>,
            callback: Option<&mut AuthCallback>,
        ) -> i32 {
            let (Some(page), Some(callback)) = (of_page(browser), callback.cloned()) else {
                return 0;
            };
            let about = About::Login {
                page,
                host: if is_proxy == 1 { format!("{}:{port}", lent(host)) } else { lent(origin_url) },
                realm: lent(realm),
                proxy: is_proxy == 1,
            };
            ask(about, Vec::new(), move |reply, _| {
                if reply.yes {
                    callback.cont(
                        Some(&CefString::from(reply.text.unwrap_or_default().as_str())),
                        Some(&CefString::from(reply.password.unwrap_or_default().as_str())),
                    );
                } else {
                    callback.cancel();
                }
            });
            1
        }

        fn on_render_process_terminated(
            &self,
            browser: Option<&mut Browser>,
            _status: TerminationStatus,
            _error_code: i32,
            _error_string: Option<&CefString>,
        ) {
            match whose(browser) {
                Some(Who::Page(page)) => say(Word::Crashed { page }),
                // The browser's own page is brought back by itself: nothing of a window's is kept in it.
                Some(Who::Window(window)) => windows::with_own(&window, |browser| browser.reload()),
                _ => {}
            }
        }
    }
}

fn kind(of: ResourceType) -> &'static str {
    match of {
        ResourceType::MAIN_FRAME => "document",
        ResourceType::SUB_FRAME => "subdocument",
        ResourceType::STYLESHEET => "stylesheet",
        ResourceType::SCRIPT
        | ResourceType::WORKER
        | ResourceType::SHARED_WORKER
        | ResourceType::SERVICE_WORKER => "script",
        ResourceType::IMAGE | ResourceType::FAVICON => "image",
        ResourceType::FONT_RESOURCE => "font",
        ResourceType::MEDIA => "media",
        ResourceType::OBJECT | ResourceType::PLUGIN_RESOURCE => "object",
        ResourceType::XHR => "xmlhttprequest",
        ResourceType::PING => "ping",
        ResourceType::CSP_REPORT => "csp_report",
        _ => "other",
    }
}

// One request of page `page`'s, or of a window it opened, which the app is asked about before it leaves.
wrap_resource_request_handler! {
    struct Judged {
        page: u32,
        popup: bool,
        origin: Option<String>,
    }

    impl ResourceRequestHandler {
        fn on_resource_response(
            &self,
            browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            request: Option<&mut Request>,
            response: Option<&mut Response>,
        ) -> i32 {
            if let (Some(browser), Some(request), Some(response)) = (browser, request, response)
                && request.resource_type() == ResourceType::MAIN_FRAME
            {
                prints::came(browser.identifier(), &text(&request.url()), &text(&response.mime_type()));
            }
            0
        }

        fn on_before_resource_load(
            &self,
            _browser: Option<&mut Browser>,
            frame: Option<&mut Frame>,
            request: Option<&mut Request>,
            callback: Option<&mut Callback>,
        ) -> ReturnValue {
            let (Some(request), Some(callback)) = (request.cloned(), callback.cloned()) else {
                return ReturnValue::CONTINUE;
            };
            let number = request.identifier();
            let about = About::Request {
                page: self.page,
                popup: self.popup,
                url: text(&request.url()),
                from: frame.map(|frame| text(&frame.url())).unwrap_or_default(),
                kind: kind(request.resource_type()).into(),
                method: text(&request.method()),
                origin: self.origin.clone(),
            };
            ask(about, Vec::new(), move |reply, body| {
                if reply.yes {
                    for (name, value) in &reply.headers {
                        let (name, value) = (CefString::from(name.as_str()), CefString::from(value.as_str()));
                        request.set_header_by_name(Some(&name), Some(&value), 1);
                    }
                } else {
                    instead().insert(number, Given::new(reply, body));
                }
                callback.cont();
            });
            ReturnValue::CONTINUE_ASYNC
        }

        fn resource_handler(
            &self,
            _browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            request: Option<&mut Request>,
        ) -> Option<ResourceHandler> {
            let given = instead().remove(&request?.identifier())?;
            Some(Answers::new(given, None))
        }
    }
}

/* WHAT IT MAY USE. */

wrap_permission_handler! {
    struct Asks;

    impl PermissionHandler {
        fn on_request_media_access_permission(
            &self,
            browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            origin: Option<&CefString>,
            requested: u32,
            callback: Option<&mut MediaAccessCallback>,
        ) -> i32 {
            use cef::sys::cef_media_access_permission_types_t as media;
            let whose = whose(browser);
            let (Some(Who::Page(page) | Who::Popup(page)), Some(callback)) = (&whose, callback.cloned()) else {
                return 0;
            };
            let page = *page;
            // A window a page opened has no bar to say in that it sees the screen, nor to end it by.
            if matches!(whose, Some(Who::Popup(_))) && requested & media::CEF_MEDIA_PERMISSION_DESKTOP_VIDEO_CAPTURE as u32 != 0 {
                callback.cancel();
                return 1;
            }
            let wants = [
                (media::CEF_MEDIA_PERMISSION_DEVICE_VIDEO_CAPTURE, "camera"),
                (media::CEF_MEDIA_PERMISSION_DEVICE_AUDIO_CAPTURE, "microphone"),
                (media::CEF_MEDIA_PERMISSION_DESKTOP_VIDEO_CAPTURE, "screen"),
            ];
            let wants = wants
                .into_iter()
                .filter(|(kind, _)| requested & *kind as u32 != 0)
                .map(|(_, name)| name.into())
                .collect();
            let about = About::Permission { page, origin: lent(origin), wants };
            ask(about, Vec::new(), move |reply, _| {
                on_ui(move || {
                    if reply.yes {
                        callback.cont(requested);
                    } else {
                        callback.cancel();
                    }
                });
            });
            1
        }

        fn on_show_permission_prompt(
            &self,
            browser: Option<&mut Browser>,
            _prompt_id: u64,
            origin: Option<&CefString>,
            requested: u32,
            callback: Option<&mut PermissionPromptCallback>,
        ) -> i32 {
            use cef::sys::cef_permission_request_types_t as kinds;
            let (Some(page), Some(callback)) = (of_page(browser), callback.cloned()) else {
                return 0;
            };
            // What every browser lets a page do that was clicked, or that asks nothing of the person.
            let harmless = kinds::CEF_PERMISSION_TYPE_POINTER_LOCK as u32
                | kinds::CEF_PERMISSION_TYPE_KEYBOARD_LOCK as u32
                | kinds::CEF_PERMISSION_TYPE_DISK_QUOTA as u32
                | kinds::CEF_PERMISSION_TYPE_PROTECTED_MEDIA_IDENTIFIER as u32
                | kinds::CEF_PERMISSION_TYPE_MULTIPLE_DOWNLOADS as u32;
            if requested & !harmless == 0 {
                callback.cont(PermissionRequestResult::ACCEPT);
                return 1;
            }
            let wants = [
                (kinds::CEF_PERMISSION_TYPE_GEOLOCATION, "geolocation"),
                (kinds::CEF_PERMISSION_TYPE_NOTIFICATIONS, "notifications"),
                (kinds::CEF_PERMISSION_TYPE_CLIPBOARD, "clipboard-read"),
                (kinds::CEF_PERMISSION_TYPE_CAMERA_STREAM, "camera"),
                (kinds::CEF_PERMISSION_TYPE_MIC_STREAM, "microphone"),
                (kinds::CEF_PERMISSION_TYPE_LOCAL_NETWORK, "local-network"),
                (kinds::CEF_PERMISSION_TYPE_LOOPBACK_NETWORK, "local-network"),
                (kinds::CEF_PERMISSION_TYPE_LOCAL_NETWORK_ACCESS_DEPRECATED, "local-network"),
            ];
            let known = wants.iter().fold(harmless, |known, (kind, _)| known | *kind as u32);
            if requested & !known != 0 {
                // One the app has no question for yet is not given unasked.
                callback.cont(PermissionRequestResult::DENY);
                return 1;
            }
            let wants = wants
                .into_iter()
                .filter(|(kind, _)| requested & *kind as u32 != 0)
                .map(|(_, name)| name.into())
                .collect();
            let about = About::Permission { page, origin: lent(origin), wants };
            ask(about, Vec::new(), move |reply, _| {
                on_ui(move || {
                    callback.cont(if reply.yes {
                        PermissionRequestResult::ACCEPT
                    } else {
                        PermissionRequestResult::DENY
                    });
                });
            });
            1
        }
    }
}

/// The files of the drag over one of the browsers now, or last, and which.
static DRAGGED: Mutex<Option<(i32, Vec<String>)>> = Mutex::new(None);

/// The files last dragged over `browser`, once: they were let go on it.
pub fn dropped(browser: i32) -> Option<Vec<String>> {
    let mut dragged = DRAGGED.lock().unwrap_or_else(PoisonError::into_inner);
    let (_, files) = dragged.take_if(|(over, _)| *over == browser)?;
    Some(files)
}

/// What `page` is sent to is on this computer's disk, which the engine lets no page ask for: a file let go on one that had
/// no use for it. Whether it was.
fn takes(browser: Option<i32>, page: u32, url: &str) -> bool {
    let is_file = scheme(url) == "file";
    if let Some(files) = browser.filter(|_| is_file).and_then(dropped) {
        say(Word::Dropped { page, files });
    }
    is_file
}

wrap_drag_handler! {
    struct Drags;

    impl DragHandler {
        // Where they are is said here and never again.
        fn on_drag_enter(&self, browser: Option<&mut Browser>, drag_data: Option<&mut DragData>, _mask: DragOperationsMask) -> i32 {
            let mut paths = CefStringList::new();
            if let Some(drag) = drag_data {
                drag.file_paths(Some(&mut paths));
            }
            let files: Vec<String> = paths.into_iter().collect();
            let over = browser.map(|browser| browser.identifier());
            // Over any page of a window they may go on to the window's own, which has to be ready for them by then.
            if !files.is_empty() && let Some(whose) = over.and_then(who) {
                windows::files_over(&whose);
            }
            let dragged = over.map(|over| (over, files)).filter(|(_, files)| !files.is_empty());
            *DRAGGED.lock().unwrap_or_else(PoisonError::into_inner) = dragged;
            0
        }

        fn on_draggable_regions_changed(
            &self,
            browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            regions: Option<&[DraggableRegion]>,
        ) {
            // A site drags no window, whatever its styles say.
            if let Some(Who::Window(window)) = whose(browser) {
                windows::drags(&window, regions.unwrap_or_default());
            }
        }
    }
}

/* ITS KEYS. */

const ESCAPE: i32 = 0x1B;
const F11: i32 = 0x7A;
const F12: i32 = 0x7B;
/// `=`, `-` and `0`, and the same on the number pad.
const LARGER: [i32; 2] = [0xBB, 0x6B];
const SMALLER: [i32; 2] = [0xBD, 0x6D];
const AS_MADE: [i32; 2] = [0x30, 0x60];

fn press(event: &KeyEvent) -> Press {
    let held = |flag: flags| event.modifiers & flag.0 != 0;
    // The third level of a keyboard is how a letter is written there, and no chord.
    let is_letter = held(flags::EVENTFLAG_ALTGR_DOWN);
    Press {
        code: event.windows_key_code,
        ctrl: held(flags::EVENTFLAG_CONTROL_DOWN) && !is_letter,
        shift: held(flags::EVENTFLAG_SHIFT_DOWN),
        alt: held(flags::EVENTFLAG_ALT_DOWN) && !is_letter,
    }
}

thread_local! {
    /// The browser that was just said to be about to have the keyboard, for going to another address.
    static ANNOUNCED: Cell<Option<i32>> = const { Cell::new(None) };
}

wrap_focus_handler! {
    struct Focuses;

    impl FocusHandler {
        // A page that comes to another address asks for the keyboard, and has it from the one before it: never from one
        // that stands beside it, where the person may be writing.
        fn on_set_focus(&self, browser: Option<&mut Browser>, source: FocusSource) -> i32 {
            let browser = browser.map(|browser| browser.identifier());
            ANNOUNCED.set(browser);
            i32::from(match browser.and_then(who) {
                Some(Who::Page(page)) => source == FocusSource::NAVIGATION && windows::is_typed_beside(page),
                // One closed that still fetches something is seen nowhere, and what is typed there would be lost.
                Some(Who::Gone) => true,
                _ => false,
            })
        }

        // One out of sight that did not go anywhere is given it by its site's worker alone (`WindowClient.focus()`), which
        // the engine lets it do as a notification of the site's is pressed.
        fn on_got_focus(&self, browser: Option<&mut Browser>) {
            let browser = browser.map(|browser| browser.identifier());
            let is_announced = ANNOUNCED.take() == browser;
            if let Some(Who::Page(page)) = browser.and_then(who) {
                say(if is_announced || windows::is_laid(page) {
                    Word::Keyboard { page }
                } else {
                    Word::Wants { page }
                });
            }
        }
    }
}

wrap_keyboard_handler! {
    struct Keys;

    impl KeyboardHandler {
        // Before the page hears of it.
        fn on_pre_key_event(
            &self,
            browser: Option<&mut Browser>,
            event: Option<&KeyEvent>,
            _os_event: Option<&mut cef::sys::XEvent>,
            _is_keyboard_shortcut: Option<&mut i32>,
        ) -> i32 {
            let (Some(browser), Some(event)) = (browser, event) else {
                return 0;
            };
            let Some(Who::Page(page)) = who(browser.identifier()) else {
                return 0;
            };
            if event.type_ != KeyEventType::RAWKEYDOWN {
                return 0;
            }
            let press = press(event);
            if press.code == ESCAPE && windows::is_full(page) {
                if let Some(host) = browser.host() {
                    host.exit_fullscreen(1);
                }
                return 1;
            }
            let of = if windows::is_workspace(page) { IN_WORKSPACE } else { IN_WEB };
            i32::from(takes_key(of, page, press))
        }

        // Once the page had no use for it.
        fn on_key_event(
            &self,
            browser: Option<&mut Browser>,
            event: Option<&KeyEvent>,
            _os_event: Option<&mut cef::sys::XEvent>,
        ) -> i32 {
            let (Some(browser), Some(event)) = (browser, event) else {
                return 0;
            };
            let (Some(whose), KeyEventType::RAWKEYDOWN) = (who(browser.identifier()), event.type_) else {
                return 0;
            };
            let press = press(event);
            if let Who::Page(page) = whose
                && !windows::is_workspace(page)
                && takes_key(AFTER_WEB, page, press)
            {
                return 1;
            }
            let Press { code, ctrl, shift, alt } = press;
            if (code, ctrl, shift, alt) == (F11, false, false, false) {
                windows::bare(&whose);
                return 1;
            }
            let (Who::Page(_) | Who::Popup(_), Some(host)) = (whose, browser.host()) else {
                return 0;
            };
            match (code, ctrl, shift, alt) {
                (code, true, _, false) if LARGER.contains(&code) => host.zoom(ZoomCommand::IN),
                (code, true, _, false) if SMALLER.contains(&code) => host.zoom(ZoomCommand::OUT),
                (code, true, false, false) if AS_MADE.contains(&code) => host.zoom(ZoomCommand::RESET),
                (F12, false, false, false) | (0x49, true, true, false) => inspect(browser, None),
                (0x50, true, false, false) => prints::print(browser),
                _ => return 0,
            }
            1
        }
    }
}

/// The developer tools of what `browser` shows, on what is at this point of it.
pub fn inspect(browser: &Browser, at: Option<Point>) {
    if let Some(host) = browser.host() {
        host.show_dev_tools(None, Some(&mut Tools::new()), None, at.as_ref());
    }
}
