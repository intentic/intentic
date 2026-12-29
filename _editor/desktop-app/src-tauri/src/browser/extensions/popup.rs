//! AN EXTENSION'S PANEL: the page its button opens, a webview of its own under that button, as large as what is in it and
//! gone at the first press anywhere else. WebView2 draws none for an extension by itself. A page that does not come is
//! never seen: whoever pressed is told, in place of the engine's own words for it.

use super::super::{
    accounts, act_on, address, downloads, focus_page, pages, view::View, Act, Browser, Place,
};
use super::fitted::Fitted;
use std::cell::Cell;
use std::rc::Rc;
use std::sync::PoisonError;
use std::time::{Duration, Instant};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Url, Webview};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{
    take_pwstr, AcceleratorKeyPressedEventHandler, FocusChangedEventHandler,
    NavigationCompletedEventHandler, WindowCloseRequestedEventHandler,
};
use windows::core::{BOOL, PWSTR};

const FOR_ITS_PAGE: &str = include_str!("popup.js");
const FIT: &str = include_str!("fit.js");

/// A press on the button that opened it takes the keyboard from it first, which closes it: the press after so short a
/// while is what closed it, and opens nothing.
const SAME_PRESS: Duration = Duration::from_millis(400);

/// The one there is: it has the keyboard, which two could not.
#[derive(Debug, Default)]
pub struct Panel {
    open: Option<Open>,
    closed: Option<(String, Instant)>,
}

#[derive(Debug, Clone)]
struct Open {
    label: String,
    host: String,
    extension: String,
}

fn panel(app: &AppHandle) -> std::sync::MutexGuard<'_, Panel> {
    app.state::<Browser>()
        .inner()
        .panel
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

/// Closes it, if it is `label` or any is meant; the browser's window it was in.
fn close(app: &AppHandle, label: Option<&str>) -> Option<String> {
    let gone = {
        let mut held = panel(app);
        let gone = held
            .open
            .take_if(|open| label.is_none_or(|label| open.label == label))?;
        held.closed = Some((gone.extension.clone(), Instant::now()));
        gone
    };
    let (handle, label) = (app.clone(), gone.label);
    // Off the engine's own event, which may be the panel's.
    tauri::async_runtime::spawn(async move {
        let _ = handle.clone().run_on_main_thread(move || {
            if let Some(page) = handle.get_webview(&label).map(View::from) {
                if !downloads::keeps(&page) {
                    page.close();
                }
            }
        });
    });
    Some(gone.host)
}

/// Whether its page came, said once.
type Came = tokio::sync::oneshot::Sender<bool>;

/// Opens `extension`'s, its page at `url`, under `at` in `host`; answers once that page is there.
pub async fn open(
    app: &AppHandle,
    host: &Webview,
    extension: &str,
    url: Url,
    at: Place,
) -> Result<(), String> {
    close(app, None);
    let label = pages::panel_label(app.state::<Browser>().id());
    {
        let mut held = panel(app);
        if held
            .closed
            .take()
            .is_some_and(|(of, when)| of == extension && when.elapsed() < SAME_PRESS)
        {
            return Ok(());
        }
        held.open = Some(Open {
            label: label.clone(),
            host: host.label().to_string(),
            extension: extension.to_string(),
        });
    }
    let opened = go(app, host, &label, extension, url, at).await;
    if opened.is_err() {
        close(app, Some(&label));
    }
    opened
}

async fn go(
    app: &AppHandle,
    host: &Webview,
    label: &str,
    extension: &str,
    url: Url,
    at: Place,
) -> Result<(), String> {
    let said = |error: tauri::Error| format!("That extension could not be opened: {error}");
    let (made, page) = tokio::sync::oneshot::channel();
    let (came, there) = tokio::sync::oneshot::channel();
    let (handle, own, name) = (app.clone(), host.clone(), label.to_string());
    app.run_on_main_thread(move || {
        let _ = made.send(build(&handle, &own, &name, at, came));
    })
    .map_err(said)?;
    let page = page.await.map_err(|error| error.to_string())?;
    let page = page.map_err(said)?;
    super::given(app, &page, extension).await?;
    page.navigate(url).map_err(said)?;
    // Unsaid where the panel was closed before its page came, which is no fault of the extension's.
    match there.await {
        Ok(false) => Err("That extension's page could not be opened.".into()),
        _ => Ok(()),
    }
}

