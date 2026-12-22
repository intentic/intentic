//! What the capture, encode, audio, cursor and clipboard threads share with the viewers' sockets: who is connected,
//! what each has acknowledged, who drives the window, and the picture's geometry.

use crate::exact::Exact;
use crate::geometry::Rect;
use crate::header::{FLAG_CLIP, FLAG_CLIPS, Header, KIND_LOSSLESS, KIND_PACKED, KIND_VIDEO, LEN};
use crate::packed::{self, CopyLink};
use crate::rate::Viewer;
use browser_wire::{BrowserMediaServerMessage, MediaAudio, MediaCursor};
use bytes::Bytes;
use parking_lot::Mutex;
use std::collections::VecDeque;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::time::{Duration, Instant};
use tokio::sync::mpsc;

/// A video or audio message, shared by every viewer it goes to. Its header's capture time is written per viewer (since
/// that viewer's own `hello`), so the payload is copied once per viewer, by that viewer's writer.
pub struct Media {
    pub header: Header,
    pub captured: Instant,
    pub payload: Bytes,
}

impl Media {
    /// The message as a viewer whose clock started at `epoch` receives it.
    pub fn bytes_since(&self, epoch: Instant) -> Vec<u8> {
        let mut h = self.header;
        h.capture_ms = self
            .captured
            .saturating_duration_since(epoch)
            .as_millis()
            .min(u32::MAX as u128) as u32;
        let mut out = Vec::with_capacity(LEN + self.payload.len());
        out.resize(LEN, 0);
        h.write(&mut out);
        out.extend_from_slice(&self.payload);
        out
    }

    /// The message as a viewer drawing only `clip` of its picture receives it: the `clip` flag, and the rectangle
    /// ahead of the access unit (browser-wire's MEDIA_CLIP_LEN); or the `clips` flag, how many, and the rectangles.
    pub fn clipped_since(&self, epoch: Instant, clip: &Clip) -> Vec<u8> {
        let mut h = self.header;
        h.capture_ms = ms_since(self.captured, epoch);
        let rects: &[Rect] = match clip {
            Clip::One(r) => std::slice::from_ref(r),
            Clip::Several(rects) => rects,
        };
        let mut out = Vec::with_capacity(LEN + 1 + CLIP_LEN * rects.len() + self.payload.len());
        out.resize(LEN, 0);
        h.flags |= match clip {
            Clip::One(_) => FLAG_CLIP,
            Clip::Several(_) => {
                out.push(rects.len() as u8);
                FLAG_CLIPS
            }
        };
        h.write(&mut out);
        for &r in rects {
            out.extend_from_slice(&rect_bytes(r));
        }
        out.extend_from_slice(&self.payload);
        out
    }
}

/// Where a viewer draws a video message: inside one rectangle (an empty one: nowhere), or inside several (none: nowhere)
/// for a viewer that said it draws them (`packed`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Clip {
    One(Rect),
    Several(Arc<[Rect]>),
}

/// The most rectangles a `clips` frame is drawn in: enough for a caret, a clock, a hovered row and a spinner at once.
pub const CLIPS_MAX: usize = 8;

/// The most rectangles a viewer is told a track's frame uncovers: they cost it nothing to clear, and what lies in one
/// beside the change has to be copied again.
pub const UNCOVERED_MAX: usize = 48;

/// How many bytes a rectangle takes on the wire (browser-wire's MEDIA_CLIP_LEN).
pub const CLIP_LEN: usize = browser_wire::MEDIA_CLIP_LEN;

/// A rectangle as the wire carries it: x, y, width, height, u16 big-endian each.
pub fn rect_bytes(r: Rect) -> [u8; CLIP_LEN] {
    let mut b = [0u8; CLIP_LEN];
    for (i, v) in [r.x, r.y, r.w, r.h].into_iter().enumerate() {
        b[i * 2..i * 2 + 2].copy_from_slice(&(v.min(u16::MAX as u32) as u16).to_be_bytes());
    }
    b
}

fn ms_since(at: Instant, epoch: Instant) -> u32 {
    at.saturating_duration_since(epoch)
        .as_millis()
        .min(u32::MAX as u128) as u32
}

/// An exact copy of a rectangle of the picture (browser-wire's `lossless` kind): the X server's BGRX pixels, row after
/// row, read once the screen was still. Shared by every viewer it goes to; the frame it follows is each viewer's own.
pub struct Lossless {
    pub rect: Rect,
    pub captured: Instant,
    pub pixels: Bytes,
}

impl Lossless {
    /// The message for a viewer whose clock started at `epoch` and whose last video frame was `after`.
    pub fn bytes_since(&self, epoch: Instant, after: u32) -> Vec<u8> {
        let h = Header {
            kind: KIND_LOSSLESS,
            flags: 0,
            id: after,
            capture_ms: ms_since(self.captured, epoch),
            stripe_top: 0,
            stripe_index: 0,
            stripe_count: 0,
        };
        let mut out = Vec::with_capacity(LEN + CLIP_LEN + self.pixels.len());
        out.resize(LEN, 0);
        h.write(&mut out);
        out.extend_from_slice(&rect_bytes(self.rect));
        out.extend_from_slice(&self.pixels);
        out
    }
}

/// Exact copies of tiles of the picture (browser-wire's `packed` kind), as one viewer is sent them.
pub struct Packed {
    pub captured: Instant,
    /// The payload (packed.rs).
    pub tiles: Vec<u8>,
}

