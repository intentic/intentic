//! DOWNLOADS IN WEBVIEW2, which has a list of its own over the page for as long as nobody says that the app handles one
//! (`SetHandled`). This says so as each begins, where it goes with it, and hears how far it is from the engine's own object
//! for it, by which it is stopped too.
//!
//! - A PROGRAM is a file the engine asks about before it is kept, in that list alone: with nobody to answer it would wait for
//!   ever, whole (WebView2Feedback 1304). So for these files the question is left out. The one about where a program is from
//!   is Windows' own as it is started, by the mark the engine leaves on every file; and SmartScreen still reads them.
//! - THE PAGE IT IS OF may be closed while it is on its way, and the engine then says nothing more of it, whether it goes on
//!   with it or, with its last page, ends. So that page stays, out of sight and with nothing on it, until it is here, as in
//!   the browser's own engine (browser-engine's windows.rs `close_page`).

use super::told::{is_picked, Told, Watched};
use super::{heard, is_one, State};
use crate::browser::view::View;
use crate::browser::{apart, Browser};
use std::cell::RefCell;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, Manager, Webview, Window};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{
    take_pwstr, BytesReceivedChangedEventHandler, DownloadStartingEventHandler,
    ProcessFailedEventHandler, SaveFileSecurityCheckStartingEventHandler, StateChangedEventHandler,
};
use windows::core::{w, Interface, Result, HSTRING, PWSTR};

// SAFETY, for every unsafe block here: calls on the controller this webview owns and on what it handed over, on the thread
// that created it, which is where `with_webview` runs its closure and where WebView2 raises its events. What it handed over
// is in a thread's own store, so no other can reach it.

/// How often one on its way is looked at.
const LOOKS_EVERY: Duration = Duration::from_secs(2);

struct Going {
    page: Webview,
    private: bool,
    /// The person closed that page, which is there for this alone.
    is_closed: bool,
    operation: ICoreWebView2DownloadOperation,
}

thread_local! {
    /// What is on its way, by the file it goes to. The main thread's.
    static GOING: RefCell<HashMap<PathBuf, Going>> = RefCell::default();
}

/// Where the files go that are on their way in page `label`.
fn files_of(label: &str) -> Vec<PathBuf> {
    GOING.with_borrow(|going| {
        let of_page = going.iter().filter(|(_, one)| one.page.label() == label);
        of_page.map(|(file, _)| file.clone()).collect()
    })
}

/* AS ONE BEGINS. */

/// Hears what `page` has the person keep, tab `id`'s or none's.
pub fn watch(app: &AppHandle, page: &Webview, id: Option<u32>) {
    let (app, own) = (app.clone(), page.clone());
    let _ = page.with_webview(move |view| unsafe {
        let Ok(core) = view.controller().CoreWebView2() else {
            return;
        };
        let mut token = 0i64;
        let (handle, page) = (app.clone(), own.clone());
        if let Ok(core) = core.cast::<ICoreWebView2_4>() {
            let _ = core.add_DownloadStarting(
                &DownloadStartingEventHandler::create(Box::new(move |core, args| {
                    let (Some(core), Some(args)) = (core, args) else {
                        return Ok(());
                    };
                    starts(&handle, &page, id, &core, &args)
                })),
                &mut token,
            );
        }
        if let Ok(core) = core.cast::<ICoreWebView2_26>() {
            let _ = core.add_SaveFileSecurityCheckStarting(
                &SaveFileSecurityCheckStartingEventHandler::create(Box::new(|_, args| {
                    let Some(args) = args else {
                        return Ok(());
                    };
                    let file = PathBuf::from(said(|text| args.FilePath(text))?);
                    // A file a page writes by another road is asked about as ever.
                    if GOING.with_borrow(|going| going.keys().any(|own| is_one(own, &file))) {
                        args.SetSuppressDefaultPolicy(true)?;
                    }
                    Ok(())
                })),
                &mut token,
            );
        }
        let _ = core.add_ProcessFailed(
            &ProcessFailedEventHandler::create(Box::new(move |_, args| {
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                if let Some(args) = args {
                    args.ProcessFailedKind(&mut kind)?;
                }
                if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED {
                    left(&app, own.label());
                }
                Ok(())
            })),
            &mut token,
        );
    });
}

/// A text the engine hands over.
fn said(have: impl FnOnce(*mut PWSTR) -> Result<()>) -> Result<String> {
    let mut text = PWSTR::null();
    have(&mut text)?;
    Ok(take_pwstr(text))
}

/// The folder the engine puts them in by itself.
unsafe fn usual(core: &ICoreWebView2) -> Result<PathBuf> {
    let profile = core.cast::<ICoreWebView2_13>()?.Profile()?;
    said(|text| profile.DefaultDownloadFolderPath(text)).map(PathBuf::from)
}

