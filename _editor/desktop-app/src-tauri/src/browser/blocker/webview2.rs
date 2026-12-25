//! Requests in WebView2, judged as they are made (blocker.rs): the engine asks about each before it leaves, a frame's and a
//! worker's too, and takes the answer it is given for the site's. While nothing is blocked anywhere it is told not to ask.
//!
//! What a list has run before a site's own scripts has to be with the engine before the page sets out: told anything new
//! while a page is on its way, it keeps that until the page is there. So it is handed over as soon as anyone knows where a
//! page is going (`toward`: a link pressed, an address typed), and each tab keeps it for the sites it was on. On a site
//! come to by neither, a redirect's, it runs the moment the page is there, which is as soon as an extension's would.
//!
//! A frame's is handed over as the frame sets out, which holds nothing up: it is there before the site has answered. One
//! that came faster than that, out of the cache, is given it as soon as it is there (looks/native.rs).

use super::{before, disguise as disguises, judged, Asked, Instead};
use crate::browser::looks::native::{attach, call, source, PAGE};
use crate::browser::Browser;
use serde_json::json;
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use tauri::{AppHandle, Manager, Url, Webview};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{
    take_pwstr, AddScriptToExecuteOnDocumentCreatedCompletedHandler,
    NavigationStartingEventHandler, WebResourceRequestedEventHandler,
};
use windows::core::{Interface, HSTRING, PWSTR};
use windows::Win32::UI::Shell::SHCreateMemStream;

// SAFETY, for every unsafe block here: calls on the controller this webview owns, on the thread that created it, which is
// where `with_webview` runs its closure and where WebView2 raises its events.

/// Every address of the web's; a file's or an extension's own is nobody's advert.
const WEB: &str = "http*";

/// How many sites' scripts a tab keeps; with one more it begins again.
const KEPT: usize = 32;

/// What runs in one site's documents before anything of theirs.
struct Before {
    script: String,
    /// The engine's name for it, to take it back by, once it has said so.
    name: Option<String>,
}

thread_local! {
    /// Where each tab's page set out for last: the one request that is the page itself.
    static GOING: RefCell<HashMap<u32, String>> = RefCell::default();
    /// What each tab's engine was handed, by the host name it is for.
    static BEFORE: RefCell<HashMap<u32, HashMap<String, Before>>> = RefCell::default();
    /// What it was handed for the frames of the page it is on, by theirs: its name for each, once it has said so.
    static FRAMES: RefCell<HashMap<u32, HashMap<String, Option<String>>>> = RefCell::default();
    /// What each tab's engine was handed over its first disguise, by its names for them.
    static DISGUISED: RefCell<HashMap<u32, Vec<String>>> = RefCell::default();
    /// The tabs whose engine asks.
    static WATCHED: RefCell<HashSet<u32>> = RefCell::default();
}

pub fn put(app: &AppHandle, page: &Webview, id: u32, private: bool) {
    let app = app.clone();
    let _ = page.with_webview(move |view| {
        let Ok(core) = (unsafe { view.controller().CoreWebView2() }) else {
            return;
        };
        let mut token = 0i64;
        let starting = NavigationStartingEventHandler::create(Box::new({
            let app = app.clone();
            move |core, args| {
                if let (Some(core), Some(args)) = (core, args) {
                    let mut to = PWSTR::null();
                    unsafe { args.Uri(&mut to)? };
                    sets_out(&app, &core, id, private, take_pwstr(to));
                }
                Ok(())
            }
        }));
        let frame_starting = NavigationStartingEventHandler::create(Box::new({
            let app = app.clone();
            move |core, args| {
                if let (Some(core), Some(args)) = (core, args) {
                    let mut to = PWSTR::null();
                    unsafe { args.Uri(&mut to)? };
                    hand_frame(&app, &core, id, private, &take_pwstr(to));
                }
                Ok(())
            }
        }));
        let requested = WebResourceRequestedEventHandler::create(Box::new(move |core, args| {
            if let (Some(core), Some(args)) = (core, args) {
                if let Some(instead) = unsafe { asked(&app, id, private, &core, &args)? } {
                    unsafe { answer(&core, &args, instead)? };
                }
            }
            Ok(())
        }));
        unsafe {
            let _ = core.add_NavigationStarting(&starting, &mut token);
            let _ = core.add_FrameNavigationStarting(&frame_starting, &mut token);
            let _ = core.add_WebResourceRequested(&requested, &mut token);
        }
    });
}

