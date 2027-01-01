/* A SCREEN JUST PLUGGED IN (2027-01-01). Nothing on this side knows whether there is a picture on it: the cable, an adapter, a
 * dock or its own port may not carry what it is sent, and sway shows its desktop on a black screen all the same. So the person
 * is asked, once for each screen, which ic keeps (`ic os display seen`, _hosts/ic/src/os/display/seen.blood).
 *
 * The question stands on that screen and on another one that is on, for somebody who sees nothing on the first. A no, and
 * nobody's answer either, shows a slower picture and asks again, as far down as the screen goes: somebody in front of a black
 * one only has to wait. None of it is kept until there is a yes. With none at all it is back at the mode it came with, and is
 * asked about again when it is plugged in the next time.
 *
 * A yes at less than the screen's own mode keeps that one, and the card offers the own one again: whoever came late saw the
 * steps of somebody who was not there.
 *
 * Behind the lock screen nobody can answer. The steps go on there only where no other screen is known to have a picture, since
 * that is how somebody gets to see where the PIN goes. Once it was typed the question waits anew.
 *
 * A thread of its own hears of outputs (places.rs) and of the card's buttons, and has ic do what follows. */

use std::collections::BTreeSet;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::sync::{Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::os_settings::{self, Display, Mode};
use crate::sway as ipc;
use crate::windows::bounds::card_gutter;
use crate::windows::close::as_card;

/// How long each picture waits for an answer. A TV takes some seconds to show a new one, and somebody some more to read it.
const WAITS: Duration = Duration::from_secs(30);
/// How long the card says that nothing helped.
const SAYS: Duration = Duration::from_secs(180);
/// An output is many pieces of news at once, and a dock's screens come one after the other.
const SETTLES: Duration = Duration::from_millis(1500);
/// How often it is looked whether the lock screen has gone, while there is something to ask.
const LOOKS: Duration = Duration::from_secs(1);

/// The card on the screen it is about, and the one on another.
const THERE: &str = "new-screen-there";
const HERE: &str = "new-screen";
/// The windows' titles, which sway knows them by (places.rs `rules` has them not take the keyboard).
const THERE_TITLE: &str = "New screen, there";
const HERE_TITLE: &str = "New screen";

/// The card, whatever it says.
const CARD: (f64, f64) = (400.0, 168.0);

/// What the card's pages hear on.
const EVENT: &str = "desktop://new-screen";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Stage {
    /// Is there a picture?
    Asks,
    /// There was none in any mode.
    Nothing,
    /// There is one, in a slower mode than the screen's own.
    Kept,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Answer {
    Yes,
    No,
    /// The screen's own mode once more.
    Again,
    Done,
    /// Nobody's.
    #[serde(skip)]
    Time,
}

#[derive(Debug, Clone, PartialEq)]
enum Act {
    Try(Mode),
    Keep(Mode),
    /// Nobody is asked about this screen again.
    Seen,
    Close,
}

/// The same size, and a rate no one could tell from the other.
fn same(one: &Mode, other: &Mode) -> bool {
    one.width == other.width
        && one.height == other.height
        && (one.refresh - other.refresh).abs() < 0.01
}

/// The question that is up.
#[derive(Debug, Clone)]
struct Question {
    display: Display,
    now: Mode,
    /// What it came with.
    own: Mode,
    /// What it starts with the next time.
    kept: Mode,
    /// Somebody saw a picture on it.
    seen: bool,
    stage: Stage,
    ends: Instant,
}

impl Question {
    fn about(display: &Display, at: Instant) -> Option<Self> {
        let now = display.current.clone()?;
        Some(Self {
            display: display.clone(),
            own: now.clone(),
            kept: now.clone(),
            now,
            seen: false,
            stage: Stage::Asks,
            ends: at + WAITS,
        })
    }

    /// Takes in how the screen is shown now, which the watch over HDMI changes as well. False when it is not there any more.
    fn goes_on(&mut self, displays: &[Display]) -> bool {
        let Some(display) = displays
            .iter()
            .find(|one| one.name == self.display.name && one.enabled)
        else {
            return false;
        };
        let Some(now) = &display.current else {
            return false;
        };
        self.now = now.clone();
        self.display = display.clone();
        true
    }

    fn shows(&mut self, mode: &Mode, at: Instant) -> Act {
        self.now = mode.clone();
        self.ends = at + WAITS;
        Act::Try(mode.clone())
    }

    fn back_to_kept(&mut self, at: Instant) -> Vec<Act> {
        let kept = self.kept.clone();
        if same(&self.now, &kept) {
            return Vec::new();
        }
        vec![self.shows(&kept, at)]
    }

    fn closes(&self, mut acts: Vec<Act>) -> Vec<Act> {
        if self.seen {
            acts.push(Act::Seen);
        }
        acts.push(Act::Close);
        acts
    }

    fn hears(&mut self, answer: Answer, at: Instant) -> Vec<Act> {
        match (self.stage, answer) {
            (Stage::Asks, Answer::Yes) => {
                self.seen = true;
                let mut acts = Vec::new();
                if !same(&self.now, &self.kept) {
                    self.kept = self.now.clone();
                    acts.push(Act::Keep(self.now.clone()));
                }
                if same(&self.now, &self.own) {
                    return self.closes(acts);
                }
                self.stage = Stage::Kept;
                self.ends = at + WAITS;
                acts
            }
            (Stage::Asks, Answer::No | Answer::Time) => {
                if let Some(safer) = self.display.safer.clone() {
                    return vec![self.shows(&safer, at)];
                }
                let acts = self.back_to_kept(at);
                if answer == Answer::Time {
                    return self.closes(acts);
                }
                self.stage = Stage::Nothing;
                self.ends = at + SAYS;
                acts
            }
            (Stage::Nothing | Stage::Kept, Answer::Again) => {
                self.stage = Stage::Asks;
                let own = self.own.clone();
                vec![self.shows(&own, at)]
            }
            (Stage::Nothing | Stage::Kept, Answer::Done | Answer::Time) => self.closes(Vec::new()),
            _ => Vec::new(),
        }
    }
}

/// What the card's pages draw: the words are theirs.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Told {
    screen: Display,
    stage: Stage,
    own: Mode,
    /// Until a slower picture, where there is one.
    left_ms: Option<u64>,
}

impl Question {
    fn told(&self, at: Instant) -> Told {
        let steps = self.stage == Stage::Asks && self.display.safer.is_some();
        let left = self.ends.saturating_duration_since(at).as_millis();
        Told {
            screen: self.display.clone(),
            stage: self.stage,
            own: self.own.clone(),
            left_ms: steps.then(|| u64::try_from(left).unwrap_or(u64::MAX)),
        }
    }
}

/// It is in use, and somebody has yet to say there is a picture on it.
fn is_unseen(one: &Display) -> bool {
    one.enabled && one.current.is_some() && one.unseen == Some(true)
}

/// The screen to ask about: one nobody saw a picture on, not asked about since it was plugged in (`passed`), and with
/// somewhere to go from there: another screen that is on, or a slower picture. None while the PIN can be typed at another
/// one (`locked`). Pure.
fn next<'a>(
    displays: &'a [Display],
    passed: &BTreeSet<String>,
    locked: bool,
) -> Option<&'a Display> {
    let on = displays.iter().filter(|one| one.enabled).count();
    if locked
        && displays
            .iter()
            .any(|one| one.enabled && one.unseen != Some(true))
    {
        return None;
    }
    displays.iter().find(|one| {
        is_unseen(one) && !passed.contains(&one.name) && (on > 1 || one.safer.is_some())
    })
}

