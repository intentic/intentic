use std::time::{Duration, Instant};

use crate::sandbox::fix::chain::{self, WorkSignal};
use crate::util::{bail, Result};

/* `--when-idle` (2026-12-09): a warm move holds its stop until nobody's turn is cut by it. The sandbox's daemon writes
how many turns run into its heartbeat at least every minute (chain.rs WORK_SIGNAL, what sleep.rs reads before a sleep),
so after the warm pass the source reads it every few seconds and stops the moment it says none. While it waits it says
`waiting-idle` (to the daemon and, through the stream, to the target, which keeps the connection from going quiet),
and every ten minutes it sends what changed, so the last pass under stop stays small however long the wait. A sandbox
whose heartbeat says nothing (an older daemon, a stale file) is not waited on: there is nothing to protect that could be
read. Past the cap the move gives up, the sandbox still running and the target told why. */

/// How long a move waits for the sandbox to be idle before it gives up.
pub const CAP: Duration = Duration::from_secs(6 * 60 * 60);
/// How often the heartbeat is read while it says a turn runs.
pub const POLL: Duration = Duration::from_secs(5);
/// How often the wait is said.
pub const TELL_EVERY: Duration = Duration::from_secs(30);
/// How old the last warm pass may grow before the wait sends what changed since.
pub const REFRESH_EVERY: Duration = Duration::from_secs(10 * 60);

/// What the heartbeat says.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reading {
    Idle,
    Busy(u32),
    /// No heartbeat, or one too old to believe.
    Unknown,
}

/// The heartbeat as a reading, against this machine's clock. Pure.
pub fn reading(signal: Option<WorkSignal>, now_ms: u64) -> Reading {
    match signal.and_then(|signal| signal.turns(now_ms)) {
        Some(0) => Reading::Idle,
        Some(turns) => Reading::Busy(turns),
        None => Reading::Unknown,
    }
}

/// The sandbox's heartbeat, read now.
pub fn read(container: &str) -> Reading {
    reading(chain::read_work_signal(container), crate::sandbox::now_ms())
}

/// How the wait ended, when it did not give up.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Waited {
    Idle {
        waited: Duration,
        refreshes: u32,
    },
    /// The heartbeat could not say, so nothing was waited for (or no longer).
    Unknown {
        waited: Duration,
    },
}

/// The wait's limits, so a test runs them in milliseconds.
#[derive(Clone, Copy, Debug)]
pub struct Policy {
    pub cap: Duration,
    pub poll: Duration,
    pub tell_every: Duration,
    pub refresh_every: Duration,
}

pub const POLICY: Policy = Policy {
    cap: CAP,
    poll: POLL,
    tell_every: TELL_EVERY,
    refresh_every: REFRESH_EVERY,
};

/// A clock the wait reads and sleeps on.
pub trait Clock {
    fn elapsed(&self) -> Duration;
    fn sleep(&mut self, how_long: Duration);
}

pub struct RealClock(Instant);

impl RealClock {
    pub fn start() -> RealClock {
        RealClock(Instant::now())
    }
}

impl Clock for RealClock {
    fn elapsed(&self) -> Duration {
        self.0.elapsed()
    }

    fn sleep(&mut self, how_long: Duration) {
        std::thread::sleep(how_long);
    }
}

/// What the wait reads, says and does while it waits.
pub trait Waiter {
    fn read(&mut self) -> Reading;
    /// The wait, said: to the daemon, and to the target through the stream.
    fn tell(&mut self, turns: u32, waited: Duration) -> Result<()>;
    /// Send what changed since the last warm pass.
    fn refresh(&mut self) -> Result<()>;
}

/// Wait until the heartbeat says idle (or cannot say), telling the wait every `tell_every` and refreshing the warm pass
/// every `refresh_every`; give up at the cap with the reason the move fails with.
pub fn wait(policy: Policy, clock: &mut dyn Clock, waiter: &mut dyn Waiter) -> Result<Waited> {
    let start = clock.elapsed();
    let mut last_pass = start;
    let mut told: Option<Duration> = None;
    let mut refreshes = 0;
    // allow(product-polling): the sandbox's daemon writes its heartbeat into a file inside the container and tells
    // nobody; read every few seconds while it says a turn runs, bounded by the cap.
    loop {
        let waited = clock.elapsed().saturating_sub(start);
        let turns = match waiter.read() {
            Reading::Idle => return Ok(Waited::Idle { waited, refreshes }),
            Reading::Unknown => return Ok(Waited::Unknown { waited }),
            Reading::Busy(turns) => turns,
        };
        if waited >= policy.cap {
            bail!(
                "it was still busy ({turns} turn{} running) after waiting {} for it to be idle, so it was left running here.",
                if turns == 1 { "" } else { "s" },
                hours(policy.cap)
            );
        }
        let now = clock.elapsed();
        if told.is_none_or(|at| now.saturating_sub(at) >= policy.tell_every) {
            waiter.tell(turns, waited)?;
            told = Some(now);
        }
        if now.saturating_sub(last_pass) >= policy.refresh_every {
            waiter.refresh()?;
            refreshes += 1;
            last_pass = clock.elapsed();
        }
        clock.sleep(policy.poll);
    }
}

