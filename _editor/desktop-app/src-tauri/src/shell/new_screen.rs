/* A SCREEN JUST PLUGGED IN (2027-01-01). Nothing on this side knows whether there is a picture on it: the cable, an adapter, a
 * dock or its own port may not carry what it is sent, and sway shows its desktop on a black screen all the same. Many a screen
 * on HDMI can be asked itself, which ic does (`asked` and then no `unseen` in `ic os display list`, _hosts/ic/src/os/display).
 * For the others the person is asked, once for each screen, which ic keeps.
 *
 * There is one question. It stands on a screen somebody has seen a picture on, in a corner, and waits: a no shows a slower
 * picture and asks again, as far down as the screen goes, and without an answer everything stays as it came. Until 2027-01-01 it
 * stood on both screens at once and turned the new one down every half a minute, which whoever had a picture had to fend off.
 *
 * Where no other screen is known to have a picture it stands on the new one. Nobody can say no there, so there nobody's answer
 * is one: somebody in front of a black screen only has to wait. None of it is kept until there is a yes. With none at all it is
 * back at the mode it came with, and is asked about again when it is plugged in the next time.
 *
 * A yes at less than the screen's own mode keeps that one, and the card offers the own one again: whoever came late saw the
 * steps of somebody who was not there.
 *
 * Behind the lock screen nobody can answer. The steps go on there only where no other screen is known to have a picture, since
 * that is how somebody gets to see where the PIN goes. Once it was typed the question waits anew.
 *
 * A thread of its own hears of outputs (places.rs) and of the card's buttons, and has ic do what follows. */

use std::collections::{BTreeMap, BTreeSet};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::sync::{Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

use super::cards::{self, Spot};
use crate::os_settings::{self, Display, Mode};
use crate::windows::bounds::card_gutter;
use crate::windows::close::as_card;

/// How long each picture waits for an answer on the screen it is about. A TV takes some seconds to show a new one, and somebody
/// some more to read it.
const WAITS: Duration = Duration::from_secs(30);
/// How long the question waits on another screen, and how long the card says that nothing helped.
const STAYS: Duration = Duration::from_secs(180);
/// How long a screen has to say itself that it gets its picture: what ic tries meanwhile (link.blood) takes half a minute.
const TELLS: Duration = Duration::from_secs(45);
/// An output is many pieces of news at once, and a dock's screens come one after the other.
const SETTLES: Duration = Duration::from_millis(1500);
/// How often it is looked whether the lock screen has gone, while there is something to ask.
const LOOKS: Duration = Duration::from_secs(1);

const LABEL: &str = "new-screen";
/// The window's title, which sway knows it by (places.rs `rules` has it not take the keyboard).
const TITLE: &str = "New screen";

/// The card, whatever it says.
const CARD: (f64, f64) = (400.0, 168.0);

/// What the card's page hears on.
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
    /// It stands on the screen it is about.
    there: bool,
    ends: Instant,
}

/// How long a picture waits for an answer.
fn waits(there: bool) -> Duration {
    if there {
        WAITS
    } else {
        STAYS
    }
}

impl Question {
    fn about(display: &Display, there: bool, at: Instant) -> Option<Self> {
        let now = display.current.clone()?;
        Some(Self {
            display: display.clone(),
            own: now.clone(),
            kept: now.clone(),
            now,
            seen: false,
            stage: Stage::Asks,
            there,
            ends: at + waits(there),
        })
    }

    /// Takes in how the screen is shown now, which the watch over HDMI changes as well. False when there is nothing to ask any
    /// more: it is gone, or said itself that it gets its picture before anybody answered.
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
        if self.stage == Stage::Asks && same(&self.now, &self.own) && display.unseen != Some(true) {
            return false;
        }
        self.now = now.clone();
        self.display = display.clone();
        true
    }

    /// Takes in which screen it is to stand on, once the others have changed. Whether that is another than before.
    fn stands(&mut self, there: bool, at: Instant) -> bool {
        if self.there == there {
            return false;
        }
        self.there = there;
        self.ends = at + waits(there);
        true
    }

    fn shows(&mut self, mode: &Mode, at: Instant) -> Act {
        self.now = mode.clone();
        self.ends = at + waits(self.there);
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
                self.ends = at + waits(self.there);
                acts
            }
            // Somebody who has a picture on both may never look at the card.
            (Stage::Asks, Answer::Time) if !self.there => {
                let acts = self.back_to_kept(at);
                self.closes(acts)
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
                self.ends = at + STAYS;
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

/// What the card's page draws: the words are its own.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Told {
    screen: Display,
    stage: Stage,
    own: Mode,
    /// It stands on the screen it is about.
    there: bool,
    /// Until a slower picture, where one comes by itself.
    left_ms: Option<u64>,
}

