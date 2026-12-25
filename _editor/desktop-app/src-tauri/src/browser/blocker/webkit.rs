//! Requests in WebKitGTK (blocker.rs): it is handed the lists as rules of its own, which its network process holds every
//! page to. The rules are compiled once into a file beside the lists, which takes it some seconds, and only read after.
//! A site that is let through is so by its page not having the rules, seen to as each page sets out.

mod signal;

use super::{before, disguise as disguises};
use crate::browser::by_site::site_of;
use crate::browser::Browser;
use gtk::glib::translate::{from_glib_full, from_glib_none, ToGlibPtr};
use gtk::{gio, glib};
use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::CString;
use std::os::unix::ffi::OsStrExt;
use tauri::{AppHandle, Manager, Webview};
use webkit2gtk::ffi;
use webkit2gtk::{
    CookieAcceptPolicy, CookieManagerExt, LoadEvent, UserContentInjectedFrames, UserContentManager,
    UserContentManagerExt, UserScript, UserScriptInjectionTime, WebViewExt, WebsiteDataManagerExt,
};

/// The rules, compiled. The crate does not wrap them.
struct Rules(*mut ffi::WebKitUserContentFilter);

impl Drop for Rules {
    fn drop(&mut self) {
        // SAFETY: the one reference this holds, taken from the call that made it.
        unsafe { ffi::webkit_user_content_filter_unref(self.0) }
    }
}

#[derive(Default)]
struct Page {
    /// The rules it is held to now, by their name; none for a site that is let through.
    rules: Option<String>,
    /// What runs before its own scripts.
    before: Option<UserScript>,
    /// It says that its reader is not to be sold.
    says: bool,
    /// Of a private window, whose cookies are apart from the others'.
    private: bool,
    /// Its site is let through.
    is_open: bool,
}

thread_local! {
    static RULES: RefCell<Option<(String, Rules)>> = const { RefCell::new(None) };
    static PAGES: RefCell<HashMap<u32, Page>> = RefCell::default();
}

type Done = Box<dyn FnOnce(Result<Rules, glib::Error>)>;

/// The store's answer to a load or a save, whichever `finish` it is.
unsafe extern "C" fn finished<const SAVED: bool>(
    store: *mut glib::gobject_ffi::GObject,
    result: *mut gio::ffi::GAsyncResult,
    done: glib::ffi::gpointer,
) {
    // SAFETY: `done` is the box `take` leaked for this one call; the store and the result are the call's own.
    let done = unsafe { Box::from_raw(done.cast::<Done>()) };
    let mut error = std::ptr::null_mut();
    let store = store.cast::<ffi::WebKitUserContentFilterStore>();
    let rules = unsafe {
        if SAVED {
            ffi::webkit_user_content_filter_store_save_finish(store, result, &mut error)
        } else {
            ffi::webkit_user_content_filter_store_load_finish(store, result, &mut error)
        }
    };
    done(if error.is_null() {
        Ok(Rules(rules))
    } else {
        Err(unsafe { from_glib_full(error) })
    });
}

/// Every page is held to `rules` from here on, called `key`: read where they were compiled before, compiled where not.
pub fn judge_by(app: &AppHandle, key: String, rules: String) {
    let folder = app
        .state::<Browser>()
        .blocker()
        .file
        .with_extension("")
        .join("webkit");
    let app = app.clone();
    let _ = app.clone().run_on_main_thread(move || {
        let (Ok(path), Ok(name)) = (
            CString::new(folder.as_os_str().as_bytes()),
            CString::new(key.as_str()),
        ) else {
            return;
        };
        // SAFETY: the main thread, where WebKit is used. The store is kept alive by the calls made on it until they end,
        // and let go of here.
        unsafe {
            let store = ffi::webkit_user_content_filter_store_new(path.as_ptr());
            let took: Done = Box::new({
                let (app, name) = (app.clone(), name.clone());
                let store: glib::Object =
                    from_glib_none(store.cast::<glib::gobject_ffi::GObject>());
                move |found| match found {
                    Ok(rules) => take(&app, key, rules),
                    Err(_) => {
                        let took: Done = Box::new(move |made| match made {
                            Ok(rules) => take(&app, key, rules),
                            Err(error) => {
                                eprintln!("browser: WebKit cannot read the filters: {error}")
                            }
                        });
                        let source = glib::Bytes::from_owned(rules);
                        let store: *mut glib::gobject_ffi::GObject = store.to_glib_none().0;
                        ffi::webkit_user_content_filter_store_save(
                            store.cast(),
                            name.as_ptr(),
                            source.to_glib_none().0,
                            std::ptr::null_mut(),
                            Some(finished::<true>),
                            Box::into_raw(Box::new(took)).cast(),
                        );
                    }
                }
            });
            ffi::webkit_user_content_filter_store_load(
                store,
                name.as_ptr(),
                std::ptr::null_mut(),
                Some(finished::<false>),
                Box::into_raw(Box::new(took)).cast(),
            );
            glib::gobject_ffi::g_object_unref(store.cast());
        }
    });
}