fn hours(span: Duration) -> String {
    let minutes = span.as_secs() / 60;
    if minutes >= 60 && minutes % 60 == 0 {
        let hours = minutes / 60;
        format!("{hours} hour{}", if hours == 1 { "" } else { "s" })
    } else {
        format!("{minutes} minutes")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A clock that moves only when slept on.
    struct Fake(Duration);

    impl Clock for Fake {
        fn elapsed(&self) -> Duration {
            self.0
        }
        fn sleep(&mut self, how_long: Duration) {
            self.0 += how_long;
        }
    }

    /// A wait scripted by three closures.
    struct Script<R, T, F> {
        read: R,
        tell: T,
        refresh: F,
    }

    impl<R, T, F> Waiter for Script<R, T, F>
    where
        R: FnMut() -> Reading,
        T: FnMut(u32, Duration) -> Result<()>,
        F: FnMut() -> Result<()>,
    {
        fn read(&mut self) -> Reading {
            (self.read)()
        }
        fn tell(&mut self, turns: u32, waited: Duration) -> Result<()> {
            (self.tell)(turns, waited)
        }
        fn refresh(&mut self) -> Result<()> {
            (self.refresh)()
        }
    }

    fn run(
        policy: Policy,
        clock: &mut Fake,
        read: impl FnMut() -> Reading,
        tell: impl FnMut(u32, Duration) -> Result<()>,
        refresh: impl FnMut() -> Result<()>,
    ) -> Result<Waited> {
        wait(
            policy,
            clock,
            &mut Script {
                read,
                tell,
                refresh,
            },
        )
    }

    const TEST: Policy = Policy {
        cap: Duration::from_secs(3600),
        poll: Duration::from_secs(5),
        tell_every: Duration::from_secs(30),
        refresh_every: Duration::from_secs(600),
    };

    fn signal(at: u64, live_turns: u32) -> WorkSignal {
        WorkSignal {
            at,
            live_turns,
            ..WorkSignal::default()
        }
    }

    #[test]
    fn the_heartbeat_reads_idle_busy_or_unknown() {
        let now = 10_000_000;
        assert_eq!(reading(Some(signal(now - 1000, 0)), now), Reading::Idle);
        assert_eq!(reading(Some(signal(now - 1000, 2)), now), Reading::Busy(2));
        // A heartbeat a hung daemon left behind says nothing.
        assert_eq!(
            reading(Some(signal(now - 4 * 60_000, 2)), now),
            Reading::Unknown
        );
        assert_eq!(reading(None, now), Reading::Unknown);
    }

    #[test]
    fn an_idle_sandbox_is_not_waited_on() {
        let (mut told, mut refreshed) = (0, 0);
        let waited = run(
            TEST,
            &mut Fake(Duration::ZERO),
            || Reading::Idle,
            |_, _| {
                told += 1;
                Ok(())
            },
            || {
                refreshed += 1;
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(
            waited,
            Waited::Idle {
                waited: Duration::ZERO,
                refreshes: 0
            }
        );
        assert_eq!((told, refreshed), (0, 0));
    }

    #[test]
    fn a_busy_sandbox_is_waited_on_said_and_refreshed_until_it_goes_idle() {
        // Busy for 25 minutes, then idle.
        let mut clock = Fake(Duration::ZERO);
        let mut reads = 0u32;
        let mut told = Vec::new();
        let mut refreshed = 0;
        let waited = {
            let busy_for = Duration::from_secs(25 * 60);
            let read = || {
                reads += 1;
                if Duration::from_secs(5) * (reads - 1) >= busy_for {
                    Reading::Idle
                } else {
                    Reading::Busy(1)
                }
            };
            run(
                TEST,
                &mut clock,
                read,
                |turns, waited| {
                    told.push((turns, waited));
                    Ok(())
                },
                || {
                    refreshed += 1;
                    Ok(())
                },
            )
            .unwrap()
        };
        assert!(
            matches!(waited, Waited::Idle { refreshes: 2, .. }),
            "{waited:?}"
        );
        // Said at once, then every half minute.
        assert_eq!(told[0], (1, Duration::ZERO));
        assert_eq!(told[1].1, Duration::from_secs(30));
        assert_eq!(told.len(), 50);
        assert_eq!(refreshed, 2);
    }

    #[test]
    fn a_heartbeat_that_stops_saying_ends_the_wait() {
        let mut reads = 0;
        let waited = run(
            TEST,
            &mut Fake(Duration::ZERO),
            || {
                reads += 1;
                if reads < 3 {
                    Reading::Busy(1)
                } else {
                    Reading::Unknown
                }
            },
            |_, _| Ok(()),
            || Ok(()),
        )
        .unwrap();
        assert_eq!(
            waited,
            Waited::Unknown {
                waited: Duration::from_secs(10)
            }
        );
    }

    #[test]
    fn a_sandbox_busy_past_the_cap_fails_the_move_with_why() {
        let mut clock = Fake(Duration::ZERO);
        let error = run(
            TEST,
            &mut clock,
            || Reading::Busy(3),
            |_, _| Ok(()),
            || Ok(()),
        )
        .unwrap_err();
        assert!(
            error
                .0
                .contains("still busy (3 turns running) after waiting 1 hour"),
            "{}",
            error.0
        );
        assert_eq!(clock.0, TEST.cap);
        assert_eq!(hours(CAP), "6 hours");
    }

    #[test]
    fn a_failed_refresh_or_tell_fails_the_wait() {
        let error = run(
            Policy {
                refresh_every: Duration::ZERO,
                ..TEST
            },
            &mut Fake(Duration::ZERO),
            || Reading::Busy(1),
            |_, _| Ok(()),
            || Err(crate::util::Fail("the connection broke".into())),
        )
        .unwrap_err();
        assert_eq!(error.0, "the connection broke");
    }
}
