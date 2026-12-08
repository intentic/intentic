//! Bitrate and flow control over viewers' acks. One encoder serves every viewer, so one viewer's link sets the bitrate:
//! the one driving the window (the latest to send input), else the fastest. voxl took the slowest (`rate.min(r)` over
//! every viewer), which let a phone on a train blur the picture for the person typing. A viewer that cannot keep up
//! with the steering one is skipped (`lagging`): it gets no frames until what it has drains, then a keyframe.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

/// How far back the standing queue looks: the least excess delay of the acks in this span (or of the last
/// [`STANDING_SAMPLES`], whichever reaches further back) is the queue. A queue our own sending built holds every ack up
/// for as long as it stands; a path's own spike (a relay's scheduler, Wi-Fi retrying) holds up only those it catches.
const STANDING_SPAN: Duration = Duration::from_millis(250);
const STANDING_SAMPLES: usize = 3;
/// How long a base (the least delay seen) stands before a new one is taken, so a path that got longer is learnt.
const BASE_FOR: Duration = Duration::from_secs(10);
/// How much faster than the target (or what is being sent) the virtual link drains what was sent before
/// ([`AckDelay::sent`]).
const DRAIN: f64 = 1.25;
/// The windows what is being sent is counted over.
const SENT_WINDOW: Duration = Duration::from_millis(250);

/// A viewer's send-to-ack delays on the media socket, read as how full its link is.
///
/// An ack's delay is the round trip, the frame's own time on the wire and whatever queue stood before it. Only the
/// queue says the bitrate is too high, so the rest is taken off: the round trip is the least delay seen lately (the
/// base, taken from the delays as they came), and the frame's own time is what a link carrying the bitrate's target
/// would take with it, the frames sent before it still crossing included (a virtual link, [`AckDelay::sent`]), which is
/// never queue however far it overestimates a faster link; it carries what the encoder puts out instead when that is
/// more. Before (2026-12-08) the excess over the base alone was the queue, smoothed: a keyframe or a paint-over burst,
/// each several frames' worth of bits on purpose, read as congestion and cut the bitrate, as did every spike of a
/// relayed path (a remote screen over the sandbox's Cloudflare tunnel: 47 to 110 ms with spikes to 270, measured from
/// omen), so the picture blurred more the longer it was watched.
#[derive(Debug, Clone)]
pub struct AckDelay {
    /// The base: the least delay of the last [`BASE_FOR`], kept as a sliding minimum (each entry less than every one
    /// after it, so the front is the least).
    lows: VecDeque<(Instant, f64)>,
    /// Each recent ack's delay less its frame's own time (ms, below the base on a link faster than the target), and
    /// when it came: the last [`STANDING_SAMPLES`] and those of the last [`STANDING_SPAN`].
    recent: VecDeque<(Instant, f64)>,
    /// The standing queue (ms): how far the least of the recent ones stands above the base ([`STANDING_SPAN`]).
    pub queue_ms: f64,
    /// The virtual link: the bits it still held when a frame was last sent, and when.
    link_bits: f64,
    link_at: Option<Instant>,
    /// What was sent lately (kbit/s, smoothed over windows of [`SENT_WINDOW`]), and the window being counted.
    sent_kbps: f64,
    window: Option<(Instant, f64)>,
}

impl AckDelay {
    pub fn new() -> Self {
        AckDelay {
            lows: VecDeque::new(),
            recent: VecDeque::new(),
            queue_ms: 0.0,
            link_bits: 0.0,
            link_at: None,
            sent_kbps: 0.0,
            window: None,
        }
    }

    /// A frame of `bytes` goes out at `now` while the bitrate aims at `target_kbps`: how long it takes to cross a link
    /// carrying the target (or what is being sent, when the encoder puts out more) behind what was sent before it (ms),
    /// which its ack's delay holds without any queue.
    pub fn sent(&mut self, bytes: usize, target_kbps: f64, now: Instant) -> f64 {
        let bits = bytes as f64 * 8.0;
        match &mut self.window {
            Some((start, counted)) => {
                *counted += bits;
                let span = now.saturating_duration_since(*start);
                if span >= SENT_WINDOW {
                    let kbps = *counted / span.as_secs_f64() / 1000.0;
                    self.sent_kbps = if self.sent_kbps == 0.0 {
                        kbps
                    } else {
                        (self.sent_kbps + kbps) / 2.0
                    };
                    self.window = Some((now, 0.0));
                }
            }
            None => self.window = Some((now, 0.0)),
        }
        // Faster than either, so what a burst left behind drains while the content presses at the cap: drained at
        // the target alone, it stood behind every frame after a keyframe, and an encoder over its cap (openh264 put out
        // 47% over in wanbench's 3 Mbit/s step) filled it as fast as the real queue, which it then explained away.
        let kbps = target_kbps.max(self.sent_kbps).max(1.0);
        if let Some(at) = self.link_at {
            let drained = now.saturating_duration_since(at).as_secs_f64() * kbps * DRAIN * 1000.0;
            self.link_bits = (self.link_bits - drained).max(0.0);
        }
        self.link_bits += bits;
        self.link_at = Some(now);
        // bits / kbit/s = ms
        self.link_bits / kbps
    }