impl Packed {
    /// The message for a viewer whose clock started at `epoch` and whose last video frame was `after`.
    pub fn bytes_since(&self, epoch: Instant, after: u32) -> Vec<u8> {
        Header {
            kind: KIND_PACKED,
            id: after,
            capture_ms: ms_since(self.captured, epoch),
            ..Header::default()
        }
        .message(&self.tiles)
    }
}

/// Where a frame on the video track changed what exact tiles showed (browser-wire's `clips` flag with no picture after
/// it).
pub struct Uncovered {
    pub id: u32,
    pub captured: Instant,
    pub rects: Vec<Rect>,
}

impl Uncovered {
    /// The message for a viewer whose clock started at `epoch`.
    pub fn bytes_since(&self, epoch: Instant) -> Vec<u8> {
        let mut payload = vec![self.rects.len() as u8];
        payload.extend(self.rects.iter().flat_map(|&r| rect_bytes(r)));
        Header {
            kind: KIND_VIDEO,
            flags: FLAG_CLIPS,
            id: self.id,
            capture_ms: ms_since(self.captured, epoch),
            ..Header::default()
        }
        .message(&payload)
    }
}

pub enum Out {
    /// A JSON message.
    Text(String),
    /// A `hello`: this viewer's capture clock restarts when it is sent.
    Hello(String),
    Media(Arc<Media>),
    /// A video message for a viewer that draws only this much of it (`clip`, `clips`).
    Clipped(Arc<Media>, Clip),
    /// An exact copy of part of the picture, drawn after the video frame with this id.
    Lossless(Arc<Lossless>, u32),
    /// The same, packed for a network.
    Packed(Packed, u32),
    /// Which of its exact tiles a viewer on a video track shows no longer, sent before the frame that changed them.
    Uncovered(Uncovered),
    /// A WebSocket ping carrying the time it was sent, for the round trip.
    Ping(u64),
    /// The socket's close frame, its code and words: the last thing a viewer castd ends is sent (`Client::end`).
    Close(u16, String),
    /// A `pointer` message: JSON on the socket, the unordered `pointer` channel on a peer.
    Pointer(String),
}

impl Out {
    /// A picture, a copy of one or sound: what a viewer that stopped reading would have pile up in castd's memory
    /// (`Client::queued`). The JSON beside them is a few bytes a second, and what a frame uncovers a few hundred a frame.
    pub fn is_media(&self) -> bool {
        matches!(
            self,
            Out::Media(_) | Out::Clipped(..) | Out::Lossless(..) | Out::Packed(..)
        )
    }
}

pub struct Inflight {
    pub id: u32,
    pub sent: Instant,
    pub bytes: usize,
    /// How long its own size takes on a link carrying the target, behind what went before it (`AckDelay::sent`):
    /// what its ack's delay holds that is not queueing.
    pub expect_ms: f64,
}

pub struct RateEst {
    pub window_start: Instant,
    pub bytes: usize,
    pub rate_bps: f64,
}

pub use crate::geometry::ResizeLimits;

/// Who a new viewer is: what its token allows, whether castd itself is the viewer (a recording), and how it reaches
/// castd.
#[derive(Debug, Clone, Copy, Default)]
pub struct Joining {
    pub read_only: bool,
    pub internal: bool,
    /// On this computer's own loopback (netd said so).
    pub local: bool,
    /// Asked for `clip`ped frames and `lossless` copies.
    pub lossless: bool,
    /// Asked for `clips` frames and `packed` copies as well.
    pub packed: bool,
}

/// A size the viewer's box asks for: CSS pixels and device pixel ratio.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WantSize {
    pub width: u32,
    pub height: u32,
    pub scale: f64,
}

/// The most media messages a viewer may have queued before sound skips it: a second of 10 ms packets.
const SOUND_QUEUED_MAX: usize = 100;

pub struct Client {
    pub id: u64,
    pub tx: mpsc::UnboundedSender<Out>,
    /// Input from this viewer is ignored (a read-only token).
    pub read_only: bool,
    /// castd's own viewer (a recording): never steers the bitrate, never falls behind.
    pub internal: bool,
    /// Reaches castd on this computer's own loopback (netd's MEDIA_LISTENER_HEADER): while it drives, castd encodes for
    /// no network at all.
    pub local: bool,
    /// Asked for `clip`ped frames and `lossless` copies (MEDIA_LOSSLESS_QUERY); castd sends them while it is `local`
    /// and its stream is on the socket.
    pub lossless: bool,
    /// Draws `clips` frames and `packed` copies (MEDIA_PACKED_QUERY): how it gets an exact picture across a network,
    /// while its pictures come as messages.
    pub packed: bool,
    /// How much of its link packed copies may use (packed.rs).
    pub copies: Mutex<CopyLink>,
    /// Its stream rides a peer connection now, where no raw copy goes.
    pub on_peer: AtomicBool,
    /// Its pictures ride that peer's video track (rtc's `Peer::track`), and what the track says of its link: no acks
    /// come, so its bitrate and whether it is behind are the track's congestion control's word.
    pub track: Mutex<Option<Arc<crate::rtc::Feedback>>>,
    /// Where its picture is exact (exact.rs), kept by the encode thread.
    pub exact: Mutex<Exact>,
    /// How many pictures a second its display shows, as its last `resize` said (0: never said).
    pub display_hz: AtomicU32,
    pub video: AtomicBool,
    pub audio: AtomicBool,
    pub inflight: Mutex<VecDeque<Inflight>>,
    /// Smoothed min RTT (ms), from WebSocket pings.
    pub min_rtt_ms: AtomicU32,
    /// Exponentially-weighted estimate of delivered bytes/sec, from acks.
    pub delivered: Mutex<RateEst>,
    pub needs_keyframe: AtomicBool,
    /// Has received a keyframe since (re)starting video.
    pub started: AtomicBool,
    /// Fell behind while someone else steers the bitrate: frames are skipped until its backlog drains, then it gets a
    /// keyframe.
    pub skipping: AtomicBool,
    /// Media handed to its writer that its socket has not taken yet ([`Client::taken`]); a viewer castd itself is
    /// (a recording) counts none.
    queued: AtomicUsize,
    /// It went silent with media still queued: nothing more goes to it until its socket has taken that
    /// ([`Client::stall`]).
    stuck: AtomicBool,
    /// Its acks' delays, read as how full its link is.
    pub delay: Mutex<crate::rate::AckDelay>,
    /// When this viewer last sent input, in ms since the hub started (0: never).
    pub last_input: AtomicU64,
    /// The size this viewer's box last asked for.
    pub want_size: Mutex<Option<WantSize>>,
    /// Video messages sent in the current second, for `stats`.
    pub frames: AtomicU32,
    /// The decode time its last ack reported, in microseconds.
    pub decode_us: AtomicU32,
    /// When the newest token this viewer showed expires, in ms since the epoch: the one it opened with, or a fresher
    /// one it sent on the socket (`token`). u64::MAX for castd's own viewers, which hold none.
    pub token_exp: AtomicU64,
    /// Why castd ended this viewer's socket, once it has: the close code and its words.
    ended: Mutex<Option<(u16, String)>>,
    /// Wakes the socket's loop when castd ends it.
    pub ending: tokio::sync::Notify,
}

