//! FILES DROPPED ON THE BROWSER FROM ANOTHER PROGRAM (2026-12-25): each opens in a tab of its own (documents.rs), as in any
//! browser, a folder and an archive among them.
//!
//! A page has the first word: one that takes the files (an upload) keeps them. What nobody took is the engine's to open,
//! and each does another thing with it that a tab refuses: WebView2 asks for a window for every file and for none of the
//! folders, WebKitGTK sets out for the first file in the page's own place. So where the files are is learnt on the way:
//! - Linux: off the drag itself, which GTK tells the widget under it, and opened as WebKit sets out for one of them. It
//!   gives no page a dropped file, only that something was, so what falls on a page of the app's own is taken from it.
//! - Windows: from a script in the page, which hears the drop after the page's own did nothing with it and posts the files
//!   themselves; WebView2 says to the app alone where they are.
//! - The browser's own engine: it knows them itself, and says so of what no page took (engine.rs).

use super::tabs::Tab;
use super::{address, changed, documents, focus_front, open_host, own_window, Browser, Host};
use std::path::PathBuf;
#[cfg(target_os = "linux")]
use std::time::{Duration, Instant};
use tauri::webview::WebviewBuilder;
use tauri::{AppHandle, Manager, Url, Webview, Wry};

/// What the files were dropped on.
#[derive(Debug, Clone)]
pub enum Onto {
    /// A tab's page.
    Tab(u32),
    /// A host's own: its strip, its address bar, a new tab.
    Host(String),
}

/// The files of the drag over one of the browser's pages now, or last.
#[cfg(target_os = "linux")]
#[derive(Debug, Default)]
pub struct Drag {
    /// Which drag, by its address.
    of: usize,
    files: Vec<PathBuf>,
    let_go: Option<Instant>,
}

/// How long after a drop a page may set out for what was in it.
#[cfg(target_os = "linux")]
const TAKES: Duration = Duration::from_secs(5);

#[cfg(target_os = "linux")]
impl Drag {
    /// The files, once: `among` them, or any, just dropped.
    fn take(&mut self, among: Option<&PathBuf>) -> Vec<PathBuf> {
        let dropped = self.let_go.is_some_and(|at| at.elapsed() < TAKES);
        if dropped && among.is_none_or(|file| self.files.contains(file)) {
            std::mem::take(self).files
        } else {
            Vec::new()
        }
    }
}

#[cfg(target_os = "linux")]
fn drag(app: &AppHandle) -> std::sync::MutexGuard<'_, Drag> {
    app.state::<Browser>()
        .inner()
        .drag
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// A tab for each of `files`, beside what they were dropped on.
pub fn open(app: &AppHandle, onto: Onto, files: Vec<PathBuf>) {
    // Off the engine's own event: this builds webviews.
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let browser = app.state::<Browser>();
        let tabs: Vec<Tab> = files
            .iter()
            .enumerate()
            .filter_map(|(nth, file)| documents::tab(browser.id(), file, nth > 0))
            .collect();
        if tabs.is_empty() {
            return;
        }
        let mut hosts = browser.hosts();
        let Some((label, on)) = (match onto {
            Onto::Tab(id) => hosts
                .iter()
                .find(|(_, host)| host.has(id))
                .map(|(label, _)| (label.clone(), Some(id))),
            Onto::Host(label) => hosts
                .get(&label)
                .map(Host::tab)
                .map(|tab| (label.clone(), tab)),
        }) else {
            return;
        };
        // In a window of one thing, beside that thing's place on its strip, as a link in it opens.
        let strip = own_window::strip_from(&hosts, &label);
        if let Some(Err(private)) = strip {
            drop(hosts);
            let mut host = Host::default();
            host.tabs.dropped(None, tabs);
            host.private = private.then(Default::default);
            return open_host(&app, host);
        }
        let is_out = strip.is_some();
        let label = strip.and_then(Result::ok).unwrap_or(label);
        let Some(host) = hosts.get_mut(&label) else {
            return;
        };
        host.tabs.dropped(on, tabs);
        if let Some(editor) = &mut host.editor {
            editor.front = false;
        }
        host.stage.turned();
        drop(hosts);
        changed(&app, &label);
        if is_out {
            own_window::raise(&app, &label);
        } else {
            focus_front(&app, &label);
        }
    });
}

/// The engine sets out for `url` from tab `id`, as it does for a file dropped there that nobody took. No page can ask it
/// to: an engine keeps a site's own links and scripts off the disk.
#[cfg(target_os = "linux")]
pub fn left_to_engine(app: &AppHandle, id: u32, url: &Url) {
    if let Some(file) = address::file(url.as_str()) {
        let files = drag(app).take(Some(&file));
        open(app, Onto::Tab(id), files);
    }
}

/// The same where the drag is not seen, and `url` is all there is to go by: a page the script below is not in. Never a file
/// of another computer's, which only asking for would sign this person in there.
#[cfg(not(target_os = "linux"))]
pub fn left_to_engine(app: &AppHandle, id: u32, url: &Url) {
    if let Some(file) = address::file(url.as_str()).filter(|_| !url.has_host()) {
        open(app, Onto::Tab(id), vec![file]);
    }
}