    /// A frame sent `ms` ago is acked at `now`; `expect_ms` is what [`AckDelay::sent`] said its own time was.
    pub fn acked(&mut self, ms: f64, expect_ms: f64, now: Instant) {
        let old = |at: &Instant, span: Duration| now.saturating_duration_since(*at) > span;
        // The base from the delays themselves: taken net of each frame's own time, a keyframe the virtual link
        // overestimated (a link faster than the target) would set it low and every small frame after it would read
        // as queue (2026-12-08, in the relay simulation: cut after cut down to the floor).
        while self.lows.back().is_some_and(|(_, low)| *low >= ms) {
            self.lows.pop_back();
        }
        self.lows.push_back((now, ms));
        while self.lows.front().is_some_and(|(at, _)| old(at, BASE_FOR)) {
            self.lows.pop_front();
        }
        let base = self.lows.front().map_or(ms, |(_, low)| *low);
        self.recent.push_back((now, ms - expect_ms));
        while self.recent.len() > STANDING_SAMPLES
            && self
                .recent
                .front()
                .is_some_and(|(at, _)| old(at, STANDING_SPAN))
        {
            self.recent.pop_front();
        }
        let least = self
            .recent
            .iter()
            .map(|(_, net)| *net)
            .fold(f64::MAX, f64::min);
        self.queue_ms = (least - base).max(0.0);
    }
}

impl Default for AckDelay {
    fn default() -> Self {
        Self::new()
    }
}

/// A viewer as the policy sees it.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Viewer {
    pub id: u64,
    /// Has received a keyframe since its video (re)started.
    pub started: bool,
    /// castd's own (a recording): acks at once, so it is never a measure of anyone's link.
    pub internal: bool,
    /// When it last sent input, in ms since castd started; 0 if never.
    pub last_input: u64,
    pub delivered_kbps: f64,
    /// The standing queue its acks show ([`AckDelay::queue_ms`]); 0 while nothing of ours is in flight.
    pub queue_ms: f64,
    /// How much longer its oldest unacknowledged frame has been out than its own size explains ([`AckDelay::sent`]).
    pub backlog_age_ms: f64,
    pub rtt_ms: f64,
    /// What its pictures' video track's congestion control estimates the link carries (kbit/s), less the part copies
    /// of its packets take while they go out twice (`Feedback::media_kbps`), for a viewer whose pictures ride a track:
    /// it sends no acks, and the estimate is the bitrate's measure instead. None otherwise.
    pub estimate_kbps: Option<f64>,
}

/// The viewer the bitrate follows: the latest to send input, else the one delivering the most (fewest queued ms on a
/// tie). Viewers yet to start and castd's own are never it.
pub fn steering(viewers: &[Viewer]) -> Option<&Viewer> {
    let live = || viewers.iter().filter(|v| v.started && !v.internal);
    if let Some(driver) = live()
        .filter(|v| v.last_input > 0)
        .max_by_key(|v| v.last_input)
    {
        return Some(driver);
    }
    live().max_by(|a, b| {
        a.delivered_kbps
            .total_cmp(&b.delivered_kbps)
            .then(b.queue_ms.total_cmp(&a.queue_ms))
    })
}

/// How many frames may be in flight to a viewer, and for how long, before it is behind: enough to cover one RTT plus
/// decode, never more than about rtt + 120 ms of queue.
pub fn backlog_limits(rtt_ms: f64, interval_ms: f64) -> (usize, f64) {
    let max_n = (((rtt_ms + 40.0) / interval_ms).ceil() as usize + 2).clamp(3, 40);
    (max_n, rtt_ms + 120.0)
}

/// Whether a viewer with `n` frames in flight, the oldest `age_ms` old, is behind.
pub fn behind(n: usize, age_ms: f64, rtt_ms: f64, interval_ms: f64) -> bool {
    let (max_n, max_age) = backlog_limits(rtt_ms, interval_ms);
    n >= max_n || age_ms > max_age
}

