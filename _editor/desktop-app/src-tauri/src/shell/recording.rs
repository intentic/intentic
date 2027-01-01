/* A SANDBOX WANTS THE MICROPHONE OR THE CAMERA (2027-01-01). Nothing in a sandbox hears or sees this computer until whoever
 * sits at it has said so here, once for each sandbox: on a card of the app's own, which no sandbox can draw, press or read,
 * and which ic takes no agent's word instead of (_hosts/ic/src/os/devices.blood). The program in the sandbox runs on
 * meanwhile, with silence and a dark picture.
 *
 * Who asks is ic's to say, as a part of the system's status (status.rs, _hosts/ic/src/os/recording.blood), and so is when
 * nobody does any more: the program gave up, or the answer was given elsewhere. The card only draws that. It is gone once ic
 * says so, and closed any other way than by its buttons the answer is no.
 *
 * It lies over everything on the screen in use, a game that fills it too: whoever talks in one would otherwise wait for a
 * question they cannot see. It takes no keyboard, since somebody may be typing, and nothing pressed in its first moment
 * counts: what was meant for the window it came up over would be a yes. */

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::windows::bounds::card_gutter;
use crate::windows::close::as_card;

/// The card's window.
const CARD: &str = "recording";
const SIZE: (f64, f64) = (400.0, 184.0);
/// What the card's page hears on.
const EVENT: &str = "desktop://recording";
/// A press this soon after the card came up, or changed, was meant for something else.
const TOO_SOON: Duration = Duration::from_millis(600);

/// How it stands with the microphone, or the camera.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Use {
    Open,
    Asks,
}

/// A sandbox in which a program hears or sees now, or wants to (the contract's `IntenticOsRecordingSchema`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Recording {
    pub slug: String,
    pub name: String,
    pub microphone: Option<Use>,
    pub camera: Option<Use>,
}

/// What the card asks: whether this sandbox may have these.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Question {
    slug: String,
    name: String,
    microphone: bool,
    camera: bool,
}

/// The first of them that asks. Pure.
fn asked(rows: &[Recording]) -> Option<Question> {
    rows.iter()
        .map(|row| Question {
            slug: row.slug.clone(),
            name: row.name.clone(),
            microphone: row.microphone == Some(Use::Asks),
            camera: row.camera == Some(Use::Asks),
        })
        .find(|question| question.microphone || question.camera)
}

/// The `ic os devices` verb that says yes or no to what was asked. Pure.
fn answer_args(question: &Question, allows: bool) -> Vec<&str> {
    let mut args = vec![
        "os",
        "devices",
        if allows { "allow" } else { "deny" },
        &question.slug,
    ];
    args.extend(question.microphone.then_some("--microphone"));
    args.extend(question.camera.then_some("--camera"));
    args
}

/// The question that is up, and since when.
struct Up {
    question: Question,
    since: Instant,
}

impl Up {
    /// Whether a press on a card that showed `question` is an answer to it. Pure.
    fn is_answered_by(&self, question: &Question, at: Instant) -> bool {
        self.question == *question && at.saturating_duration_since(self.since) >= TOO_SOON
    }
}

static UP: Mutex<Option<Up>> = Mutex::new(None);
/// The card is going because nobody asks any more.
static WITHDRAWN: AtomicBool = AtomicBool::new(false);

fn up_now() -> Option<Question> {
    let up = UP.lock().unwrap_or_else(PoisonError::into_inner);
    up.as_ref().map(|up| up.question.clone())
}

/// Who records and who wants to, each time that is another.
pub(super) fn heard(app: &AppHandle, rows: &[Recording]) {
    let next = asked(rows);
    if up_now() == next {
        return;
    }
    *UP.lock().unwrap_or_else(PoisonError::into_inner) = next.clone().map(|question| Up {
        question,
        since: Instant::now(),
    });
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || match next {
        Some(question) => {
            if handle.get_webview_window(CARD).is_some() {
                let _ = handle.emit_to(CARD, EVENT, &question);
            } else {
                open(&handle);
            }
        }
        None => {
            if let Some(window) = handle.get_webview_window(CARD) {
                WITHDRAWN.store(true, Ordering::SeqCst);
                let _ = window.destroy();
            }
        }
    });
}

fn open(app: &AppHandle) {
    if let Err(error) = build(app) {
        eprintln!("intentic: a sandbox's question about the microphone or the camera could not be asked: {error}");
        // The next news of it tries again.
        *UP.lock().unwrap_or_else(PoisonError::into_inner) = None;
    }
}

fn build(app: &AppHandle) -> tauri::Result<()> {
    let room = 2.0 * card_gutter();
    let size = (SIZE.0 + room, SIZE.1 + room);
    let builder = WebviewWindowBuilder::new(app, CARD, WebviewUrl::App("index.html".into()))
        .title("Microphone and camera")
        .inner_size(size.0, size.1)
        .focused(false)
        .visible(false)
        .initialization_script("window.__INTENTIC_RECORDING__ = true;");
    let window = as_card(builder, app).build()?;
    let app = app.clone();
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            gone(&app);
        }
    });
    over_everything(&window, size);
    window.show()
}