impl Client {
    pub fn send(&self, m: Out) {
        if m.is_media() && !self.internal {
            self.queued.fetch_add(1, Ordering::SeqCst);
        }
        let _ = self.tx.send(m);
    }

    /// Its socket took one of the media messages it was sent (`Out::is_media`). True when that was the last one a stuck
    /// viewer waited on, which starts it over from a keyframe: the capture thread is to be woken for it.
    pub fn taken(&self) -> bool {
        self.queued.fetch_sub(1, Ordering::SeqCst) == 1 && self.unstick()
    }

    /// Acknowledged nothing for too long (a dead socket, a tab the browser froze, a laptop asleep): what it was sent no
    /// longer counts as on its way. Once its socket has taken all of it, a keyframe starts it over, at once when it
    /// already has. Until then it is no viewer (`Hub::video_clients`): a keyframe more would only wait behind the last
    /// one here, one after another for as long as the socket stays open.
    pub fn stall(&self) {
        self.inflight.lock().clear();
        self.started.store(false, Ordering::Relaxed);
        self.needs_keyframe.store(false, Ordering::Relaxed);
        self.stuck.store(true, Ordering::SeqCst);
        // The last of it may have been taken since: whichever side sees both ends the wait, and only one of them does.
        if self.queued.load(Ordering::SeqCst) == 0 {
            self.unstick();
        }
    }

    fn unstick(&self) -> bool {
        let was = self.stuck.swap(false, Ordering::SeqCst);
        if was {
            self.restart_video();
        }
        was
    }

    /// Whether it went silent with media still queued for it.
    pub fn is_stuck(&self) -> bool {
        self.stuck.load(Ordering::SeqCst)
    }

    /// How many media messages its socket has not taken yet.
    pub fn queued(&self) -> usize {
        self.queued.load(Ordering::SeqCst)
    }

    /// Whether a packet of sound goes to it: it plays (its window is seen and its sound on), and its socket is not a
    /// second of packets behind, past which more would only be heard late, or never.
    pub fn takes_sound(&self) -> bool {
        self.audio.load(Ordering::Relaxed)
            && self.video.load(Ordering::Relaxed)
            && self.queued() < SOUND_QUEUED_MAX
    }

    /// Whether its frames are `clip`ped to where its picture is not exact, and exact copies go to it.
    pub fn exacting(&self) -> bool {
        self.takes_raw() || self.takes_packed()
    }

    /// Whether its exact copies are the pixels themselves: it is on this computer's loopback, and on its socket.
    pub fn takes_raw(&self) -> bool {
        self.lossless && self.local && !self.on_peer.load(Ordering::Relaxed)
    }

    /// Whether its exact copies go packed: it is across a network.
    pub fn takes_packed(&self) -> bool {
        self.packed && !self.takes_raw()
    }

    /// Ends this viewer's socket with `code` and `reason` (cut to what a close frame carries); the first ending holds.
    pub fn end(&self, code: u16, reason: &str) {
        let mut ended = self.ended.lock();
        if ended.is_some() {
            return;
        }
        let mut words = reason.to_string();
        // A close frame's reason is at most 123 bytes of UTF-8.
        while words.len() > 123 {
            words.pop();
        }
        *ended = Some((code, words));
        drop(ended);
        // A permit is kept when the socket's loop is not waiting yet.
        self.ending.notify_one();
    }

    /// Why castd ended this viewer, once it has.
    pub fn ended(&self) -> Option<(u16, String)> {
        self.ended.lock().clone()
    }

    pub fn on_ack(&self, id: u32) {
        let mut q = self.inflight.lock();
        let mut acked = 0;
        let mut sample = None;
        let now = Instant::now();
        while let Some(f) = q.front() {
            if wrapping_le(f.id, id) {
                acked += f.bytes;
                if f.id == id {
                    let ms = now.saturating_duration_since(f.sent).as_secs_f64() * 1000.0;
                    sample = Some((ms, f.expect_ms));
                }
                q.pop_front();
            } else {
                break;
            }
        }
        drop(q);
        if let Some((ms, expect_ms)) = sample {
            self.delay.lock().acked(ms, expect_ms, now);
        }
        let mut d = self.delivered.lock();
        d.bytes += acked;
        let el = d.window_start.elapsed().as_secs_f64();
        if el >= 0.5 {
            let r = d.bytes as f64 * 8.0 / el;
            d.rate_bps = if d.rate_bps == 0.0 {
                r
            } else {
                d.rate_bps * 0.6 + r * 0.4
            };
            d.bytes = 0;
            d.window_start = Instant::now();
        }
    }