impl Question {
    fn told(&self, at: Instant) -> Told {
        let steps = self.there && self.stage == Stage::Asks && self.display.safer.is_some();
        let left = self.ends.saturating_duration_since(at).as_millis();
        Told {
            screen: self.display.clone(),
            stage: self.stage,
            own: self.own.clone(),
            there: self.there,
            left_ms: steps.then(|| u64::try_from(left).unwrap_or(u64::MAX)),
        }
    }
}

/// It is in use, and somebody has yet to say there is a picture on it.
fn is_unseen(one: &Display) -> bool {
    one.enabled && one.current.is_some() && one.unseen == Some(true)
}

/// The screen to ask about: one nobody saw a picture on, not one of `passed` (asked about since it was plugged in, or still to
/// say it itself), and with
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

/// The screen the question about `name` stands on: another one somebody has seen a picture on, else that one itself. Pure.
fn stand<'a>(displays: &'a [Display], name: &str) -> Option<&'a Display> {
    let on = || displays.iter().filter(|one| one.enabled);
    on().find(|one| one.name != name && one.unseen != Some(true))
        .or_else(|| on().find(|one| one.name == name))
}

/// The screens that may still say themselves that they get their picture. Each has its time for that, from when it was first
/// heard of in `since`. Pure but for that.
fn telling(
    displays: &[Display],
    since: &mut BTreeMap<String, Instant>,
    at: Instant,
) -> BTreeSet<String> {
    let asked = |one: &&Display| is_unseen(one) && one.asked == Some(true);
    since.retain(|name, _| displays.iter().any(|one| one.enabled && one.name == *name));
    displays
        .iter()
        .filter(asked)
        .map(|one| one.name.clone())
        .filter(|name| at < *since.entry(name.clone()).or_insert(at) + TELLS)
        .collect()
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
    let mut since = BTreeMap::new();
    // Whether a screen may still say itself that it gets its picture, which no news comes of.
    let mut tells = false;
    let mut question: Option<Question> = None;
    let mut locked = is_locked();
    // A screen is still to be asked about behind the lock screen.
    let mut waits = false;
    // allow(product-polling): blocks on what is heard; the sleep lets one output's news all come. The lock screen tells nobody
    // that it goes, and ic nobody what a screen said, which is looked at only while there is something to ask.
    loop {
        let heard = match &question {
            Some(up) => {
                from.recv_timeout(up.ends.saturating_duration_since(Instant::now()).min(LOOKS))
            }
            None if waits || tells => from.recv_timeout(LOOKS),
            None => from.recv().map_err(|_| RecvTimeoutError::Disconnected),
        };
        let was_locked = std::mem::replace(&mut locked, is_locked());
        if was_locked && !locked {
            passed.clear();
            if let Some(up) = &mut question {
                up.ends = Instant::now() + self::waits(up.there);
            }
        } else if matches!(heard, Err(RecvTimeoutError::Timeout))
            && !tells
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
                tells = false;
                continue;
            }
        };
        passed.retain(|name| displays.iter().any(|one| one.enabled && one.name == *name));
        if let Some(up) = &mut question {
            let mut acts = Vec::new();
            let there = stand(&displays, &up.display.name);
            if !up.goes_on(&displays) {
                acts.push(Act::Close);
            } else if up.stands(
                there.is_none_or(|one| one.name == up.display.name),
                Instant::now(),
            ) {
                if let Some(screen) = there {
                    cards::goes(TITLE, CARD, screen, spot(up.there));
                }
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
            let telling = telling(&displays, &mut since, Instant::now());
            tells = !telling.is_empty();
            let not: BTreeSet<String> = passed.union(&telling).cloned().collect();
            if let Some(display) = next(&displays, &not, locked) {
                let screen = stand(&displays, &display.name).unwrap_or(display);
                question = Question::about(display, screen.name == display.name, Instant::now());
                if let Some(up) = &question {
                    tell(app, up);
                    open(app, screen, spot(up.there));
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

/* THE CARD. */

fn spot(there: bool) -> Spot {
    if there {
        Spot::Middle
    } else {
        Spot::TopRight
    }
}

fn tell(app: &AppHandle, question: &Question) {
    let told = question.told(Instant::now());
    *UP.lock().unwrap_or_else(PoisonError::into_inner) = Some(question.clone());
    let _ = app.emit_to(LABEL, EVENT, &told);
}

fn open(app: &AppHandle, screen: &Display, spot: Spot) {
    cards::stands(TITLE, CARD, screen, spot);
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if handle.get_webview_window(LABEL).is_some() {
            return;
        }
        if let Err(error) = build(&handle) {
            eprintln!("intentic: a new screen could not be asked about: {error}");
        }
    });
}

fn close(app: &AppHandle) {
    *UP.lock().unwrap_or_else(PoisonError::into_inner) = None;
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(window) = handle.get_webview_window(LABEL) {
            let _ = window.destroy();
        }
    });
}