fn host_of(url: &str) -> Option<String> {
    Url::parse(url).ok()?.host_str().map(str::to_string)
}

fn sets_out(app: &AppHandle, core: &ICoreWebView2, id: u32, private: bool, mut to: String) {
    drop_frames(core, id);
    hand(app, core, id, private, &to);
    // A request says nothing of the place in the page.
    to.truncate(to.find('#').unwrap_or(to.len()));
    GOING.with_borrow_mut(|going| going.insert(id, to));
}

/// Sends tab `id`'s page to `url`, unless it was sent somewhere while this waited.
pub fn set_out(page: &Webview, id: u32, url: &Url) {
    let url = HSTRING::from(url.as_str());
    let _ = page.with_webview(move |view| {
        if GOING.with_borrow(|going| going.contains_key(&id)) {
            return;
        }
        if let Ok(core) = unsafe { view.controller().CoreWebView2() } {
            let _ = unsafe { core.Navigate(&url) };
        }
    });
}

/// Tab `id`'s page is about to go to `url`.
pub fn toward(app: &AppHandle, page: &Webview, id: u32, private: bool, url: &str) {
    let (app, url) = (app.clone(), url.to_string());
    let _ = page.with_webview(move |view| {
        if let Ok(core) = unsafe { view.controller().CoreWebView2() } {
            hand(&app, &core, id, private, &url);
        }
    });
}

/// Hands tab `id`'s engine what is to run at `url`, unless it has it, and takes back what was to run there before.
fn hand(app: &AppHandle, core: &ICoreWebView2, id: u32, private: bool, url: &str) {
    let Some(host) = host_of(url) else {
        return;
    };
    let script = before(app, url, private, url).unwrap_or_default();
    let last: Option<Vec<Before>> = BEFORE.with_borrow_mut(|before| {
        let kept = before.entry(id).or_default();
        // Most sites have none.
        if kept.get(&host).map_or("", |kept| &kept.script) == script {
            return None;
        }
        let last = if kept.len() < KEPT {
            kept.remove(&host).into_iter().collect()
        } else {
            kept.drain().map(|(_, last)| last).collect()
        };
        if !script.is_empty() {
            let script = script.clone();
            kept.insert(host.clone(), Before { script, name: None });
        }
        Some(last)
    });
    let Some(last) = last else {
        return;
    };
    for name in last.into_iter().filter_map(|last| last.name) {
        take_back(core, &name);
    }
    if script.is_empty() {
        return;
    }
    let given = json!({ "source": script, "runImmediately": true });
    let own = core.clone();
    let added = move |added: Option<serde_json::Value>| {
        let Some(name) = added.and_then(|added| added["identifier"].as_str().map(str::to_string))
        else {
            return;
        };
        let is_kept = BEFORE.with_borrow_mut(|before| {
            let kept = before.get_mut(&id)?.get_mut(&host)?;
            (kept.script == script).then(|| kept.name = Some(name.clone()))
        });
        if is_kept.is_none() {
            take_back(&own, &name);
        }
    };
    call(
        core,
        "",
        "Page.addScriptToEvaluateOnNewDocument",
        &given,
        Some(Box::new(added)),
    );
}

/// Nothing begins with the script the engine calls `name` any longer.
fn take_back(core: &ICoreWebView2, name: &str) {
    let given = json!({ "identifier": name });
    call(
        core,
        "",
        "Page.removeScriptToEvaluateOnNewDocument",
        &given,
        None,
    );
}

/// Hands tab `id`'s engine what is to run in the frame of its page that sets out for `url`. By the one call that reaches a
/// frame in a process of its own before that is there.
fn hand_frame(app: &AppHandle, core: &ICoreWebView2, id: u32, private: bool, url: &str) {
    let page = source(core);
    // The page's own site has it by `hand`, in every frame of its process.
    let Some(host) = host_of(url).filter(|host| Some(host) != host_of(&page).as_ref()) else {
        return;
    };
    let is_there = FRAMES.with_borrow(|frames| {
        let frames = frames.get(&id);
        frames.is_some_and(|frames| frames.contains_key(&host) || frames.len() >= KEPT)
    });
    let Some(script) = before(app, &page, private, url).filter(|_| !is_there) else {
        return;
    };
    FRAMES.with_borrow_mut(|frames| {
        let frames = frames.entry(id).or_default();
        frames.insert(host.clone(), None);
    });
    let own = core.clone();
    let added = AddScriptToExecuteOnDocumentCreatedCompletedHandler::create(Box::new(
        move |done, name: String| {
            done?;
            let is_kept = FRAMES.with_borrow_mut(|frames| {
                let kept = frames.get_mut(&id)?.get_mut(&host)?;
                kept.is_none().then(|| *kept = Some(name.clone()))
            });
            // The page it was for is gone.
            if is_kept.is_none() {
                unsafe { own.RemoveScriptToExecuteOnDocumentCreated(&HSTRING::from(name))? };
            }
            Ok(())
        },
    ));
    let script = HSTRING::from(format!("if (window !== window.top) {script}"));
    unsafe {
        let _ = core.AddScriptToExecuteOnDocumentCreated(&script, &added);
    }
}

