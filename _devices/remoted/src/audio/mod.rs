//! A linked sandbox hearing this computer: what it plays, its microphone, or one program's sound, captured here and sent
//! down that sandbox's uplink as Opus (`schemas/device-audio.ts`). `output` and `mic` follow the default devices;
//! `output:<endpoint>` and `mic:<endpoint>` ([`EndpointId`]) hold one output or microphone whatever the default. The
//! daemon's own calls, like `GET /info`: no token, the uplink being the sandbox's alone, and each held to its switch in
//! that uplink's `allow` (`hearOutput` for every output and `app:<pid>`, `hearMic` for every microphone).
//!
//! - [`Sounds`] is what each OS brings ([`platform`]): its sources, and opening one.
//! - [`Hearing`] holds one capture per source (and per program left out of `output`), shared by every stream of every
//!   uplink: opened on the first, closed as the last ends, listed in the status while it runs so the person at the
//!   computer is shown who listens. The capture thread ([`capture`]) never waits for a reader: one that falls a second
//!   behind loses its oldest packets and hears `overrun`.
//! - [`route`] serves `GET /audio/sources` and `GET /audio/stream`: the frames ([`wire`]), a tick every second of
//!   nothing, `paused`/`resumed` around the person's pause, and `end` when the switch goes off (`revoked`, within a
//!   second), the source goes (`lost`) or remoted stops (`shutdown`).

mod capture;
pub mod clock;
mod endpoint;
pub mod platform;
pub mod route;
pub mod wire;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(test)]
mod tests;
#[cfg(windows)]
mod windows;

use std::collections::{HashMap, VecDeque};
use std::fmt;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use bytes::Bytes;
use serde::Serialize;
use tokio::sync::{Notify, watch};

pub use endpoint::EndpointId;
pub use platform::{Listed, Opened, Refused, Sounds};

use crate::config::{Allow, Config};
use crate::status::{Listener, Listening, Status};
use crate::token::now_ms;
use wire::{End, Event};

/// This computer's sound: PulseAudio on Linux, WASAPI on Windows, else none.
pub fn platform() -> Arc<dyn Sounds> {
    #[cfg(target_os = "linux")]
    {
        Arc::new(linux::Linux)
    }
    #[cfg(windows)]
    {
        Arc::new(windows::Windows)
    }
    #[cfg(not(any(target_os = "linux", windows)))]
    {
        Arc::new(platform::Unsupported)
    }
}

/// What a source is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Output,
    Mic,
    App,
}

/// The switch a kind is held to: a program's sound is part of what the computer plays.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Switch {
    HearOutput,
    HearMic,
}

impl Switch {
    /// Its key on the card and in `allow`.
    pub fn name(self) -> &'static str {
        match self {
            Switch::HearOutput => "hearOutput",
            Switch::HearMic => "hearMic",
        }
    }

    pub fn on(self, allow: &Allow) -> bool {
        match self {
            Switch::HearOutput => allow.hear_output,
            Switch::HearMic => allow.hear_mic,
        }
    }
}

impl Kind {
    pub fn switch(self) -> Switch {
        match self {
            Kind::Output | Kind::App => Switch::HearOutput,
            Kind::Mic => Switch::HearMic,
        }
    }
}

/// A source's id on this computer: `output` and `mic` (the defaults, followed), `output:<endpoint>` and
/// `mic:<endpoint>` (one device), or `app:<pid>`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum SourceId {
    Output,
    Mic,
    OutputAt(EndpointId),
    MicAt(EndpointId),
    App(u32),
}

impl SourceId {
    /// The contract's `DEVICE_AUDIO_SOURCE_ID`, with the pid a u32.
    pub fn parse(text: &str) -> Option<SourceId> {
        match text {
            "output" => Some(SourceId::Output),
            "mic" => Some(SourceId::Mic),
            _ => {
                if let Some(endpoint) = text.strip_prefix("output:") {
                    return EndpointId::parse(endpoint).map(SourceId::OutputAt);
                }
                if let Some(endpoint) = text.strip_prefix("mic:") {
                    return EndpointId::parse(endpoint).map(SourceId::MicAt);
                }
                let pid = text.strip_prefix("app:")?;
                let digits = !pid.is_empty()
                    && pid.len() <= 10
                    && !pid.starts_with('0')
                    && pid.bytes().all(|b| b.is_ascii_digit());
                digits.then(|| pid.parse().ok().map(SourceId::App))?
            }
        }
    }

    pub fn kind(self) -> Kind {
        match self {
            SourceId::Output | SourceId::OutputAt(_) => Kind::Output,
            SourceId::Mic | SourceId::MicAt(_) => Kind::Mic,
            SourceId::App(_) => Kind::App,
        }
    }

    /// The one device it holds, for `output:<endpoint>` and `mic:<endpoint>`.
    pub fn endpoint(self) -> Option<EndpointId> {
        match self {
            SourceId::OutputAt(endpoint) | SourceId::MicAt(endpoint) => Some(endpoint),
            _ => None,
        }
    }
}