/// `page` with what it needs to say what was dropped on it.
#[cfg(windows)]
pub fn taught(page: WebviewBuilder<Wry>) -> WebviewBuilder<Wry> {
    page.initialization_script(include_str!("drops.js"))
}

#[cfg(not(windows))]
pub fn taught(page: WebviewBuilder<Wry>) -> WebviewBuilder<Wry> {
    page
}

/// What the script says, and a host's own page (the web's browserHost.ts), with the files beside it.
#[cfg(windows)]
const SAID: &str = r#"{"intentic":"browser-drop"}"#;

/// Hears what is dropped on `page`.
#[cfg(windows)]
pub fn watch(app: &AppHandle, page: &Webview, onto: Onto) {
    use webview2_com::{take_pwstr, WebMessageReceivedEventHandler};
    let app = app.clone();
    // SAFETY: calls on the controller this webview owns, on the thread that created it, which is where `with_webview` runs
    // its closure and where WebView2 raises its events.
    let _ = page.with_webview(move |view| unsafe {
        let Ok(core) = view.controller().CoreWebView2() else {
            return;
        };
        let mut token = 0i64;
        let _ = core.add_WebMessageReceived(
            &WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else {
                    return Ok(());
                };
                let mut said = windows::core::PWSTR::null();
                if args.TryGetWebMessageAsString(&mut said).is_err() || take_pwstr(said) != SAID {
                    return Ok(());
                }
                // Read here, on the event: the files are the event's, and gone once it returns.
                match crate::drop_copy::places_of(&args) {
                    Ok(files) => open(&app, onto.clone(), files),
                    Err(error) => {
                        eprintln!("intentic: what was dropped could not be opened: {error}")
                    }
                }
                Ok(())
            })),
            &mut token,
        );
    });
}

/// Said to a host as files come over what it draws, and as they leave it.
#[cfg(target_os = "linux")]
const OVER_EVENT: &str = "browser://files-over";

#[cfg(target_os = "linux")]
pub fn watch(app: &AppHandle, page: &Webview, onto: Onto) {
    use gtk::prelude::*;
    use std::{cell::Cell, rc::Rc};
    use tauri::{Emitter, EventTarget};
    let app = app.clone();
    let label = page.label().to_string();
    let is_host = matches!(onto, Onto::Host(_));
    let is_ours = is_host || documents::is(&label);
    let _ = page.with_webview(move |view| {
        let view = view.inner();
        let over = {
            let app = app.clone();
            move |now: bool| {
                if is_host {
                    let _ = app.emit_to(EventTarget::webview(&label), OVER_EVENT, now);
                }
            }
        };
        // What is dragged is told after the drag is here, and may be after it has gone.
        let is_here = Rc::new(Cell::new(false));
        let here = Rc::clone(&is_here);
        view.connect_drag_motion(move |_, _, _, _, _| {
            here.set(true);
            false
        });
        let (here, left) = (Rc::clone(&is_here), over.clone());
        view.connect_drag_leave(move |_, _, _| {
            here.set(false);
            left(false);
        });
        let on_data = app.clone();
        view.connect_drag_data_received(move |_, context, _, _, data, _, _| {
            // A picture dragged about a page is that page's: what it says it is made of is a site's word.
            if context.drag_get_source_widget().is_some() {
                return;
            }
            let files: Vec<PathBuf> = data
                .uris()
                .iter()
                .filter_map(|uri| address::file(uri))
                .collect();
            if !files.is_empty() {
                *drag(&on_data) = Drag {
                    of: context.as_ptr().addr(),
                    files,
                    let_go: None,
                };
                if is_here.get() {
                    over(true);
                }
            }
        });
        view.connect_drag_drop(move |_, context, _, _, time| {
            let mut drag = drag(&app);
            if drag.of != context.as_ptr().addr() || drag.files.is_empty() {
                return false;
            }
            drag.let_go = Some(Instant::now());
            if !is_ours {
                // The page's to answer, and WebKit's.
                return false;
            }
            open(&app, onto.clone(), drag.take(None));
            context.drag_finish(true, false, time);
            true
        });
    });
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn watch(_app: &AppHandle, _page: &Webview, _onto: Onto) {}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;

    #[test]
    fn dropped_files_are_opened_once_and_only_where_they_were_dropped() {
        let files = [PathBuf::from("/a.pdf"), PathBuf::from("/b")];
        let held = |let_go| Drag {
            of: 1,
            files: files.to_vec(),
            let_go,
        };
        let mut hovering = held(None);
        assert!(hovering.take(None).is_empty());
        let mut dropped = held(Some(Instant::now()));
        assert!(dropped.take(Some(&"/c.pdf".into())).is_empty());
        assert_eq!(dropped.take(Some(&files[0])), files);
        assert!(dropped.take(None).is_empty());
        let mut long_ago = held(Instant::now().checked_sub(TAKES));
        assert!(long_ago.take(None).is_empty());
    }
}
