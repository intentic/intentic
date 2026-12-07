//! THE APP'S OWN STATE MOVING, for a thread that waits on it rather than looking again every few seconds (2026-12-07).
//!
//! What such a thread waits for is something this app makes true itself: a run starting or ending (scripts.rs), a turn
//! of an agent (host_agents.rs), a project change (project.rs), the PC setup's or the image download's state
//! (onboarding.rs), who is signed in (state.rs). Whoever changes one of those says so ([`said`]); a waiter blocks until
//! something is said or its own deadline comes, then looks again at what it waits for. One bell for all of them, since
//! each is rare and a waiter that wakes for somebody else's change only looks once more.

use std::sync::{Condvar, Mutex, PoisonError};
use std::time::{Duration, Instant};

/// How many changes have been said, and the bell rung on each.
static SAID: Mutex<u64> = Mutex::new(0);
static BELL: Condvar = Condvar::new();

/// Something a waiter may be waiting for has changed.
pub fn said() {
    let mut said = SAID.lock().unwrap_or_else(PoisonError::into_inner);
    *said = said.wrapping_add(1);
    BELL.notify_all();
}

/// The changes said so far: taken BEFORE looking at the state waited for, so a change made between the look and the
/// wait is not slept through ([`wait_past`] returns at once for it).
pub fn seen() -> u64 {
    *SAID.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Block until something is said after `seen`, or `limit` passes (`None`: no limit). Answers whether something was.
pub fn wait_past(seen: u64, limit: Option<Duration>) -> bool {
    let held = SAID.lock().unwrap_or_else(PoisonError::into_inner);
    match limit {
        None => {
            let _held = BELL
                .wait_while(held, |said| *said == seen)
                .unwrap_or_else(PoisonError::into_inner);
            true
        }
        Some(limit) => {
            let (_held, waited) = BELL
                .wait_timeout_while(held, limit, |said| *said == seen)
                .unwrap_or_else(PoisonError::into_inner);
            !waited.timed_out()
        }
    }
}

/// Block while `going` holds, for `limit` at most (`Duration::MAX`: for as long as it takes). Answers whether it still
/// holds (the limit ran out first).
pub fn wait_while(mut going: impl FnMut() -> bool, limit: Duration) -> bool {
    let until = Instant::now().checked_add(limit);
    loop {
        let seen = seen();
        if !going() {
            return false;
        }
        let left = until.map(|until| until.saturating_duration_since(Instant::now()));
        if left.is_some_and(|left| left.is_zero()) {
            return true;
        }
        wait_past(seen, left);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;

    #[test]
    fn a_wait_ends_when_the_thing_waited_for_is_said_to_have_changed() {
        let done = Arc::new(AtomicBool::new(false));
        let maker = Arc::clone(&done);
        let making = std::thread::spawn(move || {
            maker.store(true, Ordering::SeqCst);
            said();
        });
        // A minute would fail the test long before it ran out: the change, not the limit, ends the wait.
        let still = wait_while(|| !done.load(Ordering::SeqCst), Duration::from_secs(60));
        making.join().unwrap();
        assert!(!still);
    }

    #[test]
    fn a_change_said_between_the_look_and_the_wait_is_not_slept_through() {
        let before = seen();
        said();
        assert!(wait_past(before, Some(Duration::from_secs(60))));
    }

    #[test]
    fn a_wait_with_no_limit_does_not_overflow_its_deadline() {
        assert!(!wait_while(|| false, Duration::MAX));
    }

    #[test]
    fn a_wait_for_something_never_said_ends_at_its_limit() {
        assert!(wait_while(|| true, Duration::from_millis(1)));
    }
}
