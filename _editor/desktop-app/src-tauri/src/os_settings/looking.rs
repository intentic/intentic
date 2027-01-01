//! LOOKING FOR WHAT IS NEAR, for as long as a page asks and no longer: one `ic os … --follow` runs under every page that
//! does, says a list whenever it has another, and ends when nobody has asked for a moment. An ask answers when the list is
//! not the one the page has, and the page asks again.

use std::process::{ChildStdin, Command};
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use super::talk::Talk;
use super::Answer;

/// How long an ask for a list that does not change waits before it is answered with the same.
const LOOK_TURN: Duration = Duration::from_secs(20);
/// How long after the last ask the looking ends.
const LOOK_IDLE: Duration = Duration::from_secs(3);

/// What is near, and which list this is, for the page to ask for a later one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Near<T> {
    pub turn: u32,
    pub list: Option<T>,
    /// False once ic has looked for as long as it does: a person can look again.
    pub looking: bool,
}

/// The looking under way, for every page that asks.
struct Look<T> {
    /// Grows by one with every list and every end, through every looking there ever was.
    turn: u32,
    list: Option<T>,
    running: bool,
    failed: Option<String>,
    /// How many ask right now, and when the last one was answered.
    asking: u32,
    answered: Option<Instant>,
    /// A page said that it is done.
    done: bool,
    /// ic has ended, and what came of it is about to be told.
    ended: bool,
}

pub struct Looking<T> {
    /// The verb, as its errors name it.
    what: &'static str,
    look: Mutex<Look<T>>,
    moved: Condvar,
}

impl<T: Answer + Clone + Send + 'static> Looking<T> {
    pub const fn new(what: &'static str) -> Looking<T> {
        Looking {
            what,
            look: Mutex::new(Look {
                turn: 0,
                list: None,
                running: false,
                failed: None,
                asking: 0,
                answered: None,
                done: false,
                ended: false,
            }),
            moved: Condvar::new(),
        }
    }

    fn held(&self) -> MutexGuard<'_, Look<T>> {
        self.look.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn tells(&self, change: impl FnOnce(&mut Look<T>)) {
        let mut look = self.held();
        change(&mut look);
        look.turn += 1;
        self.moved.notify_all();
    }

    /// Follows ic until it ends, or nobody has asked for `idle`. BLOCKING.
    fn follow(&self, command: Result<Command, String>, idle: Duration) {
        let ended = command.and_then(Talk::start).and_then(|(mut talk, lines)| {
            let hand = talk.hand.take();
            std::thread::scope(|scope| {
                scope.spawn(|| self.hold(hand, idle));
                for line in lines {
                    if let Some(list) = super::answer::<T>(&line) {
                        self.tells(|look| look.list = Some(list));
                    }
                }
                let ended = talk.end(self.what);
                self.held().ended = true;
                self.moved.notify_all();
                ended
            })
        });
        self.tells(|look| {
            look.running = false;
            look.done = false;
            look.ended = false;
            look.failed = ended.err();
        });
    }

    /// Holds ic's standard input open while somebody looks, which is what it goes on for.
    fn hold(&self, hand: Option<ChildStdin>, idle: Duration) {
        let mut look = self.held();
        while !look.ended && !look.done {
            let left = match look.answered {
                Some(at) if look.asking == 0 => idle.saturating_sub(at.elapsed()),
                _ => idle,
            };
            if left.is_zero() {
                break;
            }
            look = self
                .moved
                .wait_timeout(look, left)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
        drop(look);
        drop(hand);
    }

    /// The list, once it is not the one of turn `seen`, or as it was after a while. BLOCKING.
    pub fn ask(
        &'static self,
        seen: Option<u32>,
        command: impl FnOnce() -> Result<Command, String>,
    ) -> Result<Near<T>, String> {
        self.ask_for(seen, LOOK_TURN, command)
    }

    fn ask_for(
        &'static self,
        seen: Option<u32>,
        turn: Duration,
        command: impl FnOnce() -> Result<Command, String>,
    ) -> Result<Near<T>, String> {
        let (mut look, _) = self
            .moved
            .wait_timeout_while(self.held(), turn, |look| look.done && seen.is_none())
            .unwrap_or_else(PoisonError::into_inner);
        // A page's first ask starts the looking, unless another page's is under way; a later ask only follows.
        if !look.running && seen.is_none() {
            look.running = true;
            look.answered = None;
            look.failed = None;
            look.list = None;
            let command = command();
            std::thread::spawn(move || self.follow(command, LOOK_IDLE));
        }
        look.asking += 1;
        let (mut look, _) = self
            .moved
            .wait_timeout_while(look, turn, |look| {
                if seen.is_none() {
                    look.running && look.list.is_none()
                } else {
                    look.running && seen == Some(look.turn)
                }
            })
            .unwrap_or_else(PoisonError::into_inner);
        look.asking -= 1;
        look.answered = Some(Instant::now());
        match (&look.failed, look.running) {
            (Some(why), false) => Err(why.clone()),
            (_, running) => Ok(Near {
                turn: look.turn,
                list: look.list.clone(),
                looking: running,
            }),
        }
    }

    pub fn stop(&self) {
        let mut look = self.held();
        if look.running {
            look.done = true;
            self.moved.notify_all();
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::super::bluetooth::Bluetooth;
    use super::*;

    const LIST: &str = r#"{"adapter":true,"enabled":true,"devices":[{"address":"AC:DE:48:00:11:23","name":"Keychron K3","kind":"keyboard","paired":false,"connected":false,"battery":null}]}"#;

    fn sh(script: &str) -> Result<Command, String> {
        let mut command = Command::new("sh");
        command.args(["-c", script]);
        Ok(command)
    }

    /// One looking under every ask: the list at once, then only a later one, and its end when it is said to be enough.
    #[test]
    fn looking_lasts_as_long_as_somebody_asks() {
        static LOOKING: Looking<Bluetooth> = Looking::new("ic os bluetooth scan");
        let quick = Duration::from_millis(200);
        let script = format!("echo '{LIST}'; read x; echo '{LIST}'; read y; exit 0");
        let first = LOOKING
            .ask_for(None, Duration::from_secs(10), || sh(&script))
            .unwrap();
        assert!(first.looking);
        assert_eq!(first.list.unwrap().devices.len(), 1);
        // Nothing new: the same turn, after the wait.
        let same = LOOKING
            .ask_for(Some(first.turn), quick, || unreachable!())
            .unwrap();
        assert_eq!(same.turn, first.turn);
        LOOKING.stop();
        // The end is told, with whatever ic said last.
        let mut last = same;
        while last.looking {
            last = LOOKING
                .ask_for(Some(last.turn), Duration::from_secs(10), || unreachable!())
                .unwrap();
        }
        assert!(last.turn > first.turn);
        // One nobody asks for again ends by itself.
        let again = LOOKING
            .ask_for(None, Duration::from_secs(10), || sh(&script))
            .unwrap();
        assert!(again.looking);
        std::thread::sleep(LOOK_IDLE + Duration::from_secs(2));
        assert!(
            !LOOKING
                .ask_for(Some(again.turn), quick, || unreachable!())
                .unwrap()
                .looking
        );
    }

    #[test]
    fn looking_that_fails_says_why() {
        static LOOKING: Looking<Bluetooth> = Looking::new("ic os bluetooth scan");
        let why = LOOKING.ask_for(None, Duration::from_secs(10), || {
            sh("echo 'Bluetooth is off (ic os bluetooth on).' >&2; exit 1")
        });
        assert_eq!(why, Err("Bluetooth is off (ic os bluetooth on).".into()));
    }
}