/// The frames per second the capture aims at: `fps`, or while a viewer on this computer drives, its display's rate
/// (`display_hz`, 0 when it never said) up to `local_fps`. Never below `fps`, which every viewer is served at, and a
/// display that never said is taken at `fps`: a faster screen makes Chromium draw that much more often.
pub fn frame_rate(fps: u32, local_fps: u32, display_hz: Option<u32>) -> u32 {
    match display_hz {
        Some(hz) if hz > 0 && local_fps > fps => hz.clamp(fps, local_fps),
        _ => fps,
    }
}

/// Delay-based bitrate adaptation on the steering viewer's acks: back off toward the measured delivery rate when acks
/// show queueing, probe upward slowly when the path is clear. voxl's controller, fed one viewer instead of the minimum
/// of all.
pub struct RateCtl {
    pub target: f64,
    max: f64,
    min: f64,
    last_eval: Instant,
    last_dec: Instant,
    last_inc: Instant,
    /// Ramp multiplicatively until the first sign of congestion (like TCP slow start), so a session neither starts by
    /// flooding a slow link nor crawls up on a fast one.
    slow_start: bool,
    /// Delivery rate observed at the last congestion: the path's likely capacity.
    ceiling: f64,
    ceiling_at: Instant,
    /// The viewer the estimate belongs to; another one starts over from where the bitrate stands.
    following: Option<u64>,
    /// What the encoder put out lately (kbit/s), and the cumulative bytes and time it was last read at.
    encoded_kbps: Option<f64>,
    encoded_at: Option<(u64, Instant)>,
    /// How much of a track's share the encoder is asked for, so that what it puts out is the share: an encoder that
    /// overshoots its target (openh264 at its QP ceiling on content too busy for the cap) is asked for less.
    track_scale: f64,
    /// The last evaluation followed a track's estimate.
    tracking: bool,
    /// Since when the steering viewer's acks have been late (None: they are not now).
    late_since: Option<Instant>,
}

/// How long a viewer's acks must stay late before the link counts as congested: two of the controller's evaluations at
/// the least, so one reading caught by a pause on a relayed path does not cut, while a link too slow for the target
/// (late for as long as the content presses) still does at once. Waiting out a whole pause (200 ms, then a round trip)
/// was tried on 2026-12-08: in wanbench's 3 Mbit/s step its queue overflowed the bottleneck's buffer meanwhile, and
/// SCTP's resends held pictures for 375 to 634 ms at the 95th percentile, against 122 to 184 before.
fn late_for(rtt_ms: f64) -> Duration {
    Duration::from_secs_f64((rtt_ms + 20.0).max(100.0) / 1000.0)
}

/// Starting point for a new session's bitrate cap (kbit/s).
const START_KBPS: f64 = 8000.0;

/// The share of a track's congestion estimate the encoder is given (rtc's): the rest is room for retransmissions.
use crate::rtc::TRACK_SHARE;
/// Past this far ahead of its share (ms), the encoder is given less until what it sent drains.
const TRACK_QUEUE_MS: f64 = 60.0;

impl RateCtl {
    pub fn new(max: f64, min: f64) -> Self {
        let past = Instant::now() - Duration::from_secs(10);
        RateCtl {
            target: START_KBPS.min(max).max(min),
            max,
            min,
            last_eval: past,
            last_dec: past,
            last_inc: past,
            slow_start: true,
            ceiling: f64::MAX,
            ceiling_at: past,
            following: None,
            encoded_kbps: None,
            encoded_at: None,
            track_scale: 1.0,
            tracking: false,
            late_since: None,
        }
    }

    /// The encoder's cumulative output, in bytes, as of `now`: what a track's bitrate checks its target against.
    pub fn note_encoded(&mut self, bytes: u64, now: Instant) {
        let Some((b0, t0)) = self.encoded_at else {
            self.encoded_at = Some((bytes, now));
            return;
        };
        let secs = now.saturating_duration_since(t0).as_secs_f64();
        if secs < 0.25 {
            return;
        }
        let kbps = bytes.saturating_sub(b0) as f64 * 8.0 / 1000.0 / secs;
        self.encoded_kbps = Some(self.encoded_kbps.map_or(kbps, |k| k * 0.5 + kbps * 0.5));
        self.encoded_at = Some((bytes, now));
    }

