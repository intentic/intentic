/* THE APP'S OWN QUESTION (2026-12-27): what the browser would be given of this computer, asked on a card the app draws
 * itself. On Intentic OS the browser runs in a container and may be anybody's by then (browser/engine/container.rs), and its
 * windows are its own to draw: a yes pressed in one says nothing. So whatever leads out of the container is asked here, in a
 * window it can neither draw nor press: a file that is not among the downloads, a sandbox to set up, this computer handed
 * to one.
 *
 * A dialog like the quit card and the picker (close.rs, picker_card.rs say why each of its traits). One question at a time,
 * the next once that is answered; closed any other way than by its button, the answer is no. */

use super::bounds::{center_over, confirm_window};
use super::close::{card_background, card_edge_script, own_shadow, owned_by};
use super::mode::card_init_script;
use super::scripts::{launch_id_script, BROWSER_ARGS};
use super::shown_face;
use serde::Serialize;
use std::sync::mpsc::{channel, Sender};
use std::sync::{Mutex, PoisonError};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// The card's window, and not a face.
pub const ASK: &str = "ask";

/// What is asked, as facts: the page has the words.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "about",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Asks {
    /// To show this file or folder in the browser.
    Open { path: String, is_folder: bool },
    /// To set up a sandbox on this computer, and keep a folder in sync with it.
    SetUp {
        name: Option<String>,
        sync_dir: Option<String>,
    },
    /// To let the sandbox at `host` run commands on this computer.
    Control { host: String },
}

/// Who waits for the card that is up.
static WAITING: Mutex<Option<Sender<bool>>> = Mutex::new(None);
/// Held for as long as a question is up.
static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

fn answered(yes: bool) {
    let waiting = WAITING
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take();
    if let Some(waiting) = waiting {
        let _ = waiting.send(yes);
    }
}

/// The person's answer to `asks`, however long they take. Never on the main thread, which draws the card.
pub fn ask(app: &AppHandle, asks: &Asks) -> bool {
    let _alone = ONE_AT_A_TIME.lock().unwrap_or_else(PoisonError::into_inner);
    let (say, heard) = channel();
    *WAITING.lock().unwrap_or_else(PoisonError::into_inner) = Some(say);
    if let Err(error) = build(app, asks) {
        eprintln!("intentic: a question could not be asked, which is a no: {error}");
        answered(false);
    }
    heard.recv().unwrap_or(false)
}

fn build(app: &AppHandle, asks: &Asks) -> Result<(), String> {
    let parent = shown_face(app);
    let worn = app.state::<crate::state::AppState>().worn();
    // Until the page has said how tall it is (bounds.rs `fit_to_content`).
    let size = confirm_window();
    let handed = serde_json::to_string(asks).map_err(|error| error.to_string())?;
    let mut builder = WebviewWindowBuilder::new(app, ASK, WebviewUrl::App("index.html".into()))
        .title("Question")
        .inner_size(size.width, size.height)
        .decorations(false)
        .shadow(true)
        .maximizable(false)
        .minimizable(false)
        .skip_taskbar(true)
        .background_color(card_background(worn))
        .transparent(own_shadow())
        .initialization_script(launch_id_script())
        .initialization_script(card_init_script(app, worn))
        .initialization_script(card_edge_script())
        .initialization_script(format!("window.__INTENTIC_ASK__ = {handed};"))
        .additional_browser_args(BROWSER_ARGS)
        .visible(false);
    if let Some(parent) = &parent {
        builder = owned_by(builder, parent)
            .map_err(|error| format!("it could not be owned by the app's window: {error}"))?;
    }
    let window = builder.build().map_err(|error| error.to_string())?;
    window.on_window_event(|event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            answered(false);
        }
    });
    center_over(&window, parent.as_ref(), size);
    let _ = window.show();
    let _ = window.set_focus();
    Ok(())
}

/// The card's button (capabilities/ask.json grants it to the card alone). Every no is its window closing.
#[tauri::command]
pub fn ask_yes(window: WebviewWindow) {
    if window.label() == ASK {
        answered(true);
        let _ = window.close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_page_is_handed_what_it_words() {
        let said = |asks: &Asks| serde_json::to_value(asks).unwrap();
        assert_eq!(
            said(&Asks::Open {
                path: "/a b".into(),
                is_folder: true
            }),
            serde_json::json!({ "about": "open", "path": "/a b", "isFolder": true })
        );
        assert_eq!(
            said(&Asks::Control {
                host: "a.test".into()
            }),
            serde_json::json!({ "about": "control", "host": "a.test" })
        );
        assert_eq!(
            said(&Asks::SetUp {
                name: None,
                sync_dir: None
            }),
            serde_json::json!({ "about": "setUp", "name": null, "syncDir": null })
        );
    }

    /// Nobody waits any more once it is answered: the window closing after the button says nothing else.
    #[test]
    fn a_question_is_answered_once() {
        let (say, heard) = channel();
        *WAITING.lock().unwrap() = Some(say);
        answered(true);
        answered(false);
        assert_eq!(heard.try_iter().collect::<Vec<bool>>(), [true]);
    }
}