/// In the middle of the screen in use, on a layer over every window (capture/surface.rs), before it is first shown.
#[cfg(target_os = "linux")]
fn over_everything(window: &WebviewWindow, (width, height): (f64, f64)) {
    use super::capture::surface::{self, Keys, Spot};
    use gtk::prelude::WidgetExt;

    let Some(gtk) = surface::of(window) else {
        return;
    };
    if surface::raise_as(&gtk, c"intentic-recording") {
        let size = (width as i32, height as i32);
        gtk.set_size_request(size.0, size.1);
        surface::lay_on(&gtk, None, Spot::Middle, Keys::None);
        surface::fit(&gtk, size);
    }
}

/// Only Intentic OS has this card.
#[cfg(not(target_os = "linux"))]
fn over_everything(_window: &WebviewWindow, _size: (f64, f64)) {}

/// The card's window went.
fn gone(app: &AppHandle) {
    let asks = up_now();
    if WITHDRAWN.swap(false, Ordering::SeqCst) {
        // Somebody else asked while it was on its way out.
        if asks.is_some() {
            open(app);
        }
    } else if let Some(question) = asks {
        std::thread::spawn(move || {
            if let Err(error) = super::screen::devices(&answer_args(&question, false)) {
                eprintln!(
                    "intentic: the no to {} was not kept: {error}",
                    question.slug
                );
            }
        });
    }
}

/// What the card asks now, for a page that has just begun.
#[tauri::command]
pub fn recording_now() -> Option<Question> {
    up_now()
}

/// The card's buttons (capabilities/recording.json grants them to it alone): `question` is what it showed when one was
/// pressed. True once ic has the answer, which then says that nobody asks; false for a press that answers nothing.
#[tauri::command]
pub async fn recording_answer(question: Question, allows: bool) -> Result<bool, String> {
    let counts = UP
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .as_ref()
        .is_some_and(|up| up.is_answered_by(&question, Instant::now()));
    if !counts {
        return Ok(false);
    }
    tauri::async_runtime::spawn_blocking(move || {
        super::screen::devices(&answer_args(&question, allows)).map(|()| true)
    })
    .await
    .map_err(|_| "the answer could not be kept".to_string())?
}

/// The bar's press (`intentic://shell?stop=<slug>`): this sandbox hears and sees nothing from now on, and its next program
/// that wants to asks anew.
pub fn stop(slug: String) {
    std::thread::spawn(move || {
        if let Err(error) = super::screen::devices(&["os", "devices", "stop", &slug]) {
            eprintln!("intentic: the microphone and the camera of {slug} could not be taken back: {error}");
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(slug: &str, microphone: Option<Use>, camera: Option<Use>) -> Recording {
        Recording {
            slug: slug.into(),
            name: slug.to_uppercase(),
            microphone,
            camera,
        }
    }

    #[test]
    fn the_first_that_asks_is_asked_about_and_only_for_what_it_asks() {
        assert_eq!(asked(&[]), None);
        assert_eq!(asked(&[row("chat", Some(Use::Open), None)]), None);
        let question = asked(&[
            row("chat", Some(Use::Open), None),
            row("lab", Some(Use::Open), Some(Use::Asks)),
            row("zoom", Some(Use::Asks), None),
        ])
        .unwrap();
        assert_eq!(question.name, "LAB");
        assert_eq!(
            answer_args(&question, true),
            ["os", "devices", "allow", "lab", "--camera"]
        );
        let both = asked(&[row("zoom", Some(Use::Asks), Some(Use::Asks))]).unwrap();
        assert_eq!(
            answer_args(&both, false),
            ["os", "devices", "deny", "zoom", "--microphone", "--camera"]
        );
    }

    /// A card that changed under the pointer, or came up under it, is not answered by that press.
    #[test]
    fn only_a_press_on_what_was_shown_for_a_moment_is_an_answer() {
        let shown = asked(&[row("chat", Some(Use::Asks), None)]).unwrap();
        let more = asked(&[row("chat", Some(Use::Asks), Some(Use::Asks))]).unwrap();
        let since = Instant::now();
        let up = Up {
            question: more.clone(),
            since,
        };
        assert!(!up.is_answered_by(&more, since));
        assert!(up.is_answered_by(&more, since + TOO_SOON));
        assert!(!up.is_answered_by(&shown, since + TOO_SOON));
    }

    #[test]
    fn what_ic_says_reads_here_and_the_page_gets_the_same() {
        let golden: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../../_shared/sandbox-contract/golden/intentic-os.json"
        ))
        .unwrap();
        let rows: Vec<Recording> = serde_json::from_value(golden["recording"].clone()).unwrap();
        assert_eq!(asked(&rows).unwrap().slug, "chat");
        assert_eq!(serde_json::to_value(&rows).unwrap(), golden["recording"]);
    }
}
