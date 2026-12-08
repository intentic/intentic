//! A deterministic link for the media socket's rate control (rate.rs), on a virtual clock: frames go out as castd's
//! encode loop sends them (motion at the cap, a keyframe-sized frame of new content, a paint-over burst, a caret), cross
//! a FIFO link of a given capacity and one-way delay that may pause now and then (a relay's spike holding everything
//! behind it, as TCP does), and come back as acks. The controller, the flow gate (`rate::behind`) and the ack-delay
//! estimate are castd's own; only the screen and the link are made up.

use super::*;

/// How a viewer's acks are read: castd's [`AckDelay`], or another to compare it with.
pub(super) trait Estimator {
    fn sent(&mut self, bytes: usize, target_kbps: f64, now: Instant) -> f64;
    fn acked(&mut self, ms: f64, expect_ms: f64, now: Instant);
    fn queue_ms(&self) -> f64;
}

impl Estimator for AckDelay {
    fn sent(&mut self, bytes: usize, target_kbps: f64, now: Instant) -> f64 {
        AckDelay::sent(self, bytes, target_kbps, now)
    }
    fn acked(&mut self, ms: f64, expect_ms: f64, now: Instant) {
        AckDelay::acked(self, ms, expect_ms, now)
    }
    fn queue_ms(&self) -> f64 {
        self.queue_ms
    }
}

#[derive(Clone, Copy)]
pub(super) enum Screen {
    /// A desktop in use, every 4 s: a page of new content (a keyframe's worth), a second of scrolling, the paint-over's
    /// three passes, then a caret blinking.
    Desktop,
    /// Scrolling without end.
    Scroll,
}

pub(super) struct Scene {
    pub seconds: u32,
    pub kbps: f64,
    pub one_way_ms: f64,
    /// Pauses of the link: roughly every `stall_every_ms`, for 100 to 220 ms (0: none).
    pub stall_every_ms: f64,
    pub screen: Screen,
    /// What the encoder puts out on motion, against the cap it is given (openh264 at its QP ceiling puts out more).
    pub overshoot: f64,
    /// The link's capacity from each of these seconds on (kbit/s), after `kbps` from the start.
    pub steps: &'static [(f64, f64)],
}

#[derive(Debug)]
pub(super) struct Report {
    /// The bitrate's mean target after the first 10 s, kbit/s.
    pub target_kbps: f64,
    /// The share of that time it stood under 4 Mbit/s.
    pub low: f64,
    /// Each motion frame's arrival after it was sent, ms, after the first 10 s.
    pub lag_p50: f64,
    pub lag_p95: f64,
    /// Frames the flow gate held back, of those due.
    pub held: f64,
}

const FPS: f64 = 60.0;
/// What a scroll asks of the encoder, kbit/s: past any cap here, so motion presses against it.
const DEMAND_KBPS: f64 = 12_000.0;

/// A small deterministic generator, so a scene is the same run after run.
struct Lcg(u64);
impl Lcg {
    fn next(&mut self) -> f64 {
        self.0 = self
            .0
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (self.0 >> 11) as f64 / (1u64 << 53) as f64
    }
}

struct Out {
    sent: f64,
    bytes: usize,
    expect_ms: f64,
    ack_at: f64,
}

