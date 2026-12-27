//! The script in WebKitGTK's pages: put into every frame by the engine itself, and heard through a message handler of its
//! world. Each word is a promise there, so an answer goes back to the very document that asked, a frame's as much as the
//! page's own. A line of script, which is how a page is told of a change, WebKit runs in the page's own document alone.

use super::{heard, SAY, WORLD};
use gtk::glib::object::ObjectExt;
use gtk::glib::translate::ToGlibPtr;
use gtk::glib::value::ToValue;
use gtk::{gio, glib};
use javascriptcore::ValueExt;
use std::cell::RefCell;
use std::collections::HashMap;
use tauri::{AppHandle, Webview};
use webkit2gtk::ffi;
use webkit2gtk::{
    UserContentInjectedFrames, UserContentManagerExt, UserScript, UserScriptInjectionTime,
    WebViewExt,
};

thread_local! {
    /// The script each tab's pages begin with, to take back when another is to.
    static PUT: RefCell<HashMap<u32, UserScript>> = RefCell::default();
}

/// Where the answer to a word goes. The crate does not wrap it. Let go of unanswered, it is told that there is none.
struct Reply(*mut ffi::WebKitScriptMessageReply);

// SAFETY: it is only carried between threads. What is done with it (`give`, `drop`) is done on the main one, where WebKit is
// used and where it came.
unsafe impl Send for Reply {}

impl Reply {
    /// The one a signal was raised with.
    fn of(raised: &glib::Value) -> Option<Self> {
        // SAFETY: the signal's own argument, a boxed reply, which is alive as long as it is raised and kept by the reference.
        let reply = unsafe { glib::gobject_ffi::g_value_get_boxed(raised.to_glib_none().0) }
            .cast::<ffi::WebKitScriptMessageReply>();
        (!reply.is_null()).then(|| Reply(unsafe { ffi::webkit_script_message_reply_ref(reply) }))
    }

    fn give(self, text: String) {
        glib::MainContext::default().invoke(move || {
            // All of it goes along, not the bare pointer.
            let reply = self;
            let said =
                javascriptcore::Value::new_string(&javascriptcore::Context::new(), Some(&text));
            // SAFETY: the reference this holds, and a value of this call's.
            unsafe { ffi::webkit_script_message_reply_return_value(reply.0, said.to_glib_none().0) }
        });
    }
}

impl Drop for Reply {
    fn drop(&mut self) {
        struct Last(*mut ffi::WebKitScriptMessageReply);
        // SAFETY: as `Reply`'s.
        unsafe impl Send for Last {}
        let last = Last(self.0);
        glib::MainContext::default().invoke(move || {
            let last = last;
            // SAFETY: the one reference `of` took.
            unsafe { ffi::webkit_script_message_reply_unref(last.0) }
        });
    }
}

fn begin_with(view: &webkit2gtk::WebView, id: u32, script: &str) {
    let Some(manager) = view.user_content_manager() else {
        return;
    };
    let script = UserScript::for_world(
        script,
        UserContentInjectedFrames::AllFrames,
        UserScriptInjectionTime::Start,
        WORLD,
        &[],
        &[],
    );
    manager.add_script(&script);
    if let Some(before) = PUT.with_borrow_mut(|put| put.insert(id, script)) {
        manager.remove_script(&before);
    }
}

fn run(view: &webkit2gtk::WebView, line: &str) {
    view.call_async_javascript_function(
        line,
        None,
        Some(WORLD),
        None,
        None::<&gio::Cancellable>,
        |_| {},
    );
}

/// Runs `code` in the page's own world and says whether it came to something: in the page itself, which is all WebKit runs
/// a line in.
fn come_to(
    view: &webkit2gtk::WebView,
    code: &str,
    is_page: bool,
    then: impl FnOnce(bool) + 'static,
) {
    if !is_page {
        return then(false);
    }
    view.call_async_javascript_function(
        &format!("return !!(await ({code}));"),
        None,
        None,
        None,
        None::<&gio::Cancellable>,
        |ran| then(ran.is_ok_and(|ran| ran.to_boolean())),
    );
}

pub fn put(app: &AppHandle, page: &Webview, id: u32, _private: bool, script: String) {
    let app = app.clone();
    let _ = page.with_webview(move |view| {
        let view = view.inner();
        let Some(manager) = view.user_content_manager() else {
            return;
        };
        let own = view.downgrade();
        let word = format!("script-message-with-reply-received::{SAY}");
        manager.connect_local(&word, false, move |raised| {
            let said = raised.get(1)?.get::<javascriptcore::Value>().ok()?;
            let reply = Reply::of(raised.get(2)?)?;
            let page = own.upgrade()?;
            heard(
                &app,
                id,
                &said.to_string(),
                move |answer| reply.give(answer),
                |code, is_page, then| come_to(&page, &code, is_page, then),
            );
            Some(true.to_value())
        });
        manager.register_script_message_handler_with_reply(SAY, WORLD);
        begin_with(&view, id, &script);
    });
}

pub fn retell(
    _app: &AppHandle,
    page: &Webview,
    id: u32,
    _private: bool,
    script: String,
    told: String,
) {
    let _ = page.with_webview(move |view| {
        let view = view.inner();
        begin_with(&view, id, &script);
        run(&view, &told);
    });
}

pub fn say_to(page: &Webview, line: String) {
    let _ = page.with_webview(move |view| run(&view.inner(), &line));
}

/// What `page` still has to say as it goes is not heard: another page of its tab may be up by then, whose it would be
/// taken for.
pub fn hush(page: &Webview) {
    let _ = page.with_webview(|view| {
        if let Some(manager) = view.inner().user_content_manager() {
            manager.unregister_script_message_handler_in_world(SAY, WORLD);
        }
    });
}

/// Tab `id` closed.
pub fn gone(id: u32) {
    PUT.with_borrow_mut(|put| put.remove(&id));
}