    /// A frame of `bytes` goes out to this viewer now, while the bitrate aims at `target_kbps`: its in-flight record.
    pub fn sending(&self, id: u32, bytes: usize, target_kbps: f64, now: Instant) -> Inflight {
        let expect_ms = self.delay.lock().sent(bytes, target_kbps, now);
        Inflight {
            id,
            sent: now,
            bytes,
            expect_ms,
        }
    }

    /// How much longer its oldest unacknowledged frame has been out than its own size explains, ms (0: none out).
    pub fn backlog_excess_ms(&self) -> f64 {
        self.inflight.lock().front().map_or(0.0, |f| {
            (f.sent.elapsed().as_secs_f64() * 1000.0 - f.expect_ms).max(0.0)
        })
    }

    /// Frames in flight and age of the oldest unacknowledged one.
    pub fn backlog(&self) -> (usize, u128) {
        let q = self.inflight.lock();
        (
            q.len(),
            q.front().map(|f| f.sent.elapsed().as_millis()).unwrap_or(0),
        )
    }

    pub fn rtt_ms(&self) -> f64 {
        match self.min_rtt_ms.load(Ordering::Relaxed) {
            0 => 40.0,
            r => r as f64,
        }
    }

    /// The track carrying its pictures, while one does.
    pub fn on_track(&self) -> Option<Arc<crate::rtc::Feedback>> {
        self.track.lock().clone()
    }

    /// Whether it cannot keep up: too many frames, or too old a frame, unacknowledged (`rate::behind`); on a track,
    /// further ahead of its link's share than a round trip and 120 ms, the bound acks give a frame's age.
    pub fn behind(&self, interval_ms: f64) -> bool {
        if let Some(track) = self.on_track() {
            return track.queue_ms() > self.rtt_ms() + 120.0;
        }
        let (n, age) = self.backlog();
        crate::rate::behind(n, age as f64, self.rtt_ms(), interval_ms)
    }

    /// Whether its track has run further ahead of its link's share than the capture should add to: two frames' worth,
    /// and never less than 60 ms. A viewer whose pictures are on a channel never has (its acks gate it instead).
    pub fn track_full(&self, interval_ms: f64) -> bool {
        self.on_track()
            .is_some_and(|t| t.queue_ms() > (2.0 * interval_ms).max(60.0))
    }

    /// Whether what it was sent has all arrived (on a track: caught up with its share), so a skipped viewer may
    /// restart.
    pub fn drained(&self, interval_ms: f64) -> bool {
        match self.on_track() {
            Some(track) => track.queue_ms() < interval_ms,
            None => self.backlog().0 == 0,
        }
    }

    /// Restart video for this viewer: a keyframe first, old acks void.
    pub fn restart_video(&self) {
        self.inflight.lock().clear();
        self.started.store(false, Ordering::Relaxed);
        self.skipping.store(false, Ordering::Relaxed);
        self.needs_keyframe.store(true, Ordering::Relaxed);
    }

    /// This viewer as the bitrate policy sees it: what its acks say, or on a track what its congestion control says.
    pub fn viewer(&self) -> Viewer {
        // Nothing of ours in flight, nothing of ours queued: the last acks' reading stands until the next ack otherwise.
        let idle = self.inflight.lock().is_empty();
        let queue_ms = if idle {
            0.0
        } else {
            self.delay.lock().queue_ms
        };
        let mut v = Viewer {
            id: self.id,
            started: self.started.load(Ordering::Relaxed),
            internal: self.internal,
            last_input: self.last_input.load(Ordering::Relaxed),
            delivered_kbps: self.delivered.lock().rate_bps / 1000.0,
            queue_ms,
            backlog_age_ms: self.backlog_excess_ms(),
            rtt_ms: self.rtt_ms(),
            estimate_kbps: None,
        };
        if let Some(track) = self.on_track() {
            v.estimate_kbps = track.media_kbps();
            v.delivered_kbps = v.estimate_kbps.unwrap_or(0.0);
            v.queue_ms = track.queue_ms();
            v.backlog_age_ms = 0.0;
        }
        v
    }
}

fn wrapping_le(a: u32, b: u32) -> bool {
    b.wrapping_sub(a) < 0x8000_0000
}

#[derive(Default)]
pub struct Stats {
    pub captured: AtomicU64,
    pub encoded: AtomicU64,
    pub bytes: AtomicU64,
    pub encode_us: AtomicU64,
    pub grab_us: AtomicU64,
    pub convert_us: AtomicU64,
    pub flow_blocked: AtomicU64,
    pub paintovers: AtomicU64,
    pub keyframes: AtomicU64,
    /// The last keyframe's size, in bytes.
    pub key_bytes: AtomicU64,
    pub refines: AtomicU64,
    pub skipped: AtomicU64,
    /// Exact copies sent (one per viewer each went to), and their pixels' bytes.
    pub lossless: AtomicU64,
    pub lossless_bytes: AtomicU64,
    /// The same of packed ones, a message each, how long packing took, and the tiles not worth their bytes.
    pub packed: AtomicU64,
    pub packed_bytes: AtomicU64,
    pub pack_us: AtomicU64,
    pub photo_tiles: AtomicU64,
    pub damage_wait_us: AtomicU64,
    pub send_lat_us: AtomicU64,
}

