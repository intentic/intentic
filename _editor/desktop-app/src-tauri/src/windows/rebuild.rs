//! THE APP'S WINDOWS, BUILT AGAIN (2026-12-22). On Windows every page of the app's own is drawn by one process of the
//! engine's, apart from the one web pages have (browser/pages.rs). When that one ends, by a fault or by hand, all of them
//! end with it, and what stays is windows with nothing in them that answers. Each is built again where it stood and with
//! what it showed: the browser's with its tabs, a folder's on its folder, the main window on the face it was on. What was
//! typed in a page and never saved is gone with it.

use super::present::{Asked, Press};
use super::{bounds, HOME, WORKSPACE};
use std::time::Duration;
use tauri::{AppHandle, Manager, WebviewWindow, Window};

/// After the first page to say so: the others say the same in the same moment, and the engine lets go of its files.
const SETTLES: Duration = Duration::from_millis(500);

/// Off the thread that draws, which each window is built on in turn.
pub fn all(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(SETTLES);
        let left = app.windows();
        faces(&app);
        crate::seams::browser().rebuild(&app);
        crate::local::rebuild(&app);
        // A question or a panel whose page is gone: asked again by whoever asked it.
        for (label, window) in left {
            let stays = label == crate::frame::FRAME
                || crate::labels::is_browser_window(&label)
                || crate::local::is_window(&label);
            if !stays {
                let _ = window.destroy();
            }
        }
    });
}

fn faces(app: &AppHandle) {
    let shown = crate::frame::shown().filter(|_| crate::frame::on_screen(app));
    let held: Vec<String> = crate::frame::faces(app)
        .into_iter()
        .map(|face| {
            let label = face.label().to_string();
            let _ = face.close();
            label
        })
        .collect();
    crate::local::window_closed(app, HOME);
    let press = Press::by(Asked::Window);
    match shown {
        Some(HOME) => super::show_home(app, press),
        Some(_) => super::show_workspace(app, press),
        None => {}
    }
    // One out of sight may be at work there: listening, or running a setup.
    for label in held.iter().filter(|label| Some(label.as_str()) != shown) {
        if label == WORKSPACE {
            super::load_workspace_hidden(app);
        } else {
            crate::local::open_home_hidden_later(app);
        }
    }
}

/// `window` where `old` stood, and `old` gone.
pub fn in_place_of(window: &WebviewWindow, old: &Window) {
    bounds::take_frame(&window.as_ref().window(), Some(old));
    let _ = old.destroy();
}