unsafe fn starts(
    app: &AppHandle,
    page: &Webview,
    id: Option<u32>,
    core: &ICoreWebView2,
    args: &ICoreWebView2DownloadStartingEventArgs,
) -> Result<()> {
    let browser = app.state::<Browser>();
    if let Some(id) = id {
        browser.stands().busy(id);
    }
    let private = id.and_then(|id| browser.with_host_of(id, |_, host| host.private.is_some()));
    let operation = args.DownloadOperation()?;
    let url = said(|text| operation.Uri(text))?;
    let to = PathBuf::from(said(|text| args.ResultFilePath(text))?);
    let picked = usual(core).is_ok_and(|usual| is_picked(&to, &usual));
    let picked = to.parent().filter(|_| picked);
    // With nowhere for it to go it is the engine's own, list and all.
    let Some(file) = super::begins(app, id, &url, &to, picked) else {
        return Ok(());
    };
    let going = Going {
        page: page.clone(),
        private: private.unwrap_or_default(),
        is_closed: false,
        operation: operation.clone(),
    };
    GOING.with_borrow_mut(|all| all.insert(file.clone(), going));
    let taken = take(app, args, &operation, &file);
    if taken.is_err() {
        ends(app, &file, None, State::Failed);
    }
    taken
}

/// The engine is to put it in `file`, to draw nothing of it, and to say how far it is.
unsafe fn take(
    app: &AppHandle,
    args: &ICoreWebView2DownloadStartingEventArgs,
    operation: &ICoreWebView2DownloadOperation,
    file: &Path,
) -> Result<()> {
    args.SetResultFilePath(&HSTRING::from(file))?;
    args.SetHandled(true)?;
    let says = || {
        let (app, file) = (app.clone(), file.to_path_buf());
        move || {
            if let Some(told) = stands(&app, &file) {
                heard(&app, &file, told.received, told.total, State::Going);
            }
        }
    };
    let (moved, turned) = (says(), says());
    let mut token = 0i64;
    operation.add_BytesReceivedChanged(
        &BytesReceivedChangedEventHandler::create(Box::new(move |_, _| {
            moved();
            Ok(())
        })),
        &mut token,
    )?;
    operation.add_StateChanged(
        &StateChangedEventHandler::create(Box::new(move |_, _| {
            turned();
            Ok(())
        })),
        &mut token,
    )?;
    watch_over(app, file);
    Ok(())
}

/* UNTIL IT ENDS. */

unsafe fn told(operation: &ICoreWebView2DownloadOperation) -> Result<Told> {
    let mut state = COREWEBVIEW2_DOWNLOAD_STATE::default();
    let mut why = COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON::default();
    let (mut received, mut total) = (0i64, 0i64);
    operation.State(&mut state)?;
    operation.InterruptReason(&mut why)?;
    operation.BytesReceived(&mut received)?;
    operation.TotalBytesToReceive(&mut total)?;
    let state = match (state, why) {
        (COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED, _) => State::Done,
        (
            COREWEBVIEW2_DOWNLOAD_STATE_INTERRUPTED,
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_CANCELED,
        ) => State::Stopped,
        (COREWEBVIEW2_DOWNLOAD_STATE_INTERRUPTED, _) => State::Failed,
        _ => State::Going,
    };
    Ok(Told::new(state, received, total))
}

/// How the one to `file` stands by the engine; none once it is over, which is then told.
fn stands(app: &AppHandle, file: &Path) -> Option<Told> {
    let operation = GOING.with_borrow(|going| Some(going.get(file)?.operation.clone()))?;
    let told = unsafe { told(&operation) }.ok();
    match told {
        Some(told) if told.state == State::Going => return Some(told),
        Some(over) => ends(app, file, told, over.state),
        // The engine it was of is gone.
        None => ends(app, file, None, State::Failed),
    }
    None
}

/// The one to `file` is over, as far as the person is concerned.
fn ends(app: &AppHandle, file: &Path, told: Option<Told>, state: State) {
    let Some(gone) = GOING.with_borrow_mut(|going| going.remove(file)) else {
        return;
    };
    if state != State::Done {
        // What there is of it would stay on the disk to be taken up again, and nothing here does that.
        let _ = unsafe { gone.operation.Cancel() };
    }
    let (received, total) = told.map_or((0, None), |told| (told.received, told.total));
    heard(app, file, received, total, state);
    let page = gone.page;
    if gone.is_closed && files_of(page.label()).is_empty() {
        // Off the event, which may be that page's.
        apart(app, move |_| {
            let _ = page.close();
        });
    }
}