    /// Moves the ceiling: the local one while a viewer on this computer drives, the network's otherwise. `open`: the
    /// target goes straight to the new ceiling (a loopback has no capacity to probe for); else it only comes down to it.
    pub fn set_ceiling(&mut self, max: f64, open: bool) {
        self.max = max.max(self.min);
        self.target = if open {
            self.max
        } else {
            self.target.min(self.max)
        };
        self.ceiling = f64::MAX;
        self.slow_start = !open;
    }

    /// Re-evaluates at most every 100 ms against `steer`, the steering viewer (None: nobody to follow, hold).
    pub fn update(&mut self, steer: Option<&Viewer>) {
        self.update_at(steer, Instant::now());
    }

    /// [`RateCtl::update`] as of `now`.
    pub fn update_at(&mut self, steer: Option<&Viewer>, now: Instant) {
        let since = |at: Instant| now.saturating_duration_since(at);
        if since(self.last_eval) < Duration::from_millis(100) {
            return;
        }
        self.last_eval = now;
        let Some(v) = steer else {
            self.tracking = false;
            return;
        };
        self.tracking = v.estimate_kbps.is_some();
        if self.following != Some(v.id) {
            // A new viewer's link says nothing the old one's ceiling knew.
            self.following = Some(v.id);
            self.ceiling = f64::MAX;
            self.slow_start = true;
        }
        // A track's congestion control (delay and loss over transport-wide feedback, with its own probing) already says
        // what the link carries: the bitrate follows it, and what waits for the link is drained.
        if let Some(estimate) = v.estimate_kbps {
            let drain = if v.queue_ms > TRACK_QUEUE_MS {
                0.7
            } else {
                1.0
            };
            let share = estimate * TRACK_SHARE * drain;
            // Only output past the share loads the link: an encoder putting out less (content that needs less, or a
            // target it undershoots) is left its share.
            if let Some(out) = self.encoded_kbps.filter(|k| *k > 0.0) {
                if out > share * 1.05 {
                    self.track_scale = (self.track_scale * share / out).max(0.3);
                } else if out < share * 0.95 {
                    self.track_scale = (self.track_scale * 1.1).min(1.0);
                }
            }
            self.target = (share * self.track_scale).clamp(self.min, self.max);
            self.slow_start = false;
            return;
        }
        // Late: a queue standing before the acks, or a frame out longer than the round trip and 80 ms beyond what its
        // own size explains (AckDelay). Congested: late at two evaluations at least (`late_for`). A pause on the path
        // holds the frames in flight and releases them together, so one reading may catch it. A link that cannot carry
        // the target keeps them late for as long as the content presses: the flow gate (`behind`) then sends a few
        // frames, waits for their acks and sends again, so no queue need stand, but each round's frames come back later
        // and later. Before (2026-12-08) one late reading cut the bitrate.
        let late = v.queue_ms > 30.0 || v.backlog_age_ms > v.rtt_ms + 80.0;
        if !late {
            self.late_since = None;
        } else if self.late_since.is_none() {
            self.late_since = Some(now);
        }
        let congested = self
            .late_since
            .is_some_and(|at| since(at) >= late_for(v.rtt_ms));
        let clear = v.queue_ms <= 15.0;
        let rate = if congested && v.delivered_kbps > 0.0 {
            v.delivered_kbps
        } else {
            f64::MAX
        };
        let delivered = v.delivered_kbps;
        let pressing = delivered >= self.target * 0.5;
        // What loads the link is what the encoder puts out, which may be well over its target (openh264 at its QP
        // ceiling: 1.5 to 1.9 times it in wanbench's 3 Mbit/s step, 2026-12-08), so the target is aimed under the
        // link's measure by that much.
        let over = self
            .encoded_kbps
            .map_or(1.0, |k| (k / self.target).max(1.0));
        if congested && since(self.last_dec) >= Duration::from_millis(300) {
            let mut t = self.target * 0.85;
            // Delivery rate only says something about capacity when we were actually pushing near the target;
            // congestion from one big frame on an idle screen would otherwise pin the ceiling at a few kbps.
            if rate.is_finite() && pressing {
                self.ceiling = rate;
                t = t.min(rate * 0.85 / over);
            } else {
                // Congested at a target the content was not pressing: the link's capacity is unknown, but it did not
                // carry this. Recovery comes back to just under it, not past it, until the content presses again.
                self.ceiling = self.ceiling.min(self.target);
            }
            self.ceiling_at = now;
            self.target = t.max(self.min);
            self.last_dec = now;
            self.slow_start = false;
        } else if self.slow_start
            && !congested
            && clear
            && since(self.last_inc) >= Duration::from_millis(250)
        {
            // Only probe upward once the content actually presses against the cap.
            if pressing {
                self.target = (self.target * 1.5).min(self.max);
                self.last_inc = now;
            }
        } else if !congested && clear && since(self.last_dec) >= Duration::from_secs(1) {
            // Paths change; forget a capacity estimate that has not been confirmed lately, once the content presses
            // past it again (on a still screen nothing would confirm it).
            if pressing && since(self.ceiling_at) >= Duration::from_secs(15) {
                self.ceiling = f64::MAX;
            }
            // Recover quickly to just under the known capacity, then probe past it gently so a busy link is not
            // driven into the queue every couple of seconds. Back up to the capacity needs no content pressing: the
            // link carried it, and a desktop's changes come in bursts, between which a cut would otherwise stand
            // (2026-12-08). Past it only content pressing probes.
            let known = self.ceiling < f64::MAX;
            let room = self.ceiling * 0.9 / over;
            if self.target < room
                && (pressing || known)
                && since(self.last_inc) >= Duration::from_millis(200)
            {
                self.target = (self.target * 1.06 + 100.0).min(room).min(self.max);
                self.last_inc = now;
            } else if pressing
                && self.target >= room
                && since(self.last_inc) >= Duration::from_millis(1000)
            {
                self.target = (self.target * 1.02).min(self.max);
                self.last_inc = now;
            }
        }
    }