/// The screen the card stands on beside the new one: one somebody has seen a picture on before any other. Pure.
fn beside<'a>(displays: &'a [Display], name: &str) -> Option<&'a str> {
    let others = || {
        displays
            .iter()
            .filter(|one| one.enabled && one.name != name)
    };
    let known = others().find(|one| one.unseen != Some(true));
    known
        .or_else(|| others().next())
        .map(|one| one.name.as_str())
}

/* THE THREAD. */

enum Heard {
    Outputs,
    Answered(Answer),
}

static HEARD: OnceLock<Sender<Heard>> = OnceLock::new();
static UP: Mutex<Option<Question>> = Mutex::new(None);

fn say(what: Heard) {
    if let Some(to) = HEARD.get() {
        let _ = to.send(what);
    }
}

/// Sway says an output came, went or changed.
pub(super) fn outputs_changed() {
    say(Heard::Outputs);
}

pub(super) fn start(app: &AppHandle) {
    let (to, from) = std::sync::mpsc::channel();
    if HEARD.set(to).is_err() {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || run(&app, &from));
}

/// Whether the lock screen is up: it writes a line here once it covers every monitor (`screen-lock` in _hosts/os).
fn is_locked() -> bool {
    std::env::var_os("XDG_RUNTIME_DIR")
        .map(|room| std::path::Path::new(&room).join("rest/locked"))
        .and_then(|file| std::fs::metadata(file).ok())
        .is_some_and(|file| file.len() > 0)
}