/// What hears that a capture failed for good, in words (`Hub::fatal`).
pub type Fatal = Box<dyn FnOnce(String) + Send>;

pub struct Hub {
    pub epoch: Instant,
    pub clients: Mutex<Vec<Arc<Client>>>,
    pub next_id: AtomicU64,
    pub stats: Stats,
    /// The picture's size in display pixels (the crop's when there is one).
    pub width: AtomicU32,
    pub height: AtomicU32,
    /// The whole screen's size.
    pub screen_width: AtomicU32,
    pub screen_height: AtomicU32,
    /// The region of the screen the picture is (`--crop`), None when it is the whole screen.
    pub crop: Mutex<Option<Rect>>,
    /// A new region the daemon asked for, applied by the video thread.
    pub crop_req: Mutex<Option<Rect>>,
    /// A size the daemon pinned the screen to (an emulated phone): viewers' boxes are remembered meanwhile, not applied.
    pub pinned: Mutex<Option<WantSize>>,
    /// Display pixels per CSS pixel, as the driving viewer last asked (f64 bits).
    scale: AtomicU64,
    /// The H.264 codec string of the current stream (`avc1.64001f`).
    pub codec: Mutex<String>,
    /// The encoder the current picture runs on (`x264`, `nvenc`).
    pub encoder: Mutex<&'static str>,
    /// The sound's format, when castd captures any.
    pub audio: Option<MediaAudio>,
    /// Encoded stripes as (y, height).
    pub stripes: Mutex<Vec<(u32, u32)>>,
    /// Adaptive bitrate cap applied by the encoder (kbit/s).
    pub target_kbps: AtomicU32,
    /// The most the network bitrate may reach (`--max-kbps`): what a track's congestion control probes toward.
    pub ceiling_kbps: AtomicU32,
    /// The viewer the bitrate follows now (0: none), chosen by the capture thread.
    pub steering: AtomicU64,
    /// That viewer is on this computer's loopback: motion is encoded at the local quality.
    pub local_steering: AtomicBool,
    /// Frames per second the capture aims at now: the local rate while a local viewer drives, else `--fps`.
    pub fps: AtomicU32,
    /// The latest cursor message, replayed to new viewers.
    pub cursor: Mutex<Option<String>>,
    /// Where the pointer was last said to be, in picture pixels, and that `pointer` message, replayed to new viewers.
    pointer: Mutex<Option<((i32, i32), String)>>,
    /// Wakes the capture thread (acks, joins, keyframe requests).
    pub waker: crate::wake::Wake,
    /// Rung whenever a viewer turns sound on or off or leaves, and when the pipeline stops: the audio thread waits on
    /// it while nobody listens.
    pub listeners: crate::wake::Bell,
    /// Signalled once the pipeline is asked to stop ([`Hub::stop`]) and never drained: a thread that waits on
    /// descriptors of its own (cast-x11's desktop thread) waits on this beside them.
    pub stopping: crate::wake::Wake,
    /// How many pictures the video thread has opened, counted once each is in place (its geometry stored, viewers sent
    /// its hello): a control request waiting for a new size ([`Hub::settled_at`]) looks again at each.
    rebuilds: tokio::sync::watch::Sender<u64>,
    /// When a viewer last did what the screen is about to answer ([`Hub::note_press`]), in ms since the hub started.
    pressed_at: AtomicU64,
    /// Where viewers' input goes: the platform's input thread (input.rs), once it started.
    pub input: Mutex<Option<crate::input::Input>>,
    /// A screen size the driving viewer asked for, applied by the video thread: display pixels and the scale.
    pub resize_req: Mutex<Option<(u32, u32, f64)>>,
    /// The smallest and largest screen a resize may set, when the screen can be resized (no `--crop`, a source that
    /// resizes: RandR on Xvfb).
    pub resize_limits: Mutex<Option<ResizeLimits>>,
    /// Screenshot requests, answered by the capture thread with the current picture.
    pub snapshots: Mutex<Vec<tokio::sync::oneshot::Sender<Arc<crate::record::Snapshot>>>>,
    /// When each part of the picture last changed (`/wait`).
    pub activity: crate::wait::Activity,
    /// When the last keyframe went out.
    pub last_keyframe: Mutex<Instant>,
    /// Tokens minted before this (`iat`, ms since the epoch) open nothing: the daemon dropped every viewer then
    /// (`POST /viewers/drop`, `--not-before`), so whatever was handed out before it is dead.
    pub not_before: AtomicU64,
    /// The same for read-write tokens alone: the daemon dropped the read-write viewers then (a desktop's control
    /// handed back), and a read-only token still opens.
    pub not_before_rw: AtomicU64,
    /// How long past its newest token's expiry a viewer's socket stays open (browser-wire's
    /// MEDIA_TOKEN_GRACE_SECONDS, in ms; a test's own).
    pub token_grace_ms: AtomicU64,
    /// Set once the pipeline was asked to stop (`video::Video::stop`): the capture, encode and audio threads end, and
    /// nothing exits the process. A daemon that serves screens on demand stops one after its last viewer left.
    pub stopped: AtomicBool,
    /// Called (once) instead of ending the process when the capture fails for good: a daemon serving several screens,
    /// and terminals beside them, ends that screen alone. castd sets none, and a failed capture ends castd.
    pub on_fatal: Mutex<Option<Fatal>>,
}

/// The close code castd ends a socket with, by browser-wire's name for it (`MEDIA_CLOSE_CODES`).
pub fn close_code(name: &str) -> u16 {
    browser_wire::MEDIA_CLOSE_CODES
        .iter()
        .find(|(n, _)| *n == name)
        .map(|&(_, code)| code)
        .expect("a close code browser-wire names")
}