    /// Whether evaluations on a still screen still move the bitrate: a track's scale climbing back to its whole share
    /// once the encoder puts out less than it. The capture thread steps it every 100 ms while so; once not, nothing
    /// changes until the next frame, whose own evaluation catches up.
    pub fn settling(&self) -> bool {
        self.tracking && self.track_scale < 1.0 && self.encoded_kbps.is_some_and(|k| k > 0.0)
    }

    /// Lets the next `update` run now, for tests that step the controller.
    #[cfg(test)]
    fn rewind(&mut self) {
        let past = Instant::now() - Duration::from_secs(10);
        self.last_eval = past;
        self.last_dec = past;
        self.last_inc = past;
    }
}

#[cfg(test)]
#[path = "rate_sim.rs"]
mod sim;

#[cfg(test)]
mod tests {
    use super::sim::{Report, Scene, Screen, run};
    use super::*;

    /// A remote screen through the sandbox's tunnel: plenty of capacity, a 60 ms round trip, and a pause of 100 to
    /// 220 ms every second and a half or so (omen's acks through Cloudflare, 2026-12-08: 47 to 110 ms, spikes to 270).
    const RELAY: Scene = Scene {
        seconds: 60,
        kbps: 20_000.0,
        one_way_ms: 30.0,
        stall_every_ms: 1_500.0,
        screen: Screen::Desktop,
        overshoot: 1.0,
        steps: &[],
    };
    /// A link that cannot carry the cap, and nothing in the way but it: what a controller exists for.
    const SLOW: Scene = Scene {
        seconds: 40,
        kbps: 3_000.0,
        one_way_ms: 20.0,
        stall_every_ms: 0.0,
        screen: Screen::Scroll,
        overshoot: 1.0,
        steps: &[],
    };
    /// A link dropping from 10 to 3 Mbit/s for 15 s under a scroll, the encoder putting out 50% over its cap: wanbench's
    /// cap schedule, where the virtual link of 2026-12-08's first reading filled as fast as the real queue and explained
    /// it away (lag 224 / 585 ms in the 3 Mbit/s step, against 56 / 106 before).
    const STEP: Scene = Scene {
        seconds: 45,
        kbps: 10_000.0,
        one_way_ms: 20.0,
        stall_every_ms: 0.0,
        screen: Screen::Scroll,
        overshoot: 1.5,
        steps: &[(15.0, 3_000.0), (30.0, 10_000.0)],
    };
    /// A clean, fast link.
    const CLEAN: Scene = Scene {
        seconds: 60,
        kbps: 20_000.0,
        one_way_ms: 10.0,
        stall_every_ms: 0.0,
        screen: Screen::Desktop,
        overshoot: 1.0,
        steps: &[],
    };

    fn report(name: &str, scene: &Scene) -> Report {
        let r = run(scene, &mut AckDelay::new());
        eprintln!("{name}: {r:?}");
        r
    }