/// The panel on a blank page, out of sight.
fn build(
    app: &AppHandle,
    host: &Webview,
    label: &str,
    at: Place,
    came: Came,
) -> tauri::Result<Webview> {
    let blank = Url::parse("about:blank").map_err(tauri::Error::InvalidUrl)?;
    let page = host.window().add_child(
        pages::panel(app, label, blank)
            .initialization_script(FOR_ITS_PAGE)
            .on_navigation(|url| matches!(address::goes(url), address::Goes::Here))
            .on_new_window({
                let (app, host) = (app.clone(), host.label().to_string());
                move |url, features| {
                    if features.size().is_some() {
                        return tauri::webview::NewWindowResponse::Allow;
                    }
                    let (app, host) = (app.clone(), host.clone());
                    tauri::async_runtime::spawn(async move {
                        close(&app, None);
                        act_on(
                            &app,
                            &host,
                            Act::Open {
                                url: Some(url.to_string()),
                                beside: None,
                                account: Some(accounts::USUAL),
                            },
                        );
                    });
                    tauri::webview::NewWindowResponse::Deny
                }
            }),
        LogicalPosition::new(0.0, 0.0),
        LogicalSize::new(400.0, 40.0),
    )?;
    let _ = page.hide();
    listen(app, &page);
    downloads::watch(app, &page, None);
    draw(&page, host, at, came);
    Ok(page)
}

/// Fits it to each page of the extension's that comes in it, and says whether the first did.
fn draw(page: &Webview, host: &Webview, at: Place, came: Came) {
    let (own, host, came) = (page.clone(), host.clone(), Cell::new(Some(came)));
    // SAFETY: calls on the controller this webview owns, on the thread that created it (pages.rs has why).
    let _ = page.with_webview(move |view| unsafe {
        let Ok(core) = view.controller().CoreWebView2() else {
            return;
        };
        let mut token = 0i64;
        let _ = core.add_NavigationCompleted(
            &NavigationCompletedEventHandler::create(Box::new(move |core, args| {
                let (Some(core), Some(args)) = (core, args) else {
                    return Ok(());
                };
                let (mut source, mut is_there) = (PWSTR::null(), BOOL(0));
                core.Source(&mut source)?;
                args.IsSuccess(&mut is_there)?;
                // The blank page it began on.
                if take_pwstr(source).starts_with("about:") {
                    return Ok(());
                }
                if let Some(came) = came.take() {
                    let _ = came.send(is_there.as_bool());
                }
                if is_there.as_bool() {
                    tauri::async_runtime::spawn(fit(own.clone(), host.clone(), at));
                }
                Ok(())
            })),
            &mut token,
        );
    });
}

/// Draws it as large as its page is, each time that changes, for as long as it is there.
async fn fit(page: Webview, host: Webview, at: Place) {
    let mut fitted = Fitted::default();
    let mut given = Instant::now();
    let asked = View::from(page.clone());
    loop {
        let (said, heard) = tokio::sync::oneshot::channel();
        let had = serde_json::json!([fitted.now, fitted.not]);
        pages::run(&asked, format!("const had = {had};\n{FIT}"), said);
        let Ok(Ok(size)) = heard.await else {
            return;
        };
        let Ok(size) = serde_json::from_str::<(f64, f64)>(&size) else {
            return;
        };
        let first = fitted.now == (0.0, 0.0);
        let Some(size) = fitted.asks(size, given.elapsed()) else {
            continue;
        };
        given = Instant::now();
        let (page, host) = (page.clone(), host.clone());
        let _ = host.clone().run_on_main_thread(move || {
            let (position, size) = under(at, size, pages::size_of(&host));
            let _ = page.set_bounds(tauri::Rect {
                position: position.into(),
                size: size.into(),
            });
            if first {
                let _ = page.show();
                let _ = page.set_focus();
            }
        });
    }
}

