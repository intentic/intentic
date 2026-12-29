use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::menu::MenuItem;
use tauri::{AppHandle, Manager, Wry};

use crate::setup_link::{WakeArgs, WakeState};
use crate::windows::WORKSPACE;

/* Keep the microphone-enabled workspace alive in the tray, resuming hidden on launch when wake.json says listening was wanted.
 * Linux must show the window once before WebKitGTK permits capture; capture then survives hiding. The page owns all audio/transcription.
 * Read page state via intentic://wake and send intentic-desktop-wake commands (pause/resume); persist only whether listening is wanted.
 * Listening is switched on and off, and its word chosen, in the workspace's settings: the tray holds it for an hour. */

/// Whether listening is wanted, as the page last said: what a launch reads to load the workspace hidden
/// (`resume_on_launch`) and what the tray's row goes by before the page has said anything this run.
const FILE: &str = "wake.json";

/// The DOM event the page listens on, dispatched by `eval` like every other word the app says to a page.
const EVENT: &str = "intentic-desktop-wake";

/// How long a pause from the tray holds the listening.
pub const PAUSE_MINUTES: u32 = 60;

/// How often a word the page has not answered yet is said again, and how many times. A page loading in the tray or
/// reloading has no listener for a while, and a word dispatched before it has one is lost;
/// the page answers a word that changes something by saying what it is doing now (`agrees`). Every word means the same
/// thing said twice, so saying it again costs nothing. A minute covers a cold load of the page.
const SAY_AGAIN_EVERY: Duration = Duration::from_secs(3);
const SAY_AGAIN_TIMES: u32 = 20;

/// `wake.json`. One written before 2026-12-29 names the word too, which is read past.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Stored {
    /// Listening is wanted: the page said anything but `off`.
    pub on: bool,
}

/// What the app tells the page.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Command {
    Pause { minutes: u32 },
    Resume,
}

/// The event's `detail`, as the page reads it.
fn detail(command: Command) -> serde_json::Value {
    match command {
        Command::Pause { minutes } => serde_json::json!({ "do": "pause", "minutes": minutes }),
        Command::Resume => serde_json::json!({ "do": "resume" }),
    }
}

/// The script that tells the workspace's page `command`: only a page of the app's own origin hears it, so the offline
/// page (offline.rs) or a page still on its way somewhere else is told nothing. The origin rides as a JSON string,
/// which is a JavaScript string literal, as in windows.rs `open_in_place`.
fn command_script(origin: &str, command: Command) -> String {
    let origin = serde_json::to_string(origin).unwrap_or_else(|_| "\"\"".to_string());
    format!(
        "(() => {{ if (location.origin === {origin}) {{ window.dispatchEvent(new CustomEvent('{EVENT}', {{ detail: {} }})); }} }})();",
        detail(command)
    )
}

/// Whether the page saying `state` has done what `command` asked, or said something that makes asking again pointless:
/// a page that is not listening has nothing to pause, and one that is not paused nothing to resume.
fn agrees(command: Command, state: WakeState) -> bool {
    match command {
        Command::Pause { .. } => state != WakeState::Listening,
        Command::Resume => state != WakeState::Paused,
    }
}

/// The state the tray shows: what the page said this run, or before it has said anything, what it said when the app
/// last ran (a page that was listening is being loaded to listen again, `resume_on_launch`).
fn shown_state(reported: Option<WakeState>, stored_on: bool) -> WakeState {
    reported.unwrap_or(if stored_on {
        WakeState::Listening
    } else {
        WakeState::Off
    })
}

/// The tray's row for the state it shows, and none while there is nothing to hold: listening is off, or failing.
fn row_text(state: WakeState) -> Option<&'static str> {
    match state {
        WakeState::Listening => Some("Pause listening for 1 hour"),
        WakeState::Paused => Some("Resume listening"),
        // The browser holds the audio until somebody clicks in the page: the row takes them there.
        WakeState::Blocked => Some("Click to resume listening"),
        WakeState::Off | WakeState::Error => None,
    }
}

/// What a press on the row does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Pressed {
    Tell(Command),
    /// The workspace on screen and focused, for the click the browser waits for.
    ShowWorkspace,
    Nothing,
}