    /// The same three scenes against the controller before 2026-12-08 (its clock made injectable, the hub's old ack
    /// reading: smoothed excess over the least delay, no frame's own size taken off, the last reading standing while
    /// nothing was in flight) gave: relay 1.5 Mbit/s, under 4 Mbit/s 85% of the time, lag 30 / 102 ms; slow 2.8 Mbit/s,
    /// 36 / 56 ms; clean 15.1 Mbit/s, 20 / 94 ms; step 3.0 Mbit/s, 34 / 91 ms.
    #[test]
    fn a_jittery_relay_keeps_the_bitrate_a_slow_link_still_brings_it_down() {
        let relay = report("relay", &RELAY);
        assert!(relay.target_kbps > 8_000.0 && relay.low < 0.1, "{relay:?}");
        assert!(relay.lag_p95 < 250.0, "{relay:?}");
        let slow = report("slow", &SLOW);
        assert!(slow.target_kbps < SLOW.kbps * 1.1, "{slow:?}");
        assert!(slow.lag_p95 < 120.0 && slow.held < 0.1, "{slow:?}");
        let clean = report("clean", &CLEAN);
        assert!(
            clean.target_kbps > 12_000.0 && clean.lag_p50 < 30.0,
            "{clean:?}"
        );
        let step = report("step", &STEP);
        assert!(step.lag_p95 < 150.0, "{step:?}");
    }

    fn viewer(id: u64, last_input: u64, kbps: f64, queue_ms: f64) -> Viewer {
        Viewer {
            id,
            started: true,
            internal: false,
            last_input,
            delivered_kbps: kbps,
            queue_ms,
            backlog_age_ms: 0.0,
            rtt_ms: 20.0,
            estimate_kbps: None,
        }
    }

    const MS: fn(u64) -> Duration = Duration::from_millis;

    #[test]
    fn a_frames_own_size_is_not_queueing() {
        let t0 = Instant::now();
        let mut d = AckDelay::new();
        // Small frames at 60 fps on a 50 ms round trip: the base.
        for i in 0..30u64 {
            let at = t0 + MS(i * 16);
            let expect = d.sent(2_000, 8_000.0, at);
            d.acked(50.0 + expect, expect, at + MS(50));
        }
        assert!(d.queue_ms < 1.0, "{}", d.queue_ms);
        // A 200 kB keyframe at an 8 Mbit/s target takes 200 ms on a link carrying the target, and the small frame sent
        // right behind it waits for it: neither is queueing.
        let at = t0 + MS(600);
        let key = d.sent(200_000, 8_000.0, at);
        assert!((key - 200.0).abs() < 1.0, "{key}");
        let behind = d.sent(2_000, 8_000.0, at + MS(16));
        assert!(behind > 180.0, "{behind}");
        d.acked(50.0 + 200.0, key, at + MS(250));
        d.acked(50.0 + 186.0, behind, at + MS(252));
        assert!(d.queue_ms < 5.0, "{}", d.queue_ms);
        // The same keyframe on a link carrying half the target is queueing, and shows.
        let at = t0 + MS(2_000);
        let key = d.sent(200_000, 8_000.0, at);
        let behind = d.sent(2_000, 8_000.0, at + MS(16));
        d.acked(50.0 + 400.0, key, at + MS(450));
        d.acked(50.0 + 386.0, behind, at + MS(452));
        let third = d.sent(2_000, 8_000.0, at + MS(32));
        d.acked(50.0 + 390.0, third, at + MS(472));
        assert!(d.queue_ms > 150.0, "{}", d.queue_ms);
    }

    #[test]
    fn a_spike_on_the_path_is_no_standing_queue_and_our_own_is() {
        let t0 = Instant::now();
        let mut d = AckDelay::new();
        let mut at = t0;
        let ack = |d: &mut AckDelay, at: Instant, rtt: u64| {
            let expect = d.sent(2_000, 8_000.0, at);
            d.acked(rtt as f64 + expect, expect, at + MS(rtt));
        };
        for _ in 0..60 {
            ack(&mut d, at, 50);
            at += MS(16);
        }
        // Two acks caught by a 200 ms spike (a relay's scheduler): the queue does not move.
        ack(&mut d, at, 250);
        at += MS(16);
        ack(&mut d, at, 234);
        at += MS(16);
        assert!(d.queue_ms < 1.0, "{}", d.queue_ms);
        for _ in 0..30 {
            ack(&mut d, at, 50);
            at += MS(16);
        }
        assert!(d.queue_ms < 1.0, "{}", d.queue_ms);
        // A queue standing before every ack for 300 ms is the queue.
        for i in 0..20 {
            ack(&mut d, at, 50 + 80 + i);
            at += MS(16);
        }
        assert!(d.queue_ms >= 80.0, "{}", d.queue_ms);
    }