/// Whether the frame at `url` of tab `id`'s page begins with what a list says already.
pub fn frame_begins(id: u32, url: &str) -> bool {
    let Some(host) = host_of(url) else {
        return false;
    };
    FRAMES.with_borrow(|frames| {
        let name = frames.get(&id).and_then(|frames| frames.get(&host));
        name.is_some_and(Option::is_some)
    })
}

/// What the frames of tab `id`'s page began with goes with it: the next one's site may be let through.
fn drop_frames(core: &ICoreWebView2, id: u32) {
    let frames = FRAMES.with_borrow_mut(|frames| frames.remove(&id));
    for name in frames.into_iter().flatten().filter_map(|(_, name)| name) {
        unsafe {
            let _ = core.RemoveScriptToExecuteOnDocumentCreated(&HSTRING::from(name));
        }
    }
}

/// Every document tab `id` begins from here on is disguised as was just chosen. By the script again, which runs after the one
/// the tab was made with and takes back what that did (page-looks, disguise.ts): the engine never says the name of that one.
pub fn disguise(app: &AppHandle, page: &Webview, id: u32, private: bool) {
    let Some(script) = disguises::for_every_page(app, private) else {
        return;
    };
    let holds = super::holds(app);
    let _ = page.with_webview(move |view| {
        let Ok(core) = (unsafe { view.controller().CoreWebView2() }) else {
            return;
        };
        attach(&core, PAGE, holds);
        let last = DISGUISED.with_borrow_mut(|disguised| disguised.remove(&id));
        for name in last.into_iter().flatten() {
            unsafe {
                let _ = core.RemoveScriptToExecuteOnDocumentCreated(&HSTRING::from(name));
            }
        }
        let added = AddScriptToExecuteOnDocumentCreatedCompletedHandler::create(Box::new(
            move |done, name: String| {
                done?;
                DISGUISED.with_borrow_mut(|disguised| disguised.entry(id).or_default().push(name));
                Ok(())
            },
        ));
        unsafe {
            let _ = core.AddScriptToExecuteOnDocumentCreated(&HSTRING::from(script), &added);
        }
    });
}

/// The engine asks about tab `id`'s requests from here on, or no longer, and runs nothing where nothing is blocked now.
pub fn watch(app: &AppHandle, page: &Webview, id: u32, private: bool, on: bool) {
    let app = app.clone();
    let _ = page.with_webview(move |view| {
        let changed = WATCHED.with_borrow_mut(|watched| {
            if on {
                watched.insert(id)
            } else {
                watched.remove(&id)
            }
        });
        let Ok(core) = (unsafe { view.controller().CoreWebView2() }) else {
            return;
        };
        let hosts: Vec<String> = BEFORE.with_borrow(|before| {
            before
                .get(&id)
                .into_iter()
                .flat_map(|kept| kept.keys().cloned())
                .collect()
        });
        for host in hosts {
            hand(&app, &core, id, private, &format!("https://{host}/"));
        }
        drop_frames(&core, id);
        if !changed {
            return;
        }
        let (web, all) = (HSTRING::from(WEB), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL);
        unsafe {
            let _ = match (core.cast::<ICoreWebView2_22>(), on) {
                (Ok(core), true) => core.AddWebResourceRequestedFilterWithRequestSourceKinds(
                    &web,
                    all,
                    COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
                ),
                (Ok(core), false) => core.RemoveWebResourceRequestedFilterWithRequestSourceKinds(
                    &web,
                    all,
                    COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
                ),
                (Err(_), true) => core.AddWebResourceRequestedFilter(&web, all),
                (Err(_), false) => core.RemoveWebResourceRequestedFilter(&web, all),
            };
        }
    });
}