impl fmt::Display for SourceId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            SourceId::Output => f.write_str("output"),
            SourceId::Mic => f.write_str("mic"),
            SourceId::OutputAt(endpoint) => write!(f, "output:{endpoint}"),
            SourceId::MicAt(endpoint) => write!(f, "mic:{endpoint}"),
            SourceId::App(pid) => write!(f, "app:{pid}"),
        }
    }
}

/// What one capture is of: a source, and for `output` a program left out of it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Key {
    pub source: SourceId,
    pub exclude: Option<u32>,
}

impl Key {
    /// Its name in the status: the source's id, and the program left out after it.
    fn status_key(self) -> String {
        match self.exclude {
            Some(pid) => format!("{}-{pid}", self.source),
            None => self.source.to_string(),
        }
    }
}

/// How far a reader may fall behind before its oldest packets are dropped: a second of sound.
pub const QUEUE_PACKETS: usize = 50;

/// How much sound the system holds for a capture whose thread is not scheduled, in ms (2026-12-02). The end-to-end run
/// over netd found a busy computer (load 20 on 16 cores) descheduling the capture thread for a few hundred ms: with the
/// 80 ms castd keeps for a live viewer, the sound server dropped the start of a phrase and nobody was told. Two seconds
/// costs no latency (sound is handed over as it comes) and turns those stalls into a burst read late.
pub const HEARING_BACKLOG_MS: u32 = 2_000;

/// One Opus packet, its first sample captured at `mono_ns`.
#[derive(Debug, Clone)]
pub struct Packet {
    pub mono_ns: u64,
    pub data: Bytes,
}

/// What the capture handed a reader since it last looked.
#[derive(Debug, Default)]
pub struct Inbox {
    pub packets: VecDeque<Packet>,
    pub dropped_ms: u64,
    pub events: Vec<Event>,
    pub end: Option<End>,
}

/// One stream being read: its capture pushes into the inbox and wakes it.
pub struct Reader {
    pub id: u64,
    pub uplink: String,
    pub channels: u8,
    pub since: u64,
    inbox: Mutex<Inbox>,
    pub wake: Notify,
}

impl Reader {
    fn push(&self, packet: Packet) {
        let mut inbox = self.inbox.lock().expect("reader poisoned");
        if inbox.end.is_some() {
            return;
        }
        if inbox.packets.len() >= QUEUE_PACKETS {
            inbox.packets.pop_front();
            inbox.dropped_ms += u64::from(wire::FRAME_MS);
        }
        inbox.packets.push_back(packet);
        drop(inbox);
        self.wake.notify_one();
    }

    fn tell(&self, event: Event) {
        self.inbox
            .lock()
            .expect("reader poisoned")
            .events
            .push(event);
        self.wake.notify_one();
    }

    /// The last thing it will send; anything after is dropped.
    fn end(&self, end: End) {
        self.inbox
            .lock()
            .expect("reader poisoned")
            .end
            .get_or_insert(end);
        self.wake.notify_one();
    }

    /// Everything waiting, taken.
    pub fn take(&self) -> Inbox {
        std::mem::take(&mut *self.inbox.lock().expect("reader poisoned"))
    }
}

/// Where a capture's first open stands.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Opening {
    Pending,
    Open,
    Failed(String),
}

/// One source being captured, and everyone reading it.
pub struct Capture {
    pub key: Key,
    pub since: u64,
    label: Mutex<String>,
    readers: Mutex<Vec<Arc<Reader>>>,
    opening: watch::Sender<Opening>,
    /// Taken out of the hub: a stream joining now opens a capture of its own.
    closed: AtomicBool,
    /// Wakes the capture's thread out of the pause: a reader left.
    nudge: Notify,
}

impl Capture {
    pub fn label(&self) -> String {
        self.label.lock().expect("capture poisoned").clone()
    }

    fn readers(&self) -> Vec<Arc<Reader>> {
        self.readers.lock().expect("capture poisoned").clone()
    }

    /// Resolves once the first open succeeded or failed.
    pub async fn opened(&self) -> Opening {
        let mut opening = self.opening.subscribe();
        match opening.wait_for(|state| *state != Opening::Pending).await {
            Ok(state) => state.clone(),
            Err(_) => Opening::Failed("the capture ended before it opened".into()),
        }
    }
}

/// Every capture running, shared by every uplink's streams.
pub struct Hearing {
    sounds: Arc<dyn Sounds>,
    status: Arc<Status>,
    config: watch::Receiver<Config>,
    captures: Mutex<HashMap<Key, Arc<Capture>>>,
    next: AtomicU64,
}

/// A stream's seat on its capture, given up when dropped (the stream ended, its reader went away).
pub struct Seat {
    pub capture: Arc<Capture>,
    pub reader: Arc<Reader>,
    hearing: Arc<Hearing>,
}

impl Drop for Seat {
    fn drop(&mut self) {
        self.capture
            .readers
            .lock()
            .expect("capture poisoned")
            .retain(|reader| reader.id != self.reader.id);
        self.hearing.publish(&self.capture);
        self.capture.nudge.notify_one();
    }
}

