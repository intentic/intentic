//! The script in WebView2's pages, over the engine's DevTools protocol, which needs no debugging port open to it. Never by
//! turning its `Runtime` on, which a page can tell: the world is known by its name, and the way out is bound to it as each
//! document arrives, since without `Runtime` the engine binds nothing by a name. Until then the script keeps its words.
//!
//! A frame of another site's is a page of its own to the engine, with a protocol of its own (a session), and so is a worker,
//! which has nothing to look like and is disguised (blocker/disguise.rs). Where there is anything to disguise, each is held
//! as it is made until what is for it is in it.

use super::{heard, is_so, scheme, whether, SAY, WORLD};
use crate::browser::{blocker, Browser};
use serde_json::{json, Value};
use std::cell::RefCell;
use std::collections::HashMap;
use tauri::{AppHandle, Manager, Webview};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2, ICoreWebView2DevToolsProtocolEventReceivedEventArgs,
    ICoreWebView2DevToolsProtocolEventReceivedEventArgs2, ICoreWebView2_11,
};
use webview2_com::{
    take_pwstr, CallDevToolsProtocolMethodCompletedHandler,
    DevToolsProtocolEventReceivedEventHandler, NavigationStartingEventHandler,
};
use windows::core::{Interface, HSTRING, PWSTR};

// SAFETY, for every unsafe block here: calls on the controller this webview owns, on the thread that created it, which is
// where `with_webview` runs its closure and where WebView2 raises its events.

/// The page itself, among the sessions of its frames.
pub const PAGE: &str = "";

/// What the sessions of one page begin with, by the name the engine gave it.
type Begins = HashMap<(String, Part), Option<String>>;

thread_local! {
    /// Each tab's, to take back when another is to.
    static PUT: RefCell<HashMap<u32, Begins>> = RefCell::default();
}

/// What runs as a document begins.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Part {
    /// The script of this file's.
    Looks,
    /// What a filter list says keeps this site's adverts from starting (blocker.rs), in the page's own world. A frame's
    /// alone, and only one's that came before it could be handed over (blocker/webview2.rs).
    Before,
}

pub type Then = Box<dyn FnOnce(Option<Value>)>;

/// Asks the engine for `method`, in the page itself where `session` is none.
pub fn call(core: &ICoreWebView2, session: &str, method: &str, given: &Value, then: Option<Then>) {
    let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
        move |done, answer: String| {
            if let Some(then) = then {
                then(done.ok().and_then(|()| serde_json::from_str(&answer).ok()));
            }
            Ok(())
        },
    ));
    let (method, given) = (HSTRING::from(method), HSTRING::from(given.to_string()));
    unsafe {
        if session == PAGE {
            let _ = core.CallDevToolsProtocolMethod(&method, &given, &handler);
        } else if let Ok(core) = core.cast::<ICoreWebView2_11>() {
            let _ = core.CallDevToolsProtocolMethodForSession(
                &HSTRING::from(session),
                &method,
                &given,
                &handler,
            );
        }
    }
}

/// What the engine said, and in which session.
fn said(args: &ICoreWebView2DevToolsProtocolEventReceivedEventArgs) -> Option<(Value, String)> {
    let mut text = PWSTR::null();
    let mut session = PWSTR::null();
    unsafe {
        args.ParameterObjectAsJson(&mut text).ok()?;
        if let Ok(args) = args.cast::<ICoreWebView2DevToolsProtocolEventReceivedEventArgs2>() {
            let _ = args.SessionId(&mut session);
        }
        let text = serde_json::from_str(&take_pwstr(text)).ok()?;
        Some((text, take_pwstr(session)))
    }
}

fn on(core: &ICoreWebView2, event: &str, does: impl Fn(&ICoreWebView2, Value, String) + 'static) {
    let Ok(raised) = (unsafe { core.GetDevToolsProtocolEventReceiver(&HSTRING::from(event)) })
    else {
        return;
    };
    let mut token = 0i64;
    let handler = DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |core, args| {
        if let (Some(core), Some((what, session))) = (core, args.as_ref().and_then(said)) {
            does(&core, what, session);
        }
        Ok(())
    }));
    unsafe {
        let _ = raised.add_DevToolsProtocolEventReceived(&handler, &mut token);
    }
}

/// Every document `session` begins from now on begins with `script`, and with the one before it no longer. The document
/// there is runs it as well where it has `begun` without.
fn begin_with(core: &ICoreWebView2, id: u32, session: &str, part: Part, script: &str, begun: bool) {
    let mut given = json!({ "source": script, "runImmediately": begun });
    if part == Part::Looks {
        given["worldName"] = json!(WORLD);
    }
    let (own, of) = (core.clone(), session.to_string());
    let added: Then = Box::new(move |added| {
        let name = added.and_then(|added| added["identifier"].as_str().map(str::to_string));
        let before =
            PUT.with_borrow_mut(|put| put.get_mut(&id)?.insert((of.clone(), part), name)?);
        if let Some(before) = before {
            let given = json!({ "identifier": before });
            call(
                &own,
                &of,
                "Page.removeScriptToEvaluateOnNewDocument",
                &given,
                None,
            );
        }
    });
    call(
        core,
        session,
        "Page.addScriptToEvaluateOnNewDocument",
        &given,
        Some(added),
    );
}