fn take(app: &AppHandle, key: String, rules: Rules) {
    RULES.with_borrow_mut(|held| *held = Some((key, rules)));
    let ids: Vec<u32> = PAGES.with_borrow(|pages| pages.keys().copied().collect());
    for id in ids {
        if let Some(page) = app.get_webview(&crate::browser::pages::label(id)) {
            let app = app.clone();
            let private = is_private(&app, id);
            let _ = page.with_webview(move |view| hold(&app, &view.inner(), id, private));
        }
    }
}

fn is_private(app: &AppHandle, id: u32) -> bool {
    app.state::<Browser>()
        .with_host_of(id, |_, host| host.private.is_some())
        .unwrap_or_default()
}

/// The page `view` shows, or has set out for, is held to the rules, or is not, as was chosen for its site.
fn hold(app: &AppHandle, view: &webkit2gtk::WebView, id: u32, private: bool) {
    let (Some(manager), Some(uri)) = (view.user_content_manager(), view.uri()) else {
        return;
    };
    let is_held = app.state::<Browser>().blocker().blocks_on(&uri, private);
    let manager_ptr: *mut ffi::WebKitUserContentManager = manager.to_glib_none().0;
    RULES.with_borrow(|rules| {
        let wanted = rules.as_ref().filter(|_| is_held);
        PAGES.with_borrow_mut(|pages| {
            let page = pages.entry(id).or_default();
            if page.rules.as_deref() == wanted.map(|(key, _)| key.as_str()) {
                return;
            }
            // SAFETY: the page's own manager and rules this file holds, on the main thread.
            unsafe {
                ffi::webkit_user_content_manager_remove_all_filters(manager_ptr);
                if let Some((_, rules)) = wanted {
                    ffi::webkit_user_content_manager_add_filter(manager_ptr, rules.0);
                }
            }
            page.rules = wanted.map(|(key, _)| key.clone());
        });
    });
    let disguise = disguises::for_page(app, &uri, private);
    // A page with no site yet says what the first one is to hear.
    let says = disguise.is_some() || (site_of(&uri).is_none() && super::holds(app));
    let said = PAGES
        .with_borrow_mut(|pages| std::mem::replace(&mut pages.entry(id).or_default().says, says));
    if said != says {
        signal::say(view, says);
    }
    let scripts: Vec<String> = disguise
        .into_iter()
        .chain(before(app, &uri, private, &uri))
        .collect();
    run_before(
        &manager,
        id,
        (!scripts.is_empty()).then(|| scripts.join("\n")),
    );
    keep_others_out(app, view, id, &uri, private);
}

/// Other sites' cookies are kept out by WebKit's tracking prevention, and without it by a rule of its own, looser and there
/// by default. Both are for all the pages of a session or for none: off while one is up whose site is let through.
fn keep_others_out(app: &AppHandle, view: &webkit2gtk::WebView, id: u32, uri: &str, private: bool) {
    let (is_open, is_strict_anywhere) = {
        let browser = app.state::<Browser>();
        let blocker = browser.blocker();
        let is_open = site_of(uri).is_some() && !blocker.blocks_on(uri, private);
        (is_open, blocker.is_strict_anywhere())
    };
    let is_any_open = PAGES.with_borrow_mut(|pages| {
        let page = pages.entry(id).or_default();
        (page.private, page.is_open) = (private, is_open);
        pages
            .values()
            .any(|page| page.is_open && page.private == private)
    });
    if let Some(session) = view.website_data_manager() {
        session.set_itp_enabled(is_strict_anywhere && !is_any_open);
        if let Some(cookies) = session.cookie_manager() {
            cookies.set_accept_policy(if is_any_open {
                CookieAcceptPolicy::Always
            } else {
                CookieAcceptPolicy::NoThirdParty
            });
        }
    }
}

/// `script` runs in the next document before its own, in place of what ran in the last.
fn run_before(manager: &UserContentManager, id: u32, script: Option<String>) {
    let next = script.map(|script| {
        UserScript::new(
            &script,
            UserContentInjectedFrames::AllFrames,
            UserScriptInjectionTime::Start,
            &[],
            &[],
        )
    });
    PAGES.with_borrow_mut(|pages| {
        let page = pages.entry(id).or_default();
        if let Some(last) = page.before.take() {
            manager.remove_script(&last);
        }
        if let Some(next) = &next {
            manager.add_script(next);
        }
        page.before = next;
    });
}

pub fn put(app: &AppHandle, page: &Webview, id: u32, private: bool) {
    let app = app.clone();
    let _ = page.with_webview(move |view| {
        let view = view.inner();
        hold(&app, &view, id, private);
        view.connect_load_changed(move |view, event| {
            if matches!(event, LoadEvent::Started | LoadEvent::Redirected) {
                hold(&app, view, id, private);
            }
        });
    });
}

/// Each page sees to it as it sets out, and is loaded again where that changed.
pub fn watch(_: &AppHandle, _: &Webview, _: u32, _: bool, _: bool) {}

/// As above: what it is disguised with is made anew for each.
pub fn disguise(_: &AppHandle, _: &Webview, _: u32, _: bool) {}

/// Nothing to do yet: what a page is held to and what runs in it are seen to as it sets out.
pub fn toward(_: &AppHandle, _: &Webview, _: u32, _: bool, _: &str) {}

pub fn gone(id: u32) {
    PAGES.with_borrow_mut(|pages| pages.remove(&id));
}