    #[test]
    fn the_driver_steers_even_when_it_is_slower() {
        let fast_watcher = viewer(1, 0, 20_000.0, 0.0);
        let slow_driver = viewer(2, 500, 3_000.0, 40.0);
        let earlier_driver = viewer(3, 100, 9_000.0, 0.0);
        let all = [fast_watcher, slow_driver, earlier_driver];
        assert_eq!(steering(&all).map(|v| v.id), Some(2));
    }

    #[test]
    fn without_a_driver_the_fastest_steers() {
        let all = [
            viewer(1, 0, 3_000.0, 0.0),
            viewer(2, 0, 20_000.0, 5.0),
            viewer(3, 0, 20_000.0, 1.0),
        ];
        assert_eq!(steering(&all).map(|v| v.id), Some(3));
    }

    #[test]
    fn a_recording_or_a_viewer_yet_to_start_never_steers() {
        let mut recorder = viewer(1, 0, 1e9, 0.0);
        recorder.internal = true;
        let mut joining = viewer(2, 900, 0.0, 0.0);
        joining.started = false;
        let watcher = viewer(3, 0, 5_000.0, 0.0);
        assert_eq!(
            steering(&[recorder, joining, watcher]).map(|v| v.id),
            Some(3)
        );
        assert_eq!(steering(&[recorder, joining]), None);
    }

    #[test]
    fn a_slow_watcher_never_lowers_the_drivers_bitrate() {
        let mut rc = RateCtl::new(30_000.0, 1_000.0);
        let start = rc.target;
        let driver = viewer(1, 10, 9_000.0, 0.0);
        let mut congested_watcher = viewer(2, 0, 500.0, 400.0);
        congested_watcher.backlog_age_ms = 2_000.0;
        for _ in 0..10 {
            rc.rewind();
            let all = [driver, congested_watcher];
            rc.update(steering(&all));
        }
        assert!(
            rc.target >= start,
            "the target fell to {} from {start} for a watcher's congestion",
            rc.target
        );
        // The same congestion on the driver's own link does bring it down.
        let mut congested_driver = driver;
        congested_driver.queue_ms = 400.0;
        congested_driver.delivered_kbps = 2_000.0;
        let before = rc.target;
        late_twice(&mut rc, &congested_driver);
        assert!(rc.target < before);
    }

    /// Two evaluations of a late viewer, `late_for` apart: the first marks it late, the second finds it still so.
    fn late_twice(rc: &mut RateCtl, v: &Viewer) {
        rc.rewind();
        let t = Instant::now();
        rc.update_at(Some(v), t);
        rc.update_at(Some(v), t + late_for(v.rtt_ms));
    }

    #[test]
    fn one_late_reading_does_not_cut_and_lateness_that_stays_does() {
        let mut rc = RateCtl::new(30_000.0, 500.0);
        let start = rc.target;
        // Content that does not press against the cap, so nothing probes past it meanwhile.
        let mut v = viewer(1, 10, 1_000.0, 0.0);
        v.rtt_ms = 60.0;
        let t = Instant::now();
        // A pause on the path caught by one reading: the oldest frame out 220 ms beyond what its size explains, then
        // its acks come back.
        v.backlog_age_ms = 220.0;
        rc.update_at(Some(&v), t);
        v.backlog_age_ms = 0.0;
        rc.update_at(Some(&v), t + MS(150));
        assert_eq!(rc.target, start);
        // Late at the next reading too: congested.
        v.backlog_age_ms = 220.0;
        rc.update_at(Some(&v), t + MS(400));
        rc.update_at(Some(&v), t + MS(400) + late_for(60.0));
        assert!(rc.target < start, "{}", rc.target);
    }

    #[test]
    fn an_encoder_over_its_target_is_aimed_under_the_link_by_as_much() {
        let mut rc = RateCtl::new(30_000.0, 500.0);
        rc.slow_start = false;
        rc.target = 2_000.0;
        let t = Instant::now();
        // The encoder puts out 3 Mbit/s against its 2: half as much again.
        rc.note_encoded(0, t);
        rc.note_encoded(375_000, t + MS(1_000));
        let mut v = viewer(1, 10, 2_800.0, 50.0);
        v.rtt_ms = 40.0;
        late_twice(&mut rc, &v);
        // Its output, not its target, aimed at 85% of what the link delivered: 2800 * 0.85 / 1.5.
        assert!((rc.target - 1_587.0).abs() < 2.0, "{}", rc.target);
    }

