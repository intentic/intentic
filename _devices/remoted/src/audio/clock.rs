//! The clocks an audio packet is stamped with: the computer's monotonic clock in nanoseconds (CLOCK_MONOTONIC on
//! Linux, QueryPerformanceCounter on Windows: what the same computer's other programs read, so a reader holding a
//! stamp from elsewhere on it can line the two up), and wall time once per stream for the hello.

/// The monotonic clock now, in nanoseconds.
#[cfg(unix)]
pub fn mono_ns() -> u64 {
    let mut now = libc::timespec {
        tv_sec: 0,
        tv_nsec: 0,
    };
    // SAFETY: a timespec of our own for the call to fill.
    unsafe { libc::clock_gettime(libc::CLOCK_MONOTONIC, &mut now) };
    now.tv_sec as u64 * 1_000_000_000 + now.tv_nsec as u64
}

/// The monotonic clock now, in nanoseconds.
#[cfg(windows)]
pub fn mono_ns() -> u64 {
    use std::sync::OnceLock;
    use windows::Win32::System::Performance::{QueryPerformanceCounter, QueryPerformanceFrequency};
    static FREQUENCY: OnceLock<u64> = OnceLock::new();
    let frequency = *FREQUENCY.get_or_init(|| {
        let mut f = 0_i64;
        // SAFETY: an i64 of our own for the call to fill; it cannot fail on Windows XP or later.
        let _ = unsafe { QueryPerformanceFrequency(&mut f) };
        f.max(1) as u64
    });
    let mut counter = 0_i64;
    // SAFETY: as above.
    let _ = unsafe { QueryPerformanceCounter(&mut counter) };
    // In u128: ticks times 1e9 overflows a u64 after about 30 minutes at a 10 MHz counter.
    (counter as u128 * 1_000_000_000 / frequency as u128) as u64
}

/// Elsewhere (no capture backend there): nanoseconds since remoted first asked.
#[cfg(not(any(unix, windows)))]
pub fn mono_ns() -> u64 {
    use std::sync::OnceLock;
    use std::time::Instant;
    static START: OnceLock<Instant> = OnceLock::new();
    START.get_or_init(Instant::now).elapsed().as_nanos() as u64
}

/// Wall time now, in milliseconds since the epoch.
pub fn wall_ms() -> u64 {
    crate::token::now_ms()
}

/// Turns the moment each 20 ms frame finished arriving into the moment its first sample was captured, steadily. A
/// frame read late (sound the source had buffered, read in a burst after a stall in reading) is placed where the
/// timeline says it belongs, not where the read returned. The timeline is set again from the clock only when a frame
/// could not have been held that long (later than the source's backlog plus [`Stamper::LATE_NS`]: the source dropped
/// its oldest sound, and that much is reported lost), or when it is earlier than [`Stamper::EARLY_NS`] ahead of the
/// timeline (sound cannot arrive before it was captured, so the timeline ran fast).
///
/// (2026-12-02) It used to take any frame 60 ms late for sound skipped and the burst after it for a fast timeline, so a
/// stall the source had buffered stamped every frame of the burst within a millisecond of the others, and a stall it
/// had not was dropped without a word. The end-to-end run over netd showed the second: a phrase's first words gone from
/// the transcript with no gap in it.
#[derive(Debug)]
pub struct Stamper {
    next: Option<u64>,
    backlog_ns: u64,
}

/// A frame's capture time, and how much sound the source dropped just before it (zero but after a stall longer than
/// its backlog).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Stamp {
    pub at: u64,
    pub lost_ns: u64,
}

impl Stamper {
    pub const LATE_NS: u64 = 60_000_000;
    pub const EARLY_NS: u64 = 10_000_000;

    /// A timeline for a source that holds up to `backlog_ns` of sound while nobody reads it
    /// (`AudioSource::backlog_ns`).
    pub fn new(backlog_ns: u64) -> Stamper {
        Stamper {
            next: None,
            backlog_ns,
        }
    }

