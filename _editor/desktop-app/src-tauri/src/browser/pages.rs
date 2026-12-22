//! A tab's page: a webview of its own, laid over the rectangle the app's page leaves for it, and granted nothing (no
//! capability names a `page-` label, so it reaches no command of the app). Its profile is the browser's own, apart from
//! every page of the app: a site's cookies and the workspace's session never share a store.
//!
//! The engine is the system's: WebView2 on Windows, WebKitGTK on Linux. Everything that differs between the two is in
//! this file, so another engine is another version of it (docs/architecture/browser.md).

use super::address::{goes, Goes};
use super::keys::{Held, Key};
use super::{hear, opened_by_page, pressed, Place, Word};
use tauri::webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Url, Webview, WebviewUrl, Wry};

/// The label prefix of a tab's webview.
pub const LABEL: &str = "page-";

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

fn builder(app: &AppHandle, id: u32, url: Url, profile: std::path::PathBuf) -> WebviewBuilder<Wry> {
    let page = WebviewBuilder::new(label(id), WebviewUrl::External(url))
        .data_directory(profile)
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
                Goes::Refused => false,
            }
        })
        .on_new_window({
            let app = app.clone();
            move |url, features| {
                // A window asked for with a size is a popup, most often a sign-in that answers the page that opened it
                // (`window.opener`), which only the engine's own window keeps. Anything else is a tab.
                if features.size().is_some() {
                    return NewWindowResponse::Allow;
                }
                opened_by_page(&app, id, url.as_str());
                NewWindowResponse::Deny
            }
        });
    // WebView2 draws its own downloads, which an app that handles them switches off. WebKitGTK draws none and asks where.
    #[cfg(target_os = "linux")]
    let page = page.on_download({
        let app = app.clone();
        move |_, event| {
            use tauri::Manager;
            if let tauri::webview::DownloadEvent::Requested { destination, .. } = event {
                if let Ok(folder) = app.path().download_dir() {
                    let name = destination
                        .file_name()
                        .map_or_else(|| "download".into(), std::ffi::OsStr::to_os_string);
                    *destination = super::free_name(
                        &folder,
                        std::path::Path::new(&name),
                        std::path::Path::exists,
                    );
                }
            }
            true
        }
    });
    page
}

/// Tab `id`'s page, built in `host`'s window and out of sight until it is placed. On the main thread.
pub fn build(
    app: &AppHandle,
    host: &Webview,
    id: u32,
    url: Url,
    profile: std::path::PathBuf,
) -> tauri::Result<Webview> {
    let window = host.window();
    let page = window.add_child(
        builder(app, id, url, profile),
        LogicalPosition::new(0.0, 0.0),
        LogicalSize::new(800.0, 600.0),
    )?;
    let _ = page.hide();
    native::settle(host, &page);
    native::listen(app, &page, id);
    crate::frame::borders(&window, &page);
    Ok(page)
}

pub fn draw(host: &Webview, page: &Webview, place: Place) {
    native::place(host, page, place);
}

/// How wide `host` is drawn, in the window's own pixels; 0 when it does not say.
#[cfg(not(target_os = "linux"))]
fn width_of(host: &Webview) -> f64 {
    let scale = host.window().scale_factor().unwrap_or(1.0);
    host.size()
        .map_or(0.0, |size| size.to_logical::<f64>(scale).width)
}

pub fn step(page: &Webview, step: Step) {
    native::step(page, step);
}

/// What the page shows now, as a JPEG: drawn by the host in the page's place while something of its own lies over it,
/// which no HTML of the app's can do over another webview. None where the engine has no picture to give.
pub async fn picture(page: &Webview) -> Option<Vec<u8>> {
    let (said, heard) = tokio::sync::oneshot::channel();
    native::picture(page, said);
    heard.await.ok().flatten()
}

type Said = tokio::sync::oneshot::Sender<Option<Vec<u8>>>;

/// The world agents' scripts run in (agent_access.rs): the page's document, and none of the page's own variables.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
const WORLD: &str = "intentic";

pub type Ran = tokio::sync::oneshot::Sender<Result<String, String>>;

/// Runs `body`, that of an async function answering text, in the page's document and a world of its own. `said` is dropped
/// unheard where the page goes away first.
pub fn run(page: &Webview, body: String, said: Ran) {
    native::run(page, body, said);
}

#[cfg(any(windows, target_os = "linux"))]
fn inline_png(bytes: &[u8]) -> String {
    use base64::Engine;
    format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    )
}

#[cfg(target_os = "linux")]
mod native {
    use super::*;
    use gtk::prelude::*;
    use webkit2gtk::WebViewExt;