/// Gives the script in `frame`'s document its way out, and hears what it had to say until now.
fn hear(core: &ICoreWebView2, session: &str, frame: &Value) {
    let (own, of) = (core.clone(), session.to_string());
    let then: Then = Box::new(move |world| {
        let Some(world) = world.map(|world| world["executionContextId"].clone()) else {
            return;
        };
        let bound = json!({ "name": SAY, "executionContextId": world });
        call(&own, &of, "Runtime.addBinding", &bound, None);
        let heard =
            json!({ "expression": "globalThis.intenticLooksHeard?.()", "contextId": world });
        call(&own, &of, "Runtime.evaluate", &heard, None);
    });
    let world = json!({ "frameId": frame, "worldName": WORLD });
    call(
        core,
        session,
        "Page.createIsolatedWorld",
        &world,
        Some(then),
    );
}

/// Runs `line` where the page's own document has the script.
fn say(core: &ICoreWebView2, line: String) {
    let own = core.clone();
    let then: Then = Box::new(move |tree| {
        let Some(tree) = tree else {
            return;
        };
        let world = json!({ "frameId": tree["frameTree"]["frame"]["id"], "worldName": WORLD });
        let last = own.clone();
        let then: Then = Box::new(move |world| {
            let context = world.map(|world| world["executionContextId"].clone());
            let given = json!({ "expression": line, "contextId": context });
            call(&last, PAGE, "Runtime.evaluate", &given, None);
        });
        call(&own, PAGE, "Page.createIsolatedWorld", &world, Some(then));
    });
    call(core, PAGE, "Page.getFrameTree", &json!({}), Some(then));
}

pub fn say_to(page: &Webview, line: String) {
    let _ = page.with_webview(move |view| {
        if let Ok(core) = unsafe { view.controller().CoreWebView2() } {
            say(&core, line);
        }
    });
}

/// The colours the pages of `session` are told their reader likes; the system's own where none are.
fn like(core: &ICoreWebView2, session: &str, scheme: Option<&str>) {
    let given = json!({ "features": [{ "name": "prefers-color-scheme", "value": scheme.unwrap_or_default() }] });
    call(core, session, "Emulation.setEmulatedMedia", &given, None);
}

/// Has the engine say what is made in `session`: its frames, and where they are to be held, all it can be, since what is
/// held and not said waits for ever (a sound worklet did, with frames and workers alone). Not a service worker: held as its
/// site puts it in the place of another, the engine forgets to let one of the two go.
pub fn attach(core: &ICoreWebView2, session: &str, holds: bool) {
    let filter = if holds {
        json!([
            { "type": "browser", "exclude": true },
            { "type": "tab", "exclude": true },
            { "type": "service_worker", "exclude": true },
            {},
        ])
    } else {
        json!([{ "type": "iframe" }])
    };
    let given = json!({
        "autoAttach": true,
        "waitForDebuggerOnStart": holds,
        "flatten": true,
        "filter": filter,
    });
    call(core, session, "Target.setAutoAttach", &given, None);
}

fn begin(
    core: &ICoreWebView2,
    id: u32,
    session: &str,
    script: &str,
    scheme: Option<&str>,
    holds: bool,
) {
    PUT.with_borrow_mut(|put| {
        let put = put.entry(id).or_default();
        put.insert((session.to_string(), Part::Looks), None);
    });
    let none = json!({});
    // The engine takes calls in the order they are made.
    call(core, session, "Page.enable", &none, None);
    begin_with(core, id, session, Part::Looks, script, true);
    like(core, session, scheme);
    attach(core, session, holds);
    // A document that came before anybody listened for one.
    let (own, of) = (core.clone(), session.to_string());
    let then: Then = Box::new(move |tree| {
        if let Some(tree) = tree {
            hear(&own, &of, &tree["frameTree"]["frame"]["id"]);
        }
    });
    call(core, session, "Page.getFrameTree", &none, Some(then));
}

/// Where the page `core` shows is.
pub fn source(core: &ICoreWebView2) -> String {
    let mut source = PWSTR::null();
    match unsafe { core.Source(&mut source) } {
        Ok(()) => take_pwstr(source),
        Err(_) => String::new(),
    }
}

/// The address of tab `id`, as its strip has it: a page not begun yet has none of its own.
fn address_of(app: &AppHandle, id: u32) -> String {
    app.state::<Browser>()
        .with_host_of(id, |_, host| host.tabs.get(id).map(|tab| tab.url.clone()))
        .flatten()
        .unwrap_or_default()
}