    /// The capture time of a frame of `frame_ns` whose last sample arrived at `arrived_ns`.
    pub fn stamp(&mut self, arrived_ns: u64, frame_ns: u64) -> Stamp {
        let measured = arrived_ns.saturating_sub(frame_ns);
        let stamp = match self.next {
            None => Stamp {
                at: measured,
                lost_ns: 0,
            },
            // Ahead of the clock: the timeline ran fast.
            Some(expected) if expected > measured + Self::EARLY_NS => Stamp {
                at: measured,
                lost_ns: 0,
            },
            // Later than the source could have held it: it dropped its oldest, and what it hands over now is the
            // newest it kept, which began a backlog before this frame ended.
            Some(expected) if measured > expected + self.backlog_ns + Self::LATE_NS => {
                let at = measured - self.backlog_ns;
                Stamp {
                    at,
                    lost_ns: at - expected,
                }
            }
            Some(expected) => Stamp {
                at: expected,
                lost_ns: 0,
            },
        };
        self.next = Some(stamp.at + frame_ns);
        stamp
    }

    /// The source closed (a pause, a reopen): the next frame starts a timeline of its own.
    pub fn reset(&mut self) {
        self.next = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MS: u64 = 1_000_000;

    #[test]
    fn the_monotonic_clock_moves_forward() {
        let a = mono_ns();
        std::thread::sleep(std::time::Duration::from_millis(2));
        assert!(mono_ns() >= a + MS);
    }

    #[test]
    fn frames_read_in_a_burst_keep_the_timeline_and_a_skip_or_a_fast_timeline_sets_it_again() {
        let at = |stamp: Stamp| stamp.at;
        let mut stamper = Stamper::new(60 * MS);
        // The first frame finished at 1 s: its first sample was 20 ms before.
        assert_eq!(at(stamper.stamp(1_000 * MS, 20 * MS)), 980 * MS);
        // Three frames the source held while nobody read, read at once 45 ms on: one after the other.
        assert_eq!(at(stamper.stamp(1_065 * MS, 20 * MS)), 1_000 * MS);
        assert_eq!(at(stamper.stamp(1_065 * MS, 20 * MS)), 1_020 * MS);
        assert_eq!(at(stamper.stamp(1_066 * MS, 20 * MS)), 1_040 * MS);
        assert_eq!(at(stamper.stamp(1_081 * MS, 20 * MS)), 1_060 * MS);
        // Half a second with nothing read, past what a 60 ms source holds: the newest 60 ms it kept, the rest lost.
        assert_eq!(
            stamper.stamp(1_600 * MS, 20 * MS),
            Stamp {
                at: 1_520 * MS,
                lost_ns: 440 * MS
            }
        );
        // A frame 15 ms ahead of the timeline: the timeline ran fast.
        assert_eq!(at(stamper.stamp(1_545 * MS, 20 * MS)), 1_525 * MS);
        stamper.reset();
        assert_eq!(at(stamper.stamp(1_700 * MS, 20 * MS)), 1_680 * MS);
    }

    #[test]
    fn a_stall_the_source_held_is_read_back_in_order_and_loses_nothing() {
        // The end-to-end run's case: a 2 s backlog, the capture thread descheduled for 400 ms mid-phrase.
        let mut stamper = Stamper::new(2_000 * MS);
        assert_eq!(stamper.stamp(1_000 * MS, 20 * MS).at, 980 * MS);
        assert_eq!(stamper.stamp(1_020 * MS, 20 * MS).at, 1_000 * MS);
        // Nothing read until 1.42 s, then the twenty held frames in a burst: each where it was captured.
        for n in 0..20_u64 {
            assert_eq!(
                stamper.stamp(1_420 * MS + n * 100_000, 20 * MS),
                Stamp {
                    at: 1_020 * MS + n * 20 * MS,
                    lost_ns: 0
                }
            );
        }
        // And on in real time after.
        assert_eq!(stamper.stamp(1_440 * MS, 20 * MS).at, 1_420 * MS);
        // Three seconds unread is more than it holds: one second lost, the newest two read.
        let after = stamper.stamp(4_440 * MS, 20 * MS);
        assert_eq!(after.at, 2_420 * MS);
        assert_eq!(after.lost_ns, 980 * MS);
    }
}