unsafe fn asked(
    app: &AppHandle,
    id: u32,
    private: bool,
    core: &ICoreWebView2,
    args: &ICoreWebView2WebResourceRequestedEventArgs,
) -> windows::core::Result<Option<Instead>> {
    let request = args.Request()?;
    let (mut url, mut page, mut method) = (PWSTR::null(), PWSTR::null(), PWSTR::null());
    let mut context = COREWEBVIEW2_WEB_RESOURCE_CONTEXT_OTHER;
    request.Uri(&mut url)?;
    let url = take_pwstr(url);
    args.ResourceContext(&mut context)?;
    let is_page = context == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT
        && GOING.with_borrow(|going| going.get(&id) == Some(&url));
    let page = if is_page {
        url.clone()
    } else {
        core.Source(&mut page)?;
        take_pwstr(page)
    };
    let headers = request.Headers()?;
    if app.state::<Browser>().blocker().is_strict(&page, private) {
        // Not to be sold (globalprivacycontrol.org), as the page itself is told by its disguise.
        headers.SetHeader(&HSTRING::from("Sec-GPC"), &HSTRING::from("1"))?;
    }
    if is_page {
        return Ok(None);
    }
    request.Method(&mut method)?;
    // The document that asks says where it is; one that will not is taken for the page.
    let mut from = PWSTR::null();
    let from = match headers.GetHeader(&HSTRING::from("Referer"), &mut from) {
        Ok(()) => take_pwstr(from),
        Err(_) => page.clone(),
    };
    let asked = Asked {
        url: &url,
        from: &from,
        kind: kind(context),
        method: &take_pwstr(method),
    };
    Ok(judged(app, id, &page, private, &asked))
}

fn kind(context: COREWEBVIEW2_WEB_RESOURCE_CONTEXT) -> &'static str {
    match context {
        // The page itself is let through before this is asked.
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT => "subdocument",
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_STYLESHEET => "stylesheet",
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_IMAGE => "image",
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_MEDIA => "media",
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_FONT => "font",
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_SCRIPT => "script",
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_XML_HTTP_REQUEST
        | COREWEBVIEW2_WEB_RESOURCE_CONTEXT_FETCH
        | COREWEBVIEW2_WEB_RESOURCE_CONTEXT_EVENT_SOURCE => "xmlhttprequest",
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_WEBSOCKET => "websocket",
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_PING => "ping",
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_CSP_VIOLATION_REPORT => "csp_report",
        _ => "other",
    }
}

unsafe fn answer(
    core: &ICoreWebView2,
    args: &ICoreWebView2WebResourceRequestedEventArgs,
    instead: Instead,
) -> windows::core::Result<()> {
    let mut headers = format!("Content-Type: {}\r\nCache-Control: no-store", instead.kind);
    if instead.status == 200 {
        // A stand-in is for whoever asked, on another site or not. One told no is told nothing more, as of a site that
        // cannot be reached.
        let mut origin = PWSTR::null();
        let asked = args.Request()?.Headers()?;
        let origin = match asked.GetHeader(&HSTRING::from("Origin"), &mut origin) {
            Ok(()) => take_pwstr(origin),
            Err(_) => "*".into(),
        };
        headers.push_str(&format!("\r\nAccess-Control-Allow-Origin: {origin}"));
        if origin != "*" {
            headers.push_str("\r\nAccess-Control-Allow-Credentials: true");
        }
    }
    let body = SHCreateMemStream(Some(&instead.body));
    let reason = if instead.status == 200 {
        "OK"
    } else {
        "Blocked"
    };
    let response = core
        .cast::<ICoreWebView2_2>()?
        .Environment()?
        .CreateWebResourceResponse(
            body.as_ref(),
            instead.status,
            &HSTRING::from(reason),
            &HSTRING::from(headers),
        )?;
    args.SetResponse(&response)
}

pub fn gone(id: u32) {
    BEFORE.with_borrow_mut(|before| before.remove(&id));
    FRAMES.with_borrow_mut(|frames| frames.remove(&id));
    DISGUISED.with_borrow_mut(|disguised| disguised.remove(&id));
    GOING.with_borrow_mut(|going| going.remove(&id));
    WATCHED.with_borrow_mut(|watched| watched.remove(&id));
}