pub fn put(app: &AppHandle, page: &Webview, id: u32, private: bool, script: String) {
    let (app, own) = (app.clone(), page.clone());
    let address = address_of(&app, id);
    let _ = page.with_webview(move |view| {
        let Ok(core) = (unsafe { view.controller().CoreWebView2() }) else {
            return;
        };
        on(&core, "Runtime.bindingCalled", {
            let app = app.clone();
            move |core, said, session| {
                if said["name"] != SAY {
                    return;
                }
                let world = said["executionContextId"].clone();
                let text = said["payload"].as_str().unwrap_or_default();
                let page = own.clone();
                let of = session.clone();
                let answer = move |answer| {
                    let _ = page.with_webview(move |view| {
                        if let Ok(core) = unsafe { view.controller().CoreWebView2() } {
                            let line = format!("globalThis.intenticLooksGive?.(...{answer});");
                            let given = json!({ "expression": line, "contextId": world });
                            call(&core, &of, "Runtime.evaluate", &given, None);
                        }
                    });
                };
                heard(&app, id, text, answer, |code, is_page, then| {
                    // The world of the page's own that the session begins with: the page's, or that of a frame of another
                    // site's. One of its own site's is in the page's session, and is told no.
                    if is_page != (session == PAGE) {
                        return then(false);
                    }
                    let ran: Then = Box::new(move |ran| then(ran.is_some_and(|ran| is_so(&ran))));
                    call(
                        core,
                        &session,
                        "Runtime.evaluate",
                        &whether(&code),
                        Some(ran),
                    );
                });
            }
        });
        on(&core, "Target.attachedToTarget", {
            let app = app.clone();
            move |core, attached, _| {
                let Some(session) = attached["sessionId"].as_str() else {
                    return;
                };
                let page = source(core);
                let holds = blocker::holds(&app);
                match attached["targetInfo"]["type"].as_str() {
                    Some("iframe") => {
                        // As it is now: a choice may have been made since the page was.
                        if let Some(script) = super::script(&app, private) {
                            let scheme = scheme(&app, &page, private);
                            begin(core, id, session, &script, scheme, holds);
                            let url = attached["targetInfo"]["url"].as_str().unwrap_or_default();
                            let late = blocker::before(&app, &page, private, url)
                                .filter(|_| !blocker::native::frame_begins(id, url));
                            if let Some(script) = late {
                                begin_with(core, id, session, Part::Before, &script, true);
                            }
                        }
                    }
                    Some("worker") => {
                        if let Some(script) = blocker::disguise::for_page(&app, &page, private) {
                            let given = json!({ "expression": script });
                            call(core, session, "Runtime.evaluate", &given, None);
                        }
                        // It may have workers of its own.
                        attach(core, session, holds);
                    }
                    _ => {}
                }
                // Whatever it is, and whatever became of the above.
                if attached["waitingForDebugger"] == true {
                    let none = json!({});
                    call(
                        core,
                        session,
                        "Runtime.runIfWaitingForDebugger",
                        &none,
                        None,
                    );
                }
            }
        });
        on(&core, "Target.detachedFromTarget", move |_, gone, _| {
            if let Some(session) = gone["sessionId"].as_str() {
                PUT.with_borrow_mut(|put| {
                    let put = put.get_mut(&id)?;
                    put.retain(|(of, _), _| of != session);
                    Some(())
                });
            }
        });
        on(&core, "Page.frameNavigated", {
            let app = app.clone();
            move |core, went, session| {
                let frame = &went["frame"];
                if session == PAGE && frame["parentId"].is_null() {
                    blocker::begun(&app, id);
                }
                hear(core, &session, &frame["id"]);
            }
        });
        let holds = blocker::holds(&app);
        begin(
            &core,
            id,
            PAGE,
            &script,
            scheme(&app, &address, private),
            holds,
        );
        let mut token = 0i64;
        let starting = NavigationStartingEventHandler::create(Box::new(move |core, args| {
            if let (Some(core), Some(args)) = (core, args) {
                let mut to = PWSTR::null();
                unsafe { args.Uri(&mut to)? };
                like(&core, PAGE, scheme(&app, &take_pwstr(to), private));
            }
            Ok(())
        }));
        unsafe {
            let _ = core.add_NavigationStarting(&starting, &mut token);
        }
    });
}

pub fn retell(
    app: &AppHandle,
    page: &Webview,
    id: u32,
    private: bool,
    script: String,
    told: String,
) {
    let scheme = scheme(app, &address_of(app, id), private);
    let _ = page.with_webview(move |view| {
        let Ok(core) = (unsafe { view.controller().CoreWebView2() }) else {
            return;
        };
        let sessions: Vec<String> = PUT.with_borrow(|put| {
            let put = put.get(&id).into_iter().flatten();
            put.filter(|((_, part), _)| *part == Part::Looks)
                .map(|((session, _), _)| session.clone())
                .collect()
        });
        for session in sessions {
            begin_with(&core, id, &session, Part::Looks, &script, false);
            like(&core, &session, scheme);
        }
        // The page hands it down to its frames (page.ts).
        say(&core, told);
    });
}

/// A page closed here raises nothing any more.
pub fn hush(_: &Webview) {}

pub fn gone(id: u32) {
    PUT.with_borrow_mut(|put| put.remove(&id));
}