fn run(app: &AppHandle, from: &Receiver<Heard>) {
    let mut passed = BTreeSet::new();
    let mut question: Option<Question> = None;
    let mut locked = is_locked();
    // A screen is still to be asked about behind the lock screen.
    let mut waits = false;
    // allow(product-polling): blocks on what is heard; the sleep lets one output's news all come. The lock screen tells nobody
    // that it goes, which is looked at only while there is something to ask.
    loop {
        let heard = match &question {
            Some(up) => {
                from.recv_timeout(up.ends.saturating_duration_since(Instant::now()).min(LOOKS))
            }
            None if waits => from.recv_timeout(LOOKS),
            None => from.recv().map_err(|_| RecvTimeoutError::Disconnected),
        };
        let was_locked = std::mem::replace(&mut locked, is_locked());
        if was_locked && !locked {
            passed.clear();
            if let Some(up) = &mut question {
                up.ends = Instant::now() + WAITS;
            }
        } else if matches!(heard, Err(RecvTimeoutError::Timeout))
            && question.as_ref().is_none_or(|up| up.ends > Instant::now())
        {
            continue;
        }
        let answer = match heard {
            Ok(Heard::Outputs) => {
                std::thread::sleep(SETTLES);
                // What came meanwhile is read with it, but for a button pressed.
                let mut pressed = None;
                while let Ok(more) = from.try_recv() {
                    if let Heard::Answered(answer) = more {
                        pressed = Some(answer);
                    }
                }
                pressed
            }
            Ok(Heard::Answered(answer)) => Some(answer),
            Err(RecvTimeoutError::Timeout) => {
                let over = |up: &Question| up.ends <= Instant::now();
                question.as_ref().is_some_and(over).then_some(Answer::Time)
            }
            Err(RecvTimeoutError::Disconnected) => return,
        };
        let displays = match os_settings::displays_now() {
            Ok(displays) => displays,
            Err(error) => {
                eprintln!("intentic: the screens could not be read: {error}");
                // Nothing is asked about what cannot be read, and one that is up does not wait forever.
                if question.take().is_some() {
                    close(app);
                }
                waits = false;
                continue;
            }
        };
        passed.retain(|name| displays.iter().any(|one| one.enabled && one.name == *name));
        if let Some(up) = &mut question {
            let mut acts = Vec::new();
            if !up.goes_on(&displays) {
                acts.push(Act::Close);
            } else if let Some(answer) = answer {
                acts = up.hears(answer, Instant::now());
            }
            if does(&up.display.name, &acts) {
                passed.insert(up.display.name.clone());
                question = None;
                close(app);
            } else {
                // With the mode there is below the one just shown.
                if let Ok(displays) = os_settings::displays_now() {
                    up.goes_on(&displays);
                }
                tell(app, up);
            }
        }
        if question.is_none() {
            if let Some(display) = next(&displays, &passed, locked) {
                question = Question::about(display, Instant::now());
                if let Some(up) = &question {
                    tell(app, up);
                    open(app, &up.display.name, beside(&displays, &up.display.name));
                }
            }
        }
        waits = locked && displays.iter().any(is_unseen);
    }
}

/// Has ic do it, one after the other. Whether the question is over.
fn does(name: &str, acts: &[Act]) -> bool {
    let mut over = false;
    for act in acts {
        let done = match act {
            Act::Try(mode) => os_settings::show_mode(name, mode, false),
            Act::Keep(mode) => os_settings::show_mode(name, mode, true),
            Act::Seen => os_settings::screen_seen(name),
            Act::Close => {
                over = true;
                Ok(())
            }
        };
        if let Err(error) = done {
            eprintln!("intentic: the screen {name}: {error}");
        }
    }
    over
}

/* THE CARDS. */

fn tell(app: &AppHandle, question: &Question) {
    let told = question.told(Instant::now());
    *UP.lock().unwrap_or_else(PoisonError::into_inner) = Some(question.clone());
    for label in [HERE, THERE] {
        let _ = app.emit_to(label, EVENT, &told);
    }
}