impl Hearing {
    pub fn new(
        sounds: Arc<dyn Sounds>,
        status: Arc<Status>,
        config: watch::Receiver<Config>,
    ) -> Arc<Hearing> {
        Arc::new(Hearing {
            sounds,
            status,
            config,
            captures: Mutex::new(HashMap::new()),
            next: AtomicU64::new(1),
        })
    }

    pub fn sounds(&self) -> &Arc<dyn Sounds> {
        &self.sounds
    }

    fn paused(&self) -> bool {
        self.config.borrow().paused
    }

    /// Holds the capture's thread while the person's pause stands, until it lifts or the capture's last reader left.
    fn wait_out_pause(&self, capture: &Capture) {
        let mut config = self.config.clone();
        let left = capture.nudge.notified();
        if capture.readers.lock().expect("capture poisoned").is_empty() {
            return;
        }
        crate::blocking::block_on(crate::blocking::either(
            async move {
                // The configuration gone means remoted is stopping: its readers leaving says the rest.
                if config.wait_for(|config| !config.paused).await.is_err() {
                    std::future::pending::<()>().await;
                }
            },
            left,
        ));
    }

    /// Takes a seat on `key`'s capture, starting it with `opened` when none runs (`opened` is dropped unopened
    /// otherwise). The caller waits on [`Capture::opened`] before it answers.
    pub fn join(self: &Arc<Self>, key: Key, uplink: &str, channels: u8, opened: Opened) -> Seat {
        let reader = Arc::new(Reader {
            id: self.next.fetch_add(1, Ordering::Relaxed),
            uplink: uplink.to_owned(),
            channels,
            since: now_ms(),
            inbox: Mutex::new(Inbox::default()),
            wake: Notify::new(),
        });
        let mut captures = self.captures.lock().expect("captures poisoned");
        let running = captures
            .get(&key)
            .filter(|held| !held.closed.load(Ordering::SeqCst))
            .cloned();
        let capture = match running {
            Some(capture) => capture,
            None => {
                let capture = Arc::new(Capture {
                    key,
                    since: now_ms(),
                    label: Mutex::new(opened.label.clone()),
                    readers: Mutex::new(Vec::new()),
                    opening: watch::Sender::new(Opening::Pending),
                    closed: AtomicBool::new(false),
                    nudge: Notify::new(),
                });
                captures.insert(key, capture.clone());
                capture::spawn(self.clone(), capture.clone(), opened);
                capture
            }
        };
        capture
            .readers
            .lock()
            .expect("capture poisoned")
            .push(reader.clone());
        drop(captures);
        self.publish(&capture);
        Seat {
            capture,
            reader,
            hearing: self.clone(),
        }
    }

    /// Takes the capture out of the hub when nobody reads it any more (or `always`, its source gone); answers whether
    /// it did, after which its thread closes the source and ends.
    fn retire(&self, capture: &Arc<Capture>, always: bool) -> bool {
        let mut captures = self.captures.lock().expect("captures poisoned");
        let readers = capture.readers.lock().expect("capture poisoned");
        if !always && !readers.is_empty() {
            return false;
        }
        capture.closed.store(true, Ordering::SeqCst);
        if captures
            .get(&capture.key)
            .is_some_and(|held| Arc::ptr_eq(held, capture))
        {
            captures.remove(&capture.key);
        }
        drop(readers);
        drop(captures);
        self.status.listening(&capture.key.status_key(), None);
        true
    }

    /// The capture as the status lists it, or gone from it once closed.
    fn publish(&self, capture: &Capture) {
        let key = capture.key.status_key();
        // Under the readers' lock, which `retire` holds as it closes the capture: a capture closed meanwhile is never
        // listed again after `retire` took it out of the status.
        let readers = capture.readers.lock().expect("capture poisoned");
        if capture.closed.load(Ordering::SeqCst) {
            return self.status.listening(&key, None);
        }
        let listening = Listening {
            source: capture.key.source.to_string(),
            label: capture.label(),
            since: capture.since,
            readers: readers
                .iter()
                .map(|reader| Listener {
                    uplink: reader.uplink.clone(),
                    since: reader.since,
                })
                .collect(),
        };
        self.status.listening(&key, Some(listening));
        drop(readers);
    }

    /// Streams being read of each source now, every uplink's.
    pub fn listeners(&self) -> HashMap<SourceId, usize> {
        let mut counts = HashMap::new();
        for capture in self.captures.lock().expect("captures poisoned").values() {
            *counts.entry(capture.key.source).or_default() +=
                capture.readers.lock().expect("capture poisoned").len();
        }
        counts
    }

    /// Streams being read now.
    pub fn streams(&self) -> usize {
        self.listeners().values().sum()
    }

    /// remoted is stopping: every stream ends with `shutdown`.
    pub fn shutdown(&self) {
        let captures: Vec<Arc<Capture>> = self
            .captures
            .lock()
            .expect("captures poisoned")
            .values()
            .cloned()
            .collect();
        for capture in captures {
            for reader in capture.readers() {
                reader.end(End::new(wire::EndReason::Shutdown, None));
            }
        }
    }
}