/// Where a panel of `size` goes under the button at `at`: its right edge on the button's, and all of it in the window.
/// Pure.
fn under(
    at: Place,
    size: (f64, f64),
    window: (f64, f64),
) -> (LogicalPosition<f64>, LogicalSize<f64>) {
    const EDGE: f64 = 8.0;
    let at = at.over(window.0);
    let top = at.y + at.height + 4.0;
    let width = size.0.min((window.0 - 2.0 * EDGE).max(1.0));
    let height = size.1.min((window.1 - top - EDGE).max(1.0));
    let left = (at.x + at.width - width)
        .min(window.0 - EDGE - width)
        .max(EDGE);
    (
        LogicalPosition::new(left, top),
        LogicalSize::new(width, height),
    )
}

/// Closed by the keyboard going elsewhere, by Escape, and by its own page.
fn listen(app: &AppHandle, page: &Webview) {
    let (app, label) = (app.clone(), page.label().to_string());
    // SAFETY: calls on the controller this webview owns, on the thread that created it (pages.rs has why).
    let _ = page.with_webview(move |view| unsafe {
        let controller = view.controller();
        let mut token = 0i64;
        // The keyboard it never had is not lost: the engine says so of one put out of sight while it is made.
        let had = Rc::new(Cell::new(false));
        let has = had.clone();
        let _ = controller.add_GotFocus(
            &FocusChangedEventHandler::create(Box::new(move |controller, _| {
                let mut shown = BOOL(0);
                if let Some(controller) = controller {
                    controller.IsVisible(&mut shown)?;
                }
                has.set(shown.as_bool());
                Ok(())
            })),
            &mut token,
        );
        let (on_leave, leaving) = (app.clone(), label.clone());
        let _ = controller.add_LostFocus(
            &FocusChangedEventHandler::create(Box::new(move |_, _| {
                if had.get() {
                    close(&on_leave, Some(&leaving));
                }
                Ok(())
            })),
            &mut token,
        );
        let (on_done, done) = (app.clone(), label.clone());
        if let Ok(core) = controller.CoreWebView2() {
            let _ = core.add_WindowCloseRequested(
                &WindowCloseRequestedEventHandler::create(Box::new(move |_, _| {
                    close(&on_done, Some(&done));
                    Ok(())
                })),
                &mut token,
            );
        }
        let _ = controller.add_AcceleratorKeyPressed(
            &AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
                const ESCAPE: u32 = 0x1B;
                let Some(args) = args else {
                    return Ok(());
                };
                let mut kind = COREWEBVIEW2_KEY_EVENT_KIND::default();
                let mut code = 0u32;
                args.KeyEventKind(&mut kind)?;
                args.VirtualKey(&mut code)?;
                if kind == COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN && code == ESCAPE {
                    args.SetHandled(true)?;
                    if let Some(host) = close(&app, Some(&label)) {
                        focus_page(&app, &host);
                    }
                }
                Ok(())
            })),
            &mut token,
        );
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn button(x: f64) -> Place {
        Place {
            x,
            y: 45.0,
            width: 28.0,
            height: 28.0,
            viewport: 1000.0,
            tall: 0.0,
        }
    }

    #[test]
    fn a_panel_hangs_from_its_button_and_stays_in_the_window() {
        let (at, size) = under(button(900.0), (340.0, 280.0), (1000.0, 700.0));
        assert_eq!((at.x, at.y), (588.0, 77.0));
        assert_eq!((size.width, size.height), (340.0, 280.0));
        // In a narrow window, and a low one.
        let (at, size) = under(button(20.0), (800.0, 600.0), (1000.0, 400.0));
        assert_eq!((at.x, size.width, size.height), (8.0, 800.0, 315.0));
    }
}