fn open(app: &AppHandle, there: &str, here: Option<&str>) {
    let mut cards = vec![(THERE, THERE_TITLE, there.to_string())];
    cards.extend(here.map(|here| (HERE, HERE_TITLE, here.to_string())));
    for (label, title, output) in cards {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            if handle.get_webview_window(label).is_some() {
                return;
            }
            {
                let mut coming = COMING.lock().unwrap_or_else(PoisonError::into_inner);
                coming.retain(|(card, _)| *card != title);
                coming.push((title, output));
            }
            if let Err(error) = build(&handle, label, title) {
                eprintln!("intentic: a new screen could not be asked about: {error}");
            }
        });
    }
}

fn close(app: &AppHandle) {
    *UP.lock().unwrap_or_else(PoisonError::into_inner) = None;
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        for label in [HERE, THERE] {
            if let Some(window) = handle.get_webview_window(label) {
                let _ = window.destroy();
            }
        }
    });
}

fn build(app: &AppHandle, label: &str, title: &str) -> tauri::Result<()> {
    let room = 2.0 * card_gutter();
    let there = label == THERE;
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
        .title(title)
        .inner_size(CARD.0 + room, CARD.1 + room)
        .focused(false)
        .initialization_script(format!(
            "window.__INTENTIC_NEW_SCREEN__ = {{ there: {there} }};"
        ));
    as_card(builder, app).build()?;
    Ok(())
}

/// The cards sway has no window of yet, by title, and the screen each goes to.
static COMING: Mutex<Vec<(&str, String)>> = Mutex::new(Vec::new());

/// Sway has a window called `title`, or calls one that from now on: a card of these goes to the middle of its screen.
pub(super) fn window_named(title: &str) {
    let mut coming = COMING.lock().unwrap_or_else(PoisonError::into_inner);
    let Some(at) = coming.iter().position(|(card, _)| *card == title) else {
        return;
    };
    let (title, output) = coming.remove(at);
    drop(coming);
    let pid = std::process::id();
    let there = format!(
        "[pid={pid} title=\"^{title}$\"] move container to output {output}, move position center"
    );
    if let Err(error) = ipc::command(&there) {
        eprintln!("intentic: a new screen's card is where it opened: {error}");
    }
}

/// What the card says now, for a page that has just begun.
#[tauri::command]
pub fn new_screen_now() -> Option<Told> {
    let up = UP.lock().unwrap_or_else(PoisonError::into_inner);
    up.as_ref().map(|question| question.told(Instant::now()))
}