pub(super) fn run(scene: &Scene, est: &mut dyn Estimator) -> Report {
    let t0 = Instant::now();
    let at = |ms: f64| t0 + Duration::from_secs_f64(ms / 1000.0);
    let mut rc = RateCtl::new(30_000.0, 500.0);
    let mut rng = Lcg(7);
    let mut stalls = Vec::new();
    if scene.stall_every_ms > 0.0 {
        let mut s = 0.0;
        loop {
            s += scene.stall_every_ms * (0.5 + rng.next());
            if s > f64::from(scene.seconds) * 1000.0 {
                break;
            }
            stalls.push((s, s + 100.0 + 120.0 * rng.next()));
        }
    }
    let interval = 1000.0 / FPS;
    let rtt = 2.0 * scene.one_way_ms;
    let mut inflight: std::collections::VecDeque<Out> = Default::default();
    let mut link_free = 0.0f64;
    let (mut window_start, mut window_bytes, mut delivered_bps) = (0.0f64, 0usize, 0.0f64);
    let (mut targets, mut lags) = (Vec::new(), Vec::new());
    let (mut due, mut held) = (0u32, 0u32);
    let mut encoded = 0u64;
    let ticks = (f64::from(scene.seconds) * FPS) as u32;
    for tick in 0..ticks {
        let t = f64::from(tick) * interval;
        // The acks that came back by now, in order (the link is FIFO).
        while inflight.front().is_some_and(|f| f.ack_at <= t) {
            let f = inflight.pop_front().unwrap();
            est.acked(f.ack_at - f.sent, f.expect_ms, at(f.ack_at));
            window_bytes += f.bytes;
            if f.ack_at - window_start >= 500.0 {
                let r = window_bytes as f64 * 8.0 / ((f.ack_at - window_start) / 1000.0);
                delivered_bps = if delivered_bps == 0.0 {
                    r
                } else {
                    delivered_bps * 0.6 + r * 0.4
                };
                window_bytes = 0;
                window_start = f.ack_at;
            }
        }
        let (n, age, excess) = inflight.front().map_or((0, 0.0, 0.0), |f| {
            (
                inflight.len(),
                t - f.sent,
                (t - f.sent - f.expect_ms).max(0.0),
            )
        });
        let viewer = Viewer {
            id: 1,
            started: true,
            internal: false,
            last_input: 1,
            delivered_kbps: delivered_bps / 1000.0,
            queue_ms: if n == 0 { 0.0 } else { est.queue_ms() },
            backlog_age_ms: excess,
            rtt_ms: rtt,
            estimate_kbps: None,
        };
        rc.note_encoded(encoded, at(t));
        rc.update_at(Some(&viewer), at(t));
        if t >= 10_000.0 {
            targets.push(rc.target);
        }
        let cap_frame = rc.target * 1000.0 / FPS / 8.0;
        let motion_frame = DEMAND_KBPS.min(rc.target * scene.overshoot) * 1000.0 / FPS / 8.0;
        let phase = t % 4000.0;
        let frame = match scene.screen {
            Screen::Scroll => Some((motion_frame, true, false)),
            Screen::Desktop if phase < interval => Some((cap_frame * 8.0, false, true)),
            Screen::Desktop if phase < 1000.0 => Some((motion_frame, true, false)),
            Screen::Desktop if (1150.0..1150.0 + 3.0 * interval).contains(&phase) => {
                Some((cap_frame * 1.25, false, false))
            }
            Screen::Desktop if phase > 1200.0 && (phase % 200.0) < interval => {
                Some((1_500.0, false, false))
            }
            Screen::Desktop => None,
        };
        let Some((bytes, motion, key)) = frame else {
            continue;
        };
        due += 1;
        if !key && behind(n, age, rtt, interval) {
            held += 1;
            continue;
        }
        let bytes = bytes as usize;
        encoded += bytes as u64;
        let expect_ms = est.sent(bytes, rc.target, at(t));
        let start = (t + scene.one_way_ms).max(link_free);
        let kbps = scene
            .steps
            .iter()
            .rev()
            .find(|(at, _)| at * 1000.0 <= start)
            .map_or(scene.kbps, |s| s.1);
        let mut done = start + bytes as f64 * 8.0 / kbps;
        for &(s, e) in &stalls {
            if s < done && e > start {
                done += e - s.max(start);
            }
        }
        link_free = done;
        if motion && t >= 10_000.0 {
            lags.push(done - t);
        }
        inflight.push_back(Out {
            sent: t,
            bytes,
            expect_ms,
            ack_at: done + 2.0 + scene.one_way_ms,
        });
    }
    lags.sort_by(f64::total_cmp);
    let pct = |p: f64| {
        lags.get(((lags.len().max(1) - 1) as f64 * p) as usize)
            .copied()
            .unwrap_or(0.0)
    };
    let samples = targets.len().max(1) as f64;
    Report {
        target_kbps: targets.iter().sum::<f64>() / samples,
        low: targets.iter().filter(|k| **k < 4_000.0).count() as f64 / samples,
        lag_p50: pct(0.5),
        lag_p95: pct(0.95),
        held: f64::from(held) / f64::from(due.max(1)),
    }
}