fn build(app: &AppHandle) -> tauri::Result<()> {
    let room = 2.0 * card_gutter();
    let builder = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html".into()))
        .title(TITLE)
        .inner_size(CARD.0 + room, CARD.1 + room)
        .focused(false)
        .initialization_script("window.__INTENTIC_NEW_SCREEN__ = true;");
    as_card(builder, app).build()?;
    Ok(())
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
            asked: None,
            safer: steps.get(shown + 1).cloned(),
            place: None,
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
            let mut up = Question::about(&tv(0), true, at).unwrap();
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

    /// On another screen nobody's answer changes nothing, and a no does what it does on the screen itself.
    #[test]
    fn a_question_nobody_looks_at_leaves_the_picture_alone() {
        let at = Instant::now();
        let mut up = Question::about(&tv(0), false, at).unwrap();
        assert_eq!(up.ends, at + STAYS);
        assert!(up.told(at).left_ms.is_none());
        assert_eq!(up.clone().hears(Answer::Time, at), [Act::Close]);
        assert_eq!(up.hears(Answer::No, at), [Act::Try(mode(3840, 2160, 30.0))]);
        assert!(up.goes_on(&[panel(), tv(1)]));
        // Left after a no, it is back at what it came with.
        assert_eq!(
            up.hears(Answer::Time, at),
            [Act::Try(mode(3840, 2160, 60.0)), Act::Close]
        );
    }

    #[test]
    fn a_screen_that_says_it_has_its_picture_ends_the_question_until_somebody_answered() {
        let at = Instant::now();
        let told = |shown| Display {
            unseen: None,
            ..tv(shown)
        };
        let mut up = Question::about(&tv(0), false, at).unwrap();
        assert!(!up.clone().goes_on(&[panel(), told(0)]));
        // It gets its signal and shows something else: whoever said no knows better.
        up.hears(Answer::No, at);
        assert!(up.goes_on(&[panel(), told(1)]));
    }

    #[test]
    fn a_question_moves_when_the_other_screen_goes_and_waits_anew() {
        let at = Instant::now();
        let mut up = Question::about(&tv(0), false, at).unwrap();
        assert!(!up.stands(false, at));
        assert!(up.stands(true, at));
        assert_eq!(up.ends, at + WAITS);
        assert!(up.told(at).there && up.told(at).left_ms.is_some());
    }

    #[test]
    fn a_screen_has_its_time_to_say_it_itself() {
        let at = Instant::now();
        let asked = Display {
            asked: Some(true),
            ..tv(0)
        };
        let mut since = BTreeMap::new();
        let mut waits = |displays: &[Display], after| telling(displays, &mut since, at + after);
        assert_eq!(
            waits(&[panel(), asked.clone()], Duration::ZERO),
            ["HDMI-A-1".to_string()].into()
        );
        assert!(!waits(std::slice::from_ref(&asked), TELLS - LOOKS).is_empty());
        assert!(waits(std::slice::from_ref(&asked), TELLS).is_empty());
        assert!(waits(&[tv(0)], Duration::ZERO).is_empty());
        // Plugged in again, it has the whole time again.
        assert!(waits(&[panel()], TELLS).is_empty());
        assert!(!waits(&[asked], TELLS + TELLS / 2).is_empty());
    }

    #[test]
    fn a_yes_at_its_own_mode_ends_it() {
        let at = Instant::now();
        let mut up = Question::about(&tv(0), true, at).unwrap();
        assert_eq!(up.hears(Answer::Yes, at), [Act::Seen, Act::Close]);
    }

    /// Kept is what somebody saw, and the screen's own is offered once more: seen there, it is kept instead, and not, it is
    /// back at what they saw.
    #[test]
    fn a_yes_at_less_keeps_that_and_offers_its_own_again() {
        let at = Instant::now();
        let half = mode(3840, 2160, 30.0);
        let begun = || {
            let mut up = Question::about(&tv(0), true, at).unwrap();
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
        let mut up = Question::about(&tv(0), true, at).unwrap();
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
        let on = |displays: &[Display]| stand(displays, "HDMI-A-1").map(|one| one.name.clone());
        assert_eq!(
            on(&[other.clone(), tv(0), panel()]).as_deref(),
            Some("eDP-1")
        );
        // Nobody has seen a picture on the other one either.
        assert_eq!(on(&[other, tv(0)]).as_deref(), Some("HDMI-A-1"));
        assert_eq!(on(&[tv(0)]).as_deref(), Some("HDMI-A-1"));
        let closed = Display {
            enabled: false,
            ..panel()
        };
        assert_eq!(on(&[closed, tv(0)]).as_deref(), Some("HDMI-A-1"));
    }

    #[test]
    fn the_page_is_told_when_there_is_something_to_wait_for() {
        let at = Instant::now();
        let told = |shown| {
            let up = Question::about(&tv(shown), true, at).unwrap();
            serde_json::to_value(up.told(at)).unwrap()
        };
        assert_eq!(told(0)["leftMs"], 30_000);
        assert_eq!(told(0)["stage"], "asks");
        assert_eq!(told(0)["own"]["refresh"], 60.0);
        assert!(told(2)["leftMs"].is_null());
    }
}