/// The card's buttons (capabilities/new-screen.json grants them to it alone).
#[tauri::command]
pub fn new_screen_answer(answer: Answer) {
    say(Heard::Answered(answer));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mode(width: u32, height: u32, refresh: f64) -> Mode {
        Mode {
            width,
            height,
            refresh,
        }
    }

    /// A TV on HDMI that is shown in `shown`, with the mode below it as ic says it.
    fn tv(shown: usize) -> Display {
        let steps = [
            mode(3840, 2160, 60.0),
            mode(3840, 2160, 30.0),
            mode(1920, 1080, 60.0),
        ];
        Display {
            name: "HDMI-A-1".into(),
            make: None,
            model: Some("Panasonic-TV".into()),
            enabled: true,
            current: Some(steps[shown].clone()),
            modes: steps.to_vec(),
            scale: Some(2.0),
            lowered_from: None,
            half_colours: None,
            unseen: Some(true),
            safer: steps.get(shown + 1).cloned(),
        }
    }

    fn panel() -> Display {
        Display {
            name: "eDP-1".into(),
            unseen: None,
            safer: None,
            ..tv(0)
        }
    }

    /// Nobody answers, or says no: the modes it goes through, and how it ends.
    #[test]
    fn a_black_screen_is_stepped_down_and_then_as_it_came() {
        let at = Instant::now();
        for (answer, ends) in [(Answer::Time, true), (Answer::No, false)] {
            let mut up = Question::about(&tv(0), at).unwrap();
            assert_eq!(up.hears(answer, at), [Act::Try(mode(3840, 2160, 30.0))]);
            assert!(up.goes_on(&[panel(), tv(1)]));
            assert_eq!(up.hears(answer, at), [Act::Try(mode(1920, 1080, 60.0))]);
            assert!(up.goes_on(&[tv(2)]));
            let last = up.hears(answer, at);
            assert_eq!(last[0], Act::Try(mode(3840, 2160, 60.0)));
            assert_eq!(last.contains(&Act::Close), ends);
            assert!(!last.contains(&Act::Seen));
            if !ends {
                assert_eq!(up.stage, Stage::Nothing);
                assert_eq!(up.hears(Answer::Yes, at), []);
                assert_eq!(
                    up.hears(Answer::Again, at),
                    [Act::Try(mode(3840, 2160, 60.0))]
                );
                assert_eq!(up.stage, Stage::Asks);
            }
        }
    }

    #[test]
    fn a_yes_at_its_own_mode_ends_it() {
        let at = Instant::now();
        let mut up = Question::about(&tv(0), at).unwrap();
        assert_eq!(up.hears(Answer::Yes, at), [Act::Seen, Act::Close]);
    }

    /// Kept is what somebody saw, and the screen's own is offered once more: seen there, it is kept instead, and not, it is
    /// back at what they saw.
    #[test]
    fn a_yes_at_less_keeps_that_and_offers_its_own_again() {
        let at = Instant::now();
        let half = mode(3840, 2160, 30.0);
        let begun = || {
            let mut up = Question::about(&tv(0), at).unwrap();
            up.hears(Answer::Time, at);
            up.goes_on(&[tv(1)]);
            assert_eq!(up.hears(Answer::Yes, at), [Act::Keep(half.clone())]);
            assert_eq!(up.stage, Stage::Kept);
            up
        };
        assert_eq!(begun().hears(Answer::Done, at), [Act::Seen, Act::Close]);
        assert_eq!(begun().hears(Answer::Time, at), [Act::Seen, Act::Close]);

        let mut seen = begun();
        let own = mode(3840, 2160, 60.0);
        assert_eq!(seen.hears(Answer::Again, at), [Act::Try(own.clone())]);
        seen.goes_on(&[tv(0)]);
        assert_eq!(
            seen.hears(Answer::Yes, at),
            [Act::Keep(own), Act::Seen, Act::Close]
        );

        let mut black = begun();
        black.hears(Answer::Again, at);
        black.goes_on(&[tv(2)]);
        assert_eq!(
            black.hears(Answer::Time, at),
            [Act::Try(half), Act::Seen, Act::Close]
        );
    }

    #[test]
    fn the_question_goes_with_its_screen() {
        let at = Instant::now();
        let mut up = Question::about(&tv(0), at).unwrap();
        assert!(!up.goes_on(&[panel()]));
        let off = Display {
            enabled: false,
            ..tv(0)
        };
        assert!(!up.goes_on(&[off]));
    }

    #[test]
    fn who_is_asked_about_and_where() {
        let none = BTreeSet::new();
        let asked = |displays: &[Display], passed: &BTreeSet<String>, locked| {
            next(displays, passed, locked).map(|one| one.name.clone())
        };
        let name = |displays: &[Display], passed: &BTreeSet<String>| asked(displays, passed, false);
        assert_eq!(name(&[panel(), tv(0)], &none).as_deref(), Some("HDMI-A-1"));
        assert_eq!(name(&[panel()], &none), None);
        assert_eq!(name(&[tv(0)], &["HDMI-A-1".to_string()].into()), None);
        // The only screen, with nothing to go down to: a question would lead nowhere.
        assert_eq!(name(&[tv(2)], &none), None);
        assert_eq!(name(&[panel(), tv(2)], &none).as_deref(), Some("HDMI-A-1"));

        // Behind the lock screen: not where the PIN can be typed at the laptop's own screen, and where it can nowhere else.
        assert_eq!(asked(&[panel(), tv(0)], &none, true), None);
        assert_eq!(asked(&[tv(0)], &none, true).as_deref(), Some("HDMI-A-1"));

        let other = Display {
            name: "DP-1".into(),
            ..tv(0)
        };
        assert_eq!(
            beside(&[other.clone(), tv(0), panel()], "HDMI-A-1"),
            Some("eDP-1")
        );
        assert_eq!(beside(&[other, tv(0)], "HDMI-A-1"), Some("DP-1"));
        assert_eq!(beside(&[tv(0)], "HDMI-A-1"), None);
    }

    #[test]
    fn the_page_is_told_when_there_is_something_to_wait_for() {
        let at = Instant::now();
        let told = |shown| {
            let up = Question::about(&tv(shown), at).unwrap();
            serde_json::to_value(up.told(at)).unwrap()
        };
        assert_eq!(told(0)["leftMs"], 30_000);
        assert_eq!(told(0)["stage"], "asks");
        assert_eq!(told(0)["own"]["refresh"], 60.0);
        assert!(told(2)["leftMs"].is_null());
    }
}