fn pressing(state: WakeState) -> Pressed {
    match state {
        WakeState::Listening => Pressed::Tell(Command::Pause {
            minutes: PAUSE_MINUTES,
        }),
        WakeState::Paused => Pressed::Tell(Command::Resume),
        WakeState::Blocked => Pressed::ShowWorkspace,
        WakeState::Off | WakeState::Error => Pressed::Nothing,
    }
}

/// The app's whole record of the wake word.
pub struct Wake(Mutex<Standing>);

struct Standing {
    path: PathBuf,
    stored: Stored,
    /// What the page said this run; none until it has.
    reported: Option<WakeState>,
    /// The word said to the page and not answered yet, with the count of the saying it belongs to: a newer word
    /// replaces it, and the older one's repeats stop.
    pending: Option<(Command, u64)>,
    said: u64,
}

impl Wake {
    pub fn load(app: &AppHandle) -> tauri::Result<Wake> {
        let path = app.path().app_config_dir()?.join(FILE);
        let stored = crate::state::read_json(&path).unwrap_or_default();
        Ok(Wake(Mutex::new(Standing {
            path,
            stored,
            reported: None,
            pending: None,
            said: 0,
        })))
    }

    fn state(&self) -> WakeState {
        let standing = self.0.lock().unwrap();
        shown_state(standing.reported, standing.stored.on)
    }
}

/// The tray's row (tray.rs), retitled in place.
pub struct TrayWake(pub MenuItem<Wry>);

/// Its menu id.
pub const ROW: &str = "wake";

/// The row made to say what the record says, and in the menu while it holds something that can be pressed. Listening is
/// the workspace page's, so not before an account has been seen: a record from before a sign-out has no page behind it.
pub fn refresh_tray(app: &AppHandle) {
    let text = row_text(app.state::<Wake>().state())
        .filter(|_| app.state::<crate::state::AppState>().account_seen());
    if let (Some(tray), Some(text)) = (app.try_state::<TrayWake>(), text) {
        let _ = tray.0.set_text(text);
    }
    crate::tray::offer(app, crate::tray::Row::Wake, text.is_some());
}

/// The row was pressed: pause, resume, or the workspace brought up for the click the browser waits for.
pub fn pressed(app: &AppHandle) {
    match pressing(app.state::<Wake>().state()) {
        Pressed::Tell(command) => send(app, command),
        Pressed::ShowWorkspace => crate::windows::show_workspace(
            app,
            crate::windows::present::Press::by(crate::windows::present::Asked::Tray),
        ),
        Pressed::Nothing => {}
    }
}

/* WHAT THE PAGE SAYS, AND WHAT IT IS TOLD. */

/// The page said what its listening is doing (`intentic://wake`, from the workspace only): kept for the tray, written
/// to `wake.json` when what the next launch needs changed, and an unanswered word it agrees with stops being repeated.
pub fn reported(app: &AppHandle, args: WakeArgs) {
    {
        let wake = app.state::<Wake>();
        let mut standing = wake.0.lock().unwrap();
        standing.reported = Some(args.state);
        if standing
            .pending
            .is_some_and(|(command, _)| agrees(command, args.state))
        {
            standing.pending = None;
        }
        let stored = Stored {
            on: args.state != WakeState::Off,
        };
        // Written under the lock, so two reports in a row land on disk in the order they came.
        if standing.stored != stored {
            crate::state::write_json(&standing.path, &stored);
            standing.stored = stored;
        }
    }
    refresh_tray(app);
}

/// Tell the workspace's page `command`, and again every few seconds until it answers in agreement or a minute has
/// gone (`SAY_AGAIN_EVERY`). With no workspace there is no page to tell, and nothing listening to hold or resume.
fn send(app: &AppHandle, command: Command) {
    if crate::frame::face(app, WORKSPACE).is_none() {
        return;
    }
    let origin = url::Url::parse(&app.state::<crate::state::AppState>().app_url())
        .map(|url| url.origin().ascii_serialization())
        .unwrap_or_default();
    let script = command_script(&origin, command);
    // Pending before it is said, so an answer that comes straight back finds it.
    let said = {
        let wake = app.state::<Wake>();
        let mut standing = wake.0.lock().unwrap();
        standing.said += 1;
        standing.pending = Some((command, standing.said));
        standing.said
    };
    if let Some(window) = crate::frame::face(app, WORKSPACE) {
        let _ = window.eval(&script);
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        // allow(product-polling): a word dispatched before the page listens is lost and the page says nothing when its listener mounts; said again until it answers, a minute at most
        for _ in 0..SAY_AGAIN_TIMES {
            tokio::time::sleep(SAY_AGAIN_EVERY).await;
            let unanswered = matches!(
                app.state::<Wake>().0.lock().unwrap().pending,
                Some((_, pending)) if pending == said
            );
            if !unanswered {
                return;
            }
            if let Some(window) = crate::frame::face(&app, WORKSPACE) {
                let _ = window.eval(&script);
            }
        }
        let wake = app.state::<Wake>();
        let mut standing = wake.0.lock().unwrap();
        if matches!(standing.pending, Some((_, pending)) if pending == said) {
            standing.pending = None;
        }
    });
}