impl Hub {
    pub fn new(scale: f64, audio: Option<MediaAudio>) -> Arc<Self> {
        Arc::new(Hub {
            epoch: Instant::now(),
            clients: Mutex::new(Vec::new()),
            next_id: AtomicU64::new(1),
            stats: Stats::default(),
            width: AtomicU32::new(0),
            height: AtomicU32::new(0),
            screen_width: AtomicU32::new(0),
            screen_height: AtomicU32::new(0),
            pinned: Mutex::new(None),
            crop: Mutex::new(None),
            crop_req: Mutex::new(None),
            scale: AtomicU64::new(scale.to_bits()),
            codec: Mutex::new("avc1.640028".into()),
            encoder: Mutex::new("x264"),
            audio,
            target_kbps: AtomicU32::new(0),
            ceiling_kbps: AtomicU32::new(0),
            steering: AtomicU64::new(0),
            local_steering: AtomicBool::new(false),
            fps: AtomicU32::new(0),
            stripes: Mutex::new(Vec::new()),
            cursor: Mutex::new(None),
            pointer: Mutex::new(None),
            waker: crate::wake::Wake::new().expect("wake pipe"),
            listeners: crate::wake::Bell::default(),
            stopping: crate::wake::Wake::new().expect("wake pipe"),
            rebuilds: tokio::sync::watch::Sender::new(0),
            pressed_at: AtomicU64::new(0),
            input: Mutex::new(None),
            resize_req: Mutex::new(None),
            resize_limits: Mutex::new(None),
            snapshots: Mutex::new(Vec::new()),
            activity: Default::default(),
            last_keyframe: Mutex::new(Instant::now() - Duration::from_secs(60)),
            not_before: AtomicU64::new(0),
            not_before_rw: AtomicU64::new(0),
            token_grace_ms: AtomicU64::new(browser_wire::MEDIA_TOKEN_GRACE_SECONDS * 1000),
            stopped: AtomicBool::new(false),
            on_fatal: Mutex::new(None),
        })
    }

    /// Whether a token whose MAC, session and expiry held may still open a socket: minted after the last drop that
    /// covers it.
    pub fn token_allowed(&self, claims: &crate::token::Claims) -> bool {
        claims.iat >= self.not_before.load(Ordering::Relaxed)
            && (claims.ro || claims.iat >= self.not_before_rw.load(Ordering::Relaxed))
    }

    /// Ends every viewer's socket, or only the read-write ones, with the `dropped` close code, and refuses from now on
    /// every token minted before this (of that kind): what the daemon does when access is revoked or control handed
    /// back. castd's own viewers (a recording) go on. Answers how many sockets it ended.
    pub fn drop_viewers(&self, read_write_only: bool, reason: &str) -> usize {
        let now = crate::token::now_ms();
        let floor = if read_write_only {
            &self.not_before_rw
        } else {
            &self.not_before
        };
        floor.fetch_max(now, Ordering::Relaxed);
        let ending: Vec<Arc<Client>> = self
            .clients
            .lock()
            .iter()
            .filter(|c| !c.internal && !(read_write_only && c.read_only))
            .cloned()
            .collect();
        for c in &ending {
            c.end(close_code("dropped"), reason);
        }
        ending.len()
    }

    /// Whether a viewer's newest token expired more than the grace ago, at `now_ms` (since the epoch): its socket is
    /// then ended with the `expired` close code (media.rs). castd's own viewers never lapse.
    pub fn lapsed(&self, c: &Client, now_ms: u64) -> bool {
        let grace = self.token_grace_ms.load(Ordering::Relaxed);
        !c.internal && now_ms > c.token_exp.load(Ordering::Relaxed).saturating_add(grace)
    }

    pub fn wake(&self) {
        self.waker.signal();
    }

    /// Asks the pipeline to stop: the capture, encode, audio and desktop threads each hear it at once and end.
    pub fn stop(&self) {
        self.stopped.store(true, Ordering::Relaxed);
        self.stopping.signal();
        self.wake();
        self.listeners.ring();
    }

    /// The video thread opened a new picture, its geometry stored and its hello sent: wakes whoever waits for a size.
    pub fn rebuilt(&self) {
        self.rebuilds.send_modify(|n| *n = n.wrapping_add(1));
    }

    /// The capture failed for good: the daemon's `on_fatal` hears why (and the pipeline stops), or, with none set,
    /// the process ends, as castd always has.
    pub fn fatal(&self, why: String) {
        log::error!("{why}");
        let hook = self.on_fatal.lock().take();
        match hook {
            Some(hook) => {
                self.stop();
                hook(why);
            }
            None => crate::exit(1),
        }
    }

    /// Whether the pipeline was asked to stop.
    pub fn is_stopped(&self) -> bool {
        self.stopped.load(Ordering::Relaxed)
    }

    pub fn drain_wake(&self) {
        self.waker.drain();
    }

    pub fn scale(&self) -> f64 {
        f64::from_bits(self.scale.load(Ordering::Relaxed))
    }

    pub fn set_scale(&self, scale: f64) {
        self.scale.store(scale.to_bits(), Ordering::Relaxed);
    }

    /// Milliseconds since the hub started, never 0 (0 means "never" in `last_input`).
    pub fn now_ms(&self) -> u64 {
        self.epoch.elapsed().as_millis() as u64 + 1
    }

