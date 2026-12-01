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
/// timeline says it belongs, not where the read returned; the timeline is set again from the clock when a frame is
/// later than [`Stamper::LATE_NS`] behind it (sound was skipped) or earlier than [`Stamper::EARLY_NS`] ahead of it
/// (sound cannot arrive before it was captured, so the timeline ran fast).
#[derive(Debug, Default)]
pub struct Stamper {
    next: Option<u64>,
}

impl Stamper {
    pub const LATE_NS: u64 = 60_000_000;
    pub const EARLY_NS: u64 = 10_000_000;

    /// The capture time of a frame of `frame_ns` whose last sample arrived at `arrived_ns`.
    pub fn stamp(&mut self, arrived_ns: u64, frame_ns: u64) -> u64 {
        let measured = arrived_ns.saturating_sub(frame_ns);
        let at = match self.next {
            Some(expected)
                if measured + Self::EARLY_NS >= expected
                    && measured <= expected + Self::LATE_NS =>
            {
                expected
            }
            _ => measured,
        };
        self.next = Some(at + frame_ns);
        at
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
        let mut stamper = Stamper::default();
        // The first frame finished at 1 s: its first sample was 20 ms before.
        assert_eq!(stamper.stamp(1_000 * MS, 20 * MS), 980 * MS);
        // Three frames the source held while nobody read, read at once 45 ms on: one after the other.
        assert_eq!(stamper.stamp(1_065 * MS, 20 * MS), 1_000 * MS);
        assert_eq!(stamper.stamp(1_065 * MS, 20 * MS), 1_020 * MS);
        assert_eq!(stamper.stamp(1_066 * MS, 20 * MS), 1_040 * MS);
        assert_eq!(stamper.stamp(1_081 * MS, 20 * MS), 1_060 * MS);
        // Half a second with nothing read is sound skipped: the clock again.
        assert_eq!(stamper.stamp(1_600 * MS, 20 * MS), 1_580 * MS);
        // A frame 15 ms ahead of the timeline: the timeline ran fast.
        assert_eq!(stamper.stamp(1_605 * MS, 20 * MS), 1_585 * MS);
        stamper.reset();
        assert_eq!(stamper.stamp(1_700 * MS, 20 * MS), 1_680 * MS);
    }
}
