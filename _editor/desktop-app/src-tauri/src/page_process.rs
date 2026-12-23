//! A PAGE'S OWN PROCESS THAT DIED (2026-12-22). The engine runs a page in a process beside the app's, and one that dies (out of
//! memory, a graphics driver's fault) leaves its last picture standing, answering nothing. A page of the app's own is
//! loaded again by itself, but not twice within [`APART`]: one that dies as it is drawn would only die again. A web page
//! in the browser says so in its tab instead, where reloading it is the person's choice (browser.rs `Word::Crashed`).
//! On Windows the engine's own process can end too, and takes the app's windows with it: they are built again
//! (windows/rebuild.rs).
//!
//! What a page would die of here for certain is taken from every page as it is made: WebGL, on a Linux computer where
//! OpenGL does not start (rendering.rs [`crate::rendering::webgl`]).

use std::time::{Duration, Instant};
use tauri::{Webview, Wry};

const APART: Duration = Duration::from_secs(20);

/// Whether a page that died now is loaded again, given when it last was. Pure.
fn again(last: Option<Instant>, now: Instant) -> bool {
    last.is_none_or(|last| now.duration_since(last) >= APART)
}

/// Follows every webview from the moment it is made.
pub fn plugin() -> tauri::plugin::TauriPlugin<Wry> {
    tauri::plugin::Builder::new("page-process")
        .on_webview_ready(|webview| {
            native::follow(&webview, !crate::browser::is_page(webview.label()))
        })
        .build()
}

#[cfg(target_os = "linux")]
mod native {
    use super::*;
    use std::cell::Cell;
    use webkit2gtk::{SettingsExt, WebViewExt};

    pub fn follow(webview: &Webview, own: bool) {
        let _ = webview.with_webview(move |view| {
            let view = view.inner();
            if !crate::rendering::webgl() {
                if let Some(settings) = WebViewExt::settings(&view) {
                    settings.set_enable_webgl(false);
                }
            }
            if own {
                let last = Cell::new(None);
                view.connect_web_process_terminated(move |view, reason| {
                    let now = Instant::now();
                    let again = again(last.get(), now);
                    eprintln!(
                        "intentic: a page's process ended ({reason:?}); loaded again: {again}"
                    );
                    if again {
                        last.set(Some(now));
                        view.reload();
                    }
                });
            }
        });
    }
}

#[cfg(windows)]
mod native {
    use super::*;
    use std::cell::Cell;
    use std::sync::{Mutex, PoisonError};
    use tauri::Manager;
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::ProcessFailedEventHandler;

    /// When the windows were last built again.
    static ENGINE: Mutex<Option<Instant>> = Mutex::new(None);

    pub fn follow(webview: &Webview, own: bool) {
        if !own {
            return;
        }
        // SAFETY: calls on the controller this webview owns, on the thread that created it, which is where `with_webview`
        // runs its closure and where WebView2 raises its events.
        let app = webview.app_handle().clone();
        let _ = webview.with_webview(move |view| unsafe {
            let Ok(core) = view.controller().CoreWebView2() else {
                return;
            };
            let last = Cell::new(None);
            let mut token = 0i64;
            let _ = core.add_ProcessFailed(
                &ProcessFailedEventHandler::create(Box::new(move |core, args| {
                    let (Some(core), Some(args)) = (core, args) else {
                        return Ok(());
                    };
                    let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                    args.ProcessFailedKind(&mut kind)?;
                    // The engine itself, and every page of the app's own with it. Each of them says so; one is enough.
                    if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED {
                        let now = Instant::now();
                        let mut last = ENGINE.lock().unwrap_or_else(PoisonError::into_inner);
                        if again(*last, now) {
                            *last = Some(now);
                            eprintln!("intentic: the engine ended; the windows are built again");
                            crate::windows::rebuild::all(&app);
                        }
                    }
                    // The others are the engine's to bring back by itself.
                    if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                        let now = Instant::now();
                        let again = again(last.get(), now);
                        eprintln!("intentic: a page's process ended; loaded again: {again}");
                        if again {
                            last.set(Some(now));
                            core.Reload()?;
                        }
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
    pub fn follow(_webview: &Webview, _own: bool) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_that_dies_as_it_is_drawn_is_not_loaded_over_and_over() {
        let now = Instant::now();
        assert!(again(None, now));
        assert!(!again(Some(now), now + Duration::from_secs(1)));
        assert!(again(Some(now), now + APART));
    }
}