    pub fn add_client(&self, tx: mpsc::UnboundedSender<Out>, joining: Joining) -> Arc<Client> {
        let c = Arc::new(Client {
            id: self.next_id.fetch_add(1, Ordering::Relaxed),
            tx,
            read_only: joining.read_only,
            internal: joining.internal,
            local: joining.local,
            lossless: joining.lossless,
            packed: joining.packed,
            copies: Mutex::new(CopyLink::default()),
            on_peer: AtomicBool::new(false),
            track: Mutex::new(None),
            exact: Mutex::new(Exact::default()),
            display_hz: AtomicU32::new(0),
            video: AtomicBool::new(false),
            audio: AtomicBool::new(false),
            inflight: Mutex::new(VecDeque::new()),
            min_rtt_ms: AtomicU32::new(0),
            delivered: Mutex::new(RateEst {
                window_start: Instant::now(),
                bytes: 0,
                rate_bps: 0.0,
            }),
            needs_keyframe: AtomicBool::new(true),
            started: AtomicBool::new(false),
            skipping: AtomicBool::new(false),
            queued: AtomicUsize::new(0),
            stuck: AtomicBool::new(false),
            delay: Mutex::new(crate::rate::AckDelay::new()),
            last_input: AtomicU64::new(0),
            want_size: Mutex::new(None),
            frames: AtomicU32::new(0),
            decode_us: AtomicU32::new(0),
            token_exp: AtomicU64::new(u64::MAX),
            ended: Mutex::new(None),
            ending: tokio::sync::Notify::new(),
        });
        self.clients.lock().push(c.clone());
        c
    }

    pub fn remove_client(&self, id: u64) {
        self.clients.lock().retain(|c| c.id != id);
        self.wake();
        self.listeners.ring();
    }

    /// The viewers pictures go to now: not one that hides its window, nor one stuck behind what it was already sent.
    pub fn video_clients(&self) -> Vec<Arc<Client>> {
        self.clients
            .lock()
            .iter()
            .filter(|c| c.video.load(Ordering::Relaxed) && !c.is_stuck())
            .cloned()
            .collect()
    }

    /// The viewer driving the window: the latest to send input. None while nobody has.
    pub fn driver(&self) -> Option<Arc<Client>> {
        self.clients
            .lock()
            .iter()
            .filter(|c| !c.read_only && !c.internal)
            .filter(|c| c.last_input.load(Ordering::Relaxed) > 0)
            .max_by_key(|c| c.last_input.load(Ordering::Relaxed))
            .cloned()
    }

    /// Notes input from `c`. A viewer that takes over driving brings the size its box last asked for with it.
    pub fn note_input(&self, c: &Client) {
        let before = self.driver().map(|d| d.id);
        c.last_input.store(self.now_ms(), Ordering::Relaxed);
        if before != Some(c.id)
            && self.pinned.lock().is_none()
            && let Some(want) = *c.want_size.lock()
        {
            self.request_resize(want);
        }
    }

    /// Notes a key, a button, a drag or a wheel's turn: input whose answer on the screen somebody waits for, where a
    /// pointer that only moves mostly changes nothing.
    pub fn note_press(&self) {
        self.pressed_at.store(self.now_ms(), Ordering::Relaxed);
    }

    /// How long exact copies still leave the link to the frame that answers the last press ([`packed::CLEAR`]).
    pub fn answering(&self) -> Option<Duration> {
        let pressed = self.pressed_at.load(Ordering::Relaxed);
        let ago = Duration::from_millis(self.now_ms().saturating_sub(pressed));
        (pressed > 0 && ago < packed::CLEAR).then(|| packed::CLEAR - ago)
    }

    /// A viewer's box asks for `want`. Applied when it drives the window, or nobody does yet.
    pub fn on_resize(&self, c: &Client, want: WantSize) {
        *c.want_size.lock() = Some(want);
        if self.pinned.lock().is_some() {
            return;
        }
        let driver = self.driver();
        if driver.as_ref().is_none_or(|d| d.id == c.id) {
            self.request_resize(want);
        }
    }

    /// Pins the screen to `want` (the daemon emulating a phone), or with None hands it back to the driving viewer's
    /// box, else to the box a viewer asked for last.
    /// Returns the screen size it asked for, if a resize is under way.
    pub fn pin(&self, want: Option<WantSize>) -> Option<(u32, u32)> {
        *self.pinned.lock() = want;
        if let Some(w) = want {
            return self.request_resize(w);
        }
        let back = self.driver().and_then(|d| *d.want_size.lock()).or_else(|| {
            self.clients
                .lock()
                .iter()
                .rev()
                .filter(|c| !c.read_only && !c.internal)
                .find_map(|c| *c.want_size.lock())
        });
        back.and_then(|w| self.request_resize(w))
    }

    /// Asks the video thread for the screen `want` makes; returns that size, or None when nothing is to change.
    fn request_resize(&self, want: WantSize) -> Option<(u32, u32)> {
        let same_scale = (self.scale() - want.scale).abs() < 1e-6;
        let Some((min, max)) = *self.resize_limits.lock() else {
            // The screen keeps its size (a crop, or no RandR); the scale is still the viewer's.
            if !same_scale {
                self.set_scale(want.scale);
                self.restart_clients();
                self.wake();
            }
            return None;
        };
        let (w, h) = crate::geometry::fit(
            (want.width as f64 * want.scale).round() as u32,
            (want.height as f64 * want.scale).round() as u32,
            min,
            max,
        );
        let current = (
            self.width.load(Ordering::Relaxed),
            self.height.load(Ordering::Relaxed),
        );
        if (w, h) == current && same_scale {
            return None;
        }
        *self.resize_req.lock() = Some((w, h, want.scale));
        self.wake();
        Some((w, h))
    }