fn watch_over(app: &AppHandle, file: &Path) {
    let (app, file) = (app.clone(), file.to_path_buf());
    tauri::async_runtime::spawn(async move {
        let mut watched = Watched::default();
        // allow(product-polling): the engine leaves out at times that a download has ended (told.rs), so there is no event to
        // wait for. A look every two seconds, for as long as this one is on its way.
        loop {
            tokio::time::sleep(LOOKS_EVERY).await;
            let (say, answer) = tokio::sync::oneshot::channel();
            let (handle, at) = (app.clone(), file.clone());
            let _ = app.run_on_main_thread(move || {
                let _ = say.send(stands(&handle, &at));
            });
            let Ok(Some(told)) = answer.await else {
                return;
            };
            let size = std::fs::metadata(&file).ok().map(|file| file.len());
            if let Some(state) = watched.look(told, size) {
                let (handle, at) = (app.clone(), file.clone());
                let _ = app.run_on_main_thread(move || ends(&handle, &at, Some(told), state));
                return;
            }
        }
    });
}

/// The one to `file` is not wanted any more, and nothing of it is left there.
pub fn stop(app: &AppHandle, file: &Path) {
    let (handle, file) = (app.clone(), file.to_path_buf());
    let _ = app.run_on_main_thread(move || {
        if let Some(told) = stands(&handle, &file) {
            ends(&handle, &file, Some(told), State::Stopped);
        }
    });
}

/* AS ITS PAGE GOES. */

/// `page` was closed. Whether it is kept nevertheless, until what is on its way in it is here. On the main thread.
pub fn keeps(page: &View) -> bool {
    let View::Webview(page) = page;
    let files = files_of(page.label());
    if files.is_empty() {
        return false;
    }
    puts_away(&files);
    empty(page);
    true
}

fn puts_away(files: &[PathBuf]) {
    GOING.with_borrow_mut(|going| {
        for file in files {
            if let Some(one) = going.get_mut(file) {
                one.is_closed = true;
                let _ = one.page.hide();
            }
        }
    });
}

/// What was on it neither plays nor goes on.
fn empty(page: &Webview) {
    let _ = page.with_webview(|view| unsafe {
        let Ok(core) = view.controller().CoreWebView2() else {
            return;
        };
        if let Ok(core) = core.cast::<ICoreWebView2_8>() {
            let _ = core.SetIsMuted(true);
        }
        let _ = core.Navigate(w!("about:blank"));
    });
}

/// Page `label` ends, and with it what is on its way there: let go of alone, the engine would go on and never say so.
pub fn left(app: &AppHandle, label: &str) {
    let (handle, label) = (app.clone(), label.to_string());
    let _ = app.run_on_main_thread(move || {
        for file in files_of(&label) {
            ends(&handle, &file, None, State::Failed);
        }
    });
}

/// A window of the app's that stays, but for `label`: the main one, which goes no further than out of sight, or another of
/// the browser's.
fn another(app: &AppHandle, label: &str) -> Option<Window> {
    crate::frame::frame(app).or_else(|| {
        let is_other = |other: &str| other != label && crate::labels::is_browser_window(other);
        let mut windows = app.windows().into_iter();
        Some(windows.find(|(other, _)| is_other(other))?.1)
    })
}

/// The browser's window `label` closes. The pages in it with something on its way go on in another of the app's, out of
/// sight; with none left the engine itself ends, and in private everything does.
pub fn window_closes(app: &AppHandle, label: &str) {
    if !crate::labels::is_browser_window(label) {
        return;
    }
    let (handle, label) = (app.clone(), label.to_string());
    let _ = app.run_on_main_thread(move || {
        let there: HashMap<String, (Webview, bool)> = GOING.with_borrow(|going| {
            let there = going.values();
            let there = there.filter(|one| one.page.window().label() == label);
            there
                .map(|one| {
                    (
                        one.page.label().to_string(),
                        (one.page.clone(), one.private),
                    )
                })
                .collect()
        });
        for (name, (page, private)) in there {
            let other = another(&handle, &label).filter(|_| !private);
            if other.is_none_or(|other| page.reparent(&other).is_err()) {
                left(&handle, &name);
                continue;
            }
            puts_away(&files_of(&name));
            // Once the window is gone: until then its tab is still there to hear that it is on another page.
            apart(&handle, move |_| empty(&page));
        }
    });
}

/// The window `label` is gone, and no page in it was moved.
pub fn window_gone(app: &AppHandle, label: &str) {
    let lost: Vec<String> = GOING.with_borrow(|going| {
        let there = going.values().map(|one| &one.page);
        let there = there.filter(|page| page.window().label() == label);
        there.map(|page| page.label().to_string()).collect()
    });
    for page in lost {
        left(app, &page);
    }
}