/// A launch: the workspace loaded hidden, after `after`, when its page was listening when the app last ran and an
/// account has been seen here. The page picks its listening up from its own settings; nothing is said to it, since a
/// word from here could end a pause it is keeping. A launch that put a window on screen waits a few seconds, so that
/// window's first paint is not shared with a second page.
pub fn resume_on_launch(app: &AppHandle, after: Duration) {
    let wanted = app.state::<Wake>().0.lock().unwrap().stored.on;
    if !wanted || !app.state::<crate::state::AppState>().account_seen() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(after).await;
        crate::windows::load_workspace_hidden(&app);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_page_hears_one_event_with_its_command_and_only_on_the_apps_origin() {
        assert_eq!(
            command_script("https://app.intentic.dev", Command::Pause { minutes: 60 }),
            "(() => { if (location.origin === \"https://app.intentic.dev\") { window.dispatchEvent(new CustomEvent('intentic-desktop-wake', { detail: {\"do\":\"pause\",\"minutes\":60} })); } })();"
        );
        assert!(command_script("https://a", Command::Resume).contains(r#"{"do":"resume"}"#));
        // An origin cannot end the statement it rides in.
        let script = command_script("https://a\"); alert(1); (\"", Command::Resume);
        assert!(
            script.contains(r#"location.origin === "https://a\"); alert(1); (\"""#),
            "{script}"
        );
    }

    #[test]
    fn the_row_pauses_resumes_or_takes_the_reader_to_the_click_the_browser_waits_for() {
        assert_eq!(
            row_text(WakeState::Listening),
            Some("Pause listening for 1 hour")
        );
        assert_eq!(
            pressing(WakeState::Listening),
            Pressed::Tell(Command::Pause { minutes: 60 })
        );
        assert_eq!(row_text(WakeState::Paused), Some("Resume listening"));
        assert_eq!(pressing(WakeState::Paused), Pressed::Tell(Command::Resume));
        assert_eq!(
            row_text(WakeState::Blocked),
            Some("Click to resume listening")
        );
        assert_eq!(pressing(WakeState::Blocked), Pressed::ShowWorkspace);
        for state in [WakeState::Off, WakeState::Error] {
            assert_eq!(row_text(state), None, "{state:?}");
            assert_eq!(pressing(state), Pressed::Nothing);
        }
    }

    /// Before the page has said anything this run, the tray says what it said when the app last ran.
    #[test]
    fn the_tray_starts_from_what_the_last_run_was_told() {
        assert_eq!(shown_state(None, false), WakeState::Off);
        assert_eq!(shown_state(None, true), WakeState::Listening);
        assert_eq!(
            shown_state(Some(WakeState::Blocked), false),
            WakeState::Blocked
        );
        assert_eq!(shown_state(Some(WakeState::Off), true), WakeState::Off);
    }

    #[test]
    fn a_word_is_said_again_until_the_page_answers_in_agreement() {
        assert!(agrees(Command::Pause { minutes: 60 }, WakeState::Paused));
        assert!(!agrees(
            Command::Pause { minutes: 60 },
            WakeState::Listening
        ));
        assert!(agrees(Command::Resume, WakeState::Listening));
        assert!(!agrees(Command::Resume, WakeState::Paused));
    }

    #[test]
    fn the_file_holds_whether_listening_is_wanted() {
        assert_eq!(
            serde_json::to_value(Stored { on: true }).unwrap(),
            serde_json::json!({ "on": true })
        );
        assert!(!Stored::default().on);
        // One an earlier app wrote, which named the word its tray row was titled with.
        assert_eq!(
            serde_json::from_str::<Stored>(r#"{"on":true,"word":"Leon"}"#).unwrap(),
            Stored { on: true }
        );
    }
}