    /// Waits until the picture is `size` (the video thread rebuilt at it), at most `within`; whether it is. Looks again
    /// each time the video thread opens a picture ([`Hub::rebuilt`]), never on a timer.
    pub async fn settled_at(&self, size: (u32, u32), within: std::time::Duration) -> bool {
        // Subscribed before the first look: a rebuild between the look and the wait still wakes it.
        let mut rebuilt = self.rebuilds.subscribe();
        let settled = || {
            let now = (
                self.width.load(Ordering::Relaxed),
                self.height.load(Ordering::Relaxed),
            );
            now == size && self.resize_req.lock().is_none() && self.crop_req.lock().is_none()
        };
        let waited = tokio::time::timeout(within, async {
            while !settled() {
                // The sender is the hub's own, alive as long as `self`.
                let _ = rebuilt.changed().await;
            }
        })
        .await;
        waited.is_ok() || settled()
    }

    /// The `hello` for a viewer.
    pub fn hello(&self, c: &Client) -> String {
        serde_json::to_string(&BrowserMediaServerMessage::Hello {
            width: self.width.load(Ordering::Relaxed),
            height: self.height.load(Ordering::Relaxed),
            scale: self.scale(),
            codec: self.codec.lock().clone(),
            audio: self.audio.clone(),
            read_only: c.read_only,
            rtc: crate::rtc::offered().then_some(true),
            local: c.local.then_some(true),
            track: c.on_track().map(|_| true),
        })
        .expect("hello serializes")
    }

    /// After the stream restarts (new size or scale): every viewer needs the new geometry and a keyframe, and acks for
    /// the old stream's frames no longer apply.
    pub fn restart_clients(&self) {
        for c in self.clients.lock().iter() {
            c.restart_video();
            c.send(Out::Hello(self.hello(c)));
        }
    }

    /// Sends a JSON message to every viewer `to` accepts.
    pub fn broadcast(&self, msg: &BrowserMediaServerMessage, to: impl Fn(&Client) -> bool) {
        let Ok(text) = serde_json::to_string(msg) else {
            return;
        };
        for c in self.clients.lock().iter() {
            if !c.internal && to(c) {
                c.send(Out::Text(text.clone()));
            }
        }
    }

    /// A copy made on the screen (any owner but the platform's own): sent to every viewer that may drive it, since a
    /// read-only viewer's own clipboard is not someone else's to write. The platform leaves out what it set itself.
    pub fn clipboard_changed(&self, content: &crate::clipboard::ClipContent) {
        self.broadcast(
            &BrowserMediaServerMessage::Clipboard {
                content: content.to_wire(),
            },
            |c| !c.read_only,
        );
    }

    /// The pointer is at (`x`, `y`) on the screen (screen pixels): every viewer hears where that is on the picture when
    /// it moved, and a viewer that joins later hears it first. A platform calls it as the pointer moves (cast-x11 on
    /// raw motion, cast-win on duplication's pointer updates), as often as it likes: only a move is sent.
    pub fn pointer_at(&self, x: i32, y: i32) {
        let (ox, oy) = self
            .crop
            .lock()
            .map_or((0, 0), |c| (c.x as i32, c.y as i32));
        let at = (x - ox, y - oy);
        let msg = BrowserMediaServerMessage::Pointer { x: at.0, y: at.1 };
        let Ok(text) = serde_json::to_string(&msg) else {
            return;
        };
        {
            let mut last = self.pointer.lock();
            if last.as_ref().is_some_and(|(was, _)| *was == at) {
                return;
            }
            *last = Some((at, text.clone()));
        }
        for c in self.clients.lock().iter() {
            if !c.internal {
                c.send(Out::Pointer(text.clone()));
            }
        }
    }

    /// The last `pointer` message, for a viewer that just joined.
    pub fn pointer_message(&self) -> Option<String> {
        self.pointer.lock().as_ref().map(|(_, text)| text.clone())
    }

    /// The pointer's shape changed: every viewer draws the new one, and a viewer that joins later gets it first.
    pub fn set_cursor(&self, cursor: MediaCursor) {
        let msg = BrowserMediaServerMessage::Cursor { cursor };
        if let Ok(text) = serde_json::to_string(&msg) {
            *self.cursor.lock() = Some(text);
        }
        self.broadcast(&msg, |_| true);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_pointer_is_said_in_picture_pixels_once_a_move_and_again_to_a_viewer_that_joins() {
        let hub = Hub::new(1.0, None);
        *hub.crop.lock() = Some(Rect {
            x: 100,
            y: 50,
            w: 640,
            h: 480,
        });
        let (tx, mut rx) = mpsc::unbounded_channel();
        hub.add_client(tx, Joining::default());
        // castd's own viewer (a recording) hears none.
        let (own_tx, mut own) = mpsc::unbounded_channel();
        hub.add_client(
            own_tx,
            Joining {
                internal: true,
                ..Joining::default()
            },
        );
        hub.pointer_at(110, 60);
        hub.pointer_at(110, 60);
        // Off the crop to its left: still said, outside the picture.
        hub.pointer_at(90, 60);
        let said: Vec<String> = std::iter::from_fn(|| rx.try_recv().ok())
            .filter_map(|m| match m {
                Out::Pointer(text) => Some(text),
                _ => None,
            })
            .collect();
        assert_eq!(
            said,
            [
                r#"{"type":"pointer","x":10,"y":10}"#,
                r#"{"type":"pointer","x":-10,"y":10}"#
            ]
        );
        assert!(own.try_recv().is_err());
        assert_eq!(
            hub.pointer_message().as_deref(),
            Some(r#"{"type":"pointer","x":-10,"y":10}"#)
        );
    }
}