    #[test]
    fn a_cut_comes_back_to_just_under_where_it_stood_on_a_still_screen() {
        let mut rc = RateCtl::new(30_000.0, 500.0);
        let mut v = viewer(1, 10, 1_000.0, 50.0);
        let t = Instant::now();
        rc.update_at(Some(&v), t);
        rc.update_at(Some(&v), t + MS(300));
        let cut = rc.target;
        assert!(cut < START_KBPS, "{cut}");
        // The screen goes still: nothing delivered, nothing late. Within a few seconds the target is back to just under
        // where the congestion found it, and no further.
        v.queue_ms = 0.0;
        v.delivered_kbps = 0.0;
        for i in 1..100 {
            rc.update_at(Some(&v), t + MS(300 + i * 100));
        }
        assert_eq!(rc.target, START_KBPS * 0.9);
    }

    #[test]
    fn a_local_driver_opens_the_ceiling_at_once_and_a_remote_one_closes_it() {
        let mut rc = RateCtl::new(30_000.0, 500.0);
        assert_eq!(rc.target, START_KBPS);
        rc.set_ceiling(200_000.0, true);
        assert_eq!(rc.target, 200_000.0);
        // Congestion still brings it down: a loopback forwarded somewhere slow is still a link.
        let mut congested = viewer(1, 10, 20_000.0, 400.0);
        congested.backlog_age_ms = 500.0;
        late_twice(&mut rc, &congested);
        assert_eq!(rc.target, 200_000.0 * 0.85);
        // A remote driver brings the target down to its ceiling, and starts probing from there.
        rc.set_ceiling(30_000.0, false);
        assert_eq!(rc.target, 30_000.0);
    }

    #[test]
    fn a_track_steers_by_its_estimate_and_drains_its_queue() {
        let mut rc = RateCtl::new(30_000.0, 500.0);
        let mut track = viewer(1, 10, 0.0, 0.0);
        track.estimate_kbps = Some(4_000.0);
        rc.rewind();
        rc.update(Some(&track));
        assert_eq!(rc.target, 4_000.0 * TRACK_SHARE);
        // Waiting in front of the link: less until it drains.
        track.queue_ms = TRACK_QUEUE_MS + 1.0;
        rc.rewind();
        rc.update(Some(&track));
        assert_eq!(rc.target, 4_000.0 * TRACK_SHARE * 0.7);
        // An encoder that puts out more than it is asked is asked for less, until it puts out its share.
        track.queue_ms = 0.0;
        let t0 = Instant::now();
        rc.note_encoded(0, t0);
        rc.note_encoded(1_000_000, t0 + Duration::from_secs(1));
        rc.rewind();
        rc.update(Some(&track));
        assert!(rc.target < 4_000.0 * TRACK_SHARE, "{}", rc.target);
        // Asked for less, it still settles on a still screen: the capture thread keeps stepping it.
        assert!(rc.settling());
        // One that puts out less than its share (content that needs less) is given all of it back.
        for _ in 0..20 {
            rc.encoded_kbps = Some(1_000.0);
            rc.rewind();
            rc.update(Some(&track));
        }
        assert_eq!(rc.target, 4_000.0 * TRACK_SHARE);
        // Whole again: nothing a still screen's evaluation would move.
        assert!(!rc.settling());
        // Within the bounds whatever the estimate.
        track.estimate_kbps = Some(1e9);
        rc.rewind();
        rc.update(Some(&track));
        assert_eq!(rc.target, 30_000.0);
        track.estimate_kbps = Some(10.0);
        rc.rewind();
        rc.update(Some(&track));
        assert_eq!(rc.target, 500.0);
    }

    #[test]
    fn the_frame_rate_follows_a_local_display_within_the_bounds() {
        // No local driver, or no faster local rate allowed: --fps.
        assert_eq!(frame_rate(60, 60, Some(240)), 60);
        assert_eq!(frame_rate(60, 120, None), 60);
        // A display that never said is taken at --fps.
        assert_eq!(frame_rate(60, 120, Some(0)), 60);
        assert_eq!(frame_rate(60, 120, Some(144)), 120);
        assert_eq!(frame_rate(60, 240, Some(144)), 144);
        // A slower display never takes the screen below what every viewer is served at.
        assert_eq!(frame_rate(60, 240, Some(30)), 60);
    }

    #[test]
    fn behind_means_too_many_frames_or_too_old_a_frame() {
        let interval = 1000.0 / 60.0;
        let (max_n, max_age) = backlog_limits(20.0, interval);
        assert_eq!(max_n, 6);
        assert_eq!(max_age, 140.0);
        assert!(!behind(max_n - 1, max_age, 20.0, interval));
        assert!(behind(max_n, 0.0, 20.0, interval));
        assert!(behind(1, max_age + 1.0, 20.0, interval));
    }
}