    /// The window's own box stacks its children one above another, so the first page puts an overlay where the app's page
    /// was and both in it: the app's page fills it, each tab's lies over it.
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
        // A face put out of sight hides its own widget (frame.rs), which must take the space and the tabs with it.
        host.bind_property("visible", &overlay, "visible")
            .flags(gtk::glib::BindingFlags::SYNC_CREATE)
            .build();
        Some(overlay)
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
            });
        });
    }

    pub fn place(_host: &Webview, page: &Webview, place: Place) {
        let _ = page.with_webview(move |view| {
            let view = view.inner();
            // The window's own box, which the overlay both lie in fills: an overlay made a moment ago has no size yet.
            let (width, height) = view
                .parent()
                .and_then(|overlay| overlay.parent())
                .map_or((0, 0), |column| {
                    (column.allocated_width(), column.allocated_height())
                });
            let place = place.over(f64::from(width));
            // Held off all four sides: a web view asks for the width of what it shows, and one given a size to start from
            // is let grow to that, over whatever the app drew beside the page.
            let right = width - (place.x + place.width) as i32;
            let below = height - (place.y + place.height) as i32;
            view.set_margin_start(place.x as i32);
            view.set_margin_top(place.y as i32);
            view.set_margin_end(right.max(0));
            view.set_margin_bottom(below.max(0));
            // By itself: `show_all`, which Tauri's own `show` calls, passes over a widget settled as this one is.
            view.show();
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
            gdk::F5 => Key::F5,
            gdk::F6 => Key::F6,
            other => Key::Char(other.to_unicode()?.to_ascii_lowercase()),
        })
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
                use webkit2gtk::WebContextExt;
                if context.favicon_database_directory().is_none() {
                    context.set_favicon_database_directory(icons.to_str());
                }
            }
            // What a page does without loading (`history.pushState`) moves these too, where Tauri's events are silent.
            let steps = {
                let app = app.clone();
                move |view: &webkit2gtk::WebView| {
                    if let Some(address) = view.uri() {
                        hear(&app, id, Word::Address(address.to_string()));
                    }
                    hear(
                        &app,
                        id,
                        Word::Steps {
                            back: view.can_go_back(),
                            forward: view.can_go_forward(),
                        },
                    );
                }
            };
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
            view.connect_uri_notify(steps.clone());
            view.connect_is_loading_notify({
                let app = app.clone();
                move |view| {
                    steps(view);
                    hear(&app, id, Word::Loading(view.is_loading()));
                }
            });
            view.connect_key_press_event(move |_, event| {
                let state = event.state();
                let held = Held {
                    ctrl: state.contains(gtk::gdk::ModifierType::CONTROL_MASK),
                    shift: state.contains(gtk::gdk::ModifierType::SHIFT_MASK),
                    alt: state.contains(gtk::gdk::ModifierType::MOD1_MASK),
                };
                if key_of(event.keyval()).is_some_and(|key| pressed(&app, id, key, held)) {
                    gtk::glib::Propagation::Stop
                } else {
                    gtk::glib::Propagation::Proceed
                }
            });
        });
    }
}

#[cfg(windows)]
mod native {
    use super::*;
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::{
        take_pwstr, AcceleratorKeyPressedEventHandler, CallDevToolsProtocolMethodCompletedHandler,
        CapturePreviewCompletedHandler, FaviconChangedEventHandler, GetFaviconCompletedHandler,
        HistoryChangedEventHandler, ProcessFailedEventHandler, SourceChangedEventHandler,
    };
    use windows::core::{Interface, BOOL, HSTRING, PWSTR};
    use windows::Win32::System::Com::{IStream, STREAM_SEEK_SET};

    // SAFETY, for every unsafe block here: calls on the controller this webview owns, on the thread that created it,
    // which is where `with_webview` runs its closure and where WebView2 raises its events.

    /// Tauri lays each child webview in a window of its own already.
    pub fn settle(_host: &Webview, _page: &Webview) {}

    pub fn place(host: &Webview, page: &Webview, place: Place) {
        let place = place.over(super::width_of(host));
        let _ = page.set_bounds(tauri::Rect {
            position: LogicalPosition::new(place.x, place.y).into(),
            size: LogicalSize::new(place.width, place.height).into(),
        });
        let _ = page.show();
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

    fn key_of(code: u32) -> Option<Key> {
        Some(match code {
            0x09 => Key::Tab,
            0x21 => Key::PageUp,
            0x22 => Key::PageDown,
            0x25 => Key::Left,
            0x27 => Key::Right,
            0x74 => Key::F5,
            0x75 => Key::F6,
            0x30..=0x39 | 0x41..=0x5A => Key::Char(char::from_u32(code)?.to_ascii_lowercase()),
            _ => return None,
        })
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

    pub fn listen(app: &AppHandle, page: &Webview, id: u32) {
        let app = app.clone();
        let _ = page.with_webview(move |view| unsafe {
            let controller = view.controller();
            let Ok(core) = controller.CoreWebView2() else {
                return;
            };
            let mut token = 0i64;
            // What a page does without loading (`history.pushState`) moves these too, where Tauri's events are silent.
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
            let on_history = app.clone();
            let _ = core.add_HistoryChanged(
                &HistoryChangedEventHandler::create(Box::new(move |core, _| {
                    if let Some(core) = core {
                        steps(&on_history, id, &core);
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
                    if down && key_of(code).is_some_and(|key| pressed(&app, id, key, held())) {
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
    pub fn place(host: &Webview, page: &Webview, place: Place) {
        let place = place.over(super::width_of(host));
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
    pub fn picture(_page: &Webview, said: Said) {
        let _ = said.send(None);
    }
    pub fn run(_page: &Webview, _body: String, said: Ran) {
        let _ = said.send(Err(
            "This computer's browser takes no agents yet.".to_string()
        ));
    }
    pub fn listen(_app: &AppHandle, _page: &Webview, _id: u32) {}
}
