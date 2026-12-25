//! THE APP'S OWN PAGES (`tauri://localhost/…`), served by the app over the socket, and the commands they call, which come
//! the same way. Who asks is told by the browser the request came from, never by anything it says of itself: a window's own
//! page has all of it, and one on a file of this computer, which shows whatever the file holds, no command.

use crate::asks::ask;
use crate::client;
use crate::ui::text;
use crate::windows::{Who, who};
use crate::wire::{About, Reply, Word, say};
use cef::*;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

pub const SCHEME: &str = "tauri";
pub const HOST: &str = "localhost";
/// Where a page calls a command of the app's.
const CALL: &str = "/__call/";
/// What a window's own page says of files let go on it: that they are its to open. Which, no page is told.
const DROPPED: &str = "/__dropped";

/// Whether `url` is a page of the app's own.
pub fn is_own(url: &str) -> bool {
    url.strip_prefix("tauri://localhost")
        .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

#[derive(Default)]
struct Served {
    reply: Reply,
    body: Vec<u8>,
    read: usize,
}

/// A response the app gives, read by the engine as it wants it.
#[derive(Clone, Default)]
pub struct Given(Arc<Mutex<Served>>);

impl Given {
    pub fn new(reply: Reply, body: Vec<u8>) -> Self {
        let response = Given::default();
        response.fill(reply, body);
        response
    }

    fn held(&self) -> MutexGuard<'_, Served> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn fill(&self, reply: Reply, body: Vec<u8>) {
        *self.held() = Served {
            reply,
            body,
            read: 0,
        };
    }

    fn head(&self, response: &Response) -> i64 {
        let held = self.held();
        response.set_status(held.reply.status);
        response.set_mime_type(Some(&CefString::from(held.reply.mime.as_str())));
        for (name, value) in &held.reply.headers {
            response.set_header_by_name(
                Some(&CefString::from(name.as_str())),
                Some(&CefString::from(value.as_str())),
                1,
            );
        }
        i64::try_from(held.body.len()).unwrap_or(-1)
    }

    /// # Safety
    /// `out` is `room` bytes long.
    unsafe fn read(&self, out: *mut u8, room: i32) -> i32 {
        let mut held = self.held();
        let left = held.body.get(held.read..).unwrap_or_default();
        let count = left.len().min(usize::try_from(room).unwrap_or(0));
        // SAFETY: no more than either side has, and the two never overlap.
        unsafe { std::ptr::copy_nonoverlapping(left.as_ptr(), out, count) };
        held.read += count;
        i32::try_from(count).unwrap_or(0)
    }
}

// Answers one request with what `response` holds, at once or after `asks` was answered.
wrap_resource_handler! {
    pub struct Answers {
        response: Given,
        asks: Option<About>,
    }

    impl ResourceHandler {
        fn open(
            &self,
            request: Option<&mut Request>,
            handle_request: Option<&mut i32>,
            callback: Option<&mut Callback>,
        ) -> i32 {
            let Some(about) = self.asks.clone() else {
                if let Some(now) = handle_request {
                    *now = 1;
                }
                return 1;
            };
            let (Some(later), Some(callback)) = (handle_request, callback.cloned()) else {
                return 0;
            };
            *later = 0;
            let response = self.response.clone();
            ask(about, request.map(|request| body(request)).unwrap_or_default(), move |reply, body| {
                response.fill(reply, body);
                callback.cont();
            });
            1
        }

        fn response_headers(
            &self,
            response: Option<&mut Response>,
            response_length: Option<&mut i64>,
            _redirect_url: Option<&mut CefString>,
        ) {
            if let (Some(response), Some(length)) = (response, response_length) {
                *length = self.response.head(response);
            }
        }

        fn read(
            &self,
            data_out: *mut u8,
            bytes_to_read: i32,
            bytes_read: Option<&mut i32>,
            _callback: Option<&mut ResourceReadCallback>,
        ) -> i32 {
            // SAFETY: the engine's own buffer, as long as it says.
            let count = unsafe { self.response.read(data_out, bytes_to_read) };
            if let Some(read) = bytes_read {
                *read = count;
            }
            i32::from(count > 0)
        }
    }
}

/// What a request carries.
fn body(request: &Request) -> Vec<u8> {
    let Some(data) = request.post_data() else {
        return Vec::new();
    };
    let mut elements = vec![None; data.element_count()];
    data.elements(Some(&mut elements));
    elements
        .into_iter()
        .flatten()
        .flat_map(|element| {
            let mut bytes = vec![0u8; element.bytes_count()];
            element.bytes(bytes.len(), bytes.as_mut_ptr());
            bytes
        })
        .collect()
}

wrap_scheme_handler_factory! {
    struct Factory;

    impl SchemeHandlerFactory {
        fn create(
            &self,
            browser: Option<&mut Browser>,
            frame: Option<&mut Frame>,
            _scheme_name: Option<&CefString>,
            request: Option<&mut Request>,
        ) -> Option<ResourceHandler> {
            let said = |status: i32| Some(Answers::new(Given::new(Reply { status, ..Reply::default() }, Vec::new()), None));
            let refused = || said(403);
            let browser = browser.map(|browser| browser.identifier());
            let Some(whose) = browser.and_then(who) else {
                return refused();
            };
            // A frame of it is no page of the app's, whatever it shows.
            if frame.is_some_and(|frame| frame.is_main() == 0) {
                return refused();
            }
            let request = request?;
            let url = text(&request.url());
            let path = url.strip_prefix("tauri://localhost")?;
            let path = path.split(['?', '#']).next().unwrap_or(path).to_string();
            let about = match (whose, path.strip_prefix(CALL)) {
                (Who::Window(window), None) if path == DROPPED => {
                    if let Some(files) = browser.and_then(client::dropped) {
                        say(Word::WindowDropped { window, files });
                    }
                    return said(204);
                }
                (Who::Window(window), Some(command)) => About::Call { window, command: command.to_string() },
                (Who::Window(window), None) => About::Asset { window, path },
                // Only in a profile that has these pages at all (`serve`), so it is one of them.
                (Who::Page(page), None) => About::File { page, path },
                _ => return refused(),
            };
            Some(Answers::new(Given::default(), Some(about)))
        }
    }
}

/// `context` has the app's own pages from now on. No other has: at the same address a page of the web's finds nothing.
pub fn serve(context: &RequestContext) {
    context.register_scheme_handler_factory(
        Some(&CefString::from(SCHEME)),
        Some(&CefString::from(HOST)),
        Some(&mut Factory::new()),
    );
}

/// The scheme as every process of the engine has to know it, before anything else.
pub fn register(registrar: Option<&mut SchemeRegistrar>) {
    use cef::sys::cef_scheme_options_t as options;
    let secure = options::CEF_SCHEME_OPTION_STANDARD as i32
        | options::CEF_SCHEME_OPTION_DISPLAY_ISOLATED as i32
        | options::CEF_SCHEME_OPTION_SECURE as i32
        | options::CEF_SCHEME_OPTION_CORS_ENABLED as i32
        | options::CEF_SCHEME_OPTION_FETCH_ENABLED as i32;
    if let Some(registrar) = registrar {
        registrar.add_custom_scheme(Some(&CefString::from(SCHEME)), secure);
    }
}
